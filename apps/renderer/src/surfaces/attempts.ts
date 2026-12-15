import type { Client } from "@cadrega/client";
import type { Approval } from "@cadrega/contracts";
import { runAttempt, type Attempt, type AttemptOutcome, outcomeOfError } from "../attempt";
import { wire4 } from "../attemptWire";
import { inOtherWindow } from "../inWindow";
import type { MessageQueue } from "../queue";
import { adoptClear, noteFact, onReadAttempts, onReadLocks, readLocked, reloadKeptDrafts, sayStoreSlow, storeShows } from "./memory";

/**
 * A page of another Computer inside this Mac's window, and the attempts of its Returns (stage 3, the
 * conductor's cut, version 5): that Computer's ONE arbiter, the helper's main process
 * (apps/desktop/drafts-store.ts), holds them; this page keeps no truth about them. It renders what the
 * arbiter says (one subscription, the highest number kept), asks it for transitions, and dispatches
 * an attempt only under a live grant it holds, with the content the arbiter returned.
 */

/** What a Return made (the renderer's `Attempt` but for the ids the arbiter mints). */
export type AttemptContent = Omit<Attempt, "id" | "launchId">;
/** The attempt as the arbiter keeps it. */
export type AttemptRecord = {
  attemptId: string;
  ids: { launchId?: string; queueId: string };
  content: AttemptContent;
  /** Its last known state (the arbiter keeps what `finish` said). */
  state?: Finished;
  at: number;
};
export type Snapshot = {
  n: number;
  state: "reading" | "open" | "unavailable";
  reason?: string;
  /** When unavailable: which time it turned so (what «Ricomincia da vuoto…» names). */
  incarnation?: number;
  attempts: Record<string, { attempt: AttemptRecord; sending: boolean; sender?: string }>;
};
/** What a sender says at its end: `done` removes the attempt, any other is its last known state. */
export type Finished =
  | { kind: "done" }
  | { kind: "queued" | "sending" | "uncertain"; error?: string }
  | { kind: "refused"; reason: string; folder?: string }
  | { kind: "unknown"; received: "no" | "unknown" }
  | { kind: "notStarted"; reason: "permission" };

type Bridge = {
  read(): Promise<Snapshot | null>;
  begin(key: string, grant: string, content: unknown, clears: number): Promise<unknown>;
  claim(key: string, grant: string, attemptId: string): Promise<unknown>;
  finish(grant: string, outcome: unknown): Promise<unknown>;
  forget(key: string, attemptId: string, to: "draft" | "nothing"): Promise<unknown>;
  reset?(seen: { reason?: string; incarnation?: number }): Promise<unknown>;
  subscribe(listener: (snapshot: Snapshot) => void): () => void;
};
const bridge: Bridge | undefined =
  typeof window !== "undefined" ? (window as { cadregaDesktop?: { attempts?: Bridge } }).cadregaDesktop?.attempts : undefined;

/**
 * Whether this page's composers of another Computer go by the arbiter. STATIC: its page is another
 * Computer's page inside this window, with the arbiter's calls. Never inferred from the store's state:
 * reading, unavailable or an error never let a Return fall through to an ordinary send.
 */
export const ARBITER = !!bridge && inOtherWindow();

/**
 * Version 5: THE PAGE NEVER GIVES UP on an arbiter call (the arbiter always answers: «reading» at once
 * while its first read lasts, and every other call within its own deadline counted from its arrival).
 * Only after this long without an answer does one line say this Mac's store has not answered yet; the
 * field stays locked until it does.
 */
export const timing = { slow: 3_000 };

let snapshot: Snapshot = { n: -1, state: "reading", attempts: {} };
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  for (const listener of [...listeners]) listener();
  runDeferred();
};
let started = false;
/** The one subscription, set up before the first read; a snapshot with a lower number never hides a newer one. */
function start() {
  if (started || !bridge) return;
  started = true;
  bridge.subscribe(take);
  // A read's answer carries the attempts with the arbiter's number: the newest of everything is kept.
  onReadAttempts((n, attempts) => take({ n, state: "open", attempts }));
  // A read's lock taken or let go: the fields draw it.
  onReadLocks(changed);
  bridge.read().then(take, () => {
    if (snapshot.n < 0) {
      snapshot = { ...snapshot, state: "unavailable", reason: "ipc" };
      changed();
    }
  });
}
/** Every answer and push carries the arbiter's monotone number: an older one is never applied over a newer. */
function take(next: Snapshot | null) {
  if (!next || typeof next.n !== "number" || next.n <= snapshot.n) return;
  snapshot = next;
  learnWhatIsLost();
  changed();
}
/**
 * What the arbiter's state tells this page of its own grants, the moment it hears it: a grant it sends
 * with that the state shows not sending its attempt is lost; its dispatch starts no further step.
 */
function learnWhatIsLost() {
  for (const [grant, key] of sending) {
    const entry = snapshot.attempts[key];
    if (snapshot.state === "unavailable" || !entry || entry.sender !== grant) {
      sending.delete(grant);
      lost.add(grant);
    }
  }
}
/** This page's grants that are the sender of an attempt, as far as it knows, by key. */
const sending = new Map<string, string>();
/** Grants this page learnt it is no longer the sender with: no step of theirs starts. */
const lost = new Set<string>();
/**
 * After `begin` or `claim` answered «yours» (version 5): the grant is this page's sender only if the
 * newest state it has still names it as that attempt's sender; a newer state that does not (a
 * revocation heard before the answer) wins.
 */
function owned(key: string, grant: string, n: unknown): boolean {
  const answered = typeof n === "number" ? n : -1;
  if (snapshot.n > answered && snapshot.attempts[key]?.sender !== grant) {
    lost.add(grant);
    return false;
  }
  sending.set(grant, key);
  return true;
}
/** For React's `useSyncExternalStore`: every change (a push, a lock taken or let go, a field emptied). */
export function onAttempts(listener: () => void): () => void {
  start();
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const attemptsVersion = () => version;
/** What the arbiter last said (reading until its first answer). */
export function attemptsNow(): Snapshot {
  start();
  return snapshot;
}

/**
 * The page's lock of a key, from a gesture (`begin`, `claim`, `forget`, `reset`, a read the page asks
 * for) to its answer applied: page-level, so a remounted field is locked too (surfaces/memory.ts locks
 * a key, or every key, while a read of its own is on its way).
 */
const locks = new Map<string, number>();
export const isLocked = (key: string) => (locks.get(key) ?? 0) > 0 || (locks.get(ALL) ?? 0) > 0 || readLocked(key);
/** A gesture's lock of a key, COUNTED: its end lets go of its own count only (a lock is released when everything that took it is done). */
function lock(key: string) {
  locks.set(key, (locks.get(key) ?? 0) + 1);
  changed();
}
function unlock(key: string) {
  const left = (locks.get(key) ?? 0) - 1;
  if (left > 0) locks.set(key, left);
  else locks.delete(key);
  changed();
}
/**
 * The field of each key mounted now on this page (version 5.3): what a field already gone still does (a
 * change a lock deferred, an upload's result, a dictation) goes to it, never through the closure of a
 * component that is gone (Composer.tsx `owner`).
 */
export type FieldOwner = { gone: boolean; update: (change: any, upload?: boolean, cleared?: false) => void; text: () => string; selection?: unknown };
const fields = new Map<string, FieldOwner>();
export function registerField(key: string, owner: FieldOwner): () => void {
  fields.set(key, owner);
  return () => {
    if (fields.get(key) === owner) fields.delete(key);
  };
}
export function fieldOf(key: string): FieldOwner | undefined {
  const owner = fields.get(key);
  return owner && !owner.gone ? owner : undefined;
}
/**
 * A LOCK DEFERS, IT NEVER DROPS: what arrives for a locked key and is the person's own (an upload's
 * result or failure, a dictated text, a file dropped, a model picked, a stashed prompt taken back) is
 * kept here and done when that key's lock has ended, in the order it came, on the field as it is then.
 */
const deferred = new Map<string, Array<() => void>>();
export function whenUnlocked(key: string, run: () => void) {
  // Hears every lock let go (a read's too), whoever asks first.
  start();
  if (!isLocked(key)) return run();
  deferred.set(key, [...(deferred.get(key) ?? []), run]);
}
let running = false;
function runDeferred() {
  if (running) return;
  running = true;
  try {
    for (const [key, runs] of [...deferred]) {
      if (isLocked(key)) continue;
      deferred.delete(key);
      // Each runs on the field as it is now; one that finds the key locked again waits again (in order).
      for (const run of runs) whenUnlocked(key, run);
    }
  } finally {
    running = false;
  }
}

/**
 * What a gesture's attempt took (the arbiter's one write that made it emptied the key's draft): what
 * shows exactly that content on this page is emptied (the gesture's field, locked meanwhile, a field
 * of that key remounted during the round trip, the page's copy); a field showing anything else keeps it.
 */
const emptied = new Set<(key: string, sent: AttemptContent, clear?: number) => void>();
/** «Nuovo tentativo» gave the attempt's text back as the key's draft (its receipt, inside the key's lock). */
const given = new Set<(key: string, draft: unknown, clear?: number) => void>();
export function onDraftGiven(listener: (key: string, draft: unknown, clear?: number) => void): () => void {
  given.add(listener);
  return () => void given.delete(listener);
}
/** `clear`: the number of the emptied content (this page's own begin). */
export function onFieldEmptied(listener: (key: string, sent: AttemptContent, clear?: number) => void): () => void {
  emptied.add(listener);
  return () => void emptied.delete(listener);
}

/**
 * An arbiter call, waited for as long as it takes (version 5: no deadline of the page's own); after
 * `timing.slow` one line says this Mac's store has not answered yet. A call the IPC itself rejected (the
 * helper's main process gone) is no answer: refused «ipc».
 */
async function asked<T>(call: Promise<T>): Promise<T | Refusal> {
  const slow = setTimeout(sayStoreSlow, timing.slow);
  try {
    return await call.catch((): Refusal => ({ refused: "ipc" }));
  } finally {
    clearTimeout(slow);
  }
}
const grantId = () => crypto.randomUUID();
/**
 * For the recovery window scenes only (scripts/connect/c3-recovery-scenes.mjs): one line per arbiter
 * call and per step on the other Computer, with what was read and when. The hook exists only in a
 * shielded check's composer page under the scenes' switch (check-shield-preload.ts); never content.
 */
const stepLine = (line: string) => (globalThis as { __cadregaC3Step?: (line: string) => void }).__cadregaC3Step?.(line);
const since = (t: number) => `${Math.round(performance.now() - t)} ms`;
type Refusal = { refused: string };
const isRefusal = (answer: unknown): answer is Refusal => typeof (answer as Refusal | null)?.refused === "string";
/**
 * A gesture refused because this page is out of step: not the holder (another document of its surface
 * read the drafts after it), or a Return named an older clear number. It reads again (version 5.1: a
 * field whose key's number changed shows what is stored; one of the same number keeps the person's
 * content, saved again) before it says so: «notTaken» when the key's content was kept (the person may
 * press again), the refusal's own reason when it was replaced.
 */
async function refused(answer: Refusal, key: string, clears?: number): Promise<{ kind: "refused"; reason: string }> {
  if (answer.refused !== "notHolder" && answer.refused !== "stale") return { kind: "refused", reason: answer.refused };
  const read = await reloadKeptDrafts(answer.refused === "stale" ? { key } : {});
  // A field keeps its content when its number is the store's (version 5.1): then the gesture was only not
  // taken, and the person may press again.
  const kept = !!read && clears !== undefined && read.numbers[key] === clears;
  return { kind: "refused", reason: kept ? "notTaken" : answer.refused };
}

export type Taken =
  | { kind: "yours"; grant: string; attempt: AttemptRecord }
  | { kind: "theirs"; attempt: AttemptRecord }
  /** Made or taken by this gesture, but this page's newest state no longer names it the sender: held, its row says so. */
  | { kind: "held"; attempt: AttemptRecord }
  | { kind: "refused"; reason: string };

/**
 * A NEW send: one gesture, one grant, the key locked until the answer is applied (nothing changes the
 * field meanwhile), then `begin` naming the clear number of the field's content (`clears`). `yours`:
 * the field's draft went with the attempt in the arbiter's one write, so the field is emptied with that
 * answer's number (it could not have changed: locked). `stale`: the field was not the store's current
 * content; the page reads that key again and nothing leaves.
 */
export async function beginSend(key: string, content: AttemptContent, clears: number): Promise<Taken> {
  if (!bridge) return { kind: "refused", reason: "none" };
  const grant = grantId();
  lock(key);
  try {
    const t = performance.now();
    const answer = await asked(bridge.begin(key, grant, content, clears));
    stepLine(`begin ${isRefusal(answer) ? "refused " + answer.refused : (answer as { yours?: boolean }).yours ? "yours" : "theirs"} after ${since(t)}`);
    if (isRefusal(answer)) return refused(answer, key, clears);
    const taken = answer as { attempt: AttemptRecord; yours: boolean; clears?: unknown; n?: unknown };
    if (!taken.yours) return { kind: "theirs", attempt: taken.attempt };
    // The holder's own begin took effect: the field is emptied WITH the number of this answer (one fact).
    const clear = typeof taken.clears === "number" ? taken.clears : undefined;
    if (clear !== undefined) adoptClear(key, clear);
    // A fact of this key with the arbiter's number: a read answered before it is never applied over it.
    noteFact(key, taken.n);
    for (const listener of [...emptied]) listener(key, content, clear);
    // The slot on this Mac was emptied by this write, the field with it: no earlier save speaks for it.
    storeShows(key);
    if (!owned(key, grant, taken.n)) return { kind: "held", attempt: taken.attempt };
    return { kind: "yours", grant, attempt: taken.attempt };
  } finally {
    unlock(key);
  }
}

/**
 * Completing a held attempt: one gesture, one grant, `claim`, the key locked until the answer, though
 * no field is changed by it.
 */
export async function claimHeld(key: string, attemptId: string): Promise<Taken> {
  if (!bridge) return { kind: "refused", reason: "none" };
  const grant = grantId();
  lock(key);
  try {
    const t = performance.now();
    const answer = await asked(bridge.claim(key, grant, attemptId));
    stepLine(`claim ${isRefusal(answer) ? "refused " + answer.refused : (answer as { yours?: boolean }).yours ? "yours" : "theirs"} after ${since(t)}`);
    if (isRefusal(answer)) return refused(answer, key);
    const taken = answer as { attempt: AttemptRecord; yours: boolean; n?: unknown };
    if (!taken.yours) return { kind: "theirs", attempt: taken.attempt };
    if (!owned(key, grant, taken.n)) return { kind: "held", attempt: taken.attempt };
    return { kind: "yours", grant, attempt: taken.attempt };
  } finally {
    unlock(key);
  }
}

/**
 * A held attempt let go (no sender): «Nuovo tentativo» (`to: "draft"`) or «Dimentica», the key locked
 * until the answer is applied: nothing is typed into the field meanwhile, so the draft it brings back
 * never replaces newer typing.
 */
export async function forgetHeld(
  key: string,
  attemptId: string,
  to: "draft" | "nothing",
): Promise<{ kind: "done"; draft?: unknown; clears?: number; n?: number } | { kind: "refused"; reason: string }> {
  if (!bridge) return { kind: "refused", reason: "none" };
  lock(key);
  try {
    const answer = await asked(bridge.forget(key, attemptId, to));
    if (isRefusal(answer)) return refused(answer, key);
    // «Nuovo tentativo»: the draft it gives back and its number, one fact (the field shows both).
    const back = answer as { draft?: unknown; clears?: unknown; n?: unknown };
    const clear = typeof back.clears === "number" ? back.clears : undefined;
    const n = typeof back.n === "number" ? back.n : undefined;
    if (back.draft !== undefined && clear !== undefined) {
      adoptClear(key, clear);
      noteFact(key, n);
      // Shown where that key shows, before the lock is let go (what came meanwhile is added after it).
      for (const listener of [...given]) listener(key, back.draft, clear);
      storeShows(key);
    }
    return { kind: "done", draft: back.draft, ...(clear !== undefined ? { clears: clear } : {}), ...(n !== undefined ? { n } : {}) };
  } finally {
    unlock(key);
  }
}

/**
 * The sender's end, waited for as long as it takes. Refused (the store became unavailable, or its
 * document no longer holds it): the row shows the attempt's last known state, and the page says the
 * state on this Mac could not be updated; the next start reads the attempt.
 */
async function finish(grant: string, outcome: Finished): Promise<"ok" | "refused"> {
  sending.delete(grant);
  if (!bridge) return "refused";
  const t = performance.now();
  const answer = await asked(bridge.finish(grant, outcome));
  stepLine(`finish ${outcome.kind} ${isRefusal(answer) ? "refused " + answer.refused : "recorded"} after ${since(t)}`);
  return isRefusal(answer) ? "refused" : "ok";
}
/**
 * Whether this page may start a step under that grant: not known lost (the arbiter's state showed its
 * attempt without it as sender). A step already on its way carries the attempt's ids and is answered
 * once by Studio (declared).
 */
const mayStep = (grant: string) => !lost.has(grant);

/** What a run's outcome is told to the arbiter as (the retained table's distinctions). */
export function finishedOf(outcome: AttemptOutcome): Finished {
  switch (outcome.kind) {
    case "done":
      return { kind: "done" };
    case "open": {
      const state = outcome.row.state === "queued" || outcome.row.state === "sending" ? outcome.row.state : "uncertain";
      return { kind: state, ...(outcome.row.error ? { error: outcome.row.error } : {}) };
    }
    case "refused":
      return { kind: "refused", reason: outcome.reason, ...(outcome.folder ? { folder: outcome.folder } : {}) };
    case "unknown":
      return { kind: "unknown", received: outcome.received };
  }
}

/**
 * How a dispatch ended: finished (with whether the arbiter recorded it), held by the permission guard,
 * or STOPPED before a step because this page no longer held its grant (`issued`: whether a step had
 * already gone to the other Computer).
 */
export type DispatchEnd =
  | { kind: "finished"; outcome: AttemptOutcome; recorded: "ok" | "refused" }
  | { kind: "held" }
  | { kind: "stopped"; issued: boolean };

/**
 * One dispatch, outside any component (it survives an unmount, not its document), under the live
 * grant this page holds: the permission guard again right before the first effect on the other
 * Computer (a permission there: `notStarted`, the attempt stays); the Bot's question skipped only
 * at the gesture that made the attempt; then create (launcher) → add → send with the attempt's ids
 * and content AS THE ARBITER RETURNED IT; then `finish`. Nothing here starts from a read, a push, a
 * remount, a wake or a timer.
 */
export async function dispatch(
  grant: string,
  record: AttemptRecord,
  deps: { client: Client; queue: MessageQueue; held: () => boolean; skip?: Approval },
): Promise<DispatchEnd> {
  if (!mayStep(grant)) return { kind: "stopped", issued: false };
  if (deps.held()) {
    await finish(grant, { kind: "notStarted", reason: "permission" });
    return { kind: "held" };
  }
  const attempt: Attempt = { ...record.content, id: record.ids.queueId, ...(record.ids.launchId ? { launchId: record.ids.launchId } : {}) };
  let outcome: AttemptOutcome;
  let stopped = false;
  let issued = false;
  try {
    if (deps.skip) {
      await deps.client.request({
        method: "approval.resolve",
        conversationId: deps.skip.conversationId,
        runId: deps.skip.runId,
        id: deps.skip.id,
        allow: true,
        answers: {},
        skipped: deps.skip.questions!.map((q) => q.id),
      });
    }
    // Before EACH step on the other Computer: once this page knows it no longer holds its grant (the
    // arbiter's state shows it lost), nothing more starts; the page says what it knows.
    const wire = wire4(deps.client, deps.queue);
    const held = <A extends unknown[], R>(name: string, step: (...args: A) => Promise<R>) => async (...args: A) => {
      if (!mayStep(grant)) {
        stopped = true;
        stepLine(`${name} not started: this page no longer holds its grant`);
        throw Object.assign(new Error("grant no longer held"), { status: 0 });
      }
      issued = true;
      const t = performance.now();
      stepLine(`${name} issued`);
      try {
        const answer = await step(...args);
        stepLine(`${name} answered after ${since(t)}`);
        return answer;
      } catch (error) {
        const status = (error as { status?: unknown } | null)?.status;
        stepLine(`${name} failed (${typeof status === "number" ? status : "no status"}) after ${since(t)}`);
        throw error;
      }
    };
    outcome = await runAttempt(attempt, { create: held("create", wire.create), add: held("add", wire.add), send: held("send", wire.send) });
  } catch (error) {
    outcome = outcomeOfError(error, attempt.conversationId);
  }
  stepLine(`outcome ${outcome.kind}${outcome.kind === "unknown" ? " (received " + outcome.received + ")" : ""}`);
  if (stopped) return { kind: "stopped", issued };
  const recorded = await finish(grant, finishedOf(outcome));
  return { kind: "finished", outcome, recorded };
}

/**
 * «Ricomincia da vuoto…», the person's own gesture after the warning: only when this Mac's arbiter is
 * unavailable because its file cannot be read or does not open, naming the unavailability this page
 * saw (its reason and incarnation): the arbiter refuses any other case, a second reset included. Every
 * field is locked until its answer and the read that follows it (version 5) are applied: the store
 * opens empty, this page holds it and saves again; a field keeps what was typed on it meanwhile.
 */
export async function startAgainFromEmpty(): Promise<"ok" | "refused"> {
  if (!bridge?.reset) return "refused";
  lock(ALL);
  try {
    const answer = await asked(bridge.reset({ reason: snapshot.reason, incarnation: snapshot.incarnation }));
    if (isRefusal(answer)) return "refused";
    await reloadKeptDrafts();
    return "ok";
  } finally {
    unlock(ALL);
  }
}
/** Every key at once (a reset's round trip). */
const ALL = "\u0000all";
/** The reasons this Mac's store offers «Ricomincia da vuoto…» for: kept in memory.ts, which says them too. */
export { RESETTABLE } from "./memory";
