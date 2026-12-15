import { randomUUID } from "node:crypto";
import type { ZodType } from "zod";
import { errorCode } from "../../connect/src/said";
import {
  PEER_ANSWER_MAX_BYTES,
  PEER_CALL_MAX_BYTES,
  PEER_CALLS_AT_ONCE,
  PEER_HANDLER_MS,
  PEER_PUSH_MAX_BYTES,
  PEER_PUSH_QUEUE,
  PEER_REFUSAL_DETAIL_MAX_BYTES,
  PEER_REFUSAL_REASON,
  PEER_VERB,
  notPairedThereWords,
  PeerRefused,
  peerCallSchema,
  type PeerAnswer,
  type PeerPush,
  type PeerReach,
  type PeerRefusal,
} from "@cadrega/contracts";
import { t } from "@cadrega/i18n";

/**
 * Delivery 4, THE SEAM of the road between two cores (contracts/src/peer.ts), the one interface the
 * road's users build against, the same over the real link and over the in-memory wiring of tests:
 *
 * - ASKING (`PeerAsking`): `call(pin, verb, body)` answers a body or a refusal (never throws for a
 *   refusal), `onPush` the pushes of a Computer, `reach` / `onReach` whether it can be asked now and
 *   since when, `keep` which Computers to keep a session to (a delegation not yet delivered).
 * - OWNING (`PeerTable`): `register(verb, {schema, handle, gate?})` and `push(pin, topic, body)` to
 *   that peer's stream only. The table is the only thing the fenced route does.
 */

/** Who asks, as THIS Computer's own pairing names it: never from the body. */
export interface PeerAsker {
  pin: string;
  name: string;
}

export interface PeerAsking {
  call(pin: string, verb: string, body: unknown, options?: { signal?: AbortSignal }): Promise<PeerAnswer>;
  onPush(listener: (pin: string, push: PeerPush) => void): () => void;
  reach(pin: string): PeerReach;
  onReach(listener: (pin: string, reach: PeerReach) => void): () => void;
  /** The Computers to keep a session to now (the whole set each time: a delegation not yet delivered to each). */
  keep(pins: Iterable<string>): void;
}

export interface PeerVerb<B> {
  /** The verb's exact fields: a strict schema (unknown fields refused before any effect). */
  schema: ZodType<B>;
  handle(body: B, asker: PeerAsker, signal: AbortSignal): Promise<unknown>;
  /** `jobs`: refused `jobs-off` while this Computer's «Lavori da altri Computer» is off. */
  gate?: "jobs";
  /**
   * The verb's answer as its contract reads it: checked before it leaves. One that does not read is
   * never sent: said in this Computer's log (its paths and codes, no values) and refused, reason
   * `answer-invalid`. This Computer never sends what its own contract refuses.
   */
  answer?: ZodType;
}

export interface PeerTableOptions {
  /** This core's log: what a verb could not answer, and why (no values of the answer). */
  log?: (line: string) => void;
  /** This Computer's «Lavori da altri Computer» (connect/settings.json `jobsFromOthers`), read at each gated call. */
  jobsAccepted(): Promise<boolean>;
  handlerMs?: number;
  callsAtOnce?: number;
  /** Where a jobs-off or busy refusal says the switch is (this Computer's name). */
  name?(): Promise<string>;
}

function peerWords() {
  return {
    "unknown-verb": t("core.peer.unknownVerb"),
    fields: t("core.peer.fields"),
    "jobs-off": t("core.peer.jobsOff"),
    busy: t("core.peer.busy"),
    "too-large": t("core.peer.tooLarge"),
    timeout: t("core.peer.timeout"),
  };
}

const refusal = (code: PeerRefusal["code"], text: string, extra: Partial<PeerRefusal> = {}): PeerAnswer => ({ ok: false, refusal: { code, words: text.slice(0, 1000), ...extra } });

/**
 * THE FENCED TABLE at the owning core: a verb is registered with a strict schema and a handler; a
 * call is parsed whole (its envelope and size), an unknown verb or wrong fields refused before any
 * effect; at most `callsAtOnce` from one peer at once; a handler bounded in time; an answer bounded
 * in bytes (`too-large`, never cut). Pushes go to one peer's queue only, bounded.
 */
export class PeerTable {
  private readonly verbs = new Map<string, PeerVerb<any>>();
  private readonly inFlight = new Map<string, number>();
  private readonly streams = new Map<string, { seq: number; queue: PeerPush[]; dropped: number; listeners: Set<(push: PeerPush) => void> }>();

  constructor(private readonly options: PeerTableOptions) {}
  /** This Computer's «Lavori da altri Computer», as the gate reads it (delivery 4: `jobs.offer` says it to the page). */
  jobsAccepted(): Promise<boolean> {
    return this.options.jobsAccepted().catch(() => false);
  }

  register<B>(verb: string, entry: PeerVerb<B>) {
    if (!PEER_VERB.test(verb)) throw new Error(`Not a peer verb: ${verb}`);
    if (this.verbs.has(verb)) throw new Error(`${verb} is registered already`);
    this.verbs.set(verb, entry);
  }
  /** The verbs served now (`peer.catalog` says them). */
  served(): string[] {
    return [...this.verbs.keys()].sort();
  }

  /** One call of `asker`, as the fenced route hands it over (its raw JSON body), answered as data. */
  async call(raw: unknown, asker: PeerAsker, size?: number): Promise<PeerAnswer> {
    if (size !== undefined && size > PEER_CALL_MAX_BYTES) return refusal("too-large", t("core.peer.requestTooLarge"));
    const envelope = peerCallSchema.safeParse(raw);
    if (!envelope.success) return refusal("fields", peerWords().fields);
    const verb = this.verbs.get(envelope.data.verb);
    if (!verb) return refusal("unknown-verb", peerWords()["unknown-verb"]);
    const body = verb.schema.safeParse(envelope.data.body);
    if (!body.success) return refusal("fields", peerWords().fields);
    if (verb.gate === "jobs" && !(await this.options.jobsAccepted().catch(() => false))) {
      const name = await this.options.name?.().catch(() => undefined);
      const off = peerWords()["jobs-off"];
      return refusal("jobs-off", name ? `${name} ${off.charAt(0).toLowerCase()}${off.slice(1)}` : off);
    }
    const bound = this.options.callsAtOnce ?? PEER_CALLS_AT_ONCE;
    const now = this.inFlight.get(asker.pin) ?? 0;
    if (now >= bound) return refusal("busy", peerWords().busy, { bound });
    this.inFlight.set(asker.pin, now + 1);
    const abort = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    try {
      const value = await Promise.race([
        verb.handle(body.data, asker, abort.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new PeerRefused("timeout", peerWords().timeout)), this.options.handlerMs ?? PEER_HANDLER_MS);
        }),
      ]);
      if (verb.answer) {
        const read = verb.answer.safeParse(value ?? null);
        if (!read.success) {
          const where = read.error.issues.slice(0, 8).map((issue) => `${issue.path.join(".") || "(the answer)"}: ${issue.code}`).join("; ");
          this.options.log?.(`peer table: ${envelope.data.verb}'s answer does not read as its contract (${where}): refused, not sent`);
          return refusal("refused", t("core.peer.offerUnreadable"), { reason: "answer-invalid" });
        }
      }
      const answer: PeerAnswer = { ok: true, body: value ?? null };
      if (Buffer.byteLength(JSON.stringify(answer)) > PEER_ANSWER_MAX_BYTES) return refusal("too-large", peerWords()["too-large"]);
      return answer;
    } catch (error) {
      if (error instanceof PeerRefused) {
        const extra: Partial<PeerRefusal> = error.extra.bound !== undefined ? { bound: error.extra.bound } : {};
        // A verb's own reason and detail, carried as they are: only their shape and size are the road's.
        if (error.code === "refused") {
          if (error.extra.reason !== undefined && PEER_REFUSAL_REASON.test(error.extra.reason)) extra.reason = error.extra.reason;
          // A detail over its bound is not sent (never cut): the refusal goes without it.
          const detail = error.extra.detail;
          if (detail && typeof detail === "object" && !Array.isArray(detail) && Buffer.byteLength(JSON.stringify(detail)) <= PEER_REFUSAL_DETAIL_MAX_BYTES) extra.detail = detail;
        }
        return refusal(error.code, error.message, extra);
      }
      // A handler that failed on its own: said in this Computer's log, never silent.
      this.options.log?.(`peer table: ${envelope.data.verb} failed (${errorCode(error)})`);
      return refusal("refused", "Quel Computer non ha potuto farlo.");
    } finally {
      clearTimeout(timer);
      abort.abort();
      const left = (this.inFlight.get(asker.pin) ?? 1) - 1;
      if (left > 0) this.inFlight.set(asker.pin, left);
      else this.inFlight.delete(asker.pin);
    }
  }

  /** A push to ONE peer's stream (its users decide what belongs to that peer). */
  push(pin: string, topic: string, body: unknown) {
    if (!PEER_VERB.test(topic)) throw new Error(`Not a peer topic: ${topic}`);
    if (Buffer.byteLength(JSON.stringify(body ?? null)) > PEER_PUSH_MAX_BYTES) throw new Error(`A push over ${PEER_PUSH_MAX_BYTES} bytes: push less, the peer reads the state`);
    const stream = this.stream(pin);
    const push: PeerPush = { topic, seq: ++stream.seq, body: body ?? null };
    if (stream.listeners.size) for (const listener of stream.listeners) listener(push);
    else {
      stream.queue.push(push);
      if (stream.queue.length > PEER_PUSH_QUEUE) {
        stream.queue.shift();
        stream.dropped++;
      }
    }
  }
  /** A push to every peer reading its stream now (a change of what this Computer says of itself); the others read it when they ask. */
  pushStreaming(topic: string, body: unknown) {
    for (const [pin, stream] of this.streams) if (stream.listeners.size) this.push(pin, topic, body);
  }
  /** The fenced route's stream for one peer: what waited is given first, then each push as it comes. */
  subscribe(pin: string, listener: (push: PeerPush) => void): () => void {
    const stream = this.stream(pin);
    // The first push read after a full queue says how many were lost before it: the asker reads the state again.
    const waiting = stream.queue.splice(0);
    if (stream.dropped && waiting.length) waiting[0] = { ...waiting[0]!, dropped: stream.dropped };
    stream.dropped = 0;
    for (const push of waiting) listener(push);
    stream.listeners.add(listener);
    return () => void stream.listeners.delete(listener);
  }
  private stream(pin: string) {
    let stream = this.streams.get(pin);
    if (!stream) this.streams.set(pin, (stream = { seq: 0, queue: [], dropped: 0, listeners: new Set() }));
    return stream;
  }
}

// ── The in-memory wiring of two (or more) cores, behind the same interface ─────────────────────

export interface InMemoryComputer {
  pin: string;
  /** This Computer's table (its owning side). */
  table: PeerTable;
  /**
   * The names THIS Computer gave the others at pairing, by pin (a Computer not here is not paired
   * with it). A ONE-WAY pairing is staged by naming the other here and not naming this one there:
   * calls to it are `not-paired-there` in `notPairedThereWords(<the name given here>)`, its reach
   * `unreachable`, as the real link says it when the other's host does not let this Mac in.
   */
  names: Record<string, string>;
}

/**
 * Two cores wired in memory (tests of the road's users): `asking(pin)` is that Computer's
 * `PeerAsking`. A call reaches the other's table with who asks as THE OTHER's pairing names it; each
 * direction needs its own pairing (not paired: `unreachable`; paired here and not there, the one-way
 * pairing of `InMemoryComputer.names`: `not-paired-there`, as the real link). Controls for the risks: `drop(from,
 * to)` (no session: calls refused `unreachable` since then), `restore(from, to)`, `lose(from, to)`
 * (the next call RUNS at the other end and its answer is lost: `unknown`, never sent again), `old(to)`
 * (the other has no route: `old`).
 */
export function wireInMemory(computers: InMemoryComputer[]) {
  const byPin = new Map(computers.map((c) => [c.pin, c]));
  const down = new Map<string, number>();
  const losing = new Set<string>();
  const olds = new Set<string>();
  const sides = new Map<string, InMemoryAsking>();
  const key = (from: string, to: string) => `${from}>${to}`;
  class InMemoryAsking implements PeerAsking {
    private readonly pushListeners = new Set<(pin: string, push: PeerPush) => void>();
    private readonly reachListeners = new Set<(pin: string, reach: PeerReach) => void>();
    private readonly reaches = new Map<string, PeerReach>();
    private readonly unsubscribe = new Map<string, () => void>();
    kept = new Set<string>();
    constructor(readonly pin: string) {}
    async call(to: string, verb: string, body: unknown): Promise<PeerAnswer> {
      const other = byPin.get(to);
      const asker = other?.names[this.pin];
      const since = down.get(key(this.pin, to));
      // A one-way pairing (named here, not there): the other's host does not let this Mac in, as the link says it.
      const mine = byPin.get(this.pin)?.names[to];
      if (other && asker === undefined && mine !== undefined && since === undefined) {
        const now = Date.now();
        this.set(to, { state: "unreachable", since: this.reaches.get(to)?.state === "unreachable" ? this.reaches.get(to)!.since : now, heard: this.reaches.get(to)?.heard ?? null });
        return { ok: false, refusal: { code: "not-paired-there", words: notPairedThereWords(mine) } };
      }
      if (!other || asker === undefined || since !== undefined) {
        this.set(to, { state: "unreachable", since: since ?? Date.now(), heard: this.reaches.get(to)?.heard ?? null });
        return { ok: false, refusal: { code: "unreachable", words: t("core.peer.unreachable"), since: since ?? Date.now() } };
      }
      if (olds.has(to)) {
        // As the link: the older Computer's host answered (404), so it is reachable, and the call is `old`.
        const now = Date.now();
        this.set(to, { state: "reachable", since: this.reaches.get(to)?.state === "reachable" ? this.reaches.get(to)!.since : now, heard: now });
        return { ok: false, refusal: { code: "old", words: "Quel Computer non ha ancora questa funzione: aggiornalo." } };
      }
      this.listen(to);
      const answer = await other.table.call({ verb, callId: randomUUID(), body }, { pin: this.pin, name: asker });
      const now = Date.now();
      if (losing.delete(key(this.pin, to))) return { ok: false, refusal: { code: "unknown", words: t("core.peer.replyLost") } };
      this.set(to, { state: "reachable", since: this.reaches.get(to)?.state === "reachable" ? this.reaches.get(to)!.since : now, heard: now });
      return answer;
    }
    onPush(listener: (pin: string, push: PeerPush) => void) {
      this.pushListeners.add(listener);
      return () => void this.pushListeners.delete(listener);
    }
    reach(pin: string): PeerReach {
      return this.reaches.get(pin) ?? { state: "unknown", since: 0, heard: null };
    }
    onReach(listener: (pin: string, reach: PeerReach) => void) {
      this.reachListeners.add(listener);
      return () => void this.reachListeners.delete(listener);
    }
    keep(pins: Iterable<string>) {
      this.kept = new Set(pins);
      for (const pin of this.kept) if (!down.has(key(this.pin, pin)) && byPin.get(pin)?.names[this.pin] !== undefined) this.listen(pin);
    }
    /** As the link's session: the other's stream of pushes for this peer, read while the session is up. */
    listen(to: string) {
      if (this.unsubscribe.has(to)) return;
      const other = byPin.get(to);
      if (!other) return;
      this.unsubscribe.set(
        to,
        other.table.subscribe(this.pin, (push) => {
          const now = Date.now();
          this.set(to, { state: "reachable", since: this.reaches.get(to)?.state === "reachable" ? this.reaches.get(to)!.since : now, heard: now });
          for (const listener of this.pushListeners) listener(to, push);
        }),
      );
      const now = Date.now();
      if (this.reaches.get(to)?.state !== "reachable") this.set(to, { state: "reachable", since: now, heard: now });
    }
    cut(to: string, since: number) {
      this.unsubscribe.get(to)?.();
      this.unsubscribe.delete(to);
      this.set(to, { state: "unreachable", since, heard: this.reaches.get(to)?.heard ?? null });
    }
    private set(pin: string, reach: PeerReach) {
      const before = this.reaches.get(pin);
      this.reaches.set(pin, reach);
      if (before?.state === reach.state && before.since === reach.since) return;
      for (const listener of this.reachListeners) listener(pin, reach);
    }
  }
  for (const c of computers) sides.set(c.pin, new InMemoryAsking(c.pin));
  return {
    asking: (pin: string): PeerAsking => sides.get(pin)!,
    drop(from: string, to: string) {
      const since = Date.now();
      down.set(key(from, to), since);
      sides.get(from)?.cut(to, since);
    },
    restore(from: string, to: string) {
      down.delete(key(from, to));
      const side = sides.get(from);
      if (side?.kept.has(to)) side.listen(to);
    },
    lose(from: string, to: string) {
      losing.add(key(from, to));
    },
    old(to: string) {
      olds.add(to);
    },
    kept: (pin: string) => new Set(sides.get(pin)?.kept ?? []),
  };
}
