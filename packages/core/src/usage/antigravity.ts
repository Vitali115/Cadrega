import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Facts, TurnSpan, UsageRecord } from "./transcripts";

/**
 * Antigravity (Google's agent CLI) keeps one SQLite file per conversation in
 * `~/.gemini/antigravity-cli/conversations/<id>.db`, its usage in protobuf blobs
 * without a published schema. The field numbers are T3 Code's, read by hand
 * (apps/server/src/provider/Drivers/antigravityUsageReader.ts):
 * - `gen_metadata.data` (a generation) and `steps.metadata` (a step) carry a
 *   usage message: 2 uncached input, 5 cached, 4 cache write, 3 or 9 + 10
 *   output, 9 reasoning, 1 a model enum; 11, 12 and 7 are ids that one usage
 *   repeats in both places, so records sharing an id are one (the largest).
 * - The workspace comes from `history.jsonl` beside the conversations.
 * Time: a step every few minutes is a working stretch, as for heartbeats.
 */

type Value = number | Uint8Array;
type Fields = Map<number, Value[]>;

function fields(bytes: Uint8Array): Fields {
  let offset = 0;
  const out: Fields = new Map();
  const varint = () => {
    let value = 0,
      scale = 1;
    for (let i = 0; i < 10; i++) {
      const byte = bytes[offset++];
      if (byte === undefined) throw new Error("Truncated varint");
      value += (byte & 127) * scale;
      if (byte < 128) return value;
      scale *= 128;
    }
    throw new Error("Invalid varint");
  };
  while (offset < bytes.length) {
    const tag = varint();
    const number = Math.floor(tag / 8),
      wire = tag % 8;
    if (number === 0) throw new Error("Invalid field");
    let value: Value;
    if (wire === 0) value = varint();
    else if (wire === 1 || wire === 5 || wire === 2) {
      const length = wire === 2 ? varint() : wire === 1 ? 8 : 4;
      if (length > bytes.length - offset) throw new Error("Truncated field");
      value = bytes.subarray(offset, offset + length);
      offset += length;
      if (wire !== 2) continue;
    } else throw new Error("Unsupported wire type");
    const list = out.get(number) ?? [];
    list.push(value);
    out.set(number, list);
  }
  return out;
}
const num = (f: Fields, k: number) => {
  const v = f.get(k)?.[0];
  return typeof v === "number" ? v : 0;
};
const bytes = (f: Fields, k: number) => {
  const v = f.get(k)?.[0];
  return v instanceof Uint8Array ? v : undefined;
};
const nested = (f: Fields, k: number): Fields => {
  const b = bytes(f, k);
  return b ? fields(b) : new Map();
};
const decoder = new TextDecoder("utf-8", { fatal: false });
const text = (f: Fields, k: number) => {
  const b = bytes(f, k);
  return b ? decoder.decode(b).trim() : "";
};
const stamp = (f: Fields) => {
  const seconds = num(f, 1);
  return seconds > 0 ? seconds * 1000 + Math.floor(num(f, 2) / 1e6) : null;
};

const MODEL_IDS: Record<number, string> = {
  246: "gemini-2.5-pro",
  312: "gemini-2.5-flash",
  313: "gemini-2.5-flash-thinking",
  329: "gemini-2.5-flash-thinking",
  330: "gemini-2.5-flash-lite",
  281: "claude-sonnet-4",
  282: "claude-sonnet-4",
  290: "claude-opus-4",
  291: "claude-opus-4",
  333: "claude-sonnet-4-5",
  334: "claude-sonnet-4-5",
  340: "claude-haiku-4-5",
  341: "claude-haiku-4-5",
  1026: "claude-opus-4-6",
  1035: "claude-sonnet-4-6",
  1016: "gemini-3.1-pro",
  1036: "gemini-3.1-pro",
  1037: "gemini-3.1-pro",
  1018: "gemini-3-flash-preview",
  1084: "gemini-3-flash-preview",
  1047: "gemini-3-flash-preview",
};
/** "Claude 4.5 Sonnet (Thinking)" → claude-sonnet-4-5; "Claude Opus 5.6 (Thinking)" → claude-opus-5-6; "Gemini Neon" → gemini-4-neon. */
function modelName(name: string, id: number) {
  if (name) {
    const n = name.toLowerCase().replace(/\s*\([^)]*\)\s*$/, "").replaceAll(" ", "-");
    if (n.startsWith("claude-")) return n.replace(/^claude-(\d+(?:\.\d+)?)-(sonnet|opus|haiku|fable)/, "claude-$2-$1").replaceAll(".", "-");
    return n.replace(/^gemini-(carbon|neon|hydrogen|argon)$/, "gemini-4-$1");
  }
  return MODEL_IDS[id] ?? (id > 0 ? `antigravity-model-${id}` : "");
}

interface Candidate {
  at: number | null;
  model: string;
  input: number;
  cached: number;
  write: number;
  output: number;
  reasoning: number;
  keys: string[];
}
function candidates(blob: Uint8Array, step: boolean): Candidate[] {
  const root = fields(blob);
  if (!step && !bytes(root, 1)) return [];
  const data = step ? root : nested(root, 1);
  const model = step ? nested(data, 24) : data;
  const name = modelName(text(model, step ? 12 : 19) || text(model, step ? 8 : 21), num(model, step ? 1 : 3));
  const at = step ? (stamp(nested(data, 8)) ?? stamp(nested(data, 1))) : stamp(nested(nested(data, 9), 4));
  const usages: Fields[] = [];
  const usage = bytes(data, step ? 9 : 4);
  if (usage) usages.push(fields(usage));
  for (const retry of data.get(step ? 28 : 17) ?? []) if (retry instanceof Uint8Array) {
    const u = bytes(fields(retry), 2);
    if (u) usages.push(fields(u));
  }
  return usages.flatMap((u) => {
    const output = Math.max(num(u, 3), num(u, 9) + num(u, 10));
    const c = { at, model: MODEL_IDS[num(u, 1)] || name, input: num(u, 2), cached: num(u, 5), write: num(u, 4), output, reasoning: Math.min(output, num(u, 9)), keys: [11, 12, 7].map((k) => text(u, k)).filter(Boolean) };
    return c.input + c.cached + c.write + c.output ? [c] : [];
  });
}

/** Workspaces by conversation id, from the CLI's prompt history. */
export async function antigravityWorkspaces(conversations: string) {
  const out = new Map<string, string>();
  try {
    for (const line of (await readFile(join(dirname(conversations), "history.jsonl"), "utf8")).split("\n")) {
      try {
        const r = JSON.parse(line) as { conversationId?: string; workspace?: string };
        if (r.conversationId && r.workspace) out.set(r.conversationId, r.workspace);
      } catch {
        /* a torn line */
      }
    }
  } catch {
    /* no history */
  }
  return out;
}

const STRETCH = 5 * 60_000;

/** One conversation's records, its working stretches and what it says about itself. */
export function readAntigravity(path: string, workspace?: string): { records: UsageRecord[]; turns: TurnSpan[]; facts: Facts } {
  const session = basename(path, ".db");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=100");
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map((r) => r.name));
    const found: Candidate[] = [];
    const times: number[] = [];
    // Generations carry the whole context so far: one row at a time.
    const read = (sql: string, step: boolean) => {
      for (const row of db.prepare(sql).iterate() as Iterable<{ data: unknown }>) {
        if (!(row.data instanceof Uint8Array)) continue;
        try {
          for (const c of candidates(row.data, step)) {
            found.push(c);
            if (c.at) times.push(c.at);
          }
          if (step) {
            const at = stamp(nested(fields(row.data), 8)) ?? stamp(nested(fields(row.data), 1));
            if (at) times.push(at);
          }
        } catch {
          /* an undecodable row is skipped, not the conversation */
        }
      }
    };
    if (tables.has("steps")) read("SELECT metadata AS data FROM steps ORDER BY idx", true);
    if (tables.has("gen_metadata")) read("SELECT data FROM gen_metadata ORDER BY idx", false);
    // One usage seen as a step and as a generation: the records that share an id are one.
    const groups = new Map<string, Candidate>();
    const records: UsageRecord[] = [];
    const merged: Candidate[] = [];
    for (const c of found) {
      const same = c.keys.map((k) => groups.get(k)).find(Boolean);
      if (same) {
        same.input = Math.max(same.input, c.input);
        same.cached = Math.max(same.cached, c.cached);
        same.write = Math.max(same.write, c.write);
        same.output = Math.max(same.output, c.output);
        same.reasoning = Math.max(same.reasoning, c.reasoning);
        same.at ??= c.at;
        if (!same.model) same.model = c.model;
        for (const k of c.keys) if (!groups.has(k)) groups.set(k, same);
        continue;
      }
      const copy = { ...c };
      merged.push(copy);
      for (const k of c.keys) groups.set(k, copy);
    }
    times.sort((a, b) => a - b);
    const fallback = times[0] ?? Date.now();
    merged.forEach((c, i) =>
      records.push({
        at: c.at ?? fallback,
        model: c.model || "antigravity-unknown",
        tokens: { input: c.input, cachedInput: c.cached, cacheWrite: c.write, output: c.output, reasoning: c.reasoning },
        key: c.keys[0] ? `antigravity:${c.keys[0]}` : `antigravity:${session}:${i}`,
      }),
    );
    const turns: TurnSpan[] = [];
    for (const t of times) {
      const last = turns[turns.length - 1];
      if (last && t - last.end <= STRETCH) last.end = Math.max(last.end, t);
      else turns.push({ start: t, end: t });
    }
    return {
      records,
      turns: turns.filter((t) => t.end > t.start),
      facts: { session, ...(workspace ? { cwd: workspace } : {}), origin: "antigravity", ...(times.length ? { firstAt: times[0], lastAt: times[times.length - 1] } : {}) },
    };
  } finally {
    db.close();
  }
}
