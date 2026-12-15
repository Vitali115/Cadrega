import type { EventEmitter } from "node:events";
import { randomBytes } from "node:crypto";
import type { ClientHttp2Session } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { shownName } from "../../contracts/src/computers";
import { EMBEDDED_CLIENT_ENV } from "../../contracts/src/unified-window";
import type { CoreReady } from "../../contracts/src/shell";
import { SocketLink } from "../../shared/src/desktop-link";
import { localSocket } from "../../shared/src/local-socket";
import { HANDSHAKE_TIMEOUT, PinMismatch } from "./channel";
import { readIdentity, type Identity } from "./identity";
import { capabilityRead, showsSecret, startDoor, type Admit, type RemoteCore } from "./door";
import { counted, embeddedAdmission, helperAdmission, type HelperDeadlines } from "./helper-table";
import { Meter, type RoadName } from "./meter";
import type { Ping } from "./mux";
import { coreChanged, HelloRefused, OutOfTime, Session, type Dial, type Live, type SessionOptions, type SessionState } from "./session";
import { saidError } from "./said";

// What a window's requests meet on their way to a Computer is the door's (door.ts): said here too,
// for whoever reads the client.
export { dataRoute, hostPath, refusal, refusedDestination, requestHead, SANDBOX, sealAnswer, type RemoteCore } from "./door";
export { askHello, coreChanged, KNOWN_CAPABILITIES, wireRefusal, type Dial, type Dialed, type Verified, type Verify } from "./session";

export interface ClientOptions {
  /**
   * Opens a new carrier to the host: any byte stream, said as `road` (by default `direct`) once
   * the session on it is verified. Not used when `dial` is given.
   */
  carrier?: SessionOptions["carrier"];
  road?: RoadName;
  /**
   * How a session is reached when there may be more than one road (computer-file.ts `roadsFor`):
   * it opens carriers, has each verified by `verify` (the Computer's key, its hello), and resolves
   * with the first verified one and its road. Everything it opened and did not return is its own
   * to close.
   */
  dial?: Dial;
  /** Where the road and the counters are kept (meter.ts); one of the client's own by default. */
  meter?: Meter;
  hostFingerprint: string;
  identityDir: string;
  ping?: Ping;
  /** How long the first connection may take before the client gives up (exit code 2). */
  startTimeout?: number;
  /** Cancels reaching the host before the client's local listeners are opened. */
  startSignal?: AbortSignal;
  handshakeTimeout?: number;
  /** The desktop link's socket; by default one in the temp folder. */
  linkPath?: string;
  /** The Computer's name, as the person gave it; else the host's own. */
  name?: string;
  /**
   * This Mac's own pages (dist/renderer): the window runs them, never pages that come from the
   * Computer. Only the core's data routes cross the channel; without `pages`, every other path is 404.
   */
  pages?: string;
  /**
   * The version of the wire this Mac's pages speak (packages/contracts/src/wire.ts): a Computer whose
   * core says another is refused (exit code 5), naming the older side; one of the same version opens,
   * whatever its build. Without it (run from the sources: no pages), nothing is compared.
   */
  wire?: number;
  /** This Mac's build as a person reads it, for that refusal. */
  release?: string;
  /**
   * Started for the single window's helper of this Computer: its door lets through only what the
   * helper's table admits (helper-table.ts), never the mirror window's whole powers.
   */
  helper?: boolean;
  /**
   * Started for another Computer's page shown inside this device's one window (Windows and Linux,
   * apps/desktop/unified-window.ts): the window's whole admission, but its door answers a 403 to the
   * page's writes of that Computer's look (contracts unified-window.ts `EMBEDDED_LOOK_WRITES`,
   * helper-table.ts `embeddedAdmission`), which is this device's. When not said here, read from its
   * environment (`CADREGA_CONNECT_EMBEDDED=1`, `EMBEDDED_CLIENT_ENV`: the command line's words are
   * main.ts's). Never with `helper`, which has its own table.
   */
  embedded?: boolean;
  /** The door's secret, as the shell gives it at this start (a new one at every start: R1; never on disk); a new one without. */
  secret?: string;
  /**
   * Delivery 3 (browser-door.ts `WINDOW_HEADER`): this window's session as the Computer names its
   * holds by, put on everything the door sends onward; one the shell keeps for the window's life when
   * it gives one (a hold then survives a helper's restart within its grace), else a new random one at
   * this start. At most 200 of [A-Za-z0-9_.:-].
   */
  window?: string;
  /** The door's port, asked first (the one before: the pages keep their origin, and their drafts); another when taken. */
  port?: number;
  /** With `helper`: the requests in flight at the door, at each change (helper-table.ts `counted`). */
  inflight?: (inflight: number) => void;
  /** With `helper`: how long an admitted request may take, its answer's headers included (helper-table.ts `HELPER_DEADLINES`; a test's own). */
  deadlines?: HelperDeadlines;
  log?: (line: string) => void;
}

export interface Client {
  /** The loopback origin the shell and the pages use. */
  origin: string;
  core: RemoteCore;
  /** The Computer's name, as the link's greeting gives it to the helper. */
  computer: { name: string };
  /** What the client prints, as a core does (CORE_READY_PREFIX). */
  ready: CoreReady;
  /** Settles when the client must end: code 3 when the other computer's core is another one now. */
  ended: Promise<{ code: number; reason: string }>;
  /** "up" (with the session, its road in it) when a session is verified and ready, "down" (with the reason) when it is lost. */
  events: EventEmitter;
  /** The road of the session ready now, said only once it was verified; null between sessions. */
  readonly road: RoadName | null;
  /** The road and the counters (meter.ts). */
  meter: Meter;
  /** The session ready now ends at once if it came by `road` (the direct road switched off); the next request composes another. */
  drop(road: RoadName): void;
  close(): Promise<void>;
}

/** The client could not start: the host not reached (exit code 2), or its key not the one paired (4). */
export class StartFailure extends Error {
  constructor(
    message: string,
    readonly code = 2,
  ) {
    super(message);
  }
}

/** 250 ms doubling to 10 s, jittered so that clients that lost the same host do not come back together. */
/**
 * How long the single window's helper's door waits for a session to its Computer before saying
 * «not sent» (P5): a reconnection already under way (the client's backoff is at most 10 s, a dial
 * over the relay a second or two) may end in it; longer, the person is told and presses again.
 */
export const HELPER_NOT_CONNECTED_MS = 2000;

const backoff = (failures: number) => Math.min(10_000, 250 * 2 ** (failures - 1)) * (0.5 + Math.random() / 2);

/**
 * The window's connection to the host: a lazy session (session.ts), dialed when a request needs it,
 * that the client ENDS when it may no longer serve the pages it started with. They hold the first
 * core's origin and speak this Mac's wire, so a hello naming another core ends it (code 3), another
 * key after the start (4), another wire after the start (5). At the start, the start says it.
 */
/** How a session to the Computer is reached: the commands' one (`Remote`), and each page's own (delivery 3). */
function sessionOptions(identity: Identity, options: ClientOptions): SessionOptions {
  return {
    ...(options.carrier ? { carrier: options.carrier } : {}),
    ...(options.road ? { road: options.road } : {}),
    ...(options.dial ? { dial: options.dial } : {}),
    hostFingerprint: options.hostFingerprint,
    identity,
    ping: options.ping,
    dialTimeout: options.handshakeTimeout ?? HANDSHAKE_TIMEOUT,
    backoff,
    eager: false,
    wire: options.wire,
    release: options.release,
  };
}

class Remote {
  readonly session: Session;
  core?: RemoteCore;
  private finish!: (end: { code: number; reason: string }) => void;
  readonly ended = new Promise<{ code: number; reason: string }>((resolve) => (this.finish = resolve));

  constructor(identity: Identity, options: ClientOptions, meter: Meter) {
    this.session = new Session({
      ...sessionOptions(identity, options),
      meter,
      vet: (core) => (this.core && coreChanged(this.core, core)) || undefined,
    });
    this.session.events.on("up", (live: Live) => (this.core ??= live.core));
    this.session.events.on("state", (state: SessionState) => {
      // Before the first session the start decides; after it, each of these ends the client.
      if (!this.core) return;
      if (state.kind === "refused") this.end(3, state.why);
      else if (state.kind === "incompatible") this.end(5, state.why);
      else if (state.kind === "pin") this.end(4, `Cadrega Connect: ${state.why}`);
    });
  }

  get events() {
    return this.session.events;
  }

  get delay() {
    return this.session.delay;
  }

  /** The road of the session ready now: said only once it was verified. */
  get road() {
    return this.session.road;
  }

  /** The session ready now, ended at once if it came by `road`. */
  drop(road: RoadName) {
    this.session.drop(road);
  }

  async get(limit = Infinity): Promise<ClientHttp2Session> {
    return (await this.session.get(limit)).session;
  }

  end(code: number, reason: string) {
    if (this.session.closed) return;
    this.session.close(reason);
    this.finish({ code, reason });
  }
}

/**
 * The Connect client: a loopback origin that stands for the core of the other computer. The
 * shell starts it as it starts a core, and reads the same ready line.
 */
export async function startClient(options: ClientOptions): Promise<Client> {
  const { startSignal } = options;
  startSignal?.throwIfAborted();
  // Read, never made here: an identity made on the spot is one no host trusts.
  const identity = await readIdentity(options.identityDir).catch((error: NodeJS.ErrnoException) => {
    throw new StartFailure(
      error.code === "ENOENT" ? `Cadrega Connect: this computer has no Connect identity in ${options.identityDir}` : `Cadrega Connect: ${error.message}`,
    );
  });
  const meter = options.meter ?? new Meter("chat");
  const remote = new Remote(identity, options, meter);
  const startTimeout = options.startTimeout ?? 30_000;
  const deadline = Date.now() + startTimeout;
  let reason = "";
  // What a start that cannot reach it says (said.ts `saidError`): a system's error by its code alone,
  // never its words, which name the Computer's address or the relay's host and port; the product's own
  // words as before (main.ts prints it: the window's log and the tile's last line in Settings › Computer).
  let said = "";
  const stop = () => remote.end(0, "closed");
  startSignal?.addEventListener("abort", stop, { once: true });
  try {
    startSignal?.throwIfAborted();
    for (;;) {
      try {
        await remote.get(deadline - Date.now());
        break;
      } catch (error) {
        startSignal?.throwIfAborted();
        if (!(error instanceof OutOfTime && reason)) {
          reason = (error as Error).message;
          said = saidError(error);
        }
        if (error instanceof HelloRefused) {
          remote.end(5, error.message);
          throw new StartFailure(error.message, 5);
        }
        // A wrong key does not become right by waiting.
        if (error instanceof PinMismatch) {
          remote.end(4, reason);
          throw new StartFailure(`Cadrega Connect: ${reason}`, 4);
        }
        if (Date.now() + remote.delay >= deadline) {
          remote.end(2, said);
          throw new StartFailure(`Cadrega Connect: the other computer cannot be reached (${said})`);
        }
      }
    }
    startSignal?.throwIfAborted();
  } finally {
    startSignal?.removeEventListener("abort", stop);
  }
  const core = remote.core!;

  /**
   * The secret of this client's own listener (GPT-6.2 Astra's answer to R1): given to this Mac's
   * pages as the ready line's token, checked before anything is forwarded. The host puts the
   * remote credential on every request itself, so without this any process of this Mac reaching
   * the loopback port would have the window's powers on the other computer. Never sent onward.
   */
  const secret = options.secret ?? randomBytes(32).toString("hex");
  // The mirror window's admission: this Mac's own pages, by the secret they were given, or a frame's
  // read of a board by this client's read key (door.ts, capabilityRead); a route that takes no
  // credential (an app's page in its sandboxed frame) needs none. The core's asset key alone opens nothing here.
  const mirror: Admit = (req, { route, upgrade, local }) => {
    if (showsSecret(req, local, secret)) return {};
    if (upgrade) return { refused: 401, error: "Unauthorized" };
    if (route.auth === "none") return {};
    const read = capabilityRead(req, local, secret);
    return read ? { read } : { refused: 401, error: "Not this window's page" };
  };
  const embedded = !options.helper && (options.embedded ?? process.env[EMBEDDED_CLIENT_ENV] === "1");
  const window = options.window && /^[A-Za-z0-9_.:-]{1,200}$/.test(options.window) ? options.window : randomBytes(16).toString("base64url");
  const door = await startDoor({
    // The client ends when the core changes (coreChanged): every session it gives names this core.
    session: { get: async () => ({ session: await remote.get(), core, road: remote.road }) },
    // Counted on the road of the session each request and each live-events socket went on (meter.ts).
    meter,
    // The single window's helper: no session within a reconnection's grace, «not sent» at once (P5).
    ...(options.helper ? { notConnectedAfter: HELPER_NOT_CONNECTED_MS } : {}),
    // The single window's helper: what this Mac lets it ask, by the table. A Computer shown inside
    // this device's one window: the mirror's, without writes of that Computer's look. Else the mirror's.
    admit: options.helper
      ? counted((req, ask) => helperAdmission(req, ask, secret, options.log), options.inflight ?? (() => {}), options.deadlines)
      : embedded
        ? (req, ask) => embeddedAdmission(req, ask, mirror, options.log)
        : mirror,
    pages: options.pages,
    ...(options.port ? { port: options.port } : {}),
    log: options.log,
    window,
    // Delivery 3: a page's stream from this Mac's helper, by the door's secret, on a session of its
    // own to the Computer (the screen's way: never the commands' session), closed with the stream.
    page: {
      admit: (req, at) => showsSecret(req, at, secret),
      session: async () => {
        const own = new Session(sessionOptions(identity, options));
        try {
          const live = await own.get(options.handshakeTimeout ?? HANDSHAKE_TIMEOUT);
          return { session: live.session, close: () => own.close("the page's stream ended") };
        } catch (error) {
          own.close("the page's stream did not open");
          throw error;
        }
      },
    },
  });
  const local = door.origin;

  // The shell's helper connects here as it would to a core's link; a remote core has no
  // desktop bridges yet, so what it sends is dropped. The Computer's name tells the helper
  // the core is elsewhere: it gives pages no file paths and refuses what acts on this Mac. It is
  // the name the person gave the Computer at pairing (its file), never the one the Computer says
  // of itself in its hello: this Mac's dialogs name it to the person (apps/desktop/computer.ts).
  const computer = { name: shownName(options.name) };
  // A name no other process wrote (random, never the process id another's file could carry): the
  // link's bind fails on one already there, and removes nothing (desktop-link.ts).
  // Windows: a named pipe instead (local-socket.ts), named here so that the helper and the shell are
  // given the pipe's own name in `ready.link.path` (macOS and Linux: the same path as always).
  const link = await SocketLink.listen(options.linkPath ?? localSocket(join(tmpdir(), `cadrega-connect-${randomBytes(8).toString("hex")}.sock`)));
  link.greet({ type: "ready", url: local, token: secret, computer });

  let closing: Promise<void> | undefined;
  return {
    origin: local,
    core,
    computer,
    ready: { url: local, token: secret, link: { path: link.path, token: link.token } },
    ended: remote.ended,
    events: remote.events,
    get road() {
      return remote.road;
    },
    meter,
    drop: (road) => remote.drop(road),
    close() {
      return (closing ??= (async () => {
        remote.end(0, "closed");
        await Promise.all([door.close(), link.close()]);
      })());
    },
  };
}
