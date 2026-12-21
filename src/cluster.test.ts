import { expect, it } from "vitest";
import { clusterAvatars, type ClusterPoint } from "./cluster";

const R = 40;
const none = new Set<string>();

function pts(...entries: [string, number, number][]): ClusterPoint[] {
  return entries.map(([id, x, y]) => ({ id, x, y }));
}

it("returns nothing for empty input", () => {
  expect(clusterAvatars([], R, none)).toEqual({
    clusters: [],
    individuals: [],
  });
});

it("keeps a single point as an individual", () => {
  const result = clusterAvatars(pts(["a", 0, 0]), R, none);
  expect(result.clusters).toEqual([]);
  expect(result.individuals).toEqual(["a"]);
});

it("clusters two overlapping points into one group at their centroid", () => {
  const result = clusterAvatars(pts(["a", 0, 0], ["b", 30, 0]), R, none);
  expect(result.individuals).toEqual([]);
  expect(result.clusters).toHaveLength(1);
  expect(result.clusters[0].ids).toEqual(["a", "b"]);
  expect(result.clusters[0].key).toBe("a,b");
  expect(result.clusters[0].x).toBe(15);
  expect(result.clusters[0].y).toBe(0);
});

it("keeps distant points as separate individuals", () => {
  const result = clusterAvatars(pts(["a", 0, 0], ["b", 100, 0]), R, none);
  expect(result.clusters).toEqual([]);
  expect(result.individuals).toEqual(["a", "b"]);
});

it("groups transitive chains: A near B, B near C, A far from C", () => {
  const result = clusterAvatars(
    pts(["a", 0, 0], ["b", 30, 0], ["c", 60, 0]),
    R,
    none,
  );
  expect(result.clusters).toHaveLength(1);
  expect(result.clusters[0].ids).toEqual(["a", "b", "c"]);
  expect(result.individuals).toEqual([]);
});

it("forms multiple independent clusters", () => {
  const result = clusterAvatars(
    pts(
      ["a", 0, 0],
      ["b", 20, 0],
      ["c", 500, 500],
      ["d", 520, 500],
      ["e", 1000, 0],
    ),
    R,
    none,
  );
  expect(result.clusters).toHaveLength(2);
  expect(result.clusters[0].ids).toEqual(["a", "b"]);
  expect(result.clusters[1].ids).toEqual(["c", "d"]);
  expect(result.individuals).toEqual(["e"]);
});

it("never clusters points in keepIndividual", () => {
  const keep = new Set(["a", "c"]);
  const result = clusterAvatars(
    pts(["a", 0, 0], ["b", 10, 0], ["c", 20, 0], ["d", 30, 0]),
    R,
    keep,
  );
  // a and c stay individual; b and d are within radius of each other.
  expect(result.individuals).toContain("a");
  expect(result.individuals).toContain("c");
  const clustered = result.clusters.flatMap((c) => c.ids);
  expect(clustered).not.toContain("a");
  expect(clustered).not.toContain("c");
});

it("keeps all points individual when every ID is protected", () => {
  const keep = new Set(["a", "b", "c"]);
  const result = clusterAvatars(
    pts(["a", 0, 0], ["b", 10, 10], ["c", 20, 20]),
    R,
    keep,
  );
  expect(result.clusters).toEqual([]);
  expect(result.individuals).toEqual(["a", "b", "c"]);
});

it("is deterministic regardless of input order", () => {
  const forward = pts(["a", 0, 0], ["b", 20, 0], ["c", 40, 0], ["d", 500, 500]);
  const reversed = [...forward].reverse();
  const shuffled = [forward[2], forward[0], forward[3], forward[1]];
  const a = clusterAvatars(forward, R, none);
  const b = clusterAvatars(reversed, R, none);
  const c = clusterAvatars(shuffled, R, none);
  expect(a).toEqual(b);
  expect(a).toEqual(c);
});

it("produces stable cluster keys across calls with same membership", () => {
  const points = pts(["x", 0, 0], ["y", 15, 0], ["z", 30, 0]);
  const first = clusterAvatars(points, R, none);
  const second = clusterAvatars(points, R, none);
  expect(first.clusters[0]?.key).toBe(second.clusters[0]?.key);
  expect(first.clusters[0]?.key).toBe("x,y,z");
});

it("handles points on grid cell boundaries correctly", () => {
  // Points exactly `radius` apart on a cell boundary should still cluster.
  const result = clusterAvatars(pts(["a", 0, 0], ["b", R, 0]), R, none);
  expect(result.clusters).toHaveLength(1);
  expect(result.clusters[0].ids).toEqual(["a", "b"]);
});

it("does not cluster points just beyond radius", () => {
  const result = clusterAvatars(pts(["a", 0, 0], ["b", R + 1, 0]), R, none);
  expect(result.clusters).toEqual([]);
  expect(result.individuals).toEqual(["a", "b"]);
});

it("computes centroid as the mean of member positions", () => {
  // All three points are within radius R of each other (directly or
  // transitively) so they form a single cluster. Sum of x = 60, sum of
  // y = 40, giving centroid (20, 40/3).
  const result = clusterAvatars(
    pts(["a", 0, 10], ["b", 20, 20], ["c", 40, 10]),
    R,
    none,
  );
  expect(result.clusters).toHaveLength(1);
  expect(result.clusters[0].x).toBeCloseTo(20);
  expect(result.clusters[0].y).toBeCloseTo(40 / 3);
});

it("sorts cluster IDs and clusters by key for stable output", () => {
  const result = clusterAvatars(
    pts(["z", 0, 0], ["y", 10, 0], ["x", 500, 500], ["w", 510, 500]),
    R,
    none,
  );
  // Within each cluster, IDs are sorted: "w" < "x" and "y" < "z".
  // Clusters are sorted by key: "w,x" < "y,z".
  expect(result.clusters).toHaveLength(2);
  expect(result.clusters[0].key).toBe("w,x");
  expect(result.clusters[0].ids).toEqual(["w", "x"]);
  expect(result.clusters[1].key).toBe("y,z");
  expect(result.clusters[1].ids).toEqual(["y", "z"]);
});
