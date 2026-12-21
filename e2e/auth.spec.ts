import { test, expect, type Locator } from "@playwright/test";
import { register, authenticator } from "./passkey";

async function expectFooterLayout(
  modal: Locator,
  cancelLabel: string,
  saveLabel: string,
) {
  const footer = modal.locator('[data-slot="dialog-footer"]');
  const cancel = modal.getByRole("button", { name: cancelLabel, exact: true });
  const save = modal.getByRole("button", { name: saveLabel, exact: true });
  await expect(footer).toBeVisible();
  await expect(cancel).toBeVisible();
  await expect(save).toBeVisible();
  await expect(footer).toHaveCSS("flex-direction", "row");
  const cancelBounds = (await cancel.boundingBox())!;
  const saveBounds = (await save.boundingBox())!;
  const footerBounds = (await footer.boundingBox())!;
  const modalBounds = (await modal.boundingBox())!;
  expect(Math.abs(cancelBounds.y - saveBounds.y)).toBeLessThanOrEqual(1);
  expect(cancelBounds.x + cancelBounds.width).toBeLessThanOrEqual(saveBounds.x);
  expect(cancelBounds.x).toBeGreaterThanOrEqual(modalBounds.x);
  expect(saveBounds.x + saveBounds.width).toBeLessThanOrEqual(
    modalBounds.x + modalBounds.width + 1,
  );
  expect(cancelBounds.x).toBeGreaterThanOrEqual(footerBounds.x);
  expect(saveBounds.x + saveBounds.width).toBeLessThanOrEqual(
    footerBounds.x + footerBounds.width + 1,
  );
  expect(await footer.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
}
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
  await page.evaluate(() => sessionStorage.setItem("onboarding", "1"));
  await page.reload();
  const onboarding = page.getByRole("dialog");
  await expect(onboarding).toBeVisible();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 810 });
    await onboarding.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished));
    });
    await expectFooterLayout(onboarding, "そのまま入る", "保存して広場へ");
    await expect
      .poll(() =>
        onboarding.evaluate((el) => el.scrollWidth <= el.clientWidth),
      )
      .toBe(true);
  }
  await onboarding
    .getByRole("button", { name: "そのまま入る", exact: true })
    .click();
  await expect(onboarding).toHaveCount(0);
  await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();
  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));
  await page.getByRole("button", { name: "設定", exact: true }).click();
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 810 });
    const modal = page.getByRole("dialog");
    await modal.evaluate(async (el) => {
      await Promise.all(el.getAnimations().map((a) => a.finished));
    });
    const bounds = (await modal.boundingBox())!;
    expect(bounds.height).toBe(width === 1280 ? 350 : 494);
    await expectFooterLayout(modal, "キャンセル", "変更を保存");
    const candidates = await modal
      .locator('button[aria-label="beam"]')
      .locator("..")
      .locator(":scope > button")
      .evaluateAll((nodes) =>
        nodes.map((n) => {
          const bounds = n.getBoundingClientRect();
          return { top: bounds.top, width: bounds.width };
        }),
      );
    expect(candidates).toHaveLength(8);
    expect(
      candidates.every((candidate) => candidate.top === candidates[0].top),
    ).toBe(true);
    expect(
      Math.max(...candidates.map((candidate) => candidate.width)),
    ).toBeLessThanOrEqual(40);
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
test("reconnect after explicit disconnect via footer is manual and compact on mobile", async ({
  page,
}) => {
  await register(page);
  await expect(page.getByText("1 人")).toBeVisible();
  await page.getByRole("button", { name: "広場から退出" }).click();
  await expect(page.getByText("切断されました").first()).toBeVisible();
  const reconnect = page.getByRole("button", { name: "再接続する" });
  await expect(reconnect).toBeVisible();
  // Reconnection is manual only: the session stays disconnected until clicked.
  await page.waitForTimeout(500);
  await expect(page.getByText("1 人")).toHaveCount(0);
  await expect(page.getByText("切断されました").first()).toBeVisible();
  await page.setViewportSize({ width: 320, height: 810 });
  const notice = page
    .locator(".notice")
    .filter({ hasText: "切断されました" });
  await expect
    .poll(() => notice.evaluate((el) => el.scrollWidth <= el.clientWidth))
    .toBe(true);
  await reconnect.click();
  await expect(page.getByText("1 人")).toBeVisible();
});
test("reconnect after another tab replaces the session", async ({
  page,
}) => {
  await register(page);
  await expect(page.getByText("1 人")).toBeVisible();
  const other = await page.context().newPage();
  await other.goto("/");
  await expect(other.getByText("1 人")).toBeVisible();
  await expect(
    page.getByText("別の接続で入室しました").first(),
  ).toBeVisible();
  await expect(
    page.locator('header [data-slot="badge"] em'),
  ).toHaveCSS("background-color", "rgb(252, 176, 94)");
  await expect(page.getByRole("img", { name: "ミニマップ" })).toHaveCount(0);
  await page.getByRole("button", { name: "再接続する" }).click();
  await expect(page.getByText("1 人")).toBeVisible();
  await expect(
    other.getByText("別の接続で入室しました").first(),
  ).toBeVisible();
  await other.close();
  await expect(page.getByText("1 人")).toBeVisible();
});
test("badge dot tracks the welcome state and the reconnect button stays clickable at 320px", async ({
  page,
}) => {
  await register(page);
  const dot = page.locator('header [data-slot="badge"] em');
  const badge = page.locator('header [data-slot="badge"]');
  await expect(dot).toHaveCSS("background-color", "rgb(71, 220, 120)");
  await expect(badge).toHaveText("1 人");
  await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();
  await page.getByRole("button", { name: "広場から退出" }).click();
  await expect(page.getByText("切断されました").first()).toBeVisible();
  await expect(dot).toHaveCSS("background-color", "rgb(252, 176, 94)");
  await expect(badge).toHaveText("切断されました");
  await expect(page.getByRole("img", { name: "ミニマップ" })).toHaveCount(0);
  const notice = page.locator(".notice").filter({ hasText: "切断されました" });
  await expect(notice).toHaveCSS("z-index", "20");
  const reconnect = page.getByRole("button", { name: "再接続する" });
  await expect(reconnect).toBeVisible();
  await page.setViewportSize({ width: 320, height: 810 });
  // The minimap is hidden while disconnected, so nothing may cover the button.
  await expect
    .poll(() =>
      reconnect.evaluate((el) => {
        const bounds = el.getBoundingClientRect();
        const top = document.elementFromPoint(
          bounds.x + bounds.width / 2,
          bounds.y + bounds.height / 2,
        );
        return top === el || el.contains(top);
      }),
    )
    .toBe(true);
  await reconnect.click();
  await expect(badge).toHaveText("1 人");
  await expect(dot).toHaveCSS("background-color", "rgb(71, 220, 120)");
});
