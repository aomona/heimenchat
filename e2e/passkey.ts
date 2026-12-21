import { expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
export async function register(page: Page, url = "/") {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  await page.goto(url);
  await page.getByText("アカウントを作成").click();
  await page.getByLabel("表示名").fill("テスト" + randomUUID().slice(0, 8));
  await page.getByRole("button", { name: "Create with passkey" }).click();
  await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible({
    timeout: 12000,
  });
}
