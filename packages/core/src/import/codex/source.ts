import { stat } from "node:fs/promises";
import { CodexNormalizer } from "../../../../providers/src/codex-normalizer";
import type { TurnEmitter } from "../../../../providers/src/types";
import type { ImportSource, KnownLanes, ReadReport, SourceKind, SourceListing, SourceThread, SourceTurn } from "../source";
import { firstRecord, readStateRows, recordCount, rolloutLines, scanRollouts, threadNames, type RolloutFile, type StateRow } from "./files";
import { threadTurns } from "./rollout";
import { ImportProblem } from "../problem";

/** A Codex home this machine has: the CLI's, and each Cadrega Codex account's. */
export interface CodexHome {
  path: string;
  label: string;
  instanceId?: string;
}

const ORIGINS: [RegExp, string][] = [
  [/^codex desktop$/i, "App Codex"],
  [/^codex_work_desktop$/i, "App Codex (lavoro)"],
  [/^codex[-_](tui|cli)/i, "Codex CLI"],
  [/^codex_exec$/i, "codex exec"],
  [/^codex_sdk/i, "SDK di Codex"],
  [/^(codex_)?vscode/i, "Estensione Codex"],
  [/^cadrega|^probe$/i, "Cadrega"],
];
function originOf(originator: string, source: string) {
  for (const [pattern, label] of ORIGINS) if (pattern.test(originator)) return label;
  if (originator) return originator;
  if (source === "exec") return "codex exec";
  if (source === "cli") return "Codex CLI";
  if (source === "vscode") return "App Codex";
  return "Codex";
}
/** Uncompressed: as a compressed file's header says, or (a header without it) about three to one, as Codex's files are. */
const rawBytes = (list: RolloutFile[]) => list.reduce((n, f) => n + (f.zst ? (f.raw ?? f.bytes * 3) : f.bytes), 0);
const firstWords = (text: string) => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 80 ? clean.slice(0, 79).replace(/\s+\S*$/, "") + "…" : clean;
};
const dateLabel = (at: number) => new Date(at).toLocaleDateString("it-IT", { day: "numeric", month: "long", year: "numeric" });

/**
 * Codex as a source of chats (docs/import.md): the list from its thread table,
 * read through a copy, joined with its rollout files; a thread from its files.
 * Never its app-server: started on the person's home it writes there.
 */
export class CodexSource implements ImportSource {
  readonly id = "codex" as const;
  readonly provider = "codex" as const;
  private files = new Map<string, Map<string, RolloutFile[]>>();
  private metas = new Map<string, { key: string; meta: any }>();
  private cache?: SourceListing;
  private reading?: Promise<SourceListing>;
  constructor(private options: { homes(): CodexHome[]; scratch: string }) {}

  /** How many records a listed thread has, when that is cheap to know (its newest file plain). */
  async records(id: string, home: string) {
    const list = this.files.get(home)?.get(id);
    return list ? recordCount(list) : undefined;
  }

  list(refresh = false): Promise<SourceListing> {
    if (!refresh && this.cache && Date.now() - this.cache.readAt < 60_000) return Promise.resolve(this.cache);
    this.reading ??= this.read().finally(() => (this.reading = undefined));
    return this.reading;
  }

  /**
   * A thread by its id; with `home`, the one of that home. The same id may be in two
   * homes (a copied home, an account's): without a home, the first account's comes first.
   */
  async thread(id: string, home?: string): Promise<SourceThread | null> {
    const order = this.options.homes().map((h) => h.path);
    const find = (listing: SourceListing) =>
      listing.threads
        .filter((t) => t.id === id && (!home || t.home === home))
        .sort((a, b) => order.indexOf(a.home) - order.indexOf(b.home))[0] ?? null;
    return find(await this.list()) ?? find(await this.list(true));
  }

  turns(thread: SourceThread, options: { after?: string | null; cut: { chars: number }; report?: ReadReport }) {
    const files = this.files.get(thread.home) ?? new Map();
    return threadTurns(files, thread.id, { after: options.after ?? null, children: true, cut: options.cut, ...(options.report ? { report: options.report } : {}) });
  }

  async replay(thread: SourceThread, turn: SourceTurn, emitter: TurnEmitter, known: KnownLanes, before: (frame: { at: number; key: string; print?: string }) => void) {
    const normalizer = new CodexNormalizer(emitter);
    normalizer.setRoot(thread.id);
    normalizer.seed(
      [...known].map(([nativeThreadId, lane]) => ({
        agentId: lane.agentId,
        name: lane.name,
        toolUseIds: [],
        nativeThreadId,
        activationId: lane.activationId,
      })),
    );
    let lost = 0;
    for (const frame of turn.frames) {
      before(frame);
      // A frame the normalizer refuses (over a bound it keeps) costs that row, not the turn.
      try {
        normalizer.accept(frame.message);
      } catch {
        lost++;
      }
      await emitter.flushMedia().catch(() => {});
    }
    if (lost) throw new ImportProblem(`${lost} ${lost === 1 ? "attività del turno non si è potuta" : "attività del turno non si sono potute"} leggere: sono nel thread originale di Codex.`);
  }

  private async read(): Promise<SourceListing> {
    const started = performance.now();
    const threads: SourceThread[] = [];
    const homes: SourceListing["homes"] = [];
    const searched: string[] = [];
    const seen = new Set<string>();
    for (const home of this.options.homes()) {
      if (seen.has(home.path)) continue;
      seen.add(home.path);
      searched.push(home.path);
      // A home is a folder that is there: one an account names but this computer does not have is none.
      if (!(await stat(home.path).then((s) => s.isDirectory(), () => false))) continue;
      const [files, rows, names] = await Promise.all([
        scanRollouts(home.path),
        readStateRows(home.path, this.options.scratch),
        threadNames(home.path),
      ]);
      this.files.set(home.path, files);
      let count = 0;
      for (const [id, list] of files) {
        const row = rows?.get(id);
        const thread = row ? fromRow(home.path, row, list, names.get(id)) : await this.fromFiles(home.path, id, list, names.get(id));
        // The table calls it empty: its rollout has the last word.
        if (thread.kind === "empty" && (await this.hasWords(list))) thread.kind = "chat";
        threads.push(thread);
        count++;
      }
      // A thread Codex lists whose files are gone: shown, and why it cannot come.
      for (const row of rows?.values() ?? [])
        if (!files.has(row.id)) {
          threads.push({ ...fromRow(home.path, row, [], names.get(row.id)), kind: "missing" });
          count++;
        }
      homes.push({ path: home.path, label: home.label, threads: count });
    }
    threads.sort((a, b) => b.updatedAt - a.updatedAt);
    this.cache = { threads, homes, searched, readAt: Date.now(), readMs: Math.round(performance.now() - started) };
    return this.cache;
  }

  private words = new Map<string, { key: string; found: boolean }>();
  /** Whether a thread's rollout holds a person's message, reading at most its first 4 MB. */
  private async hasWords(list: RolloutFile[]) {
    const key = list.map((f) => `${f.path}:${f.mtime}`).join("|");
    const cached = this.words.get(list[0]!.path);
    if (cached?.key === key) return cached.found;
    let found = false;
    for (const file of list) {
      const { lines, close } = rolloutLines(file.path);
      let read = 0;
      try {
        for await (const line of lines) {
          read += line.length;
          if (line.includes('"UserMessage"') || line.includes('"user_message"')) {
            found = true;
            break;
          }
          if (read > 4_000_000) break;
        }
      } catch {
        /* unreadable: not a chat it can show */
      } finally {
        close();
      }
      if (found) break;
    }
    this.words.set(list[0]!.path, { key, found });
    return found;
  }

  /** A thread Codex's table does not have (an older Codex, another home): its first record says enough. */
  private async fromFiles(home: string, id: string, list: RolloutFile[], name?: string): Promise<SourceThread> {
    const first = list[0]!;
    const key = `${first.path}:${first.mtime}`;
    let meta = this.metas.get(first.path)?.key === key ? this.metas.get(first.path)!.meta : undefined;
    if (meta === undefined) {
      meta = (await firstRecord(first.path))?.payload ?? null;
      this.metas.set(first.path, { key, meta });
    }
    const source = meta?.source;
    const parentId = typeof source === "object" ? source?.subagent?.thread_spawn?.parent_thread_id : undefined;
    const kind: SourceKind = parentId ? "subagent" : typeof source === "object" && source?.subagent ? "review" : "chat";
    const createdAt = Date.parse(meta?.timestamp ?? "") || first.mtime;
    const updatedAt = Math.max(...list.map((f) => f.mtime));
    const originator = String(meta?.originator ?? "");
    return {
      id,
      title: name ?? `Thread del ${dateLabel(createdAt)}`,
      folder: typeof meta?.cwd === "string" && meta.cwd ? meta.cwd : null,
      ...(meta?.git?.branch ? { branch: String(meta.git.branch) } : {}),
      createdAt,
      updatedAt,
      bytes: list.reduce((n, f) => n + f.bytes, 0),
      rawBytes: rawBytes(list),
      origin: originOf(originator, typeof source === "string" ? source : ""),
      ownOrigin: /^cadrega|^probe$/i.test(originator),
      home,
      archived: list.every((f) => f.archived),
      kind,
      ...(parentId ? { parentId: String(parentId) } : {}),
    };
  }
}

function fromRow(home: string, row: StateRow, list: RolloutFile[], name?: string): SourceThread {
  const sub = row.parentId || /thread_spawn/.test(row.source) || row.threadSource === "subagent";
  const review = !sub && (/subagent/.test(row.source) || /guardian/.test(row.threadSource));
  // `has_user_event` is 0 on every row of Codex 0.160, so only 1 says something. Empty is a
  // thread whose table has both columns, both blank: an older table without them says nothing,
  // and the rollout is read before the list calls it empty (`hasWords`).
  const blank = row.hasUserEvent !== true && row.firstUserMessage !== null && row.preview !== null && !row.firstUserMessage.trim() && !row.preview.trim();
  const kind: SourceKind = sub ? "subagent" : review ? "review" : blank ? "empty" : "chat";
  const createdAt = row.createdAt || Math.min(...list.map((f) => f.mtime), Date.now());
  const title = name || row.name || row.title || firstWords(row.firstUserMessage || row.preview || "") || `Thread del ${dateLabel(createdAt)}`;
  return {
    id: row.id,
    title,
    folder: row.cwd || null,
    ...(row.branch ? { branch: row.branch } : {}),
    createdAt,
    updatedAt: row.updatedAt || Math.max(0, ...list.map((f) => f.mtime)),
    bytes: list.reduce((n, f) => n + f.bytes, 0),
    rawBytes: rawBytes(list),
    origin: originOf(row.originator, row.source),
    ownOrigin: /^cadrega|^probe$/i.test(row.originator),
    home,
    archived: row.archived || (list.length > 0 && list.every((f) => f.archived)),
    kind,
    ...(row.parentId ? { parentId: row.parentId } : {}),
    ...(row.model ? { model: row.model } : {}),
  };
}
