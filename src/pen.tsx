import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Pen, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";

type View = { x: number; y: number; w: number; h: number };
type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
type Stroke = {
  id: string;
  owner: string;
  key: string;
  points: number[];
  done: boolean;
  path: Path2D | null;
  dirty: boolean;
  bounds: Bounds | null;
};
type ActiveStroke = {
  id: string;
  pointerId: number;
  stroke: Stroke;
  pending: number[];
};

const MAX_OWN_STROKES = 20;
const MAX_NUMBERS = 4000;
const MAX_BATCH_NUMBERS = 120;
const FRAME_MS = 1000 / 15;
const BRUSH_SCREEN_PX = 3;

function strokeId(owner: string, key: string) {
  return `${owner.length}:${owner}${key}`;
}

function cleanPoints(value: unknown) {
  if (!Array.isArray(value)) return [];
  const points: number[] = [];
  for (
    let i = 0;
    i + 1 < value.length && points.length < MAX_NUMBERS;
    i += 2
  ) {
    const x = value[i];
    const y = value[i + 1];
    if (
      typeof x === "number" &&
      Number.isFinite(x) &&
      typeof y === "number" &&
      Number.isFinite(y)
    )
      points.push(x, y);
  }
  return points;
}

function appendPoints(stroke: Stroke, points: number[]) {
  const count = Math.min(
    MAX_NUMBERS - stroke.points.length,
    points.length - (points.length % 2),
  );
  for (let i = 0; i < count; i += 2) {
    const x = points[i];
    const y = points[i + 1];
    stroke.points.push(x, y);
    const bounds = stroke.bounds;
    if (!bounds) {
      stroke.bounds = { minX: x, minY: y, maxX: x, maxY: y };
    } else {
      bounds.minX = Math.min(bounds.minX, x);
      bounds.minY = Math.min(bounds.minY, y);
      bounds.maxX = Math.max(bounds.maxX, x);
      bounds.maxY = Math.max(bounds.maxY, y);
    }
  }
  if (count) stroke.dirty = true;
  return count;
}

function makeStroke(
  owner: string,
  key: string,
  points: number[],
  done: boolean,
): Stroke {
  const stroke: Stroke = {
    id: strokeId(owner, key),
    owner,
    key,
    points: [],
    done,
    path: null,
    dirty: true,
    bounds: null,
  };
  appendPoints(stroke, points);
  return stroke;
}

function smoothPath(stroke: Stroke) {
  if (!stroke.dirty && stroke.path) return stroke.path;
  const points = stroke.points;
  const path = new Path2D();
  const count = points.length / 2;
  if (count > 1) {
    path.moveTo(points[0], points[1]);
    if (count === 2) {
      path.lineTo(points[2], points[3]);
    } else {
      for (let i = 1; i < count - 2; i++) {
        const current = i * 2;
        const next = current + 2;
        path.quadraticCurveTo(
          points[current],
          points[current + 1],
          (points[current] + points[next]) / 2,
          (points[current + 1] + points[next + 1]) / 2,
        );
      }
      const last = points.length;
      path.quadraticCurveTo(
        points[last - 4],
        points[last - 3],
        points[last - 2],
        points[last - 1],
      );
    }
  }
  stroke.path = path;
  stroke.dirty = false;
  return path;
}

function eventPoint(
  canvas: HTMLCanvasElement,
  clientX: number,
  clientY: number,
  view: View | null | undefined,
) {
  if (!view || !(view.w > 0) || !(view.h > 0)) return null;
  const rect = canvas.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  const x = view.x + ((clientX - rect.left) * view.w) / rect.width;
  const y = view.y + ((clientY - rect.top) * view.h) / rect.height;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function ignoredKeyTarget(target: EventTarget | null) {
  return (
    target instanceof Element &&
    !!target.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"], [role="textbox"], [data-slot="dialog-content"], .bubble',
    )
  );
}

export function usePen(
  id: string,
  send: (data: unknown) => void,
  view: View | null | undefined,
): { layer: ReactNode; buttons: ReactNode; receive: (msg: any) => void } {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<Map<string, Stroke>>(new Map());
  const ownRef = useRef<string[]>([]);
  const activeRef = useRef<ActiveStroke | null>(null);
  const idRef = useRef(id);
  const sendRef = useRef(send);
  const viewRef = useRef(view);
  const requestRenderRef = useRef<(immediate?: boolean) => void>(() => {});
  const dirtyRef = useRef(true);
  const penRef = useRef(false);
  const [pen, setPen] = useState(false);
  idRef.current = id;
  sendRef.current = send;
  viewRef.current = view;

  const invalidate = useCallback((immediate = false) => {
    dirtyRef.current = true;
    requestRenderRef.current(immediate);
  }, []);

  const detachActive = useCallback((compositeId?: string) => {
    const active = activeRef.current;
    if (
      !active ||
      (compositeId !== undefined && active.id !== compositeId)
    )
      return;
    activeRef.current = null;
    active.pending.length = 0;
    try {
      canvasRef.current?.releasePointerCapture(active.pointerId);
    } catch {}
  }, []);

  const flushActive = useCallback((active: ActiveStroke, done: boolean) => {
    const pending = active.pending;
    if (!pending.length) {
      if (done)
        sendRef.current({
          type: "ink",
          key: active.stroke.key,
          points: [],
          done: true,
        });
      active.stroke.done ||= done;
      return;
    }
    let offset = 0;
    while (offset < pending.length) {
      const points = pending.slice(offset, offset + MAX_BATCH_NUMBERS);
      offset += points.length;
      sendRef.current({
        type: "ink",
        key: active.stroke.key,
        points,
        done: done && offset === pending.length,
      });
    }
    pending.length = 0;
    active.stroke.done ||= done;
  }, []);

  const flush = useCallback(() => {
    const active = activeRef.current;
    if (active) flushActive(active, false);
  }, [flushActive]);

  const finishActive = useCallback(
    (pointerId?: number) => {
      const active = activeRef.current;
      if (
        !active ||
        (pointerId !== undefined && active.pointerId !== pointerId)
      )
        return;
      flushActive(active, true);
      detachActive(active.id);
      invalidate(true);
    },
    [detachActive, flushActive, invalidate],
  );

  const removeStroke = useCallback(
    (compositeId: string) => {
      detachActive(compositeId);
      strokesRef.current.delete(compositeId);
      ownRef.current = ownRef.current.filter((key) => key !== compositeId);
      invalidate(true);
    },
    [detachActive, invalidate],
  );

  const evictOldest = useCallback(() => {
    while (ownRef.current.length >= MAX_OWN_STROKES) {
      const compositeId = ownRef.current.shift()!;
      const stroke = strokesRef.current.get(compositeId);
      strokesRef.current.delete(compositeId);
      if (stroke) sendRef.current({ type: "undo", key: stroke.key });
    }
  }, []);

  const undo = useCallback(() => {
    let compositeId = activeRef.current?.id;
    if (!compositeId) {
      while (ownRef.current.length) {
        const candidate = ownRef.current[ownRef.current.length - 1];
        if (strokesRef.current.has(candidate)) {
          compositeId = candidate;
          break;
        }
        ownRef.current.pop();
      }
    }
    if (!compositeId) return;
    const stroke = strokesRef.current.get(compositeId);
    if (!stroke) return;
    detachActive(compositeId);
    strokesRef.current.delete(compositeId);
    ownRef.current = ownRef.current.filter((key) => key !== compositeId);
    sendRef.current({ type: "undo", key: stroke.key });
    invalidate(true);
  }, [detachActive, invalidate]);

  const receive = useCallback(
    (msg: any) => {
      if (!msg || typeof msg !== "object") return;
      if (Array.isArray(msg.inkSnapshot)) {
        const next = new Map<string, Stroke>();
        const nextOwn: string[] = [];
        for (const value of msg.inkSnapshot) {
          if (
            !value ||
            typeof value.owner !== "string" ||
            typeof value.key !== "string"
          )
            continue;
          const stroke = makeStroke(
            value.owner,
            value.key,
            cleanPoints(value.points),
            value.done === true,
          );
          next.set(stroke.id, stroke);
          if (value.owner === idRef.current && !nextOwn.includes(stroke.id))
            nextOwn.push(stroke.id);
        }
        const active = activeRef.current;
        if (active) {
          next.set(active.id, active.stroke);
          const index = nextOwn.indexOf(active.id);
          if (index >= 0) nextOwn.splice(index, 1);
          nextOwn.push(active.id);
        }
        while (nextOwn.length > MAX_OWN_STROKES) {
          const oldest = nextOwn.shift()!;
          next.delete(oldest);
        }
        strokesRef.current = next;
        ownRef.current = nextOwn;
        invalidate(true);
        return;
      }
      if (msg.ink) {
        const ink = msg.ink;
        if (
          typeof ink.owner !== "string" ||
          typeof ink.key !== "string" ||
          ink.owner === idRef.current
        )
          return;
        const compositeId = strokeId(ink.owner, ink.key);
        const points = cleanPoints(ink.points);
        const existing = strokesRef.current.get(compositeId);
        if (existing) {
          appendPoints(existing, points);
          if (ink.done === true) existing.done = true;
        } else {
          strokesRef.current.set(
            compositeId,
            makeStroke(ink.owner, ink.key, points, ink.done === true),
          );
        }
        invalidate();
        return;
      }
      if (msg.erase) {
        const erase = msg.erase;
        if (typeof erase.owner === "string" && typeof erase.key === "string")
          removeStroke(strokeId(erase.owner, erase.key));
      }
    },
    [invalidate, removeStroke],
  );

  const appendOwnPoint = useCallback(
    (active: ActiveStroke, x: number, y: number) => {
      const points = active.stroke.points;
      const length = points.length;
      if (
        length >= 2 &&
        points[length - 2] === x &&
        points[length - 1] === y
      )
        return length < MAX_NUMBERS;
      if (length >= MAX_NUMBERS) return false;
      if (appendPoints(active.stroke, [x, y])) {
        active.pending.push(x, y);
        invalidate();
      }
      return active.stroke.points.length < MAX_NUMBERS;
    },
    [invalidate],
  );

  const pointerDown = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      if (
        !penRef.current ||
        activeRef.current ||
        event.button !== 0 ||
        !idRef.current
      )
        return;
      const point = eventPoint(
        event.currentTarget,
        event.clientX,
        event.clientY,
        viewRef.current,
      );
      if (!point) return;
      event.preventDefault();
      event.stopPropagation();
      evictOldest();
      const owner = idRef.current;
      const stroke = makeStroke(
        owner,
        crypto.randomUUID(),
        [point.x, point.y],
        false,
      );
      strokesRef.current.set(stroke.id, stroke);
      ownRef.current.push(stroke.id);
      activeRef.current = {
        id: stroke.id,
        pointerId: event.pointerId,
        stroke,
        pending: [point.x, point.y],
      };
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {}
      invalidate(true);
    },
    [evictOldest, invalidate],
  );

  const pointerMove = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const active = activeRef.current;
      if (!active || active.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const native = event.nativeEvent;
      const coalesced =
        typeof native.getCoalescedEvents === "function"
          ? native.getCoalescedEvents()
          : [];
      const samples = coalesced.length ? coalesced : [native];
      for (const sample of samples) {
        const point = eventPoint(
          event.currentTarget,
          sample.clientX,
          sample.clientY,
          viewRef.current,
        );
        if (!point) continue;
        if (!appendOwnPoint(active, point.x, point.y)) {
          finishActive(event.pointerId);
          break;
        }
      }
    },
    [appendOwnPoint, finishActive],
  );

  const pointerUp = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      const active = activeRef.current;
      if (!active || active.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const point = eventPoint(
        event.currentTarget,
        event.clientX,
        event.clientY,
        viewRef.current,
      );
      if (point) appendOwnPoint(active, point.x, point.y);
      finishActive(event.pointerId);
    },
    [appendOwnPoint, finishActive],
  );

  const pointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLCanvasElement>) => {
      if (activeRef.current?.pointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      finishActive(event.pointerId);
    },
    [finishActive],
  );

  const changePen = useCallback(
    (next: boolean) => {
      if (penRef.current === next) return;
      if (!next) finishActive();
      penRef.current = next;
      setPen(next);
    },
    [finishActive],
  );
  const togglePen = useCallback(
    () => changePen(!penRef.current),
    [changePen],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    let animationFrame: number | null = null;
    let immediateFrame = false;
    let lastFrame = 0;
    let lastFlush = 0;
    const color = getComputedStyle(canvas).color || "#fafafa";

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, rect.width || window.innerWidth || 1);
      const height = Math.max(1, rect.height || window.innerHeight || 1);
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const pixelWidth = Math.max(1, Math.round(width * dpr));
      const pixelHeight = Math.max(1, Math.round(height * dpr));
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalAlpha = 1;
      context.clearRect(0, 0, canvas.width, canvas.height);
      const currentView = viewRef.current;
      if (
        !currentView ||
        !(currentView.w > 0) ||
        !(currentView.h > 0)
      )
        return;
      const scaleX = width / currentView.w;
      const scaleY = height / currentView.h;
      if (!Number.isFinite(scaleX) || !Number.isFinite(scaleY)) return;
      context.setTransform(
        dpr * scaleX,
        0,
        0,
        dpr * scaleY,
        -currentView.x * scaleX * dpr,
        -currentView.y * scaleY * dpr,
      );
      const brushWidth = BRUSH_SCREEN_PX / Math.min(scaleX, scaleY);
      const padding = brushWidth * 2;
      const left = currentView.x - padding;
      const right = currentView.x + currentView.w + padding;
      const top = currentView.y - padding;
      const bottom = currentView.y + currentView.h + padding;
      context.strokeStyle = color;
      context.fillStyle = color;
      context.lineWidth = brushWidth;
      context.lineCap = "round";
      context.lineJoin = "round";
      context.globalAlpha = 0.9;
      for (const stroke of strokesRef.current.values()) {
        const points = stroke.points;
        if (!points.length) continue;
        const bounds = stroke.bounds;
        if (
          bounds &&
          (bounds.maxX < left ||
            bounds.minX > right ||
            bounds.maxY < top ||
            bounds.minY > bottom)
        )
          continue;
        if (points.length === 2) {
          context.beginPath();
          context.arc(
            points[0],
            points[1],
            brushWidth / 2,
            0,
            Math.PI * 2,
          );
          context.fill();
        } else {
          context.stroke(smoothPath(stroke));
        }
      }
      context.globalAlpha = 1;
    };

    const schedule = (immediate = false) => {
      if (immediate) immediateFrame = true;
      if (animationFrame !== null) return;
      const tick = (time: number) => {
        animationFrame = null;
        const immediate = immediateFrame;
        immediateFrame = false;
        if (activeRef.current && time - lastFlush >= FRAME_MS) {
          flush();
          lastFlush = time;
        }
        if (
          dirtyRef.current &&
          (immediate || !activeRef.current || time - lastFrame >= FRAME_MS)
        ) {
          render();
          dirtyRef.current = false;
          lastFrame = time;
        }
        if (activeRef.current || dirtyRef.current) schedule();
      };
      animationFrame = requestAnimationFrame(tick);
    };
    requestRenderRef.current = schedule;
    const resize = () => {
      dirtyRef.current = true;
      schedule(true);
    };
    const blur = () => finishActive();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(resize);
    observer?.observe(canvas);
    window.addEventListener("resize", resize);
    window.addEventListener("blur", blur);
    resize();
    return () => {
      finishActive();
      if (animationFrame !== null) cancelAnimationFrame(animationFrame);
      animationFrame = null;
      observer?.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("blur", blur);
      requestRenderRef.current = () => {};
    };
  }, [finishActive, flush]);

  const viewX = view?.x;
  const viewY = view?.y;
  const viewW = view?.w;
  const viewH = view?.h;
  useEffect(() => {
    dirtyRef.current = true;
    requestRenderRef.current(true);
  }, [viewX, viewY, viewW, viewH]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        ignoredKeyTarget(event.target) ||
        ignoredKeyTarget(document.activeElement) ||
        document.querySelector('[role="dialog"], [data-slot="dialog-content"]')
      )
        return;
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "z"
      ) {
        if (!activeRef.current && !ownRef.current.length) return;
        event.preventDefault();
        undo();
        return;
      }
      if (event.key === "Escape" && penRef.current) {
        event.preventDefault();
        changePen(false);
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [changePen, undo]);

  const canDraw =
    pen && !!id && !!view && view.w > 0 && view.h > 0;
  const layer = (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 0,
        display: "block",
        width: "100vw",
        height: "100dvh",
        pointerEvents: canDraw ? "auto" : "none",
        touchAction: "none",
        cursor: canDraw ? "crosshair" : "default",
      }}
      onPointerDown={pointerDown}
      onPointerMove={pointerMove}
      onPointerUp={pointerUp}
      onPointerCancel={pointerCancel}
      onLostPointerCapture={(event) => finishActive(event.pointerId)}
    />
  );
  const buttons = (
    <>
      <Button
        type="button"
        size="icon"
        variant={pen ? "secondary" : "ghost"}
        className="relative z-10"
        aria-label="ペン"
        title="ペン"
        aria-pressed={pen}
        disabled={!id || !view || !(view.w > 0) || !(view.h > 0)}
        onClick={togglePen}
      >
        <Pen />
      </Button>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="relative z-10"
        aria-label="元に戻す"
        title="元に戻す"
        disabled={!id}
        onClick={undo}
      >
        <Undo2 />
      </Button>
    </>
  );
  return { layer, buttons, receive };
}
