export type Point = { x: number; y: number };

// Exact critically damped spring. Preserve velocity across network updates.
export class Motion {
  x: number;
  y: number;
  vx = 0;
  vy = 0;
  constructor(p: Point) {
    this.x = p.x;
    this.y = p.y;
  }
  advance(target: Point, ms: number, tau: number) {
    const dx = this.x - target.x,
      dy = this.y - target.y;
    if (!dx && !dy && !this.vx && !this.vy) return;
    const decay = Math.exp(-ms / tau);
    const ax = this.vx + dx / tau,
      ay = this.vy + dy / tau;
    this.x = target.x + (dx + ax * ms) * decay;
    this.y = target.y + (dy + ay * ms) * decay;
    this.vx = (this.vx - (ax * ms) / tau) * decay;
    this.vy = (this.vy - (ay * ms) / tau) * decay;
    if (
      Math.abs(this.x - target.x) +
        Math.abs(this.y - target.y) +
        tau * (Math.abs(this.vx) + Math.abs(this.vy)) <
      0.01
    ) {
      this.x = target.x;
      this.y = target.y;
      this.vx = this.vy = 0;
    }
  }
}
