import { Application, Graphics, Text, Container } from "pixi.js";
import type { Person } from "./model";
export async function board(
  host: HTMLElement,
  state: () => { people: Record<string, Person>; id: string },
) {
  const app = new Application();
  await app.init({
    width: 800,
    height: 480,
    backgroundAlpha: 0,
    antialias: true,
    resolution: 2,
    autoDensity: true,
  });
  host.appendChild(app.canvas);
  const rings = app.stage.addChild(new Graphics());
  const nodes = new Map<string, Container>();
  let last = "";
  app.ticker.add(({ deltaMS }) => {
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
        n = app.stage.addChild(new Container());
        nodes.set(p.id, n);
        n.position.set(p.x, p.y);
        const c = self ? 0x126d57 : 0x6254bb;
        const g = n.addChild(new Graphics());
        g.circle(0, 0, 17).fill(c).stroke({ color: 0xffffff, width: 3 });
        for (const x of [-5, 5]) g.circle(x, -1, 2).fill(0xffffff);
        const t = n.addChild(
          new Text({
            text: self ? "あなた" : p.name,
            style: { fontSize: 13, fontWeight: "bold", fill: c },
          }),
        );
        t.anchor.set(0.5, 0);
        t.y = 21;
      }
      const k = 1 - Math.exp(-deltaMS / 65);
      n.x += (p.x - n.x) * k;
      n.y += (p.y - n.y) * k;
      if (self) {
        rings.position.copyFrom(n.position);
        const tag = p.hear + "-" + p.speak;
        if (last !== tag) {
          last = tag;
          rings
            .clear()
            .circle(0, 0, p.hear)
            .fill({ color: 0x7760df, alpha: 0.055 })
            .stroke({ color: 0x9484df, width: 2 })
            .circle(0, 0, p.speak)
            .fill({ color: 0x29ab79, alpha: 0.075 })
            .stroke({ color: 0x29ab79, width: 2 });
        }
      }
    }
  });
  return () => app.destroy(true, { children: true });
}
