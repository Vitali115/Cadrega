import { t } from "@cadrega/i18n";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { chmodSync, lstatSync } from "node:fs";
import type { ClientHttp2Stream, IncomingHttpHeaders } from "node:http2";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import {
  PEER_CALL_MAX_BYTES,
  PEER_CALL_MS,
  PEER_CALL_PATH,
  PEER_CALLS_AT_ONCE,
  PEER_HEARTBEAT_TOPIC,
  PEER_PUSH_PATH,
  notPairedThereWords,
  peerAnswerSchema,
  peerPushSchema,
  type PeerAnswer,
  type PeerReach,
} from "../../contracts/src/peer";
import { computersDir, identityDir } from "./app-files";
import { carrierFor, readComputer, type Computer } from "./computer-file";
import { readIdentity } from "./identity";
import { readPiece } from "./read";
import { errorCode, roadLine } from "./said";
import { CLIENT_MARK, PROTOCOL_VERSION, REFUSAL_HEADER, sendsEnd, type Ping } from "./mux";
import { eagerBackoff, HostRefused, Session, type Live, type SessionOptions, type SessionState } from "./session";
import { localSocket, socketIsFile } from "../../shared/src/local-socket";

/**
 * Delivery 4, THE LINK: the asking side of the road between two cores (contracts/src/peer.ts), a
 * child of the CORE, sibling of the host. The identity key, the pairings and the sessions live here,
 * never in the core; the core talks to it over ONE local socket with a per-start token
 * (`LINK_READY_PREFIX` on stdout, as the broker's ready line) and asks only the road's calls.
 *
 * - One session per paired Computer: dialled on demand for a call (and let go after a quiet minute),
 *   kept up while the core says a delegation to it is not delivered (`keep`: eager, with backoff and
 *   the probe of a wake), and its push stream read while kept. Released, a session ends with its
 *   timers.
 * - A call goes as `POST /peer` with its length and Connect's end trailer; nothing else is asked of the other core on these
 *   sessions (its host pins them to the road). A call written and then lost is answered `unknown`,
 *   never sent again; one not written is `unreachable`; the other's 404 is `old`; 8 at once per
 *   Computer, then `busy`.
 * - The REACH of each Computer, as this link knows it (never the shell broker's): unknown, reachable,
 *   unreachable; since when; when it last heard. Told to the core once per change.
 * - Wake: a clock of 5 s that fires more than 35 s late (the Mac slept) probes every session; a kept
 *   push stream silent past 45 s (three heartbeats) probes its own.
 */
export const LINK_READY_PREFIX = "connect-link ";
const CALL_IDLE_MS = 60_000;

export interface LinkOptions {
  /** The data folder: `connect/computers` its pairings (each names this Mac's identity). */
  data: string;
  /** The control socket's path: bound as it is, never over anything already there. */
  socket: string;
  /** How a Computer is reached (computer-file.ts `carrierFor` by default). */
  carrier?: (computer: Computer) => SessionOptions["carrier"];
  dialMs?: number;
  callMs?: number;
  backoff?: (failures: number) => number;
  ping?: Ping;
  probe?: number;
  wire?: number;
  release?: string;
  /** A kept push stream silent this long is probed (45 s); the clock's gap that means a wake (35 s); its tick (5 s). */
  silenceMs?: number;
  wakeGapMs?: number;
  clockMs?: number;
  /** How long a session made for a call alone stays after its last call (60 s). */
  idleMs?: number;
  log?: (line: string) => void;
  /**
   * A shielded check (main.ts, `CADREGA_CHECK_CORE=1`): only a Computer whose EVERY road is
   * loopback is dialled (`dialsLoopbackOnly`), and only with the check's OWN identity, exactly
   * `<data>/connect/identity` (as the check's host is pinned to it): any other pairing is a shield
   * violation, said by `violation` (main.ts: on stderr, exit 79, which the check core makes its
   * own), before any key is read and before anything is dialled.
   */
  loopbackOnly?: boolean;
  violation?: (message: string) => void;
  /** Tests: the reader of a pairing's identity (identity.ts `readIdentity`), to see which folders are read. */
  readIdentity?: typeof readIdentity;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);
/**
 * Whether a pairing reaches its Computer by loopback alone, as the check core's rule for the host's
 * relay is (check-core.cjs `allowedHost`): its address by hand, if any, on loopback; its relay, if
 * any, `ws:` or `http:` on loopback with no credentials in its URL; at least one of them. These are
 * the only roads `carrierFor` dials.
 */
export function dialsLoopbackOnly(computer: Computer): boolean {
  if (!computer.remote && !computer.relay) return false;
  if (computer.remote && !LOOPBACK.has(computer.remote.host)) return false;
  if (computer.relay) {
    try {
      const url = new URL(computer.relay.url);
      if (!["ws:", "http:"].includes(url.protocol) || !LOOPBACK.has(url.hostname) || url.username || url.password) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export interface Link {
  readonly token: string;
  close(): Promise<void>;
}

/** To the core: an answer, a push of a Computer, the reach of one. */
type ToCore =
  | { type: "welcome" }
  | { type: "answer"; id: string; answer: PeerAnswer }
  | { type: "push"; pin: string; push: unknown }
  | { type: "reach"; pin: string; reach: PeerReach };

interface Remote {
  pin: string;
  /** Its ONE session, made the same way whether kept or not (it dials by itself), never replaced when keep changes. */
  session?: Session;
  /** Decided by the LAST keep the core asked (`wantedKeep`), applied once the pairing is read. */
  kept: boolean;
  /** The name this Mac gave it at pairing, as its pairing was last read (for the person's words). */
  name?: string;
  inFlight: number;
  reach: PeerReach;
  pushes?: ClientHttp2Stream;
  heardLine: number;
  idle?: NodeJS.Timeout;
  reopen?: NodeJS.Timeout;
  making?: Promise<Session | undefined>;
}

const refused = (code: "unreachable" | "old" | "unknown" | "not-paired-there" | "busy" | "too-large" | "timeout", words: string, extra: { since?: number; bound?: number } = {}): PeerAnswer => ({ ok: false, refusal: { code, words, ...extra } });

export async function startLink(options: LinkOptions): Promise<Link> {
  const token = randomBytes(32).toString("hex");
  const log = (line: string) => options.log?.(`link: ${line}`);
  const remotes = new Map<string, Remote>();
  let core: Socket | undefined;
  let closed = false;

  const say = (message: ToCore) => {
    if (core && !core.destroyed) core.write(`${JSON.stringify(message)}\n`);
  };
  const setReach = (remote: Remote, state: PeerReach["state"], heard?: number) => {
    const now = Date.now();
    const next: PeerReach = { state, since: remote.reach.state === state ? remote.reach.since : now, heard: heard ?? remote.reach.heard };
    const changed = next.state !== remote.reach.state;
    remote.reach = next;
    if (changed) say({ type: "reach", pin: remote.pin, reach: next });
  };
  /** The entry of a Computer this Mac is paired with (read now); none is made for any other pin. */
  const remoteOf = async (pin: string): Promise<Remote | undefined> => {
    const known = remotes.get(pin);
    if (known) return known;
    if (!(await pairing(pin)) || closed) return undefined;
    const made = remotes.get(pin) ?? { pin, kept: false, inFlight: 0, reach: { state: "unknown" as const, since: Date.now(), heard: null }, heardLine: 0 };
    if (!remotes.has(pin)) remotes.set(pin, made);
    return made;
  };

  /** This Mac's pairing of `pin`, read fresh (a pairing forgotten a moment ago makes no session). */
  const pairing = async (pin: string): Promise<Computer | undefined> => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(pin)) return undefined;
    try {
      return await readComputer(join(computersDir(options.data), `${pin}.json`));
    } catch {
      return undefined;
    }
  };

  /** Its session ended (released, or quiet past its time): nothing is known of it now, said once. */
  const endSession = (remote: Remote) => {
    clearTimeout(remote.idle);
    clearTimeout(remote.reopen);
    remote.idle = remote.reopen = undefined;
    remote.pushes?.close();
    remote.pushes = undefined;
    const had = remote.session;
    remote.session = undefined;
    had?.close("released");
    if (had) setReach(remote, "unknown");
  };
  /** A session neither kept nor in use goes after its quiet time (60 s). */
  const settle = (remote: Remote) => {
    if (remote.kept || remote.inFlight > 0 || !remote.session || remote.idle || closed) return;
    remote.idle = setTimeout(() => {
      remote.idle = undefined;
      if (!remote.kept && remote.inFlight === 0) endSession(remote);
    }, options.idleMs ?? CALL_IDLE_MS);
    remote.idle.unref?.();
  };

  /** The ONE session of `remote`, made once (whoever asks first: a call or a keep). */
  const sessionOf = (remote: Remote): Promise<Session | undefined> => {
    if (remote.session) return Promise.resolve(remote.session);
    if (remote.making) return remote.making;
    remote.making = (async () => {
      const computer = await pairing(remote.pin);
      if (!computer || closed) return undefined;
      remote.name = computer.name;
      // A check dials loopback alone: the pairing read here is the one dialled (its carrier is made from it).
      if (options.loopbackOnly && !dialsLoopbackOnly(computer)) {
        (options.violation ?? log)(roadLine("check-road", { computer: computer.name, pin: remote.pin }));
        return undefined;
      }
      // A check reads only its own key: a pairing naming any other identity folder (a person's real one) is refused before it is read.
      if (options.loopbackOnly && computer.identity !== identityDir(options.data)) {
        (options.violation ?? log)(roadLine("check-identity", { computer: computer.name, pin: remote.pin }));
        return undefined;
      }
      const identity = await (options.readIdentity ?? readIdentity)(computer.identity).catch(() => undefined);
      if (!identity || closed) return undefined;
      // Made while nobody wants it any more (a keep superseded, its call gone): not made.
      if (!remote.kept && remote.inFlight === 0) return undefined;
      const session = new Session({
        carrier: options.carrier?.(computer) ?? carrierFor(computer),
        hostFingerprint: remote.pin,
        identity,
        ...(options.ping ? { ping: options.ping } : {}),
        dialTimeout: options.dialMs ?? 15_000,
        backoff: options.backoff ?? eagerBackoff,
        // It dials by itself and keeps itself up (PING, backoff, wake) for as long as it lives:
        // kept, or for calls until its quiet time.
        eager: true,
        ...(options.wire !== undefined ? { wire: options.wire } : {}),
        ...(options.release ? { release: options.release } : {}),
        ...(options.probe ? { probe: options.probe } : {}),
        mayDial: async () => !closed && !!(await pairing(remote.pin)),
      });
      remote.session = session;
      session.events.on("up", (live: Live) => {
        if (remote.session !== session) return;
        setReach(remote, "reachable", Date.now());
        if (remote.kept) openPushes(remote, live);
      });
      session.events.on("state", (state: SessionState) => {
        if (remote.session !== session) return;
        if (state.kind === "unreachable" || state.kind === "pin" || state.kind === "incompatible" || state.kind === "refused") {
          // Said once per change, by said.ts alone (never the dial's raw words: they name hosts and ports).
          if (remote.reach.state !== "unreachable")
            log(roadLine("unreached", { ...(remote.name ? { computer: remote.name } : {}), pin: remote.pin, kind: state.kind, ...(state.kind === "unreachable" ? { stage: state.stage, code: errorCode(state.error) } : {}) }));
          setReach(remote, "unreachable");
        }
      });
      session.events.on("down", () => {
        if (remote.session !== session) return;
        remote.pushes?.close();
        remote.pushes = undefined;
        setReach(remote, "unreachable");
      });
      return session;
    })().finally(() => (remote.making = undefined));
    return remote.making;
  };

  /** A kept Computer's push stream on its session: each line to the core; the heartbeat heard. */
  const openPushes = (remote: Remote, live: Live) => {
    if (remote.pushes || !remote.kept || closed) return;
    let stream: ClientHttp2Stream;
    try {
      stream = live.session.request({ ":method": "GET", ":path": PEER_PUSH_PATH, [CLIENT_MARK]: String(PROTOCOL_VERSION) });
    } catch {
      return;
    }
    remote.pushes = stream;
    remote.heardLine = Date.now();
    stream.on("error", () => {});
    stream.once("response", (headers: IncomingHttpHeaders) => {
      if (Number(headers[":status"]) !== 200) stream.close();
    });
    // One line at a time, taken only when the last one is said (read.ts): a line past its bound cuts the stream.
    void (async () => {
      for (;;) {
        let line: Buffer;
        try {
          line = await readPiece(stream, "peerPush", { delimiter: "\n" });
        } catch {
          return void stream.close();
        }
        const now = Date.now();
        remote.heardLine = now;
        remote.reach = { ...remote.reach, heard: now };
        let value: unknown;
        try {
          value = JSON.parse(line.toString("utf8"));
        } catch {
          continue;
        }
        const push = peerPushSchema.safeParse(value);
        if (!push.success || push.data.topic === PEER_HEARTBEAT_TOPIC) continue;
        say({ type: "push", pin: remote.pin, push: push.data });
      }
    })();
    stream.once("close", () => {
      if (remote.pushes !== stream) return;
      remote.pushes = undefined;
      // Still kept: the stream again in a moment if the session is up (a session down opens it at its next «up»).
      if (remote.kept && !closed && remote.session)
        remote.reopen = setTimeout(() => {
          remote.reopen = undefined;
          if (remote.kept) void remote.session?.get().then((live) => openPushes(remote, live), () => {});
        }, 1000);
    });
  };

  /** One call: written once, never again; its answer, or a refusal that says what is known. */
  async function call(pin: string, verb: string, body: unknown): Promise<PeerAnswer> {
    const remote = await remoteOf(pin);
    if (!remote) return refused("unreachable", t("core.connect.notPairedHere"), { since: Date.now() });
    if (remote.inFlight >= PEER_CALLS_AT_ONCE) return refused("busy", "Troppe richieste in corso verso quel Computer: riprova fra poco.", { bound: PEER_CALLS_AT_ONCE });
    const envelope = JSON.stringify({ verb, callId: randomUUID(), body });
    if (Buffer.byteLength(envelope) > PEER_CALL_MAX_BYTES) return refused("too-large", t("core.connect.requestTooLarge"));
    remote.inFlight++;
    clearTimeout(remote.idle);
    remote.idle = undefined;
    try {
      const session = await sessionOf(remote);
      if (!session) return refused("unreachable", t("core.connect.notPairedOrUnreachable"), { since: remote.reach.since });
      let live: Live;
      try {
        live = await liveOf(session, options.dialMs ?? 15_000);
      } catch (failure) {
        setReach(remote, "unreachable");
        return refusedAtHello(failure, remote) ?? refused("unreachable", t("core.connect.unreachableNow"), { since: remote.reach.since });
      }
      return await ask(remote, live, envelope);
    } finally {
      remote.inFlight--;
      settle(remote);
    }
  }

  /**
   * The session up for a call: at once if it is; else dialled now and waited for, until it is up,
   * its attempt fails, or the call's dial time passes (a session that is still dialling, just kept
   * or coming back, is never a refusal at once).
   */
  function liveOf(session: Session, limit: number): Promise<Live> {
    return session.get().catch(
      () =>
        new Promise<Live>((resolve, reject) => {
          const off = () => {
            clearTimeout(timer);
            session.events.off("up", up);
            session.events.off("state", failed);
          };
          const up = (live: Live) => (off(), resolve(live));
          const failed = (state: SessionState) => {
            if (state.kind === "unreachable" || state.kind === "pin" || state.kind === "incompatible" || state.kind === "refused") off(), reject(state.kind === "unreachable" && state.error instanceof HostRefused ? state.error : new Error(state.kind));
          };
          const timer = setTimeout(() => (off(), reject(new Error("not up in time"))), limit);
          session.events.on("up", up);
          session.events.on("state", failed);
          session.now();
        }),
    );
  }

  /**
   * The other Computer's host refused the session at its hello (it checks the trust list and its
   * core there too): said as the call's refusal. Not in its trust list: `not-paired-there`; another
   * protocol: `old`; its core not there: `unreachable` in its own words. Nothing ran.
   */
  function refusedAtHello(failure: unknown, remote: Remote): PeerAnswer | undefined {
    if (!(failure instanceof HostRefused)) return undefined;
    log(roadLine("hello-refused", { ...(remote.name ? { computer: remote.name } : {}), pin: remote.pin, status: failure.status, ...(failure.rule ? { rule: failure.rule } : {}) }));
    // Not let in (its trust list): at its channel, before any word (status 0), or by its answer (403).
    if (failure.rule === "untrusted") return refused("not-paired-there", notPairedThereWords(remote.name ?? "Quel Computer"));
    if (failure.status === 426) return refused("old", t("core.connect.versionMismatch"));
    if (failure.status === 503) return refused("unreachable", t("core.connect.notReady"), { since: remote.reach.since });
    return undefined;
  }

  function ask(remote: Remote, live: Live, envelope: string): Promise<PeerAnswer> {
    return new Promise((resolve) => {
      let written = false;
      let done = false;
      const finish = (answer: PeerAnswer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stream?.close();
        resolve(answer);
      };
      const lost = () => finish(written ? refused("unknown", t("core.connect.replyLost")) : refused("unreachable", t("core.connect.unreachableNow"), { since: remote.reach.since }));
      const timer = setTimeout(() => {
        stream?.close();
        finish(written ? refused("unknown", "Quel Computer non ha risposto in tempo: chiedi lo stato.") : refused("timeout", t("core.peer.timeout")));
      }, options.callMs ?? PEER_CALL_MS);
      let stream: ClientHttp2Stream | undefined;
      try {
        stream = live.session.request(
          { ":method": "POST", ":path": PEER_CALL_PATH, [CLIENT_MARK]: String(PROTOCOL_VERSION), "content-type": "application/json", "content-length": String(Buffer.byteLength(envelope)) },
          { endStream: false, waitForTrailers: true },
        );
      } catch {
        return lost();
      }
      // As the door and the broker send a body: whole, then the end trailer the host waits for (mux.ts).
      sendsEnd(stream);
      const asked = stream;
      asked.on("error", lost);
      asked.once("close", () => setImmediate(lost));
      // From the moment its bytes are handed to the session the other core may have it: never sent again.
      written = true;
      asked.end(envelope);
      void (async () => {
        // Ended with no head at all (the session went): written, so it may have run.
        const headers = await new Promise<IncomingHttpHeaders | undefined>((resolve) => {
          asked.once("response", resolve);
          asked.once("close", () => resolve(undefined));
        });
        if (!headers) return lost();
        const status = Number(headers[":status"]);
        const now = Date.now();
        setReach(remote, "reachable", now);
        remote.reach = { ...remote.reach, heard: now };
        // Said each time, without secrets: who refused (its host, with its rule; else its core) and how.
        const rule = typeof headers[REFUSAL_HEADER] === "string" && /^[a-z-]{1,32}$/.test(headers[REFUSAL_HEADER] as string) ? (headers[REFUSAL_HEADER] as string) : undefined;
        if (status !== 200) log(roadLine("answered", { ...(remote.name ? { computer: remote.name } : {}), pin: remote.pin, status, ...(rule ? { rule } : {}) }));
        // An older Computer: its host knows no such route.
        if (status === 404) return finish(refused("old", "Quel Computer non ha ancora questa funzione: aggiornalo."));
        // Not in that Computer's trust list: paired here, not there. It did not run.
        if (status === 403 && rule === "untrusted") return finish(refused("not-paired-there", notPairedThereWords(remote.name ?? "Quel Computer")));
        // Another Connect protocol: a version matter. It did not run.
        if (status === 426) return finish(refused("old", t("core.connect.versionMismatch")));
        // Its Cadrega not ready now (its core not there, restarting, not proven). It did not run.
        if (status === 503) return finish(refused("unreachable", t("core.connect.notReady"), { since: remote.reach.since }));
        // Refused by its host's session rule or by its core before the table: it did not run.
        if (status === 403) return finish(refused("unreachable", "Quel Computer non accetta questa richiesta da qui ora.", { since: remote.reach.since }));
        // Anything else (its core cut mid-answer): it may have run.
        if (status !== 200) return finish(refused("unknown", t("core.connect.replyLost")));
        // The answer to its end, within its bound (read.ts): cut, too large or unreadable, it may have run.
        try {
          const answer = peerAnswerSchema.safeParse(JSON.parse((await readPiece(asked, "peerAnswer")).toString("utf8")));
          finish(answer.success ? answer.data : refused("unknown", "La risposta non si legge: chiedi lo stato."));
        } catch {
          asked.close();
          finish(refused("unknown", t("core.connect.replyUnreadable")));
        }
      })();
    });
  }

  /**
   * The Computers to keep a session to: the whole set each time, and THE value is the last one
   * asked (`wantedKeep`), read again after every wait. Released, a Computer's push stream ends and
   * its session too, unless a call is still on it (then it goes after its quiet time); kept, its one
   * session is used as it is (never replaced: a call on it goes on).
   */
  let wantedKeep = new Set<string>();
  function keep(pins: string[]) {
    wantedKeep = new Set(pins.filter((pin) => /^[A-Za-z0-9_-]{43}$/.test(pin)));
    for (const remote of remotes.values())
      if (remote.kept && !wantedKeep.has(remote.pin)) {
        remote.kept = false;
        clearTimeout(remote.reopen);
        remote.reopen = undefined;
        remote.pushes?.close();
        remote.pushes = undefined;
        if (remote.inFlight === 0) endSession(remote);
      }
    for (const pin of wantedKeep)
      void (async () => {
        const remote = await remoteOf(pin);
        if (!remote || closed || remote.kept || !wantedKeep.has(pin)) return;
        remote.kept = true;
        clearTimeout(remote.idle);
        remote.idle = undefined;
        const session = await sessionOf(remote);
        // Released meanwhile by a later keep: that one decided (its session, if any, ends with it).
        if (!session || !remote.kept || remote.session !== session) return settle(remote);
        // Up already: its stream now; else at its «up».
        void session.get().then((live) => openPushes(remote, live), () => {});
      })();
  }

  // A clock that fires late: the Mac slept, every session is probed; a kept stream silent too long, its own.
  let beat = Date.now();
  const clock = setInterval(() => {
    const now = Date.now();
    const woke = now - beat > (options.wakeGapMs ?? 35_000);
    beat = now;
    for (const remote of remotes.values()) {
      if (!remote.session) continue;
      if (woke || (remote.kept && remote.pushes && now - remote.heardLine > (options.silenceMs ?? 45_000))) remote.session.wake();
    }
  }, options.clockMs ?? 5000);
  clock.unref();

  // The control socket: bound as given, never over anything there; the owner's alone; one client, the core.
  // Windows: a named pipe made from that path (local-socket.ts), not a file: Windows refuses a second
  // first instance of its name, as a bind refuses a path that is taken, and there is nothing to chmod.
  const there = (() => {
    if (!socketIsFile()) return undefined;
    try {
      return lstatSync(options.socket);
    } catch {
      return undefined;
    }
  })();
  if (there) throw new Error(`the link's socket ${options.socket} is there already: nothing is bound over it`);
  const server: Server = createServer((socket) => {
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      if (core === socket) core = undefined;
    });
    // One line at a time, taken only when the last one is done with (read.ts); the hello within 10 s.
    void (async () => {
      let hello = false;
      for (;;) {
        let message: { type?: unknown; [key: string]: unknown };
        try {
          message = JSON.parse((await readPiece(socket, "linkControl", { delimiter: "\n", ...(hello ? {} : { timeout: 10_000 }) })).toString("utf8"));
        } catch {
          return void socket.destroy();
        }
        if (!hello) {
          const given = Buffer.from(typeof message.token === "string" ? message.token : "");
          const expected = Buffer.from(token);
          if (message.type !== "hello" || given.length !== expected.length || !timingSafeEqual(given, expected)) return void socket.destroy();
          hello = true;
          core?.destroy();
          core = socket;
          say({ type: "welcome" });
          for (const remote of remotes.values()) say({ type: "reach", pin: remote.pin, reach: remote.reach });
          continue;
        }
        if (socket !== core) return void socket.destroy();
        if (message.type === "call" && typeof message.id === "string" && message.id.length <= 64 && typeof message.pin === "string" && typeof message.verb === "string") {
          const id = message.id;
          void call(message.pin, message.verb, message.body).then((answer) => say({ type: "answer", id, answer }));
        } else if (message.type === "keep" && Array.isArray(message.pins)) keep(message.pins.filter((p): p is string => typeof p === "string").slice(0, 64));
        else return void socket.destroy();
      }
    })();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(localSocket(options.socket), () => resolve());
  });
  if (socketIsFile()) chmodSync(options.socket, 0o600);

  let closing: Promise<void> | undefined;
  return {
    token,
    close() {
      return (closing ??= (async () => {
        closed = true;
        clearInterval(clock);
        for (const remote of remotes.values()) endSession(remote);
        core?.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        log(roadLine("closed"));
      })());
    },
  };
}
