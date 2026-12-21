import { test, expect } from "@playwright/test";
import { register, authenticator } from "./passkey";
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
  await page.getByRole("button", { name: "設定", exact: true }).click();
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
test("profile persists and one account has one live socket across reloads", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await register(page);
  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));
  await page.getByRole("button", { name: "設定", exact: true }).click();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 810 });
    const modal = page.getByRole("dialog");
    await modal.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished));
    });
    const bounds = await modal.boundingBox();
    const candidates = await modal
      .locator('button[aria-label="beam"],button[aria-label="abstract"]')
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().top));
    expect(candidates[0]).toEqual(candidates[1]);
    await modal.getByRole("button", { name: "音声", exact: true }).click();
    expect(await modal.boundingBox()).toEqual(bounds);
    await modal
      .getByRole("button", { name: "プロフィール", exact: true })
      .click();
    await expect
      .poll(() => modal.evaluate((el) => el.scrollWidth <= el.clientWidth))
      .toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByLabel("marble", { exact: true }).click();
  await page.getByText("変更を保存").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(sockets).toEqual([]);
  await expect(page.getByText("1 人")).toBeVisible();
  const profile = await (await page.request.get("/api/auth/session")).json();
  expect(profile.icon).toBeTruthy();
  expect(
    (await page.request.get("/api/auth/icon/" + profile.icon)).headers()[
      "content-type"
    ],
  ).toBe("image/jpeg");
  for (let i = 0; i < 3; i++) {
    await page.reload();
    await expect(page.getByText("1 人")).toBeVisible();
  }
  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.getByText("1 人")).toBeVisible();
  await expect(page.getByText("別の接続で入室しました").first()).toBeVisible();
  await other.close();
  await page.reload();
  await expect(page.getByText("1 人")).toBeVisible();
  expect(errors).toEqual([]);
});
test("a new login on another device evicts the old socket, not the account", async ({
  page,
  browser,
}) => {
  const original = await register(page);
  const { credentials } = await original.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: original.authenticatorId,
  });
  const other = await browser.newPage();
  const next = await authenticator(other);
  await next.cdp.send("WebAuthn.addCredential", {
    authenticatorId: next.authenticatorId,
    credential: credentials[0],
  });
  await other.goto("/");
  await other.getByText("Log in with passkey").click();
  await expect(other.getByText("1 人")).toBeVisible();
  await expect(page.getByText("別の接続で入室しました").first()).toBeVisible();
  await page.close();
  await expect(other.getByText("1 人")).toBeVisible();
  await other.close();
});
