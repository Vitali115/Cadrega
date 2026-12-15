import {
  authMessage,
  exceeds,
  LIMITS,
  PAIRING_TTL,
  parseControl,
  PING,
  PONG,
  randomId,
  ROOM_IDLE,
  sizeOf,
  ticketSeat,
  verifySignature,
  type Attachment,
  type Control,
  type Match,
  type StoredField,
} from "./protocol";
import { parsePush, pushResult, type PushCap, type PushCommand, type PushEnv, type PushHost, type PushOutcome } from "./push-protocol";

/**
 * What the relay does, once, for both of its homes: a Durable Object (worker.ts) and a plain Node
 * server (node.ts). A home gives a `Place` (a room or a pairing: its sockets and its storage) and
 * calls these functions on each event. Nothing is kept in memory between events: a Durable Object
 * may sleep and wake between any two of them, so a socket's role lives in its attachment and a
 * room's key in storage.
 *
 * A room has one Computer (`host`, its control socket), the windows that enter it with a ticket
 * (`window`), and for each window the socket its Computer opens back (`accept`), joined to it by
 * a connection id. A pairing has one Computer and one window, once.
 *
 * Sockets are found by their tags (`tagsOf`: their role, and a window's connection), never by
 * scanning a room: passing a frame costs the same however many sockets wait. What may wait, and
 * for how long, is bounded (LIMITS in protocol.ts).
 *
 * Three rules, each in one place (structure.test.ts holds them):
 * - one clock: `expired` is the only comparison with a deadline;
 * - one way to close: `end` closes a socket and marks it gone in its attachment, and every lookup
 *   of whom to talk to sees only the living (`living`: not gone, not past its deadline), so a
 *   socket being closed is never found or joined, at any instant; the place's capacity counts
 *   every socket still open (`present`), closing ones included;
 * - the alarm is worked out, never remembered: no handler sets it; `settle` runs at the end of
 *   every entry point (an arrival, a socket opened, a message that changes state, a close, the
 *   alarm), closes what is past its deadline, and sets the alarm at the nearest deadline left
 *   (a waiting socket, a pairing, the room's idle time), or removes it when none is left; and a
 *   place with nothing left to wait for and no room kept is forgotten whole (so that on
 *   Cloudflare its object ceases to exist).
 */
export interface Peer {
  readonly attachment: Attachment;
  setAttachment(attachment: Attachment): void;
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code: number, reason: string): void;
}

export interface PushAdapter {
  envs(): PushEnv[];
  command(host: PushHost, command: PushCommand): Promise<PushOutcome>;
  invalidateRoom(host: PushHost): Promise<void>;
  defer(work: Promise<void>): void;
}

export interface Place {
  push?: PushAdapter;
  /** The sockets carrying this tag (`tagsOf`), or all of them, as the home has them: read through `living`. */
  peers(tag?: string): Peer[];
  get(field: StoredField): Promise<string | undefined>;
  put(field: StoredField, value: string): Promise<void>;
  /** Forgets everything stored for this place (the alarm is `settle`'s). */
  forget(): Promise<void>;
  /** The place's one alarm, at `at`, or none: called by `settle` alone. */
  alarm(at: number | undefined): Promise<void>;
  now(): number;
}

/** A socket refused before it opens (an HTTP status), or let in with its attachment. */
export type Upgrade = { attachment: Attachment } | { status: number; reason: string };

// Close codes the windows and Computers read (docs/connect.md, «Il relay»).
export const REPLACED = 4001;
export const BROKEN = 4002;
export const REFUSED = 4003;
export const OFFLINE = 4004;
export const LATE = 4008;

/** The tags a socket is found by, fixed when it opens: its role, and the connection a window's two ends share. */
export function tagsOf(attachment: Attachment): string[] {
  return attachment.conn ? [attachment.role, `conn:${attachment.conn}`] : [attachment.role];
}

/** The one clock rule: a deadline is past from its own millisecond on. */
export const expired = (until: number | undefined, now: number) => until !== undefined && now >= until;

/** Neither closed by the relay nor past its deadline. */
const alive = (a: Attachment, now: number) => !a.gone && !expired(a.until, now);

/**
 * Every socket the runtime still holds here, closing or not: what the place's capacity counts
 * (LIMITS.sockets: the bound is on what is physically open), and what `settle` goes through.
 * Never used to choose whom to talk to.
 */
function present(place: Place) {
  return place.peers();
}

/** The sockets every lookup uses to choose whom to talk to: only the living, at `now`. */
function living(place: Place, tag?: string, now = place.now()) {
  return place.peers(tag).filter((p) => alive(p.attachment, now));
}

/** The one way the relay closes a socket: marked gone first, then closed. */
function end(peer: Peer, code: number, reason: string) {
  if (!peer.attachment.gone) peer.setAttachment({ ...peer.attachment, gone: true });
  peer.close(code, reason);
}

const say = (peer: Peer, control: Control) => peer.send(JSON.stringify(control));
const withRole = (place: Place, role: Attachment["role"], now?: number) => living(place, role, now).filter((p) => p.attachment.role === role);
const computer = (place: Place, now?: number) => withRole(place, "host", now).find((p) => p.attachment.authed);
/** A socket that waits for something: a window not yet joined, a Computer not yet proved. */
const waits = (a: Attachment) => (a.role === "window" && a.stage !== "joined") || (a.role === "host" && !a.authed);

/** The other end of a socket, by its tag: the same cost whatever else is in the room. */
function otherOf(place: Place, a: Attachment) {
  if (a.role === "pair-host" || a.role === "pair-window") return withRole(place, a.role === "pair-host" ? "pair-window" : "pair-host")[0];
  const role = a.role === "window" ? "accept" : "window";
  return living(place, `conn:${a.conn}`).find((p) => p.attachment.role === role);
}

/**
 * Run at the end of every entry point: everything past its deadline is closed (a socket that
 * waited too long, both ends of a pairing past its ten minutes); a room whose 90 days are past is
 * forgotten, or given 90 more while its Computer is here; then the one alarm is set at the nearest
 * deadline of what is left, or removed.
 */
export async function settle(place: Place) {
  // One instant for all of it: what is not closed at `now` is among the deadlines armed, even if
  // its deadline passes while storage is read (the alarm then comes at once).
  const now = place.now();
  for (const p of present(place)) if (!p.attachment.gone && expired(p.attachment.until, now)) end(p, LATE, "Waited too long");
  let wake = Number(await place.get("wake")) || undefined;
  if (wake !== undefined && expired(wake, now)) {
    if (computer(place, now)) await place.put("wake", String((wake = now + ROOM_IDLE)));
    else {
      await place.forget();
      wake = undefined;
    }
  }
  const deadlines = present(place).flatMap((p) => (p.attachment.gone || p.attachment.until === undefined ? [] : [p.attachment.until]));
  if (wake !== undefined) deadlines.push(wake);
  const next = deadlines.length ? Math.min(...deadlines) : undefined;
  await place.alarm(next);
  // Nothing left to wait for and no room kept here: the place is forgotten whole. On Cloudflare an
  // object that ever set an alarm keeps some metadata, and goes on existing, until its storage is
  // deleted whole (deleteAll); forgotten, it ceases to exist.
  if (next === undefined && !(await place.get("key"))) await place.forget();
}

/** A socket that asks to open, by its route: refused here, or given its role. */
export async function upgrade(place: Place, match: Match): Promise<Upgrade> {
  try {
    return admission(place, match);
  } finally {
    await settle(place);
  }
}

function admission(place: Place, match: Match): Upgrade {
  const id = randomId(8);
  if (match.route === "health") return { status: 400, reason: "Not a socket" };
  const now = place.now();
  // Capacity: every socket still open here, closing ones included. Waiting: the living that wait.
  if (exceeds("sockets", present(place).length, 1)) return { status: 503, reason: "Too many sockets here" };
  const waiting = () => exceeds("waiting", living(place, undefined, now).filter((p) => waits(p.attachment)).length, 1);
  const until = now + LIMITS.waitMs.value;
  switch (match.route) {
    case "room.host":
      if (waiting()) return { status: 503, reason: "Too many sockets waiting here" };
      return { attachment: { id, role: "host", room: match.place!.id, authed: false, nonce: randomId(32), until } };
    case "room.connect":
      // Its ticket comes in its first frame: nothing secret in a URL.
      if (waiting()) return { status: 503, reason: "Too many sockets waiting here" };
      return { attachment: { id, role: "window", room: match.place!.id, conn: randomId(16), stage: "entering", until } };
    case "room.accept": {
      // The connection id was said only on the Computer's own proved socket.
      const window = living(place, `conn:${match.conn}`).find((p) => p.attachment.role === "window" && p.attachment.stage === "dialing");
      if (!window || !computer(place)) return { status: 404, reason: "No such connection" };
      return { attachment: { id, role: "accept", conn: match.conn } };
    }
    case "pairing.host":
      if (withRole(place, "pair-host").length) return { status: 409, reason: "This code is in use" };
      return { attachment: { id, role: "pair-host", until: now + PAIRING_TTL } };
    case "pairing.client": {
      const host = withRole(place, "pair-host")[0];
      if (!host) return { status: 404, reason: "No such code" };
      if (withRole(place, "pair-window").length) return { status: 409, reason: "This code is in use" };
      return { attachment: { id, role: "pair-window", until: host.attachment.until! } };
    }
  }
}

/** A socket just opened. */
export async function opened(place: Place, peer: Peer) {
  const a = peer.attachment;
  switch (a.role) {
    case "host":
      say(peer, { t: "challenge", nonce: a.nonce! });
      break;
    case "window":
      break; // it speaks first
    case "accept": {
      const window = otherOf(place, a);
      if (!window || window.attachment.stage !== "dialing") {
        end(peer, BROKEN, "The window went");
        break;
      }
      const { until: _, ...joined } = window.attachment;
      window.setAttachment({ ...joined, stage: "joined" });
      say(window, { t: "open" });
      break;
    }
    case "pair-host":
      break;
    case "pair-window": {
      const host = otherOf(place, a);
      if (!host) {
        end(peer, BROKEN, "The Computer went");
        break;
      }
      say(host, { t: "open" });
      say(peer, { t: "open" });
      break;
    }
  }
  await settle(place);
}

/** A frame came on a socket. Sealed bytes pass without a settle; whatever changes state ends with one. */
export async function message(place: Place, peer: Peer, data: string | ArrayBuffer | Uint8Array) {
  if (exceeds("frame", 0, sizeOf(data))) {
    end(peer, BROKEN, "Too large");
    return settle(place);
  }
  // The keep-alive, as a Durable Object's auto-response answers it without waking.
  if (data === PING) return peer.send(PONG);
  const a = peer.attachment;
  // A socket past its deadline, or already closed by the relay, passes nothing more.
  if (!alive(a, place.now())) return settle(place);
  switch (a.role) {
    case "window":
      if (a.stage === "entering") {
        await enter(place, peer, a, data);
        return settle(place);
      }
      return pass(place, peer, a, data, a.stage === "joined");
    case "accept":
    case "pair-window":
    case "pair-host":
      return pass(place, peer, a, data, true);
    case "host":
      await control(place, peer, a, data);
      return settle(place);
  }
}

/** Sealed bytes, never read: passed to the other end, found by its tag, or the pair is broken. */
async function pass(place: Place, peer: Peer, a: Attachment, data: string | ArrayBuffer | Uint8Array, joined: boolean) {
  const to = joined && typeof data !== "string" ? otherOf(place, a) : undefined;
  if (to) return to.send(data);
  end(peer, BROKEN, typeof data === "string" ? "Only bytes pass here" : "Not joined");
  return settle(place);
}

/** A window's first frame: its ticket, checked with the room's key; then its Computer is asked. */
async function enter(place: Place, peer: Peer, a: Attachment, data: string | ArrayBuffer | Uint8Array) {
  const said = typeof data === "string" ? parseControl(data) : undefined;
  if (said?.t !== "enter") return end(peer, REFUSED, "No entry");
  const key = await place.get("key");
  const seat = key ? await ticketSeat(key, a.room!, said.ticket, place.now()) : undefined;
  if (!seat) return end(peer, REFUSED, "No entry");
  const host = computer(place);
  if (!host) return end(peer, OFFLINE, "The Computer is not connected");
  // Checked again after the awaits: past its deadline meanwhile, or closed, it is not asked for.
  if (!alive(peer.attachment, place.now())) return;
  peer.setAttachment({ ...peer.attachment, seat, stage: "dialing" });
  say(host, { t: "dial", conn: a.conn!, seat });
}

const current = (place: Place, peer: Peer) => computer(place)?.attachment.id === peer.attachment.id && alive(peer.attachment, place.now());

/** Only the proved host can initiate a request or receive its reply. Never hold
 * the room open for a provider response or put a request on an attachment. */
async function pushCommand(place: Place, peer: Peer, adapter: PushAdapter, command: PushCommand) {
  let outcome: PushOutcome;
  try {
    const hostKey = await place.get("key");
    if (!hostKey || !current(place, peer)) return;
    if (command.t !== "push.drop" && !adapter.envs().includes(command.env)) outcome = { code: "disabled" };
    else outcome = await adapter.command({ room: peer.attachment.room!, hostKey }, command);
  } catch {
    outcome = { code: "temporary" };
  }
  if (current(place, peer)) peer.send(JSON.stringify(pushResult(command, outcome)));
}

/** The Computer's control socket: text only. */
async function control(place: Place, peer: Peer, a: Attachment, data: string | ArrayBuffer | Uint8Array) {
  if (typeof data !== "string") return end(peer, BROKEN, "Text only");
  const said = parseControl(data);
  if (!a.authed) {
    if (said?.t !== "auth") return end(peer, REFUSED, "Prove the key first");
    const known = await place.get("key");
    if (known && known !== said.key) return end(peer, REFUSED, "Not this room's key");
    if (!(await verifySignature(said.key, said.sig, authMessage(a.room!, a.nonce!)))) return end(peer, REFUSED, "Bad signature");
    // Checked again after the awaits: a key stored meanwhile by another socket of this room wins.
    const now = await place.get("key");
    if (now && now !== said.key) return end(peer, REFUSED, "Not this room's key");
    if (!alive(peer.attachment, place.now())) return;
    if (!now) await place.put("key", said.key);
    // One Computer per room, the newest.
    for (const old of withRole(place, "host")) if (old.attachment.id !== a.id) end(old, REPLACED, "Another connection of the Computer");
    peer.setAttachment({ id: a.id, role: "host", room: a.room, authed: true });
    // While it is here the room is not forgotten; this is the fallback should its going be missed.
    await place.put("wake", String(place.now() + ROOM_IDLE));
    say(peer, { t: "ready" });
    if (place.push && current(place, peer)) {
      try {
        const envs = place.push.envs();
        if (envs.length) peer.send(JSON.stringify({ t: "push.cap", v: 1, envs } satisfies PushCap));
      } catch {
        // Connect stays available independently of optional provider configuration.
      }
    }
    return;
  }
  switch (said?.t) {
    case "refuse": {
      const window = living(place, `conn:${said.conn}`).find((p) => p.attachment.role === "window" && p.attachment.stage === "dialing");
      return window && end(window, REFUSED, "No entry");
    }
    case "forget":
      if (place.push) {
        try {
          const hostKey = await place.get("key");
          if (!current(place, peer)) return;
          if (hostKey) place.push.defer(place.push.invalidateRoom({ room: a.room!, hostKey }).catch(() => {}));
        } catch {
          // A failed cleanup must never prevent deletion of the room.
        }
      }
      // The Computer leaves for good: its key goes, and every socket with it.
      await place.forget();
      for (const each of living(place)) end(each, REFUSED, "The room is forgotten");
      return;
    default:
      if (!said && place.push && current(place, peer)) {
        const command = parsePush(data);
        if (command) {
          place.push.defer(pushCommand(place, peer, place.push, command).catch(() => {}));
          return;
        }
      }
      return end(peer, BROKEN, "Not a control frame");
  }
}

/**
 * A socket closed (or failed). One the relay closed itself (gone) has nothing more to say: its
 * other end was dealt with when it was closed.
 */
export async function closed(place: Place, peer: Peer) {
  const a = peer.attachment;
  if (!a.gone) {
    end(peer, 1000, "");
    switch (a.role) {
      case "window":
      case "accept": {
        const other = otherOf(place, a);
        if (other) end(other, 1000, "The other side went");
        break;
      }
      case "pair-host":
      case "pair-window":
        // Once one side goes the pairing is over, whatever its outcome: a code serves once.
        for (const each of living(place)) end(each, 1000, "The pairing is over");
        break;
      case "host":
        if (!a.authed || computer(place)) break;
        // The last Computer went: windows still waiting for it will not be answered, and the
        // room's 90 days start now (unless it was forgotten).
        for (const each of withRole(place, "window")) if (each.attachment.stage !== "joined") end(each, OFFLINE, "The Computer is not connected");
        if (await place.get("key")) await place.put("wake", String(place.now() + ROOM_IDLE));
        break;
    }
  }
  await settle(place);
}

/** The place's alarm: a settle. */
export const woken = settle;
