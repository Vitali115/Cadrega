import { z } from "zod";
import { canvasIdSchema } from "../../contracts/src/canvas";
import type { CanvasMeasurement } from "../../contracts/src/canvas-tools";
const target = z.object({
  kind: z.enum(["board", "note"]),
  id: canvasIdSchema,
});
export const canvasLayoutSchema = z.object({
  artifactId: z.string().uuid(),
  page: canvasIdSchema,
  items: z.array(target).min(1).max(100).optional(),
  mode: z.enum(["stack", "row", "grid"]).default("grid"),
  columns: z.number().int().min(1).max(20).default(3),
  gap: z.number().min(0).max(2000).default(40),
  x: z.number().finite().default(0),
  y: z.number().finite().default(0),
  after: target
    .extend({ edge: z.enum(["below", "right"]).default("below") })
    .optional(),
  dryRun: z.boolean().default(false),
});
export function planCanvasLayout(
  elements: CanvasMeasurement[],
  options: z.infer<typeof canvasLayoutSchema>,
) {
  const lookup = new Map(elements.map((e) => [`${e.kind}:${e.id}`, e]));
  const selected = options.items
    ? options.items.map((t) => {
        const item = lookup.get(`${t.kind}:${t.id}`);
        if (!item)
          throw new Error(`Layout target not measured: ${t.kind}:${t.id}`);
        return item;
      })
    : elements.filter(
        (e) =>
          e.kind !== "shape" &&
          !(e.kind === options.after?.kind && e.id === options.after?.id),
      );
  if (selected.length > 100)
    throw new Error(
      "Layout supports at most 100 items; pass an explicit selection",
    );
  if (
    new Set(selected.map((e) => `${e.kind}:${e.id}`)).size !== selected.length
  )
    throw new Error("Layout items must be unique");
  if (
    selected.some(
      (e) => e.id === options.after?.id && e.kind === options.after?.kind,
    )
  )
    throw new Error("A layout anchor cannot be moved in the same layout");
  let { x, y } = options;
  if (options.after) {
    const anchor = lookup.get(`${options.after.kind}:${options.after.id}`);
    if (!anchor) throw new Error("Layout anchor not measured");
    x =
      anchor.x + (options.after.edge === "right" ? anchor.w + options.gap : 0);
    y =
      anchor.y + (options.after.edge === "below" ? anchor.h + options.gap : 0);
  }
  const columns =
    options.mode === "stack"
      ? 1
      : options.mode === "row"
        ? Math.max(1, selected.length)
        : options.columns;
  const widths = Array.from({ length: columns }, (_, column) =>
    Math.max(
      0,
      ...selected.filter((_, i) => i % columns === column).map((e) => e.w),
    ),
  );
  const offsets = widths.map((_, i) =>
    widths.slice(0, i).reduce((n, w) => n + w + options.gap, 0),
  );
  let rowY = y;
  return selected.map((e, i) => {
    if (i > 0 && i % columns === 0)
      rowY +=
        Math.max(...selected.slice(i - columns, i).map((e) => e.h)) +
        options.gap;
    return {
      kind: e.kind,
      id: e.id,
      x: x + offsets[i % columns]!,
      y: rowY,
      w: e.w,
      h: e.h,
      clipped: !!e.clipped,
    };
  });
}
