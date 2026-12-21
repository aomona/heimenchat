import { createCamera, type CameraView } from "./camera";
import { Motion, type Point } from "./motion";
import {
  Application,
  Graphics,
  Container,
  Text,
  Sprite,
  Texture,
} from "pixi.js";
import type { Person } from "./model";
import { clusterAvatars, type ClusterPoint } from "./cluster";

// Zoom hysteresis: clustering engages below CLUSTER_ENTER_Z and disengages
// above CLUSTER_EXIT_Z, preventing flicker near the threshold.
const CLUSTER_ENTER_Z = 0.5;
const CLUSTER_EXIT_Z = 0.68;
// Screen-space distance (px) below which two avatars merge. Individual
// avatars render at 40px diameter on screen; 46 adds a small margin.
const CLUSTER_RADIUS = 46;

type AvatarTextureResult = {
  texture: Texture;
  bitmap?: ImageBitmap;
};

type AvatarCacheEntry = {
  promise: Promise<AvatarTextureResult>;
  users: number;
  cached: boolean;
  result?: AvatarTextureResult;
  disposeWhenSettled: boolean;
  disposed: boolean;
};

const AVATAR_TEXTURE_CACHE_LIMIT = 64;
const avatarTextureCache = new Map<string, AvatarCacheEntry>();

function disposeAvatarTexture(entry: AvatarCacheEntry) {
  entry.disposeWhenSettled = true;
  const result = entry.result;
  if (!result || entry.disposed) return;
  entry.disposed = true;
  entry.result = undefined;
  result.texture.destroy(true);
  result.bitmap?.close();
}

async function fetchAvatarTexture(src: string): Promise<AvatarTextureResult> {
  const response = await fetch(src, { credentials: "same-origin" });
  if (!response.ok)
    throw new Error(`Avatar icon request failed: ${response.status}`);
  const blob = await response.blob();
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try {
      return { texture: Texture.from(bitmap, true), bitmap };
    } catch (error) {
      bitmap.close();
      throw error;
    }
  }
  const url = URL.createObjectURL(blob);
  const image = new Image();
  try {
    image.src = url;
    await image.decode();
    return { texture: Texture.from(image, true) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function cacheAvatarTexture(src: string, entry: AvatarCacheEntry) {
  if (avatarTextureCache.size >= AVATAR_TEXTURE_CACHE_LIMIT) {
    for (const [key, candidate] of avatarTextureCache) {
      if (candidate.users > 0) continue;
      avatarTextureCache.delete(key);
      candidate.cached = false;
      disposeAvatarTexture(candidate);
      break;
    }
  }
  // If every cached texture is in use, load this one without caching it rather
  // than destroying a texture that another avatar or cluster still references.
  if (avatarTextureCache.size >= AVATAR_TEXTURE_CACHE_LIMIT) return;
  entry.cached = true;
  avatarTextureCache.set(src, entry);
}

function loadAvatarTexture(
  icon: string,
  n: Container,
  apply: (texture: Texture) => void,
) {
  if (n.destroyed) return;
  const src = "/api/auth/icon/" + icon;
  let entry = avatarTextureCache.get(src);
  if (entry) {
    entry.users++;
    // Map order is the LRU order for idle entries.
    avatarTextureCache.delete(src);
    avatarTextureCache.set(src, entry);
  } else {
    const created: AvatarCacheEntry = {
      promise: fetchAvatarTexture(src),
      users: 1,
      cached: false,
      disposeWhenSettled: false,
      disposed: false,
    };
    entry = created;
    void created.promise.then(
      (result) => {
        created.result = result;
        if (created.disposeWhenSettled) disposeAvatarTexture(created);
      },
      () => {
        // Never leave a rejected promise cached, and never let an old request
        // remove a newer request for the same icon.
        created.cached = false;
        created.disposeWhenSettled = true;
        if (avatarTextureCache.get(src) === created)
          avatarTextureCache.delete(src);
      },
    );
    cacheAvatarTexture(src, created);
  }

  const current = entry;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    n.off("destroyed", release);
    current.users--;
    if (current.users === 0 && !current.cached)
      disposeAvatarTexture(current);
  };
  n.once("destroyed", release);
  void current.promise.then(
    ({ texture }) => {
      if (released || n.destroyed) {
        release();
        return;
      }
      apply(texture);
    },
    () => {
      // Keep the vector fallback when an icon is unavailable.
      release();
    },
  );
}

function avatar(p: Person, self: boolean, miniature = false) {
  const n = new Container();
  const artwork = n.addChild(new Container());
  if (miniature) artwork.scale.set(0.8);
  const g = artwork.addChild(new Graphics());
  if (!miniature)
    g.circle(0, 1, 22).fill({ color: 0x000000, alpha: 0.24 });
  if (self) {
    g.circle(0, 0, 20).fill(0x174ffa).stroke({ color: 0xd3deff, width: 1 });
    g.poly(
      [
        -14, 4, -10, 4, -10, -5, -3, -5, -3, 4, 4, 4, 4, -5, 11, -5, 11, 4, 14,
        4,
      ],
      false,
    ).stroke({ width: 1.4, color: 0xffffff });
  } else {
    const warm = parseInt(p.id[0], 16) % 2;
    g.circle(0, 0, 20).fill(warm ? 0xf0ac95 : 0x79bced);
    g.circle(6, -6, 5).fill(0xffefd2);
    g.poly([-19, 4, -6, -9, 4, 1, 10, -3, 19, 5, 0, 19]).fill(
      warm ? 0x88577a : 0x365881,
    );
    g.poly([-11, -4, -6, -9, 0, -3, -5, -5, -7, -4, -8, -6]).fill(0xffebdb);
    g.arc(0, 0, 20, 0.3, Math.PI - 0.3).fill(0x192e46);
    g.circle(0, 0, 20).stroke({ color: 0xffffff, alpha: 0.3, width: 0.6 });
  }
  if (p.icon) {
    const sprite = artwork.addChild(new Sprite(Texture.EMPTY));
    sprite.anchor.set(0.5);
    sprite.visible = false;
    const mask = artwork.addChild(
      new Graphics().circle(0, 0, 20).fill(0xffffff),
    );
    loadAvatarTexture(p.icon, n, (texture) => {
      if (n.destroyed) return;
      sprite.texture = texture;
      sprite.width = sprite.height = 40;
      sprite.visible = true;
      // Assign the mask only once the texture is in place: setting it on the
      // empty sprite at build time leaves the masked render broken in Pixi 8
      // (the icon then never covers the vector avatar).
      sprite.mask = mask;
      if (self)
        artwork.addChild(
          new Graphics()
            .circle(0, 0, 21)
            .stroke({ width: 1.5, color: 0x92b4ff }),
        );
    });
  }
  if (!miniature) {
    const name = n.addChild(
      new Text({
        text: self ? "あなた" : p.name,
        style: { fontSize: 11, fontWeight: "600", fill: 0xf6f6fa },
        resolution: 3,
      }),
    );
    name.anchor.set(0.5, 0);
    name.y = 25;
  }
  return n;
}

function addVoiceGlow(n: Container) {
  const glow = new Graphics();
  glow.circle(0, 0, 29).fill({ color: 0x8fffd2, alpha: 0.04 });
  glow.circle(0, 0, 25).fill({ color: 0x8fffd2, alpha: 0.07 });
  glow.circle(0, 0, 22).fill({ color: 0x8fffd2, alpha: 0.12 });
  glow
    .circle(0, 0, 22)
    .stroke({ color: 0x8fffd2, alpha: 0.8, width: 1.5 });
  glow.alpha = 0;
  glow.visible = false;
  n.addChildAt(glow, 0);
  return glow;
}

/**
 * Up to three 32px profile icons overlap beside a circular total-count badge.
 * Pixi objects are built only when cluster membership or icons change; frames
 * update just the root position, scale, and alpha.
 */
function clusterBadge(members: Person[], selfId: string) {
  const n = new Container();
  const radius = 16;
  const step = 20;
  const gap = 4;
  const shown = Math.min(members.length, 3);
  const facepileW = radius * 2 + Math.max(0, shown - 1) * step;
  const width = facepileW + gap + radius * 2;
  const left = -width / 2;

  for (let i = 0; i < shown; i++) {
    const p = members[i];
    const icon = n.addChild(avatar(p, p.id === selfId, true));
    icon.position.set(left + radius + i * step, 0);
    icon.addChild(
      new Graphics()
        .circle(0, 0, radius)
        .stroke({ color: 0x181818, width: 2 }),
    );
  }

  const badgeCx = width / 2 - radius;
  n.addChild(
    new Graphics()
      .circle(badgeCx, 0, radius)
      .fill({ color: 0x262626, alpha: 0.96 })
      .stroke({ color: 0xffffff, alpha: 0.24, width: 1 }),
  );
  const label = n.addChild(
    new Text({
      text: String(members.length),
      style: {
        fontSize: members.length >= 100 ? 9 : members.length >= 10 ? 11 : 12,
        fontWeight: "700",
        fill: 0xffffff,
      },
      resolution: 3,
    }),
  );
  label.anchor.set(0.5, 0.5);
  label.position.set(badgeCx, 0.5);
  return n;
}

export async function board(
  host: HTMLElement,
  state: () => { people: Record<string, Person>; id: string },
  update: (view: CameraView) => void,
  move: (x: number, y: number, drag: boolean) => void,
  local: () => (Point & { drag: boolean }) | null,
  overlays: Map<string, HTMLElement>,
  selfPosition: { current: Point | null },
  speaking: (personId: string, selfId: string) => number = () => 0,
) {
  const app = new Application();
  await app.init({
    resizeTo: host,
    backgroundAlpha: 0,
    antialias: true,
    resolution: 2,
    autoDensity: true,
  });
  host.appendChild(app.canvas);
  const camera = createCamera(
    app,
    () => selfPosition.current ?? state().people[state().id] ?? null,
    move,
    update,
  );
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const nodes = new Map<
    string,
    {
      sprite: Container;
      glow: Graphics;
      voice: number;
      motion: Motion;
      presence: number;
      presenceAlpha: number;
      clusterAlpha: number;
      clusterX: number;
      clusterY: number;
      icon?: string;
    }
  >();
  // Cluster badges are keyed by sorted member IDs and rebuilt only when their
  // membership or profile icons change, then destroyed after fading out.
  const clusters = new Map<
    string,
    { sprite: Container; presence: number; iconKey: string }
  >();
  let clustering = false;

  app.ticker.add(({ deltaMS }) => {
    const { x, y, z } = camera.frame(deltaMS);
    const { people, id } = state();

    if (!clustering && z < CLUSTER_ENTER_Z) clustering = true;
    else if (clustering && z > CLUSTER_EXIT_Z) clustering = false;

    for (const [key, n] of nodes)
      if (!people[key]) {
        n.voice = 0;
        n.glow.alpha = 0;
        n.glow.visible = false;
        n.presence = reduced.matches
          ? 0
          : Math.max(0, n.presence - deltaMS / 150);
        n.presenceAlpha = n.presence;
        if (n.presence > 0) continue;
        n.sprite.destroy({ children: true });
        nodes.delete(key);
      }
    for (const p of Object.values(people)) {
      const self = p.id === id;
      let n = nodes.get(p.id);
      if (n && n.icon !== p.icon) {
        n.sprite.destroy({ children: true });
        const sprite = avatar(p, self);
        n.glow = addVoiceGlow(sprite);
        n.sprite = camera.vp.addChild(sprite);
        n.icon = p.icon;
      }
      if (!n) {
        const sprite = avatar(p, self);
        const glow = addVoiceGlow(sprite);
        n = {
          sprite: camera.vp.addChild(sprite),
          glow,
          voice: 0,
          motion: new Motion(p),
          presence: 0,
          presenceAlpha: 0,
          clusterAlpha: 1,
          clusterX: p.x,
          clusterY: p.y,
          icon: p.icon,
        };
        nodes.set(p.id, n);
      }
      if (n.presence < 1) {
        n.presence = reduced.matches
          ? 1
          : Math.min(1, n.presence + deltaMS / 220);
        n.presenceAlpha = 1 - (1 - n.presence) ** 3;
      }
      const sample = speaking(p.id, id);
      const voice = Number.isFinite(sample)
        ? Math.max(0, Math.min(1, sample))
        : 0;
      if (reduced.matches) n.voice = voice;
      else {
        const blend = Math.min(
          1,
          deltaMS / (voice > n.voice ? 45 : 140),
        );
        n.voice += (voice - n.voice) * blend;
      }
      n.glow.alpha = n.voice;
      n.glow.visible = n.voice > 0.001;
      n.sprite.scale.set(1 / z);
      const predicted = self ? local() : null;
      const pos = n.motion;
      pos.advance(
        predicted ?? p,
        deltaMS,
        self ? (predicted?.drag ? 10 : 34) : 46,
      );
      n.sprite.position.set(pos.x, pos.y);
      if (self) selfPosition.current = pos;
    }

    // --- Zoom-out avatar clustering (screen space) ---
    const activeClusterKeys = new Set<string>();
    const clusteredIds = new Set<string>();
    if (clustering) {
      const screenPoints: ClusterPoint[] = [];
      // Everyone clusters, self included; only active chat overlays stay
      // individual so an open bubble is never absorbed into a facepile.
      const keep = new Set<string>();
      for (const p of Object.values(people)) {
        const n = nodes.get(p.id);
        if (!n) continue;
        screenPoints.push({
          id: p.id,
          x: (n.motion.x - x) * z,
          y: (n.motion.y - y) * z,
        });
        // Self and active chat overlays stay individual. Screen sharers
        // cluster like everyone else; their share panel hides while
        // clustered (see the anchor class toggle below) and returns on zoom.
        if (overlays.has(p.id)) keep.add(p.id);
      }
      const result = clusterAvatars(screenPoints, CLUSTER_RADIUS, keep);
      for (const c of result.clusters) {
        activeClusterKeys.add(c.key);
        // Centroid was computed in screen space; convert back to world.
        const centroidX = c.x / z + x;
        const centroidY = c.y / z + y;
        for (const mid of c.ids) {
          clusteredIds.add(mid);
          const member = nodes.get(mid);
          if (member) {
            member.clusterX = centroidX;
            member.clusterY = centroidY;
          }
        }
        const members = c.ids.map((mid) => people[mid]);
        const iconKey = JSON.stringify(members.map((p) => p.icon ?? null));
        let entry = clusters.get(c.key);
        if (entry && entry.iconKey !== iconKey) {
          const sprite = clusterBadge(members, id);
          entry.sprite.destroy({ children: true });
          entry.sprite = camera.vp.addChild(sprite);
          entry.iconKey = iconKey;
        }
        if (!entry) {
          entry = {
            sprite: camera.vp.addChild(clusterBadge(members, id)),
            presence: 0,
            iconKey,
          };
          clusters.set(c.key, entry);
        }
        if (entry.presence < 1) {
          entry.presence = reduced.matches
            ? 1
            : Math.min(1, entry.presence + deltaMS / 200);
        }
        entry.sprite.alpha = 1 - (1 - entry.presence) ** 3;
        entry.sprite.position.set(centroidX, centroidY);
        entry.sprite.scale.set(1 / z);
      }
    }

    // Fade out and destroy clusters that dissolved or when zoom rises.
    for (const [key, c] of clusters) {
      if (activeClusterKeys.has(key)) continue;
      c.presence = reduced.matches
        ? 0
        : Math.max(0, c.presence - deltaMS / 160);
      c.sprite.scale.set(1 / z);
      c.sprite.alpha = c.presence * c.presence;
      if (c.presence <= 0) {
        c.sprite.destroy({ children: true });
        clusters.delete(key);
      }
    }

    // Cross-fade individuals against cluster membership and use the same
    // progress to converge on, then separate from, the last centroid. Removed
    // people keep their clusterAlpha frozen so presence alone fades them out.
    for (const [pid, n] of nodes) {
      if (people[pid]) {
        const target = clusteredIds.has(pid) ? 0 : 1;
        if (n.clusterAlpha !== target) {
          const step = reduced.matches ? 1 : deltaMS / 180;
          n.clusterAlpha =
            target > n.clusterAlpha
              ? Math.min(target, n.clusterAlpha + step)
              : Math.max(target, n.clusterAlpha - step);
        }
      }
      const converge = 1 - n.clusterAlpha;
      if (converge > 0) {
        const t = converge * converge * (3 - 2 * converge);
        n.sprite.position.set(
          n.motion.x + (n.clusterX - n.motion.x) * t,
          n.motion.y + (n.clusterY - n.motion.y) * t,
        );
      }
      const anchor = overlays.get(pid);
      const clustered = n.clusterAlpha < 0.5;
      if (anchor && anchor.classList.contains("clustered") !== clustered)
        anchor.classList.toggle("clustered", clustered);
      const rings = pid === id ? overlays.get("ranges") : undefined;
      if (anchor || rings) {
        const transform =
          "translate3d(" +
          (n.sprite.position.x - x) * z +
          "px," +
          (n.sprite.position.y - y) * z +
          "px,0)";
        for (const el of [anchor, rings])
          if (el && el.style.transform !== transform)
            el.style.transform = transform;
      }
      n.sprite.alpha = n.presenceAlpha * n.clusterAlpha;
    }
  });
  return () => {
    camera.destroy();
    app.destroy(true, { children: true });
  };
}
