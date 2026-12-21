import { expect, it, vi, beforeEach, afterEach } from "vitest";
import { Ink } from "./ink.server";
import { DEFAULT_PEN_COLOR, DEFAULT_PEN_SIZE } from "./pen-style";

const UUID_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const UUID_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const UUID_C = "cccccccc-cccc-cccc-cccc-cccccccccccc";

function collect() {
  const events: any[] = [];
  const emit = (v: unknown) => events.push(v);
  return { events, emit };
}

function inkMsg(key: string, points: number[], done = false) {
  return { type: "ink", key, points, done };
}

let now = 1_000_000;
beforeEach(() => {
  now = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

it("broadcasts incremental ink batches and accumulates points", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle("alice", inkMsg(UUID_A, [1, 2, 3, 4]), emit);
  ink.handle("alice", inkMsg(UUID_A, [5, 6], true), emit);
  expect(events).toEqual([
    {
      ink: {
        owner: "alice",
        key: UUID_A,
        points: [1, 2, 3, 4],
        done: false,
        size: DEFAULT_PEN_SIZE,
        color: DEFAULT_PEN_COLOR,
      },
    },
    {
      ink: {
        owner: "alice",
        key: UUID_A,
        points: [5, 6],
        done: true,
        size: DEFAULT_PEN_SIZE,
        color: DEFAULT_PEN_COLOR,
      },
    },
  ]);
  const snap = ink.snapshot();
  expect(snap.inkSnapshot).toEqual([
    {
      owner: "alice",
      key: UUID_A,
      points: [1, 2, 3, 4, 5, 6],
      done: true,
      size: DEFAULT_PEN_SIZE,
      color: DEFAULT_PEN_COLOR,
    },
  ]);
});

it("fixes the pen style at stroke creation and falls back to defaults", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle(
    "alice",
    {
      type: "ink",
      key: UUID_A,
      points: [1, 2],
      done: false,
      size: 12,
      color: "#f43f5e",
    },
    emit,
  );
  // Later batches without style fields keep the created stroke's style.
  ink.handle("alice", inkMsg(UUID_A, [3, 4], true), emit);
  expect(events).toEqual([
    {
      ink: {
        owner: "alice",
        key: UUID_A,
        points: [1, 2],
        done: false,
        size: 12,
        color: "#f43f5e",
      },
    },
    {
      ink: {
        owner: "alice",
        key: UUID_A,
        points: [3, 4],
        done: true,
        size: 12,
        color: "#f43f5e",
      },
    },
  ]);
  // Unknown sizes and colors fall back to the defaults instead of leaking.
  ink.handle(
    "alice",
    {
      type: "ink",
      key: UUID_B,
      points: [5, 6],
      done: true,
      size: 99,
      color: "javascript:alert(1)",
    },
    emit,
  );
  const last = events.at(-1)!.ink;
  expect(last.size).toBe(DEFAULT_PEN_SIZE);
  expect(last.color).toBe(DEFAULT_PEN_COLOR);
  const snap = ink.snapshot().inkSnapshot;
  expect(snap.find((x) => x.key === UUID_A)).toMatchObject({
    size: 12,
    color: "#f43f5e",
  });
  expect(snap.find((x) => x.key === UUID_B)).toMatchObject({
    size: DEFAULT_PEN_SIZE,
    color: DEFAULT_PEN_COLOR,
  });
});

it("allows an empty done batch to finalize a stroke", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle("alice", inkMsg(UUID_A, [1, 2]), emit);
  ink.handle("alice", inkMsg(UUID_A, [], true), emit);
  expect(events).toHaveLength(2);
  expect(events[1]).toEqual({
    ink: {
      owner: "alice",
      key: UUID_A,
      points: [],
      done: true,
      size: DEFAULT_PEN_SIZE,
      color: DEFAULT_PEN_COLOR,
    },
  });
  expect(ink.snapshot().inkSnapshot[0].done).toBe(true);
});

it("rejects an empty non-done batch on a new stroke", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle("alice", inkMsg(UUID_A, [], false), emit);
  expect(events).toHaveLength(0);
  expect(ink.snapshot().inkSnapshot).toHaveLength(0);
});

it("undoes only the owner's own stroke", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle("alice", inkMsg(UUID_A, [1, 2], true), emit);
  ink.handle("bob", inkMsg(UUID_B, [3, 4], true), emit);
  events.length = 0;
  // Bob tries to undo Alice's stroke — must be a no-op.
  ink.handle("bob", { type: "undo", key: UUID_A }, emit);
  expect(events).toHaveLength(0);
  expect(ink.snapshot().inkSnapshot).toHaveLength(2);
  // Alice undoes her own stroke.
  ink.handle("alice", { type: "undo", key: UUID_A }, emit);
  expect(events).toEqual([{ erase: { owner: "alice", key: UUID_A } }]);
  const snap = ink.snapshot();
  expect(snap.inkSnapshot).toEqual([
    {
      owner: "bob",
      key: UUID_B,
      points: [3, 4],
      done: true,
      size: DEFAULT_PEN_SIZE,
      color: DEFAULT_PEN_COLOR,
    },
  ]);
});

it("ignores undo for unknown keys and invalid key formats", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle("alice", inkMsg(UUID_A, [1, 2], true), emit);
  events.length = 0;
  ink.handle("alice", { type: "undo", key: UUID_B }, emit);
  ink.handle("alice", { type: "undo", key: "not-a-uuid" }, emit);
  ink.handle("alice", { type: "undo", key: 42 }, emit);
  expect(events).toHaveLength(0);
  expect(ink.snapshot().inkSnapshot).toHaveLength(1);
});

it("caps strokes per user at 20, evicting the oldest", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  const keys = Array.from({ length: 21 }, (_, i) =>
    `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`,
  );
  for (const k of keys) {
    now += 100; // stay under rate limit
    ink.handle("alice", inkMsg(k, [1, 2], true), emit);
  }
  const snap = ink.snapshot();
  expect(snap.inkSnapshot).toHaveLength(20);
  // The first stroke was evicted.
  expect(snap.inkSnapshot[0].key).toBe(keys[1]);
  // An erase was broadcast for the evicted stroke.
  const erases = events.filter((e) => e.erase);
  expect(erases).toEqual([{ erase: { owner: "alice", key: keys[0] } }]);
});

it("caps numbers per stroke at 4000", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  // Fill up to 4000 numbers (within batch limit of 120 per message).
  const chunk = new Array(120).fill(0).map((_, i) => i);
  for (let i = 0; i < 33; i++) {
    ink.handle("alice", inkMsg(UUID_A, chunk), emit);
    now += 100; // stay under rate limit
  }
  // 33 * 120 = 3960 numbers so far. Next batch of 120 would exceed 4000.
  const before = events.length;
  ink.handle("alice", inkMsg(UUID_A, chunk), emit);
  expect(events.length).toBe(before); // rejected
  expect(ink.snapshot().inkSnapshot[0].points).toHaveLength(3960);
  // A smaller batch that fits is accepted.
  ink.handle("alice", inkMsg(UUID_A, [1, 2, 3, 4]), emit);
  expect(ink.snapshot().inkSnapshot[0].points).toHaveLength(3964);
});

it("rejects batches larger than 120 numbers", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  const big = new Array(122).fill(0);
  ink.handle("alice", inkMsg(UUID_A, big), emit);
  expect(events).toHaveLength(0);
  expect(ink.snapshot().inkSnapshot).toHaveLength(0);
});

it("rejects odd-length, non-finite, and non-array points", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle("alice", inkMsg(UUID_A, [1, 2, 3]), emit); // odd length
  ink.handle("alice", inkMsg(UUID_A, [1, NaN]), emit); // NaN
  ink.handle("alice", inkMsg(UUID_A, [1, Infinity]), emit); // Infinity
  ink.handle("alice", inkMsg(UUID_A, [1, "x" as any]), emit); // wrong type
  ink.handle("alice", { type: "ink", key: UUID_A, points: "nope" }, emit);
  ink.handle("alice", { type: "ink", key: "bad", points: [1, 2] }, emit);
  expect(events).toHaveLength(0);
  expect(ink.snapshot().inkSnapshot).toHaveLength(0);
});

it("rate limits to 15 batches per second per user", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  for (let i = 0; i < 20; i++) {
    ink.handle("alice", inkMsg(UUID_A, [i, i]), emit);
  }
  // Only the first 15 within the same window are accepted.
  expect(events).toHaveLength(15);
  // After the window elapses, more are accepted.
  now += 1001;
  ink.handle("alice", inkMsg(UUID_A, [99, 99]), emit);
  expect(events).toHaveLength(16);
  // Rate limit is per-user: bob is unaffected by alice's limit.
  const { events: bobEvents, emit: bobEmit } = collect();
  ink.handle("bob", inkMsg(UUID_B, [1, 2]), bobEmit);
  expect(bobEvents).toHaveLength(1);
});

it("leave removes all of a user's strokes and broadcasts erases", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle("alice", inkMsg(UUID_A, [1, 2], true), emit);
  ink.handle("alice", inkMsg(UUID_B, [3, 4], true), emit);
  ink.handle("bob", inkMsg(UUID_C, [5, 6], true), emit);
  events.length = 0;
  ink.leave("alice", emit);
  expect(events).toEqual([
    { erase: { owner: "alice", key: UUID_A } },
    { erase: { owner: "alice", key: UUID_B } },
  ]);
  const snap = ink.snapshot();
  expect(snap.inkSnapshot).toEqual([
    {
      owner: "bob",
      key: UUID_C,
      points: [5, 6],
      done: true,
      size: DEFAULT_PEN_SIZE,
      color: DEFAULT_PEN_COLOR,
    },
  ]);
  // Leaving again is a no-op.
  events.length = 0;
  ink.leave("alice", emit);
  expect(events).toHaveLength(0);
});

it("evicts oldest strokes when room limits are exceeded", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  // Fill the room beyond MAX_ROOM_STROKES (120) using many users.
  // Each user can have up to 20 strokes; use 7 users to exceed 120.
  const users = ["u0", "u1", "u2", "u3", "u4", "u5", "u6"];
  let keyCounter = 0;
  const nextKey = () =>
    `00000000-0000-0000-0000-${String(keyCounter++).padStart(12, "0")}`;
  for (const u of users) {
    for (let i = 0; i < 20; i++) {
      now += 100; // avoid rate limit
      ink.handle(u, inkMsg(nextKey(), [1, 2], true), emit);
    }
  }
  const snap = ink.snapshot();
  // Room is capped at 120 strokes.
  expect(snap.inkSnapshot.length).toBeLessThanOrEqual(120);
  // Erase events were broadcast for evicted strokes.
  const erases = events.filter((e) => e.erase);
  expect(erases.length).toBeGreaterThan(0);
});

it("snapshot returns a copy, not live references", () => {
  const ink = new Ink();
  const { emit } = collect();
  ink.handle("alice", inkMsg(UUID_A, [1, 2], true), emit);
  const snap1 = ink.snapshot();
  ink.handle("alice", inkMsg(UUID_A, [3, 4], true), emit);
  // The first snapshot is unaffected by later mutations.
  expect(snap1.inkSnapshot[0].points).toEqual([1, 2]);
  expect(ink.snapshot().inkSnapshot[0].points).toEqual([1, 2, 3, 4]);
});

it("ignores malformed messages silently", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle("alice", null, emit);
  ink.handle("alice", undefined, emit);
  ink.handle("alice", "string", emit);
  ink.handle("alice", 42, emit);
  ink.handle("alice", { type: "unknown" }, emit);
  ink.handle("alice", {}, emit);
  expect(events).toHaveLength(0);
  expect(ink.snapshot().inkSnapshot).toHaveLength(0);
});

it("same stroke key from different owners are independent", () => {
  const ink = new Ink();
  const { events, emit } = collect();
  ink.handle("alice", inkMsg(UUID_A, [1, 2], true), emit);
  ink.handle("bob", inkMsg(UUID_A, [3, 4], true), emit);
  const snap = ink.snapshot();
  expect(snap.inkSnapshot).toHaveLength(2);
  // Alice undoes her own; bob's stroke with the same key survives.
  events.length = 0;
  ink.handle("alice", { type: "undo", key: UUID_A }, emit);
  expect(events).toEqual([{ erase: { owner: "alice", key: UUID_A } }]);
  expect(ink.snapshot().inkSnapshot).toEqual([
    {
      owner: "bob",
      key: UUID_A,
      points: [3, 4],
      done: true,
      size: DEFAULT_PEN_SIZE,
      color: DEFAULT_PEN_COLOR,
    },
  ]);
});
