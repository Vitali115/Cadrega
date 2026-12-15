import { z } from "zod";
import { BROWSER_REMOTE_REFUSALS, browserHolderSchema, browserPageStateSchema, browserTargetSchema, type BrowserHolder } from "./browser-remote";

/**
 * Delivery 3, THE DOOR AND THE CHANNEL for another Computer's browser (docs/connect.md, «Il browser
 * di un altro Computer»; the shell's contract t3-guscio-disegno.md). The shapes the two Computers'
 * helpers and that Computer's core share are browser-remote.ts's (the page's state and its holder,
 * the target, the stream's messages): ONE definition each. This file is what crosses from a window
 * here to that Computer, and only that:
 *
 * - on the COMMAND session (the door, helper-table.ts, one row each with exact fields): the switch's
 *   read, the states of a chat's pages, take and release with the control generation, navigate, back,
 *   forward, reload, close, paste, «open a server of this chat», the copied text's read; the pushes of
 *   a page's state, of the switch, of a copy and of a download;
 * - on the picture's OWN session of the Connect channel (CONNECT authority `page`, as the screen's
 *   bytes have theirs): one stream per viewer, opened by the header below and checked on that
 *   Computer before any byte flows, then browser-remote.ts's stream; or one download's bytes.
 *
 * That Computer decides at each use: the pairing's trust, its switch «Browser da altri Computer» (off
 * by default, set only there), the page belonging to a chat of that Computer, and the hold where the
 * page lives (its helper). An older Computer has none of this: its door refuses every command, its
 * channel the authority.
 */

/** The CONNECT authority of a page's stream on its own session (beside `core` and `screen`). */
export const BROWSER_STREAM_AUTHORITY = "page";
/** The header that opens a page's stream: `browserPageOpenSchema` as JSON in base64url. */
export const BROWSER_STREAM_HEADER = "x-cadrega-page";
/** The path of the window's own door (that Computer's Connect client on this Mac) that opens a page's stream: an HTTP/1.1 upgrade (`Upgrade: cadrega-page`) with the door's token and `BROWSER_STREAM_HEADER`. */
export const BROWSER_DOOR_PATH = "/.cadrega-connect/page";
export const BROWSER_UPGRADE = "cadrega-page";
/** The header a refusal of a page's stream carries, with one of `BROWSER_REFUSALS`. */
export const BROWSER_STREAM_REFUSAL = "cadrega-page";
/**
 * Who asks, as the Computer's core learns it, never from the request's own fields: the paired
 * Computer's key (its pin), added by that Computer's host from the session's identity (whatever
 * arrived under that name is removed first), and the asking window's session, added by the window's
 * door (it can name only its own holds). Both make the asker of browser-remote.ts (`computer`, `window`).
 */
export const PEER_HEADER = "x-cadrega-peer";
/**
 * Delivery 4 (D3): THIS Computer's own pin, stamped by its host on every request it forwards to its
 * core, from the identity the host holds (its public fingerprint, never the key), after the client's
 * headers are filtered: never one a client sent (it is no forwarded header, mux.ts). A request that
 * did not come through the host has none. What a Bot's «Legge le chat» consent must name.
 */
export const SELF_HEADER = "x-cadrega-self";
export const WINDOW_HEADER = "x-cadrega-window";

/**
 * Pictures open at once on one Computer, all windows together, and of them at most
 * `BROWSER_STREAMS_PER_COMPUTER` for the windows of any one paired Computer (one cannot take them
 * all); downloads at once. Past them: `busy`.
 */
export const BROWSER_STREAMS_MAX = 8;
export const BROWSER_STREAMS_PER_COMPUTER = 4;
export const BROWSER_DOWNLOADS_MAX = 2;
/** «Incolla»: this window's clipboard text, at most (UTF-8 bytes): under the door's body bound. */
export const BROWSER_PASTE_MAX_BYTES = 512 * 1024;

const conversationId = z.string().min(1).max(200);
const pageId = z.string().min(1).max(200);
const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

// ── The switch («Browser da altri Computer») ─────────────────────────────────────────────────────

/** Whether that Computer lets paired Computers see and use its browser (off by default; set only there), and where it is turned on. */
export const browserAccessSchema = z.object({ allowed: z.boolean(), setOn: z.string().max(400) }).strict();
export type BrowserAccess = z.infer<typeof browserAccessSchema>;

// ── The commands (door rows; exact fields) ───────────────────────────────────────────────────────

export const browserAccessRequestSchema = z.object({ method: z.literal("browser.access") }).strict();
/** The states of one chat's pages, or of one of them (browser-remote.ts `state`). */
export const browserStateRequestSchema = z.object({ method: z.literal("browser.state"), conversationId, pageId: pageId.optional() }).strict();
/** «Prendi il controllo»: granted only if the generation is still the one the window saw and nobody else holds the page. */
export const browserTakeRequestSchema = z.object({ method: z.literal("browser.take"), conversationId, pageId, pageLife: counter, controlGeneration: counter }).strict();
/** «Rilascia»: only the asker's own hold. */
export const browserReleaseRequestSchema = z.object({ method: z.literal("browser.release"), conversationId, pageId, pageLife: counter, controlGeneration: counter }).strict();
export const browserNavigateRequestSchema = z.object({ method: z.literal("browser.navigate"), conversationId, target: browserTargetSchema.strict(), url: z.string().min(1).max(8192) }).strict();
export const browserBackRequestSchema = z.object({ method: z.literal("browser.back"), conversationId, target: browserTargetSchema.strict() }).strict();
export const browserForwardRequestSchema = z.object({ method: z.literal("browser.forward"), conversationId, target: browserTargetSchema.strict() }).strict();
export const browserReloadRequestSchema = z.object({ method: z.literal("browser.reload"), conversationId, target: browserTargetSchema.strict() }).strict();
/** «Chiudi scheda sul mini»: confirmed on the same page id. */
export const browserCloseRequestSchema = z.object({ method: z.literal("browser.close"), conversationId, target: browserTargetSchema.strict() }).strict();
/** «Incolla»: this window's clipboard text into the page it holds, as the person's paste. */
export const browserPasteRequestSchema = z
  .object({ method: z.literal("browser.paste"), conversationId, target: browserTargetSchema.strict(), text: z.string().max(BROWSER_PASTE_MAX_BYTES) })
  .strict();
/** «Apri» on a server of the chat: that Computer checks the resource is that chat's and holds that port NOW, opens `http://localhost:<port>` and nothing else, the tab held by the asker. */
export const browserOpenServerRequestSchema = z
  .object({ method: z.literal("browser.openServer"), conversationId, resourceId: z.string().min(1).max(200), port: z.number().int().min(1).max(65535), requestId: z.string().uuid() })
  .strict();
/** The text a page this window holds copied last (only to its holder; the push `browserCopied` says there is one, never the text). */
export const browserClipboardRequestSchema = z.object({ method: z.literal("browser.clipboard"), conversationId, pageId }).strict();

export const BROWSER_DOOR_COMMANDS = [
  "browser.access",
  "browser.state",
  "browser.take",
  "browser.release",
  "browser.navigate",
  "browser.back",
  "browser.forward",
  "browser.reload",
  "browser.close",
  "browser.paste",
  "browser.openServer",
  "browser.clipboard",
] as const;
/** Each command's exact schema, for the door's rows and the core. */
export const BROWSER_DOOR_SCHEMAS = {
  "browser.access": browserAccessRequestSchema,
  "browser.state": browserStateRequestSchema,
  "browser.take": browserTakeRequestSchema,
  "browser.release": browserReleaseRequestSchema,
  "browser.navigate": browserNavigateRequestSchema,
  "browser.back": browserBackRequestSchema,
  "browser.forward": browserForwardRequestSchema,
  "browser.reload": browserReloadRequestSchema,
  "browser.close": browserCloseRequestSchema,
  "browser.paste": browserPasteRequestSchema,
  "browser.openServer": browserOpenServerRequestSchema,
  "browser.clipboard": browserClipboardRequestSchema,
} as const;

// ── Answers ──────────────────────────────────────────────────────────────────────────────────────

/**
 * WHO ASKED, as the Computer that owns the page sees it (from its host's `PEER_HEADER` and the door's
 * `WINDOW_HEADER`): the window compares a holder `{kind: "remote", computer, window}` with this, as
 * returned, never with a value it computed itself («Rilascia» shows only when they are the same).
 */
export const browserYouSchema = z.object({ computer: z.string().min(1).max(200), window: z.string().min(1).max(200) }).strict();
export type BrowserYou = z.infer<typeof browserYouSchema>;
/**
 * WHO HOLDS a page, as a window elsewhere is told it (in every answer and every `browserState`):
 * `agent` and `local` as they are; a window elsewhere in full, `{kind: "remote", computer, window}`
 * (the same two values as that window's `you`), to THAT window alone; to any other window, of any
 * Computer, `{kind: "remote"}` and nothing else: «held from elsewhere», never which Computer's key
 * nor which window. A window holds a page only when the holder it is told equals its `you`.
 */
export const browserSeenHolderSchema = z.union([browserHolderSchema, z.object({ kind: z.literal("remote") }).strict()]);
export type BrowserSeenHolder = z.infer<typeof browserSeenHolderSchema>;
/** A page's state as a window elsewhere is told it: browser-remote.ts's, with the holder as above. */
export const browserSeenStateSchema = browserPageStateSchema.extend({ holder: browserSeenHolderSchema });
export type BrowserSeenState = z.infer<typeof browserSeenStateSchema>;
export const browserStatesAnswerSchema = z.object({ states: z.array(browserSeenStateSchema).max(200), you: browserYouSchema }).strict();
/** take, release, navigate, back, forward, reload, openServer (the tab made, held by the asker): the page as it is now, and who asked. */
export const browserStateAnswerSchema = z.object({ state: browserSeenStateSchema, you: browserYouSchema }).strict();
/** close, paste. */
export const browserDoneAnswerSchema = z.object({ done: z.literal(true) }).strict();
export const browserClipboardAnswerSchema = z.object({ text: z.string().nullable() }).strict();

// ── Refusals ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Why that Computer refused, in its words (the page shows them): browser-remote.ts's
 * (`off`, `gone`, `life`, `document`, `geometry`, `control`, `held`, `notHolder`, `url`, `download`),
 * and the door's own: `port` (that resource is not that chat's, or does not hold that port now),
 * `busy` (too many pictures or downloads at once), `unavailable` (its browser is not running there).
 */
export const BROWSER_REFUSALS = [...BROWSER_REMOTE_REFUSALS, "port", "busy", "unavailable"] as const;
export type BrowserRefusalCode = (typeof BROWSER_REFUSALS)[number];
export const BROWSER_REFUSAL_STATUS = 403;
export const browserRefusalSchema = z.object({ error: z.string(), browser: z.object({ code: z.enum(BROWSER_REFUSALS) }).strict() }).strict();
export type BrowserRefusalBody = z.infer<typeof browserRefusalSchema>;
/** A refusal thrown by the core: the server answers it as `browserRefusalSchema` says. */
export class BrowserRefusal extends Error {
  constructor(
    readonly code: BrowserRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = "BrowserRefusal";
  }
  body(): BrowserRefusalBody {
    return { error: this.message, browser: { code: this.code } };
  }
}

// ── Pushes on the command session ────────────────────────────────────────────────────────────────

/**
 * Pushed to windows elsewhere while the switch is on, each to its recipients: a page's state changed
 * (its close included), to every window, the holder as that window may see it (`BrowserSeenHolder`);
 * the switch changed, to every window; a page held from elsewhere copied text (the text only by
 * `browser.clipboard`) and a download of a page held from elsewhere (said by name, fetched by id),
 * each to the holding window ALONE, never to another window of its Computer or of another.
 */
export type BrowserPush =
  | { type: "browserState"; state: BrowserSeenState }
  | { type: "browserAccess"; access: BrowserAccess }
  | { type: "browserCopied"; conversationId: string; pageId: string; holder: BrowserHolder }
  | { type: "browserDownload"; conversationId: string; downloadId: string; pageId: string; name: string; size: number | null; done: boolean; holder: BrowserHolder };
export const browserPushSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("browserState"), state: browserSeenStateSchema }),
  z.object({ type: z.literal("browserAccess"), access: browserAccessSchema }),
  z.object({ type: z.literal("browserCopied"), conversationId, pageId, holder: browserHolderSchema }),
  z.object({ type: z.literal("browserDownload"), conversationId, downloadId: z.string().min(1).max(200), pageId, name: z.string().max(1024), size: z.number().int().nonnegative().nullable(), done: z.boolean(), holder: browserHolderSchema }),
]);

// ── The page's own session ───────────────────────────────────────────────────────────────────────

/**
 * What opens a stream on the page's own session (`BROWSER_STREAM_HEADER`): a picture of one page for
 * this window, at the size it shows (then browser-remote.ts's stream, both ways); or one download's
 * bytes (answered with its name and length, then the bytes, at most browser-remote.ts's
 * `BROWSER_DOWNLOAD_MAX`).
 */
export const browserPageOpenSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("picture"),
      stream: z.string().uuid(),
      conversationId,
      pageId,
      pageLife: counter,
      width: z.number().int().positive().max(8192),
      height: z.number().int().positive().max(8192),
    })
    .strict(),
  z.object({ mode: z.literal("download"), stream: z.string().uuid(), conversationId, pageId, downloadId: z.string().min(1).max(200) }).strict(),
]);
export type BrowserPageOpen = z.infer<typeof browserPageOpenSchema>;
/** A download's answer on its stream: its name (RFC 5987 percent-encoding) and length. */
export const BROWSER_DOWNLOAD_NAME_HEADER = "x-cadrega-download-name";
/** Its length in bytes, on the channel (an HTTP/2 CONNECT answer carries no content-length); the window's door says it as `content-length`. */
export const BROWSER_DOWNLOAD_LENGTH_HEADER = "x-cadrega-download-length";

export const encodePageOpen = (open: BrowserPageOpen) => Buffer.from(JSON.stringify(open), "utf8").toString("base64url");
export function decodePageOpen(header: unknown): BrowserPageOpen | null {
  if (typeof header !== "string" || header.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(header)) return null;
  try {
    const parsed = browserPageOpenSchema.safeParse(JSON.parse(Buffer.from(header, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
