import { z } from "zod";
import { COMPUTER_ID } from "./projects";

/**
 * Delivery 3, THE BROWSER OF A COMPUTER SEEN AND USED FROM A WINDOW ELSEWHERE: the Computer's own
 * helper (apps/desktop: its BrowserHost owns the pages) is the source; its core is the road (the
 * door, the picture's own session of the Connect channel, the switch's check at every use). This
 * file is the contract between the two on that Computer (the helper↔core link), in the names of the
 * shell's contract (t3-guscio-disegno.md): the state of one tab, who holds it, the target every
 * input and command names, the commands with their refusals, and the stream of one tab for one
 * viewer (frames out, acks and input in).
 *
 * Two roads on that Computer:
 * - COMMANDS and STATE on the desktop link (packages/shared desktop-link.ts, beside `browser.request`):
 *   `browser.remote` requests answered by `browser.remoteReply`, and the helper's
 *   `browser.pageState` pushes;
 * - THE PICTURE on its OWN local socket the helper serves (one connection per viewer, opened by the
 *   core after its checks and spliced by it to the channel's own session): length-prefixed binary
 *   messages, never on the link that carries commands, so a frame never sits before a keystroke.
 *
 * Nothing here is ever offered while the Computer's switch «Browser da altri Computer» is off.
 */

/** A paired Computer's key, and the session of one of its windows (the core gives both). */
const computer = z.string().regex(COMPUTER_ID);
const windowSession = z.string().min(1).max(200);
const pageId = z.string().min(1).max(200);
const counter = z.number().int().nonnegative();

/**
 * WHO HOLDS a page (the shell's contract §7: `agent | local | remote(pin, windowSession)`):
 * - `agent`: nobody: the page is the agents' (a run may be bound to its chat or not);
 * - `local`: the person at this Computer (as today: the first click, the quiet timers, «Tienila»,
 *   «Restituisci all'agente»);
 * - `remote`: the person at a window elsewhere, explicitly («Prendi il controllo»), with no quiet
 *   timer, until «Rilascia», a new run in that chat, the switch off, or that window gone longer
 *   than `BROWSER_REMOTE_GRACE_MS`.
 * Each holder gives back only its own hold.
 */
export const browserHolderSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("agent") }),
  z.object({ kind: z.literal("local") }),
  z.object({ kind: z.literal("remote"), computer, window: windowSession }),
]);
export type BrowserHolder = z.infer<typeof browserHolderSchema>;

/** A window elsewhere gone (its command session closed) this long gives its hold back. */
export const BROWSER_REMOTE_GRACE_MS = 30_000;

/**
 * WHERE an input or a command was aimed (the shell's `browserTarget`, less this window's own
 * `exposure`): the live page, its life (a page made again for the same id is another life), the
 * document (a new one at every main-frame navigation, history included), the geometry (the CSS
 * viewport's size and scale, THIS Computer's: a viewer's size changes only the picture) and the
 * control generation (a new one at every change of holder). Anything named for another is stale:
 * dropped and said, never applied to what the page became.
 */
export const browserTargetSchema = z.object({
  pageId,
  pageLife: counter,
  document: counter,
  geometry: counter,
  controlGeneration: counter,
});
export type BrowserTarget = z.infer<typeof browserTargetSchema>;

/**
 * THE STATE of one tab (the shell's `browser.state`, less `owner`, `watch` and the row's `id`, which
 * the shell maps from the workspace): its page and life, its chat, document and geometry with the
 * CSS viewport, back, forward, loading, WHO HOLDS IT and the control generation, the local hold's
 * words as today (`held`, `takenOver`), and whether an agent is really waiting for the page.
 */
export const browserPageStateSchema = z.object({
  pageId,
  pageLife: counter,
  conversationId: z.string().min(1).max(200),
  url: z.string().max(8192),
  title: z.string().max(200),
  document: counter,
  geometry: counter,
  viewport: z.object({ width: z.number().positive(), height: z.number().positive(), scale: z.number().positive() }),
  controlGeneration: counter,
  holder: browserHolderSchema,
  /** The local hold as the mini's own bar says it (`until`: its quiet end, ms since the epoch; `field`: a field typed in). */
  held: z.object({ until: z.number().optional(), field: z.boolean().optional() }).nullable(),
  takenOver: z.boolean(),
  /** An agent's command is waiting for this page now (observed on this Computer). */
  agentWaiting: z.boolean(),
  back: z.boolean(),
  forward: z.boolean(),
  loading: z.boolean(),
  /** Gone: the page closed (the last state of that life). */
  closed: z.boolean().optional(),
});
export type BrowserPageState = z.infer<typeof browserPageStateSchema>;

/** The window elsewhere that asks (the core names it; never the page's own word). */
const asker = { computer, window: windowSession };

/**
 * The COMMANDS the core sends the helper for a window elsewhere, once its own checks passed (the
 * pairing, the switch, the tab belonging to a chat of this Computer). Each names who asks; those
 * that act on a page name its target and need its hold (but `take`).
 */
export const browserRemoteOpSchema = z.discriminatedUnion("op", [
  /** The states of one chat's pages (all its live pages), or of one page. */
  z.object({ op: z.literal("state"), conversationId: z.string().min(1).max(200), pageId: pageId.optional() }),
  /** «Prendi il controllo»: granted only if the control generation is still the one the window saw and no other window holds it. */
  z.object({ op: z.literal("take"), ...asker, pageId, pageLife: counter, controlGeneration: counter }),
  /** «Rilascia»: only the asker's own hold. */
  z.object({ op: z.literal("release"), ...asker, pageId, pageLife: counter, controlGeneration: counter }),
  z.object({ op: z.literal("navigate"), ...asker, target: browserTargetSchema, url: z.string().min(1).max(8192) }),
  z.object({ op: z.literal("back"), ...asker, target: browserTargetSchema }),
  z.object({ op: z.literal("forward"), ...asker, target: browserTargetSchema }),
  z.object({ op: z.literal("reload"), ...asker, target: browserTargetSchema }),
  /** «Chiudi scheda sul mini»: confirmed on the same page id. */
  z.object({ op: z.literal("close"), ...asker, target: browserTargetSchema }),
  /** Paste: this window's clipboard text into the page, as the person's paste (text only). */
  z.object({ op: z.literal("paste"), ...asker, target: browserTargetSchema, text: z.string().max(1_000_000) }),
  /**
   * «Apri» a server of this chat: the core checked the resource and the port NOW; the helper opens
   * `http://localhost:<port>` and nothing else, in a tab of that chat already held by the asker,
   * WITHOUT moving this Computer's own panel forward.
   */
  z.object({ op: z.literal("open"), ...asker, conversationId: z.string().min(1).max(200), port: z.number().int().min(1).max(65535), requestId: z.string().min(1).max(200) }),
  /** A download of a page the asker holds: where it is, for the core to send (bounded by it). */
  z.object({ op: z.literal("download"), ...asker, downloadId: z.string().min(1).max(200) }),
  /** The asker's window is gone (its command session closed): its holds go after the grace unless it comes back. */
  z.object({ op: z.literal("gone"), ...asker }),
  z.object({ op: z.literal("back.window"), ...asker }),
]);
export type BrowserRemoteOp = z.infer<typeof browserRemoteOpSchema>;

/** Why a command or an input was not done (said to the window in its words, nothing done). */
export const BROWSER_REMOTE_REFUSALS = [
  /** The switch «Browser da altri Computer» is off on this Computer. */
  "off",
  /** No such page now (closed), or not a page of that chat. */
  "gone",
  /** The page was made again (another life) since. */
  "life",
  /** Another document since (a navigation, history included). */
  "document",
  /** The viewport changed since. */
  "geometry",
  /** The control changed since (the generation the window saw is old). */
  "control",
  /** Another holder has the page (the person at this Computer, or another window). */
  "held",
  /** The asker does not hold the page (a command that needs the hold). */
  "notHolder",
  /** «Apri»: not `http://localhost:<port>`, or a port out of range. */
  "url",
  /** A download over the bound, or not of a page the asker holds. */
  "download",
  /**
   * A replacement (`compose` or `commit` with `replace`) whose field is no longer the focused one, or
   * whose range no longer holds the text it named (`was`): nothing applied, never an insertion at the
   * caret in its stead.
   */
  "field",
] as const;
export type BrowserRemoteRefusal = (typeof BROWSER_REMOTE_REFUSALS)[number];

/** On the desktop link: a request of the core, and the helper's answer. */
export const browserRemoteRequestSchema = z.object({ type: z.literal("browser.remote"), id: z.string().min(1).max(100), request: browserRemoteOpSchema });
export type BrowserRemoteRequest = z.infer<typeof browserRemoteRequestSchema>;
export type BrowserRemoteReply =
  | { type: "browser.remoteReply"; id: string; result: BrowserRemoteResult }
  | { type: "browser.remoteReply"; id: string; refused: BrowserRemoteRefusal; error: string };
export type BrowserRemoteResult =
  /** `state`: the pages asked for. */
  | { states: BrowserPageState[] }
  /** `take`, `release`, a navigation, `open`: the page as it is now (`open`: the tab made, held by the asker). */
  | { state: BrowserPageState }
  /** `close`, `paste`, `gone`, `back.window`. */
  | { done: true }
  /** `download`: where it is on this Computer, for the core to read (bounded by `BROWSER_DOWNLOAD_MAX`). */
  | { download: { name: string; size: number; path: string; mime: string | null } };

/** On the desktop link, from the helper: a page's state changed (also its close), and a download said. */
export type BrowserRemotePush =
  | { type: "browser.pageState"; state: BrowserPageState }
  /** A download of a page held from elsewhere: said to that holder by name (fetched by id). */
  | { type: "browser.download"; downloadId: string; pageId: string; name: string; size: number | null; done: boolean; holder: BrowserHolder }
  /** Text the page copied or the person cut while a window elsewhere holds it: offered to that window's clipboard. */
  | { type: "browser.copied"; pageId: string; text: string; holder: BrowserHolder }
  /** Where the helper serves the pictures (a local socket and its token), at each link up. */
  | { type: "browser.streams"; socket: string; token: string }
  /** The switch «Browser da altri Computer» was written by this Computer's own Settings: the core reads it again (it still reads it at every use). */
  | { type: "connect.browser" };

/** A download fetched from elsewhere is at most this many bytes (said when over). */
export const BROWSER_DOWNLOAD_MAX = 200 * 1024 * 1024;

// ---- THE STREAM of one tab for one viewer (the helper's local socket, spliced by the core) ----

/**
 * One message on the stream: a 4-byte big-endian length, then a 1-byte kind, then its payload:
 * kind 1 a JSON message (`BrowserStreamOut` from the helper, `BrowserStreamIn` from the viewer);
 * kind 2 a FRAME: a 4-byte big-endian header length, the header (JSON `BrowserFrameHeader`), the
 * JPEG's bytes. A frame and its header fit in `BROWSER_STREAM_MAX_MESSAGE` (the relay's frame is
 * 1 MiB): a picture is made smaller to fit, never dropped in silence.
 */
export const BROWSER_STREAM_JSON = 1;
export const BROWSER_STREAM_FRAME = 2;
export const BROWSER_STREAM_MAX_MESSAGE = 1024 * 1024 - 1024;

/** The first message the core writes on a stream it opened (a JSON line, then the binary messages). */
export const browserStreamOpenSchema = z.object({
  token: z.string().min(1).max(200),
  ...asker,
  /** The stream's id for this viewer (the shell's `stream`). */
  stream: z.string().min(1).max(200),
  pageId,
  pageLife: counter,
  /** The size the viewer shows the picture at, in its device pixels (capped by the helper). */
  width: z.number().int().positive().max(8192),
  height: z.number().int().positive().max(8192),
});
export type BrowserStreamOpen = z.infer<typeof browserStreamOpenSchema>;

/** A frame's header: what the picture shows, for the viewer to draw and to aim. */
export interface BrowserFrameHeader {
  stream: string;
  frameId: number;
  pageId: string;
  pageLife: number;
  document: number;
  geometry: number;
  /** The page's CSS viewport and the picture's size in pixels. */
  css: { width: number; height: number };
  image: { width: number; height: number };
  /** The agent's cursor on this document, in CSS pixels, for the viewer to draw; null when hidden. */
  cursor: { x: number; y: number } | null;
}

/**
 * A rectangle of the page, in this Computer's CSS viewport pixels (those of the frame header's `css`):
 * where the viewer draws a caret or a composition's characters over the picture.
 */
export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What of a field's text crosses at most, in UTF-16 code units, around its selection. */
export const BROWSER_FIELD_TEXT_MAX = 8000;

/**
 * The field being written in on the held page (the page's own reading, as this Computer's shell reads
 * a field for its text input: apps/desktop/shell-input.ts). Offsets in UTF-16 code units, as macOS's
 * text input counts; the text a cut of the field around its selection, from `offset`, at most
 * `BROWSER_FIELD_TEXT_MAX` units (a field longer than that crosses only that window of it, centred on
 * the caret). A PASSWORD field (an input of type password) is named, its text NEVER crosses: `text`
 * is "", `offset` 0, `secret` true; the selection and the caret still do.
 */
export interface BrowserField {
  /** The field's number on this document (the helper's own, stable while the element lives): what a replacement names as `field`. */
  element: number;
  text: string;
  offset: number;
  start: number;
  end: number;
  backward: boolean;
  caret: BrowserRect | null;
  secret?: true;
}

/** From the helper on a stream, besides frames. */
export type BrowserStreamOut =
  /**
   * The stream ended (the page closed, the switch off, the viewer gone, replaced by its own stream
   * again, or `overrun`: more than the helper's bound of its messages waiting their turn, moves
   * merged, nothing of what waited applied): nothing more comes.
   */
  | { t: "end"; reason: "closed" | "off" | "gone" | "replaced" | "overrun" }
  /** An input not applied: stale, or not the holder's (`seq` its own). */
  | { t: "dropped"; seq: number; refused: BrowserRemoteRefusal }
  /**
   * The page asked for a file (Page.fileChooserOpened) while a window elsewhere holds it: no dialog
   * opened here, nothing chosen; said to every stream of the HOLDER's window on that page (never to a
   * window that only watches), so its page can say «Scegli il file sul mini» (the first cut: the
   * person at this Computer chooses it by pressing the page's control here, which takes the page
   * back). `multiple`: the page asked for several files.
   */
  | { t: "chooser"; multiple?: boolean }
  /**
   * The held page's focused field, its text or its selection changed, or an input of this stream was
   * applied: said to the HOLDER's streams only (a window that only watches never gets a field). `applied`:
   * the seq of this stream's last input applied when the field was read (-1: none yet), so the viewer
   * knows which of its own inputs the field already shows. `field` null: no field has the focus.
   */
  | { t: "field"; document: number; geometry: number; applied: number; field: BrowserField | null }
  /**
   * The answer to the viewer's `caret` ask: the caret's rectangle now (null: no field, or not the
   * holder), and with a composition, where each of its code units is drawn (`chars`, `length` of them).
   */
  | { t: "caret"; ask: number; rect: BrowserRect | null; chars?: BrowserRect[] }
  /**
   * The trail of the page's copies on this Computer, COUNTS ONLY (never a text), since this stream's
   * page began to be streamed: said to the HOLDER's streams when one changes (and once as a stream of
   * the holder opens), so a window can tell where a copy stopped:
   * - `installed`: documents of the page the copy watch was set in (0: never set, so nothing is heard);
   * - `heard`: trusted copies or cuts the watch reported;
   * - `read`: reads of this Computer's pasteboard that answered (fewer than asked: a read that hangs);
   * - `matched`: copies the pasteboard was found holding;
   * - `offered`: copies pushed to the core for the holder (the core then says `browserCopied`).
   */
  | { t: "copyTrail"; installed: number; heard: number; read: number; matched: number; offered: number };

/**
 * The editing commands a key may carry to this Computer's page (macOS's key-binding selectors, as
 * Chromium names them): moves of the caret, the selection and the view, deletes, select all, a new
 * line (also ignoring a field editor), a tab, a back tab, transpose, cancel, undo and redo (the native
 * shell's keys::chord sends 32 of them; Tab and Return go as plain keys). Compared without regard to case; any other is taken
 * off the key (the key itself still goes): NEVER a paste, a copy or a cut in any spelling («paste»,
 * «Paste», «pasteAndMatchStyle»…), which would run on THIS Computer's clipboard (the reading of 24 Nov,
 * LB-2). Copy and cut go only by the `edit` input, a paste only with the holder's own text.
 */
export const BROWSER_KEY_COMMANDS = [
  // Moves of the caret.
  "moveForward", "moveBackward", "moveLeft", "moveRight", "moveUp", "moveDown",
  "moveWordForward", "moveWordBackward", "moveWordLeft", "moveWordRight",
  "moveToBeginningOfLine", "moveToEndOfLine", "moveToLeftEndOfLine", "moveToRightEndOfLine",
  "moveToBeginningOfParagraph", "moveToEndOfParagraph", "moveParagraphForward", "moveParagraphBackward",
  "moveToBeginningOfDocument", "moveToEndOfDocument", "pageUp", "pageDown",
  // Moves of the selection.
  "moveForwardAndModifySelection", "moveBackwardAndModifySelection", "moveLeftAndModifySelection", "moveRightAndModifySelection",
  "moveUpAndModifySelection", "moveDownAndModifySelection",
  "moveWordForwardAndModifySelection", "moveWordBackwardAndModifySelection", "moveWordLeftAndModifySelection", "moveWordRightAndModifySelection",
  "moveToBeginningOfLineAndModifySelection", "moveToEndOfLineAndModifySelection",
  "moveToLeftEndOfLineAndModifySelection", "moveToRightEndOfLineAndModifySelection",
  "moveToBeginningOfParagraphAndModifySelection", "moveToEndOfParagraphAndModifySelection",
  "moveParagraphForwardAndModifySelection", "moveParagraphBackwardAndModifySelection",
  "moveToBeginningOfDocumentAndModifySelection", "moveToEndOfDocumentAndModifySelection",
  "pageUpAndModifySelection", "pageDownAndModifySelection",
  // Moves of the view.
  "scrollPageUp", "scrollPageDown", "scrollLineUp", "scrollLineDown", "scrollToBeginningOfDocument", "scrollToEndOfDocument",
  // Deletes.
  "deleteForward", "deleteBackward", "deleteBackwardByDecomposingPreviousCharacter", "deleteWordForward", "deleteWordBackward",
  "deleteToBeginningOfLine", "deleteToEndOfLine", "deleteToBeginningOfParagraph", "deleteToEndOfParagraph",
  // The rest: what edits only the page's own text (never yank: it inserts from a kill ring whose
  // origin nobody can vouch for, text another may have killed in that renderer).
  "selectAll", "insertNewline", "insertNewlineIgnoringFieldEditor", "insertTab", "insertBacktab", "transpose",
  "cancelOperation", "cancel", "undo", "redo",
] as const;
const KEY_COMMANDS = new Map<string, string>(BROWSER_KEY_COMMANDS.map((c) => [c.toLowerCase(), c]));
/** A key's command as this Computer allows it (its own spelling), or null: compared without regard to case. */
export function browserKeyCommand(name: string): string | null {
  return KEY_COMMANDS.get(name.toLowerCase()) ?? null;
}
/** A key's commands, only the allowed ones, each once. */
export function browserKeyCommands(names: readonly string[]): string[] {
  return [...new Set(names.map(browserKeyCommand).filter((c): c is string => c !== null))];
}

/**
 * A composition or a commit that REPLACES a range of the field (an input method's reconversion, a
 * correction) rather than the selection: applied only if the focused element is still `field` and the
 * range [start, end) still holds `was`, checked and replaced in one step; else dropped, `field`.
 */
const replacement = {
  replace: z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]).refine(([a, b]) => a <= b).optional(),
  field: z.number().int().positive().optional(),
  was: z.string().max(BROWSER_FIELD_TEXT_MAX).optional(),
};

/** An input of the holder, as the shell's envelopes carry it, in the mini's CSS pixels. */
export const browserInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("mouse"),
    type: z.enum(["mouseDown", "mouseUp", "mouseMove"]),
    x: z.number(),
    y: z.number(),
    button: z.enum(["left", "middle", "right", "none"]),
    clickCount: z.number().int().min(0).max(3),
    modifiers: z.array(z.enum(["shift", "control", "alt", "meta"])).max(4),
  }),
  z.object({
    kind: z.literal("wheel"),
    x: z.number(),
    y: z.number(),
    deltaX: z.number(),
    deltaY: z.number(),
    /** The gesture's phase and its inertia (a wheel's start binds what follows). */
    phase: z.enum(["began", "changed", "ended", "momentum", "none"]),
    modifiers: z.array(z.enum(["shift", "control", "alt", "meta"])).max(4),
  }),
  z.object({
    kind: z.literal("key"),
    type: z.enum(["keyDown", "keyUp"]),
    key: z.string().max(40),
    code: z.string().max(40),
    keyCode: z.number().int().min(0).max(1023),
    modifiers: z.array(z.enum(["shift", "control", "alt", "meta"])).max(4),
    /** The editing commands the key means (`selectAll`, `deleteBackward`…), as today's `surface.key`: only those of `BROWSER_KEY_COMMANDS` are kept. */
    commands: z.array(z.string().max(60)).max(8).transform(browserKeyCommands),
  }),
  z.object({ kind: z.literal("text"), text: z.string().min(1).max(10_000) }),
  z.object({ kind: z.literal("compose"), text: z.string().max(1000), start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), ...replacement }),
  z.object({ kind: z.literal("commit"), text: z.string().max(10_000), ...replacement }),
  z.object({ kind: z.literal("edit"), command: z.enum(["undo", "redo", "cut", "copy", "paste", "selectAll", "delete"]) }),
]);
export type BrowserInput = z.infer<typeof browserInputSchema>;

/** From the viewer on a stream. */
export const browserStreamInSchema = z.discriminatedUnion("t", [
  /** The frame was drawn: the next may come (one in flight per viewer). */
  z.object({ t: z.literal("ack"), frameId: z.number().int().nonnegative() }),
  /** The size the viewer shows the picture at now. */
  z.object({ t: z.literal("size"), width: z.number().int().positive().max(8192), height: z.number().int().positive().max(8192) }),
  /** The holder's input on this tab, aimed in `target`, numbered by the viewer. */
  z.object({ t: z.literal("input"), seq: z.number().int().nonnegative(), target: browserTargetSchema, input: browserInputSchema }),
  /**
   * Where the caret is now (`ask`: the viewer's own number, said back), and with a composition under
   * way, where each of its `length` code units is drawn, the caret `caret` units into it: macOS's
   * firstRect for the input method's window. Answered after the inputs sent before it.
   */
  z.object({
    t: z.literal("caret"),
    ask: z.number().int().nonnegative(),
    composition: z.object({ length: z.number().int().nonnegative().max(1000), caret: z.number().int().nonnegative().max(1000) }).optional(),
  }),
]);
export type BrowserStreamIn = z.infer<typeof browserStreamInSchema>;

/** The longest side of a picture sent, whatever the viewer asks; the JPEG's quality. */
export const BROWSER_FRAME_MAX_SIDE = 2560;
export const BROWSER_FRAME_QUALITY = 70;
