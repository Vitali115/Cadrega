// Synthetic Codex homes for the import's tests and smoke (docs/import.md): rollouts in the
// shapes Codex 0.160 writes (paginated segments, zstd, forks, sub-agents, images, long
// outputs) and its state database. Nothing here comes from a real thread.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { zstdCompressSync } from "node:zlib";
import { DatabaseSync } from "node:sqlite";

/** A 1×1 PNG, as an MCP tool returns a screenshot. */
export const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const iso = (t) => new Date(t).toISOString();
const stamp = (t) => iso(t).slice(0, 19).replace(/:/g, "-");

/** One turn's records, from `ordinal` on; returns them and the next ordinal. */
export function turnRecords({ threadId, turnId, at, ordinal, user, answer, command, output, mcp, sub, reasoning, model = "gpt-5.5", open = false }) {
  const out = [];
  let o = ordinal,
    t = at;
  const push = (type, payload, extra = {}) => out.push({ timestamp: iso((t += 1000)), ordinal: o++, type, payload, ...extra });
  push("turn_context", { turn_id: turnId, cwd: "/tmp", model, effort: "high" });
  push("event_msg", { type: "task_started", turn_id: turnId, started_at: Math.floor(t / 1000) });
  push("event_msg", { type: "item_completed", thread_id: threadId, turn_id: turnId, item: { type: "UserMessage", id: `${turnId}-u`, content: [{ type: "text", text: user, text_elements: [] }] } });
  if (reasoning) push("event_msg", { type: "item_completed", thread_id: threadId, turn_id: turnId, item: { type: "Reasoning", id: `${turnId}-r`, summary_text: [reasoning], raw_content: [] } });
  push("response_item", { type: "reasoning", id: `${turnId}-rr`, summary: [], encrypted_content: "x".repeat(200) });
  if (command)
    push("event_msg", { type: "item_completed", thread_id: threadId, turn_id: turnId, item: { type: "CommandExecution", id: `${turnId}-c`, command: ["/bin/zsh", "-lc", command], cwd: "/tmp", aggregated_output: output ?? "ok\n", stdout: output ?? "ok\n", stderr: "", exit_code: 0, duration: { secs: 1, nanos: 500_000_000 }, status: "completed", parsed_cmd: [], source: "unified_exec_startup", formatted_output: "" } });
  if (mcp)
    push("event_msg", {
      type: "item_completed",
      thread_id: threadId,
      turn_id: turnId,
      item: { type: "McpToolCall", id: `${turnId}-m`, server: "cua_repl", tool: "js", arguments: { code: "screenshot()" }, status: "completed", duration: { secs: 0, nanos: 1 }, result: { content: [{ type: "text", text: "shot" }, { type: "image", data: PNG, mimeType: "image/png" }], isError: false, _meta: { "codex/toolSurface": { screenshot: { url: "data:image/png;base64," + "A".repeat(50_000) } } } } },
    });
  if (sub) {
    push("event_msg", { type: "item_completed", thread_id: threadId, turn_id: turnId, item: { type: "SubAgentActivity", id: `${turnId}-s`, kind: "started", agent_thread_id: sub, agent_path: "/root/esploratore" } });
    t += 60_000;
    push("event_msg", { type: "item_completed", thread_id: threadId, turn_id: turnId, item: { type: "SubAgentActivity", id: `${turnId}-s2`, kind: "completed", agent_thread_id: sub, agent_path: "/root/esploratore" } });
  }
  push("event_msg", { type: "item_completed", thread_id: threadId, turn_id: turnId, item: { type: "AgentMessage", id: `${turnId}-a`, content: [{ type: "Text", text: answer }], phase: "final_answer" } });
  push("event_msg", { type: "token_count", info: { total_token_usage: { input_tokens: 1000 } } });
  if (!open) push("event_msg", { type: "task_complete", turn_id: turnId, completed_at: Math.floor(t / 1000), duration_ms: 5000 });
  return { records: out, ordinal: o, at: t };
}

function meta({ threadId, at, ordinal = 0, cwd, base, forkedFrom, source = "vscode", originator = "Codex Desktop", branch = "main" }) {
  return {
    timestamp: iso(at),
    ordinal,
    type: "session_meta",
    payload: {
      session_id: threadId,
      id: threadId,
      ...(forkedFrom ? { forked_from_id: forkedFrom } : {}),
      timestamp: iso(at),
      cwd,
      originator,
      cli_version: "0.160.0",
      source,
      thread_source: typeof source === "string" ? "user" : "subagent",
      model_provider: "openai",
      base_instructions: { text: "instructions ".repeat(100) },
      history_mode: "paginated",
      ...(base ? { history_base: base } : {}),
      git: { branch, commit_hash: "abc", repository_url: "https://example.invalid/r.git" },
    },
  };
}

/** Writes one rollout file; `zst` compresses it as Codex does with idle threads. */
export function writeRollout(home, { threadId, segment, at, records, zst = false, archived = false }) {
  const day = iso(at).slice(0, 10).split("-");
  const dir = archived ? join(home, "archived_sessions") : join(home, "sessions", ...day);
  mkdirSync(dir, { recursive: true });
  const name = `rollout-${stamp(at)}-${threadId}${segment ? `_${segment}` : ""}.jsonl`;
  const text = records.map((r) => JSON.stringify(r)).join("\n") + "\n";
  const path = join(dir, name + (zst ? ".zst" : ""));
  writeFileSync(path, zst ? zstdCompressSync(Buffer.from(text)) : text);
  return path;
}

/** Codex's thread table, with the columns the importer reads. */
export function writeState(home, rows) {
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, source TEXT NOT NULL, model_provider TEXT NOT NULL, cwd TEXT NOT NULL, title TEXT NOT NULL, sandbox_policy TEXT NOT NULL DEFAULT '', approval_mode TEXT NOT NULL DEFAULT '', has_user_event INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, git_branch TEXT, first_user_message TEXT NOT NULL DEFAULT '', model TEXT, created_at_ms INTEGER, updated_at_ms INTEGER, thread_source TEXT, preview TEXT NOT NULL DEFAULT '', name TEXT, originator TEXT);
    CREATE TABLE thread_spawn_edges (parent_thread_id TEXT NOT NULL, child_thread_id TEXT NOT NULL PRIMARY KEY, status TEXT NOT NULL);`);
  const insert = db.prepare("INSERT INTO threads(id, rollout_path, created_at, updated_at, source, model_provider, cwd, title, has_user_event, archived, git_branch, first_user_message, model, created_at_ms, updated_at_ms, thread_source, preview, name, originator) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  for (const r of rows) {
    insert.run(r.id, r.path ?? "", Math.floor(r.created / 1000), Math.floor(r.updated / 1000), r.source ?? "vscode", "openai", r.cwd ?? "", r.title ?? "", r.hasUser === false ? 0 : 1, r.archived ? 1 : 0, r.branch ?? "main", r.first ?? "", r.model ?? "gpt-5.5", r.created, r.updated, r.threadSource ?? "user", r.preview ?? "x", r.name ?? null, r.originator ?? "Codex Desktop");
    if (r.parent) db.prepare("INSERT INTO thread_spawn_edges VALUES (?,?,?)").run(r.parent, r.id, "completed");
  }
  db.close();
}

export const IDS = {
  plain: "11111111-1111-7111-8111-111111111111",
  paged: "22222222-2222-7222-8222-222222222222",
  pagedSegment: "22222222-2222-7222-8222-2222222222b2",
  fork: "33333333-3333-7333-8333-333333333333",
  child: "44444444-4444-7444-8444-444444444444",
  missingFolder: "55555555-5555-7555-8555-555555555555",
  empty: "66666666-6666-7666-8666-666666666666",
  cadrega: "77777777-7777-7777-8777-777777777777",
  nameless: "88888888-8888-7888-8888-888888888888",
};

/**
 * A home with one thread of each shape the importer meets:
 * - `plain`: two turns, a long command output, an MCP screenshot with Codex's `_meta`, a sub-agent;
 * - `paged`: compressed, then a later segment that goes on from it (paginated history);
 * - `fork`: a fork of `paged` after its first turn, with one turn of its own;
 * - `child`: the sub-agent `plain` started;
 * - `missingFolder`: its folder is not on this machine;
 * - `empty`: no message; `cadrega`: made by Cadrega; `nameless`: absent from the state table.
 */
export function syntheticHome(home, { project, gone, at = Date.parse("2026-10-01T08:00:00Z") }) {
  mkdirSync(home, { recursive: true });
  const rows = [];
  // plain
  {
    const id = IDS.plain;
    const t1 = turnRecords({ threadId: id, turnId: "p-t1", at, ordinal: 1, user: "Prima domanda sul progetto", answer: "Prima risposta", reasoning: "Leggo i file", command: "ls -la", output: "riga\n".repeat(5000), mcp: true });
    const t2 = turnRecords({ threadId: id, turnId: "p-t2", at: t1.at + 60_000, ordinal: t1.ordinal, user: "Seconda domanda", answer: "Seconda risposta con un sotto-agente", sub: IDS.child });
    writeRollout(home, { threadId: id, at, records: [meta({ threadId: id, at, cwd: project }), ...t1.records, ...t2.records] });
    rows.push({ id, created: at, updated: t2.at, cwd: project, title: "Thread semplice", first: "Prima domanda sul progetto" });
    // child
    const c = turnRecords({ threadId: IDS.child, turnId: "c-t1", at: t1.at + 62_000, ordinal: 1, user: "Esplora", answer: "Ho esplorato", command: "rg pattern" });
    writeRollout(home, { threadId: IDS.child, at: t1.at + 61_000, records: [meta({ threadId: IDS.child, at: t1.at + 61_000, cwd: project, source: { subagent: { thread_spawn: { parent_thread_id: id, depth: 1 } } } }), ...c.records] });
    rows.push({ id: IDS.child, created: t1.at + 61_000, updated: c.at, cwd: project, title: "Esplora", source: JSON.stringify({ subagent: { thread_spawn: { parent_thread_id: id, depth: 1 } } }), threadSource: "subagent", parent: id });
  }
  // paged + fork
  let pagedEnd;
  {
    const id = IDS.paged;
    const start = at + 3600_000;
    const t1 = turnRecords({ threadId: id, turnId: "g-t1", at: start, ordinal: 1, user: "Pagina uno", answer: "Risposta uno" });
    const first = [meta({ threadId: id, at: start, cwd: project }), ...t1.records];
    writeRollout(home, { threadId: id, at: start, records: first, zst: true });
    const later = start + 86_400_000;
    const t2 = turnRecords({ threadId: id, turnId: "g-t2", at: later, ordinal: t1.ordinal + 1, user: "Pagina due", answer: "Risposta due" });
    writeRollout(home, { threadId: id, segment: IDS.pagedSegment, at: later, records: [meta({ threadId: id, at: later, ordinal: t1.ordinal, cwd: project, base: { thread_id: id, end_ordinal_exclusive: t1.ordinal, end_byte_offset: 1 } }), ...t2.records] });
    rows.push({ id, created: start, updated: t2.at, cwd: project, title: "Thread a pagine", name: "Il nome dato" });
    pagedEnd = t1.ordinal;
    const fstart = later + 3600_000;
    const f1 = turnRecords({ threadId: IDS.fork, turnId: "f-t1", at: fstart, ordinal: pagedEnd + 1, user: "Dal fork", answer: "Risposta del fork" });
    writeRollout(home, { threadId: IDS.fork, at: fstart, records: [meta({ threadId: IDS.fork, at: fstart, ordinal: pagedEnd, cwd: project, forkedFrom: id, base: { thread_id: id, end_ordinal_exclusive: pagedEnd, end_byte_offset: 1 } }), ...f1.records], zst: true });
    rows.push({ id: IDS.fork, created: fstart, updated: f1.at, cwd: project, title: "Il fork" });
  }
  // missing folder
  {
    const id = IDS.missingFolder;
    const s = at + 7200_000;
    const t1 = turnRecords({ threadId: id, turnId: "m-t1", at: s, ordinal: 1, user: "Lavoro altrove", answer: "Fatto" });
    writeRollout(home, { threadId: id, at: s, records: [meta({ threadId: id, at: s, cwd: gone }), ...t1.records], archived: true });
    rows.push({ id, created: s, updated: t1.at, cwd: gone, title: "Cartella sparita", archived: true });
  }
  // empty, cadrega, nameless
  {
    const s = at + 9000_000;
    writeRollout(home, { threadId: IDS.empty, at: s, records: [meta({ threadId: IDS.empty, at: s, cwd: project })] });
    rows.push({ id: IDS.empty, created: s, updated: s, cwd: project, title: "", hasUser: false, preview: "" });
    const c = turnRecords({ threadId: IDS.cadrega, turnId: "k-t1", at: s, ordinal: 1, user: "Da Cadrega", answer: "Ok" });
    writeRollout(home, { threadId: IDS.cadrega, at: s + 1000, records: [meta({ threadId: IDS.cadrega, at: s, cwd: project, originator: "cadrega_3" }), ...c.records] });
    rows.push({ id: IDS.cadrega, created: s, updated: c.at, cwd: project, title: "Nata in Cadrega", originator: "cadrega_3" });
    const n = turnRecords({ threadId: IDS.nameless, turnId: "n-t1", at: s + 5000, ordinal: 1, user: "Senza riga", answer: "Ok" });
    writeRollout(home, { threadId: IDS.nameless, at: s + 5000, records: [meta({ threadId: IDS.nameless, at: s + 5000, cwd: project, originator: "codex_cli_rs", source: "cli" }), ...n.records], zst: true });
  }
  writeState(home, rows);
  writeFileSync(join(home, "session_index.jsonl"), JSON.stringify({ id: IDS.nameless, thread_name: "Dal session index", updated_at: iso(at) }) + "\n");
  return { rows };
}

/** One more turn for `plain`, in a new segment: the thread went on after it was imported. */
export function extendPlain(home, at) {
  const t = turnRecords({ threadId: IDS.plain, turnId: "p-t3", at, ordinal: 500, user: "Terza domanda", answer: "Terza risposta" });
  writeRollout(home, { threadId: IDS.plain, segment: "11111111-1111-7111-8111-1111111111c3", at, records: [meta({ threadId: IDS.plain, at, ordinal: 499, cwd: "/tmp", base: { thread_id: IDS.plain, end_ordinal_exclusive: 499, end_byte_offset: 1 } }), ...t.records] });
  const db = new DatabaseSync(join(home, "state_5.sqlite"));
  db.prepare("UPDATE threads SET updated_at_ms=?, updated_at=? WHERE id=?").run(t.at, Math.floor(t.at / 1000), IDS.plain);
  db.close();
  return t.at;
}
