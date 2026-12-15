// Exports one journaled run as a replay file for the diagnostic provider
// (CADREGA_REPLAY). Read-only on the source database. Item ids get a suffix so
// the same run can be replayed into a fresh database more than once.
// Usage: node scripts/export-replay.mjs <db> <runId> <out.json> [suffix]
import { DatabaseSync } from "node:sqlite";
import { writeFile } from "node:fs/promises";
const [dbPath, runId, out, suffix = "replay"] = process.argv.slice(2);
if (!dbPath || !runId || !out) throw new Error("usage: export-replay.mjs <db> <runId> <out.json> [suffix]");
const db = new DatabaseSync(dbPath, { readOnly: true });
const range = db.prepare("SELECT conversation_id c, min(seq) s0, max(seq) s1 FROM items WHERE run_id=?").get(runId);
if (!range?.c) throw new Error("run not found");
const rows = db.prepare("SELECT seq,data FROM events WHERE conversation_id=? AND seq BETWEEN ? AND ? ORDER BY seq").all(range.c, range.s0, range.s1);
const keep = new Set(["item.start", "item.delta", "item.part", "item.update", "item.complete", "turn.phase"]);
const id = (value) => (typeof value === "string" ? `${value}:${suffix}` : value);
// Every identity that names an item moves with it: lanes, activations, parents.
const detail = (d) => ({
  ...d,
  ...(d.parentItemId ? { parentItemId: id(d.parentItemId) } : {}),
  ...(d.agent
    ? { agent: { ...d.agent, id: id(d.agent.id), activationId: id(d.agent.activationId), parentAgentId: id(d.agent.parentAgentId) } }
    : {}),
  ...(d.activity?.agentId || d.activity?.activationId
    ? { activity: { ...d.activity, agentId: id(d.activity.agentId), activationId: id(d.activity.activationId) } }
    : {}),
});
let first = null;
const events = [];
for (const row of rows) {
  const e = JSON.parse(row.data);
  if (!keep.has(e.type) || e.context?.runId !== runId) continue;
  first ??= e.occurredAt ?? 0;
  const at = Math.max(0, (e.occurredAt ?? first) - first);
  const { context: _c, ...rest } = e;
  if (e.type === "item.start") events.push({ ...rest, at, item: { ...detail(e.item), id: id(e.item.id) } });
  else events.push({ ...rest, at, ...(e.itemId ? { itemId: id(e.itemId) } : {}), ...(e.patch ? { patch: detail(e.patch) } : {}) });
}
await writeFile(out, JSON.stringify(events));
const items = events.filter((e) => e.type === "item.start");
console.log(JSON.stringify({
  runId, conversationId: range.c, events: events.length, items: items.length,
  childItems: items.filter((e) => e.item.agent).length,
  durationMs: events.at(-1)?.at ?? 0,
  bytes: Buffer.byteLength(JSON.stringify(events)),
}));
