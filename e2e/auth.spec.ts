import { test, expect } from "@playwright/test";
import { register } from "./passkey";
test("passkey creation, logout, replay prevention and discoverable sign-in", async ({
  page,
  request,
}) => {
  const url = "http://localhost:4182";
  const denied = await request.get("/ws", {
    headers: { Origin: url, Upgrade: "websocket" },
  });
  expect(denied.status()).toBe(401);
  let responseBody = "";
  page.on("request", (r) => {
    if (r.url().endsWith("/verify")) responseBody = r.postData() ?? "";
  });
  await register(page);
  const session = await page.request.get("/api/auth/session");
  expect(session.ok()).toBe(true);
  const replay = await page.request.post("/api/auth/verify", {
    headers: { Origin: url, "Content-Type": "application/json" },
    data: responseBody,
  });
  expect(replay.status()).toBe(401);
  await page.getByLabel("ログアウト").click();
  await expect(page.getByText("Log in with passkey")).toBeVisible();
  expect((await page.request.get("/api/auth/session")).status()).toBe(401);
  await page.getByText("Log in with passkey").click();
  await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();
  expect(await (await page.request.get("/api/auth/session")).json()).toEqual(
    await session.json(),
  );
});
test("WASD moves only outside chat and zoom keeps avatar size", async ({
  page,
}) => {
  await register(page);
  const canvas = page.locator(".board canvas");
  const radius = async () => {
    const image = await canvas.screenshot();
    return page.evaluate(async (encoded) => {
      const img = new Image();
      img.src = "data:image/png;base64," + encoded;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
      let left = c.width,
        right = 0;
      for (let i = 0; i < pixels.length; i += 4)
        if (pixels[i + 2] > 200 && pixels[i] < 55 && pixels[i + 1] < 115) {
          left = Math.min(left, (i / 4) % c.width);
          right = Math.max(right, (i / 4) % c.width);
        }
      return right - left;
    }, image.toString("base64"));
  };
  await expect.poll(radius).toBeGreaterThan(32);
  const width = await radius();
  await page.getByRole("button", { name: "拡大" }).click();
  await expect
    .poll(
      async () =>
        (await page.locator("[data-range=speak]").boundingBox())!.width,
    )
    .toBeGreaterThan(520);
  expect(Math.abs((await radius()) - width)).toBeLessThan(3);
  const coord = async () => {
    const b = (await page.locator("[data-range=speak]").boundingBox())!;
    return b.x + b.width / 2;
  };
  const start = await coord();
  await page.keyboard.down("d");
  await expect.poll(coord).toBeGreaterThan(start + 30);
  await page.keyboard.up("d");
  await page.keyboard.press("/");
  await page.getByRole("textbox").pressSequentially("wasd", { delay: 60 });
  const after = await coord();
  await page.getByRole("textbox").pressSequentially("dddd", { delay: 60 });
  expect(await coord()).toBeCloseTo(after, 0);
});
