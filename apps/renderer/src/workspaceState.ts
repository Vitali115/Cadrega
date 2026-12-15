import { inOtherWindow } from "./inWindow";
import { t } from "./i18n";
import { Cell, Client, Replica, sameJson } from "@cadrega/client";
import type {
  BrowserState,
  BrowserTab,
} from "../../../packages/contracts/src/browser";
import {
  NEW_TAB_TITLE,
  OPEN_FILE_TITLE,
  WORKSPACE_CHAT_TAB,
  WORKSPACE_NEW_CHAT,
  WORKSPACE_TOOL_LABELS,
  applyWorkspaceOp,
  emptyWorkspace,
  isNewTab,
  mergeWorkspaceOps,
  workspaceOwnerOf,
  workspacePanel,
  type WorkspaceDoc,
  type WorkspaceOp,
  type WorkspacePanelState,
  type WorkspaceTab,
  type WorkspaceToolType,
  type WorkspaceView,
} from "@cadrega/contracts";
import type { FloatingGeometry } from "./floatingGeometry";
import { executionName } from "../../../packages/client/src/work-log";

export type { WorkspaceTab, WorkspaceView };
export type ToolType = WorkspaceToolType;
/** The panel of the chat in front: its own tabs after the pinned ones, and
 * whether it shows, how, and which tab is in front. */
export type PanelState = WorkspacePanelState;
/** The new chat's page: its tabs pass to the chat its first message starts. */
export const NEW_CHAT = WORKSPACE_NEW_CHAT;
/** A new chat's page: "new", or one of the native shell's others ("new:<n>", each made by the
 * Panoramica's "+" and kept until it is closed or a chat starts in it; docs/shell.md). */
export const isDraft = (id: string) => id === NEW_CHAT || id.startsWith(`${NEW_CHAT}:`);
/** Localized display label for a workspace tool tab. */
export function toolLabel(type: ToolType): string {
  switch (type) {
    case "browser":
      return t("workspace.state.tool.browser");
    case "review":
      return t("workspace.state.tool.review");
    case "files":
      return t("workspace.state.tool.files");
    case "chat":
      return t("workspace.state.tool.chat");
    case "voice":
      return t("workspace.state.tool.voice");
    case "canvas":
      return t("workspace.state.tool.canvas");
    case "page":
      return t("workspace.state.tool.page");
    case "agents":
      return t("workspace.state.tool.agents");
    case "media":
      return t("workspace.state.tool.media");
    case "widgets":
      return t("workspace.state.tool.widgets");
    case "artifacts":
      return t("workspace.state.tool.artifacts");
    case "device":
      return t("workspace.state.tool.device");
    case "terminal":
      return t("workspace.state.tool.terminal");
    case "app":
      return t("workspace.state.tool.app");
  }
}
/** Display title of a tab in the strip, menus and previews: localizes built-in default titles. */
export function tabTitle(tab: WorkspaceTab) {
  if (tab.type === "browser")
    return !tab.title || (isNewTab(tab) && tab.title === NEW_TAB_TITLE)
      ? t("workspace.panel.newTab")
      : tab.title;
  if (tab.type === "launcher")
    return !tab.title || tab.title === NEW_TAB_TITLE
      ? t("workspace.panel.newTab")
      : tab.title;
  if (tab.type === "files")
    return !tab.file && tab.title === OPEN_FILE_TITLE
      ? t("workspace.panel.openFile")
      : !tab.file && tab.title === WORKSPACE_TOOL_LABELS.files
        ? toolLabel("files")
        : tab.title;
  if (tab.title === WORKSPACE_TOOL_LABELS[tab.type])
    return toolLabel(tab.type);
  return tab.title;
}
/** Every tool a tab can become. A new tool is one entry here plus its view. (No «Voce»: a call
 * lives in the floating pill and in its chat; a `voice` tab saved before that is only shown.) */
export const TOOLS: { type: ToolType; label: string; icon: string }[] = [
  { type: "browser", get label() { return toolLabel("browser"); }, icon: "codexGlobe" },
  { type: "review", get label() { return toolLabel("review"); }, icon: "codexDiffTab" },
  { type: "files", get label() { return toolLabel("files"); }, icon: "codexFiles" },
  { type: "chat", get label() { return toolLabel("chat"); }, icon: "codexSideChat" },
  { type: "canvas", get label() { return toolLabel("canvas"); }, icon: "codexCanvas" },
  { type: "page", get label() { return toolLabel("page"); }, icon: "codexPage" },
  { type: "agents", get label() { return toolLabel("agents"); }, icon: "codexRobot" },
  { type: "media", get label() { return toolLabel("media"); }, icon: "codexPhotos" },
  { type: "widgets", get label() { return toolLabel("widgets"); }, icon: "codexWidget" },
  { type: "artifacts", get label() { return toolLabel("artifacts"); }, icon: "artifacts" },
  { type: "device", get label() { return toolLabel("device"); }, icon: "codexDevice" },
  { type: "terminal", get label() { return toolLabel("terminal"); }, icon: "codexTerminal" },
  { type: "app", get label() { return toolLabel("app"); }, icon: "layers" },
];
/** The tools the "Nuova scheda" page offers, with the shortcut that opens them:
 * Codex's four in Codex's order (the side chat only beside a chat), then
 * Cadrega's own. */
export const TOOL_CARDS: {
  type: ToolType;
  label: string;
  icon: string;
  keys?: string[];
  /** Offered only while a chat is open. */
  chat?: boolean;
}[] = [
  { type: "review", get label() { return toolLabel("review"); }, icon: "codexReview", keys: ["^", "⇧", "G"] },
  { type: "terminal", get label() { return toolLabel("terminal"); }, icon: "codexTerminal", keys: ["^", "`"] },
  { type: "chat", get label() { return toolLabel("chat"); }, icon: "codexSideChat", keys: ["⌥", "⌘", "S"], chat: true },
  { type: "files", get label() { return toolLabel("files"); }, icon: "codexFiles", keys: ["⌘", "P"] },
  { type: "canvas", get label() { return toolLabel("canvas"); }, icon: "codexCanvas" },
  { type: "page", get label() { return toolLabel("page"); }, icon: "codexPage" },
  { type: "agents", get label() { return toolLabel("agents"); }, icon: "codexRobot" },
  { type: "media", get label() { return toolLabel("media"); }, icon: "codexPhotos", chat: true },
  // Every chat's widgets, so also from a new chat's page (docs/visivi.md, «Il pannello Widget»).
  { type: "widgets", get label() { return toolLabel("widgets"); }, icon: "codexWidget" },
  // Artefatti v3: every canvas, page and widget, from any chat's panel; its cards drag onto the composer.
  { type: "artifacts", get label() { return toolLabel("artifacts"); }, icon: "artifacts" },
  // This Mac's iOS Simulators and USB iPhones, from any chat's panel (device/DevicePanel.tsx).
  { type: "device", get label() { return toolLabel("device"); }, icon: "codexDevice" },
];
/** The chat's place in the strip of the full view. */
export const CHAT_TAB = WORKSPACE_CHAT_TAB;
/** The parent column, its floating card, or a tab with another conversation's own composer. */
export function sideConversation<T extends { id: string }>(tab: WorkspaceTab | undefined, parent: string, conversations: readonly T[]): T | undefined {
  const id = tab?.type === "chat" ? tab.chat?.conversationId : undefined;
  return id && id !== parent ? conversations.find((conversation) => conversation.id === id) : undefined;
}

export function panelChatPlace(panel: PanelState, parent: string, conversations: readonly { id: string }[] = []) {
  if (!panel.open || panel.view !== "full" || panel.active === null || panel.active === CHAT_TAB) return "column";
  const tab = panel.tabs.find((tab) => tab.id === panel.active);
  return sideConversation(tab, parent, conversations) ? "side" : "card";
}

export { NEW_TAB_TITLE, OPEN_FILE_TITLE, isNewTab };
export { isOpenFileTab } from "@cadrega/contracts";
/** What a Revisione tab compares (the conversation and folder are its chat's). */
export type ReviewTabState = NonNullable<WorkspaceTab["review"]>;
export type ReviewScopeKind = ReviewTabState["scope"];
/** What the box in the chat header shows: "+" while there is nothing but an empty
 * new tab, otherwise how many tabs are open, empty new tabs included. */
export const tabCount = (tabs: WorkspaceTab[]) =>
  tabs.length === 0 || (tabs.length === 1 && isNewTab(tabs[0]!))
    ? null
    : tabs.length;

function samePanel(a: PanelState, b: PanelState) {
  return (
    a.browserHome === b.browserHome &&
    a.open === b.open &&
    a.view === b.view &&
    a.swapped === b.swapped &&
    a.width === b.width &&
    a.active === b.active &&
    JSON.stringify(a.floating) === JSON.stringify(b.floating) &&
    a.tabs.length === b.tabs.length &&
    a.tabs.every((tab, i) => tab === b.tabs[i])
  );
}

/** The core's document with this page's objects where nothing changed: a tab
 * that did not change stays the same object, and its body is not rendered again. */
function reuse(previous: WorkspaceDoc, next: WorkspaceDoc): WorkspaceDoc {
  const known = new Map(previous.tabs.map((t) => [t.id, t])),
    tabs = next.tabs.map((t) => {
      const was = known.get(t.id);
      return was && sameJson(was, t) ? was : t;
    }),
    sameTabs =
      tabs.length === previous.tabs.length && tabs.every((t, i) => t === previous.tabs[i]),
    sameLayouts = sameJson(previous.layouts, next.layouts);
  if (
    sameTabs &&
    sameLayouts &&
    previous.browserHome === next.browserHome &&
    previous.swapped === next.swapped &&
    previous.width === next.width &&
    sameJson(previous.floating, next.floating)
  )
    return previous;
  return {
    ...next,
    layouts: sameLayouts ? previous.layouts : next.layouts,
    tabs: sameTabs ? previous.tabs : tabs,
  };
}

/**
 * The tool panel beside the chat: each chat's tabs, which is in front, how wide.
 * The core holds the document for every page (docs/workspace.md); this is the
 * page's copy. Every change is an op of the shared reducer (workspace-state.ts
 * in contracts), applied here at once and sent to the core, and names the chat
 * it acts on. This page's own part is which chat is in front of it (`scope`),
 * what its browser shows, and a width dragged and not yet let go.
 */
export class WorkspaceStore {
  private replica: Replica<WorkspaceDoc, WorkspaceOp>;
  /** Every chat's tabs and panels, as this page shows them. */
  private get doc() {
    return this.replica.doc;
  }
  /** Whose panel is on screen: a conversation's id, or NEW_CHAT. */
  readonly scope = new Cell<string>(NEW_CHAT);
  /** The panel on screen. */
  readonly state = new Cell<PanelState>(workspacePanel(emptyWorkspace(), NEW_CHAT));
  /** Every chat's tabs, in the store's order: the panel keeps some of other
   * chats mounted out of sight (moveset/expose.ts). */
  readonly tabs = new Cell<readonly WorkspaceTab[]>([]);
  /** The native pages behind the browser tabs, by page id: title, icon, address. */
  readonly pages = new Cell<ReadonlyMap<string, BrowserTab>>(new Map());
  /** "Nascondi composer" of the full view: the chat stops floating over the tools. */
  readonly composerHidden = new Cell(false);
  /** The chats whose activity summary is pinned open, each chat its own (`activity.set`). */
  readonly activity = new Cell<ReadonlySet<string>>(new Set());
  private loaded = false;
  private synced = false;
  /** The divider being dragged: the width shown here until the pointer lets go. */
  private dragged?: number;
  private terminals = new Map<string, Cell<string | null>>();
  terminalSelection(conversationId: string) {
    let cell = this.terminals.get(conversationId);
    if (!cell) {
      cell = new Cell<string | null>(null);
      this.terminals.set(conversationId, cell);
    }
    return cell;
  }
  selectTerminal(conversationId: string, id: string) {
    this.terminalSelection(conversationId).set(id);
  }
  constructor(private client: Client) {
    const clientId = client.transport.clientId;
    this.replica = new Replica<WorkspaceDoc, WorkspaceOp>(emptyWorkspace(), {
      apply: applyWorkspaceOp,
      merge: mergeWorkspaceOps,
      reuse,
      clientId,
      send: ({ ops, seq }) =>
        client.request({ method: "workspace.apply", ops, seq, ...(clientId ? { clientId } : {}) }),
      fetch: async () => {
        const current = await client.request<{ workspace: WorkspaceDoc; revision: number } | null>({
          method: "workspace.get",
        });
        return current && { doc: current.workspace, revision: current.revision };
      },
      onChange: () => this.publish(),
      onError: (error) => client.error.set(String(error)),
    });
    client.pushes.add((push) => {
      if (push.type === "workspace")
        this.replica.receive(push.workspace, push.revision, push.clientId);
      // A connection made again, perhaps to a core started again: the document
      // is read afresh, with this page's changes not yet in it on top.
      else if (push.type === "reset") void this.replica.load().catch(() => {});
    });
  }
  /** The name of an execution, as this page knows it: a Subagenti tab takes it. */
  private executionName(executionId: string | null) {
    const execution = executionId
      ? this.client.executions.get().find((e) => e.id === executionId)
      : undefined;
    return execution ? executionName(execution) : undefined;
  }
  /** What a Subagenti tab shows: one execution, or their list (null). Each tab
   * keeps its own, so two tabs show two agents. */
  setExecution(tabId: string, executionId: string | null, name?: string) {
    this.dispatch({ type: "agents.set", tabId, executionId, name: name ?? this.executionName(executionId) });
  }
  /** Reuse the matching lane or list, leaving the other tabs intact. */
  showExecution(executionId: string | null, name?: string, owner = this.scope.get()) {
    this.dispatch({
      type: "agents.show",
      owner,
      executionId,
      name: name ?? this.executionName(executionId),
      id: crypto.randomUUID(),
    });
  }
  async load() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      await this.replica.load();
    } catch (error) {
      this.loaded = false;
      this.client.error.set(String(error));
    }
  }
  /** Applies a change here at once and sends it. A change that changes nothing is not one. */
  private dispatch(op: WorkspaceOp) {
    // Another Computer's page inside this Mac's window writes nothing of that Computer's
    // layout (inWindow.ts): its gestures that would are not shown; one that slips through ends here.
    if (inOtherWindow()) return false;
    if (!this.replica.apply(op)) return false;
    this.publish();
    return true;
  }
  private publish() {
    this.tabs.set(this.doc.tabs);
    const activity = Object.entries(this.doc.layouts).flatMap(([owner, layout]) => (layout.activity ? [owner] : []));
    const shownActivity = this.activity.get();
    if (activity.length !== shownActivity.size || activity.some((owner) => !shownActivity.has(owner))) this.activity.set(new Set(activity));
    // The panel on screen as it was, unless something in it changed: another
    // chat's page changing its title renders nothing here.
    const shown = this.state.get(),
      panel = workspacePanel(this.doc, this.scope.get()),
      next = this.dragged === undefined ? panel : { ...panel, width: this.dragged };
    if (!samePanel(shown, next)) this.state.set(next);
  }
  /** Another chat's panel as it would show in front (the moveset draws it). */
  panel(owner: string): PanelState {
    return workspacePanel(this.doc, owner);
  }
  /**
   * Another chat comes in front: its own panel, with the pinned tabs. A pinned
   * tab in front stays in front, whatever the other chat was showing: it is
   * pinned to the screen.
   */
  focus(owner: string) {
    if (owner === this.scope.get()) return;
    const before = this.state.get(),
      front = before.open
        ? before.tabs.find((t) => t.id === before.active)
        : undefined;
    this.replica.apply({
      type: "focus",
      owner,
      at: Date.now(),
      ...(front?.pinned ? { pinned: { tabId: front.id, view: before.view } } : {}),
    });
    this.scope.set(owner);
    this.publish();
  }
  /**
   * The chat this page shows, when another page of the window has it in front
   * and this one only follows (the chat overlay): the methods act on its panel.
   * Nothing is sent: bringing a chat in front is the window's.
   */
  follow(owner: string) {
    if (owner === this.scope.get()) return;
    this.scope.set(owner);
    this.publish();
  }
  /**
   * The new chat's first message started a chat: the tabs opened on its page
   * are that chat's now, with the panel as it was. Tabs an agent already
   * opened for the chat stay after them.
   */
  adoptDraft(conversationId: string, from: string = NEW_CHAT) {
    this.dispatch({ type: "draft.adopt", conversationId, ...(from !== NEW_CHAT ? { from } : {}), at: Date.now() });
  }
  /** Chats gone for good (a deleted Bot): their tabs go, except pages still
   * open, which the browser closes and the next sync removes. */
  forget(conversationIds: Iterable<string>) {
    // Only chats that still hold something, a few hundred at a time: every deleted Bot is
    // named on each change of the list, and a batch past the op's limit is refused whole.
    const doc = this.doc,
      held = new Set([...doc.tabs.map((t) => t.owner), ...Object.keys(doc.layouts)]);
    const owners = [...new Set(conversationIds)].filter((id) => held.has(id));
    for (let at = 0; at < owners.length; at += 500) this.dispatch({ type: "forget", owners: owners.slice(at, at + 500) });
  }
  /**
   * "Fissa scheda": the tab shows in every chat's panel, after the other pinned
   * ones, and stays its owner's. Unpinned, it is back in its owner's panel only.
   * A preview File tab is kept: the next file would replace it.
   */
  setPinned(id: string, pinned: boolean) {
    this.dispatch({ type: "tab.pin", tabId: id, pinned });
  }
  togglePinned(id: string) {
    const tab = this.doc.tabs.find((t) => t.id === id);
    if (tab) this.setPinned(id, !tab.pinned);
  }
  /** The chat whose panel shows a conversation's pages and canvases: its own,
   * or, for a side chat, the chat whose tab holds it. */
  private ownerOf(conversationId: string) {
    return workspaceOwnerOf(this.doc, this.scope.get(), conversationId);
  }
  /** A new tab is a "Nuova scheda": a browser page to be, or one of the tools. */
  newTab(options: { view?: WorkspaceView } = {}) {
    const id = crypto.randomUUID();
    this.dispatch({ type: "tab.new", owner: this.scope.get(), id, ...(options.view ? { view: options.view } : {}) });
    return id;
  }
  /** Turns a new tab into the chosen tool, or opens a tab for it directly. */
  openTool(type: ToolType, tabId?: string) {
    this.dispatch({
      type: "tool.open",
      owner: this.scope.get(),
      tool: type,
      id: crypto.randomUUID(),
      ...(tabId ? { tabId } : {}),
    });
  }
  /**
   * A page of the browser in front of the panel: a card of the picture-in-picture (pip/).
   * `take`: a page of a chat started under this one, whose tab is in that chat's panel,
   * moves to this panel (the `page.show` op's `take`).
   */
  showPage(pageId: string, take = false) {
    const owner = this.scope.get();
    if (!this.panel(owner).tabs.some((t) => t.browser?.tabId === pageId) && !(take && this.doc.tabs.some((t) => t.browser?.tabId === pageId))) return false;
    this.dispatch({ type: "page.show", owner, pageId, ...(take ? { take } : {}) });
    return true;
  }
  /** A side chat: the conversation in a tab of its own, in place of a new tab if given. */
  openChat(conversationId: string, title: string, tabId?: string, owner = this.scope.get()) {
    this.dispatch({
      type: "chat.open",
      owner,
      conversationId,
      title,
      id: crypto.randomUUID(),
      ...(tabId ? { tabId } : {}),
    });
  }
  /** Bring the panel forward on the chat's latest tab of a tool, opening one if
   * needed. A pinned tab of another chat shows that chat's, so it is not one. */
  showTool(type: ToolType) {
    this.dispatch({ type: "tool.show", owner: this.scope.get(), tool: type, id: crypto.randomUUID() });
  }
  /**
   * Opens a file of the chat's folder in a File tab, as Codex does (design §7):
   * a file already open comes forward; the «Apri file» tab (or an empty new
   * tab) given or in front becomes the file, pinned; otherwise a preview tab
   * shows it. `preview: false` (a double click) opens pinned. `cwd` is the
   * folder the path belongs to, kept with the tab. Returns the tab's id: the
   * one in front once it is open.
   */
  openFile(path: string, options: { preview?: boolean; tabId?: string; cwd?: string } = {}) {
    const owner = this.scope.get();
    this.dispatch({
      type: "file.open",
      owner,
      path,
      preview: options.preview ?? true,
      id: crypto.randomUUID(),
      ...(options.cwd ? { cwd: options.cwd } : {}),
      ...(options.tabId ? { tabId: options.tabId } : {}),
    });
    return this.panel(owner).active!;
  }
  /** A preview tab becomes a plain one: an edit, a click in the editor, a double click. */
  keepTab(id: string) {
    this.dispatch({ type: "file.keep", tabId: id });
  }
  /**
   * Brings Revisione forward on a comparison: the tab given if it is an empty
   * new tab, else the chat's latest Revisione tab, else a new one. Opens the
   * panel. Returns the tab's id.
   */
  openReview(review: ReviewTabState, options: { tabId?: string } = {}) {
    const owner = this.scope.get();
    this.dispatch({
      type: "review.open",
      owner,
      review,
      id: crypto.randomUUID(),
      ...(options.tabId ? { tabId: options.tabId } : {}),
    });
    return this.panel(owner).active!;
  }
  /**
   * Changes what a Revisione tab compares, remembered with the tab. Fields
   * given as undefined are cleared; fields not given are kept (a base chosen
   * for "Ramo" survives a trip to "Ultimo turno").
   */
  setReviewScope(tabId: string, review: Partial<ReviewTabState>) {
    // An op travels as JSON, where undefined is nothing: a field cleared is null.
    const cleared = (key: "runId" | "base" | "path") =>
      key in review ? { [key]: review[key] ?? null } : {};
    this.dispatch({
      type: "review.scope",
      tabId,
      review: {
        ...(review.scope ? { scope: review.scope } : {}),
        ...cleared("runId"),
        ...cleared("base"),
        ...cleared("path"),
      },
    });
  }
  /** Browsing does not create a chat. An unassigned tab gets its own local owner. */
  browserOwner(
    id: string,
    conversation?: { conversationId: string; cwd: string },
  ) {
    const tab = this.doc.tabs.find((t) => t.id === id);
    if (tab?.browser)
      return { conversationId: tab.browser.conversationId, cwd: "" };
    const owner = conversation ?? {
      conversationId: this.doc.browserHome ?? crypto.randomUUID(),
      cwd: "",
    };
    this.dispatch({
      type: "browser.own",
      tabId: id,
      conversationId: owner.conversationId,
      home: !conversation,
    });
    return owner;
  }
  /**
   * Native pages are peers of the other tabs (see `browser.sync`). The pages
   * themselves are this page's to show; their tabs are the workspace's.
   */
  syncBrowser(browser: BrowserState, _foregroundConversation?: string) {
    // A push tells every page: those that did not change stay the same objects,
    // and with none changed the map stays too.
    const known = this.pages.get(),
      pages = new Map(
        browser.tabs.map((page) => {
          const was = known.get(page.id);
          return [page.id, was && JSON.stringify(was) === JSON.stringify(page) ? was : page] as const;
        }),
      );
    if (pages.size !== known.size || [...pages].some(([id, page]) => known.get(id) !== page)) this.pages.set(pages);
    // After a reload the pages already open find their tabs again; only the
    // chat in front changes its panel for them.
    const first = !this.synced;
    this.synced = true;
    this.dispatch({
      type: "browser.sync",
      scope: this.scope.get(),
      first,
      pages: browser.tabs.map((page) => ({
        id: page.id,
        conversationId: page.conversationId,
        url: page.url.slice(0, 8192),
        title: page.title.slice(0, 200),
        ...(page.openerId ? { openerId: page.openerId } : {}),
        ...(page.controlled ? { controlled: true } : {}),
      })),
    });
  }
  /** The artifact a canvas tab shows, remembered so a restart reopens it. */
  setCanvas(id: string, artifactId: string, page?: string) {
    this.dispatch({ type: "canvas.set", tabId: id, artifactId, ...(page !== undefined ? { page } : {}) });
  }
  /**
   * Brings an artifact forward: in the tab already showing it, else the chat's
   * latest canvas tab, else a new one. An agent's request opens it in its own
   * chat's panel (`conversationId`), whichever chat is in front.
   */
  showCanvas(artifactId: string, page?: string, conversationId?: string): void {
    this.dispatch({
      type: "canvas.show",
      owner: conversationId ? this.ownerOf(conversationId) : this.scope.get(),
      artifactId,
      id: crypto.randomUUID(),
      ...(page !== undefined ? { page } : {}),
    });
  }
  /** An app's page in a tab: the one already showing it, else a new one in place of a new tab. `full` is its global entrypoint. */
  showApp(target: NonNullable<WorkspaceTab["app"]>, title: string, { conversationId, ...options }: { tabId?: string; full?: boolean; conversationId?: string } = {}): void {
    // An agent's apps_preview opens in its own chat's panel, whichever chat is in front, as canvas_open does.
    this.dispatch({
      type: "app.show",
      owner: conversationId ? this.ownerOf(conversationId) : this.scope.get(),
      app: target,
      title,
      id: crypto.randomUUID(),
      ...(options.tabId ? { tabId: options.tabId } : {}),
      ...(options.full ? { full: true } : {}),
    });
  }
  /**
   * A Spazio page in a Pagina tab (docs/spazio.md): the tab already showing it,
   * else a new one. An agent's page_open opens it in its own chat's panel
   * (`conversationId`), whichever chat is in front, as canvas_open does.
   */
  showSpazioPage(pageId: string, title: string, conversationId?: string): void {
    this.dispatch({
      type: "spazio.show",
      owner: conversationId ? this.ownerOf(conversationId) : this.scope.get(),
      pageId,
      title,
      id: crypto.randomUUID(),
    });
  }
  /** What a Pagina tab shows: a page, or (none) the list to pick one from. */
  setSpazioPage(id: string, pageId: string | null, title: string) {
    this.dispatch({ type: "spazio.set", tabId: id, pageId, title });
  }
  /** The tabs beside the chat again: what "Passa alla visualizzazione affiancata" does. */
  showTabs() {
    this.dispatch({ type: "tabs.show", owner: this.scope.get(), id: crypto.randomUUID() });
  }
  /** "Nascondi schede": the chat alone, the tabs kept behind the counter. */
  hideTabs() {
    this.dispatch({ type: "tabs.hide", owner: this.scope.get() });
  }
  /** ⇧⌘B: the full view goes side by side, the side view hides, hidden tabs show. */
  toggle() {
    const s = this.state.get();
    if (s.open && s.view === "full") this.showTabs();
    else if (s.open) this.hideTabs();
    else this.showTabs();
  }
  /** The whole window for the tabs, the chat as their first tab; or back beside the chat. */
  setView(view: WorkspaceView) {
    this.dispatch({ type: "view.set", owner: this.scope.get(), view, id: crypto.randomUUID() });
  }
  /** ⇧⌘F. */
  toggleView() {
    const s = this.state.get();
    this.setView(s.open && s.view === "full" ? "side" : "full");
  }
  /** Opens one tab in the chosen view: a row of the "Schede aperte" menu. */
  show(id: string, view: WorkspaceView) {
    this.dispatch({ type: "tab.show", owner: this.scope.get(), tabId: id, view });
  }
  /** The chat and the tabs change sides. */
  /** A chat's activity summary pinned open or not: at once here, then in the core. */
  setActivity(owner: string, open: boolean) {
    this.dispatch({ type: "activity.set", owner, open });
  }
  setSwapped(swapped: boolean) {
    this.dispatch({ type: "swapped.set", swapped });
  }
  select(id: string) {
    this.dispatch({ type: "tab.select", owner: this.scope.get(), tabId: id });
  }
  /** Closes a tab, a pinned one in every panel: it is the same tab. */
  close(id: string) {
    this.dispatch({ type: "tab.close", owner: this.scope.get(), tabId: id });
  }
  rename(id: string, title: string) {
    this.dispatch({ type: "tab.rename", tabId: id, title });
  }
  /** Drags within the strip; pinned tabs stay ahead of the chat's own. */
  move(from: string, to: string) {
    this.dispatch({ type: "tab.move", owner: this.scope.get(), from, to });
  }
  /** The divider is being dragged: the panel follows here, and nothing is sent
   * until `setWidth`, when the pointer lets go. */
  previewWidth(width: number) {
    this.dragged = Math.round(width);
    this.publish();
  }
  setWidth(width: number) {
    this.dragged = undefined;
    if (!this.dispatch({ type: "width.set", width })) this.publish();
  }
  /** Where the floating chat rests, how wide and how tall; saved like the rest. */
  setFloating(floating: FloatingGeometry) {
    this.dispatch({
      type: "floating.set",
      floating: {
        anchor: floating.anchor,
        width: floating.width,
        height: floating.height,
        minimized: floating.minimized,
      },
    });
  }
  /** "Sposta nel riquadro sinistro / destro": the chat beside the tabs, on that side. */
  dockChat(side: "left" | "right") {
    this.setSwapped(side === "right");
    this.showTabs();
  }
}
const stores = new WeakMap<Client, WorkspaceStore>();
export function workspaceStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new WorkspaceStore(client)));
  return store;
}
