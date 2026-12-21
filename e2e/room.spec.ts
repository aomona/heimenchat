import { register, authenticator } from "./passkey";
import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
test("two guests share movement, ranges and chat", async ({ browser }) => {
  const a = await browser.newPage(),
    b = await browser.newPage();
  const sent: string[] = [];
  a.on("websocket", (s) =>
    s.on("framesent", (e) => sent.push(String(e.payload))),
  );
  const frames: string[] = [];
  b.on("websocket", (s) =>
    s.on("framereceived", (e) => frames.push(String(e.payload))),
  );
  for (const page of [a, b]) {
    page.on("pageerror", console.error);
    await register(page);
    await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();
  }
  await expect(a.getByText(/2 人/)).toBeVisible();
  const viewport = a.locator('[aria-label="ミニマップ"] rect');
  const width = await viewport.getAttribute("width");
  await a.getByRole("button", { name: "拡大" }).click();
  await expect(viewport).not.toHaveAttribute("width", width!);
  await a.getByRole("button", { name: "縮小" }).click();
  const selfDot = a.locator('[aria-label="ミニマップ"] circle[r="3.5"]');
  const initial = await selfDot.getAttribute("cx");
  await a.mouse.move(200, 300);
  await a.mouse.down();
  await a.mouse.move(1100, 300, { steps: 15 });
  await a.mouse.up();
  await expect(selfDot).not.toHaveAttribute("cx", initial!);
  expect(sent.filter((f) => f.includes('"move"'))).toHaveLength(0);
  await a.mouse.click(200, 300);

  await expect
    .poll(() =>
      frames.some((f) =>
        JSON.parse(f).people?.some((p: { x: number }) => p.x < -100),
      ),
    )
    .toBe(true);
  await a.getByRole("button", { name: "音声の距離" }).click();
  await a.getByRole("slider").first().press("Home");
  await expect
    .poll(() => frames.some((f) => f.includes('"speak":40')))
    .toBe(true);
  await expect(a.locator("[data-range=speak]")).toHaveCSS("opacity", "0.26");
  await a.getByRole("button", { name: "閉じる" }).click();
  await expect(a.locator("[data-range=speak]")).toHaveCSS("opacity", "0");
  await a.keyboard.press("/");
  const editor = a.getByRole("textbox");
  await expect(editor).toBeFocused();
  await expect(editor).not.toHaveAttribute("placeholder");
  await expect
    .poll(() => editor.evaluate((el) => el.clientWidth))
    .toBeLessThan(40);
  const ime = await a.context().newCDPSession(a);
  await ime.send("Input.imeSetComposition", {
    text: "こんに",
    selectionStart: 3,
    selectionEnd: 3,
  });
  await expect(b.getByText("こんに")).toBeVisible();
  await ime.send("Input.insertText", { text: "こんにちは" });
  await editor.press("Escape");
  await expect(b.getByText("こんに")).toHaveCount(0);
  await a.keyboard.press("/");
  await editor.fill("こんにちは");
  await editor.press("Enter");
  await expect(b.getByText(/こんにちは/)).toBeVisible();
  await a.close();
  await expect(b.getByText(/1 人/)).toBeVisible();
});

test("local drag moves the range overlay without a server echo", async ({
  page,
}) => {
  await page.routeWebSocket("**/ws", (socket) => {
    socket.send(
      JSON.stringify({
        id: "local",
        people: [
          {
            id: "local",
            name: "test",
            x: 400,
            y: 240,
            hear: 180,
            speak: 140,
            live: false,
          },
        ],
      }),
    );
  });
  await register(page);
  await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();
  await expect(page.locator(".board canvas")).toBeVisible();
  await page.getByRole("button", { name: "音声の距離" }).click();
  const ring = page.locator("[data-range=speak]");
  const center = async () => {
    const box = (await ring.boundingBox())!;
    return box.x + box.width / 2;
  };
  await expect.poll(center).toBeCloseTo(640, 0);
  await page.mouse.move(640, 360);
  await page.mouse.down();
  await page.mouse.move(760, 360, { steps: 8 });
  await expect
    .poll(center, { timeout: 650, intervals: [20] })
    .toBeGreaterThan(755);
  await page.mouse.up();
});

test("camera pans, anchors zoom at cursor and coasts after drag", async ({
  page,
}) => {
  await page.routeWebSocket("**/ws", (socket) =>
    socket.send(
      JSON.stringify({
        id: "local",
        people: [
          {
            id: "local",
            name: "test",
            x: 400,
            y: 240,
            hear: 180,
            speak: 140,
            live: false,
          },
        ],
      }),
    ),
  );
  await register(page);
  await page.getByRole("button", { name: "音声の距離" }).click();
  const ring = page.locator("[data-range=speak]");
  const position = async () => {
    const box = (await ring.boundingBox())!;
    return {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      w: box.width,
    };
  };
  await expect.poll(async () => (await position()).x).toBeCloseTo(640, 0);
  await page.mouse.move(500, 300);
  await page.mouse.wheel(90, 40);
  await expect.poll(async () => (await position()).x).toBeCloseTo(550, 0);
  const canvas = page.locator(".board canvas");
  await canvas.dispatchEvent("wheel", {
    clientX: 500,
    clientY: 300,
    deltaY: -77,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await expect.poll(async () => (await position()).w).toBeGreaterThan(556);
  const zoomed = await position();
  expect(zoomed.x).toBeCloseTo(500 + (50 * zoomed.w) / 280, 0);
  expect(zoomed.y).toBeCloseTo(300 + (20 * zoomed.w) / 280, 0);
  // Fix the release velocity independently of CI rendering and automation latency.
  const cdp = await page.context().newCDPSession(page);
  const start = Date.now() / 1000 - 0.2;
  for (let i = 0; i <= 8; i++) {
    await cdp.send("Input.dispatchMouseEvent", {
      type: i === 0 ? "mousePressed" : i === 8 ? "mouseReleased" : "mouseMoved",
      x: 100 + Math.min(7, i) * 40,
      y: 240,
      button: "left",
      buttons: i === 8 ? 0 : 1,
      clickCount: 1,
      timestamp: start + i * 0.02,
    });
  }
  const before = { x: zoomed.x + 280 };
  await expect
    .poll(async () => (await position()).x)
    .toBeGreaterThan(before.x + 5);
  await page.getByRole("button", { name: "自分の位置に戻る" }).click();
  await expect.poll(async () => (await position()).x).toBeCloseTo(640, 0);
});

const welcome = (id: string) =>
  JSON.stringify({
    id,
    voice: false,
    people: [
      { id, name: "test", x: 400, y: 240, hear: 180, speak: 140, live: false },
    ],
  });

test("badge stays orange until a welcome listing self arrives, then turns green", async ({
  page,
}) => {
  let server: { send: (message: string) => void } | undefined;
  await page.routeWebSocket("**/ws", (socket) => {
    server = socket;
    // A welcome that does not list the recipient must not mark the room connected.
    socket.send(JSON.stringify({ id: "ghost", voice: false, people: [] }));
  });
  await authenticator(page);
  await page.goto("/");
  await page.getByText("アカウントを作成").click();
  await page.getByLabel("表示名").fill("テスト" + randomUUID().slice(0, 8));
  await page.getByRole("button", { name: "Create with passkey" }).click();
  await expect.poll(() => server !== undefined).toBe(true);
  // Board mount takes longer than frame delivery, so the invalid welcome above
  // has already been processed by the time the canvas appears.
  await expect(page.locator(".board canvas")).toBeVisible();
  const dot = page.locator('header [data-slot="badge"] em');
  const badge = page.locator('header [data-slot="badge"]');
  await expect(dot).toHaveCSS("background-color", "rgb(252, 176, 94)");
  await expect(badge).toHaveText("接続中");
  await expect(page.getByRole("img", { name: "ミニマップ" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "再接続する" })).toHaveCount(0);
  server!.send(welcome("me"));
  await expect(dot).toHaveCSS("background-color", "rgb(71, 220, 120)");
  await expect(badge).toHaveText("1 人");
  // The valid welcome sets me, which auto-opens the onboarding dialog; the
  // modal hides the rest of the page from accessibility, so finish onboarding
  // before asserting the minimap.
  await page.getByText("そのまま入る").click();
  await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();
});

test("server-side close turns the badge orange, hides the minimap and offers manual reconnect", async ({
  page,
}) => {
  let server:
    | { send: (message: string) => void; close: () => void }
    | undefined;
  await page.routeWebSocket("**/ws", (socket) => {
    server = socket;
    socket.send(welcome("me"));
  });
  await register(page);
  const dot = page.locator('header [data-slot="badge"] em');
  const badge = page.locator('header [data-slot="badge"]');
  await expect(dot).toHaveCSS("background-color", "rgb(71, 220, 120)");
  await expect(badge).toHaveText("1 人");
  await expect.poll(() => server !== undefined).toBe(true);
  server!.close();
  await expect(page.getByText("切断されました").first()).toBeVisible();
  await expect(dot).toHaveCSS("background-color", "rgb(252, 176, 94)");
  await expect(badge).toHaveText("切断されました");
  await expect(page.getByRole("img", { name: "ミニマップ" })).toHaveCount(0);
  const notice = page.locator(".notice").filter({ hasText: "切断されました" });
  await expect(notice).toHaveCSS("z-index", "20");
  const reconnect = page.getByRole("button", { name: "再接続する" });
  await expect(reconnect).toBeVisible();
  // Reconnection is manual only: no auto-reconnect while waiting.
  await page.waitForTimeout(500);
  await expect(badge).toHaveText("切断されました");
  await reconnect.click();
  await expect(badge).toHaveText("1 人");
  await expect(dot).toHaveCSS("background-color", "rgb(71, 220, 120)");
  await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();
});

test("a replaced notice keeps the badge orange with a reconnect button and no minimap", async ({
  page,
}) => {
  let server: { send: (message: string) => void } | undefined;
  await page.routeWebSocket("**/ws", (socket) => {
    server = socket;
    socket.send(welcome("me"));
  });
  await register(page);
  const dot = page.locator('header [data-slot="badge"] em');
  await expect(dot).toHaveCSS("background-color", "rgb(71, 220, 120)");
  await expect.poll(() => server !== undefined).toBe(true);
  server!.send(JSON.stringify({ replaced: true }));
  await expect(
    page.getByText("別の接続で入室しました").first(),
  ).toBeVisible();
  await expect(dot).toHaveCSS("background-color", "rgb(252, 176, 94)");
  await expect(page.getByRole("button", { name: "再接続する" })).toBeVisible();
  await expect(page.getByRole("img", { name: "ミニマップ" })).toHaveCount(0);
});
