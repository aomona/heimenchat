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
  await a.getByRole("slider").first().press("Home");
  await expect
    .poll(() => frames.some((f) => f.includes('"speak":40')))
    .toBe(true);
  await a.getByPlaceholder("メッセージを入力").fill("こんにちは");
  await a.getByRole("button", { name: "送信" }).click();
  await expect(b.getByText(/こんにちは/)).toBeVisible();
  await a.close();
  await expect(b.getByText(/1 人/)).toBeVisible();
});
