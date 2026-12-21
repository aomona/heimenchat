import { Viewport } from "pixi-viewport";
import type { Application } from "pixi.js";
import type { Point } from "./motion";

export type CameraView = {
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  center: (p: Point) => void;
  zoom: (factor: number) => void;
};
export function createCamera(
  app: Application,
  position: () => Point | null,
  move: (x: number, y: number, drag: boolean) => void,
  update: (v: CameraView) => void,
) {
  const canvas = app.canvas;
  const vp = app.stage.addChild(
    new Viewport({
      screenWidth: app.screen.width,
      screenHeight: app.screen.height,
      events: app.renderer.events,
      noTicker: true,
      threshold: 4,
    }),
  );
  vp.drag({ wheel: false, mouseButtons: "left-middle" })
    .pinch()

    .clampZoom({ minScale: 0.125, maxScale: 8 });
  vp.moveCenter(400, 240);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let vx = 0,
    vy = 0;
  let lastX = 0,
    lastY = 0,
    lastTime = 0;
  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  let focus: Point | null = null;
  let zoomTarget: { scale: number; x: number; y: number } | null = null;
  function stop() {
    focus = null;
    zoomTarget = null;
    vx = vy = 0;
  }
  function center(p: Point) {
    stop();
    focus = { x: p.x, y: p.y };
  }
  function zoom(
    factor: number,
    x = vp.screenWidth / 2,
    y = vp.screenHeight / 2,
  ) {
    const scale = Math.min(
      8,
      Math.max(0.125, (zoomTarget?.scale ?? vp.scale.x) * factor),
    );
    stop();
    zoomTarget = { scale, x, y };
  }
  // Trackpads already supply inertial scroll events. Only smooth the zoom.
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const unit =
        e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vp.screenHeight : 1;
      if (e.ctrlKey || e.metaKey || e.deltaMode === 1) {
        zoom(
          Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.009 : 0.003)),
          e.offsetX,
          e.offsetY,
        );
      } else {
        stop();
        vp.x -= unit * (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX);
        vp.y -= unit * (e.shiftKey && !e.deltaX ? 0 : e.deltaY);
      }
    },
    { ...options, passive: false },
  );
  let gesture: {
    id: number;
    x: number;
    y: number;
    offset: Point | null;
    moved: boolean;
  } | null = null;
  const pointers = new Set<number>();
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      stop();
      lastX = e.clientX;
      lastY = e.clientY;
      lastTime = e.timeStamp;
      pointers.add(e.pointerId);
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size > 1 || e.button !== 0) {
        gesture = null;
        vp.plugins.resume("drag");
        return;
      }
      const world = vp.toWorld(e.offsetX, e.offsetY),
        p = position();
      const offset =
        p && Math.hypot(p.x - world.x, p.y - world.y) * vp.scale.x < 24
          ? { x: p.x - world.x, y: p.y - world.y }
          : null;
      if (offset) vp.plugins.pause("drag");
      gesture = {
        id: e.pointerId,
        x: e.offsetX,
        y: e.offsetY,
        offset,
        moved: false,
      };
    },
    options,
  );
  function track(e: PointerEvent) {
    const g = gesture;
    if (!g || g.id !== e.pointerId) return;
    if (Math.hypot(e.offsetX - g.x, e.offsetY - g.y) > 4) g.moved = true;
    if (g.moved && !g.offset && e.type === "pointermove") {
      const dt = Math.max(4, e.timeStamp - lastTime);
      const weight = 1 - Math.exp(-dt / 32);
      vx += ((e.clientX - lastX) / dt - vx) * weight;
      vy += ((e.clientY - lastY) / dt - vy) * weight;
      lastX = e.clientX;
      lastY = e.clientY;
      lastTime = e.timeStamp;
    }
    if (g.moved && g.offset) {
      const p = vp.toWorld(e.offsetX, e.offsetY);
      move(p.x + g.offset.x, p.y + g.offset.y, true);
    } else if (!g.moved && !g.offset && e.type === "pointerup") {
      const p = vp.toWorld(e.offsetX, e.offsetY);
      move(p.x, p.y, false);
    }
  }
  canvas.addEventListener("pointermove", track, options);
  function end(e: PointerEvent) {
    if (e.type === "pointerup") track(e);
    pointers.delete(e.pointerId);
    if (
      !gesture?.moved ||
      gesture.offset ||
      e.type === "pointercancel" ||
      reduced.matches
    )
      vx = vy = 0;
    else {
      const damping =
        Math.exp(-Math.max(0, e.timeStamp - lastTime - 20) / 40) *
        Math.min(1, 2.5 / Math.max(0.01, Math.hypot(vx, vy)));
      vx *= damping;
      vy *= damping;
    }
    gesture = null;
    vp.plugins.resume("drag");
  }
  canvas.addEventListener("pointerup", end, options);
  canvas.addEventListener("pointercancel", end, options);
  const keys = new Set<string>();
  let walking: Point | null = null;
  function release() {
    keys.clear();
    walking = null;
  }
  window.addEventListener(
    "keydown",
    (e) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.isComposing ||
        !["KeyW", "KeyA", "KeyS", "KeyD"].includes(e.code)
      )
        return;
      if (
        e.target instanceof Element &&
        e.target.closest(
          "input,textarea,select,[contenteditable],[role=dialog]",
        )
      )
        return;
      if (!keys.size) {
        const p = position();
        if (!p) return;
        walking = { x: p.x, y: p.y };
        stop();
      }
      keys.add(e.code);
    },
    { signal: events.signal },
  );
  window.addEventListener(
    "keyup",
    (e) => {
      keys.delete(e.code);
      if (!keys.size) walking = null;
    },
    { signal: events.signal },
  );
  window.addEventListener("blur", release, { signal: events.signal });
  window.addEventListener(
    "focusin",
    (e) => {
      if (
        e.target instanceof Element &&
        e.target.closest(
          "input,textarea,select,[contenteditable],[role=dialog]",
        )
      )
        release();
    },
    { signal: events.signal },
  );
  canvas.addEventListener("pointerdown", release, options);
  function walk(ms: number) {
    if (!walking) return;
    const dx = Number(keys.has("KeyD")) - Number(keys.has("KeyA")),
      dy = Number(keys.has("KeyS")) - Number(keys.has("KeyW"));
    const length = Math.hypot(dx, dy);
    if (!length) return;
    const step = (180 * Math.min(ms, 50)) / 1000 / length;
    walking.x += dx * step;
    walking.y += dy * step;
    move(walking.x, walking.y, true);
    const edgeX = (vp.screenWidth * 0.32) / vp.scale.x,
      edgeY = (vp.screenHeight * 0.32) / vp.scale.y;
    const c = vp.center;
    const x = Math.max(walking.x - edgeX, Math.min(c.x, walking.x + edgeX)),
      y = Math.max(walking.y - edgeY, Math.min(c.y, walking.y + edgeY));
    if (x !== c.x || y !== c.y) vp.moveCenter(x, y);
  }
  let previous: CameraView | undefined;
  let initialized = false;
  function frame(ms: number) {
    const { width, height } = app.screen;
    if (width !== vp.screenWidth || height !== vp.screenHeight) {
      const c = vp.center;
      vp.resize(width, height);
      vp.moveCenter(c);
    }
    const self = position();
    if (!initialized && self) {
      vp.moveCenter(self);
      initialized = true;
    }
    vp.update(ms);
    walk(ms);
    // Integrate exponential drag in screen pixels, independent of frame rate and zoom.
    if (!pointers.size && (vx || vy)) {
      const decay = Math.exp(-ms / 115);
      vp.x += vx * 115 * (1 - decay);
      vp.y += vy * 115 * (1 - decay);
      vx *= decay;
      vy *= decay;
      if (Math.hypot(vx, vy) < 0.008) vx = vy = 0;
    }
    if (focus) {
      const c = vp.center,
        dx = focus.x - c.x,
        dy = focus.y - c.y;
      const k = 1 - Math.exp(-ms / 55);
      if (reduced.matches || Math.hypot(dx, dy) * vp.scale.x < 0.2) {
        vp.moveCenter(focus);
        focus = null;
      } else vp.moveCenter(c.x + dx * k, c.y + dy * k);
    }
    if (zoomTarget) {
      const { scale, x, y } = zoomTarget;
      const ratio = Math.log(scale / vp.scale.x);
      const next =
        reduced.matches || Math.abs(ratio) < 0.0005
          ? scale
          : vp.scale.x * Math.exp(ratio * (1 - Math.exp(-ms / 44)));
      const anchor = vp.toWorld(x, y);
      vp.setZoom(next, false);
      vp.position.set(x - anchor.x * next, y - anchor.y * next);
      if (next === scale) zoomTarget = null;
    }
    const z = vp.scale.x,
      x = -vp.x / z,
      y = -vp.y / z,
      w = width / z,
      h = height / z;
    if (
      !previous ||
      previous.x !== x ||
      previous.y !== y ||
      previous.z !== z ||
      previous.w !== w ||
      previous.h !== h
    ) {
      previous = { x, y, z, w, h, center, zoom };
      update(previous);
      const step = (24 * z) / 2 ** Math.floor(Math.log2(z));
      const style = canvas.style;
      style.backgroundSize = step + "px " + step + "px";
      style.backgroundPosition =
        (vp.x % step) - step / 2 + "px " + ((vp.y % step) - step / 2) + "px";
    }
    return previous;
  }
  return { vp, frame, destroy: () => events.abort() };
}
