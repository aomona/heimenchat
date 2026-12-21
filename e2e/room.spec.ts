import { test, expect } from "@playwright/test";
test("two guests share movement, ranges and chat", async ({ browser }) => {
  const a = await browser.newPage(),
    b = await browser.newPage();
  const frames: string[] = [];
  b.on("websocket", (s) =>
    s.on("framereceived", (e) => frames.push(String(e.payload))),
  );
  for (const page of [a, b]) {
    page.on("pageerror", console.error);
    await page.goto("/");
    await expect(page.locator("canvas")).toBeVisible();
  }
  await expect(a.getByText(/2 人/)).toBeVisible();
  await a.locator("canvas").click({ position: { x: 50, y: 60 } });
  await expect
    .poll(() =>
      frames.some((f) =>
        JSON.parse(f).people?.some((p: { x: number }) => p.x < 150),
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
