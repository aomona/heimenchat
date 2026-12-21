import { expect, it } from "vitest";
import { sound, clamp } from "./model";
const a = { id: "a", name: "a", x: 0, y: 0, speak: 200, hear: 100, live: true };
const b = { ...a, x: 50, hear: 300 };
it("applies directional limits and stereo gain", () => {
  expect(sound(a, b)).toEqual({ gain: 0.5, pan: 0.5, subscribe: true });
  expect(sound(b, a)).toEqual({ gain: 0.75, pan: -0.25, subscribe: true });
  expect(sound(a, { ...b, speak: 40 }).gain).toBe(0);
  expect(sound(a, { ...b, x: 0 }).gain).toBe(1);
});
it("keeps an existing silent subscription in the buffer only", () => {
  const outside = { ...b, x: 110 };
  expect(sound(a, outside).subscribe).toBe(false);
  expect(sound(a, outside, true)).toEqual({ gain: 0, pan: 1, subscribe: true });
  expect(sound(a, { ...b, x: 120 }, true).subscribe).toBe(false);
  expect(sound(a, { ...b, live: false }, true).subscribe).toBe(false);
});
it("validates coordinates", () => {
  expect(() => clamp(NaN, 800)).toThrow();
  expect(clamp(-1, 800)).toBe(0);
});
