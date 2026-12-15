import {
  canvasContext,
  canvasContextSchema,
  canvasVariant,
  canvasVariantSchema,
} from "./canvas-context";
import { packCanvas } from "./canvas-pack";
import {
  canvasPublish,
  canvasPublishSchema,
  compactCanvasPublication,
} from "./canvas-publication";
import { canvasCheck, compactCanvasCheck } from "./canvas-check";
import { staleCanvasBoards } from "./canvas-evidence";
import { canvasSourceInfoSchema } from "../../contracts/src/canvas";
import type { VisualRef } from "../../contracts/src/visual";
import { canvasLayoutSchema, planCanvasLayout } from "./canvas-layout";
import {
  canvasVisualSchema,
  canvasCheckSchema,
  canvasTestSchema,
  type CanvasVisualService,
} from "../../contracts/src/canvas-tools";
import { join, resolve } from "node:path";
import { createServer, type ServerResponse } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  normalizeCanvasConfig,
  NOTE_INKS,
  SHAPE_TYPES,
  canvasAssetType,
  canvasGuideSchema,
  canvasIdSchema,
  canvasPageSchema,
  noteSizeSchema,
  type CanvasArtifactDetail,
  type CanvasConfig,
} from "@cadrega/contracts";
import { imageSize, CanvasStore } from "./canvas";
import {
  CANVAS_SHOW_DESCRIPTION,
  SHOW_WIDGET_DESCRIPTION,
  canvasShowSchema,
  showWidgetSchema,
  type CanvasShow,
} from "./canvas-show";

import { SPAZIO_TOOL_DEFINITIONS, isSpazioTool, runSpazioTool } from "./spazio-tools";
import type { SpazioStore } from "./spazio";
import { STYLE_TOOL_DEFINITIONS, isStyleTool, runStyleTool } from "./style-tools";
import type { StyleStore } from "./styles";

export const CANVAS_ONLY_INSTRUCTION = `The cadrega_canvas MCP tools read and edit the design canvases shown in Cadrega's Canvas panel. Each canvas is an artifact: pages, artboards (HTML or image sources placed as rectangles), sticky notes, titles and shapes, in the canvas.json v3 format. When artifactId is known, read it directly with canvas_read; use canvas_list only for discovery. Filter reads to the fields and IDs you need. Coordinates are canvas pixels with the origin at the top left of a page; artboards do not overlap unless you want them to, so place a new one to the right of the last one on the same page with a gap of about 80 px. Put an artboard's HTML in html, or point sourcePath at an .html or image file you produced (a generated picture works as a reference board). Ids double as file names: give HTML boards a .dc.html suffix and images their real extension. Notes flow within w down to maxH; kind "title" makes a page heading. Read canvas_context when the task involves a shared brief, advisory owner, token hashes or feedback. Use merge:true for partial assignment edits and rebaseToken:true to refresh tokens without losing the brief. Resolve feedback through feedbackStatuses to preserve its observation anchor. Use canvas_variant for independent alternatives with an explicit parent version. Use canvas_open to show the user a page. For HTML design deliverables prefer canvas_publish: prepare multiple local entrypoints and publish them atomically, including variants with final sources. Use canvas_apply for batches of notes, shapes and geometry. Both accept baseVersion and a stable requestId. canvas_read accepts page, ids and fields to keep context small. Use canvas_inspect for actual geometry and canvas_layout for measured placement. Prefer canvas_check for compact desktop/mobile checks on several boards in one call. Vertical document scroll is reported as a warning there; failed steps, horizontal overflow and runtime errors still fail. Use scroll and inViewport assertions to verify below-fold controls. Use canvas_test screenshot:false for focused iteration and canvas_render for selected final PNG evidence. These visual tools use Cadrega desktop without changing the user's view. Use them when they cover your verification needs; a custom harness or browser is also valid for checks they cannot express. Reuse local source files and existing project tests before creating extra infrastructure, and report what each check actually verified. Inspect individual boards for their internal errors and overflow. Check stale/version before relying on evidence. Relative sourcePath and rootDirectory resolve in this chat's working directory. Use sourcePath for already self-contained files, or canvas_pack to bundle local HTML dependencies and retain source provenance. Packaging diagnostics must be resolved before publication. Every change is validated and appears live in the app; assets are copied into the artifact's own folder, never into the project. A board's only network is cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com and esm.sh (libraries such as Chart.js, D3 or React); inline everything else. Every HTML board and widget gets the person's theme as CSS variables (the MCP Apps style variables: --color-text-primary, --color-background-secondary, --color-border-tertiary, --font-sans… and --color-chart-1 to --color-chart-8): style with them unless the person asks for a particular look.`;
/** Visuals in chat are an app of their own, though they ride on this server. */
export const VISUAL_INSTRUCTION = `To answer with a visual in the chat itself (a chart, table, diagram, comparison or small interactive UI that says more than prose), call show_widget once with the page's HTML, or the path of a local .html whose TypeScript/TSX is compiled for you: it appears above your final answer, and you refer to it instead of repeating it. Use canvas_show instead when the page is a design to iterate on in the canvas. When the person wants widgets of this chat in the canvas, call canvas_add_widgets, then canvas_open.`;
export const CANVAS_INSTRUCTION = `${CANVAS_ONLY_INSTRUCTION} ${VISUAL_INSTRUCTION}`;

const artifactId = z
  .string()
  .uuid()
  .describe("The artifact to work on, from canvas_list");
const page = canvasIdSchema.describe("A page id from canvas_read");
const finite = z.number().finite();
/** Every tool: its input schema and what it does. Names are prefixed for both providers. */
const MUTATIONS = [
  "canvas_board_put",
  "canvas_note_put",
  "canvas_shape_put",
  "canvas_page",
  "canvas_remove",
  "canvas_order",
  "canvas_rename",
] as const;
const TOOLS = {
  show_widget: {
    description: SHOW_WIDGET_DESCRIPTION,
    input: showWidgetSchema,
  },
  canvas_show: {
    description: CANVAS_SHOW_DESCRIPTION,
    input: canvasShowSchema,
  },
  canvas_add_widgets: {
    description:
      "Put widgets this chat showed with show_widget into the chat's canvas as boards, when the person wants to iterate on them as designs. Name them by visual.sha256 from show_widget's result, or give none for every widget of this chat. A widget already there is not copied again. Returns the canvas and its boards; canvas_open shows them.",
    input: z.object({
      widgets: z
        .array(z.string().regex(/^[a-f0-9]{64}$/))
        .max(50)
        .optional()
        .describe("The widgets' sha256; none for all of this chat's widgets"),
    }),
  },
  canvas_check: {
    description:
      "Check saved HTML boards at desktop and mobile sizes in one call, without PNG payloads. Omit viewports for defaults 1280x900 and 390x844; [] is invalid. Up to 12 board/viewport combinations, two workers, one immutable snapshot. Optional shared steps support click/type/press/scroll/wait/assert. Compact cases include outcomes, step counts/failures, timing and shared source hashes; detail:true also returns full geometry and diagnostics. By default vertical document scroll is a warning; use allowVerticalScroll:false for strict layout. Failed interactions, horizontal overflow and runtime errors still fail. Case passed is the outcome under this policy; strictLayoutPassed in detailed diagnostics also rejects vertical overflow. Unrelated notes or other boards do not invalidate a board check; staleBoardIds identifies changed/deleted checked sources, and currentVersion reports the latest artifact version. A stale snapshot fails the aggregate. Use canvas_render only for evidence you need to see.",
    input: canvasCheckSchema,
  },
  canvas_publish: {
    description:
      "Publish up to 12 HTML boards together in one atomic update. Each stable id accepts html or a local sourcePath whose dependencies are packed. Supply baseVersion and requestId. Any bad dependency or invalid board prevents the whole publication. dryRun prepares manifests without writing. variantOf creates an independent alternative with its final source immediately, optionally owner/brief. The parent can already exist or be included in this batch in any order; cycles and overwriting a variant ID are rejected. Omitted geometry preserves existing boards or places new ones to the right. Maximum total sources 40 MB. Success returns compact hashes and final geometry; detail:true adds source manifests, paths and full commit details. Use canvas_check afterwards, then canvas_render for selected evidence.",
    input: canvasPublishSchema,
  },
  canvas_context: {
    description:
      "Read stable canvas target context, advisory agent assignments, shared token sets and version-anchored feedback. Optional patch updates metadata atomically; baseVersion is then required and requestId enables retries. Assignment values replace by default; merge:true updates only supplied fields. rebaseToken:true with merge:true and value:{} refreshes the pinned hash without losing the brief. feedbackStatuses updates status without changing observation anchors. null removes. Token sets are versioned by hash, pinned assignments report tokenStale until reassigned. Owners are coordination labels, not permissions. No live UI selection is implied.",
    input: canvasContextSchema,
  },
  canvas_variant: {
    description:
      "Create an independent board variant with copied source and geometry, linked to the original target and expected version. Inherits token references; may assign an owner. Requires a new stable id and baseVersion; requestId supports retries. One atomic commit, no modification to the original.",
    input: canvasVariantSchema,
  },
  canvas_pack: {
    description:
      "Bundle a local HTML entrypoint with relative CSS, images, fonts and JS modules into one canvas board. Scripts, styles and files from cdnjs.cloudflare.com, cdn.jsdelivr.net, unpkg.com and esm.sh stay remote, as boards load them; nothing is fetched or executed while packing. Dependencies must stay inside rootDirectory (default: entry folder). dryRun reports manifest and unsupported resources without publication. Successful publication is atomic with provenance and optional version/retry checks. Supports up to 200 files / 20 MB input and output; unsupported srcset, nested documents and remote resources are reported.",
    input: z.object({
      artifactId,
      id: canvasIdSchema,
      sourcePath: z.string().max(4096),
      rootDirectory: z.string().max(4096).optional(),
      title: z.string().max(200).optional(),
      page: page.optional(),
      x: finite.optional(),
      y: finite.optional(),
      w: finite.positive().max(50000).optional(),
      h: finite.positive().max(50000).optional(),
      dryRun: z.boolean().default(false),
      baseVersion: z
        .string()
        .regex(/^\d+:\d+$/)
        .optional(),
      requestId: canvasIdSchema.optional(),
    }),
  },
  canvas_layout: {
    description:
      "Measure actual note/board heights and arrange a page as stack, row or grid, optionally below/right of an anchor. Specify ordered items or use page order. dryRun previews positions; otherwise commits all positions once with a version check. Shapes remain fixed. Requires desktop.",
    input: canvasLayoutSchema,
  },
  canvas_inspect: {
    description:
      "Measure a saved page or board in Cadrega's actual renderer. Returns bounds, clipping, overlap, scroll dimensions and overflowX/overflowY without moving the user's view. Vertical document scroll can be intentional; interpret it separately from clipping. This tool requires desktop; independent project checks remain available.",
    input: canvasVisualSchema,
  },
  canvas_render: {
    description:
      "Render a saved page or board to a PNG using the canvas sandbox. Returns image evidence, source version, dimensions and diagnostics. Use boardId for full-size board verification; page renders fit to viewport. Requires desktop.",
    input: canvasVisualSchema,
  },
  canvas_test: {
    description:
      "Run bounded click/type/press/scroll/wait/assert steps on an isolated saved HTML board. Returns testsPassed (actions/assertions), layoutPassed (no overlap/clipping/overflow), diagnostics and a final PNG. Overall passed also requires no runtime errors. Vertical scroll can be intentional; check overflowX/overflowY and scroll dimensions before changing a design. Set screenshot:false for lightweight iterations, then canvas_render for final evidence. Does not act on the user's live board. Selectors are CSS. Requires desktop.",
    input: canvasTestSchema,
  },
  canvas_apply: {
    description:
      "Atomically apply up to 100 canvas edits and sources with one live update. Operations use existing tool names and arguments (omit artifactId); consult the individual tool schema. For notes, color names the ink (default, gray, red, orange, green, teal, blue, purple, pink); fill is a hex background. Use requestId for safe retries and baseVersion from canvas_read to reject stale edits. Returns compact results. Files are read before publication; any invalid operation aborts the whole batch and reports its 1-based index, tool and id.",
    input: z.object({
      artifactId,
      requestId: canvasIdSchema.optional(),
      baseVersion: z
        .string()
        .regex(/^\d+:\d+$/)
        .optional(),
      operations: z
        .array(
          z.object({
            tool: z.enum(MUTATIONS),
            arguments: z.record(z.string(), z.unknown()),
          }),
        )
        .min(1)
        .max(100),
    }),
  },
  canvas_list: {
    description:
      "Lists every canvas artifact with its title, page, board and note counts.",
    input: z.object({}),
  },
  canvas_read: {
    description:
      "Returns one artifact: pages, boards with positions and their source files, notes, shapes, board order and the page the user is looking at. Pass page to read a single page.",
    input: z.object({
      artifactId,
      page: page.optional(),
      ids: z.array(canvasIdSchema).max(200).optional(),
      fields: z
        .array(z.enum(["boards", "notes", "shapes", "pages", "order"]))
        .optional(),
    }),
  },
  canvas_create: {
    description:
      "Creates a new artifact with the given title. Pages default to one page named 'Page 1' holding one blank artboard; pass pages to start with your own (the first page gets no artboard).",
    input: z.object({
      title: z.string().max(200),
      pages: z.array(canvasPageSchema).min(1).max(200).optional(),
    }),
  },
  canvas_duplicate: {
    description:
      "Copies an artifact with all its pages, sources and notes into a new one.",
    input: z.object({ artifactId, title: z.string().max(200).optional() }),
  },
  canvas_delete: {
    description: "Deletes an artifact and its folder. This cannot be undone.",
    input: z.object({ artifactId }),
  },
  canvas_rename: {
    description: "Renames an artifact.",
    input: z.object({ artifactId, title: z.string().max(200) }),
  },
  canvas_page: {
    description:
      "Adds, renames, deletes or moves a page. add needs name (id optional); rename needs id and name; delete needs id and removes everything on the page; move needs id and index.",
    input: z.object({
      artifactId,
      action: z.enum(["add", "rename", "delete", "move"]),
      id: canvasIdSchema.optional(),
      name: z.string().max(120).optional(),
      index: z.number().int().min(0).optional(),
    }),
  },
  canvas_board_put: {
    description:
      "Creates or updates an artboard. Without id a new board is created (id derived from the title). Give the source as html text or as sourcePath to an .html or image file; an image's size becomes the board size unless w and h are given. Omitted x/y place the board after the last one on its page. position orders it first, last or at an index.",
    input: z.object({
      artifactId,
      id: canvasIdSchema.optional(),
      title: z.string().max(200).optional(),
      page: page.optional(),
      x: finite.optional(),
      y: finite.optional(),
      w: finite.positive().max(50_000).optional(),
      h: finite.positive().max(50_000).optional(),
      sourceInfo: canvasSourceInfoSchema.optional(),
      html: z
        .string()
        .max(4_000_000)
        .optional()
        .describe("The board's complete HTML document"),
      sourcePath: z
        .string()
        .max(4096)
        .optional()
        .describe(
          "Absolute path of an .html, .png, .jpg, .webp, .gif or .svg file",
        ),
      is_interactive: z.boolean().optional(),
      blank: z.boolean().optional(),
      guides: z.array(canvasGuideSchema).max(8).optional(),
      position: z
        .union([z.enum(["first", "last"]), z.number().int().min(0)])
        .optional(),
    }),
  },
  canvas_note_put: {
    description:
      "Creates or updates a sticky note or a title. Without id a new note is created. kind sticky (default) is a coloured note of width w flowing down to maxH; kind title is a large heading limited by maxW. color names the ink; fill is a hex background for stickies.",
    input: z.object({
      artifactId,
      id: canvasIdSchema.optional(),
      page: page.optional(),
      x: finite.optional(),
      y: finite.optional(),
      text: z.string().max(20_000).optional(),
      kind: z.enum(["sticky", "title"]).optional(),
      w: finite.positive().max(50_000).optional(),
      maxW: finite.positive().max(50_000).optional(),
      maxH: finite.positive().max(50_000).optional(),
      size: noteSizeSchema
        .optional()
        .describe(
          "Font size in px (14 small, 24 medium, 40 large, 72 title) or s, m, l, xl, xxl",
        ),
      color: z.enum(NOTE_INKS).optional(),
      fill: z.string().max(40).optional(),
      bold: z.boolean().optional(),
      italic: z.boolean().optional(),
    }),
  },
  canvas_shape_put: {
    description:
      "Creates or updates a shape: rectangle, rounded, circle, line, arrow, diamond, triangle, star or pen (points relative to x,y).",
    input: z.object({
      artifactId,
      id: canvasIdSchema.optional(),
      page: page.optional(),
      type: z.enum(SHAPE_TYPES).optional(),
      x: finite.optional(),
      y: finite.optional(),
      w: finite.positive().max(50_000).optional(),
      h: finite.positive().max(50_000).optional(),
      stroke: z.string().max(40).optional(),
      fill: z.string().max(40).optional(),
      strokeWidth: finite.min(1).max(24).optional(),
      flip: z.boolean().optional(),
      points: z
        .array(z.tuple([finite, finite]))
        .max(20_000)
        .optional(),
    }),
  },
  canvas_remove: {
    description: "Removes a board (and its source file), a note or a shape.",
    input: z.object({
      artifactId,
      kind: z.enum(["board", "note", "shape"]),
      id: canvasIdSchema,
    }),
  },
  canvas_order: {
    description:
      "Sets the board order, back to front. Boards you leave out keep their relative order after the listed ones.",
    input: z.object({ artifactId, order: z.array(canvasIdSchema).max(2000) }),
  },
  canvas_open: {
    description: "Shows an artifact in the app, optionally on a page.",
    input: z.object({ artifactId, page: page.optional() }),
  },
} as const;
export type CanvasToolName = keyof typeof TOOLS;
export const CANVAS_TOOL_NAMES = Object.keys(TOOLS) as CanvasToolName[];
/** The apps that share this server, and how to tell a tool's. */
export type CanvasScope = { canvas: boolean; visual: boolean; pages: boolean; styles: boolean };
export const VISUAL_TOOL_NAMES: readonly string[] = ["show_widget", "canvas_show"];
function inScope(name: string, scope: CanvasScope | undefined) {
  if (!scope) return true;
  if (VISUAL_TOOL_NAMES.includes(name)) return scope.visual;
  if (name.startsWith("page_")) return scope.pages;
  if (name.startsWith("style_")) return scope.styles;
  return scope.canvas;
}
/** Flat JSON schemas: Claude rejects a top-level anyOf. */
export const CANVAS_TOOL_DEFINITIONS = Object.entries(TOOLS).map(
  ([name, tool]) => ({
    name,
    description: tool.description,
    inputSchema: z.toJSONSchema(
      tool.input.extend({
        detail: z
          .boolean()
          .optional()
          .describe("Include full object/check details; default is compact."),
      }),
      { io: "input" },
    ) as {
      type: "object";
      [key: string]: unknown;
    },
  }),
);

const slug = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9._-]+$/g, "")
    .slice(0, 80) || "item";
const unique = (base: string, taken: Record<string, unknown>) => {
  if (!taken[base]) return base;
  for (let n = 2; ; n++) {
    const candidate = base.replace(/(\.[a-z0-9.]+)?$/i, (ext) => `-${n}${ext}`);
    if (!taken[candidate]) return candidate;
  }
};
const pageOf = (
  config: CanvasConfig,
  requested?: string,
  fallback?: string,
) => {
  const id =
    requested ?? fallback ?? config.launch?.page ?? config.pages[0]!.id;
  if (!config.pages.some((p) => p.id === id))
    throw new Error(`Unknown page "${id}"`);
  return id;
};
/** Where a new board goes when the agent gives no position: after the page's last one. */
const nextSlot = (config: CanvasConfig, page: string) => {
  const boards = config.order
    .map((id) => config.boards[id]!)
    .filter((b) => b.page === page);
  if (!boards.length) return { x: 0, y: 300 };
  return {
    x: Math.max(...boards.map((b) => b.x + b.w)) + 80,
    y: Math.min(...boards.map((b) => b.y)),
  };
};
function view(artifact: CanvasArtifactDetail, page?: string) {
  const { config } = artifact;
  const on = (item: { page: string }) => !page || item.page === page;
  const pick = <T extends { page: string }>(group: Record<string, T>) =>
    Object.fromEntries(Object.entries(group).filter(([, v]) => on(v)));
  return {
    artifactId: artifact.id,
    title: config.title,
    path: artifact.path,
    revision: artifact.revision,
    version: `${artifact.revision}:${artifact.assetRevision}`,
    currentPage:
      artifact.ui.pageId ?? config.launch?.page ?? config.pages[0]!.id,
    pages: config.pages,
    order: config.order.filter((id) => on(config.boards[id]!)),
    boards: Object.fromEntries(
      Object.entries(config.boards)
        .filter(([, b]) => on(b))
        .map(([id, b]) => [id, { ...b, source: artifact.assets[id] ?? null }]),
    ),
    notes: pick(config.notes),
    shapes: pick(config.shapes),
  };
}

const compactResult = (result: any) => {
  for (const key of ["boardId", "noteId", "shapeId"])
    if (result?.[key])
      return {
        [key]: result[key],
        ok: true,
        ...(result.version
          ? { revision: result.revision, version: result.version }
          : {}),
      };
  if (result?.artifactId)
    return {
      artifactId: result.artifactId,
      pages: result.pages,
      revision: result.revision,
      version: result.version,
    };
  return result;
};
/** A private draft store reuses the same validated operations without issuing
 * intermediate writes or pushes. Only the final manifest publishes sources. */
async function applyOperations(
  store: CanvasStore,
  args: {
    artifactId: string;
    operations: {
      tool: (typeof MUTATIONS)[number];
      arguments: Record<string, unknown>;
    }[];
    requestId?: string;
    baseVersion?: string;
  },
  detailed = false,
  preloaded = new Map<string, Buffer>(),
) {
  const files = new Map(preloaded);
  const operationError = (index: number, error: unknown) => {
    const op = args.operations[index]!;
    return new Error(
      `Canvas operation ${index + 1} (${op.tool}${typeof op.arguments.id === "string" ? ` id=${op.arguments.id}` : ""}): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  };
  let bytes = [...files.values()].reduce((n, data) => n + data.length, 0);
  for (const [index, op] of args.operations.entries()) {
    try {
      if (
        op.arguments.artifactId &&
        op.arguments.artifactId !== args.artifactId
      )
        throw new Error("A batch edits one artifact");
      const input = TOOLS[op.tool].input.parse({
        ...op.arguments,
        artifactId: args.artifactId,
      }) as any;
      if (input.sourcePath && !files.has(input.sourcePath)) {
        const data = await store.readSource(input.sourcePath);
        files.set(input.sourcePath, data);
        bytes += data.length;
      }
      if (input.html) bytes += Buffer.byteLength(input.html);
      if (bytes > 40 * 1024 * 1024)
        throw new Error("A batch is limited to 40 MB of sources");
    } catch (error) {
      throw operationError(index, error);
    }
  }
  const hash = createHash("sha256").update(JSON.stringify(args.operations));
  for (const [path, data] of files) hash.update(path).update(data);
  return store.transaction(
    args.artifactId,
    { ...args, hash: hash.digest("hex") },
    async (draft, sources) => {
      const facade = {
        async get() {
          return draft;
        },
        async mutate(
          _id: string,
          change: Parameters<CanvasStore["mutate"]>[1],
        ) {
          await change(draft.config, draft);
          draft.config = normalizeCanvasConfig(draft.config);
          return draft;
        },
        async readSource(path: string) {
          const data = files.get(path);
          if (!data) throw new Error("Source was not prepared for this transaction");
          return data;
        },
        async putAsset(_id: string, id: string, data: Buffer) {
          sources.set(id, data);
          draft.assets[id] = {
            ...canvasAssetType(id)!,
            bytes: data.length,
            path: join(
              store.root,
              args.artifactId,
              "sources",
              createHash("sha256").update(data).digest("hex"),
              id,
            ),
            sha256: createHash("sha256").update(data).digest("hex"),
            updatedAt: Date.now(),
          };
        },
        async deleteAsset(_id: string, id: string) {
          sources.set(id, null);
          delete draft.assets[id];
        },
      } satisfies CanvasMutationStore;
      const results: unknown[] = [];
      for (const [index, op] of args.operations.entries()) {
        try {
          const result = await runCanvasTool(facade, op.tool, {
            ...op.arguments,
            artifactId: args.artifactId,
          });
          results.push(detailed ? result : compactResult(result));
        } catch (error) {
          throw operationError(index, error);
        }
      }
      return results;
    },
  );
}
/** The batch facade exposes only the operations a mutation actually uses. */
type CanvasMutationStore = Pick<CanvasStore, "get" | "mutate" | "deleteAsset"> & {
  readSource(path: string): Promise<Buffer>;
  putAsset(...args: Parameters<CanvasStore["putAsset"]>): Promise<unknown>;
};
function fullStore(store: CanvasStore | CanvasMutationStore): CanvasStore {
  if (!(store instanceof CanvasStore)) throw new Error("This tool is unavailable inside a canvas transaction");
  return store;
}
/** Runs every tool against the store; shared by the MCP server and tests. */
export async function runCanvasTool(
  store: CanvasStore | CanvasMutationStore,
  name: string,
  input: unknown,
  visual?: CanvasVisualService,
  signal = new AbortController().signal,
  /** The chat whose run calls the tool: canvas_open shows the canvas in its panel. */
  conversationId?: string,
  /** Pages shown in the chat (canvas_show): the desktop measures and stills them. */
  show?: CanvasShow,
  /** Artefatti v3: the calling chat's project folder, what a canvas it creates belongs to. */
  project?: string,
): Promise<unknown> {
  const tool = TOOLS[name as CanvasToolName];
  if (!tool) throw new Error(`Unknown tool ${name}`);
  const args = tool.input.parse(input ?? {}) as any;
  if (name === "show_widget") {
    if (!show) throw new Error("Widgets are unavailable in this core");
    return show.widget(args, signal, conversationId);
  }
  if (name === "canvas_add_widgets") {
    if (!show) throw new Error("Widgets are unavailable in this core");
    return show.toCanvas(
      conversationId,
      args.widgets?.map((sha256: string) => ({ sha256 })),
      (tool, input) =>
        runCanvasTool(store, tool, input, visual, signal, conversationId, undefined, project),
      project,
    );
  }
  if (name === "canvas_show") {
    if (!show) throw new Error("Visuals are unavailable in this core");
    return show.show(
      args,
      (tool, input) =>
        runCanvasTool(store, tool, input, visual, signal, conversationId, undefined, project),
      conversationId,
      signal,
      project,
    );
  }
  if (name === "canvas_check") return canvasCheck(fullStore(store), args, visual, signal);
  if (name === "canvas_publish") return canvasPublish(fullStore(store), args, signal);
  if (name === "canvas_context") return canvasContext(fullStore(store), args);
  if (name === "canvas_variant") return canvasVariant(fullStore(store), args);
  if (name === "canvas_pack") {
    if (!(await store.get(args.artifactId)))
      throw new Error("Canvas not found");
    if (canvasAssetType(args.id)?.kind !== "html")
      throw new Error("canvas_pack id must end in .html or .htm");
    const { html, ...report } = await packCanvas(
      args.sourcePath,
      args.rootDirectory,
      signal,
    );
    if (!report.ok || args.dryRun) return { ...report, published: false };
    const virtualPath = `packed-${report.sha256}.html`;
    const {
      artifactId,
      baseVersion,
      requestId,
      dryRun,
      rootDirectory,
      sourcePath,
      ...board
    } = args;
    const committed = await applyOperations(
      fullStore(store),
      {
        artifactId,
        baseVersion,
        requestId,
        operations: [
          {
            tool: "canvas_board_put",
            arguments: {
              ...board,
              sourcePath: virtualPath,
              sourceInfo: {
                entry: report.entry,
                root: report.root,
                sha256: report.sha256,
                manifest: report.manifest,
              },
            },
          },
        ],
      },
      false,
      new Map([[virtualPath, Buffer.from(html)]]),
    );
    return { ...committed, ...report, published: true };
  }
  if (name === "canvas_layout") {
    if (!visual)
      throw new Error(
        "RENDERER_UNAVAILABLE: layout needs Cadrega desktop measurements",
      );
    const artifact = await store.get(args.artifactId);
    if (!artifact) throw new Error("Canvas not found");
    const measured = await visual(
      artifact,
      {
        artifactId: args.artifactId,
        page: args.page,
        theme: "dark",
        settleMs: 0,
        screenshot: false,
      },
      signal,
    );
    const positions = planCanvasLayout(measured.elements, args);
    if (args.dryRun || !positions.length)
      return { version: measured.version, positions, applied: false };
    const committed = await applyOperations(fullStore(store), {
      artifactId: args.artifactId,
      baseVersion: measured.version,
      operations: positions.map((p) => ({
        tool: p.kind === "board" ? "canvas_board_put" : "canvas_note_put",
        arguments: { id: p.id, x: p.x, y: p.y },
      })),
    });
    return { ...committed, positions, applied: true };
  }
  if (["canvas_inspect", "canvas_render", "canvas_test"].includes(name)) {
    if (!visual)
      throw new Error(
        "RENDERER_UNAVAILABLE: open Cadrega desktop to inspect or render canvases",
      );
    const artifact = await store.get(args.artifactId);
    if (!artifact) throw new Error("Canvas not found");
    if (args.boardId && !artifact.config.boards[args.boardId])
      throw new Error("Board not found");
    const result = await visual(
      artifact,
      {
        ...args,
        screenshot:
          name === "canvas_test" ? args.screenshot : name === "canvas_render",
      },
      signal,
    );
    const current = await store.get(args.artifactId);
    result.stale = args.boardId
      ? staleCanvasBoards(artifact, current, [args.boardId]).length > 0 ||
        (!args.viewport &&
          (current?.config.boards[args.boardId]?.w !==
            artifact.config.boards[args.boardId]?.w ||
            current?.config.boards[args.boardId]?.h !==
              artifact.config.boards[args.boardId]?.h))
      : !current || fullStore(store).version(current) !== result.version;
    return result;
  }
  if (store instanceof CanvasStore && name === "canvas_apply")
    return applyOperations(store, args);
  // Single legacy mutations now share the atomic publication path too.
  if (store instanceof CanvasStore && MUTATIONS.includes(name as any)) {
    const committed = await applyOperations(
      fullStore(store),
      {
        artifactId: args.artifactId,
        operations: [
          { tool: name as (typeof MUTATIONS)[number], arguments: args },
        ],
      },
      true,
    );
    const result: any = committed.results[0];
    return {
      ...result,
      revision: committed.revision,
      version: committed.version,
    };
  }
  switch (name as CanvasToolName) {
    case "canvas_list":
      // An agent's list: no covers (the gallery's, a few stats each and no use to it).
      return {
        artifacts: (await fullStore(store).list({ cover: false })).map(
          ({ cover: _cover, ...summary }) => summary,
        ),
      };
    case "canvas_read": {
      const artifact = await store.get(args.artifactId);
      if (!artifact) throw new Error("Canvas not found");
      if (args.page) pageOf(artifact.config, args.page);
      const result = view(artifact, args.page);
      if (args.ids) {
        for (const group of ["boards", "notes", "shapes"] as const)
          result[group] = Object.fromEntries(
            Object.entries(result[group]).filter(([id]) =>
              args.ids.includes(id),
            ),
          ) as any;
        result.order = result.order.filter((id) => args.ids.includes(id));
      }
      if (args.fields)
        for (const group of [
          "boards",
          "notes",
          "shapes",
          "pages",
          "order",
        ] as const)
          if (!args.fields.includes(group)) delete (result as any)[group];
      return result;
    }
    case "canvas_create": {
      // Artefatti v3: it belongs to the calling chat and its project.
      const owner = {
        ...(project ? { project } : {}),
        ...(conversationId ? { conversationId } : {}),
      };
      const artifact = await fullStore(store).create(
        args.pages
          ? {
              title: args.title,
              config: {
                v: 3,
                title: args.title,
                pages: args.pages,
                launch: { view: "canvas", page: args.pages[0].id },
              },
              ...owner,
            }
          : { title: args.title, ...owner },
        "agent",
      );
      return view(artifact);
    }
    case "canvas_duplicate":
      return view(await fullStore(store).duplicate(args.artifactId, args.title, "agent"));
    case "canvas_delete":
      await fullStore(store).delete(args.artifactId, "agent");
      return { deleted: args.artifactId };
    case "canvas_rename":
      return view(
        await store.mutate(args.artifactId, (config) => {
          config.title = args.title;
        }),
      );
    case "canvas_page": {
      const orphaned: string[] = [];
      const artifact = await store.mutate(
        args.artifactId,
        (config, artifact) => {
          if (args.action === "add") {
            if (!args.name) throw new Error("add needs a name");
            const id = unique(
              args.id ?? slug(args.name.toLowerCase()),
              Object.fromEntries(config.pages.map((p) => [p.id, true])),
            );
            config.pages.splice(args.index ?? config.pages.length, 0, {
              id,
              name: args.name,
            });
            artifact.ui.pageId = id;
            return;
          }
          const index = config.pages.findIndex((p) => p.id === args.id);
          if (index < 0) throw new Error(`Unknown page "${args.id}"`);
          if (args.action === "rename") {
            if (!args.name) throw new Error("rename needs a name");
            config.pages[index]!.name = args.name;
          } else if (args.action === "move") {
            if (args.index === undefined)
              throw new Error("move needs an index");
            const [moved] = config.pages.splice(index, 1);
            config.pages.splice(
              Math.min(args.index, config.pages.length),
              0,
              moved!,
            );
          } else {
            if (config.pages.length < 2)
              throw new Error("An artifact keeps at least one page");
            config.pages.splice(index, 1);
            for (const group of ["boards", "notes", "shapes"] as const)
              for (const [id, item] of Object.entries(config[group]))
                if (item.page === args.id) {
                  delete config[group][id];
                  if (group === "boards" && canvasAssetType(id))
                    orphaned.push(id);
                }
            config.order = config.order.filter((id) => config.boards[id]);
            if (config.launch && config.launch.page === args.id)
              config.launch.page = config.pages[0]!.id;
            if (artifact.ui.pageId === args.id)
              artifact.ui.pageId = config.pages[0]!.id;
            delete artifact.ui.views[args.id!];
          }
        },
      );
      for (const id of orphaned)
        await store.deleteAsset(args.artifactId, id, "agent");
      return view(artifact);
    }
    case "canvas_board_put": {
      let source: { kind: "html" | "image"; data: Buffer } | undefined;
      if (args.html !== undefined && args.sourcePath)
        throw new Error("Give html or sourcePath, not both");
      if (args.html !== undefined)
        source = { kind: "html", data: Buffer.from(args.html, "utf8") };
      if (args.sourcePath) {
        const type = canvasAssetType(args.sourcePath);
        if (!type)
          throw new Error(
            "sourcePath must be an .html, .png, .jpg, .webp, .gif or .svg file",
          );
        source = {
          kind: type.kind,
          data: await store.readSource(args.sourcePath),
        };
      }
      let boardId = "";
      const result = await store.mutate(args.artifactId, (config) => {
        const existing = args.id && config.boards[args.id];
        if (
          args.id &&
          !existing &&
          !args.title &&
          source === undefined &&
          (args.x === undefined || args.y === undefined)
        )
          throw new Error(`Unknown board "${args.id}"`);
        if (!existing) {
          const base = args.id ?? slug(args.title ?? "Artboard");
          const wanted =
            source?.kind === "image"
              ? canvasAssetType(base)
                ? base
                : `${base}${args.sourcePath?.match(/\.[a-z0-9]+$/i)?.[0]?.toLowerCase() ?? ".png"}`
              : canvasAssetType(base)?.kind === "html"
                ? base
                : `${base.replace(/\.[a-z0-9]+$/i, "")}.dc.html`;
          boardId = unique(wanted, config.boards);
          const pageId = pageOf(config, args.page);
          const slot = nextSlot(config, pageId);
          const size = source?.kind === "image" ? imageSize(source.data) : null;
          config.boards[boardId] = {
            title: args.title ?? boardId.replace(/\.(dc\.)?[a-z0-9]+$/i, ""),
            page: pageId,
            x: args.x ?? slot.x,
            y: args.y ?? slot.y,
            w: args.w ?? size?.w ?? 800,
            h: args.h ?? size?.h ?? 600,
            ...(source ? {} : { blank: args.blank ?? true }),
            ...(args.is_interactive !== undefined
              ? { is_interactive: args.is_interactive }
              : source?.kind === "html"
                ? { is_interactive: true }
                : {}),
            ...(args.guides ? { guides: args.guides } : {}),
          };
          config.order.push(boardId);
        } else {
          boardId = args.id!;
          const board = config.boards[boardId]!;
          if (source && canvasAssetType(boardId)?.kind !== source.kind)
            throw new Error(
              `Board "${boardId}" takes ${canvasAssetType(boardId)?.kind ?? "no"} sources; create a new board for a different kind`,
            );
          for (const key of [
            "title",
            "x",
            "y",
            "w",
            "h",
            "is_interactive",
            "blank",
            "guides",
          ] as const)
            if (args[key] !== undefined) (board as any)[key] = args[key];
          if (args.page) board.page = pageOf(config, args.page);
          if (source) delete board.blank;
        }
        if (args.sourceInfo)
          config.boards[boardId]!.sourceInfo = args.sourceInfo;
        else if (source) delete config.boards[boardId]!.sourceInfo;
        if (args.position !== undefined) {
          config.order = config.order.filter((id) => id !== boardId);
          const index =
            args.position === "first"
              ? 0
              : args.position === "last"
                ? config.order.length
                : Math.min(args.position, config.order.length);
          config.order.splice(index, 0, boardId);
        }
      });
      if (source)
        await store.putAsset(args.artifactId, boardId, source.data, "agent");
      const artifact = source ? await store.get(args.artifactId) : result;
      return {
        boardId,
        board: {
          ...artifact!.config.boards[boardId],
          source: artifact!.assets[boardId] ?? null,
        },
        order: artifact!.config.order,
      };
    }
    case "canvas_note_put": {
      let noteId = "";
      const artifact = await store.mutate(args.artifactId, (config) => {
        const existing = args.id && config.notes[args.id];
        if (!existing) {
          if (
            args.text === undefined ||
            args.x === undefined ||
            args.y === undefined
          )
            throw new Error("A new note needs text, x and y");
          noteId = unique(
            args.id ??
              slug(
                (args.kind === "title" ? "t-" : "note-") +
                  args.text.slice(0, 24).toLowerCase(),
              ),
            config.notes,
          );
          config.notes[noteId] = {
            page: pageOf(config, args.page),
            x: args.x,
            y: args.y,
            text: args.text,
          };
        } else noteId = args.id!;
        const note = config.notes[noteId]!;
        if (args.page) note.page = pageOf(config, args.page);
        for (const key of [
          "x",
          "y",
          "text",
          "w",
          "maxW",
          "maxH",
          "size",
          "color",
          "fill",
          "bold",
          "italic",
        ] as const)
          if (args[key] !== undefined) (note as any)[key] = args[key];
        if (args.kind === "title") {
          note.kind = "title1";
          note.maxW ??= 1800;
          note.size ??= 72;
          note.bold ??= true;
          delete note.w;
        } else if (args.kind === "sticky") {
          delete note.kind;
          delete note.maxW;
          note.w ??= 240;
          note.size ??= 14;
        } else if (!existing) {
          note.w ??= 240;
          note.size ??= 14;
        }
      });
      return { noteId, note: artifact.config.notes[noteId] };
    }
    case "canvas_shape_put": {
      let shapeId = "";
      const artifact = await store.mutate(args.artifactId, (config) => {
        const existing = args.id && config.shapes[args.id];
        if (!existing) {
          if (!args.type || args.x === undefined || args.y === undefined)
            throw new Error("A new shape needs type, x and y");
          shapeId = unique(
            args.id ?? slug(`shape-${args.type}`),
            config.shapes,
          );
          config.shapes[shapeId] = {
            type: args.type,
            page: pageOf(config, args.page),
            x: args.x,
            y: args.y,
            w: args.w ?? 180,
            h: args.h ?? 130,
            stroke: "#eeede8",
            fill: "none",
            strokeWidth: 3,
          };
        } else shapeId = args.id!;
        const shape = config.shapes[shapeId]!;
        if (args.page) shape.page = pageOf(config, args.page);
        for (const key of [
          "type",
          "x",
          "y",
          "w",
          "h",
          "stroke",
          "fill",
          "strokeWidth",
          "flip",
          "points",
        ] as const)
          if (args[key] !== undefined) (shape as any)[key] = args[key];
      });
      return { shapeId, shape: artifact.config.shapes[shapeId] };
    }
    case "canvas_remove": {
      const group =
        args.kind === "board"
          ? "boards"
          : args.kind === "note"
            ? "notes"
            : "shapes";
      await store.mutate(args.artifactId, (config) => {
        if (!config[group][args.id])
          throw new Error(`Unknown ${args.kind} "${args.id}"`);
        delete config[group][args.id];
        config.order = config.order.filter((id) => id !== args.id);
      });
      if (args.kind === "board" && canvasAssetType(args.id))
        await store.deleteAsset(args.artifactId, args.id, "agent");
      return { removed: args.id };
    }
    case "canvas_order": {
      const artifact = await store.mutate(args.artifactId, (config) => {
        for (const id of args.order)
          if (!config.boards[id]) throw new Error(`Unknown board "${id}"`);
        const listed = new Set(args.order);
        config.order = [
          ...args.order,
          ...config.order.filter((id) => !listed.has(id)),
        ];
      });
      return { order: artifact.config.order };
    }
    case "canvas_open": {
      const artifact = await store.get(args.artifactId);
      if (!artifact) throw new Error("Canvas not found");
      if (args.page) pageOf(artifact.config, args.page);
      fullStore(store).requestOpen(args.artifactId, args.page, conversationId);
      return { opened: args.artifactId, page: args.page ?? artifact.ui.pageId };
    }
  }
}

/**
 * One loopback MCP authority for the core's lifetime. Each run gets its own
 * bearer token, revoked at the turn boundary, so a token that leaked from a
 * provider process stops working when its turn ends.
 */
// Resolve only file arguments, never arbitrary context/HTML strings. A run owns
// its cwd; process.chdir would cross-wire concurrent chats in the same core.
function resolveCanvasPaths(name: string, input: any, cwd?: string): any {
  if (!cwd || !input || typeof input !== "object" || Array.isArray(input))
    return input;
  const args = { ...input };
  const paths = (value: any) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return value;
    const result = { ...value };
    for (const field of ["sourcePath", "rootDirectory"])
      if (typeof result[field] === "string")
        result[field] = resolve(cwd, result[field]);
    return result;
  };
  if (["canvas_board_put", "canvas_pack", "canvas_show", "show_widget"].includes(name))
    return paths(args);
  if (name === "canvas_publish" && Array.isArray(args.boards))
    args.boards = args.boards.map(paths);
  if (name === "canvas_apply" && Array.isArray(args.operations))
    args.operations = args.operations.map((op: any) =>
      op && typeof op === "object"
        ? { ...op, arguments: resolveCanvasPaths(op.tool, op.arguments, cwd) }
        : op,
    );
  return args;
}

export async function serveCanvasMcp(
  store: CanvasStore,
  visual?: CanvasVisualService,
  show?: CanvasShow,
  /** Spazio's pages: their page_* tools ride on this server, so every provider has them. */
  spazio?: SpazioStore,
  /** The styles: their style_* tools ride here too. */
  styles?: StyleStore,
) {
  const tokens = new Set<string>();
  const lifetimes = new Map<
    string,
    {
      controller: AbortController;
      signal: AbortSignal;
      cwd?: string;
      conversationId?: string;
      project?: string;
      scope?: CanvasScope;
    }
  >();
  const connections = new Set<ServerResponse>();
  const transports = new Set<StreamableHTTPServerTransport>();
  let closed = false;
  const authorized = (header: string | undefined) => {
    const supplied = Buffer.from(header ?? "");
    for (const token of tokens) {
      const expected = Buffer.from(`Bearer ${token}`);
      if (
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected)
      )
        return true;
    }
    return false;
  };
  const server = createServer(async (req, res) => {
    const address = server.address();
    const host =
      typeof address === "object" && address ? `127.0.0.1:${address.port}` : "";
    if (
      closed ||
      req.headers.host !== host ||
      req.headers.origin ||
      !authorized(req.headers.authorization)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== "POST" || req.url !== "/mcp") {
      res.writeHead(405).end();
      return;
    }
    if (connections.size >= 32) {
      res.writeHead(429).end();
      return;
    }
    connections.add(res);
    const mcp = new Server(
      { name: "cadrega_canvas", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    transports.add(transport);
    let disposed = false;
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      connections.delete(res);
      transports.delete(transport);
      void mcp.close().catch(() => {});
    };
    res.once("close", dispose);
    const scope = lifetimes.get((req.headers.authorization ?? "").slice(7))?.scope;
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        ...CANVAS_TOOL_DEFINITIONS,
        ...(spazio ? SPAZIO_TOOL_DEFINITIONS : []),
        ...(styles ? STYLE_TOOL_DEFINITIONS : []),
      ].filter((tool) => inScope(tool.name, scope)),
    }));
    mcp.setRequestHandler(
      CallToolRequestSchema,
      async (request, extra): Promise<CallToolResult> => {
        try {
          const lifetime = lifetimes.get(
            (req.headers.authorization ?? "").slice(7),
          );
          if (!lifetime) throw Error("Canvas run ended");
          if (!inScope(request.params.name, lifetime.scope)) throw Error("This app is turned off.");
          if (styles && isStyleTool(request.params.name)) {
            const answer = await runStyleTool(styles, request.params.name, request.params.arguments, {
              ...(lifetime.conversationId ? { conversationId: lifetime.conversationId } : {}),
            });
            return { content: [{ type: "text", text: JSON.stringify(answer) }] };
          }
          if (spazio && isSpazioTool(request.params.name)) {
            const answer = await runSpazioTool(spazio, request.params.name, request.params.arguments, {
              ...(lifetime.conversationId ? { conversationId: lifetime.conversationId } : {}),
              ...(lifetime.cwd ? { cwd: lifetime.cwd } : {}),
            });
            return { content: [{ type: "text", text: JSON.stringify(answer) }] };
          }
          let result = await runCanvasTool(
            store,
            request.params.name,
            resolveCanvasPaths(
              request.params.name,
              request.params.arguments,
              lifetime.cwd,
            ),
            visual,
            AbortSignal.any([extra.signal, lifetime.signal]),
            lifetime.conversationId,
            show,
            lifetime.project,
          );
          const shown = (result as { visual?: VisualRef } | undefined)?.visual;
          if (shown && show) show.remember(request.params.arguments, shown);
          if (
            request.params.name === "canvas_check" &&
            !request.params.arguments?.detail
          )
            result = compactCanvasCheck(
              result as Awaited<ReturnType<typeof canvasCheck>>,
            );
          if (
            request.params.name === "canvas_publish" &&
            !request.params.arguments?.detail
          )
            result = compactCanvasPublication(
              result as Awaited<ReturnType<typeof canvasPublish>>,
            );
          if (
            result &&
            typeof result === "object" &&
            "image" in result &&
            typeof result.image === "string"
          ) {
            const { image, ...report } = result;
            return {
              content: [
                { type: "text", text: JSON.stringify(report) },
                { type: "image", data: image, mimeType: "image/png" },
              ],
            };
          }
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  MUTATIONS.includes(request.params.name as any) &&
                    !request.params.arguments?.detail
                    ? compactResult(result)
                    : result,
                ),
              },
            ],
          };
        } catch (error) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: error instanceof Error ? error.message : String(error),
              },
            ],
          };
        }
      },
    );
    try {
      req.setEncoding("utf8");
      let body = "", bytes = 0;
      for await (const chunk of req) {
        body += chunk;
        bytes += Buffer.byteLength(chunk);
        if (bytes > 6_000_000) {
          res.writeHead(413).end();
          return;
        }
      }
      await mcp.connect(transport);
      await transport.handleRequest(req, res, JSON.parse(body));
    } catch {
      if (!res.headersSent) res.writeHead(400);
      res.end();
    } finally {
      if (res.writableEnded) dispose();
    }
  });
  server.requestTimeout = 60000;
  server.headersTimeout = 5000;
  server.keepAliveTimeout = 1000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Canvas server did not bind");
  const url = `http://127.0.0.1:${address.port}/mcp`;
  return {
    url,
    /** A token for one run of a chat. Revoke it when the turn ends. */
    /** `scope`: the apps on this server the session may reach; absent, all of them. */
    /** `project`: the chat's project folder (Artefatti v3), what the canvases it makes belong to; none for a chat without one. */
    issue(signal?: AbortSignal, cwd?: string, conversationId?: string, scope?: CanvasScope, project?: string) {
      const controller = new AbortController();
      const token = randomBytes(32).toString("hex");
      tokens.add(token);
      lifetimes.set(token, {
        controller,
        cwd: cwd ? resolve(cwd) : undefined,
        conversationId,
        ...(project ? { project } : {}),
        ...(scope ? { scope } : {}),
        signal: signal
          ? AbortSignal.any([signal, controller.signal])
          : controller.signal,
      });
      return {
        access: { url, token },
        revoke() {
          tokens.delete(token);
          controller.abort();
          lifetimes.delete(token);
        },
      };
    },
    diagnostics: () => ({ tokens: tokens.size, requests: connections.size }),
    async close() {
      closed = true;
      tokens.clear();
      for (const lifetime of lifetimes.values()) lifetime.controller.abort();
      lifetimes.clear();
      const done = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      for (const res of connections) res.destroy();
      server.closeAllConnections();
      await Promise.allSettled([...transports].map((t) => t.close()));
      await done;
    },
  };
}
