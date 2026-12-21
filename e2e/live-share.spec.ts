import { expect, test, type Page } from "@playwright/test";
import { register } from "./passkey";

test.skip(
  process.env.LIVE_MOQ !== "1",
  "Requires LIVE_MOQ=1 with a local Worker and MoQ relay configured",
);

function watchDiagnostics(page: Page) {
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/auth/moq") {
      console.log(`live-share auth HTTP ${response.status()}`);
    }
  });
  // Relay credentials can occur in URLs and browser error messages. Keep
  // network and error diagnostics to fixed labels rather than logging them.
  page.on("requestfailed", () => {
    console.error("live-share network error [redacted]");
  });
  page.on("pageerror", () => {
    console.error("live-share page error [redacted]");
  });
}

async function mockDisplayCapture(page: Page) {
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("2D canvas unavailable");
      const paint = () => {
        context.fillStyle = "#ff0000";
        context.fillRect(0, 0, 320, 180);
      };
      // Paint before capturing so the first published frame is not black.
      paint();
      const stream = canvas.captureStream(6);
      const timer = window.setInterval(paint, 1000 / 6);
      stream.getVideoTracks()[0]?.addEventListener(
        "ended",
        () => window.clearInterval(timer),
        { once: true },
      );
      return stream;
    };
  });
}

async function hasRedPixels(page: Page): Promise<boolean> {
  // Scan every shared-screen canvas: on a shared plaza (production runs)
  // other people may also have a screen panel mounted, so the first match
  // is not necessarily the one this test published.
  return page.evaluate(() => {
    for (const canvas of document.querySelectorAll<HTMLCanvasElement>(
      ".screenPanel canvas",
    )) {
      const context = canvas.getContext("2d");
      if (!context || !canvas.width || !canvas.height) continue;
      try {
        const { data } = context.getImageData(
          0,
          0,
          canvas.width,
          canvas.height,
        );
        for (let i = 0; i < data.length; i += 4) {
          if (
            data[i] > 180 &&
            data[i + 1] < 100 &&
            data[i + 2] < 100 &&
            data[i + 3] > 200
          ) {
            return true;
          }
        }
      } catch {
        // Try the next canvas.
      }
    }
    return false;
  });
}

test("two passkey users share red video over real MoQ WebTransport", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const sharer = await browser.newPage();
  const peer = await browser.newPage();
  try {
    for (const page of [sharer, peer]) watchDiagnostics(page);
    await mockDisplayCapture(sharer);
    await register(sharer);
    await register(peer);
    // Any live count: other sessions (including real users on production)
    // legitimately join the same plaza.
    await expect(sharer.getByText(/\d+ 人/)).toBeVisible();
    await expect(peer.getByText(/\d+ 人/)).toBeVisible();

    await sharer
      .getByRole("button", { name: "画面共有", exact: true })
      .click();
    await expect
      .poll(() => hasRedPixels(peer), { timeout: 20_000 })
      .toBe(true);

    // On a shared plaza other members may hold their own screen panels,
    // so the stop is verified by the panel count dropping by exactly the
    // sharer's one.
    const panelsBefore = await peer.locator(".screenPanel").count();
    await sharer
      .getByRole("button", { name: "画面共有を停止", exact: true })
      .click();
    await expect(
      sharer.getByRole("button", { name: "画面共有", exact: true }),
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (await peer.locator(".screenPanel").count()) <= panelsBefore - 1,
        { timeout: 20_000 },
      )
      .toBe(true);
  } finally {
    await Promise.all([sharer.close(), peer.close()]);
  }
});
