/**
 * Cadrega Connect's relay protocol, version 1 (docs/connect.md, «Il relay»).
 *
 * The relay is a go-between. It joins a window's WebSocket to its Computer's and passes their
 * binary frames, which are a TLS 1.3 stream it cannot read. What it may know is written here,
 * each in ONE list that both homes (worker.ts, node.ts) and the hub (hub.ts) are built from and
 * that structure.test.ts holds them to: the routes (ROUTES), what it keeps in storage (STORED),
 * what it holds about an open socket (ATTACHMENT), the few text frames it says or reads
 * (CONTROL), and how far anything may grow (LIMITS). Nothing else: no account, no name, no
 * address kept, no log.
 *
 * Web APIs only (WebCrypto, TextEncoder, btoa): the same code runs in a Durable Object and in Node.
 */
export const VERSION = 1;

/** The parameters a route's path may carry, each with the only form it may take. */
export const PARAMS = {
  /** A Computer's room: 32 random bytes it chose, base64url. */
  room: /^[A-Za-z0-9_-]{43}$/,
  /** One window's connection in a room, chosen by the relay: 16 random bytes, base64url. */
  conn: /^[A-Za-z0-9_-]{22}$/,
  /** A pairing: SHA-256 of its code, base64url. The code itself never reaches the relay. */
  pairing: /^[A-Za-z0-9_-]{43}$/,
} as const;

/**
 * The relay's routes: the ONE list. Every request is matched here (`routeOf`) and nowhere else;
 * a path that is not one of these is 404 in both homes, whatever its prefix. Only GET, never a
 * query string: nothing rides in a URL (a ticket goes in the socket's first frame).
 */
export const ROUTES = [
  { id: "health", path: "/v1/health", socket: false, why: "is the relay up (DEPLOY.md)" },
  { id: "room.host", path: "/v1/rooms/:room/host", socket: true, why: "a Computer's control socket: proves the room key, hears that a window came" },
  { id: "room.connect", path: "/v1/rooms/:room/connect", socket: true, why: "a window's carrier: enters with its ticket, then sealed bytes" },
  { id: "room.accept", path: "/v1/rooms/:room/accept/:conn", socket: true, why: "the Computer's end of one window's carrier" },
  { id: "pairing.host", path: "/v1/pairings/:pairing/host", socket: true, why: "the Computer that shows a code" },
  { id: "pairing.client", path: "/v1/pairings/:pairing/client", socket: true, why: "the window where the code is typed" },
] as const;
export type RouteId = (typeof ROUTES)[number]["id"];

/** The object a request reaches: one per room, one per pairing, named by kind and id. */
export interface Destination {
  kind: "room" | "pairing";
  id: string;
}

export interface Match {
  route: RouteId;
  /** The path as matched, rebuilt from the route and its parameters: what a Worker passes on. */
  path: string;
  socket: boolean;
  place?: Destination;
  conn?: string;
}

/** The one place a request's method and URL are read. `url` is absolute (a Worker) or a path (Node). */
export function routeOf(method: string | undefined, url: string | undefined): Match | undefined {
  if (method !== "GET" || typeof url !== "string") return undefined;
  let parsed: URL;
  try {
    parsed = new URL(url, "http://relay.invalid");
  } catch {
    return undefined;
  }
  if (parsed.search || parsed.hash || url.includes("?")) return undefined;
  const parts = parsed.pathname.split("/");
  for (const route of ROUTES) {
    const want = route.path.split("/");
    if (want.length !== parts.length) continue;
    const params: Partial<Record<keyof typeof PARAMS, string>> = {};
    const fits = want.every((piece, at) => {
      const part = parts[at]!;
      if (!piece.startsWith(":")) return piece === part;
      const name = piece.slice(1) as keyof typeof PARAMS;
      if (!PARAMS[name].test(part)) return false;
      params[name] = part;
      return true;
    });
    if (!fits) continue;
    const place: Destination | undefined = params.room ? { kind: "room", id: params.room } : params.pairing ? { kind: "pairing", id: params.pairing } : undefined;
    const path = route.path.replace(/:(\w+)/g, (_, name: keyof typeof PARAMS) => params[name]!);
    return { route: route.id, path, socket: route.socket, ...(place ? { place } : {}), ...(params.conn ? { conn: params.conn } : {}) };
  }
  return undefined;
}

/**
 * What the relay writes to storage: the ONE list. Per room only; a pairing keeps nothing. Each
 * entry says what it is, why it is kept, and until when (docs/connect.md has the same table).
 */
export const STORED = {
  key: {
    what: "the room's public key (Ed25519, SubjectPublicKeyInfo, base64url), made for this room alone",
    why: "only the Computer holding it may open the room and sign tickets to enter it",
    until: "the room is forgotten: its Computer says so, or 90 days pass without it",
  },
  wake: {
    what: "when the room is forgotten unless its Computer comes back (milliseconds since 1970): 90 days after the last one went",
    why: "to forget a room whose Computer has not come back for 90 days",
    until: "the room is forgotten, or its Computer comes back (then it is set again for 90 days after it goes)",
  },
} as const;
export type StoredField = keyof typeof STORED;

/**
 * What the relay holds about an open socket, and only while it is open (a Durable Object keeps
 * it with the socket while it sleeps): the ONE list. Nothing here names a person or a device.
 */
export interface Attachment {
  /** Random, to tell this socket from the others of its room. */
  id: string;
  role: "host" | "window" | "accept" | "pair-host" | "pair-window";
  /** host and window: the room the socket's URL named. */
  room?: string;
  /** host: what it must sign to prove the room key; gone once proved. */
  nonce?: string;
  /** host: it proved the room key. */
  authed?: boolean;
  /** window and accept: the connection that joins them. */
  conn?: string;
  /** window: the ticket's seat, passed to the Computer, which alone knows whose it is. */
  seat?: string;
  /** window: entering (no ticket yet), dialing (the Computer was asked), joined. */
  stage?: "entering" | "dialing" | "joined";
  /** A socket that waits (a window not joined, a Computer not proved, a code offered): until when. */
  until?: number;
  /** The relay closed it (hub.ts, `end`): no lookup finds it again, whatever the runtime still lists. */
  gone?: boolean;
}
export const ATTACHMENT: Record<keyof Attachment, string> = {
  id: "random, tells this socket from the others of its room",
  role: "what the socket is",
  room: "the room the socket's URL named",
  nonce: "what the Computer must sign, until it has",
  authed: "the Computer proved the room key",
  conn: "the connection a window's two ends share",
  seat: "the window's seat, from its ticket",
  stage: "where a window is in entering",
  until: "until when a waiting socket may wait, or a pairing code be used",
  gone: "the relay closed it: it is no longer found",
};

const ROLES = new Set<Attachment["role"]>(["host", "window", "accept", "pair-host", "pair-window"]);
const STAGES = new Set(["entering", "dialing", "joined"]);

/**
 * A socket's state as both homes store it: the one point that writes it (worker.ts with
 * serializeAttachment, node.ts in its map) goes through here, and a field that is not in
 * ATTACHMENT, or not of its form, is refused (structure.test.ts holds the homes to it).
 */
export function attachment(value: Attachment): Attachment {
  for (const [key, field] of Object.entries(value)) {
    if (!(key in ATTACHMENT)) throw new Error(`A socket's state has no field "${key}" (ATTACHMENT)`);
    const fits =
      key === "role" ? ROLES.has(field as Attachment["role"]) :
      key === "stage" ? STAGES.has(field as string) :
      key === "authed" || key === "gone" ? typeof field === "boolean" :
      key === "until" ? Number.isSafeInteger(field) :
      key === "id" || key === "nonce" || key === "seat" ? typeof field === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(field) :
      key === "room" ? PARAMS.room.test(field as string) :
      key === "conn" ? PARAMS.conn.test(field as string) :
      false;
    if (!fits) throw new Error(`A socket's state has "${key}" in a form it may not take`);
  }
  if (!ROLES.has(value.role) || typeof value.id !== "string") throw new Error("A socket's state needs its id and role");
  return value;
}

/**
 * How far anything may grow: the ONE list (docs/connect.md has the same table), each tested in
 * relay.test.ts or bounds.test.ts. A relay holds at most this; a computer reads at most this ahead
 * (packages/connect/src/read.ts), and otherwise takes nothing its reader has not asked for.
 */
export const LIMITS = {
  frame: { value: 1 << 20, what: "bytes in one message; a larger one closes its socket" },
  sockets: { value: 64, what: "sockets open in one room or pairing at once; the next is refused (503)" },
  waiting: { value: 8, what: "sockets of one room still waiting (a window not joined, a Computer not proved); the next is refused (503)" },
  waitMs: { value: 15_000, what: "how long a socket may wait in a room before it is closed" },
  queue: { value: 8 << 20, what: "bytes the Node relay holds for one socket, either way: frames sent and not yet taken by its reader, frames received and not yet handled; past it the socket is closed" },
  pairingMs: { value: 10 * 60_000, what: "how long a pairing lasts, from when the Computer offers its code: past it the code is refused and both ends are closed, whatever they are doing" },
  roomIdleMs: { value: 90 * 24 * 3600_000, what: "how long a room is kept after its last Computer went" },
  pairingInput: { value: 64 * 1024, what: "bytes of one line of a pairing (its newline included), at either computer" },
  hello: { value: 64 * 1024, what: "bytes of a Computer's hello read by a window" },
  head: { value: 16 * 1024, what: "bytes of a WebSocket upgrade's head (its blank line included) read through the channel, either way" },
  proof: { value: 4 * 1024, what: "bytes of the local core's proof answer read by the host" },
} as const;
export type Limit = keyof typeof LIMITS;

/** The one comparison with a bound: `size` more, with `held` already there, passes it. */
export const exceeds = (limit: Limit, held: number, size: number) => held + size > LIMITS[limit].value;

/** A frame's size, in bytes, text or binary. */
export const sizeOf = (data: string | ArrayBuffer | Uint8Array) => (typeof data === "string" ? new TextEncoder().encode(data).byteLength : data.byteLength);

/** The same three bounds by the names the code uses (LIMITS is where they are). */
export const PAIRING_TTL = LIMITS.pairingMs.value;
export const MAX_FRAME = LIMITS.frame.value;
export const ROOM_IDLE = LIMITS.roomIdleMs.value;
/**
 * A Computer's keep-alive on its control socket, answered by the relay without waking anything
 * (a Durable Object's auto-response): exact strings, never parsed.
 */
export const PING = '{"t":"ping"}';
export const PONG = '{"t":"pong"}';

/** What a Computer signs to prove it holds its room's key. */
export const authMessage = (room: string, nonce: string) => `cadrega-relay-host\n${room}\n${nonce}`;
/** What a ticket signs: the room, the seat it gives, and until when it may be used. */
export const ticketMessage = (room: string, seat: string, until: number) => `cadrega-relay-ticket\n${room}\n${seat}\n${until}`;
/** A seat: 16 bytes, base64url. Only the Computer knows whose it is. */
export const SEAT = /^[A-Za-z0-9_-]{22}$/;
/** A ticket: `<until>.<seat>.<signature>`. */
export const TICKET = /^(\d{13})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{86})$/;
/** A room key: Ed25519 SubjectPublicKeyInfo (44 bytes), base64url. */
const KEY = /^[A-Za-z0-9_-]{59}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;

/** The text frames: the ONE list of what the relay says or reads. Binary frames are never read. */
export type Control =
  | { t: "challenge"; nonce: string } // relay → Computer
  | { t: "auth"; key: string; sig: string } // Computer → relay
  | { t: "ready" } // relay → Computer
  | { t: "dial"; conn: string; seat: string } // relay → Computer: a window with this seat came
  | { t: "refuse"; conn: string } // Computer → relay: not that seat
  | { t: "forget" } // Computer → relay: delete the room
  | { t: "enter"; ticket: string } // window → relay, its first frame
  | { t: "open" }; // relay → window or pairing: the other side is there
export const CONTROL: Record<Control["t"], string> = {
  challenge: "relay → Computer: a nonce to sign",
  auth: "Computer → relay: the room key and its signature of the nonce",
  ready: "relay → Computer: the room is its",
  dial: "relay → Computer: a window came, with this connection and seat",
  refuse: "Computer → relay: that window's seat is not admitted",
  forget: "Computer → relay: forget the room",
  enter: "window → relay: its ticket",
  open: "relay → window or pairing side: the other side is there",
};

/** A text frame read strictly: one of CONTROL, with exactly its fields in their forms, or nothing. */
export function parseControl(text: string): Control | undefined {
  if (text.length > 1024) return undefined;
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const fields = (...names: string[]) => Object.keys(value).length === names.length + 1 && names.every((n) => typeof value[n] === "string");
  switch (value.t) {
    case "challenge":
      return fields("nonce") && NONCE.test(value.nonce as string) ? (value as Control) : undefined;
    case "auth":
      return fields("key", "sig") && KEY.test(value.key as string) && SIGNATURE.test(value.sig as string) ? (value as Control) : undefined;
    case "dial":
      return fields("conn", "seat") && PARAMS.conn.test(value.conn as string) && SEAT.test(value.seat as string) ? (value as Control) : undefined;
    case "refuse":
      return fields("conn") && PARAMS.conn.test(value.conn as string) ? (value as Control) : undefined;
    case "enter":
      return fields("ticket") && TICKET.test(value.ticket as string) ? (value as Control) : undefined;
    case "ready":
    case "forget":
    case "open":
      return fields() ? (value as Control) : undefined;
    default:
      return undefined;
  }
}

export function base64url(bytes: Uint8Array) {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function fromBase64url(text: string): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return undefined;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/") + "=".repeat((4 - (text.length % 4)) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

export function randomId(bytes: number) {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** An Ed25519 signature checked against a room key (SubjectPublicKeyInfo, base64url). */
export async function verifySignature(key: string, signature: string, message: string) {
  const spki = fromBase64url(key);
  const sig = fromBase64url(signature);
  if (!spki || spki.length !== 44 || !sig || sig.length !== 64) return false;
  try {
    const publicKey = await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify({ name: "Ed25519" }, publicKey, sig, new TextEncoder().encode(message));
  } catch {
    return false;
  }
}

/** A ticket's seat if the room's key signed it and it is not past; otherwise nothing. */
export async function ticketSeat(key: string, room: string, ticket: string, now: number): Promise<string | undefined> {
  const match = TICKET.exec(ticket);
  if (!match) return undefined;
  const until = Number(match[1]);
  if (!Number.isSafeInteger(until) || until <= now) return undefined;
  return (await verifySignature(key, match[3]!, ticketMessage(room, match[2]!, until))) ? match[2] : undefined;
}
