import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Mic, MicOff, Send, Users, Headphones } from "lucide-react";
import { Voice } from "../voice";
import type { Person } from "../model";
import "../style.css";
export const Route = createFileRoute("/")({ component: Home });
const empty = {
  id: "",
  people: {} as Record<string, Person>,
  lines: [] as string[],
  enabled: false,
};
const useRoom = create(() => empty);
function Home() {
  const { id, people, lines, enabled } = useRoom();
  const me = people[id];
  const host = useRef<HTMLDivElement>(null),
    log = useRef<HTMLDivElement>(null);
  const socket = useRef<WebSocket | null>(null),
    voice = useRef<Voice | null>(null);
  const [status, setStatus] = useState("接続中"),
    [audio, setAudio] = useState("音声に参加");
  const [ranges, setRanges] = useState({ speak: 140, hear: 180 });
  function send(data: unknown) {
    if (socket.current?.readyState === 1)
      socket.current.send(JSON.stringify(data));
  }
  function stop(message = "音声に参加") {
    voice.current?.close();
    voice.current = null;
    send({ type: "off" });
    setAudio(message);
  }
  function mix() {
    const { people, id } = useRoom.getState();
    if (people[id]) voice.current?.mix(people[id], people);
  }
  async function toggle() {
    if (voice.current) return stop();
    setAudio("接続中…");
    let v: Voice | undefined;
    try {
      v = new Voice(
        send,
        () => {
          if (voice.current === v) stop("音声を再試行");
        },
        mix,
      );
      voice.current = v;
      await v.start();
      if (v === voice.current) setAudio("音声から退出");
    } catch {
      if (!v || voice.current === v) stop("音声を再試行");
    }
  }
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [lines]);
  useEffect(() => {
    let disposed = false,
      destroy: (() => void) | undefined;
    import("../board").then(async ({ board }) => {
      if (disposed) return;
      destroy = await board(host.current!, useRoom.getState);
      if (disposed) destroy();
    });
    const ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws");
    socket.current = ws;
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if ("reply" in m) {
        voice.current?.pending?.(m.reply);
        return;
      }
      if (m.near && voice.current) {
        voice.current.targets = m.near;
        void voice.current.sync();
        return;
      }
      if (m.id) {
        useRoom.setState({ id: m.id, enabled: m.voice });
        setStatus("接続済み");
      }
      if (m.people || m.left) {
        const people = { ...useRoom.getState().people };
        for (const p of m.people ?? []) people[p.id] = p;
        if (m.left) delete people[m.left];
        useRoom.setState({ people });
        mix();
      }
      if (m.line)
        useRoom.setState((s) => ({ lines: [...s.lines.slice(-79), m.line] }));
    };
    ws.onclose = () => {
      stop();
      useRoom.setState(empty);
      setStatus("切断されました。再読み込みしてください");
    };
    let target: { x: number; y: number } | undefined;
    const el = host.current!;
    function move(e: PointerEvent) {
      if (!e.buttons && e.type !== "pointerdown") return;
      el.setPointerCapture(e.pointerId);
      const rect = el.getBoundingClientRect();
      target = {
        x: Math.round(((e.clientX - rect.left) * 800) / rect.width),
        y: Math.round(((e.clientY - rect.top) * 480) / rect.height),
      };
    }
    el.onpointerdown = el.onpointermove = move;
    const timer = setInterval(() => {
      if (target) {
        send({ type: "move", ...target });
        target = undefined;
      }
    }, 67);
    return () => {
      disposed = true;
      destroy?.();
      clearInterval(timer);
      ws.onclose = ws.onmessage = null;
      stop();
      ws.close();
      useRoom.setState(empty);
    };
  }, []);
  return (
    <main className="max-w-6xl mx-auto px-5 py-8">
      <header className="flex justify-between items-center mb-10">
        <b className="text-xl tracking-tight">◩ heimenchat</b>
        <span className="flex gap-2 items-center text-sm">
          <Users size={17} />
          {Object.keys(people).length} 人 · {status}
        </span>
      </header>
      <div className="grid lg:grid-cols-[1fr_310px] gap-6">
        <section>
          <div className="flex justify-between items-center mb-4">
            <h1 className="text-3xl font-bold">広場 01</h1>
            <button disabled={!enabled} onClick={toggle}>
              {me?.live ? <Mic /> : <MicOff />}
              {enabled ? audio : "音声未設定"}
            </button>
          </div>
          <div ref={host} className="board" />
          <p className="text-sm my-4">
            クリック・ドラッグで移動　·　{me?.name}
          </p>
          <div className="grid sm:grid-cols-2 gap-5">
            {(["speak", "hear"] as const).map((k) => (
              <label
                key={k}
                style={{ color: k === "speak" ? "#13775a" : "#6550b9" }}
              >
                <span className="flex gap-2">
                  {k === "speak" ? <Mic /> : <Headphones />}
                  {k === "speak" ? "声が届く距離" : "聞こえる距離"}
                  <b className="ml-auto">{ranges[k]}</b>
                </span>
                <input
                  className="w-full mt-3 accent-current"
                  type="range"
                  min="40"
                  max="360"
                  step="10"
                  value={ranges[k]}
                  onChange={(e) => {
                    const next = { ...ranges, [k]: +e.target.value };
                    setRanges(next);
                    send({ type: "range", ...next });
                  }}
                />
              </label>
            ))}
          </div>
        </section>
        <aside className="bg-white rounded-3xl p-5 flex flex-col min-h-72">
          <h2 className="font-bold">広場のチャット</h2>
          <div
            ref={log}
            className="flex-1 basis-0 overflow-auto my-5 text-sm break-all"
            aria-live="polite"
          >
            {!lines.length && "まだメッセージはありません"}
            {lines.map((s, i) => (
              <p className="mb-3" key={i}>
                {s}
              </p>
            ))}
          </div>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              send({
                type: "chat",
                text: new FormData(e.currentTarget).get("text"),
              });
              e.currentTarget.reset();
            }}
          >
            <input
              className="min-w-0 flex-1"
              name="text"
              placeholder="メッセージを入力"
              maxLength={200}
              required
            />
            <button disabled={!me} aria-label="送信">
              <Send size={18} />
            </button>
          </form>
        </aside>
      </div>
    </main>
  );
}
