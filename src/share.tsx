import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ScreenShare, ScreenShareOff, X } from "lucide-react";
import type { DialogRootChangeEventDetails } from "@base-ui/react/dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import type { Person } from "./model";

const useIsomorphicLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

type Session = {
  path: string;
  controller: AbortController;
  stream: MediaStream;
  offline: () => void;
};

function isCancellation(e: unknown) {
  return (
    e instanceof DOMException &&
    (e.name === "NotAllowedError" || e.name === "AbortError")
  );
}

export function useShare(
  id: string,
  send: (data: unknown) => void,
): {
  button: ReactNode;
  stream: MediaStream | null;
  stop: () => void;
  notice: ReactNode;
} {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [active, setActive] = useState(false);
  const [error, setError] = useState(false);
  const session = useRef<Session | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const mounted = useRef(true);
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });
  const dispose = useCallback((s: Session) => {
    if (session.current === s) session.current = null;
    s.controller.signal.removeEventListener("offline", s.offline);
    // Aborting takes the publication offline; peers are told the screen is gone.
    s.controller.abort();
    s.stream.getTracks().forEach((t) => t.stop());
    sendRef.current({ type: "screen", screen: null });
  }, []);
  const stop = useCallback(() => {
    generation.current++;
    busy.current = false;
    const s = session.current;
    if (s) dispose(s);
    if (mounted.current) {
      setStream(null);
      setActive(false);
      setError(false);
    }
  }, [dispose]);
  useEffect(() => {
    if (!id) stop();
  }, [id, stop]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
      busy.current = false;
      const s = session.current;
      if (s) dispose(s);
    };
  }, [dispose]);
  async function start() {
    if (busy.current || session.current) return;
    busy.current = true;
    const gen = ++generation.current;
    setError(false);
    setActive(true);
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 30 } },
        audio: false,
      });
    } catch (e) {
      busy.current = false;
      if (generation.current !== gen || !mounted.current) return;
      setActive(false);
      // Picking "cancel" in the browser prompt is not a failure.
      if (isCancellation(e)) return;
      setError(true);
      return;
    }
    busy.current = false;
    // Stopped or unmounted while the picker was open.
    if (generation.current !== gen || !mounted.current) {
      media.getTracks().forEach((t) => t.stop());
      return;
    }
    const controller = new AbortController();
    const s: Session = {
      path: crypto.randomUUID(),
      controller,
      stream: media,
      offline: () => {
        if (session.current === s) stop();
      },
    };
    session.current = s;
    controller.signal.addEventListener("offline", s.offline, { once: true });
    setStream(media);
    const track = media.getVideoTracks()[0];
    if (track)
      track.onended = () => {
        if (session.current === s) stop();
      };
    try {
      const { publish } = await import("./moq");
      await publish(media, s.path, controller.signal);
    } catch (e) {
      // Aborted by stop() meanwhile; dispose already ran.
      if (session.current !== s) return;
      const cancelled = controller.signal.aborted || isCancellation(e);
      dispose(s);
      if (mounted.current) {
        setStream(null);
        setActive(false);
        if (!cancelled) setError(true);
      }
      return;
    }
    if (session.current !== s || controller.signal.aborted || !mounted.current)
      return;
    sendRef.current({ type: "screen", screen: s.path });
  }
  const button: ReactNode = (
    <Button
      variant="ghost"
      size="icon"
      className={
        active
          ? "bg-primary text-primary-foreground shadow-sm hover:bg-primary/80 hover:text-primary-foreground"
          : undefined
      }
      aria-label={active ? "画面共有を停止" : "画面共有"}
      title={active ? "画面共有を停止" : "画面共有"}
      aria-pressed={active}
      disabled={!id}
      onClick={() => {
        if (active) stop();
        else void start();
      }}
    >
      {active ? <ScreenShareOff /> : <ScreenShare />}
    </Button>
  );
  const notice: ReactNode = error ? (
    <div className="notice" role="status" aria-live="polite">
      画面共有に失敗しました
    </div>
  ) : null;
  return { button, stream, stop, notice };
}

function SelfVideo({
  stream,
  videoRef,
}: {
  stream: MediaStream;
  videoRef: RefObject<HTMLVideoElement | null>;
}) {
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = true;
    el.srcObject = stream;
    void el.play().catch(() => {});
    return () => {
      el.srcObject = null;
    };
  }, [stream, videoRef]);
  return <video ref={videoRef} autoPlay muted playsInline aria-hidden="true" />;
}

function RemoteScreen({
  path,
  canvasRef,
}: {
  path: string;
  canvasRef: RefObject<HTMLCanvasElement | null>;
}) {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const controller = new AbortController();
    let live = true;
    setReady(false);
    setError(false);
    const offline = () => {
      if (!live) return;
      setReady(false);
      setError(true);
      controller.abort();
    };
    controller.signal.addEventListener("offline", offline, { once: true });
    import("./moq")
      .then(({ watch }) => watch(canvas, path, controller.signal))
      .then(() => {
        if (live && !controller.signal.aborted) setReady(true);
      })
      .catch(() => {
        if (!live) return;
        setReady(false);
        setError(true);
      });
    return () => {
      live = false;
      controller.signal.removeEventListener("offline", offline);
      controller.abort();
    };
  }, [path, canvasRef]);
  return (
    <>
      <canvas
        ref={canvasRef}
        data-ready={ready && !error}
        data-error={error}
        role="img"
        aria-label="共有された画面"
        aria-hidden={ready && !error ? undefined : true}
      />
      {error ? (
        <div className="screenPanelStatus" role="status" aria-live="polite">
          画面共有を読み込めませんでした
        </div>
      ) : null}
    </>
  );
}

type Bounds = Pick<DOMRect, "left" | "top" | "width" | "height">;

function morphTransform(from: Bounds, to: Bounds) {
  const scaleX = to.width ? from.width / to.width : 1;
  const scaleY = to.height ? from.height / to.height : 1;
  const x =
    from.left + from.width / 2 - (to.left + to.width / 2);
  const y = from.top + from.height / 2 - (to.top + to.height / 2);
  return `translate(${x}px, ${y}px) scale(${scaleX}, ${scaleY})`;
}

// The thumbnail rides on .anchor, whose transform board.ts rewrites on every
// camera tick, so a morph between frozen rects lands off-target whenever the
// camera or the avatar is moving. Re-target the moving keyframe at the live
// thumbnail rect on every animation frame instead.
function retarget(
  animation: Animation,
  keyframes: Parameters<KeyframeEffect["setKeyframes"]>[0],
) {
  const effect = animation.effect;
  if (effect instanceof KeyframeEffect) effect.setKeyframes(keyframes);
}

function penCanvas() {
  if (typeof document === "undefined") return null;
  return document.querySelector<HTMLCanvasElement>(
    '.world > canvas[aria-hidden="true"]',
  );
}

function usePenMode() {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const canvas = penCanvas();
    if (!canvas) return;
    const update = () =>
      setActive(getComputedStyle(canvas).pointerEvents === "auto");
    update();
    const observer = new MutationObserver(update);
    observer.observe(canvas, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
  return active;
}

export function Screen({
  person,
  me,
  stream,
}: {
  person: Person;
  me: Person;
  stream: MediaStream | null;
  // Accepted for the existing caller; the panel is always centered above the avatar.
  left: boolean;
}) {
  const self = person.id === me.id;
  const screen = (person as Person & { screen?: string | null }).screen;
  const path = typeof screen === "string" && screen ? screen : null;
  const available = self ? !!stream : !!path;
  const [open, setOpen] = useState(false);
  const penMode = usePenMode();
  const thumbnailRef = useRef<HTMLButtonElement>(null);
  const [frameElement, setFrameElement] = useState<HTMLDivElement | null>(null);
  const [mirrorElement, setMirrorElement] = useState<HTMLCanvasElement | null>(
    null,
  );
  const videoRef = useRef<HTMLVideoElement>(null);
  const remoteRef = useRef<HTMLCanvasElement>(null);
  const returnBounds = useRef<Bounds | null>(null);
  const morph = useRef<Animation | null>(null);
  const morphFrame = useRef(0);
  const closing = useRef(false);

  useEffect(() => {
    if (available) return;
    closing.current = false;
    const animation = morph.current;
    morph.current = null;
    cancelAnimationFrame(morphFrame.current);
    animation?.cancel();
    setOpen(false);
  }, [available]);
  useEffect(
    () => () => {
      const animation = morph.current;
      morph.current = null;
      cancelAnimationFrame(morphFrame.current);
      animation?.cancel();
    },
    [],
  );
  useIsomorphicLayoutEffect(() => {
    if (!open || !frameElement) return;
    const frame = frameElement;
    const readThumbnail = () =>
      thumbnailRef.current?.getBoundingClientRect() ?? returnBounds.current;
    const previous = morph.current;
    morph.current = null;
    previous?.cancel();
    cancelAnimationFrame(morphFrame.current);
    // Read the thumbnail now, not at click time: the anchor may have moved
    // between the click and this effect.
    const start = readThumbnail();
    if (!start) return;
    // Measured after cancelling any previous animation, so this is the
    // untransformed layout rect the morph resolves to.
    const end = frame.getBoundingClientRect();
    if (
      !start.width ||
      !start.height ||
      !end.width ||
      !end.height ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const resting = "translate(0px, 0px) scale(1, 1)";
    const animation = frame.animate(
      [{ transform: morphTransform(start, end) }, { transform: resting }],
      {
        duration: 320,
        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      },
    );
    morph.current = animation;
    // Retarget only after playback truly begins. Calling setKeyframes while
    // the animation is still in its pending-play state re-arms the pending
    // task every frame, so the morph freezes on its first keyframe (the
    // dialog stays thumbnail-sized instead of growing) and animation.ready
    // never settles. Verified by instrumenting the live dialog.
    let lastX = start.left,
      lastY = start.top,
      lastW = start.width,
      lastH = start.height;
    let started = false;
    void animation.ready.then(
      () => {
        started = true;
      },
      () => {},
    );
    const track = () => {
      if (morph.current !== animation || animation.playState === "finished")
        return;
      if (started) {
        const live = readThumbnail();
        if (
          live &&
          live.width &&
          live.height &&
          (Math.abs(live.left - lastX) > 0.5 ||
            Math.abs(live.top - lastY) > 0.5 ||
            Math.abs(live.width - lastW) > 0.5 ||
            Math.abs(live.height - lastH) > 0.5)
        ) {
          lastX = live.left;
          lastY = live.top;
          lastW = live.width;
          lastH = live.height;
          retarget(animation, [
            { transform: morphTransform(live, end) },
            { transform: resting },
          ]);
        }
      }
      morphFrame.current = requestAnimationFrame(track);
    };
    morphFrame.current = requestAnimationFrame(track);
    return () => {
      cancelAnimationFrame(morphFrame.current);
      if (morph.current === animation) morph.current = null;
      animation.cancel();
    };
  }, [open, frameElement]);

  const requestClose = useCallback(() => {
    if (!open || closing.current) return;
    const frame = frameElement;
    const readThumbnail = () =>
      thumbnailRef.current?.getBoundingClientRect() ?? returnBounds.current;
    const target = readThumbnail();
    if (!frame || !target) {
      setOpen(false);
      return;
    }
    // Capture the on-screen rect before cancelling any in-flight morph.
    const current = frame.getBoundingClientRect();
    const previous = morph.current;
    morph.current = null;
    previous?.cancel();
    cancelAnimationFrame(morphFrame.current);
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setOpen(false);
      return;
    }
    const base = frame.getBoundingClientRect();
    if (
      !current.width ||
      !current.height ||
      !base.width ||
      !base.height ||
      !target.width ||
      !target.height
    ) {
      setOpen(false);
      return;
    }
    closing.current = true;
    const from = morphTransform(current, base);
    const animation = frame.animate(
      [{ transform: from }, { transform: morphTransform(target, base) }],
      {
        duration: 280,
        easing: "cubic-bezier(0.4, 0, 0.2, 1)",
        fill: "forwards",
      },
    );
    morph.current = animation;
    // Land on the thumbnail's live position, not the one from close time:
    // the anchor keeps moving while this animation runs. Gated on ready for
    // the same pending-play reason as the open morph, and only rewrites the
    // keyframes when the thumbnail actually moved.
    let lastX = target.left,
      lastY = target.top,
      lastW = target.width,
      lastH = target.height;
    let started = false;
    void animation.ready.then(
      () => {
        started = true;
      },
      () => {},
    );
    const track = () => {
      if (morph.current !== animation || animation.playState === "finished")
        return;
      if (started) {
        const live = readThumbnail();
        if (
          live &&
          live.width &&
          live.height &&
          (Math.abs(live.left - lastX) > 0.5 ||
            Math.abs(live.top - lastY) > 0.5 ||
            Math.abs(live.width - lastW) > 0.5 ||
            Math.abs(live.height - lastH) > 0.5)
        ) {
          lastX = live.left;
          lastY = live.top;
          lastW = live.width;
          lastH = live.height;
          retarget(animation, [
            { transform: from },
            { transform: morphTransform(live, base) },
          ]);
        }
      }
      morphFrame.current = requestAnimationFrame(track);
    };
    morphFrame.current = requestAnimationFrame(track);
    const finish = () => {
      cancelAnimationFrame(morphFrame.current);
      if (morph.current !== animation) return;
      morph.current = null;
      closing.current = false;
      setOpen(false);
    };
    void animation.finished.then(finish, finish);
  }, [open, frameElement]);
  const changeOpen = useCallback(
    (next: boolean, details: DialogRootChangeEventDetails) => {
      if (next) {
        if (open || closing.current) return;
        returnBounds.current =
          thumbnailRef.current?.getBoundingClientRect() ?? null;
        setOpen(true);
        return;
      }
      if (
        penMode &&
        (details.reason === "outside-press" || details.reason === "focus-out")
      )
        return;
      requestClose();
    },
    [open, penMode, requestClose],
  );

  useEffect(() => {
    if (!open || !mirrorElement) return;
    const mirror = mirrorElement;
    const source = self ? videoRef.current : remoteRef.current;
    if (!mirror || !source) return;
    const context = mirror.getContext("2d");
    if (!context) return;
    let frame = 0;
    const draw = () => {
      const width = mirror.clientWidth;
      const height = mirror.clientHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pixelWidth = Math.max(1, Math.round(width * dpr));
      const pixelHeight = Math.max(1, Math.round(height * dpr));
      if (mirror.width !== pixelWidth) mirror.width = pixelWidth;
      if (mirror.height !== pixelHeight) mirror.height = pixelHeight;
      context.clearRect(0, 0, mirror.width, mirror.height);
      const sourceWidth =
        source instanceof HTMLVideoElement ? source.videoWidth : source.width;
      const sourceHeight =
        source instanceof HTMLVideoElement
          ? source.videoHeight
          : source.height;
      if (width > 0 && height > 0 && sourceWidth > 0 && sourceHeight > 0) {
        const scale = Math.min(
          mirror.width / sourceWidth,
          mirror.height / sourceHeight,
        );
        const drawWidth = sourceWidth * scale;
        const drawHeight = sourceHeight * scale;
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        try {
          context.drawImage(
            source,
            (mirror.width - drawWidth) / 2,
            (mirror.height - drawHeight) / 2,
            drawWidth,
            drawHeight,
          );
        } catch {}
      }
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [open, mirrorElement, self, stream, path]);

  if (!available) return null;
  const distance = Math.hypot(person.x - me.x, person.y - me.y);
  // Clear through the viewer's hear range, then blur linearly over 100 units.
  const t = self
    ? 0
    : Math.min(1, Math.max(0, (distance - me.hear) / 100));
  const filter = `blur(${(t * 7).toFixed(2)}px) brightness(${(
    1 - t * 0.55
  ).toFixed(3)})`;
  const label = self ? "自分の共有画面" : `${person.name}の共有画面`;
  return (
    <Dialog
      open={open}
      onOpenChange={changeOpen}
      modal={!penMode}
      disablePointerDismissal={penMode}
    >
      <DialogTrigger
        ref={thumbnailRef}
        type="button"
        className="screenPanel"
        style={self ? undefined : { filter }}
        aria-label={`${label}を拡大表示`}
        data-pen-mode={penMode ? "true" : "false"}
      >
        {self && stream ? (
          <SelfVideo stream={stream} videoRef={videoRef} />
        ) : path ? (
          <RemoteScreen path={path} canvasRef={remoteRef} />
        ) : null}
      </DialogTrigger>
      <DialogContent
        className="screenPanelDialog"
        showCloseButton={false}
        data-pen-mode={penMode ? "true" : "false"}
        finalFocus={thumbnailRef}
      >
        <DialogTitle className="sr-only">{label}</DialogTitle>
        <DialogDescription className="sr-only">
          共有画面の拡大表示です。Escape キーまたは閉じるボタンで閉じられます。
        </DialogDescription>
        <div ref={setFrameElement} className="screenPanelDialogFrame">
          <canvas
            ref={setMirrorElement}
            className="screenPanelMirror"
            aria-hidden="true"
            style={self ? undefined : { filter }}
          />
        </div>
        <DialogClose
          render={
            <Button
              type="button"
              variant="secondary"
              size="icon"
              className="screenPanelClose"
              aria-label="共有画面を閉じる"
              title="共有画面を閉じる"
            />
          }
        >
          <X />
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
