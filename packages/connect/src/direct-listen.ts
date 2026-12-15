import { randomBytes } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { directAddress, directPort, ownDirectAddresses, type DirectAddress, type DirectNet, type Endpoint } from "./direct-address";
import { answerTo, DIRECT, KnockGate, readExactly, rightConfirm } from "./direct-knock";
import { resetSocket } from "./mux";
import { readPrivate, writePrivate } from "./private-file";

/**
 * The host's listeners of the direct road (docs/connect.md, «La strada diretta»): one socket per
 * private address of this Mac's Wi-Fi and Ethernet (direct-address.ts, the one rule), each bound to
 * that exact address, never the wildcard, never loopback, never a public one; on a high port the
 * system gave once and this host remembers (`connect-direct.json` beside its identity). They exist
 * only while `wanted()` says so (the host: started with the direct road, and at least one computer
 * let in by its trust list), checked again after every wait: a bind that comes back once they are
 * no longer wanted is closed at once, never kept.
 *
 * In front of TLS, the knock in three steps (direct-knock.ts). What a neighbour can take before it
 * is bounded apart from the loopback port and the bridge (whose own limits are host.ts MAX_HANDSHAKES
 * and MAX_CARRIERS, untouched): at most PREFACE.total sockets waiting for their knock, PREFACE.perSource
 * from one address, and that is true: one address never holds more than PREFACE.perSource sockets
 * waiting to be read, and every socket accepted is read. At its own full share, one of ITS sockets
 * goes, never the newcomer: first one whose knock already failed, then one that has sent nothing yet,
 * then one with an incomplete knock (fewer than DIRECT.knock bytes), the oldest within each. A whole
 * knock is never among them: it is compared at once, and leaves the waiting ones failed or proven.
 * At a full whole share the one that goes is, in order: one whose knock failed, one that has sent
 * nothing (of a cooling source first), one of a cooling source, the oldest; never the newcomer.
 * Whoever holds silent sockets, or sockets with a knock begun and never finished, loses them to the
 * next real knock, which comes whole at once. A socket
 * whose knock proved the secret leaves the waiting ones at that moment, before anything else is
 * awaited, for a bounded set of its own (PREFACE.proven) that no newcomer can push it out of. A
 * source whose knocks fail PREFACE.failures times in PREFACE.failureMs only goes first for
 * PREFACE.coolMs: a knock that proves the secret is answered from any source. Every failure before
 * the answer closes at the same time from the acceptance (DIRECT.readMs), with no byte sent; nothing
 * is written to disk for an attempt, nothing is said of one in the log.
 */
export const PREFACE = {
  total: 32,
  perSource: 4,
  /**
   * Sockets whose knock proved the secret (or repeated one never read), from that moment to their
   * admission: out of the waiting ones, where no newcomer can push them out. At most this many: past
   * it, a new one waits for its closing time with no answer.
   */
  proven: 8,
  failures: 8,
  failureMs: 60_000,
  coolMs: 60_000,
  /** Sources remembered for their failures, at most: past it, the oldest go. */
  sources: 1024,
} as const;

/** How long a catalogue is good for, as the host says it (the caller keeps it 24 h at most anyway). */
export const CATALOGUE_TTL_MS = 24 * 3_600_000;

export interface Catalogue {
  v: 1;
  /** Which set of listeners: a new one at every change of address or port. */
  generation: string;
  ttl: number;
  endpoints: Endpoint[];
  /** The host's clock, so that a caller can tell when the two are too far apart for the knock. */
  now: number;
}

export interface DirectListenOptions {
  identityDir: string;
  net: DirectNet;
  gate: KnockGate;
  /** Whether listeners should exist now: read at every step. */
  wanted: () => boolean;
  /** The computers let in, with their pairing's secret (host.ts keeps it current). */
  secrets: () => ReadonlyArray<{ fingerprint: string; secret: Buffer }>;
  /** A knock that came back: still let in? Read from the trust list itself, after the knock and before the answer. */
  stillTrusted: (fingerprint: string) => Promise<boolean>;
  /** The socket, answered, handed to the host's admission with the computer its knock named. */
  admit: (socket: Socket, fingerprint: string) => void;
  /** What is counted, never said per attempt. */
  counted?: (what: "refused" | "answered" | "confirmed" | "evicted") => void;
  log?: (line: string) => void;
}

const PORT_FILE = "connect-direct.json";

export function directListeners(options: DirectListenOptions) {
  const log = options.log ?? (() => {});
  /** Listeners by address, with the port each got. */
  const open = new Map<string, { server: Server; port: number; at: DirectAddress }>();
  let generation = randomBytes(9).toString("base64url");
  let closed = false;
  let step: Promise<void> = Promise.resolve();
  /**
   * Sockets before the host's answer, oldest first: each with its source, whether its knock already
   * failed (it only waits for its closing time then), and its closing time. And by source.
   */
  const waiting = new Map<Socket, { source: string; failed: boolean; timer: ReturnType<typeof setTimeout> }>();
  const bySource = new Map<string, number>();
  /** Sockets whose knock proved the secret, until their admission or their closing time. */
  const proven = new Set<Socket>();
  const failures = new Map<string, { count: number; since: number; coolUntil?: number }>();

  async function rememberedPort() {
    try {
      const bytes = await readPrivate(join(options.identityDir, PORT_FILE), 256);
      const port = bytes && JSON.parse(bytes.toString("utf8"))?.port;
      return directPort(port) ? port : 0;
    } catch {
      return 0;
    }
  }

  function failed(source: string, now = Date.now()) {
    let entry = failures.get(source);
    if (!entry || now - entry.since > PREFACE.failureMs) entry = { count: 0, since: now };
    entry.count++;
    if (entry.count >= PREFACE.failures) entry.coolUntil = now + PREFACE.coolMs;
    failures.delete(source);
    failures.set(source, entry);
    while (failures.size > PREFACE.sources) failures.delete(failures.keys().next().value!);
    options.counted?.("refused");
  }

  const cooling = (source: string) => (failures.get(source)?.coolUntil ?? 0) > Date.now();

  /** A socket out of the waiting ones (its count by source with it); whether it was one of them. */
  function release(socket: Socket) {
    const entry = waiting.get(socket);
    if (!entry) return false;
    waiting.delete(socket);
    clearTimeout(entry.timer);
    const left = (bySource.get(entry.source) ?? 1) - 1;
    if (left > 0) bySource.set(entry.source, left);
    else bySource.delete(entry.source);
    return true;
  }

  /**
   * A socket of `source` out of its full share: one whose knock failed, else one that has sent nothing,
   * else one with an incomplete knock, the oldest within each. Every waiting socket is one of these (a
   * whole knock leaves the waiting ones as soon as it is read), so one always goes.
   */
  function evictWithin(source: string) {
    let chosen: Socket | undefined;
    let rank = 3;
    for (const [socket, entry] of waiting) {
      if (entry.source !== source) continue;
      const mine = entry.failed ? 0 : socket.bytesRead === 0 ? 1 : 2;
      if (mine < rank) {
        rank = mine;
        chosen = socket;
        if (rank === 0) break;
      }
    }
    if (!chosen) return;
    release(chosen);
    options.counted?.("evicted");
    resetSocket(chosen);
  }

  /**
   * Room for one more in the whole share: one whose knock already failed, one that has sent nothing
   * (of a cooling source first), one of a cooling source, the oldest. Oldest first within each rank.
   * Never the newcomer.
   */
  function evictAny() {
    let chosen: Socket | undefined;
    let rank = 5;
    for (const [socket, entry] of waiting) {
      const silent = socket.bytesRead === 0;
      const cool = cooling(entry.source);
      const mine = entry.failed ? 0 : silent ? (cool ? 1 : 2) : cool ? 3 : 4;
      if (mine < rank) {
        rank = mine;
        chosen = socket;
        if (rank === 0) break;
      }
    }
    if (!chosen) return;
    release(chosen);
    options.counted?.("evicted");
    resetSocket(chosen);
  }

  /** One socket on a listener of the direct road: its knock, the answer, the confirmation; or its end with no byte sent. */
  function arrived(socket: Socket, listener: string) {
    socket.on("error", () => {});
    const source = options.net.ends(socket).remote ?? "";
    // The listener closing, or no longer wanted: nothing is read any more.
    if (closed || !options.wanted() || !open.has(listener) || !source) return resetSocket(socket);
    // Its own address's share first, then the whole share: an older socket goes, and the newcomer is read.
    if ((bySource.get(source) ?? 0) >= PREFACE.perSource) evictWithin(source);
    while (waiting.size >= PREFACE.total) evictAny();
    // Whatever happens before the answer, it closes at this one time from now: a failure says nothing by when.
    const timer = setTimeout(() => {
      if (release(socket)) resetSocket(socket);
    }, DIRECT.readMs);
    waiting.set(socket, { source, failed: false, timer });
    bySource.set(source, (bySource.get(source) ?? 0) + 1);
    const acceptedAt = Date.now();
    socket.once("close", () => {
      release(socket);
      proven.delete(socket);
    });
    /** A failure before the answer: counted against its source (unless it is no fault of its own), then the socket waits for its closing time. */
    const fail = (counted = true) => {
      const entry = waiting.get(socket);
      if (!entry || entry.failed) return;
      entry.failed = true;
      if (counted) failed(source);
    };
    /** A proven socket that will not be admitted: reset at the closing time counted from `from`. */
    const closeAt = (from: number) =>
      setTimeout(() => {
        proven.delete(socket);
        resetSocket(socket);
      }, Math.max(0, from + DIRECT.readMs - Date.now()));
    const still = () => !closed && options.wanted() && open.has(listener) && !socket.destroyed;
    void (async () => {
      const knock = await readExactly(socket, DIRECT.knock, DIRECT.readMs);
      if (!waiting.has(socket)) return;
      if (!knock || !still()) return fail();
      const matched = options.gate.match(knock, options.secrets());
      if (!matched) return fail();
      // Proved the secret: out of the waiting ones NOW, before any wait, where no newcomer pushes it out.
      if (proven.size >= PREFACE.proven) return fail(false);
      release(socket);
      proven.add(socket);
      // Its computer read again from the trust list itself: one removed meanwhile is nobody.
      const trusted = await options.stillTrusted(matched.who.fingerprint).catch(() => false);
      if (!proven.has(socket)) return;
      if (!trusted || !still()) return void closeAt(acceptedAt);
      const { bytes, hostNonce } = answerTo(matched.who.secret, matched.window, matched.nonce);
      const answeredAt = Date.now();
      socket.write(bytes);
      options.counted?.("answered");
      // The confirmation; TLS's first flight may follow it and stays in the stream for TLS.
      const confirm = await readExactly(socket, DIRECT.confirm, DIRECT.readMs, "more");
      const right = !!confirm && rightConfirm(matched.who.secret, matched.window, matched.nonce, hostNonce, confirm);
      // Whatever failed after the answer closes at the same time from the answer.
      if (!right || !still() || !proven.has(socket)) return void closeAt(answeredAt);
      proven.delete(socket);
      options.counted?.("confirmed");
      options.admit(socket, matched.who.fingerprint);
    })();
  }

  /** The listeners made to match what is wanted now: one step at a time, the rule read after every wait. */
  function reconcile(): Promise<void> {
    const next = step.then(async () => {
      const want = !closed && options.wanted();
      const desired = want ? ownDirectAddresses(options.net.interfaces()) : [];
      const keys = new Set(desired.map((d) => d.address));
      let changed = false;
      for (const [address, entry] of open)
        if (!keys.has(address)) {
          open.delete(address);
          entry.server.close();
          changed = true;
        }
      if (!want) {
        // Off means off: the sockets still before TLS go too (an admitted session is the host's to cut).
        for (const socket of [...waiting.keys()]) {
          release(socket);
          resetSocket(socket);
        }
        for (const socket of proven) resetSocket(socket);
        proven.clear();
        if (changed) generation = randomBytes(9).toString("base64url");
        return;
      }
      let port = await rememberedPort();
      for (const at of desired) {
        if (open.has(at.address)) continue;
        if (closed || !options.wanted()) break;
        const server = createServer({ pauseOnConnect: true }, (socket) => arrived(socket, at.address));
        server.on("error", () => {});
        let bound: { address: string; port: number } | undefined;
        for (const tried of port ? [port, 0] : [0]) {
          try {
            bound = await options.net.listen(server, at, tried);
            break;
          } catch {
            // Taken on this address: another high port the system gives.
          }
        }
        // Checked again on what was bound, not only on what was asked; and the rule after the wait.
        if (!bound || bound.address !== at.address || !directAddress(bound.address) || !directPort(bound.port) || closed || !options.wanted()) {
          server.close();
          if (bound && (bound.address !== at.address || !directAddress(bound.address))) log(`connect: the direct road bound ${bound.address}, not ${at.address}: closed`);
          continue;
        }
        open.set(at.address, { server, port: bound.port, at });
        changed = true;
        if (bound.port !== port) {
          port = bound.port;
          await writePrivate(options.identityDir, PORT_FILE, Buffer.from(JSON.stringify({ port }))).catch(() => {});
        }
      }
      // A step that found the door shut on the way closes whatever it opened.
      if (closed || !options.wanted()) {
        for (const entry of open.values()) entry.server.close();
        open.clear();
        changed = true;
      }
      if (changed) generation = randomBytes(9).toString("base64url");
    });
    step = next.catch(() => {});
    return next;
  }

  return {
    reconcile,
    /** The catalogue as it stands: the tuples listened on now. */
    catalogue(): Catalogue {
      const endpoints = [...open.values()].map((entry) => ({ address: entry.at.address, port: entry.port, kind: "lan" as const }));
      return { v: 1, generation, ttl: CATALOGUE_TTL_MS, endpoints, now: Date.now() };
    },
    /** Whether a socket is one of this road's, waiting for its knock (for the tests). */
    get waiting() {
      return waiting.size;
    },
    get listening() {
      return [...open.values()].map((entry) => ({ address: entry.at.address, port: entry.port }));
    },
    async close() {
      closed = true;
      for (const entry of open.values()) entry.server.close();
      open.clear();
      for (const socket of [...waiting.keys()]) {
        release(socket);
        resetSocket(socket);
      }
      for (const socket of proven) resetSocket(socket);
      proven.clear();
      await step;
    },
  };
}
