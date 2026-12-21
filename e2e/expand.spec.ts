import { register } from "./passkey";
import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Capture the page's real /ws WebSocket on every navigation so the test can
// inject synthetic inbound messages on the authenticated connection.
async function captureSocket(page: Page) {
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    window.WebSocket = class extends Native {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols);
        if (String(url).endsWith("/ws"))
          (window as unknown as { __ws?: WebSocket }).__ws = this;
      }
    };
  });
}

// Collect every frame the page receives on the /ws socket so the test can
// learn the server-assigned identity and spawn position of the current user.
function watchSocket(page: Page) {
  const received: string[] = [];
  page.on("websocket", (ws) => {
    if (!ws.url().endsWith("/ws")) return;
    ws.on("framereceived", ({ payload }) => received.push(String(payload)));
  });
  return { received };
}

// Wait until the captured /ws socket is open.
async function waitForSocket(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const ws = (window as unknown as { __ws?: WebSocket }).__ws;
        return ws?.readyState === WebSocket.OPEN;
      }),
    )
    .toBe(true);
}

// Dispatch a synthetic inbound message on the captured socket. The app's
// ws.onmessage handler processes it exactly like a real server frame.
async function injectMessage(page: Page, message: unknown) {
  await page.evaluate((data) => {
    const ws = (window as unknown as { __ws?: WebSocket }).__ws;
    if (!ws || ws.readyState !== WebSocket.OPEN)
      throw new Error("captured /ws socket is not open");
    ws.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(data) }),
    );
  }, message);
}

type Me = { id: string; x: number; y: number; hear: number };

// Find the current user's Person in the received frames. The server's first
// message carries { id, people: [...] } where id is our own identity and
// people includes our own Person record with x, y, and hear.
function findMe(frames: string[]): Me | null {
  let myId: string | null = null;
  for (const f of frames) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(f);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const m = parsed as Record<string, unknown>;
    if (typeof m.id === "string" && !myId) myId = m.id;
    if (!myId || !Array.isArray(m.people)) continue;
    const me = (m.people as Record<string, unknown>[]).find(
      (p) => p.id === myId,
    );
    if (
      me &&
      typeof me.x === "number" &&
      typeof me.y === "number" &&
      typeof me.hear === "number"
    ) {
      return { id: myId, x: me.x, y: me.y, hear: me.hear };
    }
  }
  return null;
}

function fakePerson(
  id: string,
  x: number,
  y: number,
  screen: string,
): Record<string, unknown> {
  return {
    id,
    name: "Fake",
    x,
    y,
    hear: 180,
    speak: 140,
    live: false,
    screen,
  };
}

// Read the computed blur radius (px) from the first .screenPanel element's filter.
async function blurRadius(page: Page): Promise<number> {
  return page
    .locator(".screenPanel")
    .first()
    .evaluate((el) => {
      const filter = getComputedStyle(el).filter;
      const match = /blur\(([\d.]+)px\)/.exec(filter);
      return match ? parseFloat(match[1]) : -1;
    });
}

test("screen panel dialog opens, Escape closes, blur tracks hear range", async ({
  page,
}) => {
  // Fail the MoQ handout so RemoteScreen never reaches an external relay.
  await page.route("**/api/auth/moq", (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ error: "moq disabled in test" }),
    }),
  );

  await captureSocket(page);
  const { received } = watchSocket(page);
  await register(page);
  await waitForSocket(page);

  // Learn the current user's position and hear range from server frames.
  let me: Me | null = null;
  await expect
    .poll(() => {
      me = findMe(received);
      return me !== null;
    })
    .toBe(true);
  if (!me) throw new Error("could not determine current user position");

  // --- Within hear range: distance 0, so blur must be 0 ---
  const nearId = randomUUID();
  await injectMessage(page, {
    people: [fakePerson(nearId, me.x, me.y, randomUUID())],
  });

  const nearPanel = page.locator(".screenPanel").first();
  await expect(nearPanel).toBeVisible();

  // Distance 0 <= me.hear, so t = 0 and blur(0.00px).
  await expect.poll(() => blurRadius(page)).toBe(0);

  // Click the panel: the dialog opens.
  await nearPanel.click();
  await expect(page.locator(".screenPanelDialog")).toBeVisible();

  // Escape closes the dialog.
  await page.keyboard.press("Escape");
  await expect(page.locator(".screenPanelDialog")).toBeHidden();

  // --- Outside hear range: distance > me.hear + 100, so blur > 0 ---
  // Remove the near person and inject a far one in the same frame.
  const farId = randomUUID();
  await injectMessage(page, {
    people: [
      fakePerson(farId, me.x + me.hear + 200, me.y, randomUUID()),
    ],
    left: nearId,
  });

  const farPanel = page.locator(".screenPanel").first();
  await expect(farPanel).toBeVisible();

  // Distance = me.hear + 200, so t = min(1, 200/100) = 1 and blur(7.00px).
  await expect.poll(() => blurRadius(page)).toBeGreaterThan(0);
});
