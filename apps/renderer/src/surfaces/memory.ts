import { subscribeLocale, t } from "../i18n";
import { returnLine } from "../attempt";
/**
 * What a surface keeps for when the shell closes it and opens it again: the composers'
 * drafts and where the reader was in a chat. A surface opened again is a new page, so
 * this is kept by the origin (localStorage), which every surface of a run shares.
 */
const DRAFT = "cadrega.surface.draft:",
  PLACE = "cadrega.surface.place:";

const read = <T>(key: string): T | undefined => {
  try {
    const value = localStorage.getItem(key);
    return value === null ? undefined : (JSON.parse(value) as T);
  } catch {
    return undefined;
  }
};
const write = (key: string, value: unknown): string | null | undefined => {
  try {
    const raw = JSON.stringify(value);
    if (raw === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
    return raw ?? null;
  } catch {
    // Full or refused: the draft then lasts as long as its page.
    return undefined;
  }
};

/**
 * The run a draft belongs to: the core's session, as a hash of its token (never the token).
 * Drafts last as long as the run, as the web build's do in its page; those of runs before
 * are let go when the first page of a new one reads them, so what was typed (a pasted
 * secret, too) does not stay on disk. Another Computer's page inside this Mac's window has a new
 * door secret at every start of its client (R1): its drafts are kept under the key its shell gives
 * it for the app's life instead (`draftsKey`), which opens nothing.
 */
const run = (() => {
  let token = "";
  try {
    token =
      (typeof window !== "undefined" && (window as { cadregaDesktop?: { draftsKey?: string | null } }).cadregaDesktop?.draftsKey) ||
      location.hash.slice(1) ||
      sessionStorage.getItem("cadrega-local-session") ||
      "";
  } catch {
    // No storage: drafts last as long as their page.
  }
  let hash = 0x811c9dc5;
  for (let i = 0; i < token.length; i++) hash = Math.imul(hash ^ token.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36) + ":";
})();

/**
 * Another Computer's page inside this Mac's window (P5, «la rete cade»): its chats' drafts are kept
 * on this Mac, sealed by its helper (apps/desktop/drafts-store.ts), read ONCE before the page mounts
 * (`loadKeptDrafts`) and never from or to Local Storage. Not here in time, or no secure store: the
 * drafts last as the page, nothing is written to disk, and that is said once (`keptDraftsNotice`).
 */
type Saved = { clears?: number; setAside?: number; tooLong?: boolean; failed?: boolean; stale?: boolean; notHolder?: boolean };
type DraftsBridge = {
  load(): Promise<{ state: "open"; drafts: Record<string, unknown>; clears?: Record<string, number>; setAside: number } | { state: "unavailable"; reason?: string }>;
  save(chat: string, draft: unknown, clears: number): Promise<Saved | undefined>;
};
const bridge = typeof window !== "undefined" ? (window as { cadregaDesktop?: { drafts?: DraftsBridge } }).cadregaDesktop?.drafts : undefined;
/**
 * THE FIELD'S CONTENT AND ITS CLEAR NUMBER ARE ONE FACT (stage 3, the cut, version 4.3): a field's draft
 * carries the clear number of the store's content it shows (`clear`), set only together with that
 * content, by an operation that makes the field show what the store holds: a read; this page's own
 * `begin` taking effect (the field emptied); the draft «Nuovo tentativo» gives back. Nothing else
 * carries or changes it (not a push, a `claim`, a `finish`, a save's answer). A save names the number
 * of its content; one the arbiter refuses for an older number means this page is out of step: it READS
 * again, its fields show what is stored, and it says so («Questa pagina era rimasta indietro…»).
 *
 * This map: the number of the page's copy for each key as the last such operation left it (a field
 * that starts empty, with no copy of the key, is based on it).
 */
const clears = new Map<string, number>();
/** This page's own `begin` emptied the key's draft, or «Nuovo tentativo» gave one back: its number. */
export function adoptClear(key: string, known: unknown) {
  if (typeof known === "number" && Number.isSafeInteger(known) && known >= 0) clears.set(key, known);
}
/** The clear number of the page's copy of a key (a field with no number of its own is based on it). */
export const clearNow = (key: string) => clears.get(key) ?? 0;
/** Whether this page holds its Computer's typed drafts (version 4.2: the composer surface's that read them). */
export const holdsDrafts = () => !!bridge && toDisk;
/** A draft as the store keeps it: without the clear number the page keeps with it. */
const content = (draft: unknown) => {
  if (!draft || typeof draft !== "object") return draft;
  const { clear: _clear, ...rest } = draft as { clear?: unknown };
  return rest;
};
/** The page's drafts as JSON, by key (another Computer's page: in place of Local Storage). */
const onPage = new Map<string, string>();
let toDisk = false;
/**
 * Each time this page came to hold the drafts (an open read applied), numbered (version 5.3): a refusal
 * says the page does not hold them only for the acquisition it was made under; one asked before a
 * later acquisition changes nothing.
 */
let acquired = 0;
/** This page does not hold the drafts, as learnt by an answer to something asked under acquisition `under`. */
const notHolding = (under: number) => {
  if (under === acquired) toDisk = false;
};
let notice: { setAside: number; unavailable: boolean; late: boolean; tooLong?: boolean; limit?: boolean; outOfStep?: boolean; slow?: boolean } | null = null;
/** Told when a save had something to say (the page says it, ComposerSurface.tsx). */
let notify: (() => void) | undefined;
/**
 * The drafts whose last save did not keep them on this Mac: each lasts as its page, and its field
 * says so from that moment until a save of it goes (`UNSAVED_DRAFT_LINE`). The line goes ONLY when a
 * save of that draft is answered saved; every other answer leaves it or lights it: failed (the
 * store refused), too long to keep on disk (its one-time notice is said besides), or no answer. No
 * retry on a clock: the next save is the next change's, as for any draft.
 *
 * Declared limit: if the page closes while its last save is under way and that save then fails,
 * nobody can say it: at the next opening the last saved version comes back.
 *
 * Declared limit (stage 3, the conductor's, 23 November): when the composer's page starts to navigate
 * and does not, or a field is rebuilt while it is locked, a typed draft's saving or its unsaved line can
 * be wrong; nothing is sent and nothing is sent twice. No «saving» shown at
 * every key and no close held until the answer: one would flicker all the time, the other would
 * hold the page.
 */
const unsaved = new Set<string>();
export let UNSAVED_DRAFT_LINE = t("chat.memory.thisDraftIsntSavedOnThisMac");
/** Whether that draft's last save wrote nothing on this Mac (its field says so). */
export function keptDraftUnsaved(key: string): boolean {
  return unsaved.has(key);
}
export function onKeptDraftsNotice(listener: (() => void) | undefined) {
  notify = listener;
}

/** The most drafts kept on this Mac for one Computer (apps/desktop/drafts-store.ts `DRAFTS_LIMITS.entries`). */
const DRAFTS_KEPT = 200;

/**
 * How long a page waits for its first read before it MOUNTS anyway (version 5: the read is never given
 * up: its fields stay locked, and it is applied when it answers).
 */
const LOAD_WITHIN_MS = 2_000;
/** How long an answer of this Mac's store may take before one line says it has not answered yet. */
const SLOW_MS = 3_000;

/**
 * A LOCK DEFERS; IT NEVER DROPS AND IT NEVER LIES (stage 3, the page's lock). The reads of this page on
 * their way, COUNTED (by key, and of everything): a key's field is locked until EVERY read that took
 * its lock has been applied (surfaces/attempts.ts `isLocked`); a read's end lets go of its own count
 * only. A read of everything is also how this page comes to hold the drafts (`readToHold`): until
 * one of them has answered for this document, every field is locked.
 */
const reading = new Map<string, number>();
let readingAll = 0;
export const readLocked = (key: string) => readingAll > 0 || (reading.get(key) ?? 0) > 0;
function lockRead(key?: string) {
  if (key === undefined) readingAll++;
  else reading.set(key, (reading.get(key) ?? 0) + 1);
  locksChanged();
}
function unlockRead(key?: string) {
  if (key === undefined) readingAll = Math.max(0, readingAll - 1);
  else {
    const left = (reading.get(key) ?? 0) - 1;
    if (left > 0) reading.set(key, left);
    else reading.delete(key);
  }
  locksChanged();
}
const lockWatchers = new Set<() => void>();
/** Told when a read's lock is taken or let go (the fields draw it). */
export function onReadLocks(listener: () => void): () => void {
  lockWatchers.add(listener);
  return () => void lockWatchers.delete(listener);
}
const locksChanged = () => {
  for (const listener of [...lockWatchers]) listener();
};
const readAttempts = new Set<(n: number, attempts: Record<string, never>) => void>();
/** A read's attempts, with its number (surfaces/attempts.ts keeps the newest of everything it hears). */
export function onReadAttempts(listener: (n: number, attempts: Record<string, never>) => void): () => void {
  readAttempts.add(listener);
  return () => void readAttempts.delete(listener);
}
/** One line: this Mac's store has not answered yet (the field stays locked until it does). */
export function sayStoreSlow() {
  notice = { ...(notice ?? { setAside: 0, unavailable: false, late: false }), slow: true };
  notify?.();
}
type Read = { state: "open"; drafts: Record<string, unknown>; clears?: Record<string, number>; attempts?: Record<string, never>; n?: number; setAside: number } | { state: "unavailable"; reason?: string };
/** An answer that is a read of this Mac's store, and not something else (a refusal, nothing). */
const isOpen = (loaded: unknown): loaded is Extract<Read, { state: "open" }> =>
  (loaded as { state?: unknown } | null)?.state === "open" && typeof (loaded as { drafts?: unknown }).drafts === "object" && (loaded as { drafts?: unknown }).drafts !== null;
/** A read of this Mac's store, waited for as long as it takes; after `SLOW_MS`, the line. */
async function readStore(): Promise<Read> {
  const slow = setTimeout(sayStoreSlow, SLOW_MS);
  try {
    const loaded = await bridge!.load().catch((): Read => ({ state: "unavailable", reason: "ipc" }));
    if (isOpen(loaded)) return loaded;
    const reason = (loaded as { reason?: unknown; refused?: unknown } | null)?.reason ?? (loaded as { refused?: unknown } | null)?.refused;
    return { state: "unavailable", ...(typeof reason === "string" ? { reason } : {}) };
  } finally {
    clearTimeout(slow);
  }
}
/**
 * Refusals of a read that are about THIS DOCUMENT, not the store: its token ended (a navigation that
 * started and was abandoned: its preload says hello again at the next call), or the arbiter's first read
 * still under way. The page asks again; the fields stay locked meanwhile.
 */
const AGAIN = new Set(["notHolder", "document", "reading"]);
/**
 * The reasons this Mac's store offers «Ricomincia da vuoto…» for (apps/desktop/drafts-store.ts
 * `RESETTABLE`): the composer shows the store's card for them (AttemptRow.tsx `StoreUnopenable`), and
 * what a card shows is said there alone, not again in the page's line.
 */
export const RESETTABLE: ReadonlySet<string> = new Set(["unreadable", "unopenable"]);
/** How many times a read to hold the drafts is asked again before its answer stands (a side composer's page never holds them). */
const HOLD_TRIES = 3;
/**
 * A read to HOLD the drafts (version 5.1, «it never lies»): refused for this document, it is asked again
 * with a new hello, up to `HOLD_TRIES` times; only an open read makes this page the holder.
 */
async function readToHold(): Promise<Read> {
  for (let tries = 0; ; tries++) {
    const loaded = await readStore();
    if (loaded.state === "open" || tries >= HOLD_TRIES || !AGAIN.has(loaded.reason ?? "")) return loaded;
    if (loaded.reason === "reading") await new Promise((resolve) => setTimeout(resolve, 50 * (tries + 1)));
  }
}


/**
 * Another Computer's page: its first read of this Mac's sealed store. Every field is locked until THIS
 * page's own read has answered and been applied (a page answered «reading» enables nothing before);
 * past `within` the page mounts anyway (locked), and the read is applied when it answers (version 5:
 * never given up).
 */
export async function loadKeptDrafts(within = LOAD_WITHIN_MS): Promise<void> {
  if (!bridge) return;
  lockRead();
  const under = acquired;
  const applied = readToHold().then((loaded) => {
    if (loaded.state === "unavailable") {
      // Not holding: its fields take typing, and each SAYS it is not saved (`keptDraftUnsaved`). A page
      // that is not the composer surface's (version 4.2) is quiet about it otherwise; a store its card
      // says does not open is said by that card alone (`RESETTABLE`); any other reason is said once.
      notHolding(under);
      if (!AGAIN.has(loaded.reason ?? "") && !RESETTABLE.has(loaded.reason ?? "")) notice = { setAside: 0, unavailable: true, late: false };
    } else {
      const done = apply(loaded);
      if (loaded.setAside) notice = { setAside: loaded.setAside, unavailable: false, late: false };
      for (const listener of [...reloaded]) listener(done);
    }
  }).finally(() => {
    unlockRead();
    notify?.();
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([applied, new Promise<void>((resolve) => (timer = setTimeout(resolve, within)))]).finally(() => clearTimeout(timer));
}

/** What a read applied: each key it covered with the store's clear number, and the keys whose content it REPLACED. */
export type ReadApplied = { numbers: Record<string, number>; replaced: Set<string> };

/**
 * A read this page asks for (version 5.1), its key's field (`key`) or every field locked until the
 * answer is applied, and the answer applied to the keys it covers only:
 * - a save or a Return refused for an older clear number (`key`);
 * - a gesture refused because this page does not hold the drafts (no key): this page holds them from
 *   then on;
 * - after «Ricomincia da vuoto…» (no key): the store opens empty and this page holds it again.
 * A READ REPLACES A KEY'S CONTENT ONLY WHEN ITS CLEAR NUMBER HAS CHANGED (the store moved on: its text
 * went into an attempt, or «Nuovo tentativo» gave one back). Content of the SAME number is the person's,
 * unsent and never replaced: it stays, and this page, now holding the drafts, saves it again. For each
 * key an older read is never applied over a newer one. Null when the store could not be read.
 */
export async function reloadKeptDrafts({ key }: { key?: string } = {}): Promise<ReadApplied | null> {
  if (!bridge) return null;
  lockRead(key);
  const under = acquired;
  try {
    const loaded = key === undefined ? await readToHold() : await readStore();
    if (loaded.state !== "open") {
      // Not holding the drafts (refused for this document, or the store unavailable): from now on every
      // change of a field says it is not saved; the person's next gesture reads again (attempts.ts
      // `refused`). Unless this page came to hold them again since this read was asked.
      notHolding(under);
      return null;
    }
    const done = apply(loaded, key);
    for (const listener of [...reloaded]) listener(done);
    notify?.();
    return done;
  } finally {
    unlockRead(key);
  }
}
/**
 * The arbiter's number of the NEWEST FACT applied to each key on this page (version 5.1, the order is per
 * fact): a read applied to it, and this page's own receipts that changed its field (a `begin` that
 * emptied it, a «Nuovo tentativo» that gave its draft back). A read is applied to a key only if nothing
 * newer was applied to that key since the arbiter answered it (the numbers are the arbiter's, one
 * monotone count for reads and receipts).
 */
const factOf = new Map<string, number>();
/** A receipt of this page that changed a key's field, with the arbiter's number. */
export function noteFact(key: string, n: unknown) {
  if (typeof n === "number" && Number.isSafeInteger(n) && n > (factOf.get(key) ?? -1)) factOf.set(key, n);
}
/** The number of the newest fact applied to a key on this page (-1: none). */
export const factNow = (key: string) => factOf.get(key) ?? -1;
/** A read applied to the keys it covers: the page's copies, each draft WITH its clear number. */
function apply(loaded: Extract<Read, { state: "open" }>, key?: string): ReadApplied {
  const at = typeof loaded.n === "number" ? loaded.n : -1;
  if (at >= 0) for (const listener of [...readAttempts]) listener(at, loaded.attempts ?? {});
  const keys = key !== undefined ? [key] : [...new Set([...Object.keys(loaded.drafts), ...Object.keys(loaded.clears ?? {}), ...onPage.keys()])];
  const numbers: Record<string, number> = {};
  const replaced = new Set<string>();
  const again: Array<[string, unknown]> = [];
  for (const chat of keys) {
    if (at >= 0 && (factOf.get(chat) ?? -1) > at) continue;
    if (at >= 0) factOf.set(chat, at);
    const n = loaded.clears?.[chat] ?? 0;
    numbers[chat] = n;
    clears.set(chat, n);
    const mine = parsed(onPage.get(chat));
    const stored = loaded.drafts[chat];
    if (mine && (typeof mine.clear === "number" ? mine.clear : n) === n) {
      // The same number: the page's content is the person's, kept; saved again when it is not what is stored.
      if (JSON.stringify(content(mine)) !== JSON.stringify(stored ?? null) && !empty(mine)) again.push([chat, mine]);
      continue;
    }
    if (stored !== undefined) onPage.set(chat, JSON.stringify({ ...(stored as object), clear: n }));
    else onPage.delete(chat);
    observed.delete(chat);
    memoryOnly.delete(chat);
    unsaved.delete(chat);
    // The field now shows what is stored: no save answered before speaks for it.
    newest.set(chat, ++changes);
    replaced.add(chat);
  }
  toDisk = true;
  acquired++;
  for (const [chat, draft] of again) keptDrafts.save(chat, draft);
  return { numbers, replaced };
}
/**
 * A field after a read covering its key (version 5.1, one fact; Composer.tsx and the checks' field use
 * this one rule): null when the field keeps its content (the read did not cover its key, or the key's
 * clear number is still the field's); otherwise what is stored, with the store's number (its uploads in
 * progress kept), or an empty field of that number.
 */
export function fieldAfterRead<T extends { clear?: number; text?: string; files: Array<{ loading?: boolean }>; chats?: unknown[] }>(
  current: T,
  now: number | undefined,
  stored: T | undefined,
): T | null {
  if (now === undefined || current.clear === now) return null;
  const loading = current.files.filter((file) => file.loading);
  return stored
    ? ({ ...stored, files: [...(stored.files ?? []).map((file) => ({ ...file })), ...loading] } as T)
    : ({ ...current, text: "", files: loading, chats: [], modes: undefined, clear: now } as T);
}
const parsed = (raw: string | undefined) => {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw) as { clear?: unknown; text?: string; files?: unknown[] };
  } catch {
    return undefined;
  }
};
const reloaded = new Set<(applied: ReadApplied) => void>();
/**
 * Told when this page applied a read: for each key it covered, its fields show what is stored if that
 * key's content was replaced, or keep theirs if they are based on the same number.
 */
export function onKeptDraftsReloaded(listener: (applied: ReadApplied) => void): () => void {
  reloaded.add(listener);
  return () => void reloaded.delete(listener);
}

/** What a page loading its drafts has to say once (set aside, no secure store, not in time), then nothing. */
export function keptDraftsNotice(computer: string): string | null {
  const said = notice;
  notice = null;
  if (!said) return null;
  if (said.outOfStep) return returnLine("notHolder", computer);
  if (said.slow) return t("chat.memory.savingForOnThisMacHasntResponded", { computer });
  if (said.tooLong) return t("chat.memory.thisDraftIsTooLongToSave");
  if (said.limit) return t("chat.memory.thisMacKeepsUpToDraftsFor", { DRAFTS_KEPT, computer });
  if (said.late) return t("chat.memory.savedChatDraftsForDidntOpenIn", { computer });
  if (said.unavailable) return t("chat.memory.thisMacHasNoSecureStorageFor", { computer });
  return said.setAside === 1
    ? t("chat.memory.couldntOpenOneDraftForItsBeen", { computer })
    : t("chat.memory.couldntOpenDraftsForTheyveBeenSet", { setAside: said.setAside, computer });
}

/**
 * The field of `key` now shows what this Mac's store holds, by the store's own receipt (version 5.3): a
 * Return's begin emptied the slot and the field with it, or «Nuovo tentativo» gave the draft back. No
 * save answered before speaks for it, and its line goes.
 */
export function storeShows(key: string) {
  newest.set(key, ++changes);
  if (unsaved.delete(key)) notify?.();
}
/** A draft with nothing in it: let go on disk (sent or emptied). */
const empty = (draft: unknown) => {
  const d = draft as { text?: string; files?: unknown[]; chats?: unknown[]; modes?: unknown[]; artifacts?: unknown[] } | null;
  return !d || (!d.text && !d.files?.length && !d.chats?.length && !d.modes?.length && !d.artifacts?.length);
};

const memoryOnly = new Set<string>();
/**
 * Each change of a key's content on this page, numbered (version 5.2, «the lock never lies» for the
 * unsaved line): a save's answer speaks for the field only when it answers the NEWEST change of its key
 * (the content the field shows); an older save's success never puts out the line a newer change lit,
 * nor does its failure light the line for content saved since.
 */
let changes = 0;
const newest = new Map<string, number>();
// Each composer page remembers its own last observation of the existing storage slot.
const observed = new Map<string, string | null>();

/** The composers' drafts, by their key (a chat's id, "new", an image's edit). */
export const keptDrafts = {
  onShow<T extends { files: { loading?: boolean }[] }>(key: string, local?: T): T | undefined {
    if (memoryOnly.has(key)) return local;
    try {
      const raw = bridge ? onPage.get(key) ?? null : localStorage.getItem(DRAFT + run + key);
      observed.set(key, raw);
      if (raw === null) return undefined;
      // Uploads in progress belong to this field and are absent from its disk copy.
      if (local && JSON.stringify({ ...local, files: local.files.filter(file => !file.loading) }) === raw) return local;
      const stored: T = JSON.parse(raw);
      if (!Array.isArray(stored.files)) return local;
      if (local) stored.files.push(...local.files.filter(file => file.loading));
      return stored;
    } catch { return local; }
  },
  all<T>(): [string, T][] {
    const found: [string, T][] = [],
      stale: string[] = [];
    if (bridge) {
      for (const [key, raw] of onPage) {
        try {
          found.push([key, JSON.parse(raw) as T]);
        } catch {
          // Not a draft: none.
        }
      }
      return found;
    }
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(DRAFT)) continue;
        if (!key.startsWith(DRAFT + run)) stale.push(key);
        else {
          const draft = read<T>(key);
          if (draft) found.push([key.slice(DRAFT.length + run.length), draft]);
        }
      }
      for (const key of stale) localStorage.removeItem(key);
    } catch {
      // No storage: nothing kept.
    }
    return found;
  },
  /** A parked upload completes in its own field. Publish its files only while
   * storage still has the portable copy that field last loaded or saved. */
  saveUpload(key: string, draft: unknown, cleared?: false) {
    try {
      if ((bridge ? onPage.get(key) ?? null : localStorage.getItem(DRAFT + run + key)) !== (observed.get(key) ?? null)) return;
    } catch { return; }
    this.save(key, draft, cleared);
  },
  /**
   * Another Computer's page (stage 3) saves to this Mac only as the direct consequence of the person's
   * change in a field, naming the clear number its content carries (version 4.3: `draft.clear`, the
   * page copy's when it has none). `cleared: false`: the page's own copy only (a change the person did
   * not make there: a model that followed the chat, a field emptied by its send, a draft the arbiter
   * already holds), nothing sent to this Mac. Every other page as before.
   */
  save(key: string, draft: unknown, cleared?: false) {
    if (bridge) {
      // Another Computer's page: on the page, and on this Mac's sealed store once it was read whole.
      const raw = JSON.stringify(draft) ?? null;
      if (raw === null) onPage.delete(key);
      else onPage.set(key, raw);
      observed.set(key, raw);
      memoryOnly.delete(key);
      // Not the person's change of the content (a model that followed the chat, the page's copy of what
      // the store now holds): the page's copy only. It takes no content number and leaves the line as
      // it is (version 5.3); what the store's own receipts made the field show is stated by them
      // (`storeShows`).
      if (cleared === false) return;
      if (!toDisk) {
        // Not holding the drafts (version 5.1, «it never lies»): nothing goes to this Mac, and the field
        // says so from this change on (its unsaved line), not in silence; an emptying too (version 5.3:
        // a deletion not written is as unsaved as text).
        newest.set(key, ++changes);
        if (!unsaved.has(key)) {
          unsaved.add(key);
          notify?.();
        }
        return;
      }
      {
        const mine = ++changes;
        const under = acquired;
        newest.set(key, mine);
        const current = () => newest.get(key) === mine;
        const heard = (saved: Saved | undefined) => {
          // Made on content of an older clear number: this page is out of step. It reads again (its fields
          // then show what is stored, each with its number) and says so; it never keeps that content.
          if (saved?.stale) {
            void reloadKeptDrafts({ key }).then((read) => {
              if (!read) return;
              notice = { setAside: 0, unavailable: false, late: false, outOfStep: true };
              notify?.();
            });
            return;
          }
          // Refused because this document does not hold the drafts (its token ended, or another document of
          // its surface read them since): the line lights, and every later change says it is not saved
          // until a read makes this page hold them again (the person's next gesture: attempts.ts
          // `refused`; then the content of the same number is saved again, `apply`). Never a read on its
          // own here: it would take the drafts from the document that read them last.
          if (saved?.notHolder) {
            notHolding(under);
            if (current() && !unsaved.has(key)) {
              unsaved.add(key);
              notify?.();
            }
            return;
          }
          // Saved is the one answer that ends the line: failed, too long or no answer leave it or light it;
          // only the answer of the key's newest change (the content shown) speaks for the line.
          const kept = !!saved && !saved.failed && !saved.tooLong;
          const turned = current() && kept === unsaved.has(key);
          if (turned) {
            if (kept) unsaved.delete(key);
            else unsaved.add(key);
          }
          if (saved?.setAside || saved?.tooLong) notice = { setAside: 0, unavailable: false, late: false, tooLong: !!saved.tooLong, limit: !!saved.setAside };
          if (turned || saved?.setAside || saved?.tooLong) notify?.();
        };
        const based = (draft as { clear?: unknown } | null)?.clear;
        void bridge.save(key, empty(draft) ? null : content(draft), typeof based === "number" ? based : clearNow(key)).then(heard, () => heard(undefined));
      }
      return;
    }
    const raw = write(DRAFT + run + key, draft);
    if (raw !== undefined) {
      observed.set(key, raw);
      memoryOnly.delete(key);
    } else memoryOnly.add(key);
  },
};

/** The row at the top of a chat's timeline and how far past its top it was scrolled; none at the end. */
export type TimelinePlace = { row: string; offset: number } | null;
export const keptPlace = {
  get: (conversationId: string): TimelinePlace => read<TimelinePlace>(PLACE + conversationId) ?? null,
  set: (conversationId: string, place: TimelinePlace) => write(PLACE + conversationId, place ?? undefined) !== undefined,
};

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  UNSAVED_DRAFT_LINE = t("chat.memory.thisDraftIsntSavedOnThisMac");
});
