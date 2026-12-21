// Shared ephemeral freehand ink for one Durable Object room.
// All state is in-memory only; nothing is persisted to storage.
// The owning Durable Object calls handle() for each client message,
// snapshot() to send current state to newly joined clients, and
// leave() when a client disconnects. Broadcasts go through the
// emit callback provided by the caller.

const MAX_STROKES_PER_USER = 20;
const MAX_NUMBERS_PER_STROKE = 4000;
const MAX_BATCH_NUMBERS = 120;
const RATE_LIMIT_PER_SECOND = 15;
const RATE_WINDOW_MS = 1000;
// Room-level bounds keep memory and snapshot size predictable.
const MAX_ROOM_STROKES = 120;
const MAX_ROOM_NUMBERS = 48000;

import {
  DEFAULT_PEN_COLOR,
  DEFAULT_PEN_SIZE,
  penColorOf,
  penSizeOf,
} from "./pen-style";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Stroke = {
  owner: string;
  key: string;
  points: number[];
  done: boolean;
  size: number;
  color: string;
};

type UserInk = {
  strokes: Map<string, Stroke>;
  order: string[];
  windowStart: number;
  batchCount: number;
};

export class Ink {
  private users = new Map<string, UserInk>();
  private roomOrder: { owner: string; key: string }[] = [];
  private roomNumbers = 0;

  handle(owner: string, m: any, emit: (value: unknown) => void): void {
    if (!m || typeof m !== "object" || typeof owner !== "string") return;
    if (m.type === "ink") this.handleInk(owner, m, emit);
    else if (m.type === "undo") this.handleUndo(owner, m, emit);
  }

  snapshot(): {
    inkSnapshot: Array<{
      owner: string;
      key: string;
      points: number[];
      done: boolean;
      size: number;
      color: string;
    }>;
  } {
    const inkSnapshot: Array<{
      owner: string;
      key: string;
      points: number[];
      done: boolean;
      size: number;
      color: string;
    }> = [];
    for (const user of this.users.values()) {
      for (const stroke of user.strokes.values()) {
        inkSnapshot.push({
          owner: stroke.owner,
          key: stroke.key,
          points: [...stroke.points],
          done: stroke.done,
          size: stroke.size,
          color: stroke.color,
        });
      }
    }
    return { inkSnapshot };
  }

  leave(owner: string, emit: (value: unknown) => void): void {
    const user = this.users.get(owner);
    if (!user) return;
    for (const key of user.order) {
      const stroke = user.strokes.get(key);
      if (stroke) this.roomNumbers -= stroke.points.length;
      this.removeFromRoomOrder(owner, key);
      emit({ erase: { owner, key } });
    }
    this.users.delete(owner);
  }

  private handleInk(
    owner: string,
    m: any,
    emit: (value: unknown) => void,
  ): void {
    const user = this.users.get(owner) ?? this.createUser(owner);
    const now = Date.now();

    // Fixed-window rate limit: ~15 batches per second per user.
    if (now - user.windowStart >= RATE_WINDOW_MS) {
      user.windowStart = now;
      user.batchCount = 0;
    }
    if (user.batchCount >= RATE_LIMIT_PER_SECOND) return;
    user.batchCount++;

    // Validate stroke key.
    if (typeof m.key !== "string" || !UUID_RE.test(m.key)) return;
    const key = m.key;

    // Validate points: flat array of finite numbers, even length, capped.
    if (!Array.isArray(m.points)) return;
    const points: number[] = m.points;
    if (points.length > MAX_BATCH_NUMBERS) return;
    if (points.length % 2 !== 0) return;
    for (const n of points) {
      if (typeof n !== "number" || !Number.isFinite(n)) return;
    }

    const done = m.done === true;
    // Style fields are whitelisted against the shared palette; anything
    // absent or unknown falls back to the default. The style is fixed when
    // the stroke is created, so later batches cannot restyle it.
    const size = penSizeOf(m.size) ?? DEFAULT_PEN_SIZE;
    const color = penColorOf(m.color) ?? DEFAULT_PEN_COLOR;

    // Allow empty batches only when finalizing (done: true).
    // Reject before any state mutation so no empty stroke is persisted.
    if (points.length === 0 && !done) return;

    let stroke = user.strokes.get(key);
    if (!stroke) {
      // New stroke: enforce per-user cap by evicting the oldest.
      if (user.strokes.size >= MAX_STROKES_PER_USER) {
        const oldest = user.order[0];
        if (oldest) this.evict(owner, oldest, emit);
      }
      this.enforceRoomLimits(emit);
      stroke = { owner, key, points: [], done: false, size, color };
      user.strokes.set(key, stroke);
      user.order.push(key);
      this.roomOrder.push({ owner, key });
    }

    // Enforce per-stroke numbers cap.
    if (stroke.points.length + points.length > MAX_NUMBERS_PER_STROKE) return;

    stroke.points.push(...points);
    stroke.done = done;
    this.roomNumbers += points.length;

    emit({
      ink: {
        owner,
        key,
        points,
        done,
        size: stroke.size,
        color: stroke.color,
      },
    });
    this.enforceRoomLimits(emit);
  }

  private handleUndo(
    owner: string,
    m: any,
    emit: (value: unknown) => void,
  ): void {
    if (typeof m.key !== "string" || !UUID_RE.test(m.key)) return;
    const user = this.users.get(owner);
    if (!user) return;
    // Only the owner's own strokes can be undone; strokes are namespaced
    // per user, so another user's stroke with the same key is unreachable.
    if (!user.strokes.has(m.key)) return;
    this.evict(owner, m.key, emit);
  }

  private evict(owner: string, key: string, emit: (value: unknown) => void) {
    const user = this.users.get(owner);
    if (!user) return;
    const stroke = user.strokes.get(key);
    if (!stroke) return;
    user.strokes.delete(key);
    const idx = user.order.indexOf(key);
    if (idx >= 0) user.order.splice(idx, 1);
    this.roomNumbers -= stroke.points.length;
    this.removeFromRoomOrder(owner, key);
    emit({ erase: { owner, key } });
  }

  private enforceRoomLimits(emit: (value: unknown) => void): void {
    while (
      this.roomOrder.length > MAX_ROOM_STROKES ||
      this.roomNumbers > MAX_ROOM_NUMBERS
    ) {
      const oldest = this.roomOrder[0];
      if (!oldest) break;
      this.evict(oldest.owner, oldest.key, emit);
    }
  }

  private removeFromRoomOrder(owner: string, key: string): void {
    const idx = this.roomOrder.findIndex(
      (s) => s.owner === owner && s.key === key,
    );
    if (idx >= 0) this.roomOrder.splice(idx, 1);
  }

  private createUser(owner: string): UserInk {
    const user: UserInk = {
      strokes: new Map(),
      order: [],
      windowStart: 0,
      batchCount: 0,
    };
    this.users.set(owner, user);
    return user;
  }
}
