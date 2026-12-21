import { register } from "./passkey";
import { test, expect } from "@playwright/test";
test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  },
});
test("microphone offer, remote track, answer and unsubscribe with a simulated SFU", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const Native = window.WebSocket;
    class Fake extends EventTarget {
      readyState = 1;
      onmessage?: (e: MessageEvent) => void;
      server = new RTCPeerConnection();
      emit(data: unknown) {
        this.onmessage?.(
          new MessageEvent("message", { data: JSON.stringify(data) }),
        );
      }
      constructor() {
        super();
        const p = { x: 300, y: 200, hear: 140, speak: 140, live: true };
        setTimeout(
          () =>
            this.emit({
              id: "a",
              voice: true,
              people: [
                { ...p, id: "a", name: "A" },
                { ...p, id: "b", name: "B" },
              ],
            }),
          50,
        );
      }
      async send(raw: string) {
        const m = JSON.parse(raw);
        if (m.op === "publish") {
          await this.server.setRemoteDescription({ type: "offer", sdp: m.sdp });
          await this.server.setLocalDescription(
            await this.server.createAnswer(),
          );
          if (this.server.iceGatheringState !== "complete")
            await new Promise<void>((resolve) => {
              this.server.onicegatheringstatechange = () => {
                if (this.server.iceGatheringState === "complete") resolve();
              };
            });
          this.emit({
            reply: { sessionDescription: this.server.localDescription },
          });
          this.emit({ near: ["b"] });
        } else if (m.op === "pull") {
          const track = this.server.getReceivers()[0].track;
          const tr = this.server.addTransceiver(track, {
            direction: "sendonly",
          });
          await this.server.setLocalDescription(
            await this.server.createOffer(),
          );
          this.emit({
            reply: {
              sessionDescription: this.server.localDescription,
              tracks: [{ mid: tr.mid }],
            },
          });
        } else if (m.op === "answer") {
          await this.server.setRemoteDescription({
            type: "answer",
            sdp: m.sdp,
          });
          this.emit({ reply: {} });
          document.body.dataset.answer = "ok";
        } else if (m.type === "range") this.emit({ near: [] });
        else if (m.op === "drop") {
          document.body.dataset.drop = m.mid;
          this.emit({ reply: {} });
        }
      }
      close() {
        this.server.close();
      }
    }
    window.WebSocket = class extends Native {
      constructor(url: string) {
        if (url.endsWith("/ws")) return new Fake() as unknown as WebSocket;
        super(url);
      }
    };
  });
  await register(page);
  await page.getByRole("button", { name: "音声に参加" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-answer", "ok");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("button", { name: "音声", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("slider")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "音声から退出" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "音声の距離" }).click();
  await page.getByRole("slider").first().press("Home");
  await expect(page.locator("body")).toHaveAttribute("data-drop", "1");
  await page.getByRole("button", { name: "音声から退出" }).click();
  await expect(page.getByRole("button", { name: "音声に参加" })).toBeVisible();
});
