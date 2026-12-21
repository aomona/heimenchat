import { register } from "./passkey";
import { test, expect } from "@playwright/test";

// Opt in explicitly: this exercises a real service and can consume SFU traffic.
test.skip(
  !process.env.LIVE_AUDIO_URL,
  "Requires a running Worker with voice configured",
);
test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      "--mute-audio",
    ],
  },
});
test("two guests receive audio through the spatial mixer", async ({
  browser,
}) => {
  test.setTimeout(75000);
  const pages = [await browser.newPage(), await browser.newPage()];
  const starts: { x: number; y: number }[] = [];
  for (const page of pages) {
    page.on("websocket", (ws) => {
      if (!ws.url().endsWith("/ws")) return;
      ws.on("framereceived", ({ payload }) => {
        const m = JSON.parse(String(payload));
        if (m.id)
          starts.push(m.people.find((p: { id: string }) => p.id === m.id));
      });
    });
    await page.addInitScript(() => {
      const connect = StereoPannerNode.prototype.connect;
      const meters: AnalyserNode[] = [];
      Object.assign(window, { meters });
      StereoPannerNode.prototype.connect = function (
        this: StereoPannerNode,
        ...args: unknown[]
      ) {
        const meter = this.context.createAnalyser();
        meter.fftSize = 2048;
        meters.push(meter);
        Reflect.apply(connect, this, [meter]);
        return Reflect.apply(connect, this, args);
      } as typeof connect;
    });
    await register(page, process.env.LIVE_AUDIO_URL!);
    await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();
    await page.getByRole("button", { name: "音声の距離" }).click();
    for (const slider of await page.getByRole("slider").all())
      await slider.press("End");
    await page.getByRole("button", { name: "閉じる" }).click();
  }
  // Put the second guest at a known audible distance from the first.
  const a = pages[0],
    b = pages[1];
  expect(starts).toHaveLength(2);
  for (const [i, page] of pages.entries()) {
    const pos = starts[i];
    await page.mouse.click(640 + 400 + 60 * i - pos.x, 360 + 240 - pos.y);
  }
  for (const page of [a, b]) {
    await page.getByRole("button", { name: "音声に参加" }).click();
    await expect(
      page.getByRole("button", { name: "音声から退出" }),
    ).toBeVisible({ timeout: 20000 });
  }
  for (const page of pages) {
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            (window as unknown as { meters: AnalyserNode[] }).meters.some(
              (meter) => {
                const samples = new Float32Array(meter.fftSize);
                meter.getFloatTimeDomainData(samples);
                return samples.some((v) => Math.abs(v) > 0.0001);
              },
            ),
          ),
        { timeout: 13000, intervals: [50, 100] },
      )
      .toBe(true);
  }
  for (const page of pages)
    await page.getByRole("button", { name: "音声から退出" }).click();
});
