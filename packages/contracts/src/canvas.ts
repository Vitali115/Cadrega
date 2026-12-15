import { z } from "zod";

/**
 * A canvas artifact: one `canvas.json` in the v3 format used by Claude Design
 * ("Files") exports, plus a folder of board sources. Everything an agent or the
 * UI writes goes through `canvasConfigSchema`, so a stored artifact is always a
 * document this schema accepts.
 */

/** Board, note, shape and page identifiers double as file names on disk. */
export const CANVAS_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export const canvasIdSchema = z
  .string()
  .regex(CANVAS_ID, "Use letters, digits, dots, dashes or underscores")
  .refine((value) => !value.includes(".."), "Identifiers cannot contain '..'");
const finite = z.number().finite();
const positive = finite.positive().max(50_000);
const colorSchema = z.string().max(40);

export const canvasGuideSchema = z
  .object({
    kind: z.literal("columns"),
    count: z.number().int().min(1).max(64).default(12),
    gutter: finite.min(0).max(5000).default(24),
    margin: finite.min(0).max(5000).default(32),
  })
  .loose();
/** An artboard: an absolute rectangle on a page. Its source (HTML or image) is
 * the asset stored under the same id. */
export const canvasSourceInfoSchema = z.object({
  entry: z.string().max(4096),
  root: z.string().max(4096),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  manifest: z
    .array(
      z.object({
        path: z.string().max(4096),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        bytes: z.number().int().nonnegative(),
      }),
    )
    .max(200),
});
export const canvasBoardSchema = z
  .object({
    x: finite,
    y: finite,
    w: positive,
    h: positive,
    title: z.string().max(200).optional(),
    sourceInfo: canvasSourceInfoSchema.optional(),
    page: canvasIdSchema,
    /** Its HTML runs in the preview; a plain export otherwise. */
    is_interactive: z.boolean().optional(),
    /** A white artboard with no source yet. */
    blank: z.boolean().optional(),
    guides: z.array(canvasGuideSchema).max(8).optional(),
    print: z.enum(["flow", "fixed"]).optional(),
    paper: z.string().max(20).optional(),
  })
  .loose();
export type CanvasBoard = z.infer<typeof canvasBoardSchema>;
/** Named sizes, as Files exports write them; the numbers are canvas pixels. */
export const NOTE_SIZES = { s: 14, m: 24, l: 40, xl: 72, xxl: 120 } as const;
export const noteSizeSchema = z.union([
  finite.positive().max(400),
  z.enum(
    Object.keys(NOTE_SIZES) as [
      keyof typeof NOTE_SIZES,
      ...(keyof typeof NOTE_SIZES)[],
    ],
  ),
]);
export const noteSizeValue = (
  size: number | keyof typeof NOTE_SIZES | undefined,
  fallback: number,
) => (typeof size === "number" ? size : size ? NOTE_SIZES[size] : fallback);
export const NOTE_INKS = [
  "default",
  "gray",
  "red",
  "orange",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;
/** A sticky note (default) or a title (`kind: "title1"`). Width fixes the
 * column; the text flows down to `maxH`. Titles use `maxW` instead. */
export const canvasNoteSchema = z
  .object({
    x: finite,
    y: finite,
    page: canvasIdSchema,
    text: z.string().max(20_000),
    w: positive.optional(),
    maxW: positive.optional(),
    maxH: positive.optional(),
    /** Font size in canvas pixels (14 small, 24 medium, 40 large, 72 title) or a name: s, m, l, xl, xxl. */
    size: noteSizeSchema.optional(),
    kind: z.string().max(40).optional(),
    /** Ink by name; `ink` and `fill` take explicit hex colours instead. */
    color: colorSchema.optional(),
    ink: colorSchema.optional(),
    fill: colorSchema.optional(),
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
  })
  .loose();
export type CanvasNote = z.infer<typeof canvasNoteSchema>;
export const SHAPE_TYPES = [
  "rectangle",
  "rounded",
  "circle",
  "line",
  "arrow",
  "diamond",
  "triangle",
  "star",
  "pen",
] as const;
export const canvasShapeSchema = z
  .object({
    type: z.enum(SHAPE_TYPES),
    page: canvasIdSchema,
    x: finite,
    y: finite,
    w: positive,
    h: positive,
    stroke: colorSchema.optional(),
    fill: colorSchema.optional(),
    strokeWidth: finite.min(1).max(24).optional(),
    /** A line or arrow drawn from bottom-left to top-right. */
    flip: z.boolean().optional(),
    /** Pen strokes, relative to the shape's origin. */
    points: z
      .array(z.tuple([finite, finite]))
      .max(20_000)
      .optional(),
  })
  .loose();
export type CanvasShape = z.infer<typeof canvasShapeSchema>;
export const canvasPageSchema = z
  .object({ id: canvasIdSchema, name: z.string().max(120) })
  .loose();
export type CanvasPage = z.infer<typeof canvasPageSchema>;

/** The whole `canvas.json`. Unknown fields survive a round trip. */
export const canvasTargetSchema = z.object({
  kind: z.enum(["page", "board", "note", "shape"]),
  id: canvasIdSchema,
});
export const canvasAssignmentSchema = z.object({
  target: canvasTargetSchema,
  owner: z.string().min(1).max(120).optional(),
  brief: z.string().max(4000).optional(),
  tokenSet: canvasIdSchema.optional(),
  tokenHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  variantOf: canvasTargetSchema.optional(),
  basedOnVersion: z
    .string()
    .regex(/^\d+:\d+$/)
    .optional(),
});
export const canvasTokenValuesSchema = z
  .record(
    z.string().min(1).max(120),
    z.union([z.string().max(1000), z.number().finite()]),
  )
  .refine((v) => Object.keys(v).length <= 300, "At most 300 tokens per set");
export const canvasFeedbackSchema = z.object({
  target: canvasTargetSchema,
  text: z.string().min(1).max(4000),
  author: z.string().max(120).optional(),
  observedVersion: z.string().regex(/^\d+:\d+$/),
  targetHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  status: z.enum(["open", "resolved"]).default("open"),
});
export const canvasCoordinationSchema = z
  .object({
    assignments: z
      .record(z.string().max(130), canvasAssignmentSchema)
      .default({}),
    tokenSets: z
      .record(
        canvasIdSchema,
        z.object({
          values: canvasTokenValuesSchema,
          hash: z.string().regex(/^[a-f0-9]{64}$/),
        }),
      )
      .default({}),
    feedback: z.record(canvasIdSchema, canvasFeedbackSchema).default({}),
  })
  .refine(
    (v) =>
      Object.keys(v.assignments).length <= 300 &&
      Object.keys(v.tokenSets).length <= 30 &&
      Object.keys(v.feedback).length <= 300,
    "Coordination limit: 300 assignments, 30 token sets, 300 feedback entries",
  );
export const canvasConfigSchema = z
  .object({
    v: z.literal(3).default(3),
    title: z.string().max(200).default("Untitled"),
    createdOnFiles: z
      .object({ v: z.number(), at: z.string() })
      .loose()
      .optional(),
    launch: z
      .object({
        view: z.string().max(20).default("canvas"),
        page: canvasIdSchema.optional(),
      })
      .loose()
      .optional(),
    pages: z.array(canvasPageSchema).min(1).max(200),
    boards: z.record(canvasIdSchema, canvasBoardSchema).default({}),
    /** Boards from back to front; also the order an agent or a preview walks them. */
    order: z.array(canvasIdSchema).max(2000).default([]),
    notes: z.record(canvasIdSchema, canvasNoteSchema).default({}),
    shapes: z.record(canvasIdSchema, canvasShapeSchema).default({}),
    attachments: z.record(z.string().max(200), z.unknown()).default({}),
    designSystems: z.array(z.unknown()).max(50).default([]),
    coordination: canvasCoordinationSchema.optional(),
  })
  .loose()
  .superRefine((config, ctx) => {
    const pages = new Set<string>();
    for (const page of config.pages) {
      if (pages.has(page.id))
        ctx.addIssue({
          code: "custom",
          path: ["pages"],
          message: `Duplicate page id "${page.id}"`,
        });
      pages.add(page.id);
    }
    for (const group of ["boards", "notes", "shapes"] as const)
      for (const [id, value] of Object.entries(config[group]))
        if (!pages.has(value.page))
          ctx.addIssue({
            code: "custom",
            path: [group, id, "page"],
            message: `Unknown page "${value.page}"`,
          });
    const seen = new Set<string>();
    for (const id of config.order) {
      if (!config.boards[id])
        ctx.addIssue({
          code: "custom",
          path: ["order"],
          message: `Order names a missing board "${id}"`,
        });
      if (seen.has(id))
        ctx.addIssue({
          code: "custom",
          path: ["order"],
          message: `Order lists "${id}" twice`,
        });
      seen.add(id);
    }
    if (config.launch?.page && !pages.has(config.launch.page))
      ctx.addIssue({
        code: "custom",
        path: ["launch", "page"],
        message: `Unknown launch page "${config.launch.page}"`,
      });
  });
export type CanvasConfig = z.infer<typeof canvasConfigSchema>;
export type CanvasConfigInput = z.input<typeof canvasConfigSchema>;

/**
 * Parses a config the way an agent or an import supplies it: boards missing
 * from `order` are appended, entries whose board is gone are dropped, and a
 * `launch.page` that no longer exists falls back to the first page.
 */
export function normalizeCanvasConfig(input: unknown): CanvasConfig {
  const raw = (input ?? {}) as Record<string, unknown>;
  const boards =
    raw.boards && typeof raw.boards === "object" && !Array.isArray(raw.boards)
      ? (raw.boards as Record<string, unknown>)
      : {};
  const order = Array.isArray(raw.order)
    ? raw.order.filter((id) => typeof id === "string" && boards[id])
    : [];
  const pages = Array.isArray(raw.pages)
    ? (raw.pages as { id?: unknown }[])
    : [];
  const launch =
    raw.launch && typeof raw.launch === "object"
      ? ({ ...(raw.launch as object) } as { page?: unknown })
      : undefined;
  if (
    launch &&
    (typeof launch.page !== "string" ||
      !pages.some((p) => p.id === launch.page))
  )
    launch.page = typeof pages[0]?.id === "string" ? pages[0].id : undefined;
  return canvasConfigSchema.parse({
    ...raw,
    boards,
    order: [...new Set([...order, ...Object.keys(boards)])],
    ...(launch ? { launch } : {}),
  });
}

/** A camera per page, so returning to a page shows what was last looked at. */
export const canvasViewSchema = z.object({
  x: finite,
  y: finite,
  z: finite.positive(),
});
export const canvasUiSchema = z.object({
  pageId: canvasIdSchema.optional(),
  views: z.record(canvasIdSchema, canvasViewSchema).default({}),
});
export type CanvasUi = z.infer<typeof canvasUiSchema>;
export const canvasArtifactSchema = z.object({
  id: z.string().uuid(),
  config: canvasConfigSchema,
  ui: canvasUiSchema.default({ views: {} }),
  pinned: z.boolean().default(false),
  origin: z
    .enum(["created", "imported", "agent", "duplicated"])
    .default("created"),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  /**
   * Artefatti v3: the project it was made in (its folder, as a chat's `cwd` names it) and the chat
   * that made it or asked for it. Optional: files from before them read as they are, and a build
   * before them drops both at its next save of the file.
   */
  project: z.string().max(4096).optional(),
  conversationId: z.string().max(128).optional(),
  /**
   * Artefatti v3: the `pinned` the saves of the canvas (`canvas.save`) last carried. An editor sends
   * the `pinned` it loaded with every save; a pin made elsewhere since (`artifacts.pin`) is kept
   * while a save only echoes this value, and a save that carries another value changes it, as
   * before. Absent: the canvas's own `pinned`.
   */
  savedPinned: z.boolean().optional(),
  /** Grows with every save; the UI tells its own writes from an agent's by it. */
  revision: z.number().int().nonnegative().default(0),
  /** Immutable source pointers; absent entries use the legacy assets/<id> path. */
  assetFiles: z
    .record(
      canvasIdSchema,
      z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .nullable(),
    )
    .default({}),
  assetRevision: z.number().int().nonnegative().default(0),
  /** Bounded durable receipts make publication retries safe after reconnecting. */
  receipts: z
    .record(
      z.string().max(120),
      z.object({ hash: z.string(), result: z.unknown() }),
    )
    .default({}),
});
export type CanvasArtifact = z.infer<typeof canvasArtifactSchema>;
export type CanvasArtifactInput = z.input<typeof canvasArtifactSchema>;

export const CANVAS_ASSET_TYPES: Record<
  string,
  { kind: "html" | "image"; type: string }
> = {
  ".html": { kind: "html", type: "text/html" },
  ".htm": { kind: "html", type: "text/html" },
  ".png": { kind: "image", type: "image/png" },
  ".jpg": { kind: "image", type: "image/jpeg" },
  ".jpeg": { kind: "image", type: "image/jpeg" },
  ".webp": { kind: "image", type: "image/webp" },
  ".gif": { kind: "image", type: "image/gif" },
  ".svg": { kind: "image", type: "image/svg+xml" },
};
/** The extension of a board id decides what its source is. */
export function canvasAssetType(id: string) {
  const match = /\.[a-z0-9]+$/i.exec(id);
  return match ? CANVAS_ASSET_TYPES[match[0].toLowerCase()] : undefined;
}
export const MAX_CANVAS_ASSET_BYTES = 20 * 1024 * 1024;
/** The command body cap is 256,000 characters; the config travels in one. */
export const MAX_CANVAS_CONFIG_CHARS = 240_000;

/** A board source on disk, as the UI and an agent see it. */
export interface CanvasAsset {
  kind: "html" | "image";
  type: string;
  bytes: number;
  /** Absolute path: an agent may read it, or use an image as a reference. */
  path: string;
  updatedAt: number;
  sha256?: string;
}
/**
 * Artefatti v3: one board of a canvas's cover in the gallery (`CanvasArtifactSummary.cover`), with
 * what draws it before the canvas is opened.
 */
export interface CanvasCoverBoard {
  id: string;
  page: string;
  title?: string;
  w: number;
  h: number;
  /** Existing rendered preview filename under /canvas/<id>/previews/, if already present on disk. */
  preview?: string;
}
/** The most boards a canvas's cover shows. */
export const CANVAS_COVER_BOARDS = 4;
export interface CanvasArtifactSummary {
  id: string;
  title: string;
  pages: number;
  boards: number;
  notes: number;
  pinned: boolean;
  origin: CanvasArtifact["origin"];
  /** Artefatti v3: when it was made. */
  createdAt: number;
  updatedAt: number;
  revision: number;
  /** Artefatti v3: the project (its folder) and the chat it was made for, when known. */
  project?: string;
  conversationId?: string;
  /**
   * Artefatti v3: up to `CANVAS_COVER_BOARDS` boards, by page order then board order, those with a
   * source first (blank or source-less ones fill what is left). A board's `preview` is a file
   * already on disk, current or the board's last: listing never renders one (ask
   * `canvas.previews` for that). Empty for a canvas without boards.
   */
  cover: CanvasCoverBoard[];
}
export interface CanvasArtifactDetail extends CanvasArtifact {
  /** The artifact's own folder: `canvas.json` and `assets/`. */
  path: string;
  assets: Record<string, CanvasAsset>;
}
/** A board's preview (`canvas.previews`): its file under /canvas/<id>/previews/, and
 * whether it shows the board's current source and size or an earlier one. */
export interface CanvasPreviewState {
  file: string;
  current: boolean;
}
/** Live notifications: an artifact changed, an agent asks to show one, or a board's
 * preview was made. */
export type CanvasPush =
  | {
      type: "canvas";
      kind: "created" | "updated" | "deleted";
      artifactId: string;
      revision: number;
      origin: "ui" | "agent";
    }
  | {
      type: "canvas";
      kind: "open";
      artifactId: string;
      page?: string;
      /** The chat whose agent asked: the canvas opens in that chat's panel. */
      conversationId?: string;
    }
  | {
      type: "canvas";
      kind: "preview";
      artifactId: string;
      board: string;
      file: string;
    };
