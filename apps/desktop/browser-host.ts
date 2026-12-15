import { t } from "@cadrega/i18n";
import { refusedInBackground } from "./background";
import { configureAuxiliaryWindow, checkWebPreferences, createBaseWindow, createWindow, nativeInteraction } from "./check-shield";
import { actor, granted, need, needNow, remoteComputer, type Power } from "./computer";
import { loadPage, openPath, refusePermissions, revealPath, workspaceUpload } from "./powers";
import { boundedResponse } from "../../packages/shared/src/io";
import { cleanup } from "../../packages/shared/src/cleanup";
import {
  app,
  BaseWindow,
  BrowserWindow,
  WebContentsView,
  session,
  ipcMain,
  nativeTheme,
  type IpcMainInvokeEvent,
  type WebContents,
  webContents as allContents,
} from "electron";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { totalmem } from "node:os";
import { z } from "zod";
import {
  browserActionSchema,
  type BrowserAction,
  type BrowserOwner,
  type BrowserState,
  type BrowserSurface,
  type BrowserTab,
} from "../../packages/contracts/src/browser";
import {
  BrowserLease,
  abortable,
  browserUrl,
} from "../../packages/browser/src/lifetime";
import { serveBrowser } from "../../packages/browser/src/mcp";
import { BrowserError, asBrowserError } from "../../packages/browser/src/errors";
import {
  PageHold,
  TOUCH_NOTE,
  personInput,
  takenError,
  touchedError,
  type EditCommand,
  type HoldState,
  type PageInputEvent,
  type PersonInput,
} from "../../packages/browser/src/hold";
import { NO_PRESENCE, agentOn, presenceAfter, type AgentPresence } from "../../packages/browser/src/presence";
import { PIP_CALL, PIP_EXIT, VIDEO_GONE, VIDEO_LIST, VIDEO_STATES, pickVideo, type DocumentVideos, type VideoFound } from "../../packages/browser/src/video-pip";
import type { FrameContext } from "./browser-target";
import { setTimeout as delay } from "node:timers/promises";
import { BrowserPage } from "./browser-page";
import { AgentCursor } from "./browser-cursor";
import { guardSession } from "./browser-guard";
import { SessionCookies } from "./browser-session";
import { BrowserHistory, HISTORY_MAX } from "./browser-history";
import { FUME, agentNote, describeFailure, errorAction, errorPage, errorTheme, type ErrorTheme, type NetFailure } from "../../packages/browser/src/net-error";
import { historyOf, prepare, searchUrl, suggest, type PreparedHistory, type Suggestions } from "../../packages/browser/src/omnibox";
import { appThemeSchema } from "../../packages/contracts/src/shell";
import { holdDevTools, releaseDevTools } from "./devtools";
import type { BrowserRemoteAccess, RemoteTabView } from "./browser-remote-host";
import { BrowserDownloads } from "./browser-downloads";
import { BrowserVault } from "./browser-vault";
import { SHARED_PARTITION, SHARED_PROFILE } from "./browser-profile";
import { migrateToSharedProfile } from "./browser-migration";
import { dialogs, type AppHost } from "./app-host";
import { UNSEEN, unseen } from "./shell-host";
import { PIP_ACTIVE_GAP, pipDelay, type PipPlace } from "./pip-budget";
import { askPage, discardTimes, discardable, keptAlive, wakeContents, type LiveFacts } from "./browser-discard";
import { isShielded } from "./check-shield";
import { helperWork } from "./helper-quiescence";

type Runtime = {
  info: BrowserTab;
  view: WebContentsView;
  page: BrowserPage;
  owner: BrowserOwner;
  profile: string;
  parent?: BaseWindow;
  /** In helper mode, the page's own window, which the shell shows by its layers. */
  window?: BaseWindow;
  evidence?: string;
  /** The address this page last counted a visit for, and whether the load under way is a new one. */
  visited?: string;
  newVisit?: boolean;
  /** When a navigation of this page last turned into a download. */
  downloadAt?: number;
  /** Its downloads not finished yet (counted from `will-download` to each item's `done`). */
  unfinished?: number;
  /** Its media players playing now (`media-started-playing` and `media-paused` name none: counted). */
  players?: number;
  /**
   * The person's touch on the page in the agent's turn (packages/browser/src/hold.ts): held
   * for them a moment and given back, or theirs.
   */
  hold: PageHold;
  /** The hold's `until` last said to the app, so a stream of wheel turns is not a stream of states. */
  heldSaid?: number;
  /** Stops the agent's command running on this page, when the person touches it. */
  interrupt?: AbortController;
  /** What the agent calls this page in its conversation: t1, t2… */
  name: string;
  /** A video plays in it (`media-started-playing` until `media-paused`): «Video in PiP» can float it. */
  video?: boolean;
  /** The person's own navigation from the address field is under way: what they typed. */
  typing?: { text: string };
  /** The page the last load committed counts as typed (its visit, once loaded). */
  typedVisit?: boolean;
  /** The load failed: Cadrega's own page is in the tab's error document, once `failureDrawn`. */
  failure?: NetFailure;
  failureDrawn?: boolean;
  /** Delivery 3 (browser-remote-host.ts): this page's life (a new one when made again, or its process), and its documents (history included). */
  life: number;
  remoteDocument: number;
  /** When a surface of the shell last showed it, and when it last had one (shown or resting), ms (browser-discard.ts). */
  shownAt: number;
  surfacedAt: number;
  /** When an agent's command last touched it. */
  agentAt?: number;
  /** Text was put into it since its last navigation: the person's typing, Cadrega's password fill,
   *  a paste or keys from another Computer, an agent's typing or setting of a field. */
  typed?: boolean;
  /** Its renderer was given back after it went long unseen, and its page is not back yet: any use
   *  loads it again (`awaken`), and only a main document loaded again ends this. */
  discarded?: boolean;
  waking?: Promise<void>;
  /** The renderer's end the discard asked for, not heard yet: when it comes, it is no crash. */
  endAsked?: boolean;
  /** Its uses counted (`awaken`): a use while the page is asked whether it can go keeps it. */
  uses?: number;
  /** The page is being asked whether it holds anything (`discardIdle`, `pageHolds`). */
  asking?: boolean;
  /** In a check, the reason it stays live last said. */
  keptSaid?: string;
};
type Run = {
  owner: BrowserOwner;
  lease: BrowserLease;
  server?: Awaited<ReturnType<typeof serveBrowser>>;
  closing?: Promise<void>;
  /** The pages this run worked on, and their popups: its picture-in-picture. */
  touched: Set<string>;
  /** The page its agent acts on now or acted on last, and whether it went on to another tool
   * (packages/browser/src/presence.ts): the tab's mark and the pointer show there only. */
  presence: AgentPresence;
};
/** A picture of a page an agent works on, for the person's picture-in-picture (pip.ts). */
export type PipCard = {
  id: string;
  conversationId: string;
  title: string;
  url: string;
  image: string;
  width: number;
  height: number;
  at: number;
  /** When an agent last worked on the page (ms): the deck shows the five most recently active. */
  active: number;
  /** The person is using the page: it goes back to the agent at `until` (ms) unless `field`. */
  held?: { until: number; field?: boolean };
  /** The person took the page. */
  takenOver?: boolean;
  /** The part of the page's view the picture holds, in the view's points: the agent's pointer is
   * mapped through it onto the card (packages/browser/src/cursor-motion.ts `cursorOnCard`). */
  frame?: { width: number; height: number };
  /** The person put the page in the picture-in-picture themselves: it stays until they take it off. */
  pinned?: boolean;
  /** A video plays in the page. */
  video?: boolean;
  /** A word for the person about their command on the page, for a few seconds («Il video non c'è più»). */
  notice?: string;
  /** The picture's number, new with each capture (`picture`) and kept when only the marks change
   * (`recard`, `nudge`): the native shell's deck is sent `image` only for a number it has not had. */
  rev: number;
};
export type PipEvent = { type: "card"; card: PipCard } | { type: "drop"; id: string };
/**
 * The agent's pointer on a page, wherever that page is drawn (the panel's overlay, the native
 * shell's, the deck's cards): flown to a point (`move`, a flight when `animate`, else a jump),
 * shown again where it was (`appear`, fading in) or gone (`hide`). Points and `frame` (the view's
 * size) are the page view's points: a CSS point of the page times its zoom and a fixed
 * viewport's shrink. A listener drawing it where the person sees it may answer when its tip
 * has arrived, which a click waits for (600 ms at most).
 */
export type CursorEvent = {
  tabId: string;
  kind: "move" | "appear" | "hide";
  x: number;
  y: number;
  animate: boolean;
  /** The agent is about to act there: the pointer's flight to its target (the deck flies it even when `animate` is off, the pill's deck being over other apps). */
  flight?: boolean;
  frame: { width: number; height: number };
  /** When it was said (ms since the epoch): how late it is drawn, for checks. */
  at?: number;
};
export type CursorListener = (event: CursorEvent) => Promise<unknown> | void;
// Electron passes the already-created child here; this field is not yet in its
// BrowserWindowConstructorOptions declaration. Adopting it preserves the opener.
type PopupOptions = Electron.BrowserWindowConstructorOptions & {
  webContents?: Electron.WebContents;
};
const ownerSchema = z.object({
  conversationId: z.string().uuid(),
  cwd: z.string().max(8192),
  runId: z.string().optional(),
});
const surfaceSchema = z.object({
  tabId: z.string().nullable(),
  bounds: z
    .object({
      x: z.number().int().min(0).max(10000),
      y: z.number().int().min(0).max(10000),
      width: z.number().int().min(1).max(10000),
      height: z.number().int().min(1).max(10000),
    })
    .nullable(),
  occluded: z.boolean().optional(),
});
/** A tab the shell shows, at its size in the view's points. */
const sizeSchema = z.object({
  width: z.number().int().min(1).max(10000),
  height: z.number().int().min(1).max(10000),
});
const downloadActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), id: z.string().uuid() }),
  z.object({ action: z.literal("show"), id: z.string().uuid() }),
  z.object({ action: z.literal("cancel"), id: z.string().uuid() }),
  z.object({ action: z.literal("remove"), id: z.string().uuid() }),
  z.object({ action: z.literal("folder") }),
]);

/**
 * The app's page measures in its own pixels, the window places views in the
 * window's. They differ as soon as the app is zoomed (Cmd+ and Cmd-, remembered
 * from one launch to the next): unconverted, a page sits shifted and cut.
 */
export function windowBounds(
  window: BrowserWindow,
  bounds: Electron.Rectangle,
): Electron.Rectangle {
  const zoom = window.webContents.getZoomFactor(),
    x = Math.round(bounds.x * zoom),
    y = Math.round(bounds.y * zoom);
  return {
    x,
    y,
    width: Math.max(1, Math.round((bounds.x + bounds.width) * zoom) - x),
    height: Math.max(1, Math.round((bounds.y + bounds.height) * zoom) - y),
  };
}

/** A sanity bound, not a working limit: memory decides first. */
const MAX_TABS = 400;
/** What a new page process typically adds, in bytes. */
const PAGE_ESTIMATE = 150 * 2 ** 20;
/** The isolated world the person's focused field is read in: the page's scripts cannot change what it sees. */
const FOCUS_WORLD = 1013;
type FocusedField = { editable: boolean; text: boolean; frame?: boolean };
/**
 * The element that has the focus, through open shadow roots and same-site frames: whether a
 * person can write in it and whether it has text. `frame` when the focus is in a cross-site
 * frame, which only that frame's own process can read.
 */
const FOCUSED_FIELD = String.raw`(() => {
  let el = document.activeElement;
  for (let i = 0; el && i < 32; i++) {
    if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
    if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
      let inner = null;
      try { inner = el.contentDocument; } catch {}
      if (!inner) return { editable: false, text: false, frame: true };
      el = inner.activeElement;
      continue;
    }
    break;
  }
  if (!el) return { editable: false, text: false };
  const type = (el.getAttribute("type") || "").toLowerCase();
  if (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && /^(|text|search|email|url|tel|password|number)$/.test(type)))
    return { editable: !el.readOnly && !el.disabled, text: String(el.value || "").length > 0 };
  if (el.isContentEditable) return { editable: true, text: (el.textContent || "").trim().length > 0 };
  return { editable: false, text: false };
})()`;

export class BrowserHost {
  private tabs = new Map<string, Runtime>();
  /**
   * Where the words of a failed load go (docs/browser.md, «Pagina di errore»): under the mark on
   * Cadrega's own page, or in the row alone with the page showing the mark. The owner chooses
   * between the two from their pictures; `CADREGA_BROWSER_ERROR_WORDS=row` shows the second.
   */
  errorWords: "page" | "row" = process.env.CADREGA_BROWSER_ERROR_WORDS === "row" ? "row" : "page";
  /** The app's theme as the app in front last said it (`setTheme`); Fumé in the system's mode before. */
  private theme?: ErrorTheme;
  /** The history ready for the native field's suggestions, as of the store's revision. */
  private suggestions?: { revision: number; prepared: PreparedHistory };
  /** Tabs closed lately: "closed" for them, "no such tab" for an ID never seen. */
  private closed = new Set<string>();
  /**
   * The names agents know pages by, per conversation: t1, t2… in the order
   * they open, never reused, so a closed page's name still says it is closed.
   * Models miscopy 36-character IDs, take the conversation's for a tab's and
   * invent short ones; these they copy.
   */
  private names = new Map<string, Map<string, string>>();
  private nameOf = new Map<string, string>();
  /** How many names each conversation has given: one forgotten is still never given again. */
  private named = new Map<string, number>();
  /** The page an agent opened or named last in each conversation: the one it means when it names none. */
  private current = new Map<string, string>();
  private runs = new Map<string, Run>();
  private revoked = new Set<string>();
  private active: Record<string, string> = {};
  private configured = new Set<string>();
  private surface: BrowserSurface = { tabId: null, bounds: null };
  private vault: BrowserVault;
  private history: BrowserHistory;
  private downloads: BrowserDownloads;
  private disposed = false;
  private publishing = false;
  /** The app's pages that follow the browser: each asked for its state once (`browser.state`). */
  private following = new WeakSet<Electron.WebContents>();
  /**
   * The app's window, whose panel shows the pages. None in helper mode
   * (docs/shell.md): there each page has a window of its own, which the shell
   * shows by its layers, at the size it gives (`showTab`).
   */
  private root?: BrowserWindow;
  /** Helper mode: the tabs the shell shows now, at their size. */
  private shown = new Map<string, z.infer<typeof sizeSchema>>();
  /** Helper mode: where the pages' own windows sit, behind the shell's, on its display. */
  private origin?: { x: number; y: number };
  /**
   * Where the pages an agent is driving live while the app's window is
   * minimized: an invisible window that takes no clicks and follows every
   * desktop. In a minimized window no page draws again, so a capture (a
   * screenshot, or the frame a click waits for) would never come back.
   * Helper mode needs none: each page's own window stays on screen for it.
   */
  private stage?: BrowserWindow;
  /** The agent's pointer on the page it drives, drawn over the panel; none in
   * helper mode, where the shell will draw its own. */
  private cursor?: AgentCursor;
  /** Where the agent last acted on each tab, in CSS pixels. Drawn only on the page its agent
   * acts on now (`agentOn`): back on a page, the pointer comes back where it left it. */
  private pointers = new Map<string, { x: number; y: number }>();
  /** Where the pointer is shown now, by tab (`x|y` in the view's points), as the listeners were told. */
  private pointing = new Map<string, string>();
  private cursorListeners = new Set<CursorListener>();
  /** Whether the person is looking at the app now: the pointer flies only then (else it jumps).
   * The app's window has the focus; in helper mode the shell says it is the app in front. */
  appActive: () => boolean = () => !!this.root && !this.root.isDestroyed() && this.root.isFocused();
  /** The pages the person put in the picture-in-picture («Mostra nel Picture-in-Picture»). */
  private pinned = new Set<string>();
  /** A pinned page's pictures go on coming while its card shows, at most once a second. */
  private pinTimers = new Map<string, ReturnType<typeof setInterval>>();
  /** Sign-ins kept across a restart, set again before the first page loads. */
  private sessionCookies: SessionCookies;
  private restored: Promise<number>;
  /** The floating chat card, which the pointer is not drawn over. */
  chatCard?: () => Electron.Rectangle | null;
  /** Called after a page joins the window's views: whatever floats above the
   * pages, the chat, puts itself back on top. */
  onStack?: () => void;
  /** Pictures of the pages agents work on, as they change (pip.ts). */
  onPip?: (event: PipEvent) => void;
  /** Whether the person can see a chat's pictures now: nothing is captured for the others. */
  pipWanted: (conversationId: string) => boolean = () => false;
  /** Where a page's card stands in the decks (pip-budget.ts): what its pictures may cost. With
   * no deck to say it, every wanted page is captured as before. */
  pipPlace: (tabId: string) => PipPlace = () => "front";
  /** The state, each time it is pushed to the app's pages: the shell's native chrome follows it. */
  onState?: (state: BrowserState) => void;
  private pip = new Map<string, PipCard>();
  /** The last picture's number (`PipCard.rev`): only ever grows in this helper. */
  private pipRevs = 0;
  private pipping = new Map<string, { running: boolean; again: boolean; at: number }>();
  /** When an agent last worked on each page with a card, and when a hidden card last said so. */
  private pipActive = new Map<string, number>();
  private pipNudged = new Map<string, { at: number; timer?: ReturnType<typeof setTimeout> }>();
  constructor(
    private host: AppHost,
    private directory: string,
  ) {
    this.history = new BrowserHistory(join(directory, "browser", "history"));
    this.downloads = new BrowserDownloads(
      join(directory, "browser", "downloads"),
    );
    this.downloads.onChange = () => this.publishDownloads();
    this.vault = new BrowserVault(join(directory, "browser"));
    this.sessionCookies = new SessionCookies(join(directory, "browser", "session-cookies.bin"));
    // Each chat's old profile joins the shared one first, once; then the
    // session cookies of the last quit come back.
    this.restored = migrateToSharedProfile({
      userData: directory,
      directory: join(directory, "browser"),
      vault: this.vault,
      history: this.history,
      downloads: this.downloads,
    })
      .then((migrated) => {
        if (migrated) console.log("Browser: chats' sign-ins joined the shared profile", JSON.stringify(migrated));
      })
      .catch((error) => console.error("Browser: chats' sign-ins could not join the shared profile", error))
      .then(() => this.sessionCookies.restore())
      .catch(() => 0);
    // Sign-ins coming back: the helper is not done starting (helper-quiescence.ts).
    void helperWork.track("browser restore", this.restored);
    const root = (this.root = host.window());
    // Helper mode: the pages the shell no longer shows may give their renderer back (`discardIdle`).
    if (!root) {
      this.discarding();
      return;
    }
    this.cursor = new AgentCursor(root);
    root.on("closed", () => {
      void this.close();
    });
    for (const event of ["minimize", "restore", "hide", "show"] as const)
      root.on(event as "minimize", () => this.layout());
    // The overlay is a child window: it moves with the app's, but its size
    // follows the panel, which a resize can change.
    root.on("resize", () => this.syncCursor(false));
  }
  /** Whether an agent's run holds this conversation's pages right now. */
  /** An agent drives the tab's chat's pages: they go on drawing for its captures. */
  driven(id: string) {
    const tab = this.tabs.get(id);
    return !!tab && this.controlled(tab.owner.conversationId);
  }
  private controlled(conversationId: string) {
    return [...this.runs.values()].some(
      (r) => r.owner.conversationId === conversationId && !r.lease.signal.aborted,
    );
  }
  state(): BrowserState {
    return {
      available: !this.disposed,
      tabs: [...this.tabs.values()].map((t) => ({
        ...t.info,
        controlled: this.controlled(t.info.conversationId),
        ...this.holdInfo(t),
        ...(this.agentHere(t) ? { agent: true } : {}),
        ...(this.pinned.has(t.info.id) ? { pinned: true } : {}),
        ...(t.video ? { video: true } : {}),
      })),
      active: { ...this.active },
      passwordStorage: this.vault.available,
    };
  }
  private publish() {
    if (this.publishing || this.disposed) return;
    this.publishing = true;
    queueMicrotask(() => {
      this.publishing = false;
      const state = this.state();
      // To the pages that follow the browser, not to every page of the app: beside the native
      // shell they are many (a page per chat, the composer, the overlay…), most never read
      // it, and it carries every tab's favicon as a data URL at each change.
      for (const page of this.host.pages()) if (this.following.has(page)) page.send("browser.state", state);
      this.onState?.(state);
      this.onRemote?.published();
    });
  }
  /** The lists change often while a file transfers: one message per tick. */
  private downloadsPending = false;
  private publishDownloads() {
    if (this.downloadsPending || this.disposed) return;
    this.downloadsPending = true;
    setTimeout(() => {
      this.downloadsPending = false;
      if (!this.host.pages().length) return;
      void this.listDownloads().then((downloads) =>
        this.host.send("browser.downloads", downloads),
      );
    }, 150);
  }
  /**
   * Why no other page can open now, or null. Not a fixed number of tabs: what
   * the pages already use in memory, against the machine's. Each page process
   * is counted, plus a typical new one; past 60 % of the memory installed the
   * system would start swapping the person's own work.
   */
  private full(): string | null {
    if (this.tabs.size >= MAX_TABS)
      return `${this.tabs.size} tabs are open, the most Cadrega keeps at once.`;
    const pages = app
      .getAppMetrics()
      .filter((p) => p.type === "Tab")
      .reduce((sum, p) => sum + p.memory.workingSetSize * 1024, 0);
    const budget = totalmem() * 0.6;
    if (pages + PAGE_ESTIMATE > budget)
      return `Open pages already use ${(pages / 2 ** 30).toFixed(1)} GB of this machine's ${(totalmem() / 2 ** 30).toFixed(0)} GB.`;
    return null;
  }
  private profilesOf(conversationId: string) {
    return [
      ...new Set([
        this.profile({ conversationId, cwd: "" }),
        ...[...this.tabs.values()]
          .filter((t) => t.owner.conversationId === conversationId)
          .map((t) => t.profile),
      ]),
    ];
  }
  private async listDownloads(conversationId?: string) {
    const profiles = conversationId
      ? this.profilesOf(conversationId)
      : [...new Set([...this.tabs.values()].map((t) => t.profile))];
    return this.downloads.list(profiles);
  }
  private require(id: string, owner?: BrowserOwner) {
    const tab = this.tabs.get(id);
    if (!tab && !this.closed.has(id))
      throw new BrowserError(
        "InvalidArguments",
        `No tab has the ID ${JSON.stringify(id.slice(0, 80))}. Copy a tab ID from tabs or open.`,
        { phase: "arguments" },
      );
    if (!tab || tab.view.webContents.isDestroyed())
      throw new BrowserError(
        "TabClosed",
        "This tab is closed. List tabs or open a new one.",
        { phase: "routing" },
      );
    if (owner && owner.conversationId !== tab.info.conversationId)
      throw new BrowserError(
        "TabNotOwned",
        "This tab belongs to another conversation. Use a tab ID from tabs or open.",
        { phase: "routing" },
      );
    return tab;
  }
  private nameTab(conversationId: string, id: string) {
    const names = this.names.get(conversationId) ?? new Map<string, string>();
    this.names.set(conversationId, names);
    const count = (this.named.get(conversationId) ?? 0) + 1;
    this.named.set(conversationId, count);
    const name = `t${count}`;
    names.set(name, id);
    this.nameOf.set(id, name);
    return name;
  }
  /**
   * A closed page's names go when it is no longer remembered as closed: from then on its
   * name is no tab's, as its ID is (`fromAgent`). Kept, every page ever opened left its
   * names here for as long as the app stayed open.
   */
  private forgetNames(id: string) {
    this.nameOf.delete(id);
    for (const names of this.names.values())
      for (const [name, tab] of names) if (tab === id) names.delete(name);
  }
  /**
   * The agent's name for a page as its ID; no name, the page it opened or
   * named last (or its only one). One that names nothing fails with the pages
   * it has.
   */
  private fromAgent(owner: BrowserOwner, action: BrowserAction): BrowserAction {
    if (!("tabId" in action)) return action;
    const conversation = owner.conversationId;
    const open = [...this.tabs.values()].filter((t) => t.info.conversationId === conversation);
    const given = action.tabId.trim().toLowerCase();
    const id = given
      ? (this.names.get(conversation)?.get(given) ?? action.tabId)
      : (this.current.get(conversation) ?? (open.length === 1 ? open[0]!.info.id : undefined));
    if (id && (this.tabs.has(id) || this.closed.has(id))) {
      if (this.tabs.get(id)?.info.conversationId === conversation) this.current.set(conversation, id);
      return { ...action, tabId: id };
    }
    throw new BrowserError(
      "InvalidArguments",
      `${given ? `No tab is called ${JSON.stringify(action.tabId.slice(0, 80))}.` : "Name the tab with tabId."} ${
        open.length
          ? `Your tabs: ${open.map((t) => `${t.name} (${JSON.stringify((t.info.title || t.info.url).slice(0, 60))})`).join(", ")}.`
          : "You have no tab open: open one."
      }`,
      { phase: "arguments" },
    );
  }
  /** A result as the agent reads it: pages by name, without the conversation's ID beside them. */
  private forAgent(value: unknown): unknown {
    if (typeof value === "string") return this.nameOf.get(value) ?? value;
    if (Array.isArray(value)) return value.map((v) => this.forAgent(v));
    if (!value || typeof value !== "object") return value;
    const tab = this.nameOf.has((value as { id?: unknown }).id as string);
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !(tab && key === "conversationId"))
        .map(([key, v]) => [key, this.forAgent(v)]),
    );
  }
  /** The one profile every page uses (browser-profile.ts): the person's sign-ins, passwords, history and downloads, in every chat. */
  private profile(_owner?: BrowserOwner) {
    return SHARED_PROFILE;
  }
  /** What stays a chat's own: the evidence of its screenshots. */
  private chatKey(owner: BrowserOwner) {
    return createHash("sha256").update(owner.conversationId).digest("hex");
  }
  private create(
    owner: BrowserOwner,
    openerId?: string,
    popup?: PopupOptions,
    /** The shell's, for a tab it shows before it exists (helper mode). */
    id: string = randomUUID(),
  ): Runtime {
    // Every tab of this Mac's browser is made here: for a window on another Computer, only once
    // this Mac has consented (computer.ts), whoever asks: a page, the shell, a restored workspace.
    if (!granted("browser", actor())) throw new Error(t("desktop.power.browserNotGranted", { computer: remoteComputer() ?? "" }));
    if (this.disposed)
      throw new BrowserError("TabClosed", "The browser is closing.", { phase: "routing" });
    const full = this.full();
    if (full)
      throw new BrowserError(
        "LimitReached",
        `${full} Close tabs you no longer need, then try again.`,
        { phase: "routing", retryable: true, details: { tabs: this.tabs.size } },
      );
    const partition = SHARED_PARTITION;
    const profile = session.fromPartition(partition);
    if (!this.configured.has(partition)) {
      this.configured.add(partition);
      refusePermissions(profile);
      guardSession(profile);
      // A form the person sends in a page they hold makes it theirs (hold.ts). Only the
      // documents' requests reach JavaScript: the filter is applied before.
      profile.webRequest.onSendHeaders({ urls: ["<all_urls>"], types: ["mainFrame", "subFrame"] }, (details) =>
        this.documentSent(details),
      );
      // A person's download goes to the Downloads folder and into the panel's
      // list; a page driven by an agent downloads nothing.
      profile.on("will-download", (event, item, contents) => {
        const tab = [...this.tabs.values()].find(
          (t) => t.view.webContents === contents,
        );
        // Delivery 3: a page a window elsewhere holds is that person's: its download goes on, and is said to them.
        const remote = !!tab && tab.hold.holder.kind === "remote";
        const controlled = !tab || (this.controlled(tab.owner.conversationId) && !remote);
        if (controlled) return event.preventDefault();
        tab.downloadAt = Date.now();
        // Not discarded while it downloads (browser-discard.ts): counted until the item is done, however.
        tab.unfinished = (tab.unfinished ?? 0) + 1;
        // And the helper not retired (`quiescence`), even once its tab has closed.
        this.downloading++;
        item.once("done", () => {
          tab.unfinished = Math.max(0, (tab.unfinished ?? 1) - 1);
          this.downloading = Math.max(0, this.downloading - 1);
        });
        const downloadId = this.downloads.start(item, tab.profile, tab.owner.conversationId);
        if (downloadId && remote) this.onRemote?.downloaded(tab.info.id, downloadId, item);
        this.publishDownloads();
      });
    }
    const view = new WebContentsView({
      ...(popup?.webContents ? { webContents: popup.webContents } : {}),
      webPreferences: {
        ...popup?.webPreferences,
        session: profile,
        partition,
        preload: undefined,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        webviewTag: false,
        backgroundThrottling: true,
        ...checkWebPreferences(),
      },
    });
    view.setBounds({ x: 0, y: 0, width: 1280, height: 800 });
    const wc = view.webContents;
    const tab: Runtime = {
      view,
      page: Object.assign(new BrowserPage(wc), {
        unrenderable: () =>
          app.isHidden()
            ? "Cadrega is hidden (Cmd+H), so no page can be captured until it is shown again. Snapshots and actions still work."
            : null,
      }),
      owner: { ...owner, runId: undefined },
      profile: this.profile(owner),
      name: "",
      life: ++this.lives,
      remoteDocument: 0,
      shownAt: Date.now(),
      surfacedAt: Date.now(),
      hold: new PageHold({
        fieldInUse: () => this.fieldInUse(tab),
        onChange: (state, previous) => this.holdChanged(tab, state, previous),
      }),
      info: {
        id,
        conversationId: owner.conversationId,
        url: "about:blank",
        title: t("desktop.browser.newTab"),
        loading: false,
        canBack: false,
        canForward: false,
        generation: 1,
        document: 0,
        viewport: { mode: "fit" },
        openerId,
        controlled: false,
      },
    };
    this.closed.delete(id);
    tab.name = this.nameTab(owner.conversationId, tab.info.id);
    tab.page.onPointer = (point, wait) => this.aim(tab, point, wait);
    // Whether anyone draws the pointer: the page is the one the agent is on (the panel, the
    // native shell's panel and the deck's cards draw it there).
    tab.page.wantsPointer = () => this.agentHere(tab);
    this.tabs.set(tab.info.id, tab);
    this.active[owner.conversationId] = tab.info.id;
    if (!popup?.webContents) this.layout();
    const refresh = () => {
      if (wc.isDestroyed()) return;
      Object.assign(tab.info, {
        url: wc.getURL() || "about:blank",
        title: wc.getTitle() || "Browser",
        loading: wc.isLoading(),
        canBack: wc.navigationHistory.canGoBack(),
        canForward: wc.navigationHistory.canGoForward(),
      });
      this.publish();
    };
    wc.on("did-start-loading", refresh);
    wc.on("did-stop-loading", () => {
      refresh();
      if (this.touchedBy(tab.info.id)) this.worked(tab);
      else if (this.pinned.has(tab.info.id)) this.picture(tab);
      if (tab.failure && !tab.failureDrawn) void this.drawFailure(tab);
      if (/^https?:/.test(tab.info.url) && !tab.info.error && !tab.failure) {
        // This fires for every frame's load and every reload: only a new address
        // the person went to counts, and a page an agent is driving is not theirs.
        const visit = !!tab.newVisit && !this.touchedBy(tab.info.id);
        this.history.record(
          this.profile(tab.owner),
          tab.info.url,
          tab.info.title,
          tab.info.favicon,
          visit,
          visit && !!tab.typedVisit,
        );
        tab.newVisit = false;
        tab.typedVisit = false;
      }
    });
    wc.on("page-title-updated", refresh);
    // A playing video: «Video in PiP» can float it (`videoPip`), and a pinned page's card says so.
    wc.on("media-started-playing", () => this.playing(tab, true));
    wc.on("media-paused", () => this.playing(tab, false));
    wc.on("console-message", (details) =>
      tab.page.console(details.level, details.message, details.sourceId, details.lineNumber),
    );
    wc.on("page-favicon-updated", (_event, favicons) => {
      void this.favicon(tab, favicons[0]);
    });
    wc.on("did-navigate", () => {
      // A new document has lost the fixed viewport's emulation: without it the
      // page lays out at the panel's width while input keeps the old scale.
      if (tab.info.document === 0 || tab.info.viewport.mode === "fixed")
        this.viewport(tab);
      tab.info.document++;
      tab.remoteDocument++;
      tab.typed = false;
      // The old document's players went with it.
      if (tab.players) {
        tab.players = 0;
        this.playing(tab, false);
      }
      tab.info.favicon = undefined;
      const address = wc.getURL();
      if (address !== tab.visited) tab.newVisit = true;
      tab.visited = address;
      // The address the person typed (or chose from the field's list) has come: its visit is a typed one.
      tab.typedVisit = !!tab.typing;
      tab.typing = undefined;
      // A document of a site's is the tab's: Cadrega's own page and its words go. Not before: until
      // then the page shown is still Cadrega's (a retry that fails again replaces it), and a link
      // of its is read only while it is (`will-frame-navigate` comes after the navigation starts).
      tab.failure = undefined;
      tab.failureDrawn = false;
      tab.info.failure = undefined;
      tab.info.find = undefined;
      tab.page.reset();
      refresh();
    });
    wc.on("found-in-page", (_event, result) => {
      tab.info.find = { active: result.activeMatchOrdinal, matches: result.matches };
      this.publish();
    });
    wc.on("did-navigate-in-page", (_event, _url, main) => {
      tab.page.invalidate();
      // Delivery 3: a page's own history (a site of one page) is another document for input aimed from elsewhere.
      if (main) tab.remoteDocument++;
      refresh();
    });
    wc.on("did-start-navigation", (_e, _url, _same, main) => {
      if (main) tab.page.invalidate();
    });
    const guard = (
      event: Electron.Event,
      details: string | { url: string },
    ) => {
      const url = typeof details === "string" ? details : details.url;
      try {
        if (url !== "about:blank") browserUrl(url);
      } catch {
        event.preventDefault();
        // Already prevented: the probe is the shield's; in the background it says so and nothing follows.
        if (!/^https?:|^about:blank$/.test(url) && !refusedInBackground("navigate to an external protocol")) nativeInteraction(() => {}, "navigate to an external protocol");
      }
    };
    wc.on("will-navigate", guard);
    wc.on("will-redirect", guard);
    wc.on("will-frame-navigate", (details) => {
      // Cadrega's own page's two links: taken here, only while that page is the tab's, and
      // never a navigation (the guard refuses the address from anywhere).
      if (details.url.startsWith("cadrega-error:") && details.isMainFrame) this.errorLink(tab, details.url);
      guard(details, details);
    });
    wc.on("before-input-event", (_event, input) => {
      tab.page.invalidate();
      if (input.type === "keyDown") {
        tab.typed = true;
        this.humanInput(tab, { type: "keyDown", key: input.key, code: input.code, control: input.control, meta: input.meta, alt: input.alt, shift: input.shift });
      }
    });
    wc.on("before-mouse-event", (_event, input) => {
      if (input.type === "mouseDown" || input.type === "mouseWheel") {
        tab.page.invalidate();
        this.humanInput(tab, { type: input.type, x: input.x, y: input.y });
      }
    });
    wc.on("render-process-gone", () => this.pageGone(tab));
    wc.on("did-fail-load", (_e, code, description, url, main) => {
      if (!main) return;
      const typed = tab.typing?.text;
      tab.typing = undefined;
      tab.typedVisit = false;
      if (code !== -3) return this.fail(tab, code, description, url, typed);
      // A load cut short leaves the page that was there (a new address typed over it, a
      // download): only a tab it left with nothing in it says so.
      setTimeout(() => {
        if (wc.isDestroyed() || wc.isLoading() || tab.failure || !/^https?:/i.test(url)) return;
        if (tab.downloadAt && Date.now() - tab.downloadAt < 5000) return;
        const now = wc.getURL();
        if (!now || now === "about:blank") this.fail(tab, code, description, url, typed);
      }, 400);
    });
    wc.on("destroyed", () => this.remove(tab.info.id));
    if (openerId)
      (wc as NodeJS.EventEmitter).on("close", (event: Electron.Event) => {
        if (this.tabs.has(tab.info.id)) {
          event.preventDefault();
          setImmediate(() => this.remove(tab.info.id));
        }
      });
    wc.setWindowOpenHandler((details) => {
      try {
        if (details.url !== "about:blank") browserUrl(details.url);
      } catch {
        return { action: "deny" };
      }
      if (this.full()) return { action: "deny" };
      // Each popup listens on its opener; a page opening many is not a leak.
      if (wc.getMaxListeners() < 64) wc.setMaxListeners(64);
      return {
        action: "allow",
        overrideBrowserWindowOptions: { webPreferences: checkWebPreferences() },
        createWindow: (options) => {
          // Electron constructs the opener relationship and preserves POST bodies.
          // Loading this URL ourselves would silently break OAuth/blank popups.
          const child = this.create(tab.owner, tab.info.id, options);
          // A sign-in window of a page the agent works on is part of its work.
          for (const run of this.runs.values())
            if (run.touched.has(tab.info.id)) run.touched.add(child.info.id);
          // A popup is one more tab of the panel, in front of its opener.
          setImmediate(() => {
            if (!this.tabs.has(child.info.id) || this.disposed) return;
            this.layout();
            this.publish();
            if (
              !(options as PopupOptions).webContents &&
              details.url !== "about:blank"
            )
              void loadPage(actor(), child.view.webContents, details.url, "tab").catch(() => {});
          });
          return child.view.webContents;
        },
      };
    });
    this.publish();
    return tab;
  }
  private remove(id: string) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    this.tabs.delete(id);
    this.shown.delete(id);
    this.drop(id);
    this.closed.add(id);
    if (this.closed.size > 1024) {
      const oldest = this.closed.values().next().value!;
      this.closed.delete(oldest);
      this.forgetNames(oldest);
    }
    this.pinned.delete(id);
    this.watched.delete(id);
    clearInterval(this.pinTimers.get(id));
    this.pinTimers.delete(id);
    if (this.pointers.delete(id) || this.pointing.has(id)) this.syncCursor(true);
    tab.hold.dispose();
    this.onRemote?.closed(id);
    tab.page.close();
    tab.view.setVisible(false);
    if (tab.parent && !tab.parent.isDestroyed())
      tab.parent.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed())
      tab.view.webContents.close({ waitForBeforeUnload: false });
    if (tab.window && !tab.window.isDestroyed()) tab.window.destroy();
    for (const child of [...this.tabs.values()])
      if (child.info.openerId === id) this.remove(child.info.id);
    if (this.active[tab.owner.conversationId] === id)
      this.active[tab.owner.conversationId] =
        [...this.tabs.values()].findLast(
          (t) => t.owner.conversationId === tab.owner.conversationId,
        )?.info.id ?? "";
    this.publish();
  }
  setSurface(value: BrowserSurface) {
    this.surface = surfaceSchema.parse(value);
    this.layout();
  }
  private detach(tab: Runtime) {
    if (tab.parent && !tab.parent.isDestroyed())
      tab.parent.contentView.removeChildView(tab.view);
    tab.parent = undefined;
  }
  private layout() {
    if (this.disposed) return;
    if (!this.root) return this.layoutAlone();
    const root = this.root;
    if (root.isDestroyed()) return;
    const onScreen = !root.isMinimized() && root.isVisible();
    const staged: Runtime[] = [];
    for (const tab of this.tabs.values()) {
      if (
        onScreen &&
        this.surface.tabId === tab.info.id &&
        this.surface.bounds &&
        !this.surface.occluded
      ) {
        this.attach(
          tab,
          root,
          windowBounds(root, this.surface.bounds),
        );
      } else if (
        !onScreen &&
        !app.isHidden() &&
        this.controlled(tab.owner.conversationId)
      )
        staged.push(tab);
      else this.park(tab);
    }
    this.restage(staged);
    this.syncCursor(false);
  }
  /**
   * Helper mode: each page in its own window. The ones the shell shows are on
   * screen at its size; a page an agent drives stays on screen too, at the size
   * it had, so it keeps drawing for its captures; the others are parked, their
   * window off screen. A parked page still captures (previews), as in the panel.
   */
  private layoutAlone() {
    for (const tab of this.tabs.values()) {
      const shown = this.shown.get(tab.info.id);
      // A page the person pinned in the picture-in-picture goes on drawing too, for its card's
      // pictures (and its video, which Chromium pauses or stops drawing in a hidden page).
      // Delivery 3: a page watched from a window elsewhere goes on drawing too, for its pictures.
      if (!shown && (app.isHidden() || (!this.controlled(tab.owner.conversationId) && !this.pinned.has(tab.info.id) && !this.watched.has(tab.info.id)))) {
        this.park(tab);
        continue;
      }
      const box = tab.view.getBounds();
      const size =
        shown ??
        (box.width > 1 && box.height > 1
          ? { width: box.width, height: box.height }
          : { width: 1280, height: 800 });
      const window = this.windowOf(tab);
      const [width, height] = window.getContentSize();
      if (width !== size.width || height !== size.height)
        window.setContentSize(size.width, size.height);
      this.attach(tab, window, { x: 0, y: 0, ...size });
      if (!window.isVisible()) window.showInactive();
    }
  }
  /** A page's own window in helper mode: nobody sees it, it takes no clicks
   * and it follows every desktop, as the stage does. */
  private windowOf(tab: Runtime) {
    if (tab.window && !tab.window.isDestroyed()) return tab.window;
    const box = tab.view.getBounds();
    const window = createBaseWindow({
      show: false,
      frame: false,
      ...this.origin,
      width: Math.max(1, box.width),
      height: Math.max(1, box.height),
      ...UNSEEN,
    });
    unseen(window);
    tab.window = window;
    return window;
  }
  /** The tab the panel shows right now, if a person can see it. */
  private shownTab() {
    const root = this.root;
    if (
      !root ||
      root.isDestroyed() ||
      root.isMinimized() ||
      !root.isVisible() ||
      this.surface.occluded ||
      !this.surface.bounds
    )
      return undefined;
    const tab = this.surface.tabId ? this.tabs.get(this.surface.tabId) : undefined;
    return tab && tab.parent === root ? tab : undefined;
  }
  /** A point of the page, in the overlay's pixels: the page's zoom and a
   * fixed viewport's shrink both scale what the person sees. */
  private overlayPoint(tab: Runtime, point: { x: number; y: number }) {
    const scale =
      tab.view.webContents.getZoomFactor() * tab.page.inputScale;
    return { x: point.x * scale, y: point.y * scale };
  }
  private placeCursor(tab: Runtime) {
    if (!this.root || !this.cursor) return;
    const content = this.root.getContentBounds(),
      view = tab.view.getBounds();
    const card = this.chatCard?.();
    const clip =
      card &&
      card.x < view.x + view.width &&
      card.x + card.width > view.x &&
      card.y < view.y + view.height &&
      card.y + card.height > view.y
        ? [{ ...card, x: card.x - view.x, y: card.y - view.y }]
        : [];
    this.cursor.place(
      { x: content.x + view.x, y: content.y + view.y, width: view.width, height: view.height },
      clip,
    );
  }
  /** The page view's size in its points: what the pointer's points are measured in. */
  private viewFrame(tab: Runtime) {
    const box = tab.view.getBounds();
    return { width: box.width, height: box.height };
  }
  /** Someone drawing the agent's pointer (the native shell's overlay, the deck): told each change, and what is shown now. */
  hearCursor(listener: CursorListener) {
    this.cursorListeners.add(listener);
    return () => void this.cursorListeners.delete(listener);
  }
  /** Where the pointer is shown now, for a listener that starts late (a deck window that opens). */
  cursors(): CursorEvent[] {
    return [...this.pointing].flatMap(([id, key]) => {
      const tab = this.tabs.get(id);
      const [x, y] = key.split("|").map(Number);
      return tab ? [{ tabId: id, kind: "move" as const, x: x!, y: y!, animate: false, frame: this.viewFrame(tab) }] : [];
    });
  }
  /** Tells everyone drawing the pointer; the answers of those whose drawing the person sees, when its tip arrives. */
  private tellCursor(said: CursorEvent) {
    const event = { ...said, at: Date.now() };
    const arrivals: Promise<unknown>[] = [];
    for (const listener of this.cursorListeners) {
      try {
        const arrived = listener(event);
        if (arrived) arrivals.push(arrived.catch(() => undefined));
      } catch (error) {
        console.error("Browser: a pointer's listener failed", error);
      }
    }
    return arrivals;
  }
  /**
   * The agent is about to act here: the pointer flies there first, wherever the page is drawn
   * (the panel, the native shell's panel, the deck's cards), if it is the page the agent is on
   * and nobody else holds it. The input waits for the tip the person watches, 600 ms at most,
   * only when the app is in front and the page in its panel.
   */
  private async aim(tab: Runtime, point: { x: number; y: number }, wait = true) {
    this.pointers.set(tab.info.id, { x: point.x, y: point.y });
    if (!this.agentHere(tab)) return;
    const at = this.overlayPoint(tab, point);
    const animate = this.appActive();
    this.pointing.set(tab.info.id, `${at.x}|${at.y}`);
    const arrivals: Promise<unknown>[] = [];
    if (this.root && this.cursor && this.shownTab() === tab) {
      this.placeCursor(tab);
      this.cursorAt = `${tab.info.id}|${at.x}|${at.y}`;
      arrivals.push(this.cursor.move(at, animate, animate && wait ? 600 : 0));
    }
    arrivals.push(...this.tellCursor({ tabId: tab.info.id, kind: "move", x: at.x, y: at.y, animate, flight: true, frame: this.viewFrame(tab) }));
    if (wait && animate && arrivals.length) await Promise.race([Promise.all(arrivals), delay(600)]);
  }
  /**
   * The pointer is drawn on the page its agent acts on now, at its last point there, between two
   * actions too, however long it thinks (`agentOn`). It goes when the turn ends, when the agent
   * turns to another tool or another page, when the person holds or takes the page, and when the
   * page closes; it comes back where it was when the agent is on the page again or the person
   * gives it back. The panel's own overlay draws it only over the tab on screen.
   */
  private syncCursor(animate: boolean) {
    const want = new Map<string, { tab: Runtime; at: { x: number; y: number } }>();
    for (const tab of this.tabs.values()) {
      const pointer = this.pointers.get(tab.info.id);
      if (pointer && this.agentHere(tab)) want.set(tab.info.id, { tab, at: this.overlayPoint(tab, pointer) });
    }
    for (const id of [...this.pointing.keys()])
      if (!want.has(id)) {
        this.pointing.delete(id);
        const tab = this.tabs.get(id);
        void this.tellCursor({ tabId: id, kind: "hide", x: 0, y: 0, animate, frame: tab ? this.viewFrame(tab) : { width: 0, height: 0 } });
      }
    for (const [id, { tab, at }] of want) {
      const key = `${at.x}|${at.y}`,
        was = this.pointing.get(id);
      if (was === key) continue;
      this.pointing.set(id, key);
      void this.tellCursor({ tabId: id, kind: was === undefined && animate ? "appear" : "move", x: at.x, y: at.y, animate: false, frame: this.viewFrame(tab) });
    }
    if (!this.cursor) return;
    const tab = this.shownTab();
    const shown = tab && want.get(tab.info.id);
    if (!tab || !shown) {
      this.cursor.hide(animate);
      return;
    }
    this.placeCursor(tab);
    // Shown again, or on another tab: the pointer jumps to where the agent last acted on the
    // tab now on screen (fading in, when `animate`).
    const key = `${tab.info.id}|${shown.at.x}|${shown.at.y}`;
    if (!this.cursor.visible || this.cursorAt !== key) {
      this.cursorAt = key;
      void (animate && !this.cursor.visible ? this.cursor.appear(shown.at) : this.cursor.move(shown.at, false, 0));
    }
  }
  /** Which tab and point the pointer was last placed at. */
  private cursorAt = "";
  /**
   * The person pressed, scrolled or typed in a page an agent is driving. The agent's command
   * on it stops at once, so the two never act on the page together, and the page is held for
   * the person: a brief touch gives it back by itself after a quiet time, real use makes it
   * theirs (packages/browser/src/hold.ts). The agent's own input, which the page reports as
   * trusted too, is recognised and never counts. Other pages stay the agent's.
   */
  private humanInput(tab: Runtime, input: PageInputEvent) {
    if (!this.controlled(tab.owner.conversationId)) return;
    if (tab.hold.state.mode === "taken") return;
    const kind = personInput(input, (event) => tab.page.ownInput(event));
    if (!kind) return;
    // A key that writes holds the page at once, and makes it theirs if a field has the focus.
    this.personActed(tab, kind === "write" ? "key" : kind);
    if (kind === "write") {
      // The page's answer counts only in the hand-over it was asked in: one that comes after
      // «Restituisci all'agente» or a new turn never takes the page back (hold.generation).
      const generation = tab.hold.generation;
      void this.focusedField(tab).then((field) => {
        if (field?.editable && tab.hold.generation === generation) this.personActed(tab, "text");
      });
    }
  }
  /** The person's input, classified: the hold hears it and the command in flight stops. */
  private personActed(tab: Runtime, kind: PersonInput) {
    if (!this.controlled(tab.owner.conversationId) || tab.hold.state.mode === "taken") return;
    const state = tab.hold.input(kind);
    if (tab.interrupt && !tab.interrupt.signal.aborted)
      tab.interrupt.abort(state.mode === "taken" ? takenError(state.reason) : touchedError());
  }
  /** A document requested by a page: a form the person sent, when it is a POST in a page they hold. */
  private documentSent(details: Electron.OnSendHeadersListenerDetails) {
    if (details.method !== "POST" || details.webContentsId === undefined) return;
    for (const tab of this.tabs.values())
      if (!tab.view.webContents.isDestroyed() && tab.view.webContents.id === details.webContentsId) {
        if (tab.hold.state.mode === "held") this.personActed(tab, "submit");
        return;
      }
  }
  /** The hold changed: the person's notice, the agent's pointer and the deck follow. */
  private holdChanged(tab: Runtime, state: HoldState, previous: HoldState) {
    // The pointer and the tab's mark go while the person holds or takes the page, and come back
    // where they were when it is given back.
    if (state.mode !== previous.mode) this.syncCursor(true);
    // While held, each input moves `until`: said again only when it moved by a quarter of a
    // second (a wheel turn is dozens of events), and not at all while a field keeps it.
    if (state.mode === "held" && previous.mode === "held" && state.field === previous.field)
      if (state.field || (tab.heldSaid !== undefined && state.until - tab.heldSaid < 250)) return;
    tab.heldSaid = state.mode === "held" ? state.until : undefined;
    this.publish();
    this.recard(tab);
  }
  /**
   * What the hold says to the app and the deck: the page held until when, or taken. A page the
   * agent has not worked on in its turn is held all the same (its commands would wait), but
   * says nothing: «l'agente riprende» would be about a page the agent is not using.
   */
  private holdInfo(tab: Runtime): Pick<BrowserTab, "takenOver" | "held"> {
    const state = tab.hold.state;
    if (state.mode === "taken") return { takenOver: true };
    if (state.mode === "held" && this.touchedBy(tab.info.id))
      return { held: { until: state.until, ...(state.field ? { field: true } : {}) } };
    return {};
  }
  /**
   * The field that has the focus in the page, through open shadow roots and same-site frames,
   * read in an isolated world the page cannot change; a cross-site frame's own process is read
   * through its frame (its main world). Null when the page cannot be read in half a second.
   */
  private async focusedField(tab: Runtime): Promise<{ editable: boolean; text: boolean } | null> {
    const wc = tab.view.webContents;
    if (wc.isDestroyed()) return null;
    const timeout = <T>(work: Promise<T>) =>
      Promise.race([work, delay(500).then(() => null)]).catch(() => null);
    const main = await timeout(wc.executeJavaScriptInIsolatedWorld(FOCUS_WORLD, [{ code: FOCUSED_FIELD }]) as Promise<FocusedField>);
    if (!main || !main.frame) return main;
    // The focus is in a cross-site frame: the one whose document has it says.
    const frames = wc.isDestroyed() ? [] : wc.mainFrame.framesInSubtree.filter((f) => f !== wc.mainFrame && !f.isDestroyed());
    const answers = await Promise.all(frames.map((f) => timeout(f.executeJavaScript(`document.hasFocus() && ${FOCUSED_FIELD}`) as Promise<FocusedField | false>)));
    const found = answers.find((a): a is FocusedField => !!a && !a.frame);
    // A focused frame that cannot be read is taken to be a field with text the person may be
    // writing in: it holds the page as one does, for as long (HOLD_FIELD_MS).
    return found ?? { editable: true, text: true };
  }
  /** Whether a field with text has the focus: the page is not given back while one has. */
  private async fieldInUse(tab: Runtime) {
    const field = await this.focusedField(tab);
    return !!field?.editable && field.text;
  }
  /** Delivery 3: what a window elsewhere does to this Computer's pages (browser-remote-host.ts) is told here. */
  onRemote?: { published(): void; closed(id: string): void; downloaded(tabId: string, downloadId: string, item: Electron.DownloadItem): void };
  private lives = 0;
  /** Delivery 3: pages watched from a window elsewhere: they go on drawing (layoutAlone). */
  private watched = new Set<string>();
  /** Whether a window on another Computer watches this tab now: its own shell then does not freeze it (shell-host.ts `freeze`). */
  watchedElsewhere(id: string) {
    return this.watched.has(id);
  }

  /**
   * Whether a surface of the shell shows a tab or keeps it resting (helper mode: shell-host.ts sets
   * it). Without it, no page is ever discarded.
   */
  surfaced?: (tabId: string) => boolean;
  private sweeper?: ReturnType<typeof setInterval>;
  /** A check's cap on the delays (CADREGA_CHECK_SURFACE_DELAYS), honoured only in a shielded check. */
  private discardTimes() {
    const cap = isShielded() ? Number(process.env.CADREGA_CHECK_SURFACE_DELAYS) : undefined;
    return discardTimes(cap);
  }
  private discarding() {
    const { away, on } = this.discardTimes();
    // The policy's switch (surface-policy.json `browserDiscard`): off, nothing is ever looked at.
    if (!on) return;
    // Looked at a few times within the delay, at most every minute.
    this.sweeper = setInterval(() => this.discardIdle(), Math.max(500, Math.min(60_000, Math.round(away / 4))));
    this.sweeper.unref?.();
  }
  /**
   * The pages long unseen give their renderer back (browser-discard.ts): no surface for `browserAway`,
   * beyond the `browserKept` most recently shown, and nothing keeping them live (a turn at work in
   * their chat, an agent's command lately, the deck, a window elsewhere, sound or video, DevTools,
   * text put into them, a download, a load, a process shared with another page). Each one chosen is
   * then asked, at that moment, whether it holds anything (`pageHolds`: a field not at its default,
   * an editing host with content, a `beforeunload`), and goes only on a clear «nothing», and only if
   * nothing changed meanwhile (no use, no surface, nothing keeping it live). A question that cannot
   * be asked, or is not answered in time, keeps it. The ones chosen are returned (asked, not yet
   * discarded).
   */
  discardIdle(now = Date.now()) {
    if (!this.surfaced || this.disposed) return [];
    const times = this.discardTimes();
    if (!times.on) return [];
    // In a shielded check, why a page old enough stays live, once per reason (scripts/shell/vita-superfici.mjs scene=scarto).
    const say = (tab: Runtime, kept: string) => {
      if (process.env.CADREGA_SHELL_CHECK !== "1" || !isShielded() || tab.keptSaid === kept) return;
      tab.keptSaid = kept;
      const wc = tab.view.webContents;
      const shared = kept === "its process holds another page's frames" && !wc.isDestroyed() ? ` (${this.sharedProcess(wc)}, pid ${wc.getOSProcessId()})` : "";
      console.error(`Browser: check: tab ${tab.info.id.slice(0, 8)} kept live: ${kept}${shared}`);
    };
    const facts = [...this.tabs.values()].map((tab) => {
      const surfaced = this.shown.has(tab.info.id) || this.surfaced!(tab.info.id);
      if (surfaced) tab.surfacedAt = now;
      return { id: tab.info.id, surfaced, shownAt: tab.shownAt, surfacedAt: tab.surfacedAt, discarded: !!tab.discarded, kept: null as string | null, tab };
    });
    // What keeps a page live is asked only of the pages old enough to go.
    for (const f of facts) if (!f.surfaced && !f.discarded && now - f.surfacedAt >= times.away) f.kept = keptAlive(this.liveFacts(f.tab), now, times);
    const gone = discardable(facts, now, times);
    for (const f of facts) if (f.kept) say(f.tab, f.kept);
    for (const id of gone) {
      const tab = this.tabs.get(id)!;
      if (tab.asking) continue;
      tab.asking = true;
      const uses = tab.uses ?? 0;
      const unasked = (error: unknown) => `it could not be asked (${String((error as Error)?.message ?? error).slice(0, 120)})`;
      let answer: Promise<string | null>;
      try {
        answer = this.pageHolds(tab);
      } catch (error) {
        answer = Promise.resolve(unasked(error));
      }
      void answer.catch(unasked).then((held) => {
        tab.asking = false;
        if (this.disposed || this.tabs.get(id) !== tab || tab.discarded) return;
        const at = Date.now();
        const kept =
          held ??
          ((tab.uses ?? 0) !== uses || this.shown.has(id) || this.surfaced?.(id) ? "used while it was asked" : keptAlive(this.liveFacts(tab), at, times));
        if (kept) return say(tab, kept);
        this.discard(tab, at);
      });
    }
    return gone;
  }
  /** The question put to the page's documents, through its protocol for the question's length. */
  private pageHolds(tab: Runtime): Promise<string | null> {
    const wc = tab.view.webContents;
    const holder = {};
    return askPage(wc, {
      hold: () => holdDevTools(wc, holder),
      release: () => {
        if (!wc.isDestroyed()) releaseDevTools(wc, holder);
      },
    });
  }
  private liveFacts(tab: Runtime): LiveFacts {
    const wc = tab.view.webContents;
    const destroyed = wc.isDestroyed();
    return {
      driven: this.controlled(tab.owner.conversationId),
      agentAt: tab.agentAt,
      pinned: this.pinned.has(tab.info.id),
      inDeck: !!this.touchedBy(tab.info.id) || this.pip.has(tab.info.id),
      watched: this.watched.has(tab.info.id),
      playing: !!tab.video || (!destroyed && wc.isCurrentlyAudible()),
      devtools: !destroyed && wc.isDevToolsOpened(),
      typed: !!tab.typed,
      // Started (`downloadAt`) and not every one counted done.
      downloading: tab.downloadAt !== undefined && tab.unfinished !== 0,
      loading: destroyed || wc.isLoading(),
      sharedProcess: destroyed || !!this.sharedProcess(wc),
    };
  }
  /**
   * What else the page's renderer process holds (another page, or a frame of one), or null: ending
   * it would end that too. Said, in a check, beside why the page stays live.
   */
  private sharedProcess(wc: WebContents): string | null {
    const pid = wc.getOSProcessId();
    if (!pid) return "no process";
    for (const other of allContents.getAllWebContents()) {
      // A page whose renderer is gone (one given back, one crashed) holds no frame anywhere.
      if (other.id === wc.id || other.isDestroyed() || other.isCrashed()) continue;
      if (other.getOSProcessId() === pid) return `page ${other.id} (${other.getType()})`;
      let frames: Electron.WebFrameMain[];
      try {
        frames = other.mainFrame.framesInSubtree;
      } catch {
        continue; // its frames gone with its renderer («Render frame was disposed»)
      }
      if (frames.some((f) => f.osProcessId === pid)) return `a frame of page ${other.id} (${other.getType()})`;
    }
    return null;
  }
  /** The page's process ended: a new life for it; an error said, unless it was given back on purpose (`discard`). */
  private pageGone(tab: Runtime) {
    tab.page.close();
    tab.page.reset();
    tab.info.generation++;
    tab.life = ++this.lives;
    // Its players went with its renderer.
    if (tab.players) {
      tab.players = 0;
      this.playing(tab, false);
    }
    // The end the discard asked for (heard now, however late: a use may already be waking the
    // page), or a page given back and not back yet: no error, the tab as it was.
    const asked = tab.endAsked;
    tab.endAsked = false;
    if (!asked && !tab.discarded) tab.info.error = "Page process ended. Reload to recover.";
    this.publish();
  }
  /** Its renderer given back: the tab stays as it is (its history the WebContents' own); `awaken` loads it again. */
  private discard(tab: Runtime, now: number) {
    const wc = tab.view.webContents;
    if (wc.isDestroyed() || wc.isCrashed() || tab.discarded) return;
    tab.discarded = true;
    tab.endAsked = true;
    console.error(`Browser: tab ${tab.info.id.slice(0, 8)} gives its page back, unseen for ${Math.round((now - tab.surfacedAt) / 60000)} min`);
    wc.forcefullyCrashRenderer();
  }
  /**
   * Any use of a tab (the shell shows it, an agent's command, the chrome's commands, a window
   * elsewhere): counted, and a discarded page loaded again before anything acts on it, once however
   * many ask at once. It goes on only when the page's MAIN document has loaded again; otherwise
   * every caller hears a retryable failure that says the page could not be brought back, and the
   * tab stays discarded, for the next use to try again.
   */
  private awaken(tab: Runtime, signal?: AbortSignal): Promise<void> {
    tab.uses = (tab.uses ?? 0) + 1;
    if (!tab.discarded && !tab.waking) return Promise.resolve();
    tab.waking ??= (async () => {
      try {
        await wakeContents(tab.view.webContents, 15_000, !!tab.endAsked);
      } catch (error) {
        throw new BrowserError(
          "NavigationFailed",
          `The page could not be brought back: ${String((error as Error)?.message ?? error).slice(0, 200)}. Nothing was done on it; try again.`,
          { phase: "navigation", retryable: true, details: { tabId: tab.info.id } },
        );
      }
      tab.discarded = false;
    })().finally(() => {
      tab.waking = undefined;
    });
    return signal ? abortable(tab.waking, signal) : tab.waking;
  }
  /** A window on another Computer began to watch a tab: this Computer's shell wakes it if it froze it. */
  onWatched?: (id: string) => void;
  /** Delivery 3: this Computer's pages for a window elsewhere: read, opened, commanded, never forward in its own panel. */
  remoteAccess(): BrowserRemoteAccess {
    const view = (tab: Runtime): RemoteTabView => ({
      id: tab.info.id,
      conversationId: tab.owner.conversationId,
      life: tab.life,
      document: tab.remoteDocument,
      hold: tab.hold,
      info: tab.info,
      contents: tab.view.webContents,
      cursor: () => (this.agentHere(tab) ? (this.pointers.get(tab.info.id) ?? null) : null),
      expect: (input) => tab.page.expectInput(input),
      bounds: () => tab.view.getBounds(),
      // A use from elsewhere: counted; a discarded page's wake waited for (browser-discard.ts).
      ready: () => {
        tab.uses = (tab.uses ?? 0) + 1;
        return tab.discarded || tab.waking ? this.awaken(tab) : null;
      },
      input: () => {
        tab.typed = true;
      },
    });
    return {
      tabs: () => [...this.tabs.values()].map(view),
      tab: (id) => {
        const tab = this.tabs.get(id);
        return tab && view(tab);
      },
      open: async (conversationId, url) => {
        await this.restored;
        // The agents' tab of that chat stays theirs: the server's tab is made beside it, said `quiet`
        // so that this Computer's own panel does not come forward for it (workspace-state.ts).
        const active = this.active[conversationId];
        const tab = this.create({ conversationId, cwd: "" });
        tab.info.quiet = true;
        if (active !== undefined) this.active[conversationId] = active;
        void (async () => {
          // A page that has loaded nothing yet has no renderer for the page's protocol to attach to: the
          // agents' own `open` gives it a blank one first (`action`, above), and so must this. Without it
          // the navigation waited on the protocol and never began: «Apri» on the two real Macs (24 Nov)
          // made the tab, held it from the window that asked, and no document ever came.
          const wc = tab.view.webContents;
          if (!wc.getURL()) await loadPage(actor(), wc, "about:blank", "tab");
          await this.action({ conversationId, cwd: "" }, browserActionSchema.parse({ action: "navigate", tabId: tab.info.id, url }), AbortSignal.timeout(30000));
        })()
          // A load that fails draws its own page in the tab (`fail`); anything else is said here, never lost.
          .catch((error) => console.error(`Browser: the page opened for a window elsewhere did not load: ${String((error as Error)?.message ?? error).slice(0, 300)}`))
          .finally(() => this.quietAfter(tab));
        this.publish();
        return view(tab);
      },
      act: async (id, action) => {
        const tab = this.require(id);
        try {
          return await this.action({ conversationId: tab.owner.conversationId, cwd: "" }, browserActionSchema.parse({ tabId: id, ...action }), AbortSignal.timeout(30000));
        } finally {
          this.quietAfter(tab);
        }
      },
      interrupt: (id) => {
        const tab = this.tabs.get(id);
        if (tab?.interrupt && !tab.interrupt.signal.aborted) tab.interrupt.abort(takenError("kept"));
      },
      download: (id) => this.downloads.record(id),
      watch: (id, on) => {
        if (on ? this.watched.has(id) : !this.watched.delete(id)) return;
        if (on) this.watched.add(id);
        // Watched from another Computer: a page long unseen here is loaded again for it.
        const watchedTab = on ? this.tabs.get(id) : undefined;
        if (watchedTab)
          void this.awaken(watchedTab).catch((error) =>
            console.error(`Browser: tab ${id.slice(0, 8)} watched from elsewhere could not be brought back: ${String((error as Error)?.message ?? error).slice(0, 200)}`),
          );
        this.layout();
        if (on) this.onWatched?.(id);
      },
    };
  }
  /** After a command from elsewhere: the page's own protocol let go unless an agent's run still drives the chat. */
  private quietAfter(tab: Runtime) {
    if (this.tabs.get(tab.info.id) === tab && !this.controlled(tab.owner.conversationId)) tab.page.close();
  }
  /** «Restituisci all'agente»: the page goes back to the agent now. */
  handBack(id: string) {
    this.require(id).hold.handBack();
  }
  /** «Tienila»: the person keeps the page; the agent opens another for its work. */
  keep(id: string) {
    this.require(id).hold.keep();
  }
  /** From the core: the run's agent is now doing something other than browsing. */
  activity(runId: string, state: "idle") {
    const run = this.runs.get(runId);
    if (!run || state !== "idle") return;
    // A browser command still running: the other tool was called beside it.
    if (run.lease.diagnostics.pending > 0) return;
    this.present(run, { type: "tool" });
  }
  /** The run's agent moved in the browser (packages/browser/src/presence.ts): its mark and pointer follow. */
  private present(run: Run, event: Parameters<typeof presenceAfter>[1]) {
    const before = run.presence;
    run.presence = presenceAfter(before, event);
    if (run.presence.page === before.page && run.presence.idle === before.idle && run.presence.ended === before.ended) return;
    this.syncCursor(true);
    this.publish();
  }
  /** The run that holds this page's chat now, if its turn is still going. */
  private runOf(tab: Runtime) {
    for (const run of this.runs.values())
      if (run.owner.conversationId === tab.owner.conversationId && !run.closing && !run.lease.signal.aborted) return run;
    return undefined;
  }
  /** Whether the agent is using this page now: its mark in the tab bar, its pointer over the page. */
  private agentHere(tab: Runtime) {
    return agentOn(tab.info.id, this.runOf(tab)?.presence, tab.hold.state);
  }
  /** The pages that go on the stage, at the size they have in the panel. */
  private restage(tabs: Runtime[]) {
    if (!tabs.length || !this.root) {
      if (this.stage && !this.stage.isDestroyed() && this.stage.isVisible())
        this.stage.hide();
      return;
    }
    const stage = this.stageWindow(this.root);
    const sizes = tabs.map((tab) => {
      const box = tab.view.getBounds();
      return box.width > 1 && box.height > 1
        ? { width: box.width, height: box.height }
        : { width: 1280, height: 800 };
    });
    const [width, height] = [
      Math.max(...sizes.map((s) => s.width)),
      Math.max(...sizes.map((s) => s.height)),
    ];
    const [w, h] = stage.getContentSize();
    if (w !== width || h !== height) stage.setContentSize(width, height);
    tabs.forEach((tab, i) => this.attach(tab, stage, { x: 0, y: 0, ...sizes[i]! }));
    // Showing a window of a hidden app (Cmd+H) shows the whole app again. The
    // system brings the stage back with the others when the app returns.
    if (!stage.isVisible() && !app.isHidden()) stage.showInactive();
  }
  private stageWindow(root: BrowserWindow) {
    if (this.stage && !this.stage.isDestroyed()) return this.stage;
    const { x, y } = root.getBounds();
    const stage = createWindow({
      show: false,
      x,
      y,
      width: 1280,
      height: 800,
      frame: false,
      transparent: true,
      hasShadow: false,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      hiddenInMissionControl: true,
      backgroundColor: "#00000000",
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    stage.setOpacity(0);
    stage.setIgnoreMouseEvents(true);
    stage.excludedFromShownWindowsMenu = true;
    configureAuxiliaryWindow(stage);
    this.stage = stage;
    return stage;
  }
  /** Out of sight, still attached: in the app's window, or in helper mode in
   * its own, off screen. */
  private park(tab: Runtime) {
    const parent = this.root ?? this.windowOf(tab);
    if (parent.isDestroyed()) return;
    if (tab.parent !== parent) {
      this.detach(tab);
      parent.contentView.addChildView(tab.view);
      tab.parent = parent;
      if (parent === this.root) this.onStack?.();
    }
    tab.view.setVisible(false);
    if (parent === tab.window && parent.isVisible()) parent.hide();
  }
  private attach(
    tab: Runtime,
    parent: BaseWindow,
    bounds: Electron.Rectangle,
  ) {
    if (tab.parent !== parent) {
      this.detach(tab);
      parent.contentView.addChildView(tab.view);
      tab.parent = parent;
      if (parent === this.root) this.onStack?.();
    }
    tab.view.setVisible(true);
    const previous = tab.view.getBounds();
    if (JSON.stringify(previous) !== JSON.stringify(bounds)) {
      tab.view.setBounds(bounds);
      // Page coordinates are the view's own: moving it (panel to stage) keeps
      // what the agent observed; only a new size changes the layout.
      if (previous.width !== bounds.width || previous.height !== bounds.height)
        tab.page.invalidate();
    }
    this.viewport(tab);
  }
  private viewport(tab: Runtime) {
    const viewport = tab.info.viewport;
    tab.page.inputScale = 1;
    // Device emulation on a page that has not committed a navigation yet
    // crashes Electron 44: it is applied when the first one commits.
    if (!tab.view.webContents.getURL()) return;
    if (viewport.mode === "fit") tab.view.webContents.disableDeviceEmulation();
    else {
      const box = tab.view.getBounds();
      tab.page.inputScale = Math.min(
        1,
        box.width / viewport.width,
        box.height / viewport.height,
      );
      tab.view.webContents.enableDeviceEmulation({
        screenPosition: "desktop",
        screenSize: { width: viewport.width, height: viewport.height },
        viewPosition: { x: 0, y: 0 },
        viewSize: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1,
        scale: tab.page.inputScale,
      });
    }
  }
  /** Binds of one conversation, one after the other. */
  private binding = new Map<string, Promise<unknown>>();
  /**
   * The run's authority over its conversation's pages. One run at a time: a
   * bind waits for any other of the same conversation and ends the run
   * before it, so two leases never drive the same tabs.
   */
  bind(raw: BrowserOwner) {
    const owner = ownerSchema.parse(raw);
    const previous = this.binding.get(owner.conversationId) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => this.bindNow(owner));
    this.binding.set(owner.conversationId, next);
    void next.finally(() => {
      if (this.binding.get(owner.conversationId) === next) this.binding.delete(owner.conversationId);
    }).catch(() => {});
    return next;
  }
  private async bindNow(owner: BrowserOwner) {
    if (!owner.runId || this.disposed)
      throw new Error("Browser run is unavailable");
    await this.takeControl(owner.conversationId);
    if (this.revoked.has(owner.runId))
      throw new Error("Browser run already ended");
    for (const tab of this.tabs.values())
      if (tab.owner.conversationId === owner.conversationId) tab.hold.reset();
    const run: Run = { owner, lease: new BrowserLease(), touched: new Set(), presence: NO_PRESENCE };
    this.runs.set(owner.runId, run);
    try {
      run.server = await serveBrowser(run.lease, async (action, signal) => {
        let value: unknown;
        // The page this command names is the one the agent is on now: its mark and pointer go there.
        if ("tabId" in action && action.tabId && action.action !== "close") this.present(run, { type: "acted", page: action.tabId });
        try {
          value = await this.action(owner, action, signal);
          if (action.action === "open") {
            this.current.set(owner.conversationId, (value as { tab: BrowserTab }).tab.id);
            this.present(run, { type: "acted", page: (value as { tab: BrowserTab }).tab.id });
          }
          value = this.noted(action, value);
        } catch (error) {
          this.commanded(run, action, undefined);
          if (!(error instanceof BrowserError)) throw error;
          throw new BrowserError(error.code, error.message, {
            phase: error.phase,
            retryable: error.retryable,
            effectMayHaveCommitted: error.effectMayHaveCommitted,
            details: this.forAgent(error.details) as Record<string, unknown>,
          });
        }
        this.commanded(run, action, value);
        if (action.action === "screenshot") {
          const { data, ...info } = value as {
            data: string;
            [key: string]: unknown;
          };
          return {
            content: [
              { type: "text", text: JSON.stringify(this.forAgent(info)) },
              { type: "image", data, mimeType: "image/png" },
            ],
          };
        }
        return { content: [{ type: "text", text: JSON.stringify(this.forAgent(value)) }] };
      }, (action) => this.fromAgent(owner, action));
      if (run.lease.signal.aborted) {
        await run.server.close();
        throw new Error("Browser run ended during startup");
      }
      this.layout();
      this.publish();
      return run.server.access;
    } catch (error) {
      this.runs.delete(owner.runId);
      throw error;
    }
  }
  release(runId: string) {
    this.revoked.add(runId);
    if (this.revoked.size > 1024)
      this.revoked.delete(this.revoked.values().next().value!);
    const run = this.runs.get(runId);
    if (!run) return Promise.resolve();
    return (run.closing ??= (async () => {
      const draining = run.lease.close();
      run.presence = presenceAfter(run.presence, { type: "ended" });
      for (const tab of this.tabs.values())
        if (tab.owner.conversationId === run.owner.conversationId) {
          tab.page.close();
          this.pointers.delete(tab.info.id);
          tab.hold.reset();
        }
      this.syncCursor(true);
      this.publish();
      await run.server?.close();
      await draining;
      this.runs.delete(runId);
      // The turn is over: its pages leave the picture-in-picture, but those the person put there.
      for (const id of run.touched) if (!this.inDeck(id)) this.drop(id);
      this.layout();
      this.publish();
    })());
  }
  /**
   * The agent's first result on a page after the person used it says so: the page may have
   * scrolled, changed or navigated while the agent was not looking.
   */
  private noted(action: BrowserAction, value: unknown) {
    const id = action.action === "open" ? (value as { tab?: BrowserTab } | undefined)?.tab?.id : "tabId" in action ? action.tabId : undefined;
    if (!id || !value || typeof value !== "object" || Array.isArray(value)) return value;
    return this.tabs.get(id)?.hold.note() ? { ...value, personTouched: TOUCH_NOTE } : value;
  }
  /** After an agent's command: its page is part of the run's work and gets a new picture. */
  private commanded(run: Run, action: BrowserAction, value: unknown) {
    if (action.action === "tabs" || action.action === "close") return;
    const id = action.action === "open" ? (value as { tab?: BrowserTab } | undefined)?.tab?.id : action.tabId;
    const tab = id ? this.tabs.get(id) : undefined;
    if (!tab || this.revoked.has(run.owner.runId!)) return;
    run.touched.add(tab.info.id);
    this.worked(tab);
  }
  /** A page an agent works on did something: it counts as active, and gets a picture if its card shows. */
  private worked(tab: Runtime) {
    this.pipActive.set(tab.info.id, Date.now());
    this.picture(tab);
  }
  private touchedBy(id: string) {
    for (const run of this.runs.values()) if (run.touched.has(id) && !run.closing) return run;
    return undefined;
  }
  /**
   * A new picture of a page, when someone can see it: one capture at a time per page, as
   * often as its card's place in the deck allows (pip-budget.ts: the front four a second,
   * the others in view one, the rest none), the latest state always caught up. `soon`: the
   * card just came into view, with a picture from while it was hidden.
   */
  private picture(tab: Runtime, soon = false) {
    const id = tab.info.id;
    if (!this.onPip || !this.wanted(tab) || tab.view.webContents.isDestroyed()) return;
    const state = this.pipping.get(id) ?? { running: false, again: false, at: 0 };
    this.pipping.set(id, state);
    if (state.running) {
      state.again = true;
      return;
    }
    const wait = pipDelay(this.pipPlace(id), this.pip.has(id), state.at, Date.now(), soon);
    // Out of view: no capture, only its activity, for the deck's choice of the five.
    if (wait === null) return this.nudge(id);
    state.running = true;
    setTimeout(async () => {
      try {
        if (this.tabs.get(id) !== tab || !this.inDeck(id) || !this.wanted(tab)) return;
        // It may have left the deck's view while it waited.
        if (pipDelay(this.pipPlace(id), this.pip.has(id), 0, 0) === null) return this.nudge(id);
        const shot = await tab.page.thumbnail(800, AbortSignal.timeout(5000));
        state.at = Date.now();
        if (this.tabs.get(id) !== tab || !this.inDeck(id)) return;
        const card: PipCard = {
          id,
          conversationId: tab.info.conversationId,
          title: tab.info.title,
          url: tab.info.url,
          ...shot,
          // A new picture: a new number, whichever card it was (pip.ts, the native deck's wire).
          rev: ++this.pipRevs,
          at: state.at,
          active: this.pipActive.get(id) ?? state.at,
          ...this.holdInfo(tab),
          ...this.cardMarks(tab),
        };
        this.pip.set(id, card);
        this.onPip?.({ type: "card", card });
      } catch {
        // A page that cannot draw now keeps its last picture.
      } finally {
        state.running = false;
        if (state.again && this.tabs.get(id) === tab) {
          state.again = false;
          this.picture(tab);
        }
      }
    }, wait);
  }
  /**
   * A card out of the deck's view whose page worked: its last picture goes again with the
   * new time, at most once a second (the latest time caught up), so the deck can bring it in.
   */
  private nudge(id: string) {
    const card = this.pip.get(id),
      active = this.pipActive.get(id);
    if (!card || active === undefined || active <= card.active) return;
    const nudged = this.pipNudged.get(id) ?? { at: 0 };
    this.pipNudged.set(id, nudged);
    if (nudged.timer) return;
    nudged.timer = setTimeout(() => {
      nudged.timer = undefined;
      nudged.at = Date.now();
      const now = this.pip.get(id),
        tab = this.tabs.get(id);
      if (!now || !tab || !this.wanted(tab)) return;
      const next = { ...now, active: this.pipActive.get(id) ?? now.active };
      this.pip.set(id, next);
      this.onPip?.({ type: "card", card: next });
    }, Math.max(0, nudged.at + PIP_ACTIVE_GAP - Date.now()));
  }
  /** A card whose page the person holds or took, gave back, pinned, or whose video plays or stops: the deck shows it on the card. */
  private recard(tab: Runtime) {
    const card = this.pip.get(tab.info.id);
    if (!card) return;
    const { held: _held, takenOver: _taken, pinned: _pinned, video: _video, notice: _notice, ...rest } = card;
    const next: PipCard = { ...rest, ...this.holdInfo(tab), ...this.cardMarks(tab) };
    this.pip.set(card.id, next);
    this.onPip?.({ type: "card", card: next });
  }
  private drop(id: string) {
    this.pipping.delete(id);
    this.pipActive.delete(id);
    clearTimeout(this.pipNudged.get(id)?.timer);
    this.pipNudged.delete(id);
    if (this.pip.delete(id)) this.onPip?.({ type: "drop", id });
  }
  /** Cards that came into the deck's view: their pictures, taken before, are caught up. */
  pipShown(ids: string[]) {
    for (const id of ids) {
      const tab = this.tabs.get(id);
      if (tab && this.inDeck(id)) this.picture(tab, true);
    }
  }
  /** Whether a page has a card: an agent works on it in its turn, or the person pinned it. */
  private inDeck(id: string) {
    return this.pinned.has(id) || !!this.touchedBy(id);
  }
  /** Whether the person can see a page's card now: the person's own are over every chat. */
  private wanted(tab: Runtime) {
    return this.pinned.has(tab.info.id) || this.pipWanted(tab.info.conversationId);
  }
  /** What a card says of its page besides the hold: the person's own, a video playing. */
  private cardMarks(tab: Runtime): Pick<PipCard, "pinned" | "video" | "notice"> {
    return { ...(this.pinned.has(tab.info.id) ? { pinned: true } : {}), ...(tab.video ? { video: true } : {}), ...(tab.info.notice ? { notice: tab.info.notice } : {}) };
  }
  /**
   * «Mostra nel Picture-in-Picture»: the person puts any page in the deck (a video, a page they
   * read), as the agent's pages are, its card marked as theirs; it stays over every chat until
   * they take it off («Togli dal Picture-in-Picture», or × on its card). Its pictures come as
   * the deck's budget allows (pip-budget.ts), after each load and at most once a second while
   * its card shows.
   */
  pin(id: string, on: boolean) {
    const tab = this.require(id);
    if (on === this.pinned.has(id)) return;
    if (on) {
      this.pinned.add(id);
      this.pipActive.set(id, Date.now());
      this.pinTimers.set(
        id,
        setInterval(() => {
          const now = this.tabs.get(id);
          if (now && this.pipPlace(id) !== "hidden") this.picture(now);
        }, 1000),
      );
      if (!this.root) this.layout();
      this.picture(tab, true);
      this.recard(tab);
    } else {
      this.pinned.delete(id);
      clearInterval(this.pinTimers.get(id));
      this.pinTimers.delete(id);
      if (!this.touchedBy(id)) this.drop(id);
      else this.recard(tab);
      if (!this.root) this.layout();
    }
    this.publish();
  }
  /** A video started or stopped playing in the page. */
  private playing(tab: Runtime, on: boolean) {
    // Playing while ANY of its players plays: one pausing says nothing of the others.
    tab.players = Math.max(0, (tab.players ?? 0) + (on ? 1 : -1));
    const video = tab.players > 0;
    if (!!tab.video === video) return;
    tab.video = video || undefined;
    this.publish();
    this.recard(tab);
  }
  /**
   * «Video in PiP»: the page's video floats in Chromium's own Picture-in-Picture window, over every
   * app, live; again, it comes back (packages/browser/src/video-pip.ts). Every document of the
   * page is read in a world of its own, with no activation: its videos as nodes, each with its
   * state and its identity (`backendNodeId`). The video chosen across them all (`pickVideo`: one
   * that plays, the largest seen) is resolved again by that identity in a fresh isolated world of
   * its own frame, where the page's scripts cannot reach, and gets the one call that has the
   * activation. "gone": the node is not there any more, or is no longer a video; nothing is
   * called. False when no frame had a video Chromium could float. The person's commands reach it
   * through `personVideoPip`.
   */
  async videoPip(id: string): Promise<"entered" | "left" | "gone" | false> {
    // In the background nothing floats (background.ts): refused here, before any call reaches the page.
    if (refusedInBackground("open video Picture-in-Picture")) return false;
    nativeInteraction(() => {}, "open video Picture-in-Picture");
    const tab = this.require(id);
    const page = tab.page;
    // A signal that never aborts: an aborted command lets go of the protocol (`send`), and an
    // agent's run may hold it. Each step has its own time instead.
    const signal = new AbortController().signal;
    const within = <T>(work: Promise<T>) => Promise.race([work, delay(3000).then(() => Promise.reject(new Error("The page did not answer in time.")))]);
    const group = "cadrega-pip";
    const used = new Set<string | undefined>();
    const ours = !page.connected;
    await within(page.connect(signal));
    try {
      const found: (VideoFound & { at: FrameContext; node: number })[] = [];
      for (const at of await within(page.contexts(signal))) {
        const contextId = await within(page.freshWorld(signal, at)).catch(() => undefined);
        if (contextId === undefined) continue;
        used.add(at.session);
        const list = await within(page.send("Runtime.evaluate", { expression: VIDEO_LIST, contextId, objectGroup: group, returnByValue: false }, signal, at.session)).catch(() => undefined);
        const listId = list?.result?.objectId as string | undefined;
        if (!listId) continue;
        const read = await within(page.send("Runtime.callFunctionOn", { objectId: listId, functionDeclaration: VIDEO_STATES, returnByValue: true }, signal, at.session)).catch(() => undefined);
        const videos = read?.result?.value as DocumentVideos | undefined;
        if (videos?.floating) {
          await within(page.send("Runtime.evaluate", { expression: PIP_EXIT, contextId, awaitPromise: true, returnByValue: true }, signal, at.session)).catch(() => undefined);
          return "left";
        }
        if (!videos?.videos.length) continue;
        // Each video's node, from the same list its state was read from.
        const items = await within(page.send("Runtime.getProperties", { objectId: listId, ownProperties: true }, signal, at.session)).catch(() => undefined);
        for (const video of videos.videos) {
          const element = (items?.result as { name: string; value?: { objectId?: string } }[] | undefined)?.find((p) => p.name === String(video.index))?.value?.objectId;
          if (!element) continue;
          const described = await within(page.send("DOM.describeNode", { objectId: element }, signal, at.session)).catch(() => undefined);
          const node = described?.node?.backendNodeId;
          if (typeof node === "number") found.push({ ...video, at, node });
        }
      }
      const chosen = pickVideo(found);
      if (!chosen) return false;
      // The same node, in a new world of its frame; gone meanwhile, nothing is called.
      const contextId = await within(page.freshWorld(signal, chosen.at));
      const resolved = await within(page.send("DOM.resolveNode", { backendNodeId: chosen.node, executionContextId: contextId, objectGroup: group }, signal, chosen.at.session)).catch(() => undefined);
      const objectId = resolved?.object?.objectId as string | undefined;
      if (!objectId) return "gone";
      const answer = await within(
        page.send("Runtime.callFunctionOn", { objectId, functionDeclaration: PIP_CALL, userGesture: true, awaitPromise: true, returnByValue: true }, signal, chosen.at.session),
      ).catch(() => undefined);
      if (answer?.result?.value === "gone") return "gone";
      return !answer?.exceptionDetails && answer?.result?.value === "entered" ? "entered" : false;
    } finally {
      for (const session of used) void page.send("Runtime.releaseObjectGroup", { objectGroup: group }, signal, session).catch(() => {});
      // Held only for this: let go, unless an agent's run took the page meanwhile.
      if (ours && !this.controlled(tab.owner.conversationId)) page.close();
    }
  }
  /**
   * The person's «Video in PiP» (the shell's row, the app's bridge, the deck's card): a video that
   * is no longer there is said where the person sees the page (`notice`).
   */
  async personVideoPip(id: string) {
    const outcome = await this.videoPip(id);
    if (outcome === "gone") this.notice(this.require(id), VIDEO_GONE);
    return outcome;
  }
  /**
   * A word for the person about their command on a page, for a few seconds: the web build's row says
   * it in its notice line, the native row where it says the hold, the deck's card on its bottom line.
   */
  private notice(tab: Runtime, text: string) {
    tab.info.notice = text;
    this.publish();
    this.recard(tab);
    setTimeout(() => {
      if (tab.info.notice !== text || !this.tabs.has(tab.info.id)) return;
      tab.info.notice = undefined;
      this.publish();
      this.recard(tab);
    }, 4000);
  }
  /** The pictures now, for a window that just opened. */
  pipCards() {
    return [...this.pip.values()];
  }
  /** Someone can now see these chats: their pages without a picture get one. */
  pipRefresh() {
    for (const id of new Set([...[...this.runs.values()].flatMap((run) => [...run.touched]), ...this.pinned])) {
      const tab = this.tabs.get(id);
      if (tab && !this.pip.has(id)) this.picture(tab);
    }
  }
  async takeControl(conversationId: string) {
    await Promise.all(
      [...this.runs]
        .filter(([, r]) => r.owner.conversationId === conversationId)
        .map(([id]) => this.release(id)),
    );
  }
  async action(
    owner: BrowserOwner,
    raw: BrowserAction,
    signal: AbortSignal,
    /** The person's own `open` or `navigate` from the address field: what they typed. */
    typed?: string,
  ): Promise<unknown> {
    signal.throwIfAborted();
    const action = browserActionSchema.parse(raw);
    await this.restored;
    if (action.action === "tabs")
      return this.state().tabs.filter(
        (t) => t.conversationId === owner.conversationId,
      );
    if (action.action === "open") {
      // The person's page is not navigated away from under them: a tab they are using is
      // waited for, as any command waits (packages/browser/src/hold.ts); one that is theirs,
      // or still held when the wait is over, gets a new tab beside it instead.
      const current = !action.newTab ? this.active[owner.conversationId] : undefined;
      let reuse = current && this.tabs.has(current) ? current : undefined;
      const url = action.url ? browserUrl(action.url) : undefined;
      // After any wait the page is read again right before it is reused: held again, it is
      // waited for again; taken or gone meanwhile, a new tab opens instead.
      while (reuse && owner.runId && !this.tabs.get(reuse)?.hold.free) {
        const hold = this.tabs.get(reuse)?.hold;
        const waited = hold
          ? await hold.whenFree(signal).then(
              () => true,
              (error) => {
                if (signal.aborted) throw error;
                return false;
              },
            )
          : false;
        if (!waited) reuse = undefined;
      }
      const tab = reuse ? this.require(reuse, owner) : this.create(owner);
      if (owner.runId) tab.agentAt = Date.now();
      // A tab long unseen is loaded again before the command acts on it.
      if (reuse) await this.awaken(tab, signal);
      if (reuse && owner.runId) {
        const interrupt = (tab.interrupt = new AbortController());
        signal = AbortSignal.any([signal, interrupt.signal]);
      }
      let loading = false;
      try {
        // A page that has loaded nothing yet has no renderer to attach to: it
        // gets a blank one first, then is attached so its first requests are
        // logged.
        if (!tab.view.webContents.getURL())
          await abortable(loadPage(actor(), tab.view.webContents, "about:blank", "tab"), signal).catch((error) => {
            if (signal.aborted) throw error;
            throw new BrowserError(
              "NavigationFailed",
              "The browser could not start a page (the system may be out of resources). Close tabs you no longer need, or ask the person to restart Cadrega.",
              { phase: "navigation", retryable: true, details: { reason: String((error as Error)?.message ?? error).slice(0, 200) } },
            );
          });
        if (url) {
          await tab.page.connect(signal);
          loading = true;
          if (typed !== undefined && !owner.runId) tab.typing = { text: typed };
          await this.load(tab, url, signal);
        }
        signal.throwIfAborted();
      } catch (error) {
        // A tab this call created and could not start is not left behind:
        // each retry would add another.
        if (!reuse && this.tabs.has(tab.info.id) && !tab.view.webContents.getURL().startsWith("http"))
          this.remove(tab.info.id);
        throw loading ? this.navigated(error, signal) : error;
      }
      return { tab: this.info(tab) };
    }
    let tab = this.require(action.tabId, owner);
    if (owner.runId) {
      // A page the person is using: the command waits for it to come back, or fails with why.
      // After any wait the state is read again right before acting: the page may have been
      // taken, or held again, between the hold's answer and this (whenFree fails when taken).
      while (!tab.hold.free) {
        await tab.hold.whenFree(signal);
        tab = this.require(action.tabId, owner);
      }
      const interrupt = (tab.interrupt = new AbortController());
      signal = AbortSignal.any([signal, interrupt.signal]);
    }
    if (owner.runId) tab.agentAt = Date.now();
    if (action.action === "close") {
      this.remove(tab.info.id);
      return { closed: true };
    }
    // A tab long unseen is loaded again before the command acts on it: the list still shows it,
    // and no command ever finds it gone (browser-discard.ts).
    await this.awaken(tab, signal);
    // An agent's typing or setting of a field is input in the page until its next navigation, as
    // the person's is: the page is not given back while it holds it.
    const writes = (name: unknown) => ["type", "press", "select", "upload", "evaluate"].includes(String(name));
    if (writes(action.action) || (action.action === "batch" && action.steps.some((step) => writes(step.action)))) tab.typed = true;
    const wc = tab.view.webContents;
    if (action.action === "navigate") {
      tab.page.invalidate();
      tab.info.error = undefined;
      const url = browserUrl(action.url);
      // Requests are counted and logged from before the load starts, or the
      // ones the page makes while loading would go unseen.
      await tab.page.connect(signal);
      const mark = tab.page.mark();
      if (typed !== undefined && !owner.runId) tab.typing = { text: typed };
      try {
        await this.load(tab, url, signal, action.waitUntil);
        if (action.waitUntil === "networkidle")
          await tab.page.settle("networkidle", signal);
      } catch (error) {
        throw this.navigated(error, signal);
      }
      return { tab: this.info(tab), ...tab.page.errorsSince(mark) };
    }
    if (action.action === "back" || action.action === "forward" || action.action === "reload") {
      tab.page.invalidate();
      const possible =
        action.action === "reload" ||
        (action.action === "back" ? wc.navigationHistory.canGoBack() : wc.navigationHistory.canGoForward());
      if (!possible) return { navigated: false, reason: `There is no page to go ${action.action} to.`, tab: this.info(tab) };
      if (action.action === "reload") tab.info.error = undefined;
      if (action.waitUntil === "networkidle") await tab.page.connect(signal);
      const navigated = await this.navigation(
        tab,
        () =>
          action.action === "back"
            ? wc.navigationHistory.goBack()
            : action.action === "forward"
              ? wc.navigationHistory.goForward()
              : // On Cadrega's own page: the failed address again.
                tab.failure
                ? this.retry(tab)
                : wc.reload(),
        action.waitUntil ?? "load",
        signal,
      ).catch((error) => {
        throw this.navigated(error, signal);
      });
      return { navigated, tab: this.info(tab) };
    }
    if (action.action === "resize") {
      tab.info.viewport = action.viewport;
      tab.page.invalidate();
      this.viewport(tab);
      this.publish();
      return { viewport: tab.info.viewport };
    }
    if (action.action === "batch") return this.batch(owner, tab, action, signal);
    await tab.page.connect(signal);
    if (action.action === "wait") return tab.page.wait(action, signal);
    if (action.action === "logs") return tab.page.logs(action);
    if (action.action === "upload") {
      // The paths are the core's, on another Computer: this Mac's file at the same path is not it.
      const files = await workspaceUpload(actor(), owner.cwd, action.paths);
      return tab.page.upload(action, files, signal);
    }
    if (action.action === "evaluate")
      return tab.page.evaluate(action.expression, action.awaitPromise ?? true, signal);
    if (action.action === "snapshot")
      return this.failureNoted(tab, await tab.page.snapshot(signal, action));
    if (action.action === "screenshot") {
      const shot = await tab.page.screenshot(signal);
      const path = await this.keepEvidence(owner, shot.data, signal);
      tab.evidence = path;
      return {
        ...shot,
        path,
        evidenceUrl: `cadrega-evidence:${this.chatKey(owner)}/${path.split(/[\\/]/).at(-1)}`,
        url: wc.getURL(),
        tabId: tab.info.id,
      };
    }
    return tab.page.interact(action, signal);
  }
  /**
   * Several actions on one tab in one call, in order. The first failure stops
   * the batch and says which step failed and what the earlier ones did.
   */
  private async batch(
    owner: BrowserOwner,
    tab: Runtime,
    action: Extract<BrowserAction, { action: "batch" }>,
    signal: AbortSignal,
  ) {
    const steps: { action: string; result: unknown }[] = [];
    for (const [index, raw] of action.steps.entries()) {
      try {
        if (["screenshot", "close", "batch"].includes(String(raw.action)))
          throw new BrowserError(
            "InvalidArguments",
            `${String(raw.action)} cannot be a batch step: call it on its own.`,
            { phase: "arguments" },
          );
        const step = browserActionSchema.parse({ ...raw, tabId: tab.info.id });
        steps.push({ action: step.action, result: await this.action(owner, step, signal) });
      } catch (error) {
        const failure = asBrowserError(error, { signal });
        const acted = steps.some((s) => !["snapshot", "wait", "tabs"].includes(s.action));
        throw new BrowserError(
          failure.code,
          `Step ${index + 1} (${String(raw.action)}) failed: ${failure.message}${steps.length ? ` The ${steps.length} step(s) before it ran.` : ""}`,
          {
            phase: failure.phase,
            retryable: failure.retryable,
            effectMayHaveCommitted: failure.effectMayHaveCommitted || acted,
            details: { failedStep: index, completed: steps, ...failure.details },
          },
        );
      }
    }
    const observation =
      action.observe === "snapshot" || action.observe === "interactive"
        ? await tab.page.snapshot(signal, { interactive: action.observe === "interactive" })
        : undefined;
    return { steps, ...(observation ? { snapshot: this.failureNoted(tab, observation) } : {}) };
  }
  /**
   * Goes back, forward or reloads, and waits for the page that comes: it
   * starts within a second (or there was nothing to navigate to) and has
   * loaded, or reached the state asked for, at most 15 s later.
   */
  private async navigation(
    tab: Runtime,
    go: () => void,
    waitUntil: "commit" | "domcontentloaded" | "load" | "networkidle",
    signal: AbortSignal,
  ) {
    const wc = tab.view.webContents;
    let started = false,
      failure: string | undefined;
    const start = () => (started = true);
    const fail = (_e: unknown, code: number, description: string, _url: string, main: boolean) => {
      if (main && code !== -3) failure = description;
    };
    wc.on("did-start-loading", start);
    wc.on("did-navigate-in-page", start);
    wc.on("did-fail-load", fail);
    try {
      go();
      const begun = Date.now();
      while (!started && Date.now() - begun < 1000) await delay(20, undefined, { signal });
      if (!started) return false;
      const deadline = Date.now() + 15000;
      if (waitUntil !== "commit")
        while (wc.isLoading() && Date.now() < deadline) {
          if (waitUntil === "domcontentloaded") {
            await tab.page.connect(signal);
            if (await tab.page.settle("domcontentloaded", signal, 100).then(() => true, () => false)) break;
          } else await delay(50, undefined, { signal });
        }
    } finally {
      wc.removeListener("did-start-loading", start);
      wc.removeListener("did-navigate-in-page", start);
      wc.removeListener("did-fail-load", fail);
    }
    if (failure)
      throw this.failedNavigation(tab, wc.getURL()) ?? new BrowserError("NavigationFailed", `The page did not load (${failure}).`, {
        phase: "navigation",
        effectMayHaveCommitted: true,
      });
    if (waitUntil === "networkidle") {
      await tab.page.connect(signal);
      await tab.page.settle("networkidle", signal);
    }
    return true;
  }
  /** A load that became a download is not a failed load: the page stays where it
   * was. The download announces itself just after the load is refused. */
  private async load(
    tab: Runtime,
    url: string,
    signal: AbortSignal,
    waitUntil: "commit" | "domcontentloaded" | "load" | "networkidle" = "load",
  ) {
    const wc = tab.view.webContents;
    try {
      const loading = loadPage(actor(), wc, url, "tab");
      if (waitUntil === "commit" || waitUntil === "domcontentloaded") {
        // The rest of the load still finishes; its result no longer matters.
        loading.catch(() => {});
        const event = waitUntil === "commit" ? "did-navigate" : "dom-ready";
        let listener: (() => void) | undefined;
        const early = new Promise<void>((resolve) => {
          listener = () => resolve();
          wc.once(event as "dom-ready", listener);
        });
        try {
          await abortable(Promise.race([loading, early]), signal);
        } finally {
          wc.removeListener(event as "dom-ready", listener!);
        }
      } else await abortable(loading, signal);
    } catch (error) {
      if (signal.aborted) throw error;
      if (!this.tabs.has(tab.info.id) || tab.view.webContents.isDestroyed())
        throw new BrowserError(
          "TabClosed",
          "The tab was closed while it was loading. List tabs or open a new one.",
          { phase: "navigation" },
        );
      const started = () =>
        !!tab.downloadAt && Date.now() - tab.downloadAt < 5000;
      if (!started()) await new Promise((resolve) => setTimeout(resolve, 300));
      if (started()) return;
      const failed = this.failedNavigation(tab, url);
      if (failed) throw failed;
      const reason = String((error as Error)?.message ?? error);
      const code = reason.match(/ERR_[A-Z_]+/)?.[0] ?? "load failed";
      throw new BrowserError(
        "NavigationFailed",
        `The page did not load (${code}). ${
          /CONNECTION|TIMED_OUT|NETWORK|ADDRESS_UNREACHABLE|INTERNET/.test(code)
            ? "The server may not be reachable yet; check the address or try again shortly."
            : "Check the address."
        }`,
        {
          phase: "navigation",
          retryable: /CONNECTION|TIMED_OUT|NETWORK|ADDRESS_UNREACHABLE|INTERNET/.test(code),
          effectMayHaveCommitted: true,
          details: { url: url.slice(0, 2048), reason: code },
        },
      );
    }
  }
  /** A load failed (`did-fail-load` on the main frame): its words for the row and the agent, and
   *  Cadrega's own page in the tab once the error document is there. */
  private fail(tab: Runtime, code: number, description: string, url: string, typed?: string) {
    const failure = describeFailure(code, description, url, typed);
    tab.failure = failure;
    tab.failureDrawn = false;
    tab.info.error = undefined;
    tab.info.failure = {
      kind: failure.kind,
      name: failure.name,
      title: failure.title,
      line: failure.line,
      url,
      ...(typed?.trim() ? { typed: typed.trim() } : {}),
      retry: failure.retry,
      search: failure.search,
      words: this.errorWords,
    };
    this.publish();
    // The error document is the tab's once its load stops (`did-stop-loading` draws); a load cut
    // short left none coming, and a stop that never comes is not waited for.
    const wc = tab.view.webContents;
    if (!wc.isLoading()) void this.drawFailure(tab);
    else
      setTimeout(() => {
        if (tab.failure === failure && !tab.failureDrawn) void this.drawFailure(tab);
      }, 1500);
  }
  /**
   * Cadrega's own page, written into the failed tab's error document (Chromium's
   * `chrome-error://chromewebdata/`, its address still the failed one): no address of its own a
   * site could open or copy, no history entry, no script, nothing from the network, the tab's
   * pictures and snapshots showing it as any page.
   */
  private async drawFailure(tab: Runtime) {
    const wc = tab.view.webContents;
    const failure = tab.failure,
      info = tab.info.failure;
    if (!failure || !info || wc.isDestroyed()) return;
    const holder = {};
    try {
      holdDevTools(wc, holder);
      const tree = (await wc.debugger.sendCommand("Page.getFrameTree")) as { frameTree: { frame: { id: string; url: string } } };
      if (tab.failure !== failure || wc.isDestroyed()) return;
      const html = errorPage({ failure, url: info.url, typed: info.typed, theme: this.errorTheme(), words: info.words });
      await wc.debugger.sendCommand("Page.setDocumentContent", { frameId: tree.frameTree.frame.id, html });
      if (tab.failure !== failure) return;
      tab.failureDrawn = true;
      tab.page.invalidate();
      if (this.pinned.has(tab.info.id) || this.touchedBy(tab.info.id)) this.picture(tab);
    } catch (error) {
      if (!wc.isDestroyed()) console.error("Browser: the page of a failed load could not be drawn", error);
    } finally {
      releaseDevTools(wc, holder);
    }
  }
  /** «Riprova» or «Cerca "…"» on Cadrega's own page: only while that page is the tab's. */
  private errorLink(tab: Runtime, url: string) {
    const action = errorAction(url),
      info = tab.info.failure;
    if (!action || !info || !tab.failureDrawn) return;
    if (action.kind === "retry") return info.retry && this.retry(tab);
    if (!info.search) return;
    // The person's search, unless an agent is working the page (its click on its own tab).
    if (!this.touchedBy(tab.info.id)) tab.typing = { text: action.query };
    void loadPage(actor(), tab.view.webContents, searchUrl(action.query), "tab").catch(() => {});
  }
  /** The failed address again: a reload of the error document, or its load when none was left. */
  private retry(tab: Runtime) {
    const wc = tab.view.webContents,
      info = tab.info.failure;
    if (!info) return;
    if (wc.getURL() === info.url) wc.reload();
    else void loadPage(actor(), wc, info.url, "tab").catch(() => {});
  }
  /** What an agent reads first of a tab showing Cadrega's own page: whose page it is. */
  private failureNoted<T extends object>(tab: Runtime, result: T): T | ({ note: string } & T) {
    return tab.failure && tab.info.failure ? { note: agentNote(tab.failure, tab.info.failure.url), ...result } : result;
  }
  /** «Navigation failed: …», when the tab shows Cadrega's own page for it. */
  private failedNavigation(tab: Runtime, url: string) {
    const failure = tab.failure;
    if (!failure) return undefined;
    return new BrowserError(
      "NavigationFailed",
      `Navigation failed: ${failure.title} (${failure.name}) for ${url}. The tab now shows Cadrega's own error page, not the site's. ${
        failure.retry ? "Reload or navigate to try again." : "Check the address."
      }`,
      {
        phase: "navigation",
        retryable: failure.retry && failure.kind !== "certificate",
        effectMayHaveCommitted: true,
        details: { url: url.slice(0, 2048), reason: failure.name, kind: failure.kind },
      },
    );
  }
  /**
   * The app's light or dark and its style's materials (the web build's page, or the native shell):
   * Cadrega's own pages are drawn in them, again when they change.
   */
  setTheme(raw: unknown) {
    const theme = errorTheme(appThemeSchema.parse(raw));
    if (JSON.stringify(theme) === JSON.stringify(this.theme)) return;
    this.theme = theme;
    this.redrawFailures();
  }
  private errorTheme() {
    return this.theme ?? (nativeTheme.shouldUseDarkColors ? FUME.dark : FUME.light);
  }
  private redrawFailures() {
    for (const tab of this.tabs.values()) if (tab.failure && tab.failureDrawn) void this.drawFailure(tab);
  }
  /**
   * The address field's suggestions for the native shell's row (docs/browser.md, «Suggerimenti
   * nel campo indirizzo»): the same ranking the web build's field runs in its page, here on the
   * history the host keeps, prepared once per change of it.
   */
  async suggestFor(tabId: string | undefined, text: string, held: boolean): Promise<Suggestions> {
    // This Mac's history: the browser power, as every way into this Mac's browser (the shell asks
    // these three without a page of the app in between, so no other check stands before them).
    needNow("browser", actor());
    // A page the row names that is not (yet) the host's (a new tab's opening one): the history alone.
    const tab = tabId ? this.tabs.get(tabId) : undefined;
    const visits = await this.history.list(this.profile(tab?.owner));
    if (!this.suggestions || this.suggestions.revision !== this.history.revision) {
      const { pages, searches } = historyOf(visits);
      this.suggestions = { revision: this.history.revision, prepared: prepare(pages, searches) };
    }
    const tabs = tab
      ? [...this.tabs.values()]
          .filter((t) => t.owner.conversationId === tab.owner.conversationId)
          .map((t) => ({ id: t.info.id, url: t.info.url, title: t.info.title }))
      : [];
    return suggest(this.suggestions.prepared, text, { now: Date.now(), tabs, self: tabId, noCompletion: held });
  }
  /** × on a row of the native field's list, or ⇧⌦: a page or a past search forgotten. */
  async forgetFor(tabId: string | undefined, what: { url?: string; query?: string }) {
    needNow("browser", actor());
    const profile = this.profile(tabId ? this.tabs.get(tabId)?.owner : undefined);
    if (what.url) await this.history.forget(profile, what.url);
    if (what.query) await this.history.forgetSearch(profile, what.query);
  }
  /** «Cancella cronologia di navigazione»: the history only, the sign-ins and the cache stay. */
  async clearHistoryFor(tabId: string | undefined) {
    needNow("browser", actor());
    const tab = tabId ? this.require(tabId) : undefined;
    if (!tab) return this.history.clear(this.profile());
    await this.takeControl(tab.owner.conversationId);
    for (const profile of this.profilesOf(tab.owner.conversationId)) await this.history.clear(profile);
  }
  /** A navigation that stopped half way may still have left the page. */
  private navigated(error: unknown, signal: AbortSignal) {
    const failure = asBrowserError(error, { phase: "navigation", signal });
    failure.effectMayHaveCommitted = true;
    return failure;
  }
  /** A tab as the agent sees it: with whether a run holds it now. */
  private info(tab: Runtime): BrowserTab {
    return {
      ...tab.info,
      controlled: this.controlled(tab.info.conversationId),
      ...this.holdInfo(tab),
    };
  }
  /** Explicit user action: move this live page, with no navigation or prompt injection. */
  async assign(id: string, rawOwner: BrowserOwner) {
    const tab = this.require(id),
      owner = ownerSchema.parse(rawOwner);
    await Promise.all([
      this.takeControl(tab.owner.conversationId),
      this.takeControl(owner.conversationId),
    ]);
    this.require(id);
    const old = tab.owner.conversationId;
    tab.owner = { ...owner, runId: undefined };
    tab.info.conversationId = owner.conversationId;
    tab.name = this.nameTab(owner.conversationId, id);
    if (this.active[old] === id) delete this.active[old];
    this.active[owner.conversationId] = id;
    tab.page.reset();
    this.publish();
  }
  /**
   * Another Computer's page shown inside the one window (Windows and Linux, unified-window.ts): it runs
   * the app's whole page, which asks this machine's browser too. Never given it: answered with the
   * browser unavailable and nothing else, quietly (a thrown refusal is a stack trace in the log at
   * each call); any other page that is not the app's is still refused.
   */
  embedded?: (contents: WebContents) => boolean;
  private quiet(event: IpcMainInvokeEvent) {
    return !this.host.owns(event.sender) && !!this.embedded?.(event.sender);
  }
  /** Only the app's own pages drive the browser. */
  private trusted(event: IpcMainInvokeEvent) {
    if (
      !this.host.owns(event.sender) ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Untrusted browser bridge sender");
  }
  /** What the person does from the app (the bridge, or the shell's chrome): their
   * own command, after any agent's run on the chat has ended. */
  private async personAction(owner: BrowserOwner, action: BrowserAction, typed?: unknown) {
    await this.takeControl(owner.conversationId);
    const signal = AbortSignal.timeout(30000);
    try {
      // An address the person typed in the field, or chose from its list: counted as typed once it comes.
      return await this.action(owner, action, signal, typeof typed === "string" ? typed.slice(0, 2048) : undefined);
    } finally {
      for (const tab of this.tabs.values())
        if (tab.owner.conversationId === owner.conversationId)
          tab.page.close();
    }
  }
  private find(id: string, text: unknown, raw: unknown) {
    const tab = this.require(id);
    const value = z.string().max(1000).parse(text);
    const options = z
      .object({ forward: z.boolean().optional(), findNext: z.boolean().optional() })
      .optional()
      .parse(raw);
    if (!value) {
      tab.view.webContents.stopFindInPage("clearSelection");
      tab.info.find = undefined;
      this.publish();
      return;
    }
    tab.view.webContents.findInPage(value, options);
  }
  private stopFind(id: string) {
    const tab = this.require(id);
    tab.view.webContents.stopFindInPage("clearSelection");
    tab.info.find = undefined;
    this.publish();
  }
  private print(id: string) {
    const tab = this.require(id);
    nativeInteraction(() => tab.view.webContents.print({ silent: false, printBackground: true }), "print");
  }
  zoom(id: string, raw: unknown) {
    const tab = this.require(id);
    const factor = Math.round(z.number().min(0.25).max(5).parse(raw) * 100) / 100;
    tab.view.webContents.setZoomFactor(factor);
    tab.info.zoom = factor;
    tab.page.invalidate();
    this.publish();
  }
  /** The page's evidence shown in the Finder: a file of this Mac (powers.ts asks). */
  private revealEvidence(tab: Runtime) {
    if (tab.evidence) revealPath(actor(), tab.evidence);
  }
  private async passwords(id: string, operation: "savePassword" | "fillPassword" | "forgetPasswords") {
    const tab = this.require(id);
    await this.takeControl(tab.owner.conversationId);
    return this.password(tab, operation);
  }
  /**
   * Helper mode: the shell shows this tab as a surface of its own, at this size
   * in points. A tab it names that is not open (one restored with its chat)
   * opens with that ID, at `url`. Returns its window and page.
   */
  async showTab(
    id: string,
    conversationId: string,
    url: string | undefined,
    size: { width: number; height: number },
  ): Promise<{ window: BaseWindow; contents: WebContents }> {
    if (this.root) throw new Error("Tabs are shown as surfaces only in helper mode");
    // A tab the shell shows (one restored with a Computer's workspace too) asks for the consent
    // that create() requires.
    await need("browser", actor());
    let tab = this.tabs.get(id);
    if (!tab) {
      const owner = ownerSchema.parse({ conversationId, cwd: "" });
      const address = url ? browserUrl(url) : undefined;
      // Sign-ins kept across a restart come back before the first page loads.
      await this.restored;
      tab = this.tabs.get(id) ?? this.create(owner, undefined, undefined, z.string().uuid().parse(id));
      if (address) void loadPage(actor(), tab.view.webContents, address, "tab").catch(() => {});
    }
    // A page long unseen is loaded again before it is shown: its still stands in meanwhile.
    await this.awaken(tab);
    tab.shownAt = tab.surfacedAt = Date.now();
    this.shown.set(id, sizeSchema.parse({ width: Math.round(size.width), height: Math.round(size.height) }));
    this.layout();
    return { window: this.windowOf(tab), contents: tab.view.webContents };
  }
  /** The shell's window moved: the pages' windows go with it (helper mode); the
   * ones it shows then go where it says they are. */
  placeTabs(origin: { x: number; y: number }) {
    this.origin = origin;
    for (const tab of this.tabs.values())
      if (tab.window && !tab.window.isDestroyed()) tab.window.setPosition(origin.x, origin.y);
  }
  sizeTab(id: string, size: { width: number; height: number }) {
    if (!this.shown.has(id)) return;
    this.shown.set(id, sizeSchema.parse({ width: Math.round(size.width), height: Math.round(size.height) }));
    this.layout();
  }
  /** A tab the shell let rest is shown again, at this size in points (helper mode). */
  wakeTab(id: string, size: { width: number; height: number }) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.shownAt = tab.surfacedAt = Date.now();
    this.shown.set(id, sizeSchema.parse({ width: Math.round(size.width), height: Math.round(size.height) }));
    this.layout();
  }
  /** The shell no longer shows the tab: it is parked, or stays on screen for an agent. */
  hideTab(id: string) {
    const tab = this.tabs.get(id);
    // Its surface's real last moment (a resting one's close too, which the shown map no longer
    // holds): the discard's delay counts from here, not from the sweep that last saw it.
    if (tab) tab.surfacedAt = Date.now();
    if (tab && this.shown.has(id)) tab.shownAt = tab.surfacedAt;
    if (this.shown.delete(id)) this.layout();
  }
  /**
   * The person's input in a tab through the native shell (helper mode). Text an input method
   * commits or composes, or a drop, is typing: the page is theirs. A key the shell passes on as
   * it is (`key`, its `code`, its CDP modifiers: Alt 1, Ctrl 2, ⌘ 4, Shift 8) and an Edit menu
   * command count as the page's own key events count, by the one classification (`personInput`):
   * paste, cut, undo and redo are typing from the menu and by their shortcuts alike; ⌘C, ⌘A or a
   * key that writes nothing is a brief touch; a key that may write is looked at in the page.
   */
  personTyped(id: string, input?: { key: string; code?: string; modifiers: number } | { command: EditCommand }) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.typed = true;
    if (!input) return this.personActed(tab, "text");
    const event: PageInputEvent =
      "command" in input
        ? { type: "edit", command: input.command }
        : { type: "keyDown", key: input.key, code: input.code, alt: (input.modifiers & 1) !== 0, control: (input.modifiers & 2) !== 0, meta: (input.modifiers & 4) !== 0, shift: (input.modifiers & 8) !== 0 };
    const kind = personInput(event, () => false);
    if (kind === "write") this.humanInput(tab, event);
    else if (kind) this.personActed(tab, kind);
  }
  /**
   * The shell's native chrome on a tab (helper mode), as the app's page acts
   * through the bridge: one of the browser's own commands (`back`, `navigate`…,
   * `tabId` this tab's unless given), or one of the bridge's for a tab (`find`,
   * `stopFind`, `print`, `zoom`, the passwords, `evidence`, `handBack`, `keep`).
   */
  async act(tabId: string, raw: Record<string, unknown>) {
    const tab = this.require(tabId);
    // Closing a discarded tab does not load it first.
    if (raw.action !== "close") await this.awaken(tab);
    switch (raw.action) {
      case "find":
        return this.find(tabId, raw.text, raw.options);
      case "stopFind":
        return this.stopFind(tabId);
      case "print":
        return this.print(tabId);
      case "zoom":
        return this.zoom(tabId, raw.factor);
      case "savePassword":
      case "fillPassword":
      case "forgetPasswords":
        return this.passwords(tabId, raw.action);
      case "evidence":
        return this.revealEvidence(tab);
      case "handBack":
        return this.handBack(tabId);
      case "keep":
        return this.keep(tabId);
      case "pip":
        return this.pin(tabId, raw.on !== false);
      case "videoPip":
        return this.personVideoPip(tabId);
    }
    const owner = { conversationId: tab.owner.conversationId, cwd: "" };
    return this.personAction(owner, browserActionSchema.parse({ tabId, ...raw }), raw.typed);
  }
  installIpc() {
    // Every entry asks the table of powers (computer.ts) first: for a window on another Computer
    // this Mac's browser needs a consent, its saved passwords and its downloads' files are refused.
    const power = (name: string): Power =>
      name === "savePassword" || name === "fillPassword" || name === "forgetPasswords" ? "browser.vault" : name === "evidence" || name === "download" ? "files" : "browser";
    const handle = (name: string, fn: (...args: any[]) => unknown) =>
      ipcMain.handle(`browser.${name}`, async (event, ...args) => {
        if (this.quiet(event)) return name === "history" || name === "downloads" ? [] : undefined;
        this.trusted(event);
        await need(power(name), actor());
        return fn(...args);
      });
    handle("assign", (id, rawOwner) => this.assign(id, rawOwner));
    handle("history", async (cid) => {
      const conversationId = z.string().uuid().parse(cid);
      const profiles = new Set([
        this.profile({ conversationId, cwd: "" }),
        ...[...this.tabs.values()]
          .filter((t) => t.owner.conversationId === conversationId)
          .map((t) => t.profile),
      ]);
      const visits = (
        await Promise.all(
          [...profiles].map((profile) => this.history.list(profile)),
        )
      )
        .flat()
        .sort((a, b) => b.visitedAt - a.visitedAt);
      return visits
        .filter(
          (v, i) => visits.findIndex((other) => other.url === v.url) === i,
        )
        .slice(0, HISTORY_MAX);
    });
    // Whoever follows the browser asks for its state as it starts listening (BrowserView, the
    // workspace panel): from then on its changes are sent there (`publish`).
    ipcMain.handle("browser.state", async (event) => {
      if (this.quiet(event)) return { available: false, tabs: [], active: {}, passwordStorage: false } satisfies BrowserState;
      this.trusted(event);
      await need("browser", actor());
      this.following.add(event.sender);
      return this.state();
    });
    handle("surface", (value) => this.setSurface(value));
    handle("freeze", (id) => this.freeze(id));
    handle("preview", (id) => this.preview(z.string().uuid().parse(id)));
    handle("handBack", (id) => this.handBack(z.string().uuid().parse(id)));
    handle("keep", (id) => this.keep(z.string().uuid().parse(id)));
    handle("pin", (id, on) => this.pin(z.string().uuid().parse(id), on !== false));
    handle("videoPip", (id) => this.personVideoPip(z.string().uuid().parse(id)));
    handle("takeControl", (cid) =>
      this.takeControl(z.string().uuid().parse(cid)),
    );
    handle("action", (rawOwner, rawAction) =>
      this.personAction(
        ownerSchema.parse(rawOwner),
        browserActionSchema.parse(rawAction),
        (rawAction as { typed?: unknown } | null)?.typed,
      ),
    );
    handle("theme", (raw) => this.setTheme(raw));
    for (const operation of [
      "savePassword",
      "fillPassword",
      "forgetPasswords",
    ] as const)
      handle(operation, (id) => this.passwords(id, operation));
    handle("evidence", (id) => this.revealEvidence(this.require(id)));
    handle("forgetVisit", async (cid, url) => {
      const conversationId = z.string().uuid().parse(cid);
      const value = z.string().max(8192).parse(url);
      await Promise.all(
        this.profilesOf(conversationId).map((profile) =>
          this.history.forget(profile, value),
        ),
      );
    });
    handle("clearData", async (cid, raw) => {
      const conversationId = z.string().uuid().parse(cid);
      const what = z
        .object({ history: z.boolean(), cookies: z.boolean(), cache: z.boolean() })
        .parse(raw);
      // The shared profile: clearing it signs out of every chat's pages.
      for (const profile of this.profilesOf(conversationId)) {
        const partition = session.fromPartition(SHARED_PARTITION);
        if (what.cookies)
          await partition.clearStorageData({
            storages: [
              "cookies",
              "localstorage",
              "indexdb",
              "serviceworkers",
              "cachestorage",
              "filesystem",
              "shadercache",
            ],
          });
        if (what.cache) await partition.clearCache();
        if (what.history) await this.history.clear(profile);
      }
    });
    handle("find", (id, text, raw) => this.find(id, text, raw));
    handle("stopFind", (id) => this.stopFind(id));
    handle("print", (id) => this.print(id));
    handle("zoom", (id, raw) => this.zoom(id, raw));
    handle("downloads", (cid) =>
      this.listDownloads(z.string().uuid().parse(cid)),
    );
    handle("download", (raw) =>
      this.downloads.act(downloadActionSchema.parse(raw)),
    );
    handle("openEvidence", (uri) => this.openEvidence(uri));
  }
  /** A screenshot kept as the chat's evidence, in the helper's own folder; its path. */
  private async keepEvidence(owner: BrowserOwner, base64: string, signal: AbortSignal) {
    const directory = join(this.directory, "browser", "evidence", this.chatKey(owner));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    signal.throwIfAborted();
    const path = join(directory, `${Date.now()}-${randomUUID()}.png`);
    await writeFile(path, Buffer.from(base64, "base64"), { mode: 0o600, signal });
    return path;
  }
  /** A screenshot's evidence, by its link, opened with its app: a file of this Mac (powers.ts asks). */
  private async openEvidence(uri: unknown) {
    if (
      typeof uri !== "string" ||
      !/^cadrega-evidence:[a-f0-9]{64}\/[0-9]+-[a-f0-9-]{36}\.png$/.test(uri)
    )
      throw new Error("Invalid browser evidence link");
    // Resolved inside the helper's own evidence folder: a link names nothing else.
    const root = await realpath(join(this.directory, "browser", "evidence"));
    const path = await realpath(
      join(root, uri.slice("cadrega-evidence:".length)),
    );
    if (!path.startsWith(root + "/"))
      throw new Error("Invalid evidence path");
    await openPath(actor(), path);
  }
  /** The page's icon, fetched by the page's own session and kept as a data URL:
   * the app's page shows no remote images. Small, and only an image. */
  private async favicon(tab: Runtime, url: string | undefined) {
    if (!url || !/^https?:/.test(url) || tab.view.webContents.isDestroyed())
      return;
    const document = tab.info.document;
    try {
      const response = await tab.view.webContents.session.fetch(url, {
        signal: AbortSignal.timeout(5000),
      });
      const type = response.headers.get("content-type") ?? "";
      if (!response.ok || !/^image\//.test(type)) return;
      const bytes = await boundedResponse(response, 65536);
      if (!bytes.length || bytes.length > 65536) return;
      if (
        tab.view.webContents.isDestroyed() ||
        !this.tabs.has(tab.info.id) ||
        tab.info.document !== document
      )
        return;
      tab.info.favicon = `data:${type.split(";")[0]};base64,${bytes.toString("base64")}`;
      this.publish();
      if (/^https?:/.test(tab.info.url))
        this.history.decorate(tab.profile, tab.info.url, tab.info.favicon);
    } catch {
      // Without an icon the tab keeps its globe.
    }
  }
  /** The page as it looks now, for the panel to show while one of the app's own
   * menus has to hide the native view. Null when the page cannot be captured. */
  private async freeze(id: string): Promise<string | null> {
    const tab = this.tabs.get(id);
    if (!tab || tab.parent !== this.root || tab.view.webContents.isDestroyed())
      return null;
    try {
      const image = await Promise.race([
        tab.view.webContents.capturePage(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 250)),
      ]);
      return image && !image.isEmpty()
        ? `data:image/jpeg;base64,${image.toJPEG(80).toString("base64")}`
        : null;
    } catch {
      return null;
    }
  }
  /**
   * A small picture of a live page for previews (the Panoramica's windows): taken
   * in the page's own process wherever it is drawn, the panel, the agents' stage or
   * the picture-in-picture, and scaled down there, so what crosses to the app is a
   * few dozen KB, never a full-size frame.
   */
  private async preview(id: string): Promise<string | null> {
    const tab = this.tabs.get(id);
    if (!tab || tab.view.webContents.isDestroyed()) return null;
    try {
      const image = await Promise.race([
        tab.view.webContents.capturePage(undefined, { stayHidden: true }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 250)),
      ]);
      if (!image || image.isEmpty()) return null;
      const small = image.getSize().width > 960 ? image.resize({ width: 960, quality: "good" }) : image;
      return `data:image/jpeg;base64,${small.toJPEG(76).toString("base64")}`;
    } catch {
      return null;
    }
  }
  private async password(
    tab: Runtime,
    operation: "savePassword" | "fillPassword" | "forgetPasswords",
  ) {
    const wc = tab.view.webContents;
    const url = new URL(browserUrl(wc.getURL()));
    const origin = url.origin;
    if (
      url.protocol !== "https:" &&
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    )
      throw new Error(t("desktop.password.needsHttps"));
    const profile = tab.profile;
    if (operation === "forgetPasswords") {
      await this.vault.set(profile, origin, null);
      return;
    }
    if (operation === "savePassword") {
      const data = await wc.executeJavaScript(
        `(()=>{const p=document.querySelector('input[type=password]');if(!p)return null;const f=p.form||document;const u=f.querySelector('input[autocomplete=username],input[type=email],input[type=text]');return {username:u?.value||'',password:p.value}})()`,
      );
      if (
        !data?.password ||
        typeof data.password !== "string" ||
        data.password.length > 4096
      )
        throw new Error(t("desktop.password.noneInForm"));
      const result = await dialogs.message(this.host, {
        type: "question",
        title: t("desktop.password.saveTitle"),
        message: t("desktop.password.saveMessage", { origin }),
        detail: t("desktop.password.saveDetail", { account: String(data.username).slice(0, 200) }),
        buttons: [t("common.cancel"), t("desktop.password.save")],
        defaultId: 0,
        cancelId: 0,
      });
      if (result.response === 1 && new URL(wc.getURL()).origin === origin)
        await this.vault.set(profile, origin, data);
    } else {
      const value = await this.vault.get(profile, origin);
      if (!value) throw new Error(t("desktop.password.noneSaved"));
      // Cadrega's own fill is input as the person's typing is: the form is not given back while it holds it.
      tab.typed = true;
      const result = await wc.executeJavaScript(
        `((origin,v)=>{if(location.origin!==origin)return false;const p=document.querySelector('input[type=password]');if(!p)return false;const f=p.form||document;const u=f.querySelector('input[autocomplete=username],input[type=email],input[type=text]');const set=(e,x)=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,x);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))};if(u)set(u,v.username);set(p,v.password);return true})(${JSON.stringify(origin)},${JSON.stringify(value)})`,
      );
      if (!result)
        throw new Error(t("desktop.password.formChanged"));
    }
  }
  /** Downloads started and not done, whatever became of their tabs. */
  private downloading = 0;
  /**
   * What of the browser the helper's end would lose (helper-quiescence.ts, idle retirement), or
   * null: an agent's run, a download, a page watched from elsewhere, in the picture-in-picture or
   * the deck, a page being woken or asked, and any page still alive. Only pages given back
   * (`discard`) or whose renderer ended are none: their history is the next helper's to load again,
   * as a discarded page's is at its next use. The `browserKept` most recently shown are never given
   * back, so a session that showed browser pages keeps its helper until they are.
   */
  quiescence(): string | null {
    if (this.downloads.pending) return "download history being written";
    if (this.disposed) return null;
    if (this.runs.size) return `${this.runs.size} agent run(s) hold the browser`;
    if (this.downloading) return `${this.downloading} download(s) in progress`;
    if (this.watched.size) return "a page watched from another Computer";
    if (this.pinned.size || this.pinTimers.size) return "a page in picture-in-picture";
    if (this.pip.size) return "pages in the deck";
    if (this.downloadsPending) return "the downloads' list being read";
    for (const tab of this.tabs.values()) {
      if (tab.waking) return "a page coming back";
      if (tab.asking) return "a page asked whether it holds anything";
      const wc = tab.view.webContents;
      if (!tab.discarded && !wc.isDestroyed() && !wc.isCrashed()) return `a page alive (${this.tabs.size} tab(s))`;
    }
    return null;
  }
  get diagnostics() {
    return {
      tabs: this.tabs.size,
      runs: this.runs.size,
      debuggers: [...this.tabs.values()].filter((t) =>
        t.view.webContents.debugger.isAttached(),
      ).length,
    };
  }
  /** One closing, whoever asks: the window closing and the quit both wait for
   * the same one, sign-ins saved included. */
  private closing?: Promise<void>;
  close() {
    return (this.closing ??= this.closeNow());
  }
  private async closeNow() {
    this.disposed = true;
    clearInterval(this.sweeper);
    await cleanup([
      ...[...this.runs.keys()].map(id => () => this.release(id)),
      () => this.restored,
      () => this.sessionCookies.save([...new Set([...this.configured, ...this.sessionCookies.partitions])]),
      ...[...this.tabs.keys()].map(id => () => this.remove(id)),
      () => { if (this.stage && !this.stage.isDestroyed()) this.stage.destroy(); },
      () => this.cursor?.destroy(),
      () => this.downloads.flush(),
    ]);
  }
}
