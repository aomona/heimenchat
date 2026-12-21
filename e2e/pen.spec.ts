import { test, expect, type Browser, type Page } from "@playwright/test";
import { register } from "./passkey";

type Frame = {
  id?: string;
  ink?: {
    owner: string;
    key: string;
    points: unknown[];
    done: boolean;
    size?: number;
    color?: string;
  };
  erase?: { owner: string; key: string };
};

// Collect every JSON frame a page receives over its WebSocket.
function watch(page: Page) {
  const frames: Frame[] = [];
  page.on("websocket", (ws) =>
    ws.on("framereceived", (event) => {
      try {
        frames.push(JSON.parse(String(event.payload)) as Frame);
      } catch {
        // Ignore non-JSON frames.
      }
    }),
  );
  return frames;
}

const inks = (frames: Frame[]) => frames.flatMap((f) => (f.ink ? [f.ink] : []));
const erases = (frames: Frame[]) =>
  frames.flatMap((f) => (f.erase ? [f.erase] : []));

// Register two accounts and wait until they see each other in the plaza.
async function pair(browser: Browser) {
  const a = await browser.newPage();
  const b = await browser.newPage();
  const aFrames = watch(a);
  const bFrames = watch(b);
  for (const page of [a, b]) {
    page.on("pageerror", console.error);
    await register(page);
  }
  await expect(a.getByText(/2 人/)).toBeVisible();
  await expect(b.getByText(/2 人/)).toBeVisible();
  // The welcome frame carries the connection id the server assigns to a.
  const me = aFrames.find((f) => typeof f.id === "string")?.id;
  expect(me, "sender id from its welcome frame").toBeTruthy();
  return { a, b, bFrames, me: me! };
}

// Drag across the middle of the board, clear of header, footer and minimap.
// The stroke stays near the screen center, which maps next to the drawer's
// own avatar; at the default 1280x720 viewport and zoom 1 every spawn slot
// lies inside the peer's camera view, so the peer renders at least part of
// the stroke wherever the two accounts spawn.
async function stroke(page: Page) {
  await page.mouse.move(560, 280);
  await page.mouse.down();
  await page.mouse.move(760, 400, { steps: 12 });
  await page.mouse.up();
}

// All ink frames of one stroke combined. The final done frame can carry
// empty points when an earlier batch already flushed them, so no single
// frame is guaranteed to hold the whole stroke.
function strokeInk(frames: Frame[], owner: string, key: string) {
  const parts = inks(frames).filter(
    (i) => i.owner === owner && i.key === key,
  );
  return {
    coords: parts.flatMap((i) => i.points),
    done: parts.some((i) => i.done === true),
  };
}

// Non-transparent pixels on a page's pen layer. The pen layer is the only
// fixed-position canvas; the board and shared-screen canvases are not.
function inkPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = Array.from(document.querySelectorAll("canvas")).find(
      (c) => getComputedStyle(c).position === "fixed",
    );
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return -1;
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 0) count++;
    return count;
  });
}

test("pen strokes reach the peer as ink frames and undo erases them", async ({
  browser,
}) => {
  const { a, b, bFrames, me } = await pair(browser);
  const doneInks = () =>
    inks(bFrames).filter((i) => i.done === true && i.owner === me);
  const pen = a.getByRole("button", { name: "ペン", exact: true });
  await pen.click();

  // Pixel baseline on the peer's pen layer before any stroke is drawn.
  const baseline = await inkPixels(b);
  expect(baseline, "peer pen layer canvas").toBeGreaterThanOrEqual(0);

  await stroke(a);

  // The peer receives {ink:{owner,key,points,done}} for the drawn stroke.
  await expect.poll(() => doneInks().length).toBeGreaterThan(0);
  const first = doneInks().at(-1)!;
  expect(typeof first.key).toBe("string");
  expect(first.key).not.toBe("");
  const firstStroke = strokeInk(bFrames, me, first.key);
  expect(firstStroke.coords.length).toBeGreaterThanOrEqual(2);
  expect(
    firstStroke.coords.every(
      (c) => typeof c === "number" && Number.isFinite(c),
    ),
  ).toBe(true);
  expect(firstStroke.done).toBe(true);

  // The peer renders the stroke: ink pixels appear on its pen layer.
  await expect.poll(() => inkPixels(b)).toBeGreaterThan(baseline);

  // Meta+z on macOS, Control+z elsewhere: the peer receives {erase:{owner,key}}.
  const beforeErase = erases(bFrames).length;
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await a.keyboard.press(`${modifier}+z`);
  await expect.poll(() => erases(bFrames).length).toBeGreaterThan(beforeErase);
  const kicked = erases(bFrames).at(-1)!;
  expect(kicked.owner).toBe(me);
  expect(kicked.key).toBe(first.key);

  // Once the erase renders, the peer's pen layer returns to the baseline.
  await expect.poll(() => inkPixels(b)).toBe(baseline);

  // The footer 元に戻す button undoes the next stroke the same way.
  if ((await pen.getAttribute("aria-pressed")) === "false") await pen.click();
  const beforeInk = doneInks().length;
  await stroke(a);
  await expect.poll(() => doneInks().length).toBeGreaterThan(beforeInk);
  const second = doneInks().at(-1)!;
  const secondStroke = strokeInk(bFrames, me, second.key);
  expect(secondStroke.coords.length).toBeGreaterThanOrEqual(2);
  expect(secondStroke.done).toBe(true);
  await expect.poll(() => inkPixels(b)).toBeGreaterThan(baseline);

  const beforeButtonErase = erases(bFrames).length;
  await a.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect
    .poll(() => erases(bFrames).length)
    .toBeGreaterThan(beforeButtonErase);
  const undone = erases(bFrames).at(-1)!;
  expect(undone.owner).toBe(me);
  expect(undone.key).toBe(second.key);
  await expect.poll(() => inkPixels(b)).toBe(baseline);

  // Close the pages so the two sessions end here instead of lingering as
  // ghost people into every later test (browser.newPage pages are only
  // closed with the browser at the end of the whole run).
  await Promise.all([a.close(), b.close()]);
});

// Keyboard movement keeps working while the pen is enabled and even while a
// stroke is held down: the pen canvas only takes pointer input.
test("WASD moves the avatar while the pen draws", async ({ browser }) => {
  const { a, b } = await pair(browser);
  const coord = async () => {
    const box = (await a.locator("[data-range=speak]").boundingBox())!;
    return box.x + box.width / 2;
  };
  await a.getByRole("button", { name: "ペン", exact: true }).click();
  const start = await coord();
  // Hold a stroke mid-draw and walk with the keyboard.
  await a.mouse.move(560, 280);
  await a.mouse.down();
  await a.mouse.move(600, 320, { steps: 2 });
  await a.keyboard.down("d");
  await expect.poll(coord).toBeGreaterThan(start + 30);
  await a.keyboard.up("d");
  await a.mouse.up();
  // The stroke finished cleanly: undo erases it from the own layer.
  expect(await inkPixels(a)).toBeGreaterThan(0);
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await a.keyboard.press(`${modifier}+z`);
  await expect.poll(() => inkPixels(a)).toBe(0);
  await Promise.all([a.close(), b.close()]);
});

test("pen style picker sends size and color with the ink frames", async ({
  browser,
}) => {
  const { a, b, bFrames, me } = await pair(browser);
  const pen = a.getByRole("button", { name: "ペン", exact: true });
  await pen.click();

  // The style picker appears next to the pen button while drawing is on.
  const style = a.getByRole("button", { name: "ペンの太さと色" });
  await style.click();
  await a.getByRole("button", { name: "太", exact: true }).click();
  await a.getByRole("button", { name: "ローズ" }).click();
  // Toggle the picker closed so the canvas receives the next pointer events.
  await style.click();

  const baseline = await inkPixels(b);
  await stroke(a);

  // The peer receives the chosen size and color with every ink batch.
  const styled = () =>
    inks(bFrames).filter(
      (i) => i.owner === me && i.size === 12 && i.color === "#f43f5e",
    );
  await expect.poll(() => styled().length).toBeGreaterThan(0);
  await expect
    .poll(() => styled().filter((i) => i.done === true).length)
    .toBeGreaterThan(0);
  // The peer renders the thick colored stroke.
  await expect.poll(() => inkPixels(b)).toBeGreaterThan(baseline);

  await Promise.all([a.close(), b.close()]);
});
