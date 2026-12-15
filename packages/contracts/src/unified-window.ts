/**
 * The standalone desktop's ONE window on every paired Computer (Windows and Linux, Wave 10): the
 * local IPC between that window's own page (the host), the desktop's main process, and the page of
 * another Computer shown inside the same window (an embedded view). Local to this machine: nothing
 * here crosses to another Computer (wire.test.ts leaves it out, as computers.ts and shell.ts), and
 * macOS never sees it (its native shell is the one window there).
 *
 * - The host page reads a snapshot of every paired Computer (its catalog as the broker keeps it:
 *   chats AND Bots, its projects, its activity, what waits for the person) and chooses what the
 *   window shows: this machine's own pages (`here`) or one Computer's (`computer`), optionally landing
 *   straight on one of its chats or Bots.
 * - The main process lends the chosen Computer's page a view placed over the host page's area
 *   (`setBounds`), hidden while an overlay of the host covers it (`setOverlay`, counted by token).
 * - The embedded page hears where to go (`onNavigate`) and says what it shows (`reportSelection`);
 *   it never reaches the host's channels, nor this machine's Settings › Computer.
 *
 * Every value that comes from a page is read with these schemas in the main process; a value that
 * does not read is refused whole.
 */
import { z } from "zod";
import { catalogActivitySchema, catalogBotsSchema, catalogProjectSchema, catalogPulseSchema, catalogRowSchema, CATALOG_MAX_ROWS, PROJECT_CWD, PROJECTS_MAX_ITEMS, type Asked, type CatalogActivity, type CatalogBots, type CatalogProjects, type CatalogPulse, type CatalogRow } from "./catalog";
import { MACHINE_KINDS, type MachineKind } from "./machine";
import { windowAppearanceSchema, type WindowAppearance } from "./look";
import { styleDocSchema, type StyleDoc } from "./styles";

/** A paired Computer's key (its pin): 43 base64url characters. */
export const UNIFIED_PIN = /^[A-Za-z0-9_-]{43}$/;
const pin = z.string().regex(UNIFIED_PIN);
/** A chat's (or a Bot's) id on its Computer. */
const chatId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

/** What a click on another Computer's row asks its page to do once it is shown. */
export const UNIFIED_ACTIONS = ["chat", "bot", "new-chat", "new-bot"] as const;
export type UnifiedAction = (typeof UNIFIED_ACTIONS)[number];
const action = z.enum(UNIFIED_ACTIONS);

/** What the window shows: this machine's own pages, or one paired Computer's, optionally on one of its chats or Bots. */
export const unifiedTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("here") }).strict(),
  z.object({ kind: z.literal("computer"), pin, chatId: chatId.optional(), botId: chatId.optional(), action: action.optional() }).strict(),
]);
export type UnifiedTarget = { kind: "here" } | { kind: "computer"; pin: string; chatId?: string; botId?: string; action?: UnifiedAction };

/** The largest coordinate a view is given (a window larger than this is not a window). */
export const UNIFIED_BOUNDS_MAX = 100_000;
/** A coordinate as the main process takes it: a finite number, rounded, clamped to 0…UNIFIED_BOUNDS_MAX. */
const coordinate = z
  .number()
  .refine((value) => Number.isFinite(value), "A finite number")
  .transform((value) => Math.min(UNIFIED_BOUNDS_MAX, Math.max(0, Math.round(value))));
/** Where the embedded view sits in the host window's content, in its CSS pixels: non-negative finite integers. */
export const unifiedBoundsSchema = z.object({ x: coordinate, y: coordinate, width: coordinate, height: coordinate }).strict();
export interface UnifiedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** The bounds a page gave, clamped, or null when they do not read. */
export function clampBounds(value: unknown): UnifiedBounds | null {
  const read = unifiedBoundsSchema.safeParse(value);
  return read.success ? read.data : null;
}

/** A Computer's view in this window: none, its client starting, its page shown, or ended with a reason. */
export const UNIFIED_VIEW_STATES = ["closed", "starting", "ready", "error"] as const;
export type UnifiedViewState = (typeof UNIFIED_VIEW_STATES)[number];

/** A chat's own open approvals, as its row says them (catalog.ts `Asked`): since when, and whether for leave. */
export const unifiedAskedSchema = z.object({ since: z.number().optional(), permission: z.boolean() });

const projectsBlock = z.object({
  items: z.array(catalogProjectSchema).max(PROJECTS_MAX_ITEMS),
  total: z.number().int().nonnegative(),
  defaultCwd: z.string().min(1).max(PROJECT_CWD).nullable(),
  folders: z.literal(1).optional(),
});

/** The embedded page's last word on what it shows (`reportSelection`). */
export const unifiedSelectionReportSchema = z
  .object({ chatId: chatId.nullable(), isBot: z.boolean().optional(), title: z.string().max(300).optional() })
  .strict();
export interface UnifiedSelectionReport {
  chatId: string | null;
  isBot?: boolean;
  title?: string;
}

/**
 * One paired Computer as the host page draws it. `rows` are its catalog's (CatalogRow: a chat cut
 * to the sidebar's fields; a Bot is a row with `bot`, its face's shape and colour included), live
 * or as saved for its current pairing until the live baseline (`live`). `waitingIds` and `asked`:
 * its chats that wait for the person, and their own open approvals. `readable`: a view of it may be
 * asked for (its access not refused, its wire not another, its client not ended for good).
 */
export const unifiedComputerSnapshotSchema = z.object({
  pin,
  name: z.string().max(64),
  machine: z.enum(MACHINE_KINDS).optional(),
  reach: z.object({ state: z.enum(["unknown", "connecting", "reachable", "unreachable"]), road: z.enum(["direct", "bridge"]).optional() }),
  access: z.object({ state: z.enum(["ok", "unconfirmed", "removed", "unreadable", "unknown"]) }),
  version: z.object({ state: z.enum(["same", "other", "unknown"]), olderSide: z.enum(["here", "there"]).optional(), release: z.string().max(120).optional() }),
  readable: z.boolean(),
  live: z.boolean(),
  rows: z.array(catalogRowSchema).max(CATALOG_MAX_ROWS),
  total: z.number().int().nonnegative(),
  projects: projectsBlock.optional(),
  bots: catalogBotsSchema.optional(),
  activity: catalogActivitySchema.optional(),
  /** What each working Bot of these rows is doing (its avatar), while the catalog is live. */
  pulses: z.record(chatId, catalogPulseSchema).optional(),
  waitingIds: z.array(chatId).max(CATALOG_MAX_ROWS),
  asked: z.record(chatId, unifiedAskedSchema),
  viewState: z.enum(UNIFIED_VIEW_STATES),
  viewError: z.string().max(300).optional(),
  /** What its embedded page last said it shows. */
  selection: unifiedSelectionReportSchema.optional(),
  incarnation: z.string().regex(/^[0-9]{1,20}:[0-9]{1,20}:[0-9]{1,20}$/).optional(),
  generation: z.number().int().nonnegative().optional(),
});
export interface UnifiedComputerSnapshot {
  pin: string;
  name: string;
  machine?: MachineKind;
  reach: { state: "unknown" | "connecting" | "reachable" | "unreachable"; road?: "direct" | "bridge" };
  access: { state: "ok" | "unconfirmed" | "removed" | "unreadable" | "unknown" };
  version: { state: "same" | "other" | "unknown"; olderSide?: "here" | "there"; release?: string };
  readable: boolean;
  live: boolean;
  rows: CatalogRow[];
  total: number;
  projects?: CatalogProjects;
  bots?: CatalogBots;
  activity?: CatalogActivity;
  pulses?: Record<string, CatalogPulse>;
  waitingIds: string[];
  asked: Record<string, Asked>;
  viewState: UnifiedViewState;
  viewError?: string;
  selection?: UnifiedSelectionReport;
  incarnation?: string;
  generation?: number;
}

/** The whole window as the host page draws it. `enabled`: this window shows other Computers at all (standalone, not a window on one Computer). */
export const unifiedSnapshotSchema = z.object({
  enabled: z.boolean(),
  active: unifiedTargetSchema,
  computers: z.array(unifiedComputerSnapshotSchema).max(64),
  overlayHidden: z.boolean(),
});
export interface UnifiedSnapshot {
  enabled: boolean;
  active: UnifiedTarget;
  computers: UnifiedComputerSnapshot[];
  overlayHidden: boolean;
}

/** Where the embedded page goes once it is shown: a chat, a Bot, or a new one of either. */
export const unifiedNavigateEventSchema = z.object({ chatId: chatId.optional(), botId: chatId.optional(), action: action.optional() }).strict();
export interface UnifiedNavigateEvent {
  chatId?: string;
  botId?: string;
  action?: UnifiedAction;
}
/** The navigation a target asks for, or none (a Computer chosen without a row). */
export function navigationOf(target: UnifiedTarget): UnifiedNavigateEvent | undefined {
  if (target.kind !== "computer") return undefined;
  const nav: UnifiedNavigateEvent = {
    ...(target.chatId ? { chatId: target.chatId } : {}),
    ...(target.botId ? { botId: target.botId } : {}),
    ...(target.action ? { action: target.action } : {}),
  };
  return Object.keys(nav).length ? nav : undefined;
}

/** An overlay's token (`setOverlay`): what the host page names one of its own overlays by. */
export const unifiedOverlayTokenSchema = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);

/**
 * THIS device's look, as the host page paints itself (`setLook`), given to every embedded page
 * (`onLook`) so that another Computer's chats are drawn with it: «tema, stile e zoom restano quelli
 * di questo dispositivo anche sulle chat dell'altro Computer» (the native shell's contract T1, the
 * renderer's surfaces/windowLook.ts `thisWindowLook`). `theme`: the light or dark shown now (never
 * "system": the host has resolved it); `appearance`: Settings › Appearance's palette, font and glass
 * (null or absent: Cadrega's own); `style`: Settings › Stili's style in use (null or absent: Flat).
 * Never that Computer's: its appearance and style are not asked, and its door refuses an embedded
 * page's writes of them (packages/connect/src/helper-table.ts `EMBEDDED_LOOK_WRITES`).
 */
export const unifiedLookSchema = z
  .object({
    theme: z.enum(["light", "dark"]),
    appearance: windowAppearanceSchema.nullable().optional(),
    style: styleDocSchema.nullable().optional(),
  })
  .strict();
export interface UnifiedLook {
  theme: "light" | "dark";
  appearance?: WindowAppearance | null;
  style?: StyleDoc | null;
}

/**
 * `window.cadregaDesktop.unified`, in the standalone host window's own page ONLY (absent on macOS,
 * in a window on one Computer, and in every embedded page).
 */
export interface UnifiedBridge {
  snapshot(): Promise<UnifiedSnapshot>;
  /** Every change of the snapshot; the function returned stops listening. */
  subscribe(cb: (snap: UnifiedSnapshot) => void): () => void;
  /** Shows `target` (a Computer's view is started on first use) and answers the snapshot after it. */
  select(target: UnifiedTarget): Promise<UnifiedSnapshot>;
  /** Where the embedded view goes in the host's content (CSS pixels); a width or height of 0 hides it. */
  setBounds(bounds: UnifiedBounds): void;
  /** An overlay of the host opened or closed: while any is open, the embedded view is hidden. */
  setOverlay(token: string, open: boolean): void;
  /** That Computer's view and client closed (the window falls back to `here` when it was shown). */
  closeView(pin: string): Promise<void>;
  /** That Computer in a standalone window of its own (Settings › Computer's «Apri»). */
  openInNewWindow(pin: string): Promise<void>;
  /** The pairings read again now (a pairing just made or forgotten). */
  refresh(): Promise<void>;
  /**
   * This device's look, each time it changes: every embedded page is drawn with it
   * (`UnifiedEmbeddedBridge.onLook`). Always there in this desktop's preload; optional so that a
   * bridge made before it (a test's stand-in) still reads as one: call it as `setLook?.(look)`.
   */
  setLook?(look: UnifiedLook): void;
}

/** `window.cadregaDesktop.embeddedComputer`, inside an embedded Computer's page ONLY. */
export interface UnifiedEmbeddedBridge {
  pin: string;
  name: string;
  /** Where to go, as the host asked; navigations asked before the first listener are kept for it. */
  onNavigate(cb: (nav: UnifiedNavigateEvent) => void): () => void;
  reportSelection(sel: UnifiedSelectionReport): void;
  /** This Computer out of the window, in a window of its own. */
  popOut(): Promise<void>;
  /**
   * The host device's look (`UnifiedLook`), at once with the latest one known (when there is one),
   * then at each change; the function returned stops listening. Listening counts as the page being
   * ready (`embeddedComputer.ready`, sent once per document with `onNavigate`'s). Always there in this
   * desktop's preload; optional so that a bridge made before it (a test's stand-in) still reads as
   * one: call it as `onLook?.(cb)`.
   */
  onLook?(cb: (look: UnifiedLook) => void): () => void;
}

/** The IPC channels of the host page (each refused to any other sender). */
export const UNIFIED_CHANNELS = {
  /** Sync, at the preload's start off macOS: true for the standalone host window's own page alone. */
  hello: "unified.hello",
  snapshot: "unified.snapshot",
  changed: "unified.changed",
  select: "unified.select",
  bounds: "unified.bounds",
  overlay: "unified.overlay",
  closeView: "unified.closeView",
  openInNewWindow: "unified.openInNewWindow",
  refresh: "unified.refresh",
  /** Page → main: this device's look (`unifiedLookSchema`); one that does not read is ignored whole. */
  look: "unified.look",
  /**
   * Preload → main, never the page's own API: where the host page's titlebar may draw beside the
   * system's controls (`navigator.windowControlsOverlay.getTitlebarAreaRect()`, CSS pixels, read
   * with `unifiedBoundsSchema`), or null while there is no overlay. The embedded view's corner under
   * the controls is measured from it (`embeddedControlsInset`).
   */
  controls: "unified.controls",
} as const;

/** The IPC channels of an embedded page (each answered only for the view's own pin). */
export const EMBEDDED_CHANNELS = {
  /** Sync, at the preload's start: `{ pin, name }` for an embedded view, null for any other page. */
  hello: "embeddedComputer.hello",
  /** Main → page: a navigation. */
  navigate: "embeddedComputer.navigate",
  /** Page → main: its first listener is there; the navigations kept for it may come. */
  ready: "embeddedComputer.ready",
  selection: "embeddedComputer.selection",
  popOut: "embeddedComputer.popOut",
  /** Main → page: the host device's look, at each change and again when the page says it is `ready`. */
  look: "embeddedComputer.look",
  /**
   * Main → preload, never the page's own API: `{ right }`, the CSS pixels of the page's top right
   * under the window's own controls (Windows and Linux, `titleBarOverlay`), which the preload keeps
   * clear as `--window-controls-right` (renderer runtime.css): a child view is never told the
   * overlay's `env(titlebar-area-*)`, only the window's own page is.
   */
  controls: "embeddedComputer.controls",
} as const;

/**
 * The CSS pixels of an embedded page's top right under the window's own controls: none when the
 * host has no overlay (`area` null), when the view starts below the titlebar's band, or when it ends
 * before the controls begin. `bounds` and `area` in the host page's CSS pixels; the answer in the
 * embedded page's (`hostZoom` / `embeddedZoom`), whole and at most the view's width.
 */
export function embeddedControlsInset(bounds: UnifiedBounds | undefined, area: UnifiedBounds | null | undefined, hostZoom = 1, embeddedZoom = 1): number {
  if (!bounds || !area || bounds.width <= 0 || bounds.height <= 0 || area.height <= 0) return 0;
  if (bounds.y >= area.y + area.height) return 0;
  const covered = bounds.x + bounds.width - (area.x + area.width);
  if (covered <= 0) return 0;
  const scale = (Number.isFinite(hostZoom) && hostZoom > 0 ? hostZoom : 1) / (Number.isFinite(embeddedZoom) && embeddedZoom > 0 ? embeddedZoom : 1);
  return Math.min(Math.ceil(bounds.width * scale), Math.ceil(covered * scale));
}

/**
 * What an embedded page never writes on its Computer: that Computer's look, since the page is drawn
 * with THIS device's (`UnifiedLook`). Settings › Appearance (`appearance.save`, the theme included)
 * and every write of Settings › Stili, the Bots' light included. Its reads stay (`appearance.get`,
 * `style.list`, `style.get`, `style.history`), and so does everything else of the window on that
 * Computer: chats, Bots, tabs, terminals, the browser, branches. Refused by the main process on the
 * embedded view's own session (apps/desktop/unified-window.ts `refusesLookWrite`), and by the door
 * of a client started `embedded` (packages/connect/src/helper-table.ts `embeddedAdmission`).
 * A window on one Computer («Apri») keeps its whole admission.
 */
export const EMBEDDED_LOOK_WRITES: ReadonlySet<string> = new Set([
  "appearance.save",
  "style.activate",
  "style.botLight",
  "style.create",
  "style.delete",
  "style.name",
  "style.revert",
  "style.update",
]);

/**
 * The method of one `/rpc` body when it writes that Computer's look (`EMBEDDED_LOOK_WRITES`); none
 * for any other command, and for a body that is no JSON command (that Computer's core refuses it).
 * Read as the core reads it (one `JSON.parse`).
 */
export function embeddedLookWrite(body: string): string | undefined {
  let command: unknown;
  try {
    command = JSON.parse(body);
  } catch {
    return undefined;
  }
  const method = command && typeof command === "object" && !Array.isArray(command) ? (command as { method?: unknown }).method : undefined;
  return typeof method === "string" && EMBEDDED_LOOK_WRITES.has(method) ? method : undefined;
}

/**
 * The environment variable that starts a Connect client `embedded` (`=1`, packages/connect/src/client.ts
 * `ClientOptions.embedded`): its door answers a 403 to the page's writes of its Computer's look. Not
 * given yet by apps/desktop/powers.ts `startComputerClient` (its process start is an approved one,
 * scripts/check-shell-allowlist.json); until then the main process refuses them on the view's session.
 */
export const EMBEDDED_CLIENT_ENV = "CADREGA_CONNECT_EMBEDDED";

/** The switch an embedded view's preload is started with: `--cadrega-embedded-computer=<pin>` (never a secret). */
export const EMBEDDED_SWITCH = "--cadrega-embedded-computer=";
/** The pin an embedded view was made for, from its preload's arguments; null for any other page. */
export function embeddedPinOf(argv: readonly string[]): string | null {
  const value = argv.find((a) => a.startsWith(EMBEDDED_SWITCH))?.slice(EMBEDDED_SWITCH.length);
  return value && UNIFIED_PIN.test(value) ? value : null;
}
/** The partition of a Computer's embedded view: its own cookies and storage, kept across starts. */
export const embeddedPartition = (pinOf: string) => `persist:cadrega-computer-${pinOf}`;
