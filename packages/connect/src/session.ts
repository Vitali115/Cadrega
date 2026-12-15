import { EventEmitter } from "node:events";
import { connect as h2Connect, type ClientHttp2Session } from "node:http2";
import type { Duplex } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { openChannel, PinMismatch } from "./channel";
import { isCoreUrl, machineOf, wireOf } from "./core-file";
import type { MachineKind } from "../../contracts/src/index";
import type { RemoteCore } from "./door";
import type { Identity } from "./identity";
import type { Meter, RoadName } from "./meter";
import { CANCEL, CLIENT_MARK, HELLO_AUTHORITY, HELLO_PATH, keepAlive, PING, PROTOCOL_VERSION, REFUSAL_HEADER, SESSION_MEMORY, SESSION_WINDOW, SETTINGS, type HostRefusal, type Ping } from "./mux";
import { readPiece, TooMuch } from "./read";
import { saidError } from "./said";

/**
 * A session with one paired Computer (`.test-data/connect/guscio-centrale.md`, §2): the channel to
 * its host, HTTP/2 over it, and the hello that names the core it speaks for. One at a time; a lost
 * one is dialed again. It never ends the process: every failure becomes its state, and whoever holds
 * it (the Connect client of a window, the broker of this installation) decides what that means.
 *
 * - Every hello is checked as the first one is: the pin (the channel proves the key), the wire
 *   integer (`wireRefusal`), and the caller's own check of the core it names (`vet`). Only then is
 *   the session published, with a new generation.
 * - Eager (the broker): it dials at once and after every loss, and waits `backoff` between failed
 *   dials; another key or another wire waits `quiet` (30 min), or a wake or a try. Lazy (a window's
 *   client): it dials when asked, and a failed dial pushes the next one further away.
 * - Each dial has one deadline for the whole of it (carrier, channel, HTTP/2, hello).
 * - `wake` probes a live session with one PING and replaces it only if it does not answer in time;
 *   a session that is not up is dialed at once.
 */

/** Where the session stands. */
export type SessionState =
  | { kind: "connecting" }
  | { kind: "up"; core: RemoteCore }
  /**
   * No session: the reason, then backoff. `stage` says how far the dial came (the carrier, the
   * channel that proves the key, the hello inside it; `lost` for a session that was up), and
   * `error` is what failed there, for whoever says it to the person (a relay's refusal is not a
   * Computer's).
   */
  | { kind: "unreachable"; why: string; stage: DialStage; error?: unknown }
  /** Another key answered: no session. */
  | { kind: "pin"; why: string }
  /** The core speaks another wire: no session; the refusal names the older side. */
  | { kind: "incompatible"; why: string; there: RemoteCore; older: "here" | "there" }
  /** The caller's check refused the core the hello named. */
  | { kind: "refused"; why: string; there: RemoteCore }
  | { kind: "closed"; why: string };

/** How far a dial came before it failed. */
export type DialStage = "carrier" | "channel" | "hello" | "lost";

/** A published session: the core its hello named, and its generation in this session's life. */
export interface Live {
  session: ClientHttp2Session;
  core: RemoteCore;
  hostName: string;
  /** The kind of Mac the Computer is, when its hello says it. */
  machine?: MachineKind;
  /** The road it came by, said only once it was verified. */
  road: RoadName;
  /** What the host says it can do beyond the protocol, in its hello (an earlier host says nothing). */
  capabilities: readonly string[];
  generation: number;
}

/** A session whose Computer proved its key and answered its hello: what a road is when it is verified. */
export interface Verified {
  session: ClientHttp2Session;
  core: RemoteCore;
  hostName: string;
  machine?: MachineKind;
  /** What the host says it can do beyond the protocol, in its hello (an earlier host says nothing). */
  capabilities: readonly string[];
  /** The hello's size, for the counters (control). */
  helloBytes: number;
}
/** Has one carrier verified, or fails; aborted, it closes what it opened. */
export type Verify = (carrier: Duplex, signal: AbortSignal) => Promise<Verified>;
export interface Dialed extends Verified {
  road: RoadName;
}
/**
 * How a session is reached when there may be more than one road (computer-file.ts `roadsFor`): it
 * opens carriers, has each verified by `verify` (the Computer's key, its hello, the wire), and
 * resolves with the first verified one and its road. Everything it opened and did not return is its
 * own to close.
 */
export type Dial = (verify: Verify, signal: AbortSignal) => Promise<Dialed>;

export interface SessionOptions {
  /**
   * Opens a new carrier to the host: any byte stream, said as `road` (by default `direct`) once the
   * session on it is verified. Not used when `dial` is given.
   */
  carrier?: (signal: AbortSignal, beforeFallback: () => Promise<void>) => Promise<Duplex>;
  road?: RoadName;
  /** The roads, when there may be more than one (a window's client: computer-file.ts `roadsFor`). */
  dial?: Dial;
  /** Where the road and the counters are kept (meter.ts): said once a session is verified, and when it is lost. */
  meter?: Meter;
  hostFingerprint: string;
  identity: Identity;
  ping?: Ping;
  /** The whole of one dial, in ms. */
  dialTimeout: number;
  /** How long to wait after `failures` failed dials in a row, in ms. */
  backoff: (failures: number) => number;
  eager: boolean;
  /** This Mac's wire (packages/contracts/src/wire.ts) and readable release: another wire is refused. */
  wire?: number;
  release?: string;
  /** Asked before every dial and relay fallback: false closes the session (its pairing changed). */
  mayDial?: () => boolean | Promise<boolean>;
  /** A place among this process's dials; what it answers gives the place back. */
  slot?: (signal: AbortSignal) => Promise<() => void>;
  /** The caller's own check of the core a hello names, after the session's: a refusal, or nothing. */
  vet?: (core: RemoteCore) => string | undefined;
  /** How long an eager session waits after another key or another wire before asking again. */
  quiet?: number;
  /** The deadline of `wake`'s probe. */
  probe?: number;
}

/** An attempt that ran out of its time: at start, the reason before it says more. */
export class OutOfTime extends Error {}
/** The hello named a core of another wire, or one the caller refused. */
export class HelloRefused extends Error {
  constructor(
    message: string,
    readonly kind: "incompatible" | "refused",
    readonly there: RemoteCore,
  ) {
    super(message);
  }
}

/**
 * Whether a hello names another core than the one the client started with, by its run (pid and
 * start) and origin. The pages hold that core's origin: a client cannot swap it under them, so it ends.
 */
export function coreChanged(before: RemoteCore, after: RemoteCore): string | null {
  if (before.pid === after.pid && before.startedAt === after.startedAt && before.origin === after.origin) return null;
  return `The other computer's core restarted (pid ${before.pid} → ${after.pid}): Cadrega must start again`;
}

/**
 * Why this Mac's pages cannot drive the Computer's core, or nothing: the two wire versions differ
 * (packages/contracts/src/wire.ts; a core that says none is of a build before it, so older). The
 * refusal names the older side and both readable versions, as the person will read it.
 */
export function wireRefusal(here: { wire?: number; release?: string }, there: { wire?: number; release?: string }) {
  if (here.wire === undefined || there.wire === here.wire) return undefined;
  const thereWire = there.wire ?? 0;
  const said = (release: string | undefined) => release ?? "(versione non detta)";
  const older = thereWire < here.wire ? "there" : "here";
  const update = older === "there" ? "il Computer" : "questo Mac";
  const why = `Cadrega Connect: questo Mac ha Cadrega ${said(here.release)} (protocollo ${here.wire}), il Computer ${said(there.release)} (protocollo ${there.wire ?? "non detto"}): aggiorna ${update}`;
  return { older, why } as const;
}

/** Waits for `promise` until `signal` aborts; what arrives after that is disposed of. */
function bounded<T>(promise: Promise<T>, signal: AbortSignal, dispose?: (value: T) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new OutOfTime("The other computer did not answer in time"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        if (signal.aborted) dispose?.(value);
        else resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

/** What a host may say it can do, in its hello: the words this build knows, and no other. */
export const KNOWN_CAPABILITIES = ["direct-v1"] as const;

/**
 * Delivery 4: the other Computer's host answered the hello with a refusal of its own: its status and,
 * from a host that says it (mux.ts REFUSAL_HEADER), which rule. The message is the host's words, as before.
 */
export class HostRefused extends Error {
  constructor(message: string, readonly status: number, readonly rule?: HostRefusal) {
    super(message);
  }
}

export function askHello(session: ClientHttp2Session): Promise<{ core: RemoteCore; hostName: string; machine?: MachineKind; capabilities: readonly string[]; helloBytes: number }> {
  return new Promise((resolve, reject) => {
    const stream = session.request({ ":method": "GET", ":path": HELLO_PATH, ":authority": HELLO_AUTHORITY, [CLIENT_MARK]: String(PROTOCOL_VERSION) }, { endStream: true });
    let status = 0;
    let rule: HostRefusal | undefined;
    stream.on("response", (headers) => {
      status = Number(headers[":status"]);
      const said = headers[REFUSAL_HEADER];
      if (said === "untrusted" || said === "session" || said === "protocol" || said === "core") rule = said;
    });
    stream.on("error", () => {});
    // What the Computer says of itself, read on demand and bounded (read.ts, LIMITS.hello): past it the stream is cut.
    readPiece(stream, "hello").then(
      (bytes) => {
        let body: any;
        try {
          body = JSON.parse(bytes.toString("utf8"));
        } catch {
          return reject(new Error("The other computer's answer is not readable"));
        }
        if (status !== 200) return reject(new HostRefused(String(body?.error ?? `The other computer answered ${status}`), status, rule));
        const core = body?.core;
        // A host of an earlier protocol gave the core's token in its hello and left the check to the core: not used.
        if (body?.host?.version !== PROTOCOL_VERSION) return reject(new Error("The other computer's Cadrega is of another version: update both"));
        if (
          !isCoreUrl(core?.origin) ||
          typeof core.build !== "string" ||
          typeof core.pid !== "number" ||
          typeof core.startedAt !== "number"
        )
          return reject(new Error("The other computer's answer is not readable"));
        resolve({
          core: {
            origin: core.origin,
            build: core.build,
            ...(typeof core.release === "string" && core.release.length <= 80 ? { release: core.release } : {}),
            ...(wireOf(core.wire) ? { wire: core.wire } : {}),
            pid: core.pid,
            startedAt: core.startedAt,
          },
          hostName: typeof body.host?.name === "string" ? body.host.name : "",
          ...(machineOf(body.host?.machine) ? { machine: body.host.machine } : {}),
          // Only words this build knows; anything else in the list is as if unsaid.
          capabilities: Array.isArray(body.host?.capabilities) ? KNOWN_CAPABILITIES.filter((known) => body.host.capabilities.includes(known)) : [],
          helloBytes: bytes.length,
        });
      },
      // Cut (too much) or closed before its end: the same as a lost connection.
      (error) => {
        if (error instanceof TooMuch) stream.close(CANCEL);
        // A refusal whose words never came whole (its host cut the session after it): its status and rule still say it.
        if (status && status !== 200) return reject(new HostRefused("The other computer refused this one", status, rule));
        reject(
          new Error(
            status
              ? "The connection to the other computer was lost"
              : "The other computer closed the connection after the secure handshake: is this computer in its trust list?",
          ),
        );
      },
    );
  });
}

/** 1 s doubling to 5 min, jittered: the broker's dials (§2). */
export const eagerBackoff = (failures: number) => Math.min(300_000, 1000 * 2 ** (failures - 1)) * (0.5 + Math.random() / 2);
/** Another key or another wire asks again after this, or at a wake or a try (§2.3). */
export const QUIET = 30 * 60_000;
/** A wake's PING must be answered within this (§2.4). */
export const PROBE = 3_000;

export class Session {
  readonly events = new EventEmitter();
  private live?: Live;
  private attempt?: Promise<Live>;
  private failures = 0;
  private retryAt = 0;
  private lastError?: Error;
  private generations = 0;
  private timer?: NodeJS.Timeout;
  private probing?: ClientHttp2Session;
  private readonly closing = new AbortController();
  state: SessionState = { kind: "connecting" };

  constructor(private readonly options: SessionOptions) {
    this.events.on("error", () => {});
    if (options.eager) this.schedule(0);
  }

  get closed() {
    return this.closing.signal.aborted;
  }

  /** The published session, if one is up now. */
  get current(): Live | undefined {
    const live = this.live;
    return live && !live.session.destroyed && !live.session.closed ? live : undefined;
  }

  /** The road of the session published now: said only once it was verified; null between sessions. */
  get road(): RoadName | null {
    return this.live?.road ?? null;
  }

  /** The session published now, ended at once if it came by `road` (the direct road switched off). */
  drop(road: RoadName) {
    if (this.live && this.live.road === road) this.live.session.destroy(undefined, CANCEL);
  }

  /**
   * A live session. Lazy, it dials when there is none (`limit` bounds the wait, in ms); eager, it
   * answers the one up now and never waits for one: a dial is the session's own business.
   */
  get(limit = Infinity): Promise<Live> {
    if (this.closed) return Promise.reject(new Error("Cadrega Connect is closing"));
    const live = this.current;
    if (live) return Promise.resolve(live);
    if (this.options.eager) return Promise.reject(this.lastError ?? new Error("The other computer is not connected"));
    return (this.attempt ??= this.dial(limit).finally(() => (this.attempt = undefined)));
  }

  /** How long the next lazy attempt waits. */
  get delay() {
    return this.failures ? Math.max(0, this.retryAt - Date.now()) : 0;
  }

  /**
   * The Mac woke, the network changed, the window came in front: a live session gets one PING
   * and is replaced only if it does not answer in time; one that is not up is dialed now.
   */
  wake() {
    if (this.closed) return;
    const live = this.current;
    if (!live) return this.now();
    if (this.probing === live.session) return;
    this.probing = live.session;
    const session = live.session;
    // Nothing of a probe stays on the session once it is answered: a session lives for days and is
    // woken at every activation of the window.
    const deadline = setTimeout(() => session.destroy(new Error("The other computer did not answer after the wake")), this.options.probe ?? PROBE);
    deadline.unref();
    const ended = () => clearTimeout(deadline);
    session.once("close", ended);
    try {
      session.ping((error) => {
        if (this.probing === session) this.probing = undefined;
        session.off("close", ended);
        clearTimeout(deadline);
        if (error) session.destroy(error);
      });
    } catch (error) {
      session.destroy(error as Error);
    }
  }

  /** A click on a Computer that is not up: dial now, whatever the wait. */
  now() {
    if (this.closed || this.current || this.attempt) return;
    this.failures = 0;
    if (this.options.eager) this.schedule(0);
  }

  close(why = "closed") {
    if (this.closed) return;
    this.closing.abort();
    clearTimeout(this.timer);
    this.live?.session.destroy(undefined, CANCEL);
    this.live = undefined;
    this.setState({ kind: "closed", why });
  }

  private setState(state: SessionState) {
    this.state = state;
    this.events.emit("state", state);
  }

  private schedule(wait: number) {
    clearTimeout(this.timer);
    if (this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.closed || this.current || this.attempt) return;
      this.attempt = this.dial(Infinity).finally(() => (this.attempt = undefined));
      this.attempt.catch((error) => {
        if (this.closed) return;
        const refused = error instanceof PinMismatch || error instanceof HelloRefused;
        this.schedule(refused ? (this.options.quiet ?? QUIET) : this.options.backoff(this.failures));
      });
    }, wait);
    this.timer.unref();
  }

  private async dial(limit: number): Promise<Live> {
    const started = Date.now();
    if (!this.options.eager) {
      const wait = this.delay;
      if (wait >= limit) throw this.lastError ?? new Error("The other computer cannot be reached");
      if (wait) await sleep(wait, undefined, { signal: this.closing.signal }).catch(() => {});
    }
    if (this.closed) throw new Error("Cadrega Connect is closing");
    let release: (() => void) | undefined;
    const reached: { stage: DialStage } = { stage: "carrier" };
    try {
      if (this.options.slot) release = await this.options.slot(this.closing.signal);
      if (this.closed) throw new Error("Cadrega Connect is closing");
      // The pairing is read again before every dial: one forgotten or replaced is never contacted.
      if (this.options.mayDial) await this.checkPairing();
      if (this.closed) throw new Error("Cadrega Connect is closing");
      this.setState({ kind: "connecting" });
      const dialing = performance.now();
      const timeout = Math.max(1, Math.min(this.options.dialTimeout, limit - (Date.now() - started)));
      const { session, core, hostName, machine, road, capabilities, helloBytes } = await this.connect(timeout, reached);
      // Checked again after the wait: the session may have closed, the session may have gone.
      if (this.closed || session.destroyed || session.closed) {
        session.destroy(undefined, CANCEL);
        throw new Error(this.closed ? "Cadrega Connect is closing" : "The connection to the other computer was lost");
      }
      const wire = wireRefusal(this.options, core);
      const vetoed = wire ? undefined : this.options.vet?.(core);
      if (wire) {
        session.destroy(undefined, CANCEL);
        this.setState({ kind: "incompatible", ...wire, there: core });
        throw new HelloRefused(wire.why, "incompatible", core);
      }
      if (vetoed) {
        session.destroy(undefined, CANCEL);
        this.setState({ kind: "refused", why: vetoed, there: core });
        throw new HelloRefused(vetoed, "refused", core);
      }
      this.failures = 0;
      const live: Live = { session, core, hostName, ...(machine ? { machine } : {}), road, capabilities, generation: ++this.generations };
      this.live = live;
      const lost = (reason: string) => {
        if (this.live !== live) return;
        this.live = undefined;
        this.options.meter?.down();
        this.events.emit("down", reason);
        if (this.closed) return;
        this.setState({ kind: "unreachable", why: reason, stage: "lost" });
        // Eager: dialed at once after a loss; the backoff is for failed dials.
        if (this.options.eager) this.schedule(0);
      };
      session.once("goaway", () => lost("The other computer closed the session"));
      session.once("close", () => lost("The connection to the other computer was lost"));
      // A system's error by its code alone (said.ts `saidError`): its words may name an address (main.ts prints the reason).
      session.on("error", (error: Error) => lost(saidError(error)));
      keepAlive(session, this.options.ping ?? PING);
      // The road is said here, once the session on it is verified and ready, never at its carrier.
      this.options.meter?.ready(road, performance.now() - dialing);
      this.options.meter?.stream("control", road).in(helloBytes);
      this.setState({ kind: "up", core });
      this.events.emit("up", live);
      return live;
    } catch (error) {
      if (this.closed) throw error;
      this.failures++;
      this.retryAt = Date.now() + this.options.backoff(this.failures);
      this.lastError = error as Error;
      if (error instanceof PinMismatch) this.setState({ kind: "pin", why: (error as Error).message });
      else if (error instanceof HelloRefused) {
        // Another wire found inside the roads' verification (`dial`): the same state as after one carrier.
        const wire = error.kind === "incompatible" && this.state.kind !== "incompatible" ? wireRefusal(this.options, error.there) : undefined;
        if (wire) this.setState({ kind: "incompatible", ...wire, there: error.there });
      } else this.setState({ kind: "unreachable", why: (error as Error).message, stage: reached.stage, error });
      throw error;
    } finally {
      release?.();
    }
  }

  private async checkPairing() {
    if (this.options.mayDial && !(await this.options.mayDial())) this.close("retired");
    this.closing.signal.throwIfAborted();
  }

  private async connect(timeout: number, reached: { stage: DialStage }): Promise<Dialed> {
    const signal = AbortSignal.any([AbortSignal.timeout(timeout), this.closing.signal]);
    signal.throwIfAborted();
    if (this.options.dial) {
      /**
       * One carrier of the roads made a verified session: the Computer's key (openChannel), HTTP/2,
       * its hello (its protocol and this Mac's access), and, when this Mac's pages say their wire,
       * the same wire. Aborted, or failed, it closes everything it opened.
       */
      const verify: Verify = async (carrier, attempt) => {
        const verified = await this.verify(carrier, attempt, reached, this.options.dialTimeout, attempt);
        const wire = wireRefusal(this.options, verified.core);
        if (wire || attempt.aborted) verified.session.destroy(undefined, CANCEL);
        if (wire) throw new HelloRefused(wire.why, "incompatible", verified.core);
        if (attempt.aborted) throw new OutOfTime("The other computer did not answer in time");
        return verified;
      };
      return bounded(this.options.dial(verify, signal), signal, (dialed) => dialed.session.destroy(undefined, CANCEL));
    }
    if (!this.options.carrier) throw new Error("Cadrega Connect: no road to the other computer");
    const carrier = await bounded(this.options.carrier(signal, () => this.checkPairing()), signal, (c) => c.destroy());
    return { ...(await this.verify(carrier, signal, reached, timeout)), road: this.options.road ?? "direct" };
  }

  /**
   * A carrier made a session: the channel that proves the key, HTTP/2 inside it, the hello. How far
   * it came is kept in `reached`, never moved back (the roads of a dial verify side by side).
   */
  private async verify(carrier: Duplex, signal: AbortSignal, reached: { stage: DialStage }, timeout: number, channelSignal?: AbortSignal): Promise<Verified> {
    const further = (stage: DialStage) => {
      if (STAGES.indexOf(stage) > STAGES.indexOf(reached.stage)) reached.stage = stage;
    };
    further("channel");
    let socket;
    try {
      signal.throwIfAborted();
      socket = await bounded(openChannel(carrier, this.options.identity, this.options.hostFingerprint, timeout, channelSignal), signal, (s) => s.destroy());
    } catch (error) {
      carrier.destroy();
      throw error;
    }
    if (signal.aborted) {
      socket.destroy();
      signal.throwIfAborted();
    }
    // The key is proven from here: whatever fails now failed inside an authenticated channel.
    further("hello");
    const session = h2Connect("http://cadrega-core", { createConnection: () => socket, settings: SETTINGS, maxSessionMemory: SESSION_MEMORY });
    session.on("error", () => {});
    // A host that lets this Mac in speaks HTTP/2 first (its SETTINGS); one that does not closes the
    // proven channel without a word (channel.ts `admit`: not in its trust list).
    let spoke = false;
    session.once("remoteSettings", () => (spoke = true));
    try {
      await bounded(
        new Promise<void>((resolve, reject) => {
          session.once("connect", () => resolve());
          session.once("close", () => reject(new Error("The connection to the other computer was lost")));
        }),
        signal,
      );
      session.setLocalWindowSize(SESSION_WINDOW);
      const hello = await bounded(askHello(session), signal);
      return { session, ...hello };
    } catch (error) {
      session.destroy(undefined, CANCEL);
      // Its key proven, then closed before it said anything (not past a deadline of ours): the other
      // Computer did not let this one in. The same words as before; its rule said for the road (link.ts).
      if (!spoke && !signal.aborted && !(error instanceof HostRefused) && !(error instanceof HelloRefused)) throw new HostRefused((error as Error).message, 0, "untrusted");
      throw error;
    }
  }
}

/** How far a dial may come, in order. */
const STAGES: readonly DialStage[] = ["carrier", "channel", "hello"];
