// Shared pen style vocabulary: the sizes and colors the pen picker offers
// and the server accepts. One pure module keeps the client picker, the ink
// protocol validation and both renderers from drifting apart.

export const PEN_SIZE_OPTIONS = [
  { value: 3, name: "細" },
  { value: 6, name: "中" },
  { value: 12, name: "太" },
] as const;

export const PEN_COLOR_OPTIONS = [
  { value: "#fafafa", name: "白" },
  { value: "#f43f5e", name: "ローズ" },
  { value: "#fb923c", name: "オレンジ" },
  { value: "#facc15", name: "イエロー" },
  { value: "#34d399", name: "ミント" },
  { value: "#38bdf8", name: "スカイ" },
] as const;

export const PEN_SIZES: readonly number[] = PEN_SIZE_OPTIONS.map(
  (option) => option.value,
);
export const PEN_COLORS: readonly string[] = PEN_COLOR_OPTIONS.map(
  (option) => option.value,
);
export const DEFAULT_PEN_SIZE = PEN_SIZES[0];
export const DEFAULT_PEN_COLOR = PEN_COLORS[0];

// Exact-match validation: anything outside the palette falls back to the
// default so old clients (which send no style fields) and bad input render
// the same way.
export function penSizeOf(value: unknown): number | null {
  return typeof value === "number" && PEN_SIZES.includes(value)
    ? value
    : null;
}

export function penColorOf(value: unknown): string | null {
  return typeof value === "string" && PEN_COLORS.includes(value)
    ? value
    : null;
}
