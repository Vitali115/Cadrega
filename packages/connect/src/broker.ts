import { randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import type { ClientHttp2Stream } from "node:http2";
import { PassThrough } from "node:stream";
import { z } from "zod";
import type { IncomingMessage } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { catalogFrameSchema, catalogOrder, catalogPulseSchema, catalogRowBound, catalogRowsBytes, catalogRowSchema, withoutLive, CATALOG_EMPTY_BYTES, CATALOG_MAX_BYTES, CATALOG_MAX_ROWS, type CatalogActivity, type CatalogBots, type CatalogProjects, type CatalogPulse, type CatalogRow } from "../../contracts/src/catalog";
import type { ComputerStatus } from "../../contracts/src/computers";
import { commandSchema, type MachineKind } from "../../contracts/src/index";
import { readAnswerSchema, subjectRefusalSchema } from "../../contracts/src/continuity";
import { sidebarFlagApplySchema } from "../../contracts/src/sidebar-state";
import { shownName } from "../../contracts/src/computers";
import { checkedProjects as projectsOf, hasCatalogFiles, readCatalog, removeCatalog, writeCatalog } from "./catalogs";
import { carrierFor, readComputer, type Computer } from "./computer-file";
import { underPairing, writeContact } from "./contacts";
import { fromShellSchema, MAX_COMPUTERS, parseLine, WRITE_REASONS, type FromBroker, type FromShell } from "./control-protocol";
import { showsSecret, startDoor, type Admission, type Door } from "./door";
import { readIdentity } from "./identity";
import { identityDir } from "./app-files";
import { CANCEL, CLIENT_MARK, PROTOCOL_VERSION, receiveBody, sendsEnd, type Ping } from "./mux";
import { readableVersion } from "./probe";
import { unreached } from "./reach-words";
import { READER_ANSWER_DEADLINE, READER_SUMMARY_BYTES, READER_TIMELINE_BYTES, readPiece, TooMuch } from "./read";
import { eventOf, projectEvents, readerCommand, readerEvents } from "./read-lease";
import { eagerBackoff, Session, type Live, type SessionOptions, type SessionState } from "./session";
import { StartFailure } from "./client";
import type { CoreRoute } from "../../shared/src/core-routes";
import { localSocket } from "../../shared/src/local-socket";

/**
 * The broker of this installation (`.test-data/connect/guscio-centrale.md`, §1-§5, §11, §19, §20):
 * ONE process per data folder, started by the main shell, that keeps a session with every paired
 * Computer, reads each one's catalog, and lends the shell's native reader a door onto a Computer for
 * as long as a lease of it lives. It starts nothing (it dials sockets and listens on one); its one
 * client is the shell, on the Unix socket the shell named.
 *
 * - The pairings are read as the shell reads them: each `connect/computers/<K>.json` opened without
 *   following a link, checked on its descriptor, its (device, inode, birth) taken as the pairing's
 *   INCARNATION; read again before every dial and whenever the folder changes. A pairing replaced or
 *   gone retires everything of it. No pairing left at a reading: the broker ends (code 0).
 * - Every frame, save and lease names (broker start, incarnation, generation); a Computer's
 *   generation moves with a new session, a new directory stream, a reset, a push that does not
 *   read. What belongs to an older one is dropped where it arrives, and a lease of it ends.
 * - The catalog is read from the Computer's own projection (`/events?conversationId=&catalog=1`),
 *   every row validated again, and saved under K's lock only while K's pairing is the one read.
 * - A lease admits only the native reader's requests (read-lease.ts), each registered with the
 *   lease's signal: revocation ends work already admitted.
 * - Nothing here prints or logs a token, a lease's token or a door's address with one: the only
 *   token written anywhere is the control token on the ready line, written by main.ts.
 */

export interface BrokerOptions {
  /** The data folder: `connect/computers` its pairings, `connect/catalogs` and `connect/contacts` its saves. */
  data: string;
  /** The control socket's path, named by the shell: bound as it is, nothing removed first. */
  socket: string;
  /** This Mac's wire and readable release: a Computer of another wire is incompatible. */
  wire?: number;
  release?: string;
  /** How a Computer is reached (computer-file.ts `carrierFor` by default). */
  carrier?: (computer: Computer, road: (road: "direct" | "bridge") => void) => SessionOptions["carrier"];
  backoff?: (failures: number) => number;
  /** The whole of one dial (15 s). */
  dialTimeout?: number;
  /** How long another key or another wire waits before asking again (30 min). */
  quiet?: number;
  ping?: Ping;
  /** A wake's PING deadline (3 s). */
  probe?: number;
  /** A save waits this long without changes (2 s), and at most `saveEvery` (10 s) from the first. */
  saveQuiet?: number;
  saveEvery?: number;
  /** Between two directory streams of a session that stays up. */
  directoryBackoff?: (failures: number) => number;
  /** How long K's directory stream may say nothing, not even its heartbeat, before it is closed (DIRECTORY_SILENCE, 45 s). */
  directorySilence?: number;
  /** Total wait for the first valid baseline of an attempt (DIRECTORY_BASELINE, 45 s). */
  directoryBaseline?: number;
  /** The shell's backlog past which it is let go (4 MiB). */
  controlBacklog?: number;
  /** How long a reader may take to take an event before its stream is cut (read-lease.ts READER_DRAIN, 30 s). */
  readerDrain?: number;
  /** Whole deadline for a forwarded reader RPC (read.ts READER_ANSWER_DEADLINE, 30 s). */
  readerAnswerDeadline?: number;
  log?: (line: string) => void;
}

export interface Broker {
  /** The control token, for the ready line. */
  readonly token: string;
  /** Settles with 0 when a reading finds no pairing left. */
  readonly ended: Promise<number>;
  close(): Promise<void>;
}

/** At most this many dials at once, queued in order of waiting (§2.1). */
export const MAX_DIALS = 4;
/** At most this many leases a door (§18.3). */
export const MAX_LEASES = 32;
/**
 * At most this many event streams a lease: the shell's reader reads one chat at a time on one
 * stream, and opens the next as it closes the last (crates/core-client/src/events.rs).
 */
export const MAX_WATCHES = 4;
/** Simultaneous RPCs a lease may admit, including commands whose bodies are still arriving. */
export const MAX_READER_RPCS = 4;
/** What `sidebar.apply` answers once applied (shared-documents.ts): the arrangement's revision. */
const appliedSchema = z.object({ revision: z.number().int().nonnegative() });
/** At most this many of the shell's writes on their way to one Computer at once (`write`). */
export const MAX_WRITES = 16;
/** The ids of the shell's writes an attachment remembers, the latest ones (`write`). */
export const WRITE_IDS = 4096;
/** A shell that reads slower than this falls behind and is dropped (§4). */
export const CONTROL_BACKLOG = 4 << 20;
/** The shell says hello within this, or the connection goes. */
const HELLO_WAIT = 10_000;
const PAIRING = /^([A-Za-z0-9_-]{43})\.json$/;

interface Lease {
  id: string;
  token: string;
  client: string;
  generation: number;
  controller: AbortController;
  /** The reader's event streams, by the chat each watches. */
  watches: Set<{ chat: string; controller: AbortController }>;
  rpcSlots: number;
}

/**
 * A place among the dials: at most `max` at once, the others waiting in order. A dial that waits
 * listens to its session's end only while it waits: the session lives for days and dials again
 * and again, so nothing of a dial stays on it once its place came.
 */
export function dialPlaces(max: number) {
  let used = 0;
  const waiting: Array<() => void> = [];
  const next = () => {
    while (used < max && waiting.length) waiting.shift()!();
  };
  return (signal: AbortSignal) =>
    new Promise<() => void>((resolve, reject) => {
      if (signal.aborted) return reject(new Error("Cadrega Connect is closing"));
      const gone = () => {
        const at = waiting.indexOf(take);
        if (at >= 0) waiting.splice(at, 1);
        reject(new Error("Cadrega Connect is closing"));
      };
      const take = () => {
        signal.removeEventListener("abort", gone);
        used++;
        let given = false;
        resolve(() => {
          if (given) return;
          given = true;
          used--;
          next();
        });
      };
      if (used < max) return take();
      waiting.push(take);
      signal.addEventListener("abort", gone, { once: true });
    });
}

/**
 * The pairings the broker serves: all of them up to MAX_COMPUTERS (control-protocol.ts), and beyond it
 * the earliest paired, by their file's birth (the incarnation's last part), ties by pin. One rule, so
 * the shell is never sent a list its schema refuses, and the same Computers stay served at every reading.
 */
/** Three missed heartbeats of a Computer's catalog stream (its core beats every 15 s): it is silent, and closed. */
export const DIRECTORY_SILENCE = 45_000;
export const DIRECTORY_BASELINE = 45_000;

export function servedPairings<T extends { incarnation: string }>(found: ReadonlyMap<string, T>): { served: Map<string, T>; left: number } {
  if (found.size <= MAX_COMPUTERS) return { served: new Map(found), left: 0 };
  const birth = (incarnation: string) => BigInt(incarnation.split(":")[2] ?? "0");
  const sorted = [...found.entries()].sort(([a, x], [b, y]) => {
    const d = birth(x.incarnation) - birth(y.incarnation);
    return d < 0n ? -1 : d > 0n ? 1 : a < b ? -1 : a > b ? 1 : 0;
  });
  return { served: new Map(sorted.slice(0, MAX_COMPUTERS)), left: found.size - MAX_COMPUTERS };
}

/** What `pairingIncarnation` reads a pairing's file with: node:fs by default, a test's stand-in otherwise. */
export interface PairingFiles {
  openSync(file: string, flags: number): number;
  fstatSync(fd: number, options: { bigint: true }): { isFile(): boolean; dev: bigint; ino: bigint; birthtimeNs: bigint };
  lstatSync(file: string, options: { bigint: true; throwIfNoEntry: false }): { isFile(): boolean; isSymbolicLink(): boolean; dev: bigint; ino: bigint } | undefined;
  closeSync(fd: number): void;
}
const NODE_FILES: PairingFiles = { openSync, fstatSync, lstatSync, closeSync };

/**
 * A pairing's file opened without following a link, its identity read on the descriptor: the
 * incarnation (device, inode, birth), or null.
 *
 * - macOS and Linux, exactly as always: `O_RDONLY | O_NOFOLLOW` (a link refused by the open
 *   itself), then the descriptor's own stat, a regular file.
 * - Windows: `O_NOFOLLOW` does not exist there (Node gives no such flag, and NTFS symbolic links,
 *   junctions and other reparse points are followed by an open). So the NAME is looked at first
 *   without following it (`lstat`): a link, a junction or anything but a regular file is refused
 *   before it is opened. Then it is opened and its descriptor read: a regular file still, and the
 *   same file the name was (device and file index, whenever Windows gives both non-zero), so a
 *   name swapped for a link between the look and the open is refused too.
 */
export function pairingIncarnation(file: string, platform: NodeJS.Platform = process.platform, fs: PairingFiles = NODE_FILES): { fd: number; incarnation: string } | null {
  const windows = platform === "win32";
  let named: ReturnType<PairingFiles["lstatSync"]>;
  if (windows) {
    try {
      named = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
    } catch {
      return null;
    }
    if (!named || named.isSymbolicLink() || !named.isFile()) return null;
  }
  let fd: number;
  try {
    fd = fs.openSync(file, windows ? constants.O_RDONLY : constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    const seen = fs.fstatSync(fd, { bigint: true });
    if (!seen.isFile()) throw new Error("not a file");
    if (windows && named && !sameWindowsFile(named, seen)) throw new Error("not the file its name was");
    return { fd, incarnation: `${seen.dev}:${seen.ino}:${seen.birthtimeNs}` };
  } catch {
    fs.closeSync(fd);
    return null;
  }
}

/** Windows: the name's file and the descriptor's are one, by volume and file index; a zero (a file system that gives none) is not compared. */
function sameWindowsFile(named: { dev: bigint; ino: bigint }, opened: { dev: bigint; ino: bigint }) {
  if (named.dev !== 0n && opened.dev !== 0n && named.dev !== opened.dev) return false;
  if (named.ino !== 0n && opened.ino !== 0n && named.ino !== opened.ino) return false;
  return true;
}

const incarnationOf = (file: string) => pairingIncarnation(file);

/** A reader's command, read whole when asked (read.ts, at most `BROKER_LIMITS.readerBody`); abandoned when `signal` aborts. */
async function readBody(req: IncomingMessage, signal: AbortSignal): Promise<Buffer | "too-big" | "gone"> {
  const abort = () => req.destroy();
  signal.addEventListener("abort", abort, { once: true });
  try {
    if (signal.aborted) return "gone";
    return await readPiece(req, "readerBody");
  } catch (error) {
    return error instanceof TooMuch ? "too-big" : "gone";
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

class Peer {
  session!: Session;
  generation = 0;
  retired = false;
  road?: "direct" | "bridge";
  /** The kind of Mac it is, as its last hello said. */
  machine?: MachineKind;
  /** Its roads are the ones it dials (`road` above): never the direct road at home, which only a window's client takes. */
  status: ComputerStatus & { reach: { road?: "direct" | "bridge" } };
  /** The rows as the broker holds them: live (`live`), or as saved for this incarnation. */
  rows = new Map<string, CatalogRow>();
  rowBytes = CATALOG_EMPTY_BYTES;
  pulses = new Map<string, CatalogPulse>();
  total = 0;
  /** Delivery 2: its projects in its owner's order (saved with the rows), and its activity (live only). */
  projects?: CatalogProjects;
  activity?: CatalogActivity;
  /** Delivery 4: how many live Bots it has, as its live catalog says (live only, as `activity`). */
  bots?: CatalogBots;
  live = false;
  seenAt?: number;
  savedSeenAt?: number;
  directory?: ClientHttp2Stream;
  directoryFailures = 0;
  /** The shell's writes on their way to this Computer (`write`). */
  writes = 0;
  directoryTimer?: NodeJS.Timeout;
  dirty = false;
  firstDirty?: number;
  saveTimer?: NodeJS.Timeout;
  saving: Promise<void> = Promise.resolve();
  queued = false;
  door?: Promise<Door>;
  leases = new Map<string, Lease>();

  constructor(
    readonly pin: string,
    readonly incarnation: string,
    readonly computer: Computer,
    here: string,
  ) {
    this.status = { reach: { state: "unknown" }, access: { state: "unknown" }, version: { state: "unknown", here } };
  }

  get name() {
    return shownName(this.computer.name);
  }

  /** A chat of this Computer's LIVE catalog. */
  inCatalog(chat: string) {
    return this.live && this.rows.has(chat);
  }
}

export async function startBroker(options: BrokerOptions): Promise<Broker> {
  // Delivery 4: this Computer's own pin (its Connect identity's fingerprint, the same function the
  // other side's host stamps it with), read once before anything listens; none if it does not read.
  const selfPin = await readIdentity(identityDir(options.data)).then((identity) => identity.fingerprint, () => undefined);
  const token = randomBytes(32).toString("hex");
  /** This start's mark: with a Computer's incarnation and generation, the fence of every frame and lease. */
  const start = randomBytes(8).toString("hex");
  const log = (line: string) => options.log?.(`broker: ${line}`);
  const computers = join(options.data, "connect", "computers");
  const here = (options.release ?? "").slice(0, 120);
  const places = dialPlaces(MAX_DIALS);
  const peers = new Map<string, Peer>();
  let closed = false;
  /** The files this broker is writing now (a Computer's contact, a save): `close()` waits for them. */
  const writing = new Set<Promise<unknown>>();
  function track(work: Promise<unknown>) {
    writing.add(work);
    void work.finally(() => writing.delete(work)).catch(() => {});
  }
  let finish!: (code: number) => void;
  const ended = new Promise<number>((resolve) => (finish = resolve));

  // ── The control socket: one client, the shell ────────────────────────────────────────────────
  interface Control {
    socket: Socket;
    hello: boolean;
    watching: boolean;
    /** The ids of the writes this attachment took, the latest WRITE_IDS (`write`). */
    writeIds?: Set<string>;
  }
  let attached: Control | undefined;
  const sameToken = (given: string) => given.length === token.length && timingSafeEqual(Buffer.from(given), Buffer.from(token));

  function send(control: Control | undefined, message: FromBroker) {
    if (!control || control !== attached || control.socket.destroyed) return;
    // A shell that does not read is let go, with everything it held (§4, §19.10). Its one socket
    // carries every Computer's frames and the broker's own, so no Computer's stream waits on it:
    // what it holds is at most CONTROL_BACKLOG and the one frame written past it.
    if (control.socket.writableLength > (options.controlBacklog ?? CONTROL_BACKLOG)) return void drop(control, "it fell behind");
    control.socket.write(JSON.stringify(message) + "\n");
  }
  const tell = (message: FromBroker) => send(attached, message);
  const watching = () => (attached?.watching ? attached : undefined);

  /** The shell's attachment ends: every lease and reader of it retires at once. */
  function drop(control: Control, why: string) {
    control.socket.destroy();
    if (attached !== control) return;
    attached = undefined;
    log(`the shell let go (${why}): every lease ends`);
    for (const peer of peers.values()) for (const lease of [...peer.leases.values()]) endLease(peer, lease, "closed", false);
  }

  function received(control: Control, line: string) {
    if (!control.hello) {
      const hello = parseLine(fromShellSchema, line);
      // Its form first (the schema), then its bytes, in constant time.
      if (hello?.type !== "hello" || !sameToken(hello.token)) return void control.socket.destroy();
      control.hello = true;
      // A second attachment with the token replaces the first, and ends its leases.
      if (attached) drop(attached, "another attachment");
      attached = control;
      // Delivery 4: this Computer's own pin, as a paired Computer sees it (control-protocol.ts `welcome.selfPin`).
      return send(control, { type: "welcome", ...(selfPin ? { selfPin } : {}) });
    }
    if (control !== attached) return;
    const message = parseLine(fromShellSchema, line);
    if (!message) return log("a line from the shell that is no message of the protocol was set aside");
    void handle(control, message);
  }

  async function handle(control: Control, message: FromShell) {
    switch (message.type) {
      case "hello":
        return;
      case "directory.watch": {
        control.watching = true;
        tellComputers();
        for (const peer of peers.values()) sendCatalog(peer);
        return;
      }
      case "wake":
        return wakeAll(message.why);
      case "try":
        return void peers.get(message.computer)?.session.now();
      case "lease.open":
        return openLease(control, message);
      case "read":
      case "flag":
        return void write(control, message);
      case "lease.close":
        for (const peer of peers.values()) {
          const lease = peer.leases.get(message.lease);
          if (lease) endLease(peer, lease, "closed", false);
        }
        return;
    }
  }

  const server: Server = createServer((socket) => {
    const control: Control = { socket, hello: false, watching: false };
    const timer = setTimeout(() => {
      if (!control.hello) socket.destroy();
    }, HELLO_WAIT);
    timer.unref();
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      clearTimeout(timer);
      if (attached === control) drop(control, "its socket closed");
    });
    // One line at a time, read when the last one is done (read.ts): a line past its bound ends it.
    void (async () => {
      while (!socket.destroyed) {
        let line: Buffer;
        try {
          line = await readPiece(socket, "control", { delimiter: "\n" });
        } catch {
          return void socket.destroy();
        }
        received(control, line.toString("utf8"));
      }
    })();
  });
  // The shell named a fresh socket in its private run folder: bound as it is, nothing removed first,
  // a name already there a refusal (docs/shell.md, «What a shell keeps in the temporary folder»).
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) =>
      reject(error.code === "EADDRINUSE" ? new StartFailure(`Cadrega Connect: the broker's socket ${options.socket} is taken: nothing is bound there`) : error),
    );
    // Windows: the named pipe made from that path (local-socket.ts); the shell connects to the same.
    server.listen(localSocket(options.socket), () => resolve());
  });
  server.on("error", (error) => log(error.message));

  // ── What the shell is told ───────────────────────────────────────────────────────────────────
  const generationOf = (peer: Peer) => ({ start, n: peer.generation });
  const frameOf = (peer: Peer) => ({ computer: peer.pin, incarnation: peer.incarnation, generation: generationOf(peer) });

  function tellComputers() {
    const control = watching();
    if (!control) return;
    send(control, {
      type: "computers",
      list: [...peers.values()].map((p) => ({ computer: p.pin, name: p.name, incarnation: p.incarnation, status: p.status, ...(p.seenAt !== undefined ? { seenAt: p.seenAt } : {}), ...(p.machine ? { machine: p.machine } : {}) })),
    });
  }

  function sendCatalog(peer: Peer) {
    const control = watching();
    if (!control) return;
    const rows = [...peer.rows.values()].sort(catalogOrder);
    send(control, {
      type: "catalog",
      ...frameOf(peer),
      live: peer.live,
      ...(peer.seenAt !== undefined ? { seenAt: peer.seenAt } : {}),
      total: Math.max(peer.total, rows.length),
      rows,
      ...(peer.live ? { pulses: Object.fromEntries(peer.pulses) } : {}),
      ...(peer.projects ? { projects: peer.projects } : {}),
      ...(peer.live && peer.activity ? { activity: peer.activity } : {}),
      ...(peer.live && peer.bots ? { bots: peer.bots } : {}),
    });
  }

  // ── Status: four facts kept apart (ComputerStatus), from the session's states ────────────────
  function setStatus(peer: Peer, state: SessionState) {
    const now = Date.now();
    const s = peer.status;
    switch (state.kind) {
      case "connecting": {
        const reach = { ...s.reach, checkedAt: now };
        if (reach.state !== "unreachable") {
          reach.state = "connecting";
          reach.why = undefined;
        }
        peer.status = { ...s, reach };
        break;
      }
      case "up":
        peer.status = {
          reach: { state: "reachable", ...(peer.road ? { road: peer.road } : {}), lastContact: now, checkedAt: now },
          access: { state: "ok", since: now },
          version: { state: "same", here, there: readableVersion(state.core).slice(0, 120) },
        };
        break;
      case "incompatible":
        peer.status = {
          reach: { state: "reachable", ...(peer.road ? { road: peer.road } : {}), lastContact: now, checkedAt: now },
          access: { state: "ok", since: now },
          version: { state: "other", here, there: readableVersion(state.there).slice(0, 120), older: state.older },
        };
        break;
      case "pin": {
        // Another key answered: nothing it says is the Computer's.
        const said = unreached({ at: "pin" });
        peer.status = { ...s, reach: { state: "unreachable", checkedAt: now, why: said.why }, ...(said.access ? { access: said.access } : {}) };
        break;
      }
      case "unreachable": {
        if (state.stage === "hello") {
          // Closed inside an authenticated channel: most often not in its trust list, but unsigned.
          peer.status = { ...s, reach: { state: "reachable", ...(peer.road ? { road: peer.road } : {}), lastContact: now, checkedAt: now }, access: { state: "unconfirmed", since: now } };
          break;
        }
        // The words are the look's own (reach-words.ts): a bridge that turned the ticket away is access not confirmed, never «removed».
        const said = unreached(state.stage === "carrier" ? { at: "carrier", error: state.error, bridge: !!peer.computer.relay } : { at: "channel" });
        const lastContact = s.reach.lastContact;
        peer.status = { ...s, reach: { state: "unreachable", checkedAt: now, why: said.why, ...(lastContact ? { lastContact } : {}) }, ...(said.access ? { access: said.access } : {}) };
        break;
      }
      case "refused":
      case "closed":
        return;
    }
    // Delivery 2, «da quando»: since when it is in this state, moved only when the state changed.
    const since = peer.status.reach.state === s.reach.state ? s.reach.since : now;
    if (since !== undefined) peer.status = { ...peer.status, reach: { ...peer.status.reach, since } };
    tellComputers();
  }

  // ── Leases and doors ─────────────────────────────────────────────────────────────────────────
  function endLease(peer: Peer, lease: Lease, why: "closed" | "retired" | "incompatible" | "generation" | "broker", told = true) {
    if (peer.leases.get(lease.id) !== lease) return;
    peer.leases.delete(lease.id);
    lease.controller.abort();
    if (told) tell({ type: "lease.ended", lease: lease.id, why });
  }

  /** A watch whose chat left the live catalog is closed; the lease stays. */
  function closeLeftWatches(peer: Peer) {
    for (const lease of peer.leases.values())
      for (const watch of lease.watches) if (watch.chat && !peer.inCatalog(watch.chat)) watch.controller.abort();
  }

  function leaseOf(peer: Peer, req: IncomingMessage, local: string) {
    let found: Lease | undefined;
    // Every live lease of the door is compared, so the time taken says nothing of which matched.
    for (const lease of peer.leases.values()) if (showsSecret(req, local, lease.token) && !found) found = lease;
    return found;
  }

  async function admitReader(peer: Peer, req: IncomingMessage, ask: { route: CoreRoute; upgrade: boolean; local: string }): Promise<Admission> {
    const lease = leaseOf(peer, req, ask.local);
    if (!lease || lease.generation !== peer.generation || lease.controller.signal.aborted) return { refused: 401, error: "No lease of this Computer" };
    // A reader reads its chat's events as a stream and nothing else upgrades.
    if (ask.upgrade) return { refused: 403, error: "A reader's events are a stream, never a socket" };
    const signal = lease.controller.signal;
    if (ask.route.id === "events") {
      if (!/(^|,)\s*text\/event-stream\s*(;|,|$)/i.test(String(req.headers.accept ?? ""))) return { refused: 403, error: "A reader's events are a stream" };
      const asked = readerEvents(new URL(req.url ?? "/", ask.local), lease.client, (chat) => peer.inCatalog(chat));
      if (!asked.ok) return { refused: 403, error: asked.why };
      if (lease.watches.size >= MAX_WATCHES) return { refused: 403, error: `A lease reads at most ${MAX_WATCHES} event streams at once` };
      const watch = { chat: asked.conversationId, controller: new AbortController() };
      lease.watches.add(watch);
      return {
        signal: AbortSignal.any([signal, watch.controller.signal]),
        answer: (from, to) => void projectEvents(asked.conversationId, from, to, { drain: options.readerDrain }),
        done: () => lease.watches.delete(watch),
      };
    }
    if (ask.route.id === "rpc") {
      if (lease.rpcSlots >= MAX_READER_RPCS) return { refused: 429, error: `Questo lettore può fare al più ${MAX_READER_RPCS} richieste insieme` };
      lease.rpcSlots++;
      const done = () => { lease.rpcSlots--; };
      let admitted = false;
      try {
        const body = await readBody(req, signal);
        // Checked again after the wait: the lease may have ended, the catalog moved.
        if (signal.aborted || peer.leases.get(lease.id) !== lease) return { refused: 401, error: "The lease ended" };
        if (body === "too-big") return { refused: 413, error: "A reader's command is at most 1 MiB" };
        if (body === "gone") return { refused: 403, error: "The request went" };
        const verdict = readerCommand(body, (chat) => peer.inCatalog(chat));
        if (verdict.kind === "refused") return { refused: 403, error: verdict.why };
        admitted = true;
        if (verdict.kind === "answer") return { done, answered: { status: 200, body: { result: verdict.result } } };
        return {
          done,
          signal,
          body,
          answerLimit: {
            bytes: verdict.method === "timeline.page" ? READER_TIMELINE_BYTES : READER_SUMMARY_BYTES,
            ms: options.readerAnswerDeadline ?? READER_ANSWER_DEADLINE,
          },
        };
      } finally {
        if (!admitted) done();
      }
    }
    return { refused: 403, error: "Not a reader's route" };
  }

  function doorOf(peer: Peer) {
    return (peer.door ??= startDoor({
      session: {
        get: async () => {
          const live = peer.session.current;
          if (!live || peer.retired) throw new Error("The Computer is not connected");
          return { session: live.session, core: live.core };
        },
      },
      admit: (req, ask) => admitReader(peer, req, ask),
      log: (line) => log(line),
    }));
  }

  async function openLease(control: Control, message: Extract<FromShell, { type: "lease.open" }>) {
    const refuse = (why: "not-paired" | "incompatible" | "unreachable" | "pin" | "limit" | "stale") => send(control, { type: "lease.refused", id: message.id, why });
    const verdict = (peer: Peer | undefined) => {
      if (!peer || peer.retired) return "not-paired" as const;
      if (message.incarnation !== peer.incarnation || message.generation.start !== start || message.generation.n !== peer.generation) return "stale" as const;
      if (peer.session.state.kind === "incompatible") return "incompatible" as const;
      if (peer.session.state.kind === "pin") return "pin" as const;
      if (!peer.session.current || !peer.live) return "unreachable" as const;
      if (peer.leases.size >= MAX_LEASES) return "limit" as const;
      return undefined;
    };
    const peer = peers.get(message.computer);
    const before = verdict(peer);
    if (before) return refuse(before);
    let door: Door;
    try {
      door = await doorOf(peer!);
    } catch (error) {
      log(`the door of «${peer!.name}» did not open (${(error as Error).message})`);
      return refuse("unreachable");
    }
    // Everything again after the wait: a command that finds its subject gone ends.
    const after = verdict(peers.get(message.computer) === peer ? peer : undefined);
    if (control !== attached) return;
    if (after) return refuse(after);
    const lease: Lease = {
      id: `l${randomBytes(8).toString("hex")}`,
      token: randomBytes(32).toString("hex"),
      client: `lease-${randomBytes(16).toString("hex")}`,
      generation: peer!.generation,
      controller: new AbortController(),
      watches: new Set(),
      rpcSlots: 0,
    };
    peer!.leases.set(lease.id, lease);
    send(control, { type: "lease", id: message.id, lease: lease.id, ...frameOf(peer!), url: door.origin, token: lease.token, client: lease.client });
  }

  // ── A Computer's generations, its directory stream, its saves ────────────────────────────────
  function newGeneration(peer: Peer, why: "incompatible" | "generation") {
    peer.generation++;
    closeDirectory(peer);
    // Rows stay still until the next baseline; nothing is redrawn before it (§5).
    peer.live = false;
    for (const lease of [...peer.leases.values()]) endLease(peer, lease, why);
  }

  /** Invalidate the old reader immediately, even when the Computer itself is still reachable. */
  function suspendCatalog(peer: Peer) {
    newGeneration(peer, "generation");
    sendCatalog(peer);
    void save(peer, true);
  }

  function closeDirectory(peer: Peer) {
    clearTimeout(peer.directoryTimer);
    const stream = peer.directory;
    peer.directory = undefined;
    if (stream && !stream.closed && !stream.destroyed) stream.close(CANCEL);
  }

  /**
   * A directory stream that says nothing for three of its core's heartbeats (the catalog hub beats
   * every 15 s, server.ts) is closed, whatever the session's PINGs say: a stream can go silent while
   * its session stays healthy, and its rows would stay «live» for ever (found by the scene with a
   * held stream, 48 s). Closing it is a directory's end: the reader is suspended, the rows go
   * `live:false` with a new generation, and a new stream is opened after `directoryBackoff`. The same
   * 45 s as the shell's own reader (crates/core-client events.rs, SILENCE).
   */
  function openDirectory(peer: Peer) {
    const live = peer.session.current;
    if (!live || peer.retired || closed) return;
    const generation = peer.generation;
    const current = () => !peer.retired && !closed && peer.generation === generation;
    let stream: ClientHttp2Stream;
    try {
      stream = live.session.request(
        {
          ":method": "GET",
          ":path": "/events?conversationId=&catalog=1",
          ":authority": new URL(live.core.origin).host,
          ":scheme": "http",
          accept: "text/event-stream",
          [CLIENT_MARK]: String(PROTOCOL_VERSION),
        },
        { endStream: true },
      );
    } catch {
      return directoryEnded(peer, generation);
    }
    peer.directory = stream;
    const baselineDeadline = performance.now() + (options.directoryBaseline ?? DIRECTORY_BASELINE);
    const silence = options.directorySilence ?? DIRECTORY_SILENCE;
    stream.on("error", () => {});
    stream.once("response", (headers) => {
      if (Number(headers[":status"]) !== 200) stream.close(CANCEL);
    });
    stream.once("close", () => directoryEnded(peer, generation));
    // The broker's own read of K's catalog, over K's one session, one event at a time when the last
    // one is done (read.ts): an event that does not read, or one past its bound, cuts it.
    void (async () => {
      while (current()) {
        const timeout = peer.live ? silence : baselineDeadline - performance.now();
        if (timeout <= 0) return void stream.close(CANCEL);
        let block: Buffer;
        try {
          block = await readPiece(stream, "event", { delimiter: "\n\n", timeout });
        } catch {
          return void stream.close(CANCEL);
        }
        if (!current()) return;
        if (!peer.live && performance.now() >= baselineDeadline) return void stream.close(CANCEL);
        const event = eventOf(block.toString("utf8"));
        if (event && "comment" in event) {
          if (peer.live) peer.seenAt = Date.now();
          continue;
        }
        if (!event || !frame(peer, event.data)) return void stream.close(CANCEL);
      }
    })();
  }

  /**
   * The shell's wake (wire 4, the stage 3 design, «Fissata, archiviata, di nuovo raggiungibile»):
   * every session is probed (PING; one down is dialed at once), and, after the Mac slept or its
   * network came back, every Computer with a session gets a FRESH catalog base whatever its PING
   * says: a new generation (its rows «visto…» until the base, its leases ended, so its reader
   * attaches to the new one), and a new directory stream at once, a reopening already waiting
   * folded into this one. The old stream's frames belong to the old generation and are dropped
   * where they arrive (`openDirectory`'s `current`). A session that is not up opens its stream
   * when it comes up, as always. An activation of the window only probes.
   */
  function wakeAll(why: "wake" | "network" | "activation") {
    for (const peer of peers.values()) {
      peer.session.wake();
      if (why !== "activation") freshBase(peer);
    }
  }

  function freshBase(peer: Peer) {
    if (peer.retired || closed || !peer.session.current) return;
    clearTimeout(peer.directoryTimer);
    peer.directoryTimer = undefined;
    suspendCatalog(peer);
    tellComputers();
    openDirectory(peer);
  }

  /**
   * Wire 4, the shell's two writes (control-protocol.ts `read`, `flag`): sent by the broker, once,
   * on the session of the Computer the message names, never through a lease or a door. Before
   * anything leaves: the pairing, the incarnation and generation the gesture was made on (the
   * Computer's current ones, its catalog live), the chat in that live catalog, a session now. The
   * body is made here from the message's checked fields, with the contract's own schemas (the
   * reading by the command schema, the pin or archive by `sidebarFlagApplySchema`); nothing of the
   * message is sent as it came. One `written` line answers each: `done` (a reading's pair), `refused`
   * (nothing applied, with its reason), or `unknown` (sent once, its answer lost, cut, late for
   * another generation, or not readable; never sent again: the next catalog base says the truth).
   */
  function write(control: Control, m: Extract<FromShell, { type: "read" | "flag" }>) {
    // Sent once: a line repeated with an id this attachment already took is dropped, with no second
    // answer (the first line's `written` answers that id). The latest WRITE_IDS ids are kept; one
    // repeated after that many others would be taken again (both writes are idempotent on the core).
    const ids = (control.writeIds ??= new Set<string>());
    if (ids.has(m.id)) return log("a write repeated with an id already taken was dropped");
    ids.add(m.id);
    if (ids.size > WRITE_IDS) ids.delete(ids.values().next().value!);
    const said = (outcome: "done" | "refused" | "unknown", extra: { reason?: (typeof WRITE_REASONS)[number]; state?: { outcome: number; seen: number } } = {}) => {
      if (control === attached) send(control, { type: "written", id: m.id, computer: m.computer, incarnation: m.incarnation, generation: m.generation, outcome, ...extra });
    };
    const peer = peers.get(m.computer);
    if (!peer || peer.retired) return said("refused", { reason: "not-paired" });
    const current = () => !peer.retired && !closed && peer.live && m.incarnation === peer.incarnation && m.generation.start === start && m.generation.n === peer.generation;
    if (!current()) return said("refused", { reason: "stale" });
    if (!peer.inCatalog(m.conversationId)) return said("refused", { reason: "not-in-catalog" });
    const live = peer.session.current;
    if (!live) return said("refused", { reason: "unreachable" });
    if (peer.writes >= MAX_WRITES) return said("refused", { reason: "limit" });
    let body: string;
    try {
      body = JSON.stringify(
        m.type === "read"
          ? commandSchema.parse(m.unread ? { method: "conversation.read", conversationId: m.conversationId, unread: true } : { method: "conversation.read", conversationId: m.conversationId, through: m.through })
          : sidebarFlagApplySchema.parse({ method: "sidebar.apply", ops: [m.flag === "pin" ? { type: "chat.pin", id: m.conversationId, pinned: m.value } : { type: "chat.archive", id: m.conversationId, archived: m.value }] }),
      );
    } catch {
      return said("refused", { reason: "rejected" });
    }
    let stream: ClientHttp2Stream;
    try {
      stream = live.session.request(
        {
          ":method": "POST",
          ":path": "/rpc",
          ":authority": new URL(live.core.origin).host,
          ":scheme": "http",
          "content-type": "application/json",
          [CLIENT_MARK]: String(PROTOCOL_VERSION),
        },
        { endStream: false, waitForTrailers: true },
      );
    } catch {
      // The session went before a byte was sent.
      return said("refused", { reason: "unreachable" });
    }
    peer.writes++;
    stream.on("error", () => {});
    // As the door sends a body (door.ts): whole, then the end trailer the host waits for.
    sendsEnd(stream);
    const answered = answerOf(stream, options.readerAnswerDeadline ?? READER_ANSWER_DEADLINE);
    stream.end(body);
    void answered.then((answer) => {
      peer.writes--;
      // An answer of another generation, or of a Computer retired meanwhile, is dropped.
      if (!answer || !current()) return said("unknown");
      // Done only when the broker read the core's success as the contract says it: a reading's
      // pair (`readAnswerSchema`), an arrangement's revision. Anything else is unknown.
      if (answer.status === 200) {
        const result = (answer.data as { result?: unknown } | undefined)?.result;
        if (m.type === "flag") return appliedSchema.safeParse(result).success ? said("done") : said("unknown");
        const state = readAnswerSchema.safeParse(result);
        return state.success ? said("done", { state: state.data }) : said("unknown");
      }
      if (answer.status === 409) {
        const refusal = subjectRefusalSchema.safeParse(answer.data);
        return said("refused", { reason: refusal.success ? refusal.data.conflict.code : "rejected" });
      }
      if (answer.status >= 400 && answer.status < 500) return said("refused", { reason: "rejected" });
      return said("unknown");
    });
  }

  /**
   * A write's answer, its status and its JSON, read whole within its bound and its deadline:
   * whole only when its end trailer came (mux.ts `receiveBody`), so a cut answer is never taken
   * for one; undefined when it does not come so.
   */
  function answerOf(stream: ClientHttp2Stream, ms: number): Promise<{ status: number; data: unknown } | undefined> {
    const whole = new PassThrough();
    receiveBody(stream).pipe(whole, () => whole.destroy());
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        stream.close(CANCEL);
        resolve(undefined);
      }, ms);
      timer.unref();
      let responded = false;
      // Closed before any answer: lost. After its headers, its body's read says how it ended.
      stream.once("close", () => {
        if (!responded) {
          clearTimeout(timer);
          resolve(undefined);
        }
      });
      stream.once("response", (headers) => {
        responded = true;
        const status = Number(headers[":status"]);
        readPiece(whole, "writeAnswer", { timeout: ms }).then(
          (bytes) => {
            clearTimeout(timer);
            let data: unknown;
            try {
              data = JSON.parse(bytes.toString("utf8"));
            } catch {
              data = undefined;
            }
            resolve(Number.isInteger(status) ? { status, data } : undefined);
          },
          () => {
            clearTimeout(timer);
            stream.close(CANCEL);
            resolve(undefined);
          },
        );
      });
    });
  }

  /** The directory stream of `generation` ended: a new generation, a new stream after a while, if the session stays. */
  function directoryEnded(peer: Peer, generation: number) {
    if (peer.retired || closed || peer.generation !== generation) return;
    if (!peer.session.current) return;
    suspendCatalog(peer);
    tellComputers();
    const wait = (options.directoryBackoff ?? ((n) => Math.min(60_000, 1000 * 2 ** n)))(peer.directoryFailures++);
    peer.directoryTimer = setTimeout(() => openDirectory(peer), wait);
    peer.directoryTimer.unref();
  }

  /** One event of K's directory stream; false when it does not read (the stream is then cut, a new generation follows). */
  function frame(peer: Peer, text: string): boolean {
    let parsed;
    try {
      parsed = catalogFrameSchema.safeParse(JSON.parse(text));
    } catch {
      return false;
    }
    if (!parsed.success) return false;
    const f = parsed.data;
    const now = Date.now();
    switch (f.type) {
      case "catalog": {
        const rows = new Map<string, CatalogRow>();
        for (const row of f.rows) {
          const read = catalogRowSchema.safeParse(row);
          if (read.success) rows.set(read.data.id, read.data);
        }
        const bytes = catalogRowsBytes(rows.values());
        if (bytes > CATALOG_MAX_BYTES) return false;
        peer.rows = rows;
        peer.rowBytes = bytes;
        peer.pulses = new Map();
        for (const [chat, pulse] of Object.entries(f.pulses)) {
          const read = catalogPulseSchema.safeParse(pulse);
          if (read.success && peer.rows.has(chat)) peer.pulses.set(chat, read.data);
        }
        peer.total = f.total;
        // Delivery 2: on a baseline, the block present is the block and absent is none.
        const projects = projectsOf(f.projects);
        if (projects === false) return false;
        peer.projects = projects;
        peer.activity = f.activity;
        // Delivery 4: on a baseline, absent is unknown (a Computer before delivery 4).
        peer.bots = f.bots;
        peer.live = true;
        peer.seenAt = now;
        peer.directoryFailures = 0;
        closeLeftWatches(peer);
        sendCatalog(peer);
        tellComputers();
        markDirty(peer);
        return true;
      }
      case "catalog.rows": {
        // A change before its baseline is no change of anything held.
        if (!peer.live) return false;
        const upsert: CatalogRow[] = [];
        const remove = new Set<string>(f.remove);
        for (const row of f.upsert) {
          const read = catalogRowSchema.safeParse(row);
          if (read.success) upsert.push(read.data);
          else {
            // A row that does not read is not shown: what was held of that chat goes.
            const id = (row as { id?: unknown })?.id;
            if (typeof id === "string" && peer.rows.has(id)) remove.add(id);
          }
        }
        // The limits hold across deltas, or the stream is not the core's: the change is counted
        // before anything held moves, so one that would pass them is never applied.
        let size = peer.rows.size;
        let bytes = peer.rowBytes;
        for (const id of remove) {
          const row = peer.rows.get(id);
          if (!row) continue;
          size--;
          bytes -= catalogRowBound(row, JSON.stringify(row));
        }
        // The live flag counts in no bound (catalog.ts `catalogRowBound`), and a change of it alone
        // is not saved (the cache never holds it: catalogs.ts). Alone: some row's flag flipped and
        // nothing else moved; any other delta, one that changes nothing included, saves as before.
        let live = !remove.size && f.projects === undefined && f.activity === undefined && f.bots === undefined && f.total === peer.total;
        let flipped = false;
        for (const row of upsert) {
          const previous = peer.rows.get(row.id);
          if (previous) bytes -= catalogRowBound(previous, JSON.stringify(previous));
          else size++;
          bytes += catalogRowBound(row, JSON.stringify(row));
          if (live && (!previous || JSON.stringify(withoutLive(previous)) !== JSON.stringify(withoutLive(row)))) live = false;
          if (previous && previous.silent !== row.silent) flipped = true;
        }
        live &&= flipped;
        if (size > CATALOG_MAX_ROWS || bytes > CATALOG_MAX_BYTES) return false;
        // Delivery 2: on a delta, the block present replaces (a reorder alone), absent keeps.
        const projects = f.projects === undefined ? undefined : projectsOf(f.projects);
        if (projects === false) return false;
        if (f.projects !== undefined) peer.projects = projects;
        if (f.activity !== undefined) peer.activity = f.activity;
        if (f.bots !== undefined) peer.bots = f.bots;
        for (const id of remove) {
          peer.rows.delete(id);
          peer.pulses.delete(id);
        }
        for (const row of upsert) peer.rows.set(row.id, row);
        peer.rowBytes = bytes;
        peer.total = f.total;
        peer.seenAt = now;
        closeLeftWatches(peer);
        send(watching(), {
          type: "rows",
          ...frameOf(peer),
          upsert,
          ...(remove.size ? { remove: [...remove] } : {}),
          total: Math.max(peer.total, peer.rows.size),
          ...(f.projects !== undefined && peer.projects ? { projects: peer.projects } : {}),
          ...(f.activity !== undefined ? { activity: f.activity } : {}),
          ...(f.bots !== undefined ? { bots: f.bots } : {}),
        });
        if (!live) markDirty(peer);
        return true;
      }
      case "catalog.pulse": {
        if (!peer.rows.has(f.conversationId)) return true;
        const read = f.pulse === null ? null : catalogPulseSchema.safeParse(f.pulse);
        const pulse = read && read.success ? read.data : null;
        if (pulse) peer.pulses.set(f.conversationId, pulse);
        else peer.pulses.delete(f.conversationId);
        send(watching(), { type: "pulse", ...frameOf(peer), chat: f.conversationId, pulse });
        return true;
      }
      case "reset":
        // End this attempt like any other loss. The close path alone opens the next directory.
        return false;
    }
  }

  function markDirty(peer: Peer) {
    peer.dirty = true;
    const now = Date.now();
    peer.firstDirty ??= now;
    clearTimeout(peer.saveTimer);
    const quiet = options.saveQuiet ?? 2000, every = options.saveEvery ?? 10_000;
    peer.saveTimer = setTimeout(() => void save(peer), Math.max(0, Math.min(quiet, peer.firstDirty + every - now)));
    peer.saveTimer.unref();
  }

  /**
   * K's rows saved as they are now, as ONE operation under K's publication lock, only while K's
   * pairing is the one this broker read and the generation the one they were seen in (§11): a save
   * that races «Dimentica» finds the pairing gone and writes nothing.
   */
  function save(peer: Peer, final = false): Promise<void> {
    clearTimeout(peer.saveTimer);
    // An idle heartbeat need not write to disk. At a loss or close, keep the last one too.
    const needed = () => peer.dirty || (final && peer.seenAt !== peer.savedSeenAt);
    // At most one save waits behind the one under way.
    if (!needed() || peer.retired || peer.queued) return peer.saving;
    peer.queued = true;
    peer.saving = peer.saving.then(async () => {
      peer.queued = false;
      if (peer.retired || !needed()) return;
      try {
        const kept = await underPairing(options.data, peer.pin, peer.incarnation, async (hold) => {
          // Take the current generation's rows after both waits, under the pairing's lock.
          if (peer.retired || !needed()) return;
          peer.dirty = false;
          peer.firstDirty = undefined;
          const saved = { incarnation: peer.incarnation, seenAt: peer.seenAt ?? Date.now(), total: Math.max(peer.total, peer.rows.size), rows: [...peer.rows.values()].sort(catalogOrder), ...(peer.projects ? { projects: peer.projects } : {}) };
          try {
            await writeCatalog(hold, options.data, peer.pin, saved);
            peer.savedSeenAt = saved.seenAt;
          } catch (error) {
            peer.dirty = true;
            throw error;
          }
        });
        if (!kept.done) log(`«${peer.name}»: its pairing changed, its catalog is not saved`);
      } catch (error) {
        log(`«${peer.name}»: the catalog could not be saved (${(error as Error).message})`);
      }
    });
    track(peer.saving);
    return peer.saving;
  }

  // ── Pairings: read as the shell reads them, again and again ──────────────────────────────────
  async function makePeer(pin: string, incarnation: string, computer: Computer): Promise<Peer | undefined> {
    const catalog = await readCatalog(options.data, pin);
    let saved = catalog?.incarnation === incarnation ? catalog : undefined;
    // Ordinary starts need no publication lock. If there is something to remove,
    // reread under the pin's lock before deleting a superseded incarnation.
    if (!saved && (catalog || await hasCatalogFiles(options.data, pin))) {
      if (closed) return undefined;
      try {
        const checking = underPairing(options.data, pin, incarnation, async (hold) => {
          const current = await readCatalog(options.data, pin);
          if (current?.incarnation === incarnation) return current;
          await removeCatalog(hold, options.data, pin);
        });
        track(checking.catch(() => {}));
        const checked = await checking;
        if (!checked.done) {
          again = true;
          return undefined;
        }
        saved = checked.value || undefined;
      } catch (error) {
        log(`«${shownName(computer.name)}»: its old catalog could not be removed (${(error as Error).message})`);
      }
    }
    let identity;
    try {
      identity = await readIdentity(computer.identity);
    } catch (error) {
      log(`«${shownName(computer.name)}»: this Mac's key does not read (${(error as Error).message})`);
      return undefined;
    }
    const peer = new Peer(pin, incarnation, computer, here);
    // What was saved for THIS pairing is shown, still, until the live baseline (§5, §19.10).
    if (saved) {
      peer.rows = new Map(saved.rows.map((r) => [r.id, r]));
      peer.rowBytes = catalogRowsBytes(peer.rows.values());
      peer.total = saved.total;
      peer.seenAt = peer.savedSeenAt = saved.seenAt;
      if (saved.projects) peer.projects = saved.projects;
    }
    if (closed) return undefined;
    const carrier = (options.carrier ?? ((c, road) => carrierFor(c, (r) => road(r === "relay" ? "bridge" : "direct"))))(computer, (road) => (peer.road = road));
    peer.session = new Session({
      carrier,
      hostFingerprint: pin,
      identity,
      ping: options.ping,
      dialTimeout: options.dialTimeout ?? 15_000,
      backoff: options.backoff ?? eagerBackoff,
      eager: true,
      wire: options.wire,
      release: options.release,
      slot: places,
      quiet: options.quiet,
      probe: options.probe,
      mayDial: () => stillPaired(peer),
    });
    peer.session.events.on("state", (state: SessionState) => {
      if (peer.retired) return;
      setStatus(peer, state);
    });
    peer.session.events.on("up", (live: Live) => {
      if (peer.retired) return;
      newGeneration(peer, "generation");
      if (live.machine) peer.machine = live.machine;
      setStatus(peer, { kind: "up", core: live.core });
      // Each new authenticated session writes K's contact, under K's lock, only for this pairing.
      track(underPairing(options.data, pin, incarnation, (hold) =>
        writeContact(hold, options.data, pin, { at: Date.now(), road: peer.road ?? "direct", version: readableVersion(live.core).slice(0, 80), build: live.core.build, ...(live.core.wire !== undefined ? { wire: live.core.wire } : {}) }),
      ).catch((error) => log(`«${peer.name}»: its contact could not be written (${(error as Error).message})`)));
      openDirectory(peer);
    });
    peer.session.events.on("down", () => {
      if (peer.retired) return;
      suspendCatalog(peer);
      tellComputers();
    });
    return peer;
  }

  /** Before every dial: K's pairing is still the one this peer was made from. */
  async function stillPaired(peer: Peer) {
    if (peer.retired || closed) return false;
    const seen = incarnationOf(join(computers, `${peer.pin}.json`));
    if (seen) closeSync(seen.fd);
    if (seen?.incarnation === peer.incarnation) return true;
    void reread();
    return false;
  }

  function retire(peer: Peer, why: "retired" | "broker") {
    if (peer.retired) return;
    peer.retired = true;
    peers.delete(peer.pin);
    clearTimeout(peer.saveTimer);
    closeDirectory(peer);
    for (const lease of [...peer.leases.values()]) endLease(peer, lease, why, why === "retired");
    peer.session.close("retired");
    void peer.door?.then((door) => door.close()).catch(() => {});
  }

  let reading: Promise<void> | undefined;
  let again = false;
  /** The pairings read again: one reading at a time, and one more if asked meanwhile. */
  function reread(): Promise<void> {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      do {
        again = false;
        await readPairings();
      } while (again && !closed);
    })().finally(() => (reading = undefined));
    return reading;
  }

  /** How many pairings were last left out (`servedPairings`), so the log says a change once. */
  let leftOut = 0;
  async function readPairings() {
    let names: string[];
    try {
      names = await readdir(computers);
    } catch {
      names = [];
    }
    if (closed) return;
    const pins = names.flatMap((name) => PAIRING.exec(name)?.[1] ?? []);
    // Demand is the files: no pairing left, nothing to keep.
    if (!pins.length) {
      for (const peer of [...peers.values()]) retire(peer, "retired");
      tellComputers();
      return finish(0);
    }
    const found = new Map<string, { incarnation: string; computer: Computer }>();
    for (const pin of pins) {
      const file = join(computers, `${pin}.json`);
      const seen = incarnationOf(file);
      if (!seen) continue;
      try {
        found.set(pin, { incarnation: seen.incarnation, computer: await readComputer(file, seen.fd) });
      } catch (error) {
        log(`a pairing does not read (${(error as Error).message.split("\n")[0]})`);
      }
    }
    if (closed) return;
    const { served, left } = servedPairings(found);
    if (left !== leftOut) {
      leftOut = left;
      if (left) log(`${left} pairings past the first ${MAX_COMPUTERS} are not served: the shell reads at most ${MAX_COMPUTERS} Computers`);
    }
    let changed = false;
    for (const peer of [...peers.values()]) {
      if (served.get(peer.pin)?.incarnation === peer.incarnation) continue;
      retire(peer, "retired");
      changed = true;
    }
    for (const [pin, { incarnation, computer }] of served) {
      if (closed) return;
      if (peers.has(pin)) continue;
      const peer = await makePeer(pin, incarnation, computer);
      if (!peer) continue;
      // After the wait: closed, made by a reading before this one, or a pairing replaced again.
      if (closed || peers.has(pin)) {
        peer.session.close("retired");
        continue;
      }
      peers.set(pin, peer);
      changed = true;
      sendCatalog(peer);
    }
    if (changed) tellComputers();
  }

  await reread();
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(computers, () => void reread());
    watcher.on("error", () => {});
  } catch {}
  // A timer of 5 s that fires more than 30 s late: the Mac slept, so every session is probed (§2.4).
  let beat = Date.now();
  const clock = setInterval(() => {
    const now = Date.now();
    if (now - beat > 35_000) wakeAll("wake");
    beat = now;
  }, 5000);
  clock.unref();

  let closing: Promise<void> | undefined;
  return {
    token,
    ended,
    close() {
      return (closing ??= (async () => {
        closed = true;
        clearInterval(clock);
        watcher?.close();
        // What changed is saved once more, then everything goes.
        await Promise.all([...peers.values()].map((peer) => save(peer, true).catch(() => {})));
        for (const peer of [...peers.values()]) retire(peer, "broker");
        if (attached) attached.socket.destroy();
        // Every file it was still writing, a Computer retired meanwhile included, is written or not before it ends.
        await Promise.all([...writing]);
        await new Promise<void>((resolve) => server.close(() => resolve()));
      })());
    },
  };
}
