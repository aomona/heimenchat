import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Palette, Pen, Undo2 } from "lucide-react";
import { getStroke } from "perfect-freehand";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DEFAULT_PEN_COLOR,
  DEFAULT_PEN_SIZE,
  PEN_COLOR_OPTIONS,
  PEN_SIZES,
  PEN_SIZE_OPTIONS,
  penColorOf,
  penSizeOf,
} from "./pen-style";

type View = { x: number; y: number; w: number; h: number };
type Bounds = { minX: number; minY: number; maxX: number; maxY: number };
type Stroke = {
  id: string;
  owner: string;
  key: string;
  points: number[];
  done: boolean;
  size: number;
  color: string;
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
// Stroke geometry lives in world space (it thickens with zoom, like tldraw);
// the diameter is the on-screen size at zoom 1. The widest preset sizes the
// bounds padding used for culling.
const MAX_PEN_SIZE = Math.max(...PEN_SIZES);
// perfect-freehand options, tuned after tldraw's defaults: velocity-based
// thinning with simulated pressure, streamline input smoothing and eased
// end tapers. `last` closes the tail only for finished strokes.
const strokeOptions = (size: number, done: boolean) => ({
  size,
  thinning: 0.5,
  smoothing: 0.5,
  streamline: 0.5,
  easing: (t: number) => Math.sin((t * Math.PI) / 2),
  simulatePressure: true,
  last: done,
});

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
  size: number,
  color: string,
): Stroke {
  const stroke: Stroke = {
    id: strokeId(owner, key),
    owner,
    key,
    points: [],
    done,
    size,
    color,
    path: null,
    dirty: true,
    bounds: null,
  };
  appendPoints(stroke, points);
  return stroke;
}

// perfect-freehand returns the outline polygon of a pressure-sensitive
// stroke; render it as one smooth filled shape (the standard recipe: a
// quadratic curve through the outline midpoints).
function strokePath(stroke: Stroke) {
  if (!stroke.dirty && stroke.path) return stroke.path;
  const inputs: number[][] = [];
  for (let i = 0; i + 1 < stroke.points.length; i += 2)
    inputs.push([stroke.points[i], stroke.points[i + 1]]);
  const outline = getStroke(inputs, strokeOptions(stroke.size, stroke.done));
  const path = new Path2D();
  if (outline.length === 1) {
    path.arc(outline[0][0], outline[0][1], stroke.size / 2, 0, Math.PI * 2);
  } else if (outline.length > 1) {
    path.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < outline.length; i++) {
      const [px, py] = outline[i - 1];
      const [cx, cy] = outline[i];
      path.quadraticCurveTo(px, py, (px + cx) / 2, (py + cy) / 2);
    }
    path.closePath();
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
  const penSizeRef = useRef(DEFAULT_PEN_SIZE);
  const penColorRef = useRef(DEFAULT_PEN_COLOR);
  const [penSize, setPenSize] = useState(DEFAULT_PEN_SIZE);
  const [penColor, setPenColor] = useState(DEFAULT_PEN_COLOR);
  idRef.current = id;
  sendRef.current = send;
  viewRef.current = view;

  useEffect(() => {
    try {
      const raw = localStorage.getItem("pen-style");
      const value = raw ? (JSON.parse(raw) as unknown) : null;
      const size = penSizeOf(
        value && typeof value === "object" ? (value as any).size : undefined,
      );
      const color = penColorOf(
        value && typeof value === "object" ? (value as any).color : undefined,
      );
      if (size) {
        penSizeRef.current = size;
        setPenSize(size);
      }
      if (color) {
        penColorRef.current = color;
        setPenColor(color);
      }
    } catch {
      // Ignore unreadable or corrupt stored styles.
    }
  }, []);

  const selectPenStyle = useCallback(
    (size: number | null, color: string | null) => {
      if (size) {
        penSizeRef.current = size;
        setPenSize(size);
      }
      if (color) {
        penColorRef.current = color;
        setPenColor(color);
      }
      try {
        localStorage.setItem(
          "pen-style",
          JSON.stringify({
            size: penSizeRef.current,
            color: penColorRef.current,
          }),
        );
      } catch {
        // Private-mode storage failures are fine.
      }
    },
    [],
  );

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
          size: active.stroke.size,
          color: active.stroke.color,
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
        size: active.stroke.size,
        color: active.stroke.color,
      });
    }
    pending.length = 0;
    if (done && !active.stroke.done) {
      active.stroke.done = true;
      active.stroke.dirty = true;
    }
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
            penSizeOf(value.size) ?? DEFAULT_PEN_SIZE,
            penColorOf(value.color) ?? DEFAULT_PEN_COLOR,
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
          if (ink.done === true && !existing.done) {
            existing.done = true;
            existing.dirty = true;
          }
        } else {
          strokesRef.current.set(
            compositeId,
            makeStroke(
              ink.owner,
              ink.key,
              points,
              ink.done === true,
              penSizeOf(ink.size) ?? DEFAULT_PEN_SIZE,
              penColorOf(ink.color) ?? DEFAULT_PEN_COLOR,
            ),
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
        penSizeRef.current,
        penColorRef.current,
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
      const padding = MAX_PEN_SIZE * 2;
      const left = currentView.x - padding;
      const right = currentView.x + currentView.w + padding;
      const top = currentView.y - padding;
      const bottom = currentView.y + currentView.h + padding;
      context.globalAlpha = 0.9;
      for (const stroke of strokesRef.current.values()) {
        if (!stroke.points.length) continue;
        const bounds = stroke.bounds;
        if (
          bounds &&
          (bounds.maxX < left ||
            bounds.minX > right ||
            bounds.maxY < top ||
            bounds.minY > bottom)
        )
          continue;
        context.fillStyle = stroke.color;
        context.fill(strokePath(stroke));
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
          // While drawing, redraw every frame so the stroke tip tracks the
          // pointer smoothly; the FRAME_MS cap only throttles idle redraws
          // (incoming ink), not the active stroke.
          (immediate || activeRef.current || time - lastFrame >= FRAME_MS)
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
      {pen && (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="relative z-10"
                aria-label="ペンの太さと色"
                title="ペンの太さと色"
              />
            }
          >
            <Palette />
          </PopoverTrigger>
          <PopoverContent align="center" side="top" className="w-auto">
            <div className="flex flex-col gap-3">
              <div>
                <div className="mb-1.5 text-xs text-muted-foreground">
                  太さ
                </div>
                <div className="flex items-center gap-1">
                  {PEN_SIZE_OPTIONS.map((option) => (
                    <Button
                      key={option.value}
                      type="button"
                      size="icon"
                      variant={penSize === option.value ? "secondary" : "ghost"}
                      aria-label={option.name}
                      aria-pressed={penSize === option.value}
                      title={option.name}
                      onClick={() => selectPenStyle(option.value, null)}
                    >
                      <span
                        className="rounded-full bg-current"
                        style={{
                          width: option.value + 3,
                          height: option.value + 3,
                        }}
                      />
                    </Button>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1.5 text-xs text-muted-foreground">
                  色
                </div>
                <div className="flex items-center gap-1.5">
                  {PEN_COLOR_OPTIONS.map((option) => (
                    <Button
                      key={option.value}
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={option.name}
                      aria-pressed={penColor === option.value}
                      title={option.name}
                      onClick={() => selectPenStyle(null, option.value)}
                      className={
                        penColor === option.value
                          ? "ring-2 ring-primary ring-offset-2 ring-offset-popover"
                          : ""
                      }
                    >
                      <span
                        className="size-4 rounded-full"
                        style={{ backgroundColor: option.value }}
                      />
                    </Button>
                  ))}
                </div>
              </div>
            </div>
          </PopoverContent>
        </Popover>
      )}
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
