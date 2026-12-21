import { Plus, Minus, LocateFixed } from "lucide-react";
import type { Editor } from "tldraw";
import type { Person } from "./model";
import { Button } from "@/components/ui/button";
export function Minimap({
  editor,
  people,
  me,
}: {
  editor: Editor;
  people: Person[];
  me?: Person;
}) {
  const { x, y, w, h } = editor.getViewportPageBounds();
  const left = Math.min(x, ...people.map((p) => p.x)),
    right = Math.max(x + w, ...people.map((p) => p.x));
  const top = Math.min(y, ...people.map((p) => p.y)),
    bottom = Math.max(y + h, ...people.map((p) => p.y));
  const scale = Math.min(
    144 / Math.max(1500, right - left),
    82 / Math.max(900, bottom - top),
  );
  const cx = (left + right) / 2,
    cy = (top + bottom) / 2;
  const X = (n: number) => 80 + (n - cx) * scale,
    Y = (n: number) => 48 + (n - cy) * scale;
  return (
    <div className="absolute bottom-12 right-4 z-10 flex items-center rounded-xl border bg-card/95 p-1 shadow-lg max-sm:bottom-20">
      <svg
        role="img"
        aria-label="ミニマップ"
        viewBox="0 0 160 96"
        className="w-40 cursor-crosshair max-sm:w-28"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          editor.centerOnPoint({
            x: cx + (((e.clientX - rect.left) * 160) / rect.width - 80) / scale,
            y: cy + (((e.clientY - rect.top) * 96) / rect.height - 48) / scale,
          });
        }}
      >
        <rect
          x={X(x)}
          y={Y(y)}
          width={Math.max(1, w * scale)}
          height={Math.max(1, h * scale)}
          fill="#718aff15"
          stroke="#809bff"
        />
        {people.map((p) => (
          <circle
            key={p.id}
            cx={X(p.x)}
            cy={Y(p.y)}
            r={p === me ? 3.5 : 2.5}
            fill={p === me ? "#658aff" : "#ddd"}
          />
        ))}
      </svg>
      <div className="grid">
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="拡大"
          onClick={() => editor.zoomIn()}
        >
          <Plus />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="縮小"
          onClick={() => editor.zoomOut()}
        >
          <Minus />
        </Button>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label="自分の位置に戻る"
          disabled={!me}
          onClick={() => me && editor.centerOnPoint(me)}
        >
          <LocateFixed />
        </Button>
      </div>
    </div>
  );
}
