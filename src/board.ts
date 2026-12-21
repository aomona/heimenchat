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

function avatar(p: Person, self: boolean) {
  const n = new Container();
  const g = n.addChild(new Graphics());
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
    const img = new Image();
    img.onload = () => {
      if (n.destroyed) return;
      const sprite = n.addChild(new Sprite(Texture.from(img)));
      sprite.anchor.set(0.5);
      sprite.width = sprite.height = 40;
      const mask = n.addChild(new Graphics().circle(0, 0, 20).fill(0xffffff));
      sprite.mask = mask;
      if (self)
        n.addChild(
          new Graphics()
            .circle(0, 0, 21)
            .stroke({ width: 1.5, color: 0x92b4ff }),
        );
      sprite.on("destroyed", () => sprite.texture.destroy(true));
    };
    img.src = "/api/auth/icon/" + p.icon;
  }
  const name = n.addChild(
    new Text({
      text: self ? "あなた" : p.name,
      style: { fontSize: 11, fontWeight: "600", fill: 0xf6f6fa },
      resolution: 3,
    }),
  );
  name.anchor.set(0.5, 0);
  name.y = 25;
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
    { sprite: Container; motion: Motion; presence: number; icon?: string }
  >();
  app.ticker.add(({ deltaMS }) => {
    const { x, y, z } = camera.frame(deltaMS);
    const { people, id } = state();
    for (const [key, n] of nodes)
      if (!people[key]) {
        n.presence = reduced.matches
          ? 0
          : Math.max(0, n.presence - deltaMS / 150);
        n.sprite.alpha = n.presence;

        if (n.presence > 0) continue;
        n.sprite.destroy({ children: true });
        nodes.delete(key);
      }
    for (const p of Object.values(people)) {
      const self = p.id === id;
      let n = nodes.get(p.id);
      if (n && n.icon !== p.icon) {
        n.sprite.destroy({ children: true });
        n.sprite = camera.vp.addChild(avatar(p, self));
        n.icon = p.icon;
      }
      if (!n) {
        n = {
          sprite: camera.vp.addChild(avatar(p, self)),
          motion: new Motion(p),
          presence: 0,
          icon: p.icon,
        };
        nodes.set(p.id, n);
      }
      if (n.presence < 1) {
        n.presence = reduced.matches
          ? 1
          : Math.min(1, n.presence + deltaMS / 220);
        n.sprite.alpha = 1 - (1 - n.presence) ** 3;
      }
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
      const anchor = overlays.get(p.id);
      const rings = self ? overlays.get("ranges") : undefined;
      if (anchor || rings) {
        const transform =
          "translate3d(" + (pos.x - x) * z + "px," + (pos.y - y) * z + "px,0)";
        for (const el of [anchor, rings])
          if (el && el.style.transform !== transform)
            el.style.transform = transform;
      }
    }
  });
  return () => {
    camera.destroy();
    app.destroy(true, { children: true });
  };
}
