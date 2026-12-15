import type { IncomingHttpHeaders, OutgoingHttpHeaders } from "node:http";
import { constants, type Http2Session, type Http2Stream, type IncomingHttpHeaders as Http2Headers } from "node:http2";
import type { Socket } from "node:net";
import type { Writable } from "node:stream";

/**
 * The host's own paths: never forwarded by a client, whatever their spelling, and never sent
 * to the core by a host. The hello, which holds the core's token, is answered only for the
 * `:authority` below, which a client's forwarding never sets (it always sets the core's host):
 * no local process on the client's computer can ask for it through the client.
 */
export const HOST_PREFIX = "/.cadrega-connect";
export const HELLO_PATH = "/.cadrega-connect/v1/hello";
export const HELLO_AUTHORITY = "cadrega-connect";
/**
 * The direct road's catalogue (docs/connect.md, «La strada diretta»): asked only by a client whose
 * host's hello says `direct-v1`, with the hello's authority, inside an authenticated channel; the
 * private addresses this host listens on, for the asking computer's own pin, and that pairing's secret.
 */
export const DIRECT_PATH = "/.cadrega-connect/v1/direct";
/** What a host of this build says it can do, in its hello: an earlier client ignores it, an earlier host says nothing. */
export const HOST_CAPABILITIES = ["direct-v1"] as const;
/** The only `:authority` a CONNECT stream may name: the host pipes it to its core, and nowhere else. */
export const TUNNEL_AUTHORITY = "core";
/**
 * 2: the host puts the remote credential on every request itself and its hello names no token; the
 * client checks a secret of its own before it forwards anything (GPT-6.2 Astra's R1). Each side
 * refuses the other below this version: an earlier client left the page's token to the core, which
 * with a host that always puts a valid bearer would hand any process of that Mac the window's powers.
 */
export const PROTOCOL_VERSION = 2;
/** The header every request of a client carries, with PROTOCOL_VERSION: the host refuses one without it. */
export const CLIENT_MARK = "cadrega-connect-client";
/**
 * Delivery 4: on a refusal of the host's OWN (never on what its core answers, which the host strips
 * of it), which rule refused, for the asking link to say: `untrusted` (this Mac is not in that
 * Computer's trust list: not paired there), `session` (a session's kind rule), `protocol` (another
 * Connect protocol), `core` (its core not there, not proven, or restarted). An older host sends none.
 */
export const REFUSAL_HEADER = "cadrega-connect-refusal";
export type HostRefusal = "untrusted" | "session" | "protocol" | "core";

/**
 * A large stream window (HTTP/2's 64 KiB would cap a download at 64 KiB per round trip), and
 * stated limits: streams a peer may open at once, and memory a session may hold (MB).
 */
export const SETTINGS = { initialWindowSize: 1 << 20, maxConcurrentStreams: 256, enablePush: false };
export const SESSION_WINDOW = 8 << 20;
export const SESSION_MEMORY = 32;

export interface Ping {
  every: number;
  within: number;
}
export const PING: Ping = { every: 15_000, within: 10_000 };
/** The 10 s allowed for a graceful HTTP/2 close, from the request or its first observation. */
export const SESSION_CLOSE_MS = 10_000;

const closingSessions = new WeakSet<Http2Session>();

/** Let pending streams drain until the deadline, unless the session emits close sooner. */
export function closeWithin(session: Http2Session) {
  if (session.destroyed || closingSessions.has(session)) return;
  closingSessions.add(session);
  const timer = setTimeout(() => {
    if (!session.destroyed) session.destroy();
  }, SESSION_CLOSE_MS);
  timer.unref();
  session.once("close", () => clearTimeout(timer));
  if (!session.closed) session.close();
}

/**
 * Node reports `ERR_HTTP2_PING_CANCEL` when the session is closing or destroyed, and one outstanding
 * PING cannot reach Node's limit, so a local send failure means HTTP/2 has given up on the session.
 * The deadline ends the session without a retry, and clients reconnect on their own.
 */
export function keepAlive(session: Http2Session, ping: Ping = PING) {
  let deadline: NodeJS.Timeout | undefined;
  const beat = setInterval(() => {
    if (session.destroyed) return;
    if (session.closed) return closeWithin(session);
    if (deadline) return;
    deadline = setTimeout(() => session.destroy(new Error("The other computer stopped answering")), ping.within);
    deadline.unref();
    try {
      session.ping((error) => {
        if (error) return;
        clearTimeout(deadline);
        deadline = undefined;
      });
    } catch {
      // A session already going: its close clears the timers.
    }
  }, ping.every);
  beat.unref();
  session.once("close", () => {
    clearInterval(beat);
    clearTimeout(deadline);
  });
}

/**
 * The trailer that closes every body sent over Connect: a body is whole when it says so.
 * Node ends an HTTP/2 stream's readable side on a cut too (a session gone, a socket reset, a
 * peer's RST_STREAM with NO_ERROR), so an end alone proves nothing.
 */
const END = "cadrega-connect-end";

/** Makes `stream` close its body with the end trailer; it must be opened with `waitForTrailers`. */
export function sendsEnd(stream: Http2Stream) {
  stream.once("wantTrailers", () => stream.sendTrailers({ [END]: "1" }));
}

/**
 * The body an HTTP/2 stream receives. Called as soon as the stream exists: trailers are an
 * event, lost if no one listens when they come, while the data waits to be read. `pipe` sends
 * the body into `to` and ends `to` only once the body said it was whole; anything else is a
 * cut, and `cut` is called, so an answer or a body cut short never reaches the other side
 * looking whole.
 */
export function receiveBody(stream: Http2Stream) {
  let whole = false;
  stream.once("trailers", (trailers: Http2Headers) => (whole = trailers[END] === "1"));
  return {
    pipe(to: Writable, cut: () => void) {
      stream.pipe(to, { end: false });
      // At the end, not at the trailers: data held back by a slow reader is still to come then.
      // Headers that carried END_STREAM had no body to cut. Whether Node has already destroyed the
      // stream by then does not matter (it does so on its own «end» when this side's writing was
      // done first, which depends on how the bytes arrived): the end trailer says the body is whole.
      stream.once("end", () => {
        if (whole || stream.endAfterHeaders) to.end();
      });
      stream.once("close", () => {
        if (!to.writableEnded) cut();
      });
    },
  };
}

/**
 * The bytes of a CONNECT stream into a socket. A tunnel cannot carry trailers (RFC 9113 §8.5):
 * here an END_STREAM is taken as the other side's FIN, and Connect itself never resets a stream
 * with NO_ERROR. Once the stream closes the socket goes too, drained if the stream ended,
 * destroyed if it was cut, never left half open.
 */
export function pipeTunnel(stream: Http2Stream, socket: Socket) {
  let ended = false;
  stream.pipe(socket, { end: false });
  stream.once("end", () => {
    if (stream.destroyed) return;
    ended = true;
    socket.end();
  });
  stream.once("close", () => (ended ? socket.destroySoon() : resetSocket(socket)));
}

/**
 * A cut said as one: a reset, which the other end hears at once, where a FIN can be held half open.
 * A socket whose writing has already ended is destroyed instead. While its FIN is still being
 * shut down (the turn in which `end()` ran, Node's own `end()` included: a socket that is not half
 * open ends its writing by itself once the other side has ended), libuv refuses a reset
 * (`uv_tcp_close_reset` answers EINVAL): Node 24.18 then reports the error and never closes the
 * handle, so the socket never emits «close», its descriptor stays open for the life of the
 * process, and whoever waits for that «close» waits for ever. A socket still connecting has
 * nothing to reset yet: asked for a reset it would stay writable until its connection is made, so
 * it is destroyed too, and is no longer writable when this returns.
 */
export function resetSocket(socket: Socket) {
  if (socket.writableEnded || socket.destroyed || socket.connecting) return void socket.destroy();
  try {
    socket.resetAndDestroy();
  } catch {
    socket.destroy();
  }
}

/** Resets carry an error code: a NO_ERROR reset would read, on the other side, as a clean end. */
export const CANCEL = constants.NGHTTP2_CANCEL;
export const INTERNAL = constants.NGHTTP2_INTERNAL_ERROR;

const HOP_BY_HOP =new Set(["connection", "keep-alive", "te", "trailer", "transfer-encoding", "upgrade", "host", "http2-settings"]);

/**
 * The headers that travel end to end: no pseudo-headers, no hop-by-hop ones (RFC 9110 §7.6.1,
 * and those the Connection header names), no Host (each hop sets its own).
 */
/**
 * What crosses of a request's headers toward a Computer's core, at the client's exit and in the
 * host's `toCore`: the ones the core's routes read (packages/core/src/server.ts and what it
 * calls), and nothing else (GPT-6.2 Astra's T7: a list of what crosses, not of what is dropped).
 * - `content-type`: an upload's type (attachments.ts `upload`), a board's source put (canvas assets);
 * - `content-length`: a body's length (its framing: without it the body goes chunked);
 * - `range`: a part of an attachment (attachments.ts `serve`).
 * The host puts Host and the credential itself (toCore). Origin does not cross: the client checks
 * it where the page is, and the core takes a request without one. Referer, Cookie, User-Agent,
 * Accept and anything unknown do not cross. The upgrade of /events has its own list
 * (UPGRADE_HEADERS), the handshake's.
 */
export const FORWARDED_HEADERS = ["content-type", "content-length", "range"] as const;
/** The headers of the WebSocket handshake of /events, the only ones of an upgrade that cross. */
export const UPGRADE_HEADERS = ["host", "connection", "upgrade", "sec-websocket-version", "sec-websocket-key"] as const;

/** Of a request's headers, only those on the list, each once, as text. */
export function forwarded(headers: IncomingHttpHeaders | Http2Headers | Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if ((FORWARDED_HEADERS as readonly string[]).includes(lower) && typeof value === "string") out[lower] = value;
  }
  return out;
}

export function endToEnd(headers: IncomingHttpHeaders | Http2Headers): OutgoingHttpHeaders {
  const named = String(headers.connection ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  const out: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || lower.startsWith(":") || lower.startsWith("proxy-") || HOP_BY_HOP.has(lower) || named.includes(lower)) continue;
    out[lower] = value;
  }
  return out;
}
