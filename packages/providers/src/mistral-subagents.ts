// Mistral Vibe's subagents (`agents.spawn`, `agents.send_message`) as lanes of Cadrega's turn.
//
// A spawn returns as soon as the child started, and ACP says nothing of the child afterwards: not
// its work, not its end (vibe-acp 3.2.4, verified live on 18 Dec 2026). Vibe keeps every session,
// children included, in its unified store under VIBE_HOME's logs, which Cadrega's overlay links to
// its own Mistral folder (mistral-protocol.ts `mistralOverlay`). The child's transcript and the end
// of each of its turns are read there, read-only, while the turn runs and once more as it ends.
//
// The store (mistralai_vibe_local_harness `_storage.py`, format "unified-session-store/v1"):
//   <unified>/<session>/CURRENT                     the generation in force and its manifest's sha256
//   generations/<generation>/manifest.json          projection_state {path, sha256, chunks}, recovery_journal_segment {path}
//   generations/<generation>/projection-state.json  snapshot {latestTurn, session, history.entries (the tail)}, session_api
//   chunks/<sha256>.json (.json.gz from minor 11)   the history before the tail, in order
//   journal/<sequence>.jsonl                        what happened since: projection_delta records
// Every document is canonical JSON and a newline, its sha256 (without the newline) written where it
// is named: a document read mid-write is refused and read again on the next tick.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Activity, ItemDetail, NativeReferences } from "@cadrega/contracts";
import { json, part } from "./activity";
import { mistralDiff, mistralMcpTool, mistralToolActivity } from "./mistral-normalizer";
import { array, number, record, string } from "./mistral-protocol";
import type { TurnEmitter } from "./types";

const STORE_FORMAT = "mistral.vibe.unified-session-store/v1";
/** A session's folder name: Vibe's ids (a uuid, `child-<hex>`), never a path. */
export const MISTRAL_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const GENERATION = /^[0-9]{16}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const JOURNAL = /^journal\/([0-9]{16}\.jsonl)$/;
/** A document a manifest names: one file name of its generation's folder. */
const DOCUMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** What one child may cost: bytes read, chunks, entries. Past them its store is not read. */
export const MISTRAL_STORE_LIMITS = {
  pointer: 64 * 1024,
  manifest: 1024 * 1024,
  /** projection-state.json, runtime-state.json. */
  document: 16 * 1024 * 1024,
  /** One chunk of history, inflated. */
  chunk: 16 * 1024 * 1024,
  chunks: 4096,
  /** A generation's whole history. */
  history: 64 * 1024 * 1024,
  entries: 20_000,
  /** The journal read at one tick; the rest at the next. */
  journal: 8 * 1024 * 1024,
  /** One journal record. */
  record: 32 * 1024 * 1024,
};
/** Agents and child sessions one turn follows. */
const MAX_LANES = 256;
const MAX_CHILDREN = 64;
/** Text one row of a lane shows: an answer, a thought, a tool's output. */
const MAX_TEXT = 1_000_000;
const MAX_OUTPUT = 256_000;
/** A message's turn starts after Cadrega saw the call; a clock or a busy loop may say otherwise by this much. */
const SKEW = 10_000;
/** The same, for a turn whose opening text is not the message (a Vibe that reworded it). */
const CLOSE = 1_500;
const TICK = 450;

/** A store mid-write, gone, or not Vibe's: nothing is read from it this time. */
export class MistralStoreUnreadable extends Error {}
const refuse = (why: string): never => {
  throw new MistralStoreUnreadable(why);
};
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** A regular file, never a link, of at most `limit` bytes. */
async function readFile(path: string, limit: number): Promise<Buffer> {
  const noFollow = constants.O_NOFOLLOW;
  if (noFollow === undefined) {
    const info = await lstat(path);
    if (!info.isFile()) refuse("not a file");
  }
  const handle = await open(path, constants.O_RDONLY | (noFollow ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) refuse("not a file");
    if (info.size > limit) refuse("too large");
    const buffer = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < info.size) {
      const { bytesRead } = await handle.read(buffer, offset, info.size - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
/** A document of the store: newline-terminated, its sha256 the one named for it. */
function documentOf(data: Buffer, sha?: string): unknown {
  if (!data.length || data[data.length - 1] !== 0x0a) refuse("incomplete document");
  const body = data.subarray(0, -1);
  if (sha && createHash("sha256").update(body).digest("hex") !== sha) refuse("document changed");
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    return refuse("not JSON");
  }
}
async function readDocument(path: string, limit: number, sha?: string) {
  return documentOf(await readFile(path, limit), sha);
}
/** A real folder, never a link. */
async function folder(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) refuse("not a folder");
}

/** How a turn of the child ended, as Vibe said it. */
export interface MistralTurnEnd {
  /** completed, failed, interrupted (latestTurn); completed, failed, cancelled (turn_outcomes). */
  status: string;
  message?: string;
  startedAt?: number;
  completedAt?: number;
}
type Entry = Record<string, any>;

/**
 * One session of Vibe's store, read as its history (the public entries Vibe's own clients show)
 * and the end of its turns. Each `read` takes what is new: the journal from where it stopped, a
 * new generation whole (its chunks once: they are named by their content).
 */
export class MistralSessionStore {
  entries: Entry[] = [];
  /** Turns whose end Vibe recorded, by turn id: every envelope read is kept. */
  readonly ends = new Map<string, MistralTurnEnd>();
  /** The session's own status (idle, running, blocked, failed, archived) and its tokens so far. */
  status?: string;
  tokens?: number;
  private positions = new Map<string, number>();
  private generation?: string;
  private journal?: { path: string; offset: number; carry: Buffer };
  private chunks = new Map<string, { entries: Entry[]; size: number }>();
  private checked = false;
  constructor(
    readonly root: string,
    readonly sessionId: string,
  ) {
    if (!MISTRAL_SESSION_ID.test(sessionId)) refuse("not a session id");
  }
  get dir() {
    return join(this.root, this.sessionId);
  }
  /** Reads what is new. Throws MistralStoreUnreadable (or a file error) and keeps what it had. */
  async read() {
    if (!this.checked) {
      // The session's own folder, directly in the store's real folder: no link leads out of it.
      await folder(this.dir);
      if ((await realpath(this.dir)) !== this.dir) refuse("not inside the store");
      this.checked = true;
    }
    const pointer = record(await readDocument(join(this.dir, "CURRENT"), MISTRAL_STORE_LIMITS.pointer));
    if (pointer.store_format !== STORE_FORMAT || pointer.session_id !== this.sessionId) refuse("not this store");
    const generation = string(pointer.generation);
    if (!generation || !GENERATION.test(generation)) refuse("no generation");
    if (generation !== this.generation) await this.load(generation!, string(pointer.manifest_sha256));
    await this.tail();
  }
  private async load(generation: string, manifestSha?: string) {
    const dir = join(this.dir, "generations", generation);
    await folder(dir);
    if (manifestSha && !SHA256.test(manifestSha)) refuse("bad manifest digest");
    const manifest = record(await readDocument(join(dir, "manifest.json"), MISTRAL_STORE_LIMITS.manifest, manifestSha));
    if (manifest.generation !== generation || manifest.session_id !== this.sessionId) refuse("not this generation");
    const stored = record(manifest.projection_state);
    const name = string(stored.path);
    const sha = string(stored.sha256);
    if (!name || !DOCUMENT.test(name) || (sha && !SHA256.test(sha))) refuse("bad projection");
    const segment = JOURNAL.exec(string(record(manifest.recovery_journal_segment).path) ?? "");
    if (!segment) refuse("bad journal");
    const projection = record(await readDocument(join(dir, name!), MISTRAL_STORE_LIMITS.document, sha));
    const snapshot = record(projection.snapshot);
    const names = stored.chunks === undefined || stored.chunks === null ? [] : stored.chunks;
    if (!Array.isArray(names) || names.length > MISTRAL_STORE_LIMITS.chunks) refuse("bad chunks");
    if (names.length) await folder(join(this.dir, "chunks"));
    const chunks = new Map<string, { entries: Entry[]; size: number }>();
    const entries: Entry[] = [];
    let size = 0;
    for (const chunkSha of names as unknown[]) {
      if (typeof chunkSha !== "string" || !SHA256.test(chunkSha)) refuse("bad chunk name");
      const chunk = chunks.get(chunkSha as string) ?? this.chunks.get(chunkSha as string) ?? (await this.chunk(chunkSha as string));
      chunks.set(chunkSha as string, chunk);
      size += chunk.size;
      for (const entry of chunk.entries) entries.push(entry);
      if (size > MISTRAL_STORE_LIMITS.history || entries.length > MISTRAL_STORE_LIMITS.entries) refuse("history too large");
    }
    for (const entry of array(record(snapshot.history).entries)) entries.push(record(entry));
    if (entries.length > MISTRAL_STORE_LIMITS.entries) refuse("history too large");
    // Read whole: the generation replaces what was there.
    this.chunks = chunks;
    this.generation = generation;
    this.history(entries);
    this.envelope(snapshot);
    this.facts(projection.session_api);
    this.journal = { path: join(this.dir, "journal", segment![1]!), offset: 0, carry: Buffer.alloc(0) };
  }
  private async chunk(sha: string) {
    const base = join(this.dir, "chunks", sha);
    let data: Buffer;
    try {
      data = await readFile(`${base}.json`, MISTRAL_STORE_LIMITS.chunk);
    } catch (error) {
      if (!missing(error)) throw error;
      // Minor 11 stores its chunks gzipped; inflated within the same bound.
      const packed = await readFile(`${base}.json.gz`, MISTRAL_STORE_LIMITS.chunk);
      try {
        data = gunzipSync(packed, { maxOutputLength: MISTRAL_STORE_LIMITS.chunk });
      } catch {
        return refuse("bad chunk");
      }
    }
    const value = documentOf(data, sha);
    if (!Array.isArray(value)) refuse("bad chunk");
    return { entries: (value as unknown[]).map(record), size: data.length };
  }
  private async tail() {
    const journal = this.journal;
    if (!journal) return;
    let handle;
    try {
      if (!journal.offset) await folder(join(this.dir, "journal"));
      handle = await open(journal.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (error) {
      // Vibe writes the segment when it has something to say.
      if (missing(error)) return;
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile()) refuse("not a file");
      if (info.size < journal.offset) {
        // Rewritten under the reader: the generation is read again whole.
        this.generation = undefined;
        refuse("journal truncated");
      }
      let remaining = Math.min(info.size - journal.offset, MISTRAL_STORE_LIMITS.journal);
      const buffer = Buffer.alloc(Math.min(remaining, 256 * 1024));
      while (remaining > 0) {
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, remaining), journal.offset);
        if (!bytesRead) break;
        journal.offset += bytesRead;
        remaining -= bytesRead;
        let data = journal.carry.length ? Buffer.concat([journal.carry, buffer.subarray(0, bytesRead)]) : Buffer.from(buffer.subarray(0, bytesRead));
        let end: number;
        while ((end = data.indexOf(0x0a)) >= 0) {
          const line = data.subarray(0, end);
          data = data.subarray(end + 1);
          // Only the projection's records: actions, inputs and receipts carry nothing shown.
          if (line.indexOf("projection_") < 0 && line.indexOf("session_relocated") < 0) continue;
          let value: unknown;
          try {
            value = JSON.parse(line.toString("utf8"));
          } catch {
            // A record is written whole or not at all: a broken one is not Vibe's.
            this.generation = undefined;
            refuse("bad journal record");
          }
          this.apply(record(value));
        }
        if (data.length > MISTRAL_STORE_LIMITS.record) {
          this.generation = undefined;
          refuse("journal record too large");
        }
        journal.carry = Buffer.from(data);
      }
    } finally {
      await handle.close();
    }
  }
  /** One journal record, as Vibe's replay folds it (`apply_projection_delta`). */
  private apply(r: Record<string, any>) {
    const payload = record(r.payload);
    if (r.type === "projection_delta" || r.type === "session_relocated") {
      for (const op of array(payload.delta)) this.op(record(op));
      this.facts(payload.session_api);
    } else if (r.type === "projection_advanced") {
      const snapshot = record(payload.snapshot);
      this.history(array(record(snapshot.history).entries).map(record));
      this.envelope(snapshot);
    }
  }
  private op(op: Record<string, any>) {
    switch (op.op) {
      case "append_entry": {
        if (this.entries.length >= MISTRAL_STORE_LIMITS.entries) refuse("history too large");
        const entry = record(op.entry);
        const id = string(entry.id);
        // Two entries may share an id (Vibe's catch-up repeats a user message): the first is the one replaced.
        if (id && !this.positions.has(id)) this.positions.set(id, this.entries.length);
        this.entries.push(entry);
        return;
      }
      case "replace_entry": {
        const at = this.positions.get(string(op.id) ?? "");
        if (at === undefined) {
          this.generation = undefined;
          refuse("replaces an absent entry");
        }
        const entry = record(op.entry);
        this.entries[at!] = entry;
        if (string(entry.id) !== op.id) this.history(this.entries);
        return;
      }
      case "remove_entry":
        if (!this.positions.has(string(op.id) ?? "")) {
          this.generation = undefined;
          refuse("removes an absent entry");
        }
        this.history(this.entries.filter((entry) => entry.id !== op.id));
        return;
      case "set_history_entries":
        if (array(op.entries).length > MISTRAL_STORE_LIMITS.entries) refuse("history too large");
        this.history(array(op.entries).map(record));
        return;
      case "set_envelope":
        this.envelope(record(op.state));
        return;
    }
  }
  private history(entries: Entry[]) {
    this.entries = entries;
    this.positions = new Map();
    entries.forEach((entry, index) => {
      const id = string(entry.id);
      if (id && !this.positions.has(id)) this.positions.set(id, index);
    });
  }
  /** Session status, tokens, and the latest turn: its end once it has one. */
  private envelope(state: Record<string, any>) {
    const session = record(state.session);
    if (session.status !== undefined) this.status = string(record(session.status).type);
    const tokens = number(record(session.tokenUsage).totalTokens);
    if (tokens !== null) this.tokens = tokens;
    const turn = record(state.latestTurn);
    const id = string(turn.id);
    const status = string(turn.status);
    if (!id || !status || status === "in_progress") return;
    const started = number(turn.startedAt),
      completed = number(turn.completedAt);
    this.ends.set(id, {
      ...this.ends.get(id),
      status,
      ...(started !== null ? { startedAt: started } : {}),
      ...(completed !== null ? { completedAt: completed } : {}),
    });
  }
  /** `session_api.turn_outcomes`: how a turn ended and why, when Vibe kept it. */
  private facts(api: unknown) {
    for (const [id, raw] of Object.entries(record(record(api).turn_outcomes)).slice(0, 1000)) {
      const outcome = record(raw),
        termination = record(outcome.termination);
      const status = string(termination.outcome);
      if (!status) continue;
      const message = string(termination.message) ?? string(record(termination.error).message);
      const started = number(outcome.startedAt),
        completed = number(outcome.completedAt);
      const previous = this.ends.get(id);
      this.ends.set(id, {
        ...previous,
        // A turn the envelope called interrupted, its outcome cancelled: the envelope's word stays.
        status: previous?.status === "interrupted" && status === "cancelled" ? "interrupted" : status,
        ...(message ? { message } : {}),
        ...(started !== null ? { startedAt: started } : {}),
        ...(completed !== null ? { completedAt: completed } : {}),
      });
    }
  }
}

/**
 * The parent's subagents by name (`ciao-1` → its child session), as Vibe last saved them
 * (runtime-state.json `subagents.children`). Only names and session ids are read: nothing else of
 * that document (instructions, the session's settings) leaves here.
 */
export async function readMistralSubagents(root: string, sessionId: string): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (!MISTRAL_SESSION_ID.test(sessionId)) return found;
  const dir = join(root, sessionId);
  await folder(dir);
  if ((await realpath(dir)) !== dir) refuse("not inside the store");
  const pointer = record(await readDocument(join(dir, "CURRENT"), MISTRAL_STORE_LIMITS.pointer));
  const generation = string(pointer.generation);
  if (pointer.store_format !== STORE_FORMAT || pointer.session_id !== sessionId || !generation || !GENERATION.test(generation)) refuse("not this store");
  const manifestSha = string(pointer.manifest_sha256);
  const manifest = record(
    await readDocument(join(dir, "generations", generation!, "manifest.json"), MISTRAL_STORE_LIMITS.manifest, manifestSha && SHA256.test(manifestSha) ? manifestSha : undefined),
  );
  const stored = record(manifest.runtime_state);
  const name = string(stored.path);
  const sha = string(stored.sha256);
  if (!name || !DOCUMENT.test(name)) refuse("bad runtime state");
  const runtime = record(await readDocument(join(dir, "generations", generation!, name!), MISTRAL_STORE_LIMITS.document, sha && SHA256.test(sha) ? sha : undefined));
  for (const [key, raw] of Object.entries(record(record(runtime.subagents).children)).slice(0, MAX_LANES)) {
    const child = string(record(raw).child_session_id);
    const agent = string(record(raw).agent_name) ?? key;
    if (child && MISTRAL_SESSION_ID.test(child) && agent.length <= 200) found.set(agent, child);
  }
  return found;
}

/** Where Vibe keeps its sessions under Cadrega's Mistral logs folder (`session_logging.save_dir` + "unified"). */
export const mistralSessions = (logs: string) => join(logs, "session", "unified");

/* ------------------------------------------------------------ The lanes */

/** A row that starts an agent's turn: a spawn (the child's first turn) or a message (a later one). */
export interface MistralActivation {
  /** The row's key in the turn's emitter. */
  key: string;
  /** The agent the row activates: its lane's scope. */
  agentId: string;
  /** The agent's name (`ciao-1`). */
  name: string;
  /** The child session Vibe runs it in, when known. */
  child?: string;
  kind: "spawn" | "message";
  /** What the child was asked: its turn's opening text. */
  prompt?: string;
  /** When Cadrega saw the call (ms since the epoch). */
  at: number;
}
interface Lane extends MistralActivation {
  rowId: string;
  /** The child's turn this activation is. */
  turn?: string;
  done?: boolean;
  status?: Activity["agentStatus"];
  /** Rows of the lane: the child's entries, by key, and what of each was shown. */
  rows: Map<string, string>;
  tokens?: number;
}
interface ChildTurn {
  id: string;
  index: number;
  /** Its opening message: when, and what it said. */
  at?: number;
  text?: string;
}
const textOf = (content: unknown) =>
  array(content)
    .flatMap((block) => (block?.type === "text" && typeof block.text === "string" ? [block.text] : []))
    .join("");
const same = (a: string, b: string) => a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim();
const clip = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit)}\n… (${text.length - limit} more characters)` : text);
/** The child's turns in the order they began, and the entries of each. */
function turnsOf(history: Entry[]): { turns: ChildTurn[]; entries: Map<string, Entry[]> } {
  const turns = new Map<string, ChildTurn>();
  const entries = new Map<string, Entry[]>();
  for (const entry of history) {
    const id = string(entry.turnId);
    if (!id) continue;
    let turn = turns.get(id);
    if (!turn) {
      turns.set(id, (turn = { id, index: turns.size }));
      entries.set(id, []);
    }
    entries.get(id)!.push(entry);
    if (turn.text === undefined && entry.type === "message" && entry.role === "user") {
      turn.text = textOf(entry.content);
      const at = number(entry.createdAt);
      if (at !== null) turn.at = at;
    }
  }
  return { turns: [...turns.values()], entries };
}

/** Vibe's own names of its builtins (vibe/acp/session_updates.py `_tool_meta`). */
const BUILTINS: Record<string, string> = {
  "file_system.read_file": "read_file",
  "file_system.write_file": "write_file",
  "file_system.edit": "edit",
  "file_system.bash": "bash",
  "skill.read": "skill",
};
/** ACP's tool kind of each effect kind (`_TOOL_KINDS`). */
const ACP_KINDS: Record<string, string> = {
  tool: "other",
  shell: "execute",
  file_edit: "edit",
  file_search: "search",
  file_read: "read",
  todo: "other",
  file_write: "edit",
  user_question: "other",
  web_search: "search",
  web_fetch: "fetch",
  skill: "read",
  subagent: "think",
  worktree: "other",
  process: "execute",
  scratchpad: "other",
};
const TERMINAL = new Set(["completed", "failed", "cancelled", "skipped"]);
/** What a finished effect recorded: a command's output, a file read, an MCP tool's text, else its fields. */
function recordedOutput(output: unknown): string | undefined {
  const o = record(output);
  const structured = record(o.structured_content ?? o.structuredContent);
  if (typeof structured.stdout === "string" || typeof structured.stderr === "string") {
    const out = string(structured.stdout) ?? "",
      err = string(structured.stderr) ?? "";
    return (out && err && !out.endsWith("\n") ? `${out}\n${err}` : out + err) || undefined;
  }
  if (typeof structured.content === "string") return structured.content || undefined;
  const texts = array(o.content).flatMap((block) => (block?.type === "text" && typeof block.text === "string" ? [block.text] : []));
  if (texts.length) return texts.join("\n");
  const fields = Object.keys(structured).filter((key) => key !== "type");
  return fields.length ? json(structured) : typeof output === "string" ? output || undefined : undefined;
}
/** A child's effect as a row: what it is, its title, and the diff its input describes. */
function effectRow(entry: Entry) {
  const detail = record(entry.detail);
  const raw = string(detail.toolName) ?? string(entry.title) ?? "tool";
  const name = BUILTINS[raw] ?? raw;
  const effect = string(detail.kind);
  const input = record(detail.input);
  const title = string(record(detail.display).summary) ?? string(entry.title) ?? name;
  const mcp = mistralMcpTool(name);
  let activity: Activity;
  if (mcp) activity = { kind: "mcp", server: mcp.server, tool: mcp.tool, nativeType: effect ?? "tool" };
  // Vibe runs subagents one level deep: a child's spawn is never a lane of its own.
  else if (effect === "subagent") activity = { kind: "tool", tool: name, nativeType: "subagent" };
  else activity = mistralToolActivity(name, effect, effect ? ACP_KINDS[effect] : undefined, input);
  const path = string(input.file_path) ?? string(input.path);
  const diff =
    path && typeof input.content === "string" && /write/.test(name)
      ? mistralDiff({ path, newText: input.content })
      : path && typeof input.new_string === "string"
        ? mistralDiff({ path, oldText: typeof input.old_string === "string" ? input.old_string : "", newText: input.new_string })
        : undefined;
  return { activity, title, input, diff, compact: name === "search_tool_functions" };
}

/**
 * Follows the child sessions of the subagents a turn activated: each activation's lane gets the
 * child's turn it started (its thoughts, answers and tools, as they land in the store), and its row
 * the turn's real end. A turn still running when the parent's turn ends keeps its row running: the
 * seal then says its outcome was not observed.
 */
export class MistralSubagents {
  /** Agent name → child session: the parent's registry as Vibe saved it, and this turn's spawns. */
  readonly registry = new Map<string, string>();
  private lanes = new Map<string, Lane>();
  private stores = new Map<string, MistralSessionStore>();
  private root?: string;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<boolean>;
  /** Reads one after the other (`sync`). */
  private chain: Promise<unknown> = Promise.resolve();
  private closed = false;
  private registryRead = 0;
  constructor(
    private emit: TurnEmitter,
    /** `<logs>/session/unified`; none: nothing is read (a store Cadrega does not know). */
    private sessions: string | undefined,
    /** The parent session, whose registry names its agents. */
    private parent: string,
    private options: { interval?: number; now?: () => number } = {},
  ) {}
  private now() {
    return this.options.now?.() ?? Date.now();
  }
  private async unified() {
    if (!this.root && this.sessions) this.root = await realpath(this.sessions).catch(() => undefined);
    return this.root;
  }
  /** The parent's agents by name, before the turn sends anything (a message names its agent so). */
  async preload() {
    const root = await this.unified();
    if (!root || !MISTRAL_SESSION_ID.test(this.parent)) return;
    this.registryRead = this.now();
    const found = await readMistralSubagents(root, this.parent).catch(() => undefined);
    for (const [name, child] of found ?? []) if (!this.registry.has(name)) this.registry.set(name, child);
  }
  /** A row that starts a turn of an agent: its lane is followed from now on. */
  activate(activation: MistralActivation) {
    if (this.closed || this.lanes.has(activation.key) || this.lanes.size >= MAX_LANES) return;
    const child = activation.child && MISTRAL_SESSION_ID.test(activation.child) ? activation.child : undefined;
    if (child && activation.kind === "spawn") this.registry.set(activation.name, child);
    this.lanes.set(activation.key, {
      ...activation,
      ...(child ? { child } : { child: undefined }),
      rowId: this.emit.id(activation.key),
      rows: new Map(),
    });
    this.schedule();
  }
  /** The call that was to start the agent's turn failed: no turn answers it. */
  drop(key: string) {
    const lane = this.lanes.get(key);
    if (lane && !lane.turn) lane.done = true;
  }
  /** The end read for a row's turn, which the row keeps over its call's own status. */
  outcome(key: string) {
    return this.lanes.get(key)?.status;
  }
  /** Lanes whose turn has not ended yet. */
  get open() {
    return [...this.lanes.values()].some((lane) => !lane.done);
  }
  private schedule() {
    if (this.timer || this.closed) return;
    this.timer = setInterval(() => this.tick(), this.options.interval ?? TICK);
    this.timer.unref?.();
  }
  private tick() {
    if (this.running || this.closed) return;
    if (!this.open) {
      clearInterval(this.timer);
      this.timer = undefined;
      return;
    }
    this.running = this.sync().catch(() => false);
    void this.running.finally(() => (this.running = undefined));
  }
  /**
   * Reads every child with an open lane once and shows what is new. True when every store read
   * whole (a store mid-write is read again at the next tick). One read at a time: a store's journal
   * is read from where the last read stopped.
   */
  sync(): Promise<boolean> {
    const next = this.chain.then(() => this.pass());
    this.chain = next.catch(() => false);
    return next;
  }
  private async pass(): Promise<boolean> {
    const root = await this.unified();
    if (!root) return true;
    const open = [...this.lanes.values()].filter((lane) => !lane.done);
    // A message to an agent this turn could not name: the parent's registry, read again now and then.
    if (open.some((lane) => !lane.child) && this.now() - this.registryRead > 2_000) {
      await this.preload();
      for (const lane of open)
        if (!lane.child && this.registry.has(lane.name)) {
          lane.child = this.registry.get(lane.name);
          this.emit.update(lane.key, { activity: { kind: "agent", taskId: lane.child } });
        }
    }
    let whole = true;
    for (const child of new Set(open.flatMap((lane) => (lane.child ? [lane.child] : [])))) {
      let store = this.stores.get(child);
      if (!store) {
        if (this.stores.size >= MAX_CHILDREN) continue;
        store = new MistralSessionStore(root, child);
        this.stores.set(child, store);
      }
      try {
        await store.read();
      } catch {
        whole = false;
        continue;
      }
      try {
        this.render(child, store);
      } catch {
        // A row the emitter refused (its budgets): the lane keeps what it showed.
      }
    }
    return whole;
  }
  /** The last read, as the parent's turn ends: what the children did until now, and how their turns ended. */
  async close(timeoutMs = 3_000) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.timer = undefined;
    if (!this.lanes.size) return;
    const last = (async () => {
      await this.running;
      // A store caught mid-write is read once more.
      if (!(await this.sync().catch(() => false))) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        await this.sync().catch(() => false);
      }
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([last, new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs)))]);
    clearTimeout(timer);
  }
  private render(child: string, store: MistralSessionStore) {
    const lanes = [...this.lanes.values()].filter((lane) => lane.child === child);
    const { turns, entries } = turnsOf(store.entries);
    const claimed = new Set(lanes.flatMap((lane) => (lane.turn ? [lane.turn] : [])));
    // Each activation is one turn of the child: a spawn its first, a message the next one its text opened.
    let floor = -1;
    for (const lane of lanes) {
      if (lane.turn) {
        floor = Math.max(floor, turns.find((turn) => turn.id === lane.turn)?.index ?? floor);
        continue;
      }
      if (lane.done) continue;
      const turn = this.claim(lane, turns, claimed, floor);
      if (!turn) continue;
      lane.turn = turn.id;
      claimed.add(turn.id);
      floor = Math.max(floor, turn.index);
    }
    for (const lane of lanes) if (lane.turn && !lane.done) this.show(lane, store, turns, entries.get(lane.turn) ?? []);
  }
  private claim(lane: Lane, turns: ChildTurn[], claimed: Set<string>, floor: number) {
    if (lane.kind === "spawn") return turns[0] && !claimed.has(turns[0].id) ? turns[0] : undefined;
    const fresh = turns.filter((turn) => turn.index > floor && !claimed.has(turn.id));
    const after = (turn: ChildTurn, skew: number) => turn.at === undefined || turn.at >= lane.at - skew;
    return (
      fresh.find((turn) => !!lane.prompt && turn.text !== undefined && same(turn.text, lane.prompt) && after(turn, SKEW)) ??
      fresh.find((turn) => turn.at !== undefined && after(turn, CLOSE))
    );
  }
  /** The lane's turn: its rows, new or changed, then its end once Vibe recorded one. */
  private show(lane: Lane, store: MistralSessionStore, turns: ChildTurn[], entries: Entry[]) {
    const detail: ItemDetail = {
      parentItemId: lane.rowId,
      agent: { id: lane.agentId, activationId: lane.rowId, name: lane.name, nativeThreadId: lane.child },
    };
    /** The turn's last assistant message, and whether a tool came after it. */
    let answer: { key: string; text: string; last: boolean } | undefined;
    let lastKind: string | undefined;
    for (const entry of entries) {
      const key = this.row(lane, entry, detail);
      if (!key) continue;
      lastKind = entry.type;
      if (entry.type === "message" && entry.role === "assistant") answer = { key, text: textOf(entry.content), last: true };
      else if (entry.type === "effect" && answer) answer.last = false;
    }
    if (store.tokens !== undefined && store.tokens !== lane.tokens) {
      lane.tokens = store.tokens;
      this.emit.update(lane.key, { activity: { kind: "agent", tokens: store.tokens } });
    }
    let end = store.ends.get(lane.turn!);
    const turn = turns.find((t) => t.id === lane.turn);
    // A later turn began, and this one's end was folded away: its answer committed says it completed.
    if (!end && turn && turns.some((t) => t.index > turn.index) && lastKind === "message" && answer?.last) end = { status: "completed" };
    if (end) this.finish(lane, end, answer?.last ? answer : undefined, answer?.text);
  }
  /** One entry of the child as a row of the lane; its key, or undefined when it shows nothing. */
  private row(lane: Lane, entry: Entry, detail: ItemDetail): string | undefined {
    const id = string(entry.id);
    if (!id) return undefined;
    const type = entry.type;
    // The opening message is the activation's prompt; system messages and callbacks are Vibe's own.
    if (type === "message" && entry.role !== "assistant") return undefined;
    if (!["message", "reasoning", "effect", "checkpoint", "notice"].includes(type)) return undefined;
    if (type === "notice" && entry.level === "info") return undefined;
    const key = `mistral-child:${lane.child}:${id}`;
    const state = record(entry.state);
    const text = type === "message" ? textOf(entry.content) : type === "reasoning" ? string(entry.text) ?? "" : "";
    const discarded = record(entry.outcome).type === "discarded";
    const shown = this.emit.items.has(key);
    // A generation Vibe threw away (a retry, an interruption) shows only if it already did.
    if (discarded && !shown) return undefined;
    const print = JSON.stringify([entry.updatedAt, entry.generationStatus, state.status, text.length, string(state.outputText)?.length, discarded]);
    if (lane.rows.get(key) === print) return key;
    if (lane.rows.size >= 5_000 && !lane.rows.has(key)) return undefined;
    lane.rows.set(key, print);
    const native: NativeReferences = {
      sessionId: lane.child,
      threadId: lane.child,
      itemId: id,
      ...(string(entry.turnId) ? { turnId: entry.turnId } : {}),
    };
    const completed = entry.generationStatus === "completed" || discarded;
    if (type === "message" || type === "reasoning") {
      const kind = type === "message" ? "assistant" : "reasoning";
      this.emit.start(key, kind, kind === "assistant" ? "Mistral Vibe" : "Reasoning", "", native, detail);
      if (text) this.emit.final(key, clip(text, MAX_TEXT));
      if (completed) this.emit.complete(key);
      return key;
    }
    if (type === "checkpoint") {
      const compaction = entry.kind === "compaction";
      this.emit.start(key, "tool", compaction ? "Context compaction" : string(entry.message) ?? string(entry.kind) ?? "Checkpoint", "", native, {
        ...detail,
        activity: compaction ? { kind: "compaction", nativeType: "compaction" } : { kind: "tool", tool: string(entry.kind) ?? "checkpoint", nativeType: `checkpoint:${entry.kind}` },
      });
      if (completed) this.emit.complete(key);
      return key;
    }
    if (type === "notice") {
      this.emit.start(key, "notice", string(entry.message)?.slice(0, 512) ?? "Notice", "", native, detail);
      this.emit.complete(key, entry.level === "error");
      return key;
    }
    const { activity, title, input, diff, compact } = effectRow(entry);
    const status = string(state.status);
    const terminal = TERMINAL.has(status ?? "") || completed;
    const outputRecord = record(record(state.output).structured_content);
    const exit = typeof outputRecord.returncode === "number" ? outputRecord.returncode : undefined;
    const duration = number(state.durationMs ?? state.duration_ms);
    if (activity.kind === "command" && exit !== undefined && Number.isInteger(exit)) activity.exitCode = exit;
    if (terminal && duration !== null) activity.durationMs = Math.round(duration);
    this.emit.start(key, "tool", title, "", native, { ...detail, activity });
    if (Object.keys(input).length) this.emit.snapshot(key, part("input", "input", "json"), clip(json(input), MAX_OUTPUT));
    if (diff) this.emit.snapshot(key, part("diff", "diff", "diff"), clip(diff, MAX_OUTPUT));
    let body = string(state.outputText) ?? "";
    if (terminal) {
      const recorded = recordedOutput(state.output);
      if (recorded && !body.includes(recorded)) body = body ? `${body}\n${recorded}` : recorded;
      const reason = string(record(state.error).message) ?? string(state.reason);
      if (reason && !body.includes(reason)) body = body ? `${body}\n${reason}` : reason;
    }
    if (body && (!compact || status === "failed")) this.emit.snapshot(key, part("body", "output"), clip(body, MAX_OUTPUT));
    if (terminal) this.emit.complete(key, status === "cancelled" ? "interrupted" : status === "failed" || status === "skipped");
    return key;
  }
  /** The lane's turn ended: its rows close, its row says how, and the caller's thread says it too. */
  private finish(lane: Lane, end: MistralTurnEnd, answer: { key: string; text: string } | undefined, said: string | undefined) {
    const status: Activity["agentStatus"] = end.status === "completed" ? "completed" : end.status === "failed" ? "failed" : "stopped";
    for (const key of lane.rows.keys()) {
      const item = this.emit.items.get(key);
      if (item && !item.done) this.emit.complete(key, status === "failed" ? true : status === "stopped" || item.kind === "tool" ? "interrupted" : false);
    }
    if (answer && status === "completed") this.emit.update(answer.key, { responsePhase: "final" });
    const duration = end.startedAt !== undefined && end.completedAt !== undefined && end.completedAt >= end.startedAt ? end.completedAt - end.startedAt : undefined;
    this.emit.update(lane.key, {
      activity: { kind: "agent", agentStatus: status, resolution: "provider", ...(duration !== undefined ? { durationMs: duration } : {}) },
    });
    const summary = status === "completed" ? said : (end.message ?? said);
    if (summary) this.emit.snapshot(lane.key, part("summary", "summary"), clip(summary, MAX_OUTPUT));
    // The end of the work is an event of its own in the caller's thread (as Claude's and Codex's are).
    const row = this.emit.items.get(lane.key);
    const finished = `${lane.key}:finished:${lane.turn}`;
    this.emit.start(
      finished,
      "tool",
      row?.title ?? lane.name,
      "",
      row?.native.itemId ? { itemId: row.native.itemId } : {},
      {
        ...(row?.detail.agent ? { agent: row.detail.agent } : {}),
        ...(row?.detail.parentItemId ? { parentItemId: row.detail.parentItemId } : {}),
        activity: { kind: "tool", collaboration: { operation: "finished" }, agentId: lane.agentId, agentStatus: status },
      },
    );
    this.emit.complete(finished);
    lane.done = true;
    lane.status = status;
  }
}
