import { afterEach, describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, Event, Session, Turn } from "@cadrega/contracts";
import { Database } from "./database";
import { FOLD_TEXT, foldEvents, type FoldState } from "./fold";

const cleanup: (() => void)[] = [];
afterEach(() => cleanup.splice(0).reverse().forEach((fn) => fn()));

const part = (seq: number, item: string, id: string, base: number, text: string, extra: Record<string, unknown> = {}) => ({
  seq,
  data: JSON.stringify({ type: "item.part", conversationId: "c", itemId: item, part: { id, kind: "input", format: "json" }, operation: "append", baseRevision: base, revision: base + 1, text, context: { turnId: "t" }, schemaVersion: 2, eventId: `e${seq}`, occurredAt: seq, ...extra }),
});
const start = (seq: number, item: string) => ({ seq, data: JSON.stringify({ type: "item.start", item: { id: item }, schemaVersion: 2, eventId: `e${seq}` }) });
const other = (seq: number, type: string, item: string) => ({ seq, data: JSON.stringify({ type, itemId: item, schemaVersion: 2, eventId: `e${seq}` }) });
const fresh = (): FoldState => ({ started: new Set(), spoken: new Set() });

describe("folding a turn's events", () => {
  it("merges a run of appends into its last event, keeping the part's first append", () => {
    const r = foldEvents([start(1, "i"), part(2, "i", "input", 0, '{"a'), part(3, "i", "input", 1, '":'), part(4, "i", "input", 2, " 1"), part(5, "i", "input", 3, "}")], fresh());
    expect(r.remove).toEqual([3, 4]);
    expect(r.rewrite).toHaveLength(1);
    expect(r.rewrite[0]!.seq).toBe(5);
    const merged = JSON.parse(r.rewrite[0]!.data);
    expect(merged).toMatchObject({ baseRevision: 1, revision: 4, text: '": 1}', eventId: "e5", occurredAt: 5 });
    // The last event's own fields, in their order.
    expect(Object.keys(merged)).toEqual(Object.keys(JSON.parse(part(5, "i", "input", 3, "}").data)));
  });

  it("leaves the appends before a part has text: a subagent's prompt is its first", () => {
    const r = foldEvents([start(1, "i"), part(2, "i", "input", 0, " "), part(3, "i", "input", 1, "\n"), part(4, "i", "input", 2, "go"), part(5, "i", "input", 3, " on"), part(6, "i", "input", 4, "!")], fresh());
    expect(r.remove).toEqual([5]);
    expect(r.rewrite.map((w) => w.seq)).toEqual([6]);
  });

  it("ends a run at anything else of its row, a revision that skips, another context, or its size", () => {
    const rows = [start(1, "i"), start(2, "j"), part(3, "i", "input", 0, "a"), part(4, "i", "input", 1, "b"), part(5, "j", "out", 0, "x"), part(6, "i", "input", 2, "c"), other(7, "item.update", "i"), part(8, "i", "input", 3, "d"), part(9, "i", "input", 4, "e"), part(10, "i", "input", 6, "g"), part(11, "i", "input", 7, "h"), part(12, "i", "input", 8, "k", { context: { turnId: "other" } })];
    const r = foldEvents(rows, fresh());
    // Another row in between does not end a run: 4 and 6 fold. The update ends it; the skipped
    // revision (5 to 6) ends the next; another context ends the last.
    expect(r.rewrite.map((w) => w.seq)).toEqual([6, 9, 11]);
    expect(r.remove).toEqual([4, 8, 10]);
    const big = "x".repeat(FOLD_TEXT - 1);
    const sized = foldEvents([start(1, "i"), part(2, "i", "input", 0, "a"), part(3, "i", "input", 1, big), part(4, "i", "input", 2, "yy"), part(5, "i", "input", 3, "z")], fresh());
    expect(sized.rewrite.map((w) => w.seq)).toEqual([5]);
    expect(sized.remove).toEqual([4]);
  });

  it("leaves rows the turn did not start, replaces, and legacy events", () => {
    expect(foldEvents([part(2, "old", "summary", 1, "a"), part(3, "old", "summary", 2, "b"), part(4, "old", "summary", 3, "c")], { started: new Set(), spoken: new Set(["old\0summary"]) }).remove).toEqual([]);
    const legacy = (seq: number, base: number) => ({ seq, data: part(seq, "i", "input", base, "x").data.replace(',"schemaVersion":2', "") });
    expect(foldEvents([start(1, "i"), part(2, "i", "input", 0, "a"), legacy(3, 1), legacy(4, 2)], fresh()).remove).toEqual([]);
    const replace = (seq: number, base: number, text: string) => ({ seq, data: part(seq, "i", "input", base, text).data.replace('"append"', '"replace"') });
    expect(foldEvents([start(1, "i"), part(2, "i", "input", 0, "a"), part(3, "i", "input", 1, "b"), replace(4, 2, "new"), part(5, "i", "input", 3, "c"), part(6, "i", "input", 4, "d")], fresh()).remove).toEqual([5]);
  });

  it("goes on across slices with what it saw", () => {
    const state = fresh();
    expect(foldEvents([start(1, "i"), part(2, "i", "input", 0, "a"), part(3, "i", "input", 1, "b")], state).remove).toEqual([]);
    expect(foldEvents([part(4, "i", "input", 2, "c"), part(5, "i", "input", 3, "d")], state).remove).toEqual([4]);
  });
});

// A whole turn written through the database, folded, and rebuilt: the projections are the ones
// the journal as written rebuilds to.
const conversation: Conversation = { id: "c", cwd: "/tmp", title: "Test", provider: "codex", model: "selected", state: "running", runId: "r", updatedAt: 1 };
const session: Session = { bindingId: "s", conversationId: "c", provider: "codex", providerInstanceId: "codex:default", workspace: "/tmp", generation: 1, nativeId: "native-session", runtimeSignature: "codex:app-server", model: "actual", lastTurnEndSeq: 0, legacy: false };
const turn: Omit<Turn, "startSeq" | "endSeq"> = { id: "t", conversationId: "c", runId: "r", selection: { provider: "codex", model: "selected", effort: "high", fast: false }, effectiveModel: null, workspace: "/tmp", providerInstanceId: "codex:default", sessionBindingId: null, sessionGeneration: null, status: "running", startedAt: 1, endedAt: null, native: {}, checkpoint: null, legacy: false };
const context = { turnId: "t", runId: "r", sessionBindingId: "s", sessionGeneration: 1 };
const item = (id: string, kind: "tool" | "assistant", title: string) =>
  ({ type: "item.start", context, item: { id, conversationId: "c", runId: "r", turnId: "t", provider: "codex", kind, title, text: "", status: "running", native: { itemId: `native-${id}` } } }) as Event;
const append = (itemId: string, id: string, kind: "input" | "output" | "text", revision: number, text: string) =>
  ({ type: "item.part", conversationId: "c", itemId, context, part: { id, kind, format: kind === "input" ? "json" : "text" }, operation: "append", baseRevision: revision - 1, revision, text }) as Event;

function written() {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-fold-"));
  const path = join(dir, "c.sqlite");
  const db = new Database(path);
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  cleanup.push(() => db.close());
  db.append([{ type: "conversation", conversation }, { type: "turn.started", conversationId: "c", turn }, { type: "session.bound", conversationId: "c", session, context }, item("tool", "tool", "Write"), item("say", "assistant", "Assistant")]);
  // A tool's input streamed a token at a time, its first tokens blank; the reply streaming
  // beside it; an update in the middle; then the output and the end.
  const input = [" ", "\n", '{"path"', ': "a.txt"', ', "content"', ': "ciao', " mondo", ' fluttuante"}'];
  input.forEach((text, i) => db.append([append("tool", "input", "input", i + 1, text)]));
  "Sto scrivendo il file richiesto adesso".split(" ").forEach((word, i) => db.append([append("say", "body", "text", i + 1, (i ? " " : "") + word)]));
  db.append([{ type: "item.update", conversationId: "c", itemId: "tool", context, patch: { activity: { kind: "command", command: "write a.txt" } } } as Event]);
  ["ok", " 12 bytes", " scritti"].forEach((text, i) => db.append([append("tool", "output", "output", i + 1, text)]));
  db.append([{ type: "item.complete", conversationId: "c", itemId: "tool", context, status: "completed" } as Event, { type: "item.complete", conversationId: "c", itemId: "say", context, status: "completed" } as Event]);
  db.append([{ type: "turn.completed", conversationId: "c", context, turnId: "t", status: "completed", endedAt: 200 } as Event]);
  return { db, path };
}
/** Every row a rebuild writes, table by table, in order. */
function projections(path: string) {
  const raw = new DatabaseSync(path, { readOnly: true });
  const tables = raw
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('events','journal_folds','sqlite_sequence','event_ingress') AND name NOT LIKE 'item_search%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
  const dump = Object.fromEntries(tables.map((table) => [table, raw.prepare(`SELECT * FROM "${table}" ORDER BY 1,2`).all()]));
  dump.search = raw.prepare("SELECT rowid FROM item_search WHERE item_search MATCH 'fluttuante' ORDER BY rowid").all();
  raw.close();
  return dump;
}
const count = (path: string) => {
  const raw = new DatabaseSync(path, { readOnly: true });
  const n = Number(raw.prepare("SELECT count(*) AS n FROM events").get()!.n);
  raw.close();
  return n;
};

describe("the folded journal", () => {
  it("rebuilds to the same rows with fewer events, and folds once", () => {
    const { db, path } = written();
    db.rebuild();
    const before = projections(path);
    const page = db.page("c");
    const events = count(path);
    let result = db.foldJournal(1000);
    expect(result).toMatchObject({ turns: 1, more: false });
    expect(result.removed).toBeGreaterThan(0);
    expect(count(path)).toBe(events - result.removed);
    db.rebuild();
    expect(projections(path)).toEqual(before);
    expect(db.page("c")).toEqual(page);
    result = db.foldJournal(1000);
    expect(result).toEqual({ removed: 0, turns: 0, more: false });
  });

  it("leaves running turns, waits while events are being admitted, and goes slice by slice", () => {
    const { db, path } = written();
    db.append([{ type: "turn.started", conversationId: "c", turn: { ...turn, id: "t2", runId: "r2" } }]);
    const raw = new DatabaseSync(path);
    raw.prepare("INSERT INTO event_ingress(event_id,data) VALUES('x','{}')").run();
    expect(db.foldJournal(1000)).toEqual({ removed: 0, turns: 0, more: false });
    raw.prepare("DELETE FROM event_ingress").run();
    raw.close();
    // Three events a slice: the turn folds over several slices, the running one stays.
    const result = db.foldJournal(1000, 3);
    expect(result.turns).toBe(1);
    expect(result.removed).toBeGreaterThan(0);
    const check = new DatabaseSync(path, { readOnly: true });
    expect(check.prepare("SELECT turn_id FROM journal_folds").all().map((r) => r.turn_id)).toEqual(["t"]);
    check.close();
  });
});
