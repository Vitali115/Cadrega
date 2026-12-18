import { randomBytes } from "node:crypto";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  readFile,
  rename,
  writeFile,
} from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import {
  CANVAS_ID,
  canvasIdSchema,
  VISUAL_MAX_HEIGHT,
  VISUAL_MIN_HEIGHT,
  VISUAL_CDN,
  VISUAL_PALETTES,
  VISUAL_POLICY,
  VISUAL_MAX_WIDTH,
  VISUAL_MIN_WIDTH,
  VISUAL_WIDTH,
  visualCallArguments,
  visualPalettes,
  visualStyleSheet,
  visualThemeKey,
  type CanvasArtifactDetail,
  type VisualRef,
} from "@cadrega/contracts";
import { canvasEntry, canvasFiles, ensureCanvasDirectory } from "./canvas-files";
import type { CanvasStore } from "./canvas";
import { packCanvas } from "./canvas-pack";

/**
 * Pages shown in the chat. show_widget puts a page in the chat alone, as Claude's
 * own visuals do; canvas_show puts it there as a board of the chat's canvas, to
 * iterate on with the canvas tools. Either way, where the desktop runs, it lays
 * the page out at its width before the tool returns, measures how tall it is and
 * takes one still per theme, with the timeline's engine and fonts. The timeline
 * then reserves that height before anything loads, scrolls over the still, and
 * makes the page live only where the reader stops (see
 * apps/renderer/src/visual/visualGate.ts). Without the desktop the page is shown
 * live and tells its own height.
 */
/** How agents style a page by default: with the person's theme, never a palette of their own. */
const THEME_RULE =
  "Style it with the person's theme, which Cadrega puts in every page and keeps in step with their palette and their light or dark mode (the MCP Apps style variables): --color-text-primary, --color-text-secondary, --color-text-tertiary; --color-background-primary and --color-background-secondary for cards and inputs; --color-border-tertiary for lines; --color-text-info and --color-ring-primary for the accent; --color-text-danger, --color-text-success, --color-text-warning; --color-chart-1 to --color-chart-8 for series, in that order; --font-sans, --font-mono, --font-text-sm-size, --font-text-md-size, --font-heading-md-size; --border-radius-md. In a script read one resolved with getComputedStyle(document.documentElement).getPropertyValue('--color-chart-1'). Use colours, fonts or a look of your own only when the person asks for a particular style.";
export const canvasShowSchema = z.object({
  html: z
    .string()
    .max(4_000_000)
    .optional()
    .describe("A complete HTML document; libraries may come from the CDNs"),
  sourcePath: z
    .string()
    .max(4096)
    .optional()
    .describe(
      "An .html file; its relative CSS, images, fonts and modules are packed with it",
    ),
  artifactId: z
    .string()
    .uuid()
    .optional()
    .describe("With boardId: show an HTML board that already exists"),
  boardId: canvasIdSchema.optional(),
  id: canvasIdSchema
    .optional()
    .describe(
      "A stable .dc.html id: showing it again replaces that page in the chat's canvas",
    ),
  title: z.string().max(200).optional(),
});
export type CanvasShowInput = z.infer<typeof canvasShowSchema>;

export const CANVAS_SHOW_DESCRIPTION = `Show a page in the chat as a board of the chat's canvas, right above your final answer, when the person will iterate on it as a design (for a one-off chart, table or small UI use show_widget). Give a complete HTML document as html (or sourcePath to a local .html, packed with its relative assets), or artifactId+boardId for an existing HTML board. The page is laid out as wide as the chat's text (the result says how wide) and exactly as tall as its content, measured before the tool returns where Cadrega desktop runs, then shown as a still that becomes live and interactive when the reader stops on it. Rules: the only network is ${VISUAL_CDN.map((o) => o.slice(8)).join(", ")} (libraries such as Chart.js, D3 or React from there), in the chat and in the canvas alike; inline everything else; never size with vh/svh/dvh or position:fixed, the frame grows with the page; keep it under ${VISUAL_MAX_HEIGHT} px; no scrolling regions or animations that run forever. ${THEME_RULE} The page is also a board of the chat's canvas: iterate there with the canvas tools, then call canvas_show again with the same id. Returns the measured size and the board.`;

export const showWidgetSchema = z.object({
  title: z.string().max(200).describe("A short name for the widget"),
  html: z
    .string()
    .max(4_000_000)
    .optional()
    .describe(
      "A complete HTML document, or a fragment (markup, SVG) that becomes its body",
    ),
  sourcePath: z
    .string()
    .max(4096)
    .optional()
    .describe(
      "An .html entry whose scripts may be .ts, .tsx or .jsx modules: they are compiled, and local imports and packages bundled",
    ),
  rootDirectory: z
    .string()
    .max(4096)
    .optional()
    .describe("Where sourcePath's dependencies may come from; default its folder"),
});
export type ShowWidgetInput = z.infer<typeof showWidgetSchema>;

export const SHOW_WIDGET_DESCRIPTION = `Show a widget in the chat, right above your final answer: a chart, table, diagram, timeline, calculator, small interactive UI or MVP that says or does more than prose. Give html (a complete document, or a fragment such as markup or SVG), or sourcePath to a local .html entry; its .ts/.tsx/.jsx modules are compiled and its local imports and packages (React too) bundled into one page. The page is laid out as wide as the chat's text, about ${VISUAL_WIDTH} px on a wide window (the result says how wide), and the frame follows its height as it changes (measured before the tool returns where Cadrega desktop runs). It is live and interactive where the reader stops. Rules: the only network is ${VISUAL_CDN.map((o) => o.slice(8)).join(", ")} (libraries such as Chart.js, D3, three.js or React from there); inline everything else and fetch no other data; no localStorage, cookies or popups; never size with vh/svh/dvh or position:fixed; keep it under ${VISUAL_MAX_HEIGHT} px. ${THEME_RULE} It sits directly on the chat with no frame around it: leave the page background transparent and put no outer card, border or shadow around the whole visual (cards inside are fine when they are part of the visual). It is drawn while you write it and its scripts run when they arrive, so put scripts last and give everything a script fills (a chart, a generated table or list) its final height in CSS: then nothing jumps when they run. Put the explanation in your reply, not in the widget. For something the person will iterate on as a design, use the canvas tools or canvas_show instead.`;

/**
 * The one script Cadrega adds to a page shown in the chat, at the top of its
 * head. It tells the timeline's gate three things, and nothing reaches a
 * component or the chat's events:
 * - busy: a long task. A page that blocks its thread stalls the timeline while
 *   the timeline scrolls (measured: frames of 33–42 ms when the page holds its
 *   thread for 300 ms), so the gate shows the stills while the hand moves.
 * - size: the page's height, whenever it changes, once its thread is idle (600
 *   ms at most). Resizing a frame whose page is busy makes the timeline wait
 *   for that page's next frame (measured: 300–600 ms as a React page from a CDN
 *   rendered at the end of its stream); told when idle, the page draws at the
 *   new size at once. While the content is taller than the frame the document's
 *   scroll height says it; otherwise the body's bottom does, so it shrinks too.
 * - interact: the person used the page (pointer, key, input), once: the gate
 *   keeps it live so its state survives scrolling away.
 * - hover: the pointer came onto the page or left it. The pointer over a frame
 *   gives the chat no :hover, so the block shows its corner button by this.
 * - hello: its first frame is drawn, even if the page is empty so far (one
 *   drawn by a script at the end of its stream), with its height told just
 *   before: the gate sizes the frame while it is still transparent, shows it,
 *   and keeps it when the call ends.
 *
 * It also gives the page both colour schemes, ahead of the page's own styles,
 * which may say otherwise. The block has no card of its own: the page sits on
 * the chat, and a frame is transparent only while its scheme matches the
 * chat's, otherwise Chromium paints it an opaque canvas.
 */
/**
 * The script the chat puts first in a page it shows (`bridge=1`): its height as it changes, its
 * long tasks, the person's first press, the pointer over it, the person's theme; and, since
 * 2026-11-17, a beat every second and a WebGL context lost or given back, so the timeline gives
 * up a page that stopped answering instead of showing a dead rectangle (visualGate.ts).
 */
export const VISUAL_BOOTSTRAP =
  "<style>:root{color-scheme:light dark}</style><script data-cadrega>(()=>{try{const s=(m)=>parent.postMessage(Object.assign({cadregaVisual:1},m),'*');try{new PerformanceObserver((l)=>{for(const e of l.getEntries())s({type:'busy',ms:Math.round(e.duration)})}).observe({type:'longtask'})}catch{}let h=0,q=0;const m=()=>{q=0;const d=document.documentElement,b=document.body;let n=d.scrollHeight;if(b&&n<=innerHeight+1){const r=b.getBoundingClientRect(),c=getComputedStyle(b);n=r.bottom+scrollY+parseFloat(c.marginBottom||'0')}n=Math.ceil(n);if(n!==h){h=n;s({type:'size',height:n})}};const o=new ResizeObserver(()=>{if(!q)q=(self.requestIdleCallback||requestAnimationFrame)(m,{timeout:600})});o.observe(document.documentElement);addEventListener('DOMContentLoaded',()=>{if(document.body)o.observe(document.body)});requestAnimationFrame(()=>requestAnimationFrame(()=>{m();s({type:'hello'})}));let i=0;for(const t of['pointerdown','keydown','input'])addEventListener(t,()=>{if(!i){i=1;s({type:'interact'})}},{capture:true,passive:true});let v=0;addEventListener('pointerover',()=>{if(!v){v=1;s({type:'hover',on:1})}},{passive:true});document.documentElement.addEventListener('pointerleave',()=>{v=0;s({type:'hover',on:0})});setInterval(()=>s({type:'beat'}),1000);addEventListener('webglcontextlost',()=>s({type:'lost'}),true);addEventListener('webglcontextrestored',()=>s({type:'restored'}),true);addEventListener('message',(e)=>{const t=e.data&&e.data.cadregaTheme;if(e.source!==parent||typeof t!=='string')return;let y=document.getElementById('cadrega-theme');if(!y){y=document.createElement('style');y.id='cadrega-theme';document.head.prepend(y)}if(y.textContent!==t)y.textContent=t})}catch{}})()</script>";
/**
 * The person's theme, as every page gets it (visualStyleSheet): set from
 * Settings › Appearance when the core starts and each time it is saved. A page
 * shown in the chat gets a newer one from the timeline while it runs.
 */
let theme = visualStyleSheet();
let themeKey = visualThemeKey(theme);
let surfaces = { dark: VISUAL_PALETTES.dark.surface, light: VISUAL_PALETTES.light.surface };
export function setVisualAppearance(appearance: object | null | undefined) {
  theme = visualStyleSheet(appearance);
  themeKey = visualThemeKey(theme);
  const { dark, light } = visualPalettes(appearance);
  surfaces = { dark: dark.surface, light: light.surface };
}
/** The theme now: its style sheet, its key, and the surfaces stills sit on. */
export function visualTheme() {
  return { sheet: theme, key: themeKey, surfaces };
}
/** The theme as a page's first style, before its own: a page may override it. */
export const visualThemeTag = () => `<style id="cadrega-theme">${theme}</style>`;
/** What the chat puts first in a page's head: the bootstrap, then the theme. */
export const visualHead = () => VISUAL_BOOTSTRAP + visualThemeTag();
/** The page with `head` first in its head, wherever its markup allows. */
export function withVisualBootstrap(html: string, head = visualHead()) {
  // Up to the first script: inside one, a "<head>" is only a string, and what goes in there would cut it.
  const start = html.slice(0, 4096);
  const script = start.search(/<script\b/i);
  const scope = script < 0 ? start : start.slice(0, script);
  const at = [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype[^>]*>/i].map((pattern) => pattern.exec(scope)).find(Boolean);
  const index = at ? at.index + at[0].length : 0;
  return html.slice(0, index) + head + html.slice(index);
}

/** What the desktop renders for a still: one page at a width, as tall as it is. */
export interface CanvasPosterJob {
  url: string;
  width: number;
  minHeight: number;
  maxHeight: number;
  /** The chat's background per mode, where a page's transparent parts sit. */
  surfaces?: { dark: string; light: string };
}
export interface CanvasPosterResult {
  height: number;
  dark: Buffer;
  light: Buffer;
  /** What the page reported as it loaded: exceptions and console errors. */
  errors?: string[];
}
export type CanvasPosterRender = (
  job: CanvasPosterJob,
  signal: AbortSignal,
) => Promise<CanvasPosterResult>;

/** Stills are named by source, width and height: the same page shown twice is measured once. */
/** <sha256's head>[-<theme key>].<width>x<height>.<mode>.jpg: a still is made
 * once per source, width and theme. Stills from before themes have no key. */
const POSTER = /^([a-f0-9]{20})(?:-([a-f0-9]{8}))?\.(\d{1,4})x(\d{1,5})\.(dark|light)\.jpg$/;
const SHA256 = /^[a-f0-9]{64}$/;
/** How many widgets of a chat are remembered for toCanvas. */
const SHOWN_PER_CHAT = 200;
interface ShownWidget {
  sha256: string;
  title?: string;
  width?: number;
  height?: number;
}
const posterFolder = (a: CanvasArtifactDetail) => join(a.path, "posters");

type Put = (
  tool: "canvas_board_put" | "canvas_pack",
  args: Record<string, unknown>,
) => Promise<unknown>;

export class CanvasShow {
  /** One chat, one canvas of its visuals; written next to the artifacts. */
  private index = new Map<string, string>();
  private loaded = false;
  private chats = new Map<string, Promise<unknown>>();
  /** The widgets each chat showed, newest last; written next to the artifacts. */
  private shown = new Map<string, ShownWidget[]>();
  private shownLoaded = false;
  /** How wide the chat's text is now, as the renderer last said: new pages
   * are laid out, measured and stilled at it, so they end where the text does. */
  private width = VISUAL_WIDTH;
  setWidth(width: number) {
    if (Number.isFinite(width))
      this.width = Math.round(Math.max(VISUAL_MIN_WIDTH, Math.min(VISUAL_MAX_WIDTH, width)));
  }
  /** The visuals shown lately, by the call that asked for them. */
  private recent = new Map<string, VisualRef>();
  constructor(
    private readonly store: CanvasStore,
    private readonly render: CanvasPosterRender | undefined,
    private readonly origin: () => string,
    /** show_widget's pages and stills, by hash: no canvas of their own. */
    private readonly widgets = join(store.root, "..", "widgets"),
  ) {}
  private get file() {
    return join(this.store.root, "chat-visuals.json");
  }
  /**
   * Artefatti v3: the file a widget's page is kept in (`widgets/<sha256>.html`), when there is one:
   * a hash of the right form only, never a path the caller builds. What an attached widget's
   * note names for the agent to read (engine.ts `attachedArtifactsNote`).
   */
  async widgetSource(sha256: string): Promise<string | undefined> {
    if (!SHA256.test(sha256)) return undefined;
    const file = join(this.widgets, `${sha256}.html`);
    const info = await canvasEntry(this.widgets, file);
    return info?.isFile() ? file : undefined;
  }

  async show(
    args: CanvasShowInput,
    put: Put,
    conversationId: string | undefined,
    signal: AbortSignal,
    /** Artefatti v3: the chat's project folder, what the chat's canvas belongs to when it is made now. */
    project?: string,
  ) {
    const sources = [
      args.html !== undefined,
      args.sourcePath !== undefined,
      args.boardId !== undefined,
    ].filter(Boolean).length;
    if (sources !== 1)
      throw new Error(
        "Give exactly one source: html, sourcePath, or artifactId with boardId",
      );
    let artifactId: string, board: string;
    let width = this.width;
    if (args.boardId) {
      if (!args.artifactId) throw new Error("boardId needs its artifactId");
      const a = await this.store.get(args.artifactId);
      const b = a?.config.boards[args.boardId];
      if (!a || !b) throw new Error("Board not found");
      if (a.assets[args.boardId]?.kind !== "html")
        throw new Error("canvas_show shows HTML boards");
      artifactId = a.id;
      board = args.boardId;
      // A board drawn at its own width keeps it; the chat scales it to fit.
      width = Math.max(320, Math.min(1600, Math.round(b.w)));
    } else {
      ({ artifactId, board } = await this.serial(conversationId, () =>
        this.publish(args, put, conversationId, width, project),
      ));
    }
    const a = await this.store.get(artifactId);
    const asset = a?.assets[board];
    if (!a || !asset?.sha256)
      throw new Error("The board has no versioned source; publish it again");
    const measured = await this.posters(
      a,
      board,
      asset.sha256,
      width,
      signal,
    );
    const { height, posters } = measured;
    // The chat's own boards take the measured height, so the canvas shows the
    // page as the chat does. A board the person drew keeps its geometry.
    if (
      height !== undefined &&
      !args.boardId &&
      Math.round(a.config.boards[board]!.h) !== height
    )
      await put("canvas_board_put", { artifactId, id: board, h: height });
    const visual: VisualRef = {
      kind: "board",
      artifactId,
      board,
      sha256: asset.sha256,
      width,
      ...(height !== undefined ? { height } : {}),
      posters,
      ...(args.title || a.config.boards[board]?.title
        ? { title: args.title ?? a.config.boards[board]!.title }
        : {}),
      ...(broken(measured) ? { empty: true } : {}),
    };
    return {
      shown: true,
      visual,
      ...loaded(measured),
      note: `Shown in the chat ${width} px wide${height !== undefined ? `, ${height} px tall` : ""}, above your final answer. Do not repeat its content in prose; refer to it. To revise it, edit board ${board} of canvas ${artifactId} and call canvas_show again with id "${board}".`,
    };
  }

  /** Serial per chat: two visuals at once must open one canvas and take two ids. */
  private serial<T>(conversationId: string | undefined, run: () => Promise<T>) {
    const key = conversationId ?? "";
    const task = (this.chats.get(key) ?? Promise.resolve())
      .catch(() => {})
      .then(run);
    this.chats.set(key, task);
    return task;
  }

  /**
   * Widgets as boards of the chat's canvas, to iterate on them as designs: the
   * ones named, or every widget the chat showed. A widget already there (a
   * board whose source is still its page) is not copied again, so asking twice,
   * from the chat's button or the agent, opens the same board.
   */
  toCanvas(
    conversationId: string | undefined,
    widgets: { sha256: string; title?: string }[] | undefined,
    put: Put,
    /** Artefatti v3: the chat's project folder (see `show`). */
    project?: string,
  ) {
    return this.serial(conversationId, async () => {
      await this.loadShown();
      const shown = (conversationId && this.shown.get(conversationId)) || [];
      const wanted = widgets?.length ? widgets : shown;
      if (!wanted.length) throw new Error("This chat has shown no widget");
      const artifactId = await this.chatCanvas(conversationId, project);
      const boards: { sha256: string; board: string; title: string }[] = [];
      for (const widget of wanted) {
        if (!SHA256.test(widget.sha256))
          throw new Error(`Not a widget's sha256: ${widget.sha256.slice(0, 80)}`);
        const file = await this.widgetSource(widget.sha256);
        const html = file ? await readFile(file, "utf8").catch(() => null) : null;
        if (html === null)
          throw new Error(`No widget ${widget.sha256.slice(0, 12)} is kept here`);
        const a = await this.store.get(artifactId);
        if (!a) throw new Error("Canvas not found");
        const known = shown.find((w) => w.sha256 === widget.sha256);
        const title = widget.title ?? known?.title ?? "Widget";
        const there = Object.keys(a.config.boards).find(
          (id) => a.assets[id]?.sha256 === widget.sha256,
        );
        if (there) {
          boards.push({ sha256: widget.sha256, board: there, title });
          continue;
        }
        // The height it was measured at, from its record or any of its stills.
        const height =
          known?.height ??
          (await measured(this.widgets, widget.sha256, known?.width ?? VISUAL_WIDTH)) ??
          600;
        const board = nextId(a);
        await put("canvas_board_put", {
          artifactId,
          id: board,
          title,
          html,
          w: known?.width ?? this.width,
          h: height,
          ...placeAfter(a),
        });
        boards.push({ sha256: widget.sha256, board, title });
      }
      return { artifactId, boards };
    });
  }

  /** A widget the chat showed, for toCanvas: once each, the latest title wins. */
  private async noteShown(conversationId: string, widget: ShownWidget) {
    await this.loadShown();
    const list = (this.shown.get(conversationId) ?? []).filter(
      (w) => w.sha256 !== widget.sha256,
    );
    list.push(widget);
    this.shown.set(conversationId, list.slice(-SHOWN_PER_CHAT));
    const file = join(this.store.root, "chat-widgets.json"),
      temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
    await mkdir(this.store.root, { recursive: true, mode: 0o700 });
    await writeFile(temporary, JSON.stringify(Object.fromEntries(this.shown)), {
      mode: 0o600,
    });
    await rename(temporary, file);
  }
  private async loadShown() {
    if (this.shownLoaded) return;
    this.shownLoaded = true;
    const raw = await readFile(
      join(this.store.root, "chat-widgets.json"),
      "utf8",
    ).catch(() => "{}");
    try {
      for (const [chat, list] of Object.entries(JSON.parse(raw)))
        if (Array.isArray(list))
          this.shown.set(
            chat,
            list.filter(
              (w): w is ShownWidget =>
                typeof w?.sha256 === "string" && SHA256.test(w.sha256),
            ),
          );
    } catch {}
  }

  /** The page as a board of the chat's canvas: a new one, or the one of its id. */
  private async publish(
    args: CanvasShowInput,
    put: Put,
    conversationId: string | undefined,
    width: number,
    project?: string,
  ) {
    const artifactId = await this.chatCanvas(conversationId, project);
    const a = await this.store.get(artifactId);
    if (!a) throw new Error("Canvas not found");
    const board = args.id ?? nextId(a);
    if (!/\.html?$/.test(board))
      throw new Error("A visual's id must end in .html, e.g. chart.dc.html");
    const existing = a.config.boards[board];
    const geometry = {
      w: width,
      h: existing?.h ?? 600,
      ...(existing ? {} : placeAfter(a)),
    };
    const title = args.title ?? existing?.title ?? "Visual";
    if (args.html !== undefined)
      await put("canvas_board_put", {
        artifactId,
        id: board,
        title,
        html: args.html,
        ...geometry,
      });
    else {
      const packed = (await put("canvas_pack", {
        artifactId,
        id: board,
        sourcePath: args.sourcePath,
        title,
        ...geometry,
      })) as { published?: boolean; diagnostics?: unknown };
      if (!packed?.published)
        throw new Error(
          `The page could not be packed: ${JSON.stringify(packed?.diagnostics ?? packed).slice(0, 2000)}`,
        );
    }
    return { artifactId, board };
  }

  /** The chat's canvas of visuals, made on its first visual. */
  private async chatCanvas(conversationId: string | undefined, project?: string) {
    await this.load();
    const known = conversationId && this.index.get(conversationId);
    if (known && (await this.store.get(known))) return known;
    const title = "Visivi della chat";
    // One page and no blank artboard: every board is a page the chat showed.
    const a = await this.store.create(
      {
        title,
        config: {
          v: 3,
          title,
          pages: [{ id: "chat", name: "In chat" }],
          launch: { view: "canvas", page: "chat" },
        },
        origin: "agent",
        // Artefatti v3: the chat it shows the visuals of, and that chat's project.
        ...(project ? { project } : {}),
        ...(conversationId ? { conversationId } : {}),
      },
      "agent",
    );
    if (conversationId) {
      this.index.set(conversationId, a.id);
      await this.save();
    }
    return a.id;
  }
  private async load() {
    if (this.loaded) return;
    this.loaded = true;
    const raw = await readFile(this.file, "utf8").catch(() => "{}");
    try {
      for (const [chat, id] of Object.entries(JSON.parse(raw)))
        if (typeof id === "string") this.index.set(chat, id);
    } catch {}
  }
  private async save() {
    const temporary = `${this.file}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(
      temporary,
      JSON.stringify(Object.fromEntries(this.index)),
      { mode: 0o600 },
    );
    await rename(temporary, this.file);
  }

  /** The page's height and stills at this width: made once per source. */
  private posters(
    a: CanvasArtifactDetail,
    board: string,
    sha256: string,
    width: number,
    signal: AbortSignal,
  ) {
    return stills(
      this.store.root,
      posterFolder(a),
      sha256,
      width,
      // As the chat shows it: with the bootstrap and its colour schemes.
      `${this.origin()}/canvas/${a.id}/assets/${encodeURIComponent(board)}?key=${this.store.assetKey}&hash=${sha256}&bridge=1`,
      this.render,
      signal,
    ).finally(() => this.listings.delete(posterFolder(a)));
  }

  /** GET /canvas/<id>/posters/<file>: immutable, since the name is the version. */
  /**
   * Artefatti v3: a still of a widget (or of a canvas board shown in the chat, `artifactId`) that is
   * already on disk, for its thumb (`artifacts.thumb`): the theme's own first, then the width asked,
   * then the mode the caller paints in (`appearance`, dark when not said). Never made here: `still` makes them. Its size, its road and its file.
   */
  async existingStill(input: { sha256: string; width?: number; artifactId?: string; appearance?: "dark" | "light" }): Promise<{ w: number; h: number; url: string; path: string } | undefined> {
    if (!SHA256.test(input.sha256)) return undefined;
    let folder: string, road: string;
    if (input.artifactId) {
      const a = await this.store.get(input.artifactId).catch(() => null);
      if (!a) return undefined;
      folder = posterFolder(a);
      road = `/canvas/${a.id}/posters/`;
    } else {
      folder = join(this.widgets, "posters");
      road = "/widgets/posters/";
    }
    const head = input.sha256.slice(0, 20);
    const { key } = visualTheme();
    const root = input.artifactId ? this.store.root : this.widgets;
    const found = (await this.postersIn(root, folder))
      .map((file) => ({ file, m: POSTER.exec(file) }))
      .filter((f): f is { file: string; m: RegExpExecArray } => !!f.m && f.m[1] === head);
    if (!found.length) return undefined;
    const score = ({ m }: { m: RegExpExecArray }) =>
      (m[2] === key ? 4 : 0) + (input.width !== undefined && Number(m[3]) === input.width ? 2 : 0) + (m[5] === (input.appearance ?? "dark") ? 1 : 0);
    const best = found.sort((a, b) => score(b) - score(a))[0]!;
    // The directory listing can predate a replacement of the folder or the file.
    const path = join(folder, best.file);
    if (!(await canvasEntry(root, path))?.isFile()) return undefined;
    return { w: Number(best.m[3]), h: Number(best.m[4]), url: road + encodeURIComponent(best.file), path };
  }
  /** A posters folder's names, read once for a moment however many thumbs ask; forgotten when a still is written here. */
  private listings = new Map<string, { at: number; files: Promise<string[]> }>();
  private postersIn(root: string, folder: string) {
    const now = Date.now();
    const kept = this.listings.get(folder);
    if (kept && now - kept.at < 2000) return kept.files;
    for (const [name, entry] of this.listings) if (now - entry.at >= 2000) this.listings.delete(name);
    const files = canvasFiles(root, folder);
    const entry = { at: now, files };
    this.listings.set(folder, entry);
    // Nothing there yet is not kept: the first still is seen as soon as it is written.
    void files.then((names) => {
      if (!names.length && this.listings.get(folder) === entry) this.listings.delete(folder);
    });
    return files;
  }
  async serve(id: string, file: string, res: ServerResponse) {
    const a = POSTER.test(file)
      ? await this.store.get(id).catch(() => null)
      : null;
    await serveStill(this.store.root, a && join(posterFolder(a), file), res);
  }

  /**
   * show_widget: the page alone, kept by its hash in the widgets folder, with no
   * canvas. Measured and stilled where the desktop runs; otherwise shown live.
   */
  /** A visual shown for these arguments, as the agent wrote them. */
  remember(args: unknown, visual: VisualRef) {
    const key = callKey(args);
    this.recent.delete(key);
    this.recent.set(key, visual);
    if (this.recent.size > RECENT) this.recent.delete(this.recent.keys().next().value!);
  }
  /**
   * The visual shown for a call, from its input as the provider recorded it:
   * for a provider that does not hand the tool's result back (Antigravity's
   * ACP reports only a title, its input wraps the arguments in "arguments", or
   * in "Arguments" of agy's own record; Grok's use_tool wraps them in
   * "tool_input"). A call through the gate (cadrega_tools) wraps them in its
   * own "arguments", perhaps as JSON text: the arguments the gate sent the
   * canvas server, which `remember` was given (visual.ts `visualCallArguments`).
   */
  recall(input: string): VisualRef | undefined {
    const args = visualCallArguments(input);
    return args ? this.recent.get(callKey(args)) : undefined;
  }

  async widget(
    args: ShowWidgetInput,
    signal: AbortSignal,
    conversationId?: string,
  ) {
    if ((args.html === undefined) === (args.sourcePath === undefined))
      throw new Error("Give exactly one source: html or sourcePath");
    let html: string;
    if (args.html !== undefined) html = document(args.html);
    else {
      const { html: packed, ...report } = await packCanvas(
        args.sourcePath!,
        args.rootDirectory,
        signal,
      );
      if (!report.ok || !packed)
        throw new Error(
          `The page could not be packed: ${JSON.stringify(report.diagnostics ?? report).slice(0, 2000)}`,
        );
      html = packed;
    }
    // As wide as the chat's text now: the page ends where the reply does.
    const width = this.width;
    const data = Buffer.from(html);
    const sha256 = createHash("sha256").update(data).digest("hex");
    const file = join(this.widgets, `${sha256}.html`);
    if (!(await this.widgetSource(sha256))) {
      await mkdir(this.widgets, { recursive: true, mode: 0o700 });
      if (!(await canvasEntry(this.widgets, this.widgets))) throw new Error("Invalid widget folder");
      const temporary = join(this.widgets, `.${randomBytes(6).toString("hex")}.tmp`);
      await writeFile(temporary, data, { mode: 0o600 });
      await rename(temporary, file);
    }
    const measured = this.render
      ? await stills(
          this.widgets,
          join(this.widgets, "posters"),
          sha256,
          width,
          `${this.origin()}/widgets/${sha256}.html?key=${this.store.assetKey}&bridge=1`,
          this.render,
          signal,
        ).finally(() => this.listings.delete(join(this.widgets, "posters")))
      : undefined;
    const visual: VisualRef = {
      kind: "widget",
      sha256,
      width,
      ...(measured ? { height: measured.height } : {}),
      posters: measured?.posters ?? {},
      title: args.title,
      ...(broken(measured) ? { empty: true } : {}),
    };
    if (conversationId && !visual.empty)
      await this.noteShown(conversationId, {
        sha256,
        title: args.title,
        width,
        ...(visual.height !== undefined ? { height: visual.height } : {}),
      });
    return {
      shown: true,
      visual,
      ...loaded(measured),
      note: `Shown in the chat above your final answer, ${width} px wide${measured?.height !== undefined ? ` and ${measured.height} px tall as it loads` : ""}; the frame follows the page's height. Refer to it instead of repeating it in prose. canvas_add_widgets puts it in the chat's canvas when the person wants to iterate on it there.`,
    };
  }

  /** One still made at a time: the Widget panel asks for those its cards lack as they come into view. */
  private stilling: Promise<unknown> = Promise.resolve();
  /**
   * A page's stills at the width it was laid out at, for the Widget panel (widgets.still):
   * the ones there are in the person's theme, else made now where the desktop runs and kept
   * with the others (the widgets' posters, or the board's canvas); none without a desktop.
   */
  still(input: { sha256: string; width: number; artifactId?: string; board?: string }) {
    const run = async () => {
      const signal = AbortSignal.timeout(60_000);
      // A board's page of the version asked for: its current one, or an earlier one whose source
      // the canvas still keeps (`sources/<sha256>/<board>`), as the chat that showed it has it.
      const board = input.board;
      const measured = input.artifactId && board
        ? await this.store.get(input.artifactId).then(async (a) => {
            if (!a || !CANVAS_ID.test(board) || board.includes("..")) return undefined;
            const kept = a.assets[board]?.sha256 === input.sha256 || (await canvasEntry(this.store.root, join(a.path, "sources", input.sha256, board)))?.isFile();
            return kept ? this.posters(a, board, input.sha256, input.width, signal) : undefined;
          })
        : (await this.widgetSource(input.sha256))
          ? await stills(
              this.widgets,
              join(this.widgets, "posters"),
              input.sha256,
              input.width,
              `${this.origin()}/widgets/${input.sha256}.html?key=${this.store.assetKey}&bridge=1`,
              this.render,
              signal,
            ).finally(() => this.listings.delete(join(this.widgets, "posters")))
          : undefined;
      return { ...(measured?.height !== undefined ? { height: measured.height } : {}), posters: measured?.posters ?? {} };
    };
    const task = this.stilling.catch(() => {}).then(run);
    this.stilling = task;
    return task;
  }

  /** GET /widgets/<sha256>.html and /widgets/posters/<file>. */
  async serveWidget(path: string, res: ServerResponse, bridge: boolean) {
    const page = /^([a-f0-9]{64})\.html$/.exec(path);
    if (page) {
      const file = await this.widgetSource(page[1]!);
      const data = file ? await readFile(file).catch(() => null) : null;
      if (!data) return notFound(res);
      const body = bridge ? Buffer.from(withVisualBootstrap(data.toString("utf8"))) : data;
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": body.length,
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": VISUAL_POLICY,
      });
      res.end(body);
      return;
    }
    const still = /^posters\/(.+)$/.exec(path)?.[1];
    await serveStill(
      this.widgets,
      still && POSTER.test(still) ? join(this.widgets, "posters", still) : null,
      res,
    );
  }
}

/** The head a fragment gets, up to its closing tag: a page that follows the theme. */
export const WIDGET_HEAD = `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><style>:root{color-scheme:light dark}body{margin:0;font:14px/1.45 -apple-system,system-ui,sans-serif}</style>`;
/** A fragment (markup, SVG) becomes the body of a page that follows the theme. */
function document(html: string) {
  return /^\s*(<!doctype|<html\b)/i.test(html)
    ? html
    : `${WIDGET_HEAD}</head><body>${html}</body></html>`;
}

/** How many recent visuals the core remembers for recall. */
const RECENT = 64;
/** A call by its arguments, its title aside. */
function callKey(args: unknown) {
  const a = args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  const fields = Object.keys(a)
    .filter((k) => k !== "title")
    .sort()
    .map((k) => [k, a[k]]);
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}

/** The height a page was stilled at, in any theme, at the chat's width. */
async function measured(widgets: string, sha256: string, width: number) {
  const still = (await canvasFiles(widgets, join(widgets, "posters")))
    .map((f) => POSTER.exec(f))
    .find((m) => m?.[1] === sha256.slice(0, 20) && Number(m[3]) === width);
  return still ? Number(still[4]) : undefined;
}
/** A page's height and stills at a width, made once per source in `folder`. */
async function stills(
  root: string,
  folder: string,
  sha256: string,
  width: number,
  url: string,
  render: CanvasPosterRender | undefined,
  signal: AbortSignal,
): Promise<{ height?: number; posters: VisualRef["posters"]; errors?: string[] }> {
  // In the person's theme: a new palette makes new stills on the next show.
  const { key, surfaces } = visualTheme();
  const prefix = `${sha256.slice(0, 20)}-${key}.${width}x`;
  const files = (await canvasFiles(root, folder)).filter(
    (f) => f.startsWith(prefix) && POSTER.test(f),
  );
  const dark = files.find((f) => f.endsWith(".dark.jpg"));
  const light = dark && files.find((f) => f === dark.replace(".dark.", ".light."));
  if (dark && light)
    return { height: Number(POSTER.exec(dark)![4]), posters: { dark, light } };
  if (!render) return { posters: {} };
  const result = await render(
    {
      url,
      width,
      minHeight: VISUAL_MIN_HEIGHT,
      maxHeight: VISUAL_MAX_HEIGHT,
      surfaces,
    },
    signal,
  );
  const height = Math.max(
    VISUAL_MIN_HEIGHT,
    Math.min(VISUAL_MAX_HEIGHT, Math.round(result.height)),
  );
  await ensureCanvasDirectory(root, folder);
  const posters: VisualRef["posters"] = {};
  for (const theme of ["dark", "light"] as const) {
    const name = `${prefix}${height}.${theme}.jpg`,
      temporary = join(folder, `.${randomBytes(6).toString("hex")}.tmp`);
    await writeFile(temporary, result[theme], { mode: 0o600 });
    await rename(temporary, join(folder, name));
    posters[theme] = name;
  }
  return { height, posters, errors: result.errors ?? [] };
}

/**
 * What the agent should know about how its page loaded, said where it reads
 * it: the errors the page threw, and a page that drew nothing. A page shown
 * again unchanged is not loaded again, so this comes once.
 */
/** Threw errors and drew nothing: nothing to show in the chat. */
const broken = (measured: { height?: number; errors?: string[] } | undefined) =>
  !!measured?.errors?.length &&
  measured.height !== undefined &&
  measured.height <= VISUAL_MIN_HEIGHT + 8;
function loaded(measured: { height?: number; errors?: string[] } | undefined) {
  const errors = measured?.errors ?? [];
  const empty =
    measured?.height !== undefined && measured.height <= VISUAL_MIN_HEIGHT + 8;
  if (!errors.length && !empty) return {};
  return {
    ...(errors.length ? { errors } : {}),
    warning: [
      errors.length
        ? `The page reported ${errors.length} error${errors.length > 1 ? "s" : ""} while loading (see errors).`
        : "",
      empty
        ? `It drew almost nothing: it measured ${measured!.height} px tall.`
        : "",
      broken(measured)
        ? "The chat does not show it: fix the page and show it again."
        : "Fix the page and show it again; the person sees it as it is now.",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

function notFound(res: ServerResponse) {
  res
    .writeHead(404, { "Content-Type": "application/json" })
    .end(JSON.stringify({ error: "Not found" }));
}
/** A still: immutable, since its name is its version. */
async function serveStill(root: string, path: string | null, res: ServerResponse) {
  const info = path ? await canvasEntry(root, path) : null;
  if (!path || !info?.isFile()) return notFound(res);
  res.writeHead(200, {
    "Content-Type": "image/jpeg",
    "Content-Length": info.size,
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
  createReadStream(path).pipe(res);
}

function nextId(a: CanvasArtifactDetail) {
  let n = Object.keys(a.config.boards).length + 1;
  while (a.config.boards[`visual-${n}.dc.html`]) n++;
  return `visual-${n}.dc.html`;
}
/** A new visual goes to the right of the last board on the first page. */
function placeAfter(a: CanvasArtifactDetail) {
  const page = a.config.pages[0]!.id;
  const boards = Object.values(a.config.boards).filter((b) => b.page === page);
  const right = boards.reduce((x, b) => Math.max(x, b.x + b.w), -80);
  return { page, x: right + 80, y: 0 };
}
