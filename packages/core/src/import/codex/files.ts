import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createZstdDecompress } from "node:zlib";
import { DatabaseSync } from "node:sqlite";

/**
 * Codex's files, read and never written (docs/import.md). Rollouts are named
 * `rollout-<time>-<thread>[_<segment>].jsonl[.zst]` under `sessions/Y/M/D` and
 * `archived_sessions`; Codex compresses idle ones, and a thread that went on
 * later has more than one file (paginated history).
 */
export interface RolloutFile {
  path: string;
  threadId: string;
  /** The later segment's own id; absent on a thread's first file. */
  segment?: string;
  stamp: string;
  zst: boolean;
  bytes: number;
  /** A compressed file's size uncompressed, as its zstd frame header says it (Codex writes it). */
  raw?: number;
  mtime: number;
  archived: boolean;
}
const NAME = /^rollout-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))?\.jsonl(\.zst)?$/;

/**
 * Every rollout of a home, by thread, each thread's files in their order. Only
 * regular files, found without following a link: a link named like a rollout,
 * or a linked folder, could lead out of the home, and nothing outside it is read.
 */
export async function scanRollouts(home: string): Promise<Map<string, RolloutFile[]>> {
  const found: RolloutFile[] = [];
  const walk = async (dir: string, archived: boolean, depth: number) => {
    // The first folders too are checked without following a link: `sessions` linked
    // elsewhere would read rollouts from outside the home. The home itself may be an alias.
    if (depth === 0 && !(await lstat(dir).catch(() => null))?.isDirectory()) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    await Promise.all(
      entries.map(async (entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (depth < 4) await walk(path, archived, depth + 1);
          return;
        }
        const m = NAME.exec(entry.name);
        if (!m) return;
        if (!entry.isFile()) return;
        const s = await lstat(path).catch(() => null);
        if (!s?.isFile()) return;
        const raw = m[4] ? await contentSize(path, s.size, s.mtimeMs) : undefined;
        found.push({ path, threadId: m[2]!, ...(m[3] ? { segment: m[3] } : {}), stamp: m[1]!, zst: !!m[4], bytes: s.size, ...(raw !== undefined ? { raw } : {}), mtime: s.mtimeMs, archived });
      }),
    );
  };
  await walk(join(home, "sessions"), false, 0);
  await walk(join(home, "archived_sessions"), true, 0);
  const threads = new Map<string, RolloutFile[]>();
  for (const file of found) {
    const list = threads.get(file.threadId) ?? [];
    // While Codex compresses a file both forms may be there for a moment: the plain one is whole.
    const twin = list.findIndex((f) => f.segment === file.segment && f.stamp === file.stamp);
    if (twin >= 0) {
      if (list[twin]!.zst && !file.zst) list[twin] = file;
    } else list.push(file);
    threads.set(file.threadId, list);
  }
  for (const list of threads.values())
    list.sort((a, b) => (a.segment ? 1 : 0) - (b.segment ? 1 : 0) || a.stamp.localeCompare(b.stamp));
  return threads;
}

const sizes = new Map<string, { key: string; raw: number | undefined }>();
/**
 * A compressed rollout's size uncompressed, read from its zstd frame header (18 bytes): Codex
 * writes it. Remembered per file. The plan's estimate stands on it (docs/import.md, «Il piano»).
 */
async function contentSize(path: string, bytes: number, mtime: number): Promise<number | undefined> {
  const key = `${bytes}:${mtime}`;
  const known = sizes.get(path);
  if (known?.key === key) return known.raw;
  let raw: number | undefined;
  try {
    const file = await open(path, constants.O_RDONLY);
    try {
      const b = Buffer.alloc(18);
      const { bytesRead } = await file.read(b, 0, 18, 0);
      if (bytesRead >= 6 && b.readUInt32LE(0) === 0xfd2fb528) {
        const d = b[4]!;
        const single = (d >> 5) & 1;
        const fcs = d >> 6 ? [1, 2, 4, 8][d >> 6]! : single ? 1 : 0;
        const at = 5 + (single ? 0 : 1) + [0, 1, 2, 4][d & 3]!;
        if (fcs && at + fcs <= bytesRead)
          raw = fcs === 1 ? b[at]! : fcs === 2 ? b.readUInt16LE(at) + 256 : fcs === 4 ? b.readUInt32LE(at) : Number(b.readBigUInt64LE(at));
      }
    } finally {
      await file.close();
    }
  } catch {
    raw = undefined;
  }
  if (sizes.size > 50_000) sizes.clear();
  sizes.set(path, { key, raw });
  return raw;
}

/**
 * How many records a thread has, when its newest file is plain: the ordinal of its last line,
 * read from the file's end (Codex numbers its records). A compressed one cannot be read from its
 * end: undefined. For the plan's estimate only.
 */
export async function recordCount(list: RolloutFile[]): Promise<number | undefined> {
  const newest = list.at(-1);
  if (!newest || newest.zst || !newest.bytes) return undefined;
  try {
    const file = await open(newest.path, constants.O_RDONLY);
    try {
      for (let want = 16_384; ; want *= 4) {
        const n = Math.min(newest.bytes, want);
        const b = Buffer.alloc(n);
        await file.read(b, 0, n, newest.bytes - n);
        const lines = b.toString("utf8").split("\n");
        // The first piece may be the end of a longer line: only whole lines are read.
        for (let i = lines.length - 1; i >= (n < newest.bytes ? 1 : 0); i--) {
          const m = /"ordinal":(\d+)/.exec(lines[i]!);
          if (m) return Number(m[1]);
        }
        if (n === newest.bytes || want >= 4_194_304) return undefined;
      }
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

/** A rollout's lines, decompressed when it is compressed. The file is opened read-only. */
export function rolloutLines(path: string) {
  const file = createReadStream(path, { flags: "r", highWaterMark: 1 << 20 });
  const input = path.endsWith(".zst") ? file.pipe(createZstdDecompress()) : file;
  file.on("error", (error) => input.destroy(error));
  const lines = createInterface({ input, crlfDelay: Infinity });
  return {
    lines,
    close() {
      lines.close();
      file.destroy();
      if (input !== file) input.destroy();
    },
  };
}

/** The first record of a rollout: its `session_meta`. */
export async function firstRecord(path: string): Promise<any | null> {
  const { lines, close } = rolloutLines(path);
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      return JSON.parse(line);
    }
    return null;
  } catch {
    return null;
  } finally {
    close();
  }
}

/** A row of Codex's own thread table, the columns this reads. */
export interface StateRow {
  id: string;
  createdAt: number;
  updatedAt: number;
  source: string;
  threadSource: string;
  originator: string;
  cwd: string;
  title: string;
  name: string;
  /** `null`: the column is not in this Codex's table, so nothing is known. */
  firstUserMessage: string | null;
  preview: string | null;
  hasUserEvent: boolean | null;
  archived: boolean;
  branch: string;
  model: string;
  parentId?: string;
}

const snapshots = new Map<string, { key: string; rows: Map<string, StateRow> }>();
/**
 * Codex's thread table, read from a copy: a WAL database opened in place, even
 * read-only, writes its `-shm` file, and `~/.codex` must stay as it was. On
 * APFS the copy is a clone and costs nothing; elsewhere 20 MB are copied, only
 * when the database changed since the last reading.
 */
export async function readStateRows(home: string, scratch: string): Promise<Map<string, StateRow> | null> {
  let names: string[];
  try {
    names = await readdir(home);
  } catch {
    return null;
  }
  const db = names
    .map((n) => /^state_(\d+)\.sqlite$/.exec(n))
    .filter((m): m is RegExpExecArray => !!m)
    .sort((a, b) => Number(b[1]) - Number(a[1]))[0]?.[0];
  if (!db) return null;
  const src = join(home, db);
  const version = async () => {
    const [main, wal] = await Promise.all([lstat(src).catch(() => null), lstat(src + "-wal").catch(() => null)]);
    if (!main?.isFile() || (wal && !wal.isFile())) return null;
    return { key: `${main.mtimeMs}:${main.size}:${wal?.mtimeMs ?? 0}:${wal?.size ?? 0}`, wal: !!wal && wal.size > 0 };
  };
  const before = await version();
  if (!before) return null;
  const cached = snapshots.get(home);
  if (cached?.key === before.key) return cached.rows;
  // Codex may write while the database and its WAL are copied one after the other:
  // a copy whose sources changed meanwhile is taken again, at most three times.
  for (let attempt = 0; attempt < 3; attempt++) {
    const dir = join(scratch, `state-${process.pid}-${Date.now()}-${attempt}`);
    await mkdir(dir, { recursive: true });
    try {
      const start = attempt ? await version() : before;
      if (!start) return null;
      const copy = join(dir, "state.sqlite");
      await copyFile(src, copy, constants.COPYFILE_FICLONE);
      if (start.wal) await copyFile(src + "-wal", copy + "-wal", constants.COPYFILE_FICLONE);
      if ((await version())?.key !== start.key) continue;
      const rows = readRows(copy);
      snapshots.set(home, { key: start.key, rows });
      return rows;
    } catch {
      /* a torn copy: taken again */
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }
  return null;
}

function readRows(path: string): Map<string, StateRow> {
  const db = new DatabaseSync(path);
  try {
    const columns = new Set(
      (db.prepare("PRAGMA table_info(threads)").all() as { name: string }[]).map((c) => c.name),
    );
    // An absent column is NULL, never an empty string: an older Codex's table says nothing of it.
    const col = (name: string, fallback = "NULL") => (columns.has(name) ? name : `${fallback} AS ${name}`);
    const rows = db
      .prepare(
        `SELECT id, ${col("created_at", "0")}, ${col("updated_at", "0")}, ${col("created_at_ms", "NULL")}, ${col("updated_at_ms", "NULL")}, ${col("source")}, ${col("thread_source")}, ${col("originator")}, ${col("cwd")}, ${col("title")}, ${col("name")}, ${col("first_user_message")}, ${col("preview")}, ${col("has_user_event")}, ${col("archived", "0")}, ${col("git_branch")}, ${col("model")} FROM threads`,
      )
      .all() as Record<string, unknown>[];
    const parents = new Map<string, string>();
    try {
      for (const edge of db.prepare("SELECT parent_thread_id AS p, child_thread_id AS c FROM thread_spawn_edges").all() as { p: string; c: string }[])
        parents.set(String(edge.c), String(edge.p));
    } catch {
      /* an older Codex: sub-agents are told by their source only */
    }
    const out = new Map<string, StateRow>();
    for (const r of rows) {
      const id = String(r.id);
      const source = String(r.source ?? "");
      let parentId = parents.get(id);
      if (!parentId && source.startsWith("{")) {
        try {
          parentId = JSON.parse(source)?.subagent?.thread_spawn?.parent_thread_id ?? undefined;
        } catch {
          /* not JSON */
        }
      }
      out.set(id, {
        id,
        createdAt: Number(r.created_at_ms ?? 0) || Number(r.created_at ?? 0) * 1000,
        updatedAt: Number(r.updated_at_ms ?? 0) || Number(r.updated_at ?? 0) * 1000,
        source,
        threadSource: String(r.thread_source ?? ""),
        originator: String(r.originator ?? ""),
        cwd: String(r.cwd ?? ""),
        title: String(r.title ?? ""),
        name: String(r.name ?? ""),
        firstUserMessage: r.first_user_message === null || r.first_user_message === undefined ? null : String(r.first_user_message),
        preview: r.preview === null || r.preview === undefined ? null : String(r.preview),
        hasUserEvent: r.has_user_event === null || r.has_user_event === undefined ? null : Number(r.has_user_event) !== 0,
        archived: Number(r.archived ?? 0) !== 0,
        branch: String(r.git_branch ?? ""),
        model: String(r.model ?? ""),
        ...(parentId ? { parentId } : {}),
      });
    }
    return out;
  } finally {
    db.close();
  }
}

/** The names the person gave threads in the app, from `session_index.jsonl` (the latest wins). */
export async function threadNames(home: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    const path = join(home, "session_index.jsonl");
    if (!(await lstat(path)).isFile()) return names;
    const text = await readFile(path, "utf8");
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (typeof row.id === "string" && typeof row.thread_name === "string" && row.thread_name.trim())
          names.set(row.id, row.thread_name.trim());
      } catch {
        /* a line being written */
      }
    }
  } catch {
    /* no index */
  }
  return names;
}
