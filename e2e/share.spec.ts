import { register } from "./passkey";
import { test, expect, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";

// Replace getDisplayMedia with a canvas captureStream track so no real
// screen pickup or browser picker is involved.
async function fakeDisplayCapture(page: Page) {
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 480;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#c04040";
      ctx.fillRect(0, 0, 640, 480);
      const stream = canvas.captureStream(5);
      (window as unknown as { __displayTrack: MediaStreamTrack }).__displayTrack =
        stream.getVideoTracks()[0];
      return stream;
    };
  });
}

// Simulate the user dismissing the browser screen-picker dialog.
async function cancelDisplayCapture(page: Page) {
  await page.addInitScript(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      throw new DOMException("Permission denied", "NotAllowedError");
    };
  });
}

// Collect every frame the page sends and receives on the /ws socket.
function watchSocket(page: Page) {
  const sent: string[] = [];
  const received: string[] = [];
  page.on("websocket", (ws) => {
    if (!ws.url().endsWith("/ws")) return;
    ws.on("framesent", ({ payload }) => sent.push(String(payload)));
    ws.on("framereceived", ({ payload }) => received.push(String(payload)));
  });
  return { sent, received };
}

// Capture the page's real /ws WebSocket on every navigation so the test can
// speak the room protocol over the authenticated connection. Mocking the MoQ
// handout cannot work here: the client would still need a live WebTransport
// relay before it ever announces the screen.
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

// Send a screen announcement (or its removal) on the captured socket.
async function sendScreen(page: Page, screen: string | null) {
  await page.evaluate((value) => {
    const ws = (window as unknown as { __ws?: WebSocket }).__ws;
    if (!ws || ws.readyState !== WebSocket.OPEN)
      throw new Error("captured /ws socket is not open");
    ws.send(JSON.stringify({ type: "screen", screen: value }));
  }, screen);
}

type ScreenPerson = { id: string; screen?: string };
type PeopleFrame = { people: ScreenPerson[] };

function isPeopleFrame(value: unknown): value is PeopleFrame {
  if (typeof value !== "object" || value === null) return false;
  const people = (value as { people?: unknown }).people;
  return (
    Array.isArray(people) &&
    people.every(
      (p) =>
        typeof p === "object" &&
        p !== null &&
        typeof (p as { id?: unknown }).id === "string",
    )
  );
}

// Keep only the frames that carry a people array. The type predicate keeps
// unparseable frames out of the result type, so callers never need
// non-null assertions on possibly-null parses.
function peopleFrames(frames: string[]): PeopleFrame[] {
  const out: PeopleFrame[] = [];
  for (const f of frames) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(f);
    } catch {
      continue;
    }
    if (isPeopleFrame(parsed)) out.push(parsed);
  }
  return out;
}

// Sent frames that announce a screen. Failure cleanup may send
// {"type":"screen","screen":null} to clear server state; only a non-null
// screen counts as an announcement.
function screenAnnouncements(frames: string[]): unknown[] {
  const out: unknown[] = [];
  for (const f of frames) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(f);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const msg = parsed as { type?: unknown; screen?: unknown };
    if (
      msg.type === "screen" &&
      msg.screen !== null &&
      msg.screen !== undefined
    )
      out.push(parsed);
  }
  return out;
}

test.describe("screen share cleanup", () => {
  test("cleans up the display track and button when /api/auth/moq fails", async ({
    page,
  }) => {
    await fakeDisplayCapture(page);
    await page.route("**/api/auth/moq", (route) =>
      route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "moq unavailable" }),
      }),
    );
    const { sent } = watchSocket(page);
    await register(page);
    await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();

    const share = page.getByRole("button", { name: "画面共有" });
    await expect(share).toBeVisible();
    await share.click();

    // The moq request failed: the button must return to its idle state and
    // the captured display track must be stopped.
    await expect(share).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __displayTrack?: MediaStreamTrack })
              .__displayTrack?.readyState,
        ),
      )
      .toBe("ended");
    // Cleanup after the failure may send {"type":"screen","screen":null};
    // no non-null screen may ever be announced.
    expect(screenAnnouncements(sent)).toHaveLength(0);
  });

  test("cleans up the button when the user cancels the picker", async ({
    page,
  }) => {
    await cancelDisplayCapture(page);
    const { sent } = watchSocket(page);
    await register(page);
    await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();

    const share = page.getByRole("button", { name: "画面共有" });
    await expect(share).toBeVisible();
    await share.click();

    // User cancelled: the button returns to idle, nothing is announced.
    await expect(share).toBeVisible();
    expect(
      sent.filter((f) => f.includes('"screen"')),
    ).toHaveLength(0);
  });
});

test("two clients see screen announcements over the authenticated WebSocket", async ({
  browser,
}) => {
  const a = await browser.newPage();
  const b = await browser.newPage();

  // Grab A's real authenticated socket before the app connects.
  await captureSocket(a);
  // When the peer renders the announced screen it would ask for a MoQ
  // subscribe token and open a relay connection; fail that request locally
  // so the test never reaches an external service.
  await b.route("**/api/auth/moq", (route) =>
    route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ error: "moq disabled in test" }),
    }),
  );

  const watchB = watchSocket(b);

  for (const page of [a, b]) {
    await register(page);
    await expect(page.getByRole("img", { name: "ミニマップ" })).toBeVisible();
  }
  await waitForSocket(a);

  const screenId = randomUUID();

  // Announce the share directly on A's authenticated socket.
  await sendScreen(a, screenId);

  // The peer must see people[].screen carrying our id for the sharer.
  const findSharer = (): string | null => {
    const hit = peopleFrames(watchB.received)
      .flatMap((m) => m.people)
      .find((p) => p.screen === screenId);
    return hit ? hit.id : null;
  };
  await expect.poll(findSharer).not.toBeNull();
  const sharerId = findSharer();
  if (!sharerId) throw new Error("peer never saw the screen announcement");

  // Stop sharing; the same person must come back with screen omitted.
  const before = watchB.received.length;
  await sendScreen(a, null);

  await expect
    .poll(() =>
      peopleFrames(watchB.received.slice(before)).some((m) =>
        m.people.some((p) => p.id === sharerId && !("screen" in p)),
      ),
    )
    .toBe(true);

  await a.close();
  await b.close();
});
