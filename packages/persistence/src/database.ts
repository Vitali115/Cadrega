import { explainStoredValue } from "./stored-row";
import { withRowSource } from "./row-source";
import { sqlField } from "./sql-field";
import { ProjectionViolation } from "./projection-violation";
import { own } from "../../shared/src/processes";
import { instanceId, JOB_ASKER_TITLE_PREFIX, launchOf, readStateOf } from "../../contracts/src/chat-record";
import { MAX_ITEM_LENGTH, VISIBLE_TEXT_LIMIT, withParts, attachmentMetadata } from "../../contracts/src/activity";
import {
  isToolsGateCall,
  isVisualTool,
  toolsGateActivity,
  toolsGateCall,
  visualOfResult,
  visualRef,
} from "../../contracts/src/visual";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import { constants, copyFileSync, existsSync, unlinkSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type {
  WorkspaceDiff,
  ForkOperation,
  ForkPoint,
  ForkMode,
  ForkProviderSeed,
  Conversation,
  Event,
  Item,
  Page,
  SavedEvent,
  Session,
  Turn,
  HistoryAccess,
  HistoryRead,
  ContextView,
  ContextSnapshot,
  QuestionCheckpoint,
  QueuedMessage,
  Attachment,
  ChatMedia,
  ItemDetail,
  ChatReference,
  ItemPart,
  ExecutionSummary,
  HistorySearchHit,
  HistorySearchScope,
  VisualRef,
} from "@cadrega/contracts";
import { resultRefSchema, type PlanJobReport, type ResultRef } from "../../contracts/src/delegation";
import {
  eventConversationId,
  journalEvent,
} from "../../contracts/src/journal";
import { OrchestraPlanStore, type MixedScore, type PlanIntent, type StoredPlan } from "./orchestra-plan-store";
import { committedEvent } from "./stored-event";
import { storedRow, useRow } from "./stored-row";
import { DIAGNOSTIC, diagnosticJSON, valueDigest } from "./decode";
import { storageCode } from "./errors";
import { startError, startLog, type Reason } from "./start-words";
import { RECENT_CONVERSATIONS, STARTUP_TURNS, startupModel, type InventoryPage, type StartupInventoryPage } from "./inventory";
import { PartProjection, historyText, mergeDetail } from "./parts";
import { scrubSecrets } from "../../shared/src/secrets";
import { searchTerms, type SearchTerms } from "../../shared/src/search-terms";
import { ExecutionProjection, HEARTBEAT_ROW_SQL, scopeOf, summaryStatus } from "./executions";
import { foldEvents, type FoldState } from "./fold";

/**
 * The database file and its WAL, cloned as they are before a migration that
 * older engines cannot read (cadrega.sqlite → cadrega.v14.sqlite). No writer
 * has the file yet. On APFS a clone is instant and shares its blocks until
 * they change; where cloning is not possible none is made, rather than a full
 * copy of gigabytes at startup. An existing snapshot is never replaced.
 */
function snapshot(path: string, tag: string) {
  const target = /\.sqlite$/.test(path)
    ? path.replace(/\.sqlite$/, `.${tag}.sqlite`)
    : `${path}.${tag}`;
  // Linux FICLONE_FORCE forbids a full-copy fallback. COPYFILE_EXCL leaves a pre-existing clone intact.
  const clone = (from: string, to: string) => {
    if (existsSync(to)) throw startError("The archive snapshot before the migration already exists", undefined, { code: "EEXIST" });
    if (process.platform === "linux") return copyFileSync(from, to, constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL);
    own("system copy").execFileSync("/bin/cp", ["-c", from, to], { stdio: "ignore" });
  };
  try {
    if (process.platform !== "darwin" && process.platform !== "linux") throw startError("The archive snapshot before the migration needs APFS", undefined, { code: "ENOTSUP" });
    if (process.platform === "linux" && existsSync(target + "-wal")) throw startError("The archive snapshot before the migration already exists", undefined, { code: "EEXIST" });
    clone(path, target);
    try {
      if (existsSync(path + "-wal")) clone(path + "-wal", target + "-wal");
    } catch (error) {
      if (process.platform === "linux") unlinkSync(target);
      throw error;
    }
  } catch (error) {
    const code = storageCode(error);
    startLog("No snapshot of the archive before the migration ({code})", undefined, { code: process.platform === "linux" && ["ENOTTY", "EOPNOTSUPP", "EXDEV"].includes(code) ? "ENOTSUP" : code });
  }
}

/** A turn as the ruler of chapters reads it (`Database.chapters`). */
export interface ChatChapter {
  itemId: string;
  runId: string;
  /** The person's message, its first 400 characters. */
  text: string;
  provider: string;
  /** The answer's last reply, its first 400 characters; empty while none came. */
  answer: string;
}
/** Raw code-point windows. The bridge composer masks them before clipping. */
export interface BridgeItemDigest {
  itemId: string;
  /** Absent for the person's own words. Never infer a person from a sender's title. */
  by?: string;
  sender?: string;
  length: number;
  head: string;
  tail: string;
}
export interface BridgeTurnDigest {
  ordinal: number;
  id: string;
  status: Turn["status"];
  provider: Turn["selection"]["provider"];
  model?: string;
  startedAt: number;
  endedAt: number | null;
  endSeq: number;
  failure?: string;
  files?: { changed: number; additions: number; deletions: number };
  /** ask remains the first input for readers of the old digest. */
  ask?: BridgeItemDigest;
  inputs?: BridgeItemDigest[];
  totalInputs?: number;
  omittedInputIds?: string[];
  answer?: BridgeItemDigest;
}
export interface BridgeDigest {
  total: number;
  fromOrdinal: number;
  toOrdinal: number;
  firstStartedAt: number | null;
  lastEndedAt: number | null;
  providers: { provider: BridgeTurnDigest["provider"]; model?: string; count: number }[];
  turns: BridgeTurnDigest[];
}
export interface RunAnswer {
  itemId: string;
  /** The visible item's sequence, also for a frozen version. */
  revision: number;
  kind: "assistant" | "notice";
  text: string;
  /** Both lengths are in Unicode code points, as in show --offset. */
  rawLength: number;
  leadingTrimCodePoints: number;
}
export interface HistoryOptions {
  /** Reads this chat instead of the conversation's own. */
  chat?: string;
  /** What a search or the table of chats covers: every chat, or these. */
  across?: "all" | string[];
  kinds?: string[];
  dialog?: boolean;
  turn?: string;
  around?: number;
  oldest?: boolean;
  match?: "all" | "any" | "phrase";
  /** A provider session reads: keys and passwords come back masked. */
  scrub?: boolean;
  /** Found by the search process, best first: the rows to read, if this reader may see them. */
  ranked?: HistorySearchHit[];
  /** The rows hold any of the words, not all of them. */
  partial?: boolean;
}
/** How many hits a search across all chats reads at most before it answers with what it has. */
const SEARCH_SCAN_LIMIT = 5000;
const LITERAL_SCAN_LIMIT = 20_000;
const literalChecks = (terms: SearchTerms, column = "text") =>
  terms.literals.map(() => ` AND instr(${column},?)>0`).join("");
/** Characters of a turn's question and answer in a chat's table of contents. */
const TURN_HEAD = 280;
const BRIDGE_MARGIN = 512;
const BRIDGE_WHOLE_BYTES = 64 * 1024;
const BRIDGE_INPUT_LIMIT = 16;
// Match JS trim() without copying an entire item into the worker for the test.
const NONBLANK = "*[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]*";
const visibleText = (table: "items" | "item_versions") => table === "items" ? historyText : "text";
/** Forks of forks pile their suffixes up: a table shows how many. */
const chatTitle = (title: string) =>
  title.replace(/(?: \(fork\)){2,}$/, (suffix) => ` (fork ×${suffix.split("(fork)").length - 1})`);
/**
 * A fork made before `forkOf` and `forkRoot` existed, with them: its source from
 * its operation (fork → source), its root up the operations' chain.
 * Sources are never deleted while a fork reads them; a cycle stops the walk.
 */
export function forkLinks(c: Conversation, sourceOf: (id: string) => string | undefined): Conversation {
  if (c.forkOf && c.forkRoot) return c;
  const forkOf = c.forkOf ?? sourceOf(c.id);
  if (!forkOf) return c;
  const seen = new Set([c.id]);
  let root = forkOf;
  while (!seen.has(root)) {
    const source = sourceOf(root);
    if (!source) break;
    seen.add(root);
    root = source;
  }
  return { ...c, forkOf, forkRoot: c.forkRoot ?? root };
}
/** Characters of a record in a listing or a search. */
const EXCERPT = 2048;
/** Read past what is shown when masking: a key cut by the window must still be seen whole. */
const MASK_MARGIN = 256;
const firstChars = (text: string, count: number) => Array.from(text).slice(0, count).join("");
type ItemColumn = "native" | "detail" | "attachments";
function itemColumn<T>(row: Record<string,unknown>, column: ItemColumn): T {
  return row.version_key == null
    ? storedRow<T>("items", row.id,row[column],column)
    : storedRow<T>("item_versions",[row.id,row.version_key],row[column],column);
}
/** A row as the CLI gives it: no lineage bookkeeping, nothing empty. */
function historyRow(row: Record<string, unknown>, scrub = false) {
  const { owner: _owner, frozen: _frozen, version_key: _version, turnId, at, attachments, excerpt, ...shown } = row;
  const said = String(excerpt ?? "");
  return {
    ...shown,
    excerpt: firstChars(scrub ? scrubSecrets(said) : said, EXCERPT),
    ...(turnId != null ? { turnId } : {}),
    ...(at != null ? { at } : {}),
    attachments: itemColumn(row,"attachments"),
  };
}
/** Where a hit is in a record already masked: the index's own snippet could cut a key in two. */
function excerptAround(text: string, terms: SearchTerms) {
  // A plain word may occur far before the literal which made this a hit.
  let places = terms.literals.map((term) => text.indexOf(term)).filter((at) => at >= 0);
  if (!places.length) {
    const lower = text.toLowerCase();
    places = terms.plain.map((term) => lower.indexOf(term.toLowerCase())).filter((at) => at >= 0);
  }
  const start = places.length ? Math.max(0, Math.min(...places) - 120) : 0;
  return (start ? "…" : "") + text.slice(start, start + EXCERPT);
}
/** The fields of a result a person's words can reach. Masking twice changes nothing. */
const MASKED_FIELDS = ["text", "excerpt", "title", "chatTitle", "ask", "answer", "label", "bot", "cwd"];
function maskFields<T>(value: T): T {
  if (Array.isArray(value)) return value.map(maskFields) as T;
  if (value === null || typeof value !== "object") return value;
  const row = { ...value } as Record<string, unknown>;
  for (const field of MASKED_FIELDS)
    if (typeof row[field] === "string") row[field] = scrubSecrets(row[field]);
  if (Array.isArray(row.parts)) row.parts = row.parts.map(maskFields);
  return row as T;
}
/** The triggers of `guardLineage`, which a rebuild lifts while it replays. */
const LINEAGE_GUARDS = [
  "lineage_keeps_conversations",
  "lineage_keeps_events",
  "lineage_keeps_items",
  "lineage_keeps_parts",
  "lineage_keeps_versions",
  "lineage_is_fixed",
  "lineage_stays",
];
/** A version's parts (JSON, as saved by `preserve`) as a page shows them. */
export function frozenParts(key: unknown, json: string): ItemPart[] {
  return useRow("item_versions",key,json,() => {
  const rows: { id: string; kind: string; format: string; label: string | null; text: string; revision: number; ord: number; seq: number }[] = storedRow("item_versions",key,json,"parts");
  const room = rows.length ? Math.floor(VISIBLE_TEXT_LIMIT / rows.length) : 0;
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind as ItemPart["kind"],
    format: r.format as ItemPart["format"],
    ...(r.label ? { label: r.label } : {}),
    text: r.text.slice(-room),
    length: r.text.length,
    revision: r.revision,
    order: r.ord,
    seq: r.seq,
  }));
  },"parts");
}
/**
 * Wire 4: a chat's own launch, by the accessor's condition (contracts `launchOf`), on the row that is
 * that record's: a record that reads as JSON, whose id is a text, whose launch has a text id and
 * names (`launch.chat`, a text) that same id, stored under that id (the row's key). This core writes
 * every chat under its record's id, so on every row it writes the index and the accessor bind by one
 * thing. A row stored under another key (hand-made, or an older build's copied id) is outside the
 * index: the engine's rewrite of that chat goes under its own id, and the two rows never collide,
 * as in the installed build. A copy that keeps a launch naming another chat is outside it too. The
 * key is compared column first (`id=json_extract(…)`): so written, SQLite's planner serves the two
 * reads below from the index (an earlier spelling, the column second, scanned every chat).
 * The index is made at every open (the constructor's last statement). Declared to the archive
 * comparisons by their exact texts, methods and occasions (scripts/archive-oracle/wire4.mjs).
 */
const OWN_LAUNCH = "json_valid(data) AND json_type(data,'$.id')='text' AND json_type(data,'$.launch.id')='text' AND json_type(data,'$.launch.chat')='text' AND json_extract(data,'$.launch.chat')=json_extract(data,'$.id') AND id=json_extract(data,'$.id')";
export const LAUNCH_INDEX = `CREATE UNIQUE INDEX IF NOT EXISTS conversations_chat_launch ON conversations(json_extract(data,'$.launch.id')) WHERE ${OWN_LAUNCH}`;
/** Another chat that holds this launch as its own: a search of the index (launch-index.test.ts pins the plan). */
export const LAUNCH_ELSEWHERE = `/* cadrega:launch */ SELECT 1 FROM conversations WHERE ${OWN_LAUNCH} AND json_extract(data,'$.launch.id')=? AND id<>? LIMIT 1`;
/** This chat's row, already holding this launch as its own: by its primary key (without the index). */
export const LAUNCH_HERE = `/* cadrega:launch */ SELECT 1 FROM conversations WHERE id=? AND ${OWN_LAUNCH} AND json_extract(data,'$.launch.id')=?`;
/** A run read whole on one page up to this many records; past it the page says it is cut. */
export const WHOLE_RUN_LIMIT = 5000;
// The installed start's statements, as 0a455ac9 wrote them.
const OUTBOX_ONE = "SELECT data FROM outbox WHERE id=?";
const OUTBOX_ACTIVE = "SELECT data FROM outbox WHERE state IN ('queued','sending','uncertain')";
const QUESTIONS = "SELECT data FROM pending_questions";
const SESSION = "SELECT data FROM session_bindings WHERE conversation_id=? AND provider=? AND instance_id=? AND (? IS NULL OR workspace=?) ORDER BY generation DESC,last_seq DESC LIMIT 1";
const ADMITTED = "SELECT data FROM turns WHERE json_extract(data,'$.inputQueueId')=? LIMIT 1";
// Keep the expressions identical in the index and its read. Only text SQLite can
// parse enters the index. The complementary (normally empty) index finds archives
// needing the historical read, including BLOBs and rows needing a physical diagnosis.
const WORKTREE = "json_extract(data,'$.environment.worktree')";
const BRANCH = "json_extract(data,'$.environment.branch')";
const UPDATED = "COALESCE(json_extract(data,'$.updatedAt'),0)";
const DIFF_TEXT = "typeof(data)='text' AND json_valid(data,2)";
const HAS_BRANCH = `${DIFF_TEXT} AND ${BRANCH} IS NOT NULL AND ${WORKTREE} IS NOT NULL`;
const FINISHED = "end_seq IS NOT NULL AND status<>'running'";
const FOLD_SELECT = `SELECT rowid,id,conversation_id,start_seq,end_seq FROM turns t WHERE ${FINISHED}
  AND NOT EXISTS (SELECT 1 FROM journal_folds f WHERE f.turn_id=t.id)`;
const FOLD_ORDER = "ORDER BY end_seq,rowid LIMIT 1";

// A projection could hide an extension too deep to cross IPC. Keep the
// individual read and its physical diagnosis for unusually nested JSON.
// The worker and the receiving thread have different stack limits.
function deeplyNested(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== "object") return false;
  if (depth >= 128) return true;
  const record = value as Record<string, unknown>;
  for (const key in record)
    if (deeplyNested(record[key], depth + 1)) return true;
  return false;
}

export class Database {
  private db: DatabaseSync;
  private parts: PartProjection;
  private executionRows: ExecutionProjection;
  /** Whether the launch index is there (made at this open): without it no new launch is bound. */
  private launchIndex = false;
  constructor(path: string | DatabaseSync, private readonly replayWarning: (reason: Reason, address?: { table: string; key: unknown }) => void = startLog) {
    this.db = typeof path === "string" ? new DatabaseSync(path) : path;
    this.parts = new PartProjection(this.db);
    this.executionRows = new ExecutionProjection(this.db);
    const version = Number(
      this.db.prepare("PRAGMA user_version").get()!.user_version,
    );
    if (version > 15) {
      this.db.close();
      throw startError("This database was created by a newer Cadrega version");
    }
    // Version 15 lets a fork read its source instead of a copy, and older
    // engines cannot read such forks: before the first start that adds it,
    // the database is kept as it was, beside itself.
    if (version > 0 && version < 15 && typeof path === "string" && path !== ":memory:") snapshot(path, `v${version}`);
    // A new database gives freed pages back a few at a time (`foldJournal`); on one made
    // before, this says what a VACUUM switches it to (scripts/compact-database.mjs).
    this.db.exec("PRAGMA auto_vacuum=INCREMENTAL");
    this.db
      .exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS events_conversation ON events(conversation_id,seq);
      CREATE TABLE IF NOT EXISTS conversations(id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, run_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, provider TEXT NOT NULL, ord INTEGER NOT NULL, seq INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS items_page ON items(conversation_id,ord);
      CREATE TABLE IF NOT EXISTS sessions(conversation_id TEXT NOT NULL, provider TEXT NOT NULL, native_id TEXT NOT NULL, watermark INTEGER NOT NULL, PRIMARY KEY(conversation_id,provider));
      CREATE VIRTUAL TABLE IF NOT EXISTS item_search USING fts5(text, content='items', content_rowid='ord');
      CREATE TABLE IF NOT EXISTS conversation_stats(conversation_id TEXT PRIMARY KEY,items INTEGER NOT NULL,characters INTEGER NOT NULL,watermark INTEGER NOT NULL);`);
    this.db
      .exec(`CREATE TABLE IF NOT EXISTS workspace_diffs(run_id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,turn_id TEXT NOT NULL,data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS workspace_diffs_conversation ON workspace_diffs(conversation_id);
      CREATE TABLE IF NOT EXISTS fork_operations(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,data TEXT NOT NULL);`);
    if (version < 2) {
      this.db.exec(`BEGIN IMMEDIATE;
        INSERT INTO item_search(rowid,text) SELECT ord,text FROM items WHERE status<>'running';
        PRAGMA user_version=2;
        COMMIT;`);
    }
    if (version < 3)
      this.db.exec(`BEGIN IMMEDIATE;
      INSERT INTO conversation_stats SELECT conversation_id,count(*),coalesce(sum(length(text)),0),max(seq) FROM items GROUP BY conversation_id;
      PRAGMA user_version=3;
      COMMIT;`);
    if (version < 4)
      this.db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE items ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
      PRAGMA user_version=4; COMMIT;`);
    if (version < 5) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec(`
        ALTER TABLE events ADD COLUMN event_id TEXT;
        CREATE UNIQUE INDEX events_identity ON events(event_id) WHERE event_id IS NOT NULL;
        ALTER TABLE items ADD COLUMN turn_id TEXT;
        ALTER TABLE items ADD COLUMN native TEXT NOT NULL DEFAULT '{}';
        CREATE INDEX items_legacy ON items(conversation_id,run_id) WHERE turn_id IS NULL;
        CREATE TABLE turns(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, run_id TEXT NOT NULL, status TEXT NOT NULL, start_seq INTEGER NOT NULL, end_seq INTEGER, session_binding_id TEXT, data TEXT NOT NULL, UNIQUE(conversation_id,run_id));
        CREATE INDEX turns_page ON turns(conversation_id,start_seq);
        CREATE TABLE session_bindings(id TEXT PRIMARY KEY,conversation_id TEXT NOT NULL,provider TEXT NOT NULL,instance_id TEXT NOT NULL,workspace TEXT NOT NULL,generation INTEGER NOT NULL,last_seq INTEGER NOT NULL,data TEXT NOT NULL,UNIQUE(conversation_id,instance_id,workspace,generation));
        CREATE TABLE history_reads(seq INTEGER PRIMARY KEY,conversation_id TEXT NOT NULL,session_binding_id TEXT NOT NULL,data TEXT NOT NULL);
        CREATE INDEX history_reads_session ON history_reads(session_binding_id,seq);`);
        this.seedLegacy();
        this.db.exec("PRAGMA user_version=5; COMMIT;");
      } catch (error) {
        this.db.exec("ROLLBACK");
        this.db.close();
        throw error;
      }
    }
    if (version < 6) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db
          .exec(`ALTER TABLE items ADD COLUMN detail TEXT NOT NULL DEFAULT '{}';
          CREATE TABLE item_parts(item_id TEXT NOT NULL,id TEXT NOT NULL,kind TEXT NOT NULL,format TEXT NOT NULL,label TEXT,text TEXT NOT NULL,revision INTEGER NOT NULL,ord INTEGER NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(item_id,id));
          CREATE INDEX item_parts_order ON item_parts(item_id,ord);
          PRAGMA user_version=6; COMMIT;`);
      } catch (error) {
        this.db.exec("ROLLBACK");
        this.db.close();
        throw error;
      }
    }
    if (version < 7)
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS context_snapshots(binding_id TEXT PRIMARY KEY, data TEXT NOT NULL);
        PRAGMA user_version=7; COMMIT;`);
    if (version < 8)
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE event_ingress(sequence INTEGER PRIMARY KEY AUTOINCREMENT,event_id TEXT NOT NULL UNIQUE,data TEXT NOT NULL);
        PRAGMA user_version=8; COMMIT;`);
    if (version < 9)
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE pending_questions(id TEXT PRIMARY KEY, data TEXT NOT NULL);
        PRAGMA user_version=9; COMMIT;`);
    if (version < 10)
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE outbox(id TEXT PRIMARY KEY,state TEXT NOT NULL,data TEXT NOT NULL);
        PRAGMA user_version=10; COMMIT;`);
    if (version < 12) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db
          .exec(`ALTER TABLE items ADD COLUMN scope_id TEXT NOT NULL DEFAULT 'root';
          CREATE INDEX items_scope ON items(conversation_id,scope_id,ord);
          ${ExecutionProjection.schema}`);
        this.executionRows.backfill();
        this.db.exec("PRAGMA user_version=12; COMMIT;");
      } catch (error) {
        this.db.exec("ROLLBACK");
        this.db.close();
        throw error;
      }
    }
    // Executions were keyed by agent id alone: a fork's agents (same ids as
    // its source) updated the source's summaries and activations. Derive them
    // again per conversation; the journal and the items stay as they are.
    if (version >= 12 && version < 14) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.executionRows.migrate();
        this.db.exec("PRAGMA user_version=14; COMMIT;");
      } catch (error) {
        this.db.exec("ROLLBACK");
        this.db.close();
        throw error;
      }
    }
    // A fork made after this reads its source's rows through its cut instead
    // of a copy of them (docs/forks.md): older engines would show it empty.
    if (version < 15)
      this.db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS lineage(conversation_id TEXT PRIMARY KEY,base_id TEXT NOT NULL,cutoff INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS item_versions(id TEXT NOT NULL,conversation_id TEXT NOT NULL,run_id TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,provider TEXT NOT NULL,ord INTEGER NOT NULL,seq INTEGER NOT NULL,attachments TEXT NOT NULL,turn_id TEXT,native TEXT NOT NULL,detail TEXT NOT NULL,scope_id TEXT NOT NULL,seq_to INTEGER NOT NULL,parts TEXT NOT NULL,PRIMARY KEY(id,seq_to));
        CREATE INDEX IF NOT EXISTS item_versions_page ON item_versions(conversation_id,ord);
        CREATE TABLE IF NOT EXISTS item_overrides(conversation_id TEXT NOT NULL,item_id TEXT NOT NULL,title TEXT,native TEXT NOT NULL,detail TEXT NOT NULL,seq INTEGER NOT NULL,PRIMARY KEY(conversation_id,item_id));
        CREATE INDEX IF NOT EXISTS turns_end ON turns(conversation_id,end_seq);
        PRAGMA user_version=15; COMMIT;`);
    // What the search index reads a row's text by (content_rowid='ord'): without
    // it every snippet scans the whole table. Older engines ignore it.
    this.db.exec("CREATE INDEX IF NOT EXISTS fork_operations_chat ON fork_operations(conversation_id)");
    this.db.exec("CREATE INDEX IF NOT EXISTS items_ord ON items(ord)");
    // Where a run starts and ends, straight from an index (`page`'s whole runs): without it
    // each page of a long chat walked every row of its lane to find its edge run, read cold
    // off the disk (0.25–0.8 s on the owner's 11 GB database, 2026-11-07). Built once, on the
    // first start that has it (about 20 s there); older engines ignore it.
    this.db.exec("CREATE INDEX IF NOT EXISTS items_run ON items(conversation_id,scope_id,run_id,ord)");
    // The finished turns whose journal is folded (`foldJournal`), and how many events it took
    // away (-1: left as it was). No schema version: a folded journal is one an older engine reads.
    this.db.exec("CREATE TABLE IF NOT EXISTS journal_folds(turn_id TEXT PRIMARY KEY, removed INTEGER NOT NULL)");
    // Additive indexes only, also on pre-existing v15 databases. Index running
    // turns by their constant status so recovery retains physical row order.
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS turns_running ON turns(status) WHERE status='running';
      CREATE INDEX IF NOT EXISTS turns_finished ON turns(end_seq) WHERE ${FINISHED};
      CREATE INDEX IF NOT EXISTS workspace_branches ON workspace_diffs(conversation_id,${WORKTREE},${BRANCH},${UPDATED}) WHERE ${HAS_BRANCH};
      CREATE INDEX IF NOT EXISTS workspace_other ON workspace_diffs(run_id) WHERE NOT (${DIFF_TEXT});`);
    this.guardLineage();
    // Older engines ignore providerInstanceId and could send a managed chat to
    // the default account, and key executions by agent id alone.
    this.db.exec("PRAGMA user_version=15");
    // Wire 4: the unique index that binds a launch to its one chat, made at every open after the
    // installed statements (docs/archive-compatibility.md, «Wire 4»): once on an archive without it
    // (115 ms on 20,000 chats, 277 MB of records), a lookup of sqlite_schema at every later open.
    // Older builds ignore it. Where it cannot be made (two chats already holding one launch, which
    // no build writes; a disk that refuses the write) the open goes on as before and says so in one
    // line: this archive takes no new launch (`launchIndexed`), the engine refuses it in words
    // before it writes anything, and the journal below refuses it as a guard.
    try {
      this.db.exec(LAUNCH_INDEX);
      this.launchIndex = true;
    } catch (error) {
      startLog("The launch index could not be made: this archive takes no new launch ({code})", undefined, { code: storageCode(error) });
    }
  }
  /** Wire 4: whether this archive binds a new launch to its one chat (its launch index is there). */
  launchIndexed(): boolean {
    return this.launchIndex;
  }
  /** A statement that reads a physical key the installed statement did not select. A key column
   * of a table without TEXT affinity can hold an INTEGER past 2^53, which node:sqlite refuses to
   * read as a number: the key is read as a BigInt, so naming a row never adds a failure. Its other
   * columns are TEXT-affinity payloads, which never hold an INTEGER. */
  private keyed(sql: string) {
    const statement = this.db.prepare(sql);
    statement.setReadBigInts(true);
    return statement;
  }
  /** After a failure only: the lazy physical address of the row at `index` of an installed read.
   * The same SQL runs again as a separate read-only statement with the key in front, keys read
   * exactly; the installed statement, its options and its parameters are never changed. */
  private at(sql: string, args: SQLInputValue[], index: number, key = "id") {
    return () => this.diagnose(sql, args, key)[index];
  }
  private diagnose(sql: string, args: SQLInputValue[], key = "id"): unknown[] {
    return this.diagnoseRows(sql, args, key).map((row) => row.key);
  }
  /** The same diagnostic statement, its rows' keys with their stored data (as the read decodes it). */
  private diagnoseRows(sql: string, args: SQLInputValue[], key = "id"): { key: unknown; data: unknown }[] {
    try {
      const read = this.db.prepare(`${DIAGNOSTIC} ${sql.trim().replace(/^SELECT\s+/i, `SELECT ${key} AS cadrega_key,`)}`);
      read.setReadBigInts(true);
      return read.all(...args).map((row) => ({ key: row.cadrega_key, data: row.data }));
    } catch {
      return [];
    }
  }
  /**
   * For the core, after a failure in its use of a reply: the physical key at `index` of that read.
   * Only if the row there now decodes, as that read decodes it, to the value the caller failed on
   * (`digest`, its `valueDigest`): a row gone or changed since leaves the failure unnamed.
   */
  locate(method: string, args: unknown[], index: number, digest?: string): unknown {
    if (typeof digest !== "string") return undefined;
    const found = this.located(method, args, index);
    if (!found) return undefined;
    try { return valueDigest(found.value()) === digest ? found.key : undefined; }
    catch { return undefined; }
  }
  private located(method: string, args: unknown[], index: number): { key: unknown; value: () => unknown } | undefined {
    // Each read's own decoding of the row at that position (database.ts `turns`, `questions`, …).
    if (method === "turns") {
      const [conversationId, before = Number.MAX_SAFE_INTEGER, limit = 60] = args as [string, number?, number?];
      const rows = this.chainRows(conversationId, "AND start_seq<?", [before], "ORDER BY start_seq DESC LIMIT ?", [Math.min(limit, 100)]);
      const hit = rows[rows.length - 1 - index];
      return hit && { key: hit.key, value: () => this.seenTurn(conversationId, storedRow<Turn>("turns", hit.key, hit.data)) };
    }
    if (method === "questions") {
      const hit = this.diagnoseRows(QUESTIONS, [])[index];
      return hit && { key: hit.key, value: () => storedRow<QuestionCheckpoint>("pending_questions", hit.key, hit.data) };
    }
    if (method === "outbox") {
      const id = args[0] as string | undefined;
      const hit = this.diagnoseRows(id ? OUTBOX_ONE : OUTBOX_ACTIVE, id ? [id] : [])[index];
      return hit && { key: hit.key, value: () => storedRow<QueuedMessage>("outbox", hit.key, hit.data) };
    }
    if (method === "session") {
      const [conversationId, provider, workspace, instanceId = `${provider}:default`] = args as [string, string, string?, string?];
      const hit = this.diagnoseRows(SESSION, [conversationId, provider, instanceId, workspace ?? null, workspace ?? null])[0];
      return hit && { key: hit.key, value: () => storedRow<Session>("session_bindings", hit.key, hit.data) };
    }
    if (method === "forkOperation") {
      const hit = this.diagnoseRows("SELECT data FROM fork_operations WHERE id=?", [args[0] as string])[0];
      return hit && { key: hit.key, value: () => storedRow<ForkOperation>("fork_operations", hit.key, hit.data) };
    }
    return undefined;
  }
  outbox(id?: string): QueuedMessage[] {
    const sql = id ? OUTBOX_ONE : OUTBOX_ACTIVE, args = id ? [id] : [];
    return this.db.prepare(sql).all(...args).map((row, i) => storedRow<QueuedMessage>("outbox", this.at(sql, args, i), row.data));
  }
  questions(): QuestionCheckpoint[] {
    return this.db.prepare(QUESTIONS).all().map((row, i) => storedRow<QuestionCheckpoint>("pending_questions", this.at(QUESTIONS, [], i), row.data));
  }
  // Static SQL only. Prepare lazily so an unused projection cannot affect
  // opening a historical archive. Each statement is consumed by get/all/run.
  private readonly statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  private statement(sql: string) {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }
  /** A separate durable admission transaction survives failure in projections. */
  stageIngress(events: Event[]) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const draft of events) {
        const event = journalEvent(draft),
          data = JSON.stringify(event);
        const old = this.statement("SELECT data FROM event_ingress WHERE event_id=?")
          .get(event.eventId);
        if (old && !isDeepStrictEqual(storedRow("event_ingress", this.at("SELECT data FROM event_ingress WHERE event_id=?", [event.eventId], 0, "sequence"), old.data), event))
          throw startError("Ingress identity reused with different content");
        this.statement(
          "INSERT OR IGNORE INTO event_ingress(event_id,data) VALUES(?,?)",
        )
          .run(event.eventId, data);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  replayIngress(collect = true, checked?: (n: number) => void): SavedEvent[] {
    const saved: SavedEvent[] = [];
    let count = 0;
    while (true) {
      const rows = this.statement("SELECT sequence,data FROM event_ingress ORDER BY sequence LIMIT 256").all();
      if (!rows.length) return saved;
      const entries = rows.map(row => ({row,event:storedRow<Event>("event_ingress",row.sequence,row.data)}))
        .filter(({row,event}) => useRow("event_ingress",row.sequence,row.data,()=>!this.staleForClosedTurn(event,row.sequence)))
        .map(({row,event}) => ({row,event:useRow("event_ingress",row.sequence,row.data,()=>this.repairLateUpdateContext(event,row.sequence))}));
      const batch = this.appendBatch(batch => {
        for (const {row,event} of entries)
          useRow("event_ingress",row.sequence,row.data,()=>this.appendEvent(event,batch));
      });
      if (collect) saved.push(...batch);
      count += Number(this.statement("DELETE FROM event_ingress WHERE sequence<=?").run(Number(rows.at(-1)!.sequence)).changes);
      checked?.(count);
    }
  }
  ingest(events: Event[]): SavedEvent[] {
    this.stageIngress(events);
    return this.replayIngress();
  }
  append(events: Event[]): SavedEvent[] {
    return this.appendIterable(events);
  }
  private appendIterable(
    events: Iterable<Event>,
    collect = true,
  ): SavedEvent[] {
    return this.appendBatch(saved => {
      for (const draft of events) this.appendEvent(draft, collect ? saved : undefined);
    });
  }
  private appendEvent(draft: Event, saved?: SavedEvent[]) {
    const event = journalEvent(draft);
    const cid = eventConversationId(event);
    const data = JSON.stringify(event);
    const existing = this.statement("SELECT seq,data FROM events WHERE event_id=?")
      .get(event.eventId);
    if (existing) {
      if (
        !isDeepStrictEqual(
          storedRow<Event>("events", existing.seq, existing.data),
          JSON.parse(data),
        )
      )
        throw new ProjectionViolation("Event identity reused with different content");
      if (saved)
        saved.push(
          committedEvent(String(existing.data), Number(existing.seq)),
        );
      return;
    }
    const result = this.statement(
      "INSERT INTO events(conversation_id,data,event_id) VALUES(?,?,?)",
    )
      .run(cid, data, event.eventId);
    const seq = Number(result.lastInsertRowid);
    this.project(event, seq);
    saved?.push({ ...event, seq });
  }
  private appendBatch(write: (saved: SavedEvent[]) => void): SavedEvent[] {
    this.db.exec("BEGIN IMMEDIATE");
    const saved: SavedEvent[] = [];
    try {
      write(saved);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return saved;
  }
  /**
   * An admitted event whose turn has since ended can never be projected: its
   * run is over and the journal already holds the turn's end. Replaying it
   * would fail at every start, so it is dropped with a notice. A turn that is
   * unknown or still running keeps the ordinary strict path.
   */
  private staleForClosedTurn(event: Event, source?: unknown) {
    if (!event.context || event.type === "turn.started") return false;
    const turn = this.statement(
      "SELECT run_id,status FROM turns WHERE id=? AND conversation_id=?",
    )
      .get(event.context.turnId, eventConversationId(event));
    if (
      !turn ||
      (String(turn.status) === "running" &&
        String(turn.run_id) === event.context.runId)
    )
      return false;
    // The installed decision (drop it); the words name only the admitted row.
    this.replayWarning("Dropping an admitted event: its turn has ended", { table: "event_ingress", key: source });
    return true;
  }
  /** An activity update may name a row of an earlier turn: a stop receipt (a
   * user command on the last activation) or a late outcome (a resumed process
   * reporting a background task of the turn before, TurnEmitter.adopt). The
   * engine stamps it with the running turn, which durable replay would reject
   * at every start. It only changes that row's metadata, so it goes without. */
  private repairLateUpdateContext(event: Event, source?: unknown): Event {
    if (
      event.type !== "item.update" ||
      !event.context ||
      !event.patch.activity
    )
      return event;
    const cid = eventConversationId(event);
    const owner = this.statement(
      "SELECT run_id,turn_id FROM items WHERE id=? AND conversation_id=?",
    )
      .get(event.itemId, cid);
    if (
      owner
        ? owner.run_id === event.context.runId &&
          owner.turn_id === event.context.turnId
        : !this.inherited(cid, event.itemId)
    )
      return event;
    // A row of another turn still running is not late: it stays strict.
    if (
      owner?.turn_id &&
      !event.patch.activity.control &&
      this.statement("SELECT status FROM turns WHERE id=? AND conversation_id=?")
        .get(String(owner.turn_id), cid)?.status === "running"
    )
      return event;
    this.replayWarning("Replaying an admitted item event without turn context: its row belongs to another turn", { table: "event_ingress", key: source });
    const { context: _context, ...late } = event;
    return late;
  }
  private project(event: Event, seq: number) {
    const cid = eventConversationId(event);
    if (event.context && event.type !== "turn.started") {
      const turn = this.requiredTurn(event.context.turnId, cid);
      if (turn.runId !== event.context.runId || turn.status !== "running")
        throw new ProjectionViolation("Event does not belong to an active run");
      if (
        turn.sessionBindingId &&
        (turn.sessionBindingId !== event.context.sessionBindingId ||
          turn.sessionGeneration !== event.context.sessionGeneration)
      )
        throw new ProjectionViolation("Event session generation mismatch");
      if (
        (event.type === "turn.native" ||
          event.type === "turn.completed" ||
          event.type === "turn.phase") &&
        event.turnId !== turn.id
      )
        throw new ProjectionViolation("Event turn identity mismatch");
    }
    if (
      event.context &&
      (event.type === "item.part" ||
        event.type === "item.update" ||
        event.type === "item.delta" ||
        event.type === "item.complete")
    ) {
      const owner = this.statement(
        "SELECT run_id,turn_id FROM items WHERE id=? AND conversation_id=?",
      )
        .get(event.itemId, cid);
      if (
        !owner ||
        owner.run_id !== event.context.runId ||
        owner.turn_id !== event.context.turnId
      )
        throw new ProjectionViolation("Item does not belong to this turn");
    }
    if (
      event.type === "item.delta" ||
      event.type === "item.part" ||
      event.type === "item.update" ||
      event.type === "item.complete"
    ) {
      // A fork's own change to a row it inherits stays with the fork.
      if (
        event.type === "item.update" &&
        !event.context &&
        !this.statement("SELECT 1 FROM items WHERE id=? AND conversation_id=?")
          .get(event.itemId, cid) &&
        this.inherited(cid, event.itemId)
      )
        return this.override(event, seq);
      this.preserve(event.itemId, cid, seq);
    }
    switch (event.type) {
      case "workspace.diff": {
        if (event.diff.conversationId !== cid)
          throw new ProjectionViolation("Workspace diff conversation mismatch");
        const previous = this.workspaceDiff(cid, event.diff.runId);
        if (previous && event.diff.revision <= previous.revision) break;
        this.statement(
          "INSERT INTO workspace_diffs VALUES(?,?,?,?) ON CONFLICT(run_id) DO UPDATE SET data=excluded.data",
        )
          .run(
            event.diff.runId,
            cid,
            event.diff.turnId,
            JSON.stringify(event.diff),
          );
        break;
      }
      case "fork.updated": {
        // The copy's cursor is written by the copy alone: the other phases
        // carry none and keep the last one committed.
        let operation = event.operation;
        if (!operation.history) {
          const prior = this.statement("SELECT data FROM fork_operations WHERE id=?").get(operation.id);
          const stored = prior && storedRow<ForkOperation>("fork_operations", operation.id, prior.data);
          if (stored?.history) operation = { ...operation, history: stored.history };
        }
        this.statement(
          "INSERT INTO fork_operations VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        )
          .run(operation.id, cid, JSON.stringify(operation));
        break;
      }
      case "outbox.updated": {
        const m = event.message;
        const old = this.outbox(m.id)[0];
        if (
          m.conversationId !== cid ||
          (old &&
            (old.conversationId !== cid || m.revision !== old.revision + 1)) ||
          (!old && m.revision !== 1)
        )
          throw new ProjectionViolation("Outbox revision or conversation mismatch");
        this.statement(
          "INSERT INTO outbox VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,data=excluded.data",
        )
          .run(m.id, m.state, JSON.stringify(m));
        break;
      }
      case "question.opened": {
        const q = event.checkpoint;
        if (q.approval.conversationId !== cid || !q.approval.questions?.length)
          throw new ProjectionViolation("Invalid question checkpoint");
        this.statement("INSERT INTO pending_questions VALUES(?,?)")
          .run(q.approval.id, JSON.stringify(q));
        break;
      }
      case "question.closed":
        this.statement("DELETE FROM pending_questions WHERE id=?")
          .run(event.requestId);
        break;
      case "context.updated": {
        const identity = event.context!;
        const turn = this.requiredTurn(identity.turnId, cid);
        const sessionRow = this.statement("SELECT data FROM session_bindings WHERE id=?")
          .get(identity.sessionBindingId!);
        const session: Session | undefined = sessionRow
          ? storedRow<Session>("session_bindings", identity.sessionBindingId, sessionRow.data)
          : undefined;
        if (
          !session ||
          session.conversationId !== cid ||
          turn.sessionBindingId !== session.bindingId ||
          session.generation !== identity.sessionGeneration ||
          session.nativeId !== event.observation.nativeSessionId ||
          (event.observation.nativeTurnId &&
            event.observation.nativeTurnId !== turn.native.turnId)
        )
          throw new ProjectionViolation("Context observation native session/turn mismatch");
        const snapshot: ContextSnapshot = {
          ...event.observation,
          selectedModel: turn.selection.model,
          turnId: turn.id,
          runId: turn.runId,
          sessionBindingId: session.bindingId,
          sessionGeneration: session.generation,
          seq,
        };
        this.statement(
          "INSERT INTO context_snapshots VALUES(?,?) ON CONFLICT(binding_id) DO UPDATE SET data=excluded.data",
        )
          .run(session.bindingId, JSON.stringify(snapshot));
        break;
      }
      case "conversation": {
        // A launch's id names one chat, its own, for ever (wire 4): only a record whose launch names
        // its own id (`launchOf`) is bound; a copy's launch is a dead field. A second chat of one
        // launch is refused here, in closed words, in the transaction that would have made it.
        const launch = launchOf(event.conversation)?.id;
        if (launch !== undefined) {
          // With the index (made at open), another chat of this launch is looked up through it.
          // Without it, a chat that already holds this launch is written again as always (its turns
          // go on), and nothing else is: a new launch is refused, in closed words.
          if (this.launchIndex) {
            if (this.db.prepare(LAUNCH_ELSEWHERE).get(launch, cid)) throw new ProjectionViolation("Launch identity already made another chat");
          } else if (!this.db.prepare(LAUNCH_HERE).get(cid, launch)) throw new ProjectionViolation("Launch identity needs the archive's launch index");
        }
        this.statement(
          "INSERT INTO conversations VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,updated_at=excluded.updated_at",
        )
          .run(
            cid,
            JSON.stringify(event.conversation),
            event.conversation.updatedAt,
          );
        // A fork's lineage is fixed when it is made: later copies of the
        // conversation carry it, and none can move it.
        if (event.conversation.base)
          this.statement("INSERT OR IGNORE INTO lineage VALUES(?,?,?)")
            .run(
              cid,
              event.conversation.base.conversationId,
              event.conversation.base.cutoff,
            );
        break;
      }
      case "item.start": {
        const i = event.item;
        if (i.text.length > MAX_ITEM_LENGTH)
          throw new ProjectionViolation("Item exceeded the storage limit");
        this.statement("INSERT INTO items VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .run(
            i.id,
            cid,
            i.runId,
            i.kind,
            i.title,
            i.text,
            i.status,
            i.provider,
            seq,
            seq,
            JSON.stringify(i.attachments ?? []),
            i.turnId ?? event.context?.turnId ?? null,
            JSON.stringify(i.native ?? {}),
            JSON.stringify({
              activity: i.activity,
              media: i.media,
              agent: i.agent,
              parentItemId: i.parentItemId,
              userInput: i.userInput,
              modes: i.modes,
              goalCompleted: i.goalCompleted,
              questionnaire: i.questionnaire,
              failure: i.failure,
              responsePhase: i.responsePhase,
              asyncQuestions: i.asyncQuestions,
              botMessage: i.botMessage, routine: i.routine,
              voice: i.voice,
              voiceCallId: i.voiceCallId,
              call: i.call,
              createdAt: i.createdAt,
              reactions: i.reactions,
              replyTo: i.replyTo,
              chats: i.chats, artifacts: i.artifacts,
            }),
            scopeOf(i),
          );
        this.executionRows.start(i, seq, event.occurredAt);
        if (i.status !== "running")
          this.statement("INSERT INTO item_search(rowid,text) VALUES(?,?)")
            .run(seq, i.text);
        break;
      }
      case "item.delta": {
        const r = this.statement(
          "UPDATE items SET text=text||?, seq=? WHERE id=? AND conversation_id=? AND status='running' AND length(text)+length(?)<=?",
        )
          .run(event.text, seq, event.itemId, cid, event.text, MAX_ITEM_LENGTH);
        if (!r.changes)
          throw new ProjectionViolation(
            "Unknown item or item exceeded the 8 MB storage limit",
          );
        break;
      }
      case "item.part":
        this.parts.apply(event, seq);
        this.executionRows.part(event.itemId, event.part, seq);
        break;
      case "item.update": {
        const r = this.parts.update(event, seq);
        this.executionRows.update(
          event.itemId,
          cid,
          r.previous,
          r.merged,
          r.title,
          r.native,
          seq,
          event.occurredAt,
        );
        break;
      }
      case "item.complete": {
        this.parts.settle(event.itemId);
        const previous = this.statement(
          "SELECT ord,text,status,detail FROM items WHERE id=? AND conversation_id=?",
        )
          .get(event.itemId, cid);
        if (previous)
          this.executionRows.complete(
            event.itemId,
            cid,
            storedRow<ItemDetail>("items", event.itemId, previous.detail, "detail"),
            event.status,
            seq,
            event.occurredAt,
          );
        this.statement(
          "UPDATE items SET status=?,seq=? WHERE id=? AND conversation_id=?",
        )
          .run(event.status, seq, event.itemId, cid);
        if (previous && previous.status === "running")
          this.statement("INSERT INTO item_search(rowid,text) VALUES(?,?)")
            .run(Number(previous.ord), String(previous.text));
        break;
      }
      case "session":
        this.statement(
          "INSERT INTO sessions VALUES(?,?,?,?) ON CONFLICT(conversation_id,provider) DO UPDATE SET native_id=excluded.native_id,watermark=excluded.watermark",
        )
          .run(cid, event.provider, event.nativeId, event.watermark);
        break;
      case "turn.started": {
        if (
          event.turn.conversationId !== cid ||
          event.turn.status !== "running"
        )
          throw new ProjectionViolation("Invalid turn start");
        if (
          this.statement("SELECT id FROM turns WHERE id=?").get(event.turn.id)
        )
          throw new ProjectionViolation("Turn already started");
        this.saveTurn({ ...event.turn, startSeq: seq, endSeq: null });
        if (event.turn.resumedQuestion)
          this.statement("DELETE FROM pending_questions WHERE id=?")
            .run(event.turn.resumedQuestion.id);
        break;
      }
      case "session.bound": {
        const session = event.session;
        if (session.conversationId !== cid)
          throw new ProjectionViolation("Session conversation mismatch");
        const old = this.statement("SELECT data FROM session_bindings WHERE id=?")
          .get(session.bindingId);
        if (old) {
          const previous = storedRow<Session>("session_bindings", session.bindingId, old.data);
          if (
            previous.nativeId !== session.nativeId ||
            previous.conversationId !== cid ||
            previous.generation !== session.generation ||
            previous.workspace !== session.workspace ||
            previous.providerInstanceId !== session.providerInstanceId
          )
            throw new ProjectionViolation(
              "Native session identity cannot change within a binding",
            );
          if (session.lastTurnEndSeq !== previous.lastTurnEndSeq)
            throw new ProjectionViolation(
              "Session end cursor may only advance when its turn settles",
            );
        } else {
          const latest = this.session(
            cid,
            session.provider,
            session.workspace,
            session.providerInstanceId,
          );
          if (session.generation !== (latest?.generation ?? 0) + 1)
            throw new ProjectionViolation("Invalid session generation");
        }
        this.statement(
          "INSERT INTO session_bindings VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET last_seq=excluded.last_seq,data=excluded.data",
        )
          .run(
            session.bindingId,
            cid,
            session.provider,
            session.providerInstanceId,
            session.workspace,
            session.generation,
            seq,
            JSON.stringify(session),
          );
        if (event.context) {
          const turn = this.requiredTurn(event.context.turnId, cid);
          if (
            turn.runId !== event.context.runId ||
            turn.status !== "running" ||
            turn.selection.provider !== session.provider ||
            turn.workspace !== session.workspace ||
            turn.providerInstanceId !== session.providerInstanceId ||
            event.context.sessionBindingId !== session.bindingId ||
            event.context.sessionGeneration !== session.generation
          )
            throw new ProjectionViolation("Session does not belong to the active turn");
          this.saveTurn({
            ...turn,
            sessionBindingId: session.bindingId,
            sessionGeneration: session.generation,
            effectiveModel: session.model,
            native: { ...turn.native, sessionId: session.nativeId },
          });
        }
        break;
      }
      case "turn.phase": {
        const turn = this.requiredTurn(event.turnId, cid);
        if (turn.status !== "running")
          throw new ProjectionViolation("Phase update after turn completion");
        this.saveTurn({ ...turn, phase: event.phase, phaseSeq: seq });
        break;
      }
      case "turn.native": {
        const turn = this.requiredTurn(event.turnId, cid);
        if (turn.status !== "running")
          throw new ProjectionViolation("Native update after turn completion");
        this.saveTurn({
          ...turn,
          native: { ...turn.native, ...event.native },
          checkpoint: event.checkpoint ?? turn.checkpoint,
        });
        break;
      }
      case "turn.completed": {
        const turn = this.requiredTurn(event.turnId, cid);
        if (turn.status !== "running")
          throw new ProjectionViolation("Turn already completed");
        // A failed turn keeps only the boundary the provider confirmed at
        // the failure: an earlier cursor of the same turn may be behind it.
        const own =
          event.status === "failed" && event.checkpoint
            ? event.checkpoint
            : null;
        const expected: string | undefined = (
          {
            codex: "codex-turn",
            claude: "claude-assistant",
            grok: "grok-prompt",
            meta: "meta-turn",
            opencode: "opencode-message",
            mistral: "mistral-assistant",
          } as Record<string, string>
        )[turn.selection.provider];
        if (own && expected && own.kind !== expected)
          throw new ProjectionViolation("Checkpoint kind does not match the turn's provider");
        this.saveTurn({
          ...turn,
          status: event.status,
          endedAt: event.endedAt,
          endSeq: seq,
          checkpoint: event.status === "completed" ? turn.checkpoint : own,
          ...(event.failure ? { failure: event.failure } : {}),
        });
        if (turn.sessionBindingId) {
          const row = this.statement("SELECT data FROM session_bindings WHERE id=?")
            .get(turn.sessionBindingId);
          if (row) {
            const session = storedRow<Session>("session_bindings", turn.sessionBindingId, row.data);
            this.statement(
              "UPDATE session_bindings SET data=?,last_seq=? WHERE id=?",
            )
              .run(
                JSON.stringify({ ...session, lastTurnEndSeq: seq }),
                seq,
                useRow("session_bindings",turn.sessionBindingId,row.data,()=>session.bindingId),
              );
          }
        }
        break;
      }
      case "history.read":
        this.statement("INSERT INTO history_reads VALUES(?,?,?,?)")
          .run(seq, cid, event.access.sessionBindingId, JSON.stringify(event));
        break;
      default:
        throw new ProjectionViolation("Unsupported event type");
    }
    if (event.type === "item.start")
      this.statement(
        "INSERT INTO conversation_stats VALUES(?,1,length(?),?) ON CONFLICT(conversation_id) DO UPDATE SET items=items+1,characters=characters+excluded.characters,watermark=excluded.watermark",
      )
        .run(cid, event.item.text, seq);
    else if (event.type === "item.delta")
      this.statement(
        "UPDATE conversation_stats SET characters=characters+length(?),watermark=? WHERE conversation_id=?",
      )
        .run(event.text, seq, cid);
    else if (event.type === "item.complete")
      this.statement(
        "UPDATE conversation_stats SET watermark=? WHERE conversation_id=?",
      )
        .run(seq, cid);
  }
  /**
   * A fork reads its base's journal and rows through the cut: while it does,
   * SQLite itself refuses to delete them, the base's conversation, or the
   * lineage that names it. Cadrega deletes no conversation today; the guard
   * keeps a future deletion from taking a base's history from its forks
   * (delete the forks first). Nothing in normal operation deletes these rows.
   */
  private guardLineage() {
    const kept =
      "SELECT RAISE(ABORT,'This chat is the source of a fork: its history stays as long as the fork reads it')";
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS lineage_keeps_conversations BEFORE DELETE ON conversations WHEN EXISTS (SELECT 1 FROM lineage WHERE base_id=OLD.id) BEGIN ${kept}; END;
      CREATE TRIGGER IF NOT EXISTS lineage_keeps_events BEFORE DELETE ON events WHEN EXISTS (SELECT 1 FROM lineage WHERE base_id=OLD.conversation_id AND cutoff>=OLD.seq) BEGIN ${kept}; END;
      CREATE TRIGGER IF NOT EXISTS lineage_keeps_items BEFORE DELETE ON items WHEN EXISTS (SELECT 1 FROM lineage WHERE base_id=OLD.conversation_id AND cutoff>=OLD.ord) BEGIN ${kept}; END;
      CREATE TRIGGER IF NOT EXISTS lineage_keeps_parts BEFORE DELETE ON item_parts WHEN EXISTS (SELECT 1 FROM items i JOIN lineage l ON l.base_id=i.conversation_id AND l.cutoff>=i.ord WHERE i.id=OLD.item_id) BEGIN ${kept}; END;
      CREATE TRIGGER IF NOT EXISTS lineage_keeps_versions BEFORE DELETE ON item_versions WHEN EXISTS (SELECT 1 FROM lineage WHERE base_id=OLD.conversation_id AND cutoff>=OLD.ord) BEGIN ${kept}; END;
      CREATE TRIGGER IF NOT EXISTS lineage_is_fixed BEFORE UPDATE ON lineage BEGIN SELECT RAISE(ABORT,'A fork''s lineage is fixed when the fork is made'); END;
      CREATE TRIGGER IF NOT EXISTS lineage_stays BEFORE DELETE ON lineage WHEN EXISTS (SELECT 1 FROM conversations WHERE id=OLD.conversation_id) BEGIN SELECT RAISE(ABORT,'A fork''s lineage stays as long as the fork does'); END;`);
  }
  /**
   * A fork cuts its source at a turn's end and reads the rows through that
   * cut. A row about to change keeps, first, the state it had at every turn
   * end since it last changed: the forks cut there, made before or after,
   * show that version. Rows rarely change once their turn is over.
   */
  private preserve(itemId: string, conversationId: string, seq: number) {
    const last = this.statement("SELECT seq FROM items WHERE id=? AND conversation_id=?")
      .get(itemId, conversationId);
    if (
      !last ||
      !this.statement(
        "SELECT 1 FROM turns WHERE conversation_id=? AND end_seq>=? AND end_seq<? LIMIT 1",
      )
        .get(conversationId, Number(last.seq), seq)
    )
      return;
    const parts = this.statement(
      "SELECT id,kind,format,label,text,revision,ord,seq FROM item_parts WHERE item_id=? ORDER BY ord",
    )
      .all(itemId);
    this.statement(
      `INSERT OR IGNORE INTO item_versions SELECT id,conversation_id,run_id,kind,title,${historyText},status,provider,ord,seq,attachments,turn_id,native,detail,scope_id,?,? FROM items WHERE id=?`,
    )
      .run(seq, JSON.stringify(parts), itemId);
  }
  /** A fork's patch on a row of its source, kept apart and laid over it when read. */
  private override(
    event: Extract<Event, { type: "item.update" }>,
    seq: number,
  ) {
    const cid = event.conversationId;
    const { title, native, ...detail } = event.patch;
    const old = this.db
      .prepare(
        "SELECT title,native,detail FROM item_overrides WHERE conversation_id=? AND item_id=?",
      )
      .get(cid, event.itemId);
    const key = [cid, event.itemId];
    const merged = mergeDetail(
      old ? storedRow<ItemDetail>("item_overrides", key, old.detail, "detail") : {},
      detail,
    );
    if (Buffer.byteLength(JSON.stringify(merged)) > 32000)
      throw new ProjectionViolation("Activity metadata exceeded its budget");
    this.db
      .prepare(
        "INSERT INTO item_overrides VALUES(?,?,?,?,?,?) ON CONFLICT(conversation_id,item_id) DO UPDATE SET title=excluded.title,native=excluded.native,detail=excluded.detail,seq=excluded.seq",
      )
      .run(
        cid,
        event.itemId,
        title ?? (old?.title == null ? null : String(old.title)),
        JSON.stringify({
          ...(old ? storedRow<object>("item_overrides", key, old.native, "native") : {}),
          ...native,
        }),
        JSON.stringify(merged),
        seq,
      );
  }
  /**
   * The conversations whose rows one shows: itself whole, then each base
   * through the cut it was forked at (a base's own base through the lower
   * of the two cuts).
   */
  private chain(conversationId: string, diagnostic = false): { id: string; bound: number }[] {
    const chain = [{ id: conversationId, bound: Number.MAX_SAFE_INTEGER }];
    const sql = "SELECT base_id,cutoff FROM lineage WHERE conversation_id=?";
    const base = diagnostic ? this.db.prepare(DIAGNOSTIC + " " + sql) : this.statement(sql);
    for (let id = conversationId; chain.length < 64; ) {
      const row = base.get(id);
      if (!row) break;
      id = String(row.base_id);
      if (chain.some((segment) => segment.id === id)) break;
      chain.push({
        id,
        bound: Math.min(chain.at(-1)!.bound, Number(row.cutoff)),
      });
    }
    return chain;
  }
  /**
   * The rows a conversation shows, as one UNION ALL: its own, then for each
   * base the rows through its bound as they stood there, the row unless it
   * changed since, else its version (rows changed before versions existed
   * show as they are now). Every branch has `owner` (the conversation the row
   * belongs to) and `frozen` (a version's parts, as JSON). `where` filters and
   * `tail` orders and limits each branch.
   */
  private visible(
    conversationId: string,
    columns: (table: "items" | "item_versions") => string,
    columnArgs: SQLInputValue[] = [],
    /** A condition that names its table's columns gets the table (`HEARTBEAT_ROW_SQL`). */
    where: string | ((table: "items" | "item_versions") => string) = "",
    whereArgs: SQLInputValue[] = [],
    tail = "",
    tailArgs: SQLInputValue[] = [],
  ) {
    const sql: string[] = [],
      args: SQLInputValue[] = [];
    for (const [index, segment] of this.chain(conversationId).entries()) {
      if (!index) {
        sql.push(
          `SELECT * FROM (SELECT ${columns("items")},conversation_id AS owner,NULL AS frozen,NULL AS version_key FROM items WHERE conversation_id=? ${typeof where === "string" ? where : where("items")} ${tail})`,
        );
        args.push(...columnArgs, segment.id, ...whereArgs, ...tailArgs);
        continue;
      }
      const base = this.atBound(segment, columns, columnArgs, where, whereArgs, tail, tailArgs);
      sql.push(base.sql);
      args.push(...base.args);
    }
    return { sql: sql.join(" UNION ALL "), args };
  }
  /** One base's rows through its bound, as they stood there: the row unless it changed since, else its version. */
  private atBound(
    segment: { id: string; bound: number },
    columns: (table: "items" | "item_versions") => string,
    columnArgs: SQLInputValue[] = [],
    where: string | ((table: "items" | "item_versions") => string) = "",
    whereArgs: SQLInputValue[] = [],
    tail = "",
    tailArgs: SQLInputValue[] = [],
  ) {
    const { id, bound } = segment;
    const on = (table: "items" | "item_versions") => (typeof where === "string" ? where : where(table));
    return {
      sql:
        `SELECT * FROM (SELECT ${columns("items")},conversation_id AS owner,NULL AS frozen,NULL AS version_key FROM items WHERE conversation_id=? AND ord<=? AND (seq<=? OR NOT EXISTS (SELECT 1 FROM item_versions v WHERE v.id=items.id AND v.seq<=? AND v.seq_to>?)) ${on("items")} ${tail})` +
        ` UNION ALL SELECT * FROM (SELECT ${columns("item_versions")},conversation_id AS owner,parts AS frozen,seq_to AS version_key FROM item_versions WHERE conversation_id=? AND ord<=? AND seq<=? AND seq_to>? ${on("item_versions")} ${tail})`,
      args: [
        ...columnArgs, id, bound, bound, bound, bound, ...whereArgs, ...tailArgs,
        ...columnArgs, id, bound, bound, bound, ...whereArgs, ...tailArgs,
      ] as SQLInputValue[],
    };
  }
  /**
   * What a base's activations were at its cut, read off their rows as they
   * stood there, the rule a copy derived them by: each one's state, and
   * whether its execution's latest activation by then still ran.
   */
  private activationsAt(segment: { id: string; bound: number }) {
    const latest = this.db
      .prepare(
        `SELECT a.id,x.kind,a.start_seq=(SELECT max(b.start_seq) FROM activations b WHERE b.conversation_id=x.conversation_id AND b.execution_id=x.id AND b.start_seq<=?) AS latest
         FROM executions x JOIN activations a ON a.conversation_id=x.conversation_id AND a.execution_id=x.id
         WHERE x.conversation_id=? AND a.start_seq<=?`,
      )
      .all(segment.bound, segment.id, segment.bound);
    const at = new Map<string, { status: ExecutionSummary["status"]; resolution?: string; seq: number; open: boolean; latest: boolean; kind: string }>();
    if (!latest.length) return at;
    const ids = latest.map((r) => String(r.id));
    // Those rows as they stood at the cut (`atBound`'s rule), found by their ids: through
    // `atBound` the planner walked every row of the base up to its cut instead, close to a
    // second per page of a fork of a long chat, read cold (2026-11-07). The unary `+` keeps
    // it off the lane's indexes, onto the primary keys.
    const marks = ids.map(() => "?").join(",");
    const { id: base, bound } = segment;
    const rows = new Map(
      this.db
        .prepare(
          `SELECT id,status,detail,seq,NULL AS version_key FROM items WHERE id IN (${marks}) AND +conversation_id=? AND +ord<=? AND (seq<=? OR NOT EXISTS (SELECT 1 FROM item_versions v WHERE v.id=items.id AND v.seq<=? AND v.seq_to>?))` +
            ` UNION ALL SELECT id,status,detail,seq,seq_to AS version_key FROM item_versions WHERE id IN (${marks}) AND +conversation_id=? AND +ord<=? AND seq<=? AND seq_to>?`,
        )
        .all(...ids, base, bound, bound, bound, bound, ...ids, base, bound, bound, bound)
        .map((r) => [String(r.id), r]),
    );
    for (const r of latest) {
      const row = rows.get(String(r.id));
      if (!row) continue;
      const detail = itemColumn<ItemDetail>(row,"detail");
      const status = summaryStatus(detail, row.status as Item["status"]);
      at.set(String(r.id), {
        status,
        ...(detail.activity?.resolution ? { resolution: detail.activity.resolution } : {}),
        seq: Number(row.seq),
        open: status === "running" || status === "waiting",
        latest: Number(r.latest) === 1,
        kind: String(r.kind),
      });
    }
    return at;
  }
  /** Whether a conversation shows another's row `itemId` through its lineage. */
  private inherited(conversationId: string, itemId: string) {
    if (this.chain(conversationId).length < 2) return false;
    const { sql, args } = this.visible(
      conversationId,
      () => "id",
      [],
      "AND id=?",
      [itemId],
    );
    return !!this.db
      .prepare(`SELECT 1 FROM (${sql}) WHERE owner<>? LIMIT 1`)
      .get(...args, conversationId);
  }
  // Advance only past completed transactions. Revisit the beginning at the
  // end of each pass for turns that arrived behind the cursor during a slice.
  private foldCursor?: { end: number; rowid: number };
  /** Where the fold is: the turn, how far into it, and what it has seen of it (fold.ts). */
  private folding?: { rowid: number; turn: string; conversation: string; end: number; after: number; removed: number; state: FoldState };
  /**
   * Folds the journal of finished turns (fold.ts), the oldest first, a slice at a time until
   * `budgetMs` is spent: the worker runs it between requests, so a chat never waits on it for
   * longer than a slice. Not while events wait in `event_ingress` (their identities may be the
   * ones a fold would merge), nor in a turn a fork is cut inside. Each slice is a transaction;
   * a slice cut short by a crash is only folded again. Freed pages go back to the system when
   * the database gives them back a few at a time (auto_vacuum=INCREMENTAL).
   */
  foldJournal(budgetMs = 15, sliceEvents = 2000): { removed: number; turns: number; more: boolean } {
    const deadline = performance.now() + budgetMs;
    let removed = 0,
      turns = 0;
    if (this.statement("SELECT 1 FROM event_ingress LIMIT 1").get()) return { removed, turns, more: false };
    const first = this.statement(`${FOLD_SELECT} ${FOLD_ORDER}`);
    const next = this.statement(`${FOLD_SELECT} AND (end_seq,rowid)>(?,?) ${FOLD_ORDER}`);
    const cut = this.statement("SELECT 1 FROM lineage WHERE base_id=? AND cutoff>? AND cutoff<? LIMIT 1");
    const done = this.statement("INSERT OR REPLACE INTO journal_folds(turn_id,removed) VALUES(?,?)");
    const read = this.statement("SELECT seq,data FROM events WHERE conversation_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT ?");
    const rewrite = this.statement("UPDATE events SET data=? WHERE seq=?");
    const remove = this.statement("DELETE FROM events WHERE seq=?");
    const isBase = this.statement("SELECT 1 FROM lineage WHERE base_id=? LIMIT 1");
    let more = true;
    while (performance.now() < deadline) {
      if (!this.folding) {
        let row = this.foldCursor && next.get(this.foldCursor.end, this.foldCursor.rowid);
        if (!row) {
          this.foldCursor = undefined;
          row = first.get();
        }
        if (!row) {
          more = false;
          break;
        }
        const [rowid, turn, conversation, start, end] = [Number(row.rowid), String(row.id), String(row.conversation_id), Number(row.start_seq), Number(row.end_seq)];
        if (cut.get(conversation, start, end)) {
          done.run(turn, -1);
          this.foldCursor = { end, rowid };
          continue;
        }
        this.folding = { rowid, turn, conversation, end, after: start - 1, removed: 0, state: { started: new Set(), spoken: new Set() } };
      }
      const f = this.folding;
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const rows = read.all(f.conversation, f.after, f.end, sliceEvents).map((r) => ({ seq: Number(r.seq), data: String(r.data) }));
        const result = foldEvents(rows, f.state);
        // A fork reads its source through a cut at a turn's end, and SQLite keeps the source's
        // events there (guardLineage). A folded turn before the cut leaves the source as it
        // stood at the cut: the guard is lifted for the slice and set again before it commits.
        const guarded = result.remove.length > 0 && !!isBase.get(f.conversation);
        if (guarded) this.db.exec("DROP TRIGGER IF EXISTS lineage_keeps_events");
        for (const { seq, data } of result.rewrite) rewrite.run(data, seq);
        for (const seq of result.remove) remove.run(seq);
        if (guarded) this.guardLineage();
        removed += result.remove.length;
        f.removed += result.remove.length;
        if (rows.length) f.after = rows.at(-1)!.seq;
        const finished = rows.length < sliceEvents;
        if (finished) done.run(f.turn, f.removed);
        this.db.exec("COMMIT");
        if (finished) {
          this.foldCursor = { end: f.end, rowid: f.rowid };
          this.folding = undefined;
          turns++;
        }
      } catch (error) {
        this.db.exec("ROLLBACK");
        // A turn it cannot fold stays as it was, and the next one is folded.
        done.run(f.turn, -1);
        this.folding = undefined;
        throw error;
      }
    }
    if (removed && Number(this.db.prepare("PRAGMA auto_vacuum").get()!.auto_vacuum) === 2) this.db.exec("PRAGMA incremental_vacuum(1024)");
    return { removed, turns, more };
  }
  /**
   * Old forks (made before version 15) copied their source's journal under new ids: each id
   * the SHA-256 of the operation and the source's id. A fork now reads its source through a
   * cut instead. This rewrites each old fork's journal as a fork made today writes it: the
   * copied events go, its conversation names the turn's owner and end as its base, and its own
   * events that named a copied row name the row it was copied from (a fork's own change to an
   * inherited row stays its own). Copies of copies go back to the row's first owner. A fork
   * whose copy cannot all be traced back, or whose own events would not project on an
   * inherited row, is left as it is and said why. The journal only: `rebuild()` follows.
   * Maintenance, with Cadrega closed (compact.ts).
   */
  relinkCopyForks(): { relinked: { id: string; base: string; cutoff: number; removed: number; remapped: number }[]; left: { id: string; why: string }[] } {
    const sha = (operation: string, value: string) => createHash("sha256").update(operation + "\0" + value).digest("hex");
    const left: { id: string; why: string }[] = [];
    const operations = new Map(
      this.keyed("SELECT id AS physical,conversation_id AS id,data FROM fork_operations WHERE conversation_id NOT IN (SELECT conversation_id FROM lineage) AND conversation_id IN (SELECT id FROM conversations)")
        .all()
        .map((row) => [String(row.id), storedRow<ForkOperation>("fork_operations",row.physical,row.data)]),
    );
    type Copy = { op: ForkOperation; items: Map<string, string>; turns: Map<string, string>; own: number };
    const copies = new Map<string, Copy>();
    // What each fork copied, read off the rows as they are, before anything changes.
    for (const [id, op] of operations) {
      const items = new Map<string, string>(),
        turns = new Map<string, string>();
      for (const segment of this.chain(op.sourceConversationId)) {
        const bound = Math.min(segment.bound, op.cutoff);
        for (const row of this.db.prepare("SELECT id FROM items WHERE conversation_id=? AND ord<=?").iterate(segment.id, bound)) items.set(sha(op.id, String(row.id)), String(row.id));
        for (const row of this.db.prepare("SELECT id FROM turns WHERE conversation_id=? AND end_seq<=?").iterate(segment.id, bound)) turns.set(sha(op.id, String(row.id)), String(row.id));
      }
      const ownTurns = this.db
        .prepare("SELECT id,start_seq FROM turns WHERE conversation_id=?")
        .all(id)
        .filter((row) => !turns.has(String(row.id)));
      const own = ownTurns.length ? Math.min(...ownTurns.map((row) => Number(row.start_seq))) : Number.MAX_SAFE_INTEGER;
      const strays = Number(this.db.prepare("SELECT count(*) AS n FROM items WHERE conversation_id=? AND ord<?").get(id, own)!.n) - this.db.prepare("SELECT id FROM items WHERE conversation_id=? AND ord<?").all(id, own).filter((row) => items.has(String(row.id))).length;
      if (strays) {
        left.push({ id, why: `${strays} rows before its own turns are not copies of its source's` });
        continue;
      }
      copies.set(id, { op, items, turns, own });
    }
    // A row or a turn back to the conversation it was first written in.
    const item = (conversation: string, id: string): string => {
      const copy = copies.get(conversation);
      const from = copy?.items.get(id);
      return copy && from !== undefined ? item(copy.op.sourceConversationId, from) : id;
    };
    const turn = (conversation: string, id: string): { conversation: string; id: string } => {
      const copy = copies.get(conversation);
      const from = copy?.turns.get(id);
      return copy && from !== undefined ? turn(copy.op.sourceConversationId, from) : { conversation, id };
    };
    const base = (conversation: string, turnId: string) => {
      const at = turn(conversation, turnId);
      const { turn: found, owner } = this.chainTurn(at.id, at.conversation);
      return { conversationId: owner!, cutoff: Number(found.endSeq) };
    };
    const plan = new Map<string, { base: { conversationId: string; cutoff: number }; removed: number; remapped: number }>();
    for (const [id, copy] of copies) {
      try {
        const point = base(copy.op.sourceConversationId, copy.op.sourceTurnId);
        // An own event with context on an inherited row would not project (its row is not its turn's).
        const blocked = this.db
          .prepare("SELECT seq,data FROM events WHERE conversation_id=? AND seq>=? AND data LIKE '{\"type\":\"item.%'")
          .all(id, copy.own)
          .some((row) => {
            const event = storedRow<any>("events",row.seq,row.data);
            return copy.items.has(String(event.itemId ?? "")) && event.context;
          });
        if (blocked) {
          left.push({ id, why: "its own turns change a copied row inside a turn" });
          continue;
        }
        plan.set(id, { base: point, removed: 0, remapped: 0 });
      } catch (error) {
        left.push({ id, why: error instanceof Error ? error.message : String(error) });
      }
    }
    // Forks of today cut inside an old fork's copy read its first owner instead.
    const children = this.db
      .prepare("SELECT conversation_id AS id,base_id,cutoff FROM lineage")
      .all()
      .map((row) => ({ id: String(row.id), base: String(row.base_id), cutoff: Number(row.cutoff) }));
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const name of LINEAGE_GUARDS) this.db.exec(`DROP TRIGGER IF EXISTS ${name}`);
      const rewrite = this.db.prepare("UPDATE events SET data=? WHERE seq=?");
      const remove = this.db.prepare("DELETE FROM events WHERE seq=?");
      const named = (conversation: string, at: { conversationId: string; cutoff: number }) => {
        for (const row of this.db.prepare("SELECT seq,data FROM events WHERE conversation_id=? AND data LIKE '{\"type\":\"conversation\"%'").all(conversation)) {
          const event = storedRow<any>("events",row.seq,row.data);
          event.conversation.base = at;
          rewrite.run(JSON.stringify(event), Number(row.seq));
        }
      };
      for (const [id, entry] of plan) {
        const copy = copies.get(id)!;
        for (const row of this.db.prepare("SELECT seq,data FROM events WHERE conversation_id=?").all(id)) {
          const seq = Number(row.seq),
            data = String(row.data);
          if (data.startsWith('{"type":"conversation"') || data.startsWith('{"type":"fork.updated"')) continue;
          if (seq < copy.own) {
            remove.run(seq);
            entry.removed++;
            continue;
          }
          if (!data.startsWith('{"type":"item.')) continue;
          const event = storedRow<any>("events",row.seq,data);
          let changed = false;
          const back = (value: unknown) => {
            if (typeof value !== "string" || !copy.items.has(value)) return value;
            changed = true;
            return item(id, value);
          };
          event.itemId = back(event.itemId) ?? event.itemId;
          if (event.item) event.item.parentItemId = back(event.item.parentItemId) ?? event.item.parentItemId;
          if (event.patch) event.patch.parentItemId = back(event.patch.parentItemId) ?? event.patch.parentItemId;
          for (const key of ["itemId", "item", "patch"]) if (event[key] === undefined) delete event[key];
          if (event.item?.parentItemId === undefined) delete event.item?.parentItemId;
          if (event.patch?.parentItemId === undefined) delete event.patch?.parentItemId;
          if (changed) {
            rewrite.run(JSON.stringify(event), seq);
            entry.remapped++;
          }
        }
        named(id, entry.base);
      }
      for (const child of children) {
        const copy = copies.get(child.base);
        if (!copy || !plan.has(child.base)) continue;
        const op = this.keyed("SELECT id,data FROM fork_operations WHERE conversation_id=?").get(child.id);
        const sourceTurn = op ? storedRow<ForkOperation>("fork_operations",op.id,op.data).sourceTurnId : undefined;
        if (sourceTurn && copy.turns.has(sourceTurn)) named(child.id, base(child.base, sourceTurn));
      }
      this.guardLineage();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return { relinked: [...plan].map(([id, entry]) => ({ id, base: entry.base.conversationId, cutoff: entry.base.cutoff, removed: entry.removed, remapped: entry.remapped })), left };
  }
  /** Maintenance operation: deterministic replay, never called on normal startup. */
  rebuild(): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      // The replay writes every row again, the lineage among them: the guard
      // is lifted for it, inside this transaction, and set again at its end.
      for (const name of LINEAGE_GUARDS) this.db.exec(`DROP TRIGGER IF EXISTS ${name}`);
      this.db.exec(
        "INSERT INTO item_search(item_search) VALUES('delete-all'); DELETE FROM workspace_diffs; DELETE FROM fork_operations; DELETE FROM outbox; DELETE FROM pending_questions; DELETE FROM context_snapshots; DELETE FROM item_parts; DELETE FROM executions; DELETE FROM activations; DELETE FROM items; DELETE FROM conversations; DELETE FROM sessions; DELETE FROM conversation_stats; DELETE FROM turns; DELETE FROM session_bindings; DELETE FROM history_reads; DELETE FROM lineage; DELETE FROM item_versions; DELETE FROM item_overrides;",
      );
      let migrated = false;
      for (const row of this.db
        .prepare("SELECT seq,conversation_id,data FROM events ORDER BY seq")
        .iterate()) {
        const event = committedEvent(String(row.data), Number(row.seq));
        if (!migrated && event.schemaVersion === 2) {
          this.seedLegacy();
          migrated = true;
        }
        this.project(event, Number(row.seq));
      }
      this.seedLegacy();
      this.guardLineage();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  journal(conversationId: string, after = 0, limit = 100): SavedEvent[] {
    return this.db
      .prepare(
        "SELECT seq,data FROM events WHERE conversation_id=? AND seq>? ORDER BY seq LIMIT ?",
      )
      .all(conversationId, after, Math.min(limit, 1000))
      .map((r) => committedEvent(String(r.data), Number(r.seq)));
  }
  list(): Conversation[] {
    return this.conversationRows(`ORDER BY c.updated_at DESC, c.id LIMIT ${RECENT_CONVERSATIONS}`).conversations;
  }
  /** A plain page is the historical Database read. The inventory traversal
   * requests the physical cursor together with the same decoded conversations. */
  inventoryPage(after?: string): Conversation[];
  inventoryPage(cursor: {after?: InventoryPage["nextKey"]}): InventoryPage;
  inventoryPage(request?: string | {after?: InventoryPage["nextKey"]}): InventoryPage | Conversation[] {
    if (request===undefined || request===null || typeof request!=="object") {
      return this.installedInventoryPage(request);
    }
    const after=request.after;
    const order="ORDER BY c.id,c.rowid LIMIT 256";
    if (after===undefined) return this.conversationRows(order,[],true);
    if (typeof after==="string") return this.conversationRows("WHERE c.id > ? "+order,[after],true);
    if (after.value===null)
      return this.conversationRows("WHERE c.id IS NOT NULL OR (c.id IS NULL AND c.rowid>?) "+order,[BigInt(after.rowid)],true);
    return this.conversationRows(`WHERE (c.id,c.rowid) > (${after.text ? "CAST(? AS TEXT)" : "?"},?) ${order}`, [after.value, BigInt(after.rowid)],true);
  }
  /** Keep chain cuts, session generations and the 20-turn window identical
   * to the interactive reads. Only their small startup projection crosses IPC. */
  startupInventoryPage(cursor: { after?: InventoryPage["nextKey"] }): StartupInventoryPage {
    // One read snapshot per page, including each chat's lineage and session.
    // A savepoint nests safely if the supplied connection is in a transaction.
    this.db.exec("SAVEPOINT startup_inventory");
    try {
      const page = this.inventoryPage(cursor);
      return { ...page, startup: page.conversations.map(c => this.startupSummary(c)) };
    } finally {
      this.db.exec("RELEASE startup_inventory");
    }
  }
  private startupSummary(c: Conversation) {
    try {
      const recent = this.turns(c.id, undefined, STARTUP_TURNS);
      if (recent.some(turn => deeplyNested(turn))) return null;
      const last = recent.at(-1);
      if (!last) return {};
      const { id, startedAt, status, selection, sessionBindingId, workspace } = last;
      const model = startupModel(recent, last);
      const session = this.session(c.id, selection.provider, workspace, last.providerInstanceId);
      if (deeplyNested(session)) return null;
      return {
        last: { id, startedAt, status, selection, sessionBindingId, workspace },
        ...model,
        ...(session ? { session: { bindingId: session.bindingId } } : {}),
      };
    } catch {
      // Retry this chat in the core so startupRead/placed retain the exact
      // warning, physical address and optional vs fatal failure boundary.
      return null;
    }
  }
  /** Also used by the offline comparison of installed inventory coverage. */
  installedInventoryPage(after?: SQLInputValue) {
    return after===undefined ? this.conversationRows("ORDER BY c.id LIMIT 256").conversations :
      this.conversationRows("WHERE c.id > ? ORDER BY c.id LIMIT 256",[after]).conversations;
  }
  conversation(id: string): Conversation | null {
    return this.conversationRows("WHERE c.id = ?", [id]).conversations[0] ?? null;
  }
  private conversationRows(clause: string, args: SQLInputValue[]=[], cursor=false): InventoryPage {
    // Prepared first, as the installed build prepares it (0a455ac9 `conversationRows`).
    const source = this.db.prepare("SELECT json_extract(data,'$.sourceConversationId') AS source FROM fork_operations WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1");
    const query = (diagnose: boolean) => {
      const field = (table:string, alias:string, path:string) => diagnose
        ? `cadrega_archive_field('${table}',${alias}.${table === "events" ? "seq" : "id"},'data',${alias}.data,'$.${path}')`
        : `json_extract(${alias}.data,'$.${path}')`;
      return this.db.prepare(`${diagnose ? DIAGNOSTIC + " " : ""}SELECT CAST(c.rowid AS TEXT) AS position,CASE WHEN typeof(c.id)='integer' THEN CAST(c.id AS TEXT) ELSE c.id END AS id,c.data, CASE WHEN ${field("conversations","c","createdAt")} IS NULL THEN
          (SELECT ${field("events","e","conversation.updatedAt")} FROM events e
           WHERE e.conversation_id=c.id ORDER BY e.seq LIMIT 1)
         END AS created_at FROM conversations c ${clause}`).all(...args);
    };
    let rows;
    try { rows = query(false); }
    catch (error) { if (error instanceof Error && error.message === "malformed JSON") query(true); throw error; }
    const sourceOf = (id: string) => {
      try { return source.get(id)?.source as string | undefined; }
      catch (error) {
        if (error instanceof Error && error.message === "malformed JSON")
          this.db.prepare(`${DIAGNOSTIC} SELECT cadrega_archive_field('fork_operations',id,'data',data,'$.sourceConversationId') FROM fork_operations WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1`).get(id);
        throw error;
      }
    };
    const conversations = rows.map(r => useRow("conversations",r.id,r.data,() => {
      const c = storedRow<Conversation>("conversations",r.id,r.data);
      const dated = c.createdAt === undefined && r.created_at != null ? {...c,createdAt:Number(r.created_at)} : c;
      return withRowSource(forkLinks(dated,sourceOf),r.id);
    }));
    const last = rows.at(-1);
    if (!last || !cursor) return {conversations};
    const boundary = this.db.prepare("SELECT typeof(id) AS kind, CASE WHEN typeof(id)='text' THEN CAST(id AS BLOB) ELSE id END AS value FROM conversations WHERE rowid=?");
    boundary.setReadBigInts(true);
    const key = boundary.get(last.position!)!;
    return {conversations,nextKey:{value:key.value!,text:key.kind==="text",rowid:String(last.position)}};
  }
  session(
    conversationId: string,
    provider: string,
    workspace?: string,
    instanceId = `${provider}:default`,
  ): Session | null {
    const args = [conversationId, provider, instanceId, workspace ?? null, workspace ?? null];
    const row = this.statement(SESSION).get(...args);
    return row ? storedRow<Session>("session_bindings", this.at(SESSION, args, 0), row.data) : null;
  }
  /** Number the entire visible chain before paging, filtering or excluding the active turn. */
  private turnIndex(conversationId: string) {
    const args: SQLInputValue[] = [];
    const segments = this.chain(conversationId).map(({ id, bound }, index) => {
      args.push(id);
      if (index) args.push(bound);
      return `SELECT rowid AS position,id,start_seq,end_seq,status FROM turns WHERE conversation_id=?${index ? " AND end_seq<=?" : ""}`;
    });
    return {
      sql: `SELECT id,status,end_seq,row_number() OVER (ORDER BY start_seq,position) AS ordinal FROM (${segments.join(" UNION ALL ")})`,
      args,
    };
  }
  /** A conversation's turns, with a fork's inherited ones through each cut. */
  turns(
    conversationId: string,
    before = Number.MAX_SAFE_INTEGER,
    limit = 60,
  ): Turn[] {
    const tail = "ORDER BY start_seq DESC LIMIT ?", tailArgs = [Math.min(limit, 100)];
    const page = this.chainTurns(conversationId, "AND start_seq<?", [before], tail, tailArgs).reverse();
    return page.map((turn, i) => {
      try { return this.seenTurn(conversationId, turn); }
      catch (error) {
        throw explainStoredValue("turns", () => { const keys = this.chainKeys(conversationId, "AND start_seq<?", [before], tail, tailArgs); return keys[keys.length - 1 - i]; }, turn, error);
      }
    });
  }
  /** One run in items_run, and its ordinal range in item_versions_page on a fork. */
  hasTurnCompaction(conversationId: string, turnId: string): boolean {
    const turn = this.statement("SELECT run_id,start_seq,end_seq FROM turns WHERE id=?").get(turnId);
    if (!turn) return false;
    const { sql, args } = this.visible(
      conversationId, () => "1", [],
      table => `AND scope_id='root' AND run_id=? AND turn_id=? AND ord BETWEEN ? AND ?
        AND ${sqlField(table, "parentItemId")} IS NULL AND ${sqlField(table, "activity.kind")}='compaction'`,
      [turn.run_id!, turnId, turn.start_seq!, turn.end_seq ?? Number.MAX_SAFE_INTEGER],
      "LIMIT 1",
    );
    return !!this.db.prepare(`SELECT 1 FROM (${sql}) LIMIT 1`).get(...args);
  }
  /** Turns of the chain: a base's only if they ended by its bound. */
  private chainTurns(
    conversationId: string,
    where: string,
    whereArgs: SQLInputValue[],
    tail: string,
    tailArgs: SQLInputValue[],
  ): Turn[] {
    const sql: string[] = [],
      args: SQLInputValue[] = [];
    for (const [index, segment] of this.chain(conversationId).entries()) {
      sql.push(
        `SELECT * FROM (SELECT data,start_seq,end_seq FROM turns WHERE conversation_id=? ${index ? "AND end_seq<=? " : ""}${where} ${tail})`,
      );
      args.push(segment.id, ...(index ? [segment.bound] : []), ...whereArgs, ...tailArgs);
    }
    const query = `SELECT data FROM (${sql.join(" UNION ALL ")}) ${tail}`;
    // Only the fixed, single-chat page. Do not retain generated fork queries.
    const read = sql.length === 1 && where === "AND start_seq<?" && tail === "ORDER BY start_seq DESC LIMIT ?"
      ? this.statement(query) : this.db.prepare(query);
    return read.all(...args, ...tailArgs)
      .map((r, i) => storedRow<Turn>("turns", () => this.chainKeys(conversationId, where, whereArgs, tail, tailArgs)[i], r.data));
  }
  /** After a failure only: the physical keys of a chain read, in its order. */
  private chainKeys(conversationId: string, where: string, whereArgs: SQLInputValue[], tail: string, tailArgs: SQLInputValue[]): unknown[] {
    return this.chainRows(conversationId, where, whereArgs, tail, tailArgs).map((row) => row.key);
  }
  private chainRows(conversationId: string, where: string, whereArgs: SQLInputValue[], tail: string, tailArgs: SQLInputValue[]): { key: unknown; data: unknown }[] {
    try {
      const sql: string[] = [], args: SQLInputValue[] = [];
      for (const [index, segment] of this.chain(conversationId, true).entries()) {
        sql.push(`SELECT * FROM (SELECT id,data,start_seq,end_seq FROM turns WHERE conversation_id=? ${index ? "AND end_seq<=? " : ""}${where} ${tail})`);
        args.push(segment.id, ...(index ? [segment.bound] : []), ...whereArgs, ...tailArgs);
      }
      const read = this.db.prepare(`${DIAGNOSTIC} SELECT id AS cadrega_key,data FROM (${sql.join(" UNION ALL ")}) ${tail}`);
      read.setReadBigInts(true);
      return read.all(...args, ...tailArgs).map((row) => ({ key: row.cadrega_key, data: row.data }));
    } catch {
      return [];
    }
  }
  /** What the usage window needs to attribute transcripts (docs/usage.md): every
   * chat in a few fields, every turn's native session and times, each fork's source. */
  usageAttribution() {
    const conversations = this.db
      .prepare(
        `SELECT id, ${sqlField("conversations","title")} AS title, ${sqlField("conversations","cwd")} AS cwd, ${sqlField("conversations","provider")} AS provider, ${sqlField("conversations","providerInstanceId")} AS instance, ${sqlField("conversations","bot.name")} AS bot, ${sqlField("conversations","projectless")} AS projectless, ${sqlField("conversations","forkOperationId")} AS fork, ${sqlField("conversations","group")} IS NOT NULL AS grp, ${sqlField("conversations","botDeletedAt")} AS deleted FROM conversations`,
      )
      .all()
      .map((r) => ({
        id: String(r.id),
        title: String(r.title ?? ""),
        cwd: String(r.cwd ?? ""),
        provider: String(r.provider ?? ""),
        instanceId: r.instance ? String(r.instance) : undefined,
        bot: r.bot !== null && r.bot !== undefined ? String(r.bot) : undefined,
        projectless: Number(r.projectless) === 1,
        fork: r.fork ? String(r.fork) : undefined,
        group: Number(r.grp) === 1,
        deleted: r.deleted !== null && r.deleted !== undefined,
      }));
    const turns = this.db
      .prepare(
        // A fork's journal repeats its source's turns under derived (hex) ids: `copy`.
        `SELECT conversation_id AS c, status, (length(id)=64 AND instr(id,'-')=0) AS copy, COALESCE(${sqlField("turns","native.sessionId")}, ${sqlField("turns","native.threadId")}) AS s, ${sqlField("turns","startedAt")} AS a, ${sqlField("turns","endedAt")} AS b, ${sqlField("turns","providerInstanceId")} AS i, COALESCE(${sqlField("turns","effectiveModel")}, ${sqlField("turns","selection.model")}, '') AS m FROM turns`,
      )
      .all()
      .map((r) => ({
        conversationId: String(r.c),
        session: r.s ? String(r.s) : null,
        instanceId: String(r.i ?? ""),
        model: String(r.m ?? ""),
        startedAt: Number(r.a ?? 0),
        endedAt: r.b === null || r.b === undefined ? null : Number(r.b),
        status: String(r.status),
        ...(Number(r.copy) === 1 ? { copy: true } : {}),
      }));
    const forks = Object.fromEntries(
      this.db
        .prepare(`SELECT id, ${sqlField("fork_operations","sourceConversationId")} AS source FROM fork_operations`)
        .all()
        .map((r) => [String(r.id), String(r.source ?? "")]),
    );
    return { conversations, turns, forks };
  }
  /** The worktree and branch each chat's turns worked on, the latest time of each (pull requests). */
  workspaceBranches(): { conversationId: string; worktree: string; branch: string; at: number }[] {
    const other = this.db.prepare(`SELECT 1 FROM workspace_diffs WHERE NOT (${DIFF_TEXT}) LIMIT 1`).get();
    // MAX of each grouping key is that key. Aggregating it lets SQLite
    // read the expression index alone, without fetching even one diff per group.
    const sql = other
      ? `SELECT conversation_id AS c, ${sqlField("workspace_diffs","environment.worktree")} AS w, ${sqlField("workspace_diffs","environment.branch")} AS b, MAX(COALESCE(${sqlField("workspace_diffs","updatedAt")},0)) AS at FROM workspace_diffs WHERE ${sqlField("workspace_diffs","environment.branch")} IS NOT NULL AND ${sqlField("workspace_diffs","environment.worktree")} IS NOT NULL GROUP BY c, w, b`
      : `SELECT conversation_id AS c, MAX(${WORKTREE}) AS w, MAX(${BRANCH}) AS b, MAX(${UPDATED}) AS at
         FROM workspace_diffs WHERE ${HAS_BRANCH} GROUP BY conversation_id,${WORKTREE},${BRANCH}`;
    return this.db.prepare(sql)
      .all()
      .map((r) => ({ conversationId: String(r.c), worktree: String(r.w), branch: String(r.b), at: Number(r.at) }));
  }
  /** A run's file summary; a fork reads its source's runs through the cut as its own. */
  workspaceDiff(conversationId: string, runId: string): WorkspaceDiff | null {

    const chain = this.chain(conversationId);
    const row = this.db
      .prepare(
        `SELECT data FROM workspace_diffs WHERE run_id=? AND conversation_id IN (${chain.map(() => "?").join(",")})`,
      )
      .get(runId, ...chain.map((segment) => segment.id));
    if (!row) return null;
    const diff = storedRow<WorkspaceDiff>("workspace_diffs", runId, row.data);
    return useRow("workspace_diffs",runId,row.data,() => diff.conversationId === conversationId ? diff : { ...diff, conversationId });
  }
  forkOperation(id: string): ForkOperation | null {
    const row = this.db
      .prepare("SELECT data FROM fork_operations WHERE id=?")
      .get(id);
    return row ? storedRow<ForkOperation>("fork_operations", id, row.data) : null;
  }
  forkPoint(
    conversationId: string,
    turnId: string,
    mode: ForkMode = "worktree",
  ): ForkPoint {
    // A fork's inherited turn belongs to its source: a fork cut there reads
    // the source directly, and chains never grow past the turn's owner.
    const { turn, owner } = this.chainTurn(turnId, conversationId);
    // ACP has no exact native fork: Antigravity transfers this frozen app
    // history to a new session. Other providers still require their own cut.
    if (turn.status === "running" || !turn.endSeq || (!turn.checkpoint && turn.selection.provider !== "antigravity"))
      throw startError("Fork requires a finished turn with a native checkpoint");
    const diff = this.workspaceDiff(conversationId, turn.runId);
    if (
      mode === "worktree" &&
      (diff?.state !== "complete" || !diff.after?.forkable)
    )
      throw startError("This turn has no restorable file checkpoint. Older turns cannot be forked with historical files.");
    const seeds: ForkProviderSeed[] = [];
    const handoffs = new Set<string>();
    for (const previous of this.chainTurns(
      conversationId,
      `AND end_seq<=? AND (status='completed' OR (status IN ('failed','interrupted') AND (${sqlField("turns","checkpoint")} IS NOT NULL OR ${sqlField("turns","selection.provider")}='antigravity')))`,
      [turn.endSeq],
      "ORDER BY end_seq DESC",
      [],
    )) {
      if (previous.selection.provider === "antigravity") {
        handoffs.add(previous.providerInstanceId);
        continue;
      }
      if (seeds.some((seed) => instanceId(seed) === previous.providerInstanceId))
        continue;
      if (!previous.checkpoint || !previous.native.sessionId)
        throw startError("Missing native checkpoint for {provider}", undefined, { provider: previous.selection.provider });
      seeds.push({
        provider: previous.selection.provider,
        providerInstanceId: previous.providerInstanceId,
        sourceSessionId: previous.native.sessionId,
        sourceWorkspace: previous.workspace,
        checkpoint: previous.checkpoint,
      });
    }
    return {
      turn: this.seenTurn(conversationId, turn),
      owner,
      checkpoint: diff?.state === "complete" ? diff.after : undefined,
      seeds,
      ...(handoffs.size ? { handoffs: [...handoffs] } : {}),
    };
  }
  /** A turn of the conversation's chain, and the conversation it ran in. */
  private chainTurn(turnId: string, conversationId: string) {
    for (const [index, segment] of this.chain(conversationId).entries()) {
      const row = this.keyed(`SELECT id,data FROM turns WHERE id=? AND conversation_id=? ${index ? "AND end_seq<=?" : ""}`,
        )
        .get(turnId, segment.id, ...(index ? [segment.bound] : []));
      if (row) return { turn: storedRow<Turn>("turns",row.id,row.data), owner: segment.id };
    }
    throw startError("Unknown turn");
  }
  /**
   * Whether every row a fork cut here would show stood still since, or kept
   * its version then. Rows changed before versions were kept may not: their
   * fork is a copy of the journal instead.
   */
  private shareable(owner: string, cutoff: number) {
    return this.chain(owner).every(
      (segment) => !this.unversioned(segment.id, Math.min(segment.bound, cutoff), 1).length,
    );
  }
  /** Rows changed after `bound` with no version kept there (changed before versions were kept). */
  private unversioned(conversationId: string, bound: number, limit = 1000) {
    return this.db
      .prepare(
        "SELECT id,ord,seq FROM items i WHERE conversation_id=? AND ord<=? AND seq>? AND NOT EXISTS (SELECT 1 FROM item_versions v WHERE v.id=i.id AND v.seq<=? AND v.seq_to>?) LIMIT ?",
      )
      .all(conversationId, bound, bound, bound, bound, limit)
      .map((r) => ({ id: String(r.id), ord: Number(r.ord), seq: Number(r.seq) }));
  }
  /**
   * The versions a cut needs for rows changed before versions were kept: each
   * row's own events through the cut, replayed by the projection itself in a
   * savepoint under a scratch conversation, far past every real seq. The
   * savepoint keeps nothing but the versions read off it; a row that cannot be
   * replayed leaves the fork to copy. A rebuild keeps the same versions, as
   * `preserve` does for every change.
   */
  private reconstruct(owner: string, cutoff: number) {
    const far = 2 ** 44;
    for (const segment of this.chain(owner)) {
      const bound = Math.min(segment.bound, cutoff);
      const rows = this.unversioned(segment.id, bound);
      if (!rows.length) continue;
      const ids = new Set(rows.map((row) => row.id));
      const target = (event: Event) =>
        event.type === "item.start" ? event.item.id : "itemId" in event ? String(event.itemId) : "";
      const replay: SavedEvent[] = [];
      const next = new Map<string, number>();
      for (const row of this.db
        .prepare(
          `SELECT seq,data FROM events WHERE conversation_id=? AND seq>=? AND seq<=? AND (${rows.map(() => "instr(data,?)>0").join(" OR ")}) ORDER BY seq`,
        )
        .iterate(
          segment.id,
          Math.min(...rows.map((row) => row.ord)),
          Math.max(...rows.map((row) => row.seq)),
          ...rows.map((row) => row.id),
        )) {
        const event = committedEvent(String(row.data), Number(row.seq));
        const id = target(event);
        if (!ids.has(id)) continue;
        if (event.seq <= bound) replay.push(event);
        else if (!next.has(id)) next.set(id, event.seq);
      }
      const scratch = `scratch:${randomUUID()}`;
      const versions: Record<string, SQLInputValue>[] = [];
      this.db.exec("SAVEPOINT reconstruct");
      try {
        try {
          for (const source of replay) {
            const event = structuredClone(source) as any;
            for (const key of ["seq", "schemaVersion", "eventId", "context"]) delete event[key];
            if (event.item) {
              event.item = { ...event.item, id: scratch + event.item.id, conversationId: scratch };
            } else {
              event.conversationId = scratch;
              event.itemId = scratch + event.itemId;
            }
            this.project(event, far + source.seq);
          }
          for (const row of this.db
            .prepare(
              `SELECT id,run_id,kind,title,${historyText} AS text,status,provider,ord,seq,attachments,turn_id,native,detail,scope_id FROM items WHERE conversation_id=?`,
            )
            .all(scratch)) {
            const id = String(row.id).slice(scratch.length);
            const parts = this.db
              .prepare(
                "SELECT id,kind,format,label,text,revision,ord-? AS ord,seq-? AS seq FROM item_parts WHERE item_id=? ORDER BY ord",
              )
              .all(far, far, String(row.id));
            versions.push({ ...row, id, ord: Number(row.ord) - far, seq: Number(row.seq) - far, seq_to: next.get(id)!, parts: JSON.stringify(parts) });
          }
        } finally {
          this.db.exec("ROLLBACK TO reconstruct");
        }
        for (const v of versions)
          if (v.seq_to)
            this.db
              .prepare(
                "INSERT OR IGNORE INTO item_versions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
              )
              .run(v.id!, segment.id, v.run_id!, v.kind!, v.title!, v.text!, v.status!, v.provider!, v.ord!, v.seq!, v.attachments!, v.turn_id ?? null, v.native!, v.detail!, v.scope_id!, v.seq_to!, v.parts!);
        this.db.exec("RELEASE reconstruct");
      } catch {
        this.db.exec("ROLLBACK TO reconstruct; RELEASE reconstruct");
        return;
      }
    }
  }
  /** Replay original revisions through the cut into an independent journal namespace.
   * Never reads current item projections; no future delta, part or FTS hit can leak.
   * A step copies for about `budgetMs` and commits its cursor (`history`) with
   * its rows: the requests of other chats run between steps, and the next call
   * continues where the last committed step ended. The default copies all.
   * A fork shares its source's rows through the cut instead, unless `share`
   * is false (the copy is then the fallback, and what its tests run). */
  forkHistory(operation: ForkOperation, budgetMs = Infinity, share = true): ForkOperation {
    const previous = this.forkOperation(operation.id);
    if (!previous) throw startError("Fork operation has not been persisted");
    const cid = operation.conversation.id;
    const started = !!this.db
      .prepare("SELECT id FROM conversations WHERE id=?")
      .get(cid);
    // A copy made in one transaction, before steps, has no cursor: its
    // conversation stands for the whole history.
    if (
      started &&
      (!previous.history || previous.history.copied >= previous.history.total)
    )
      return previous;
    let cursor = started ? previous.history! : undefined;
    // A source that is itself a fork has the journal of its chain, each part
    // through its cut: a copy reads them all, in their one order.
    const sources = this.chain(operation.sourceConversationId).map((segment) => [
      segment.id,
      Math.min(segment.bound, operation.cutoff),
    ]);
    const journal = {
      where: sources.map(() => "(conversation_id=? AND seq<=?)").join(" OR "),
      args: sources.flat() as SQLInputValue[],
    };
    if (!cursor) {
      const point = this.forkPoint(
        operation.sourceConversationId,
        operation.sourceTurnId,
        operation.mode ?? "worktree",
      );
      if (
        point.turn.endSeq !== operation.cutoff ||
        point.checkpoint?.id !== operation.checkpoint?.id
      )
        throw startError("Fork source changed");
      // The fork reads the turn's conversation through the cut: nothing is
      // copied, at any length. Only rows that changed before versions were
      // kept make it copy instead.
      if (
        share &&
        (this.shareable(point.owner!, operation.cutoff) ||
          (this.reconstruct(point.owner!, operation.cutoff),
          this.shareable(point.owner!, operation.cutoff)))
      ) {
        const conversation: Conversation = {
          ...operation.conversation,
          base: { conversationId: point.owner!, cutoff: operation.cutoff },
        };
        const shared: ForkOperation = {
          ...operation,
          conversation,
          phase: "history_ready",
          history: { through: operation.cutoff, copied: 0, total: 0 },
          error: undefined,
          updatedAt: Date.now(),
        };
        this.appendIterable(
          [
            { type: "conversation", conversation },
            { type: "fork.updated", conversationId: cid, operation: shared },
          ],
          false,
        );
        return shared;
      }
      const total = Number(
        this.db
          .prepare(`SELECT count(*) AS n FROM events WHERE (${journal.where})`)
          .get(...journal.args)!.n,
      );
      cursor = { through: 0, copied: 0, total };
    }
    const id = (value: string) =>
      createHash("sha256")
        .update(operation.id + "\0" + value)
        .digest("hex");
    const db = this.db;
    const deadline = Date.now() + budgetMs;
    const from = cursor;
    let { through, copied } = from;
    let written: ForkOperation = previous;
    // The agent each copied row activates. Rows that relied on their own id
    // name it explicitly, since their id changes in the fork while the rows
    // of their lane keep naming the original. A row copied by an earlier step
    // already says which agent it activates.
    const agents = new Map<string, string>();
    const copiedAgent = db.prepare(
      `SELECT ${sqlField("items","activity.agentId")} AS agent FROM items WHERE id=?`,
    );
    const known = (itemId: string) =>
      agents.has(itemId) || copiedAgent.get(id(itemId))?.agent != null;
    const identity = (itemId: string, detail: any) => {
      const activity = detail?.activity;
      if (!activity) return;
      if (activity.agentId) agents.set(itemId, activity.agentId);
      else if (activity.kind === "agent" && !known(itemId)) {
        activity.agentId = itemId;
        agents.set(itemId, itemId);
      }
      // Activations are rows: they take the fork's row ids.
      if (activity.activationId) activity.activationId = id(activity.activationId);
    };
    const lane = (detail: any) => {
      if (detail?.agent?.activationId)
        detail.agent.activationId = id(detail.agent.activationId);
    };
    function* events(): Generator<Event> {
      if (!started)
        yield { type: "conversation", conversation: operation.conversation };
      let finished = true;
      for (const row of db
        .prepare(
          `SELECT seq,data FROM events WHERE (${journal.where}) AND seq>? ORDER BY seq`,
        )
        .iterate(...journal.args, from.through)) {
        // Every step copies at least one event, then stops at its deadline.
        if (copied > from.copied && Date.now() >= deadline) {
          finished = false;
          break;
        }
        through = Number(row.seq);
        copied++;
        const source = committedEvent(String(row.data), Number(row.seq));
        // Do not inherit approvals, outbox, context measurements, session bindings or operations.
        if (source.type === "session.bound" && source.context) {
          yield {
            type: "turn.native",
            conversationId: cid,
            turnId: id(source.context.turnId),
            native: { sessionId: source.session.nativeId },
          };
          continue;
        }
        if (
          !(
            source.type.startsWith("item.") ||
            source.type.startsWith("turn.") ||
            source.type === "workspace.diff"
          )
        )
          continue;
        const event = structuredClone(source) as any;
        delete event.seq;
        delete event.schemaVersion;
        delete event.eventId;
        delete event.context;
        event.conversationId = cid;
        if (event.itemId) event.itemId = id(event.itemId);
        if (event.turnId) event.turnId = id(event.turnId);
        if (event.item) {
          identity(event.item.id, event.item);
          lane(event.item);
          event.item.id = id(event.item.id);
          event.item.conversationId = cid;
          event.item.runId = id(event.item.runId);
          const itemTurn = event.item.turnId ?? source.context?.turnId;
          if (itemTurn) event.item.turnId = id(itemTurn);
          if (event.item.parentItemId)
            event.item.parentItemId = id(event.item.parentItemId);
          delete event.conversationId;
        }
        if (event.patch) {
          identity(source.type === "item.update" ? source.itemId : "", event.patch);
          lane(event.patch);
        }
        if (event.patch?.parentItemId)
          event.patch.parentItemId = id(event.patch.parentItemId);
        if (event.turn) {
          const turn = event.turn;
          turn.id = id(turn.id);
          turn.runId = id(turn.runId);
          turn.conversationId = cid;
          turn.sessionBindingId = null;
          turn.sessionGeneration = null;
          delete turn.inputQueueId;
        }
        if (event.diff) {
          event.diff.conversationId = cid;
          event.diff.runId = id(event.diff.runId);
          event.diff.turnId = id(event.diff.turnId);
        }
        yield event;
      }
      const history = { through, copied, total: from.total };
      if (!finished) {
        written = {
          ...operation,
          phase: "preparing",
          history,
          error: undefined,
          updatedAt: Date.now(),
        };
        yield { type: "fork.updated", conversationId: cid, operation: written };
        return;
      }
      // Agents still running at the cut belong to the source's process: the
      // fork keeps their history, never their liveness or their controls.
      for (const execution of executions.open(cid))
        yield {
          type: "item.update",
          conversationId: cid,
          itemId: execution.activationId,
          patch: {
            activity: {
              kind: execution.kind === "agent" ? "agent" : "command",
              agentStatus: "unobserved",
              resolution: "fork",
            },
          },
        };
      // The whole count, even if the source's journal lost events since the
      // first step: the copy has read everything through the cut.
      written = {
        ...operation,
        phase: "history_ready",
        history: { ...history, total: copied },
        error: undefined,
        updatedAt: Date.now(),
      };
      yield { type: "fork.updated", conversationId: cid, operation: written };
    }
    const executions = this.executionRows;
    this.appendIterable(events(), false);
    return written;
  }
  reads(sessionBindingId: string): SavedEvent[] {
    return this.db
      .prepare(
        "SELECT seq,data FROM history_reads WHERE session_binding_id=? ORDER BY seq DESC LIMIT 100",
      )
      .all(sessionBindingId)
      .reverse()
      .map((r) => committedEvent(String(r.data), Number(r.seq),"history_reads"));
  }
  private saveTurn(turn: Turn): void {
    this.statement(
      "INSERT INTO turns VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,end_seq=excluded.end_seq,session_binding_id=excluded.session_binding_id,data=excluded.data",
    )
      .run(
        turn.id,
        turn.conversationId,
        turn.runId,
        turn.status,
        turn.startSeq,
        turn.endSeq,
        turn.sessionBindingId,
        JSON.stringify(turn),
      );
  }
  private requiredTurn(id: string, conversationId: string): Turn {
    const row = this.statement("SELECT data FROM turns WHERE id=? AND conversation_id=?")
      .get(id, conversationId);
    if (!row) throw new ProjectionViolation("Unknown turn");
    return storedRow<Turn>("turns", id, row.data);
  }
  private seedLegacy(): void {
    // Original turn model/effort and native IDs were not recorded. Do not infer them from today's selection.
    const runs = this.db.prepare("SELECT conversation_id,run_id,provider,min(ord) AS first,max(seq) AS last FROM items WHERE turn_id IS NULL GROUP BY conversation_id,run_id");
    for (const row of runs.all()) {
      const cid = String(row.conversation_id),
        runId = String(row.run_id);
      const cRow = this.db
        .prepare("SELECT data FROM conversations WHERE id=?")
        .get(cid);
      const c: Conversation | undefined = cRow
        ? storedRow<Conversation>("conversations", cid, cRow.data)
        : undefined;
      const existing = this.db
        .prepare("SELECT id FROM turns WHERE conversation_id=? AND run_id=?")
        .get(cid, runId);
      let turnId: string;
      if (existing) turnId = String(existing.id);
      else {
        const active = c?.runId === runId;
        const turn: Turn = {
          id: `legacy:${cid}:${runId}`,
          conversationId: cid,
          runId,
          selection: {
            provider: row.provider as Turn["selection"]["provider"],
            model: "",
            effort: "",
            fast: false,
          },
          effectiveModel: null,
          workspace: c?.cwd ?? "",
          providerInstanceId: `${row.provider}:default`,
          sessionBindingId: null,
          sessionGeneration: null,
          status: active ? "running" : "unknown",
          startedAt: 0,
          endedAt: null,
          startSeq: Number(row.first),
          endSeq: active ? null : Number(row.last),
          native: {},
          checkpoint: null,
          legacy: true,
        };
        this.saveTurn(turn);
        turnId = turn.id;
      }
      this.db
        .prepare(
          "UPDATE items SET turn_id=? WHERE conversation_id=? AND run_id=? AND turn_id IS NULL",
        )
        .run(turnId, cid, runId);
    }
    const sessions = this.db.prepare("SELECT * FROM sessions");
    for (const row of sessions.all()) {
      const cid = String(row.conversation_id),
        provider = String(row.provider) as Session["provider"];
      const cRow = this.db
        .prepare("SELECT data FROM conversations WHERE id=?")
        .get(cid);
      const c: Conversation | undefined = cRow
        ? storedRow<Conversation>("conversations", cid, cRow.data)
        : undefined;
      const session: Session = {
        bindingId: `legacy:${cid}:${provider}`,
        conversationId: cid,
        provider,
        providerInstanceId: `${provider}:default`,
        workspace: c?.cwd ?? "",
        generation: 1,
        nativeId: String(row.native_id),
        runtimeSignature: null,
        model: null,
        lastTurnEndSeq: Number(row.watermark),
        legacy: true,
      };
      this.db
        .prepare(
          "INSERT OR IGNORE INTO session_bindings VALUES(?,?,?,?,?,?,?,?)",
        )
        .run(
          session.bindingId,
          cid,
          provider,
          session.providerInstanceId,
          session.workspace,
          1,
          session.lastTurnEndSeq,
          JSON.stringify(session),
        );
    }
  }
  /**
   * The chat's images, oldest first, each once: what the person attached and
   * what the activities kept (detail.media). An agent reading an attachment
   * of the person marks it seen rather than adding it again.
   */
  /**
   * The turns of a chat in order, each opened by a person's message: its record, its run, the
   * start of its text and of the answer's last reply, and who answered (the shell's ruler of
   * chapters reads them all, whatever page of the chat it has). Texts are cut at 400 characters.
   */
  chapters(conversationId: string): ChatChapter[] {
    const { sql, args } = this.visible(
      conversationId,
      () => "id,kind,run_id,substr(text,1,400) AS text,provider,ord",
      [],
      "AND kind IN ('user','assistant') AND run_id<>''",
    );
    const rows = this.db.prepare(`SELECT * FROM (${sql}) ORDER BY ord`).all(...args);
    const turns = new Map<string, ChatChapter>();
    for (const row of rows) {
      const runId = String(row.run_id);
      const text = String(row.text ?? "");
      if (row.kind === "user") {
        if (!turns.has(runId)) turns.set(runId, { itemId: String(row.id), runId, text, provider: String(row.provider), answer: "" });
      } else if (text.trim()) {
        const turn = turns.get(runId);
        if (turn) Object.assign(turn, { answer: text, provider: String(row.provider) });
      }
    }
    return [...turns.values()];
  }

  /**
   * The pages these chats showed themselves (show_widget, canvas_show), for the Widget panel
   * (docs/visivi.md, «Il pannello Widget»): each chat's own items of the main lane whose
   * detail holds a `visual`, read through the chat's own index. A fork's inherited ones stay
   * its source's, so each page comes once. A page that drew nothing, or an app's page, is left
   * out, as the chat leaves it out.
   */
  visuals(conversationIds: string[]): { conversationId: string; itemId: string; runId?: string; seq: number; createdAt?: number; visual: VisualRef }[] {
    const read = this.db.prepare("SELECT id,run_id,seq,detail FROM items WHERE conversation_id=? AND scope_id='root' AND instr(detail,'\"visual\":')>0");
    const out: { conversationId: string; itemId: string; runId?: string; seq: number; createdAt?: number; visual: VisualRef }[] = [];
    for (const conversationId of conversationIds.slice(0, 200))
      for (const row of read.all(conversationId)) {
        let detail: ItemDetail;
        try {
          detail = storedRow<ItemDetail>("items",row.id,row.detail,"detail");
        } catch {
          continue;
        }
        const visual = visualRef(detail.visual);
        if (!visual || visual.empty || (visual.kind !== "widget" && visual.kind !== "board")) continue;
        out.push({
          conversationId,
          itemId: String(row.id),
          ...(row.run_id ? { runId: String(row.run_id) } : {}),
          seq: Number(row.seq),
          ...(typeof detail.createdAt === "number" ? { createdAt: detail.createdAt } : {}),
          visual,
        });
      }
    return out;
  }
  /** Every chat's last save, by id: what tells the Widget panel which chats to read again. */
  conversationTimes(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const row of this.db.prepare("SELECT id,updated_at FROM conversations").all()) out[String(row.id)] = Number(row.updated_at);
    return out;
  }

  media(conversationId: string): ChatMedia[] {
    const { sql, args } = this.visible(
      conversationId,
      () => "id,kind,run_id,attachments,detail,ord",
      [],
      "AND (attachments<>'[]' OR instr(detail,'\"media\":')>0)",
    );
    const rows = this.db.prepare(`SELECT * FROM (${sql}) ORDER BY ord`).all(...args);
    const found = new Map<string, ChatMedia>();
    for (const row of rows) {
      const detail = itemColumn<ItemDetail>(row,"detail");
      const at = { itemId: String(row.id), runId: String(row.run_id), createdAt: detail.createdAt };
      if (row.kind === "user")
        for (const a of itemColumn<Attachment[]>(row,"attachments"))
          if (/^image\//.test(a.type) && !found.has(a.id))
            found.set(a.id, { ...attachmentMetadata(a), origin: "user", action: "attached", ...at });
      for (const m of detail.media ?? []) {
        const seen = found.get(m.id);
        if (seen) {
          if (seen.origin === "user" && m.origin === "user") seen.seen = true;
          if (!seen.width && m.width) Object.assign(seen, { width: m.width, height: m.height });
          continue;
        }
        found.set(m.id, { ...m, ...at });
      }
    }
    return [...found.values()];
  }
  /**
   * A conversation's executions; a fork's include its source's through the
   * cut. An agent the fork goes on with is one execution: its inherited
   * activations first, then the fork's, its rows counted as the fork shows them.
   */
  executions(conversationId: string, before?: number, limit = 60): ExecutionSummary[] {
    const [own, ...bases] = this.chain(conversationId);
    if (!bases.length) return this.executionRows.list(own!.id, before, limit);
    const merged = new Map<string, ExecutionSummary>();
    const fold = (execution: ExecutionSummary) => {
      const earlier = merged.get(execution.id);
      merged.set(
        execution.id,
        earlier
          ? {
              ...execution,
              runId: earlier.runId,
              parentId: earlier.parentId ?? execution.parentId,
              startSeq: earlier.startSeq,
              startedAt: earlier.startedAt,
              activations: [...earlier.activations, ...execution.activations],
              tools: earlier.tools + execution.tools,
            }
          : execution,
      );
    };
    for (const segment of [...bases].reverse())
      this.executionRows
        .list(segment.id, undefined, 200, { bound: segment.bound, as: conversationId, at: this.activationsAt(segment) })
        .forEach(fold);
    this.executionRows.list(own!.id, undefined, 200).forEach(fold);
    return [...merged.values()]
      .filter((execution) => execution.lastSeq < (before ?? Number.MAX_SAFE_INTEGER))
      .sort((a, b) => b.lastSeq - a.lastSeq)
      .slice(0, Math.min(limit, 200))
      .map((execution) => {
        const { sql, args } = this.visible(conversationId, () => "id", [], "AND scope_id=?", [execution.id]);
        return {
          ...execution,
          items: Number(this.db.prepare(`SELECT count(*) AS n FROM (${sql})`).get(...args)!.n),
        };
      });
  }
  page(
    conversationId: string,
    before = Number.MAX_SAFE_INTEGER,
    limit = 60,
    after?: number,
    scope?: string,
    /**
     * Never split a run: the page grows to the start (or end) of the run at its
     * far edge, up to WHOLE_RUN_LIMIT records (or this many).
     */
    wholeRuns: boolean | number = false,
  ): Page {
    const forward = after !== undefined;
    // One lane at a time: the filter precedes the limit, so a page is never
    // emptied by the rows of other lanes.
    const lane = scope ? "AND scope_id=? " : "";
    const scoped = scope ? [scope] : [];
    const columns = () => "id,run_id,kind,title,substr(text,-?) AS text,length(text) AS length,status,provider,ord,seq,attachments,turn_id,native,detail";
    // A fork's rows come with its source's through the cut, in one order.
    const read = (op: string, bound: number, count: number, floor?: number) => {
      // Rows made of progress heartbeats are left out here, before the limit: after it, a page
      // came back short, and one made only of them had no edge to read (the review of 17
      // November 2026). The live row and a fork's saved version, each by its own columns.
      const where = (table: "items" | "item_versions") =>
        `${lane}AND ord${op}? ${floor === undefined ? "" : `AND ord${forward ? "<=" : ">="}? `}AND NOT ${HEARTBEAT_ROW_SQL(table)} `;
      const order = `ORDER BY ord ${forward ? "ASC" : "DESC"} LIMIT ?`;
      const { sql, args } = this.visible(
        conversationId,
        columns,
        [VISIBLE_TEXT_LIMIT],
        where,
        [...scoped, bound, ...(floor === undefined ? [] : [floor])],
        order,
        [count],
      );
      return this.db.prepare(`SELECT * FROM (${sql}) ${order}`).all(...args, count);
    };
    const rows = read(forward ? ">" : "<", after ?? before, limit + 1);
    let more = rows.length > limit;
    const page = rows.slice(0, limit);
    let cut: string | undefined;
    if (wholeRuns && page.length) {
      // The far edge may sit inside a run: take the rest of it, and of any run
      // it overlaps, so a turn is always read whole. A run past the cap stays
      // cut, and says so.
      const extent = (runId: string) => {
        const { sql, args } = this.visible(conversationId, () => "ord", [], (table) => `${lane}AND run_id=? AND NOT ${HEARTBEAT_ROW_SQL(table)}`, [...scoped, runId]);
        return Number(
          this.db.prepare(`SELECT ${forward ? "MAX" : "MIN"}(ord) AS edge FROM (${sql})`).get(...args)!.edge,
        );
      };
      for (let i = 0; i < 8; i++) {
        const last = page.at(-1)!;
        const edge = extent(String(last.run_id));
        if (forward ? edge <= Number(last.ord) : edge >= Number(last.ord)) break;
        const room =
          (typeof wholeRuns === "number" ? wholeRuns : WHOLE_RUN_LIMIT) -
          page.length;
        const rest = read(forward ? ">" : "<", Number(last.ord), room + 1, edge);
        page.push(...rest.slice(0, room));
        if (rest.length > room) {
          cut = String(page.at(-1)!.run_id);
          break;
        }
      }
      const { sql, args } = this.visible(
        conversationId,
        () => "ord",
        [],
        (table) => `${lane}AND ord${forward ? ">" : "<"}? AND NOT ${HEARTBEAT_ROW_SQL(table)}`,
        [...scoped, Number(page.at(-1)!.ord)],
        "LIMIT 1",
      );
      more = !!this.db.prepare(`SELECT 1 FROM (${sql}) LIMIT 1`).get(...args);
    }
    if (!forward) page.reverse();
    const items = this.overlay(
      conversationId,
      page.map((r) => {
        const item = {
          ...itemColumn<object>(r,"detail"),
          id: String(r.id),
          // An inherited row reads as the fork's own: its actions go to the fork.
          conversationId,
          runId: String(r.run_id),
          kind: r.kind,
          title: String(r.title),
          text: String(r.text),
          status: r.status,
          provider: r.provider,
          order: Number(r.ord),
          seq: Number(r.seq),
          length: Number(r.length),
          attachments: itemColumn(r,"attachments"),
          ...(r.turn_id ? { turnId: String(r.turn_id) } : {}),
          native: itemColumn(r,"native"),
        } as Item;
        const parts =
          r.frozen === null
            ? this.parts.page(item.id)
            : frozenParts([r.id,r.version_key],String(r.frozen));
        // A call through the gate (cadrega_tools) saved before its call could be
        // read reads as the call it made, as a turn records it now: a page it
        // showed is then read below. Read the full input when the page view trimmed
        // it (e.g. an inline show_widget HTML page longer than the per-part budget).
        if (isToolsGateCall(item.activity)) {
          const room = parts.length ? Math.floor(VISIBLE_TEXT_LIMIT / parts.length) : 0;
          const call = parts
            .filter((p) => p.kind === "input")
            .map((p) => {
              if (p.length <= room) return toolsGateCall(p.text);
              const full =
                r.frozen === null
                  ? this.db
                      .prepare("SELECT text FROM item_parts WHERE item_id=? AND id=?")
                      .get(item.id, p.id)?.text
                  : useRow(
                      "item_versions",
                      [r.id, r.version_key],
                      String(r.frozen),
                      () =>
                        storedRow<{ id: string; text: string }[]>(
                          "item_versions",
                          [r.id, r.version_key],
                          String(r.frozen),
                          "parts",
                        ).find((row) => row.id === p.id)?.text,
                      "parts",
                    );
              return typeof full === "string" ? toolsGateCall(full) : undefined;
            })
            .find(Boolean);
          const activity = call && toolsGateActivity(item.activity, call);
          if (activity) item.activity = activity;
        }
        // A page shown before its provider's result could be read (Grok's
        // wrapped MCP results) was saved without its reference: its result is
        // still here, so it is read now and the chat shows the page again.
        if (!item.visual && item.status === "completed" && isVisualTool(item.activity)) {
          const visual = parts
            .filter((p) => p.kind === "output")
            .map((p) => visualOfResult(p.text))
            .find(Boolean);
          if (visual) item.visual = visual;
        }
        return { item: parts.length ? withParts(item, parts) : item, owner: String(r.owner) };
      }),
    );
    const runIds = [...new Set(items.map((item) => item.runId))];
    return {
      items,
      turns: this.turnsOf(conversationId, runIds),
      diffs: runIds.flatMap((id) => {
        const diff = this.workspaceDiff(conversationId, id);
        return diff ? [diff] : [];
      }),
      context: this.contextView(conversationId),
      ...(cut ? { cut } : {}),
      // A forward page continues a loaded window: what precedes it is already known.
      before: forward
        ? (items[0]?.order ?? null)
        : more
          ? (items[0]?.order ?? null)
          : null,
      ...(forward ? { after: more ? (items.at(-1)?.order ?? null) : null } : {}),
    };
  }
  /**
   * Inherited rows as the fork sees them: its own patches laid over them, and
   * an agent still running at the cut unobserved, since its process stayed
   * with the source.
   */
  private overlay(conversationId: string, rows: { item: Item; owner: string }[]): Item[] {
    const inherited = rows.filter((row) => row.owner !== conversationId);
    if (!inherited.length) return rows.map((row) => row.item);
    const patches = new Map(
      this.db
        .prepare(
          `SELECT item_id,title,native,detail FROM item_overrides WHERE conversation_id=? AND item_id IN (${inherited.map(() => "?").join(",")})`,
        )
        .all(conversationId, ...inherited.map((row) => row.item.id))
        .map((r) => [String(r.item_id), r]),
    );
    // The activations whose process still ran at the cut, as a copy patched them.
    const running = new Map<string, string>();
    for (const segment of this.chain(conversationId).slice(1))
      for (const [id, at] of this.activationsAt(segment))
        if (at.open && at.latest) running.set(id, at.kind);
    return rows.map(({ item, owner }) => {
      if (owner === conversationId) return item;
      let seen = item;
      const kind = running.get(item.id);
      if (kind)
        seen = {
          ...seen,
          activity: {
            ...seen.activity,
            kind: kind === "agent" ? "agent" : "command",
            agentStatus: "unobserved",
            resolution: "fork",
          } as Item["activity"],
        };
      const patch = patches.get(item.id);
      if (!patch) return seen;
      // A patch holds detail fields only: laid over the whole item, it
      // changes those and leaves the row's own fields as they are.
      return {
        ...(useRow("item_overrides",[conversationId,item.id],patch.detail,() => mergeDetail(seen as ItemDetail, storedRow<Partial<ItemDetail>>("item_overrides", [conversationId,item.id], patch.detail,"detail")),"detail") as Item),
        title: patch.title == null ? seen.title : String(patch.title),
        native: { ...seen.native, ...storedRow<object>("item_overrides",[conversationId,item.id], patch.native,"native") },
      };
    });
  }
  /**
   * The turns of these runs, wherever in the chain they ran. An inherited
   * turn reads as the fork's, without its source's session binding: as the
   * copied turns of earlier forks did.
   */
  private turnsOf(conversationId: string, runIds: string[]): Turn[] {
    if (!runIds.length) return [];
    const chain = this.chain(conversationId);
    return this.keyed(`SELECT id,data FROM turns WHERE conversation_id IN (${chain.map(() => "?").join(",")}) AND run_id IN (${runIds.map(() => "?").join(",")}) ORDER BY start_seq`,
      )
      .all(...chain.map((segment) => segment.id), ...runIds)
      .map((row) => useRow("turns",row.id,row.data,() => this.seenTurn(conversationId,storedRow("turns",row.id,row.data))));
  }
  private seenTurn(conversationId: string, turn: Turn): Turn {
    return turn.conversationId === conversationId
      ? turn
      : { ...turn, conversationId, sessionBindingId: null, sessionGeneration: null };
  }
  contextView(conversationId: string): ContextView {
    const sessions = this.db
      .prepare(
        `SELECT s.id,s.data AS session,c.data AS snapshot FROM session_bindings s
      LEFT JOIN context_snapshots c ON c.binding_id=s.id WHERE s.conversation_id=?
      AND NOT EXISTS (SELECT 1 FROM session_bindings newer WHERE newer.conversation_id=s.conversation_id
        AND newer.instance_id=s.instance_id AND newer.workspace=s.workspace AND newer.generation>s.generation)
      ORDER BY s.last_seq DESC LIMIT 32`,
      )
      .all(conversationId)
      .map((row) => ({
        session: storedRow<Session>("session_bindings",row.id,row.session),
        snapshot: row.snapshot
          ? storedRow<ContextSnapshot>("context_snapshots",row.id,row.snapshot)
          : null,
      }));
    const active = this.keyed("SELECT id,data FROM turns WHERE conversation_id=? AND status='running' ORDER BY start_seq DESC LIMIT 1",
      )
      .get(conversationId);
    const seq = Number(
      this.db
        .prepare(
          "SELECT coalesce(max(seq),0) AS seq FROM events WHERE conversation_id=?",
        )
        .get(conversationId)!.seq,
    );
    return {
      sessions,
      activeTurn: active ? storedRow<Turn>("turns",active.id,active.data) : null,
      seq,
    };
  }
  history(
    conversationId: string,
    action: string,
    query = "",
    itemId = "",
    offset = 0,
    limit = 10,
    after?: number,
    access?: HistoryAccess,
    partId = "",
    options: HistoryOptions = {},
  ): unknown {
    const target = options.chat ?? conversationId;
    const read = this.queryHistory(
      target,
      action,
      query,
      itemId,
      offset,
      limit,
      after,
      partId,
      options,
    );
    const result = options.scrub ? maskFields(read) : read;
    if (access) {
      const turn = this.requiredTurn(access.turnId, conversationId);
      if (
        turn.status !== "running" ||
        turn.runId !== access.runId ||
        turn.sessionBindingId !== access.sessionBindingId
      )
        throw startError("History access does not belong to the active session");
      if (action === "stats" && target === conversationId && access.sessionBindingId) {
        const binding = this.db.prepare("SELECT data FROM session_bindings WHERE id=? AND conversation_id=?")
          .get(access.sessionBindingId, target);
        if (binding) {
          const { lastTurnEndSeq: afterSeq } = storedRow<Session>("session_bindings", access.sessionBindingId, binding.data);
          const { sql, args } = this.turnIndex(target);
          const counts = this.db.prepare(`SELECT count(*) AS turns,count(*) FILTER (WHERE end_seq>?) AS missed
            FROM (${sql}) WHERE status<>'running' AND end_seq IS NOT NULL`).get(afterSeq, ...args)!;
          Object.assign(result as object, { turns: counts.turns, missed: { afterSeq, turns: counts.missed } });
        }
      }
      // A table of chats or turns reads no record: only records get a receipt.
      const rows = action === "chats" || action === "turns" ? [] : Array.isArray(result) ? result : itemId ? [result] : [];
      const reads: HistoryRead[] = rows.map((row: any) => {
        const chat = row.chat ?? target;
        return {
          ...(chat !== conversationId ? { chatId: chat } : {}),
          itemId: row.id,
          itemSeq: row.seq,
          ...(row.partId
            ? { partId: row.partId, partRevision: row.revision }
            : {}),
          kind: itemId && !options.around ? "content" : "excerpt",
          offset: itemId && !options.around ? offset : null,
          count: Array.from(String(row.text ?? row.excerpt)).length,
          length: Number(row.length),
        };
      });
      this.append([
        {
          type: "history.read",
          conversationId,
          access,
          action,
          reads,
          evidence: "query-result",
          context: {
            ...access,
            sessionGeneration: turn.sessionGeneration ?? undefined,
          },
        },
      ]);
    }
    return result;
  }
  /** The chats a conversation's messages attach, as far as it shows those messages. */
  attachedChats(conversationId: string): string[] {
    const { sql, args } = this.visible(
      conversationId,
      () => "id,detail",
      [],
      "AND kind='user' AND instr(detail,'\"chats\":')>0",
    );
    const chats = new Set<string>();
    for (const row of this.db.prepare(sql).all(...args))
      for (const chat of itemColumn<ItemDetail>(row,"detail").chats ?? [])
        if (!chat.computer) chats.add(chat.id); // Delivery 4: a chat of another Computer is read there, never widens this reach.
    return [...chats];
  }
  private queryHistory(
    conversationId: string,
    action: string,
    query: string,
    itemId: string,
    offset: number,
    limit: number,
    afterSeq: number | undefined,
    partId: string,
    options: HistoryOptions,
  ): unknown {
    // A fork reads its source's records through the cut, as they stood there.
    const after = afterSeq ?? 0;
    const text = visibleText;
    const rowColumns = (t: "items" | "item_versions") =>
      `id,kind,title,substr(${text(t)},1,${EXCERPT + MASK_MARGIN}) AS excerpt,length(${text(t)}) AS length,ord,attachments,seq,turn_id AS turnId,${sqlField(t,"createdAt")} AS at`;
    // Masked whole, then paged: a key across two pages is never half shown.
    const maskedPage = (full: string) => {
      const chars = Array.from(scrubSecrets(full));
      return { text: chars.slice(offset, offset + 16384).join(""), length: chars.length };
    };
    const filter = this.historyFilter(conversationId, options);
    if (action === "chats")
      return this.chatTable(conversationId, query, offset, limit, options.across);
    if (action === "turns") return this.turnTable(conversationId, offset, limit, options.oldest, options.scrub, afterSeq);
    if (partId) {
      if (!itemId) throw startError("Part reads require an item ID");
      const found = this.visibleRow(conversationId, itemId);
      if (!found) throw startError("History part not found");
      if (found.frozen === null) {
        const row = this.db
          .prepare(
            `SELECT id AS partId,item_id AS id,kind,format,label,${options.scrub ? "text" : "substr(text,?,16384) AS text"},length(text) AS length,revision FROM item_parts WHERE item_id=? AND id=?`,
          )
          .get(...(options.scrub ? [] : [offset + 1]), itemId, partId);
        if (!row) throw startError("History part not found");
        const shown = options.scrub ? { ...row, ...maskedPage(String(row.text)) } : row;
        return {
          ...shown,
          seq: Number(found.seq),
          offset,
          nextOffset: offset + 16384 < Number(shown.length) ? offset + 16384 : null,
        };
      }
      const part = (storedRow<{id:string;kind:string;format:string;label:string|null;text:string;revision:number}[]>("item_versions",[itemId,found.version_key],found.frozen,"parts"))
        .find((p) => p.id === partId);
      if (!part) throw startError("History part not found");
      const chars = Array.from(options.scrub ? scrubSecrets(part.text) : part.text);
      return {
        partId: part.id,
        id: itemId,
        kind: part.kind,
        format: part.format,
        label: part.label,
        text: chars.slice(offset, offset + 16384).join(""),
        length: chars.length,
        revision: part.revision,
        seq: Number(found.seq),
        offset,
        nextOffset: offset + 16384 < chars.length ? offset + 16384 : null,
      };
    }
    if (action === "stats") {
      if (this.chain(conversationId).length < 2)
        return (
          this.db
            .prepare(
              "SELECT items,characters,watermark FROM conversation_stats WHERE conversation_id=?",
            )
            .get(conversationId) ?? { items: 0, characters: 0, watermark: 0 }
        );
      const { sql, args } = this.visible(conversationId, () => "length(text) AS length,seq");
      const row = this.db
        .prepare(`SELECT count(*) AS items,coalesce(sum(length),0) AS characters,coalesce(max(seq),0) AS watermark FROM (${sql})`)
        .get(...args)!;
      return { items: Number(row.items), characters: Number(row.characters), watermark: Number(row.watermark) };
    }
    if (itemId && options.around) {
      const found = this.visibleRow(conversationId, itemId);
      if (!found) throw startError("History item not found");
      const side = (op: string, order: string, count: number) => {
        const { sql, args } = this.visible(
          conversationId,
          rowColumns,
          [],
          `${filter.sql} AND ord${op}?`,
          [...filter.args, Number(found.ord)],
          `ORDER BY ord ${order} LIMIT ?`,
          [count],
        );
        return this.db.prepare(`SELECT * FROM (${sql}) ORDER BY ord ${order} LIMIT ?`).all(...args, count);
      };
      return [...side("<", "DESC", options.around).reverse(), ...side(">=", "ASC", options.around + 1)].map((row) => historyRow(row, options.scrub));
    }
    if (itemId) {
      const { sql, args } = this.visible(
        conversationId,
        (t) => `id,kind,title,${options.scrub ? `${text(t)} AS text` : `substr(${text(t)},?,16384) AS text`},length(${text(t)}) AS length,attachments,seq`,
        options.scrub ? [] : [offset + 1],
        "AND id=?",
        [itemId],
      );
      const found = this.db.prepare(`SELECT * FROM (${sql}) LIMIT 1`).get(...args);
      if (!found) throw startError("History item not found in this chat. A record found in another chat is read with --chat and the \"chat\" of its row.");
      const row = options.scrub ? { ...found, ...maskedPage(String(found.text)) } : found;
      const { owner: _owner, frozen, version_key: _version, ...shown } = row;
      return {
        ...shown,
        parts:
          frozen === null
            ? this.db
                .prepare(
                  "SELECT id,kind,format,label,length(text) AS length,revision FROM item_parts WHERE item_id=? ORDER BY ord",
                )
                .all(itemId)
            : (storedRow<{id:string;kind:string;format:string;label:string|null;text:string;revision:number}[]>("item_versions",[itemId,row.version_key],frozen,"parts"))
                .map(({ text: body, ...part }) => ({ ...part, length: Array.from(body).length })),
        attachments: itemColumn(row,"attachments"),
        offset,
        nextOffset:
          offset + 16_384 < Number(row.length) ? offset + 16_384 : null,
      };
    }
    // Only settled records enter FTS, once. Stream deltas never rebuild the search index.
    if (action === "search" || query.trim()) {
      const terms = searchTerms(query, options.match);
      if (options.ranked && terms.fts)
        return this.withChatTitles(this.rankedRows(conversationId, terms, options.ranked, offset, limit, after, filter, options));
      const count = limit + offset;
      const literal = !terms.fts ? this.literalSearch(conversationId, options.across, terms, after, count, filter) : undefined;
      const rows = literal?.rows ?? (options.across === "all"
        ? this.searchEverywhere(terms, after, count, filter)
        : options.across
          ? this.searchChats(options.across, terms, after, count, filter)
          : this.searchChat(conversationId, terms, after, count, filter));
      const page = rows.slice(offset, offset + limit);
      const coverage = literal?.partial ? { scanned: LITERAL_SCAN_LIMIT, partial: true } : undefined;
      // With no hit to carry the warning, [] would incorrectly promise an exhaustive search.
      if (coverage && !page.length) return { rows: [], by: "literal", ...coverage };
      return this.withChatTitles(page.map((row) => {
        if (!options.scrub && !terms.literals.length) return historyRow(row);
        const whole = this.fullText(row);
        const excerpt = excerptAround(options.scrub ? scrubSecrets(whole) : whole, terms);
        return historyRow({ ...row, excerpt, ...(literal ? { by: "literal", ...coverage } : {}) }, options.scrub);
      }));
    }
    const order = options.oldest ? "ASC" : "DESC";
    const { sql, args } = this.visible(
      conversationId,
      rowColumns,
      [],
      `${filter.sql} AND seq>?`,
      [...filter.args, after],
      `ORDER BY ord ${order} LIMIT ?`,
      [limit + offset],
    );
    return this.db
      .prepare(`SELECT * FROM (${sql}) ORDER BY ord ${order} LIMIT ? OFFSET ?`)
      .all(...args, limit, offset)
      .map((row) => historyRow(row, options.scrub));
  }
  /**
   * The rows the search process proposed, read here so that what a reader may
   * see, and as it stood at a fork's cut, has one place that decides it.
   */
  private rankedRows(
    target: string,
    terms: SearchTerms,
    hits: HistorySearchHit[],
    offset: number,
    limit: number,
    after: number,
    filter: { sql: string; args: SQLInputValue[] },
    options: HistoryOptions,
  ) {
    const columns = (t: "items" | "item_versions") =>
      `id,kind,title,substr(${t === "items" ? historyText : "text"},1,${EXCERPT + MASK_MARGIN}) AS excerpt,length(${t === "items" ? historyText : "text"}) AS length,ord,attachments,seq,turn_id AS turnId,${sqlField(t,"createdAt")} AS at`;
    const rows: Record<string, unknown>[] = [];
    for (const hit of hits) {
      if (rows.length >= offset + limit) break;
      const { sql, args } = this.visible(hit.chat, columns, [], `${filter.sql} AND id=? AND seq>?`, [...filter.args, hit.id, after]);
      const row = this.db.prepare(`SELECT * FROM (${sql}) LIMIT 1`).get(...args);
      if (!row) continue;
      const whole = this.fullText(row);
      // An automatic fallback must not undo the literal checks of the original search.
      if (options.partial && !terms.literals.every((literal) => whole.includes(literal))) continue;
      rows.push({
        ...row,
        excerpt: excerptAround(options.scrub ? scrubSecrets(whole) : whole, terms),
        ...(hit.chat !== target ? { chat: hit.chat } : {}),
        by: hit.by,
        ...(options.partial ? { partial: true } : {}),
      });
    }
    return rows.slice(offset, offset + limit).map((row) => historyRow(row, options.scrub));
  }
  /** Where a ranked search may look for this reader: a chat's chain, these chats, or every chat. */
  historyScope(target: string, across?: "all" | string[]): HistorySearchScope {
    const exclude = this.db
      .prepare(`SELECT id FROM conversations WHERE ${sqlField("conversations","botDeletedAt")} IS NOT NULL`)
      .all()
      .map((row) => String(row.id));
    return across === "all"
      ? { exclude }
      : { chains: (across ?? [target]).map((chat) => this.chain(chat)), exclude };
  }
  /** A search hit's whole text: its version's, when a base's row changed after the cut. */
  private fullText(row: Record<string, unknown>) {
    const found = row.frozen
      ? this.db.prepare("SELECT text FROM item_versions WHERE id=? AND seq=?").get(String(row.id), Number(row.seq))
      : this.db.prepare("SELECT text FROM items WHERE ord=?").get(Number(row.ord));
    return String(found?.text ?? "");
  }
  /** One row the conversation shows, own or inherited: its place, and a version's parts. */
  private visibleRow(conversationId: string, itemId: string) {
    const { sql, args } = this.visible(conversationId, () => "id,seq,ord", [], "AND id=?", [itemId]);
    return this.db.prepare(`SELECT * FROM (${sql}) LIMIT 1`).get(...args);
  }
  /** The filters every listing shares, as a clause for items or item_versions. */
  private historyFilter(conversationId: string, options: HistoryOptions) {
    const sql: string[] = [],
      args: SQLInputValue[] = [];
    let range: number[] = [];
    const kinds = options.dialog ? ["user", "assistant"] : options.kinds;
    if (kinds?.length) {
      sql.push(`AND kind IN (${kinds.map(() => "?").join(",")})`);
      args.push(...kinds);
    }
    if (options.dialog) sql.push("AND scope_id='root'");
    if (options.turn) {
      const { turn } = this.chainTurn(options.turn, conversationId);
      range = [turn.startSeq, turn.endSeq ?? Number.MAX_SAFE_INTEGER];
      sql.push("AND turn_id=? AND ord>=? AND ord<=?");
      args.push(turn.id, ...range);
    }
    return { sql: sql.join(" "), args, range };
  }
  /** Without FTS tokens, only cross-chat searches have a scan budget. */
  private literalSearch(
    target: string,
    across: HistoryOptions["across"],
    terms: SearchTerms,
    after: number,
    count: number,
    filter: ReturnType<Database["historyFilter"]>,
  ) {
    const match = `${filter.sql} AND status<>'running' AND seq>? ${literalChecks(terms)}`;
    const params = [...filter.args, after, ...terms.literals];
    const columns = (t: "items" | "item_versions") =>
      `id,kind,title,length(text) AS length,substr(text,1,240) AS excerpt,ord,attachments,seq,turn_id AS turnId,${sqlField(t, "createdAt")} AS at`;
    if (!across) {
      const { sql, args } = this.visible(target, columns, [], match, params, "ORDER BY ord DESC LIMIT ?", [count]);
      return { rows: this.db.prepare(`SELECT * FROM (${sql}) ORDER BY ord DESC LIMIT ?`).all(...args, count), partial: false };
    }

    // Test filters in the projection. A WHERE kind='notice' before LIMIT can
    // walk the entire archive looking for the 20,001st notice. Return only a
    // position on a miss, and hydrate matching rows by their physical key.
    const candidate = `ord,CASE WHEN 1 ${match} THEN rowid END AS hit`;
    const range = filter.range.length ? "AND ord BETWEEN ? AND ?" : "";
    const order = "ORDER BY ord DESC LIMIT ?";
    const deleted = this.statement(`SELECT 1 FROM conversations WHERE id=? AND ${sqlField("conversations", "botDeletedAt")} IS NOT NULL`);
    const live = this.statement(`SELECT conversation_id AS chat,${columns("items")} FROM items WHERE rowid=?`);
    const frozen = this.statement(`SELECT conversation_id AS chat,${columns("item_versions")},1 AS frozen,seq_to AS version_key FROM item_versions WHERE rowid=?`);
    const scan = (chat?: string) => {
      if (chat === undefined)
        return this.db.prepare(`SELECT ${candidate} FROM items INDEXED BY items_ord WHERE 1 ${range} ${order}`)
          .iterate(...params, ...filter.range, LITERAL_SCAN_LIMIT + 1);
      const { sql, args } = this.visible(chat, () => candidate, params, range, filter.range);
      return this.db.prepare(`SELECT ord,hit,version_key FROM (${sql}) ${order}`).iterate(...args, LITERAL_SCAN_LIMIT + 1);
    };
    // Merge the heads of the permitted chats (including frozen versions). Do
    // not allocate or scan a full window per chat. One extra row proves a cut.
    const chats = across === "all" ? [undefined] : [...new Set(across)].filter(chat => !deleted.get(chat));
    const streams: { chat?: string; cursor: ReturnType<typeof scan>; head?: Record<string, SQLOutputValue> }[] = [];
    const rows: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    try {
      for (const chat of chats) {
        const cursor = scan(chat);
        streams.push({ chat, cursor, head: cursor.next().value });
      }
      for (let scanned = 0; rows.length < count; scanned++) {
        let next: typeof streams[number] | undefined;
        for (const stream of streams) {
          if (stream.head && (!next?.head || Number(stream.head.ord) > Number(next.head.ord))) next = stream;
        }
        if (!next?.head) break;
        if (scanned === LITERAL_SCAN_LIMIT) return { rows, partial: true };
        const { hit, version_key } = next.head;
        if (hit != null) {
          const row = (version_key == null ? live : frozen).get(hit)!;
          const key = `${row.kind}\0${row.length}\0${row.excerpt}`;
          if (!seen.has(key) && !deleted.get(row.chat!)) {
            seen.add(key);
            rows.push(next.chat === undefined ? row : { ...row, chat: next.chat });
            if (rows.length === count) break;
          }
        }
        next.head = next.cursor.next().value;
      }
      return { rows, partial: false };
    } finally {
      for (const { cursor } of streams) cursor.return?.();
    }
  }
  /**
   * The newest hits of one chat, own or inherited. Ordered by the index's own
   * rowid, so a snippet is made only for the rows returned. A row changed since
   * a base's cut is matched by its version, whose text the index does not hold.
   */
  private searchChat(
    chat: string,
    terms: SearchTerms,
    after: number,
    count: number,
    filter: { sql: string; args: SQLInputValue[] },
  ) {
    const [own, ...bases] = this.chain(chat);
    const hits = this.db
      .prepare(
        `SELECT i.id,i.kind,i.title,substr(snippet(item_search,0,'','','…',40),1,2048) AS excerpt,length(i.text) AS length,i.ord,i.attachments,i.seq,i.turn_id AS turnId,${sqlField("items","createdAt","i")} AS at
         FROM item_search CROSS JOIN items i ON i.ord=item_search.rowid
         WHERE item_search MATCH ? AND i.seq>? ${filter.sql}${literalChecks(terms, "i.text")} AND (i.conversation_id=? ${bases
           .map(() => "OR (i.conversation_id=? AND i.ord<=? AND (i.seq<=? OR NOT EXISTS (SELECT 1 FROM item_versions v WHERE v.id=i.id AND v.seq<=? AND v.seq_to>?)))")
           .join(" ")})
         ORDER BY item_search.rowid DESC LIMIT ?`,
      )
      .all(
        terms.fts,
        after,
        ...filter.args,
        ...terms.literals,
        own!.id,
        ...bases.flatMap((b) => [b.id, b.bound, b.bound, b.bound, b.bound]),
        count,
      );
    if (!bases.length) return hits;
    const match = terms.plain.map(() => "instr(lower(text),lower(?))>0").join(terms.any ? " OR " : " AND ");
    const versions = bases.flatMap((b) =>
      this.db
        .prepare(
          `SELECT id,kind,title,substr(text,max(1,instr(lower(text),lower(?))-80),${EXCERPT}) AS excerpt,length(text) AS length,ord,attachments,seq,turn_id AS turnId,${sqlField("item_versions","createdAt")} AS at,seq_to AS version_key,1 AS frozen
           FROM item_versions WHERE conversation_id=? AND ord<=? AND seq<=? AND seq_to>? AND status<>'running' AND (${match}) AND seq>? ${filter.sql}${literalChecks(terms)} ORDER BY ord DESC LIMIT ?`,
        )
        .all(terms.plain[0]!, b.id, b.bound, b.bound, b.bound, ...terms.plain, after, ...filter.args, ...terms.literals, count),
    );
    return [...hits, ...versions]
      .sort((a, b) => Number(b.ord) - Number(a.ord))
      .slice(0, count);
  }
  /** The newest hits of these chats: the same text shown by several of them counts once. */
  private searchChats(
    chats: string[],
    terms: SearchTerms,
    after: number,
    count: number,
    filter: { sql: string; args: SQLInputValue[] },
  ) {
    const seen = new Set<string>();
    return chats
      .flatMap((chat) =>
        this.searchChat(chat, terms, after, count, filter).map((row): Record<string, unknown> => ({ ...row, chat })),
      )
      .sort((a, b) => Number(b.ord) - Number(a.ord))
      .filter((row) => {
        // A fork reads its source's very row; an old fork holds a copy of it.
        const keys = [`${row.id}`, `${row.kind}\0${row.length}\0${row.excerpt}`];
        if (keys.some((key) => seen.has(key))) return false;
        keys.forEach((key) => seen.add(key));
        return true;
      })
      .slice(0, count);
  }
  /**
   * The newest hits of all chats but deleted Bots'. Old forks hold copies of
   * their source's records under other ids: one is shown, the newest. Bounded,
   * so a word found everywhere stops early; snippets are made last, for the
   * rows returned only.
   */
  private searchEverywhere(
    terms: SearchTerms,
    after: number,
    count: number,
    filter: { sql: string; args: SQLInputValue[] },
  ) {
    const deleted = new Set(
      this.db
        .prepare(`SELECT id FROM conversations WHERE ${sqlField("conversations","botDeletedAt")} IS NOT NULL`)
        .all()
        .map((row) => String(row.id)),
    );
    const seen = new Set<string>();
    const rows: Record<string, SQLOutputValue>[] = [];
    let scanned = 0;
    for (const row of this.db
      .prepare(
        `SELECT i.id,i.conversation_id AS chat,i.kind,i.title,length(i.text) AS length,substr(i.text,1,240) AS head,i.ord,i.attachments,i.seq,i.turn_id AS turnId,${sqlField("items","createdAt","i")} AS at
         FROM item_search CROSS JOIN items i ON i.ord=item_search.rowid
         WHERE item_search MATCH ? AND i.seq>? ${filter.sql}${literalChecks(terms, "i.text")} ORDER BY item_search.rowid DESC`,
      )
      .iterate(terms.fts, after, ...filter.args, ...terms.literals)) {
      if (++scanned > SEARCH_SCAN_LIMIT) break;
      if (deleted.has(String(row.chat))) continue;
      const key = `${row.kind}\0${row.length}\0${row.head}`;
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push(row);
      if (rows.length >= count) break;
    }
    if (!rows.length || terms.literals.length) return rows.map(({ head: _head, ...row }) => row);
    const excerpts = new Map(
      this.db
        .prepare(
          `SELECT rowid AS ord,substr(snippet(item_search,0,'','','…',40),1,2048) AS excerpt FROM item_search WHERE item_search MATCH ? AND rowid IN (${rows.map(() => "?").join(",")})`,
        )
        .all(terms.fts, ...rows.map((row) => row.ord as number))
        .map((row) => [Number(row.ord), row.excerpt]),
    );
    return rows.map(({ head: _head, ...row }) => ({ ...row, excerpt: excerpts.get(Number(row.ord)) ?? "" }));
  }
  /** Hits say which chat they are from: its id and title. */
  private withChatTitles(rows: Record<string, unknown>[]) {
    const ids = [...new Set(rows.flatMap((row) => (row.chat ? [String(row.chat)] : [])))];
    if (!ids.length) return rows;
    const titles = new Map(
      this.db
        .prepare(`SELECT id,${sqlField("conversations","title")} AS title FROM conversations WHERE id IN (${ids.map(() => "?").join(",")})`)
        .all(...ids)
        .map((row) => [String(row.id), chatTitle(String(row.title ?? ""))]),
    );
    return rows.map((row) => (row.chat ? { ...row, chatTitle: titles.get(String(row.chat)) ?? "" } : row));
  }
  /** Chats by last activity: what a reader needs to choose one, not their content. */
  private chatTable(
    reader: string,
    query: string,
    offset: number,
    limit: number,
    across: HistoryOptions["across"],
  ) {
    const rows =
      across && across !== "all"
        ? this.db
            .prepare(`SELECT id,data FROM conversations WHERE id IN (${across.map(() => "?").join(",")}) ORDER BY updated_at DESC`)
            .all(...across)
        : this.keyed("SELECT id,data FROM conversations ORDER BY updated_at DESC").all();
    const sources = new Map(
      this.db
        .prepare(`SELECT conversation_id AS id,${sqlField("fork_operations","sourceConversationId")} AS source FROM fork_operations`)
        .all()
        .map((row) => [String(row.id), String(row.source ?? "")]),
    );
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return rows
      .map((row) => storedRow<Conversation>("conversations",row.id,row.data))
      .filter((c) => !c.botDeletedAt)
      .filter((c) => {
        const said = `${c.title} ${c.cwd} ${c.bot?.name ?? ""}`.toLowerCase();
        return words.every((word) => said.includes(word));
      })
      .slice(offset, offset + limit)
      .map((c) => {
        const source = c.base?.conversationId ?? sources.get(c.id);
        return {
          id: c.id,
          title: chatTitle(c.title),
          cwd: c.cwd,
          provider: c.provider,
          state: c.state,
          updatedAt: c.updatedAt,
          ...(c.createdAt ? { createdAt: c.createdAt } : {}),
          ...(source ? { forkOf: source } : {}),
          ...(c.bot ? { bot: c.bot.name } : {}),
          ...(c.id === reader ? { self: true } : {}),
        };
      });
  }
  /**
   * A chat's table of contents: each turn by what the person asked and how the
   * main agent answered. The way into a long chat, before reading any record.
   */
  private turnTable(conversationId: string, offset: number, limit: number, oldest = false, scrub = false, afterSeq?: number) {
    const { sql, args } = this.turnIndex(conversationId);
    const head = (item: BridgeItemDigest) => firstChars(scrub ? scrubSecrets(item.head) : item.head, TURN_HEAD);
    const rows = this.db.prepare(`SELECT idx.ordinal,t.id,t.data FROM (${sql}) idx JOIN turns t ON t.id=idx.id
      ${afterSeq === undefined ? "" : "WHERE idx.end_seq>?"} ORDER BY idx.ordinal ${oldest ? "ASC" : "DESC"} LIMIT ? OFFSET ?`);
    return rows.all(...args, ...(afterSeq === undefined ? [] : [afterSeq]), limit, offset).map((row) => {
      const turn = storedRow<Turn>("turns", row.id, row.data);
      const { ask, answer, files } = this.turnDetails(conversationId, turn, false);
      return {
        ordinal: Number(row.ordinal),
        id: turn.id,
        status: turn.status,
        provider: turn.selection.provider,
        model: turn.effectiveModel ?? turn.selection.model,
        startedAt: turn.startedAt,
        endedAt: turn.endedAt,
        startSeq: turn.startSeq,
        endSeq: turn.endSeq,
        ...(ask ? { askId: ask.itemId, ask: head(ask) } : {}),
        ...(ask?.by ? { askedBy: ask.by } : {}),
        ...(answer ? { answerId: answer.itemId, answer: head(answer) } : {}),
        ...(files ? { files } : {}),
      };
    });
  }

  /** The journal stores a card's sender in detail, its title and its full text separately.
   * Framed text is a fallback for older records without a card. */
  private bridgeAuthor(row: Record<string, SQLOutputValue>): Pick<BridgeItemDigest, "by" | "sender"> {
    const title = String(row.title);
    if (row.direction || row.peer || row.messageKind) {
      const peer = String(row.peer ?? "");
      if (peer.startsWith("job:")) return { by: "Job", sender: title };
      // Some Orchestra notices and older messages have no kind. The sender
      // can be the parent chat too. Read only whether it is a Bot or group.
      const orchestra = row.messageKind || (peer && this.statement(
        `SELECT 1 FROM conversations WHERE id=? AND ${sqlField("conversations", "bot")} IS NULL
          AND ${sqlField("conversations", "group")} IS NULL`,
      ).get(peer));
      return { by: orchestra ? "Orchestra" : "Bot", sender: title };
    }
    if (title.startsWith(JOB_ASKER_TITLE_PREFIX)) return { by: title };
    if (row.notice || /^(Cadrega|System|Notification|Notifica|Routine)$/i.test(title)) return { by: "Cadrega" };
    if (row.delivery || title === "Steer") return {};
    const prefix = String(row.prefix).trimStart();
    if (prefix.startsWith("[Orchestra:")) return { by: "Orchestra" };
    if (prefix.startsWith("[Messaggio dal Bot ")) return { by: "Bot" };
    if (prefix.startsWith("[Lavoro affidato a ")) return { by: "Job" };
    if (prefix.startsWith("[Cadrega ")) return { by: "Cadrega" };
    return {};
  }

  /** Shared root selection for turns and the bridge. Only the bridge needs all inputs and tails. */
  private turnDetails(conversationId: string, turn: Turn, bridge: boolean) {
    const where = (table: "items" | "item_versions") =>
      `AND scope_id='root' AND kind=? AND ord BETWEEN ? AND ?
       ${bridge ? `AND run_id=? AND ${sqlField(table, "parentItemId")} IS NULL` : ""}`;
    const bounds = [turn.startSeq, turn.endSeq ?? Number.MAX_SAFE_INTEGER, ...(bridge ? [turn.runId] : [])];
    // Select IDs before reading whole windows. A burst of reports must not displace
    // the initial request or the latest correction, even in the middle of the burst.
    const authors = new Map<string, Pick<BridgeItemDigest, "by" | "sender">>();
    const omittedInputIds: string[] = [];
    if (bridge) {
      const { sql, args } = this.visible(conversationId, t => `id,ord,title,substr(text,1,48) AS prefix,
        ${sqlField(t, "botMessage.direction")} AS direction,${sqlField(t, "botMessage.peers[0]")} AS peer,
        ${sqlField(t, "botMessage.kind")} AS messageKind,
        (${sqlField(t, "routine")} IS NOT NULL OR ${sqlField(t, "activity.kind")}='notice') AS notice,
        ${sqlField(t, "userInput.delivery")} AS delivery`, [], where, ["user", ...bounds]);
      const records = this.db.prepare(`SELECT id,title,prefix,direction,peer,messageKind,notice,delivery FROM (${sql}) ORDER BY ord`);
      for (const row of records.iterate(...args)) authors.set(String(row.id), this.bridgeAuthor(row));
      if (authors.size > BRIDGE_INPUT_LIMIT) {
        const ids = [...authors.keys()];
        const people = ids.filter(id => !authors.get(id)!.by);
        const keep = new Set([ids[0]!, ...people.slice(0, 1)]);
        for (const list of [people, ids]) {
          for (let i = list.length - 1; i >= 0 && keep.size < BRIDGE_INPUT_LIMIT; i--) keep.add(list[i]!);
        }
        for (const id of ids) if (!keep.has(id)) {
          omittedInputIds.push(id);
          authors.delete(id);
        }
      }
    }
    const items = (kind: "user" | "assistant"): BridgeItemDigest[] => {
      const ask = kind === "user";
      if (ask && bridge && !authors.size) return [];
      const head = (ask ? 1000 : 3000) + BRIDGE_MARGIN;
      const tail = (ask ? 300 : 1000) + BRIDGE_MARGIN;
      const selected = ask && omittedInputIds.length ? [...authors.keys()] : [];
      const { sql, args } = this.visible(
        conversationId,
        (table) => {
          const text = visibleText(table);
          // Small records fit in head for whole-record masking. Never return frozen parts.
          const slices = bridge
            ? `length(${text}) AS length,substr(${text},1,CASE WHEN octet_length(${text})<=${BRIDGE_WHOLE_BYTES} THEN ${BRIDGE_WHOLE_BYTES} ELSE ${head} END) AS head,substr(${text},-${tail}) AS tail`
            : `0 AS length,substr(${text},1,${TURN_HEAD + MASK_MARGIN}) AS head,'' AS tail`;
          return `id,ord,title,${slices}`;
        },
        [],
        table => `${where(table)} ${selected.length ? `AND id IN (${selected.map(() => "?").join(",")})` : ""}
          ${ask ? "" : `AND ${visibleText(table)} GLOB ?`}`,
        [kind, ...bounds, ...selected, ...(ask ? [] : [NONBLANK])],
      );
      const order = ask ? "ASC" : "DESC";
      const limit = ask && bridge ? BRIDGE_INPUT_LIMIT : 1;
      return this.db.prepare(`SELECT id,title,length,head,tail FROM (${sql}) ORDER BY ord ${order} LIMIT ?`).all(...args, limit).map(row => {
        const itemId = String(row.id), title = String(row.title);
        return {
          itemId,
          ...(bridge ? authors.get(itemId) : ask && title.startsWith(JOB_ASKER_TITLE_PREFIX) ? { by: title } : {}),
          length: Number(row.length), head: String(row.head), tail: String(row.tail),
        };
      });
    };
    const diff = this.workspaceDiff(conversationId, turn.runId);
    const inputs = items("user"), ask = inputs[0], answer = items("assistant")[0];
    return {
      ...(ask ? { ask } : {}),
      ...(bridge ? { inputs, totalInputs: inputs.length + omittedInputIds.length, omittedInputIds } : {}),
      ...(answer ? { answer } : {}),
      ...(diff?.files ? { files: { changed: diff.files, additions: diff.additions, deletions: diff.deletions } } : {}),
    };
  }

  /** A read-only snapshot of missed, settled turns. This is core context, not a history.read. */
  bridgeDigest(conversationId: string, afterSeq: number, opts: { excludeTurnId?: string; newest?: number } = {}): BridgeDigest {
    this.db.exec("SAVEPOINT bridge_digest");
    try {
      const newest = Math.max(0, Math.trunc(opts.newest ?? 8));
      const { sql, args } = this.turnIndex(conversationId);
      const rows = this.db.prepare(`SELECT idx.ordinal,t.id,t.data FROM (${sql}) idx JOIN turns t ON t.id=idx.id
        WHERE idx.status<>'running' AND idx.end_seq>? AND idx.id IS NOT ? ORDER BY idx.ordinal DESC`);
      const digest: BridgeDigest = {
        total: 0, fromOrdinal: 0, toOrdinal: 0, firstStartedAt: null, lastEndedAt: null, providers: [], turns: [],
      };
      for (const row of rows.iterate(...args, afterSeq, opts.excludeTurnId ?? null)) {
        const turn = storedRow<Turn>("turns", row.id, row.data);
        const ordinal = Number(row.ordinal);
        if (!digest.total) {
          digest.toOrdinal = ordinal;
          digest.lastEndedAt = turn.endedAt;
        }
        digest.total++;
        digest.fromOrdinal = ordinal;
        digest.firstStartedAt = turn.startedAt;
        const provider = turn.selection.provider;
        const model = (turn.effectiveModel ?? turn.selection.model) || undefined;
        const group = digest.providers.find((g) => g.provider === provider && g.model === model);
        if (group) group.count++;
        else digest.providers.push({ provider, ...(model ? { model } : {}), count: 1 });
        if (digest.turns.length < newest) digest.turns.push({
          ordinal, id: turn.id, status: turn.status, provider, ...(model ? { model } : {}),
          startedAt: turn.startedAt, endedAt: turn.endedAt, endSeq: turn.endSeq!,
          ...(turn.failure ? { failure: turn.failure.message } : {}),
          ...this.turnDetails(conversationId, turn, true),
        });
      }
      return digest;
    } finally {
      this.db.exec("RELEASE bridge_digest");
    }
  }

  /** Resolve one run irrespective of page boundaries, preserving show's exact unmasked offsets. */
  answerByRun(conversationId: string, runId: string): RunAnswer | null {
    const { sql, args } = this.visible(
      conversationId,
      (table) => `id,seq,kind,ord,${visibleText(table)} AS text,
        CASE WHEN kind='notice' THEN 2 WHEN ${sqlField(table, "responsePhase")}='final' THEN 0 ELSE 1 END AS priority`,
      [],
      (table) => `AND run_id=? AND scope_id='root' AND ${sqlField(table, "parentItemId")} IS NULL
        AND (kind='assistant' OR (kind='notice' AND status='failed' AND EXISTS (
          SELECT 1 FROM turns t WHERE t.conversation_id=${table}.conversation_id AND t.run_id=${table}.run_id AND t.status='failed')))
        AND ${visibleText(table)} GLOB ?`,
      [runId, NONBLANK],
    );
    const row = this.db.prepare(`SELECT id,seq,kind,text,length(text) AS rawLength FROM (${sql}) ORDER BY priority,ord DESC LIMIT 1`).get(...args);
    if (!row) return null;
    const text = String(row.text);
    return {
      itemId: String(row.id), revision: Number(row.seq), kind: row.kind as RunAnswer["kind"],
      text, rawLength: Number(row.rawLength),
      // Every whitespace character removed by trimStart is one UTF-16 unit.
      leadingTrimCodePoints: text.length - text.trimStart().length,
    };
  }

  recover(): void {
    this.seedLegacy();
    // The installed statements, in the installed order; a failure names its row afterwards.
    const events: { source: Parameters<typeof storedRow>[0]; key: unknown; raw: unknown; event: Event; column: string }[] = [];
    const emit = (source: Parameters<typeof storedRow>[0], key: unknown, raw: unknown, event: Event, column = "data") => events.push({ source, key, raw, event, column });
    // A fork whose copy stopped midway holds turns, rows and checkpoints that
    // were open at that point of the source. They close as the copy goes on:
    // closing them here would make the next steps conflict with them.
    const copying = new Set<string>();
    const FORKS = "SELECT conversation_id,data FROM fork_operations";
    let at = 0;
    for (const row of this.db.prepare(FORKS).iterate()) {
      const key = this.at(FORKS, [], at++);
      const fork = storedRow<ForkOperation>("fork_operations", key, row.data);
      const history = useRow("fork_operations", key, row.data, () => fork.history);
      if (history && history.copied < history.total)
        copying.add(String(row.conversation_id));
    }
    const DIFFS = "SELECT data FROM workspace_diffs";
    at = 0;
    for (const row of this.db.prepare(DIFFS).iterate()) {
      const key = this.at(DIFFS, [], at++, "run_id");
      const diff = storedRow<WorkspaceDiff>("workspace_diffs", key, row.data);
      if (useRow("workspace_diffs", key, row.data, () => copying.has(diff.conversationId))) continue;
      if (diff.state === "live" || diff.state === "reconciling")
        emit("workspace_diffs", key, row.data, {
          type: "workspace.diff",
          conversationId: diff.conversationId,
          diff: {
            ...diff,
            revision: diff.revision + 1,
            state: "incomplete",
            error:
              "The process ended before the final file checkpoint was observed.",
            updatedAt: Date.now(),
          },
        });
    }
    const active = this.outbox();
    // Each entry keeps its ordinal from the filter: its physical key is found by it after a failure.
    const sending = active.flatMap((message, i) => useRow("outbox", this.at(OUTBOX_ACTIVE, [], i), () => diagnosticJSON(message), () => message.state === "sending") ? [{ message, i }] : []);
    for (const { message, i } of sending) {
      const key = this.at(OUTBOX_ACTIVE, [], i);
      let admitted;
      try {
        admitted = useRow("outbox", key, () => diagnosticJSON(message), () => this.db.prepare(ADMITTED).get(message.id));
      } catch (error) {
        // SQLite evaluates the JSON expression before returning the row to its reader: the same
        // scan, read-only, names the first turn it refused.
        if (error instanceof Error && error.message === "malformed JSON")
          this.db.prepare(`${DIAGNOSTIC} SELECT id FROM turns WHERE cadrega_archive_field('turns',id,'data',data,'$.inputQueueId')=? LIMIT 1`).get(message.id as SQLInputValue);
        throw error;
      }
      const turn: Turn | undefined = admitted ? storedRow<Turn>("turns", this.at(ADMITTED, [message.id as SQLInputValue], 0), admitted.data) : undefined;
      emit("outbox", key, () => diagnosticJSON(message), {
        type: "outbox.updated",
        conversationId: message.conversationId,
        message: {
          ...message,
          state: turn ? "sent" : "uncertain",
          revision: message.revision + 1,
          updatedAt: Date.now(),
          ...(turn
            ? { runId: turn.runId, delivery: "new_turn" as const }
            : {
                error:
                  "Cadrega restarted before delivery was confirmed. Check the run before sending again.",
              }),
        },
      });
    }
    const RUNNING = "SELECT data FROM turns WHERE status='running'";
    const unfinished = new Map<string, { turn: Turn; key: unknown; data: unknown }[]>();
    for (const [i, row] of this.db.prepare(RUNNING).all().entries()) {
      const key = this.at(RUNNING, [], i);
      const turn = storedRow<Turn>("turns", key, row.data);
      const owner = useRow("turns", key, row.data, () => turn.conversationId);
      const turns = unfinished.get(owner) ?? [];
      turns.push({ turn, key, data: row.data });
      unfinished.set(owner, turns);
    }
    // Recovery must not inherit the sidebar's latest-1,000 pagination limit.
    const CHATS = "SELECT data FROM conversations";
    for (const [i, row] of this.db.prepare(CHATS).all().entries()) {
      const key = this.at(CHATS, [], i);
      const c = storedRow<Conversation>("conversations", key, row.data);
      if (useRow("conversations", key, row.data, () => copying.has(c.id))) continue;
      // A chat whose history an import is still writing (docs/import.md): its open turn
      // is the import's, closed as the import goes on, like a fork's copy above.
      if ((c.imported?.state === "importing" || c.imported?.state === "failed") && !c.runId) continue;
      if (useRow("conversations", key, row.data, () => c.runId || unfinished.has(c.id))) {
        const running = useRow("conversations", key, row.data, () =>
          this.db.prepare("SELECT id,detail FROM items WHERE conversation_id=? AND status='running'").all(c.id));
        for (const i of running) {
          const detail = storedRow<ItemDetail>("items", i.id, i.detail, "detail");
          const userInput = useRow("items", i.id, i.detail, () => detail.userInput, "detail");
          if (userInput?.delivery === "pending")
            emit("items", i.id, i.detail, {
              type: "item.update",
              conversationId: c.id,
              itemId: String(i.id),
              patch: {
                userInput: { ...userInput, delivery: "unconfirmed" },
              },
            });
          if (detail.activity?.kind === "agent")
            emit("items", i.id, i.detail, {
              type: "item.update",
              conversationId: c.id,
              itemId: String(i.id),
              patch: {
                activity: {
                  ...detail.activity,
                  agentStatus: "unobserved",
                  resolution: "run-boundary",
                },
              },
            });
          if (detail.activity?.kind === "approval")
            emit("items", i.id, i.detail, {
              type: "item.update",
              conversationId: c.id,
              itemId: String(i.id),
              patch: {
                activity: { ...detail.activity, decision: "interrupted" },
              },
            });
          emit("items", i.id, i.detail, {
            type: "item.complete",
            conversationId: c.id,
            itemId: String(i.id),
            status: "interrupted",
          });
        }
        const closed = unfinished.get(c.id) ?? [];
        for (const entry of closed)
          emit("turns", entry.key, entry.data, {
            type: "turn.completed",
            conversationId: c.id,
            turnId: useRow("turns", entry.key, entry.data, () => entry.turn.id),
            status: "interrupted",
            endedAt: Date.now(),
          });
        // Wire 4, «letta»: each turn closed here is one readable outcome, counted in the
        // transaction that closes it, once (a second start finds none open). A record of before
        // wire 4 is counted from its migrated pair (`readStateOf`).
        const read = closed.length ? useRow("conversations", key, row.data, () => readStateOf(c)) : undefined;
        emit("conversations", key, row.data, {
          type: "conversation",
          conversation: {
            ...c,
            runId: null,
            canSteer: false,
            runningProvider: undefined,
            state: "interrupted",
            updatedAt: Date.now(),
            ...(read ? { outcome: read.outcome + closed.length, seen: read.seen } : {}),
          },
        });
      }
    }
    // The installed `append`: one transaction, a receipt collected for each event.
    if (events.length) this.appendBatch(saved => {
      for (const { source, key, raw, event, column } of events) useRow(source, key, raw, () => this.appendEvent(event, saved), column);
    });
  }
  close() {
    this.db.close();
  }
  /** Delivery 4: the chats of other Computers this conversation's sent messages attach (chat-references.ts), each once by its Computer and id. */
  attachedRemoteChats(conversationId: string): ChatReference[] {
    const { sql, args } = this.visible(
      conversationId,
      () => "id,detail",
      [],
      "AND kind='user' AND instr(detail,'\"computer\":')>0",
    );
    const chats = new Map<string, ChatReference>();
    for (const row of this.db.prepare(sql).all(...args))
      for (const chat of itemColumn<ItemDetail>(row,"detail").chats ?? [])
        if (chat.computer && typeof chat.computer.pin === "string") chats.set(`${chat.computer.pin}/chat/${chat.id}`, chat);
    return [...chats.values()];
  }

  // The store creates its tables on first write only. Opening, reading or recovering a legacy
  // archive that has no mixed plans must leave its schema and downgrade image untouched.
  private planStore?: OrchestraPlanStore;
  private planTablesMissing = false;
  private existingPlanStore(): OrchestraPlanStore | undefined {
    if (this.planStore) return this.planStore;
    if (this.planTablesMissing) return undefined;
    const exists = this.db.prepare(PLAN_TABLE_PROBE_SQL).get();
    if (!exists) {
      this.planTablesMissing = true;
      return undefined;
    }
    return this.ensurePlanStore();
  }
  private ensurePlanStore(): OrchestraPlanStore {
    this.planTablesMissing = false;
    return this.planStore ??= new OrchestraPlanStore(this.db);
  }

  async planScores(parentId?: string): Promise<StoredPlan[]> {
    return this.existingPlanStore()?.scores(parentId) ?? [];
  }
  async planSave(parentId: string, score: MixedScore, expectedVersion = 0): Promise<number> {
    return this.ensurePlanStore().save(parentId, score, expectedVersion);
  }
  async planPutIntent(intent: PlanIntent): Promise<void> {
    this.ensurePlanStore().putIntent(intent);
  }
  async planIntents(parentId?: string): Promise<PlanIntent[]> {
    const store = this.existingPlanStore();
    if (!store) return [];
    const intents = store.intents();
    return parentId === undefined ? intents : intents.filter(intent => intent.parentId === parentId);
  }
  async planCompleteIntent(intent: PlanIntent): Promise<boolean> {
    return this.existingPlanStore()?.complete(intent) ?? false;
  }
  async planSaveReport({ parentId, delegationId, report }: StoredRemoteReport): Promise<void> {
    this.ensurePlanStore().saveReport(parentId, delegationId, report);
  }

  /** Read by identity. The store verifies the saved digest and settlement. The DAG still
   * checks the returned report against the proof for its current input before advancing. */
  async planResult(parentId: string, delegationId: string, generation: number, seq: number): Promise<PlanJobReport | undefined> {
    const store = this.existingPlanStore();
    if (!store) return;
    const row = this.db.prepare(`SELECT digest, json_extract(body,'$.turnId') AS turnId, json_extract(body,'$.status') AS status
      FROM orchestra_remote_reports WHERE parent_id=? AND delegation_id=? AND generation=? AND seq=?`)
      .get(parentId, delegationId, generation, seq);
    if (!row) return;
    return store.result(parentId, resultRefSchema.parse({ delegationId, generation, seq, ...row }));
  }

  /** A retained report may precede a discarded one, so pruning through a sequence is insufficient. */
  async planPruneReports(parentId: string, keepKeys: readonly Pick<ResultRef, "delegationId" | "generation" | "seq">[]): Promise<void> {
    const keys = keepKeys.map(({ delegationId, generation, seq }) => reportKey.parse({ delegationId, generation, seq }));
    if (!this.existingPlanStore()) return;
    this.db.prepare(`DELETE FROM orchestra_remote_reports WHERE parent_id=? AND (delegation_id,generation,seq) NOT IN (
      SELECT json_extract(value,'$.delegationId'),json_extract(value,'$.generation'),json_extract(value,'$.seq')
      FROM json_each(?))`).run(parentId, JSON.stringify(keys));
  }
  async planDeleteParent(parentId: string): Promise<void> {
    this.existingPlanStore()?.deleteParent(parentId);
  }
}

export const PLAN_TABLE_PROBE_SQL =
  "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='orchestra_mixed_plans' LIMIT 1";
const reportKey = resultRefSchema.pick({ delegationId: true, generation: true, seq: true });
export interface StoredRemoteReport {
  parentId: string;
  delegationId: string;
  report: PlanJobReport;
}
