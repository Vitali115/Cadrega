import { z } from "zod";

export const browserViewportSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("fit") }),
  z.object({
    mode: z.literal("fixed"),
    width: z.number().int().min(320).max(3840),
    height: z.number().int().min(240).max(2160),
  }),
]);
export type BrowserViewport = z.infer<typeof browserViewportSchema>;
/** Local ownership ID: a conversation, or an unassigned browser workspace until linked. */
export interface BrowserOwner {
  conversationId: string;
  cwd: string;
  runId?: string;
}
export interface BrowserTab {
  id: string;
  conversationId: string;
  url: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  generation: number;
  document: number;
  viewport: BrowserViewport;
  openerId?: string;
  error?: string;
  controlled: boolean;
  /** The person took the page during the agent's turn (typed or sent a form in it, used it
   * for several seconds, or kept it): the agent's commands on it fail until it is handed back
   * or a new turn starts. */
  takenOver?: boolean;
  /** The person touched the page during the agent's turn (a click, a scroll, a key): it is held
   * for them, and goes back to the agent at `until` (ms since the epoch) if they do nothing
   * more; `field`: a field of theirs with text has the focus, so it waits for them to leave it. */
  held?: { until: number; field?: boolean };
  /** The agent is using this page now: it is the page of its latest command in a turn still
   * going, it has not gone on to another tool since, and the person is not holding it. The tab
   * bar's mark and the agent's pointer show there only (packages/browser/src/presence.ts). */
  agent?: boolean;
  /** The person put the page in the picture-in-picture («Mostra nel Picture-in-Picture»). */
  pinned?: boolean;
  /** Delivery 3: opened from a window elsewhere («Apri» a server of the chat): this Computer's own panel does not come forward for it. */
  quiet?: boolean;
  /** A video plays in the page: «Video in PiP» floats it in Chromium's own window. */
  video?: boolean;
  /** A word for the person about their command on the page, for a few seconds («Il video non c'è più»). */
  notice?: string;
  /** The page's icon as a data URL, once the page has told one. */
  favicon?: string;
  /** The page's own zoom, 1 at 100 %. */
  zoom?: number;
  /** "Trova nella pagina": the match in front and how many there are. */
  find?: { active: number; matches: number };
  /** The page did not load: Cadrega's own page is in the tab (docs/browser.md, «Pagina di
   * errore»), `url` the address that failed, still the tab's. */
  failure?: BrowserFailure;
}
/** A failed load as the row and the agent read it (packages/browser/src/net-error.ts). */
export interface BrowserFailure {
  kind: string;
  /** Chromium's name of the error, «ERR_NAME_NOT_RESOLVED». */
  name: string;
  /** «Sito non trovato», also in the row where the hold is said. */
  title: string;
  /** One line of what to do. */
  line: string;
  url: string;
  /** What the person typed in the field, when the address came from there: the field keeps it. */
  typed?: string;
  retry: boolean;
  search: boolean;
  /** Where the words are: on the page under the mark, or only in the row with the page showing the mark alone. */
  words: "page" | "row";
}
export interface BrowserState {
  available: boolean;
  tabs: BrowserTab[];
  active: Record<string, string>;
  passwordStorage: boolean;
}
export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface BrowserSurface {
  tabId: string | null;
  bounds: BrowserBounds | null;
  /** Native contents must not cover trusted menus/dialogs. Does not end the run. */
  occluded?: boolean;
}
export interface BrowserRunAccess {
  url: string;
  token: string;
}
/**
 * An element by what a person sees, resolved again at every action: exactly
 * one of role (with an optional name), text, label, placeholder, testId or css.
 * Names and texts match as substrings, ignoring case, unless `exact`; when
 * several match, `nth` picks one (0 first, -1 last).
 */
export const browserLocatorSchema = z
  .object({
    role: z.string().max(60).optional(),
    name: z.string().max(500).optional(),
    text: z.string().max(500).optional(),
    label: z.string().max(500).optional(),
    placeholder: z.string().max(500).optional(),
    testId: z.string().max(200).optional(),
    css: z.string().max(1000).optional(),
    exact: z.boolean().optional(),
    nth: z.number().int().min(-1000).max(1000).optional(),
  })
  .refine(
    (l) =>
      [l.role, l.text, l.label, l.placeholder, l.testId, l.css].filter(
        (v) => v !== undefined,
      ).length === 1 && (l.name === undefined || l.role !== undefined),
    "Give exactly one of role, text, label, placeholder, testId or css (name only with role).",
  );
export type BrowserLocator = z.infer<typeof browserLocatorSchema>;
const waitUntil = z.enum(["commit", "domcontentloaded", "load", "networkidle"]);
/** How long an action may wait for its element to be ready, 0 to not wait. */
const actionTimeout = z.number().int().min(0).max(30000).optional();
const stepSchemas = [
  z.object({ action: z.literal("tabs") }),
  z.object({
    action: z.literal("open"),
    url: z.string().max(8192).optional(),
    newTab: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("navigate"),
    tabId: z.string(),
    url: z.string().max(8192),
    waitUntil: waitUntil.optional(),
  }),
  z.object({
    action: z.literal("snapshot"),
    tabId: z.string(),
    offset: z.number().int().min(0).max(100000).optional(),
    interactive: z.boolean().optional(),
    query: z.string().max(200).optional(),
    scope: z.string().max(40).optional(),
  }),
  z.object({
    action: z.literal("screenshot"),
    tabId: z.string(),
  }),
  z.object({
    action: z.literal("click"),
    tabId: z.string(),
    observation: z.string().optional(),
    ref: z.string().optional(),
    locator: browserLocatorSchema.optional(),
    timeoutMs: actionTimeout,
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    button: z.enum(["left", "right"]).optional(),
    clicks: z.number().int().min(1).max(2).optional(),
  }),
  z.object({
    action: z.literal("hover"),
    tabId: z.string(),
    observation: z.string().optional(),
    ref: z.string().optional(),
    locator: browserLocatorSchema.optional(),
    timeoutMs: actionTimeout,
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
  }),
  z.object({
    action: z.literal("type"),
    tabId: z.string(),
    observation: z.string().optional(),
    ref: z.string().optional(),
    locator: browserLocatorSchema.optional(),
    timeoutMs: actionTimeout,
    text: z.string().max(16000),
    clear: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("press"),
    tabId: z.string(),
    observation: z.string().optional(),
    key: z.string().max(80),
  }),
  z.object({
    action: z.literal("scroll"),
    tabId: z.string(),
    observation: z.string().optional(),
    deltaX: z.number().finite().min(-10000).max(10000).default(0),
    deltaY: z.number().finite().min(-10000).max(10000),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
  }),
  z.object({
    action: z.literal("select"),
    tabId: z.string(),
    observation: z.string().optional(),
    ref: z.string().optional(),
    locator: browserLocatorSchema.optional(),
    timeoutMs: actionTimeout,
    value: z.string().max(2000),
  }),
  z.object({
    action: z.literal("resize"),
    tabId: z.string(),
    viewport: browserViewportSchema,
  }),
  z.object({ action: z.literal("back"), tabId: z.string(), waitUntil: waitUntil.optional() }),
  z.object({ action: z.literal("forward"), tabId: z.string(), waitUntil: waitUntil.optional() }),
  z.object({ action: z.literal("reload"), tabId: z.string(), waitUntil: waitUntil.optional() }),
  z.object({
    action: z.literal("dialog"),
    tabId: z.string(),
    accept: z.boolean(),
    text: z.string().max(2000).optional(),
  }),
  /** Until a text, an element or an address shows up, or the page settles. */
  z.object({
    action: z.literal("wait"),
    tabId: z.string(),
    text: z.string().max(500).optional(),
    locator: browserLocatorSchema.optional(),
    state: z.enum(["visible", "hidden", "attached", "detached"]).optional(),
    url: z.string().max(2048).optional(),
    load: waitUntil.exclude(["commit"]).optional(),
    timeoutMs: z.number().int().min(100).max(60000).optional(),
  }),
  /** Files of the conversation's workspace into a file input (hidden ones too). */
  z.object({
    action: z.literal("upload"),
    tabId: z.string(),
    ref: z.string().optional(),
    locator: browserLocatorSchema.optional(),
    paths: z.array(z.string().min(1).max(4096)).min(1).max(32),
  }),
  /** The page's console and network: what went wrong while the agent was not looking. */
  z.object({
    action: z.literal("logs"),
    tabId: z.string(),
    level: z.enum(["all", "warning", "error"]).optional(),
    network: z.enum(["failed", "all", "none"]).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  /** A script in the page, for reading what no snapshot shows; it may change the page. */
  z.object({
    action: z.literal("evaluate"),
    tabId: z.string(),
    expression: z.string().max(64000),
    awaitPromise: z.boolean().optional(),
  }),
] as const;
const stepActions = new Set<string>(
  stepSchemas
    .map((s) => s.shape.action.value as string)
    .filter((a) => a !== "tabs" && a !== "open"),
);
/** One action inside a batch: any tab action, without its tabId. */
export const browserStepSchema = z
  .looseObject({ action: z.string() })
  .refine((step) => stepActions.has(step.action), {
    message: "Each step is a browser action of this tab (not tabs, open, close or batch).",
  });
export const browserActionSchema = z.discriminatedUnion("action", [
  ...stepSchemas,
  z.object({ action: z.literal("close"), tabId: z.string() }),
  /** Several actions on one tab in one call, in order, stopping at the first failure. */
  z.object({
    action: z.literal("batch"),
    tabId: z.string(),
    steps: z.array(browserStepSchema).min(1).max(25),
    observe: z.enum(["none", "snapshot", "interactive"]).optional(),
  }),
]);
export type BrowserAction = z.infer<typeof browserActionSchema>;
export interface BrowserVisit {
  url: string;
  title: string;
  visitedAt: number;
  favicon?: string;
  /**
   * How many times the person opened it: a reload is the same visit, and 0 is a
   * page only an agent has seen. Missing on what was recorded before they counted,
   * which reads as one.
   */
  visits?: number;
  /** How many of those the person typed the address, or chose it from the field's suggestions. */
  typed?: number;
}
/** A file the person downloaded from this conversation's browser. */
export interface BrowserDownload {
  id: string;
  conversationId: string;
  filename: string;
  url: string;
  state: "progressing" | "completed" | "cancelled" | "interrupted";
  received: number;
  total: number;
  startedAt: number;
  endedAt?: number;
  /** False once the file is no longer where it was saved. */
  present: boolean;
  /** A completed download that could not be put in Downloads: why (it is never removed for that). */
  failed?: string;
  /** Then: where it is kept, the private folder it was written into. */
  kept?: string;
}
export type BrowserDownloadAction =
  | { action: "open"; id: string }
  | { action: "show"; id: string }
  | { action: "cancel"; id: string }
  | { action: "remove"; id: string }
  | { action: "folder" };
export interface BrowserBridge {
  assign(tabId: string, owner: BrowserOwner): Promise<void>;
  history(conversationId: string): Promise<BrowserVisit[]>;
  state(): Promise<BrowserState>;
  subscribe(listener: (state: BrowserState) => void): () => void;
  action(owner: BrowserOwner, action: BrowserAction): Promise<unknown>;
  surface(value: BrowserSurface): Promise<void>;
  /** A still of the page, shown while an app menu hides the native view. */
  freeze(tabId: string): Promise<string | null>;
  /** A small picture of a live page wherever it is drawn (the panel, the agents'
   *  stage, the picture-in-picture), for previews: at most 960 px wide. */
  preview?(tabId: string): Promise<string | null>;
  takeControl(conversationId: string): Promise<void>;
  /** Gives a page the person took over, or holds, back to the agent's turn. */
  handBack(tabId: string): Promise<void>;
  /** «Tienila»: the person keeps a page they hold; the agent opens another for its work. */
  keep?(tabId: string): Promise<void>;
  /** «Mostra nel Picture-in-Picture» (`on`) and «Togli dal Picture-in-Picture»: any page in the deck, by the person's choice. */
  pin?(tabId: string, on: boolean): Promise<void>;
  /** «Video in PiP»: the page's playing video in Chromium's own floating window, or back. */
  videoPip?(tabId: string): Promise<"entered" | "left" | "gone" | false>;
  savePassword(tabId: string): Promise<void>;
  fillPassword(tabId: string): Promise<void>;
  forgetPasswords(tabId: string): Promise<void>;
  evidence(tabId: string): Promise<void>;
  openEvidence(uri: string): Promise<void>;
  downloads(conversationId: string): Promise<BrowserDownload[]>;
  subscribeDownloads(
    listener: (downloads: BrowserDownload[]) => void,
  ): () => void;
  download(action: BrowserDownloadAction): Promise<void>;
  /** Removes one address from this conversation's browser history. */
  forgetVisit(conversationId: string, url: string): Promise<void>;
  /** "Cancella dati di navigazione" for this conversation's browser. */
  clearData(conversationId: string, what: BrowserClearData): Promise<void>;
  /** The app's light or dark and its style's page, well and raised materials in that mode
   *  (shell.ts `appThemeSchema`): Cadrega's own page for a failed load is drawn in them. */
  theme?(value: unknown): Promise<void>;
  /** Electron's options: `findNext` true begins a new search, false steps through it. */
  find(tabId: string, text: string, options?: { forward?: boolean; findNext?: boolean }): Promise<void>;
  stopFind(tabId: string): Promise<void>;
  print(tabId: string): Promise<void>;
  zoom(tabId: string, factor: number): Promise<void>;
}
export interface BrowserClearData {
  history: boolean;
  cookies: boolean;
  cache: boolean;
}
