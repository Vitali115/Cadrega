import { DatabaseSync, type StatementSync } from "node:sqlite";
import { createReadStream } from "node:fs";
import { mkdirSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { createZstdDecompress } from "node:zlib";
import type { TokenCounts, UsageDay, UsageProvider } from "@cadrega/contracts";
import { antigravityWorkspaces, readAntigravity } from "./antigravity";
import { lookup, price, type RateTable } from "./pricing";
import {
  MARKERS,
  MARKER_WINDOW,
  claudeOpenTurn,
  claudeState,
  codexOpenTurn,
  codexState,
  grokState,
  lineTime,
  parseClaudeLine,
  parseCodexLine,
  parseGrokLine,
  type ClaudeState,
  type CodexState,
  type Facts,
  type GrokState,
  type LimitSample,
  type Parsed,
  type Tier,
  type TranscriptProvider,
  type TurnSpan,
  type UsageRecord,
} from "./transcripts";

/**
 * Every transcript Cadrega has read, folded into a SQLite file of its own
 * (`<dataDir>/usage/ledger.sqlite`), in the usage worker:
 * - `files`: one row per transcript, by a name that survives Codex compressing
 *   a rollout (`.jsonl` → `.jsonl.zst`) or archiving it; its read offset, a hash
 *   of the bytes before it, the parser's state, and what the file says about
 *   its session (folder, originator, parent, title).
 * - `usage`: Codex tokens per file, quarter hour, model and tier.
 * - `responses`: Claude and Grok tokens, one row per response, because the
 *   same response sits in a fork's or a resumed session's file too and must
 *   count once, for the session that first had it.
 * - `turns`: each turn's start and end; `limits`: the rollouts' Codex windows.
 * Nothing expires: a transcript the harness deletes (Claude Code keeps 30 days)
 * is marked `gone` and keeps counting. A file with the same size and mtime is
 * skipped; one that grew resumes at its offset when the 64 bytes before it are
 * unchanged; anything else is read again.
 */

/**
 * The harnesses the ledger reads: the line transcripts, and Antigravity's
 * databases. "demo" is the diagnostic provider's, written as Grok writes its
 * own (`<dir>/<cwd>/<session>/updates.jsonl`), so the smokes and the pictures
 * show what chats used without a model (docs/orchestra.md). Mistral Vibe is named so that its
 * sources and sessions pass through, but nothing of it is read: Vibe writes no record per
 * response, only a running total per session (`logs/session/unified/<id>/meta.json`).
 */
export type LedgerProvider = TranscriptProvider | "antigravity" | "mistral" | "demo";
export interface Source {
  instanceId: string;
  provider: UsageProvider | "antigravity" | "demo";
  /** sessions/ or projects/ folder (Codex's archived_sessions/ is a second source). */
  dir: string;
}
/** A chat's native sessions, as Orchestra asks what its own turns used (docs/orchestra.md). */
export interface SpentQuery {
  /** The chat: what it used is answered under this key. */
  id: string;
  /** Only what was used from then on: a fork's copy has its original's history, not its spending. */
  since: number;
  sessions: Array<{ session: string; provider: LedgerProvider; instance: string; cwd: string; at: number }>;
}
/** Tokens of a chat, dollars where the models' prices are known, and the tokens of those whose price is not. */
export interface SpentFigures {
  tokens: number;
  cost: number;
  unpriced: number;
}
/** The parser a harness's lines are read with: the diagnostic provider writes Grok's. */
const parserOf = (provider: LedgerProvider): TranscriptProvider =>
  provider === "demo" ? "grok" : (provider as TranscriptProvider);
type Counts = [number, number, number, number, number, number, number]; // input, cached, write, write1h, output, reasoning, responses
export interface FileRow {
  id: number;
  provider: LedgerProvider;
  instance: string;
  session: string;
  parent: string | null;
  subagent: boolean;
  cwd: string | null;
  origin: string | null;
  title: string | null;
  branch: string | null;
  firstAt: number | null;
  lastAt: number | null;
  gone: boolean;
}
/** Tokens of one file, quarter hour, model and tier, with what the harness said they cost. */
export interface SliceUsage {
  file: number;
  q: number;
  model: string;
  tier: Tier;
  counts: Counts;
  cost: number;
}
export interface SliceTurn {
  file: number;
  start: number;
  end: number;
  model?: string;
}

const DAY = 86_400_000;
const QUARTER = 900_000;
const GUARD = 64;
const CHUNK = 1 << 20;
const NEWLINE = 0x0a;
/** Claude Code's record of a prompt queued (`queue-operation`): written when the person's
 * prompt comes, just before it, so it is their moment, not the agent's. */
const QUEUED = Buffer.from('"type":"queue-operation"');
const TIERS: Tier[] = ["", "priority", "flex"];
const tierId = (tier: Tier | undefined) => Math.max(0, TIERS.indexOf(tier ?? ""));
const SCHEMA = 2;

/** A 53-bit hash of a de-duplication key (cyrb53): collisions are negligible at this scale. */
export function hash53(text: string, seed = 0) {
  let h1 = 0xdeadbeef ^ seed,
    h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}
const fnv = (buffer: Buffer) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < buffer.length; i++) {
    h ^= buffer[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
};

interface Listed {
  path: string;
  size: number;
  mtime: number;
  source: Source;
  /** The name a file keeps across compression and archiving. */
  key: string;
  zst: boolean;
  /** When the file was created: of two sessions with one response, the older has it. */
  born: number;
  /** Workspace known by the caller when reading an Antigravity session outside a full scan. */
  cwd?: string;
}
const accepted = (provider: LedgerProvider, name: string) =>
  provider === "mistral"
    ? false
    : provider === "grok" || provider === "demo"
      ? name === "updates.jsonl"
      : provider === "codex"
        ? name.endsWith(".jsonl") || name.endsWith(".jsonl.zst")
        : provider === "antigravity"
          ? name.endsWith(".db")
          : name.endsWith(".jsonl");

/** Size and mtime of one transcript, including SQLite's `-wal` where Antigravity writes first. */
async function statTranscript(provider: LedgerProvider, path: string) {
  const s = await stat(path).catch(() => null);
  if (!s?.isFile()) return null;
  let size = s.size;
  let mtime = s.mtimeMs;
  if (provider === "antigravity") {
    const wal = await stat(`${path}-wal`).catch(() => null);
    if (wal) {
      size += wal.size;
      mtime = Math.max(mtime, wal.mtimeMs);
    }
  }
  return { size, mtime, born: s.birthtimeMs > 0 ? s.birthtimeMs : mtime };
}

async function listFiles(source: Source, since: number): Promise<Listed[] | null> {
  const found: Listed[] = [];
  let present = true;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      if (depth === 0) present = false;
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path, depth + 1);
        continue;
      }
      if (!entry.isFile() || !accepted(source.provider, entry.name)) continue;
      const s = await statTranscript(source.provider, path);
      if (!s) continue;
      if (s.mtime < since) continue;
      const zst = entry.name.endsWith(".zst");
      // Codex rollouts are unique by name (they carry the thread id): a moved or
      // compressed rollout is the same file. Others are named by their place.
      const key =
        source.provider === "codex"
          ? `${source.instanceId}|${zst ? entry.name.slice(0, -4) : entry.name}`
          : `${source.instanceId}|${relative(source.dir, path)}`;
      found.push({ path, size: s.size, mtime: s.mtime, source, key, zst, born: s.born });
    }
  };
  await walk(source.dir, 0);
  return present ? found : null;
}

type State = CodexState | ClaudeState | GrokState;
const factsOf = (provider: TranscriptProvider, state: State): Facts =>
  provider === "codex" ? ((state as CodexState).facts ?? { session: (state as CodexState).session }) : (state as ClaudeState | GrokState).facts;
function freshState(provider: TranscriptProvider, path: string): State {
  if (provider === "codex") return codexState();
  if (provider === "claude") return claudeState(path.includes(`${sep}subagents${sep}`));
  // ~/.grok/sessions/<url-encoded cwd>/<session>/updates.jsonl
  let cwd: string | undefined;
  try {
    cwd = decodeURIComponent(basename(dirname(dirname(path))));
  } catch {
    cwd = undefined;
  }
  return grokState(cwd?.startsWith("/") ? cwd : undefined);
}

export class Ledger {
  readonly db: DatabaseSync;
  private models = new Map<string, number>();
  private names = new Map<number, string>();
  private q: Record<string, StatementSync> = {};
  /** Bumped by every write: reports cache on it. */
  generation = 0;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=OFF;");
    const version = Number((this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
    if (version !== SCHEMA) {
      // The ledger is rebuilt from the transcripts: an old layout is dropped.
      this.db.exec("DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS models; DROP TABLE IF EXISTS usage; DROP TABLE IF EXISTS responses; DROP TABLE IF EXISTS turns; DROP TABLE IF EXISTS limits;");
      this.db.exec(`
        CREATE TABLE files(id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, path TEXT NOT NULL, provider TEXT NOT NULL, instance TEXT NOT NULL,
          size INTEGER NOT NULL, mtime REAL NOT NULL, offset INTEGER NOT NULL, guard_len INTEGER NOT NULL, guard_hash INTEGER NOT NULL,
          complete INTEGER NOT NULL DEFAULT 0, born REAL NOT NULL DEFAULT 0, state TEXT, session TEXT NOT NULL DEFAULT '', parent TEXT, subagent INTEGER NOT NULL DEFAULT 0,
          cwd TEXT, origin TEXT, title TEXT, branch TEXT, first_at INTEGER, last_at INTEGER, gone INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX files_session ON files(session);
        CREATE TABLE models(id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
        CREATE TABLE usage(file INTEGER NOT NULL, q INTEGER NOT NULL, model INTEGER NOT NULL, tier INTEGER NOT NULL,
          input INTEGER NOT NULL, cached INTEGER NOT NULL, write INTEGER NOT NULL, write1h INTEGER NOT NULL, output INTEGER NOT NULL,
          reasoning INTEGER NOT NULL, responses INTEGER NOT NULL, cost REAL NOT NULL DEFAULT 0, PRIMARY KEY(file, q, model, tier)) WITHOUT ROWID;
        CREATE INDEX usage_q ON usage(q);
        CREATE TABLE responses(key INTEGER PRIMARY KEY, file INTEGER NOT NULL, at INTEGER NOT NULL, model INTEGER NOT NULL, tier INTEGER NOT NULL,
          input INTEGER NOT NULL, cached INTEGER NOT NULL, write INTEGER NOT NULL, write1h INTEGER NOT NULL, output INTEGER NOT NULL,
          reasoning INTEGER NOT NULL, cost REAL NOT NULL DEFAULT 0, copy INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX responses_at ON responses(at);
        CREATE TABLE turns(file INTEGER NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, model INTEGER, PRIMARY KEY(file, start)) WITHOUT ROWID;
        CREATE INDEX turns_end ON turns(end);
        CREATE TABLE limits(file INTEGER NOT NULL, at INTEGER NOT NULL, window TEXT NOT NULL, used REAL NOT NULL, resets INTEGER NOT NULL, minutes INTEGER NOT NULL);
        CREATE INDEX limits_at ON limits(at);
        PRAGMA user_version=${SCHEMA};`);
    }
    // What one chat's sessions used (Orchestra, `spent`): read by file, not through every response since then.
    this.db.exec("CREATE INDEX IF NOT EXISTS responses_file ON responses(file, at)");
    for (const row of this.db.prepare("SELECT id, name FROM models").all() as Array<{ id: number; name: string }>) {
      this.models.set(row.name, row.id);
      this.names.set(row.id, row.name);
    }
    const s = (sql: string) => this.db.prepare(sql);
    this.q = {
      file: s("SELECT * FROM files WHERE key=?"),
      insertFile: s(
        "INSERT INTO files(key,path,provider,instance,size,mtime,offset,guard_len,guard_hash,complete,state,session,parent,subagent,cwd,origin,title,branch,first_at,last_at,born,gone) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0) RETURNING id",
      ),
      updateFile: s(
        "UPDATE files SET path=?,size=?,mtime=?,offset=?,guard_len=?,guard_hash=?,complete=?,state=?,session=?,parent=?,subagent=?,cwd=?,origin=?,title=?,branch=?,first_at=?,last_at=?,born=?,gone=0 WHERE id=?",
      ),
      moveFile: s("UPDATE files SET path=?, size=?, gone=0 WHERE id=?"),
      present: s("UPDATE files SET gone=0 WHERE id=? AND gone=1"),
      model: s("INSERT INTO models(name) VALUES(?) RETURNING id"),
      clearUsage: s("DELETE FROM usage WHERE file=?"),
      clearTurns: s("DELETE FROM turns WHERE file=?"),
      clearLimits: s("DELETE FROM limits WHERE file=?"),
      usage: s(
        "INSERT INTO usage(file,q,model,tier,input,cached,write,write1h,output,reasoning,responses,cost) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(file,q,model,tier) DO UPDATE SET input=input+excluded.input,cached=cached+excluded.cached,write=write+excluded.write,write1h=write1h+excluded.write1h,output=output+excluded.output,reasoning=reasoning+excluded.reasoning,responses=responses+excluded.responses,cost=cost+excluded.cost",
      ),
      // A response belongs to the session that produced it: a fork's copy only
      // stands in while the original is unread; of two originals, the older file's.
      response: s(
        "INSERT INTO responses(key,file,at,model,tier,input,cached,write,write1h,output,reasoning,cost,copy) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET file=excluded.file, copy=excluded.copy WHERE responses.file<>excluded.file AND (excluded.copy < responses.copy OR (excluded.copy = responses.copy AND COALESCE((SELECT born FROM files WHERE id=responses.file),0) > ?))",
      ),
      turn: s("INSERT INTO turns(file,start,end,model) VALUES(?,?,?,?) ON CONFLICT(file,start) DO UPDATE SET end=MAX(end,excluded.end), model=COALESCE(excluded.model,model)"),
      limit: s("INSERT INTO limits(file,at,window,used,resets,minutes) VALUES(?,?,?,?,?,?)"),
    };
  }

  private modelId(name: string) {
    let id = this.models.get(name);
    if (id === undefined) {
      id = Number((this.q.model!.get(name) as { id: number }).id);
      this.models.set(name, id);
      this.names.set(id, name);
    }
    return id;
  }

  private workspaces = new Map<string, Map<string, string>>();
  /** Reads what changed since the last scan, newest files first; `full` also marks deleted transcripts. */
  async scan(sources: Source[], since: number, options: { full?: boolean; between?: () => Promise<void> } = {}) {
    const started = Date.now();
    this.workspaces.clear();
    for (const source of sources) if (source.provider === "antigravity") this.workspaces.set(source.dir, await antigravityWorkspaces(source.dir));
    let read = 0,
      bytes = 0;
    const files: Listed[] = [];
    const present: Source[] = [];
    for (const source of sources) {
      const listed = await listFiles(source, since);
      if (!listed) continue;
      present.push(source);
      files.push(...listed);
    }
    files.sort((a, b) => b.mtime - a.mtime);
    // A rollout and its compressed copy side by side: the plain one is current.
    const byKey = new Map<string, Listed>();
    for (const f of files) {
      const other = byKey.get(f.key);
      if (!other || (other.zst && !f.zst)) byKey.set(f.key, f);
    }
    const seen = new Set<number>();
    for (const f of byKey.values()) {
      const row = this.q.file!.get(f.key) as Record<string, unknown> | undefined;
      const id = row ? Number(row.id) : 0;
      if (id) seen.add(id);
      if (row && row.path === f.path && Number(row.size) === f.size && Number(row.mtime) === f.mtime) {
        if (row.gone) this.q.present!.run(id);
        continue;
      }
      // Compressed or archived with its mtime kept: the same bytes, nothing to read.
      if (row && row.path !== f.path && Number(row.mtime) === f.mtime && Number(row.complete) === 1 && (f.zst || basename(String(row.path)) === basename(f.path))) {
        this.q.moveFile!.run(f.path, f.size, id);
        this.generation++;
        continue;
      }
      const resume = row && row.path === f.path && !f.zst && f.size > Number(row.size) ? row : undefined;
      const result = await this.read(f, row, resume);
      if (result === null) continue; // unreadable now: keep what was counted
      if (result) seen.add(result.id);
      read++;
      bytes += result ? result.bytes : 0;
      await options.between?.();
    }
    if (options.full && present.length) {
      // Transcripts the harness removed keep counting; they are only marked.
      const instances = new Set(present.map((s) => s.instanceId));
      const all = this.db.prepare("SELECT id, instance, provider, key FROM files WHERE gone=0").all() as Array<{ id: number; instance: string; provider: string; key: string }>;
      const providers = new Set(present.map((s) => `${s.instanceId}|${s.provider}`));
      const mark = this.db.prepare("UPDATE files SET gone=1 WHERE id=?");
      for (const row of all)
        if (!seen.has(row.id) && instances.has(row.instance) && providers.has(`${row.instance}|${row.provider}`)) {
          mark.run(row.id);
          this.generation++;
        }
    }
    return { files: byKey.size, read, bytes, ms: Date.now() - started };
  }

  /** Lines of a file from `start`, decompressed when it is a `.zst`. */
  private async *chunks(f: Listed, start: number): AsyncGenerator<Buffer> {
    if (f.zst) {
      const stream = createReadStream(f.path).pipe(createZstdDecompress());
      for await (const chunk of stream) yield chunk as Buffer;
      return;
    }
    const handle = await open(f.path, "r");
    try {
      const buffer = Buffer.alloc(CHUNK);
      let offset = start;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, CHUNK, offset);
        if (!bytesRead) break;
        offset += bytesRead;
        // The buffer is reused: hand out a copy.
        yield Buffer.from(buffer.subarray(0, bytesRead));
      }
    } finally {
      await handle.close().catch(() => {});
    }
  }

  /** An Antigravity conversation is read whole: its rows change in place. */
  private readDatabase(f: Listed, row: Record<string, unknown> | undefined): { id: number; bytes: number } | null {
    let parsed;
    try {
      const workspace =
        this.workspaces.get(f.source.dir)?.get(basename(f.path, ".db")) ??
        (typeof row?.cwd === "string" ? row.cwd : undefined) ??
        f.cwd;
      parsed = readAntigravity(f.path, workspace);
    } catch {
      return null;
    }
    const { records, turns, facts } = parsed;
    const values = [f.path, f.size, f.mtime, f.size, 0, 0, 1, null, facts.session, null, 0, facts.cwd ?? null, facts.origin ?? null, null, null, facts.firstAt ?? null, facts.lastAt ?? null, f.born] as const;
    this.db.exec("BEGIN");
    let id: number;
    try {
      if (row) {
        id = Number(row.id);
        this.q.updateFile!.run(...values, id);
        this.db.prepare("DELETE FROM responses WHERE file=?").run(id);
        this.q.clearTurns!.run(id);
      } else id = Number((this.q.insertFile!.get(f.key, f.path, "antigravity", f.source.instanceId, ...values.slice(1)) as { id: number }).id);
      for (const r of records) {
        const t = r.tokens;
        this.q.response!.run(hash53(r.key!), id, r.at, this.modelId(r.model), 0, t.input, t.cachedInput, t.cacheWrite, 0, t.output, t.reasoning, 0, 0, f.born);
      }
      for (const t of turns) this.q.turn!.run(id, t.start, t.end, null);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.generation++;
    return { id, bytes: f.size };
  }

  private async read(f: Listed, row: Record<string, unknown> | undefined, resume: Record<string, unknown> | undefined): Promise<{ id: number; bytes: number } | null> {
    if (f.source.provider === "antigravity") return this.readDatabase(f, row);
    const provider = parserOf(f.source.provider);
    let start = 0;
    let state: State = freshState(provider, f.path);
    if (resume && Number(resume.offset) > 0 && Number(resume.guard_len) > 0 && typeof resume.state === "string") {
      try {
        const handle = await open(f.path, "r");
        try {
          const probe = Buffer.alloc(Number(resume.guard_len));
          const { bytesRead } = await handle.read(probe, 0, probe.length, Number(resume.offset) - probe.length);
          if (bytesRead === probe.length && fnv(probe) === Number(resume.guard_hash)) {
            start = Number(resume.offset);
            state = JSON.parse(resume.state) as State;
          }
        } finally {
          await handle.close().catch(() => {});
        }
      } catch {
        return null;
      }
    }
    const markers = MARKERS[provider].map((m) => Buffer.from(m));
    const window = MARKER_WINDOW[provider];
    const records: UsageRecord[] = [];
    const turns: TurnSpan[] = [];
    const limits: LimitSample[] = [];
    const facts0 = factsOf(provider, state);
    const take = (line: Buffer) => {
      // A queued prompt's record ends no turn: taken as the last record before the prompt,
      // it stretched the turn before over the hours nobody worked (a turn of 9 h 26 min
      // between two prompts, the agent done after 14 min; 2026-11-07).
      if (provider === "claude" && line.includes(QUEUED)) return;
      let at = provider === "grok" ? null : lineTime(line);
      // Claude's first "timestamp" key may be a tool's own field: one far from the
      // session's last record is not trusted (parsed records carry their own).
      if (at !== null && provider === "claude" && facts0.lastAt && Math.abs(at - facts0.lastAt) > 3 * DAY) at = null;
      const head = window === Infinity || line.length <= window ? line : line.subarray(0, window);
      let parsed: Parsed | null = null;
      if (markers.some((m) => head.includes(m))) {
        const text = line.toString("utf8");
        parsed =
          provider === "codex"
            ? parseCodexLine(text, state as CodexState, at)
            : provider === "claude"
              ? parseClaudeLine(text, state as ClaudeState, at)
              : parseGrokLine(text, state as GrokState);
      } else if (at !== null) touch(provider, state, at);
      if (!parsed) return;
      if (parsed.records) records.push(...parsed.records);
      if (parsed.turn) turns.push(parsed.turn);
      if (parsed.limits) limits.push(...parsed.limits);
    };
    let consumed = start;
    let guardBytes: Buffer[] = [];
    try {
      let carry: Buffer[] = [];
      for await (const chunk of this.chunks(f, start)) {
        let from = 0;
        for (let nl = chunk.indexOf(NEWLINE, from); nl !== -1; nl = chunk.indexOf(NEWLINE, from)) {
          const piece = chunk.subarray(from, nl);
          const line = carry.length ? Buffer.concat([...carry, piece]) : piece;
          carry = [];
          consumed += line.length + 1;
          take(line);
          from = nl + 1;
        }
        if (from < chunk.length) carry.push(chunk.subarray(from));
        // The bytes before the offset are the end of the last chunk that had a newline.
        if (!f.zst && from > 0) guardBytes = [chunk.subarray(0, from)];
      }
      // A compressed rollout is finished: its last line counts even without a newline.
      if (f.zst && carry.length) take(Buffer.concat(carry));
    } catch {
      return null;
    }
    const open_ = provider === "codex" ? codexOpenTurn(state as CodexState) : provider === "claude" ? claudeOpenTurn(state as ClaudeState) : null;
    if (open_) turns.push(open_);
    // The guard: up to 64 bytes before the offset, from the last chunk read.
    let guard: [number, number] = [0, 0];
    if (!f.zst && consumed > 0) {
      const tail = Buffer.concat(guardBytes);
      const length = Math.min(GUARD, consumed - start, tail.length);
      if (length > 0) guard = [length, fnv(tail.subarray(tail.length - length))];
      else if (resume) guard = [Number(resume.guard_len), Number(resume.guard_hash)];
    }
    const facts = factsOf(provider, state);
    if (row && !resume && row.state && typeof row.state === "string") {
      // Read again from the start: the old facts are a fallback for what this read lacks.
      try {
        const old = factsOf(provider, JSON.parse(row.state) as State);
        for (const k of ["cwd", "origin", "title", "branch", "parent"] as const) if (!facts[k] && old[k]) (facts as unknown as Record<string, unknown>)[k] = old[k];
      } catch {
        /* the old state is only a fallback */
      }
    }
    // Read to its last byte: a copy with the same mtime (compressed, archived) is the same file.
    const complete = f.zst || consumed === f.size ? 1 : 0;
    const values = [
      f.path,
      f.size,
      f.mtime,
      f.zst ? f.size : consumed,
      guard[0],
      guard[1],
      complete,
      JSON.stringify(state),
      facts.session || "",
      facts.parent ?? null,
      facts.subagent ? 1 : 0,
      facts.cwd ?? null,
      facts.origin ?? null,
      facts.title ?? null,
      facts.branch ?? null,
      facts.firstAt ?? null,
      facts.lastAt ?? null,
      f.born,
    ] as const;
    this.db.exec("BEGIN");
    let id: number;
    try {
      if (row) {
        id = Number(row.id);
        this.q.updateFile!.run(...values, id);
        if (!resume) {
          this.q.clearUsage!.run(id);
          this.q.clearTurns!.run(id);
          this.q.clearLimits!.run(id);
        }
      } else {
        id = Number((this.q.insertFile!.get(f.key, f.path, f.source.provider, f.source.instanceId, ...values.slice(1)) as { id: number }).id);
      }
      for (const r of records) {
        const t = r.tokens;
        const model = this.modelId(r.model);
        const tier = tierId(r.tier);
        if (provider === "codex")
          this.q.usage!.run(id, Math.floor(r.at / QUARTER), model, tier, t.input, t.cachedInput, t.cacheWrite, t.cacheWrite1h ?? 0, t.output, t.reasoning, 1, r.cost ?? 0);
        else {
          const key = r.key === null ? hash53(`${f.key}:${r.at}:${r.model}:${t.input + t.cachedInput + t.cacheWrite + t.output}`) : hash53(r.key);
          this.q.response!.run(key, id, r.at, model, tier, t.input, t.cachedInput, t.cacheWrite, t.cacheWrite1h ?? 0, t.output, t.reasoning, r.cost ?? 0, r.copy ? 1 : 0, f.born);
        }
      }
      for (const t of turns) if (t.end >= t.start) this.q.turn!.run(id, t.start, t.end, t.model ? this.modelId(t.model) : null);
      for (const l of limits) this.q.limit!.run(id, l.at, l.windowId, l.usedPercent, l.resetsAt, l.windowMinutes);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.generation++;
    return { id, bytes: (f.zst ? f.size : consumed) - start };
  }

  /* -------------------------------------------------------------- reads */

  files(): FileRow[] {
    return (this.db.prepare("SELECT id,provider,instance,session,parent,subagent,cwd,origin,title,branch,first_at,last_at,gone FROM files").all() as Array<Record<string, unknown>>).map(
      (r) => ({
        id: Number(r.id),
        provider: r.provider as LedgerProvider,
        instance: String(r.instance),
        session: String(r.session ?? ""),
        parent: (r.parent as string | null) ?? null,
        subagent: Number(r.subagent) === 1,
        cwd: (r.cwd as string | null) ?? null,
        origin: (r.origin as string | null) ?? null,
        title: (r.title as string | null) ?? null,
        branch: (r.branch as string | null) ?? null,
        firstAt: r.first_at === null ? null : Number(r.first_at),
        lastAt: r.last_at === null ? null : Number(r.last_at),
        gone: Number(r.gone) === 1,
      }),
    );
  }

  /** Tokens in [since, until), per file, quarter hour, model and tier. */
  usage(since: number, until: number): SliceUsage[] {
    const q0 = Math.floor(since / QUARTER),
      q1 = Math.ceil(until / QUARTER);
    const out: SliceUsage[] = [];
    const push = (r: Record<string, unknown>) =>
      out.push({
        file: Number(r.file),
        q: Number(r.q),
        model: this.names.get(Number(r.model)) ?? "",
        tier: TIERS[Number(r.tier)] ?? "",
        counts: [Number(r.input), Number(r.cached), Number(r.write), Number(r.write1h), Number(r.output), Number(r.reasoning), Number(r.responses)],
        cost: Number(r.cost),
      });
    for (const r of this.db.prepare("SELECT * FROM usage WHERE q>=? AND q<?").all(q0, q1) as Array<Record<string, unknown>>) push(r);
    for (const r of this.db
      .prepare(
        `SELECT file, at/${QUARTER} AS q, model, tier, SUM(input) AS input, SUM(cached) AS cached, SUM(write) AS write, SUM(write1h) AS write1h, SUM(output) AS output, SUM(reasoning) AS reasoning, COUNT(*) AS responses, SUM(cost) AS cost FROM responses WHERE at>=? AND at<? GROUP BY file, q, model, tier`,
      )
      .all(q0 * QUARTER, q1 * QUARTER) as Array<Record<string, unknown>>)
      push(r);
    return out;
  }
  turns(since: number, until: number): SliceTurn[] {
    return (this.db.prepare("SELECT file,start,end,model FROM turns WHERE end>=? AND start<?").all(since, until) as Array<Record<string, unknown>>).map((r) => ({
      file: Number(r.file),
      start: Number(r.start),
      end: Number(r.end),
      ...(r.model !== null ? { model: this.names.get(Number(r.model)) } : {}),
    }));
  }
  coverage() {
    return (
      this.db
        .prepare("SELECT provider, instance, MIN(first_at) AS since, COUNT(*) AS files, SUM(gone) AS gone FROM files GROUP BY provider, instance")
        .all() as Array<Record<string, unknown>>
    ).map((r) => ({ provider: String(r.provider), instance: String(r.instance), since: r.since === null ? null : Number(r.since), files: Number(r.files), gone: Number(r.gone ?? 0) }));
  }

  /* ------------------------------------------- the titlebar menu's figures */

  private instanceRows(sources: Source[], since: number, until: number) {
    const instances = new Set(sources.map((s) => s.instanceId));
    const files = new Map(this.files().map((f) => [f.id, f] as const));
    return this.usage(since, until).flatMap((u) => {
      const f = files.get(u.file);
      return f && instances.has(f.instance) ? [{ ...u, at: u.q * QUARTER, instance: f.instance, provider: f.provider as UsageProvider, session: f.parent && f.subagent ? f.parent : f.session || String(f.id) }] : [];
    });
  }
  /** Tokens per local day, instance and model, in [sinceDay, untilDay]. */
  days(sources: Source[], timeZone: string, sinceDay: string, untilDay: string): UsageDay[] {
    const dayOf = dayFormatter(timeZone);
    // Days are local: read a day more on each side and cut by the local date.
    const since = Date.parse(`${sinceDay}T00:00:00Z`) - DAY;
    const until = Date.parse(`${untilDay}T00:00:00Z`) + 2 * DAY;
    const out = new Map<string, UsageDay & { files: Set<string> }>();
    for (const c of this.instanceRows(sources, since, until)) {
      const day = dayOf(c.at);
      if (day < sinceDay || day > untilDay) continue;
      const key = `${day}\u0000${c.instance}\u0000${c.model}`;
      let row = out.get(key);
      if (!row)
        out.set(key, (row = { day, instanceId: c.instance, provider: c.provider, model: c.model, tokens: zero(), records: 0, sessions: 0, files: new Set() }));
      add(row.tokens, c.counts);
      row.records += c.counts[6];
      row.files.add(c.session);
    }
    return [...out.values()]
      .map(({ files, ...row }) => ({ ...row, sessions: files.size }))
      .sort((a, b) => a.day.localeCompare(b.day) || a.instanceId.localeCompare(b.instanceId) || a.model.localeCompare(b.model));
  }
  /** Per instance: tokens of today and of the last seven local days. */
  totals(sources: Source[], timeZone: string, now = Date.now()) {
    const dayOf = dayFormatter(timeZone);
    const today = dayOf(now);
    const first = dayOf(now - 6 * DAY);
    const out: Record<string, { today: number; week: number }> = {};
    for (const s of sources) out[s.instanceId] ??= { today: 0, week: 0 };
    for (const c of this.instanceRows(sources, now - 8 * DAY, now + DAY)) {
      const day = dayOf(c.at);
      if (day < first || day > today) continue;
      const sum = c.counts[0] + c.counts[1] + c.counts[2] + c.counts[4];
      const row = (out[c.instance] ??= { today: 0, week: 0 });
      row.week += sum;
      if (day === today) row.today += sum;
    }
    return out;
  }
  /** Codex main-allowance values read from the rollouts, oldest first. */
  limits(sources: Source[], since: number) {
    const instances = new Set(sources.map((s) => s.instanceId));
    return (
      this.db
        .prepare("SELECT f.instance AS instance, l.at AS at, l.window AS window, l.used AS used, l.resets AS resets, l.minutes AS minutes FROM limits l JOIN files f ON f.id=l.file WHERE l.at>=? ORDER BY l.at")
        .all(since) as Array<Record<string, unknown>>
    )
      .filter((r) => instances.has(String(r.instance)))
      .map((r) => ({ instanceId: String(r.instance), windowId: String(r.window), usedPercent: Number(r.used), resetsAt: Number(r.resets), windowMinutes: Number(r.minutes), at: Number(r.at) }));
  }
  /* --------------------------------------------- what Orchestra's chats used */

  /**
   * What some chats' native sessions have used since a moment each, their
   * files read up to now first (docs/orchestra.md, "Priorità, consumi e
   * budget"). Only those files are touched, never every transcript: the ones
   * the ledger knows by session (and their sub-agents'), read on from their
   * offset when they grew; a session it does not know yet is looked for where
   * its harness writes it (Claude: its project folder; Codex: the folders of
   * its days, sub-agent threads included; Grok and the diagnostic provider:
   * its session folder; Antigravity: its conversation database `<id>.db`).
   * Each file is read once per call, however many ask.
   */
  async spent(sources: Source[], queries: SpentQuery[], rates: RateTable): Promise<Record<string, SpentFigures>> {
    const fresh = new Map<string, number | null>();
    const out: Record<string, SpentFigures> = {};
    for (const query of queries) {
      const files = new Set<number>();
      for (const want of query.sessions) for (const id of await this.sessionFiles(sources, want, fresh)) files.add(id);
      out[query.id] = this.figures([...files], query.since, rates);
    }
    return out;
  }

  /** The files of a session, read up to now: its own, and its sub-agents' a few levels down. */
  private async sessionFiles(sources: Source[], want: SpentQuery["sessions"][number], fresh: Map<string, number | null>) {
    const mine = sources.filter((s) => s.instanceId === want.instance && s.provider === want.provider);
    if (!mine.length || !want.session) return [];
    const known = () => this.db.prepare("SELECT key, path FROM files WHERE session=?").all(want.session) as Array<{ key: string; path: string }>;
    // Codex keeps a day's rollouts in one folder: reading its changed files finds a new
    // session and the sub-agent threads it spawned, without walking every day.
    if (want.provider === "codex")
      for (const source of mine) for (const dir of codexDays(source.dir, want.at)) for (const f of await listedIn(source, dir)) await this.fresh(f, fresh);
    if (!known().length) for (const f of await locate(mine, want)) await this.fresh(f, fresh);
    for (const row of known()) {
      const source = mine.find((s) => row.path.startsWith(s.dir + sep)) ?? mine[0]!;
      const f = await listedAt(source, row.path, row.key);
      if (f) await this.fresh(want.provider === "antigravity" && want.cwd ? { ...f, cwd: want.cwd } : f, fresh);
      // Claude writes each sub-agent to a file of its own beside the session's, made when it
      // starts: the folder is listed at every read, or one started after the first read would
      // never count (the review of 14 November 2026: 100 tokens read where 1,100 were used).
      if (want.provider === "claude" && basename(row.path) === `${want.session}.jsonl`)
        for (const each of await listedIn(source, join(dirname(row.path), want.session, "subagents"))) await this.fresh(each, fresh);
    }
    // Claude's sub-agents share the session's id; Codex's are threads of their own that name it.
    const ids = new Set((this.db.prepare("SELECT id FROM files WHERE session=?").all(want.session) as Array<{ id: number }>).map((r) => Number(r.id)));
    let parents = [want.session];
    for (let depth = 0; depth < 4 && parents.length; depth++) {
      const rows = this.db
        .prepare(`SELECT id, session, key, path FROM files WHERE subagent=1 AND parent IN (${parents.map(() => "?").join(",")})`)
        .all(...parents) as Array<{ id: number; session: string; key: string; path: string }>;
      parents = [];
      for (const row of rows) {
        if (ids.has(Number(row.id))) continue;
        ids.add(Number(row.id));
        if (row.session) parents.push(row.session);
        const source = mine.find((s) => row.path.startsWith(s.dir + sep));
        const f = source ? await listedAt(source, row.path, row.key) : null;
        if (f) await this.fresh(f, fresh);
      }
    }
    return [...ids];
  }

  /** A file read up to its end, once per call: what scan does for one file. */
  private async fresh(f: Listed, done: Map<string, number | null>) {
    if (done.has(f.key)) return done.get(f.key) ?? null;
    const row = this.q.file!.get(f.key) as Record<string, unknown> | undefined;
    let id: number | null = row ? Number(row.id) : null;
    if (row && row.path === f.path && Number(row.size) === f.size && Number(row.mtime) === f.mtime) {
      if (row.gone) this.q.present!.run(Number(row.id));
    } else if (row && row.path !== f.path && Number(row.mtime) === f.mtime && Number(row.complete) === 1 && (f.zst || basename(String(row.path)) === basename(f.path))) {
      this.q.moveFile!.run(f.path, f.size, Number(row.id));
      this.generation++;
    } else {
      const resume = row && row.path === f.path && !f.zst && f.size > Number(row.size) ? row : undefined;
      const result = await this.read(f, row, resume);
      if (result) id = result.id;
    }
    done.set(f.key, id);
    return id;
  }

  /**
   * Tokens and dollars of some files since a moment, priced as the usage
   * window prices them: what a harness reported wins over the list price, and
   * a model without a known price counts its tokens apart (`unpriced`).
   * A fork's copy of a response is never the chat's own.
   */
  private figures(files: number[], since: number, rates: RateTable): SpentFigures {
    const out: SpentFigures = { tokens: 0, cost: 0, unpriced: 0 };
    if (!files.length) return out;
    const list = files.map((id) => Math.trunc(id)).join(",");
    const sums =
      "model, tier, cost>0 AS paid, SUM(input) AS input, SUM(cached) AS cached, SUM(write) AS write, SUM(write1h) AS write1h, SUM(output) AS output, SUM(reasoning) AS reasoning, SUM(cost) AS cost";
    const rows = [
      ...(this.db.prepare(`SELECT ${sums} FROM usage WHERE file IN (${list}) AND q>=? GROUP BY model, tier, paid`).all(Math.floor(since / QUARTER)) as Array<Record<string, unknown>>),
      ...(this.db.prepare(`SELECT ${sums} FROM responses WHERE file IN (${list}) AND at>=? AND copy=0 GROUP BY model, tier, paid`).all(since) as Array<Record<string, unknown>>),
    ];
    for (const r of rows) {
      const tokens = {
        input: Number(r.input),
        cachedInput: Number(r.cached),
        cacheWrite: Number(r.write),
        cacheWrite1h: Number(r.write1h),
        output: Number(r.output),
        reasoning: Number(r.reasoning),
      };
      const sum = tokens.input + tokens.cachedInput + tokens.cacheWrite + tokens.output;
      out.tokens += sum;
      if (Number(r.paid) === 1) {
        out.cost += Number(r.cost);
        continue;
      }
      const priced = price(lookup(rates, this.names.get(Number(r.model)) ?? ""), TIERS[Number(r.tier)] ?? "", tokens);
      if (priced) out.cost += priced.cost;
      else out.unpriced += sum;
    }
    return out;
  }

  close() {
    this.db.close();
  }
}

/** A file of a source as a scan lists it: the same key, so a file is never counted under two. */
async function listedAt(source: Source, path: string, key?: string): Promise<Listed | null> {
  const s = await statTranscript(source.provider, path);
  if (!s) return null;
  const name = basename(path);
  const zst = name.endsWith(".zst");
  return {
    path,
    size: s.size,
    mtime: s.mtime,
    source,
    key:
      key ??
      (source.provider === "codex"
        ? `${source.instanceId}|${zst ? name.slice(0, -4) : name}`
        : `${source.instanceId}|${relative(source.dir, path)}`),
    zst,
    born: s.born,
  };
}
/** The transcripts directly in one folder of a source. */
async function listedIn(source: Source, dir: string): Promise<Listed[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const out: Listed[] = [];
  for (const name of names) {
    if (!accepted(source.provider, name)) continue;
    const f = await listedAt(source, join(dir, name));
    if (f) out.push(f);
  }
  return out;
}
/** Codex's folders of the days a session may write in: the day it began and the one before (zones), yesterday and today. */
function codexDays(dir: string, at: number) {
  const day = (t: number) => {
    const d = new Date(t);
    return join(dir, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  };
  // Yesterday too: a thread spawned before midnight by a turn read after it.
  return [...new Set([day(at - DAY), day(at), day(Date.now() - DAY), day(Date.now())])];
}
/**
 * Where a harness writes a session the ledger has not read yet. Claude: the
 * session's file in its project folder (named after the folder it ran in, else
 * found among the projects) and its sub-agents beside it; Grok and the
 * diagnostic provider: the session's folder under its working folder's name;
 * Antigravity: `<session>.db` directly in its conversations folder.
 */
async function locate(sources: Source[], want: SpentQuery["sessions"][number]): Promise<Listed[]> {
  const found: Listed[] = [];
  for (const source of sources) {
    if (want.provider === "claude") {
      const named = join(source.dir, want.cwd.replace(/[^a-zA-Z0-9]/g, "-"));
      const folders = (await stat(join(named, `${want.session}.jsonl`)).catch(() => null))
        ? [named]
        : (await readdir(source.dir).catch(() => [] as string[])).map((name) => join(source.dir, name));
      for (const folder of folders) {
        const f = await listedAt(source, join(folder, `${want.session}.jsonl`));
        if (!f) continue;
        found.push(f, ...(await listedIn(source, join(folder, want.session, "subagents"))));
        break;
      }
    } else if (want.provider === "grok" || want.provider === "demo") {
      const named = join(source.dir, encodeURIComponent(want.cwd), want.session, "updates.jsonl");
      const f =
        (await listedAt(source, named)) ??
        (await (async () => {
          for (const name of await readdir(source.dir).catch(() => [] as string[])) {
            const each = await listedAt(source, join(source.dir, name, want.session, "updates.jsonl"));
            if (each) return each;
          }
          return null;
        })());
      if (f) found.push(f);
    } else if (want.provider === "antigravity" && basename(want.session) === want.session) {
      const f = await listedAt(source, join(source.dir, `${want.session}.db`));
      if (f) found.push(want.cwd ? { ...f, cwd: want.cwd } : f);
    }
  }
  return found;
}

/** Keeps the open turn's end and the session's span current on lines that are not parsed. */
function touch(provider: TranscriptProvider, state: State, at: number) {
  const facts = factsOf(provider, state);
  if (!facts.firstAt || at < facts.firstAt) facts.firstAt = at;
  if (!facts.lastAt || at > facts.lastAt) facts.lastAt = at;
  if (provider === "claude") {
    const s = state as ClaudeState;
    if (at > s.lastAt) s.lastAt = at;
  } else if (provider === "codex") {
    const s = state as CodexState;
    if (at > (s.lastAt ?? 0)) s.lastAt = at;
  }
}

const zero = (): TokenCounts => ({ input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 });
function add(t: TokenCounts, c: Counts) {
  t.input += c[0];
  t.cachedInput += c[1];
  t.cacheWrite += c[2];
  t.output += c[4];
  t.reasoning += c[5];
}
/** A calendar day in a zone, `YYYY-MM-DD` (en-CA orders the parts). */
export function dayFormatter(timeZone: string) {
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    format = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", year: "numeric", month: "2-digit", day: "2-digit" });
  }
  const cache = new Map<number, string>();
  return (at: number) => {
    // Quarter hours share a day in every zone but Chatham's: cache by quarter.
    const q = Math.floor(at / QUARTER);
    let day = cache.get(q);
    if (day === undefined) cache.set(q, (day = format.format(new Date(q * QUARTER))));
    return day;
  };
}
