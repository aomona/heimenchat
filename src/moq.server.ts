// Issues Cloudflare MoQ relay tokens through the Cloudflare API.
// Setup: https://developers.cloudflare.com/moq/use-the-api/
//
// A relay accepts at most 10 tokens including the default publish/subscribe
// pair, so per-user tokens would exhaust it quickly. This module instead
// shares one token per role ("publish" or "subscribe") between all callers.
// The cache lives in the single Space Durable Object's storage, keyed by
// relay and role, so every isolate reuses the same tokens instead of each
// minting its own (which multiplied live tokens against the 10-token cap),
// and the cache survives Durable Object hibernation and dev server restarts.
// Because keys include the relay ID, a token minted for one relay or
// environment is never served for another. Callers must invoke issueToken
// only for authenticated users of the single room; this module does not
// authenticate anyone itself.
//
// Tradeoffs:
// - All users of a role share one token, so individuals cannot be revoked or
//   told apart; anyone holding the token can publish or subscribe until it
//   expires.
// - Issuance is single-flight per relay and role: concurrent callers share
//   one API request instead of each minting a token against the relay's cap.
//   Every call reaches this module through the one Space Durable Object,
//   which runs in a single isolate at a time, so the in-flight map below is
//   shared by all callers; it holds only pending promises, never credentials.
// - A freshly minted token is rejected by the relay for a few seconds while
//   it propagates to the auth decision provider ("unauthorized: decision
//   provider failed"), so first use waits briefly before handing it out;
//   cache hits return immediately.
// - The management API token only ever travels to the Cloudflare API in the
//   Authorization header. It is never returned to callers, stored in the
//   cache, or logged, and thrown errors carry no credential material.

import type { DurableObjectStorage } from "@cloudflare/workers-types";

export type MoqEnv = {
  MOQ_ACCOUNT_ID?: string;
  MOQ_API_TOKEN?: string;
  MOQ_RELAY_ID?: string;
};

type Role = "publish" | "subscribe";

type TokenResponse = {
  success?: boolean;
  errors?: { code?: number; message?: string }[];
  result?: {
    issuers?: {
      type?: string;
      cloudflare_tokens?: {
        operations?: string[];
        expires?: string;
        secret?: string;
      }[];
    }[];
  };
};

type CachedToken = {
  token: string;
  // When to renew the cached token; the token itself lives longer.
  expires: number;
};

// Lifetime requested for each token; the cache renews before it elapses.
const TOKEN_TTL_SECONDS = 3600;
const CACHE_TTL_MS = 50 * 60 * 1000;
// Newly minted tokens need a moment to reach the relay's auth decision
// provider; using one immediately fails with "unauthorized".
const PROPAGATION_WAIT_MS = 2000;

// One in-flight issuance per relay and role (see header comment).
const inflight = new Map<string, Promise<string>>();

// Storage key scoped by relay and role so environments and relays never
// share a cached credential.
function cacheKey(relay: string, role: Role): string {
  return "moq:token:" + relay + ":" + role;
}

export async function issueToken(
  env: MoqEnv,
  storage: DurableObjectStorage,
  publish: boolean,
): Promise<string> {
  const role: Role = publish ? "publish" : "subscribe";
  const relay = env.MOQ_RELAY_ID;
  if (!env.MOQ_ACCOUNT_ID || !env.MOQ_API_TOKEN || !relay)
    throw Error("MoQ is not configured");
  const key = cacheKey(relay, role);
  const hit = await storage.get<CachedToken>(key);
  if (hit && typeof hit.token === "string" && hit.expires > Date.now())
    return hit.token;
  let flight = inflight.get(key);
  if (!flight) {
    flight = requestToken(env, role);
    inflight.set(key, flight);
    // Keep the entry until the durable write settles, so a caller that read
    // storage before the write still joins this flight instead of minting a
    // duplicate token against the relay's cap.
    void flight.then(
      (token) => {
        const entry: CachedToken = {
          token,
          expires: Date.now() + CACHE_TTL_MS,
        };
        void storage.put(key, entry).then(
          () => inflight.delete(key),
          () => inflight.delete(key),
        );
      },
      () => {
        inflight.delete(key);
      },
    );
  }
  return flight;
}

// A relay accepts at most 10 tokens including the default publish/subscribe
// pair. Tokens we mint live one hour, and expired ones keep occupying slots
// until revoked, so issuance eventually answers 409. Pruning the relay's
// expired tokens frees those slots; nothing else is touched. Token metadata
// only travels between this Worker and the Cloudflare API; the management
// token stays in the Authorization header and nothing is logged.
async function pruneExpiredTokens(env: MoqEnv): Promise<number> {
  const account = env.MOQ_ACCOUNT_ID;
  const apiToken = env.MOQ_API_TOKEN;
  const relay = env.MOQ_RELAY_ID;
  if (!account || !apiToken || !relay) return 0;
  const base =
    "https://api.cloudflare.com/client/v4/accounts/" +
    encodeURIComponent(account) +
    "/moq/relays/" +
    encodeURIComponent(relay) +
    "/tokens";
  const headers = {
    Authorization: "Bearer " + apiToken,
    "Content-Type": "application/json",
  };
  const res = await fetch(base, { headers });
  if (!res.ok) return 0;
  const data = (await res.json()) as { result?: unknown };
  // The list mirrors the mint response: result.issuers[].cloudflare_tokens[].
  const result = data.result as
    | { issuers?: { cloudflare_tokens?: unknown[] }[] }
    | undefined;
  const list: {
    jti?: unknown;
    id?: unknown;
    expires?: unknown;
    label?: unknown;
  }[] = [];
  for (const issuer of result?.issuers ?? []) {
    for (const token of issuer.cloudflare_tokens ?? []) {
      if (token && typeof token === "object")
        list.push(
          token as {
            jti?: unknown;
            id?: unknown;
            expires?: unknown;
            label?: unknown;
          },
        );
    }
  }
  // Dead weight: tokens that have expired (or expire before a fresh mint
  // could propagate), and unlabeled tokens minted by the old code — this
  // relay is dedicated to this app and every current token is labeled, so an
  // unlabeled one is a leftover no client holds anymore.
  const horizon = Date.now() + 120_000;
  let deleted = 0;
  for (const token of list) {
    // The registry key is the jti; some API versions also expose an id.
    const id = typeof token.id === "string" ? token.id : token.jti;
    if (typeof id !== "string") continue;
    const label = token.label;
    const expires =
      typeof token.expires === "string" ? Date.parse(token.expires) : NaN;
    const legacy = label === null || label === undefined || label === "";
    if ((!legacy || !Number.isFinite(expires)) && expires > horizon) continue;
    const del = await fetch(base + "/" + encodeURIComponent(id), {
      method: "DELETE",
      headers,
    });
    if (del.ok) deleted++;
  }
  return deleted;
}

async function requestToken(env: MoqEnv, role: Role): Promise<string> {
  const account = env.MOQ_ACCOUNT_ID;
  const apiToken = env.MOQ_API_TOKEN;
  const relay = env.MOQ_RELAY_ID;
  if (!account || !apiToken || !relay) throw Error("MoQ is not configured");
  const operations =
    role === "publish" ? ["publish", "subscribe"] : ["subscribe"];
  const mint = () =>
    fetch(
      "https://api.cloudflare.com/client/v4/accounts/" +
        encodeURIComponent(account) +
        "/moq/relays/" +
        encodeURIComponent(relay) +
        "/tokens",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer " + apiToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          label: "heimenchat-" + role,
          operations,
          expires: new Date(
            Date.now() + TOKEN_TTL_SECONDS * 1000,
          ).toISOString(),
        }),
      },
    );
  let res = await mint();
  if (res.status === 409) {
    // The relay's token slots are full; expired leftovers are revocable.
    await pruneExpiredTokens(env);
    res = await mint();
  }
  if (!res.ok) {
    // The API's error messages name the reason (token cap, duplicate label)
    // and carry no credential material.
    let detail = "";
    try {
      const body = (await res.json()) as { errors?: { message?: string }[] };
      detail = (body.errors ?? [])
        .map((e) => e.message ?? "")
        .filter(Boolean)
        .join("; ");
    } catch {
      // keep the status-only message
    }
    throw Error(
      "MoQ token request failed: " + res.status + (detail ? ": " + detail : ""),
    );
  }
  const data = (await res.json()) as TokenResponse;
  if (!data.success) throw Error("MoQ token request was rejected");
  const want = [...operations].sort().join(" ");
  for (const issuer of data.result?.issuers ?? []) {
    for (const issued of issuer.cloudflare_tokens ?? []) {
      if (
        issued.secret &&
        [...(issued.operations ?? [])].sort().join(" ") === want
      ) {
        // First use only: wait for the new token to propagate so the initial
        // connection is not rejected as unauthorized. Cache hits skip this.
        await new Promise<void>((resolve) =>
          setTimeout(resolve, PROPAGATION_WAIT_MS),
        );
        return issued.secret;
      }
    }
  }
  throw Error("MoQ response contained no matching token");
}
