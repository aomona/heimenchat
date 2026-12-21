import { expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
export async function authenticator(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  const { authenticatorId } = await cdp.send(
    "WebAuthn.addVirtualAuthenticator",
    {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    },
  );
  return { cdp, authenticatorId };
}
export async function register(page: Page, url = "/") {
  const device = await authenticator(page);
  await page.goto(url);
  await page.getByText("アカウントを作成").click();
  await page.getByLabel("表示名").fill("テスト" + randomUUID().slice(0, 8));
  await page.getByRole("button", { name: "Create with passkey" }).click();
  await page.getByText("そのまま入る").click();
  await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible({
    timeout: 12000,
  });
  return device;
}
