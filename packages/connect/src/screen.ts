import { constants, type Http2Stream } from "node:http2";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { ScreenEnd as ContractEnd } from "../../contracts/src/computers";
import { resetSocket } from "./mux";

/**
 * The screen of a Computer (docs/connect.md, «Lo schermo di un Computer»): a byte stream to that
 * Computer's own screen service, macOS's Screen Sharing (VNC/RFB), carried inside Connect's sealed
 * channel. What both ends share is here: the stream's name, why it can be refused, what the viewing
 * process says, and the one way two byte streams are joined and ended.
 *
 * The door is «a byte stream to that Computer's screen service», never «Apple's viewer»: a later
 * user of it (an agent that sees and drives that desktop) will come through the same door under a
 * consent of its own. Nothing is built for it here.
 */

/**
 * The `:authority` of the ONE stream kind reserved to the screen: an HTTP/2 CONNECT stream that the
 * host pipes to one fixed place, the Computer's own screen service on 127.0.0.1:5900
 * (screen-service.ts). The far side never names a host or a port: this name is all it says.
 *
 * Additive to the channel (mux.ts PROTOCOL_VERSION stays 2): a host of before answers a CONNECT
 * with another authority 403 with no SCREEN_REFUSAL header, which the viewer reads as «the
 * Computer's Cadrega does not know how» (`unsupported`).
 */
export const SCREEN_AUTHORITY = "screen";
export const SCREEN_CONNECTIONS = { live: 2, total: 16 } as const;
/** An authenticated host's GOAWAY for an explicit stop, including between two screen streams. */
export const SCREEN_STOPPED = Buffer.from("cadrega-screen-stopped");
export const SCREEN_IDLE = Buffer.from("cadrega-screen-idle");
/** The header a host's refusal of a screen stream carries, with one of HOST_REFUSALS. */
export const SCREEN_REFUSAL = "cadrega-screen";
/** With `later`: in how many seconds (rounded up) that Mac may open this Computer's screen again (HTTP's own header). */
export const SCREEN_RETRY = "retry-after";
/** The seconds a `later` may say: a whole number, 1 to an hour; anything else is not read. */
export const retrySeconds = (value: unknown): number | undefined => {
  const n = typeof value === "string" && /^\d{1,4}$/.test(value) ? Number(value) : typeof value === "number" ? value : NaN;
  return Number.isInteger(n) && n >= 1 && n <= 3600 ? n : undefined;
};

/**
 * Why a Computer's host refuses a screen stream, said in SCREEN_REFUSAL. `later`: an attempt inside
 * the floor between two openings from the same Mac (screen-door.ts `SCREEN_FLOOR`), with the seconds
 * left in SCREEN_RETRY; a viewer of before, which does not know it, says its generic words.
 */
export const HOST_REFUSALS = ["off", "busy", "no-service", "not-apple", "unverified", "closing", "later"] as const;
export type HostRefusal = (typeof HOST_REFUSALS)[number];
export const hostRefusalOf = (value: unknown): HostRefusal | undefined => (HOST_REFUSALS as readonly unknown[]).includes(value) ? (value as HostRefusal) : undefined;

/**
 * How a viewing ends, as the viewing process says it (`closed`): a host's refusal (HOST_REFUSALS),
 * or one of these. `unsupported`: the Computer's host does not know the screen stream; `unreachable`:
 * no channel to the Computer; `key`: the Computer's key is not the one paired; `no-viewer`: Screen
 * Sharing did not connect in time; `not-reconnected`: its connections ended and it did not return; `not-viewer`: what connected was not Apple's Screen Sharing;
 * `viewer-unverified`: who connected could not be verified;
 * `closed`: closed here (Chiudi, the life line, a signal); `ended`: one end ended the stream (the
 * viewer disconnected, or the screen service); `stopped`: the Computer cut it (its consent went, this
 * Mac was removed, its page's «Interrompi», its host closing); `lost`: the channel was lost.
 */
export const SCREEN_ENDS = [...HOST_REFUSALS, "unsupported", "unreachable", "key", "no-viewer", "not-reconnected", "not-viewer", "viewer-unverified", "closed", "ended", "stopped", "lost", "error"] as const;
export type ScreenEnd = (typeof SCREEN_ENDS)[number];
/** The page's words (contracts/src/computers.ts `screenEndSay`) know every end, and no other. */
const sameEnds: [ScreenEnd, ContractEnd] extends [ContractEnd, ScreenEnd] ? true : false = true;
void sameEnds;

/**
 * What the viewing process (`connect.mjs screen`) says on its stdout, one line each, a fixed prefix
 * and one JSON object, and nothing else there (its free text goes to stderr):
 * - `ready`: the local listener at `port` on 127.0.0.1 waits for Screen Sharing;
 * - `active`: there is a verified connection carrying the screen;
 * - `waiting`: no verified connection remains, and the listener is still open;
 * - `closed`: the end, with why (and, for `later`, `after`: the seconds the Computer said). The
 *   process exits right after.
 */
export const SCREEN_EVENT_PREFIX = "screen-event ";
export type ScreenEvent = { kind: "ready"; port: number } | { kind: "active" | "waiting" } | { kind: "closed"; why: ScreenEnd; after?: number };
export const screenEventLine = (event: ScreenEvent) => SCREEN_EVENT_PREFIX + JSON.stringify(event) + "\n";

/** An event read from a line of the viewing process, in exactly a form it writes, or nothing. */
export function readScreenEvent(line: string): ScreenEvent | undefined {
  if (!line.startsWith(SCREEN_EVENT_PREFIX) || line.length > 512) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(line.slice(SCREEN_EVENT_PREFIX.length));
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const event = value as { kind?: unknown; port?: unknown; why?: unknown; after?: unknown };
  const keys = Object.keys(event).sort().join(",");
  if (event.kind === "closed" && keys === "after,kind,why" && event.why === "later" && retrySeconds(event.after) === event.after) return { kind: "closed", why: "later", after: event.after as number };
  if (event.kind === "ready" && keys === "kind,port" && Number.isInteger(event.port) && (event.port as number) > 0 && (event.port as number) < 65536) return { kind: "ready", port: event.port as number };
  if ((event.kind === "active" || event.kind === "waiting") && keys === "kind") return { kind: event.kind };
  if (event.kind === "closed" && keys === "kind,why" && (SCREEN_ENDS as readonly unknown[]).includes(event.why)) return { kind: "closed", why: event.why as ScreenEnd };
  return undefined;
}

/**
 * An HTTP/2 stream ended now, whatever state it is in. Once both END_STREAMs have crossed, Node marks
 * a stream «closed» and waits for its readable «end» before destroying it; a stream whose reader has
 * gone (a pipe to a socket that closed) never reaches that end, so it would never emit «close», and
 * `close(code)` on a stream already marked closed does nothing (seen on Node 24.18). Such a stream is
 * destroyed directly; an open one is reset with CANCEL.
 */
export function closeStreamNow(stream: Http2Stream) {
  if (stream.destroyed) return;
  if (stream.closed) stream.destroy();
  else stream.close(constants.NGHTTP2_CANCEL);
}

/** The «close» event of a stream or socket, listened for from the moment it is called: for an HTTP/2 stream `closed` is a flag set long before. */
export const closeOf = (thing: { once(event: "close", listener: () => void): unknown }) => new Promise<void>((resolve) => thing.once("close", () => resolve()));

/** How long, once one end ended, the other has to end too before both are destroyed. */
export const CLOSE_GRACE_MS = 2000;

/**
 * Two byte streams joined both ways, with back-pressure each way (`pipe`: a side that cannot take
 * more pauses the other), and ONE end (docs/connect.md: an end or an error on any hop ends all of
 * this pair, both ways, once). An end on either side ends the other's writing, so what was already
 * written still goes (a screen service's last word: a wrong password's reason); an error, or a close
 * without an end, destroys both at once. Both are destroyed at the latest `grace` ms after the first
 * end: nothing stays half open. `ended` resolves once both have closed; `end()` ends them from
 * outside (`hard`: destroyed now).
 */
export function splice(a: Duplex, b: Duplex, options: { grace?: number; onEnd?: (how: "end" | "cut") => void } = {}) {
  let first: "end" | "cut" | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = 0;
  let done!: () => void;
  const ended = new Promise<void>((resolve) => (done = resolve));
  const destroy = (side: Duplex) => {
    if (side.destroyed) return;
    if ("rstCode" in side) closeStreamNow(side as unknown as Http2Stream);
    else if ("resetAndDestroy" in side) resetSocket(side as Socket);
    else side.destroy();
  };
  const hard = () => {
    clearTimeout(timer);
    timer = undefined;
    destroy(a);
    destroy(b);
  };
  const end = (how: "end" | "cut") => {
    if (!first) {
      first = how;
      options.onEnd?.(how);
    }
    if (how === "cut") return hard();
    for (const side of [a, b]) if (!side.writableEnded && !side.destroyed) side.end();
    if (!timer && closed < 2) {
      timer = setTimeout(hard, options.grace ?? CLOSE_GRACE_MS);
      timer.unref?.();
    }
  };
  for (const side of [a, b]) {
    side.on("error", () => end("cut"));
    side.once("end", () => end("end"));
    side.once("close", () => {
      if (!side.readableEnded) end("cut");
      if (++closed === 2) {
        clearTimeout(timer);
        timer = undefined;
        done();
      }
    });
  }
  a.pipe(b, { end: false });
  b.pipe(a, { end: false });
  return { ended, end: (hardly = true) => end(hardly ? "cut" : "end") };
}
