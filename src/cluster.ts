export type ClusterPoint = { id: string; x: number; y: number };

export type Cluster = {
  /** Stable identity: sorted member IDs joined. Reused across frames. */
  key: string;
  ids: string[];
  /** Centroid in the same coordinate space as the input points. */
  x: number;
  y: number;
};

export type ClusterResult = {
  clusters: Cluster[];
  individuals: string[];
};

/**
 * Groups points that lie within `radius` of each other into clusters.
 * Operates in screen space: callers pass positions already scaled by zoom.
 * Uses a uniform grid for O(n) neighbor lookup and union-find for
 * connected components, so chains (A near B, B near C) cluster together.
 * Points whose IDs are in `keepIndividual` are never clustered.
 * The result is deterministic: same input always produces same output.
 */
export function clusterAvatars(
  points: ClusterPoint[],
  radius: number,
  keepIndividual: ReadonlySet<string>,
): ClusterResult {
  const individuals: string[] = [];
  const eligible: ClusterPoint[] = [];
  for (const p of points) {
    if (keepIndividual.has(p.id)) individuals.push(p.id);
    else eligible.push(p);
  }
  if (eligible.length < 2) {
    for (const p of eligible) individuals.push(p.id);
    individuals.sort();
    return { clusters: [], individuals };
  }

  // Uniform grid with cell size = radius. Any two points within `radius`
  // are guaranteed to share a cell or sit in adjacent cells.
  // Cell coordinates are offset by 32768 to keep keys positive and unique
  // across the full range of realistic screen-space grid coordinates.
  const grid = new Map<number, ClusterPoint[]>();
  const cellKey = (cx: number, cy: number) =>
    (cx + 32768) * 65536 + (cy + 32768);
  for (const p of eligible) {
    const k = cellKey(Math.floor(p.x / radius), Math.floor(p.y / radius));
    const cell = grid.get(k);
    if (cell) cell.push(p);
    else grid.set(k, [p]);
  }

  // Union-find over eligible point IDs.
  const parent = new Map<string, string>();
  for (const p of eligible) parent.set(p.id, p.id);
  function find(id: string): string {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cur = id;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur)!;
      parent.set(cur, root);
      cur = next;
    }
    return root;
  }

  const radiusSq = radius * radius;
  for (const p of eligible) {
    const cx = Math.floor(p.x / radius);
    const cy = Math.floor(p.y / radius);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const cell = grid.get(cellKey(cx + dx, cy + dy));
        if (!cell) continue;
        for (const q of cell) {
          // Process each unordered pair once, in deterministic ID order.
          if (q.id <= p.id) continue;
          const ddx = q.x - p.x;
          const ddy = q.y - p.y;
          if (ddx * ddx + ddy * ddy > radiusSq) continue;
          const ra = find(p.id);
          const rb = find(q.id);
          if (ra !== rb) parent.set(ra, rb);
        }
      }
    }
  }

  const groups = new Map<string, ClusterPoint[]>();
  for (const p of eligible) {
    const root = find(p.id);
    const group = groups.get(root);
    if (group) group.push(p);
    else groups.set(root, [p]);
  }

  const clusters: Cluster[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) {
      individuals.push(members[0].id);
      continue;
    }
    members.sort((a, b) => (a.id < b.id ? -1 : 1));
    const ids = members.map((m) => m.id);
    let sx = 0;
    let sy = 0;
    for (const m of members) {
      sx += m.x;
      sy += m.y;
    }
    clusters.push({
      key: ids.join(","),
      ids,
      x: sx / members.length,
      y: sy / members.length,
    });
  }
  clusters.sort((a, b) => (a.key < b.key ? -1 : 1));
  individuals.sort();
  return { clusters, individuals };
}
