import { applyLanguagePreference, t } from "@cadrega/i18n";
import { endBackground, refusedInBackground } from "./background";
import { UnsavedFiles } from "./unsaved-files";
import { carriesArtifact, shrunkRect, withArtifact } from "./artifact-drag";
import { configureAuxiliaryWindow, neutralizeCheck, createWindow, isShielded, nativeInteraction } from "./check-shield";
import { P3_PAGE } from "./check-p3-page";
import { P4_MEDIA_PAGE, p4MediaLine, p4MediaOn, p4MediaRequest } from "./check-p4-media-page";
import { T1_PAGE, t1PageLine, t1PageOn, t1PageRequest } from "./check-t1-page";
import { T4_WORK_PAGE, t4WorkPageLine, t4WorkPageOn, t4WorkPageRequest } from "./check-t4-work-page";
import { T3_PAGE, t3PageLine, t3PageOn, t3PageRequest } from "./check-t3-page";
import { T4_BOT_PAGE, t4BotPageLine, t4BotPageOn, t4BotPageRequest } from "./check-t4-bot-page";
import { BrowserObservation, doorOf } from "./browser-observe";
import type { BrowserViewers } from "./browser-viewer";
import { listenPictures, viewersFor } from "./browser-viewer-wire";
import { composerInputReporter } from "./check-pano-input";
import { isEntryPoint } from "../../packages/shared/src/entry-points";
import { app, BrowserWindow, Menu, dialog, ipcMain, screen, systemPreferences, type BaseWindow, type WebContents } from "electron";
import { createConnection, type Socket } from "node:net";
import { nativeFrameReader } from "./native-drafts";
import { createInterface } from "node:readline";
import { knowCore, loadFailure } from "./redact";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SURFACE_POLICY,
  helperToShellSchema,
  shellRequestSchema,
  shellToHelperSchema,
  type DragData,
  type HelperToShell,
  type ShellRequest,
  type ShellToHelper,
  type SurfaceQuery,
  type SurfaceSight,
} from "../../packages/contracts/src/shell";
import { CHAT_ID } from "../../packages/contracts/src/projects";
import { DelegationObservation, delegationDoorOf } from "./delegation-observe";
import { confineAppFrames, holdAppPages } from "./app-frames";
import type { AppHost } from "./app-host";
import type { BrowserHost, PipCard } from "./browser-host";
import type { BrowserState, BrowserTab } from "../../packages/contracts/src/browser";
import { holdDevTools, releaseDevTools } from "./devtools";
import { acceptFilters } from "./file-filters";
import { watchViewerZoom } from "./media-files";
import { loadRemote } from "./remote";
import { INPUT_SCRIPT } from "./shell-input";
import type { NativeDeck, PipWindow } from "./pip";
import { ShellPointer } from "./shell-cursor";
import { ReturnTags } from "./return-tags";
import { gestureOf, INPUT, opaqueColour, SurfaceQueue, within } from "./surface-queue";
import { actor, dialogMessage, remoteComputer } from "./computer";
import { doorBotCheck, doorBrowserRow, doorChatCheck, doorRead, helperPin, remotePageAsked, remotePageRefusal, type RemoteChecks } from "./computer-media";
import { chosenFiles, clipboardTextFor, copyFromPage, exportDropped, giveFiles, loadPage, windowPicture } from "./powers";
import { helperWork, Quiescence } from "./helper-quiescence";

/**
 * The sources that must be in place before this helper may ever say it is quiescent: its own
 * (`shell`), and those main.ts registers once the core's bridges are up (the browser host and the
 * windows). Until then, and if any is missing, it is busy (fail-closed).
 */
export const QUIESCENCE_SOURCES = ["shell", "browser", "windows"] as const;

/**
 * Helper mode (docs/shell.md): the native shell owns the window, and this process
 * holds the web content it shows. Each surface is a window nobody sees (opacity 0,
 * shown without focus, mouse through, never key), drawn by Chromium as any other;
 * the shell shows its layers with a CALayerHost by their CAContext id, which is
 * said here whenever Chromium makes new ones. What the person does comes back from
 * the shell: pointer and keys as Electron input events, two fingers as AppKit
 * events with their phases (native/remote.mm), text and compositions through the
 * DevTools protocol, so input methods compose in the page as in Chrome. The page's
 * field (its text and selection) goes back to the shell, which answers macOS's text
 * input from it; drags come and go as the protocol's drag events (shell-input.ts).
 *
 * Two kinds: the app's own page with a query (`surface.open`: chat, tab, settings,
 * overlay), and a browser tab's page in its own window (`surface.browser`, held by
 * the browser host). Sizes and points of the app's pages are its CSS pixels, so the
 * app's zoom is applied here; a browser tab's are its view's points, its zoom being
 * the page's own, as in Chrome.
 *
 * Each surface's window sits where the person sees it (`surface.frame`), behind the
 * shell's: Chromium's own popups open relative to it, and on the same display a page
 * draws at its scale and on its refresh. Until the shell says where, it sits at the top
 * left of the shell's window (`shell.window`); it moves with it. And each is on every
 * Space, full screen ones included, as the shell's window may go to one of its own.
 *
 * A screen reader reads the shell's window: each page's accessibility tree is grafted
 * into it by a remote token (`surface.accessibility`), and hangs from the shell's window
 * (`shell.accessibility`), as Chromium does for its PWAs' windows (native/remote.mm).
 *
 * Ids are the shell's and opaque: every opening is a new one, nothing carries over.
 */
/** A page's place as a dialog names it: its host, or nothing for a page that has none (about:blank). */
const pageOrigin = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
};

type Surface = {
  id: string;
  kind: "page" | "browser";
  window: BaseWindow;
  contents: WebContents;
  handle: Buffer;
  /** The CAContext id last said to the shell, 0 before any. */
  said: number;
  /** The app's page: its size in CSS pixels, and the query it was opened with. */
  size: { width: number; height: number };
  query?: string;
  /** The browser tab it shows. */
  tabId?: string;
  /** What the shell last said the surface is for (`shell.context`). */
  context?: Record<string, unknown>;
  /** It has drawn real content, and the shell was told. */
  painted: boolean;
  waitingForContent?: boolean;
  ready: boolean;
  /** Holding the page's DevTools protocol, for its focus and input methods. */
  devtools: boolean;
  /** The browser chrome's line, as last said. */
  page?: string;
  /** Stops listening to its page and window. */
  unfollow?: () => void;
  /** Where its window sits from the shell's window's top left, once the shell said. */
  offset?: { x: number; y: number };
  /** Its field is watched for the shell (while it has the keyboard): the loop that watches it. */
  watching: object | null;
  /** The last of the shell's edits the page was given. */
  seq: number;
  /** A drag over the page: what it carries, and the effect last said. */
  dragIn?: { data: DragData; effect: string };
  /** A drag the page started, carried by the shell. */
  dragOut?: DragData;
  /** The picture written for it, until the drag is over. */
  dragPicture?: string;
  /** Stops hearing drags the page starts. */
  unintercept?: () => void;
  /** The page's accessibility token last said to the shell (base64). */
  accessible?: string;
  /** A surface the shell has had out of sight for a while (`surface.sight` "away", or the old `surface.rest`). */
  resting?: boolean;
  /** The shell's last level of sight for it (`surface.sight`), applied once; none before its first word. */
  sight?: SurfaceSight;
  /** What its page says it holds of the person's that a close would lose (`heldBy`): kept while any. */
  holds?: string[];
  /** Its page says it shows a Browser or Launcher home (preload.ts `home`): `replaceHome` may close it at once. */
  home?: boolean;
  /** CADREGA_SHELL_CHECK=1: when it opened or last woke, to say how long it took to be ready. */
  since?: { at: number; how: "opened" | "woke" };
  /** Its first frame came (or its five seconds went) while it rested: its waking shows it. */
  unshown?: boolean;
  /** Frozen while the shell's window is out of sight: the hold on its DevTools protocol. */
  frozen?: object;
  /** The question whether it drew at its size is out (`probe`), and its size changed meanwhile. */
  probing?: boolean;
  reprobe?: boolean;
  /**
   * The state the shell last gave it (the epoch of its last context, or of its opening): input
   * made for another is not delivered, a context older than it is not applied.
   */
  epoch?: number;
  /** The shell's last size or repaint asked, which its word that it drew names. */
  revision?: number;
  /** Rises with every size, context and repaint: a word begun before the last one is stale. */
  asks?: number;
  /** Rises with every message for it: a step whose turn ran out sees later ones ran. */
  turn?: number;
  /** The latest focus change and caret question: an answer for an earlier one acts no more. */
  focusTicket?: number;
  keyboardFocus?: boolean;
  caretTicket?: number;
  /** A composition over a range was refused: the rest of it, up to its commit or its cancel, is too. */
  refusing?: boolean;
  /**
   * The composer's page: the chat it said it has in front with the keyboard there, for the chat
   * the shell last asked (`composer.front` of its context). Keys are given only for this one;
   * none until the page says so (`confirmFront`).
   */
  confirmed?: string;
  /** The latest question which chat the page has in front, and whether it is still out. */
  frontTicket?: number;
  confirming?: boolean;
  /** The newly selected composer field. Its page generation owns this promise, and its context
   * holds the input queue until the actual focused field confirms the requested chat. */
  fieldHandoff?: ComposerSelection;
  /** An admitted cold draft can still receive its original document’s focus confirmation after deselection. */
  waitingDraft?: ComposerSelection;
  documentVersion?: number;
  /** A Return whose press was not sent: its character and its release are not either. */
  returnHeld?: boolean;
  /** The tag the Return being sent carries (return-guard.ts), on its press, character and release. */
  returnTag?: number;
  /** A composition is under way in the page (marked text set, not yet committed or cancelled). */
  composing?: boolean;
  markOwner?: ComposerSelection;
  /** The tags of the Returns sent to this page (return-tags.ts: their whole life there). */
  returnTags?: ReturnTags;
  /** The last Return sent: its tag, its bound, and the page's word that it saw its press. */
  returnLast?: { tag: number; until: number; seen: Promise<void>; saw: () => void };
  /** Band/chat captured when each Return tag was armed, checked again if the page later refuses that Return. */
  returnBands?: Map<number, { chat: string | undefined; band: number | undefined }>;
};

/**
 * Which chat the composer's page has in front, as its context's listener set it
 * (ComposerSurface.tsx, `data-composer-front`), and "" while its keyboard is in another chat's
 * field: keys given now would land there.
 */
const FRONT = `(() => {
  const front = (document.body && document.body.dataset.composerFront) || "";
  const box = document.activeElement && document.activeElement.closest ? document.activeElement.closest("[data-composer-chat]") : null;
  return box && box.getAttribute("data-composer-chat") !== front ? "" : front;
})()`;

const FOCUSED_COMPOSER = `(() => {
  const field = document.activeElement;
  const front = document.body?.dataset.composerFront;
  return field?.matches("textarea.composer-input") && front &&
    field.closest("[data-composer-chat]")?.getAttribute("data-composer-chat") === front ? front : "";
})()`;

/** The page that serves the chats' composers. */
/**
 * This helper serves another Computer's pages inside this Mac's window (P1a, the single window's
 * second helper, apps/shell/src/helper.rs `CADREGA_SECOND_HELPER`), as main.ts `desktop.inWindow` says it.
 */
const inWindowHelper = () => !!remoteComputer() && process.env.CADREGA_SECOND_HELPER === "1";
// Same clock as surface_watch.rs tab_time, identifiers of local UI tabs only.
function tabTime(id: string, stage: string) {
  if (process.env.CADREGA_SHELL_DEBUG && /^tab:[a-f0-9-]{36}#\d+$/.test(id))
    console.error(`Shell: ${id} ${stage} at ${Date.now()}`);
}
const isComposer = (surface: Surface) => new URLSearchParams(surface.query ?? "").get("surface") === "composer" || !!surface.context?.composer;

/**
 * The chat the shell last told the composer's page to give the keyboard: the chat in front; on
 * another Computer's page with a chat shown beside its parent (delivery 1, two bands of one page),
 * the band the shell names (`keyboard`; null: none, so no key goes).
 */
const askedFront = (surface: Surface) => {
  const composer = surface.context?.composer as { front?: unknown; keyboard?: unknown } | undefined;
  if (composer && composer.keyboard !== undefined) return typeof composer.keyboard === "string" ? composer.keyboard : undefined;
  return typeof composer?.front === "string" ? composer.front : undefined;
};
/** The band generation the shell last told the composer's page (delivery 1), when it numbers bands. */
const askedBand = (surface: Surface) => {
  const band = (surface.context?.composer as { bandGeneration?: unknown } | undefined)?.bandGeneration;
  return typeof band === "number" && Number.isSafeInteger(band) && band > 0 ? band : undefined;
};
/**
 * Delivery 4 (`ac46b1cd`): `chat` and `bandGeneration` attached to composer replies (`surface.field`,
 * `surface.caret`, `surface.dropped`) when the composer is band-numbered (Job or paired Child band).
 * Omitted on ordinary unbanded local pages.
 */
const replyBand = (chat: string | undefined | null, band: number | undefined | null): { chat?: string; bandGeneration?: number } =>
  typeof chat === "string" && CHAT_ID.test(chat) && typeof band === "number" && Number.isSafeInteger(band) && band > 0
    ? { chat, bandGeneration: band }
    : {};
const sameReplyBand = (surface: Surface, chat: string | undefined, startBand: number | undefined): boolean => {
  const nowBand = askedBand(surface);
  if (startBand !== undefined) {
    return nowBand === startBand && (chat === undefined || askedFront(surface) === chat);
  }
  return nowBand === undefined;
};
/**
 * A question to the composer's page about its recipient (FRONT, FOCUSED_COMPOSER), asked for one
 * band generation: answered "" while the page has not applied that generation (its
 * `data-composer-band`, ComposerSurface.tsx), so a band left and come back (A → B → A) is not taken
 * for the one asked.
 */
const forBand = (script: string, band: number | undefined) =>
  band === undefined ? script : `((document.body && document.body.dataset.composerBand) === ${JSON.stringify(String(band))} ? ${script} : "")`;

/** A Return's tag as its key's side (return-guard.ts): 0 standard, 1 left, 2 right. */
const SIDES = [null, "left", "right"] as const;

/** Return (or Enter), with any modifier: its press, its character or its release. */
function isReturn(event: { type?: unknown; keyCode?: unknown }) {
  const key = String(event.keyCode ?? "");
  return /^(Enter|Return)$/i.test(key) || (event.type === "char" && key === "\r");
}

/** The keyboard's and the input method's messages: text, marked text, the Edit menu's commands, chords, key events (helper.rs `typed`). */
function typedInput(m: ShellToHelper) {
  if (m.type === "surface.commit" || m.type === "surface.compose" || m.type === "surface.edit" || m.type === "surface.key") return true;
  if (m.type !== "surface.input") return false;
  const kind = (m.event as { type?: unknown }).type;
  return kind === "rawKeyDown" || kind === "keyDown" || kind === "keyUp" || kind === "char";
}

/** One notice per refused action. A raw key’s character and release follow its press. */
function refusedGesture(m: ShellToHelper, composer: boolean) {
  const event = "event" in m ? m.event as { type?: string; keyCode?: string } : undefined;
  if (composer && (event?.type === "keyDown" || event?.type === "rawKeyDown")) return "key";
  if (m.type === "surface.commit" || m.type === "surface.compose") return "edit";
  return gestureOf(m.type, event);
}

/** Where the selection or the field being written in is, in CSS pixels. */
const CARET = `(() => {
  const s = getSelection(), r = s && s.rangeCount ? s.getRangeAt(0).getBoundingClientRect() : null;
  const e = document.activeElement;
  const b = r && (r.width || r.height) ? r : e && e !== document.body ? e.getBoundingClientRect() : null;
  return b ? [b.x, b.y, b.width, b.height] : null;
})()`;
/** Two frames: the one being drawn, and one after it. */
const FRAMES = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))";
// ready-to-show can be the transparent root, well before a Bot's first read.
// Wait only on these app pages. A parked page can complete this without being
// selected, focused or reporting a read receipt. Give layout a paint after mount.
const FIRST_CONTENT = `new Promise((done) => {
  const observer = new MutationObserver(check);
  const timeout = setTimeout(finish, 2000);
  function finish() {
    observer.disconnect();
    clearTimeout(timeout);
    done(true);
  }
  function check() {
    if (!document.querySelector("#shell[data-content-ready]")) return;
    observer.disconnect();
    requestAnimationFrame(() => requestAnimationFrame(finish));
  }
  observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-content-ready"] });
  check();
})`;
/** The isolated world the helper reads pages in: their own scripts cannot answer for it. */
const WORLD = 1207;
/** Nothing dragged, for the protocol's commands that want a drag's data anyway. */
const NO_DRAG: DragData = { items: [], dragOperationsMask: 1 };
/**
 * Two frames, then the page's size and its own ground, read in the helper's world: the page
 * has drawn at the size it has (`probe`).
 */
const DRAWN = `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
  const ground = (e) => (e ? getComputedStyle(e).backgroundColor : "");
  done({ w: innerWidth, h: innerHeight, html: ground(document.documentElement), body: ground(document.body) });
})))`;
/** How long a page may take to say it drew at its size before the shell is left to judge. */
const DRAWN_WITHIN_MS = 1500;
/**
 * How long a message's turn on its surface's queue lasts at most (surface-queue.ts): a message
 * whose answer never comes let nothing after it reach the page, sizes and contexts included.
 */
const HOLD_MS = 2000;
/** The shortcuts that are Edit menu commands in the composer's page (shell-input.ts `field.edit`). */
const EDITS: Record<string, "undo" | "redo" | "selectAll"> = { undo: "undo", redo: "redo", selectAll: "selectAll" };
/** The deleting shortcuts, as the page's own delete (shell-input.ts `field.delete`). */
const DELETES: Record<string, { direction: "backward" | "forward"; granularity: "word" | "lineboundary" | "paragraphboundary" | null }> = {
  deleteBackward: { direction: "backward", granularity: null },
  deleteForward: { direction: "forward", granularity: null },
  deleteWordBackward: { direction: "backward", granularity: "word" },
  deleteWordForward: { direction: "forward", granularity: "word" },
  deleteToBeginningOfLine: { direction: "backward", granularity: "lineboundary" },
  deleteToEndOfLine: { direction: "forward", granularity: "lineboundary" },
  deleteToEndOfParagraph: { direction: "forward", granularity: "paragraphboundary" },
};
/** How long a step that needs an answer before the next waits for it: a selection before its text. */
const ANSWER_WITHIN_MS = 800;
/**
 * How long the keys after a switch wait for the composer's page to say it has the chat coming in
 * front: a page that runs says so in a millisecond or two; one stopped (600 ms in the typing
 * check) once it runs again. Past it the keys that follow are dropped, not held, until the page
 * says so. Below the queue's turn, so the wait is never reported as a page that does not answer.
 */
const FRONT_WITHIN_MS = 1500;

/** One selection of a chat on a particular opening of a composer surface. Re-entry creates a new one. */
class ComposerSelection {
  private until?: number;
  private release!: () => void;
  private certify!: () => void;
  private readonly certificate = new Promise<void>(resolve => { this.certify = resolve; });
  documentEnded = false;
  readonly finished = new Promise<void>(resolve => { this.release = resolve; });
  focused = false;
  expired = false;
  cancelled = false;
  constructor(readonly chat: string, readonly autofocus: boolean, readonly documentVersion: number) {
    if (autofocus) this.until = performance.now() + FRONT_WITHIN_MS;
  }

  // The side IME may already have inserted its marked text when focus is lost.
  mark?: { start: number; end: number; before: string; text: string };
  burstNotice = false;
  /** Capture before enqueueing. A late focus can admit fresh input only. */
  capture(named: string | undefined, commit: boolean, generationCurrent: () => boolean) {
    const beforeFocus = !this.focused;
    if (beforeFocus) this.until ??= performance.now() + FRONT_WITHIN_MS;
    const burstFailed = () => beforeFocus && (!this.focused || this.expired);
    return {
      permits: () => generationCurrent() && named === this.chat && (commit || !this.cancelled) && !burstFailed(),
      notify: () => {
        if (!burstFailed()) return true;
        if (this.burstNotice) return false;
        this.burstNotice = true;
        return true;
      },
      beforeFocus,
    };
  }

  confirm() {
    if (!this.focused && this.until !== undefined && performance.now() >= this.until) this.expired = true;
    if (this.documentEnded) return;
    if (!this.cancelled || !this.expired) this.focused = true;
    this.certify();
    this.release();
  }
  cancel() {
    this.cancelled = true;
    this.release();
  }
  endDocument() {
    this.documentEnded = true;
    this.cancel();
    this.certify();
  }
  async waitForDraft() {
    this.until ??= performance.now() + FRONT_WITHIN_MS;
    if (!await within(this.certificate, Math.max(0, this.until - performance.now()))) this.expired = true;
  }
  async wait() {
    this.until ??= performance.now() + FRONT_WITHIN_MS;
    if (!await within(this.finished, Math.max(0, this.until - performance.now()))) this.expired = true;
  }
}

/**
 * A Return's turn on the composer's page's queue (shell-host.ts `expectReturn`), which must end by
 * itself before the queue's own `HOLD_MS`: at most RETURN_PREVIOUS_MS waiting for the page's word
 * that it saw the press of the Return sent before it (one at a time; not past that one's own bound),
 * then at most ANSWER_WITHIN_MS for the page's answer to its own expectation: 1000 + 800 = 1800 ms,
 * under 2000.
 */
const RETURN_PREVIOUS_MS = 1000;
export const RETURN_TURN_MS = RETURN_PREVIOUS_MS + ANSWER_WITHIN_MS;
if (RETURN_TURN_MS >= HOLD_MS) throw new Error("A Return's turn must end before the queue's own limit");
/** How long the composer's page expects a Return it was told of (return-guard.ts): its answer and the key's way after it. */
const RETURN_WITHIN_MS = 2 * ANSWER_WITHIN_MS;
/** How long a picture of a page may take before the next message (its rest) goes on. */
const CAPTURE_WITHIN_MS = 1500;

/** The shell's pointer events as the DevTools protocol names them. */
/**
 * The magnification to give Chromium for a pinch's step at the app's zoom: Chromium gives the page a
 * wheel in CSS pixels, its deltaY −100·ln(1 + m) divided by the page's zoom (at 110 %: −1.80 for a
 * step of 0.02, not −1.98), so a page multiplying exp(−deltaY / 100) would zoom by the gesture's
 * scale to the power 1 / zoom. Given (1 + m)^zoom − 1, the page hears −100·ln(1 + m) at every zoom,
 * and its product is the gesture's scale, as at 100 %.
 */
export function pinchMagnification(magnification: number, zoom: number) {
  return zoom > 0 && zoom !== 1 ? Math.pow(Math.max(1 + magnification, 0.01), zoom) - 1 : magnification;
}

const MOUSE: Record<string, string | undefined> = { mouseDown: "mousePressed", mouseUp: "mouseReleased", mouseMove: "mouseMoved" };


/** A point as Electron's windows take it: whole, never -0. V8's -0 is no Int32, and
 * `setPosition` refused it ("conversion failure"): with the shell's window at the screen's left
 * edge (an origin of -0.25 rounds to -0) every `shell.window` failed before the surfaces were
 * moved, and pages stayed behind on another screen when the window changed one (2026-11-07). */
const whole = (n: number) => Math.round(n) || 0;

/**
 * A page an agent showed, an island of the native timeline (not the diff card's preview, not a
 * message's editor): the one place a surface's kind is asked. Judged by its name as the shell
 * gives it, without the generation the wire adds (`island:diff#9` is the diff's preview: the
 * fourth review of widget-vivi found it counted as a widget). Queues and confirmations keep
 * the whole id.
 */
const visualIsland = (id: string) => {
  const name = id.replace(/#\d+$/, "");
  return name.startsWith("island:") && name !== "island:diff" && !name.startsWith("island:edit:");
};
/**
 * The most such pages the helper holds at once (the shell's `MAX_LIVE`, timeline/islands.rs):
 * their sandboxed frames share a renderer process, which keeps 16 WebGL contexts at most. The
 * shell keeps to it; this is the last line, for whatever the shell gets wrong.
 */
const ISLAND_PAGES = 8;
/** The overlay's page, by the name the shell gives it (without the wire's generation). */
const overlayPage = (id: string) => id.replace(/#\d+$/, "") === "overlay";
/**
 * The Widget panel viewer's live page (the shell's `VIEWER_SURFACE`, timeline/islands.rs), by
 * its name: one of the window's live widget pages, as an island is, but a frame in the overlay's
 * page rather than a window (`openViewer`).
 */
const viewerPage = (id: string) => id.replace(/#\d+$/, "") === "viewer";
/** A viewer's page as this helper holds it: from the shell's `surface.open` to its confirmed end. */
interface Viewer {
  /** The overlay's page its frame is in, by its id as the wire names it. */
  host: string;
  /** The overlay layer it is for: the page mounts its frame only in that one. */
  layer: number;
  /** Told to that page (its context's `viewer`). */
  given: boolean;
  /** Closed by the shell: taken back, its place held until the page says its frame is removed. */
  closed: boolean;
  /** The shell's close requests waiting for their answer: each hears its own `surface.closed`. */
  asked?: number;
  /** The close's bound (`closeAnswer`): the page that never says its frame is removed ends it there. */
  bound?: ReturnType<typeof setTimeout>;
}

/**
 * One close request of the shell's, answered exactly once (`answerClose`): by the page's own close,
 * or by the helper at the bound (`closeBound`), whichever comes first; the other is dropped.
 */
interface CloseTicket {
  id: string;
  /** Answered, and how. */
  done?: "kept" | "closed";
  timer?: ReturnType<typeof setTimeout>;
}

const endedAdmissions = new WeakSet<Socket>();
const admissionWatchers = new WeakMap<Socket, () => void>();

/** Watch from authentication until the host takes over the socket. */
export function trackAdmittedShell(socket: Socket) {
  const ended = () => { endedAdmissions.add(socket); };
  for (const event of ["end", "close", "error"]) socket.once(event, ended);
  admissionWatchers.set(socket, () => {
    for (const event of ["end", "close", "error"]) socket.off(event, ended);
    admissionWatchers.delete(socket);
  });
}

export class ShellHost implements AppHost {
  private socket?: Socket;
  private quitBeforeConnect = false;
  private sheetParents?: Set<BrowserWindow>;
  private sheetLifetime = new AbortController();

  /** Preserve Electron's macOS menu roles, with a personal Quit command owned by the shell. */
  installQuitMenu() {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      {role:"appMenu", submenu:[
        {role:"about"}, {type:"separator"}, {role:"services"}, {type:"separator"},
        {role:"hide"}, {role:"hideOthers"}, {role:"unhide"}, {type:"separator"},
        {label:t("shell.menu.quit", { app: app.name }), accelerator:"Command+Q", click:() => this.requestQuit()},
      ]},
      {role:"fileMenu"}, {role:"editMenu"}, {role:"viewMenu"}, {role:"windowMenu"},
    ]));
  }

  requestQuit() {
    if (this.socket) this.say({ type: "quit.request" });
    else this.quitBeforeConnect = true;
  }
  /** Where the core the shell started is, once it said (`core.ready`). */
  private located!: (core: Extract<ShellToHelper, { type: "core.ready" }>) => void;
  readonly core = new Promise<Extract<ShellToHelper, { type: "core.ready" }>>((resolve) => (this.located = resolve));
  private surfaces = new Map<string, Surface>();
  /** The pages of surfaces let go (`drop`): their late requests are refused without an error. */
  private retired = new WeakSet<WebContents>();
  /** The side keyboard selection, updated before any surface queue can delay a transition. */
  private sideSlot?: { id: string; front?: string; enabled: boolean; selection?: ComposerSelection; departed?: ComposerSelection; composition?: ComposerSelection };
  /** Each surface's messages, one after the other: an opening finishes before its first size or input (surface-queue.ts). */
  private queue = new SurfaceQueue({
    holdMs: HOLD_MS,
    // A turn that ran out is the shell's to hear only for a page that still is: what waited for a
    // page an agent showed, closed since (`closeIsland`), finds no page and is nobody's anomaly.
    held: (id, _type, ms) => (this.surfaces.has(id) ? this.say({ type: "surface.held", id, ms }) : undefined),
    log: (line) => this.warn(line),
    // Nothing of this id waits any more, so no `over` either: kept, each id that ever had a drag
    // over it (one per opening) left its last one here for the helper's life.
    idle: (id) => {
      this.overs.delete(id);
      this.busySince.delete(id);
      this.queued?.delete(id);
      this.quiescence?.evaluate();
    },
  });
  /** The surfaces whose order has messages waiting or running (`queue`): work in progress. */
  private queued?: Set<string> = new Set<string>();
  /**
   * Whether this helper holds anything its end would lose (helper-quiescence.ts): said to the
   * shell, which retires it only on this word, confirmed when it asks (`helper.retire`).
   */
  readonly quiescence = new Quiescence({
    required: QUIESCENCE_SOURCES,
    say: (word) => this.say({ type: "helper.quiescence", ...word }),
  });
  /** The core drain and its inverse if the shell cancels or new work arrived. */
  prepareRetire?: () => Promise<boolean>;
  resumeRetire?: () => void;
  onRetire?: () => Promise<void> | void;
  /** The asking chat whose delegations this helper observes (`delegation.observe`), if any. */
  private delegationOwner: string | null = null;
  /** Pages an agent showed closed before their opening ran: that opening opens nothing. */
  private shut = new Set<string>();
  /** Each close request's ticket, by the message that carried it (`closeBound`). */
  private closeTickets = new WeakMap<object, CloseTicket>();
  /** The close requests not answered yet, by surface id (generation included): a home's replacement answers them. */
  private openCloses = new Map<string, Set<CloseTicket>>();
  /** The Widget panel viewer's pages, by their id as the wire names them, each until its end is confirmed. */
  private viewers = new Map<string, Viewer>();
  /** CADREGA_ISLAND_LOG=1: the count of the frames really there (`countFrames`). */
  private framesTimer?: ReturnType<typeof setInterval>;
  /** CADREGA_ISLAND_LOG=1: since when each surface's order has had work in it. */
  private busySince = new Map<string, number>();
  /** The last `over` of each surface's drag: one waiting behind a newer one is skipped. */
  private overs = new Map<string, ShellToHelper>();
  /** Where pictures of what pages drag are written. */
  private pictures?: Promise<string>;
  private url = "";
  private token = "";
  /** The chat in front of the shell's window, for the browser's sync. */
  private front = "new";
  /** The pages last synced into the workspace, and whether this helper has synced yet. */
  private synced?: string;
  private syncs = 0;
  /** The core has taken a sync from this helper: later ones are not its first look. */
  private syncedOnce = false;
  private resync?: NodeJS.Timeout;
  private browser?: BrowserHost;
  private polling?: NodeJS.Timeout;
  /** The shell's window has gone out of sight: its pages freeze when this fires. */
  private unseenTimer?: NodeJS.Timeout;
  private remote = loadRemote();
  /** The app's zoom, as the shell last set it: new pages start at it. */
  private zoom = 1;
  /** The top left of the shell's window, in screen points. */
  private origin?: { x: number; y: number };
  /** The shell's window as last said, for the deck of the agents' pages over it. */
  private frame?: { x: number; y: number; width: number; height: number; active: boolean };
  /**
   * The deck over the shell's window (pip.ts): it follows the window's frame, and takes the
   * context the shell says of its chat (`pip.context`) as the web build's window gives it.
   */
  private deck?: Pick<PipWindow, "follow" | "setContext" | "setNative" | "nativeShowing" | "setDock" | "setSize">;
  /** The shell asked for the deck's cards on this socket (`pip.native`): it does unless CADREGA_NATIVE_PIP=0. */
  private pipNative = false;
  /** Each card's picture number the shell has (`PipCard.rev`): a card carries its `image` only for a new one. */
  private pipSent = new Map<string, number>();
  /** A picture held back while the socket had a backlog: the cards are caught up when it drains. */
  private pipDraining = false;
  /** The agent's pointer over the tab it drives, hosted by the shell over the tab's page (shell-cursor.ts). */
  private pointer?: ShellPointer;
  /** The pages the agent is on, as last said to the shell (`browser.agent`). */
  private agentPages = "[]";
  /** Whether the shell's window is in sight, as it last said (`shell.sight`). */
  private inSight = true;
  /** The latest capture asked for each path, and the count: a capture answered late writes nothing over a newer one. */
  private captures?: Map<string, number>;
  private captureTickets?: number;
  /** A check's pages whose answers never come any more (`CADREGA_CHECK_HANG`). */
  private dead = new Set<string>();
  /** The surfaces' lines this run has written to the log (`warn`). */
  private warned = 0;
  /** Returns the composer's page was told to expect, waiting for its word (`expectReturn`). */
  private expecting?: Map<number, (expects: boolean) => void>;
  private returnTicket?: number;
  /** The Computers the shell's sidebar hides, as it last said (`computers.hidden`); none until it has. */
  private hidden?: readonly string[];
  private hiddenHeard = new Set<() => void>();
  /** Whether this window lists paired Computers' chats, as the shell last said (`window.computers`); false until it has. */
  private paired = false;
  /**
   * The Media views of another Computer's chats (computer-media.ts, docs/media-studio.md): the one
   * read this helper asks that Computer's core before it makes such a page; none in any other helper.
   */
  /** Another Computer's helper: the reads its registry of pages checks a chat with (computer-media.ts). */
  private remoteChecks: RemoteChecks = {};
  /** Another Computer's helper: its browser as this window observes it (browser-observe.ts). */
  private browserObservation?: BrowserObservation;
  private delegationObservation?: DelegationObservation;
  private browserViewers?: BrowserViewers;
  private pairedHeard = new Set<() => void>();
  constructor(
    private preload: string,
    /** Asks a page to write its edits before it closes; false keeps it open. */
    private settle: (page: WebContents) => Promise<boolean>,
    /** The applications "Apri con" offers, and a folder opened with one (main.ts). */
    private apps?: {
      list: () => Promise<{ id: string; name: string; icon?: string }[]>;
      open: (id: string, path: string) => Promise<void>;
    },
    private unsaved = new UnsavedFiles(() => undefined),
  ) {
    this.unsaved.onInventory = (entries, evidence, pages) => this.say({type:"quit.inventory", entries, evidence, pages});
    this.quiescence.probe("shell", () => this.holding());
  }

  /**
   * What of the shell's own the helper's end would lose (helper-quiescence.ts), or null: a surface
   * (open, resting or closing: every page, browser view, island, the overlay's), a viewer's page, a
   * close not answered, a surface's message waiting or running, a sheet, a Return expected, the
   * browser's sync to send again, an observation (another Computer's browser, an asking chat's
   * delegations), a write the person chose, edits not on disk, a quit's question or the helper's exit.
   */
  private holding(): string | null {
    if (this.surfaces.size) return `${this.surfaces.size} surface(s)`;
    if (this.viewers.size) return "a viewer's page";
    if (this.openCloses.size) return "a close not answered";
    if (this.queued?.size) return "a surface's messages in progress";
    if (this.sheetParents?.size) return "a sheet open";
    if (this.expecting?.size) return "a Return expected";
    if (this.resync) return "the browser's sync to send again";
    if (this.browserObservation) return "another Computer's browser observed";
    if (this.delegationOwner) return "an asking chat's delegations observed";
    if (this.unsaved.writes.busy) return "a write the person chose";
    if (this.unsaved.shellOwnsQuestion) return "a quit's question";
    if (this.unsaved.quietExitInProgress) return "the helper's exit";
    if (this.unsaved.count) return "edits not on disk";
    return null;
  }

  /** The shell is the server: this connects, and the helper goes when it does. */
  connect(path: string, gone: () => void, admitted?: Socket) {
    if (!neutralizeCheck("repair the shared open-panel size")) sanePanelSize();
    if (!this.remote) console.warn("Shell: remote.node is missing, the shell cannot show any surface");
    return new Promise<void>((resolve, reject) => {
      const socket = admitted ?? createConnection(path);
      const attach = () => {
        admissionWatchers.get(socket)?.();
        if (endedAdmissions.has(socket) || socket.destroyed || socket.readableEnded) {
          socket.destroy();
          reject(new Error("The shell admission socket closed before the helper was ready"));
          return;
        }
        this.socket = socket;
        if (isShielded()) this.line({ type: "shield.armed" });
        if (this.quitBeforeConnect) {
          this.quitBeforeConnect = false;
          this.requestQuit();
        }
        socket.off("error", reject);
        socket.on("error", (error) => console.error("Shell: socket failed", error));
        socket.once("close", () => {
          // The shell's deck is gone with its socket: nothing more is said to it, nothing paid for it.
          if (this.pipNative) {
            this.pipNative = false;
            this.pipSent.clear();
            this.deck?.setNative(undefined);
          }
          this.quiescence?.stop();
          this.delegationObservation?.dispose();
          this.unsaved.shellDisconnected();
          this.sheetLifetime.abort();
          gone();
        });
        if (process.env.CADREGA_NATIVE_COMPOSER === "1") {
          const accept = nativeFrameReader(line => this.receive(line));
          socket.on("data", (chunk: Buffer) => { if (!accept(chunk)) socket.destroy(); });
        } else {
          createInterface({ input: socket }).on("line", line => this.receive(line));
        }
        resolve();
      };
      if (admitted) attach();
      else {
        socket.once("error", reject);
        socket.once("connect", attach);
      }
    });
  }

  /** Connected to the core, every bridge in place: the shell can ask for surfaces. */
  start(core: { url: string; token: string }, browser: BrowserHost) {
    this.url = core.url;
    this.token = core.token;
    this.browser = browser;
    // Delivery 3: a tab a window on another Computer begins to watch wakes if this shell froze it (its
    // window out of sight): a frozen page draws nothing and takes no input, and whoever watches it
    // from there may be holding it.
    browser.onWatched = (tabId) => {
      for (const surface of this.surfaces.values()) if (surface.frozen && surface.tabId === tabId) this.thaw(surface);
    };
    // A tab a surface shows or keeps resting is never discarded (browser-discard.ts): only one long
    // without any surface.
    browser.surfaced = (tabId) => [...this.surfaces.values()].some((surface) => surface.tabId === tabId);
    // The agent's pointer flies while the shell is the app in front; else it jumps.
    browser.appActive = () => !!this.frame?.active;
    const remote = this.remote;
    if (remote) {
      const pointer = (this.pointer = new ShellPointer({
        surfaces: () => [...this.surfaces.values()].filter((s) => s.kind === "browser"),
        say: (id, contextId) => this.say({ type: "surface.overlay", id, contextId }),
        contextId: (handle) => remote.contextId(handle),
        origin: () => this.origin,
        options: { frame: false, ...UNSEEN },
        made: (window) => unseen(window),
      }));
      browser.hearCursor((event) => pointer.event(event));
    }
    browser.onState = (state) => {
      this.chrome(state.tabs);
      // The pages the agent is on now: the tab bar's mark, for tabs with a surface or not.
      const agent = JSON.stringify(state.tabs.filter((t) => t.agent).map((t) => t.id));
      if (agent !== this.agentPages) {
        this.agentPages = agent;
        this.say({ type: "browser.agent", pages: JSON.parse(agent) });
      }
      this.syncBrowser(state);
      // A turn that starts while the shell's window is out of sight finds its chat's tabs
      // frozen: `freeze` spares the driven ones only at the moment it freezes. A frozen page
      // runs no timer, no frame and no script Electron sends it, so the agent's commands that
      // wait for one waited to their timeout: driven now, it wakes.
      for (const surface of this.surfaces.values())
        if (surface.frozen && surface.tabId && browser.driven(surface.tabId)) this.thaw(surface);
    };
    ipcMain.handle("shell.request", (event, raw: unknown) => {
      const surface = this.pageOf(event.sender);
      const mainFrame = event.senderFrame === event.sender.mainFrame;
      // A page whose surface was let go (closed, or the app quitting) may still ask while it goes: refused in silence.
      if (!surface && mainFrame && this.retired.has(event.sender)) return null;
      if (!surface || !mainFrame) throw new Error("Untrusted shell request");
      this.pageRequest(surface, raw);
    });
    ipcMain.handle("shell.context", (event) => this.pageOf(event.sender)?.context ?? null);
    ipcMain.on("shell.return", (event, word: unknown) => {
      const surface = this.pageOf(event.sender);
      if (surface && event.senderFrame === event.sender.mainFrame) this.returnWord(surface, word);
    });
    ipcMain.on("shell.composer", (event, word: unknown) => {
      const surface = this.pageOf(event.sender);
      if (surface && event.senderFrame === event.sender.mainFrame) this.composerWord(surface, word);
    });
    ipcMain.on("shell.holds", (event, reasons: unknown) => {
      const surface = this.pageOf(event.sender);
      if (surface && event.senderFrame === event.sender.mainFrame) this.heldBy(surface, reasons);
    });
    ipcMain.on("shell.home", (event, isHome: unknown) => {
      const surface = this.pageOf(event.sender);
      if (surface && event.senderFrame === event.sender.mainFrame) {
        surface.home = isHome === true;
        if (surface.home) tabTime(surface.id, "home mounted");
      }
    });
    this.assistive();
    if (inWindowHelper())
      this.remoteChecks = { media: doorChatCheck(core.url, core.token), executions: doorRead(core.url, core.token, "executions.list"), browserRow: doorBrowserRow(core.url, core.token), bot: doorBotCheck(core.url, core.token) };
    // In a shielded check window this Mac's clipboard is never touched for that Computer (nor its consents asked): decided here, once.
    if (inWindowHelper())
      this.browserObservation = isShielded()
        ? new BrowserObservation(doorOf(core.url, core.token), (message) => this.say(message), undefined, undefined, "check")
        : new BrowserObservation(doorOf(core.url, core.token), (message) => this.say(message), { read: () => clipboardTextFor(actor()), write: (text) => copyFromPage(actor(), text) });
    // Delivery 3: the viewer's picture and its holder's input (browser-viewer.ts), on the page's road `shell.picture`.
    if (this.browserObservation)
      listenPictures(ipcMain, (this.browserViewers = viewersFor(this.browserObservation, core.url, core.token, { host: this, writes: this.unsaved.writes }, { say: (message) => this.say(message), contextOf: (id) => this.surfaces.get(id)?.context })), (sender) => {
        const page = this.pageOf(sender as unknown as WebContents);
        return page && { id: page.id, mainFrame: page.contents.mainFrame };
      });
    // Delivery 4: both this Mac's helper and a paired Computer's helper observe delegations for the shell.
    this.delegationObservation = new DelegationObservation(delegationDoorOf(core.url, core.token), (message) => this.say(message));
    this.say({ type: "ready", url: core.url, token: core.token });
    // From here the shell hears each change of what the helper holds (it holds `false` until then).
    this.quiescence?.start();
  }

  /**
   * The browser's pages into the core's workspace, so a page an agent or a page opens
   * becomes a tab: once, here, where the browser lives (in the window it was the panel's
   * page that did it). Only when the pages changed.
   */
  private syncBrowser(state: BrowserState) {
    // No chat of this Mac in front: a paired Computer's chat is (the shell says none for it,
    // guscio-centrale.md §19.1). Delivery 3: the pages go all the same, scoped to the launcher ("new"),
    // as when another chat is in front: a page an agent opens meanwhile is its chat's at once, for a
    // window elsewhere too (the whole list each time: the core takes a page left out as closed).
    const scope = this.front || "new";
    const pages = state.tabs.map((page) => ({
      id: page.id,
      conversationId: page.conversationId,
      url: page.url.slice(0, 8192),
      title: page.title.slice(0, 200),
      ...(page.openerId ? { openerId: page.openerId } : {}),
      ...(page.controlled ? { controlled: true } : {}),
      ...(page.quiet ? { quiet: true } : {}),
    }));
    // A window on another Computer: the pages that Computer's workspace names live in ITS browser,
    // and its own helper publishes them. This helper is a spectator of those tabs: publishing its
    // own list took away every tab whose page it does not hold and made tabs for its own, the other
    // helper put its own back, and two tabs of one id were left in the document (docs/connect.md,
    // «Le schede del browser di un Computer»). Nothing is asked of that core, ever.
    if (remoteComputer()) return;
    const key = JSON.stringify([scope, pages]);
    if (key === this.synced || !this.url) return;
    this.synced = key;
    const op = { type: "browser.sync", scope, first: !this.syncedOnce, pages };
    this.syncs += 1;
    void helperWork.track("browser sync", fetch(`${this.url}/rpc`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
      body: JSON.stringify({ method: "workspace.apply", ops: [op], clientId: "helper", seq: Date.now() * 1000 + this.syncs }),
    })
      .then(async (response) => {
        const answer = (await response.json().catch(() => ({}))) as { error?: string };
        if (!response.ok || answer.error) throw new Error(answer.error ?? `HTTP ${response.status}`);
        this.syncedOnce = true;
      })
      .catch((error) => {
        // Not taken (the core restarting, a batch refused): the same pages go again shortly.
        console.error("Shell: browser.sync", error);
        if (this.synced !== key) return;
        this.synced = undefined;
        clearTimeout(this.resync);
        this.resync = setTimeout(() => {
          this.resync = undefined;
          if (this.browser) this.syncBrowser(this.browser.state());
        }, 1000);
      }));
  }

  private say(message: HelperToShell) {
    const checked = helperToShellSchema.safeParse(message);
    if (!checked.success) return console.error("Shell: refused to say", message.type, checked.error.message);
    this.line(message);
  }
  /**
   * The one writer to the shell. Once the shell's side has ended (it quit and closed the socket, so
   * Node ends this side too) or this side was ended, a line is dropped: never written after the end.
   */
  private line(message: unknown) {
    const socket = this.socket;
    if (socket && !socket.destroyed && !socket.writableEnded) socket.write(JSON.stringify(message) + "\n");
  }
  /** A request of one of the surfaces' own pages, its sender checked. */
  private pageRequest(surface: Surface, raw: unknown) {
    const request = shellRequestSchema.parse(raw);
    // The overlay's page removed a viewer's frame: this helper's to hear, as an island's window destroyed.
    if (request.action === "surface.closed") return this.viewerRemoved(surface, request.surface);
    this.ask(surface.id, request);
    // Delivery 3: a frame of the visit now aimable: the held field said again for it (browser-viewer.ts).
    if (request.action === "browser.presented" && request.presented) this.browserViewers?.sayField(surface.id);
  }
  private ask(from: string, request: ShellRequest) {
    this.say({ type: "shell.request", from, request });
  }

  nativeDraftRequest?: (frame: unknown) => Promise<void>;

  private receive(line: string) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      return console.error("Shell: not JSON", line.slice(0, 200));
    }
    // Idle retirement: decided now, after every line before it (helper-quiescence.ts); never counted as work itself.
    if ((value as { type?: unknown } | null)?.type === "helper.retire.cancel") {
      const cancel = shellToHelperSchema.safeParse(value);
      if (cancel.success && cancel.data.type === "helper.retire.cancel") {
        if (this.quiescence.cancel(cancel.data.seq)) this.resumeRetire?.();
      }
      return;
    }
    if ((value as { type?: unknown } | null)?.type === "helper.retire") {
      const retire = shellToHelperSchema.safeParse(value);
      if (retire.success && retire.data.type === "helper.retire") void this.quiescence.retire(retire.data.seq, () => this.onRetire?.(), this.prepareRetire, this.resumeRetire);
      else console.error("Shell: unknown message", line.slice(0, 200));
      return;
    }
    // Every other line is work while it is taken, whatever it turns out to be: the shell cleared its
    // hint when it sent it (helper.rs `send_line`), and hears quiet again only after it.
    const end = helperWork.begin("shell message");
    try {
      this.take(value, line);
    } finally {
      end();
    }
  }

  private take(value: unknown, line: string) {
    if (process.env.CADREGA_NATIVE_COMPOSER === "1" && (value as { type?: unknown } | null)?.type === "composer.drafts") {
      if (this.nativeDraftRequest) void helperWork.track("native drafts", this.nativeDraftRequest(value));
      else {
        const {pin, requestId} = value as {pin?:unknown;requestId?:unknown};
        if (typeof pin === "string" && pin.length <= 43 && typeof requestId === "string" && requestId.length === 36)
          this.line({type:"composer.drafts.answer",pin,requestId,answer:{state:"unavailable",reason:"notHolder",refused:"notHolder"}});
      }
      return;
    }
    if (process.env.CADREGA_SHELL_CHECK === "1" && this.check(value)) return;
    const parsed = shellToHelperSchema.safeParse(value);
    if (!parsed.success) return console.error("Shell: unknown message", line.slice(0, 200), parsed.error.message);
    const m = parsed.data;
    if (m.type === "helper.retire") return;
    // The state the message was made for (helper.rs `wire` puts it on every surface's message).
    const raw = (value as { epoch?: unknown }).epoch;
    const epoch = typeof raw === "number" ? raw : undefined;
    // The chat the keyboard typed it for (the composer's page serves several), as the shell had it in front.
    const named = (value as { chat?: unknown }).chat;
    const chat = typeof named === "string" ? named : undefined;
    // The band generation it was made in (delivery 1: two bands of another Computer's composer page).
    const banded = (value as { bandGeneration?: unknown }).bandGeneration;
    const band = typeof banded === "number" && Number.isSafeInteger(banded) && banded > 0 ? banded : undefined;
    // CADREGA_CHECK_HANG=<surface>:<type>, for a check: from the first such message on, that page's
    // answers (its protocol, its isolated world) never come, as a page that draws no frame and
    // answers nothing (scripts/shell/superfici-check.mjs).
    const hang = process.env.CADREGA_SHELL_CHECK === "1" ? process.env.CADREGA_CHECK_HANG?.split(":") : undefined;
    if (hang && "id" in m && m.type === hang.slice(1).join(":") && m.id.startsWith(`${hang[0]}#`) && !this.dead.has(m.id)) {
      this.dead.add(m.id);
      console.error(`Shell: check: ${m.id}: from ${m.type} on, its answers never come`);
    }
    // Every message to a surface names the state it was made in: one that does not is refused.
    if (m.type.startsWith("surface.") && "id" in m && epoch === undefined) return this.warn(`Shell: ${m.id}: ${m.type} refused, it names no state (epoch)`);
    if (m.type === "surface.drag" && m.phase === "over") this.overs.set(m.id, m);
    // A page an agent showed closes at once, outside its own order (2026-11-17, the third review
    // of widget-vivi): behind a key its page has not taken yet, its close let eight new pages
    // open beside it. An island retires without waiting for its renderer.
    if (m.type === "surface.close" && visualIsland(m.id)) return void helperWork.track("shell message", this.closeIsland(m.id));
    // The Widget panel viewer's page, the same: given and taken back at once, outside the orders,
    // so a grant waiting behind the overlay's work can never outlive its close (the fifth review).
    if (m.type === "surface.open" && m.query.surface === "viewer") return this.openViewer(m.id, m.query);
    if (m.type === "surface.close" && viewerPage(m.id)) return this.closeViewer(m.id);
    let selection = this.fieldSelectionAtIngress(m);
    // On leaving, the shell's input method can finish its old composition just after the
    // focus clear. Its wire chat still names the draft to which that commit belongs.
    const slot = this.sideSlot;
    if (m.type === "surface.compose" && slot?.id === m.id) slot.composition = m.text ? selection ?? undefined : undefined;
    if (m.type === "surface.commit" && slot?.id === m.id) {
      if (slot.composition && slot.composition.chat === chat) selection = slot.composition;
      else if (slot.departed && selection?.chat !== chat && slot.departed.chat === chat) selection = slot.departed;
      slot.composition = undefined;
    }
    // null means this composer has no selection. Its queued input stays refused even if the
    // same chat is chosen again before dispatch. Other surfaces keep their own input guards.
    const input = typedInput(m) && selection !== undefined
      ? selection?.capture(chat, m.type === "surface.commit", () => "id" in m && this.sideSlot?.id === m.id) ?? { permits: () => false, notify: () => true, beforeFocus: false }
      : undefined;
    // Work from the moment it runs to its end (helper-quiescence.ts); waiting in a surface's order, `queued`.
    const run = () => helperWork.track("shell message", this.handle(m, epoch, chat, selection ?? undefined, input, band)).then(
      () => {},
      (error) => console.error("Shell:", m.type, "failed", error),
    );
    // The window's own messages and the browser's commands wait for no surface.
    if (!("id" in m)) return void run();
    if (process.env.CADREGA_ISLAND_LOG && !this.queue.busy(m.id)) this.busySince.set(m.id, performance.now());
    // A Browser or Launcher home the shell replaces by a site: closed at once, outside its order, if
    // it really is such a home and holds nothing; otherwise this is an ordinary close.
    if (m.type === "surface.close" && m.replaceHome && this.replaceHome(m.id)) return;
    // A close is answered within the bound from now, its wait in the page's order included.
    if (m.type === "surface.close") this.closeTickets.set(m, this.closeBound(m.id));
    (this.queued ??= new Set()).add(m.id);
    this.queue.push(m.id, m.type, run);
  }

  private fieldSelectionAtIngress(m: ShellToHelper): ComposerSelection | null | undefined {
    if (!("id" in m)) return;
    if (!/^composer:side#\d+$/.test(m.id)) return;
    let slot = this.sideSlot;
    if (!slot || m.type === "surface.open") {
      slot?.selection?.endDocument();
      slot?.departed?.endDocument();
      const surface = this.surfaces.get(m.id);
      slot = { id: m.id, enabled: true, front: surface && askedFront(surface) };
      this.sideSlot = slot;
    }
    if (slot.id !== m.id) return null;
    const focus = m.type === "surface.context" ? m.context.focusComposer : undefined;
    const front = m.type === "surface.context" ? (m.context.composer as { front?: string } | undefined)?.front : undefined;
    if (typeof front === "string") slot.front = front;
    if (focus === null || m.type === "surface.close") slot.enabled = false;
    if (m.type === "surface.focus") slot.enabled = m.focused;
    if (typeof focus === "string") {
      slot.front = focus;
      slot.enabled = true;
    }
    const chat = slot.front;
    const previous = slot.selection;
    if (previous && (!slot.enabled || previous.chat !== chat || (typeof focus === "string" && !previous.autofocus))) {
      previous.cancel();
      slot.departed = previous;
      slot.selection = undefined;
      const surface = this.surfaces.get(m.id);
      if (surface && surface.fieldHandoff === previous) {
        surface.fieldHandoff = undefined;
        this.forgetFront(surface);
      }
    }
    if (!slot.selection && slot.enabled && chat) slot.selection = new ComposerSelection(chat, typeof focus === "string", this.surfaces.get(m.id)?.documentVersion ?? 0);
    return slot.selection ?? null;
  }

  /** A line of the surfaces for the log, at most 200 a run: nothing rotates avvio.log. */
  private warn(line: string) {
    const said = this.warned ?? 0;
    if (said < 200) console.warn(line);
    else if (said === 200) console.warn("Shell: the surfaces have said 200 lines in this run; the next ones are left out");
    this.warned = said + 1;
  }

  private async handle(m: ShellToHelper, epoch?: number, chat?: string, handoff?: ComposerSelection, input?: ReturnType<ComposerSelection["capture"]>, band?: number) {
    const permits = input?.permits;
    switch (m.type) {
      // Taken where it arrives (`receive`), never in any order.
      case "helper.retire.cancel":
      case "helper.retire": return;
      case "quit.question": return this.unsaved.awaitQuestion(m.attemptId);
      case "quit.commit":
        return this.say(this.unsaved.committed(m.attemptId));
      case "quit":
        for (const surface of this.surfaces.values()) if (surface.kind === "page" && this.unsaved.hasDocument(surface.contents)) this.thaw(surface);
        return this.unsaved.preflight(m, answer => this.say(answer), receipt => this.say(receipt));
      case "core.ready":
        // Its address and tokens are never logged whole from now on (redact.ts).
        knowCore(m.url, m.token, m.link.token);
        this.unsaved.connectCore(m); // A replayed quit can follow on this socket before start().
        return this.located(m);
      case "shell.front":
        this.front = m.conversationId;
        return this.browser && this.syncBrowser(this.browser.state());
      case "shell.window":
        return this.follows(m);
      case "shell.sight":
        return this.sight(m.shown);
      case "app.foreground":
        return endBackground();
      // The native deck (apps/shell/src/pip): on, the deck's cards are said on this socket too.
      case "pip.native":
        this.pipNative = m.on;
        this.pipSent.clear();
        return this.deck?.setNative(m.on ? this.nativeDeck() : undefined);
      case "pip.showing":
        return this.deck?.nativeShowing({ front: m.front, ids: m.ids });
      case "pip.dock":
        return this.deck?.setDock(m.dock, m.show);
      case "pip.size":
        return this.deck?.setSize(m.size);
      case "pip.context":
        return this.deck?.setContext({
          conversationId: m.conversationId,
          area: m.area,
          obstacles: m.obstacles,
          presented: m.presented,
          presentedPage: m.presentedPage ?? null,
          chats: m.chats ?? [],
        });
      case "shell.accessibility":
        // Pages hang from it the next time their token is read (`poll`).
        return this.remote?.presenter(m.pid, Buffer.from(m.window, "base64"));
      case "surface.open":
        return this.openPage(m, epoch);
      case "surface.browser":
        return this.openBrowser(m, epoch);
      case "browser.action":
        if (!this.browser) throw new Error("The browser is not ready");
        return this.browser.act(m.tabId, m.action);
      case "browser.suggest": {
        // Answered with its `seq`: the row shows only the answer to its latest text.
        if (!this.browser) return;
        const found = await this.browser.suggestFor(m.tabId, m.text, m.held);
        return this.say({ type: "surface.suggestions", id: m.id, seq: m.seq, completion: found.completion, rows: found.rows });
      }
      case "browser.forget":
        return this.browser?.forgetFor(m.tabId, { url: m.url, query: m.query });
      case "browser.clearHistory":
        return this.browser?.clearHistoryFor(m.tabId);
      case "browser.theme":
        return this.browser?.setTheme(m.theme);
      case "openers":
        return this.say({ type: "openers", openers: (await this.apps?.list()) ?? [] });
      case "open.with":
        return this.apps?.open(m.id, m.path);
      case "computers.hidden":
        // Pins only (the schema); which are this Mac's pairings is Settings › Computer's to read (computers.ts).
        this.hidden = m.hidden;
        for (const listener of this.hiddenHeard) listener();
        return;
      case "window.computers":
        if (this.paired === m.paired) return;
        this.paired = m.paired;
        for (const listener of this.pairedHeard) listener();
        return;
      // Delivery 3: the other Computer's browser, observed and controlled from this window (browser-observe.ts).
      case "browser.observe":
        return this.browserObservation?.observe(m.owner, m.watch);
      case "browser.control":
        return void this.browserObservation?.control(m);
      // Delivery 4: observe delegations for an asking chat (delegation-observe.ts).
      case "delegation.observe":
        this.delegationOwner = m.owner;
        return this.delegationObservation?.observe(m.owner, m.watch);
    }
    const surface = this.surfaces.get(m.id);
    const gestureChat = chat ?? (surface && !surface.tabId && isComposer(surface) ? askedFront(surface) : undefined);
    const gestureBand = band ?? (surface && !surface.tabId && isComposer(surface) ? askedBand(surface) : undefined);
    const dropBand = () => replyBand(gestureChat, gestureBand);
    if (surface && input?.beforeFocus && handoff && !handoff.focused && !handoff.cancelled && !handoff.expired) {
      surface.fieldHandoff = handoff;
      void this.confirmFront(surface);
      await handoff.wait();
    }
    if (input?.beforeFocus && m.type === "surface.commit" && surface && handoff?.cancelled
      && !handoff.focused && !handoff.expired && !handoff.documentEnded && handoff.documentVersion === (surface.documentVersion ?? 0) && this.sideSlot?.id === surface.id && !surface.contents.isDestroyed()) {
      surface.waitingDraft = handoff;
      void this.confirmDraft(surface, handoff);
      await handoff.waitForDraft();
      if (surface.waitingDraft === handoff) surface.waitingDraft = undefined;
    }
    if (input && (!input.permits() || !surface || surface.contents.isDestroyed())) {
      const event = "event" in m ? m.event as { type?: string; keyCode?: string } : undefined;
      const gesture = refusedGesture(m, true);
      if (gesture && input.notify()) this.say({ type: "surface.dropped", id: m.id, gesture, ...dropBand() });
      if (surface && event && isReturn(event) && (event.type === "rawKeyDown" || event.type === "keyDown")) surface.returnHeld = true;
      if (handoff && surface?.fieldHandoff === handoff && handoff.expired && !handoff.cancelled && !surface.confirming) void this.confirmFront(surface);
      return;
    }
    const closing = m.type === "surface.close" ? this.closeTickets.get(m) : undefined;
    // Answered at the bound while it waited in the page's order: nothing more to do, but a page that
    // opened only after a `closed` answer (its opening hung before it) is ended in silence.
    if (closing?.done) {
      if (closing.done === "closed" && surface && this.surfaces.get(m.id) === surface) this.drop(surface);
      return;
    }
    // Every close is answered (the shell holds the generation as taken until it hears, S6): a page
    // already gone, or whose document has gone, is closed now, its entry let go.
    if (m.type === "surface.close" && (!surface || surface.contents.isDestroyed())) {
      if (surface) this.drop(surface);
      return this.answerClose(closing, m.id, false);
    }
    if (!surface || surface.contents.isDestroyed()) return;
    const { contents } = surface;
    const draftCommit = !!input && m.type === "surface.commit";
    const turn = (surface.turn = (surface.turn ?? 0) + 1);
    // The person's input reaches the page only in the state it was made for: made before a
    // context the page has had since, it would land on what shows now (an Escape meant for the
    // Usage panel closing the image viewer, text for one chat in the next). Dropped, and said to
    // the person: a press, a command key, and typed text too (a key is never lost in silence).
    if (!draftCommit && epoch !== undefined && surface.epoch !== undefined && epoch !== surface.epoch && (INPUT.has(m.type) || m.type === "surface.focus")) {
      const gesture = refusedGesture(m, !!permits);
      this.warn(`Shell: ${surface.id}: ${m.type} not delivered, made in state ${epoch}, the page is in ${surface.epoch}`);
      if (gesture) this.say({ type: "surface.dropped", id: surface.id, gesture, ...dropBand() });
      return;
    }
    // Two bands of another Computer's composer page (delivery 1): input made for a band generation
    // the page has been told to leave (the band with the keys, the pair shown, a disappearance or
    // the document's new life changed; A → B → A included) is dropped and said, never given to
    // whichever band has the keys now. Input naming no band goes by the rules below, as before.
    if (!draftCommit && band !== undefined && !surface.tabId && isComposer(surface) && (INPUT.has(m.type) || m.type === "surface.focus")) {
      const now = askedBand(surface);
      if (now !== undefined && band !== now) {
        const gesture = refusedGesture(m, !!permits);
        this.warn(`Shell: ${surface.id}: ${m.type} for chat ${chat ?? "(none named)"} not delivered, made for band ${band}, the page is told ${now}`);
        if (gesture) this.say({ type: "surface.dropped", id: surface.id, gesture, ...dropBand() });
        return;
      }
    }
    // The keyboard's input for one chat of the composer's page reaches it only while the page has
    // said that chat is the one it has in front, its keyboard there (`confirmFront`): not what the
    // helper asked of it, which a page that did not answer may not have done (a Return for B
    // landed in A's field). One named for another chat, one named for none, and every one while
    // the page has not said so, are dropped and said, never held and never typed elsewhere.
    if (!draftCommit && !surface.tabId && typedInput(m) && isComposer(surface) && (chat === undefined || chat !== surface.confirmed)) {
      const gesture = refusedGesture(m, !!permits);
      this.warn(`Shell: ${surface.id}: ${m.type} for chat ${chat ?? "(none named)"} not delivered, the page has said ${surface.confirmed ?? "no chat"} in front`);
      if (gesture) this.say({ type: "surface.dropped", id: surface.id, gesture, ...dropBand() });
      // Asked again, never waited for: once the page says it has that chat in front, its keys go.
      if (chat !== undefined && chat === askedFront(surface) && !surface.confirming) void this.confirmFront(surface);
      return;
    }
    // Delivery 3: the holder's input for the viewer of another Computer's tab, on the picture's road before the page (browser-viewer.ts).
    if ("browserTarget" in m && m.browserTarget && this.browserViewers?.input(surface.id, m, surface.context)) return;
    // ...and the caret it asks of a viewer: that Computer's held field's, never the viewer page's DOM.
    if (m.type === "surface.caret" && this.browserViewers?.caret(surface.id, m)) return;
    if (m.type === "surface.focus" && m.focused) this.browserViewers?.sayField(surface.id);
    switch (m.type) {
      case "surface.size":
        surface.size = { width: m.width, height: m.height };
        if (m.revision !== undefined) surface.revision = m.revision;
        surface.asks = (surface.asks ?? 0) + 1;
        if (surface.tabId) {
          this.browser?.sizeTab(surface.tabId, surface.size);
          this.probe(surface);
          return this.pointer?.refresh();
        }
        return this.place(surface);
      case "surface.repaint":
        return this.repaint(surface, m);
      case "surface.close":
        return this.close(surface, closing);
      case "surface.frame":
        surface.offset = { x: whole(m.x - (this.origin?.x ?? 0)), y: whole(m.y - (this.origin?.y ?? 0)) };
        return this.move(surface);
      case "surface.input": {
        // An app page's pointer through the protocol: it finds the frame under the point, a
        // sandboxed page's own process too (a widget an agent showed), where sendInputEvent
        // gives everything to the main frame's widget and a click inside such a frame is lost.
        const mouse = surface.kind === "page" && MOUSE[m.event.type as string];
        if (mouse) {
          const e = m.event as { x?: number; y?: number; clickCount?: number; modifiers?: string[] };
          const held = m.event.type !== "mouseUp" && (m.event.type === "mouseDown" || !!e.modifiers?.includes("leftButtonDown"));
          // CSS pixels of the page, as the shell measures them. Sent, not waited for: the
          // protocol answers a move once the page has dispatched it, which Chromium does on the
          // page's next frame, and a page at rest without the keyboard draws none (measured on
          // 44.4.3: no answer while it rests, an answer the moment it is shown; a press answers at
          // once). Waited for on the page's queue, one move over a page resting behind its still
          // (its chat coming in, the hand on the trackpad over the panel) held everything after it,
          // its waking first: the page never woke, its still stayed up, stretched to each size the
          // panel took, and every press queued behind the move (the owner, 2026-11-14: «diventa
          // un'immagine e poi si stretcha … non riesco a cliccare»; scripts/shell/pannello-agenti.mjs
          // `stuck-switch`). A session's commands reach the page in the order sent, waited for or
          // not, and a press dispatches the moves held before it first.
          void this.devtools(surface, "Input.dispatchMouseEvent", {
            type: mouse,
            x: e.x ?? 0,
            y: e.y ?? 0,
            button: m.event.type === "mouseMove" && !held ? "none" : "left",
            buttons: held ? 1 : 0,
            clickCount: e.clickCount ?? 0,
          }).catch(() => {});
          return;
        }
        // Backspace and Delete in the composer's page (⌥: by word): a call naming its chat, checked
        // where it acts, as text is (shell-input.ts `field.delete`). Their release changes nothing.
        if (!surface.tabId && isComposer(surface) && (m.event.type === "rawKeyDown" || m.event.type === "keyDown" || m.event.type === "keyUp")) {
          const code = String((m.event as { keyCode?: unknown }).keyCode ?? "");
          if (code === "Backspace" || code === "Delete") {
            if (m.event.type === "keyUp") return;
            const given = (m.event as { modifiers?: unknown }).modifiers;
            const mods: string[] = Array.isArray(given) ? given.map(String) : [];
            const alt = mods.includes("alt");
            const call = { chat: chat ?? "", ...(band !== undefined ? { band } : {}), key: code, direction: code === "Backspace" ? "backward" : "forward", granularity: alt ? "word" : null, alt, shift: mods.includes("shift"), ctrl: mods.includes("control") };
            return void (await this.named(surface, `delete ${code}${alt ? " word" : ""}`, chat, "delete", call, permits));
          }
        }
        // Return in the composer's page stays the real key, and the page guards it
        // (return-guard.ts): before its press the page is told to expect one Return for the chat
        // it was typed for, with a tag, and the key goes only once the page has said it expects
        // it, its press, character and release carrying the tag as their side. No confirmation
        // the helper remembers stands for the page's own check (a Return for B reached A's field
        // after the page changed under it). With the press not sent, its character and its
        // release go nowhere either.
        const send = (side: (typeof SIDES)[number]) => {
          const event = { ...m.event } as Record<string, unknown>;
          if (side) event.modifiers = [...(Array.isArray(event.modifiers) ? event.modifiers : []), side];
          // The app's page measures in CSS pixels, its window in points.
          const scale = this.scale(surface);
          for (const key of ["x", "y"]) if (typeof event[key] === "number") event[key] = (event[key] as number) * scale;
          contents.sendInputEvent(event as unknown as Parameters<WebContents["sendInputEvent"]>[0]);
        };
        if (!surface.tabId && isComposer(surface) && isReturn(m.event as { type?: unknown; keyCode?: unknown })) {
          if (m.event.type === "rawKeyDown" || m.event.type === "keyDown") {
            if (!permits) {
              const tag = await this.expectReturn(surface, chat, turn, undefined, undefined, band);
              surface.returnHeld = tag === null;
              if (tag === null) return;
              surface.returnTag = tag;
              return send(SIDES[tag]);
            }
            surface.returnHeld = true;
            await this.expectReturn(surface, chat, turn, permits, (tag) => {
              surface.returnHeld = false;
              surface.returnTag = tag;
              send(SIDES[tag]);
            }, band);
            return;
          }
          if (surface.returnHeld) {
            if (m.event.type === "keyUp") surface.returnHeld = false;
            return;
          }
          return send(SIDES[surface.returnTag ?? 0]);
        }
        return send(null);
      }
      case "surface.scroll": {
        const scale = this.scale(surface);
        if (this.remote) return this.remote.scroll(surface.handle, m.phase, m.momentum, m.dx, m.dy, m.x * scale, m.y * scale);
        // Without the native module a scroll is a wheel event: no phases, no momentum.
        return contents.sendInputEvent({ type: "mouseWheel", x: m.x * scale, y: m.y * scale, deltaX: m.dx, deltaY: m.dy, hasPreciseScrollingDeltas: true, canScroll: true });
      }
      case "surface.pinch": {
        // A pinch over an app page: AppKit's magnify again, to Chromium's view of the page, which
        // makes it what a pinch is in Chrome (the page's wheel with ctrlKey, deltaY −100·ln(1 + m),
        // marked a zoom's: unprevented it scrolls nothing, and the visual zoom stays off). Not a
        // wheel sent here: on macOS Chromium scrolls by an unprevented wheel with Control.
        // Never a browser tab's page, and nothing without the native module.
        if (surface.kind !== "page" || surface.tabId || !this.remote?.magnify) return;
        const scale = this.scale(surface);
        return this.remote.magnify(surface.handle, m.phase, pinchMagnification(m.magnification, scale), m.x * scale, m.y * scale);
      }
      case "surface.key": {
        // Through the protocol rather than sendInputEvent: it carries the editing commands
        // Chromium runs when the page does not prevent the key, as Chrome's Edit menu does.
        // A key, not text (text comes as surface.commit), with what identifies it: ⌘V, ⌘X and ⌘Z
        // are typing, ⌘C a brief touch (browser-host `personTyped`, hold.ts `personInput`).
        if (surface.tabId) this.browser?.personTyped(surface.tabId, { key: m.key, code: m.code, modifiers: m.modifiers });
        if (process.env.CADREGA_CHECK_TYPED === "1") console.error(`Shell: check: ${surface.id} surface.key ${m.key} ${m.modifiers} ${JSON.stringify(m.commands)} chat ${chat ?? "-"}`);
        // In the composer's page, a shortcut that changes its text goes as a call naming its chat,
        // checked where it acts (shell-input.ts): Undo, Redo and Select All as from the Edit menu;
        // the deleting ones (⌘⌫, ⌘⌦, ⌃H, ⌃D, ⌃K) as the page's own delete. Raw, delayed in
        // its road while a context took the other, a key named for A acted in B. What only moves the
        // caret or the selection stays the key: in another chat's field it changes no text.
        if (!surface.tabId && isComposer(surface)) {
          const edit = m.commands.length === 1 ? EDITS[m.commands[0]] : undefined;
          if (edit) return void (await this.named(surface, edit, chat, "edit", { chat: chat ?? "", ...(band !== undefined ? { band } : {}), action: edit }, permits));
          const del = m.commands.length === 1 ? DELETES[m.commands[0]] : undefined;
          if (del) return void (await this.named(surface, `delete ${m.commands[0]}`, chat, "delete", { chat: chat ?? "", key: m.key, ...del, meta: !!(m.modifiers & 4), ctrl: !!(m.modifiers & 2), alt: !!(m.modifiers & 1), shift: !!(m.modifiers & 8) }, permits));
        }
        // ⌘Return and ⌃Return in the composer's page: real keys, expected by the page first, as
        // Return, their tag as their `location`.
        const send = (location?: number) => {
          const key = { key: m.key, code: m.code, windowsVirtualKeyCode: m.keyCode, nativeVirtualKeyCode: m.keyCode, modifiers: m.modifiers, ...(location !== undefined ? { location } : {}) };
          // A session dispatches these in order, even when the page answers late.
          void this.devtools(surface, "Input.dispatchKeyEvent", { type: "rawKeyDown", ...key, commands: m.commands }).catch(() => {});
          void this.devtools(surface, "Input.dispatchKeyEvent", { type: "keyUp", ...key }).catch(() => {});
        };
        if (!surface.tabId && isComposer(surface) && /^(Enter|Return)$/i.test(m.key)) {
          if (permits) {
            await this.expectReturn(surface, chat, turn, permits, send, band);
            return;
          }
          const tag = await this.expectReturn(surface, chat, turn, undefined, undefined, band);
          if (tag !== null) send(tag);
          return;
        }
        return send();
      }
      case "surface.focus": {
        // The page believes its window is the key one (caret, :focus, hasFocus())
        // while the shell's stays key. Not webContents.focus(): on macOS it focuses
        // the page's window, and that makes the helper the active app. Asked in order and not
        // waited for; what follows an answer (the drags heard, the field watched, the protocol let
        // go) happens only if no later focus change came meanwhile: a blur answered late used to
        // let go of the field a newer focus had just watched.
        const ticket = (surface.focusTicket = (surface.focusTicket ?? 0) + 1);
        const current = () => surface.focusTicket === ticket && this.surfaces.get(surface.id) === surface && !contents.isDestroyed();
        surface.keyboardFocus = m.focused;
        // A composition refused in the field before ends with it.
        surface.refusing = false;
        // The composer's page given the keyboard before it said which chat it has in front: asked.
        if (m.focused && !surface.tabId && isComposer(surface) && askedFront(surface) !== undefined && surface.confirmed !== askedFront(surface) && !surface.confirming) void this.confirmFront(surface);
        if (m.focused) {
          void (async () => {
            await this.devtools(surface, "Emulation.setFocusEmulationEnabled", { enabled: true });
            // A press focuses the surface before it reaches the page: any drag it starts
            // is the shell's to carry (surface.dragStart).
            if (!current()) return;
            await this.intercept(surface, current);
            if (current()) void this.watch(surface);
          })().catch((error) => console.error("Shell: surface.focus failed", error));
        } else if (surface.devtools) {
          surface.watching = null;
          if (!surface.tabId && isComposer(surface) && surface.context?.composerPreview === true) {
            // The shell owns the keys. Keep focus emulation for the transparent
            // window while it draws the miniature, without its input listeners.
            this.letGo(surface, true);
            return;
          }
          void this.devtools(surface, "Emulation.setFocusEmulationEnabled", { enabled: false })
            .catch(() => {})
            .then(() => current() && this.letGo(surface));
        }
        return;
      }
      case "surface.compose":
      case "surface.commit": {
        // Marked text, as an input method holds it before committing it (a dead key's accent,
        // kana on their way to kanji), or text committed: in place of the composition or the
        // selection, which the page replaces by itself; or of a range, below.
        if (surface.tabId) this.browser?.personTyped(surface.tabId);
        // A composition over a range (a reconversion of words the input method picks itself, or
        // one that replaces earlier text while composing) is refused, nothing applied, and so is
        // the rest of that composition up to its commit or its cancel: the marked text Chromium
        // sets afterwards follows the focus and the selection of that moment, which the page may
        // have moved meanwhile, and cannot be bound to the field and the range in one step. The
        // text stays as it is. Composing at the caret (a dead key's accent, kana typed in place)
        // goes on as before.
        const ack = () => m.seq !== undefined && (surface.seq = Math.max(surface.seq, m.seq));
        if (m.type === "surface.compose" && m.replace) {
          surface.refusing = true;
          if (input) this.say({ type: "surface.dropped", id: surface.id, gesture: "replace", ...dropBand() });
        }
        // Rejecting a provisional range does not discard the child's eventual committed
        // text. A commit carrying its own replacement still takes the checked range path.
        if (draftCommit) surface.refusing = false;
        if (surface.refusing) {
          this.warn(`Shell: ${surface.id}: ${m.type} refused: part of a composition over a range, which cannot be bound to its field in one step`);
          if (m.type === "surface.commit" || !m.text) surface.refusing = false;
          ack();
          return;
        }
        if (m.replace) {
          // A range to replace is one step in the page: its field and its text checked, the range
          // selected and replaced in the same call, and nothing if they no longer hold or the page
          // runs it after `ANSWER_WITHIN_MS` (it checks that time itself, so a call it runs late
          // changes nothing). Never an insertion at the caret in its stead.
          // In the composer's page also its chat, checked in the same call: in front, its field focused.
          const call = { element: m.field ?? 0, start: m.replace[0], end: m.replace[1], was: m.was ?? null, text: m.text, until: Date.now() + ANSWER_WITHIN_MS, ...(chat !== undefined && !surface.tabId && isComposer(surface) ? { chat, ...(band !== undefined ? { band } : {}) } : {}) };
          const answer = this.isolated<boolean>(surface, `window.__cadrega.field.replace(${JSON.stringify(call)})`, permits, false);
          const done = await within(answer, ANSWER_WITHIN_MS);
          // For a check (scripts/shell/superfici-check.mjs `typing`): what the correction named, and the page's answer.
          if (process.env.CADREGA_SHELL_CHECK === "1") console.error(`Shell: check: ${surface.id} replace ${JSON.stringify({ range: m.replace, field: m.field ?? null, was: m.was ?? null })} -> ${done ? done.value : "no answer yet"}`);
          // Acknowledged whatever happened: the shell takes the page's word on the field again.
          ack();
          const range = `[${m.replace[0]}, ${m.replace[1]}]`;
          if (done?.value) return;
          if (done) {
            // Refused for certain (its field or its text changed): nothing was applied.
            this.warn(`Shell: ${surface.id}: ${m.type} over ${range} not applied: its field or its text changed`);
            if (permits || (surface.turn === turn && this.surfaces.get(surface.id) === surface)) this.say({ type: "surface.dropped", id: surface.id, gesture: "replace", ...dropBand() });
            return;
          }
          // No answer yet: not a refusal. The page may have applied it, its answer still on the
          // way: nothing is said now, and the stream goes on. An answer that comes within the
          // turn's limit says which: applied, nothing ever; refused, the person is told then. None
          // at all: told to look at the text, never to do it again blindly.
          this.warn(`Shell: ${surface.id}: ${m.type} over ${range} not answered within ${ANSWER_WITHIN_MS} ms; its answer is awaited`);
          void within(answer, HOLD_MS - ANSWER_WITHIN_MS).then((late) => {
            if (late?.value || (!permits && (this.surfaces.get(surface.id) !== surface || contents.isDestroyed()))) return;
            this.warn(`Shell: ${surface.id}: ${m.type} over ${range} ${late ? "not applied: its field or its text changed, or it ran late" : `never answered within ${HOLD_MS} ms`}`);
            this.say({ type: "surface.dropped", id: surface.id, gesture: late ? "replace" : "unanswered", ...dropBand() });
          });
          return;
        }
        // Text typed into the composer's page, no composition under way: a call naming its chat,
        // which the page applies as its own edit only if that chat is the one it has in front and
        // the focus is not in another chat's composer, checked in the task that writes
        // (shell-input.ts `field.insert`); else refused, and dropped with the notice. Text went by
        // the protocol's input, a context by the page's own channel: after a stall of the page the
        // last letter typed for B landed in C. Its answer is waited for (at most ANSWER_WITHIN_MS),
        // so the keys after it (Backspace, the arrows, by the protocol's input) come after it.
        const composer = !surface.tabId && isComposer(surface);
        if (composer && m.type === "surface.commit" && (draftCommit || !surface.composing)) {
          const mark = handoff?.mark;
          if (draftCommit && surface.composing && surface.markOwner === handoff) {
            // End Chromium's provisional edit first. The committed characters themselves
            // always go by name, even if the field lost focus before its blur IPC arrived.
            await within(this.devtools(surface, "Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 }), ANSWER_WITHIN_MS);
            surface.composing = false;
            surface.markOwner = undefined;
          }
          if (handoff) handoff.mark = undefined;
          if (permits && !permits()) {
            this.say({ type: "surface.dropped", id: surface.id, gesture: "edit", ...dropBand() });
            return;
          }
          if (m.text) await this.named(surface, `text ${JSON.stringify(m.text)}`, chat, "insert", { chat: chat ?? "", ...(band !== undefined ? { band } : {}), text: m.text, ...(draftCommit ? { draft: true, mark } : {}) }, permits);
          ack();
          return;
        }
        // A composition (marked text) and the commit that ends it stay on the input method's road:
        // a page's own insertion does not end a composition (seen 2026-11-17: the marked text
        // stayed, and the next text replaced it).
        if (m.type === "surface.compose") {
          if (handoff && permits) {
            if (!m.text) handoff.mark = undefined;
            else if (handoff.mark) handoff.mark.text = m.text;
            else {
              const start = await within(this.isolated<{ start: number; end: number; before: string }>(surface,
                `window.__cadrega.field.markStart(${JSON.stringify(chat)})`), ANSWER_WITHIN_MS);
              if (!permits() || typeof start?.value?.start !== "number") {
                this.say({ type: "surface.dropped", id: surface.id, gesture: "edit", ...dropBand() });
                return;
              }
              handoff.mark = { ...start.value, text: m.text };
            }
          }
          surface.composing = !!m.text;
          surface.markOwner = m.text ? handoff : undefined;
          void this.devtools(surface, "Input.imeSetComposition", { text: m.text, selectionStart: m.start, selectionEnd: m.end }).catch(() => {});
        } else {
          surface.composing = false;
          void this.devtools(surface, "Input.insertText", { text: m.text }).catch(() => {});
        }
        if (process.env.CADREGA_CHECK_TYPED === "1") console.error(`Shell: check: ${surface.id} ${m.type} ${JSON.stringify(m.text)} seq ${m.seq} chat ${chat ?? "-"}`);
        // Given, in order: the shell takes the page's word again from here. Never backwards.
        ack();
        return;
      }
      case "surface.caret": {
        // The field's own caret, measured where it is; the page's box when there is no field. A
        // question: asked, not waited for; its answer said only if it is still the latest, for
        // the state the page is in. On a band-numbered composer, capture chat + bandGeneration at
        // the start of the read and verify again before replying; a caret with no recipient is not published.
        const composer = !surface.tabId && isComposer(surface);
        const startBand = composer ? (band ?? askedBand(surface)) : undefined;
        const startChat = composer ? (chat ?? askedFront(surface)) : undefined;
        if (composer && startBand !== undefined && !startChat) return;
        const ticket = (surface.caretTicket = (surface.caretTicket ?? 0) + 1);
        void (async () => {
          const read = await this.isolated<{ caret: [number, number, number, number] | null; chat?: string | null; bandGeneration?: number | null } | null>(
            surface,
            "window.__cadrega.field.caretStamped ? window.__cadrega.field.caretStamped() : { caret: window.__cadrega.field.now()?.caret ?? null }",
          );
          const rect = this.scaled(read?.caret ?? null, this.units(surface)) ?? (await this.caret(surface));
          const chars = m.composition ? await this.chars(surface, m.composition.length, m.composition.caret) : undefined;
          if (surface.caretTicket !== ticket || this.surfaces.get(surface.id) !== surface || (epoch !== undefined && surface.epoch !== undefined && epoch !== surface.epoch)) return;
          let stamp: { chat?: string; bandGeneration?: number } = {};
          if (composer) {
            const nowBand = askedBand(surface);
            const nowChat = askedFront(surface);
            if (startBand !== undefined || nowBand !== undefined) {
              if (!startChat || nowBand !== startBand || nowChat !== startChat) return;
              if (read && ("bandGeneration" in read || "chat" in read)) {
                if (read.bandGeneration !== startBand || read.chat !== startChat) return;
              }
              stamp = replyBand(startChat, startBand);
              if (stamp.bandGeneration === undefined) return;
            }
          }
          this.say({ type: "surface.caret", id: surface.id, rect, ...stamp, ...(chars ? { chars } : {}) });
        })().catch(() => {});
        return;
      }
      case "surface.drag":
        return this.drag(surface, m);
      case "surface.dragEnd": {
        // A drop on the page that started the drag ended it with what the drop did;
        // anything else ends it here, as nothing done, or the page would wait for it.
        const data = surface.dragOut;
        surface.dragOut = undefined;
        this.unpicture(surface);
        if (!m.dropped) void this.devtools(surface, "Input.dispatchDragEvent", { type: "dragCancel", x: 0, y: 0, data: data ?? NO_DRAG }).catch(() => {});
        return;
      }
      case "surface.save":
        // Asked, not waited for: the page's next messages need nothing of it.
        void this.save(surface, m.url, m.path).then((ok) => this.say({ type: "surface.saved", id: surface.id, path: m.path, ok }));
        return;
      case "surface.capturePointer": {
        // The agent's pointer the shell hosts over this tab (surfaces.rs `pointer_id`): its page's
        // own pixels, as every page's are for a check's picture of the window.
        const taken = this.pointer?.capture(surface.id).catch(() => null) ?? Promise.resolve(null);
        const image = (await within(taken, CAPTURE_WITHIN_MS))?.value;
        const published = image ? await windowPicture(actor(), m.path, image.toPNG(), m.folder).catch(() => undefined) : undefined;
        return this.say({ type: "surface.captured", id: surface.id, path: m.path, ok: !!published, pointer: true, ...(published ? { identity: published } : {}) });
      }
      case "surface.capture": {
        // Waited for, a while: a picture is asked before the page rests (on the same queue), and
        // a hidden page draws none. Past `CAPTURE_WITHIN_MS` the rest go on; one that comes later
        // is still written.
        // Each capture names itself: one answered after a later one to the same path (the
        // surface's still, reused) writes nothing over it.
        const ticket = (this.captureTickets = (this.captureTickets ?? 0) + 1);
        (this.captures ??= new Map()).set(m.path, ticket);
        const taken = contents
          .capturePage(undefined, { stayHidden: true })
          .then(async (image) => {
            if (this.captures?.get(m.path) !== ticket) return undefined;
            const published = await windowPicture(actor(), m.path, image.toPNG(), m.folder);
            if (this.captures?.get(m.path) === ticket) this.captures.delete(m.path);
            return published;
          })
          .catch(() => undefined);
        // The picture's identity as published (`<device>:<inode>`): the shell removes it later only if it is still that file.
        const published = (await within(taken, CAPTURE_WITHIN_MS))?.value;
        return this.say({ type: "surface.captured", id: surface.id, path: m.path, ok: !!published, ...(published ? { identity: published } : {}) });
      }
      case "surface.edit":
        // Cut, paste, undo and redo change the page's text: typing; copy and select-all are brief
        // touches. The same classification as their shortcuts on the keyboard (hold.ts `personInput`).
        if (surface.tabId) this.browser?.personTyped(surface.tabId, { command: m.action });
        if (process.env.CADREGA_CHECK_TYPED === "1") console.error(`Shell: check: ${surface.id} surface.edit ${m.action} chat ${chat ?? "-"}`);
        // Undo, Redo and Select All in the composer's page: a call naming its chat, checked where
        // it acts, as text is. Cut, paste and copy keep the page's own commands: a page's script
        // has no clipboard (left to the remembered confirmation, the early filter above).
        if (!surface.tabId && isComposer(surface) && (m.action === "undo" || m.action === "redo" || m.action === "selectAll")) {
          return void (await this.named(surface, m.action, chat, "edit", { chat: chat ?? "", ...(band !== undefined ? { band } : {}), action: m.action }, permits));
        }
        return contents[m.action]();
      case "surface.zoom":
        if (surface.tabId) return this.browser?.zoom(surface.tabId, m.factor);
        // The app's zoom is its origin's, so every page of the app takes it.
        this.zoom = m.factor;
        contents.setZoomFactor(m.factor);
        for (const other of this.surfaces.values()) if (other.kind === "page") this.place(other);
        return;
      case "surface.sight":
        return this.sighted(surface, m.sight);
      case "surface.rest":
        // The shell before `surface.sight` (packages/contracts/src/shell.ts).
        return this.sighted(surface, m.rest ? "away" : "shown");
      case "surface.context": {
        // A context older than the one the page has is never applied after it (in order, none
        // comes so; the guard says it if one ever did).
        if (epoch !== undefined && surface.epoch !== undefined && epoch < surface.epoch) {
          this.warn(`Shell: ${surface.id}: a context of state ${epoch} not applied after state ${surface.epoch}`);
          return;
        }
        if (epoch !== undefined) surface.epoch = epoch;
        if (inWindowHelper() && "appearance" in m.context) {
          const look = m.context.appearance;
          const language = look && typeof look === "object" && "language" in look ? look.language : undefined;
          applyLanguagePreference(typeof language === "string" ? language : undefined);
        }
        surface.asks = (surface.asks ?? 0) + 1;
        // A layer on the overlay's page, clear until now: Chromium draws it in a frame of its
        // own at once, as it would after a resize (the Usage panel was laid out, took clicks,
        // and showed only once the window was resized).
        const appears = !!m.context.overlay && !surface.context?.overlay;
        // The chat in front of the composer's page changes (a switch), or the page has not said
        // yet it has the one asked: the keys that follow (sent through the protocol, another road
        // into the page) wait a bounded moment for the page to say it has it in front, its
        // keyboard there, asked through the same road as the context, once its listener is past
        // it. Until it says so, they are dropped (above).
        // The recipient the context names (`askedFront`: the band with the keys, delivery 1, or the
        // chat in front), and its band generation: a new recipient or a new band generation is asked
        // again; a context naming no recipient (`keyboard: null`) confirms none.
        const coming = m.context.composer as { front?: unknown; keyboard?: unknown; bandGeneration?: unknown } | undefined;
        const was = askedFront(surface),
          wasBand = askedBand(surface),
          next = coming && coming.keyboard !== undefined ? (typeof coming.keyboard === "string" ? coming.keyboard : null) : coming?.front,
          nextBand = typeof coming?.bandGeneration === "number" ? coming.bandGeneration : undefined;
        // A question still out for the same chat (a page that does not answer) is not asked again.
        const asks = typeof next === "string" && (next !== was || nextBand !== wasBand || (surface.confirmed !== next && !surface.confirming));
        if (asks || next === null) surface.confirmed = undefined;
        // What the shell says adds to what it said: a page that listens late hears it all. Its level
        // of sight is the helper's word alone (`sighted`): one the shell's context named would be dropped.
        surface.context = { ...surface.context, ...shellContext(m.context) };
        if (!surface.tabId && isComposer(surface) && typeof m.context.composerPreview === "boolean" && !surface.keyboardFocus) {
          // A draft created inside Panoramica can start without ever receiving focus.
          const enabled = m.context.composerPreview;
          const ticket = (surface.focusTicket = (surface.focusTicket ?? 0) + 1);
          void this.devtools(surface, "Emulation.setFocusEmulationEnabled", { enabled })
            .catch(() => {})
            .then(() => {
              if (surface.focusTicket !== ticket || this.surfaces.get(surface.id) !== surface || contents.isDestroyed()) return;
              if (enabled) contents.invalidate();
              else this.letGo(surface);
            });
        }
        const focus = surface.context.focusComposer;
        if (surface.fieldHandoff && ((m.context.focusComposer !== undefined && surface.fieldHandoff.chat !== focus) || surface.fieldHandoff.chat !== askedFront(surface))) {
          surface.fieldHandoff.cancel();
          surface.fieldHandoff = undefined;
        }
        // Once it has drawn the layer, a few frames on.
        if (appears) setTimeout(() => !contents.isDestroyed() && contents.invalidate(), 100);
        contents.send("shell.context", shellContext(m.context));
        if (handoff && handoff.chat === focus && focus === askedFront(surface)
          && surface.fieldHandoff !== handoff && !handoff.focused && !handoff.cancelled) {
          surface.confirmed = undefined;
          surface.fieldHandoff = handoff;
          void this.confirmFront(surface);
          // A cold renderer can mount after the context. Its focus event answers the same
          // question. The queue's following keys already name this generation, epoch and chat.
          await handoff.wait();
        } else if (asks) {
          const said = await within(this.confirmFront(surface), FRONT_WITHIN_MS);
          if (process.env.CADREGA_CHECK_TYPED === "1") console.error(`Shell: check: ${surface.id} front ${String(was)} → ${String(next)} ${said?.value ? "confirmed" : said ? "not confirmed" : "unanswered"}`);
        }
        // A tab can receive several contexts before its document is up. Starting
        // a two-frame probe now serializes the final probe behind a stale load.
        // readLayers probes the latest epoch as soon as the tab is ready.
        if (surface.kind === "page" && surface.id.startsWith("tab:") && !surface.ready) return;
        return this.probe(surface);
      }
    }
  }

  /** An id still held, opened again: the old surface goes first, its edits written. */
  private async replace(id: string) {
    const old = this.surfaces.get(id);
    if (!old) return;
    console.warn("Shell: surface opened again under a live id", id);
    if (old.kind === "page") await this.unsaved.writeBeforeReplacement(old.contents);
    this.drop(old);
  }

  /**
   * A page an agent showed, closed: its window destroyed now, what waited in its order let go
   * (it finds no surface), and the shell told once it is gone (`surface.closed`, its id as sent):
   * only then does the shell count its place free. Told even when there was no such page.
   */
  /**
   * The window's live widget pages as this helper holds them: the islands' windows, and the
   * Widget panel viewer's pages, each from the shell's opening to its confirmed end.
   */
  private livePages() {
    let pages = this.viewers.size;
    for (const id of this.surfaces.keys()) if (visualIsland(id)) pages++;
    return pages;
  }

  /** Whether one more live widget page may exist now: the one answer for an island and for the viewer. */
  private mayLive() {
    return this.livePages() < ISLAND_PAGES;
  }

  /**
   * The Widget panel viewer's page (2026-11-17, Astra's fifth review): held from now, if the
   * limit leaves room, else refused as an island is (`surface.gone`, "limit"); its overlay's
   * page then gets its place in its context (`viewer`), at once if it is there, else once its
   * opening ran. A grant that comes to it closed is refused: it never reaches the page.
   */
  private openViewer(id: string, query: Extract<SurfaceQuery, { surface: "viewer" }>) {
    if (this.viewers.has(id)) return;
    if (!this.mayLive()) {
      console.error(`helper islands ${ISLAND_PAGES}: ${id} refused, ${ISLAND_PAGES} pages an agent showed are open`);
      return this.say({ type: "surface.gone", id, reason: "limit" });
    }
    const viewer: Viewer = { host: query.overlay, layer: query.layer, given: false, closed: false };
    this.viewers.set(id, viewer);
    this.islandsSaid(id, "opened");
    const give = () => {
      if (this.viewers.get(id) !== viewer || viewer.closed) return;
      const host = this.surfaces.get(viewer.host);
      if (!host || host.contents.isDestroyed() || (!overlayPage(host.id) &&
          (viewer.layer !== 0 || host.kind !== "page" || !/^(?:chat:new|composer|tab:[^#]+)#\d+$/.test(host.id)))) {
        this.viewers.delete(id);
        this.islandsSaid(id, "gone");
        return this.say({ type: "surface.gone", id, reason: "its overlay is gone" });
      }
      viewer.given = true;
      this.tellViewer(host, true, { id, layer: viewer.layer });
    };
    if (this.surfaces.has(viewer.host)) give();
    else this.queue.push(viewer.host, "surface.context", async () => give());
  }

  /**
   * The shell closed a viewer's page: taken back from its page, its place held until the page
   * says its frame is removed (`viewerRemoved`) or the page is gone. One never given has no frame:
   * its end is now. Told even when there was no such page, as an island's close.
   */
  private closeViewer(id: string) {
    const viewer = this.viewers.get(id);
    if (!viewer) return this.say({ type: "surface.closed", surface: id });
    viewer.closed = true;
    viewer.asked = (viewer.asked ?? 0) + 1;
    // An overlay that never says its frame is removed (its renderer hung) does not hold the answer:
    // at the bound the viewer ends here, every request answered.
    viewer.bound ??= setTimeout(() => {
      if (this.viewers.get(id) !== viewer) return;
      console.error(`Shell: ${id}: close unanswered after ${SURFACE_POLICY.closeAnswer.ms} ms; its overlay never said its frame was removed, ended here`);
      this.viewerEnded(id);
    }, SURFACE_POLICY.closeAnswer.ms);
    const host = this.surfaces.get(viewer.host);
    if (!viewer.given || !host || host.contents.isDestroyed()) return this.viewerEnded(id);
    // On the page's list of places taken back (`tellViewer`) from now until its word.
    const inForce = (host.context as { viewer?: { id?: unknown } | null } | undefined)?.viewer?.id === id;
    this.tellViewer(host, true, inForce ? null : undefined);
  }

  /** The overlay's page's word: a viewer's frame it had is removed. Only from that page, only once taken back. */
  private viewerRemoved(from: Surface, id: string) {
    const viewer = this.viewers.get(id);
    if (!viewer || viewer.host !== from.id || !viewer.closed) return;
    this.viewerEnded(id);
  }

  /** A viewer's page ended: its place is free, the shell told as for an island (`surface.closed`). */
  private viewerEnded(id: string) {
    const viewer = this.viewers.get(id);
    if (!viewer) return;
    clearTimeout(viewer.bound);
    this.viewers.delete(id);
    const host = this.surfaces.get(viewer.host);
    // Off its page's list: kept for the page to read when it starts, not sent (nothing to do there).
    if (host && viewer.closed) this.tellViewer(host, false);
    this.islandsSaid(id, "gone");
    // One answer per close request (the shell may have asked twice while the page took it back).
    for (let n = Math.max(1, viewer.asked ?? 0); n > 0; n--) this.say({ type: "surface.closed", surface: id });
  }

  /**
   * The overlay's page gone, or a new document in it: every frame the old one had is gone with
   * it. Its viewers taken back end; one still given ends too if the page is gone (the shell asks
   * it again with the overlay), and stays with a new document, which reads its place again.
   */
  private viewersOf(host: Surface, gone: boolean) {
    for (const [id, viewer] of [...this.viewers])
      if (viewer.host === host.id && (viewer.closed || gone)) {
        if (viewer.closed) this.viewerEnded(id);
        else {
          this.viewers.delete(id);
          this.islandsSaid(id, "gone");
          this.say({ type: "surface.gone", id, reason: "its overlay is gone" });
        }
      }
  }

  /**
   * The overlay's page's word on the viewer, in its context (what a page reads as it starts too,
   * preload.ts `onContext`): the place in force (`viewer`, left as it was when undefined) and the
   * places taken back whose frames the page has not said removed yet (`revoked`), so that a page
   * that starts after a grant and its revocation went by (2026-11-17, Astra's sixth review: it
   * read only `viewer: null` and the place stayed taken for the whole document) still says them.
   * The list is this helper's, made from its viewers: an id enters it when the shell closes a
   * viewer's page that was told to the page, and leaves it when the page says its frame is removed
   * (`viewerRemoved`), when the page is destroyed (`drop`), or when a new document commits in it
   * (`did-navigate`: every frame of the documents before is gone with them, and the new one runs
   * no script before that commit; an id taken back after it stays until the new document, which
   * reads the list as it starts, says it). Sent when the place changes or the list grows; a list
   * that shrank is only kept for a page that starts.
   */
  private tellViewer(host: Surface, send: boolean, viewer?: { id: string; layer: number } | null) {
    const revoked = [...this.viewers].filter(([, v]) => v.host === host.id && v.closed).map(([id]) => id);
    const word = { ...(viewer !== undefined ? { viewer } : {}), revoked };
    host.context = { ...host.context, ...word };
    if (send && !host.contents.isDestroyed()) host.contents.send("shell.context", word);
  }

  private async closeIsland(id: string) {
    const surface = this.surfaces.get(id);
    // CADREGA_ISLAND_LOG=1: a page closed while its own order still had work (a command its page
    // had not taken), which before waited for it (scripts/shell/widget-vivi.mjs `pending`).
    const since = this.busySince.get(id);
    if (process.env.CADREGA_ISLAND_LOG && surface && since !== undefined) console.error(`helper islands: ${id} closed with work queued for ${Math.round(performance.now() - since)} ms`);
    this.busySince.delete(id);
    if (surface) {
      this.drop(surface);
    } else this.shut.add(id);
    // What waits in its order runs and finds no surface (surface-queue.ts lets go of it then).
    this.overs.delete(id);
    this.say({ type: "surface.closed", surface: id });
  }

  /** The app's own page, at `/?<query>#token`. */
  private async openPage(m: Extract<ShellToHelper, { type: "surface.open" }>, epoch?: number) {
    if (!this.url) throw new Error("The core is not ready");
    // In another Computer's helper, a tab or the Riepilogo's popover (by its query or its name) is
    // only a page of the registry (computer-media.ts `remotePageRefusal`: Media as before, the
    // Subagenti tab, the popover), of this helper's Computer, for a chat that Computer serves;
    // decided before any window, after what waited before it. Refused, the shell hears the page
    // gone, why. Only such an opening waits for that decision: every other goes on at once.
    if (remotePageAsked(inWindowHelper(), m.id, m.query)) {
      const refused = await remotePageRefusal(inWindowHelper(), this.remoteChecks, helperPin(), m.id, m.query);
      if (refused) {
        this.warn(`Shell: ${m.id}: not opened, ${refused}`);
        return this.say({ type: "surface.gone", id: m.id, reason: refused });
      }
    }
    await this.replace(m.id);
    if (visualIsland(m.id)) {
      // Closed before it opened: nothing to open.
      if (this.shut.delete(m.id)) return;
      if (!this.mayLive()) {
        console.error(`helper islands ${ISLAND_PAGES}: ${m.id} refused, ${ISLAND_PAGES} pages an agent showed are open`);
        return this.say({ type: "surface.gone", id: m.id, reason: "limit" });
      }
    }
    const params = new URLSearchParams(
      Object.entries(m.query as SurfaceQuery).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    );
    const sideComposer = /^composer:side#\d+$/.test(m.id);
    if (sideComposer) params.set("side", "1");
    const query = params.toString();
    const measureInput = isShielded() && process.env.CADREGA_CHECK_P3_MEASURE === "1" && params.get("surface") === "composer"
      ? composerInputReporter(m.id) : undefined;
    const kind = params.get("surface");
    if (kind === "tab") tabTime(m.id, "creating window");
    const window = createWindow({
      show: false,
      frame: false,
      ...this.origin,
      width: Math.max(1, Math.round(m.width * this.zoom)),
      height: Math.max(1, Math.round(m.height * this.zoom)),
      // The shell draws what is behind the page, as the window's blur does today.
      transparent: true,
      backgroundColor: "#00000000",
      ...UNSEEN,
      webPreferences: {
        preload: this.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: true,
        // Covered by the shell's window, it must still draw.
        backgroundThrottling: false,
        // What the window is for, for every document it loads (preload.ts): the page tidies its
        // address of its query, so a reload would not know it from there.
        additionalArguments: [`--cadrega-surface=${query}`, ...(measureInput ? ["--cadrega-check-p3-composer"] : [])],
      },
    });
    unseen(window);
    const contents = window.webContents;
    // The recovery scenes (scripts/connect/c3-recovery-scenes.mjs): each step the page's dispatcher
    // issues and each answer it reads, one line, its words checked (no content of the person's).
    if (measureInput) contents.ipc.on("check-shield.c3-step", (event, line) => {
      if (event.senderFrame !== contents.mainFrame || typeof line !== "string" || !/^[\w .:()/-]{1,160}$/.test(line)) return;
      try { process.stderr.write(`c3.step ${m.id} ${line}\n`); } catch { /* the check log closed */ }
    });
    if (measureInput) contents.ipc.on("check-shield.p3-input", (event, sample) => {
      if (event.senderFrame !== contents.mainFrame) return;
      const line = measureInput(sample);
      if (line) {
        // One write, newline included: this fd also carries the shell and the other helper.
        try { process.stderr.write("p3.measure " + JSON.stringify(line) + "\n"); } catch { /* the check log closed */ }
      }
    });
    const surface: Surface = {
      id: m.id,
      kind: "page",
      window,
      contents,
      handle: window.getNativeWindowHandle(),
      said: 0,
      size: { width: m.width, height: m.height },
      query,
      painted: false,
      ready: false,
      devtools: false,
      watching: null,
      seq: 0,
      epoch: epoch ?? 0,
      revision: 0,
      asks: 0,
      since: { at: performance.now(), how: "opened" },
    };
    this.surfaces.set(m.id, surface);
    this.islandsSaid(m.id, "opened");
    // The same guards as the app's window: nothing opens, it goes nowhere else,
    // and the pages it frames are only those the core prepared.
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    // Only this Mac's own entry points (entry-points.ts): a path of the same origin that reaches a
    // Computer is data, never this window's page, and a redirect is held to the same rule.
    contents.on("will-navigate", (event, url) => {
      if (!isEntryPoint(url, this.url)) event.preventDefault();
    });
    contents.on("will-redirect", (event, url) => {
      if (!isEntryPoint(url, this.url)) event.preventDefault();
    });
    confineAppFrames(contents);
    holdAppPages(contents);
    watchViewerZoom(contents);
    this.follow(surface);
    // On screen from its first frame of content: until then there is nothing to show.
    const show = () => {
      if (window.isDestroyed() || surface.painted) return;
      // Gone to rest before its first frame (opened ahead of a swipe that never came): it
      // shows when it wakes, which is told this was its moment (`restPage`).
      if (surface.resting) return void (surface.unshown = true);
      surface.painted = true;
      window.showInactive();
      this.poll();
      // The window can already have its CAContext. Do not lose up to one full
      // 100 ms poll interval on every tab. The normal poll covers a late context.
      if (kind === "tab") this.readLayers(surface);
    };
    if (kind === "tab" && process.env.CADREGA_SHELL_DEBUG) {
      tabTime(m.id, "window created");
      contents.once("dom-ready", () => tabTime(m.id, "dom-ready"));
      window.once("ready-to-show", () => tabTime(m.id, "ready-to-show"));
    }
    if (kind === "bot" || (kind === "tab" && ["bot", "bot-chat"].includes(params.get("tab") ?? ""))
        || (kind === "chat" && !/^new(:|$)/.test(params.get("conversation") ?? ""))) {
      surface.waitingForContent = true;
      const release = () => { surface.waitingForContent = false; };
      contents.once("dom-ready", () => {
        void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: FIRST_CONTENT }]).then(release, release);
      });
      // The renderer or its frame clock can stop. Leave recovery to the usual watch.
      setTimeout(release, 3000).unref();
    }
    window.once("ready-to-show", show);
    setTimeout(show, 5000).unref();
    // A new document, or one on its way, or the page's process gone: what its composer said of
    // its front holds no more. Its own word does the rest (`composerWord`).
    let loaded = false;
    contents.on("did-start-navigation", (details: unknown, _url?: unknown, inPlace?: unknown, mainFrame?: unknown) => {
      const d = details as { isMainFrame?: boolean; isSameDocument?: boolean } | undefined;
      if ((d?.isMainFrame ?? mainFrame) && !(d?.isSameDocument ?? inPlace) && (!sideComposer || loaded)) this.newDocument(surface);
    });
    // Ready: asked once (its composer may have mounted before this), then its word if not.
    contents.on("dom-ready", () => {
      loaded = true;
      if (!sideComposer) this.newDocument(surface);
      if (askedFront(surface) !== undefined) void this.confirmFront(surface);
    });
    contents.on("render-process-gone", () => this.newDocument(surface));
    contents.on("did-navigate", () => {
      if (!sideComposer) this.newDocument(surface);
      if (this.viewers.size) this.viewersOf(surface, false);
      this.place(surface);
    });
    // Its code and the address without query or fragment: the error's message repeats the URL, token and all.
    void loadPage(actor(), contents, `${this.url}/?${query}#${this.token}`, "app", this.url).catch((error) => console.error("Shell: surface did not load", m.id, loadFailure(error, this.url)));
  }

  /** A browser tab's page, in the window the browser host keeps for it. */
  private async openBrowser(m: Extract<ShellToHelper, { type: "surface.browser" }>, epoch?: number) {
    if (!this.browser) throw new Error("The browser is not ready");
    await this.replace(m.id);
    const size = { width: m.width, height: m.height };
    const { window, contents } = await this.browser.showTab(m.tabId, m.conversationId, m.url, size);
    const surface: Surface = {
      id: m.id,
      kind: "browser",
      window,
      contents,
      handle: window.getNativeWindowHandle(),
      said: 0,
      size,
      tabId: m.tabId,
      painted: false,
      ready: false,
      devtools: false,
      watching: null,
      seq: 0,
      epoch: epoch ?? 0,
      revision: 0,
      asks: 0,
      since: { at: performance.now(), how: "opened" },
    };
    this.surfaces.set(m.id, surface);
    this.follow(surface);
    this.chrome(this.browser.state().tabs);
    this.pointer?.refresh();
    // A tab may have drawn long ago: two frames after it is on screen again are enough.
    void Promise.race([
      contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: FRAMES }]).catch(() => true),
      new Promise((done) => setTimeout(done, 1000)),
    ]).then(() => {
      surface.painted = true;
      this.poll();
    });
    this.poll();
  }

  /**
   * A page out of sight rests as the web build's parked tabs do (the shell says which, and
   * when: surfaces.rs `rest`). A browser tab: the browser host hides its page, so it draws
   * nothing and its timers slow (one an agent drives stays on screen for its captures). An
   * app page (a chat, a tab, a Bot panel): its window is hidden and its page throttled, so
   * Chromium draws none of its frames and gives back their GPU memory, while its scripts go
   * on (a chat behind keeps its stream). Woken, it is shown again before the shell places
   * it, which shows its picture until it is ready again: drawn twice.
   */
  /**
   * The shell's level of sight for a page (`surface.sight`, packages/contracts/src/shell.ts), its one
   * word on where the page stands, applied once: `away` rests it (`rest`: hidden and throttled, no
   * frames), `shown` and `near` keep its window shown, ready to be hosted. An app page hears its level
   * in its context (`sight`), and one not `shown` stops what only serves the eye (an island hides its
   * live frame while `away`, IslandSurface.tsx). Never changed here by anything else; the window's
   * freeze (`sight` → `freeze`) lies over it and lifts back to it.
   */
  private sighted(surface: Surface, sight: SurfaceSight) {
    if (surface.sight === sight) return;
    surface.sight = sight;
    // The level applied, for the checks that compare it with the shell's (scripts/shell/vita-superfici.mjs).
    if (process.env.CADREGA_SHELL_CHECK === "1" && isShielded()) console.error(`Shell: check: ${surface.id} sight ${sight}`);
    this.rest(surface, sight === "away");
    if (surface.kind !== "page" || surface.contents.isDestroyed()) return;
    surface.context = { ...surface.context, sight };
    surface.contents.send("shell.context", { sight });
  }

  private rest(surface: Surface, rest: boolean) {
    if (!!surface.resting === rest) return;
    if (surface.kind === "page") return this.restPage(surface, rest);
    if (!surface.tabId || !this.browser) return;
    surface.resting = rest;
    const tabId = surface.tabId;
    if (process.env.CADREGA_SHELL_DEBUG) console.error(`Shell: ${surface.id} ${rest ? "rests" : "wakes"}`);
    if (!rest) {
      surface.since = { at: performance.now(), how: "woke" };
      this.browser.wakeTab(tabId, surface.size);
      surface.painted = surface.ready = false;
      void Promise.race([
        surface.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: FRAMES }]).catch(() => true),
        new Promise((done) => setTimeout(done, 3000)),
      ]).then(() => {
        if (surface.resting || this.surfaces.get(surface.id) !== surface) return;
        surface.painted = true;
        this.poll();
      });
      this.poll();
    } else if (![...this.surfaces.values()].some((other) => other.tabId === tabId && !other.resting)) this.browser.hideTab(tabId);
    this.pointer?.refresh();
  }
  private restPage(surface: Surface, rest: boolean) {
    const { window, contents } = surface;
    if (window.isDestroyed() || contents.isDestroyed()) return;
    surface.resting = rest;
    if (process.env.CADREGA_SHELL_DEBUG) console.error(`Shell: ${surface.id} ${rest ? "rests" : "wakes"}`);
    // Throttled too: with throttling off (an app page's, so it draws though covered) Chromium
    // takes a hidden window's page as visible and goes on drawing it (2026-11-08: the
    // fixture's canvases rested, hidden, at 14 % of a core). Throttled and hidden, its frames
    // stop; its stream's events still arrive, its timers slow to once a second. The window's
    // freeze lies over the level: a page frozen stays throttled whatever its level, till the thaw.
    contents.setBackgroundThrottling(rest || !!surface.frozen);
    if (rest) {
      // Its picture was taken before this (the shell asks for it first, on the same queue).
      window.hide();
      return;
    }
    surface.ready = false;
    surface.since = { at: performance.now(), how: "woke" };
    // A page still loading is shown by its first frame (`show`), as when it opened; unless that
    // frame already came while it rested, and `show`, called once, let it be: then nothing
    // else would show it, nor say it ready, and the shell would keep its still (an earlier
    // opening's, under the same id) in its place for good (read in the code, 2026-11-15).
    if (!surface.painted && contents.isLoading() && !surface.unshown) return;
    surface.painted = false;
    window.showInactive();
    void Promise.race([
      contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: FRAMES }]).catch(() => true),
      new Promise((done) => setTimeout(done, 3000)),
    ]).then(() => {
      if (surface.resting || this.surfaces.get(surface.id) !== surface) return;
      surface.painted = true;
      this.poll();
    });
    this.poll();
  }

  /**
   * The shell's window out of sight (covered, on another Space, minimised, the app hidden):
   * its pages stop, as the web build's window stops its own when nobody sees it, and a
   * run streaming into the chat in front is not drawn for nobody. Two seconds later, so a
   * glance away costs nothing. Frozen, a page keeps its last frame, so it is there at once
   * when the window is back. A page an agent drives, or one playing sound, goes on.
   */
  private sight(shown: boolean) {
    this.inSight = shown;
    if (process.env.CADREGA_SHELL_DEBUG) console.error(`Shell: the window is ${shown ? "in sight" : "out of sight"}`);
    clearTimeout(this.unseenTimer);
    this.unseenTimer = undefined;
    if (shown) {
      for (const surface of this.surfaces.values()) this.thaw(surface);
      return;
    }
    this.unseenTimer = setTimeout(() => {
      this.unseenTimer = undefined;
      for (const surface of this.surfaces.values()) this.freeze(surface);
    }, 2000);
  }
  private freeze(surface: Surface) {
    const { contents } = surface;
    if (surface.frozen || contents.isDestroyed() || contents.isCurrentlyAudible()) return;
    // Not a tab an agent's run drives, nor one a window on another Computer watches (delivery 3: it
    // may be held from there; frozen, it would take no input and show nothing new).
    if (surface.tabId && (this.browser?.driven(surface.tabId) || this.browser?.watchedElsewhere(surface.tabId))) return;
    const hold = (surface.frozen = {});
    holdDevTools(contents, hold);
    // A page that draws though covered (its window is under the shell's) cannot be frozen.
    contents.setBackgroundThrottling(true);
    void contents.debugger.sendCommand("Page.setWebLifecycleState", { state: "frozen" }).catch((error) => {
      if (process.env.CADREGA_SHELL_DEBUG) console.error("Shell: freeze", surface.id, error);
    });
  }
  private thaw(surface: Surface) {
    const hold = surface.frozen;
    if (!hold) return;
    // CADREGA_CHECK_STUCK=<surface id>: that page stays frozen when the window is back, for the
    // check of the shell's watch on it (column.rs `watch_composer`).
    if (process.env.CADREGA_CHECK_STUCK && surface.id.startsWith(`${process.env.CADREGA_CHECK_STUCK}#`)) return;
    surface.frozen = undefined;
    const { contents } = surface;
    if (contents.isDestroyed()) return;
    const wake = () => contents.debugger.sendCommand("Page.setWebLifecycleState", { state: "active" });
    // A page left frozen draws nothing more and says nothing more (the composer: no band, so
    // no composer at all). The protocol let go meanwhile is taken again for it; a page that
    // still cannot be woken is closed as gone, and the shell opens it again.
    void wake()
      .catch(() => {
        if (contents.isDestroyed()) return;
        if (!contents.debugger.isAttached()) contents.debugger.attach("1.3");
        return wake();
      })
      .catch((error) => {
        console.error(`Shell: ${surface.id} could not be woken (${error}); retiring its last reported edits before reopening`);
        if (surface.kind === "page" && !contents.isDestroyed()) this.gone(surface, "frozen");
      })
      .finally(() => {
        if (contents.isDestroyed()) return;
        releaseDevTools(contents, hold);
        // Frozen again since this thaw began (the window went out of sight once more): the new
        // freeze holds, and this late completion changes nothing of it.
        if (surface.frozen) return;
        // An app page resting stays throttled: thawed, it must not draw while it rests. A
        // browser tab is throttled as it was made, unless an agent drives it (browser-page.ts
        // turns that off and on itself): unthrottled here, every tab went on drawing behind
        // the others after the window had once been out of sight.
        const driven = !!surface.tabId && !!this.browser?.driven(surface.tabId);
        contents.setBackgroundThrottling(surface.kind === "browser" ? !driven : !!surface.resting);
        // Its frames come again: whether it draws at its size is asked anew.
        if (surface.ready) this.probe(surface);
      });
  }

  /** The scales `follows` last compared (the shell's and the display's), for its warning. */
  private scales = "";
  /** The shell's window moved, resized or changed screen: every surface goes with it. */
  private follows(frame: Extract<ShellToHelper, { type: "shell.window" }>) {
    this.origin = { x: whole(frame.x), y: whole(frame.y) };
    this.frame = { x: this.origin.x, y: this.origin.y, width: frame.width, height: frame.height, active: frame.active };
    // The deck steps aside while the window moves, resizes or goes full screen (pip-follow.ts).
    this.deck?.follow({ ...this.frame, moving: frame.moving });
    this.browser?.placeTabs(this.origin);
    for (const surface of this.surfaces.values()) this.move(surface);
    // The display under the frame decides the scale pages draw at: another one than
    // the shell's says the two disagree on where the window is.
    const display = screen.getDisplayMatching({ ...this.origin, width: Math.round(frame.width), height: Math.round(frame.height) });
    // Said when it changes, not at every frame of a window being moved.
    const scales = `${frame.scale}/${display.scaleFactor}`;
    if (display.scaleFactor !== frame.scale && scales !== this.scales)
      console.warn(`Shell: its window is at scale ${frame.scale}, the display there (${display.id}) at ${display.scaleFactor}`);
    this.scales = scales;
  }
  /** A surface's window where the person sees it, or at the shell's window's top left. */
  private move(surface: Surface) {
    if (surface.window.isDestroyed() || (!this.origin && !surface.offset)) return;
    const x = (this.origin?.x ?? 0) + (surface.offset?.x ?? 0),
      y = (this.origin?.y ?? 0) + (surface.offset?.y ?? 0);
    const [left, top] = surface.window.getPosition();
    if (left !== x || top !== y) surface.window.setPosition(x, y);
  }

  /**
   * What every surface says of itself: its pointer, and its end. A tab's page
   * outlives its surface, so what is listened to here is let go with it.
   */
  private follow(surface: Surface) {
    const { contents, window } = surface;
    const cursor = (_event: Electron.Event, type: string) => this.say({ type: "surface.cursor", id: surface.id, cursor: type });
    // The app's page that stopped is closed: the shell opens it again if it wants
    // it. A tab stays the browser's, with its error, until it is reloaded.
    const crashed = (_event: Electron.Event, details: Electron.RenderProcessGoneDetails) => {
      if (surface.kind === "page") return this.gone(surface, details.reason);
      surface.said = 0;
      surface.ready = false;
      this.say({ type: "surface.gone", id: surface.id, reason: details.reason });
    };
    const closed = () => this.gone(surface, "closed");
    // The app's page's own errors go to the log (avvio.log beside the app): a page that broke
    // says why (surfaces/guard.tsx). A browser tab's are the site's, not ours.
    const heard = new Map<string, number>();
    const said = (event: Electron.Event<Electron.WebContentsConsoleMessageEventParams>) => {
      if (event.level !== "error") return;
      const message = (this.token ? event.message.split(this.token).join("…") : event.message).slice(0, 6000);
      // The same error over and over (a part mounted again that breaks again) once a minute.
      const now = Date.now(),
        key = message.slice(0, 300);
      if (now - (heard.get(key) ?? -Infinity) < 60_000) return;
      heard.set(key, now);
      if (heard.size > 200) heard.clear();
      const source = event.sourceId ? ` (${event.sourceId.split("#")[0]}:${event.lineNumber})` : "";
      console.error(`Shell: page ${surface.id}: ${message}${source}`);
    };
    contents.on("cursor-changed", cursor);
    contents.on("render-process-gone", crashed);
    if (surface.kind === "page") contents.on("console-message", said);
    contents.once("destroyed", closed);
    window.once("closed", closed);
    surface.unfollow = () => {
      contents.off("cursor-changed", cursor);
      contents.off("render-process-gone", crashed);
      contents.off("console-message", said);
      contents.off("destroyed", closed);
      window.off("closed", closed);
    };
  }

  /** The surface ended without the shell asking (its tab closed, its page went). */
  private gone(surface: Surface, reason: string) {
    if (this.surfaces.get(surface.id) !== surface) return;
    this.drop(surface);
    this.say({ type: "surface.gone", id: surface.id, reason });
  }

  /** The app's page at its size: its CSS pixels at the app's zoom. */
  private place(surface: Surface) {
    if (surface.kind !== "page" || surface.window.isDestroyed()) return;
    const scale = this.scale(surface);
    const width = Math.max(1, Math.round(surface.size.width * scale)),
      height = Math.max(1, Math.round(surface.size.height * scale));
    const [w, h] = surface.window.getContentSize();
    if (w !== width || h !== height) surface.window.setContentSize(width, height);
    this.poll();
    if (surface.ready) this.probe(surface);
  }

  /**
   * Says when the page has drawn at the size the shell gave it (`surface.drawn`): two frames after
   * the size reached it, read in its isolated world, with its own ground when that is opaque (a
   * site's white when it says none). One question at a time: a size that comes meanwhile is asked
   * once the answer is in. A page that cannot answer within `DRAWN_WITHIN_MS` says nothing, and the
   * shell's net judges it; one still loading cannot be checked, and is taken at its word.
   */
  private probe(surface: Surface) {
    if (surface.probing) return void (surface.reprobe = true);
    const { contents } = surface;
    if (contents.isDestroyed() || surface.resting || surface.frozen) return;
    surface.probing = true;
    surface.reprobe = false;
    const asked = { ...surface.size };
    // What it asks about: the state and the request it answers, and every ask so far.
    const asks = surface.asks ?? 0,
      epoch = surface.epoch ?? 0,
      revision = surface.revision ?? 0;
    type Seen = { w: number; h: number; html: string; body: string };
    void Promise.race([
      (contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: DRAWN }]) as Promise<Seen>).catch(() => null),
      new Promise<null>((done) => setTimeout(() => done(null), DRAWN_WITHIN_MS)),
    ]).then((seen) => {
      surface.probing = false;
      if (this.surfaces.get(surface.id) !== surface || contents.isDestroyed()) return;
      // A size, a context or a repaint came since it was asked: its answer is for a state the page
      // has left, and certifies nothing. Asked again.
      if ((surface.asks ?? 0) !== asks) return this.probe(surface);
      if (!seen) {
        if (contents.isLoading()) this.say({ type: "surface.drawn", id: surface.id, width: surface.size.width, height: surface.size.height, loading: true, epoch, revision });
      } else {
        // In the surface's units: an app page's CSS pixels, a tab's points at its own zoom.
        const k = surface.kind === "browser" ? contents.getZoomFactor() : 1;
        const w = seen.w * k,
          h = seen.h * k;
        const near = (size: { width: number; height: number }) => Math.abs(w - size.width) <= 1.5 && Math.abs(h - size.height) <= 1.5;
        const size = near(surface.size) ? surface.size : near(asked) ? asked : { width: Math.round(w), height: Math.round(h) };
        const ground = opaqueColour(seen.html) ?? opaqueColour(seen.body) ?? (surface.kind === "browser" ? ([1, 1, 1, 1] as [number, number, number, number]) : undefined);
        this.say({ type: "surface.drawn", id: surface.id, width: size.width, height: size.height, epoch, revision, ...(ground ? { ground } : {}) });
      }
      if (surface.reprobe) this.probe(surface);
    });
  }

  /**
   * The shell has seen no frame of the size it placed this page at for a while (the net in
   * apps/shell/src/surface_watch.rs): what a resize of the window did by hand. Its size set
   * again, one point off first, so Chromium lays it out and draws it anew; its window shown if
   * it should show (not resting) and is not; thawed if it is frozen while the window is in
   * sight; its layers said again at the next look, and its readiness now; a frame asked for; and
   * the question whether it drew at its size asked again.
   */
  private repaint(surface: Surface, m: Extract<ShellToHelper, { type: "surface.repaint" }>) {
    const { contents, window } = surface;
    if (window.isDestroyed()) return;
    this.warn(
      `Shell: ${surface.id} repainted at ${m.width}x${m.height}: window ${window.isVisible() ? "shown" : "hidden"}, painted ${surface.painted}, ready ${surface.ready}, resting ${!!surface.resting}, frozen ${!!surface.frozen}, loading ${contents.isLoading()}, in sight ${this.inSight}`,
    );
    surface.size = { width: m.width, height: m.height };
    if (m.revision !== undefined) surface.revision = m.revision;
    surface.asks = (surface.asks ?? 0) + 1;
    if (surface.frozen && this.inSight) this.thaw(surface);
    if (surface.kind === "page") {
      if (!surface.resting && !window.isVisible() && (surface.painted || surface.unshown || !contents.isLoading())) {
        surface.painted = true;
        surface.unshown = false;
        window.showInactive();
      }
      const scale = this.scale(surface);
      const width = Math.max(1, Math.round(m.width * scale)),
        height = Math.max(1, Math.round(m.height * scale));
      window.setContentSize(width + 1, height);
      window.setContentSize(width, height);
    } else if (surface.tabId && !surface.resting) {
      this.browser?.wakeTab(surface.tabId, { width: m.width + 1, height: m.height });
      this.browser?.wakeTab(surface.tabId, surface.size);
      this.pointer?.refresh();
    }
    surface.said = 0;
    if (surface.ready) this.say({ type: "surface.ready", id: surface.id });
    contents.invalidate();
    this.poll();
    this.probe(surface);
  }
  private scale(surface: Surface) {
    return surface.kind === "page" && !surface.contents.isDestroyed() ? surface.contents.getZoomFactor() : 1;
  }

  /**
   * The shell closes a surface: an app page writes its edits first, and one whose
   * edits cannot be written (a conflict) is kept if the person says so; a tab goes
   * back to the browser.
   */
  /**
   * The shell closes a surface, and hears exactly one answer: `surface.kept` (the page stays: edits
   * it could not write, which the person kept, or a settling that failed) or `surface.closed` (the
   * page is gone, or was already). The shell holds the name's generation as taken until then (S6).
   */
  private async close(surface: Surface, ticket?: CloseTicket) {
    // A page that holds something of the person's (Settings: a sign-in under way, a field half
    // written, settings/holding.ts) stays: kept, its generation held, the shell asks again later.
    if (surface.kind === "page" && surface.holds?.length && this.surfaces.get(surface.id) === surface && !surface.contents.isDestroyed()) {
      console.error(`Shell: ${surface.id} kept: it holds ${surface.holds.join(", ")}`);
      this.answerClose(ticket, surface.id, true);
      return false;
    }
    if (surface.kind === "page") {
      // A settling that throws keeps the page, said: never a window the shell can no longer close.
      // Thrown before its promise or rejected, the same: the request still hears its one answer.
      const settled = await Promise.resolve()
        .then(() => this.settle(surface.contents))
        .catch((error) => {
          console.error(`Shell: ${surface.id}: its edits could not be settled before closing (${String(error).slice(0, 200)})`);
          return false;
        });
      // The bound answered while it settled (kept, or the page ended): this close does nothing more,
      // and its own answer, late, is not said.
      if (ticket?.done) {
        console.error(`Shell: ${surface.id}: its close settled after the bound had answered (${ticket.done}); nothing more said`);
        return false;
      }
      if (!settled && this.surfaces.get(surface.id) === surface && !surface.contents.isDestroyed()) {
        this.answerClose(ticket, surface.id, true);
        return false;
      }
    }
    const ours = this.surfaces.get(surface.id) === surface;
    if (ours) this.drop(surface);
    this.answerClose(ticket, surface.id, false);
    return ours;
  }
  /**
   * A close request's bound (surface-policy.json `closeAnswer`, from its arrival): not answered by
   * then (the page's renderer hung, its order backed up, its settling stuck), the helper answers it
   * itself. Kept when the page said it holds something of the person's (`heldBy`) or is an editor
   * whose edits are not written, which is also the page whose save question the person may be
   * answering: that question is not a hang, and the answer is kept at once, the question staying
   * open; the shell asks again later. Otherwise its page is ended and the close answered closed.
   */
  private closeBound(id: string): CloseTicket {
    const ticket: CloseTicket = { id };
    const ms = SURFACE_POLICY.closeAnswer.ms;
    const open = this.openCloses.get(id) ?? new Set<CloseTicket>();
    open.add(ticket);
    this.openCloses.set(id, open);
    ticket.timer = setTimeout(() => {
      if (ticket.done) return;
      const surface = this.surfaces.get(id);
      const live = !!surface && surface.kind === "page" && !surface.contents.isDestroyed();
      const keeps = !live
        ? null
        : surface.holds?.length
          ? `it holds ${surface.holds.join(", ")}`
          : this.unsaved.hasDocument(surface.contents)
            ? "its edits are not written (a save question may be open)"
            : null;
      if (keeps) {
        console.error(`Shell: ${id}: close unanswered after ${ms} ms; kept: ${keeps}`);
        return this.answerClose(ticket, id, true);
      }
      console.error(`Shell: ${id}: close unanswered after ${ms} ms; its page is ended`);
      if (surface) this.drop(surface);
      this.answerClose(ticket, id, false);
    }, ms);
    return ticket;
  }
  /** A close's one answer: said once per request; a second one (late, after the bound) is dropped. */
  private answerClose(ticket: CloseTicket | undefined, id: string, kept: boolean) {
    if (ticket?.done) return;
    if (ticket) this.settleTicket(ticket, kept ? "kept" : "closed");
    this.say(kept ? { type: "surface.kept", id } : { type: "surface.closed", surface: id });
  }
  /** A ticket answered (by its close, its bound, or a home's replacement): off the lists, its timer stopped. */
  private settleTicket(ticket: CloseTicket, done: "kept" | "closed") {
    ticket.done = done;
    clearTimeout(ticket.timer);
    const open = this.openCloses.get(ticket.id);
    open?.delete(ticket);
    if (open && !open.size) this.openCloses.delete(ticket.id);
  }
  /**
   * The shell replaces a Browser or Launcher home by a site under the same tab (`surface.close` with
   * `replaceHome`, its `ensure_tab`). Honoured only for a page that said it shows such a home
   * (TabSurface.tsx, tabHome.ts) and holds nothing (no word of holding, no edits unwritten): it is
   * ended at once, without settling, outside its order, and answered `surface.closed` once, for
   * itself and for any close of it still waiting (a settle, its order), which says nothing more.
   * Any other page: false, and the close goes on as an ordinary one, so a wrong flag never closes
   * an editor.
   */
  private replaceHome(id: string): boolean {
    const surface = this.surfaces.get(id);
    if (!surface || surface.kind !== "page" || surface.contents.isDestroyed()) return false;
    if (surface.home !== true || surface.holds?.length || this.unsaved.hasDocument(surface.contents)) {
      console.error(`Shell: ${id}: asked to replace it as a home, but it is not an empty home; closed as any page`);
      return false;
    }
    for (const ticket of [...(this.openCloses.get(id) ?? [])]) this.settleTicket(ticket, "closed");
    this.drop(surface);
    this.say({ type: "surface.closed", surface: id });
    return true;
  }
  /**
   * The page's word on what it holds that a close would lose (preload.ts `holds`): a few short
   * reasons, said again whenever they change; anything else is no word.
   */
  private heldBy(surface: Surface, reasons: unknown) {
    if (!Array.isArray(reasons)) return;
    const said = reasons.filter((r): r is string => typeof r === "string" && r.length > 0).slice(0, 8).map((r) => r.slice(0, 120));
    surface.holds = said.length ? said : undefined;
  }
  private drop(surface: Surface) {
    if (this.surfaces.get(surface.id) === surface) {
      this.surfaces.delete(surface.id);
      if (surface.kind === "page") this.retired.add(surface.contents);
      if (this.sideSlot?.id === surface.id) {
        this.sideSlot.selection?.cancel();
        this.sideSlot = undefined;
      }
    }
    if (this.viewers.size) this.viewersOf(surface, true);
    this.pointer?.refresh();
    this.unpicture(surface);
    // A tab's page outlives its surface: it goes back to the browser awake.
    this.thaw(surface);
    surface.unfollow?.();
    this.letGo(surface);
    // Two surfaces may show one tab for a moment (one opening, one closing).
    if (surface.tabId) {
      if (![...this.surfaces.values()].some((other) => other.tabId === surface.tabId)) this.browser?.hideTab(surface.tabId);
    } else if (!surface.window.isDestroyed()) surface.window.destroy();
    this.islandsSaid(surface.id, "gone");
  }

  /**
   * CADREGA_ISLAND_LOG=1 (scripts/shell/widget-vivi.mjs): the live widget pages this helper
   * holds (`livePages`: the islands, and the Widget panel viewer's pages), counted as each opens
   * and as each one ends (its window destroyed, the viewer's frame removed).
   */
  private islandsSaid(id: string, what: string) {
    if (!process.env.CADREGA_ISLAND_LOG || !(id.startsWith("island:") || viewerPage(id))) return;
    console.error(`helper islands ${this.livePages()}: ${id} ${what}${visualIsland(id) || viewerPage(id) ? "" : " (not a page an agent showed)"} at ${Date.now()}`);
    this.countFrames();
  }

  /**
   * CADREGA_ISLAND_LOG=1: the frames really there, not what was said of them (Astra's fifth
   * review: a count of contexts does not show a frame was removed). Every 20 ms from the first
   * page an agent showed: the islands' windows not destroyed, the frames in their pages, and the
   * frames in the overlay's page (the viewer's, as Chromium has them); a line when they change,
   * with its time.
   */
  private countFrames() {
    if (this.framesTimer) return;
    let last = "";
    // A page whose renderer has gone, its contents not destroyed yet (a crash, the helper quitting),
    // throws on `mainFrame` («Render frame was disposed…»): no frames, and never an uncaught error
    // on this timer (in a check it ended the helper with the shield's 79).
    const children = (surface: Surface) => {
      try {
        return surface.contents.isDestroyed() ? 0 : (surface.contents.mainFrame?.frames?.length ?? 0);
      } catch {
        return 0;
      }
    };
    this.framesTimer = setInterval(() => {
      let windows = 0,
        inIslands = 0,
        inOverlay = 0;
      for (const [id, surface] of this.surfaces) {
        if (visualIsland(id) && !surface.window.isDestroyed()) {
          windows++;
          inIslands += children(surface);
        } else if (overlayPage(id) || [...this.viewers.values()].some((v) => v.host === id)) inOverlay += children(surface);
      }
      const line = `${windows + inOverlay}: islands ${windows} (frames ${inIslands}), overlay frames ${inOverlay}, held ${this.livePages()}`;
      if (line === last) return;
      last = line;
      // The time as the shell's lines have it (milliseconds since the epoch), to read them together.
      console.error(`helper frames ${line} at ${Date.now()}`);
    }, 20);
    this.framesTimer.unref?.();
  }

  /**
   * Layers come once a page has drawn, and again if Chromium makes others: each
   * surface's window is read while any is open. Its first frame of content after
   * its first layers is when the shell can show it (`surface.ready`).
   */
  private readLayers(surface: Surface) {
    if (!this.remote || this.surfaces.get(surface.id) !== surface) return;
    if (surface.window.isDestroyed() || !surface.window.isVisible()) return;
    const contextId = this.remote.contextId(surface.handle);
    if (contextId && contextId !== surface.said) {
      surface.said = contextId;
      this.say({ type: "surface.layers", id: surface.id, contextId });
    }
    if (surface.said && surface.painted && !surface.waitingForContent && !surface.ready) {
      surface.ready = true;
      this.say({ type: "surface.ready", id: surface.id });
      if (isShielded()) console.error(`helper shield pid ${process.pid}: surface ${surface.id} ready, renderer ${surface.contents.id}, context ${contextId}`);
      this.probe(surface);
      // For a check that stalls one page's renderer (scripts/shell/superfici-check.mjs).
      if (process.env.CADREGA_SHELL_CHECK === "1") {
        console.error(`Shell: check: ${surface.id} renderer ${surface.contents.getOSProcessId()}`);
        // How long the page took to be shown again, from its opening or its waking (scripts/shell/vita-superfici.mjs).
        if (surface.since && isShielded()) console.error(`Shell: check: ${surface.id} ready ${Math.round(performance.now() - surface.since.at)} ms after it ${surface.since.how}`);
        surface.since = undefined;
      }
    }
    if (surface.ready) this.accessible(surface);
  }

  private poll() {
    if (this.polling || !this.remote) return;
    this.polling = setInterval(() => {
      if (!this.surfaces.size) {
        clearInterval(this.polling);
        this.polling = undefined;
        return;
      }
      for (const surface of this.surfaces.values()) {
        this.readLayers(surface);
      }
    }, 100);
  }

  /**
   * The page's accessibility element, for the shell to show among its window's: said once
   * the page has drawn, and again when Chromium makes a new view for it (a browser tab that
   * goes to another site). Reading it also hangs the page from the shell's window again,
   * should Chromium have pointed it back at its own.
   */
  private accessible(surface: Surface) {
    const token = this.remote?.accessibilityToken(surface.handle)?.toString("base64");
    if (!token || token === surface.accessible) return;
    surface.accessible = token;
    this.say({ type: "surface.accessibility", id: surface.id, token, pid: process.pid });
  }

  /**
   * Chromium builds a page's accessibility tree only for someone who reads it, and learns of
   * them when they ask its app; here they ask the shell. So the helper turns it on itself
   * while VoiceOver or Switch Control is on (a tree costs every page's updates; see
   * docs/shell.md, "Accessibility"). `CADREGA_SHELL_ACCESSIBILITY=1` keeps it on, for
   * other tools (Accessibility Inspector) and checks; `0` keeps it off.
   */
  private assistive() {
    const forced = process.env.CADREGA_SHELL_ACCESSIBILITY;
    if (forced === "1" || forced === "0") return app.setAccessibilitySupportEnabled(forced === "1");
    this.remote?.assistive((on) => app.setAccessibilitySupportEnabled(on));
  }

  /** The browser's state changed: the native chrome of each tab shown hears what it shows. */
  private chrome(list: BrowserTab[]) {
    const tabs = new Map(list.map((tab) => [tab.id, tab]));
    for (const surface of this.surfaces.values()) {
      const tab = surface.tabId ? tabs.get(surface.tabId) : undefined;
      if (!tab) continue;
      const page = {
        type: "surface.page" as const,
        id: surface.id,
        title: tab.title,
        url: tab.url,
        canGoBack: tab.canBack,
        canGoForward: tab.canForward,
        loading: tab.loading,
        ...(tab.favicon ? { favicon: tab.favicon } : {}),
        controlled: tab.controlled,
        // The person holds the page (until when, or while a field of theirs has the focus) or took it.
        ...(tab.held ? { held: tab.held } : {}),
        ...(tab.takenOver ? { takenOver: true } : {}),
        // In the picture-in-picture by the person's choice; a video playing in it.
        ...(tab.pinned ? { pinned: true } : {}),
        ...(tab.video ? { video: true } : {}),
        // A word for the person about their command (the row says it where it says the hold).
        ...(tab.notice ? { notice: tab.notice } : {}),
        // The page did not load: its title in the same place, and the field keeps what was typed.
        ...(tab.failure
          ? {
              failure: {
                title: tab.failure.title,
                line: tab.failure.line,
                words: tab.failure.words,
                url: tab.failure.url,
                retry: tab.failure.retry,
                search: tab.failure.search,
                ...(tab.failure.typed ? { typed: tab.failure.typed } : {}),
              },
            }
          : {}),
      };
      const line = JSON.stringify(page);
      if (line === surface.page) continue;
      surface.page = line;
      this.say(page);
    }
  }

  /** DevTools on the surface's page, held from the first command until it loses the focus or closes. */
  private devtools(surface: Surface, method: string, params: Record<string, unknown>) {
    // CADREGA_CHECK_UNTAKEN=<surface id>: that page takes no input, for the check of a close
    // behind a command its page has not taken (scripts/shell/widget-vivi.mjs `pending`).
    if (process.env.CADREGA_CHECK_UNTAKEN && method.startsWith("Input.") && surface.id.startsWith(`${process.env.CADREGA_CHECK_UNTAKEN}#`)) return new Promise<never>(() => {});
    if (!surface.devtools) {
      holdDevTools(surface.contents, surface);
      surface.devtools = true;
    }
    const sent = surface.contents.debugger.sendCommand(method, params);
    // A check's page whose answers never come (`CADREGA_CHECK_HANG`): the command reaches it, its
    // answer is never heard.
    if (this.dead?.has(surface.id)) {
      void sent.catch(() => {});
      return new Promise<never>(() => {});
    }
    return sent;
  }
  private letGo(surface: Surface, preview = false) {
    surface.watching = null;
    surface.unintercept?.();
    surface.unintercept = undefined;
    if (!surface.devtools) return;
    if (!preview) surface.devtools = false;
    if (surface.contents.isDestroyed()) return;
    // An agent may go on holding the protocol: its page's drags are its own again.
    void surface.contents.debugger.sendCommand("Input.setInterceptDrags", { enabled: false }).catch(() => {});
    // The chooser stays the helper's while its panel is open (`chooseFiles` holds the protocol).
    if (!this.choosing.has(surface)) void surface.contents.debugger.sendCommand("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
    if (!preview) releaseDevTools(surface.contents, surface);
    else surface.contents.invalidate();
  }

  /**
   * Asks the composer's page which chat it has in front with its keyboard there; the chat the
   * shell asked for is confirmed only when that is the page's answer, for the latest question.
   * An answer naming the chat it had before is asked once more (the context not reached its
   * listener yet when the question ran); no answer, a page whose world is gone, or another chat
   * confirm nothing. A late answer still confirms, if nothing was asked since.
   */
  private async confirmFront(surface: Surface): Promise<boolean> {
    const asked = askedFront(surface);
    const band = askedBand(surface);
    const ticket = (surface.frontTicket = (surface.frontTicket ?? 0) + 1);
    surface.confirmed = undefined;
    surface.confirming = true;
    const current = () => surface.frontTicket === ticket && this.surfaces.get(surface.id) === surface && askedFront(surface) === asked && askedBand(surface) === band;
    try {
      for (let tries = 0; tries < 2 && asked !== undefined; tries++) {
        const answer = await this.isolated<unknown>(surface, forBand(surface.fieldHandoff ? FOCUSED_COMPOSER : FRONT, band));
        if (!current()) return false;
        if (answer === asked) {
          surface.confirmed = asked;
          if (surface.fieldHandoff?.chat === asked) {
            surface.fieldHandoff.confirm();
            surface.fieldHandoff = undefined;
          }
          return true;
        }
        if (typeof answer !== "string" || answer === "") return false;
      }
      return false;
    } finally {
      if (surface.frontTicket === ticket) surface.confirming = false;
    }
  }

  private async confirmDraft(surface: Surface, selection: ComposerSelection) {
    const answer = await this.isolated<unknown>(surface, FOCUSED_COMPOSER);
    if (answer === selection.chat && (surface.waitingDraft === selection || this.sideSlot?.departed === selection) && !selection.documentEnded
      && selection.documentVersion === (surface.documentVersion ?? 0)
      && this.sideSlot?.id === surface.id && this.surfaces.get(surface.id) === surface) selection.confirm();
  }

  /**
   * The composer's page says it changed under what it confirmed: its composer mounted again (the
   * whole page, or one chat's), or a chat's field lost the focus. What it said of that chat holds
   * no more, and it is asked again at once (one question, not a poll): its answer lets the keys
   * that follow through.
   */
  private composerWord(surface: Surface, word: unknown) {
    const w = word as { kind?: unknown; chat?: unknown } | null;
    if (w?.kind === "focused") {
      const departed = this.sideSlot?.id === surface.id ? this.sideSlot.departed : undefined;
      const waiting = surface.waitingDraft ?? departed;
      if (waiting && !waiting.focused && !waiting.documentEnded && waiting.chat === w.chat) void this.confirmDraft(surface, waiting);
      const selection = this.sideSlot?.id === surface.id ? this.sideSlot.selection : undefined;
      if (selection && !selection.focused && !selection.cancelled && selection.chat === w.chat) surface.fieldHandoff = selection;
      if (surface.fieldHandoff && surface.fieldHandoff.chat === w.chat) void this.confirmFront(surface);
      return;
    }
    if (!w || (w.kind !== "mounted" && w.kind !== "blur")) return;
    const chat = typeof w.chat === "string" ? w.chat : undefined;
    if (w.kind === "blur" && chat !== undefined) this.renewSideSelection(surface, chat);
    if (chat !== undefined && chat !== surface.confirmed && chat !== surface.fieldHandoff?.chat) return;
    if (chat === undefined && w.kind !== "mounted") return;
    // The same document: what the page said of its front goes, its Returns' tags do not.
    this.forgetFront(surface);
    if (askedFront(surface) !== undefined) void this.confirmFront(surface);
  }

  /**
   * The composer's page told to expect one Return for `chat`, until a bound, with a tag
   * (return-guard.ts); the tag to send its key with once the page says it expects it, or none.
   * One Return at a time: first the page's word that it saw the press of the one before, at most
   * RETURN_PREVIOUS_MS; then a tag reserved before its expectation goes (return-tags.ts, the tag's
   * whole life); then the page's answer, at most ANSWER_WITHIN_MS; all of it inside its turn on the
   * queue (RETURN_TURN_MS). After every wait it asks whether its turn is still on: one that ended
   * meanwhile sends no key, and its tag comes back only by the page's word that its Return ended
   * (here, the expectation let go unsent). With no tag free, or no answer in time, the Return is not
   * sent, and the person is told.
   */
  private async expectReturn(surface: Surface, chat: string | undefined, turn: number, permits?: () => boolean, send?: (tag: number) => void, band?: number): Promise<number | null> {
    const mine = () => surface.turn === turn && this.surfaces.get(surface.id) === surface && !surface.contents.isDestroyed();
    const current = () => mine() && (!permits || (permits() && surface.confirmed === chat));
    const startBand = band ?? askedBand(surface);
    const said = () =>
      (permits || mine())
      && sameReplyBand(surface, chat, startBand)
      && this.say({ type: "surface.dropped", id: surface.id, gesture: "key", ...replyBand(chat, startBand) });
    const last = surface.returnLast;
    if (last && last.until > Date.now()) await within(last.seen, Math.min(RETURN_PREVIOUS_MS, last.until - Date.now()));
    if (!current()) { said(); return null; }
    const tags = (surface.returnTags ??= new ReturnTags());
    const ticket = (this.returnTicket = (this.returnTicket ?? 0) + 1);
    const tag = tags.reserve(chat ?? "", ticket);
    if (tag === null) {
      // Three Returns whose end the page has not said: a state that should never last.
      const account = tags.describe();
      this.warn(`Shell: ${surface.id}: Return for chat ${chat} not sent: the tags of three Returns are reserved, none ended (${account})`);
      if (process.env.CADREGA_CHECK_TYPED === "1") console.error(`Shell: check: ${surface.id} Return for chat ${chat ?? "-"}: no free tag (${account})`);
      this.say({ type: "surface.anomaly", id: surface.id, what: `three Returns' tags reserved, none ended: ${account}` });
      said();
      return null;
    }
    const answered = new Promise<boolean>((done) => (this.expecting ??= new Map()).set(ticket, done));
    const until = Date.now() + RETURN_WITHIN_MS;
    // With the band generation it was made in (delivery 1): the page lets it through only in that band.
    surface.contents.send("shell.return", { chat: chat ?? "", until, ticket, tag, ...(band !== undefined ? { band } : {}) });
    const done = await within(answered, ANSWER_WITHIN_MS);
    this.expecting?.delete(ticket);
    const live = current();
    if (process.env.CADREGA_CHECK_TYPED === "1") console.error(`Shell: check: ${surface.id} Return for chat ${chat ?? "-"} tag ${tag}: ${done?.value ? (live ? "expected" : "expected after its turn") : "not expected in time"}`);
    if (!done?.value || !live) {
      // Not sent after all: the page lets its expectation go and says that Return ended, which
      // frees its tag; an expectation it arms late waits for no key.
      if (!surface.contents.isDestroyed()) surface.contents.send("shell.return", { cancel: ticket, tag });
      if (!done?.value) this.warn(`Shell: ${surface.id}: Return for chat ${chat} not sent: the page did not say it expects it within ${ANSWER_WITHIN_MS} ms`);
      said();
      return null;
    }
    let saw!: () => void;
    const seen = new Promise<void>((resolve) => (saw = resolve));
    (surface.returnBands ??= new Map()).set(tag, { chat, band: startBand });
    surface.returnLast = { tag, until, seen, saw };
    send?.(tag);
    return tag;
  }

  /**
   * The composer's page about a Return (return-guard.ts): it expects it; it saw its press, let
   * through or stopped; or it ended (its release seen, or its expectation let go unsent), which
   * alone frees its tag.
   */
  private returnWord(surface: Surface, word: unknown) {
    const w = word as { kind?: unknown; ticket?: unknown; tag?: unknown; chat?: unknown; passed?: unknown; why?: unknown } | null;
    if (w?.kind === "expecting" && typeof w.ticket === "number") return this.expecting?.get(w.ticket)?.(true);
    if (typeof w?.tag !== "number") return;
    if (w.kind === "ended") {
      surface.returnBands?.delete(w.tag);
      return surface.returnTags?.ended(w.tag, typeof w.ticket === "number" ? w.ticket : null);
    }
    if (w.kind !== "seen") return;
    if (surface.returnLast?.tag === w.tag) surface.returnLast.saw();
    if (process.env.CADREGA_CHECK_TYPED === "1") console.error(`Shell: check: ${surface.id} Return tag ${w.tag} for chat ${String(w.chat ?? "-")} ${w.passed ? "let through by the page" : `refused by the page: ${String(w.why)}`}`);
    if (w.passed) return;
    this.warn(`Shell: ${surface.id}: Return tag ${w.tag} for chat ${String(w.chat ?? "(none)")} stopped by the page: ${String(w.why)}`);
    const captured = surface.returnBands?.get(w.tag);
    const startChat = captured ? captured.chat : (typeof w.chat === "string" ? w.chat : undefined);
    const startBand = captured?.band;
    if (captured ? sameReplyBand(surface, startChat, startBand) : askedBand(surface) === undefined) {
      this.say({ type: "surface.dropped", id: surface.id, gesture: "key", ...replyBand(startChat, startBand) });
    }
  }

  /** What the composer's page said of its front holds no more (it changed under it, in the same document or not). */
  private forgetFront(surface: Surface) {
    surface.confirmed = undefined;
    surface.frontTicket = (surface.frontTicket ?? 0) + 1;
    surface.confirming = false;
  }

  private renewSideSelection(surface: Surface, chat?: string) {
    const slot = this.sideSlot;
    const previous = slot?.selection;
    if (!slot || slot.id !== surface.id || !previous || (chat !== undefined && previous.chat !== chat)) return;
    previous.cancel();
    slot.departed = previous;
    const next = new ComposerSelection(previous.chat, false, surface.documentVersion ?? 0);
    slot.selection = next;
    surface.fieldHandoff = next;
  }

  /** A new document in a page (loaded again): its front asked again, and nothing of the document before is on its way to it. */
  private newDocument(surface: Surface) {
    surface.documentVersion = (surface.documentVersion ?? 0) + 1;
    // What the old document held, and whether it was a home, went with it; the new one says its own.
    surface.holds = undefined;
    surface.home = undefined;
    surface.waitingDraft?.endDocument();
    if (this.sideSlot?.id === surface.id) {
      this.sideSlot.selection?.endDocument();
      this.sideSlot.departed?.endDocument();
    }
    this.renewSideSelection(surface);
    this.forgetFront(surface);
    // A composition belongs to the document it was begun in: the new one has none, so its
    // first text takes the checked road (`field.insert`), not the input method's.
    surface.composing = false;
    surface.markOwner = undefined;
    surface.returnTags?.newDocument();
    surface.returnBands?.clear();
    surface.returnLast?.saw();
    surface.returnLast = undefined;
  }

  /** A script in the page's isolated world (shell-input.ts), installed first if it is not. */
  /**
   * A call naming its chat that changes the composer's text (shell-input.ts `field.insert`,
   * `field.edit`, `field.delete`), applied by the page in the task that checks. Its answer is
   * waited for at most ANSWER_WITHIN_MS, so what follows it comes after it. Refused (another chat
   * in front) or taken by nothing (the focus on nothing): dropped, and said. Its outcome not known
   * within HOLD_MS (no answer, or none possible: the page's context gone): said as such, the
   * person asked to look at the text; never sent again by itself. Read-only or not a field:
   * nothing done, nothing said. «Hidden» from the page is said: with no composer meant to show
   * the shell sends no call at all (keyboard.rs), so a call the page answers so had a target.
   */
  private async named(surface: Surface, what: string, chat: string | undefined, kind: "insert" | "edit" | "delete", call: object, permits?: () => boolean): Promise<void> {
    const startBand = typeof (call as { band?: unknown }).band === "number" ? (call as { band: number }).band : askedBand(surface);
    const stamp = replyBand(chat, startBand);
    const answer = this.isolated<string>(surface, `window.__cadrega.field.${kind}(${JSON.stringify(call)})`, permits, "refused");
    const said = (gesture: "edit" | "unanswered", why: string) => {
      this.warn(`Shell: ${surface.id}: ${kind === "insert" ? "text" : what} for chat ${chat} ${why}`);
      if ((permits || (this.surfaces.get(surface.id) === surface && !surface.contents.isDestroyed())) && sameReplyBand(surface, chat, startBand)) {
        this.say({ type: "surface.dropped", id: surface.id, gesture, ...stamp });
      }
    };
    const outcome = (done: { value: string | null | undefined } | null) => {
      if (!done) return said("unanswered", `not answered within ${HOLD_MS} ms`);
      if (done.value == null) return said("unanswered", "not known: the page could not answer (its context gone)");
      if (done.value === "refused") return said("edit", "refused by the page: not its chat in front");
      if (done.value === "nothing") return said("edit", "not applied by the page: no field took it");
      // The shell stops a key that has no target before it gets here, so a call that reached the
      // page had one: a page that still holds its composer for hidden (a layout not yet caught
      // up, after the card was opened again) drops it, and that is said like any other drop.
      if (done.value === "hidden") return said("edit", "refused by the page: it holds its composer for not shown");
    };
    const done = await within(answer, ANSWER_WITHIN_MS);
    if (process.env.CADREGA_CHECK_TYPED === "1") console.error(`Shell: check: ${surface.id} ${what} for chat ${chat ?? "-"} -> ${done ? String(done.value) : "no answer yet"}`);
    if (done) return outcome(done);
    // Not answered yet (a page stopped a moment): it checks when it runs it; what it says then is
    // said too, and no word at all by HOLD_MS is said as such.
    void within(answer, HOLD_MS - ANSWER_WITHIN_MS).then(outcome);
  }

  private async isolated<T>(surface: Surface, code: string, permits?: () => boolean, refused?: T): Promise<T | null> {
    const run = (source: string) => surface.contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: source }]) as Promise<T>;
    if (this.dead?.has(surface.id)) {
      void run(`window.__cadrega ? (${code}) : undefined`).catch(() => {});
      return new Promise<never>(() => {});
    }
    try {
      const value = await run(`window.__cadrega ? (${code}) : undefined`);
      if (value !== undefined) return value;
      await run(INPUT_SCRIPT);
      if (permits && !permits()) return refused ?? null;
      return await run(code);
    } catch {
      return null;
    }
  }
  /** CSS pixels of the page in the surface's own units: a tab's are points, at its zoom. */
  private units(surface: Surface) {
    return surface.kind === "browser" && !surface.contents.isDestroyed() ? surface.contents.getZoomFactor() : 1;
  }
  private scaled(rect: [number, number, number, number] | null, k: number): [number, number, number, number] | null {
    return rect && rect.every(Number.isFinite) ? (rect.map((n) => n * k) as [number, number, number, number]) : null;
  }

  /**
   * The field being written in, said to the shell whenever it changes, while the surface
   * has the keyboard: the page's script answers once it differs from what was said (or
   * after a few seconds, as it is), so one question is always waiting. A page that
   * navigates loses its script and the question with it: asked again, it is installed again.
   */
  private async watch(surface: Surface) {
    if (surface.watching) return;
    // The loop's own mark, not a flag. A question waits in the page for seconds, so a loop
    // told to stop (the keyboard gone) is still waiting when the keyboard comes back within
    // those seconds and a new loop starts. With one flag for both, the old one went on too,
    // and each one's question made the page answer the other's at once: two loops asking as
    // fast as the page answers, for as long as the surface kept the keyboard.
    const mine = (surface.watching = {});
    let version = -1;
    while (surface.watching === mine && this.surfaces.get(surface.id) === surface && !surface.contents.isDestroyed()) {
      const composer = !surface.tabId && isComposer(surface);
      const startBand = composer ? askedBand(surface) : undefined;
      const startChat = composer ? askedFront(surface) : undefined;
      let late: ReturnType<typeof setTimeout> | undefined;
      const answer = await Promise.race([
        this.isolated<[number, unknown, (string | null)?, (number | null)?]>(
          surface,
          `window.__cadrega.field.nextStamped ? window.__cadrega.field.nextStamped(${version}) : window.__cadrega.field.next(${version})`,
        ),
        // The page answers within seconds; one that navigated away never will.
        new Promise<null>((done) => (late = setTimeout(() => done(null), 8000))),
      ]);
      clearTimeout(late);
      if (surface.watching !== mine) return;
      if (!Array.isArray(answer)) {
        // A page that cannot answer (loading, crashed) is not asked again at once.
        await new Promise((done) => setTimeout(done, 250));
        continue;
      }
      const [next, read, pageChat, pageBand] = answer;
      if (next === version) continue;
      let stamp: { chat?: string; bandGeneration?: number } = {};
      if (composer) {
        const nowBand = askedBand(surface);
        const nowChat = askedFront(surface);
        if (nowBand !== undefined || startBand !== undefined) {
          // A band move during the read (including unbanded -> banded) is NOT published, and MUST NOT
          // consume `version` so the new band's first field is read back on the next iteration.
          if (nowBand !== startBand || nowChat !== startChat) continue;
          // No recipient (keyboard: null) or page still on an older band: advance `version` so the
          // page's next mutation wakes us instead of spinning.
          if (!nowChat || nowBand === undefined) {
            version = next;
            continue;
          }
          if (answer.length >= 4 && (pageBand !== nowBand || pageChat !== nowChat)) {
            version = next;
            continue;
          }
          stamp = replyBand(nowChat, nowBand);
          if (stamp.bandGeneration === undefined) {
            version = next;
            continue;
          }
        }
      }
      version = next;
      const field = read as { caret: [number, number, number, number] | null } | null;
      const k = this.units(surface);
      this.say({ type: "surface.field", id: surface.id, seq: surface.seq, field: field && { ...(field as object), caret: this.scaled(field.caret, k) }, ...stamp } as HelperToShell);
    }
  }

  /** Where each code unit of the composition is drawn, in the surface's units. */
  private async chars(surface: Surface, length: number, caret: number) {
    const rects = await this.isolated<Array<[number, number, number, number] | null>>(surface, `window.__cadrega.field.chars(${length}, ${caret})`);
    if (!Array.isArray(rects)) return undefined;
    const k = this.units(surface);
    return rects.map((rect): [number, number, number, number] => this.scaled(rect, k) ?? [0, 0, 0, 0]);
  }

  /**
   * A drag over the page, as Chromium's own drag events: the page's handlers run as they
   * would in Chrome, and what they decide goes back as the effect AppKit shows. Leaving is
   * a move to a point outside the page (the protocol's `dragCancel` leaves the page
   * believing the drag is still over it). Sent in order and not waited for; the drop effect
   * is read after the event's answer, and said only while that drag is still the page's.
   */
  private drag(surface: Surface, m: Extract<ShellToHelper, { type: "surface.drag" }>) {
    if (m.phase === "over" && this.overs.get(m.id) !== m) return;
    if (m.phase === "enter") {
      if (!m.data) return;
      surface.dragIn = { data: m.data, effect: "" };
    }
    const drag = surface.dragIn;
    if (!drag) return;
    const k = this.units(surface);
    const [x, y] = m.phase === "leave" ? [-1, -1] : [m.x / k, m.y / k];
    const type = m.phase === "enter" ? "dragEnter" : m.phase === "drop" ? "drop" : "dragOver";
    if (m.phase === "drop" && surface.tabId) this.browser?.personTyped(surface.tabId);
    const sent = this.devtools(surface, "Input.dispatchDragEvent", { type, x, y, data: drag.data, modifiers: m.modifiers ?? 0 });
    if (m.phase === "drop" || m.phase === "leave") {
      surface.dragIn = undefined;
      void sent.catch(() => {});
      return;
    }
    void sent
      .then(() => this.isolated<string>(surface, `window.__cadrega.drag.effect(${x}, ${y})`))
      .then((answer) => {
        if (!answer || surface.dragIn !== drag) return;
        const effect = ["copy", "link", "move"].includes(answer) ? answer : "none";
        if (effect === drag.effect) return;
        drag.effect = effect;
        this.say({ type: "surface.dropEffect", id: surface.id, effect: effect as "none" });
      })
      .catch(() => {});
  }

  /** The page's drags are heard rather than started natively in a window nobody sees. */
  private async intercept(surface: Surface, current: () => boolean = () => true) {
    if (surface.unintercept || !current()) return;
    const heard = (_event: Electron.Event, method: string, params: { data?: DragData; mode?: string; backendNodeId?: number; frameId?: string }, session?: string) => {
      if (method === "Input.dragIntercepted" && !session && params.data) void this.dragStarted(surface, params.data);
      // The frame that asked goes with it: the file is that document's, not the tab's (Astra's fifth reading).
      if (method === "Page.fileChooserOpened" && !session) void this.chooseFiles(surface, params.mode === "selectMultiple", params.backendNodeId, params.frameId);
    };
    surface.contents.debugger.on("message", heard);
    // A page already destroyed has no listeners left, and its `debugger` cannot even be read
    // («Object has been destroyed»): at a quit every page closes so, and that error, uncaught in
    // the helper, opened Electron's own error box and kept the helper from ending.
    surface.unintercept = () => {
      if (!surface.contents.isDestroyed()) surface.contents.debugger.off("message", heard);
    };
    // The page's script, which notes what a drag starts from. Electron runs a script only once
    // the page has stopped loading (measured on 44.4.3: a script asked at `dom-ready` answered
    // when the last image had come, 3 s later; the protocol answered at once), and the focus
    // that asks for this is on the surface's queue: waited for, a press on a tab still loading
    // held everything behind it (the press itself, sizes, the closing) until the load ended.
    // Such a page takes the script when it can; its drags are heard meanwhile.
    const installed = this.isolated(surface, "true");
    if (surface.contents.getURL() && !surface.contents.isLoadingMainFrame()) await installed;
    // After each wait, only for the focus that asked: a blur since let go of all this, and a
    // focus answered late must not take it again.
    if (!current()) return;
    await this.devtools(surface, "Input.setInterceptDrags", { enabled: true });
    // The page's file fields ask here (`chooseFiles`); the protocol says so only with its Page
    // domain on.
    if (!current()) return;
    await this.devtools(surface, "Page.enable", {}).catch(() => {});
    if (!current()) return;
    await this.devtools(surface, "Page.setInterceptFileChooserDialog", { enabled: true }).catch(() => {});
  }

  /**
   * A page's file field (`<input type="file">`: the composer's "Add files", a Bot's picture, a
   * site's upload) asks for files. Chromium's own chooser is a sheet on the page's window, and
   * that window is one nobody sees, under the shell's and of the surface's size: the sheet came
   * out below the page it was asked from, cut to a composer's band, its button out of sight.
   * So the chooser is heard here and shown as the app's own panel over the shell's window;
   * what is chosen is given to the field.
   */
  private choosing = new WeakSet<Surface>();
  private async chooseFiles(surface: Surface, multiple: boolean, node?: number, frameId?: string) {
    const given = process.env.CADREGA_CHECK_FILES?.split(":").filter(Boolean);
    // In the background no chooser shows (background.ts): the page is given nothing.
    if (!given?.length && refusedInBackground("a file chooser")) return;
    if (!given?.length) nativeInteraction(() => {}, "open file chooser");
    if (process.env.CADREGA_SHELL_DEBUG) console.error(`Shell: ${surface.id} asks for ${multiple ? "files" : "a file"}`);
    if (node === undefined || this.choosing.has(surface) || surface.contents.isDestroyed()) return;
    this.choosing.add(surface);
    // The panel takes the focus from the surface, which lets its protocol go: held here until
    // the files are given.
    const hold = {};
    holdDevTools(surface.contents, hold);
    let parent: BrowserWindow | undefined;
    // The document that asked: its frame, as the page's protocol says now (its address, and the
    // load it is: another document in the same frame is another load), with the tab's own frame.
    type Frame = { id: string; url: string; loaderId?: string; securityOrigin?: string };
    type Tree = { frame: Frame; childFrames?: Tree[] };
    const asking = async () => {
      const tree = ((await surface.contents.debugger.sendCommand("Page.getFrameTree").catch(() => undefined)) as { frameTree?: Tree } | undefined)?.frameTree;
      const find = (t: Tree): Frame | undefined => (t.frame.id === frameId ? t.frame : t.childFrames?.map(find).find(Boolean));
      const frame = tree && frameId ? find(tree) : undefined;
      return frame && tree ? { frame, top: tree.frame } : undefined;
    };
    const refuse = (message: string) => {
      console.error(`Shell: no files given to ${surface.id}: ${message}`);
      void nativeInteraction(() => dialog.showMessageBox({ type: "warning", message, buttons: [t("desktop.dialog.ok")] }).catch(() => {}), "show file chooser warning");
    };
    try {
      // Nothing is given to a document that cannot be named: the person would choose for someone unknown.
      const before = await asking();
      const host = before && pageOrigin(before.frame.securityOrigin || before.frame.url);
      const topHost = before && pageOrigin(before.top.url);
      if (!before || !host) return refuse(t("desktop.shell.unknownPage"));
      const described = (await surface.contents.debugger.sendCommand("DOM.describeNode", { backendNodeId: node }).catch(() => undefined)) as
        | { node?: { attributes?: string[] } }
        | undefined;
      const attributes = described?.node?.attributes ?? [];
      const accept = attributes[attributes.indexOf("accept") + 1];
      const filters = attributes.includes("accept") ? acceptFilters(accept ?? "") : [];
      // On the shell's window, as the web build's is a sheet on its own: a window of the
      // shell's frame that shows nothing and takes no press holds the sheet. With no window
      // AppKit stood the panel over one of the helper's unseen ones (the composer's, at the
      // bottom of the chat), its buttons under the screen's edge.
      if (!given?.length) {
        // In the background no chooser shows (background.ts): the page is given nothing.
        if (refusedInBackground("a file chooser")) return;
        if (this.frame) parent = this.sheetParent();
        nativeInteraction(() => app.focus({ steal: true }), "focus file chooser");
      }
      // For a Computer the panel says who asks and where the file goes (computer.ts): the document
      // that asked, and the tab's page around it when that is another.
      const own = before.frame.id === before.top.id;
      const message = dialogMessage(
        actor(),
        surface.kind === "page" ? (own ? { give: "core" } : { give: "frame" }) : { give: "page", origin: host, ...(!own && host !== topHost ? { inside: topHost } : {}) },
      );
      const options = { properties: multiple ? (["openFile", "multiSelections"] as const) : (["openFile"] as const), ...(filters.length ? { filters } : {}), ...(message ? { message } : {}) };
      const chosen = given?.length
        ? { canceled: false, filePaths: given }
        : await (parent ? dialog.showOpenDialog(parent, { ...options, properties: [...options.properties] }) : dialog.showOpenDialog({ ...options, properties: [...options.properties] }));
      if (chosen.canceled || !chosen.filePaths.length || surface.contents.isDestroyed()) return;
      // The same document must still be there, the one the person chose for.
      const after = await asking();
      if (!after || after.frame.url !== before.frame.url || after.frame.loaderId !== before.frame.loaderId || after.top.url !== before.top.url)
        return refuse(t("desktop.shell.pageChanged"));
      // What the person chose in this Mac's own dialog (powers.ts: `files.chosen`).
      await giveFiles(actor(), chosenFiles(actor(), chosen.filePaths), (method, params) => surface.contents.debugger.sendCommand(method, params), node);
    } catch (error) {
      console.error(`Shell: the files chosen for ${surface.id} could not be given to its page (${error})`);
    } finally {
      this.choosing.delete(surface);
      if (parent && !parent.isDestroyed()) parent.destroy();
      releaseDevTools(surface.contents, hold);
      // The shell's window is the person's again.
      this.ask("helper", { action: "window.show" });
    }
  }

  /**
   * The page started a drag: the shell carries it natively, with a picture of what is
   * dragged taken from the page, as Chromium makes one.
   */
  private async dragStarted(surface: Surface, intercepted: DragData) {
    surface.dragOut = intercepted;
    // Taken once: the next drag (one from a frame, which the window never hears) inherits nothing.
    const started = await this.isolated<{ rect: [number, number, number, number]; at: [number, number]; artifact?: string } | null>(surface, "window.__cadrega.drag.take()");
    // The artifact (Artefatti v3) among the items, where the shell's drop targets read it, is
    // only ever the one the page's own document wrote in this drag's dragstart: one Chromium
    // carries (a frame's, a site's) is replaced or dropped; none from a browser tab.
    const data = withArtifact(intercepted, surface.kind === "page" ? started?.artifact : undefined);
    const k = this.units(surface),
      zoom = surface.contents.getZoomFactor();
    let image: { path: string; rect: [number, number, number, number] } | undefined;
    if (started?.rect && started.rect[2] >= 1 && started.rect[3] >= 1) {
      // What shows of it, at most 400 points square around the pointer.
      const [x, y, w, h] = started.rect;
      const left = Math.max(x, started.at[0] - 200, 0),
        top = Math.max(y, started.at[1] - 200, 0),
        right = Math.min(x + w, started.at[0] + 200, surface.size.width / k),
        bottom = Math.min(y + h, started.at[1] + 200, surface.size.height / k);
      if (right - left >= 1 && bottom - top >= 1) {
        const picture = await surface.contents
          .capturePage({ x: Math.round(left * zoom), y: Math.round(top * zoom), width: Math.round((right - left) * zoom), height: Math.round((bottom - top) * zoom) }, { stayHidden: true })
          .catch(() => null);
        if (picture && !picture.isEmpty()) {
          this.pictures ??= mkdtemp(join(tmpdir(), "cadrega-drag-"));
          const path = join(await this.pictures, `${Date.now()}.png`);
          await writeFile(path, picture.toPNG());
          const rect: [number, number, number, number] = [left * k, top * k, (right - left) * k, (bottom - top) * k];
          // An artifact's card is held smaller than it lies, centred on the pointer, as the
          // page's own ghost (artifactDrag.ts): the shell draws the picture in this frame.
          image = { path, rect: carriesArtifact(data) ? shrunkRect(rect, [started.at[0] * k, started.at[1] * k]) : rect };
        }
      }
    }
    this.unpicture(surface);
    surface.dragPicture = image?.path;
    if (surface.dragOut !== intercepted) return this.unpicture(surface);
    const at = started?.at ?? [0, 0];
    this.say({ type: "surface.dragStart", id: surface.id, data, at: [at[0] * k, at[1] * k], ...(image ? { image } : {}) });
  }

  /**
   * The shell removes a drag's picture once it has read it. One it never took (the press was
   * over before the drag was said, the surface closed meanwhile) stayed in the temporary
   * folder: it goes when the drag ends, or with its surface.
   */
  private unpicture(surface: Surface) {
    const path = surface.dragPicture;
    surface.dragPicture = undefined;
    if (path) void rm(path, { force: true }).catch(() => {});
  }

  /** The file a dragged image stands for, written where the person dropped it. */
  private async save(surface: Surface, url: string, path: string) {
    try {
      return await this.unsaved.writes.run(path, async (admit, _rename, check) => {
        let bytes: Buffer;
        if (url.startsWith("data:")) {
          const comma = url.indexOf(",");
          const head = url.slice(5, comma);
          bytes = head.endsWith(";base64") ? Buffer.from(url.slice(comma + 1), "base64") : Buffer.from(decodeURIComponent(url.slice(comma + 1)));
        } else if (/^https?:/.test(url)) {
          // The page's session: its cookies, as the image was loaded with them.
          const response = await surface.contents.session.fetch(url);
          if (!response.ok) return false;
          bytes = Buffer.from(await response.arrayBuffer());
        } else return false;
        check();
        await exportDropped(actor(), path, bytes, admit);
        return true;
      });
    } catch (error) {
      console.error("Shell: a dragged image was not written", error);
      return false;
    }
  }

  /** The caret, in the surface's own units: CSS pixels of the app's page, points of a tab's. */
  private async caret(surface: Surface): Promise<[number, number, number, number] | null> {
    const { contents } = surface;
    const value: unknown = await (surface.kind === "page"
      ? contents.executeJavaScript(CARET)
      : contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: CARET }])
    ).catch(() => null);
    if (!Array.isArray(value) || value.length !== 4 || !value.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    const scale = surface.kind === "browser" ? contents.getZoomFactor() : 1;
    return value.map((n: number) => n * scale) as [number, number, number, number];
  }

  /**
   * For the checks only (CADREGA_SHELL_CHECK=1): a script run in a surface's page
   * (`check.eval`), or its accessibility tree as the AX API reads it from the token said
   * to the shell (`check.describe`).
   */
  private check(value: unknown) {
    const m = value as { type?: unknown; id?: unknown; ref?: unknown; script?: unknown; depth?: unknown };
    if (m?.type === "check.p3" && isShielded() && process.env.CADREGA_CHECK_P3_SCENE === "1") {
      const label = (value as { label?: unknown }).label;
      if (typeof m.id !== "string" || !/^composer(?:@[\w-]{43})?#\d+$/.test(m.id) || typeof label !== "string" || !/^[\w-]{1,80}$/.test(label)) return true;
      const contents = this.surfaces.get(m.id)?.contents;
      if (contents && !contents.isDestroyed()) {
        void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: P3_PAGE }]).then(observation => {
          const line = JSON.stringify({ label, page: m.id, ...observation });
          process.stderr.write("p3.page " + line + "\n");
        }).catch(() => {});
      }
      return true;
    }
    // Delivery 4's Bot pages («Nuovo Bot» with «Vive su» on overlay / bot-create@<pin>/<visit>,
    // and the remote Bot panel tab@<pin>/<botChat>/bot), seen from inside by the window scenes
    // (check-t4-bot-page.ts): one fixed observation, one line on stderr.
    if (m?.type === "check.t4-bot-page" && t4BotPageOn(isShielded())) {
      const request = t4BotPageRequest(value);
      const contents = request ? this.surfaces.get(request.id)?.contents : undefined;
      if (request && contents && !contents.isDestroyed()) {
        void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: T4_BOT_PAGE }]).then(seen => {
          const line = t4BotPageLine(request, seen);
          if (line) process.stderr.write(line);
        }).catch(() => {});
      }
      return true;
    }
    // Delivery 4 («Bot e Affida»): delegations, «Ferma tutte», «Affidato da …» header, bands, and
    // chat-reference chips, read without words (check-t4-work-page.ts).
    if (m?.type === "check.t4-work-page" && t4WorkPageOn(isShielded())) {
      const request = t4WorkPageRequest(value);
      const contents = request ? this.surfaces.get(request.id)?.contents : undefined;
      if (request && contents && !contents.isDestroyed()) {
        void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: T4_WORK_PAGE }]).then(seen => {
          const line = t4WorkPageLine(request, seen);
          if (line) process.stderr.write(line);
        }).catch(() => {});
      }
      return true;
    }
    // Delivery 3's pages of another Computer (the viewer of a tab, the servers' rows of the
    // Riepilogo), seen from inside by the window scenes (check-t3-page.ts), with the viewer's
    // stream measured here: one fixed observation, one line on stderr.
    if (m?.type === "check.t3-page" && t3PageOn(isShielded())) {
      const request = t3PageRequest(value);
      const contents = request ? this.surfaces.get(request.id)?.contents : undefined;
      if (request && contents && !contents.isDestroyed()) {
        void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: T3_PAGE }]).then(seen => {
          const line = t3PageLine(request, seen, this.browserViewers?.measures(request.id) ?? null);
          if (line) process.stderr.write(line);
        }).catch(() => {});
      }
      return true;
    }
    // The pages of a chat of another Computer of delivery 1 (the Subagenti tab, the Riepilogo's
    // popover, the Riepilogo card in the composer page), seen from inside by the window scenes
    // (check-t1-page.ts): one fixed observation, one line on stderr.
    if (m?.type === "check.t1-page" && t1PageOn(isShielded())) {
      const request = t1PageRequest(value);
      const contents = request ? this.surfaces.get(request.id)?.contents : undefined;
      if (request && contents && !contents.isDestroyed()) {
        void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: T1_PAGE }]).then(seen => {
          const line = t1PageLine(request, seen);
          if (line) process.stderr.write(line);
        }).catch(() => {});
      }
      return true;
    }
    // The Media view of another Computer's chat, seen from inside its page by the window scenes
    // (check-p4-media-page.ts): one fixed observation, one line on stderr.
    if (m?.type === "check.p4-media" && p4MediaOn(isShielded())) {
      const request = p4MediaRequest(value);
      const contents = request ? this.surfaces.get(request.id)?.contents : undefined;
      if (request && contents && !contents.isDestroyed()) {
        void contents.executeJavaScriptInIsolatedWorld(WORLD, [{ code: P4_MEDIA_PAGE }]).then(seen => {
          const line = p4MediaLine(request, seen);
          if (line) process.stderr.write(line);
        }).catch(() => {});
      }
      return true;
    }
    if (m?.type === "check.describe" && typeof m.id === "string") {
      const token = this.surfaces.get(m.id)?.accessible;
      if (!token || !this.remote) this.line({ type: "check.result", ref: m.ref, error: "no token for this surface" });
      else
        void this.remote.describe(Buffer.from(token, "base64"), typeof m.depth === "number" ? m.depth : 8).then(
          (lines) => this.line({ type: "check.result", ref: m.ref, value: lines }),
          (error) => this.line({ type: "check.result", ref: m.ref, error: String(error) }),
        );
      return true;
    }
    if (m?.type !== "check.eval" || typeof m.id !== "string" || typeof m.script !== "string") return false;
    const contents = this.surfaces.get(m.id)?.contents;
    if (!contents || contents.isDestroyed()) {
      this.line({ type: "check.result", ref: m.ref, error: "no such surface" });
      return true;
    }
    contents.executeJavaScript(m.script).then(
      (result) => this.line({ type: "check.result", ref: m.ref, value: result }),
      (error) => this.line({ type: "check.result", ref: m.ref, error: String(error) }),
    );
    return true;
  }

  private pageOf(contents: WebContents) {
    for (const surface of this.surfaces.values()) if (surface.kind === "page" && surface.contents === contents) return surface;
    return undefined;
  }

  /**
   * Whether a page is this helper's composer surface (stage 3, the cut, version 4.2: the one document
   * that may hold another Computer's typed drafts): the page this host made under the id the shell
   * names it by, `composer#<n>` or `composer@<pin>#<n>` (computer_helpers.rs `page_of`), never a side
   * composer (`composer:side#<n>`) nor any other page. Known from the surface this host made, never
   * from anything the page says.
   */
  composerSurface(contents: WebContents): boolean {
    const surface = this.pageOf(contents);
    return !!surface && /^composer(?:@[\w-]{43})?#\d+$/.test(surface.id);
  }

  // AppHost: the app's pages are the shell's surfaces of the app; there is no window.
  workspaceTab(contents: WebContents) {
    const id = this.pageOf(contents)?.id;
    return id?.startsWith("tab:") ? id.slice(4) : undefined;
  }
  owns(contents: WebContents) {
    return !!this.pageOf(contents);
  }
  pages(): WebContents[] {
    return [...this.surfaces.values()].filter((s) => s.kind === "page" && !s.contents.isDestroyed()).map((s) => s.contents);
  }
  send(channel: string, ...args: unknown[]) {
    for (const page of this.pages()) page.send(channel, ...args);
  }
  window() {
    return undefined;
  }
  private sheetParent() {
    const frame = this.frame;
    const parent = createWindow({
      ...(frame ? { x: Math.round(frame.x), y: Math.round(frame.y), width: Math.round(frame.width), height: Math.round(frame.height) } : {}),
      frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, skipTaskbar: true, show: false,
    });
    try {
      parent.setIgnoreMouseEvents(true);
      parent.show();
      return parent;
    } catch (error) {
      if (!parent.isDestroyed()) parent.destroy();
      throw error;
    }
  }
  /** A discard sheet must let the socket run and release its parent even
   * if Electron never delivers the native completion after an abort. */
  async modal<T>(show: (parent: BrowserWindow | undefined) => Promise<T>, sheet?: { signal?: AbortSignal }) {
    // A dialog or sheet open is work: no retirement under it (`dialogOpen`, helper-quiescence.ts).
    const shown = this.dialogOpen?.();
    try {
      // In the background no dialog shows (background.ts): the callers that must answer anyway
      // (app-host.ts `dialogs`) answer before they come here.
      if (refusedInBackground(sheet ? "a discard sheet" : "a system dialog")) throw new Error("In the background no dialog is shown");
      nativeInteraction(() => {}, sheet ? "show a discard sheet" : "open system dialog");
      if (!sheet) {
        app.focus({ steal: true });
        return await show(undefined);
      }
      const signal = sheet.signal ? AbortSignal.any([sheet.signal, this.sheetLifetime.signal]) : this.sheetLifetime.signal;
      signal.throwIfAborted();
      const parent = this.sheetParent();
      const parents = this.sheetParents ??= new Set();
      parents.add(parent);
      let abort: (() => void) | undefined;
      try {
        app.focus({ steal: true });
        const cancelled = new Promise<never>((_, reject) => {
          abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, {once:true});
        });
        return await Promise.race([show(parent), cancelled]);
      } finally {
        if (abort) signal.removeEventListener("abort", abort);
        try { if (!parent.isDestroyed()) parent.destroy(); }
        finally {
          const wasFront = [...parents].at(-1) === parent;
          parents.delete(parent);
          if (!this.sheetLifetime.signal.aborted) {
            const remaining = [...parents].at(-1);
            if (!remaining) this.reveal();
            else if (wasFront && !remaining.isDestroyed()) remaining.focus();
          }
        }
      }
    } finally {
      shown?.();
    }
  }
  /** A dialog or sheet counted from its opening to its end (helper-quiescence.ts): returns its end. */
  private dialogOpen(): () => void {
    return helperWork.begin("dialog");
  }
  /** Asked from outside the window (a second launch, a file from the pill): the shell comes in front. */
  reveal() {
    this.ask("helper", { action: "window.show" });
  }
  /** A card of the pill brings its chat in front; one of the deck its page too, in the chat's panel
   * (in the panel of `place`, the chat in front, for a page of a chat started under it). */
  open(from: "pill.open" | "pip.open", conversationId: string, tabId?: string, place?: string) {
    if (from === "pip.open" && tabId) this.ask("pip", { action: "page.show", conversationId, pageId: tabId, ...(place ? { place } : {}) });
    else this.ask(from === "pill.open" ? "pill" : "pip", { action: "conversation.select", conversationId });
    this.reveal();
  }
  /** A file of a chat's folder opens in a File tab of the chat in front: the shell's to open. */
  openFile(file: { cwd: string; path: string }, from?: WebContents) {
    const surface = from && this.pageOf(from);
    this.ask(surface?.id ?? "helper", { action: "file.open", cwd: file.cwd, path: file.path });
    if (!surface) this.reveal();
  }
  /** A pairing may have been saved or removed here: the shell reads the pairings again (its broker). */
  computersChanged() {
    this.say({ type: "computers.changed" });
  }
  /** «Dimentica» of `computer` about to begin: the shell closes what its window holds of it, first. */
  releaseComputer(computer: string) {
    this.say({ type: "computer.release", computer });
  }
  /** That «Dimentica» has ended, done or not: the shell lets that Computer start again if it is still paired. */
  releaseEnded(computer: string) {
    this.say({ type: "computer.release.end", computer });
  }
  /** The Computers the shell's sidebar hides, by pin, as it last said; undefined until it has (computers.ts `ComputersSidebar`). */
  hiddenComputers() {
    return this.hidden;
  }
  onHiddenComputers(listener: () => void) {
    this.hiddenHeard.add(listener);
    return () => void this.hiddenHeard.delete(listener);
  }
  /** Whether this window lists paired Computers' chats, as the shell last said (`window.computers`). */
  pairedComputers() {
    return this.paired;
  }
  onPairedComputers(listener: () => void) {
    this.pairedHeard.add(listener);
    return () => void this.pairedHeard.delete(listener);
  }
  /** Settings › Computer's «Mostra»: the shell lists that Computer again, and says the list. */
  showComputer(pin: string) {
    this.say({ type: "computer.show", computer: pin });
  }
  /** The helper quits: the agent's pointer's window and its watch go with it. */
  closePointer() {
    this.pointer?.close();
  }

  /** The deck of the agents' pages, which follows the shell's window from now on. */
  setDeck(deck: Pick<PipWindow, "follow" | "setContext" | "setNative" | "nativeShowing" | "setDock" | "setSize">) {
    this.deck = deck;
    if (this.frame) deck.follow(this.frame);
    // The shell asked for its deck before this one was there: it hears it now.
    if (this.pipNative) deck.setNative(this.nativeDeck());
  }

  /**
   * What the deck's windows are told, said to the native shell's deck (pip.ts `NativeDeck`): each
   * card without its picture, the picture (base64 JPEG) only with a number the shell has not had.
   */
  private nativeDeck(): NativeDeck {
    return {
      state: ({ dock, size, cards, cursors }) => {
        this.pipSent.clear();
        this.say({ type: "pip.state", dock, size, cards: cards.map(pipMeta), cursors });
      },
      card: (card) => this.pipCard(card),
      drop: (id) => {
        this.pipSent.delete(id);
        this.say({ type: "pip.drop", id });
      },
      cursor: (event) => this.say({ type: "pip.cursor", ...event }),
      dock: (dock) => this.say({ type: "pip.dock", dock }),
      size: (size) => this.say({ type: "pip.size", size }),
    };
  }

  /**
   * A card for the native deck. Its picture goes when its number is new to the shell and the socket
   * has room: with a backlog (the shell's input shares this socket) the marks go alone, and the
   * pictures held back follow when it drains.
   */
  private pipCard(card: PipCard) {
    if (!this.pipNative) return;
    const socket = this.socket;
    const fresh = this.pipSent.get(card.id) !== card.rev;
    const backlog = !!socket && socket.writableLength > PIP_BACKLOG;
    const image = fresh && !backlog ? pipImage(card.image) : undefined;
    if (image) this.pipSent.set(card.id, card.rev);
    this.say({ type: "pip.card", card: pipMeta(card), ...(image ? { image } : {}) });
    if (fresh && backlog && socket && !this.pipDraining) {
      this.pipDraining = true;
      socket.once("drain", () => {
        this.pipDraining = false;
        if (!this.pipNative) return;
        for (const now of this.browser?.pipCards() ?? []) if (this.pipSent.get(now.id) !== now.rev) this.pipCard(now);
      });
    }
  }
}

/** Bytes waiting on the shell's socket past which a card's picture waits for it to drain (its marks never do). */
export const PIP_BACKLOG = 1024 * 1024;
/** A card as the native deck's wire has it (contracts `pipCardMetaSchema`): everything but its picture. */
export function pipMeta(card: PipCard) {
  const { image: _picture, ...meta } = card;
  return { ...meta, title: meta.title.slice(0, 2048), url: meta.url.slice(0, 8192), ...(meta.notice !== undefined ? { notice: meta.notice.slice(0, 400) } : {}) };
}
/** A card's picture as the wire carries it: the base64 of its data URL, none for an empty one. */
export function pipImage(dataUrl: string) {
  const comma = dataUrl.startsWith("data:") ? dataUrl.indexOf(",") : -1;
  const data = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return data || undefined;
}

/** A context as the shell gives it, less the page's level of sight, which only the helper sets (`sighted`). */
export function shellContext(context: Record<string, unknown>): Record<string, unknown> {
  if (!("sight" in context)) return context;
  const { sight: _theHelpers, ...rest } = context;
  return rest;
}

/** A surface's window: nobody sees it, it takes no clicks and no focus, and it is on
 * every desktop, as the shell's window may be on any. The browser host's windows for
 * its tabs are the same. */
export const UNSEEN = {
  hasShadow: false,
  focusable: false,
  skipTaskbar: true,
  resizable: false,
  movable: false,
  minimizable: false,
  maximizable: false,
  fullscreenable: false,
  hiddenInMissionControl: true,
} as const;
/** What the options cannot say. */
export function unseen(window: BaseWindow) {
  window.setOpacity(0);
  window.setIgnoreMouseEvents(true);
  window.excludedFromShownWindowsMenu = true;
  configureAuxiliaryWindow(window);
}

/**
 * AppKit remembers the size a person last gave the open panel. As a sheet on a surface's
 * unseen window it was once left as wide as the screen and taller than what the Dock leaves
 * (1728 x 1003 on a 1728 x 1117 screen, read on 2026-11-13): standing by itself at that size
 * its buttons were under the screen's edge. A size the screen cannot hold is forgotten as
 * the helper starts (forgotten just before the panel opened, the panel still took it), and
 * the panel opens at AppKit's own.
 */
function sanePanelSize() {
  if (process.platform !== "darwin") return;
  const key = "NSNavPanelExpandedSizeForOpenMode";
  try {
    const kept = /\{\s*([\d.]+)\s*,\s*([\d.]+)\s*\}/.exec(String(systemPreferences.getUserDefault(key, "string") ?? ""));
    if (!kept) return;
    const area = screen.getPrimaryDisplay().workAreaSize;
    if (Number(kept[1]) > area.width * 0.9 || Number(kept[2]) > area.height * 0.85) systemPreferences.removeUserDefault(key);
  } catch {
    // The panel opens at whatever size it kept.
  }
}
