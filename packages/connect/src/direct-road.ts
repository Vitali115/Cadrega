import { watch, type FSWatcher } from "node:fs";
import type { ClientHttp2Session } from "node:http2";
import type { Socket } from "node:net";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { readConnectSettings } from "./app-files";
import type { Dialed, Verify } from "./client";
import { withPublicationLock } from "./computer-locks";
import { pairingSeen, type PairingSeen } from "./contacts";
import { candidatesOf, directAddress, directPort, MAX_ENDPOINTS, routeOf, systemNet, type DirectNet, type Endpoint } from "./direct-address";
import { confirmOf, DIRECT, makeKnock, readAnswer, readExactly } from "./direct-knock";
import type { Meter, RoadName } from "./meter";
import { CANCEL, CLIENT_MARK, DIRECT_PATH, HELLO_AUTHORITY, PROTOCOL_VERSION } from "./mux";
import { readPrivate, removePrivate, writePrivate } from "./private-file";
import { readPiece, TooMuch } from "./read";

/**
 * The window's side of the direct road (docs/connect.md, «La strada diretta»): what it learnt from its
 * Computer, inside an authenticated channel, of where that Computer listens on this house's network;
 * and the choice of a road when a session is composed (computer-file.ts `dialFor`).
 *
 * The choice: the private candidates (at most two, checked here by this Mac's own rule,
 * direct-address.ts `candidatesOf`), each dialed from the Wi-Fi or Ethernet the system's route to it
 * names now, or not at all (`routeOf`), at once; the bridge DIRECT_ROAD.bridgeAfterMs later, or at once
 * when there is no candidate or every one has failed; each candidate's whole attempt (TCP, the knock,
 * TLS, the hello) within DIRECT_ROAD.attemptMs. The first road VERIFIED wins (the Computer's key, its
 * hello: this Mac let in, the protocol, the wire), and every other attempt is cancelled, even one still
 * opening; one that comes back later is closed. The road is chosen when a session is composed, never
 * in the middle of one.
 */
export const DIRECT_ROAD = {
  candidates: 2,
  bridgeAfterMs: 500,
  attemptMs: 2_500,
  /** How long a catalogue is kept, at most, from when it came (the host may say less). */
  keepMs: 24 * 3_600_000,
  /** Clocks further apart than this: the knock would not come back, the direct road is not tried. */
  skewMs: 25_000,
  cacheMax: 4096,
} as const;

/** A catalogue as this Mac keeps it: from one authenticated answer of its Computer. */
export interface KnownCatalogue {
  generation: string;
  fetchedAt: number;
  expiresAt: number;
  /** The Computer's clock less this Mac's, when it answered. */
  skew: number;
  endpoints: Endpoint[];
  secret: Buffer;
}

const GENERATION = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A Computer's answer, read as this Mac takes it: anything not as it should be is no catalogue.
 * Tuples are kept only if they are of the direct road's rule (direct-address.ts); what is dialed is
 * checked again against this Mac's own addresses when it is dialed (`candidatesOf`).
 */
export function readCatalogue(value: unknown, receivedAt: number): KnownCatalogue | "none" | undefined {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== "object" || v.v !== 1 || typeof v.generation !== "string" || !GENERATION.test(v.generation)) return undefined;
  if (!Number.isSafeInteger(v.ttl) || (v.ttl as number) < 0 || !Number.isSafeInteger(v.now) || !Array.isArray(v.endpoints) || v.endpoints.length > MAX_ENDPOINTS) return undefined;
  const endpoints: Endpoint[] = [];
  for (const tuple of v.endpoints as Array<Partial<Endpoint> | null>) {
    const at = tuple && typeof tuple === "object" ? directAddress(tuple.address) : undefined;
    if (at && directPort(tuple!.port) && tuple!.kind === "lan") endpoints.push({ address: at.address, port: tuple!.port as number, kind: "lan" });
  }
  if (!endpoints.length) return "none";
  const secret = typeof v.secret === "string" ? Buffer.from(v.secret, "base64url") : Buffer.alloc(0);
  if (secret.length !== 32 || secret.toString("base64url") !== v.secret) return undefined;
  return { generation: v.generation, fetchedAt: receivedAt, expiresAt: receivedAt + Math.min(v.ttl as number, DIRECT_ROAD.keepMs), skew: (v.now as number) - receivedAt, endpoints, secret };
}

/** The catalogue asked on a verified session whose hello says `direct-v1`: what came, «none», or nothing readable. */
export function askCatalogue(session: ClientHttp2Session, count?: (bytes: number) => void, now = Date.now): Promise<KnownCatalogue | "none" | undefined> {
  return new Promise((resolve) => {
    let stream;
    try {
      stream = session.request({ ":method": "GET", ":path": DIRECT_PATH, ":authority": HELLO_AUTHORITY, [CLIENT_MARK]: String(PROTOCOL_VERSION) }, { endStream: true });
    } catch {
      return resolve(undefined);
    }
    let status = 0;
    stream.on("response", (headers) => (status = Number(headers[":status"])));
    stream.on("error", () => {});
    // Bounded as a hello is (read.ts, LIMITS.hello): past it, cut.
    readPiece(stream, "hello").then(
      (bytes) => {
        count?.(bytes.length);
        if (status !== 200) return resolve(undefined);
        try {
          resolve(readCatalogue(JSON.parse(bytes.toString("utf8")), now()));
        } catch {
          resolve(undefined);
        }
      },
      (error) => {
        if (error instanceof TooMuch) stream.close(CANCEL);
        resolve(undefined);
      },
    );
  });
}

/** Where a Computer's last catalogue is kept: `<data>/connect/direct/<pin>.json` (0600, folder 0700), one per pairing. */
export const directDir = (data: string) => join(data, "connect", "direct");
const cacheFile = (data: string, pin: string) => join(directDir(data), `${pin}.json`);

export async function readCachedCatalogue(data: string, pin: string, now = Date.now()): Promise<KnownCatalogue | undefined> {
  const bytes = await readPrivate(cacheFile(data, pin), DIRECT_ROAD.cacheMax).catch(() => undefined);
  if (!bytes) return undefined;
  try {
    const v = JSON.parse(bytes.toString("utf8"));
    if (v?.pin !== pin || !Number.isSafeInteger(v.fetchedAt) || !Number.isSafeInteger(v.expiresAt) || !Number.isSafeInteger(v.skew)) return undefined;
    // Not from the future, not past its time, never kept longer than DIRECT_ROAD.keepMs.
    if (v.fetchedAt > now + 60_000 || v.expiresAt <= now || v.expiresAt - v.fetchedAt > DIRECT_ROAD.keepMs) return undefined;
    const read = readCatalogue({ v: 1, generation: v.generation, ttl: v.expiresAt - v.fetchedAt, now: v.fetchedAt + v.skew, endpoints: v.endpoints, secret: v.secret }, v.fetchedAt);
    return read && read !== "none" ? read : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A catalogue kept, or the one kept removed (`catalogue` undefined), under the Computer's publication
 * lock, and only if its pairing on disk is still the one this process started from (`seen`): a
 * process that outlived a «Dimentica» writes nothing (contacts.ts `recordIfStillPaired`).
 */
export async function keepCatalogue(data: string, pin: string, seen: PairingSeen, catalogue: KnownCatalogue | undefined): Promise<boolean> {
  if (!seen) return false;
  return withPublicationLock(join(data, "connect", "computers"), pin, async () => {
    const now = await pairingSeen(data, pin);
    if (!now || now.dev !== seen.dev || now.ino !== seen.ino || now.birth !== seen.birth) return false;
    if (!catalogue) {
      await removePrivate(cacheFile(data, pin));
      return true;
    }
    const kept = { pin, generation: catalogue.generation, fetchedAt: catalogue.fetchedAt, expiresAt: catalogue.expiresAt, skew: Math.round(catalogue.skew), endpoints: catalogue.endpoints, secret: catalogue.secret.toString("base64url") };
    await writePrivate(directDir(data), `${pin}.json`, Buffer.from(JSON.stringify(kept)));
    return true;
  });
}

/** Why a candidate did not become a road, in a word (never its address: nothing of it is said). */
export class NotAnswered extends Error {}
/** A candidate whose route, as the system says it, is not by the house's network (direct-address.ts `routeOf`). */
export class OtherRoute extends NotAnswered {}

/** The road whose carrier opened and whose verification then failed, for an error a dial threw (none: no carrier opened). */
const failedRoads = new WeakMap<object, RoadName>();
export const failedRoad = (error: unknown) => (error && typeof error === "object" ? failedRoads.get(error) : undefined);
/** `verify`'s outcome, its failure marked with the road its carrier came by. */
export async function verifiedOn<T>(road: RoadName, verifying: Promise<T>): Promise<T> {
  try {
    return await verifying;
  } catch (error) {
    if (error && typeof error === "object") failedRoads.set(error, road);
    throw error;
  }
}

/**
 * One candidate dialed: TCP from exactly this Mac's address `from`, both ends checked once
 * connected (the local one is `from`, the remote one the candidate); then the knock, and the answer
 * read and checked in constant time BEFORE anything else: a wrong answer, or none within
 * DIRECT.readMs, closes the socket, and nothing of this Mac's (no certificate, no byte of TLS) was
 * sent. A right one is confirmed (a MAC over both numbers), and the socket returned is TLS's to take.
 */
export function knockAt(net: DirectNet, candidate: { address: string; port: number; family: 4 | 6; from: string }, secret: Buffer, signal: AbortSignal, now = Date.now): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(candidate, candidate.from);
    socket.on("error", () => {});
    let done = false;
    const fail = (why: string) => {
      if (done) return;
      done = true;
      signal.removeEventListener("abort", aborted);
      socket.destroy();
      reject(new NotAnswered(why));
    };
    const aborted = () => fail("cancelled");
    signal.addEventListener("abort", aborted, { once: true });
    if (signal.aborted) return aborted();
    socket.once("error", () => fail("no connection"));
    socket.once("connect", () => {
      if (done) return;
      const ends = net.ends(socket);
      if (ends.local !== candidate.from || ends.remote !== candidate.address || ends.remotePort !== candidate.port) return fail("another path");
      const knock = makeKnock(secret, now());
      socket.write(knock.bytes);
      void readExactly(socket, DIRECT.answer, DIRECT.readMs).then((answer) => {
        if (done) return;
        const hostNonce = answer && readAnswer(secret, knock, answer);
        if (!hostNonce) return fail("no answer");
        socket.write(confirmOf(secret, knock.window, knock.nonce, hostNonce));
        done = true;
        signal.removeEventListener("abort", aborted);
        resolve(socket);
      });
    });
  });
}

export interface DirectOptions {
  /** The app's data folder: the switch (Settings › Computer), the catalogue kept. None: memory only, switched on. */
  data?: string;
  net?: DirectNet;
  meter?: Meter;
  now?: () => number;
  /** Whether a won session is asked for the catalogue by the dial itself (by default); a probe asks it itself, before it closes. */
  learnAfter?: boolean;
  /** With no data folder (no switch to read): whether the direct road is on. Off unless said. */
  on?: boolean;
}

/**
 * The direct road of one Computer in this process: its catalogue (in memory, from disk at first use),
 * the switch, and the race. `relay` opens the bridge's carrier, when the pairing has one.
 */
export function directRoad(pin: string, relay: ((signal: AbortSignal) => Promise<Duplex>) | undefined, options: DirectOptions = {}) {
  const net = options.net ?? systemNet;
  const now = options.now ?? Date.now;
  let known: KnownCatalogue | undefined;
  let loaded = false;
  // The pairing on disk when this road was made (the process's start, a probe's): a catalogue is
  // kept only while that is still the pairing there (`keepCatalogue`).
  const seen: Promise<PairingSeen> = options.data ? pairingSeen(options.data, pin).catch(() => null) : Promise.resolve(null);

  /** The switch on this Mac (Settings › Computer): on only when the person switched it on. */
  async function enabled() {
    if (!options.data) return options.on === true;
    return (await readConnectSettings(options.data).catch(() => undefined))?.direct === true;
  }

  /** The switch turned off: what was learnt goes, from memory and from disk (the catalogue and its secret). */
  async function forget() {
    known = undefined;
    loaded = true;
    if (options.data) await keepCatalogue(options.data, pin, await seen, undefined).catch(() => false);
  }

  /**
   * The switch watched while this process lives (the window's client): the folder of the settings
   * watched, and read again every `every` ms in case a change went unseen. Turned off: `off` is
   * called (the client drops a session on the house's network) and what was learnt is forgotten.
   * Returns how to stop watching.
   */
  function watchSwitch(off: () => void, every = 2_000) {
    if (!options.data) return () => {};
    let was: boolean | undefined;
    let stopped = false;
    const check = async () => {
      const on = await enabled();
      if (stopped) return;
      if (!on) {
        // Off means off at EVERY look while it stays off: a session on the house's network that a
        // composition under way when it was switched off still made is dropped at the next look.
        off();
        if (was !== false) await forget();
      }
      was = on;
    };
    let watcher: FSWatcher | undefined;
    try {
      watcher = watch(join(options.data, "connect"), () => void check());
      watcher.on("error", () => {});
      watcher.unref();
    } catch {
      // No folder yet: the interval below reads it.
    }
    const timer = setInterval(() => void check(), every);
    timer.unref();
    void check();
    return () => {
      stopped = true;
      watcher?.close();
      clearInterval(timer);
    };
  }

  async function catalogue() {
    if (!loaded && options.data) {
      loaded = true;
      known ??= await readCachedCatalogue(options.data, pin, now());
    }
    if (known && known.expiresAt <= now()) known = undefined;
    return known;
  }

  /** After a verified session: the catalogue asked again (`direct-v1`), or forgotten (a host that has none). */
  async function learn(verified: Dialed) {
    if (!(await enabled())) return;
    const count = options.meter?.stream("control", verified.road);
    const said = verified.capabilities.includes("direct-v1") ? await askCatalogue(verified.session, count?.in, now) : "none";
    // The switch read again after the wait: turned off meanwhile, nothing is kept.
    if (said === undefined || !(await enabled())) return;
    known = said === "none" ? undefined : said;
    if (options.data) await keepCatalogue(options.data, pin, await seen, known).catch(() => false);
  }

  async function dial(verify: Verify, signal: AbortSignal): Promise<Dialed> {
    /** Why the private road was not the one: each candidate's own reason, the commonest said. */
    let lanStarted = 0;
    let lanFailed = 0;
    let otherRoute = 0;
    let switchedOff = false;
    let won: Dialed["road"] | undefined;
    const said = () => {
      if (lanStarted)
        options.meter?.note(won === "lan" ? "used" : switchedOff ? "off" : won && lanFailed < lanStarted ? "lost-race" : otherRoute === lanStarted ? "other-route" : "not-answered");
    };
    const winner = await new Promise<Dialed>((resolve, reject) => {
      let settled = false;
      let pending = 0;
      let prepared = false;
      let bridgeStarted = false;
      let bridgeError: unknown;
      let lastError: unknown;
      const attempts = new Set<AbortController>();
      const end = () => {
        clearTimeout(bridgeTimer);
        for (const attempt of attempts) attempt.abort();
      };
      const finishIfNothingLeft = () => {
        if (settled || !prepared || pending > 0 || (relay && !bridgeStarted)) return;
        settled = true;
        end();
        reject(bridgeError ?? lastError ?? new Error("The other computer cannot be reached: no road"));
      };
      const start = (road: "lan" | "relay", work: (signal: AbortSignal) => Promise<Dialed>) => {
        const attempt = new AbortController();
        attempts.add(attempt);
        pending++;
        const bounded = AbortSignal.any([signal, attempt.signal, ...(road === "lan" ? [AbortSignal.timeout(DIRECT_ROAD.attemptMs)] : [])]);
        work(bounded).then(
          (dialed) => {
            pending--;
            // A road verified after another won, or after the dial ended: closed, never used.
            if (settled || bounded.aborted) return void dialed.session.destroy(undefined, CANCEL);
            settled = true;
            end();
            resolve(dialed);
          },
          (error) => {
            pending--;
            if (road === "relay") bridgeError = error;
            else lanFailed++;
            lastError = error;
            if (settled) return;
            // A candidate whose route is not the house's: the next one is tried (the routes are read one by one, never all first).
            if (road === "lan" && error instanceof OtherRoute) startNextLan();
            // Every candidate failed before the bridge's turn: the bridge at once.
            if (road === "lan" && prepared && lanFailed === lanStarted) startBridge();
            finishIfNothingLeft();
          },
        );
      };
      /** The private candidates not started yet: at most DIRECT_ROAD.candidates at once, the next one when one has another route. */
      let queue: Array<() => void> = [];
      const startNextLan = () => {
        const next = queue.shift();
        if (next && !settled) next();
      };
      const startBridge = () => {
        if (bridgeStarted || settled || !relay) return;
        bridgeStarted = true;
        start("relay", async (s) => ({ ...(await verifiedOn("relay", verify(await relay(s), s))), road: "relay" }));
      };
      // The bridge's clock starts with the dial: it never waits for the private road longer than
      // DIRECT_ROAD.bridgeAfterMs, whatever reading the switch, the catalogue or the routes takes.
      const bridgeTimer = setTimeout(startBridge, DIRECT_ROAD.bridgeAfterMs);
      void (async () => {
        const on = await enabled();
        const found = on ? await catalogue() : undefined;
        const tooFar = found && Math.abs(found.skew) >= DIRECT_ROAD.skewMs;
        const candidates = found && !tooFar ? candidatesOf(found.endpoints, { interfaces: net.interfaces(), gateways: await net.gateways().catch(() => []) }, MAX_ENDPOINTS) : [];
        if (!candidates.length) options.meter?.note(!on ? "off" : !found ? "no-catalogue" : tooFar ? "clock" : "no-candidate");
        return { candidates, secret: found?.secret };
      })().then(
        ({ candidates, secret }) => {
          prepared = true;
          // The bridge won before the private road was ready to start.
          if (settled) return void (candidates.length && options.meter?.note("lost-race"));
          queue = candidates.map((candidate) => () => {
            lanStarted++;
            start("lan", async (s) => {
              // The route first: it names the interface the candidate is dialed from (direct-address.ts `routeOf`).
              const routed = await routeOf(net, candidate);
              if (!routed) {
                otherRoute++;
                throw new OtherRoute("another route");
              }
              const socket = await knockAt(net, { ...candidate, from: routed.from }, secret!, s, now);
              const verified = await verifiedOn("lan", verify(socket, s));
              // The switch read again after every wait, before a session on the house's network is adopted.
              if (!(await enabled())) {
                switchedOff = true;
                verified.session.destroy(undefined, CANCEL);
                throw new NotAnswered("switched off");
              }
              return { ...verified, road: "lan" as const };
            });
          });
          for (let i = 0; i < DIRECT_ROAD.candidates; i++) startNextLan();
          if (!candidates.length) startBridge();
          finishIfNothingLeft();
        },
        (error) => {
          prepared = true;
          lastError = error;
          startBridge();
          finishIfNothingLeft();
        },
      );
    }).then(
      (dialed) => ((won = dialed.road), said(), dialed),
      (error) => {
        said();
        throw error;
      },
    );
    // What it says of the direct road now, kept for the next composition; never delaying this one.
    if (options.learnAfter !== false) void learn(winner).catch(() => {});
    return winner;
  }

  return { dial, learn, catalogue, enabled, watchSwitch, forget };
}
