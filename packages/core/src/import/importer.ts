import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve, sep } from "node:path";
import {
  attachmentMetadata,
  importRef,
  importSelectionSchema,
  instanceId,
  type Conversation,
  type Event,
  type ForkProviderSeed,
  type ImportFolder,
  type ImportJob,
  type ImportListResult,
  type ImportPlan,
  type ImportResult,
  type ImportSelection,
  type ImportSourceId,
  type ImportState,
  type ImportThread,
  type SavedEvent,
  type Session,
  type Turn,
} from "@cadrega/contracts";
import { TurnEmitter, type MediaSink, type ProviderContext } from "../../../providers/src/types";
import { derived, derivedUuid, type ImportSource, type KnownLanes, type ReadReport, type SourceThread, type SourceTurn } from "./source";
import { t } from "@cadrega/i18n";
import { ImportProblem, explain } from "./problem";

/** What the importer needs of the engine: it writes nothing anywhere else. */
export interface ImportHost {
  conversations(): Conversation[];
  get(id: string): Conversation | undefined;
  /** Saves a chat as the engine does (`conversation` event, sidebar). */
  save(conversation: Conversation): Promise<void>;
  /**
   * Writes history straight to the journal, in one transaction, and tells the windows
   * reading the chat. With `conversation`, the chat is saved in that same transaction:
   * an import's checkpoint is never apart from what it says is written. If the write
   * fails, the host's copy of the chat is what the journal holds.
   */
  append(events: Event[], conversation?: Conversation): Promise<SavedEvent[]>;
  /** Writes one event through the engine's own queue (a session binding). */
  persist(event: Event): Promise<void>;
  /** Into the archive, or (with `false`) out of it. */
  archive(conversationId: string, archived?: boolean): Promise<void>;
  /** A chat's turns, the latest last (at most 100). */
  turns(conversationId: string): Promise<Turn[]>;
  /** A turn of the chat is at work: an update of its history waits. */
  busy?(conversationId: string): boolean;
  /**
   * The sub-agents the chat already shows, by their native thread: a resumed import names them
   * the same. Without the activations of `exceptRun`: a part being resumed knows what came before it.
   * All of them, however many: an agent started long ago may still be at work.
   */
  lanes?(conversationId: string, exceptRun?: string): Promise<KnownLanes>;
  /** Native sessions Cadrega's own chats use: their thread ids, and whose they are. */
  boundSessions(): Promise<Map<string, string>>;
  media?: MediaSink;
  /** The Codex homes and the accounts that use them. */
  homes(): { path: string; label: string; instanceId?: string }[];
  /** A native fork of a thread up to a turn, as Cadrega's forks make (packages/providers/src/fork.ts). */
  nativeFork?(seed: ForkProviderSeed, cwd: string): Promise<string>;
}

/** A chunk's size; smaller only in the smoke that kills an import inside a sub-agent's work. */
const STEP_BYTES = Number(process.env.CADREGA_IMPORT_STEP_BYTES) > 0 ? Number(process.env.CADREGA_IMPORT_STEP_BYTES) : 2_000_000;
/**
 * A batch larger than this brings its old chats archived: two thousand threads
 * would put ninety projects and fifteen hundred chats in the sidebar at once.
 * They stay in Settings › Archived chats, in the search and in the history CLI.
 */
const LARGE_BATCH = 20;
const ARCHIVE_IDLE_MS = 14 * 86_400_000;
/** What a quit cut goes on this long after the start. */
const RESUME_AFTER_MS = 10_000;
/**
 * The plan's estimate (docs/import.md, «Il piano»), measured on real threads (2,052 chats) and on
 * synthetic homes of many small ones: a chat costs at least its own rows (DB_PER_CHAT, MS_PER_CHAT);
 * one of many small records about what they hold (DB_PER_RECORD, MS_PER_RECORD); one of large outputs,
 * cut, a fraction of its uncompressed bytes (DB_PER_RAW_BYTE, RAW_MB_PER_S). The largest of the three.
 */
const DB_PER_CHAT = 14_000;
const DB_PER_RECORD = 1_700;
const DB_PER_RAW_BYTE = 0.34;
const MS_PER_CHAT = 4;
const MS_PER_RECORD = 0.22;
/** Uncompressed rollout megabytes read and written a second, until this machine's own pace is measured. */
const RAW_MB_PER_S = 39;

/** An imported turn's id: 64 hex characters, as a fork's copied turns, so Usage counts it where it ran (the source app). */
export const importedTurnId = (source: string, thread: string, turn: string) => derived("import", source, thread, turn);
const isImportedTurn = (id: string) => id.length === 64 && !id.includes("-");

type Queued = { source: ImportSourceId; threadId: string; home?: string };
interface StoredJob extends ImportJob {
  queue: Queued[];
  /** The threads that failed: «Riprendi» puts them back in the queue. */
  failedQueue: Queued[];
}

/**
 * Brings other apps' threads into Cadrega as chats (docs/import.md): their
 * history written in the journal as real turns, in steps; their folder as
 * their project, or remembered until a project is made for it; a batch that
 * survives a restart; and the first Codex turn of an imported chat forked
 * from the thread natively, without touching the original.
 */
export class Importer {
  private sources: Map<ImportSourceId, ImportSource>;
  private job: StoredJob | null = null;
  private running?: Promise<void>;
  /** A start under way, taken before its first await. */
  private starting = false;
  private saving: Promise<unknown> = Promise.resolve();
  private stopping = false;
  private lock: Promise<unknown> = Promise.resolve();
  private settings = { nativeFork: true };
  private bound?: { at: number; map: Map<string, string> };
  private closed = false;
  private resumeTimer?: NodeJS.Timeout;
  /** When what a quit cut goes on, while it waits after the start. */
  private resumesAt?: number;
  /** Measured pace of the last imports: raw megabytes a second. */
  private pace: number[] = [];

  constructor(
    private host: ImportHost,
    sources: ImportSource[],
    private root: string,
  ) {
    this.sources = new Map(sources.map((s) => [s.id, s]));
  }

  /**
   * Reads the batch and the setting. A batch a quit cut goes on a little after the
   * start; one the person stopped («Ferma») stays stopped until «Riprendi», and so do
   * the chats of its queue. A single import a quit cut goes on by itself.
   */
  async start() {
    await mkdir(this.root, { recursive: true });
    this.settings = { ...this.settings, ...(await readJson(join(this.root, "settings.json"))) };
    const stored = (await readJson(join(this.root, "job.json"))) as StoredJob | null;
    this.job = stored ? { ...stored, failedQueue: stored.failedQueue ?? [] } : null;
    const job = this.job;
    if (job) {
      // The thread under way is the one the queue takes up first, or none: a name the file kept
      // from before (a build that saved it late) is not trusted. Its turns are its chat's.
      const first = job.queue[0];
      const chat = first ? this.queuedChat(first) : undefined;
      if (first && job.current?.threadId === first.threadId) job.current = { ...job.current, turns: chat?.imported?.turns ?? 0 };
      else if (first && chat?.imported?.state === "importing") job.current = { threadId: first.threadId, title: chat.title, turns: chat.imported.turns };
      else delete job.current;
    }
    const queued = new Set([...(job?.queue ?? []), ...(job?.failedQueue ?? [])].map((q) => q.threadId));
    if (job?.current) queued.add(job.current.threadId);
    const importing = this.host.conversations().filter((c) => c.imported?.state === "importing");
    // A thread imported again from scratch that a quit cut is not the thread's chat yet: it goes on
    // by its own id, and takes the old chat's place once whole (if the old chat may still be replaced).
    const pending = importing.filter((c) => this.pending(c));
    const unfinished = importing.filter((c) => !this.pending(c) && !(job && job.state !== "done" && queued.has(c.imported!.threadId)));
    const later: (() => void)[] = [];
    if (job && job.state === "stopping") job.state = "stopped";
    if (job && job.state === "running") later.push(() => this.run());
    // One thread whose import a quit cut: it goes on from the last turn it wrote.
    for (const c of unfinished) later.push(() => void this.importThread(c.imported!.source, c.imported!.threadId, undefined, undefined, c.imported!.home).catch(() => {}));
    for (const c of pending) later.push(() => void this.importThread(c.imported!.source, c.imported!.threadId, undefined, undefined, c.imported!.home, false, c.id).catch(() => {}));
    if (later.length) {
      // A little after the start, not at once: an import that broke the app would otherwise break
      // it again at every start, before the person could see it and press «Ferma».
      this.resumesAt = Date.now() + RESUME_AFTER_MS;
      this.resumeTimer = setTimeout(() => {
        this.resumesAt = undefined;
        later.forEach((go) => go());
      }, RESUME_AFTER_MS);
      this.resumeTimer.unref?.();
    }
  }

  async close() {
    this.closed = true;
    clearTimeout(this.resumeTimer);
    await this.running?.catch(() => {});
    await this.lock.catch(() => {});
  }

  private source(id: ImportSourceId = "codex") {
    const source = this.sources.get(id);
    if (!source) throw new ImportProblem(t("core.import.noSource", { id }));
    return source;
  }

  /* ------------------------------------------------------------------ list */

  private async boundSessions() {
    if (!this.bound || Date.now() - this.bound.at > 30_000) this.bound = { at: Date.now(), map: await this.host.boundSessions() };
    return this.bound.map;
  }

  /** The chats imported from a source, by home and thread: the same id may be in two homes. */
  private importedChats(source: ImportSourceId) {
    const map = new Map<string, Conversation>();
    for (const c of this.host.conversations()) {
      const imp = c.imported;
      if (imp?.source !== source || imp.replacedBy || this.pending(c)) continue;
      map.set(chatKey(imp.home, imp.threadId), c);
    }
    return map;
  }

  /**
   * Imported again from scratch and not yet in the place of the chat it replaces: while it is
   * written, and for good if it never became whole, the thread's chat is still that one.
   */
  private pending(c: Conversation) {
    const replaces = c.imported?.replaces;
    if (!replaces) return false;
    const old = this.host.get(replaces);
    return !!old && old.imported?.replacedBy !== c.id;
  }

  /**
   * Where a thread stands for Cadrega, and why, in the person's words: true for this thread and
   * its chat. A chat that takes nothing more from its thread (it changed in Codex, or the chat went
   * on here with turns of the person's own) is imported, never «to update»: a batch would do nothing.
   */
  private standing(thread: SourceThread, imported: Map<string, Conversation>, bound: Map<string, string>, titles: Map<string, string>, own: Set<string>): Pick<ImportThread, "state" | "reason" | "conversationId" | "changed" | "fresh"> {
    const chat = imported.get(chatKey(thread.home, thread.id));
    if (chat) {
      const imp = chat.imported!;
      const mine = own.has(chat.id);
      if (imp.changed) {
        const busy = !mine && !!this.host.busy?.(chat.id);
        return { state: "imported", conversationId: chat.id, changed: true, fresh: !mine && !busy, reason: `${CHANGED} ${mine ? OWN_WAY : busy ? BUSY_WAY : FRESH_WAY}` };
      }
      const wentOn = thread.updatedAt > (imp.updatedAt ?? 0) + 1000;
      if (mine) return { state: "imported", conversationId: chat.id, ...(wentOn ? { reason: CONTINUED } : {}) };
      if (imp.state === "failed")
        return { state: "behind", conversationId: chat.id, reason: `L'importazione si è fermata: ${period(imp.error ?? "per un errore")} Importandola di nuovo riprende da dove era arrivata.` };
      if (wentOn && imp.state === "ready") return { state: "behind", reason: "Già importata; il thread è andato avanti da allora: importandola di nuovo arrivano i turni nuovi.", conversationId: chat.id };
      return { state: "imported", conversationId: chat.id, ...(imp.state === "importing" ? { reason: "Importazione in corso o interrotta: riprende da dove era arrivata." } : {}) };
    }
    const owner = bound.get(thread.id);
    if (owner) return { state: "cadrega", reason: "È la sessione di una chat di Cadrega: è già qui.", conversationId: owner };
    switch (thread.kind) {
      case "subagent":
        return { state: "unavailable", reason: `È il lavoro di un sotto-agente${thread.parentId && titles.get(thread.parentId) ? ` di «${titles.get(thread.parentId)}»` : ""}: arriva con la chat che lo ha avviato.` };
      case "review":
        return { state: "unavailable", reason: "È una revisione automatica di Codex, non una chat." };
      case "empty":
        return { state: "unavailable", reason: "È vuota: nessun messaggio." };
      case "missing":
        return { state: "unavailable", reason: "Codex la elenca ancora, ma i suoi file non sono più su questo computer." };
    }
    return thread.ownOrigin ? { state: "new", reason: OWN_ORIGIN } : { state: "new" };
  }

  /**
   * The chats among these that have turns of the person's own: asked only of those whose thread
   * changed or went on, where it decides what the row says. A native turn of its own marks it at once.
   */
  private async withOwnTurns(threads: SourceThread[], imported: Map<string, Conversation>) {
    const own = new Set<string>();
    const ask: Conversation[] = [];
    for (const t of threads) {
      const chat = imported.get(chatKey(t.home, t.id));
      const imp = chat?.imported;
      if (!chat || !imp || imp.state === "importing") continue;
      if (!imp.changed && !(t.updatedAt > (imp.updatedAt ?? 0) + 1000)) continue;
      if (imp.native) own.add(chat.id);
      else ask.push(chat);
    }
    await Promise.all(ask.map(async (c) => ((await this.host.turns(c.id)).some((t) => !isImportedTurn(t.id)) ? own.add(c.id) : undefined)));
    return own;
  }

  async list(cmd: { source?: ImportSourceId; search?: string; folder?: string; state?: ImportState | "all"; subagents?: boolean; offset?: number; limit?: number; refresh?: boolean }): Promise<ImportListResult> {
    const source = this.source(cmd.source);
    const listing = await source.list(cmd.refresh).catch((error) => {
      const { reason, detail } = explain(error, "Cadrega non è riuscita a leggere le cartelle di Codex di questo computer.");
      throw new ImportProblem(reason, detail);
    });
    const [bound, imported] = [await this.boundSessions(), this.importedChats(source.id)];
    const own = await this.withOwnTurns(listing.threads, imported);
    const homes = new Map(this.host.homes().map((h) => [resolve(h.path), h]));
    const titles = new Map(listing.threads.map((t) => [t.id, t.title]));
    const folderExists = await existing(listing.threads.map((t) => t.folder));
    const all = listing.threads.map((t): ImportThread => {
      const home = homes.get(resolve(t.home));
      return {
        source: source.id,
        id: t.id,
        title: t.title,
        folder: t.folder,
        folderExists: !!t.folder && folderExists.has(t.folder),
        ...(t.branch ? { branch: t.branch } : {}),
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        bytes: t.bytes,
        origin: t.origin,
        home: { path: t.home, label: home?.label ?? t.home, ...(home?.instanceId ? { instanceId: home.instanceId } : {}) },
        archived: t.archived,
        ...(t.parentId ? { parentId: t.parentId } : {}),
        ...this.standing(t, imported, bound, titles, own),
      };
    });
    const visible = cmd.subagents ? all : all.filter((t) => !t.parentId || t.state !== "unavailable");
    const words = (cmd.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    const matched = visible.filter(
      (t) =>
        (cmd.folder === undefined || (t.folder ?? "") === cmd.folder) &&
        words.every((w) => `${t.title} ${t.folder ?? ""} ${t.id} ${t.origin}`.toLowerCase().includes(w)),
    );
    const counts = { new: 0, imported: 0, behind: 0, cadrega: 0, unavailable: 0 } as Record<ImportState, number>;
    let importable = 0,
      ownOrigin = 0;
    for (const t of matched) {
      counts[t.state]++;
      if (takenByAll(t)) importable++;
      else if (t.reason === OWN_ORIGIN) ownOrigin++;
    }
    const byState = cmd.state && cmd.state !== "all" ? matched.filter((t) => t.state === cmd.state) : matched;
    const folders = new Map<string, ImportFolder>();
    for (const t of byState) {
      const key = t.folder ?? "";
      const f = folders.get(key) ?? { folder: t.folder, exists: t.folderExists, total: 0, ready: 0 };
      f.total++;
      if (takenByAll(t)) f.ready++;
      folders.set(key, f);
    }
    const offset = cmd.offset ?? 0;
    return {
      threads: byState.slice(offset, offset + (cmd.limit ?? 100)),
      total: byState.length,
      counts,
      importable,
      leftOut: ownOrigin ? [{ reason: LEFT_OUT_OWN_ORIGIN, threads: ownOrigin }] : [],
      folders: [...folders.values()].sort((a, b) => b.total - a.total),
      readAt: listing.readAt,
      readMs: listing.readMs,
      homes: listing.homes,
      searched: listing.searched,
    };
  }

  /** The threads a selection names, with what each would become. */
  private async select(selection: ImportSelection) {
    const parsed = importSelectionSchema.parse(selection);
    const listed = await this.list({ source: parsed.source, search: parsed.search, folder: parsed.folder, limit: 100_000, subagents: !!parsed.threads });
    const wanted = parsed.threads ? new Set(parsed.threads) : null;
    const chosen = listed.threads.filter((t) => (wanted ? wanted.has(t.id) : parsed.all));
    const take: ImportThread[] = [];
    const skipped = new Map<string, number>();
    const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);
    for (const t of chosen) {
      if (t.state === "new" || t.state === "behind") {
        // «All» leaves out what Cadrega itself made (its smokes, its old data folders); a list names them on purpose.
        if (!wanted && !takenByAll(t)) skip(LEFT_OUT_OWN_ORIGIN);
        else take.push(t);
      } else if (t.changed) skip("Il thread è cambiato in Codex: si importa di nuovo da capo, una per una, dove si può.");
      else if (t.reason === CONTINUED) skip("Continuate qui con turni tuoi: i turni nuovi dei loro thread restano in Codex.");
      else if (t.state === "imported") skip("Già importate.");
      else if (t.state === "cadrega") skip("Già chat di Cadrega.");
      else skip(t.reason ?? "Non importabili.");
    }
    return { source: parsed.source, take, skipped };
  }

  async plan(selection: ImportSelection): Promise<ImportPlan> {
    const { take, skipped } = await this.select(selection);
    const projects = new Map<string, number>();
    let projectless = 0,
      bytes = 0,
      ms = 0,
      updates = 0,
      archived = 0;
    const source = this.source(importSelectionSchema.parse(selection).source);
    const listing = await source.list();
    const raw = new Map(listing.threads.map((t) => [chatKey(t.home, t.id), t.rawBytes]));
    // How many records a new thread has, where that is cheap to know: the floor of one made of many small ones.
    const records = await Promise.all(take.map((t) => (t.state === "new" && source.records ? source.records(t.id, t.home.path) : undefined)));
    const pace = this.paceMbPerS();
    for (const [i, t] of take.entries()) {
      if (t.state === "behind") updates++;
      else if (t.folderExists) projects.set(t.folder!, (projects.get(t.folder!) ?? 0) + 1);
      else projectless++;
      if (t.archived || (take.length > LARGE_BATCH && t.state === "new" && t.updatedAt < Date.now() - ARCHIVE_IDLE_MS)) archived++;
      const size = raw.get(chatKey(t.home.path, t.id)) ?? t.bytes;
      const byRaw = (size / 1e6 / pace) * 1000;
      if (t.state === "behind") {
        // What an update brings is what the thread gained, unknown here: at most the whole thread.
        bytes += size * DB_PER_RAW_BYTE;
        ms += byRaw;
        continue;
      }
      // A new chat costs at least a chat's own rows, and a long one what its records or its bytes hold:
      // many small records (rows of a few KB each) or large outputs (cut, so a fraction of their bytes).
      const n = records[i] ?? 0;
      bytes += Math.max(DB_PER_CHAT, size * DB_PER_RAW_BYTE, n * DB_PER_RECORD);
      ms += Math.max(MS_PER_CHAT, byRaw, n * MS_PER_RECORD);
    }
    return {
      threads: take.length,
      projects: [...projects].map(([folder, chats]) => ({ folder, chats })).sort((a, b) => b.chats - a.chats),
      projectless,
      updates,
      skipped: [...skipped].map(([reason, threads]) => ({ reason, threads })),
      bytes: Math.round(bytes),
      ms: Math.round(ms),
      estimate: "Spazio e tempo sono stime: dipendono da quanti messaggi, comandi e immagini ha ogni chat, che si sa solo importandola.",
      archived,
    };
  }

  private paceMbPerS() {
    return this.pace.length ? this.pace.reduce((a, b) => a + b, 0) / this.pace.length : RAW_MB_PER_S;
  }

  /* --------------------------------------------------------------- import */

  /** One thread by its link or id: imported, or brought up to date. Waits up to `waitMs`; past it, the import goes on by itself. */
  async importRef(ref: string, waitMs = 20_000, fresh = false): Promise<ImportResult & { state: "ready" | "importing" }> {
    const parsed = importRef(ref);
    if (!parsed) throw new ImportProblem(t("core.import.notACodexLink"));
    const source = this.source(parsed.source);
    const thread = await source.thread(parsed.id).catch((error) => {
      const { reason, detail } = explain(error, "Cadrega non è riuscita a leggere le cartelle di Codex di questo computer.");
      throw new ImportProblem(reason, detail);
    });
    if (!thread) throw new ImportProblem(t("core.import.threadMissing"));
    const listed = await this.list({ source: source.id, search: thread.id, limit: 5, subagents: true });
    const row = listed.threads.find((t) => t.id === thread.id && t.home.path === thread.home);
    if (row?.state === "cadrega") return { conversationId: row.conversationId!, outcome: "unchanged", turns: 0, items: 0, title: thread.title, note: row.reason, state: "ready" };
    // An empty-looking thread is tried all the same: its rollout has the last word.
    if (row?.state === "unavailable" && thread.kind !== "empty") throw new ImportProblem(row.reason ?? t("core.import.cannotImport"));
    let created: string | undefined;
    const work = this.importThread(source.id, thread.id, (id) => (created = id), undefined, thread.home, fresh);
    const outcome = await Promise.race([work.then((r) => ({ done: r })), delay(waitMs).then(() => null)]);
    if (outcome) return { ...outcome.done, state: "ready" };
    void work.catch(() => {});
    const chat = created ? this.host.get(created) : undefined;
    return {
      conversationId: created ?? "",
      outcome: "created",
      turns: chat?.imported?.turns ?? 0,
      items: 0,
      title: thread.title,
      note: "L'importazione continua da sola: la chat si riempie mentre la storia viene scritta.",
      state: "importing",
    };
  }

  /** One thread, under the lock: one import writes at a time. */
  importThread(sourceId: ImportSourceId, threadId: string, created?: (conversationId: string) => void, archiveBefore?: number, home?: string, fresh = false, pending?: string): Promise<ImportResult> {
    const work = this.lock.then(async () => {
      try {
        const source = this.source(sourceId);
        const thread = await source.thread(threadId, home);
        if (!thread) throw new ImportProblem(t("core.import.threadGone"));
        return await this.write(source, thread, created, archiveBefore, fresh, pending);
      } catch (error) {
        // Whatever stopped it, the person reads the import's own sentence.
        const { reason, detail } = explain(error);
        throw new ImportProblem(reason, detail);
      }
    });
    this.lock = work.catch(() => {});
    return work;
  }

  private chatOf(source: ImportSourceId, thread: SourceThread) {
    return this.importedChats(source).get(chatKey(thread.home, thread.id)) ?? null;
  }

  /** With `pending`, that chat: an import from scratch a quit cut, which goes on and then takes the old chat's place. */
  private async write(source: ImportSource, thread: SourceThread, created?: (conversationId: string) => void, archiveBefore?: number, fresh = false, pending?: string): Promise<ImportResult> {
    // A batch's own thread stops with the batch; a quit stops any.
    const inBatch = this.job?.current?.threadId === thread.id;
    const halted = () => this.closed || (this.stopping && inBatch);
    const started = performance.now();
    const resumed = pending ? this.host.get(pending) : undefined;
    let chat = resumed && this.pending(resumed) ? resumed : this.chatOf(source.id, thread);
    let made = false;
    /** Imported again from scratch: the chat the new one replaces, once it is whole. */
    let replaced: Conversation | null = chat && chat === resumed ? this.host.get(chat.imported!.replaces!)! : null;
    if (chat && fresh) {
      await this.replaceable(chat);
      replaced = chat;
      chat = null;
    }
    if (chat?.imported!.changed) {
      created?.(chat.id);
      // What happened, and the way out that is true for this chat now.
      const own = !!chat.imported!.native || (await this.host.turns(chat.id)).some((t) => !isImportedTurn(t.id));
      return { conversationId: chat.id, outcome: "unchanged", turns: chat.imported!.turns, items: 0, title: chat.title, note: `${chat.imported!.missing ?? CHANGED} ${own ? OWN_WAY : FRESH_WAY}` };
    }
    if (chat) {
      // A chat that went on in Cadrega has its own turns after the imported ones:
      // the thread's new turns would not follow them, so they stay in the original.
      const own = (await this.host.turns(chat.id)).filter((t) => !isImportedTurn(t.id));
      // Whatever the import's state says: a chat with turns of its own is the person's now.
      if (own.length) {
        created?.(chat.id);
        return { conversationId: chat.id, outcome: "unchanged", turns: chat.imported!.turns, items: 0, title: chat.title, note: CONTINUED };
      }
      // The same exclusion as a turn's start, taken before anything is written: a chat at
      // work is not updated, and while it is `importing` no turn of its own can begin.
      if (this.host.busy?.(chat.id)) throw new ImportProblem(t("core.import.chatBusyUpdate"));
      chat = { ...chat, imported: { ...chat.imported!, state: "importing", error: undefined, errorDetail: undefined } };
      await this.host.save(chat);
      created?.(chat.id);
    }
    const before = chat?.imported!.turns ?? 0;
    const known: KnownLanes = chat ? ((await this.host.lanes?.(chat.id)) ?? new Map()) : new Map();
    const statuses = new Map<string, string>(chat ? (await this.host.turns(chat.id)).map((t) => [t.id, t.status]) : []);
    const cut = { chars: 0 };
    const report: ReadReport = { dropped: [], afterFound: false, legacyTurns: 0, unplaced: 0, records: 0, words: 0 };
    let items = 0;
    const instance = this.instanceFor(thread.home);
    const after = chat?.imported!.lastTurn ?? null;
    const iterator = source.turns(thread, { after, cut, report });
    try {
      for await (const turn of iterator) {
        if (!chat) {
          // A new chat imported from scratch stays out of the sidebar until it is whole.
          chat = await this.create(source, thread, !!archiveBefore && thread.updatedAt < archiveBefore, replaced?.id);
          made = true;
          created?.(chat.id);
        }
        const written = await this.writeTurn(source, thread, chat, turn, known, instance, statuses);
        chat = written.chat;
        items += written.items;
        if (this.job?.current?.threadId === thread.id) this.job.current.turns = chat.imported!.turns;
        if (halted()) break;
      }
    } catch (error) {
      const current = chat && this.host.get(chat.id);
      if (current && error instanceof ThreadChanged) {
        // Not a failure: the chat keeps what it has, says why, and takes no more of this thread.
        const what = [
          error.gone ? `${error.gone} ${error.gone === 1 ? "record già importato non c'è più" : "record già importati non ci sono più"}` : "",
          error.altered ? `${error.altered} ${error.altered === 1 ? "record già importato ha un contenuto diverso" : "record già importati hanno un contenuto diverso"}` : "",
        ].filter(Boolean).join(", ");
        // What happened only: the way out depends on the chat (turns of the person's own come later),
        // and is said where the core speaks of it, the list's row and an import's note.
        const missing = `Il thread è cambiato in Codex in un modo che non si può riconciliare (${what}): questa chat resta com'è e non ne prende più niente.`;
        await this.host.save({ ...current, imported: { ...current.imported!, state: "ready", changed: true, missing, error: undefined, errorDetail: undefined } });
        return { conversationId: current.id, outcome: "unchanged", turns: current.imported!.turns, items, title: current.title, note: `${missing} ${FRESH_WAY}` };
      }
      // What the person reads is the import's own sentence; the technical message stays beside it.
      const { reason, detail } = explain(error);
      if (current) await this.host.save({ ...current, imported: { ...current.imported!, state: "failed", error: reason, errorDetail: detail } });
      throw new ImportProblem(reason, detail);
    } finally {
      await iterator.return(undefined);
    }
    if (!chat)
      throw new ImportProblem(
        report.words > 0
          ? t("core.import.unsupported")
          : t("core.import.empty"),
      );
    const stopped = halted();
    const current = this.host.get(chat.id)!;
    const imp = current.imported!;
    const lastEnd = current.turnEndedAt ?? 0;
    const last = Math.max(thread.updatedAt, lastEnd);
    // Turns the thread took back (rolled back) that this chat already holds: they stay, and the chat says so.
    const diverged = report.dropped.filter((id) => statuses.has(importedTurnId(source.id, scopeOf(thread, imp.generation), id))).length;
    const missing = [
      ...(after && !report.afterFound ? ["Il thread è cambiato in Codex dall'ultima importazione: i turni nuovi non si sono potuti collegare a quelli già qui."] : []),
      ...(report.unplaced ? [`${report.unplaced} ${report.unplaced === 1 ? "messaggio" : "messaggi"} di un formato più vecchio senza un turno a cui appartenere: ${report.unplaced === 1 ? "è rimasto" : "sono rimasti"} nel thread originale.`] : []),
    ].join(" ");
    await this.host.save({
      ...current,
      // An imported chat sits where its thread's last activity puts it, read: it is no news.
      updatedAt: Math.max(current.updatedAt, imp.turns > before ? last : 0),
      ...(lastEnd ? { readAt: Math.max(current.readAt ?? 0, lastEnd, last) } : {}),
      imported: {
        ...imp,
        state: stopped ? "importing" : "ready",
        updatedAt: stopped ? imp.updatedAt : thread.updatedAt,
        error: undefined,
        errorDetail: undefined,
        ...(diverged ? { diverged: { turns: (imp.diverged?.turns ?? 0) + diverged, at: Date.now() } } : {}),
        ...(missing ? { missing } : { missing: undefined }),
        ...(report.legacyTurns ? { legacy: (imp.legacy ?? 0) + report.legacyTurns } : {}),
      },
    });
    const seconds = (performance.now() - started) / 1000;
    if (seconds > 1 && imp.turns > before) this.pace = [...this.pace.slice(-9), thread.rawBytes / 1e6 / seconds];
    if (replaced && !stopped) await this.publish(replaced.id, chat.id, thread.archived || (!!archiveBefore && thread.updatedAt < archiveBefore));
    return {
      conversationId: chat.id,
      outcome: made ? "created" : imp.turns > before ? "updated" : "unchanged",
      turns: imp.turns,
      items,
      title: current.title,
      ...(cut.chars || missing || diverged
        ? {
            note: [
              cut.chars ? `${cut.chars.toLocaleString("it-IT")} caratteri di output degli strumenti non importati: sono nel thread originale.` : "",
              missing,
              diverged ? `Nel thread originale ${diverged === 1 ? "è stato annullato un turno" : `sono stati annullati ${diverged} turni`} già importati: qui ${diverged === 1 ? "resta" : "restano"}.` : "",
            ]
              .filter(Boolean)
              .join(" "),
          }
        : {}),
    };
  }

  /**
   * Whether the thread may be imported again from scratch in place of this chat: not while
   * it is at work, and never over turns of the person's own, which the new chat would not have.
   */
  private async replaceable(chat: Conversation) {
    if (this.host.busy?.(chat.id)) throw new ImportProblem(t("core.import.chatBusyReplace"));
    if ((await this.host.turns(chat.id)).some((turn) => !isImportedTurn(turn.id)))
      throw new ImportProblem(t("core.import.ownTurns"));
  }

  /**
   * Imported again from scratch, and whole: the new chat takes the old one's place, which
   * goes to the archive and says where its thread went. The conditions are checked again
   * now, under the exclusion a turn's start takes: the engine checks and opens a turn in one
   * synchronous step, so the old chat is replaced in one too, only if nothing touched it
   * while its turns were read. One write (the old chat's `replacedBy`) makes the new one
   * the thread's; until then it is pending, and a failure leaves the old chat as it was.
   */
  private async publish(oldId: string, chatId: string, archived: boolean) {
    for (let tries = 0; ; tries++) {
      const seen = this.host.get(oldId);
      if (seen) {
        await this.replaceable(seen);
        if (this.host.get(oldId) !== seen || this.host.busy?.(oldId)) {
          if (tries < 5) continue;
          throw new ImportProblem(t("core.import.stillChanging"));
        }
        // No await between the check above and these two calls: no turn can begin in between.
        const saved = this.host.save({ ...seen, imported: { ...seen.imported!, replacedBy: chatId } });
        const moved = this.host.archive(oldId).catch(() => {});
        await saved;
        await moved;
      }
      if (!archived) await this.host.archive(chatId, false).catch(() => {});
      return;
    }
  }

  private instanceFor(home: string) {
    return this.host.homes().find((h) => resolve(h.path) === resolve(home))?.instanceId ?? "codex:default";
  }

  /** The new chat: in its folder's project, or without one and remembering the folder. */
  private async create(source: ImportSource, thread: SourceThread, old = false, replaces?: string): Promise<Conversation> {
    const id = randomUUID();
    // Every chat of a thread has ids of its own: one more than any chat of it has, or had pending.
    const key = chatKey(thread.home, thread.id);
    const others = this.host.conversations().filter((c) => c.imported?.source === source.id && chatKey(c.imported.home, c.imported.threadId) === key);
    const generation = others.length ? 1 + Math.max(...others.map((c) => c.imported!.generation ?? 0)) : 0;
    const exists = thread.folder ? await isDirectory(thread.folder) : false;
    let cwd = thread.folder ?? "";
    let placeholder: string | undefined;
    if (!exists) {
      // A folder of Cadrega's own, empty until the chat goes on there, in the app's data:
      // a whole history imported must not fill ~/Documents with folders.
      placeholder = join(this.root, "chats", id);
      await mkdir(placeholder, { recursive: true });
      cwd = placeholder;
    }
    const now = Date.now();
    const chat: Conversation = {
      id,
      title: thread.title.slice(0, 200) || "Chat importata",
      cwd,
      ...(placeholder ? { projectless: true } : {}),
      provider: source.provider,
      providerInstanceId: this.instanceFor(thread.home),
      model: "",
      state: "idle",
      runId: null,
      createdAt: thread.createdAt,
      updatedAt: thread.createdAt,
      readAt: now,
      imported: {
        source: source.id,
        threadId: thread.id,
        home: thread.home,
        at: now,
        updatedAt: 0,
        folder: thread.folder,
        ...(thread.branch ? { branch: thread.branch } : {}),
        lastTurn: null,
        turns: 0,
        state: "importing",
        ...(placeholder ? { placeholder } : {}),
        ...(generation ? { generation } : {}),
        ...(replaces ? { replaces } : {}),
      },
    };
    await this.host.save(chat);
    if (thread.archived || old || replaces) await this.host.archive(chat.id).catch(() => {});
    return chat;
  }

  /**
   * One turn of the thread as one or more turns of the chat (docs/import.md, «Il journal»).
   *
   * What is written is known by identity: each of the person's messages and each frame
   * carries the key of the source record it came from (its thread and ordinal), and the
   * chat's checkpoint (`imported.partial.done`) holds the keys already written, saved in
   * the same transaction as each chunk. Every event, row and image takes its id from that
   * key, never from a position, so neither a child's work woven in nor a steer that came
   * meanwhile changes what an id names. A part a restart left open goes on in that same
   * turn with the records it does not have yet; a part that was closed (a turn shown
   * while the thread was still at work, or one a failed import left) is followed by the
   * next part, with those records only. The last chunk carries `turn.completed` and, for
   * a turn whose end is in the thread, the cursor (`lastTurn`).
   */
  private async writeTurn(
    source: ImportSource,
    thread: SourceThread,
    chat: Conversation,
    turn: SourceTurn,
    known: KnownLanes,
    instance: string,
    statuses: Map<string, string>,
  ): Promise<{ chat: Conversation; items: number }> {
    const scope = scopeOf(thread, chat.imported!.generation);
    const partOf = (part: number) => importedTurnId(source.id, scope, part ? `${turn.id}#${part}` : turn.id);
    const previous = chat.imported!.partial?.turn === turn.id ? chat.imported!.partial : undefined;
    if (previous) {
      // What the checkpoint stands on must still be in the thread as it was written: every
      // record it says is written, with the same content (its fingerprint). A rewrite that kept
      // them goes on; one that took any away, or changed one under the same id, is said.
      // A sub-agent's turn markers are no records (its end says how it ended): they do not count.
      const present = new Map<string, string | undefined>([...turn.frames, ...turn.messages].map((r) => [short(r.key), r.print]));
      for (const mark of previous.marks ?? []) present.set(mark, undefined);
      let gone = 0,
        altered = 0;
      for (const entry of previous.done) {
        const key = entry.slice(0, KEY), print = entry.slice(KEY), now = present.get(key);
        if (!present.has(key)) gone++;
        else if (print && now !== undefined && fingerprint(now) !== print) altered++;
      }
      if (gone || altered) throw new ThreadChanged(gone, altered);
    }
    let part = 0;
    let open = false;
    /** Where, in the checkpoint's records and marks, the part being written begins. */
    let from = 0,
      markFrom = 0;
    if (previous) {
      const state = statuses.get(partOf(previous.part));
      part = state === undefined || state === "running" ? previous.part : previous.part + 1;
      open = state === "running";
      from = part === previous.part ? (previous.from ?? 0) : previous.done.length;
      markFrom = part === previous.part ? (previous.markFrom ?? 0) : (previous.marks?.length ?? 0);
    } else {
      const state = statuses.get(partOf(0));
      // Written whole before, and its cursor lost on the way: only the cursor moves.
      if (state !== undefined && state !== "running") return turn.final ? { chat: await this.advance(chat, turn), items: 0 } : { chat, items: 0 };
      open = state === "running";
    }
    const done = new Set([...(previous?.done ?? []), ...(previous?.marks ?? [])].map((entry) => entry.slice(0, KEY)));
    const earlier = new Set([...(previous?.done ?? []).slice(0, from), ...(previous?.marks ?? []).slice(0, markFrom)].map((entry) => entry.slice(0, KEY)));
    const messages = turn.messages.filter((m) => !done.has(short(m.key)));
    // A part a restart left open is replayed whole through the normalizer: what it already has
    // silently, so that its state (the sub-agents' open activations above all) is the one an
    // uninterrupted import would have, and only the records it lacks make events.
    const frames = turn.frames.filter((f) => !(open ? earlier : done).has(short(f.key)));
    const fresh = frames.filter((f) => !done.has(short(f.key)));
    const turnId = partOf(part);
    const runId = derivedUuid("import-run", source.id, scope, turnId);
    if (this.host.lanes) {
      // Every part starts from the agents the chat shows before it, read from the chat: a part
      // resumed after a restart, which then meets its own agents again as it replays what it has,
      // starts from the very same place as one written without a stop.
      known.clear();
      for (const [thread, lane] of await this.host.lanes(chat.id, runId)) known.set(thread, lane);
    }
    // Nothing new in a turn still at work: nothing to write yet. Nothing new in a turn that
    // has ended: its open part closes, or only the cursor moves.
    if (!messages.length && !fresh.length) {
      if (!turn.final) return { chat, items: 0 };
      if (!open) return { chat: await this.advance(chat, turn), items: 0 };
    }
    const events: Event[] = [];
    /** The record the events now being made come from, and how many it has made. */
    let origin = `${turnId}:start`;
    let made = 0;
    let clock = turn.startedAt;
    const scopes = new Map<string, string>();
    const agents = new Map<string, { agentId: string; title: string }>();
    const stamp = (event: Event, at: number): Event => {
      let lane: string | undefined;
      if (event.type === "item.start") {
        lane = event.item.agent?.id ?? "root";
        scopes.set(event.item.id, lane);
        if (event.item.activity?.kind === "agent" && event.item.activity.agentId) agents.set(event.item.id, { agentId: event.item.activity.agentId, title: event.item.title });
      } else if ("itemId" in event) {
        if (event.type === "item.update" && event.patch.agent?.id) scopes.set(event.itemId, event.patch.agent.id);
        lane = scopes.get(event.itemId);
        if (event.type === "item.update" && event.patch.native?.agentThreadId && agents.has(event.itemId)) {
          const agent = agents.get(event.itemId)!;
          known.set(event.patch.native.agentThreadId, { agentId: agent.agentId, name: agent.title, activationId: event.itemId });
        }
      }
      return {
        ...event,
        schemaVersion: 2,
        // An event's identity: the source record it comes from, and its place among that record's events.
        eventId: derivedUuid("import-event", source.id, scope, origin, String(made++)),
        occurredAt: at,
        context: { turnId, runId, ...(lane ? { scope: lane } : {}) },
      } as Event;
    };
    /** Where each record's events begin: chunks are cut there, never inside a record. */
    const entries: { key: string; print?: string; start: number }[] = [];
    const begin = (key: string, print?: string) => {
      origin = key;
      made = 0;
      entries.push({ key, print, start: events.length });
    };
    /** Replaying a record the part already has: its events are not made again. */
    let silent = false;
    const add = (event: Event, at = clock) => {
      if (!silent) events.push(stamp(event, at));
    };
    if (!open) {
      begin(`${turnId}:start`);
      add(
        {
          type: "turn.started",
          conversationId: chat.id,
          turn: {
            id: turnId,
            conversationId: chat.id,
            runId,
            selection: { provider: "codex", model: turn.model ?? "", effort: turn.effort ?? "", fast: false, providerInstanceId: instance },
            effectiveModel: turn.model ?? null,
            workspace: resolve(chat.cwd),
            providerInstanceId: instance,
            sessionBindingId: null,
            sessionGeneration: null,
            status: "running",
            startedAt: part ? (messages[0]?.at ?? fresh[0]?.at ?? turn.startedAt) : turn.startedAt,
            endedAt: null,
            // No native session: the thread's tokens are the app's that ran it (docs/import.md).
            native: {},
            checkpoint: null,
            legacy: false,
          },
        },
        part ? (messages[0]?.at ?? fresh[0]?.at ?? turn.startedAt) : turn.startedAt,
      );
    }
    // Images come only from the source's own home, each under an id derived from the record
    // that carried it and its place there: the same record written again finds the same file.
    let kept = 0;
    const refused: string[] = [];
    const media = containedMedia(this.host.media, thread.home, () => derivedUuid("import-media", source.id, scope, origin, String(kept++)), refused);
    // The person's messages, made ready before the frames, and placed among them at their time.
    const people: { key: string; print?: string; at: number; event: Event }[] = [];
    for (const message of messages) {
      origin = message.key;
      kept = 0;
      const attachments = [];
      for (const image of message.images.slice(0, 8)) {
        const name = image.kind === "data" ? image.name : basename(image.path);
        try {
          const keep = await (image.kind === "data" ? media?.bytes(image.data, image.name) : media?.file(image.path));
          if (keep) attachments.push({ ...attachmentMetadata(keep), ...("width" in keep ? { width: keep.width, height: keep.height } : {}) });
        } catch (error) {
          refused.push(`${name} (${explain(error, "non si è potuta leggere").reason})`);
        }
      }
      people.push({
        key: message.key,
        print: message.print,
        at: message.at,
        event: {
          type: "item.start",
          item: {
            id: derivedUuid("import-item", source.id, scope, message.key),
            conversationId: chat.id,
            runId,
            turnId,
            kind: "user",
            title: turn.messages[0]?.key === message.key ? "You" : "Steer",
            text: message.text,
            status: "completed",
            provider: "codex",
            createdAt: message.at,
            ...(attachments.length ? { attachments } : {}),
          },
        },
      });
    }
    let waiting = 0;
    const said = (until: number) => {
      while (waiting < people.length && people[waiting]!.at <= until) {
        const person = people[waiting++]!;
        begin(person.key, person.print);
        add(person.event, person.at);
      }
    };
    const context = {
      conversationId: chat.id,
      runId,
      turnId,
      provider: "codex",
      cwd: chat.cwd,
      model: turn.model ?? "",
      text: "",
      instruction: "",
      session: null,
      signal: new AbortController().signal,
      env: {},
      media,
      emit: (event: Event) => {
        if (event.type === "item.start" && event.item.createdAt === undefined) event = { ...event, item: { ...event.item, createdAt: clock } };
        add(event);
      },
    } as unknown as ProviderContext;
    const emitter = new TurnEmitter(context);
    // A row's id: the turn of the chat it is in, and the provider's own key for it.
    emitter.id = (key: string) => derivedUuid("import-item", source.id, scope, turnId, key);
    // The first message opens the turn whatever its time; steers go where they came.
    if (people[0] && turn.messages[0]?.key === people[0].key) said(people[0].at);
    try {
      // A frame's images are kept before the next frame: their rows' updates are that frame's events.
      await source.replay(thread, { ...turn, frames, messages }, emitter, known, (frame) => {
        clock = frame.at;
        silent = false;
        said(frame.at);
        silent = done.has(short(frame.key));
        if (!silent) begin(frame.key, frame.print);
        else {
          // Replayed silently, a record is still where its images come from: the same ids find
          // the files it kept when it was written.
          origin = frame.key;
          made = 0;
        }
        kept = 0;
      });
      silent = false;
    } catch (error) {
      begin(`${turnId}:failure`);
      const { reason } = explain(error, "Una parte di questo turno non si è potuta leggere: è nel thread originale di Codex.");
      add({ type: "item.start", item: { id: derivedUuid("import-item", source.id, scope, turnId, "notice"), conversationId: chat.id, runId, turnId, kind: "notice", title: "Parte del turno non importata", text: reason, status: "completed", provider: "codex", createdAt: clock } });
    }
    said(Number.POSITIVE_INFINITY);
    begin(`${turnId}:end`);
    await emitter.flushMedia().catch(() => {});
    if (refused.length)
      add({ type: "item.start", item: { id: derivedUuid("import-item", source.id, scope, turnId, "refused-media", String(refused.length)), conversationId: chat.id, runId, turnId, kind: "notice", title: "Immagini non importate", text: `Immagine non importata: ${[...new Set(refused)].join(", ")}. Le immagini si leggono solo dalla cartella di Codex: il thread originale ne conserva il riferimento.`, status: "completed", provider: "codex", createdAt: clock } });
    clock = turn.endedAt;
    const status: SourceTurn["status"] = turn.final ? turn.status : "interrupted";
    emitter.seal(status);
    add({ type: "turn.completed", conversationId: chat.id, turnId, status, endedAt: turn.endedAt }, turn.endedAt);
    // The checkpoint of each chunk goes in the chunk's own transaction: the records it wrote.
    // Each record by its short key and the fingerprint of its content, as it was written.
    const written = (upTo: number) => {
      const keys = new Map<string, string>();
      for (const entry of [...(previous?.done ?? []), ...(previous?.marks ?? [])]) if (!keys.has(entry.slice(0, KEY))) keys.set(entry.slice(0, KEY), entry);
      for (const entry of entries)
        if (entry.start < upTo && !entry.key.startsWith(`${turnId}:`) && !entry.key.includes(":mark:")) {
          const key = short(entry.key);
          if (!keys.has(key)) keys.set(key, key + (entry.print ? fingerprint(entry.print) : ""));
        }
      return [...keys.values()];
    };
    const marks = (upTo: number) => {
      const keys = new Set(previous?.marks ?? []);
      for (const entry of entries) if (entry.start < upTo && entry.key.includes(":mark:")) keys.add(short(entry.key));
      return [...keys];
    };
    const checkpoint = (upTo: number, closing: boolean): Conversation => {
      const current = this.host.get(chat.id) ?? chat;
      if (closing && turn.final) return this.advanced(current, turn);
      return {
        ...current,
        imported: { ...current.imported!, partial: { turn: turn.id, part, done: written(upTo), marks: marks(upTo), from, markFrom, ...(closing ? { provisional: true } : {}) } },
        ...(closing ? { turnEndedAt: Math.max(current.turnEndedAt ?? 0, turn.endedAt) } : {}),
      };
    };
    let start = 0,
      size = 0;
    const cuts = new Set(entries.map((e) => e.start));
    for (let i = 0; i < events.length; i++) {
      size += JSON.stringify(events[i]).length;
      // A chunk ends where a record's events end, once it holds a few megabytes.
      if (cuts.has(i + 1) && size > STEP_BYTES && i + 1 < events.length) {
        const conversation = checkpoint(i + 1, false);
        await this.host.append(events.slice(start, i + 1), conversation);
        chat = conversation;
        start = i + 1;
        size = 0;
      }
    }
    const conversation = checkpoint(events.length, true);
    await this.host.append(events.slice(start), conversation);
    statuses.set(turnId, status);
    return { chat: conversation, items: events.filter((e) => e.type === "item.start").length };
  }

  /** The chat once a source turn is whole in it: the cursor past it, one turn more. */
  private advanced(current: Conversation, turn: SourceTurn): Conversation {
    const { partial: _partial, ...imp } = current.imported!;
    return {
      ...current,
      // The chat goes on with the thread's model and effort, when its rollout records them
      // (docs/settings.md › «Modello della chat»): an imported chat is never a new one.
      ...(turn.model ? { model: turn.model } : {}),
      ...(turn.effort ? { effort: turn.effort } : {}),
      turnEndedAt: Math.max(current.turnEndedAt ?? 0, turn.endedAt),
      imported: { ...imp, lastTurn: turn.id, turns: imp.turns + 1 },
    };
  }

  private async advance(chat: Conversation, turn: SourceTurn) {
    const next = this.advanced(this.host.get(chat.id) ?? chat, turn);
    await this.host.save(next);
    return next;
  }

  /* ----------------------------------------------------------------- batch */

  status(): ImportJob | null {
    if (!this.job) return null;
    const { queue: _queue, failedQueue: _failed, ...job } = this.job;
    // A batch a quit cut reads as running: until it really goes on, it says when it will.
    return this.resumesAt && job.state === "running" && !this.running ? { ...job, resumesAt: this.resumesAt } : job;
  }

  async startJob(selection: ImportSelection): Promise<ImportJob> {
    // Taken before the first await: two starts at once cannot both pass.
    if (this.starting || this.running) throw new ImportProblem(t("core.import.alreadyRunning"));
    this.starting = true;
    try {
      const { source, take, skipped } = await this.select(selection);
      const now = Date.now();
      this.job = {
        id: randomUUID(),
        state: "running",
        total: take.length,
        done: 0,
        failed: 0,
        skipped: [...skipped.values()].reduce((a, b) => a + b, 0),
        chats: [],
        errors: [],
        startedAt: now,
        updatedAt: now,
        // Oldest first: the sidebar fills from the bottom, and the newest chats are the last to arrive.
        queue: [...take].sort((a, b) => a.updatedAt - b.updatedAt).map((t) => ({ source, threadId: t.id, home: t.home.path })),
        failedQueue: [],
        ...(take.length > LARGE_BATCH ? { archiveBefore: now - ARCHIVE_IDLE_MS } : {}),
      };
      await this.saveJob();
      this.run();
      return this.status()!;
    } finally {
      this.starting = false;
    }
  }

  async stop(): Promise<ImportJob | null> {
    if (this.job?.state === "running") {
      // Nothing at work yet (a batch waiting to go on after a start): it stops at once.
      this.job.state = this.running ? "stopping" : "stopped";
      this.stopping = !!this.running;
      this.job.updatedAt = Date.now();
      await this.saveJob();
    }
    await this.running?.catch(() => {});
    return this.status();
  }

  /** «Riprendi»: a stopped batch goes on, and the threads that failed are tried again. */
  async resume(): Promise<ImportJob | null> {
    if (!this.job || this.running || this.starting) return this.status();
    const job = this.job;
    if (!job.queue.length && !job.failedQueue.length) return this.status();
    job.queue = [...job.failedQueue, ...job.queue];
    job.total = job.done + job.queue.length;
    job.failedQueue = [];
    job.failed = 0;
    job.errors = [];
    job.state = "running";
    await this.saveJob();
    this.run();
    return this.status();
  }

  private run() {
    // Only a batch meant to run: one stopped while it waited after a start stays stopped.
    if (this.running || this.closed || !this.job || this.job.state !== "running") return;
    this.stopping = false;
    this.running = (async () => {
      const job = this.job!;
      const t0 = Date.now();
      let doneHere = 0;
      while (job.queue.length && !this.stopping && !this.closed) {
        const next = job.queue[0]!;
        const thread = await this.source(next.source).thread(next.threadId, next.home).catch(() => null);
        // Saved as it is taken: a restart reads the thread it takes up first, with the turns its chat has.
        job.current = { threadId: next.threadId, title: thread?.title ?? next.threadId, turns: this.queuedChat(next)?.imported?.turns ?? 0 };
        job.updatedAt = Date.now();
        await this.saveJob();
        let interrupted = false;
        try {
          const result = await this.importThread(next.source, next.threadId, undefined, job.archiveBefore, next.home);
          interrupted = (this.stopping || this.closed) && this.host.get(result.conversationId)?.imported?.state === "importing";
          if (!interrupted) {
            job.done++;
            job.chats = [{ threadId: next.threadId, conversationId: result.conversationId, title: result.title }, ...job.chats].slice(0, 50);
          }
        } catch (error) {
          interrupted = this.closed;
          if (!interrupted) {
            // Kept for «Riprendi», which tries it again.
            job.failed++;
            job.failedQueue = [...job.failedQueue.filter((f) => f.threadId !== next.threadId || f.home !== next.home), next];
            const { reason, detail } = explain(error);
            job.errors = [...job.errors.filter((e) => e.threadId !== next.threadId), { threadId: next.threadId, title: thread?.title ?? next.threadId, error: reason, ...(detail ? { detail } : {}) }].slice(-200);
          }
        }
        if (interrupted) break;
        job.queue.shift();
        // Done with it: between two threads no thread is under way.
        job.current = undefined;
        doneHere++;
        job.updatedAt = Date.now();
        job.etaMs = Math.round(((Date.now() - t0) / doneHere) * job.queue.length);
        await this.saveJob();
      }
      job.current = this.stopping || this.closed ? job.current : undefined;
      // A quit leaves it running (it goes on at the next start); «Ferma» leaves it stopped, across restarts.
      job.state = this.closed && !this.stopping ? "running" : job.queue.length ? "stopped" : job.failedQueue.length ? "failed" : "done";
      if (job.state !== "stopped") job.current = undefined;
      job.updatedAt = Date.now();
      await this.saveJob();
    })().finally(() => {
      this.running = undefined;
      this.stopping = false;
    });
  }

  /** The chat a queued thread already has (half way, after a restart), if any. */
  private queuedChat(q: Queued) {
    const imported = this.importedChats(q.source);
    if (q.home) return imported.get(chatKey(q.home, q.threadId));
    return [...imported.values()].find((c) => c.imported!.threadId === q.threadId);
  }

  /** One writer for the batch's file: each save waits for the one before. */
  private saveJob() {
    const snapshot = this.job ? JSON.stringify(this.job) : null;
    const path = join(this.root, "job.json");
    const write = this.saving.then(async () => {
      if (snapshot === null) return;
      const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(tmp, snapshot);
      await rename(tmp, path);
    });
    this.saving = write.catch(() => {});
    return write;
  }

  async configure(nativeFork?: boolean) {
    if (nativeFork !== undefined) {
      this.settings = { ...this.settings, nativeFork };
      await writeFile(join(this.root, "settings.json"), JSON.stringify(this.settings));
    }
    return { ...this.settings };
  }

  /**
   * A chat whose import failed, which the person goes on with: the part a failure left
   * open is closed, and the chat keeps what came. It is then a chat of Cadrega like any
   * other, and the thread's later turns stay in the original (it has turns of its own).
   */
  async settle(chat: Conversation) {
    const imp = chat.imported;
    if (!imp || imp.state !== "failed") return;
    await this.lock.catch(() => {});
    const open = (await this.host.turns(chat.id)).filter((t) => isImportedTurn(t.id) && t.status === "running");
    const events: Event[] = open.map((t) => ({
      type: "turn.completed",
      conversationId: chat.id,
      turnId: t.id,
      status: "interrupted",
      endedAt: Date.now(),
      context: { turnId: t.id, runId: t.runId },
    }));
    const current = this.host.get(chat.id) ?? chat;
    const { partial: _partial, ...rest } = current.imported!;
    await this.host.append(events, {
      ...current,
      imported: { ...rest, state: "ready", missing: [rest.missing, `L'importazione si era fermata${rest.error ? `: ${period(rest.error)}` : "."} La chat tiene ciò che era arrivato; il resto è nel thread originale.`].filter(Boolean).join(" "), error: undefined, errorDetail: undefined },
    });
  }

  /* -------------------------------------------------------------- projects */

  /**
   * A project made for a folder (a chat started there, the folder shown as a
   * project): the imported chats that remember it move into it, once. The
   * folders are compared by what they are on disk (the same device and file),
   * so an alias or another letter case is the same folder; the chat takes the
   * project's path and keeps its original in `imported.folder`. A chat the
   * person has taken out of its waiting folder stays where it is.
   */
  async rehome(folder: string) {
    const target = await identity(folder);
    if (!target) return [];
    const moved: string[] = [];
    for (const c of this.host.conversations()) {
      const imp = c.imported;
      if (!imp || imp.homed || !c.projectless || !imp.placeholder || c.cwd !== imp.placeholder || !imp.folder) continue;
      // A chat at work keeps its folder for the turn; it moves at the next project made.
      if (this.host.busy?.(c.id)) continue;
      if ((await identity(imp.folder)) !== target) continue;
      const { projectless: _, ...rest } = c;
      await this.host.save({ ...rest, cwd: folder, imported: { ...imp, homed: Date.now() } });
      moved.push(c.id);
    }
    return moved;
  }

  /* ------------------------------------------------------------ continuing */

  async continueNatively(c: Conversation): Promise<{ session: Session | null; instruction: string; notice?: string }> {
    const imp = c.imported;
    if (!imp) return { session: null, instruction: "" };
    const instruction = `\nThis chat was imported from the Codex app (thread ${imp.threadId}${imp.folder ? `, folder ${imp.folder}` : ""}). Its ${imp.turns} earlier turns are in Cadrega's history, not in your memory: before going on, read them with the history CLI (turns, then show or search).`;
    const history = async (reason: string, detail?: string) => {
      const already = imp.native?.mode === "history" && imp.native.reason === reason;
      const current = this.host.get(c.id) ?? c;
      if (!already) await this.host.save({ ...current, imported: { ...current.imported!, native: { mode: "history", at: Date.now(), reason, ...(detail ? { detail } : {}) } } });
      return { session: null, instruction, ...(already ? {} : { notice: `Questa chat continua dalla cronologia di Cadrega, non dalla memoria di Codex: ${reason}` }) };
    };
    if (c.provider !== "codex") return history("continua con un altro provider.");
    if (!this.settings.nativeFork) return history("le chat importate continuano dalla cronologia (impostazione).");
    const home = this.host.homes().find((h) => resolve(h.path) === resolve(imp.home));
    if (!home || (home.instanceId ?? "codex:default") !== instanceId(c)) return history("continua con un account di Codex diverso da quello del thread.");
    if (!imp.lastTurn || imp.state !== "ready" || !this.host.nativeFork) return history("il thread non ha un turno concluso da cui ripartire.");
    let nativeId: string;
    try {
      nativeId = await this.host.nativeFork(
        { provider: "codex", providerInstanceId: instanceId(c), sourceSessionId: imp.threadId, sourceWorkspace: c.cwd, checkpoint: { kind: "codex-turn", id: imp.lastTurn } },
        c.cwd,
      );
    } catch (error) {
      // Codex's own words stay beside the reason: the person reads what it means for the chat.
      return history("Codex non ha potuto riprendere il thread nella sua memoria (un fork del thread non è riuscito).", explain(error).detail);
    }
    const turns = await this.host.turns(c.id);
    const lastImported = [...turns].reverse().find((t) => isImportedTurn(t.id));
    const session: Session = {
      bindingId: randomUUID(),
      conversationId: c.id,
      provider: "codex",
      providerInstanceId: instanceId(c),
      workspace: resolve(c.cwd),
      generation: 1,
      nativeId,
      runtimeSignature: "codex:import-fork",
      model: null,
      // Its memory holds the imported turns: what came after them is for the history CLI.
      lastTurnEndSeq: lastImported?.endSeq ?? 0,
      legacy: false,
    };
    await this.host.persist({ type: "session.bound", conversationId: c.id, session });
    const current = this.host.get(c.id) ?? c;
    await this.host.save({ ...current, imported: { ...current.imported!, native: { mode: "fork", at: Date.now(), threadId: nativeId } } });
    this.bound = undefined;
    return { session, instruction: "" };
  }
}

/* ------------------------------------------------------------------ helpers */

/** What a changed chat's row says happened, and the way out that is true for it. */
const CHANGED = "Il thread è cambiato in Codex in un modo che la sua chat non può seguire: la chat resta com'è.";
const FRESH_WAY = "«Importa di nuovo da capo» ne fa una chat nuova, com'è ora, che prende il posto di questa (che va tra le archiviate).";
const OWN_WAY = "La chat è andata avanti qui con turni tuoi: continua qui; il thread com'è ora è nell'app di Codex.";
const BUSY_WAY = "La chat sta lavorando: quando il turno è finito, «Importa di nuovo da capo» ne fa una chat nuova, com'è ora.";
/** A chat that went on here with turns of the person's own, whose thread went on too. */
const CONTINUED = "Già importata e poi continuata qui con turni tuoi: i turni nuovi del thread restano nell'app di Codex.";
/** A thread Cadrega made, of none of its chats of today: «tutte» leaves it out. */
const OWN_ORIGIN = "Fatta da Cadrega, ma di nessuna sua chat di oggi (una prova, o una cartella di dati di prima): «Importa tutte» la lascia fuori; si importa scegliendola.";
const LEFT_OUT_OWN_ORIGIN = "Nate in Cadrega: si importano scegliendole una per una.";
/** What «Importa tutte» takes: a thread to import or to bring up to date, Cadrega's own left out. */
const takenByAll = (t: Pick<ImportThread, "state" | "reason">) => (t.state === "new" || t.state === "behind") && t.reason !== OWN_ORIGIN;

async function readJson(path: string): Promise<any> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}
/** A sentence that ends as one. */
const period = (text: string) => (/[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.());
async function isDirectory(path: string) {
  return stat(path).then(
    (s) => s.isDirectory(),
    () => false,
  );
}
/** Which of these folders exist, each asked once. */
async function existing(folders: (string | null)[]) {
  const unique = [...new Set(folders.filter((f): f is string => !!f))];
  const out = new Set<string>();
  await Promise.all(unique.map(async (f) => ((await isDirectory(f)) ? out.add(f) : undefined)));
  return out;
}
/** Records the checkpoint says are written are no longer in the thread, or not as they were: it changed in Codex. */
class ThreadChanged extends Error {
  constructor(
    readonly gone: number,
    readonly altered = 0,
  ) {
    super("Il thread è cambiato in Codex");
  }
}
/** An imported chat's key: the same thread id may be in two homes. */
/** What derived ids are made from: the same thread id in two homes is two threads. */
const scopeOf = (thread: SourceThread, generation = 0) => `${resolve(thread.home)}\u0000${thread.id}${generation ? `\u0000${generation}` : ""}`;
export const chatKey = (home: string, threadId: string) => `${resolve(home)}\u0000${threadId}`;
/** The row an event is about, to order what arrives after a turn's frames. */
/** A record's key, short, as the checkpoint keeps it (72 bits: no two records of a thread meet). */
const KEY = 12;
const short = (key: string) => createHash("sha256").update(key).digest("base64url").slice(0, KEY);
/** A record's content as the checkpoint keeps it, after its key: 36 bits, enough to see that it changed. */
const fingerprint = (print: string) => createHash("sha256").update(print).digest("base64url").slice(0, 6);
/** A folder's identity on disk (device and file): an alias, or another letter case, is the same folder. */
async function identity(path: string) {
  try {
    const s = await stat(path);
    return s.isDirectory() ? `${s.dev}:${s.ino}` : null;
  } catch {
    return null;
  }
}
/** `path` inside `home`, as it really is (links resolved), and a regular file; otherwise null. */
async function within(home: string, path: string) {
  try {
    const [root, real] = await Promise.all([realpath(home), realpath(path)]);
    if (real !== root && !real.startsWith(root + sep)) return null;
    return (await lstat(real)).isFile() ? real : null;
  } catch {
    return null;
  }
}
/**
 * The media an import may keep: the bytes a thread carried, and files only from
 * inside the source's home (its attachments, its generated images), each under an
 * id derived from its place. A path outside the home is never read: an old path
 * may name today's file, or a private one; the import says it left it out.
 */
function containedMedia(store: MediaSink | undefined, home: string, nextId: () => string, refused: string[]): MediaSink | undefined {
  if (!store) return undefined;
  const keep = (id: string, data: Buffer, name: string) => (store.keepAs ? store.keepAs(id, data, name) : store.bytes(data, name));
  return {
    bytes: (data, name) => keep(nextId(), data, name),
    file: (path) => {
      // The id is taken now, in the order the rows ask: the same turn gives the same ids.
      const id = nextId();
      return (async () => {
        const real = await within(home, path);
        if (!real) {
          refused.push(basename(path));
          return null;
        }
        return keep(id, await readFile(real), basename(real));
      })();
    },
  };
}
