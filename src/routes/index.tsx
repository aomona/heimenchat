import { SettingsModal } from "../settings";
import type { CameraView } from "../camera";
import { Minimap } from "../minimap";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  CardAction,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Button } from "@/components/ui/button";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import {
  Mic,
  MicOff,
  AudioLines,
  Headphones,
  HeadphoneOff,
  SlidersHorizontal,
  X,
  PhoneOff,
  Settings,
  MessageCircle,
} from "lucide-react";
import { Voice } from "../voice";
import { useShare, Screen } from "../share";
import { usePen } from "../pen";
import type { Person } from "../model";
import "../style.css";
export const Route = createFileRoute("/")({ component: Home });

const empty = {
  id: "",
  people: {} as Record<string, Person>,

  enabled: false,
};
const useRoom = create(() => empty);
function Home() {
  const { id, people, enabled } = useRoom();
  const me = people[id];
  const [view, setView] = useState<CameraView | null>(null);
  function revealSelf() {
    if (!me || !view) return;
    const { x, y, w, h } = view;
    if (me.x < x || me.y < y || me.x > x + w || me.y > y + h) view.center(me);
  }
  const overlays = useRef(new Map<string, HTMLElement>());
  const selfPosition = useRef<{ x: number; y: number } | null>(null);
  const prediction = useRef<{
    x: number;
    y: number;
    drag: boolean;
    until: number;
  } | null>(null);
  function overlay(key: string) {
    return (el: HTMLDivElement | null) => {
      if (el) overlays.current.set(key, el);
      else overlays.current.delete(key);
    };
  }
  const target = useRef<{ x: number; y: number } | null>(null);
  const { x, y, z, w, h } = view ?? { x: 0, y: 0, z: 1, w: 800, h: 480 };
  const host = useRef<HTMLDivElement>(null);
  const disconnect = useRef<() => void>(() => {});
  const socket = useRef<WebSocket | null>(null),
    voice = useRef<Voice | null>(null);
  const [status, setStatus] = useState("接続中"),
    [audio, setAudio] = useState("音声に参加");
  const [ranges, setRanges] = useState({ speak: 140, hear: 180 });
  function send(data: unknown) {
    if (socket.current?.readyState === 1)
      socket.current.send(JSON.stringify(data));
  }
  const share = useShare(id, send);
  const sharing = useRef(share);
  useEffect(() => {
    sharing.current = share;
  });
  const pen = usePen(id, send, view);
  const penRef = useRef(pen);
  useEffect(() => {
    penRef.current = pen;
  });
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
      if (quiet) await v.audio.suspend();
      if (v === voice.current) setAudio("音声から退出");
    } catch {
      if (!v || voice.current === v) stop("音声を再試行");
    }
  }
  const [settings, setSettings] = useState<"first" | "edit" | null>(null);
  useEffect(() => {
    if (sessionStorage.getItem("onboarding")) {
      sessionStorage.removeItem("onboarding");
      setSettings("first");
    }
  }, []);
  const [panel, setPanel] = useState(false),
    [active, setActive] = useState(""),
    [editing, setEditing] = useState(false),
    [draft, setDraft] = useState(""),
    [quiet, setQuiet] = useState(false);
  const [bubbles, setBubbles] = useState<
    Record<string, { text: string; draft: boolean }>
  >({});
  const latest = useRef("");
  const fade = useRef(0),
    pending = useRef(0),
    expiry = useRef(new Map<string, number>());
  function bubble(key: string, text: string, draft: boolean) {
    clearTimeout(expiry.current.get(key));
    setBubbles((old) => {
      const next = { ...old };
      if (text) next[key] = { text, draft };
      else delete next[key];
      return next;
    });
    if (text)
      expiry.current.set(
        key,
        window.setTimeout(() => bubble(key, "", false), draft ? 30000 : 6000),
      );
    else expiry.current.delete(key);
  }
  function finish(text: string) {
    clearTimeout(pending.current);
    pending.current = 0;
    send({ type: "chat", text, draft: false });
    setEditing(false);
    setDraft("");
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (settings) return;
      if (
        e.key === "/" &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !editing &&
        id
      ) {
        e.preventDefault();
        revealSelf();
        setEditing(true);
        setPanel(false);
      } else if (e.key === "Escape" && !editing) setPanel(false);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [editing, id, view, me, settings]);
  useEffect(() => {
    let disposed = false,
      destroy: (() => void) | undefined;
    import("../board").then(async ({ board }) => {
      if (disposed) return;
      destroy = await board(
        host.current!,
        useRoom.getState,
        setView,
        (x, y, drag) => {
          prediction.current = { x, y, drag, until: performance.now() + 800 };
          target.current = { x, y };
        },
        () =>
          prediction.current && prediction.current.until > performance.now()
            ? prediction.current
            : null,
        overlays.current,
        selfPosition,
        (pid, self) => voice.current?.speaking(pid, self) ?? 0,
      );
      if (disposed) destroy();
    });
    const ws = new WebSocket(location.origin.replace(/^http/, "ws") + "/ws");
    socket.current = ws;
    let replaced = false,
      welcomed = false,
      closed = false,
      heartbeat = 0,
      pongTimer = 0,
      handshakeTimer = 0;
    function cleanTimers() {
      clearTimeout(handshakeTimer);
      clearInterval(heartbeat);
      clearTimeout(pongTimer);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
    }
    function ping() {
      if (ws.readyState !== 1 || !welcomed) return;
      ws.send(JSON.stringify({ type: "ping" }));
      clearTimeout(pongTimer);
      pongTimer = window.setTimeout(() => ws.close(), 8000);
    }
    function onOffline() {
      ws.close();
    }
    function onVisibility() {
      if (document.visibilityState === "visible") {
        if (welcomed) ping();
      } else clearTimeout(pongTimer);
    }
    handshakeTimer = window.setTimeout(() => {
      if (!welcomed) ws.close();
    }, 10000);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);
    function leave() {
      if (socket.current !== ws) return;
      cleanTimers();
      sharing.current.stop();
      stop();
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: "leave" }));
      ws.close(1000, "Leaving");
      socket.current = null;
    }
    disconnect.current = leave;
    function restore(e: PageTransitionEvent) {
      if (e.persisted) location.reload();
    }
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", restore);
    ws.onmessage = (e) => {
      if (socket.current !== ws) return;
      const m = JSON.parse(e.data);
      if (m.type === "pong") {
        clearTimeout(pongTimer);
        return;
      }
      if (m.replaced) {
        replaced = true;
        leave();
        useRoom.setState(empty);
        setStatus("別の接続で入室しました");
        return;
      }
      if ("reply" in m) {
        voice.current?.pending?.(m.reply);
        return;
      }
      if (m.near && voice.current) {
        voice.current.targets = m.near;
        void voice.current.sync();
        return;
      }
      if ("ink" in m || "erase" in m || "inkSnapshot" in m) {
        penRef.current.receive(m);
        return;
      }
      if (m.id && !welcomed) {
        const list = Array.isArray(m.people) ? m.people : [];
        if (!list.some((p: Person) => p?.id === m.id)) return;
        welcomed = true;
        clearTimeout(handshakeTimer);
        useRoom.setState({ id: m.id, enabled: m.voice });
        clearInterval(heartbeat);
        heartbeat = window.setInterval(ping, 20000);
      }
      if (m.people || m.left) {
        const people = { ...useRoom.getState().people };
        for (const p of m.people ?? []) people[p.id] = p;
        if (m.left) delete people[m.left];
        useRoom.setState({ people });
        mix();
      }
      if (m.bubble) bubble(m.bubble, m.text, m.draft);
      if (m.left) bubble(m.left, "", false);
    };
    ws.onclose = (event) => {
      if (closed) return;
      closed = true;
      cleanTimers();
      if (event.code === 4001) location.replace("/login");
      sharing.current.stop();
      stop();
      useRoom.setState(empty);
      setStatus(
        replaced || event.code === 4002
          ? "別の接続で入室しました"
          : "切断されました",
      );
    };
    const timer = setInterval(() => {
      if (target.current) {
        send({ type: "move", ...target.current });
        target.current = null;
      }
    }, 67);
    return () => {
      disposed = true;
      destroy?.();
      clearTimeout(pending.current);
      clearTimeout(fade.current);
      expiry.current.forEach(clearTimeout);
      clearInterval(timer);
      cleanTimers();
      ws.onclose = ws.onmessage = null;
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", restore);
      leave();
      useRoom.setState(empty);
    };
  }, []);
  const controls = (["speak", "hear"] as const).map((k) => (
    <div key={k} className="grid gap-3" data-kind={k}>
      <div className="flex items-center gap-2 text-sm font-medium" id={k}>
        {k === "speak" ? <Mic size={16} /> : <Headphones size={16} />}
        {k === "speak" ? "自分の声が届く距離" : "相手の声が聞こえる距離"}
        <span className="ml-auto tabular-nums">{ranges[k] / 20} m</span>
      </div>
      <Slider
        aria-labelledby={k}
        min={40}
        max={360}
        step={10}
        value={[ranges[k]]}
        onValueChange={(value) => {
          const next = {
            ...ranges,
            [k]: Array.isArray(value) ? value[0] : value,
          };
          setRanges(next);
          send({ type: "range", ...next });
          setActive(k);
          clearTimeout(fade.current);
          fade.current = window.setTimeout(() => setActive(""), 340);
        }}
      />
      <small className="flex justify-between text-xs text-muted-foreground">
        2 m <span>18 m</span>
      </small>
    </div>
  ));
  return (
    <main className="relative grid h-dvh place-items-center overflow-hidden">
      {settings && me && (
        <SettingsModal
          first={settings === "first"}
          me={me}
          audio={controls}
          onClose={() => setSettings(null)}
        />
      )}
      <header className="absolute inset-x-4 top-4 z-10 flex items-center gap-2 sm:gap-4 text-sm">
        <AudioLines size={29} />
        <strong className="text-lg">heimenchat</strong>
        <Separator orientation="vertical" className="h-5!" />
        広場 01
        <Badge
          key={Object.keys(people).length}
          variant="secondary"
          className="ml-auto"
        >
          <em
            className="size-2 rounded-full"
            style={{ background: id && people[id] ? "#47dc78" : "#fcb05e" }}
          />
          {id && people[id] ? Object.keys(people).length + " 人" : status}
        </Badge>
        <Button
          variant="outline"
          size="icon"
          aria-label="設定"
          aria-haspopup="dialog"
          onClick={() => {
            setPanel(false);
            setSettings("edit");
          }}
        >
          <Settings size={20} />
        </Button>
      </header>
      <div className="world">
        <div
          className="absolute top-0 left-0 pointer-events-none"
          ref={overlay("ranges")}
        >
          {me &&
            (["speak", "hear"] as const).map((k) => (
              <div
                key={k}
                data-range={k}
                className={
                  "ringZone " +
                  (panel ? "visibleZone " : "") +
                  (panel && active === k ? "adjust" : "")
                }
                style={{
                  width: ranges[k] * 2 * z,
                }}
              />
            ))}
        </div>
        <div ref={host} className="board" />
        {pen.layer}
        {Object.values(people).map((p) => {
          const input = editing && p.id === id,
            msg = bubbles[p.id];
          if (!input && !msg && !(p.screen && me)) return null;
          const below = p.y - y < h * 0.4;
          return (
            <div
              key={p.id}
              ref={overlay(p.id)}
              className="anchor top-0 left-0"
              data-side={p.x - x > w / 2 ? "left" : "right"}
              data-below={below}
              data-self={p.id === id}
              style={
                {
                  "--offset": "18px",
                } as React.CSSProperties
              }
            >
              {p.screen && me && (
                <Screen
                  person={p}
                  me={me}
                  stream={share.stream}
                  left={p.x - x > w / 2}
                />
              )}
              {(input || msg) && (
                <div
                  className={
                    "bubble " + (msg?.draft && !input ? "typing" : "")
                  }
                >
                  {input ? (
                    <textarea
                      rows={1}
                      autoFocus
                      aria-label="吹き出し"
                      maxLength={160}
                      value={draft}
                      onChange={(e) => {
                        const text = e.target.value;
                        setDraft(text);
                        latest.current = text;
                        if (!pending.current)
                          pending.current = window.setTimeout(() => {
                            pending.current = 0;
                            send({
                              type: "chat",
                              text: latest.current,
                              draft: true,
                            });
                          }, 80);
                      }}
                      onKeyDown={(e) => {
                        if (e.nativeEvent.isComposing || e.keyCode === 229)
                          return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          finish(draft.trim());
                        }
                        if (e.key === "Escape") finish("");
                      }}
                    />
                  ) : (
                    msg.text
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {view && id && (
        <Minimap view={view} people={Object.values(people)} me={me} />
      )}
      <Card
        inert={!panel}
        data-open={panel}
        className="distance-panel absolute top-18 right-4 z-10 w-[min(340px,calc(100vw-32px))] max-h-[calc(100dvh-160px)] overflow-auto"
      >
        <CardHeader className="items-center">
          <CardTitle>音声の距離</CardTitle>
          <CardAction>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="閉じる"
              onClick={() => setPanel(false)}
            >
              <X />
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="grid gap-6">
          {!settings && controls}
        </CardContent>
      </Card>
      <footer className="absolute bottom-6 flex max-w-[calc(100vw-24px)] flex-wrap items-center justify-center gap-1 rounded-xl border bg-card p-1 shadow-sm">
        <Button
          variant="ghost"
          size="icon"
          aria-label={enabled ? audio : "音声未設定"}
          title={enabled ? audio : "音声未設定"}
          disabled={!enabled}
          onClick={toggle}
        >
          {me?.live ? <Mic /> : <MicOff />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="受信音を消す"
          aria-pressed={quiet}
          onClick={() => {
            if (quiet) void voice.current?.audio.resume();
            else void voice.current?.audio.suspend();
            setQuiet(!quiet);
          }}
        >
          {quiet ? <HeadphoneOff /> : <Headphones />}
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="音声の距離"
          aria-expanded={panel}
          onClick={() => setPanel(!panel)}
        >
          <SlidersHorizontal />
        </Button>
        {share.button}
        {pen.buttons}
        <Separator orientation="vertical" className="h-5!" />
        <Button
          variant="destructive"
          size="icon"
          title="広場から退出"
          aria-label="広場から退出"
          onClick={() => disconnect.current()}
        >
          <PhoneOff />
        </Button>
      </footer>
      {id && (
        <Button
          variant="outline"
          size="icon-sm"
          className="absolute bottom-6 left-3 pointer-fine:hidden"
          aria-label="吹き出し"
          onClick={() => {
            revealSelf();
            setEditing(true);
            setPanel(false);
          }}
        >
          <MessageCircle size={16} />
        </Button>
      )}
      {!id && (
        <div className="notice pointer-events-auto! z-20 flex max-w-[calc(100vw-24px)] flex-wrap items-center justify-center gap-2 max-sm:text-sm">
          {status}
          {(status === "別の接続で入室しました" ||
            status === "切断されました") && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => location.reload()}
            >
              再接続する
            </Button>
          )}
        </div>
      )}
      {enabled && audio === "音声を再試行" && (
        <div className="notice">音声接続に失敗しました</div>
      )}
      {typeof share.notice === "string" ? (
        <div className="notice">{share.notice}</div>
      ) : (
        share.notice
      )}
    </main>
  );
}
