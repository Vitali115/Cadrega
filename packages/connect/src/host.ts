import type { MachineKind } from "../../contracts/src/index";
import { once } from "node:events";
import { watch, type FSWatcher } from "node:fs";
import { Agent, request } from "node:http";
import { createServer as createH2Server, type Http2Session, type IncomingHttpHeaders, type ServerHttp2Session, type ServerHttp2Stream } from "node:http2";
import { connect as tcpConnect, createServer as createTcpServer, Socket, type AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { acceptChannel, HANDSHAKE_TIMEOUT, rateLimited } from "./channel";
import { allowsMethod, coreRoute } from "../../shared/src/core-routes";
import { corePort, CoreUnavailable, hostCoreFromFile, proveCore, sameCore, type CoreForHost } from "./core-file";
import { loadIdentity, sameFingerprint } from "./identity";
import { thisMacName } from "./app-files";
import {
  CANCEL,
  CLIENT_MARK,
  REFUSAL_HEADER,
  type HostRefusal,
  closeWithin,
  endToEnd,
  forwarded,
  DIRECT_PATH,
  HELLO_AUTHORITY,
  HELLO_PATH,
  HOST_CAPABILITIES,
  HOST_PREFIX,
  INTERNAL,
  keepAlive,
  PING,
  pipeTunnel,
  PROTOCOL_VERSION,
  receiveBody,
  resetSocket,
  sendsEnd,
  SESSION_MEMORY,
  SESSION_WINDOW,
  SETTINGS,
  TUNNEL_AUTHORITY,
  type Ping,
} from "./mux";
import { findTrusted, markSeen, readTrust, TRUST_FILE, type TrustedDevice } from "./trust";
import { readHead, upgradeAnswer, upgradeRequest, websocketKey } from "./tunnel";
import { readPiece } from "./read";
import { SCREEN_AUTHORITY, splice } from "./screen";
import { PEER_CALL_PATH, PEER_NAME_HEADER, PEER_PUSH_PATH } from "../../contracts/src/peer";
import { BROWSER_DOWNLOAD_LENGTH_HEADER, BROWSER_DOWNLOAD_NAME_HEADER, BROWSER_DOWNLOADS_MAX, BROWSER_STREAM_AUTHORITY, BROWSER_STREAM_HEADER, BROWSER_STREAM_REFUSAL, BROWSER_STREAMS_MAX, BROWSER_UPGRADE, PEER_HEADER, SELF_HEADER, WINDOW_HEADER } from "../../contracts/src/browser-door";
import { screenDoor, type ScreenFloor, type ScreenState } from "./screen-door";
import { fixedScreenService, type ScreenService } from "./screen-service";
import { systemNet, type DirectNet } from "./direct-address";
import { KnockGate, loadHostSecret, pairSecret } from "./direct-knock";
import { CATALOGUE_TTL_MS, directListeners, type Catalogue } from "./direct-listen";

/** The longest a hello waits for this Mac's kind, asked of the core the first time (`HostOptions.machine`). */
export const HELLO_MACHINE_WAIT = 1_000;
const machineWithin = (ask?: () => Promise<MachineKind | undefined>) =>
  ask && Promise.race([ask().catch(() => undefined), new Promise<undefined>((done) => setTimeout(done, HELLO_MACHINE_WAIT, undefined).unref())]);

/** At shutdown only the screen carrier may stay to transmit the stop reason. */
export const SCREEN_SHUTDOWN_NOTICE_MS = 1_000;
/** When the trust list is read once more after the watch of its folder is born. */
export const TRUST_SETTLE_MS = 1_000;

export interface HostOptions {
  name?: string;
  /** The core's data folder, where a resident core writes core.json. */
  dataDir: string;
  /**
   * The core to serve, as its parent named it (main.ts `--core-from-stdin`): then core.json is
   * never read. Still asked to prove it holds its remote credential, for this folder and pid, as
   * one from core.json is.
   */
  core?: CoreForHost;
  /** `127.0.0.1:<port>` or `[::1]:<port>`. */
  listen: string;
  /** Where the host's identity and trust list are. */
  identityDir: string;
  /**
   * This Mac's kind, asked of the core at the first authenticated hello that says it, when the
   * core's record did not (main.ts asks it on its stdout and hears it on its stdin): never at the
   * start, so a core with nobody to tell runs no program for it.
   */
  machine?: () => Promise<MachineKind | undefined>;
  /** Also runs with no open session. Push registrations can outlive a session. */
  onTrustCheck?: () => void;
  ping?: Ping;
  handshakeTimeout?: number;
  log?: (line: string) => void;
  /**
   * The direct road (docs/connect.md, «La strada diretta»): listeners on this Mac's private
   * addresses, behind the knock, while at least one computer is let in by the trust list. A branch
   * of its own beside `listen`, whose loopback rule it does not change. Off unless given
   * (`connect.mjs host --direct`, which the core passes only when the person has not switched it off).
   */
  direct?: boolean;
}

/**
 * What only code inside this process can give a host, never its options' callers from outside: the
 * screen's connector (screen-service.ts). `startHost`'s second argument, which the command line
 * (main.ts) never passes, so a host it starts always has `fixedScreenService()`: 127.0.0.1:5900,
 * verified as Apple's daemon. A function cannot come from an argument, the environment, the core's
 * record on stdin or a peer's stream (all of them text): the tests and the screen check, which run
 * a host in their own process, are the only ones who pass it.
 */
export interface HostInternals {
  screen?: ScreenService;
  /** The floor between two openings of the screen from the same Mac: SCREEN_FLOOR unless a test or the screen check gives another. */
  screenFloor?: ScreenFloor;
  /** The screen floor’s clock, for tests that advance it. */
  screenNow?: () => number;
  /** Inactivity after the last screen stream, supplied by tests. */
  screenIdleMs?: number;
  /** The network the direct road uses: the tests' stand-in, which maps the addresses they invent to loopback. */
  directNet?: DirectNet;
  /** The direct road's memory of knocks, with the start it counts from (tests that move it). */
  directGate?: KnockGate;
  /** Tests only: the trust list's folder not watched, so that the PING interval alone reads it again (its own test). */
  watchTrust?: boolean;
  /** Tests only: told of every event the folder's watch delivers, the list's or not (to know the watch is alive). */
  watched?: () => void;
}

export interface Host {
  address: { host: string; port: number };
  fingerprint: string;
  name: string;
  /**
   * Admits a carrier that came another way than the loopback port (the relay: relay-agent.ts),
   * by the same path, limits and checks as one that came to the port.
   */
  accept(carrier: Duplex): void;
  /** This Computer's screen (screen-door.ts): who is looking, and the stop its page asks for. */
  screen: {
    readonly state: ScreenState | undefined;
    /** Ends the viewing of `peer` (any without one); resolves once every socket of it has closed. */
    stop(peer?: string): Promise<void>;
    /** Every change of the viewing; returns how to stop listening. */
    onChange(listener: (state: ScreenState | undefined) => void): () => void;
  };
  close(): Promise<void>;
}

const LOOPBACK = new Set(["127.0.0.1", "::1"]);

/**
 * The one rule for what the host listens on: this computer's loopback, nothing else. Until
 * pairing and the relay exist, nothing listens for other machines.
 */
export function loopbackAddress(listen: string) {
  const match = /^(?:\[([^\]]+)\]|([^:]+)):(\d{1,5})$/.exec(listen.trim());
  const host = match?.[1] ?? match?.[2] ?? "";
  const port = Number(match?.[3]);
  if (!LOOPBACK.has(host)) throw new Error(`Cadrega Connect listens only on 127.0.0.1 or [::1], not "${listen}"`);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Not a port: "${listen}"`);
  return { host, port };
}

/** Opens an answer whose body will close with the end trailer (mux.ts). */
function answer(stream: ServerHttp2Stream, headers: Record<string, string | string[] | number | undefined>) {
  stream.respond(headers, { waitForTrailers: true });
  sendsEnd(stream);
}

/** An answer of the host's own; nothing if the stream can no longer take one (closed, or answered). */
function refuse(stream: ServerHttp2Stream, status: number, error: string, reason?: HostRefusal) {
  if (stream.destroyed || stream.closed || stream.headersSent) return;
  try {
    answer(stream, { ":status": status, "content-type": "application/json", "cache-control": "no-store", ...(reason ? { [REFUSAL_HEADER]: reason } : {}) });
    stream.end(JSON.stringify({ error }));
  } catch {
    stream.close(INTERNAL);
  }
}

/**
 * The ONE place this host makes a request for the core (GPT-6.2 Astra's R1; held by
 * connect-rules: no request or connection to the core in this file is made without it). Whoever
 * asks through this host is a window on another Mac, authenticated by its channel (the key it
 * proved): the remote actor, whatever it shows. So of its headers only the listed ones cross
 * (mux.ts FORWARDED_HEADERS), any `token` and `key` of its query are dropped (the core's asset key
 * never crosses), and the remote credential is put on, by this host:
 * - an HTTP request: `Authorization: Bearer <remote>`, beside the listed headers;
 * - the upgrade of `/events` (`upgrade`): made again with only what the protocol needs (Host,
 *   Upgrade, Connection, the version, the key already checked) and the remote credential as the
 *   query's one `token`, as the core's handler reads it; no subprotocol, no extension.
 * The application's own parameters stay as they were.
 */
export function toCore(
  core: CoreForHost,
  asked: { method: string; target: string; headers: IncomingHttpHeaders | Record<string, string>; chunked?: boolean; upgrade?: { key: string }; page?: { open: string }; peer?: Who; self?: string },
) {
  const port = corePort(core);
  // Who asks (delivery 3, browser-door.ts; delivery 4, peer.ts): the peer's pin and the name this
  // Computer gave it, from the trust record of this stream (never the request's: `forwarded` drops
  // whatever came in under those names), and the window's session as its door named it.
  // Delivery 4 (D3): and this Computer's OWN pin, from the identity this host holds (`self`), never a client's.
  const who = { ...(asked.peer ? { [PEER_HEADER]: asked.peer.pin, [PEER_NAME_HEADER]: encodeURIComponent(asked.peer.name.slice(0, 64)) } : {}), ...windowOf(asked.headers), ...(asked.self ? { [SELF_HEADER]: asked.self } : {}) };
  if (asked.page) {
    // A page's own stream (browser-door.ts): an upgrade of the core's /browser-page, nothing the window wrote but its opening.
    return {
      method: "GET",
      path: "/browser-page",
      headers: { host: `127.0.0.1:${port}`, connection: "Upgrade", upgrade: BROWSER_UPGRADE, authorization: `Bearer ${core.remote}`, [BROWSER_STREAM_HEADER]: asked.page.open, ...who } as Record<string, string>,
    };
  }
  const url = new URL(asked.target.startsWith("/") ? asked.target : "/", "http://core");
  for (const name of [...new Set(url.searchParams.keys())]) if (name.toLowerCase() === "token" || name.toLowerCase() === "key") url.searchParams.delete(name);
  if (asked.upgrade) {
    url.searchParams.set("token", core.remote);
    return {
      method: "GET",
      path: url.pathname + url.search,
      headers: { host: `127.0.0.1:${port}`, upgrade: "websocket", connection: "Upgrade", "sec-websocket-version": "13", "sec-websocket-key": asked.upgrade.key, ...who } as Record<string, string>,
    };
  }
  // What crosses is listed (mux.ts FORWARDED_HEADERS): no Referer, Origin, Cookie or credential.
  const kept = forwarded(asked.headers);
  return {
    method: asked.method,
    path: url.pathname + url.search,
    headers: {
      ...kept,
      // A body with no length goes chunked, whatever the method: Node chunks only some.
      ...(asked.chunked ? { "transfer-encoding": "chunked" } : {}),
      host: `127.0.0.1:${port}`,
      authorization: `Bearer ${core.remote}`,
      ...who,
    } as Record<string, string | string[]>,
  };
}

/** Who asks, as this host stamps it: the peer's pin and the name this Computer gave it (from the trust record of that stream). */
export type Who = { pin: string; name: string };
/** The road between two cores' paths (contracts/src/peer.ts), as the core reads them. */
const isPeerPath = (path: unknown) => {
  const pathname = new URL(String(path ?? "/"), "http://core").pathname;
  return pathname === PEER_CALL_PATH || pathname === PEER_PUSH_PATH;
};

/**
 * The asking window's session as its door named it (browser-door.ts `WINDOW_HEADER`), only in its
 * one spelling: anything else does not cross.
 */
function windowOf(headers: IncomingHttpHeaders | Record<string, string>): Record<string, string> {
  const value = (headers as Record<string, unknown>)[WINDOW_HEADER];
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,200}$/.test(value) ? { [WINDOW_HEADER]: value } : {};
}

/** At most this many admitted carriers, and this many still in their handshake: those who never authenticate take no more. */
const MAX_CARRIERS = 128;
const MAX_HANDSHAKES = 16;
/**
 * The direct road's own bounds, apart from the loopback port's and the bridge's (which it never
 * takes from): carriers past their knock in their handshake, and admitted ones.
 */
export const DIRECT_HANDSHAKES = 4;
export const DIRECT_CARRIERS = 32;

/** A raw answer inside a tunnel, then its end. */
function endTunnel(stream: ServerHttp2Stream, status: number, text: string) {
  if (!stream.destroyed && !stream.closed) stream.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Whether `pid` is a process of this user's: for another user's, kill(pid, 0) says EPERM, and that is not our core. */
function processAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * The Connect host, beside a core: lets in the computers in its trust list and forwards
 * what they ask to the core named by core.json, and only there.
 */
export async function startHost(options: HostOptions, internals: HostInternals = {}): Promise<Host> {
  const { host, port } = loopbackAddress(options.listen);
  const log = options.log ?? (() => {});
  const say = rateLimited(log);
  const ping = options.ping ?? PING;
  const identity = await loadIdentity(options.identityDir);
  const agent = new Agent({ keepAlive: true });
  const carriers = new Set<Duplex>();
  let handshaking = 0;
  /** The direct road's carriers, counted apart (DIRECT_HANDSHAKES, DIRECT_CARRIERS). */
  const directCarriers = new Set<Duplex>();
  let directHandshaking = 0;
  /** The direct road (below), and whether it may start listening: only once the host itself is up. */
  let direct: { secret: Buffer; listeners: ReturnType<typeof directListeners> } | undefined;
  let directReady = false;
  let closed = false;
  let closing: Promise<void> | undefined;
  // Every live session, with its computer and the core sockets of its tunnels: when the computer
  // leaves the trust list, all of it goes at once (cut).
  const live = new Map<ServerHttp2Session, { device: TrustedDevice; carrier: Duplex; sockets: Set<Socket>; screen?: boolean; page?: boolean; peer?: boolean }>();
  // The core a session met first, and its proof: the session never speaks to another core, nor
  // to one that has not proved it holds the token core.json names.
  const bindings = new WeakMap<Http2Session, { core: CoreForHost; proven: Promise<string | undefined> }>();
  let admitting: { device: TrustedDevice; carrier: Duplex } | undefined;
  // This Computer's screen: one door, to the one place the host was built with (never named by a peer).
  const screenListeners = new Set<(state: ScreenState | undefined) => void>();
  const door = screenDoor({
    identityDir: options.identityDir,
    service: internals.screen ?? fixedScreenService(),
    say,
    log,
    ...(internals.screenFloor ? { floor: internals.screenFloor } : {}),
    ...(internals.screenNow ? { now: internals.screenNow } : {}),
    idleMs: internals.screenIdleMs,
    changed: (state) => {
      for (const listener of screenListeners) listener(state);
    },
  });

  const h2 = createH2Server({ settings: SETTINGS, maxSessionMemory: SESSION_MEMORY });
  h2.on("session", (session: ServerHttp2Session) => {
    session.on("error", () => {});
    // "session" comes inside h2.emit("connection"), where `admitting` names its computer.
    if (!admitting) return void session.destroy(undefined, CANCEL);
    const { device, carrier } = admitting;
    live.set(session, { device, carrier, sockets: new Set() });
    // Why a session ends is said (its errors: the PING unanswered, the connection reset).
    session.on("error", (error: Error) => say("session", `connect: the session with ${device.name} ended: ${error.message}`));
    session.once("close", () => live.delete(session));
    try {
      session.setLocalWindowSize(SESSION_WINDOW);
    } catch {
      // A session already gone.
    }
    keepAlive(session, ping);
  });
  // Whatever a stream's handling throws ends that stream, never the host.
  h2.on("stream", (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) =>
    void serve(stream, headers).catch(() => {
      if (!stream.destroyed && !stream.closed) stream.close(INTERNAL);
    }),
  );

  /** A session and everything open in it, gone at once. */
  function cut(session: ServerHttp2Session) {
    for (const socket of live.get(session)?.sockets ?? []) resetSocket(socket);
    session.destroy(undefined, CANCEL);
  }

  /**
   * Every live session's computer, looked up again in the trust list: one no longer there is cut
   * with all it has open. Run when the list changes, and at every PING interval in case a change
   * went unseen. A list that cannot be used cuts everyone.
   */
  async function recheck() {
    options.onTrustCheck?.();
    // The screen first: a viewing whose computer left the list, or whose consent went, is ended.
    await door.recheck().catch(() => {});
    if (!live.size) return;
    let list: TrustedDevice[] | undefined;
    try {
      list = await readTrust(options.identityDir);
    } catch (error) {
      say("trust", `connect: the trust list cannot be used, every computer is cut: ${(error as Error).message}`);
    }
    for (const [session, { device }] of live)
      if (!list?.some((trusted) => sameFingerprint(trusted.fingerprint, device.fingerprint) && trusted.addedAt === device.addedAt)) {
        say("removed", `connect: ${device.name} is no longer in the trust list: what it had open is cut`);
        cut(session);
      }
  }
  let watcher: FSWatcher | undefined;
  try {
    if (internals.watchTrust !== false) {
      watcher = watch(options.identityDir, (_event, file) => {
        internals.watched?.();
        if (!file || String(file) === TRUST_FILE) {
          void recheck();
          void refreshDirect();
        }
      });
      watcher.on("error", () => {});
      watcher.unref();
    }
  } catch {
    log("connect: the trust list's folder cannot be watched: it is checked again at every PING interval");
  }
  const rechecking = setInterval(() => {
    void recheck();
    void refreshDirect();
  }, ping.every);
  rechecking.unref();
  // A change made in the first moments of the watch may get no event at all from macOS (measured:
  // about 0.3% of removals made a few milliseconds after the watch is born); the list is read once
  // more TRUST_SETTLE_MS after it, so such a removal waits about a second, not the PING interval.
  const settling = setTimeout(() => {
    void recheck();
    void refreshDirect();
  }, TRUST_SETTLE_MS);
  settling.unref();

  /** core-file.ts `proveCore`, with this host's connections kept alive between proofs. */
  const prove = (core: CoreForHost) => proveCore(options.dataDir, core, agent);

  async function serve(stream: ServerHttp2Stream, headers: IncomingHttpHeaders) {
    stream.on("error", () => {});
    const body = receiveBody(stream);
    const session = stream.session as ServerHttp2Session | undefined;
    const entry = session && live.get(session);
    const method = headers[":method"];
    // Delivery 4: a refusal of a road request says its rule, here (rate-limited) and to the asking link (REFUSAL_HEADER).
    const road = method !== "CONNECT" && isPeerPath(headers[":path"]);
    const greeting = method === "GET" && headers[":authority"] === HELLO_AUTHORITY;
    const no = (status: number, error: string, reason: HostRefusal) => {
      if (road || greeting) say(`refused-${reason}`, `connect: ${road ? "a road request" : "a hello"} of ${entry?.device.name ?? "a computer"} was refused (${reason}): ${error}`);
      return refuse(stream, status, error, reason);
    };
    if (method === "CONNECT" && headers[":authority"] !== TUNNEL_AUTHORITY && headers[":authority"] !== SCREEN_AUTHORITY && headers[":authority"] !== BROWSER_STREAM_AUTHORITY) return refuse(stream, 403, "A tunnel goes only to the core");
    // A client of an earlier protocol left the page's credential to the core: not served.
    if (headers[CLIENT_MARK] !== String(PROTOCOL_VERSION)) return no(426, "This computer's Cadrega is older than the other's: update it", "protocol");
    // The screen's stream: to the one fixed place, never to the core (screen-door.ts).
    const screen = method === "CONNECT" && headers[":authority"] === SCREEN_AUTHORITY;
    // The viewing can close its whole session, including between streams. Keep it separate
    // from sessions carrying the ordinary paths to the core.
    // Delivery 3: a page's stream has its own session too (browser-door.ts), never the commands' one.
    const page = method === "CONNECT" && headers[":authority"] === BROWSER_STREAM_AUTHORITY;
    if (entry) {
      if (entry.screen !== undefined && entry.screen !== screen) return no(403, "Screen connections use their own session", "session");
      entry.screen = screen;
      // The host's own hello (no core reached) may open any session, a page's included.
      const hello = method === "GET" && headers[":authority"] === HELLO_AUTHORITY;
      if (!hello) {
        if (entry.page !== undefined && entry.page !== page) return no(403, "A page's stream uses its own session", "session");
        entry.page = page;
        // Delivery 4: the road between two cores (peer-route.ts) has its own session too, pinned at
        // its first request: a session of the link reaches /peer and /peer/pushes and NOTHING else
        // (never the open /rpc, a tunnel or a stream), and no other session reaches them.
        if (entry.peer !== undefined && entry.peer !== road) return no(403, "The road between two cores uses its own session, and only it", "session");
        entry.peer = road;
      }
    }
    if (screen) return door.serve(stream, session, entry?.device);
    const [core, trusted] = await Promise.all([
      (options.core ? Promise.resolve(options.core) : hostCoreFromFile(options.dataDir)).catch((error: unknown) => error as Error),
      entry
        ? findTrusted(options.identityDir, entry.device.fingerprint).catch((error: Error) => {
            say("trust", `connect: the trust list could not be read: ${error.message}`);
            return undefined;
          })
        : undefined,
    ]);
    // Checked again after the reads: the stream or its session may have gone.
    if (stream.destroyed || stream.closed || !session || session.destroyed) return;
    if (!trusted || trusted.addedAt !== entry?.device.addedAt) {
      say("untrusted", `connect: a request of ${entry?.device.name ?? "a computer"} was refused and its session cut: it is not in the trust list, or the list could not be read`);
      refuse(stream, 403, "This computer is no longer in the other computer's trust list", "untrusted");
      stream.once("close", () => cut(session));
      return;
    }
    if (core instanceof Error) return no(503, core instanceof CoreUnavailable ? core.message : "The core cannot be found", "core");
    if (!processAlive(core.pid)) return no(503, "Cadrega's core is not running on the other computer", "core");
    let binding = bindings.get(session);
    if (binding && !sameCore(binding.core, core)) {
      no(503, "The other computer's core restarted", "core");
      closeWithin(session);
      return;
    }
    if (!binding) bindings.set(session, (binding = { core, proven: prove(core) }));
    const failure = await binding.proven;
    if (stream.destroyed || stream.closed || session.destroyed) return;
    if (failure) {
      // Asked again on the next request: the real core may come back.
      if (bindings.get(session) === binding) bindings.delete(session);
      return no(503, failure, "core");
    }
    // Who asks, stamped on what reaches the core from the trust record read for THIS stream (a
    // Computer forgotten or renamed a moment ago is what the core sees), never from the request.
    const who = { pin: trusted.fingerprint, name: trusted.name };
    if (page) return pageStream(stream, headers, core, session, who);
    if (method === "CONNECT") return tunnel(stream, core, session, who);
    const path = String(headers[":path"] ?? "");
    if (!path.startsWith("/")) return refuse(stream, 400, "Bad path");
    if (path.toLowerCase().startsWith(HOST_PREFIX)) {
      if (path === DIRECT_PATH && method === "GET" && headers[":authority"] === HELLO_AUTHORITY) {
        // The catalogue, for this session's computer only (its trust read again just above): the
        // tuples listened on now and, while there are any, that pairing's secret. No credential of the core's.
        const catalogue: Catalogue = direct?.listeners.catalogue() ?? { v: 1, generation: "none", ttl: CATALOGUE_TTL_MS, endpoints: [], now: Date.now() };
        const secret = direct && catalogue.endpoints.length ? pairSecret(direct.secret, identity.fingerprint, trusted.fingerprint).toString("base64url") : undefined;
        answer(stream, { ":status": 200, "content-type": "application/json", "cache-control": "no-store" });
        stream.end(JSON.stringify({ ...catalogue, ...(secret ? { secret } : {}) }));
        return;
      }
      if (path !== HELLO_PATH || method !== "GET" || headers[":authority"] !== HELLO_AUTHORITY) return refuse(stream, 404, "Not found");
      answer(stream, { ":status": 200, "content-type": "application/json", "cache-control": "no-store" });
      // This Mac's name as its page shows it now (app-files.ts `thisMacName`), never its identity's;
      // its kind as the record says it, or asked of the core now, for a hello at most HELLO_MACHINE_WAIT.
      void Promise.all([options.name ?? thisMacName(options.dataDir), core.machine ?? machineWithin(options.machine)]).then(([name, machine]) => {
        if (stream.destroyed) return;
        stream.end(
          JSON.stringify({
            // Which run of the core it is, by its pid and start; no credential of any kind.
            core: { origin: core.url, build: core.build, ...(core.release ? { release: core.release } : {}), ...(core.wire !== undefined ? { wire: core.wire } : {}), pid: core.pid, startedAt: core.startedAt },
            // The kind of Mac it runs on, as its core found it: optional, so a client of before ignores it.
            // What it can do beyond the protocol (mux.ts HOST_CAPABILITIES), which a client of before ignores too.
            host: { name, version: PROTOCOL_VERSION, ...(machine ? { machine } : {}), capabilities: HOST_CAPABILITIES },
          }),
        );
      });
      return;
    }
    // The registry, for any peer (not only the official client): a route that crosses, by a method
    // it takes; never the proof, never an agent's scoped route.
    const route = coreRoute(new URL(path, "http://core").pathname)?.route;
    if (!route || !route.remote || route.auth === "scope") return refuse(stream, 404, "Not found");
    if (!allowsMethod(route, String(method))) return refuse(stream, 405, `${route.methods.join(", ")} required`);
    proxy(stream, headers, core, body, who);
  }

  function proxy(stream: ServerHttp2Stream, headers: IncomingHttpHeaders, core: CoreForHost, body: ReturnType<typeof receiveBody>, who: Who) {
    let upstream: ReturnType<typeof request>;
    try {
      const to = toCore(core, { method: String(headers[":method"]), target: String(headers[":path"]), headers, chunked: !stream.endAfterHeaders && headers["content-length"] === undefined, peer: who, self: identity.fingerprint });
      upstream = request({ host: "127.0.0.1", port: corePort(core), method: to.method, path: to.path, headers: to.headers, agent });
    } catch {
      // A method, path or header HTTP/1.1 cannot carry.
      return refuse(stream, 400, "Bad request");
    }
    let complete = false;
    upstream.on("response", (response) => {
      if (stream.destroyed || stream.closed) return void response.destroy();
      try {
        // The host's refusal reason is the host's alone: a core's answer never carries one.
        const { [REFUSAL_HEADER]: _theCoresOwn, ...passed } = endToEnd(response.headers);
        answer(stream, { ":status": response.statusCode ?? 502, ...passed });
      } catch {
        // Headers HTTP/2 cannot carry.
        response.destroy();
        return void stream.close(INTERNAL);
      }
      response.pipe(stream);
      response.once("end", () => (complete = true));
      // A core that went mid-answer: the stream is reset, never ended as if the answer were whole.
      response.once("close", () => {
        if (!complete && !stream.destroyed) stream.close(INTERNAL);
      });
    });
    upstream.on("error", () => {
      // A core that answered whole and then dropped the rest of an upload: the answer stands.
      if (complete) return;
      if (!stream.headersSent) refuse(stream, 502, "The other computer's core did not answer");
      else if (!stream.destroyed) stream.close(INTERNAL);
    });
    stream.once("close", () => {
      if (!complete) upstream.destroy();
    });
    // A body cut short reaches the core as an aborted request, never as a whole one.
    body.pipe(upstream, () => upstream.destroy());
  }

  /**
   * A CONNECT stream: one WebSocket upgrade of /events (tunnel.ts), checked and rebuilt before
   * the core is reached; nothing after it passes until the core has switched (101), and a core
   * that does not ends the tunnel. Its socket is the session's, cut with it.
   */
  async function tunnel(stream: ServerHttp2Stream, core: CoreForHost, session: ServerHttp2Session, who: Who) {
    const sockets = live.get(session)?.sockets;
    if (!sockets) return void stream.close(CANCEL);
    try {
      stream.respond({ ":status": 200 });
    } catch {
      return;
    }
    let asked: { head: string };
    try {
      asked = await readHead(stream);
    } catch {
      return endTunnel(stream, 400, "Bad Request");
    }
    if (stream.destroyed || stream.closed) return;
    const parsed = upgradeRequest(asked.head);
    const key = parsed && websocketKey(parsed.headers.find(([name]) => name.toLowerCase() === "sec-websocket-key")?.[1]);
    if (!parsed || !key) return endTunnel(stream, 400, "Bad Request");
    // The handshake made again here, the remote credential put on it (toCore): nothing the window wrote but its query.
    const to = toCore(core, { method: "GET", target: parsed.target, headers: Object.fromEntries(parsed.headers.map(([n, v]) => [n.toLowerCase(), v])), upgrade: { key }, peer: who, self: identity.fingerprint });
    const head = `${to.method} ${to.path} HTTP/1.1\r\n${Object.entries(to.headers).map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n`;
    const socket = tcpConnect(corePort(core), "127.0.0.1");
    socket.setNoDelay(true);
    let open = false;
    socket.on("error", () => {
      if (open && !stream.destroyed) stream.close(INTERNAL);
    });
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    stream.once("close", () => {
      if (!open) socket.destroy();
    });
    try {
      await once(socket, "connect");
    } catch {
      return endTunnel(stream, 502, "Bad Gateway");
    }
    if (stream.destroyed || stream.closed) return void socket.destroy();
    socket.write(head);
    let answered: { head: string };
    try {
      answered = await readHead(socket);
    } catch {
      socket.destroy();
      return endTunnel(stream, 502, "Bad Gateway");
    }
    if (stream.destroyed || stream.closed) return void socket.destroy();
    // The core's answer checked whole (status, upgrade, the accept this key makes, no extension
    // or subprotocol) and written again; anything else ends the tunnel, no byte of the core's sent.
    const rebuilt = upgradeAnswer(answered.head, key);
    if (!rebuilt) {
      socket.destroy();
      return endTunnel(stream, 502, "Bad Gateway");
    }
    open = true;
    stream.write(rebuilt);
    // What came after either head is still in its stream: the pipes carry it first.
    pipeTunnel(stream, socket);
    socket.pipe(stream);
  }

  /**
   * Delivery 3, A PAGE'S OWN STREAM (browser-door.ts): CONNECT `page` on its own session, checked like
   * a request to the core (the trust list, the core alive and proved, above), then handed to the
   * core's `/browser-page` (toCore: the remote credential, the peer's key from this session, the
   * window as its door named it, the opening), which decides (the switch, the page's chat) and splices
   * it to its helper. A refusal is answered with its code; accepted, the bytes go both ways with
   * back-pressure until either side ends. At most `BROWSER_STREAMS_MAX` + `BROWSER_DOWNLOADS_MAX`
   * at once here, whatever the core counts.
   */
  const pageStreams = new Set<ServerHttp2Stream>();
  async function pageStream(stream: ServerHttp2Stream, headers: IncomingHttpHeaders, core: CoreForHost, session: ServerHttp2Session, who: Who) {
    const entry = live.get(session);
    const open = headers[BROWSER_STREAM_HEADER];
    if (!entry) return void stream.close(CANCEL);
    if (typeof open !== "string" || open.length > 4096 || !windowOf(headers)[WINDOW_HEADER]) return refuse(stream, 400, "Bad request");
    if (pageStreams.size >= BROWSER_STREAMS_MAX + BROWSER_DOWNLOADS_MAX) {
      if (!stream.headersSent) answer(stream, { ":status": 403, "content-type": "application/json", [BROWSER_STREAM_REFUSAL]: "busy" });
      return void stream.end(JSON.stringify({ error: "Too many pages seen from elsewhere", browser: { code: "busy" } }));
    }
    pageStreams.add(stream);
    stream.once("close", () => pageStreams.delete(stream));
    const to = toCore(core, { method: "GET", target: "/browser-page", headers, page: { open }, peer: who, self: identity.fingerprint });
    const socket = tcpConnect(corePort(core), "127.0.0.1");
    socket.setNoDelay(true);
    entry.sockets.add(socket);
    socket.once("close", () => entry.sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    stream.once("close", () => socket.destroy());
    try {
      await once(socket, "connect");
    } catch {
      return refuse(stream, 502, "The other computer's core did not answer");
    }
    const head = `${to.method} ${to.path} HTTP/1.1\r\n${Object.entries(to.headers).map(([name, value]) => `${name}: ${value}\r\n`).join("")}\r\n`;
    socket.write(head);
    let answered: { head: string };
    try {
      answered = await readHead(socket);
    } catch {
      socket.destroy();
      return refuse(stream, 502, "The other computer's core did not answer");
    }
    if (stream.destroyed || stream.closed) return void socket.destroy();
    const [statusLine = "", ...lines] = answered.head.split("\r\n");
    const status = Number(/^HTTP\/1\.1 (\d{3}) /.exec(statusLine)?.[1] ?? 502);
    const field = (name: string) => lines.find((line) => line.toLowerCase().startsWith(`${name}:`))?.slice(name.length + 1).trim();
    if (status !== 101) {
      // The core's refusal, its code and words: at most 16 KiB of them, read as asked (readPiece).
      const words = await readPiece(socket, "pageRefusal", { timeout: 5000 }).catch(() => Buffer.alloc(0));
      socket.destroy();
      const code = field(BROWSER_STREAM_REFUSAL);
      if (stream.destroyed || stream.closed || stream.headersSent) return;
      answer(stream, { ":status": status === 403 || status === 400 ? status : 502, "content-type": "application/json", ...(code && /^[A-Za-z]{1,20}$/.test(code) ? { [BROWSER_STREAM_REFUSAL]: code } : {}) });
      return void stream.end(words);
    }
    const name = field(BROWSER_DOWNLOAD_NAME_HEADER);
    const length = field("content-length");
    try {
      stream.respond({
        ":status": 200,
        ...(name && /^[\x21-\x7e]{1,4096}$/.test(name) ? { [BROWSER_DOWNLOAD_NAME_HEADER]: name } : {}),
        ...(length && /^\d{1,12}$/.test(length) ? { [BROWSER_DOWNLOAD_LENGTH_HEADER]: length } : {}),
      });
    } catch {
      return void socket.destroy();
    }
    // Byte for byte, back-pressure both ways, one end for both (screen.ts `splice`).
    splice(stream, socket);
  }

  // Every carrier, from the loopback port, the relay or the direct road, is admitted here and only
  // here. The direct road's are counted apart, so that a neighbour on the house's network never takes
  // the loopback port's or the bridge's room; each came past its knock, which named its computer
  // (`expected`): the key its TLS proves must be that one.
  const admit = (carrier: Duplex, lane: "shared" | "direct" = "shared", expected?: string) => {
    const onDirect = lane === "direct";
    const full = onDirect
      ? directHandshaking >= DIRECT_HANDSHAKES || directCarriers.size - directHandshaking >= DIRECT_CARRIERS
      : handshaking >= MAX_HANDSHAKES || carriers.size - directCarriers.size - handshaking >= MAX_CARRIERS;
    if (closed || full) {
      if (!onDirect) say("busy", "connect: too many connections at once: one refused");
      return void carrier.destroy();
    }
    carriers.add(carrier);
    if (onDirect) {
      directCarriers.add(carrier);
      directHandshaking++;
    } else handshaking++;
    carrier.once("close", () => {
      carriers.delete(carrier);
      directCarriers.delete(carrier);
    });
    if (carrier instanceof Socket) carrier.setNoDelay(true);
    void acceptChannel(carrier, identity, options.identityDir, say, options.handshakeTimeout ?? HANDSHAKE_TIMEOUT).then((channel) => {
      if (onDirect) directHandshaking--;
      else handshaking--;
      if (!channel) return;
      if (closed) return void channel.socket.destroy();
      if (expected !== undefined && !sameFingerprint(channel.device.fingerprint, expected)) return void channel.socket.destroy();
      log(`connect: ${channel.device.name} connected${onDirect ? " (local network)" : ""}`);
      // When it came in, for the list of who may (never a reason to refuse: a failure is said).
      void markSeen(options.identityDir, channel.device.fingerprint).catch(() => say("trust", "connect: when a computer came in could not be written"));
      admitting = { device: channel.device, carrier };
      try {
        h2.emit("connection", channel.socket);
      } finally {
        admitting = undefined;
      }
    });
  };

  /**
   * The direct road, when asked for: its own secret, its memory of knocks, the secrets of the
   * computers let in now (read again when the list changes and at every PING interval, with the
   * interfaces), and its listeners, which exist only while at least one is let in.
   */
  let admitted: Array<{ fingerprint: string; secret: Buffer }> = [];
  // A secret that cannot be read or made leaves the direct road off, said once: never the host, the
  // loopback port or the bridge.
  const directSecret = options.direct
    ? await loadHostSecret(options.identityDir).catch((error: Error) => {
        log(`connect: the direct road stays off: ${error.message}`);
        return undefined;
      })
    : undefined;
  direct = directSecret
    ? await (async () => {
        const secret = directSecret;
        const listeners = directListeners({
          identityDir: options.identityDir,
          net: internals.directNet ?? systemNet,
          gate: internals.directGate ?? new KnockGate(Date.now()),
          wanted: () => !closed && admitted.length > 0,
          secrets: () => admitted,
          stillTrusted: async (fingerprint) => !!(await findTrusted(options.identityDir, fingerprint)),
          admit: (socket, fingerprint) => admit(socket, "direct", fingerprint),
          log,
        });
        return { secret, listeners };
      })()
    : undefined;
  /** Which refresh is the latest asked: an older one that comes back later changes nothing. */
  let refreshes = 0;
  async function refreshDirect() {
    if (!direct || !directReady || closed) return;
    const mine = ++refreshes;
    let list: TrustedDevice[] = [];
    try {
      list = await readTrust(options.identityDir);
    } catch {
      // A list that cannot be used lets nobody in: no secret is tried, no listener stays.
    }
    if (mine !== refreshes || closed) return;
    const { secret, listeners } = direct;
    admitted = list.map((device) => ({ fingerprint: device.fingerprint, secret: pairSecret(secret, identity.fingerprint, device.fingerprint) }));
    await listeners.reconcile().catch(() => {});
  }
  const tcp = createTcpServer(admit);
  await new Promise<void>((resolve, reject) => {
    tcp.once("error", reject);
    tcp.listen(port, host, () => {
      tcp.off("error", reject);
      resolve();
    });
  });
  // A failed accept (out of file descriptors) is said, not thrown.
  tcp.on("error", (error) => say("accept", `connect: ${error.message}`));
  const address = tcp.address() as AddressInfo;
  // Checked again on what was bound, not only on what was asked.
  if (!LOOPBACK.has(address.address)) {
    tcp.close();
    throw new Error(`Cadrega Connect bound ${address.address}, which is not loopback`);
  }
  // Started, never awaited: a bind that hangs never keeps the loopback port or the bridge from serving.
  directReady = true;
  void refreshDirect();
  return {
    address: { host: address.address, port: address.port },
    fingerprint: identity.fingerprint,
    // This Mac's name as its page showed it when the host started (the log's «host <name> on …»).
    name: options.name ?? await thisMacName(options.dataDir),
    accept: admit,
    screen: {
      get state() {
        return door.state;
      },
      stop: (peer) => door.stop(peer),
      onChange(listener) {
        screenListeners.add(listener);
        return () => void screenListeners.delete(listener);
      },
    },
    close() {
      return (closing ??= (async () => {
        closed = true;
        clearInterval(rechecking);
        clearTimeout(settling);
        watcher?.close();
        const directClosed = direct?.listeners.close();
        const stopped = new Promise<void>((resolve) => tcp.close(() => resolve()));
        const watching = door.session;
        const screenCarrier = watching && live.get(watching)?.carrier;
        const notice = watching && screenCarrier && !screenCarrier.destroyed
          ? new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                cut(watching);
                screenCarrier.destroy();
              }, SCREEN_SHUTDOWN_NOTICE_MS);
              screenCarrier.once("close", () => {
                clearTimeout(timer);
                resolve();
              });
            })
          : undefined;
        // The stop starts synchronously. Only its own carrier may wait to deliver the reason.
        const screenClosed = door.close();
        for (const session of live.keys()) if (session !== watching) cut(session);
        for (const carrier of carriers) if (carrier !== screenCarrier) carrier.destroy();
        agent.destroy();
        h2.close();
        // A forced transport close is not a confirmation that screen resources have closed.
        await Promise.all([notice, screenClosed, stopped, directClosed]);
      })());
    },
  };
}
