// Mistral Vibe's unified session store, written as Vibe 3.2.4 writes it (mistralai_vibe_local_harness
// `_storage.py`): for the tests of mistral-subagents.ts and of the adapter that reads it.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gzipSync } from "node:zlib";

// The shapes below are those vibe-acp 3.2.4 wrote on 18 Dec 2026 for `agents.spawn` (turn 1) and
// `agents.send_message` (turn 2) children, names and texts changed.
export const sha = (body: string | Buffer) => createHash("sha256").update(body).digest("hex");
export const pad = (n: number) => String(n).padStart(16, "0");
/** A document of the store: canonical JSON and a newline, its digest without the newline. */
async function doc(path: string, value: unknown) {
  const body = JSON.stringify(value);
  await writeFile(path, `${body}\n`);
  return sha(body);
}
export type Entry = Record<string, any>;
export interface Store {
  sequence?: number;
  chunks?: Entry[][];
  tail?: Entry[];
  latestTurn?: Record<string, unknown>;
  status?: Record<string, unknown>;
  tokens?: number;
  outcomes?: Record<string, unknown>;
  journal?: Record<string, unknown>[];
  runtime?: Record<string, unknown>;
  gzip?: boolean;
}
/** Writes generation `sequence` of a session's store and points CURRENT at it. */
export async function writeStore(root: string, id: string, store: Store = {}) {
  const sequence = store.sequence ?? 26;
  const dir = join(root, id);
  const generation = join(dir, "generations", pad(sequence));
  for (const folder of ["chunks", "journal", join("generations", pad(sequence))]) await mkdir(join(dir, folder), { recursive: true });
  const chunks: string[] = [];
  for (const chunk of store.chunks ?? []) {
    const body = JSON.stringify(chunk);
    chunks.push(sha(body));
    if (store.gzip) await writeFile(join(dir, "chunks", `${sha(body)}.json.gz`), gzipSync(`${body}\n`));
    else await writeFile(join(dir, "chunks", `${sha(body)}.json`), `${body}\n`);
  }
  const projection = {
    projection_state_version: 1,
    session_api: { turn_outcomes: store.outcomes ?? {} },
    session_id: id,
    snapshot: {
      format: "harness.public-session-state/v1",
      history: { entries: store.tail ?? [], range: "latest" },
      ...(store.latestTurn ? { latestTurn: store.latestTurn } : {}),
      session: { id, status: store.status ?? { type: "idle" }, tokenUsage: { totalTokens: store.tokens ?? 1000 } },
    },
    snapshot_sequence: sequence,
    watermark: 4,
  };
  const projectionSha = await doc(join(generation, "projection-state.json"), projection);
  const runtimeSha = await doc(join(generation, "runtime-state.json"), store.runtime ?? { session_id: id, subagents: { children: {} } });
  const journal = `journal/${pad(sequence + 1)}.jsonl`;
  const manifestSha = await doc(join(generation, "manifest.json"), {
    checkpoint: { checkpoint_version: 1, chunks: [], path: "checkpoint.json", sha256: "0".repeat(64) },
    created_at: "2026-12-18T04:05:48.809Z",
    execution_state: "recoverable",
    generation: pad(sequence),
    manifest_version: 1,
    projection_state: { chunks, path: "projection-state.json", sha256: projectionSha },
    recovery_journal_segment: { first_sequence: sequence + 1, path: journal },
    runtime_state: { path: "runtime-state.json", sha256: runtimeSha },
    session_id: id,
    snapshot_sequence: sequence,
  });
  await writeFile(join(dir, journal), (store.journal ?? []).map((r) => `${JSON.stringify(r)}\n`).join(""));
  await doc(join(dir, "CURRENT"), {
    generation: pad(sequence),
    manifest_sha256: manifestSha,
    session_id: id,
    snapshot_sequence: sequence,
    store_format: "mistral.vibe.unified-session-store/v1",
    store_format_minor: store.gzip ? 11 : 10,
  });
  return { dir, journal: join(dir, journal) };
}
let sequence = 100;
/** A journal record of the projection, as Vibe appends them while the child works. */
export const delta = (ops: Record<string, unknown>[], turnOutcomes?: Record<string, unknown>) => ({
  payload: { delta: ops, watermark: 7, ...(turnOutcomes ? { session_api: { turn_outcomes: turnOutcomes } } : {}) },
  previous_record_sha256: null,
  record_sha256: "0".repeat(64),
  recovery_journal_record_version: 1,
  sequence: ++sequence,
  type: "projection_delta",
});
/** Records that are not the projection's: never shown. */
export const action = () => ({ payload: { action_id: "a", kind: "tool", request: { secret: "never shown" } }, recovery_journal_record_version: 1, sequence: ++sequence, type: "action_intent" });
export const append = (entry: Entry) => ({ op: "append_entry", entry });
export const replace = (entry: Entry) => ({ op: "replace_entry", id: entry.id, entry });
export const envelope = (child: string, turn: number, status: string, extra: Record<string, unknown> = {}) => ({
  op: "set_envelope",
  state: {
    history: { entries: [] },
    latestTurn: { id: `${child}:turn:${turn}`, status, startedAt: 1_000, ...(status === "in_progress" ? {} : { completedAt: 9_000 }), ...extra },
    session: { id: child, status: status === "in_progress" ? { type: "running", activeTurnId: `${child}:turn:${turn}` } : { type: "idle" }, tokenUsage: { totalTokens: 48_215 } },
  },
});
export const turnId = (child: string, turn: number) => `${child}:turn:${turn}`;
export const user = (child: string, turn: number, text: string, at = Date.now()) => ({
  content: [{ text, type: "text" }],
  createdAt: at,
  generationStatus: "completed",
  id: `user-${child}:turn:${turn}-${turn * 4}`,
  inputEntryId: null,
  role: "user",
  sessionId: child,
  source: "turn_start",
  turnId: turnId(child, turn),
  type: "message",
  updatedAt: at,
});
export const reasoning = (child: string, turn: number, id: string, text: string) => ({
  createdAt: 2_000,
  generationStatus: "completed",
  id: `reasoning-${id}-0`,
  outcome: { type: "committed" },
  sessionId: child,
  summary: [],
  text,
  turnId: turnId(child, turn),
  type: "reasoning",
  updatedAt: 2_000,
});
export const assistant = (child: string, turn: number, id: string, text: string) => ({
  content: [{ text, type: "text" }],
  createdAt: 3_000,
  generationStatus: "completed",
  id: `assistant-${id}`,
  outcome: { type: "committed" },
  role: "assistant",
  sessionId: child,
  source: "harness",
  turnId: turnId(child, turn),
  type: "message",
  updatedAt: 3_000,
});
export const effect = (child: string, turn: number, id: string, toolName: string, input: Record<string, unknown>, state: Record<string, unknown>, updatedAt = 4_000) => ({
  createdAt: 4_000,
  detail: {
    display: { message: toolName, settledMessage: toolName, settledVerb: "Ran", statusText: `Running ${toolName}`, summary: toolName, verb: "Running" },
    input,
    kind: "tool",
    toolName,
  },
  generationStatus: state.status === "running" ? "in_progress" : "completed",
  id: `effect-${id}`,
  sessionId: child,
  state,
  title: toolName,
  toolCallId: `call-${id}`,
  turnId: turnId(child, turn),
  type: "effect",
  updatedAt,
});
export const succeeded = (structured: Record<string, unknown>) => ({
  approvalSource: "bypass",
  display: { message: "done", success: true },
  output: { _meta: { approval: { approvalSource: "bypass" } }, content: [], structured_content: structured, type: "success" },
  status: "completed",
});
