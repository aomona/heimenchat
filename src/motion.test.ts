import { expect, it } from "vitest";
import { Motion } from "./motion";
it("follows the same path across frame rates", () => {
  const to = { x: 75, y: -20 };
  const a = new Motion({ x: 0, y: 0 }),
    b = new Motion(a);
  for (let i = 0; i < 6; i++) a.advance(to, 1000 / 60, 46);
  for (let i = 0; i < 12; i++) b.advance(to, 1000 / 120, 46);
  expect(a.x).toBeCloseTo(b.x, 8);
  expect(a.y).toBeCloseTo(b.y, 8);
  expect(a.vx).toBeCloseTo(b.vx, 8);
});
it("keeps moving between packets and settles exactly at rest", () => {
  const p = new Motion({ x: 0, y: 0 });
  for (let packet = 1; packet <= 10; packet++) {
    for (let frame = 0; frame < 4; frame++) {
      const before = p.x;
      p.advance({ x: packet * 20, y: 0 }, 1000 / 60, 46);
      expect(p.x).toBeGreaterThan(before);
      expect(p.x).toBeLessThan(packet * 20);
    }
  }
  for (let i = 0; i < 60; i++) p.advance({ x: 200, y: 0 }, 1000 / 60, 46);
  expect(p.x).toBe(200);
  expect(p.vx).toBe(0);
});
