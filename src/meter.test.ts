import { expect, it } from "vitest";
import { SpeechMeter, type Analyser } from "./meter";

const STEP = 1000 / 30;

function fake(fftSize = 64) {
  const data = new Float32Array(fftSize);
  const buffers: Float32Array[] = [];
  const analyser: Analyser = {
    fftSize,
    getFloatTimeDomainData(out) {
      buffers.push(out);
      out.set(data);
    },
    disconnect() {},
  };
  return { analyser, data, buffers };
}

it("gates quiet noise and invalid samples down to zero", () => {
  const { analyser, data } = fake();
  const meter = new SpeechMeter(analyser);
  data.fill(0.005);
  for (let i = 0; i < 10; i++) expect(meter.read(i * STEP)).toBe(0);
  data.fill(NaN);
  for (let i = 10; i < 20; i++) expect(meter.read(i * STEP)).toBe(0);
});

it("attacks quickly and releases slowly", () => {
  const { analyser, data } = fake();
  const meter = new SpeechMeter(analyser);
  data.fill(0.2);
  let now = 0;
  let level = meter.read(now);
  expect(level).toBeGreaterThan(0.4);
  expect(level).toBeLessThan(0.6);
  for (let i = 1; i < 10; i++) {
    now += STEP + 1;
    const next = meter.read(now);
    expect(next).toBeGreaterThan(level);
    level = next;
  }
  expect(level).toBeGreaterThan(0.99);
  data.fill(0);
  now += STEP + 1;
  const falling = meter.read(now);
  expect(falling).toBeLessThan(level);
  expect(falling).toBeGreaterThan(0.5);
});

it("samples at most 30hz into a single reused buffer", () => {
  const { analyser, buffers } = fake();
  const meter = new SpeechMeter(analyser);
  meter.read(0);
  meter.read(10);
  meter.read(30);
  expect(buffers.length).toBe(1);
  meter.read(STEP);
  expect(buffers.length).toBe(2);
  expect(buffers[1]).toBe(buffers[0]);
});

it("clamps loud input to one", () => {
  const { analyser, data } = fake();
  const meter = new SpeechMeter(analyser);
  data.fill(1);
  for (let i = 0; i < 20; i++) meter.read(i * STEP);
  expect(meter.value).toBeGreaterThan(0.99);
  expect(meter.value).toBeLessThanOrEqual(1);
});

it("silence and disconnect reset the level", () => {
  const { analyser, data } = fake();
  let disconnected = false;
  analyser.disconnect = () => {
    disconnected = true;
  };
  const meter = new SpeechMeter(analyser);
  data.fill(0.2);
  meter.read(0);
  expect(meter.value).toBeGreaterThan(0);
  meter.silence();
  expect(meter.value).toBe(0);
  meter.read(STEP);
  expect(meter.value).toBeGreaterThan(0);
  meter.disconnect();
  expect(disconnected).toBe(true);
  expect(meter.value).toBe(0);
});
