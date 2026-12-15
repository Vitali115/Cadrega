import { z } from "zod";

/**
 * Chats brought into Cadrega from another app (docs/import.md). A source is
 * read (its list, one thread, how to go on with it natively) apart from the
 * importing, which is the same for every source: only Codex is read today.
 */
export const IMPORT_SOURCES = ["codex"] as const;
export type ImportSourceId = (typeof IMPORT_SOURCES)[number];
const source = z.enum(IMPORT_SOURCES);

/**
 * Where a thread stands for Cadrega:
 * - `new`: it can be imported;
 * - `imported`: a chat of Cadrega holds it whole;
 * - `behind`: a chat holds it, and the thread has gone on since (importing again brings the rest);
 * - `cadrega`: it is a Cadrega chat's own native session, not a chat of another app;
 * - `unavailable`: it cannot be imported, `reason` says why.
 */
export const IMPORT_STATES = ["new", "imported", "behind", "cadrega", "unavailable"] as const;
export type ImportState = (typeof IMPORT_STATES)[number];

/** One thread of a source, as the list shows it. Never its content past its title. */
export interface ImportThread {
  source: ImportSourceId;
  id: string;
  /** Its name in the app, or its first words. */
  title: string;
  /** The folder it worked in, as the app recorded it. */
  folder: string | null;
  /** That folder exists on this machine now. */
  folderExists: boolean;
  /** The branch it worked on, when the app recorded it. */
  branch?: string;
  createdAt: number;
  /** Its last activity: what the imported chat's date becomes. */
  updatedAt: number;
  /** Bytes of its files on disk (compressed ones as they are). */
  bytes: number;
  /** Who made it: «Codex app», «Codex CLI», «Cadrega»… */
  origin: string;
  /** The home it lives in, and the Cadrega account that uses that home, if one does. */
  home: { path: string; label: string; instanceId?: string };
  archived: boolean;
  state: ImportState;
  /** Why it cannot be imported, or what being in Cadrega means here, in plain words: true for this thread and its chat. */
  reason?: string;
  /** The chat that holds it (imported) or uses it (cadrega). */
  conversationId?: string;
  /**
   * Its chat takes nothing more from it: the thread changed in Codex in a way the chat cannot
   * follow (`imported.changed`). The row's state is `imported`; `reason` says what can be done.
   */
  changed?: boolean;
  /** «Importa di nuovo da capo» works for it now: it changed, and its chat has no turns of the person's own and none at work. */
  fresh?: boolean;
  /** A sub-agent's thread: the thread that started it. */
  parentId?: string;
}

export interface ImportFolder {
  folder: string | null;
  exists: boolean;
  total: number;
  /** Threads of it that «Importa tutte» would import now. */
  ready: number;
}

/** What importing a selection would do, before it is done. */
export interface ImportPlan {
  threads: number;
  /** Chats that would sit in a project, by folder. */
  projects: { folder: string; chats: number }[];
  /** Chats whose folder is not on this machine: without a project until one is made for it. */
  projectless: number;
  /** Threads already held by a chat that would only get what they gained since. */
  updates: number;
  /** What is left out, and why. */
  skipped: { reason: string; threads: number }[];
  /** Estimated growth of Cadrega's database, in bytes. */
  bytes: number;
  /** Estimated duration, in milliseconds. */
  ms: number;
  /** That size and duration are estimates, and what they depend on, in a sentence (always given by the core). */
  estimate?: string;
  /** Chats that arrive archived: archived in the source, or (a large batch) idle for more than two weeks. */
  archived: number;
}

/** A selection of threads: listed ids, or every thread a filter keeps. */
export const importSelectionSchema = z.object({
  source: source.default("codex"),
  threads: z.array(z.string().min(1).max(200)).max(5000).optional(),
  /** Every importable thread the filter keeps, Cadrega's own excluded. */
  all: z.boolean().default(false),
  search: z.string().max(200).optional(),
  folder: z.string().max(4096).optional(),
});
export type ImportSelection = z.input<typeof importSelectionSchema>;

/** A batch at work, or the last one: it survives a restart and goes on where it stopped. */
export interface ImportJob {
  id: string;
  /**
   * `stopped`: the person pressed «Ferma» (it stays so across restarts until «Riprendi»);
   * `failed`: it ended with threads that failed, which «Riprendi» tries again.
   */
  state: "running" | "stopping" | "stopped" | "done" | "failed";
  total: number;
  done: number;
  failed: number;
  skipped: number;
  /** The thread being read now, and how far into its turns. */
  current?: { threadId: string; title: string; turns: number };
  /** Chats made or brought up to date by this batch, the latest first (at most 50). */
  chats: { threadId: string; conversationId: string; title: string }[];
  /**
   * The threads that failed, each with why: «Riprendi» puts them back in the queue. `error` is the
   * import's own sentence, what it means for the person; `detail` the technical message, for a tooltip.
   */
  errors: { threadId: string; title: string; error: string; detail?: string }[];
  startedAt: number;
  updatedAt: number;
  /** Measured pace, for what is left. */
  etaMs?: number;
  /** A large batch: its threads idle since before this arrive archived (docs/import.md, «Nella barra laterale»). */
  archiveBefore?: number;
  /** A batch a quit cut, waiting to go on after the start: when it does. */
  resumesAt?: number;
}

/** How one import went. */
export interface ImportResult {
  conversationId: string;
  /** `created`: a new chat; `updated`: an existing one got the turns the thread gained; `unchanged`: nothing to add. */
  outcome: "created" | "updated" | "unchanged";
  turns: number;
  items: number;
  title: string;
  /** What the person should know: a folder that is missing, a chat already continued here. */
  note?: string;
}

/** A link a person copies from the ChatGPT app (`codex://threads/<id>`), or the bare id. */
export function importRef(ref: string): { source: ImportSourceId; id: string } | null {
  const text = ref.trim();
  const link = /^codex:\/\/threads\/([0-9a-f][0-9a-f-]{7,63})\/?(?:[?#].*)?$/i.exec(text);
  if (link) return { source: "codex", id: link[1]!.toLowerCase() };
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text))
    return { source: "codex", id: text.toLowerCase() };
  return null;
}

export const importCommands = [
  /** The threads the sources have, a page at a time, with how many of each state and folder. */
  z.object({
    method: z.literal("import.list"),
    source: source.default("codex"),
    search: z.string().max(200).optional(),
    folder: z.string().max(4096).optional(),
    state: z.enum([...IMPORT_STATES, "all"]).default("all"),
    /** Sub-agents' threads too (they are part of their parent's). */
    subagents: z.boolean().default(false),
    offset: z.number().int().min(0).default(0),
    limit: z.number().int().min(1).max(500).default(100),
    /** Read the sources again now instead of the last reading (at most a minute old). */
    refresh: z.boolean().default(false),
  }),
  /** What importing a selection would do: chats, projects, size, time. Nothing is written. */
  z.object({ method: z.literal("import.plan"), selection: importSelectionSchema }),
  /** One thread, by its id or its link: imported, or brought up to date. */
  z.object({
    method: z.literal("import.thread"),
    ref: z.string().min(1).max(300),
    /** Again from scratch, into a new chat that replaces the one there is (archived, not deleted). */
    fresh: z.boolean().default(false),
  }),
  /** A selection in the background, in steps; `import.status` follows it. */
  z.object({ method: z.literal("import.start"), selection: importSelectionSchema }),
  z.object({ method: z.literal("import.stop") }),
  z.object({ method: z.literal("import.resume") }),
  z.object({ method: z.literal("import.status") }),
  /**
   * Whether the first Codex turn of an imported chat forks the thread natively
   * (the default) or goes on from Cadrega's history. Not shown in the app: for
   * when the person asks.
   */
  z.object({
    method: z.literal("import.settings"),
    nativeFork: z.boolean().optional(),
  }),
] as const;

export type ImportListResult = {
  threads: ImportThread[];
  total: number;
  /** The threads the search and the folder keep, by state. */
  counts: Record<ImportState, number>;
  /** What «Importa tutte» would import with this search and folder: the plan's `threads` for it. */
  importable: number;
  /** Threads that could be imported one by one but «Importa tutte» leaves out, and why. */
  leftOut: { reason: string; threads: number }[];
  folders: ImportFolder[];
  /** When the sources were read, and how long it took. */
  readAt: number;
  readMs: number;
  /** The Codex homes found (an existing folder each). */
  homes: { path: string; label: string; threads: number }[];
  /** Where Codex homes were looked for, found or not. */
  searched: string[];
};
