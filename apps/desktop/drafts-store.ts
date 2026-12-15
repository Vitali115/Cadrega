import { safeStorage } from "electron";
import { lstatSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { access, open as openFile, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicWrite } from "../../packages/shared/src/io";
import { draftsSealAvailable, draftsSealRoad } from "./secret-storage";

/**
 * Another Computer's typed drafts and the attempts of its Returns, kept on THIS Mac by ONE arbiter:
 * the main process of that Computer's helper inside the window (one per Computer, by its
 * single-instance lock). Stage 3 of the continuity, the conductor's cut, version 5
 * (`p5-pagine-taglio.md`): ONE durable file, `<its folder>/bozze.json`, TWO records per key (a chat of
 * that Computer, or its launcher "new"):
 *
 * - the typed draft, as the installed line keeps it: one per key, last save wins, and a Return's
 *   `begin` empties it in the same write that makes the attempt, as the installed line's send does;
 * - the attempt, at most one: its ids (launch, chat, queue item), its content exactly as it will be
 *   sent, and its last known state.
 *
 * ONE ACTOR (version 5): the arbiter serves the HOLDER, the live document of this helper's composer
 * surface that last read the drafts (`load`); a later read by a new document of that surface takes
 * its place (the earlier one's grants die with it). Every call from anything else is refused, for
 * every call. Which page is the composer surface this helper's main process says, having made it
 * (main.ts, shell-host.ts `composerSurface`); never the page.
 *
 * THE ARBITER ALWAYS ANSWERS (version 5). While the first read is in progress (no deadline: a Keychain
 * prompt may wait for the person) every call but a read is answered «reading» at once. Every other call
 * is taken in the order it arrives, one at a time, answered only after its bytes are durable (the
 * temporary file and its folder fsynced), and within the arbiter's deadline COUNTED FROM ITS ARRIVAL.
 * One not completed by then, or any read or write that fails, makes the store unavailable for the
 * rest of this process's life: it and every queued call are refused at once with the reason. What a
 * write still in flight did is NOT known (indeterminate): the next start reads whatever is durable. An
 * existing file that cannot be read, does not open, or holds a present but invalid record is
 * unavailable, never empty, never written over (R4). Each record is SEALED with the OS secret store
 * (`Sealer`), never in clear; nothing of a draft or an attempt is ever written to a log.
 *
 * Volatile, never written:
 *
 * - who is sending an attempt, which is a GRANT: one `begin` or `claim`, named by an id the page makes
 *   for that one gesture, bound to the document that made it, used once. It ends when the attempt's
 *   outcome is recorded or its document ends (`pageGone`); the page never gives it up;
 * - each key's CLEAR NUMBER: `begin` and `forget(to: "draft")` raise it, and only a read, that `begin`
 *   and that `forget` answer it: the field's content and its clear number are one fact in the page.
 *   A save and a `begin` name the number of the field's content and are refused when it is not
 *   current (the page reads again). A fence and nothing else.
 *
 * The typed drafts are held opened in this process's memory from the first read on (as the attempts
 * are), so a read decrypts nothing and answers one coherent snapshot: each draft with its key's clear
 * number as they were together.
 */
export interface Sealer {
  available(): Promise<boolean>;
  seal(text: string): Promise<Buffer>;
  open(sealed: Buffer): Promise<string>;
}

export const DRAFTS_FILE = "bozze.json";
export const SET_ASIDE_FILE = "bozze-da-parte.json";
/** At most this many drafts and attempts, each at most this many bytes as JSON: past them, refused or set aside (said). */
export const DRAFTS_LIMITS = { entries: 200, attempts: 200, entryBytes: 256 * 1024, setAside: 200 } as const;
/** How long the arbiter's own write may take before the store is unavailable until the helper restarts. */
export const WRITE_WITHIN_MS = 10_000;
/** A chat's id on its Computer (packages/connect/src/helper-table.ts `CHAT_ID`), or "new", its launcher: nothing else is a key. */
const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const GRANT = /^[0-9a-f-]{36}$/;

/**
 * What a page is given at its start: its typed drafts, opened, and the keys' clear numbers, as they were
 * together; or no store; or `notHolder`: this document is not the composer surface's, its drafts last
 * as its page.
 */
export type LoadedDrafts =
  | { state: "open"; drafts: Record<string, unknown>; clears: Record<string, number>; attempts: Snapshot["attempts"]; n: number; setAside: number }
  | { state: "unavailable"; reason?: Unavailable | "notHolder"; incarnation?: number };
/**
 * What a save of a typed draft did: written, set aside the oldest, too long, or not written; `stale`:
 * refused because it named an older clear number (made before the last emptying). With the key's
 * clear number now, whatever the answer.
 */
export type SavedDrafts = { setAside?: number; tooLong?: boolean; failed?: boolean; stale?: boolean; notHolder?: boolean; reading?: boolean };

/** Why the store is unavailable (the page says it): no secure store, a background test installation, an existing file that could not be read, a write that failed or did not finish in time. */
export type Unavailable = "noSecureStore" | "background" | "unreadable" | "unopenable" | "writeFailed" | "writeLate";
/** The reasons the person may start again from empty («Ricomincia da vuoto…»): a file there that cannot be read or does not open. */
export const RESETTABLE: ReadonlySet<Unavailable> = new Set<Unavailable>(["unreadable", "unopenable"]);

/** The attempt as the arbiter keeps it and gives it to the pages. */
export interface AttemptRecord {
  attemptId: string;
  /** The identifiers it goes with: the launcher's creation (none for a chat that exists) and its message in that chat's queue. */
  ids: { launchId?: string; queueId: string };
  /** Exactly what is sent (renderer `attempt.ts`): text, attachments, references, destination, model, mode. Opaque here. */
  content: unknown;
  /** Its last known state, from a `finish` other than done (queued, sending, uncertain, refused, unknown, not started). */
  state?: unknown;
  /** When `begin` made it. */
  at: number;
}

/** What every page renders, per key with an attempt; a monotone `n` per arbiter incarnation (a page keeps the highest). */
export type Snapshot = {
  n: number;
  state: "reading" | "open" | "unavailable";
  reason?: Unavailable;
  /** When unavailable: which time it turned so (what «Ricomincia da vuoto…» names, `reset(seen)`). */
  incarnation?: number;
  /** Per key with an attempt: it, whether it has a sender, and which grant that is (each page knows its own). */
  attempts: Record<string, { attempt: AttemptRecord; sending: boolean; sender?: string }>;
};

export type Refused = { refused: string; clears?: number };
/**
 * A `begin` or `claim` answered: the attempt there is, and whether this grant sends it; the key's clear
 * number only from the holder's own `begin` that emptied the draft (version 4.3).
 */
export type Taken = { attempt: AttemptRecord; yours: boolean; clears?: number; n: number };
/** The outcome a sender's `finish` gives: `done` (the gesture's own meaning certainly complete on Studio) removes the attempt; any other is its last known state. */
export type Finish = { kind: "done" } | { kind: string; [detail: string]: unknown };

/** A typed draft: sealed as the file keeps it, and opened (`open`) in this process's memory. */
type SealedDraft = { sealed: string; at: number; open: unknown };
type Entry = { draft?: SealedDraft; attempt?: { sealed: string; open: AttemptRecord } };
type Writer = (path: string, data: string) => Promise<void>;

/** The file written whole, durably: the temporary file fsynced, renamed in place, its folder fsynced (0600). */
export async function durableWrite(path: string, data: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await openFile(temporary, "w", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
    throw error;
  }
  await handle.close();
  await rename(temporary, path);
  const folder = await openFile(dirname(path), "r");
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}

/**
 * `background`: whether the store stays shut in this helper now (main.ts: `quietDrafts`).
 * `options.write` and `options.within`: the durable write and the arbiter's deadline (tests give their own).
 */
export function draftsStore(
  folder: string,
  sealer: Sealer,
  log: (line: string) => void,
  background: () => boolean = () => false,
  options: { mirror?: boolean; bot?: boolean; write?: Writer; within?: number; now?: () => number } = {},
) {
  const prefix = options.bot ? "bot-" : options.mirror ? "finestra-" : "";
  const file = join(folder, prefix + DRAFTS_FILE),
    aside = join(folder, prefix + SET_ASIDE_FILE);
  // Selecting the web composer changes the UI for this launch.
  // The native archive retains ownership across launches, except for paired bubble Bots
  // whose embedded web composer remains active under CADREGA_NATIVE_COMPOSER=1 in its own archive.
  const nativeFile = options.bot ? undefined : join(folder, prefix + "bozze-native-v1.enc");
  const migrated = () => !!nativeFile && !!lstatSync(nativeFile, {throwIfNoEntry: false});
  const write = options.write ?? durableWrite;
  const within = options.within ?? WRITE_WITHIN_MS;
  const now = options.now ?? Date.now;
  let entries: Record<string, Entry> = {};
  let status: "closed" | "reading" | "open" | "unavailable" = "closed";
  /** The status as it is now (a transition may have changed it under an await). */
  const statusNow = (): typeof status => status;
  let reason: Unavailable | undefined;
  let reading: Promise<void> | undefined;
  let n = 0;
  /**
   * Raised whenever the store turns unavailable or is started again from empty: what a page saw
   * (`reset(seen)` names it), and the mark a transition carries, so one that began before is never
   * published in this arbiter's memory afterwards.
   */
  let incarnation = 0;
  /** Who sends each key's attempt now (volatile): the grant. */
  const senders = new Map<string, string>();
  /**
   * Every grant this arbiter heard of: its document, and dead once spent (its one call answered and
   * its sending ended), given up (`cancel`) or its document gone. A grant is ONE call for ONE key: a
   * second call naming it, whatever its key, is refused and changes nothing.
   */
  const grants = new Map<string, { doc: string; dead: boolean }>();
  const goneDocs = new Set<string>();
  /**
   * The order of each document's SAVES per key (its preload numbers them): a save numbered lower than
   * (or as) one already taken from that document for that key is refused. Only saves: `begin`,
   * `claim`, `finish`, `forget` and `cancel` are governed by their grant and attempt id, and a later
   * save never makes one of them refused (version 4.2).
   */
  const order = new Map<string, Map<string, number>>();
  const inOrder = (doc: string | undefined, key: string, seq: number | undefined) => {
    if (!doc || seq === undefined || goneDocs.has(doc)) return true;
    let mine = order.get(doc);
    if (!mine) order.set(doc, (mine = new Map()));
    const last = mine.get(key) ?? 0;
    if (seq <= last) return false;
    mine.set(key, seq);
    return true;
  };
  /** The composer surface's document that holds the typed drafts now (version 4.2): the last that read them. */
  let holder: string | undefined;
  /** Each key's clear number (volatile: it starts again with this helper; a reset keeps it). */
  const clears = new Map<string, number>();
  const clearOf = (key: string) => clears.get(key) ?? 0;
  const raise = (key: string) => void clears.set(key, clearOf(key) + 1);
  const listeners = new Set<(snapshot: Snapshot) => void>();

  const unavailable = (why: Unavailable, line: string) => {
    status = "unavailable";
    reason = why;
    incarnation++;
    senders.clear();
    // Every call in progress or queued is refused at once with the reason (version 5).
    refuseAll(why);
    log(`drafts: ${line}: unavailable${RESETTABLE.has(why) ? " until the person starts again from empty, or this helper starts again" : " until this helper starts again"}`);
    publish();
  };
  const snapshot = (only?: string): Snapshot => {
    const shown: Snapshot["state"] = background() || status === "unavailable" ? "unavailable" : status === "open" ? "open" : "reading";
    const attempts: Snapshot["attempts"] = {};
    if (shown === "open")
      for (const [key, entry] of Object.entries(only === undefined ? entries : { [only]: entries[only] }))
        if (entry?.attempt) {
          const sender = senders.get(key);
          attempts[key] = { attempt: entry.attempt.open, sending: !!sender, ...(sender ? { sender } : {}) };
        }
    return {
      n,
      state: shown,
      ...(shown === "unavailable" ? { reason: background() ? "background" : reason, incarnation } : {}),
      attempts,
    };
  };
  const publish = () => {
    n++;
    const now = snapshot();
    for (const listener of [...listeners]) listener(now);
  };

  const setAside = async (lost: Array<{ chat: string; sealed: unknown }>) => {
    let kept: Array<{ chat: string; at: number; sealed: unknown }> = [];
    try {
      const raw = JSON.parse(await readFile(aside, "utf8")) as { entries?: unknown };
      if (Array.isArray(raw.entries)) kept = raw.entries as typeof kept;
    } catch {
      // None yet, or unreadable: a new one.
    }
    kept.push(...lost.map((e) => ({ ...e, at: now() })));
    await atomicWrite(aside, JSON.stringify({ version: 1, entries: kept.slice(-DRAFTS_LIMITS.setAside) }));
  };

  /**
   * The whole next state written durably; it becomes this arbiter's only if the transition that made
   * it is still of this incarnation. A write already inside the writer when the deadline passed may
   * still land on disk: what it did is INDETERMINATE, the store stays unavailable for this process's
   * life, and the next start reads whatever is durable (an attempt that landed is then held with no
   * sender: nothing of it was ever dispatched).
   */
  const commit = async (gen: number, next: Record<string, Entry>) => {
    if (gen !== incarnation) throw new Error("fenced");
    const data = JSON.stringify({
      version: 3,
      keys: Object.fromEntries(
        Object.entries(next).map(([key, e]) => [key, { ...(e.draft ? { draft: { sealed: e.draft.sealed, at: e.draft.at } } : {}), ...(e.attempt ? { attempt: { sealed: e.attempt.sealed } } : {}) }]),
      ),
    });
    if (migrated()) throw new Error("migrated");
    await write(file, data);
    if (migrated()) throw new Error("migrated");
    if (gen !== incarnation) throw new Error("fenced");
    entries = next;
  };

  /** A record as the file must hold it: present means valid, or the whole file does not open. */
  const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
  const sealedOf = (value: unknown, what: string): string => {
    const sealed = (value as { sealed?: unknown } | null)?.sealed;
    if (!plain(value) || typeof sealed !== "string" || !sealed) throw new Error(`invalid ${what}`);
    return sealed;
  };
  const validAttempt = (value: unknown): AttemptRecord => {
    const record = value as Partial<AttemptRecord> | null;
    if (
      !plain(record) ||
      typeof record.attemptId !== "string" ||
      !record.ids ||
      typeof record.ids.queueId !== "string" ||
      (record.ids.launchId !== undefined && typeof record.ids.launchId !== "string") ||
      !plain(record.ids) ||
      !plain(record.content) ||
      typeof record.at !== "number"
    )
      throw new Error("invalid attempt");
    return record as AttemptRecord;
  };

  /**
   * The first read of the file, once, with no deadline (a Keychain prompt may wait for the person): a
   * read that arrives meanwhile waits for it, every other call is answered «reading» at once (version
   * 5). A file there that cannot be read, or
   * whose envelope or ANY present record does not validate or does not open, makes the store
   * unavailable, as it is: never offered as empty, nothing set aside by itself, nothing written over it
   * (the person may start again from empty, `reset`). In a test installation in the background nothing
   * is opened, and the next call tries again.
   */
  const start = () => {
    if (status === "closed" && background()) {
      reason = "background";
      return Promise.resolve();
    }
    return (reading ??= (async () => {
      status = "reading";
      if (!(await sealer.available())) {
        return unavailable("noSecureStore", "no secure store on this Mac");
      }
      let whole: string | undefined;
      try {
        whole = await readFile(file, "utf8");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") return unavailable("unreadable", `${prefix + DRAFTS_FILE} could not be read (${code ?? "error"}), nothing written over it`);
      }
      const next: Record<string, Entry> = {};
      if (whole !== undefined) {
        const opened = async (sealed: string) => JSON.parse(await sealer.open(Buffer.from(sealed, "base64"))) as unknown;
        try {
          const raw = JSON.parse(whole) as unknown;
          if (!plain(raw)) throw new Error("not a drafts' file");
          // The envelope's shape, then every record: the installed line's file (version 1) holds typed
          // drafts only, as an object by chat; versions 2 and 3, both records, as an object by key. An
          // array where an object must be (`keys: []`) is not a drafts' file, never «none».
          const v1 = raw.version === 1 || (raw.version === undefined && raw.drafts !== undefined && raw.keys === undefined);
          const container = v1 ? raw.drafts : raw.version === 2 || raw.version === 3 ? raw.keys : null;
          if (!plain(container)) throw new Error("not a drafts' file");
          if (v1 ? raw.keys !== undefined : raw.drafts !== undefined) throw new Error("not a drafts' file");
          const records = Object.entries(container).map(([chat, value]) => [chat, v1 ? { draft: value } : value] as const);
          for (const [chat, value] of records) {
            const entry = value as { draft?: unknown; attempt?: unknown } | null;
            if (!CHAT_ID.test(chat) || !plain(entry)) throw new Error("invalid key");
            const kept: Entry = {};
            if (entry.draft !== undefined) {
              const sealed = sealedOf(entry.draft, "draft");
              const draft = await opened(sealed);
              if (!plain(draft)) throw new Error("invalid draft");
              const at = (entry.draft as { at?: unknown }).at;
              kept.draft = { sealed, at: typeof at === "number" ? at : 0, open: draft };
            }
            if (entry.attempt !== undefined) {
              const sealed = sealedOf(entry.attempt, "attempt");
              kept.attempt = { sealed, open: validAttempt(await opened(sealed)) };
            }
            if (kept.draft || kept.attempt) next[chat] = kept;
          }
        } catch (error) {
          return unavailable("unopenable", `${prefix + DRAFTS_FILE} is there but does not open (${(error as Error).message}), nothing set aside, nothing written over it`);
        }
      }
      entries = next;
      status = "open";
      publish();
    })());
  };

  // Version 5: THE ARBITER ALWAYS ANSWERS. While the first read is in progress every call but a read is
  // answered «reading» at once: nothing queues behind it. Every other call is taken in the order it
  // arrives, one at a time, and answered within the deadline COUNTED FROM ITS ARRIVAL, the wait in the
  // queue included. One not completed by then, or any read or write that fails, makes the store
  // unavailable for this process's life: that call and every queued one are refused at once, and nothing
  // is admitted afterwards. A transition that began before is never published here (its incarnation).
  type Pending = { done: boolean; settle: (answer: unknown) => void };
  const pending = new Set<Pending>();
  const refuseAll = (why: string) => {
    for (const call of [...pending]) call.settle({ refused: why });
  };
  let queue: Promise<unknown> = Promise.resolve();
  const admit = <T>(work: (gen: number) => Promise<T | Refused>, { whenUnavailable = false, readOnly = false } = {}): Promise<T | Refused> => {
    if (background()) return Promise.resolve({ refused: "background" });
    if (status === "closed" || status === "reading") {
      void start();
      return Promise.resolve({ refused: "reading" });
    }
    if (status === "unavailable" && !whenUnavailable) return Promise.resolve({ refused: reason ?? "unavailable" });
    return new Promise<T | Refused>((resolve) => {
      let over!: () => void;
      const ended = new Promise<void>((r) => (over = r));
      const call: Pending = {
        done: false,
        settle: (answer) => {
          if (call.done) return;
          call.done = true;
          clearTimeout(timer);
          pending.delete(call);
          over();
          resolve(answer as T | Refused);
        },
      };
      const timer = setTimeout(() => {
        if (call.done) return;
        if (status !== "unavailable") unavailable("writeLate", `a call was not completed within ${within} ms of its arrival: what a write in flight did is read at the next start`);
        else {
          // Already unavailable (a «Ricomincia da vuoto…» that did not end in time): no late end opens it,
          // and no further reset in this process (version 5.1: a new process is needed).
          reason = "writeLate";
          incarnation++;
          publish();
        }
        call.settle({ refused: "writeLate" });
      }, within);
      pending.add(call);
      queue = queue.then(async () => {
        if (call.done) return;
        if (status === "unavailable" && !whenUnavailable) return call.settle({ refused: reason ?? "unavailable" });
        const gen = incarnation;
        const working = (async () => {
          if (!readOnly && migrated()) return { refused: "migrated" };
          return work(gen);
        })().then(
          (answer) => call.settle(answer),
          (error: unknown) => {
            if (error instanceof Error && error.message === "migrated") return call.settle({ refused: "migrated" });
            if (gen === incarnation && status !== "unavailable") unavailable("writeFailed", `a call failed (${(error as Error).name})`);
            call.settle({ refused: statusNow() === "unavailable" ? reason ?? "writeFailed" : "writeFailed" });
          },
        );
        await Promise.race([working, ended]);
      });
    });
  };

  const alive = (grant: string) => {
    const known = grants.get(grant);
    return !!known && !known.dead && !goneDocs.has(known.doc);
  };
  /** A grant's one call: registered with its document; a grant already heard of is spent for this call. */
  const fresh = (grant: string, doc: string) => {
    if (grants.has(grant)) return false;
    grants.set(grant, { doc, dead: goneDocs.has(doc) || !GRANT.test(grant) });
    return true;
  };
  const dropSenders = (dead: (grant: string) => boolean) => {
    let changed = false;
    for (const [key, grant] of senders)
      if (dead(grant)) {
        senders.delete(key);
        changed = true;
      }
    if (changed) publish();
  };
  /**
   * ONE ACTOR (version 5): a call with a document is admitted only from the holder, live at this moment.
   * A call with none is this process's own (its tests).
   */
  const holds = (doc: string | undefined) => doc === undefined || (doc === holder && !goneDocs.has(doc));
  /** A new document of the composer surface read the drafts: it holds them; the earlier one's grants are dead. */
  const becomeHolder = (doc: string) => {
    if (holder === doc) return;
    const was = holder;
    holder = doc;
    if (was === undefined) return;
    for (const known of grants.values()) if (known.doc === was) known.dead = true;
    dropSenders((g) => grants.get(g)?.doc === was);
  };
  const sealRecord = async (record: AttemptRecord) => (await sealer.seal(JSON.stringify(record))).toString("base64");
  const empty = (draft: unknown) => {
    const d = draft as { text?: string; files?: unknown[]; chats?: unknown[]; artifacts?: unknown[] } | null | undefined;
    return !d || (!d.text && !d.files?.length && !d.chats?.length && !d.artifacts?.length);
  };
  const notHolder: Refused = { refused: "notHolder" };
  /** A read's answer: every key's draft with its clear number and its attempt, as they are together. */
  const answerRead = (only?: string): LoadedDrafts => {
    const drafts: Record<string, unknown> = {};
    for (const [chat, entry] of Object.entries(only === undefined ? entries : { [only]: entries[only] })) if (entry?.draft) drafts[chat] = structuredClone(entry.draft.open);
    const now = snapshot(only);
    return { state: "open", drafts, clears: only === undefined ? Object.fromEntries(clears) : { [only]: clearOf(only) }, attempts: now.attempts, n: now.n, setAside: 0 };
  };

  return {
    /**
     * A READ: the typed drafts, opened, with the keys' clear numbers and the attempts, as they are
     * together (the drafts are held opened: nothing is awaited between them), with the arbiter's number.
     * Asked by the composer surface's live document, which then holds the drafts (`composer: false`,
     * any other page: refused). A read that arrives before the first read of the file ended waits for it
     * (it is that read); after it, a read is taken in the order it arrives, within the deadline from its
     * arrival. Unavailable, the caller still becomes the holder (it may start again from empty). A call
     * with no document (this process's own) holds nothing.
     */
    load: async (doc?: string, composer = true, only?: string): Promise<LoadedDrafts> => {
      if (doc !== undefined && (!composer || goneDocs.has(doc))) return { state: "unavailable", reason: "notHolder" };
      if (background()) return { state: "unavailable", reason: "background" };
      if (status === "closed" || status === "reading") await start();
      // Live at THIS moment (after every wait).
      if (doc !== undefined && goneDocs.has(doc)) return { state: "unavailable", reason: "notHolder" };
      if (status === "unavailable") {
        if (doc !== undefined) becomeHolder(doc);
        return { state: "unavailable", ...(reason ? { reason } : {}), incarnation };
      }
      const answer = await admit<LoadedDrafts>(async () => {
        if (doc !== undefined) {
          if (goneDocs.has(doc)) return { state: "unavailable", reason: "notHolder" } as LoadedDrafts;
          becomeHolder(doc);
        }
        return answerRead(only);
      }, {readOnly: true});
      return "refused" in answer ? { state: "unavailable", reason: answer.refused as Unavailable, incarnation } : answer;
    },
    /**
     * A typed draft kept, or let go (`null`: emptied): last save wins, as on the installed line, from the
     * holder only, and only if `cleared` is the key's clear number now (a save made on content of an
     * older number is refused: the page reads again). At the limit of drafts kept, the one saved longest
     * ago that has no attempt is set aside, never thrown away in silence; one too long to keep on disk
     * lasts as its page. Each said to the page.
     */
    save: (chat: string, draft: unknown, cleared: number, doc?: string, seq?: number, importIfEmpty = false) =>
      admit<SavedDrafts>(async (gen) => {
        if (!CHAT_ID.test(chat)) return { failed: true };
        if (!holds(doc)) return { failed: true, notHolder: true };
        if (!inOrder(doc, chat, seq)) return { failed: true };
        if (cleared !== clearOf(chat)) return { failed: true, stale: true };
        const current = entries[chat];
        if (importIfEmpty && current) return { stale: true };
        const next = { ...entries };
        if (draft === null || empty(draft)) {
          if (!current?.draft) return {};
          if (current.attempt) next[chat] = { attempt: current.attempt };
          else delete next[chat];
          await commit(gen, next);
          return {};
        }
        const text = JSON.stringify(draft);
        if (Buffer.byteLength(text) > DRAFTS_LIMITS.entryBytes) {
          log("drafts: a draft past the size kept on disk: it lasts as its page");
          return { tooLong: true };
        }
        let setAsideNow = 0;
        if (!current?.draft && Object.values(next).filter((e) => e.draft).length >= DRAFTS_LIMITS.entries) {
          const oldest = Object.entries(next)
            .filter(([, e]) => e.draft && !e.attempt)
            .sort(([, a], [, b]) => a.draft!.at - b.draft!.at)[0]?.[0];
          if (oldest !== undefined) {
            await setAside([{ chat: oldest, sealed: next[oldest]!.draft!.sealed }]);
            delete next[oldest];
            setAsideNow = 1;
            log(`drafts: as many as are kept on disk: the one saved longest ago set aside in ${prefix + SET_ASIDE_FILE}`);
          }
        }
        next[chat] = { ...(current ?? {}), draft: { sealed: (await sealer.seal(text)).toString("base64"), at: now(), open: JSON.parse(text) } };
        await commit(gen, next);
        return setAsideNow ? { setAside: setAsideNow } : {};
      }).then((answer) => ("refused" in answer ? { failed: true, ...(answer.refused === "migrated" ? {refused: "migrated"} : {}), ...(answer.refused === "reading" ? { reading: true } : {}) } : answer)),
    /**
     * A Return's attempt, from the holder only, naming the clear number of the field's content
     * (`cleared`: refused when it is not current; the page reads again). Made only where there is none,
     * with new ids and its origin (the grant); the typed draft EMPTIED in the same write, whatever it
     * holds, and the key's clear number raised, which its answer carries with the arbiter's number. Its
     * grant becomes the sender if it is still alive; a grant spent or gone before this ran writes nothing.
     */
    begin: (key: string, grant: string, doc: string, content: unknown, cleared?: number) => {
      if (!fresh(grant, doc)) return Promise.resolve<Taken | Refused>({ refused: "spent" });
      const dead = () => void (grants.get(grant)!.dead = true);
      return admit<Taken>(async (gen) => {
        if (!CHAT_ID.test(key)) return { refused: "key" };
        if (!holds(doc)) return dead(), notHolder;
        if (!alive(grant)) return { refused: "cancelled" };
        if (cleared !== undefined && cleared !== clearOf(key)) return dead(), { refused: "stale" };
        const current = entries[key];
        if (current?.attempt) return dead(), { attempt: current.attempt.open, yours: false, n };
        if (Buffer.byteLength(JSON.stringify(content) ?? "") > DRAFTS_LIMITS.entryBytes) return { refused: "tooLong" };
        if (Object.values(entries).filter((e) => e.attempt).length >= DRAFTS_LIMITS.attempts) return { refused: "full" };
        const launcher = !(content as { conversationId?: unknown } | null)?.conversationId;
        const record: AttemptRecord = {
          attemptId: randomUUID(),
          ids: { ...(launcher ? { launchId: randomUUID() } : {}), queueId: randomUUID() },
          content,
          at: now(),
        };
        const attempt = { sealed: await sealRecord(record), open: record };
        await commit(gen, { ...entries, [key]: { attempt } });
        raise(key);
        const yours = alive(grant);
        if (yours) senders.set(key, grant);
        else dead();
        publish();
        return { attempt: record, yours, clears: clearOf(key), n };
      });
    },
    /** A held attempt taken by a gesture to complete it, from the holder: only with no sender, and a grant fresh and alive. No write. */
    claim: (key: string, grant: string, doc: string, attemptId: string) => {
      if (!fresh(grant, doc)) return Promise.resolve<Taken | Refused>({ refused: "spent" });
      const dead = () => void (grants.get(grant)!.dead = true);
      return admit<Taken>(async () => {
        if (!holds(doc)) return dead(), notHolder;
        if (!alive(grant)) return { refused: "cancelled" };
        const current = entries[key]?.attempt;
        if (!current || current.open.attemptId !== attemptId) return { refused: "gone" };
        if (senders.has(key)) return dead(), { attempt: current.open, yours: false, n };
        senders.set(key, grant);
        publish();
        return { attempt: current.open, yours: true, n };
      });
    },
    /**
     * The sender's end: `done` removes the attempt (the draft was emptied by `begin`); any other
     * outcome is stored as its last known state. Only the live grant that is the sender, from its own
     * document, the holder; then spent.
     */
    finish: (grant: string, outcome: Finish, doc?: string) =>
      admit<{ ok: true }>(async (gen) => {
        const key = [...senders].find(([, g]) => g === grant)?.[0];
        if (key === undefined || !alive(grant) || (doc !== undefined && (grants.get(grant)?.doc !== doc || !holds(doc)))) return { refused: "notSender" };
        const current = entries[key]!;
        const next = { ...entries };
        if (outcome.kind === "done") {
          if (current.draft) next[key] = { draft: current.draft };
          else delete next[key];
        } else {
          const record = { ...current.attempt!.open, state: outcome };
          next[key] = { ...current, attempt: { sealed: await sealRecord(record), open: record } };
        }
        await commit(gen, next);
        senders.delete(key);
        grants.get(grant)!.dead = true;
        publish();
        return { ok: true as const };
      }),
    /**
     * A held attempt with no sender let go, from the holder: `to: "draft"` («Nuovo tentativo») only
     * while the typed draft is empty, the attempt's editable content becoming the typed draft in the same
     * write and the key's clear number raised, both in its answer; `to: "nothing"` («Dimentica»), the
     * typed draft as it is.
     */
    forget: (key: string, attemptId: string, to: "draft" | "nothing", doc?: string) =>
      admit<{ draft?: unknown; clears?: number; n: number }>(async (gen) => {
        if (!holds(doc)) return notHolder;
        const current = entries[key];
        if (!current?.attempt || current.attempt.open.attemptId !== attemptId) return { refused: "gone" };
        if (senders.has(key)) return { refused: "sending" };
        const next = { ...entries };
        if (to === "draft") {
          if (current.draft) return { refused: "draftNotEmpty" };
          const draft = draftOf(current.attempt.open.content);
          next[key] = { draft: { sealed: (await sealer.seal(JSON.stringify(draft))).toString("base64"), at: now(), open: draft } };
          await commit(gen, next);
          raise(key);
          publish();
          return { draft, clears: clearOf(key), n };
        }
        if (current.draft) next[key] = { draft: current.draft };
        else delete next[key];
        await commit(gen, next);
        publish();
        return { n };
      }),
    /** A document gone (reloaded, navigated, destroyed, crashed): every grant it made is dead; it holds the drafts no more. */
    pageGone: (doc: string) => {
      goneDocs.add(doc);
      order.delete(doc);
      if (holder === doc) holder = undefined;
      for (const known of grants.values()) if (known.doc === doc) known.dead = true;
      dropSenders((g) => grants.get(g)?.doc === doc);
    },
    /**
     * «Ricomincia da vuoto…», the holder's gesture after a warning that the messages to verify on this
     * Mac are lost: taken in the order it arrives, within the deadline from its arrival, admitted only
     * while the store is unavailable for the reason AND the incarnation the caller saw, and only for a
     * file that cannot be read or does not open. The file is moved aside as it is (never read nor
     * rewritten) under a name never used before, and the store opens empty; the caller then reads. A
     * second reset, or one that arrives after the store opened, is refused and does nothing.
     */
    reset: (seen?: { reason?: string; incarnation?: number }, doc?: string): Promise<{ ok: true } | Refused> =>
      admit<{ ok: true }>(
        async (gen) => {
          if (!holds(doc)) return notHolder;
          if (status !== "unavailable") return { refused: "notUnavailable" };
          if (!reason || !RESETTABLE.has(reason)) return { refused: reason ?? "unavailable" };
          if (!seen || seen.reason !== reason || seen.incarnation !== incarnation) return { refused: "changed" };
          let target = join(folder, `${prefix}bozze-messe-da-parte-${now()}.json`);
          for (let i = 2; await exists(target); i++) target = join(folder, `${prefix}bozze-messe-da-parte-${now()}-${i}.json`);
          try {
            await rename(file, target);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") return { refused: "writeFailed" };
          }
          if (gen !== incarnation) throw new Error("fenced");
          incarnation++;
          entries = {};
          reason = undefined;
          status = "open";
          reading = Promise.resolve();
          log(`drafts: ${prefix + DRAFTS_FILE} set aside by the person, started again from empty`);
          publish();
          return { ok: true as const };
        },
        { whenUnavailable: true },
      ),
    /** What the pages render (the first read is started if it was not). */
    read: (): Snapshot => {
      void start();
      return snapshot();
    },
    subscribe: (listener: (snapshot: Snapshot) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** Whether a path is there (a name never used before is one that is not). */
async function exists(path: string) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** An attempt's content as a typed draft («Nuovo tentativo»): its text, its attachments, its references, its model. */
function draftOf(content: unknown) {
  const c = (content ?? {}) as { text?: string; attachments?: unknown[]; chats?: unknown[]; artifacts?: unknown[]; selection?: unknown; permissions?: unknown };
  return {
    text: c.text ?? "",
    files: c.attachments ?? [],
    ...(c.chats?.length ? { chats: c.chats } : {}),
    // Artefatti v3: the artifacts the message carried come back with it.
    ...(c.artifacts?.length ? { artifacts: c.artifacts } : {}),
    ...(c.selection ? { selection: c.selection } : {}),
    ...(c.permissions ? { permissions: c.permissions } : {}),
  };
}

/**
 * Whether the store stays shut in this helper now: a test installation in the background
 * (`apps/desktop/background.ts` `inBackground`, given by main.ts) may not reach the Keychain, so
 * nothing opens there, unless the seal is the mock key's (`draftsSealRoad`), which cannot.
 */
export const quietDrafts = (background: () => boolean) => () => background() && draftsSealRoad() !== "mock";

/**
 * Electron's safeStorage for the drafts, by the road `draftsSealRoad` says (secret-storage.ts): the
 * synchronous one with the mock key whenever `--use-mock-keychain`, the asynchronous OS store
 * otherwise; reached only once `available` said yes (the store opens nothing before it). With no
 * road (a shielded helper without the switch) sealing and opening throw: never the OS store, even
 * if a caller skipped `available` (the shield's reviewer, on 2c9541b6).
 */
export const electronSealer: Sealer = {
  available: () => draftsSealAvailable(),
  seal: async (text) => {
    const road = sealRoad();
    return road === "mock" ? safeStorage.encryptString(text) : safeStorage.encryptStringAsync(text);
  },
  open: async (sealed) => {
    const road = sealRoad();
    return road === "mock" ? safeStorage.decryptString(sealed) : (await safeStorage.decryptStringAsync(sealed)).result;
  },
};

/** The road to seal by now, or an error where there is none. */
function sealRoad(): "mock" | "keychain" {
  const road = draftsSealRoad();
  if (road === "none") throw new Error("drafts: no sealing here (a shielded helper without --use-mock-keychain)");
  return road;
}
