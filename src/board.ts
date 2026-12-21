import { Application, Graphics, Container, Text } from "pixi.js";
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
  camera: () => { x: number; y: number; z: number },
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
  const nodes = new Map<string, Container>();
  app.ticker.add(({ deltaMS }) => {
    const { x, y, z } = camera();
    app.stage.pivot.set(x, y);
    app.stage.scale.set(z);
    const { people, id } = state();
    for (const [key, n] of nodes)
      if (!people[key]) {
        n.destroy({ children: true });
        nodes.delete(key);
      }
    for (const p of Object.values(people)) {
      const self = p.id === id;
      let n = nodes.get(p.id);
      if (!n) {
        n = app.stage.addChild(avatar(p, self));
        nodes.set(p.id, n);
        n.position.set(p.x, p.y);
      }
      const k = 1 - Math.exp(-deltaMS / 55);
      n.x += (p.x - n.x) * k;
      n.y += (p.y - n.y) * k;
    }
  });
  return () => app.destroy(true, { children: true });
}
