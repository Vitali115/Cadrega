import { z } from "zod";
import { canvasIdSchema, type CanvasArtifactDetail } from "./canvas";
export const canvasVisualSchema = z.object({
  artifactId: z.string().uuid(),
  boardId: canvasIdSchema.optional(),
  page: canvasIdSchema.optional(),
  viewport: z
    .object({
      width: z.number().int().min(64).max(4096),
      height: z.number().int().min(64).max(4096),
    })
    .optional(),
  theme: z.enum(["dark", "light"]).default("dark"),
  settleMs: z.number().int().min(0).max(3000).default(100),
});
export const canvasTestStepSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("click"),
    selector: z.string().min(1).max(500),
  }),
  z.object({
    action: z.literal("type"),
    selector: z.string().min(1).max(500),
    text: z.string().max(8000),
  }),
  z.object({
    action: z.literal("press"),
    key: z.enum([
      "Enter",
      "Escape",
      "Tab",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Backspace",
      "Space",
    ]),
  }),
  z.object({
    action: z.literal("wait"),
    ms: z.number().int().min(0).max(1000),
  }),
  z.object({
    action: z.literal("scroll"),
    selector: z
      .string()
      .min(1)
      .max(500)
      .describe(
        "Scroll this element into view, including nested scroll containers",
      ),
  }),
  z.object({
    action: z.literal("assert"),
    selector: z.string().min(1).max(500),
    text: z.string().max(2000).optional(),
    visible: z.boolean().default(true),
    inViewport: z
      .boolean()
      .optional()
      .describe(
        "Whether the element's bounds must intersect the viewport; separate from DOM visibility",
      ),
  }),
]);
export const canvasTestSchema = canvasVisualSchema.extend({
  boardId: canvasIdSchema,
  steps: z.array(canvasTestStepSchema).min(1).max(30),
  screenshot: z
    .boolean()
    .default(true)
    .describe(
      "Set false for lightweight iteration; use canvas_render for final image evidence",
    ),
});
export const canvasCheckSchema = canvasVisualSchema
  .pick({ artifactId: true, theme: true, settleMs: true })
  .extend({
    boardIds: z.array(canvasIdSchema).min(1).max(12),
    viewports: z
      .array(canvasVisualSchema.shape.viewport.unwrap())
      .min(1)
      .max(4)
      .default([
        { width: 1280, height: 900 },
        { width: 390, height: 844 },
      ])
      .describe(
        "Omit for desktop 1280x900 and mobile 390x844. An empty array is invalid.",
      ),
    steps: z.array(canvasTestStepSchema).max(30).optional(),
    allowVerticalScroll: z
      .boolean()
      .default(true)
      .describe(
        "Treat document vertical scroll as a warning; still reject horizontal overflow, clipping and failed steps",
      ),
  })
  .refine(
    (a) => a.boardIds.length * a.viewports.length <= 12,
    "At most 12 board/viewport combinations",
  )
  .refine(
    (a) => new Set(a.boardIds).size === a.boardIds.length,
    "Board ids must be unique",
  );
export type CanvasVisualOptions = z.infer<typeof canvasVisualSchema> & {
  steps?: z.infer<typeof canvasTestStepSchema>[];
  screenshot?: boolean;
};
export interface CanvasBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface CanvasMeasurement extends CanvasBounds {
  id: string;
  kind: "board" | "note" | "shape";
  clipped?: boolean;
}
export interface CanvasVisualResult {
  revision: number;
  version: string;
  stale?: boolean;
  page: string;
  boardId?: string;
  viewport: { width: number; height: number };
  elements: CanvasMeasurement[];
  overlaps: [string, string][];
  diagnostics: {
    errors: string[];
    fonts: unknown[];
    overflow: boolean;
    overflowX?: boolean;
    overflowY?: boolean;
    scrollWidth?: number;
    scrollHeight?: number;
  };
  tests?: { action: string; passed: boolean; error?: string }[];
  testsPassed?: boolean;
  layoutPassed?: boolean;
  passed: boolean;
  image?: string;
  screenshotPath?: string;
  sourceHashes: Record<string, string | null>;
  timing?: { queueMs: number; renderMs: number };
}
export interface CanvasCheckResult {
  version: string;
  currentVersion: string | null;
  staleBoardIds: string[];
  stale: boolean;
  passed: boolean;
  allowVerticalScroll: boolean;
  cases: {
    boardId: string;
    viewport: { width: number; height: number };
    passed: boolean;
    warnings: string[];
    result?: Omit<CanvasVisualResult, "image" | "passed" | "layoutPassed"> & {
      strictLayoutPassed: boolean;
    };
    error?: string;
  }[];
}
export interface CanvasRenderRequest {
  artifact: CanvasArtifactDetail;
  options: CanvasVisualOptions;
  origin: string;
  assetKey: string;
}
export type CanvasVisualService = (
  artifact: CanvasArtifactDetail,
  options: CanvasVisualOptions,
  signal: AbortSignal,
) => Promise<CanvasVisualResult>;
