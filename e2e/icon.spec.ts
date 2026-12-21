import { test, expect } from "@playwright/test";
import { register, authenticator } from "./passkey";

test("profile icon survives sign-in from another browser", async ({
  page,
  browser,
}) => {
  const original = await register(page);

  // Save a generated profile icon through the onboarding dialog.
  await page.evaluate(() => sessionStorage.setItem("onboarding", "1"));
  await page.reload();
  const onboarding = page.getByRole("dialog");
  await expect(onboarding).toBeVisible();
  await onboarding.getByLabel("marble", { exact: true }).click();
  await onboarding.getByRole("button", { name: "保存して広場へ" }).click();
  await expect(onboarding).toHaveCount(0);
  await expect(page.getByText("1 人")).toBeVisible();

  // Confirm the icon was stored and is fetchable on the original browser.
  const profile = await (await page.request.get("/api/auth/session")).json();
  expect(profile.icon).toBeTruthy();
  const iconId = profile.icon as string;
  const iconResponse = await page.request.get("/api/auth/icon/" + iconId);
  expect(iconResponse.ok()).toBe(true);
  expect(iconResponse.headers()["content-type"]).toBe("image/jpeg");
  const iconBytes = await iconResponse.body();

  // Copy the passkey credential into a fresh browser context (no shared
  // cookies), matching the cross-device technique from auth.spec.ts.
  const { credentials } = await original.cdp.send("WebAuthn.getCredentials", {
    authenticatorId: original.authenticatorId,
  });
  const other = await browser.newPage();
  const next = await authenticator(other);
  await next.cdp.send("WebAuthn.addCredential", {
    authenticatorId: next.authenticatorId,
    credential: credentials[0],
  });

  // Track icon fetches on the new browser.
  const iconFetches: number[] = [];
  other.on("response", (r) => {
    if (r.url().includes("/api/auth/icon/")) iconFetches.push(r.status());
  });

  // Sign in on the new browser.
  await other.goto("/");
  await other.getByText("Log in with passkey").click();
  await expect(other.getByText("1 人")).toBeVisible();

  // The original browser is evicted by the new connection.
  await expect(
    page.getByText("別の接続で入室しました").first(),
  ).toBeVisible();

  // The new browser's session must return the same icon ID.
  const otherProfile = await (
    await other.request.get("/api/auth/session")
  ).json();
  expect(otherProfile.icon).toBe(iconId);

  // The icon must fetch successfully on the new browser with identical bytes.
  const otherIcon = await other.request.get("/api/auth/icon/" + iconId);
  expect(otherIcon.ok()).toBe(true);
  expect(otherIcon.headers()["content-type"]).toBe("image/jpeg");
  expect(await otherIcon.body()).toEqual(iconBytes);

  // The board must have requested the icon over the network.
  await expect
    .poll(() => iconFetches.filter((s) => s === 200).length)
    .toBeGreaterThan(0);

  // Verify the rendered avatar: the default self avatar is a solid blue
  // circle (0x174ffa). A loaded icon covers it, so strongly-blue pixels
  // drop to near zero once the texture is applied.
  const canvas = other.locator(".board canvas");
  await expect(canvas).toBeVisible();
  const countDefaultBlue = async () => {
    const image = await canvas.screenshot();
    return other.evaluate(async (encoded) => {
      const img = new Image();
      img.src = "data:image/png;base64," + encoded;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
      let blue = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (
          pixels[i + 3] > 200 &&
          pixels[i + 2] > 200 &&
          pixels[i] < 55 &&
          pixels[i + 1] < 115
        )
          blue++;
      }
      return blue;
    }, image.toString("base64"));
  };

  // With the icon rendered, the default blue circle is covered.
  await expect.poll(countDefaultBlue).toBeLessThan(200);

  await other.close();
});
