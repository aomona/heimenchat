import { Tldraw, react, type Editor } from "tldraw";
import "tldraw/tldraw.css";
import { useCallback, useRef, type PointerEvent } from "react";
import type { Person } from "./model";

export default function Plaza({
  onReady,
  me,
  move,
  position,
}: {
  onReady: (editor: Editor | null) => void;
  me?: Person;
  position: () => { x: number; y: number } | null;
  move: (x: number, y: number, drag: boolean) => void;
}) {
  const pointer = useRef<{
    id: number;
    x: number;
    y: number;
    avatar: boolean;
    dx: number;
    dy: number;
    moved: boolean;
  } | null>(null);
  const editor = useRef<Editor | null>(null);
  const mount = useCallback(
    (ed: Editor) => {
      editor.current = ed;
      ed.updateInstanceState({ isReadonly: true, isGridMode: true });
      ed.setCurrentTool("hand");
      ed.centerOnPoint({ x: 400, y: 240 });
      const dispose = react("plaza viewport", () => {
        ed.getViewportPageBounds();
        onReady(ed);
      });
      return () => {
        dispose();
        editor.current = null;
        onReady(null);
      };
    },
    [onReady],
  );
  function handle(e: PointerEvent<HTMLDivElement>) {
    const ed = editor.current;
    if (!ed || !me) return;
    const point = ed.screenToPage({ x: e.clientX, y: e.clientY });
    if (e.type === "pointerdown") {
      if (pointer.current || e.button !== 0) {
        pointer.current = null;
        return;
      }
      const pos = position() ?? me;
      const dx = pos.x - point.x,
        dy = pos.y - point.y;
      const avatar = Math.hypot(dx, dy) < 24;
      pointer.current = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        avatar,
        dx,
        dy,
        moved: false,
      };
      if (avatar) {
        e.currentTarget.setPointerCapture(e.pointerId);
        e.stopPropagation();
      }
      return;
    }
    const p = pointer.current;
    if (!p || p.id !== e.pointerId) return;
    if (p.avatar) e.stopPropagation();
    if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 4) p.moved = true;
    if ((p.avatar && p.moved) || (e.type === "pointerup" && !p.moved))
      move(
        point.x + (p.avatar ? p.dx : 0),
        point.y + (p.avatar ? p.dy : 0),
        p.avatar,
      );
    if (e.type === "pointerup") pointer.current = null;
  }
  return (
    <div
      className="absolute inset-0 isolate"
      onPointerDownCapture={handle}
      onPointerMoveCapture={handle}
      onPointerUpCapture={handle}
      onPointerCancelCapture={() => (pointer.current = null)}
    >
      <Tldraw
        hideUi
        colorScheme="dark"
        licenseKey={import.meta.env.VITE_TLDRAW_LICENSE_KEY}
        onMount={mount}
      />
    </div>
  );
}
