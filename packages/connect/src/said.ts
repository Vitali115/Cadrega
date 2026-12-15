/**
 * What a line about the road between two cores may carry (delivery 4, the security reading's F7):
 * the Computer's name, its pin cut short, the dial's stage, the session state's kind, an HTTP
 * status, the host's rule and an error's CODE. NEVER a host, an address, a port, a URL or an
 * error's raw message: the relay's address carries the owner's name, a pairing's address his
 * network. Every line the link writes (link.ts), and the relay socket's refusal (relay-socket.ts),
 * is made here; the core forwards only the link's lines made so (peer-link.ts).
 */

/** An error as its CODE alone: an errno code, a relay's close code, an HTTP status, else its class's name. */
export function errorCode(error: unknown): string {
  const e = (error ?? {}) as { code?: unknown; status?: unknown; message?: unknown };
  if (typeof e.code === "string" && /^E[A-Z0-9_]{1,30}$/.test(e.code)) return e.code;
  // A WebSocket close code (1000–4999); a relay socket's 0 is no close: its errno code is read below.
  if (typeof e.code === "number" && Number.isInteger(e.code) && e.code >= 1000 && e.code < 10_000) return `CLOSE_${e.code}`;
  if (typeof e.status === "number" && Number.isInteger(e.status) && e.status >= 100 && e.status < 600) return `HTTP_${e.status}`;
  // The WebSocket library says a refused handshake as «Unexpected server response: 403»: its status alone.
  const status = typeof e.message === "string" ? /Unexpected server response: (\d{3})\b/.exec(e.message) : null;
  if (status) return `HTTP_${status[1]}`;
  // An errno code named in the words (a relay socket's refusal, a wrapped error): that code alone.
  const errno = typeof e.message === "string" ? /\b(E[A-Z][A-Z0-9_]{1,29})\b/.exec(e.message) : null;
  if (errno) return errno[1]!;
  const name = error instanceof Error ? error.constructor.name : typeof error;
  return /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(name) ? name : "Error";
}

/** A network place inside a sentence: an IPv4 or bracketed/compressed IPv6 literal, a host and port, a URL, a user@. */
const PLACE_IN_WORDS = /\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\]|\b[0-9a-f]{0,4}::[0-9a-f:]*\b|[a-z0-9-]:\d{1,5}\b|[a-z][a-z0-9+.-]*:\/\/|@/i;

/**
 * An error as the window's client may print it (client.ts, session.ts: the window's log and the tile's
 * last line in Settings › Computer): a system's or a library's error (an errno code, the WebSocket
 * library's handshake, a relay socket's network failure) by its CODE alone (`errorCode`); the
 * product's own words (a host's refusal, a key that does not match, another version) as they are,
 * the person reads them, unless they name a network place, then its code too.
 */
export function saidError(error: unknown): string {
  const e = (error ?? {}) as { code?: unknown; message?: unknown };
  const words = typeof e.message === "string" ? e.message : "";
  const systems = (typeof e.code === "string" && /^E[A-Z0-9_]{1,30}$/.test(e.code)) || /Unexpected server response|\bE[A-Z][A-Z0-9_]{1,29}\b/.test(words);
  if (systems || !(error instanceof Error) || !words || words.length > 300 || PLACE_IN_WORDS.test(words)) return errorCode(error);
  return words;
}

/** The phrases a road line may say: a closed set, written here. */
const PHRASES = {
  unreached: "not reached",
  "hello-refused": "refused this Mac at its hello",
  answered: "answered a call with a refusal",
  "check-road": "a check link dials only loopback: its pairing names another road; nothing dialled",
  "check-identity": "a check link reads only the check's own identity: its pairing names another identity folder; nothing read, nothing dialled",
  closed: "the link closed",
} as const;
export type RoadEvent = keyof typeof PHRASES;

const STAGES = new Set(["carrier", "channel", "hello", "lost"]);
const KINDS = new Set(["unreachable", "pin", "incompatible", "refused", "closed"]);
const RULES = new Set(["untrusted", "session", "protocol", "core"]);
/** What looks like a network place: an IPv4 or IPv6 literal, a host and port, a URL, a dotted host name. */
const PLACE = /^\d+$|\d{1,3}(?:\.\d{1,3}){3}|\[?[0-9a-f]*:[0-9a-f:]+\]?|:\d{1,5}\b|[a-z][a-z0-9+.-]*:\/\/|\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\b|@/i;

export interface RoadFields {
  /** The name this Mac gave the Computer (left out if it looks like a network place). */
  computer?: string;
  /** Its pin: said cut short. */
  pin?: string;
  stage?: string;
  kind?: string;
  /** An HTTP status (0: closed before any word). */
  status?: number;
  rule?: string;
  /** An error's code (`errorCode`), never its message. */
  code?: string;
}

/** ONE line about the road, each field only in its allowed shape; anything else is left out. */
export function roadLine(event: RoadEvent, fields: RoadFields = {}): string {
  const who = [
    fields.computer && fields.computer.length <= 64 && !PLACE.test(fields.computer) ? `«${fields.computer}»` : undefined,
    fields.pin && /^[A-Za-z0-9_-]{43}$/.test(fields.pin) ? `${fields.pin.slice(0, 8)}…` : undefined,
  ].filter(Boolean);
  const what = [
    fields.kind && KINDS.has(fields.kind) ? fields.kind : undefined,
    fields.stage && STAGES.has(fields.stage) ? `at its ${fields.stage}` : undefined,
    fields.status === 0 ? "closed before any word" : fields.status !== undefined && Number.isInteger(fields.status) && fields.status >= 100 && fields.status < 600 ? `status ${fields.status}` : undefined,
    fields.rule && RULES.has(fields.rule) ? `rule ${fields.rule}` : undefined,
    fields.code && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(fields.code) ? `code ${fields.code}` : undefined,
  ].filter(Boolean);
  return `${PHRASES[event]}${who.length ? ` (${who.join(" ")})` : ""}${what.length ? `: ${what.join(", ")}` : ""}`;
}
