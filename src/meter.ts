export interface Analyser {
  readonly fftSize: number;
  getFloatTimeDomainData(array: Float32Array): void;
  disconnect(): void;
}

const INTERVAL = 1000 / 30;

/**
 * Smooth 0..1 speech level from an analyser: RMS of the time-domain data
 * through a quiet noise gate with fast attack and slow release, sampled at
 * most 30 times a second into one reused buffer, so reads allocate nothing.
 */
export class SpeechMeter {
  private readonly samples: Float32Array;
  private level = 0;
  private at = Number.NEGATIVE_INFINITY;
  constructor(
    private readonly analyser: Analyser,
    private readonly gate = 0.01,
    private readonly ceiling = 0.2,
    private readonly attack = 0.5,
    private readonly release = 0.12,
  ) {
    this.samples = new Float32Array(analyser.fftSize);
  }
  get value(): number {
    return this.level;
  }
  read(now: number): number {
    if (now - this.at < INTERVAL) return this.level;
    this.at = now;
    const samples = this.samples;
    if (!samples.length) return this.level;
    this.analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / samples.length);
    const target =
      rms > this.gate
        ? Math.min(1, (rms - this.gate) / (this.ceiling - this.gate))
        : 0;
    this.level +=
      (target - this.level) * (target > this.level ? this.attack : this.release);
    return this.level;
  }
  silence() {
    this.level = 0;
    this.at = Number.NEGATIVE_INFINITY;
  }
  disconnect() {
    this.analyser.disconnect();
    this.silence();
  }
}
