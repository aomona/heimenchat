export type Person = {
  id: string;
  name: string;
  icon?: string;
  x: number;
  y: number;
  speak: number;
  hear: number;
  live: boolean;
  screen?: string;
};
export function sound(listener: Person, source: Person, active = false) {
  const dx = source.x - listener.x,
    d = Math.hypot(dx, source.y - listener.y),
    r = Math.min(listener.hear, source.speak);
  return {
    gain: source.live ? Math.max(0, 1 - d / r) : 0,
    pan: Math.max(-1, Math.min(1, dx / r)),
    subscribe: source.live && d < r + (active ? 20 : 0),
  };
}
export function clamp(n: unknown, max: number, min = 0) {
  if (typeof n !== "number" || !Number.isFinite(n)) throw Error();
  return Math.max(min, Math.min(max, n));
}
