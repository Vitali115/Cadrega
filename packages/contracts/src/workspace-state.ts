import { z } from "zod";
import { appViewTargetSchema } from "./apps";

/**
 * The tools beside the chat: every chat's tabs, each chat's panel, the panel's
 * size. The core holds the document and is its only writer; the pages that show
 * it (the window's chat, its tabs, Settings, the native shell) send ops, and the
 * core applies them with the reducer below, the same one each page runs on its
 * own copy so a change shows at once (docs/workspace.md).
 */

/** Whose panel a tab belongs to: a conversation's id, or "new" for the new chat's page. */
export const WORKSPACE_NEW_CHAT = "new";
/** One chat's panel: whether it shows, how, and the tab in front. */
const workspaceLayoutSchema = z.object({
  open: z.boolean().default(false),
  /** Side by side with the chat, or the whole window with the chat as its first tab. */
  view: z.enum(["side", "full"]).default("side"),
  /** A tab id, or "chat" for the chat tab of the full view. */
  active: z.string().max(64).nullable().default(null),
  /** When the chat was last in front (ms): the oldest chats' tabs go first past the cap. */
  used: z.number().int().nonnegative().optional(),
  /** Its activity summary pinned open (each chat its own; absent, closed). */
  activity: z.boolean().optional(),
  /**
   * The last real tab in front (one that served: never a virgin tab, nor the chat), kept only
   * while the tab in front is not one (the chat of the full view, a virgin tab): showing the
   * tabs again, going side by side or hiding them brings it back. Absent, the tab in front is
   * the last real one. Older builds drop the key and fall back to the last tab, as before.
   */
  lastReal: z.string().max(64).optional(),
});
export type WorkspaceLayout = z.infer<typeof workspaceLayoutSchema>;
/** Tabs kept across every chat; past it the tabs of the chats unused longest are dropped. */
export const WORKSPACE_MAX_TABS = 2000;
/** The chat floating over a tool of the full view: where it rests, how wide, how
 * tall it opens, and whether it is reduced to its round button. */
const workspaceFloatingSchema = z.object({
  anchor: z.enum(["center", "right"]).default("right"),
  width: z.number().min(100).max(8000).default(791),
  height: z.number().min(100).max(8000).default(547),
  minimized: z.boolean().default(false),
});
const reviewTabSchema = z.object({
  scope: z.enum([
    "turn",
    "chat",
    "uncommitted",
    "staged",
    "unstaged",
    "branch",
  ]),
  /** The turn shown by "turn"; absent means the latest one with changes. */
  runId: z.string().min(1).max(128).optional(),
  /** The base of "branch"; absent means the default base. A leading
   * "-" would be read by Git as an option (as in diffScopeSchema). */
  base: z.string().min(1).max(256).regex(/^[^-]/).optional(),
  /** The file to bring forward (a row of the turn card). */
  path: z.string().min(1).max(4096).optional(),
});
export const workspaceVoiceSchema = z.strictObject({
  callId: z.string().min(1).max(200).optional(),
  linkedChatId: z.string().min(1).max(200).optional(),
  mode: z.enum(["live", "transcript"]),
});
export const workspaceTabSchema = z.object({
  voice: workspaceVoiceSchema.optional(),
  id: z.string().regex(/^[0-9a-f-]{36}$/),
  /** The chat whose panel shows the tab (see `WORKSPACE_NEW_CHAT`);
   * absent in saves from before each chat had its own tabs. */
  owner: z.string().min(1).max(64).optional(),
  /** "Fissa scheda": shown in every chat's panel, still its owner's tab. */
  pinned: z.boolean().optional(),
  /**
   * A virgin tab: made by «+» (`tab.new`, or the tabs shown with none) and not used since. The
   * strip shows «+» for its icon; hiding the panel discards it (`tabs.hide`). Only `newTab` sets
   * it, and anything that gives the tab content takes it away (`unvirgin`): a page, a profile,
   * an address, a tool, a pin, a name. A tab without it is never discarded, whatever it looks
   * like: a saved address to reopen (no `browser.tabId`), a legacy new tab whose origin is not
   * known. Older builds drop the key: their tabs are kept.
   */
  virgin: z.literal(true).optional(),
  /** A new tab is a browser tab without a page; "launcher" is what older saves called it. */
  type: z.enum([
    "launcher",
    "voice",
    "canvas",
    "browser",
    "agents",
    "media",
    "widgets",
    "device",
    "terminal",
    "review",
    "files",
    "chat",
    "page",
    "app",
    /** Artefatti v3: the gallery of canvases, pages, widgets and media in the panel. */
    "artifacts",
  ]),
  title: z.string().max(200).default("Canvas"),
  browser: z
    .object({
      tabId: z.string().uuid().optional(),
      conversationId: z.string().uuid(),
      /** The page's address, so a restart opens the tab where it was. */
      url: z.string().max(8192).optional(),
    })
    .optional(),
  /** A side chat: the conversation this tab shows beside the one in front. */
  chat: z.object({ conversationId: z.string().uuid() }).optional(),
  /** The subagent or process a Subagenti tab shows; none is their list.
   * Each tab keeps its own, so two tabs show two agents. */
  agents: z.object({ executionId: z.string().min(1).max(256) }).optional(),
  /** The Spazio page a Pagina tab shows (docs/spazio.md); none is the
   * list of pages to pick one from. */
  spazio: z.object({ pageId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }).optional(),
  /** The app's page an App tab shows. */
  app: appViewTargetSchema.optional(),
  /** The artifact this canvas tab shows; a new tab picks or creates one. */
  canvas: z
    .object({
      artifactId: z.string().uuid(),
      page: z.string().max(120).optional(),
    })
    .optional(),
  /** A File tab's document; none is the «Apri file» page. A preview
   * tab (italic title) is replaced by the next file opened from the tree. */
  file: z
    .object({
      /** The folder the path is relative to: the tab keeps showing its
       * own file when the chat in front is in another folder. */
      cwd: z.string().min(1).max(4096).optional(),
      path: z.string().min(1).max(4096),
      preview: z.boolean().optional(),
    })
    .optional(),
  /** What a Revisione tab compares. The conversation and folder come
   * from the chat in front, so only the choice itself is saved. */
  review: reviewTabSchema.optional(),
  /** In `workspace.json` only: the tool a saved new tab really is. The Widget tab is written as
   * a new tab ("launcher") with `tool: "widgets"`, so the builds from before it, whose loader
   * rejects a kind it does not know (and then starts every tab over), read the file: they show a
   * new tab in its place. This build reads it back as the Widget tab (workspaceFromSaved). Any
   * word is accepted here, so a newer build's tool reads as a new tab instead of refusing the
   * file (the builds whose `tool` took "widgets" alone, 5ca12623 among them, refuse any other). */
  tool: z.string().min(1).max(64).optional(),
  /** In `workspace.json` only: a new tab that is really the Dispositivo tab. A key of its own,
   * not `tool`: the builds whose `tool` took "widgets" alone drop a key they do not know and
   * read the file, with a new tab in its place (workspaceFromSaved reads it back here). */
  device: z.literal(true).optional(),
  /** In `workspace.json` only: a new tab that is really the Artefatti tab, as `device` is for the
   * Dispositivo one (a key of its own, not `tool`, for the same builds): older builds drop it and
   * show a new tab in its place; this build reads it back (workspaceFromSaved). */
  artifacts: z.literal(true).optional(),
});
export type WorkspaceTab = z.infer<typeof workspaceTabSchema>;
/** The kinds this build knows; a saved tab of another (a newer build's) is skipped, not a
 * reason to reject the whole file. */
const TAB_KINDS: ReadonlySet<string> = new Set(workspaceTabSchema.shape.type.options);
/** The tool a saved new tab names, when this build has it: the Widget tab's `tool`, the
 * Dispositivo tab's `device`, the Artefatti tab's `artifacts` (savedTab). */
const savedTool = (tab: { tool?: string; device?: true; artifacts?: true }) =>
  tab.device
    ? ("device" as const)
    : tab.artifacts
      ? ("artifacts" as const)
      : tab.tool === "voice" || tab.tool === "widgets" || tab.tool === "device" || tab.tool === "artifacts"
        ? tab.tool
        : undefined;
/** The kinds the builds before them cannot read, as `workspace.json` writes them. */
function savedTab(tab: unknown) {
  const t = tab as { type?: unknown } | null;
  if (!t || typeof t !== "object") return tab;
  if (t.type === "voice") return { ...t, type: "launcher", tool: "voice" };
  if (t.type === "widgets") return { ...t, type: "launcher", tool: "widgets" };
  if (t.type === "device") return { ...t, type: "launcher", device: true };
  if (t.type === "artifacts") return { ...t, type: "launcher", artifacts: true };
  return tab;
}
/** The workspace panel beside the chat as `workspace.json` keeps it. */
export const workspaceStateSchema = z.object({
  browserHome: z.string().uuid().optional(),
  /** The panel of saves from before each chat had its own (`layouts` absent);
   * newer saves repeat the new chat's page here. */
  open: z.boolean().default(false),
  view: z.enum(["side", "full"]).default("side"),
  /** The tabs on the left and the chat on the right. */
  swapped: z.boolean().default(false),
  width: z.number().min(160).max(4000).default(474),
  active: z.string().max(64).nullable().default(null),
  /** Each chat's panel by owner (see `WORKSPACE_NEW_CHAT`). */
  layouts: z.record(z.string().min(1).max(64), workspaceLayoutSchema).optional(),
  floating: workspaceFloatingSchema.optional(),
  tabs: z.preprocess(
    (tabs) => Array.isArray(tabs)
      ? tabs.filter((tab) => !(tab && typeof tab === "object" && typeof tab.type === "string" && !TAB_KINDS.has(tab.type))).map(savedTab)
      : tabs,
    z.array(workspaceTabSchema)
    .max(WORKSPACE_MAX_TABS)
    .default([]),
  ),
});
export type WorkspaceState = z.infer<typeof workspaceStateSchema>;
export type WorkspaceView = WorkspaceState["view"];
export type WorkspaceToolType = Exclude<WorkspaceTab["type"], "launcher">;
export type WorkspaceFloating = z.infer<typeof workspaceFloatingSchema>;

/**
 * The document as the core holds it and every page receives it (`workspace.get`,
 * the `workspace` push): `workspace.json` read once and brought up to date, so
 * every tab has its `owner` and every chat its layout in `layouts`.
 */
export interface WorkspaceDoc {
  /** The conversation pages opened with no chat behind them belong to. */
  browserHome?: string;
  swapped: boolean;
  width: number;
  floating?: WorkspaceFloating;
  layouts: Record<string, WorkspaceLayout>;
  /** Every chat's tabs in one list, each marked with its chat (`owner`). */
  tabs: WorkspaceTab[];
  /**
   * The pages whose tab was closed while the browser may still name them: its close and the
   * core's are on their way apart, and a `browser.sync` between the two would give the page
   * a tab again (the page closed comes back). Each goes once the browser no longer names
   * it. Not saved.
   */
  closedPages?: string[];
}
/** A chat's panel as it shows: the pinned tabs, then its own, and which is in front. */
export interface WorkspacePanelState {
  browserHome?: string;
  open: boolean;
  view: WorkspaceView;
  swapped: boolean;
  width: number;
  active: string | null;
  floating?: WorkspaceFloating;
  tabs: WorkspaceTab[];
}

/** The chat's place in the strip of the full view. */
export const WORKSPACE_CHAT_TAB = "chat";
export const NEW_TAB_TITLE = "Nuova scheda";
/** A File tab with no document yet: the tree with its filter in focus. */
export const OPEN_FILE_TITLE = "Apri file";
/** What each tool is called, and the title of a tab opened on it (a new browser
 * tab and an empty File tab have titles of their own). */
export const WORKSPACE_TOOL_LABELS: Record<WorkspaceToolType, string> = {
  browser: "Browser",
  review: "Revisione",
  files: "File",
  chat: "Chat laterale",
  voice: "Voce",
  canvas: "Canvas",
  page: "Pagina",
  agents: "Subagenti",
  media: "Media",
  widgets: "Widget",
  device: "Dispositivo",
  artifacts: "Artefatti",
  terminal: "Terminale",
  app: "App",
};
const toolTitle = (tool: WorkspaceToolType) =>
  tool === "browser"
    ? NEW_TAB_TITLE
    : tool === "files"
      ? OPEN_FILE_TITLE
      : WORKSPACE_TOOL_LABELS[tool];
/** A Subagenti tab on their list; on one of them, it takes its name. */
const AGENTS_TITLE = WORKSPACE_TOOL_LABELS.agents;
/** A browser tab that has not gone anywhere yet: the "Nuova scheda" page. Not a virgin tab:
 * a saved address waiting to be opened again has no page either (`workspaceFromSaved`). */
export const isNewTab = (tab: WorkspaceTab) =>
  tab.type === "browser" && !tab.browser?.tabId;
/** What a virgin tab still is: a browser tab with nothing in it, its own, named as «+» named it. */
const blankShape = (tab: WorkspaceTab) =>
  tab.type === "browser" &&
  !tab.pinned &&
  !tab.browser &&
  !tab.chat &&
  !tab.agents &&
  !tab.spazio &&
  !tab.app &&
  !tab.canvas &&
  !tab.file &&
  !tab.review &&
  !tab.tool &&
  !tab.device &&
  !tab.artifacts &&
  tab.title === NEW_TAB_TITLE;
/** A tab «+» made that has served nothing yet: the one a hide discards (see `virgin`). */
export const isVirginTab = (tab: WorkspaceTab) => tab.virgin === true && blankShape(tab);
/** A real tab: one that served, the one a panel comes back to (`lastReal`). */
const isRealTab = (tab: WorkspaceTab | undefined) => !!tab && !isVirginTab(tab);
/** The mark taken from every tab that is no longer blank: whatever gave it content, the
 * tab is real from then on (the same object for the tabs that did not change). */
function unvirgin(doc: WorkspaceDoc): WorkspaceDoc {
  if (doc.tabs.some((t) => t.virgin && !blankShape(t)))
    doc = {
      ...doc,
      tabs: doc.tabs.map((t) => {
        if (!t.virgin || blankShape(t)) return t;
        const { virgin: _, ...rest } = t;
        return rest;
      }),
    };
  return tidyLastReal(doc);
}
/** `lastReal` kept only where it means something: while the tab in front is not real, and only
 * for a real tab still there (a page that came into a virgin tab in front made it real). */
function tidyLastReal(doc: WorkspaceDoc): WorkspaceDoc {
  const real = (id: string | null | undefined) => !!id && isRealTab(doc.tabs.find((t) => t.id === id));
  const stale = Object.entries(doc.layouts).filter(
    ([, l]) => l.lastReal !== undefined && (real(l.active) || !real(l.lastReal)),
  );
  if (!stale.length) return doc;
  const layouts = { ...doc.layouts };
  for (const [owner, layout] of stale) {
    const { lastReal: _, ...rest } = layout;
    layouts[owner] = rest;
  }
  return { ...doc, layouts };
}
/** A File tab that shows no document: the one the first file replaces. */
export const isOpenFileTab = (tab: WorkspaceTab) =>
  tab.type === "files" && !tab.file;
const fileTitle = (path: string) =>
  (path.replace(/\/+$/, "").split("/").at(-1) || path).slice(0, 200);
const clip = (title: string) => title.slice(0, 200);
/** Optional fields left undefined would survive in memory and differ from
 * what a reload parses, so they are dropped. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as T;
}
const CLOSED: WorkspaceLayout = { open: false, view: "side", active: null };
export const emptyWorkspace = (): WorkspaceDoc => ({
  swapped: false,
  width: 474,
  layouts: {},
  tabs: [],
});

const id = z.string().min(1).max(64);
const owner = z.string().min(1).max(64);
const view = z.enum(["side", "full"]);
const text = z.string().max(10_000);
const tool = z.enum([
  "voice",
  "canvas",
  "browser",
  "agents",
  "media",
  "widgets",
  "device",
  "terminal",
  "review",
  "files",
  "chat",
  "page",
  "app",
  "artifacts",
]);
/** A page of the browser, as `browser.sync` reads it. */
const browserPageSchema = z.object({
  id,
  conversationId: id,
  url: z.string().max(8192),
  title: z.string().max(200),
  /** The page that opened it (a popup, a link in a new window). */
  openerId: id.optional(),
  /** An agent is driving it. */
  controlled: z.boolean().optional(),
  /** Delivery 3: opened from a window elsewhere («Apri» a server of the chat): it joins the strip, never comes forward here. */
  quiet: z.boolean().optional(),
});
export type WorkspaceBrowserPage = z.infer<typeof browserPageSchema>;
/**
 * One change to the workspace, as a page asks for it. Each names what it acts on:
 * `owner` is the chat whose panel changes (a conversation's id or "new"), never
 * "the chat in front", which is each page's own. A tab an op may create has its
 * id in the op (`id`), so the core makes the same tab the page already shows; a
 * time is in the op (`at`) for the same reason. `tabId` is a tab that exists.
 */
export const workspaceOpSchema = z.discriminatedUnion("type", [
  /** A chat comes in front: it was used now, and a pinned tab in front of the
   * chat it replaces stays in front, in that view: it is pinned to the screen. */
  z.object({
    type: z.literal("focus"),
    owner,
    at: z.number().int().nonnegative(),
    pinned: z.object({ tabId: id, view }).optional(),
  }),
  /** The new chat's first message started a chat: the new chat's tabs are its. `from` is the
   * new chat it was written in, when that is not "new": the native shell keeps several, the
   * Panoramica's "+" making one each time ("new:<n>"). */
  z.object({ type: z.literal("draft.adopt"), conversationId: owner, from: owner.optional(), at: z.number().int().nonnegative() }),
  /** Chats gone for good (a deleted Bot): their tabs go, except pages still open. */
  z.object({ type: z.literal("forget"), owners: z.array(owner).max(500) }),
  /** A "Nuova scheda" in front of the chat's panel. */
  z.object({ type: z.literal("tab.new"), owner, id, view: view.optional() }),
  /** One tab in front in the chosen view (a row of "Schede aperte"). */
  z.object({ type: z.literal("tab.show"), owner, tabId: id, view, takeDraftFile: z.literal(true).optional() }),
  /** A tab in front, or "chat" (the chat tab of the full view). */
  z.object({ type: z.literal("tab.select"), owner, tabId: id }),
  /** A tab closed, a pinned one in every panel: the tab before it comes in front. */
  z.object({ type: z.literal("tab.close"), owner, tabId: id }),
  /** A tab dragged to another's place in the chat's strip. */
  z.object({ type: z.literal("tab.move"), owner, from: id, to: id }),
  z.object({ type: z.literal("tab.rename"), tabId: id, title: text }),
  /** "Fissa scheda" and its undoing. */
  z.object({ type: z.literal("tab.pin"), tabId: id, pinned: z.boolean() }),
  /** The tabs beside the chat again, a new one if there are none. */
  z.object({ type: z.literal("tabs.show"), owner, id }),
  /** "Nascondi schede": the chat alone, the tabs kept behind the counter, but the chat's virgin
   * tabs, which go. `keep`: tabs the window is still opening something in (an address typed in
   * a new tab, its page not come yet), kept whatever they look like. Older cores drop the key
   * and discard nothing. */
  z.object({ type: z.literal("tabs.hide"), owner, keep: z.array(id).max(500).optional() }),
  /** The whole window for the tabs (a new one if there are none), or beside the chat. */
  z.object({ type: z.literal("view.set"), owner, view, id }),
  /** A tool in a tab: in place of the new tab `tabId`, or in a tab of its own. */
  z.object({ type: z.literal("tool.open"), owner, tool, id, tabId: id.optional() }),
  /** The chat's latest tab of a tool in front, or a new one. */
  z.object({ type: z.literal("tool.show"), owner, tool, id }),
  /** A side chat in a tab of its own, in place of the new tab `tabId` if given. */
  z.strictObject({ type: z.literal("voice.open"), owner, voice: workspaceVoiceSchema, id, tabId: id.optional() }),
  z.object({ type: z.literal("chat.open"), owner, conversationId: id, title: text, id, tabId: id.optional() }),
  /** A file in a File tab, as Codex opens them (see `openFile`). */
  z.object({
    type: z.literal("file.open"),
    owner,
    path: z.string().min(1).max(4096),
    cwd: z.string().min(1).max(4096).optional(),
    preview: z.boolean(),
    id,
    tabId: id.optional(),
  }),
  /** A preview File tab becomes a plain one. */
  z.object({ type: z.literal("file.keep"), tabId: id }),
  z.object({ type: z.literal("review.open"), owner, review: reviewTabSchema, id, tabId: id.optional() }),
  /** What a Revisione tab compares: a field given is set, null clears it, absent keeps it. */
  z.object({
    type: z.literal("review.scope"),
    tabId: id,
    review: z.object({
      scope: reviewTabSchema.shape.scope.optional(),
      runId: reviewTabSchema.shape.runId.unwrap().nullable().optional(),
      base: reviewTabSchema.shape.base.unwrap().nullable().optional(),
      path: reviewTabSchema.shape.path.unwrap().nullable().optional(),
    }),
  }),
  /** Subagenti in front on one execution (or their list, null), reusing the
   * chat's tabs; `name` is the execution's, as the page knows it. */
  z.object({ type: z.literal("agents.show"), owner, executionId: z.string().min(1).max(256).nullable(), name: text.optional(), id }),
  /** What one Subagenti tab shows. */
  z.object({ type: z.literal("agents.set"), tabId: id, executionId: z.string().min(1).max(256).nullable(), name: text.optional() }),
  /** An artifact in front: in the tab showing it, else the chat's latest canvas tab, else a new one. */
  z.object({ type: z.literal("canvas.show"), owner, artifactId: id, page: z.string().max(120).optional(), id }),
  /** The artifact a canvas tab shows. */
  z.object({ type: z.literal("canvas.set"), tabId: id, artifactId: id, page: z.string().max(120).optional() }),
  /** A Spazio page in a Pagina tab: the one showing it, else a new one. */
  z.object({ type: z.literal("spazio.show"), owner, pageId: id, title: text, id }),
  /** What a Pagina tab shows: a page, or (null) the list to pick one from. */
  z.object({ type: z.literal("spazio.set"), tabId: id, pageId: id.nullable(), title: text }),
  /** An app's page in a tab: the one showing it, else a new one (in place of the new tab `tabId`). */
  z.object({
    type: z.literal("app.show"),
    owner,
    app: appViewTargetSchema,
    title: text,
    id,
    tabId: id.optional(),
    /** Its global entrypoint: the whole window. */
    full: z.boolean().optional(),
  }),
  /**
   * The tab of a browser page in front (a card of the picture-in-picture). `take`: a page
   * whose tab is in another chat's panel (one a chat started under `owner` drives) is moved
   * to `owner`'s panel first, so the person sees it without leaving the chat they are on.
   */
  z.object({ type: z.literal("page.show"), owner, pageId: id, take: z.boolean().optional() }),
  /** A new tab's browser profile: a chat's, or (`home`) the one of pages opened with no chat. */
  z.object({ type: z.literal("browser.own"), tabId: id, conversationId: id, home: z.boolean() }),
  /**
   * The browser's pages, as they are now: each finds its tab or gets one, closed
   * ones lose theirs. `scope` is the chat in front of the page that saw them, and
   * `first` says this is that page's first look since it loaded.
   */
  z.object({ type: z.literal("browser.sync"), scope: owner, first: z.boolean(), pages: z.array(browserPageSchema).max(500) }),
  /** A chat's activity summary pinned open, or not: each chat its own. */
  z.object({ type: z.literal("activity.set"), owner, open: z.boolean() }),
  /** The chat and the tabs change sides. */
  z.object({ type: z.literal("swapped.set"), swapped: z.boolean() }),
  z.object({ type: z.literal("width.set"), width: z.number() }),
  z.object({
    type: z.literal("floating.set"),
    floating: z.object({
      anchor: z.enum(["center", "right"]),
      width: z.number(),
      height: z.number(),
      minimized: z.boolean(),
    }),
  }),
]);
export type WorkspaceOp = z.infer<typeof workspaceOpSchema>;

/** A chat's panel: the pinned tabs, then its own, and the tab in front. A panel
 * with nothing to show is closed; a tab in front that is gone gives way to the
 * last one. */
export function workspacePanel(doc: WorkspaceDoc, owner: string): WorkspacePanelState {
  const tabs = [
    ...doc.tabs.filter((t) => t.pinned),
    ...doc.tabs.filter((t) => !t.pinned && t.owner === owner),
  ];
  const layout = doc.layouts[owner] ?? CLOSED,
    open = !!tabs.length && layout.open,
    view = tabs.length && layout.view === "full" ? "full" : "side",
    last = tabs.at(-1)?.id ?? null;
  const active =
    layout.active === WORKSPACE_CHAT_TAB
      ? open && view === "full"
        ? WORKSPACE_CHAT_TAB
        : last
      : tabs.some((t) => t.id === layout.active)
        ? layout.active
        : last;
  return compact({
    browserHome: doc.browserHome,
    open,
    view,
    swapped: doc.swapped,
    width: doc.width,
    active,
    floating: doc.floating,
    tabs,
  });
}

/** The chat whose panel shows a conversation's pages and canvases: its own,
 * or, for a side chat, the chat whose tab holds it. `scope` is the chat in
 * front of the page asking, whose own panel wins. */
export function workspaceOwnerOf(
  doc: WorkspaceDoc,
  scope: string,
  conversationId: string,
  tabs = doc.tabs,
) {
  if (conversationId === doc.browserHome) return WORKSPACE_NEW_CHAT;
  if (conversationId === scope) return conversationId;
  return (
    tabs.find((t) => t.chat?.conversationId === conversationId)?.owner ??
    conversationId
  );
}

/** Panels left with nothing to show close, as when their last tab closes; a
 * closed panel with no tab of its own is forgotten, but the one of `keep`, the
 * chat the change was for. */
function settle(doc: WorkspaceDoc, keep?: string): WorkspaceDoc {
  const pinned = doc.tabs.some((t) => t.pinned),
    owned = new Set(doc.tabs.map((t) => t.owner));
  let changed = false;
  const layouts: Record<string, WorkspaceLayout> = {};
  for (const [owner, layout] of Object.entries(doc.layouts)) {
    const own = owned.has(owner),
      // A chat with no tabs keeps its layout while its summary is pinned open.
      held = owner === keep || !!layout.activity;
    if (!own && !pinned) {
      if (held) layouts[owner] = compact({ ...CLOSED, used: layout.used, activity: layout.activity });
      changed ||= !held || layout.open || layout.active !== null || layout.view !== "side";
      continue;
    }
    if (!own && !layout.open && !held) {
      changed = true;
      continue;
    }
    layouts[owner] = layout;
  }
  return changed ? { ...doc, layouts } : doc;
}

type Panel = Pick<WorkspacePanelState, "open" | "view" | "active" | "tabs">;
/**
 * Writes a chat's panel back into the list of every chat's tabs: the tabs it
 * showed take their new order in the places they had, closed ones leave, new
 * ones join its chat. The other chats' tabs stay where they were.
 */
function write(doc: WorkspaceDoc, owner: string, next: Panel): WorkspaceDoc {
  const before = workspacePanel(doc, owner),
    shown = new Set(before.tabs.map((t) => t.id)),
    known = new Map(doc.tabs.map((t) => [t.id, t]));
  const incoming = next.tabs.map((t) => {
    const was = known.get(t.id),
      tabOwner = t.owner ?? was?.owner ?? owner,
      pinned = t.pinned ?? was?.pinned;
    // A tab that did not change stays the same object: its body is not rendered again.
    return t.owner === tabOwner && t.pinned === pinned
      ? t
      : compact({ ...t, owner: tabOwner, pinned });
  });
  const ids = new Set(incoming.map((t) => t.id)),
    tabs: WorkspaceTab[] = [];
  let i = 0;
  for (const tab of doc.tabs) {
    if (shown.has(tab.id)) {
      if (i < incoming.length) tabs.push(incoming[i++]!);
    } else if (!ids.has(tab.id)) tabs.push(tab);
  }
  tabs.push(...incoming.slice(i));
  const was = doc.layouts[owner],
    layout = compact({
      open: next.open,
      view: next.view,
      active: next.active,
      used: was?.used,
      activity: was?.activity,
      lastReal: lastRealOf(before.active, was?.lastReal, next.active, tabs),
    });
  const sameTabs =
      tabs.length === doc.tabs.length && tabs.every((t, i) => t === doc.tabs[i]),
    sameLayout =
      !!was &&
      was.open === layout.open &&
      was.view === layout.view &&
      was.active === layout.active &&
      was.lastReal === layout.lastReal;
  if (sameTabs && sameLayout) return doc;
  return {
    ...doc,
    layouts: sameLayout ? doc.layouts : { ...doc.layouts, [owner]: layout },
    tabs: sameTabs ? doc.tabs : tabs,
  };
}

/**
 * The real tab a panel comes back to once `active` is in front (`lastReal`): none to keep while
 * `active` is itself real; else the real tab that was in front (`front`), else the one kept
 * before. Only a tab still there and still real is kept.
 */
function lastRealOf(
  front: string | null,
  kept: string | undefined,
  active: string | null,
  tabs: WorkspaceTab[],
): string | undefined {
  const real = (id: string | null | undefined): id is string =>
    !!id && id !== WORKSPACE_CHAT_TAB && isRealTab(tabs.find((t) => t.id === id));
  if (real(active)) return undefined;
  if (real(front)) return front;
  return real(kept) ? kept : undefined;
}

/** The tab a panel shows again when the one in front is not to be shown (the chat leaving the
 * full view, a tab gone): the last real one if it is still in `tabs`, else none. */
function comeBack(doc: WorkspaceDoc, owner: string, tabs: WorkspaceTab[]): string | undefined {
  const id = doc.layouts[owner]?.lastReal;
  return id && isRealTab(tabs.find((t) => t.id === id)) ? id : undefined;
}

/** Changes one tab wherever it is, in any chat's panel. */
function patch(
  doc: WorkspaceDoc,
  id: string,
  change: (tab: WorkspaceTab) => WorkspaceTab,
): WorkspaceDoc {
  const tab = doc.tabs.find((t) => t.id === id);
  if (!tab) return doc;
  const next = change(tab);
  if (next === tab || JSON.stringify(next) === JSON.stringify(tab)) return doc;
  return { ...doc, tabs: doc.tabs.map((t) => (t.id === id ? next : t)) };
}

/** A Subagenti tab on one execution is named after it; on their list, after the tool. */
function agentsTab(tab: WorkspaceTab, executionId: string | null, name?: string): WorkspaceTab {
  return compact({
    ...tab,
    title: name
      ? clip(name)
      : executionId && tab.agents?.executionId === executionId
        ? tab.title
        : AGENTS_TITLE,
    agents: executionId ? { executionId } : undefined,
  });
}

function openTool(
  doc: WorkspaceDoc,
  owner: string,
  type: WorkspaceToolType,
  id: string,
  tabId?: string,
): WorkspaceDoc {
  const s = workspacePanel(doc, owner),
    name = toolTitle(type),
    target = tabId && s.tabs.find((tab) => tab.id === tabId);
  if (target && isNewTab(target) && type !== "browser")
    return write(doc, owner, {
      ...s,
      open: true,
      active: target.id,
      tabs: s.tabs.map((tab) =>
        tab.id === target.id
          ? compact({ id: tab.id, owner: tab.owner, pinned: tab.pinned, type, title: name })
          : tab,
      ),
    });
  const tab: WorkspaceTab = { id, owner, type, title: name };
  return write(doc, owner, { ...s, open: true, active: tab.id, tabs: [...s.tabs, tab] });
}

function newTab(doc: WorkspaceDoc, owner: string, id: string, view?: WorkspaceView) {
  const s = workspacePanel(doc, owner),
    tab: WorkspaceTab = { id, owner, type: "browser", title: NEW_TAB_TITLE, virgin: true };
  return write(doc, owner, {
    ...s,
    open: true,
    view: view ?? s.view,
    active: tab.id,
    tabs: [...s.tabs, tab],
  });
}

/** The tabs beside the chat: the tab in front stays; the chat of the full view gives its place
 * to the last real tab (`lastReal`), else to the last one. */
function showTabs(doc: WorkspaceDoc, owner: string, id: string) {
  const s = workspacePanel(doc, owner);
  if (!s.tabs.length) return newTab(doc, owner, id, "side");
  return write(doc, owner, {
    ...s,
    open: true,
    view: "side",
    active:
      s.active === WORKSPACE_CHAT_TAB || !s.tabs.some((t) => t.id === s.active)
        ? (comeBack(doc, owner, s.tabs) ?? s.tabs.at(-1)?.id ?? null)
        : s.active,
  });
}

/**
 * «Nascondi schede», one operation: the chat's own virgin tabs go (never a pinned one, another
 * chat's, or one of `keep`), the rest stay behind the counter, and the tab to come back to is in
 * front: the one that was, if it stays; else the last real one; else the one before the gone
 * one's place; else the last. Each discarded tab's page is remembered as closed, so a late
 * `browser.sync` that still names it cannot give it a tab again.
 */
function hideTabs(doc: WorkspaceDoc, owner: string, keep: ReadonlySet<string>) {
  const s = workspacePanel(doc, owner),
    gone = new Set(
      s.tabs.filter((t) => t.owner === owner && isVirginTab(t) && !keep.has(t.id)).map((t) => t.id),
    ),
    tabs = s.tabs.filter((t) => !gone.has(t.id)),
    stays = (id: string | null) => !!id && tabs.some((t) => t.id === id);
  let active: string | null = null;
  if (s.active !== WORKSPACE_CHAT_TAB && stays(s.active)) active = s.active;
  else active = comeBack(doc, owner, tabs) ?? null;
  if (!active && tabs.length) {
    const at = s.tabs.findIndex((t) => t.id === s.active);
    const before = at > 0 ? s.tabs.slice(0, at).reverse().find((t) => !gone.has(t.id)) : undefined;
    active = (before ?? tabs.at(-1))!.id;
  }
  const next = write(doc, owner, tabs.length
    ? { tabs, open: false, view: "side", active }
    : { tabs, open: false, view: "side", active: null });
  if (!gone.size) return next;
  const pages = s.tabs
    .filter((t) => gone.has(t.id))
    .map((t) => t.browser?.tabId ?? t.id);
  const closedPages = [...(doc.closedPages ?? []).filter((p) => !pages.includes(p)), ...pages].slice(-32);
  return { ...next, closedPages };
}

/**
 * Opens a file of the chat's folder in a File tab, as Codex does (design §7):
 * a file already open comes forward; the «Apri file» tab (or an empty new
 * tab) given or in front becomes the file, pinned; otherwise a preview tab
 * shows it, the existing preview tab if there is one, else a new one right
 * after the tab in front. `preview: false` (a double click) opens pinned and
 * pins a preview already showing the path. The tab is the one left in front.
 *
 * `cwd` is the folder the path belongs to, kept with the tab: the chat in
 * front may later be in another folder, and the tab must go on showing
 * (and saving) its own file, not one with the same name elsewhere.
 */
function openFile(doc: WorkspaceDoc, op: Extract<WorkspaceOp, { type: "file.open" }>) {
  const { owner, path, cwd, preview } = op,
    s = workspacePanel(doc, owner),
    name = fileTitle(path),
    file = (previewing: boolean) => compact({ cwd, path, preview: previewing || undefined }),
    open = s.tabs.find(
      (t) => t.type === "files" && t.file?.path === path && t.file.cwd === cwd,
    );
  if (open)
    return write(doc, owner, {
      ...s,
      open: true,
      active: open.id,
      tabs:
        !preview && open.file?.preview
          ? s.tabs.map((t) => (t.id === open.id ? { ...t, file: file(false) } : t))
          : s.tabs,
    });
  const replaceable = (t: WorkspaceTab | undefined) =>
    !!t && (isOpenFileTab(t) || isNewTab(t));
  const given = s.tabs.find((t) => t.id === op.tabId),
    front = s.tabs.find((t) => t.id === s.active && t.owner === owner),
    blank = replaceable(given) ? given : replaceable(front) ? front : undefined;
  // The «Apri file» page was where the file was chosen: it becomes the file
  // with a plain title, whatever a click would open elsewhere.
  if (blank) {
    const tab: WorkspaceTab = compact({
      id: blank.id,
      owner: blank.owner,
      pinned: blank.pinned,
      type: "files" as const,
      title: name,
      file: file(false),
    });
    return write(doc, owner, {
      ...s,
      open: true,
      active: tab.id,
      tabs: s.tabs.map((t) => (t.id === tab.id ? tab : t)),
    });
  }
  const previewTab = preview
    ? s.tabs.find((t) => t.type === "files" && t.file?.preview && t.owner === owner)
    : undefined;
  // In place: the preview slot keeps its position, only its file changes.
  if (previewTab)
    return write(doc, owner, {
      ...s,
      open: true,
      active: previewTab.id,
      tabs: s.tabs.map((t) =>
        t.id === previewTab.id ? { ...t, title: name, file: file(true) } : t,
      ),
    });
  const tab: WorkspaceTab = { id: op.id, owner, type: "files", title: name, file: file(preview) };
  // After the tab in front; the chat of the full view is the strip's first.
  const at =
    s.active === WORKSPACE_CHAT_TAB
      ? 0
      : (() => {
          const index = s.tabs.findIndex((t) => t.id === s.active);
          return index < 0 ? s.tabs.length : index + 1;
        })();
  return write(doc, owner, {
    ...s,
    open: true,
    active: tab.id,
    tabs: [...s.tabs.slice(0, at), tab, ...s.tabs.slice(at)],
  });
}

/**
 * Native pages are peers of the other tabs, never a second strip inside
 * Browser. A page takes the empty tab it was opened from; a page an agent or
 * a popup opens gets a tab of its own in its chat's panel (a side chat's, in
 * the panel holding it), comes forward there, and pops the panel open when
 * that chat is in front. A page moved to another chat ("Usa in questa
 * conversazione") moves its tab with it.
 */
function syncBrowser(doc: WorkspaceDoc, op: Extract<WorkspaceOp, { type: "browser.sync" }>) {
  const { scope, first } = op,
    live = new Set(op.pages.map((page) => page.id)),
    closing = new Set(doc.closedPages ?? []),
    // A page whose tab was closed is the browser's to close, not a tab's to show again.
    pages = op.pages.filter((page) => !closing.has(page.id)),
    closedPages = (doc.closedPages ?? []).filter((page) => live.has(page)),
    ownerOf = (conversationId: string, tabs: WorkspaceTab[]) =>
      workspaceOwnerOf(doc, scope, conversationId, tabs);
  let tabs = doc.tabs.filter((t) => !t.browser?.tabId || live.has(t.browser.tabId));
  let changed = tabs.length !== doc.tabs.length || closedPages.length !== (doc.closedPages ?? []).length;
  const layouts = { ...doc.layouts },
    forward = (owner: string, id: string) => {
      // A page is a real tab: in front, it is the one to come back to (no `lastReal` kept).
      const { lastReal: _, ...was } = layouts[owner] ?? CLOSED;
      layouts[owner] = { ...was, open: true, active: id };
      changed = true;
    };
  for (const page of pages) {
    let index = tabs.findIndex((t) => t.browser?.tabId === page.id);
    // A page opened for a tab under that tab's own id (the shell opens a tab's page so
    // when the core has forgotten which page it showed): that tab, and nothing comes
    // forward. Without this the pages opened for several tabs at once took the tabs
    // in front one after the other, and a tab showed another's page.
    if (index < 0) index = tabs.findIndex((t) => t.id === page.id && t.type === "browser" && !t.browser?.tabId);
    if (index < 0) {
      const opener = page.openerId
        ? tabs.find((t) => t.browser?.tabId === page.openerId)
        : undefined;
      const owner = opener?.owner ?? ownerOf(page.conversationId, tabs);
      const available = (t: WorkspaceTab) =>
        t.type === "browser" &&
        !t.browser?.tabId &&
        (t.browser?.conversationId === page.conversationId ||
          (!t.browser && t.owner === owner));
      index = tabs.findIndex((t) => t.id === layouts[owner]?.active && available(t));
      if (index < 0) index = tabs.findIndex((t) => t.id === layouts[scope]?.active && available(t));
      // Else an empty tab of its chat or of the strip in view: one left in another
      // chat's panel would hide the page, and a tab waiting to reopen its own is not free.
      if (index < 0)
        index = tabs.findIndex(
          (t) =>
            available(t) &&
            (t.owner === owner || t.owner === scope || t.pinned) &&
            (!t.browser?.url || t.browser.url.split("#")[0] === page.url.split("#")[0]),
        );
      const created = index < 0;
      if (created) {
        index = tabs.length;
        // A popup of a pinned page is pinned too: a sign-in window nobody can
        // see would leave that page waiting for ever.
        tabs = [
          ...tabs,
          compact({ id: page.id, owner, pinned: opener?.pinned, type: "browser" as const, title: "" }),
        ];
      }
      changed = true;
      const tab = tabs[index]!,
        layoutOf = (key: string) => workspacePanel({ ...doc, tabs, layouts }, key);
      // An agent's page joins the strip without opening the panel: the person
      // follows it in the picture-in-picture (pip/), over the chat. A popup
      // still comes forward over a page the person is looking at.
      const looking = (key: string) => {
        const layout = layoutOf(key);
        return layout.open && layout.active === opener?.id;
      };
      // Delivery 3: a tab opened from a window elsewhere: this Computer's own panel does not move.
      if (page.quiet) {
        // nothing comes forward
      } else if (page.controlled) {
        if (opener && looking(scope) && (tab.pinned || tab.owner === scope)) forward(scope, tab.id);
        else if (opener && looking(tab.owner!)) forward(tab.owner!, tab.id);
      }
      // A popup comes forward over the page that opened it.
      else if (opener && layoutOf(scope).active === opener.id && (tab.pinned || tab.owner === scope))
        forward(scope, tab.id);
      else if (opener && layoutOf(tab.owner!).active === opener.id)
        forward(tab.owner!, tab.id);
      else if (tab.owner === scope && ownerOf(page.conversationId, tabs) === scope)
        forward(scope, tab.id);
      // After a reload the pages already open find their tabs again; only the
      // chat in front changes its panel for them.
      else if (created && !first) forward(tab.owner!, tab.id);
    }
    const tab = tabs[index]!,
      was = tab.browser?.conversationId,
      next = compact({
        ...tab,
        owner:
          was && was !== page.conversationId
            ? ownerOf(page.conversationId, tabs)
            : tab.owner,
        title: clip(page.url === "about:blank" ? NEW_TAB_TITLE : page.title),
        browser: compact({
          tabId: page.id,
          conversationId: page.conversationId,
          url: /^https?:/.test(page.url) ? page.url.slice(0, 8192) : undefined,
        }),
      });
    if (JSON.stringify(next) !== JSON.stringify(tab)) {
      tabs = tabs.map((t, i) => (i === index ? next : t));
      changed = true;
    }
  }
  // The pages closed from here too: with the last tab gone the chat has the
  // window again, as when the last tab closes in the strip (settle).
  return changed ? compact({ ...doc, layouts, tabs, closedPages: closedPages.length ? closedPages : undefined }) : doc;
}

function reduce(doc: WorkspaceDoc, op: WorkspaceOp): WorkspaceDoc {
  // The tab an op makes is named in it: there already, the op was applied (a page that
  // reconnected replays a batch the core's snapshot already holds), and it is not again.
  if ("id" in op && typeof op.id === "string" && doc.tabs.some((t) => t.id === op.id)) return doc;
  switch (op.type) {
    case "focus": {
      const front = op.pinned
          ? doc.tabs.find((t) => t.id === op.pinned!.tabId && t.pinned)
          : undefined,
        next: WorkspaceLayout = front
          ? compact({ open: true, view: op.pinned!.view, active: front.id, used: op.at, activity: doc.layouts[op.owner]?.activity })
          : { ...(doc.layouts[op.owner] ?? CLOSED), used: op.at };
      return { ...doc, layouts: { ...doc.layouts, [op.owner]: next } };
    }
    case "draft.adopt": {
      // Tabs an agent already opened for the chat stay after the draft's.
      const from = op.from ?? WORKSPACE_NEW_CHAT,
        draft = doc.layouts[from],
        theirs = doc.layouts[op.conversationId];
      if (!draft && !doc.tabs.some((t) => t.owner === from)) return doc;
      const layouts = { ...doc.layouts };
      delete layouts[from];
      if (draft && (draft.open || !theirs))
        layouts[op.conversationId] = { ...draft, used: op.at };
      return {
        ...doc,
        layouts,
        tabs: doc.tabs.map((t) =>
          t.owner === from ? { ...t, owner: op.conversationId } : t,
        ),
      };
    }
    case "forget": {
      // Pages still open are closed by the browser, and the next sync removes them.
      const gone = new Set(op.owners);
      gone.delete(WORKSPACE_NEW_CHAT);
      if (
        !doc.tabs.some((t) => gone.has(t.owner!) && !t.browser?.tabId) &&
        !Object.keys(doc.layouts).some((owner) => gone.has(owner))
      )
        return doc;
      return {
        ...doc,
        layouts: Object.fromEntries(
          Object.entries(doc.layouts).filter(([owner]) => !gone.has(owner)),
        ),
        tabs: doc.tabs.filter((t) => !gone.has(t.owner!) || !!t.browser?.tabId),
      };
    }
    case "tab.new":
      return newTab(doc, op.owner, op.id, op.view);
    case "tab.show": {
      // A quit report may point at a File tab in an unsubmitted new chat. Keep its
      // surface (and editor) when the person asks to see it in the latest local chat.
      if (op.takeDraftFile) {
        const tab = doc.tabs.find(t => t.id === op.tabId && t.type === "files");
        if (tab && tab.owner !== op.owner && !tab.pinned &&
            (!tab.owner || tab.owner === WORKSPACE_NEW_CHAT || tab.owner.startsWith("new:"))) {
          doc = { ...doc, tabs: doc.tabs.map(t => t === tab ? { ...t, owner: op.owner } : t) };
        }
      }
      const s = workspacePanel(doc, op.owner);
      if (!s.tabs.some((t) => t.id === op.tabId)) return doc;
      return write(doc, op.owner, { ...s, open: true, view: op.view, active: op.tabId });
    }
    case "tab.select": {
      const s = workspacePanel(doc, op.owner);
      if (op.tabId === WORKSPACE_CHAT_TAB && s.view !== "full") return doc;
      return write(doc, op.owner, { ...s, active: op.tabId });
    }
    case "tab.close": {
      const s = workspacePanel(doc, op.owner),
        index = s.tabs.findIndex((tab) => tab.id === op.tabId);
      if (index < 0) return doc;
      const tabs = s.tabs.filter((tab) => tab.id !== op.tabId),
        closing = s.tabs[index]!,
        // A browser tab not yet given its page by a sync has it under its own id (the shell
        // opens a tab's page so: restored, or opened from its row).
        page = closing.browser?.tabId ?? (closing.type === "browser" ? closing.id : undefined),
        closed = (next: WorkspaceDoc) =>
          page ? { ...next, closedPages: [...(doc.closedPages ?? []).filter((p) => p !== page), page].slice(-32) } : next;
      // The last tab gone: the chat has the window again.
      if (!tabs.length)
        return closed(write(doc, op.owner, { tabs, open: false, view: "side", active: null }));
      return closed(
        write(doc, op.owner, {
          ...s,
          tabs,
          active:
            s.active === op.tabId ? (tabs[Math.max(0, index - 1)]?.id ?? null) : s.active,
        }),
      );
    }
    case "tab.move": {
      // Pinned tabs stay ahead of the chat's own.
      const s = workspacePanel(doc, op.owner),
        tabs = [...s.tabs],
        a = tabs.findIndex((tab) => tab.id === op.from),
        b = tabs.findIndex((tab) => tab.id === op.to);
      if (a < 0 || b < 0 || a === b || !!tabs[a]!.pinned !== !!tabs[b]!.pinned) return doc;
      tabs.splice(b, 0, ...tabs.splice(a, 1));
      return write(doc, op.owner, { ...s, tabs });
    }
    case "tab.rename":
      return patch(doc, op.tabId, (tab) =>
        tab.title === clip(op.title) ? tab : { ...tab, title: clip(op.title) },
      );
    case "tab.pin": {
      // Pinned, it shows in every chat's panel, after the other pinned ones, and
      // stays its owner's. A preview File tab is kept: the next file would replace it.
      const tab = doc.tabs.find((t) => t.id === op.tabId);
      if (!tab || !!tab.pinned === op.pinned) return doc;
      const next = compact({
        ...tab,
        pinned: op.pinned || undefined,
        file:
          op.pinned && tab.file?.preview
            ? compact({ ...tab.file, preview: undefined })
            : tab.file,
      });
      let tabs = doc.tabs.filter((t) => t.id !== op.tabId);
      if (op.pinned) {
        const at = tabs.findLastIndex((t) => t.pinned) + 1;
        tabs = [...tabs.slice(0, at), next, ...tabs.slice(at)];
      } else tabs = doc.tabs.map((t) => (t.id === op.tabId ? next : t));
      return { ...doc, tabs };
    }
    case "tabs.show":
      return showTabs(doc, op.owner, op.id);
    case "tabs.hide":
      return hideTabs(doc, op.owner, new Set(op.keep ?? []));
    case "view.set": {
      if (op.view === "side") return showTabs(doc, op.owner, op.id);
      const s = workspacePanel(doc, op.owner);
      if (!s.tabs.length) return newTab(doc, op.owner, op.id, "full");
      return write(doc, op.owner, {
        ...s,
        open: true,
        view: "full",
        active: s.tabs.some((t) => t.id === s.active)
          ? s.active
          : (comeBack(doc, op.owner, s.tabs) ?? s.tabs.at(-1)?.id ?? null),
      });
    }
    case "tool.open":
      return openTool(doc, op.owner, op.tool, op.id, op.tabId);
    case "tool.show": {
      // A pinned tab of another chat shows that chat's things, so it is not one.
      const s = workspacePanel(doc, op.owner),
        existing = s.tabs.findLast((tab) => tab.type === op.tool && tab.owner === op.owner);
      if (!existing) return openTool(doc, op.owner, op.tool, op.id);
      return write(doc, op.owner, { ...s, open: true, active: existing.id });
    }
    case "voice.open": {
      const s = workspacePanel(doc, op.owner);
      const existing = s.tabs.find(t => t.type === "voice" && t.voice?.callId === op.voice.callId && t.voice?.linkedChatId === op.voice.linkedChatId);
      const blank = s.tabs.find(t => t.id === op.tabId && isNewTab(t));
      const target = existing ?? blank;
      const tab: WorkspaceTab = compact({
        id: target?.id ?? op.id, owner: target?.owner ?? op.owner, pinned: target?.pinned,
        type: "voice" as const, voice: op.voice, title: WORKSPACE_TOOL_LABELS.voice,
      });
      return write(doc, op.owner, { ...s, open: true, active: tab.id,
        tabs: target ? s.tabs.map(t => t.id === target.id ? tab : t) : [...s.tabs, tab] });
    }
    case "chat.open": {
      const s = workspacePanel(doc, op.owner),
        existing = s.tabs.find((tab) => tab.chat?.conversationId === op.conversationId);
      if (existing) return write(doc, op.owner, { ...s, open: true, active: existing.id });
      const target = op.tabId ? s.tabs.find((tab) => tab.id === op.tabId) : undefined,
        replace = !!target && isNewTab(target);
      const tab: WorkspaceTab = compact({
        id: replace ? target!.id : op.id,
        owner: replace ? target!.owner : op.owner,
        pinned: replace ? target!.pinned : undefined,
        type: "chat" as const,
        title: clip(op.title),
        chat: { conversationId: op.conversationId },
      });
      return write(doc, op.owner, {
        ...s,
        open: true,
        active: tab.id,
        tabs: replace ? s.tabs.map((t) => (t.id === tab.id ? tab : t)) : [...s.tabs, tab],
      });
    }
    case "file.open":
      return openFile(doc, op);
    case "file.keep":
      return patch(doc, op.tabId, (tab) =>
        tab.file?.preview
          ? { ...tab, file: compact({ ...tab.file, preview: undefined }) }
          : tab,
      );
    case "review.open": {
      // The tab given if it is an empty new tab, else the chat's latest Revisione tab, else a new one.
      const s = workspacePanel(doc, op.owner),
        given = s.tabs.find((t) => t.id === op.tabId),
        target =
          given && (isNewTab(given) || given.type === "review")
            ? given
            : s.tabs.findLast((t) => t.type === "review" && t.owner === op.owner),
        review = compact({ ...op.review });
      if (target)
        return write(doc, op.owner, {
          ...s,
          open: true,
          active: target.id,
          tabs: s.tabs.map((t) =>
            t.id === target.id
              ? t.type === "review"
                ? { ...t, review }
                : compact({
                    id: t.id,
                    owner: t.owner,
                    pinned: t.pinned,
                    type: "review" as const,
                    title: WORKSPACE_TOOL_LABELS.review,
                    review,
                  })
              : t,
          ),
        });
      const tab: WorkspaceTab = {
        id: op.id,
        owner: op.owner,
        type: "review",
        title: WORKSPACE_TOOL_LABELS.review,
        review,
      };
      return write(doc, op.owner, { ...s, open: true, active: tab.id, tabs: [...s.tabs, tab] });
    }
    case "review.scope":
      // A base chosen for "Ramo" survives a trip to "Ultimo turno".
      return patch(doc, op.tabId, (tab) => {
        if (tab.type !== "review") return tab;
        const given = Object.fromEntries(
          Object.entries(op.review)
            .filter(([, v]) => v !== undefined)
            .map(([k, v]) => [k, v ?? undefined]),
        );
        const next = compact({ ...tab.review, ...given });
        if (!next.scope || JSON.stringify(next) === JSON.stringify(tab.review ?? null))
          return tab;
        return { ...tab, review: next as NonNullable<WorkspaceTab["review"]> };
      });
    case "agents.show": {
      // One tab per destination, as on a paired Computer. Reusing the
      // list for a lane used to destroy its scroll and its Panoramica tile.
      const s = workspacePanel(doc, op.owner),
        showing = s.tabs.filter((t) => t.type === "agents" && t.owner === op.owner && (t.agents?.executionId ?? null) === op.executionId),
        found = showing.find((t) => t.id === s.active) ?? showing.at(-1),
        tab = agentsTab(
          found ?? { id: op.id, owner: op.owner, type: "agents", title: AGENTS_TITLE },
          op.executionId,
          op.name,
        );
      return write(doc, op.owner, {
        ...s,
        open: true,
        active: tab.id,
        tabs: found ? s.tabs.map((t) => (t.id === tab.id ? tab : t)) : [...s.tabs, tab],
      });
    }
    case "agents.set":
      return patch(doc, op.tabId, (tab) =>
        tab.type === "agents" ? agentsTab(tab, op.executionId, op.name) : tab,
      );
    case "canvas.show": {
      // The tab already showing it, else the chat's latest canvas tab, else a new one.
      const s = workspacePanel(doc, op.owner),
        canvas = { artifactId: op.artifactId, page: op.page },
        tab =
          s.tabs.find((t) => t.type === "canvas" && t.canvas?.artifactId === op.artifactId) ??
          s.tabs.findLast((t) => t.type === "canvas" && t.owner === op.owner && !t.pinned);
      if (tab)
        return write(doc, op.owner, {
          ...s,
          open: true,
          active: tab.id,
          tabs: s.tabs.map((t) => (t.id === tab.id ? { ...t, canvas } : t)),
        });
      const created: WorkspaceTab = {
        id: op.id,
        owner: op.owner,
        type: "canvas",
        title: WORKSPACE_TOOL_LABELS.canvas,
        canvas,
      };
      return write(doc, op.owner, { ...s, open: true, active: created.id, tabs: [...s.tabs, created] });
    }
    case "canvas.set":
      return patch(doc, op.tabId, (tab) =>
        tab.canvas?.artifactId === op.artifactId && tab.canvas?.page === op.page
          ? tab
          : { ...tab, canvas: { artifactId: op.artifactId, page: op.page } },
      );
    case "spazio.show": {
      const s = workspacePanel(doc, op.owner),
        tab = s.tabs.find(
          (t) =>
            t.type === "page" &&
            t.spazio?.pageId === op.pageId &&
            (t.owner === op.owner || t.pinned),
        );
      if (tab) return write(doc, op.owner, { ...s, open: true, active: tab.id });
      const created: WorkspaceTab = {
        id: op.id,
        owner: op.owner,
        type: "page",
        title: clip(op.title),
        spazio: { pageId: op.pageId },
      };
      return write(doc, op.owner, { ...s, open: true, active: created.id, tabs: [...s.tabs, created] });
    }
    case "spazio.set":
      return patch(doc, op.tabId, (tab) => {
        const { spazio: _, ...rest } = tab;
        return op.pageId
          ? { ...rest, spazio: { pageId: op.pageId }, title: clip(op.title) }
          : { ...rest, title: clip(op.title) };
      });
    case "app.show": {
      const s = workspacePanel(doc, op.owner),
        same = JSON.stringify(op.app),
        existing = s.tabs.find(
          (tab) => tab.type === "app" && tab.owner === op.owner && JSON.stringify(tab.app) === same,
        ),
        blank = op.tabId ? s.tabs.find((tab) => tab.id === op.tabId) : undefined,
        replacing = !existing && blank && isNewTab(blank) ? blank : undefined,
        created: WorkspaceTab = existing ?? {
          id: replacing?.id ?? op.id,
          owner: op.owner,
          ...(replacing?.pinned ? { pinned: replacing.pinned } : {}),
          type: "app",
          title: clip(op.title),
          app: op.app,
        };
      return write(doc, op.owner, {
        ...s,
        open: true,
        ...(op.full ? { view: "full" as const } : {}),
        active: created.id,
        tabs: existing
          ? s.tabs
          : replacing
            ? s.tabs.map((tab) => (tab.id === replacing.id ? created : tab))
            : [...s.tabs, created],
      });
    }
    case "page.show": {
      let base = doc,
        s = workspacePanel(base, op.owner),
        tab = s.tabs.find((t) => t.browser?.tabId === op.pageId);
      // Given to this panel: the tab changes owner, its page stays its chat's (`browser`), so a
      // later `browser.sync` finds it here and leaves it (it re-owns a tab only when its page
      // moved to another chat). Only this page moves: the started chat's others stay home.
      const there = !tab && op.take ? doc.tabs.find((t) => t.browser?.tabId === op.pageId) : undefined;
      if (there) {
        base = { ...doc, tabs: doc.tabs.map((t) => (t === there ? compact({ ...t, owner: op.owner }) : t)) };
        s = workspacePanel(base, op.owner);
        tab = s.tabs.find((t) => t.browser?.tabId === op.pageId);
      }
      return tab ? write(base, op.owner, { ...s, open: true, active: tab.id }) : doc;
    }
    case "browser.own": {
      // Browsing does not create a chat: the first profile given stays the tab's.
      const tab = doc.tabs.find((t) => t.id === op.tabId);
      if (tab?.browser) return doc;
      return {
        ...doc,
        ...(op.home && !doc.browserHome ? { browserHome: op.conversationId } : {}),
        tabs: doc.tabs.map((t) =>
          t.id === op.tabId ? { ...t, browser: { conversationId: op.conversationId } } : t,
        ),
      };
    }
    case "browser.sync":
      return syncBrowser(doc, op);
    case "activity.set": {
      const was = doc.layouts[op.owner];
      if (!!was?.activity === op.open) return doc;
      return { ...doc, layouts: { ...doc.layouts, [op.owner]: compact({ ...(was ?? CLOSED), activity: op.open || undefined }) } };
    }
    case "swapped.set":
      return doc.swapped === op.swapped ? doc : { ...doc, swapped: op.swapped };
    case "width.set": {
      const width = Math.min(4000, Math.max(160, Math.round(op.width)));
      return doc.width === width ? doc : { ...doc, width };
    }
    case "floating.set": {
      const floating = {
        anchor: op.floating.anchor,
        width: Math.min(8000, Math.max(100, Math.round(op.floating.width))),
        height: Math.min(8000, Math.max(100, Math.round(op.floating.height))),
        minimized: op.floating.minimized,
      };
      return JSON.stringify(doc.floating) === JSON.stringify(floating) ? doc : { ...doc, floating };
    }
  }
}

/** The chat an op is for, whose closed panel survives the change (settle). */
const keepOf = (op: WorkspaceOp) =>
  "owner" in op
    ? op.owner
    : op.type === "draft.adopt"
      ? op.conversationId
      : op.type === "browser.sync"
        ? op.scope
        : undefined;

/** The document after one op: the same object when the op changed nothing. */
export function applyWorkspaceOp(doc: WorkspaceDoc, op: WorkspaceOp): WorkspaceDoc {
  const next = reduce(doc, op);
  return next === doc ? doc : settle(unvirgin(next), keepOf(op));
}

/** Two ops waiting to travel as one: a value set twice keeps the last. */
export function mergeWorkspaceOps(a: WorkspaceOp, b: WorkspaceOp): WorkspaceOp | undefined {
  return a.type === b.type &&
    (b.type === "width.set" || b.type === "floating.set" || b.type === "swapped.set")
    ? b
    : undefined;
}

/**
 * `workspace.json` as the document: tabs from before each chat had its own go
 * to the chat of their page, the rest to the new chat's; "launcher" tabs are
 * new tabs. A page is gone with the run of the app that opened it: its address
 * and title stay, and the tab opens it again when shown.
 */
export function workspaceFromSaved(saved: WorkspaceState | null): WorkspaceDoc {
  if (!saved) return emptyWorkspace();
  const legacy = !saved.layouts,
    home = saved.browserHome;
  const tabs = saved.tabs.map((tab): WorkspaceTab => {
    const owner =
      tab.owner ??
      (tab.browser && tab.browser.conversationId !== home
        ? tab.browser.conversationId
        : WORKSPACE_NEW_CHAT);
    const url = tab.type === "browser" ? tab.browser?.url : undefined;
    // The Widget, Dispositivo and Artefatti tabs, saved as a new tab the older builds read (savedTab).
    const tool = tab.type === "launcher" ? savedTool(tab) : undefined;
    const { tool: _tool, device: _device, artifacts: _artifacts, ...plain } = tab;
    if (tool) {
      const { browser: _browser, ...rest } = plain;
      return { ...rest, owner, type: tool, title: WORKSPACE_TOOL_LABELS[tool] };
    }
    // A tool this build does not know (a newer build's): a new tab.
    return tab.type === "browser" || tab.type === "launcher"
      ? compact({
          ...plain,
          owner,
          type: "browser" as const,
          title: url ? tab.title : NEW_TAB_TITLE,
          browser:
            tab.type === "browser" && tab.browser
              ? compact({ conversationId: tab.browser.conversationId, url })
              : undefined,
        })
      : { ...tab, owner };
  });
  return settle(
    unvirgin(compact({
      browserHome: home,
      swapped: saved.swapped ?? false,
      width: saved.width,
      floating: saved.floating,
      layouts: legacy
        ? {
            [WORKSPACE_NEW_CHAT]: {
              open: saved.open,
              view: saved.view ?? "side",
              active: saved.active,
            },
          }
        : saved.layouts!,
      tabs,
    })),
  );
}

/** What `workspace.json` keeps: the document, and the new chat's panel repeated
 * where saves from before `layouts` had the only one. */
export function workspaceToSaved(doc: WorkspaceDoc): WorkspaceState {
  const draft = doc.layouts[WORKSPACE_NEW_CHAT] ?? CLOSED;
  return compact({
    browserHome: doc.browserHome,
    open: draft.open,
    view: draft.view,
    swapped: doc.swapped,
    width: doc.width,
    active: draft.active,
    floating: doc.floating,
    layouts: doc.layouts,
    tabs: doc.tabs.slice(-WORKSPACE_MAX_TABS).map((tab) => savedTab(tab) as WorkspaceTab),
  });
}

/** Past the cap, the tabs of the chats unused longest go first, down to 90% of
 * it (never the pinned ones, nor the new chat's). The chat in front of a page
 * was used last, so it goes last. */
export function pruneWorkspace(doc: WorkspaceDoc): WorkspaceDoc {
  const { tabs, layouts } = doc;
  if (tabs.length <= WORKSPACE_MAX_TABS) return doc;
  // The chats whose tabs came last just acted (the chat in front among them, whose layout
  // may have lost its `used` while it had no tab): never theirs.
  const acting = new Set(tabs.slice(-20).map((t) => t.owner));
  const oldest = [...new Set(tabs.filter((t) => !t.pinned).map((t) => t.owner!))]
    .filter((owner) => owner !== WORKSPACE_NEW_CHAT && !acting.has(owner))
    .sort((a, b) => (layouts[a]?.used ?? 0) - (layouts[b]?.used ?? 0));
  const dropped = new Set<string>();
  let count = tabs.length;
  for (const owner of oldest) {
    if (count <= WORKSPACE_MAX_TABS * 0.9) break;
    dropped.add(owner);
    count -= tabs.filter((t) => !t.pinned && t.owner === owner).length;
  }
  return {
    ...doc,
    tabs: tabs.filter((t) => t.pinned || !dropped.has(t.owner!)),
    layouts: Object.fromEntries(
      Object.entries(layouts).filter(([owner]) => !dropped.has(owner)),
    ),
  };
}
