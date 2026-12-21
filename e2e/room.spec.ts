import { test, expect } from "@playwright/test";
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
    await page.goto("/");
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
  await page.goto("/");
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
