import type { R2Bucket } from "@cloudflare/workers-types";
import { decode } from "jpeg-js";
import type { SqlStorage } from "@cloudflare/workers-types";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";

const week = 7 * 86400;
const fail = (error: string, status = 400) =>
  Response.json(
    { error },
    { status, headers: { "Cache-Control": "no-store" } },
  );
const token = () => crypto.randomUUID() + crypto.randomUUID();
function cookie(req: Request, name: string) {
  return (
    req.headers
      .get("cookie")
      ?.split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(name + "="))
      ?.slice(name.length + 1) ?? ""
  );
}
function key(url: URL, name: string) {
  return (url.protocol === "https:" ? "__Host-" : "") + "hc_" + name;
}
function set(url: URL, name: string, value: string, seconds: number) {
  return (
    key(url, name) +
    "=" +
    value +
    "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" +
    seconds +
    (url.protocol === "https:" ? "; Secure" : "")
  );
}
async function hash(s: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(s),
  );
  return Array.from(new Uint8Array(bytes), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
export class Accounts {
  constructor(private sql: SqlStorage) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS accounts(id TEXT PRIMARY KEY,name TEXT UNIQUE,credential TEXT UNIQUE,publicKey BLOB,counter INTEGER)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,account TEXT,expires INTEGER)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS challenges(id TEXT PRIMARY KEY,challenge TEXT,name TEXT,handle TEXT,expires INTEGER)",
    );
    sql.exec(
      "CREATE INDEX IF NOT EXISTS challenge_expiry ON challenges(expires)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS icons(account TEXT PRIMARY KEY,icon TEXT UNIQUE)",
    );
    sql.exec("CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires)");
  }
  async icon(
    req: Request,
    bucket: R2Bucket,
    changed: (account: string, id: string) => void,
  ) {
    const session = await this.session(req);
    if (!session) return fail("ログインしてください", 401);
    const url = new URL(req.url);
    if (req.method === "GET") {
      const id = url.pathname.split("/").pop()!;
      if (!/^[a-f0-9-]{36}$/.test(id)) return fail("Not found", 404);
      const file = await bucket.get(id);
      if (!file) return fail("Not found", 404);
      return new Response(file.body as unknown as ReadableStream, {
        headers: {
          "Content-Type": "image/jpeg",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "private, max-age=3600",
        },
      });
    }
    if (req.method !== "POST" || req.headers.get("Origin") !== url.origin)
      return fail("Forbidden", 403);
    const size = Number(req.headers.get("Content-Length"));
    if (
      !size ||
      size > 65536 ||
      req.headers.get("Content-Type") !== "image/jpeg"
    )
      return fail("画像形式またはサイズが不正です");
    const bytes = await req.arrayBuffer();
    try {
      const image = decode(bytes, {
        useTArray: true,
        tolerantDecoding: false,
        maxResolutionInMP: 0.025,
        maxMemoryUsageInMB: 4,
      });
      if (image.width !== 128 || image.height !== 128) throw Error();
    } catch {
      return fail("画像を確認できませんでした");
    }
    const id = crypto.randomUUID();
    await bucket.put(id, bytes, {
      httpMetadata: { contentType: "image/jpeg" },
    });
    const old = this.sql
      .exec<{ icon: string }>(
        "SELECT icon FROM icons WHERE account=?",
        session.account,
      )
      .toArray()[0];
    this.sql.exec(
      "INSERT OR REPLACE INTO icons (account, icon) VALUES (?,?)",
      session.account,
      id,
    );
    changed(session.account, id);
    if (old) await bucket.delete(old.icon);
    return Response.json({ icon: id });
  }
  async session(req: Request) {
    const raw = cookie(req, key(new URL(req.url), "session"));
    if (!raw) return;
    const id = await hash(raw);
    return this.sql
      .exec<{
        id: string;
        name: string;
        expires: number;
        account: string;
        icon: string | null;
      }>(
        "SELECT s.id,a.name,s.expires,s.account,i.icon FROM sessions s JOIN accounts a ON a.id=s.account LEFT JOIN icons i ON i.account=a.id WHERE s.id=? AND s.expires>?",
        id,
        Date.now(),
      )
      .toArray()[0];
  }
  async handle(req: Request, revoke: (id: string) => void) {
    const url = new URL(req.url);
    const action = url.pathname.slice("/api/auth/".length);
    if (action === "session" && req.method === "GET") {
      const session = await this.session(req);
      return Response.json(
        { name: session?.name ?? null, icon: session?.icon },
        {
          status: session ? 200 : 401,
          headers: { "Cache-Control": "no-store" },
        },
      );
    }
    if (
      req.method !== "POST" ||
      req.headers.get("Origin") !== url.origin ||
      req.headers.get("content-type") !== "application/json"
    )
      return fail("不正なリクエストです", 403);
    const headers = new Headers({ "Cache-Control": "no-store" });
    const logout = async () => {
      const old = await this.session(req);
      if (old) {
        this.sql.exec("DELETE FROM sessions WHERE id=?", old.id);
        revoke(old.id);
      }
    };
    if (action === "logout") {
      await logout();
      headers.append("Set-Cookie", set(url, "session", "", 0));
      return Response.json({ ok: true }, { headers });
    }
    try {
      const raw = await req.text();
      if (raw.length > 32768) return fail("入力が長すぎます");
      const body = JSON.parse(raw);
      const rpID = url.hostname;
      if (action === "register" || action === "login") {
        const register = action === "register";
        const name = register ? body.name.normalize("NFKC").trim() : "";
        if (register && !/^[\p{L}\p{M}\p{N}_-]{1,20}$/u.test(name))
          return fail("名前は1〜20文字の文字・数字・_・-で入力してください");
        if (
          register &&
          this.sql.exec("SELECT 1 FROM accounts WHERE name=?", name).toArray()
            .length
        )
          return fail("この名前は使用されています", 409);
        const opts = register
          ? await generateRegistrationOptions({
              rpID,
              rpName: "heimenchat",
              userName: name,
              userDisplayName: name,
              attestationType: "none",
              authenticatorSelection: {
                residentKey: "required",
                userVerification: "required",
              },
            })
          : await generateAuthenticationOptions({
              rpID,
              userVerification: "required",
            });
        const id = token();
        this.sql.exec("DELETE FROM challenges WHERE expires<=?", Date.now());
        this.sql.exec("DELETE FROM sessions WHERE expires<=?", Date.now());
        this.sql.exec(
          "INSERT INTO challenges VALUES (?,?,?,?,?)",
          id,
          opts.challenge,
          name,
          "user" in opts ? opts.user.id : "",
          Date.now() + 300000,
        );
        headers.append("Set-Cookie", set(url, "challenge", id, 300));
        return Response.json(opts, { headers });
      }
      if (action !== "verify") return fail("Not found", 404);
      const id = cookie(req, key(url, "challenge"));
      const c = this.sql
        .exec<{ challenge: string; name: string; handle: string }>(
          "DELETE FROM challenges WHERE id=? AND expires>? RETURNING challenge,name,handle",
          id,
          Date.now(),
        )
        .toArray()[0];
      if (!c) return fail("認証をやり直してください", 401);
      const options = {
        expectedOrigin: url.origin,
        expectedRPID: rpID,
        expectedChallenge: c.challenge,
        requireUserVerification: true,
      };
      let account: string;
      if (c.name) {
        const result = await verifyRegistrationResponse({
          ...options,
          response: body,
        });
        if (!result.verified || !result.registrationInfo)
          return fail("登録できませんでした");
        const cred = result.registrationInfo.credential;
        account = c.handle;
        if (
          !this.sql.exec(
            "INSERT OR IGNORE INTO accounts VALUES (?,?,?,?,?)",
            account,
            c.name,
            cred.id,
            cred.publicKey,
            cred.counter,
          ).rowsWritten
        )
          return fail("この名前またはパスキーは登録済みです", 409);
      } else {
        const user = this.sql
          .exec<{ id: string; publicKey: ArrayBuffer; counter: number }>(
            "SELECT id,publicKey,counter FROM accounts WHERE credential=?",
            body.id,
          )
          .toArray()[0];
        if (!user || body.response.userHandle !== user.id)
          return fail("登録済みのパスキーを選択してください", 401);
        const result = await verifyAuthenticationResponse({
          ...options,
          response: body,
          credential: {
            id: body.id,
            publicKey: new Uint8Array(user.publicKey),
            counter: user.counter,
          },
        });
        if (
          !result.verified ||
          !this.sql.exec(
            "UPDATE accounts SET counter=? WHERE id=? AND counter=?",
            result.authenticationInfo.newCounter,
            user.id,
            user.counter,
          ).rowsWritten
        )
          return fail("認証できませんでした", 401);
        account = user.id;
      }
      await logout();
      const sid = token();
      this.sql.exec(
        "INSERT INTO sessions VALUES (?,?,?)",
        await hash(sid),
        account,
        Date.now() + week * 1000,
      );
      headers.append("Set-Cookie", set(url, "challenge", "", 0));
      headers.append("Set-Cookie", set(url, "session", sid, week));
      return Response.json({ ok: true }, { headers });
    } catch {
      return fail(
        "パスキーを確認できませんでした。もう一度お試しください",
        401,
      );
    }
  }
}
