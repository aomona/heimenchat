import { Accounts } from "./auth.server";
import start from "@tanstack/react-start/server-entry";
import type * as CF from "@cloudflare/workers-types";
import { clamp, sound, type Person } from "./model";
type Env = {
  SPACES: CF.DurableObjectNamespace;
  SFU_APP_ID?: string;
  SFU_APP_SECRET?: string;
};
type Socket = CF.WebSocket;
type Guest = Person & {
  authId: string;
  expires: number;
  session?: string;
  near: string[];
  move: number;
  chat: number;
  join: number;
  cancelled?: boolean;
};
declare const WebSocketPair: typeof CF.WebSocketPair;
export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url);
    const isLocal = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.hostname !== "heimenchat.aomona.workers.dev" && !isLocal)
      return new Response(null, { status: 403 });
    const space = () => env.SPACES.get(env.SPACES.idFromName("広場 01"));
    if (url.pathname === "/ws" || url.pathname.startsWith("/api/auth/")) {
      if (
        url.pathname === "/ws" &&
        (req.headers.get("Origin") !== url.origin ||
          req.headers.get("Upgrade")?.toLowerCase() !== "websocket")
      )
        return new Response(null, { status: 403 });
      return space().fetch(req as unknown as CF.Request);
    }
    if (url.pathname === "/") {
      const check = await space().fetch(
        new URL("/api/auth/session", url).href,
        { headers: { cookie: req.headers.get("cookie") ?? "" } },
      );
      if (!check.ok)
        return new Response(null, {
          status: 302,
          headers: { Location: "/login", "Cache-Control": "no-store" },
        });
    }
    return start.fetch(req);
  },
};
function person({ id, name, x, y, hear, speak, live }: Guest): Person {
  return { id, name, x, y, hear, speak, live };
}
function send(ws: Socket, data: unknown) {
  if (ws.readyState === 1) ws.send(JSON.stringify(data));
}
export class Space {
  accounts: Accounts;
  users = new Map<Socket, Guest>();
  dirty = new Set<Guest>();
  busy = new Set<Socket>();
  constructor(
    private ctx: CF.DurableObjectState,
    private env: Env,
  ) {
    this.accounts = new Accounts(ctx.storage.sql);
    for (const ws of ctx.getWebSockets()) {
      const g = ws.deserializeAttachment() as Guest;
      if (g.authId && g.expires > Date.now()) this.users.set(ws, g);
      else ws.close(4001, "Sign in required");
    }
  }
  async alarm() {
    let next = Infinity;
    for (const [ws, g] of this.users) {
      if (g.expires <= Date.now()) {
        ws.close(4001, "Expired");
        this.webSocketClose(ws, 4001, "");
      } else next = Math.min(next, g.expires);
    }
    if (Number.isFinite(next)) await this.ctx.storage.setAlarm(next);
  }
  async fetch(req: Request) {
    if (new URL(req.url).pathname !== "/ws")
      return this.accounts.handle(req, (id) => {
        for (const [ws, g] of this.users)
          if (g.authId === id) {
            ws.close(4001, "Signed out");
            this.webSocketClose(ws, 4001, "");
          }
      });
    const user = await this.accounts.session(req);
    if (!user) return new Response(null, { status: 401 });
    if (this.users.size >= 20) return new Response("Full", { status: 503 });
    const [client, ws] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(ws);
    const id = crypto.randomUUID();
    const slots = Array.from({ length: 35 }, (_, i) => ({
      x: 100 + (i % 7) * 100,
      y: 80 + Math.floor(i / 7) * 80,
    }));
    const free = slots.filter((pos) =>
      Array.from(this.users.values()).every(
        (p) => Math.hypot(p.x - pos.x, p.y - pos.y) >= 80,
      ),
    );
    const spawn =
      free.find((p) => p.x === 400 && p.y === 240) ??
      free[Math.floor(Math.random() * free.length)] ??
      slots[17];
    const g: Guest = {
      id,
      name: user.name,
      authId: user.id,
      expires: user.expires,
      ...spawn,
      hear: 180,
      speak: 140,
      live: false,
      near: [],
      move: 0,
      chat: 0,
      join: 0,
    };
    this.users.set(ws, g);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > g.expires)
      await this.ctx.storage.setAlarm(g.expires);
    ws.serializeAttachment(g);
    send(ws, {
      id,
      voice: !!(this.env.SFU_APP_ID && this.env.SFU_APP_SECRET),
      people: Array.from(this.users.values(), person),
    });
    this.all({ people: [person(g)] });
    return new Response(null, {
      status: 101,
      webSocket: client,
    } as ResponseInit);
  }
  all(data: unknown) {
    for (const ws of this.users.keys()) send(ws, data);
  }
  update(g?: Guest) {
    if (!this.dirty.size)
      setTimeout(() => {
        if (this.dirty.size)
          this.all({ people: Array.from(this.dirty, person) });
        this.dirty.clear();
        for (const [ws, a] of this.users) {
          if (!a.live) continue;
          const next = Array.from(this.users.values())
            .filter(
              (b) => a !== b && sound(a, b, a.near.includes(b.id)).subscribe,
            )
            .map((b) => b.id)
            .sort();
          if (next.join() != a.near.join()) {
            a.near = next;
            ws.serializeAttachment(a);
            send(ws, { near: next });
          }
        }
      }, 66);
    if (g) this.dirty.add(g);
  }
  webSocketClose(ws: Socket, code: number, reason: string) {
    const g = this.users.get(ws);
    if (!g) return;
    this.users.delete(ws);
    this.dirty.delete(g);
    this.all({ left: g.id });
    this.update();
    if (ws.readyState === 2) ws.close(1000, "");
  }
  webSocketError(ws: Socket) {
    this.webSocketClose(ws, 1011, "error");
  }
  async webSocketMessage(ws: Socket, raw: string | ArrayBuffer) {
    const g = this.users.get(ws);
    if (!g || typeof raw !== "string" || raw.length > 64000) return;
    const now = Date.now();
    if (!g.authId || g.expires <= now) {
      ws.close(4001, "Expired");
      return;
    }
    try {
      const m = JSON.parse(raw);
      if (m.type === "move" && now - g.move >= 40) {
        const x = clamp(m.x, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER),
          y = clamp(m.y, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER);
        Object.assign(g, { x, y, move: now });
        this.update(g);
      } else if (m.type === "range") {
        const speak = clamp(m.speak, 360, 40),
          hear = clamp(m.hear, 360, 40);
        Object.assign(g, { speak, hear });
        this.update(g);
      } else if (m.type === "chat" && typeof m.text === "string") {
        if (m.draft && m.text && now - g.chat < 45) return;
        g.chat = now;
        this.all({
          bubble: g.id,
          text: m.text.slice(0, 160),
          draft: m.draft === true,
        });
        return;
      } else if (m.type === "off") {
        g.cancelled = true;
        g.live = false;
        g.near = [];
        delete g.session;
        this.update(g);
      } else if (
        m.type === "rtc" &&
        this.env.SFU_APP_SECRET &&
        !this.busy.has(ws)
      ) {
        this.busy.add(ws);
        try {
          let result;
          if (
            m.op === "publish" &&
            !g.session &&
            now - Math.abs(g.join) > 3000
          ) {
            g.cancelled = false;
            g.join = now;
            const version = g.join;
            const { sessionId } = await this.api("new");
            if (
              g.cancelled ||
              !sessionId ||
              version !== g.join ||
              !this.users.has(ws)
            )
              return;
            g.session = sessionId;
            result = await this.api(sessionId + "/tracks/new", {
              sessionDescription: { type: "offer", sdp: m.sdp },
              tracks: [{ location: "local", mid: "0", trackName: "mic" }],
            });
            if (
              g.session !== sessionId ||
              version !== g.join ||
              !this.users.has(ws)
            )
              return;
            g.live = true;
            this.update(g);
          } else if (g.live && g.session) {
            const path = g.session + "/";
            if (m.op === "pull") {
              const b = Array.from(this.users.values()).find(
                (b) => b.id === m.id,
              );
              if (
                !b?.session ||
                !g.near.includes(b.id) ||
                !sound(g, b, true).subscribe
              )
                result = { skip: true };
              else
                result = await this.api(path + "tracks/new", {
                  tracks: [
                    {
                      location: "remote",
                      sessionId: b.session,
                      trackName: "mic",
                    },
                  ],
                });
            } else if (m.op === "answer")
              result = await this.api(
                path + "renegotiate",
                { sessionDescription: { type: "answer", sdp: m.sdp } },
                "PUT",
              );
            else if (
              m.op === "drop" &&
              typeof m.mid === "string" &&
              /^\d+$/.test(m.mid) &&
              Number(m.mid) > 0
            )
              result = await this.api(
                path + "tracks/close",
                { tracks: [{ mid: m.mid }], force: true },
                "PUT",
              );
          }
          send(ws, { reply: result ?? null });
        } finally {
          this.busy.delete(ws);
        }
      }
      ws.serializeAttachment(g);
    } catch {
      send(ws, { reply: null });
    }
  }
  async api(path: string, body?: unknown, method = "POST") {
    const r = await fetch(
      "https://rtc.live.cloudflare.com/v1/apps/" +
        this.env.SFU_APP_ID +
        "/sessions/" +
        path,
      {
        method,
        headers: {
          Authorization: "Bearer " + this.env.SFU_APP_SECRET,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    if (!r.ok) throw Error();
    const data = (await r.json()) as {
      sessionId: string;
      errorCode?: string;
      tracks?: { errorCode?: string }[];
    };
    if (data.errorCode || data.tracks?.some((t) => t.errorCode)) throw Error();
    return data;
  }
}
