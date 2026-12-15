import type { ImportFolder, ImportJob, ImportListResult, ImportPlan, ImportResult, ImportSelection, ImportState, ImportThread } from "@cadrega/contracts";
import { formatDate, formatNumber, formatTime, t, tPlural } from "../i18n";

/**
 * What the page «Importa chat» says and how it groups (ImportSettings.tsx), apart
 * from React so it can be tested: the states in words, sizes and dates in the language in use,
 * the threads of a page by folder, the plan and the batch in a sentence.
 */

/** Threads asked of the core at a time: the list can hold thousands. */
export const PAGE = 100;

export type StateFilter = ImportState | "all";

/** Each state as a thread's row says it, in the language in use when it is read. */
export const STATE_LABEL: Readonly<Record<ImportState, string>> = {
  get new() {
    return t("settings.import.state.new");
  },
  get imported() {
    return t("settings.import.state.imported");
  },
  get behind() {
    return t("settings.import.state.behind");
  },
  get cadrega() {
    return t("settings.import.state.cadrega");
  },
  get unavailable() {
    return t("settings.import.state.unavailable");
  },
};

/** A thread that importing would bring in: a new one, or one that went on since. */
export const importable = (state: ImportState) => state === "new" || state === "behind";

/**
 * A row «Importa tutte» takes, as the core counts `importable`: a thread to import or to bring
 * up to date, but not one Cadrega made (a new row that carries a reason: «si importa scegliendola»).
 */
export const takenByAll = (thread: Pick<ImportThread, "state" | "reason">) => thread.state === "behind" || (thread.state === "new" && !thread.reason);

/**
 * The reason a row shows under its facts: the core's, true for that thread and its chat. Only
 * a thread gone on says nothing more than its label does («già importata, il thread è andato
 * avanti»); one whose import stopped, under the same state, says why.
 */
export function rowReason(thread: Pick<ImportThread, "state" | "reason" | "changed">) {
  if (!thread.reason) return undefined;
  if (thread.state === "behind" && !thread.changed && /andato avanti/.test(thread.reason)) return undefined;
  return thread.reason;
}

/** The filter by state; the two rarer ones only when there are some (or chosen). */
const FILTERS: { id: StateFilter; rare?: boolean }[] = [{ id: "all" }, { id: "new" }, { id: "behind", rare: true }, { id: "imported" }, { id: "cadrega", rare: true }, { id: "unavailable" }];
export function stateFilters(counts: Record<ImportState, number> | undefined, current: StateFilter) {
  const all = counts ? Object.values(counts).reduce((a, b) => a + b, 0) : 0;
  return FILTERS.filter((f) => !f.rare || f.id === current || (counts?.[f.id as ImportState] ?? 0) > 0).map((f) => ({
    id: f.id,
    label: t(`settings.import.filter.${f.id}`),
    count: f.id === "all" ? all : (counts?.[f.id as ImportState] ?? 0),
  }));
}

export const count = (n: number) => formatNumber(Math.round(n));
const decimal = (n: number) => formatNumber(n, { maximumFractionDigits: 1 });

export function sizeLabel(bytes: number) {
  if (bytes >= 1e9) return `${decimal(bytes / 1e9)} GB`;
  if (bytes >= 1e6) return `${bytes >= 1e7 ? count(bytes / 1e6) : decimal(bytes / 1e6)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}

/** How long something takes, as said before it happens: «circa 4 minuti». */
export function durationLabel(ms: number) {
  const minutes = ms / 60_000;
  if (minutes < 1) return t("settings.import.duration.underMinute");
  if (minutes < 1.5) return t("settings.import.duration.minute");
  if (minutes < 90) return t("settings.import.duration.minutes", { count: Math.round(minutes) });
  return t("settings.import.duration.hours", { count: decimal(minutes / 60) });
}

const dayStart = (at: number) => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const time = (at: number) => formatTime(at);

/** A thread's last activity, short: «oggi, 14:20», «ieri, 09:05», «3 giorni fa», «12 ott», «12 ott 2024». */
export function dateLabel(at: number, now = Date.now()) {
  const days = Math.round((dayStart(now) - dayStart(at)) / 86_400_000);
  if (days <= 0) return t("settings.import.date.today", { time: time(at) });
  if (days === 1) return t("settings.import.date.yesterday", { time: time(at) });
  if (days < 7) return t("settings.import.date.daysAgo", { count: days });
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
  return formatDate(at, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}
export const fullDate = (at: number) => formatDate(at, { dateStyle: "long", timeStyle: "short" });

/** When something happened, after a verb: «ora», «2 minuti fa», «3 ore fa», «ieri alle 09:05», «il 12 ott». */
export function agoLabel(at: number, now = Date.now()) {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) return t("settings.import.ago.now");
  if (minutes < 60) return tPlural("settings.import.ago.minutes", minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tPlural("settings.import.ago.hours", hours);
  const days = Math.round((dayStart(now) - dayStart(at)) / 86_400_000);
  if (days === 1) return t("settings.import.ago.yesterday", { time: time(at) });
  if (days < 7) return t("settings.import.date.daysAgo", { count: days });
  return t("settings.import.ago.on", { date: dateLabel(at, now) });
}

export const homePath = (path: string) => path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+)(?=\/|$)/, "~");
export const folderLabel = (folder: string | null) => (folder ? homePath(folder) : t("settings.import.noFolder"));
/**
 * A folder as a header shows it: its own name first, which says which project it is, then
 * where it lives (cut, if it must be, at its start). A long path cut at its end would hide
 * the name, the one part that tells two folders apart.
 */
export function folderParts(folder: string | null): { name: string; parent: string } {
  if (!folder) return { name: t("settings.import.noFolder"), parent: "" };
  const path = homePath(folder).replace(/\/+$/, "") || "/";
  const cut = path.lastIndexOf("/");
  if (cut < 0 || path === "/" || path === "~") return { name: path, parent: "" };
  return { name: path.slice(cut + 1), parent: path.slice(0, cut) || "/" };
}

/** What a thread's row says after its state: when, who made it, how big, archived, from which home. */
export function threadFacts(thread: Pick<ImportThread, "updatedAt" | "origin" | "bytes" | "archived" | "home">, now: number, showHome: boolean) {
  return [
    dateLabel(thread.updatedAt, now),
    thread.origin,
    // A thread whose files are gone has no size to tell: «1 KB» would be made up.
    ...(thread.bytes > 0 ? [sizeLabel(thread.bytes)] : []),
    ...(thread.archived ? [t("settings.import.archived")] : []),
    ...(showHome ? [thread.home.label] : []),
  ];
}

/** The threads of the pages read so far, by folder, in the order they first come (the latest activity first). */
export interface FolderGroup {
  /** The folder as the core's filter takes it: "" for none. */
  key: string;
  folder: string | null;
  exists: boolean;
  /** Threads of it the current filter keeps, loaded or not. */
  total: number;
  ready: number;
  rows: ImportThread[];
}
export function groupByFolder(rows: ImportThread[], folders: ImportFolder[]): FolderGroup[] {
  const known = new Map(folders.map((f) => [f.folder ?? "", f]));
  const groups = new Map<string, FolderGroup>();
  for (const thread of rows) {
    const key = thread.folder ?? "";
    let group = groups.get(key);
    if (!group) {
      const f = known.get(key);
      group = { key, folder: thread.folder, exists: f?.exists ?? thread.folderExists, total: f?.total ?? 0, ready: f?.ready ?? 0, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(thread);
  }
  for (const group of groups.values()) group.total = Math.max(group.total, group.rows.length);
  return [...groups.values()];
}

/** A folder's header count: «12 chat · 1 importabile». */
export const groupCount = (group: Pick<FolderGroup, "total" | "ready">) => {
  const chats = tPlural("settings.import.chats", group.total, { count: count(group.total) });
  return group.ready ? `${chats} · ${tPlural("settings.import.group.ready", group.ready, { count: count(group.ready) })}` : chats;
};

/** A further page joined to those read: a thread the list moved between two pages is not shown twice. */
export function mergeRows(rows: ImportThread[], more: ImportThread[]) {
  const seen = new Set(rows.map((t) => t.id));
  return [...rows, ...more.filter((t) => !seen.has(t.id))];
}

/** A row as the running batch has left it: a thread it just imported reads as imported, with its chat. */
export function withMade(thread: ImportThread, made: ReadonlyMap<string, string>): ImportThread {
  const conversationId = made.get(thread.id);
  if (!conversationId || !importable(thread.state)) return thread;
  const { reason: _, ...rest } = thread;
  return { ...rest, state: "imported", conversationId };
}

/** What the page asks the core for: the listed ids, or every importable thread the search and the folder keep. */
export function selectionFor(picked: { all: boolean; ids: Iterable<string>; search?: string; folder?: string }): ImportSelection {
  if (!picked.all) return { threads: [...picked.ids] };
  return { all: true, ...(picked.search ? { search: picked.search } : {}), ...(picked.folder !== undefined ? { folder: picked.folder } : {}) };
}

/** The list's own query, without its page. */
export function listParams(query: { search: string; state: StateFilter; folder?: string }) {
  return { state: query.state, ...(query.search ? { search: query.search } : {}), ...(query.folder !== undefined ? { folder: query.folder } : {}) };
}

/** «N chat, in M progetti, K senza progetto, X aggiornate; circa Y MB nel database, circa Z minuti; escluse: W.» */
export function planSummary(plan: ImportPlan) {
  const parts = [tPlural("settings.import.chats", plan.threads, { count: count(plan.threads) })];
  if (plan.projects.length) parts.push(tPlural("settings.import.plan.projects", plan.projects.length, { count: count(plan.projects.length) }));
  if (plan.projectless) parts.push(t("settings.import.plan.projectless", { count: count(plan.projectless) }));
  if (plan.updates) parts.push(tPlural("settings.import.plan.updates", plan.updates, { count: count(plan.updates) }));
  const skipped = plan.skipped.reduce((n, s) => n + s.threads, 0);
  const said = { parts: parts.join(", "), size: sizeLabel(plan.bytes), duration: durationLabel(plan.ms) };
  return skipped ? t("settings.import.plan.summarySkipped", { ...said, skipped: count(skipped) }) : t("settings.import.plan.summary", said);
}

/** The batch's title: a batch a quit cut, in the wait before it goes on, does not say «in corso». */
export const jobTitle = (job: Pick<ImportJob, "state" | "resumesAt">) => (job.state === "running" && job.resumesAt ? t("settings.import.job.resuming") : JOB_TITLE[job.state]);
export const JOB_TITLE: Readonly<Record<ImportJob["state"], string>> = {
  get running() {
    return t("settings.import.job.title.running");
  },
  get stopping() {
    return t("settings.import.job.title.stopping");
  },
  get stopped() {
    return t("settings.import.job.title.stopped");
  },
  get done() {
    return t("settings.import.job.title.done");
  },
  get failed() {
    return t("settings.import.job.title.failed");
  },
};
/** The batch's button: «Ferma» while it works, «Riprendi» once stopped, «Riprova» for the threads that failed. */
export const JOB_ACTION: Readonly<Partial<Record<ImportJob["state"], string>>> = {
  get running() {
    return t("settings.import.job.action.stop");
  },
  get stopping() {
    return t("settings.import.job.action.stopping");
  },
  get stopped() {
    return t("settings.import.job.action.resume");
  },
  get failed() {
    return t("common.retry");
  },
};

/** The batch in a sentence: what it is doing, and what pressing its button would do. */
export function jobSays(job: ImportJob, now = Date.now()) {
  const left = Math.max(0, job.total - job.done - job.failed);
  switch (job.state) {
    case "running":
      if (job.resumesAt) return t("settings.import.job.says.resumes");
      return t("settings.import.job.says.running");
    case "stopping":
      // The core stops between two turns of a thread, not at its end (docs/import.md, «Le parti»).
      return t("settings.import.job.says.stopping");
    case "stopped":
      return t(job.failed ? "settings.import.job.says.stoppedRetry" : "settings.import.job.says.stopped", { count: count(left) });
    case "failed":
      return tPlural("settings.import.job.says.failed", job.failed, { count: count(job.failed) });
    case "done":
      return tPlural("settings.import.job.says.done", job.done, {
        ago: agoLabel(job.updatedAt, now),
        count: count(job.done),
        skipped: job.skipped ? t("settings.import.job.says.skipped", { count: count(job.skipped) }) : "",
      });
  }
}

/** A stopped batch's chat left halfway: it is in Cadrega already, and goes on from there. */
export function halfwaySays(job: ImportJob) {
  if (job.state !== "stopped" || !job.current) return undefined;
  // A thread among the chats made is whole: a `current` left from before a restart does not make it halfway.
  if (job.chats.some((c) => c.threadId === job.current!.threadId)) return undefined;
  const { title, turns } = job.current;
  return tPlural("settings.import.job.halfway", turns, { title: title || t("settings.import.untitled"), count: count(turns) });
}

/** «120 di 340 · 2 non riuscite · circa 4 minuti alla fine». */
export function jobLine(job: ImportJob) {
  const parts = [t("settings.import.job.line.progress", { done: count(job.done), total: count(job.total) })];
  if (job.failed) parts.push(tPlural("settings.import.job.line.failed", job.failed, { count: count(job.failed) }));
  if (job.state === "running" && !job.resumesAt && job.etaMs !== undefined) parts.push(t("settings.import.job.line.eta", { duration: durationLabel(job.etaMs) }));
  return parts.join(" · ");
}
export const jobShare = (job: ImportJob) => (job.total ? Math.min(1, (job.done + job.failed) / job.total) : 1);

/** How importing one thread by its link went. */
export function refSays(result: ImportResult & { state?: "ready" | "importing" }) {
  const title = result.title || t("settings.import.untitled");
  const note = result.note ? ` ${result.note}` : "";
  if (result.state === "importing") return t("settings.import.ref.importing", { title, note });
  const turns = tPlural("settings.import.turns", result.turns, { count: count(result.turns) });
  if (result.outcome === "created") return t("settings.import.ref.created", { title, turns, note });
  if (result.outcome === "updated") return t("settings.import.ref.updated", { title, turns, note });
  // Nothing added for a reason the core gives (the thread changed, the chat went on here, it is
  // Cadrega's own): «era già aggiornata» would say the opposite of it.
  if (result.note) return t("settings.import.ref.noted", { title, note: result.note });
  return t("settings.import.ref.unchanged", { title });
}

/** Where the list was read from, and when. */
export function readSays(list: Pick<ImportListResult, "homes" | "readAt"> & { searched?: string[] }, now = Date.now()) {
  const and = (words: string[]) => (words.length === 1 ? words[0]! : t("settings.import.and", { list: words.slice(0, -1).join(", "), last: words.at(-1)! }));
  // No home found: where it was looked for, which no account's name says.
  if (!list.homes.length)
    return list.searched?.length ? t("settings.import.read.searched", { places: and(list.searched.map(homePath)) }) : t("settings.import.read.none");
  return t("settings.import.read.from", { homes: and(list.homes.map((h) => h.label)), ago: agoLabel(list.readAt, now) });
}

/** What «Importa tutte» leaves out with this search, and why: «“Tutte” ne lascia fuori 2. Nate in Cadrega: …» */
export function leftOutSays(leftOut: { reason: string; threads: number }[] | undefined) {
  const n = (leftOut ?? []).reduce((sum, l) => sum + l.threads, 0);
  if (!n) return "";
  return t("settings.import.leftOut", { count: count(n), reasons: (leftOut ?? []).map((l) => l.reason).join(" ") });
}

/** A request's error as the page shows it; the core's one English refusal in Italian. */
export function failure(error: unknown) {
  const text = String(error).replace(/^Error: /, "");
  return /^Importing chats is unavailable/.test(text) ? t("settings.import.unavailable") : text;
}
