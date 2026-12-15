import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { Database } from "./database";
import { Storage } from "./client";
import { composeBridge } from "../../core/src/session-bridge";
import type { Conversation, ForkOperation, ItemDetail, ItemKind, Session, Turn } from "@cadrega/contracts";

const databases: Database[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.close()));
const chat = (id: string, extra: Partial<Conversation> = {}): Conversation => ({
  id, cwd: "/work/" + id, title: "Chat " + id, provider: "codex", model: "", state: "idle", runId: null, updatedAt: 1, ...extra,
});
function open(...ids: string[]) {
  const db = new Database(":memory:");
  databases.push(db);
  db.append(ids.map((id) => ({ type: "conversation" as const, conversation: chat(id) })));
  return db;
}
type Row = {
  id: string; kind: ItemKind; text: string; scope?: string; createdAt?: number; chats?: { id: string; title: string }[];
  title?: string; responsePhase?: "final" | "commentary"; parentItemId?: string; failed?: boolean;
  botMessage?: ItemDetail["botMessage"]; activity?: ItemDetail["activity"];
};
/** A finished turn with these records, its native point confirmed. */
function turn(db: Database, cid: string, id: string, rows: Row[], status: "completed" | "failed" | "running" = "completed") {
  const session: Session = db.session(cid, "codex", "/w") ?? {
    bindingId: cid + "-binding", conversationId: cid, provider: "codex", providerInstanceId: "codex:default", workspace: "/w",
    generation: 1, nativeId: cid + "-native", model: null, runtimeSignature: "test", lastTurnEndSeq: 0, legacy: false,
  };
  const context = { turnId: id, runId: id, sessionBindingId: session.bindingId, sessionGeneration: 1 };
  const t: Omit<Turn, "startSeq" | "endSeq"> = {
    id, conversationId: cid, runId: id, selection: { provider: "codex", providerInstanceId: "codex:default", model: "gpt", effort: "", fast: false },
    effectiveModel: null, workspace: "/w", providerInstanceId: "codex:default", sessionBindingId: null, sessionGeneration: null,
    status: "running", startedAt: 1, endedAt: null, native: {}, checkpoint: null, legacy: false,
  };
  db.append([
    { type: "turn.started", conversationId: cid, turn: t },
    { type: "session.bound", conversationId: cid, session, context },
    { type: "turn.native", conversationId: cid, turnId: id, native: { sessionId: session.nativeId }, checkpoint: { kind: "codex-turn", id: id + "-point" }, context },
    ...rows.flatMap((row) => [
      {
        type: "item.start" as const,
        context,
        item: {
          id: row.id, conversationId: cid, runId: id, turnId: id, provider: "codex" as const, kind: row.kind, status: "running" as const, title: row.title ?? row.kind, text: row.text,
          ...(row.botMessage ? { botMessage: row.botMessage } : {}),
          ...(row.activity ? { activity: row.activity } : {}),
          ...(row.responsePhase ? { responsePhase: row.responsePhase } : {}),
          ...(row.parentItemId ? { parentItemId: row.parentItemId } : {}),
          ...(row.scope ? { agent: { id: row.scope } } : {}),
          ...(row.createdAt ? { createdAt: row.createdAt } : {}),
          ...(row.chats ? { chats: row.chats } : {}),
        },
      },
      { type: "item.complete" as const, conversationId: cid, itemId: row.id, status: row.failed ? "failed" as const : "completed" as const, context },
    ]),
    ...(status === "running" ? [] : [{
      type: "turn.completed" as const, conversationId: cid, turnId: id, status, endedAt: 2, context,
      ...(status === "failed" ? { failure: { class: "provider" as const, evidence: "text" as const, retryable: false, message: "provider failed" } } : {}),
    }]),
  ]);
}
function fork(db: Database, cid: string, turnId: string, share = true) {
  const point = db.forkPoint(cid, turnId, "current"),
    id = randomUUID();
  const op: ForkOperation = {
    id, sourceConversationId: cid, sourceTurnId: turnId, cutoff: point.turn.endSeq!, mode: "current", checkpoint: point.checkpoint, branch: null,
    worktree: "/w", phase: "preparing", seeds: point.seeds, updatedAt: 3, conversation: { ...chat(id + "-child"), title: `Chat ${cid} (fork) (fork) (fork)`, forkOperationId: id },
  };
  db.append([{ type: "fork.updated", conversationId: op.conversation.id, operation: op }]);
  return db.forkHistory(op, Infinity, share).conversation.id;
}
const search = (db: Database, cid: string, query: string, options = {}, limit = 10, offset = 0) =>
  db.history(cid, "search", query, "", offset, limit, 0, undefined, "", options) as any[];
const show = (db: Database, cid: string, options = {}, limit = 10, offset = 0, item = "") =>
  db.history(cid, "show", "", item, offset, limit, 0, undefined, "", options) as any[];

it("reads a row's text through an index, so a snippet never scans the table", () => {
  const db = open("a");
  const plan = (db as any).db.prepare("EXPLAIN QUERY PLAN SELECT ord,text FROM items WHERE ord=5").all();
  expect(plan[0].detail).toContain("items_ord");
});
it("searches all the words anywhere, the exact phrase, any word, and prefixes", () => {
  const db = open("a");
  turn(db, "a", "T", [
    { id: "one", kind: "assistant", text: "il contratto di noleggio di ATLAS" },
    { id: "two", kind: "assistant", text: "noleggio breve, senza contratti" },
    { id: "three", kind: "assistant", text: "ATLAS fattura il noleggio" },
  ]);
  const ids = (query: string, options = {}) => search(db, "a", query, options).map((r) => r.id);
  expect(ids("noleggio atlas")).toEqual(["three", "one"]);
  expect(ids("noleggio contratt*")).toEqual(["two", "one"]);
  expect(ids('"di noleggio"')).toEqual(["one"]);
  expect(ids("noleggio di", { match: "phrase" })).toEqual(["one"]);
  expect(ids("atlas noleggio", { match: "phrase" })).toEqual([]);
  expect(ids("fattura contratto", { match: "any" })).toEqual(["three", "one"]);
  // What a person types is words, never the index's own syntax.
  expect(ids('NOT "or" noleggio AND')).toEqual([]);
  expect(() => search(db, "a", '""')).toThrow(/at least one word/);
});
it("gives a listing's time and turn, filters by kind, by turn and to the dialog alone", () => {
  const db = open("a");
  turn(db, "a", "T1", [
    { id: "ask", kind: "user", text: "domanda", createdAt: 1234 },
    { id: "think", kind: "reasoning", text: "ragiono" },
    { id: "tool", kind: "tool", text: "ls" },
    { id: "lane", kind: "assistant", text: "subagente", scope: "agent-1" },
    { id: "answer", kind: "assistant", text: "risposta" },
  ]);
  turn(db, "a", "T2", [{ id: "ask2", kind: "user", text: "seconda" }]);
  expect(show(db, "a").map((r) => r.id)).toEqual(["ask2", "answer", "lane", "tool", "think", "ask"]);
  expect(show(db, "a", {}, 2).map((r) => r.id)).toEqual(["ask2", "answer"]);
  expect(show(db, "a", { oldest: true }, 2).map((r) => r.id)).toEqual(["ask", "think"]);
  expect(show(db, "a", { oldest: true }, 2, 2).map((r) => r.id)).toEqual(["tool", "lane"]);
  expect(show(db, "a", { dialog: true }).map((r) => r.id)).toEqual(["ask2", "answer", "ask"]);
  expect(show(db, "a", { kinds: ["tool", "reasoning"] }).map((r) => r.id)).toEqual(["tool", "think"]);
  expect(show(db, "a", { turn: "T2" }).map((r) => r.id)).toEqual(["ask2"]);
  expect(search(db, "a", "domanda", { dialog: true }).map((r) => r.id)).toEqual(["ask"]);
  expect(search(db, "a", "ragiono", { dialog: true })).toEqual([]);
  expect(show(db, "a", { dialog: true }).at(-1)).toMatchObject({ id: "ask", at: 1234, turnId: "T1", excerpt: "domanda", attachments: [] });
  expect(() => show(db, "a", { turn: "nope" })).toThrow("Unknown turn");
});
it("reads the records around one, in order, with the same filters", () => {
  const db = open("a");
  turn(db, "a", "T", ["r1", "r2", "r3", "r4", "r5"].map((id) => ({ id, kind: "assistant" as const, text: id + " testo" })));
  expect(show(db, "a", { around: 1 }, 10, 0, "r3").map((r) => r.id)).toEqual(["r2", "r3", "r4"]);
  expect(show(db, "a", { around: 9 }, 10, 0, "r1").map((r) => r.id)).toEqual(["r1", "r2", "r3", "r4", "r5"]);
  expect(() => show(db, "a", { around: 1 }, 10, 0, "gone")).toThrow("History item not found");
});
it("lists a chat's turns by what was asked and answered, own and inherited, through its cut", () => {
  const db = open("a");
  turn(db, "a", "T1", [
    { id: "ask1", kind: "user", text: "prima domanda" },
    { id: "lane", kind: "assistant", text: "subagente", scope: "agent-1" },
    { id: "mid", kind: "assistant", text: "provvisoria" },
    { id: "end", kind: "assistant", text: "x".repeat(400) },
  ]);
  turn(db, "a", "T2", [{ id: "ask2", kind: "user", text: "seconda domanda" }]);
  const table = (cid: string, oldest = false, limit = 10, offset = 0) =>
    db.history(cid, "turns", "", "", offset, limit, 0, undefined, "", { oldest }) as any[];
  const [latest, first] = table("a");
  expect(latest).toMatchObject({ id: "T2", status: "completed", ask: "seconda domanda", provider: "codex", model: "gpt" });
  expect(latest.answer).toBeUndefined();
  expect(first).toMatchObject({ id: "T1", ask: "prima domanda" });
  expect(first.answer).toHaveLength(280);
  expect(table("a", true, 1).map((t) => t.id)).toEqual(["T1"]);
  expect(table("a", false, 1, 1).map((t) => t.id)).toEqual(["T1"]);
  const child = fork(db, "a", "T1");
  turn(db, child, "C1", [{ id: "ask3", kind: "user", text: "nel fork" }]);
  expect(table(child).map((t) => [t.id, t.ask])).toEqual([["C1", "nel fork"], ["T1", "prima domanda"]]);
});
it("searches every chat: once per text however many forks copied it, without deleted Bots, saying which chat", () => {
  const db = open("a", "b");
  db.append([{ type: "conversation", conversation: chat("gone", { botDeletedAt: 5 }) }]);
  turn(db, "a", "T1", [{ id: "a1", kind: "assistant", text: "il budget del progetto" }]);
  turn(db, "b", "T2", [{ id: "b1", kind: "assistant", text: "un altro budget" }]);
  turn(db, "gone", "T3", [{ id: "g1", kind: "assistant", text: "budget del Bot eliminato" }]);
  // An old fork holds a copy of a's record under another id; a new one reads a's own.
  const copied = fork(db, "a", "T1", false),
    shared = fork(db, "a", "T1");
  const hits = search(db, "b", "budget", { across: "all" });
  // The copy is newer than b's record, and stands for the original.
  expect(hits.map((r) => r.chat)).toEqual([copied, "b"]);
  expect(hits[1]).toMatchObject({ id: "b1", chatTitle: "Chat b", excerpt: "un altro budget" });
  expect(hits[0].chatTitle).toBe("Chat a (fork ×3)");
  // These chats only, a fork through its base: the same record once.
  expect(search(db, "b", "budget", { across: ["b", shared] }).map((r) => [r.chat, r.id])).toEqual([["b", "b1"], [shared, "a1"]]);
  expect(search(db, "b", "budget", { across: ["b"] }).map((r) => r.id)).toEqual(["b1"]);
  expect(search(db, "b", "budget", { across: "all" }, 1, 1).map((r) => r.chat)).toEqual(["b"]);
  // Another chat alone, by what a reader of it sees.
  expect(db.history("b", "search", "budget", "", 0, 10, 0, undefined, "", { chat: shared })).toMatchObject([{ id: "a1" }]);
  expect(db.history("b", "stats", "", "", 0, 10, 0, undefined, "", { chat: "a" })).toMatchObject({ items: 1 });
});
it("lists chats by last activity, filtered by words, without deleted Bots", () => {
  const db = open("a");
  db.append([
    { type: "conversation", conversation: chat("b", { title: "Preventivo ATLAS", updatedAt: 5, cwd: "/work/orione" }) },
    { type: "conversation", conversation: chat("c", { title: "Altro", updatedAt: 9 }) },
    { type: "conversation", conversation: chat("gone", { botDeletedAt: 5, updatedAt: 20 }) },
  ]);
  turn(db, "b", "T", [{ id: "x", kind: "assistant", text: "x" }]);
  const child = fork(db, "b", "T");
  const table = (query: string, across: "all" | string[] = "all", limit = 10, offset = 0) =>
    db.history("a", "chats", query, "", offset, limit, 0, undefined, "", { across }) as any[];
  expect(table("").map((c) => c.id).slice(0, 2)).toEqual(["c", "b"]);
  expect(table("").map((c) => c.id).sort()).toEqual(["a", "b", "c", child].sort());
  expect(table("atlas orione").map((c) => c.id)).toEqual(["b"]);
  expect(table("", ["a", "c"]).map((c) => c.id)).toEqual(["c", "a"]);
  expect(table("", "all", 1, 1)).toHaveLength(1);
  const rows = table("");
  expect(rows.find((c) => c.id === "a")).toMatchObject({ self: true, cwd: "/work/a", provider: "codex" });
  expect(rows.find((c) => c.id === child)).toMatchObject({ forkOf: "b", title: "Chat b (fork ×3)" });
});
it("knows the chats a conversation's messages attach, as far as a fork still shows those messages", () => {
  const db = open("a", "b", "c");
  expect(db.attachedChats("a")).toEqual([]);
  turn(db, "a", "T1", [{ id: "plain", kind: "user", text: "niente" }]);
  turn(db, "a", "T2", [{ id: "with", kind: "user", text: "leggi", chats: [{ id: "b", title: "Chat b" }, { id: "c", title: "Chat c" }] }]);
  expect(db.attachedChats("a")).toEqual(["b", "c"]);
  expect(db.attachedChats(fork(db, "a", "T2"))).toEqual(["b", "c"]);
  expect(db.attachedChats(fork(db, "a", "T1"))).toEqual([]);
  expect(db.attachedChats(fork(db, "a", "T2", false))).toEqual(["b", "c"]);
  db.rebuild();
  expect(db.attachedChats("a")).toEqual(["b", "c"]);
  expect(db.page("a").items.at(-1)!.chats).toEqual([{ id: "b", title: "Chat b" }, { id: "c", title: "Chat c" }]);
});
it("records which chat a read came from, and no read for a table of chats or turns", () => {
  const db = open("a", "b");
  turn(db, "b", "T", [{ id: "b1", kind: "assistant", text: "segreto di b" }]);
  const session: Session = {
    bindingId: "a-binding", conversationId: "a", provider: "codex", providerInstanceId: "codex:default", workspace: "/w",
    generation: 1, nativeId: "a-native", model: null, runtimeSignature: "test", lastTurnEndSeq: 0, legacy: false,
  };
  const t = { id: "R", conversationId: "a", runId: "R", selection: { provider: "codex" as const, providerInstanceId: "codex:default", model: "", effort: "", fast: false }, effectiveModel: null, workspace: "/w", providerInstanceId: "codex:default", sessionBindingId: null, sessionGeneration: null, status: "running" as const, startedAt: 1, endedAt: null, native: {}, checkpoint: null, legacy: false };
  const context = { turnId: "R", runId: "R", sessionBindingId: session.bindingId, sessionGeneration: 1 };
  db.append([
    { type: "turn.started", conversationId: "a", turn: t },
    { type: "session.bound", conversationId: "a", session, context },
  ]);
  const access = { runId: "R", turnId: "R", sessionBindingId: session.bindingId };
  db.history("a", "show", "", "", 0, 10, 0, access, "", { chat: "b" });
  db.history("a", "search", "segreto", "", 0, 10, 0, access, "", { across: "all" });
  db.history("a", "show", "", "b1", 0, 10, 0, access, "", { chat: "b" });
  db.history("a", "chats", "", "", 0, 10, 0, access, "", { across: "all" });
  db.history("a", "turns", "", "", 0, 10, 0, access, "", { chat: "b" });
  const reads = db.reads(session.bindingId).map((event: any) => [event.action, event.reads.map((r: any) => [r.chatId, r.itemId, r.kind])]);
  expect(reads).toEqual([
    ["show", [["b", "b1", "excerpt"]]],
    ["search", [["b", "b1", "excerpt"]]],
    ["show", [["b", "b1", "content"]]],
    ["chats", []],
    ["turns", []],
  ]);
});

describe("what a provider session reads", () => {
  const key = "sk-" + "abcdefghijklmnopqrstuvwxyz123456";
  const read = (db: Database, cid: string, action: string, query = "", item = "", part = "", extra = {}, offset = 0) =>
    db.history(cid, action, query, item, offset, 10, 0, undefined, part, { scrub: true, ...extra }) as any;
  it("masks keys everywhere it can read them, and the app still shows its person the original", () => {
    const db = open("a", "b");
    db.append([{ type: "conversation", conversation: chat("b", { title: `ask about ${key}` }) }]);
    turn(db, "b", "T", [
      { id: "ask", kind: "user", text: `la chiave è ${key}, usala per il contratto` },
      { id: "answer", kind: "assistant", text: "fatto" },
    ]);
    db.append([{ type: "item.part", conversationId: "b", itemId: "answer", part: { id: "out", kind: "text", format: "text", label: key }, operation: "replace", baseRevision: 0, revision: 1, text: `stampato ${key}` }]);
    const everything = JSON.stringify([
      read(db, "a", "show", "", "", "", { chat: "b" }),
      read(db, "a", "show", "", "ask", "", { chat: "b" }),
      read(db, "a", "show", "", "answer", "out", { chat: "b" }),
      read(db, "a", "show", "", "answer", "", { chat: "b" }),
      read(db, "a", "show", "", "ask", "", { chat: "b", around: 1 }),
      read(db, "a", "search", "contratto", "", "", { chat: "b" }),
      read(db, "a", "search", "contratto", "", "", { across: "all" }),
      read(db, "a", "turns", "", "", "", { chat: "b" }),
      read(db, "a", "chats", "", "", "", { across: "all" }),
    ]);
    expect(everything).not.toContain("abcdefghijklmnop");
    expect(everything).toContain("[REDACTED_API_KEY]");
    expect(read(db, "a", "search", "contratto", "", "", { chat: "b" })[0].excerpt).toBe("la chiave è [REDACTED_API_KEY], usala per il contratto");
    // The person's own view, and the journal, keep the words as they were.
    expect(db.history("b", "show", "", "ask")).toMatchObject({ text: `la chiave è ${key}, usala per il contratto` });
    expect(db.page("b").items[0]!.text).toContain(key);
  });
  it("never shows half a key where a window cuts the text: a page, a listing, a search, a turn", () => {
    const db = open("a");
    const before = (n: number) => "x ".repeat(Math.floor(n / 2)).padEnd(n, " ");
    turn(db, "a", "T", [
      { id: "page", kind: "assistant", text: `${before(16_370)}${key} fine` },
      { id: "list", kind: "assistant", text: `${before(2_030)}${key}` },
      { id: "head", kind: "user", text: `${before(270)}${key}` },
      { id: "hit", kind: "assistant", text: `parola ${"y ".repeat(35)}${key} parola` },
    ]);
    const first = read(db, "a", "show", "", "page");
    const second = read(db, "a", "show", "", "page", "", {}, first.nextOffset);
    expect(first.text + second.text).toBe(`${before(16_370)}[REDACTED_API_KEY] fine`);
    expect(first.length).toBe(Array.from(first.text + second.text).length);
    expect(second.nextOffset).toBeNull();
    const rows = read(db, "a", "show");
    expect(rows.find((r: any) => r.id === "list").excerpt).toHaveLength(2048);
    expect(rows.find((r: any) => r.id === "list").excerpt).not.toMatch(/abcdef|tuvwxyz/);
    expect((db.history("a", "turns", "", "", 0, 10, 0, undefined, "", { scrub: true }) as any[])[0].ask).not.toMatch(/abcdef|sk-/);
    expect(read(db, "a", "search", "parola")[0].excerpt).not.toMatch(/abcdef|tuvwxyz/);
  });
  it("masks a version too: a row changed after a fork's cut", () => {
    const db = open("a");
    turn(db, "a", "T", [{ id: "row", kind: "assistant", text: `vecchia ${key}` }]);
    const child = fork(db, "a", "T");
    db.append([{ type: "item.part", conversationId: "a", itemId: "row", part: { id: "body", kind: "text", format: "text" }, operation: "replace", baseRevision: 0, revision: 1, text: "nuova" }]);
    expect((db as any).db.prepare("SELECT count(*) AS n FROM item_versions").get().n).toBe(1);
    expect(read(db, child, "search", "vecchia")[0].excerpt).toBe("vecchia [REDACTED_API_KEY]");
    expect(read(db, child, "show", "", "row").text).toBe("vecchia [REDACTED_API_KEY]");
    expect(read(db, "a", "show", "", "row").text).toBe("nuova");
  });
});

it("exposes history and continuity lookups through the worker and rejects empty searches before transport", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-history-"));
  const file = join(dir, "history.sqlite");
  const worker = join(dir, "worker.cjs");
  try {
    await build({ entryPoints: ["packages/persistence/src/worker.ts"], outfile: worker, bundle: true, platform: "node" });
    const db = new Database(file);
    try {
      db.append([{ type: "conversation", conversation: chat("a") }]);
      turn(db, "a", "t", [
        { id: "request", kind: "user", title: "You", text: "Fai A" },
        { id: "correction", kind: "user", title: "Steer", text: "Annulla A e fai B" },
        { id: "compact", kind: "tool", text: "", activity: { kind: "compaction" } },
        { id: "answer", kind: "assistant", text: "→" },
      ]);
    } finally { db.close(); }
    const storage = new Storage(file, worker);
    try {
      for (const query of ["", '""', "*"]) {
        await expect(storage.history("a", "search", query)).rejects.toMatchObject({ code: "INVALID_SEARCH_QUERY" });
      }
      await expect(storage.history("a", "search", "→")).resolves.toMatchObject([{ id: "answer", by: "literal" }]);
      await expect(storage.bridgeDigest("a", 0)).resolves.toMatchObject({
        total: 1, turns: [{ totalInputs: 2, inputs: [{ head: "Fai A" }, { head: "Annulla A e fai B" }], answer: { head: "→" } }],
      });
      await expect(storage.hasTurnCompaction("a", "t")).resolves.toBe(true);
      await expect(storage.answerByRun("a", "t")).resolves.toMatchObject({ itemId: "answer", text: "→" });
    } finally { await storage.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("detects only root compactions visible through a fork's cut, including frozen versions", () => {
  const db = open("a", "b");
  const compact = (id: string): Row => ({ id, kind: "tool", text: "", activity: { kind: "compaction" } });
  turn(db, "a", "nested", [
    { ...compact("agent"), scope: "sub" }, { ...compact("child"), parentItemId: "agent" },
  ]);
  turn(db, "a", "root", [compact("compact")]);
  const child = fork(db, "a", "root");
  turn(db, "a", "later", [compact("new")]);
  expect(db.hasTurnCompaction("a", "nested")).toBe(false);
  expect(db.hasTurnCompaction("a", "root")).toBe(true);
  expect(db.hasTurnCompaction("b", "root")).toBe(false);
  expect(db.hasTurnCompaction(child, "later")).toBe(false);
  db.append([{ type: "item.update", conversationId: "a", itemId: "compact", patch: { activity: { kind: "tool" } } }]);
  expect(db.hasTurnCompaction("a", "root")).toBe(false);
  expect(db.hasTurnCompaction(child, "root")).toBe(true);
});

describe("punctuation in history searches", () => {
  it("finds the literal itself, even far from an earlier FTS hit, in each scope", () => {
    const db = open("a", "b");
    const text = "home " + "x ".repeat(2000) + "→ -> => :: 🙂 $HOME foo::bar C++ a→b #123";
    turn(db, "a", "T", [
      { id: "exact", kind: "assistant", text },
      { id: "other", kind: "assistant", text: "home foo bar C a b 123" },
    ]);
    for (const token of ["→", "->", "=>", '"→"', "::", "🙂", "$HOME", "foo::bar", "C++", "a→b", "#123"]) {
      for (const options of [{}, { scrub: true }, { match: "phrase" }, { across: ["a", "b"] }, { across: "all" }]) {
        const rows = search(db, "a", token, options, 1);
        expect(rows.map((row) => row.id), token).toEqual(["exact"]);
        expect(rows[0].excerpt).toContain(token.replaceAll('"', ""));
        if (!/[a-z0-9]/i.test(token)) expect(rows[0].by).toBe("literal");
      }
    }
    expect(search(db, "a", "→ 🙂")).toHaveLength(1);
    expect(search(db, "a", "→ !")).toEqual([]);
    expect(search(db, "a", "home →", { dialog: true })).toHaveLength(1);
    expect(search(db, "a", "→", { kinds: ["tool"] })).toEqual([]);
    expect(search(db, "a", "$HOME", { ranked: [{ chat: "a", id: "other", by: "words" }], partial: true })).toEqual([]);
    expect(search(db, "a", "$HOME", { ranked: [{ chat: "a", id: "exact", by: "words" }] })[0].excerpt).toContain("$HOME");
    for (const query of ["", " ", '""', "*"]) expect(() => search(db, "a", query)).toThrow(/word or symbol/);
  });

  it("caps --all before matching text and reports a partial scan even if nothing matched", () => {
    const db = open("a", "b");
    (db as any).db.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<20001)
      INSERT INTO items(id,conversation_id,run_id,kind,title,text,status,provider,ord,seq)
      SELECT 'm'||i,CASE WHEN i%2 THEN 'a' ELSE 'b' END,'r','assistant','',
        CASE i WHEN 1 THEN '→🙂' WHEN 20001 THEN '→' ELSE '' END,'completed','codex',i,i FROM n`);
    for (const across of ["all", ["a", "b"]]) {
      expect(search(db, "a", "→", { across })).toMatchObject([{ id: "m20001", by: "literal", scanned: 20000, partial: true }]);
      expect(search(db, "a", "🙂", { across })).toEqual({ rows: [], by: "literal", scanned: 20000, partial: true });
    }
    expect(search(db, "a", "🙂")).toMatchObject([{ id: "m1" }]);
    // Exactly 20,000 positions is exhaustive, even with no matches.
    (db as any).db.exec("DELETE FROM items WHERE id='m1'");
    for (const across of ["all", ["a", "b"]]) expect(search(db, "a", "🙂", { across })).toEqual([]);
  });

  it("bounds rare --kind scans by physical rows and stops at five distinct notices", () => {
    const db = open("a", "b");
    db.append([{ type: "conversation", conversation: chat("deleted", { botDeletedAt: 5 }) }]);
    turn(db, "a", "early", [{ id: "early-notice", kind: "notice", text: "→early" }]);
    (db as any).db.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<25008)
      INSERT INTO items(id,conversation_id,run_id,kind,title,text,status,provider,ord,seq)
      SELECT 'm'||i,CASE WHEN i=25008 THEN 'deleted' WHEN i%2 THEN 'a' ELSE 'b' END,'r',
        CASE WHEN i BETWEEN 2 AND 25001 THEN 'tool' ELSE 'notice' END,'',
        CASE WHEN i=1 THEN '→🙂' WHEN i=25007 THEN '→25006' ELSE '→'||i END,'completed','codex',100+i,100+i FROM n`);
    for (const across of ["all", ["a", "b", "deleted"]]) {
      const options = { across, kinds: ["notice"] };
      const start = performance.now();
      const hits = search(db, "a", "→", options, 5);
      expect(performance.now() - start).toBeLessThan(200);
      expect(hits.map(hit => hit.id)).toEqual(["m25007", "m25005", "m25004", "m25003", "m25002"]);
      expect(hits.every(hit => !hit.partial && !hit.scanned)).toBe(true);
      expect(search(db, "a", "→", options, 2, 3)).toEqual(hits.slice(3));
      const partial = search(db, "a", "→", options, 6);
      expect(partial.map(hit => hit.id)).toEqual(hits.map(hit => hit.id));
      expect(partial.every(hit => hit.partial && hit.scanned === 20000)).toBe(true);
      expect(search(db, "a", "🙂", options)).toEqual({ rows: [], by: "literal", scanned: 20000, partial: true });
      expect(search(db, "a", "→", { ...options, turn: "early" })).toMatchObject([{ id: "early-notice" }]);
    }
    // Narrowing the scope to one of the chats exhausts its rows before the cap.
    expect(search(db, "a", "🙂", { across: ["a"], kinds: ["notice"] })).toMatchObject([{ id: "m1" }]);
  });

  it("merges the visible versions of restricted chats and skips deleted Bots", () => {
    const db = open("a", "b");
    db.append([{ type: "conversation", conversation: chat("gone", { botDeletedAt: 1 }) }]);
    turn(db, "a", "t", [{ id: "old", kind: "notice", text: "→before" }]);
    const child = fork(db, "a", "t");
    db.append([{ type: "item.part", conversationId: "a", itemId: "old", part: { id: "body", kind: "text", format: "text" }, operation: "replace", baseRevision: 0, revision: 1, text: "after" }]);
    turn(db, "b", "new", [{ id: "recent", kind: "notice", text: "→recent" }]);
    turn(db, "gone", "deleted", [{ id: "secret", kind: "notice", text: "→secret" }]);
    expect(search(db, "a", "→", { across: ["a", child, "b", "gone"] })).toMatchObject([
      { id: "recent", chat: "b" }, { id: "old", chat: child, excerpt: "→before" },
    ]);
    expect(search(db, "a", "→", { across: "all" })).toMatchObject([{ id: "recent", chat: "b" }]);
  });
});

describe("turns and the read-only bridge", () => {
  const person = (id: string, text: string, title = "You"): Row => ({ id, kind: "user", title, text });
  const report = (id: string, title: string, text: string, peer: string, kind?: NonNullable<Row["botMessage"]>["kind"]): Row => ({
    id, kind: "user", title, text, botMessage: { direction: "in", peers: [peer], text, hop: 0, kind },
  });
  const child = (id: string, text: string) => report(id, "Team " + id, text, id, "answer");
  const bridge = (db: Database, cid = "a") => {
    const digest = db.bridgeDigest(cid, 0);
    return composeBridge({ priorTurns: digest.total, historyOn: true, knownThrough: 0, digest, timeZone: "Europe/Rome" });
  };
  it.each([
    [person("A1", "Fai A"), person("A2", "Annulla A e fai B", "Steer"), "Person: Fai A", "Person (follow-up): Annulla A e fai B"],
    [child("uno", "Core pronto"), child("due", "Shell in attesa"), "Orchestra (Team uno): Core pronto", "Orchestra (Team due): Shell in attesa"],
    [child("uno", "Ricevuto"), person("C2", "Usa il ramo aggiornato"), "Orchestra (Team uno): Ricevuto", "Person: Usa il ramo aggiornato"],
    [person("D1", "Dai un parere"), child("due", "Manca interfaccia"), "Person: Dai un parere", "Orchestra (Team due): Manca interfaccia"],
  ] as const)("preserves both root inputs and speakers (case %#)", (first, second, a, b) => {
    for (const prior of [0, 3]) {
      const db = open("a");
      for (let i = 0; i < prior; i++) turn(db, "a", "t" + i, []);
      turn(db, "a", "end", [
        first, { ...person("nested", "ignore"), parentItemId: first.id }, { ...person("lane", "ignore"), scope: "sub" },
        second, { id: "answer", kind: "assistant", text: "OK", responsePhase: "final" },
      ]);
      expect((db.history("a", "turns") as unknown[])[0]).toMatchObject({ askId: first.id, ask: first.text });
      expect(db.bridgeDigest("a", 0).turns[0]).toMatchObject({ totalInputs: 2, inputs: [{ itemId: first.id }, { itemId: second.id }] });
      const { mode, text, receipt } = bridge(db);
      expect(mode).toBe(prior ? "long_index" : "short_bridge");
      expect(text).toContain(`${a}\n${b}\nAnswer: OK`);
      expect(text).not.toContain("ignore");
      for (const row of [first, second]) if (row.botMessage) expect(text).not.toContain("Person: " + row.text);
      expect(receipt?.truncated).toBe(false);
    }
  });

  it("uses sender metadata before titles, and recognizes old framed messages and system inputs", () => {
    const db = open("a", "parent");
    turn(db, "a", "t", [
      report("r1", "Person", "Bot message", "bot"),
      report("r2", "You", "Remote result", "job:other"),
      report("r3", "Steer", "Nota: waiting", "kid", "note"),
      person("r4", "[Orchestra: update]", "user"),
      person("r5", "[Messaggio dal Bot «Test»]", "user"),
      person("r6", "[Lavoro affidato a «Mac»]", "user"),
      person("r7", "[Cadrega notification]", "Cadrega"),
      report("r8", "Parent", "Older task", "parent"),
      { ...person("r9", "Scheduled run", "Wake"), activity: { kind: "notice" } },
    ]);
    const { text } = bridge(db);
    expect(text).toContain("Bot (Person): Bot message");
    expect(text).toContain("Job (You): Remote result");
    expect(text).toContain("Orchestra (Steer): Nota: waiting");
    expect(text).toContain("Orchestra: [Orchestra:");
    expect(text).toContain("Bot: [Messaggio dal Bot");
    expect(text).toContain("Job: [Lavoro affidato a");
    expect(text).toContain("Cadrega: (Cadrega notification]");
    expect(text).toContain("Orchestra (Parent): Older task");
    expect(text).toContain("Cadrega: Scheduled run");
    expect(text).not.toContain("Person:");
  });

  it("retains the first and latest human inputs even between many reports and accounts for every omitted ID", () => {
    const db = open("a");
    const rows = Array.from({ length: 60 }, (_, i) => child("kid" + i, "report " + i + " " + "x".repeat(9000)));
    rows.splice(29, 0, person("ask", "Chiedi conferma"), person("correction", "Fermati subito", "Steer"));
    turn(db, "a", "t", rows);
    const forked = fork(db, "a", "t");
    const { inputs, totalInputs, omittedInputIds } = db.bridgeDigest(forked, 0).turns[0]!;
    expect(totalInputs).toBe(rows.length);
    expect(omittedInputIds!.length).toBeGreaterThan(0);
    expect([...inputs!.map(input => input.itemId), ...omittedInputIds!].sort()).toEqual(rows.map(row => row.id).sort());
    const { text, receipt } = bridge(db, forked);
    expect(text).toContain("Person: Chiedi conferma\nPerson (follow-up): Fermati subito");
    const count = rows.length - text.split("\n").filter(value => /^(Person|Orchestra)/.test(value)).length;
    expect(text).toContain(`+${count} more inputs: show kid`);
    expect(receipt?.truncated).toBe(true);
  });

  it("keeps stable ordinals through nested forks and reads the version at the cut", () => {
    const db = open("a");
    turn(db, "a", "t1", []);
    const after = db.turns("a")[0]!.endSeq!;
    const by = "From the agent of «Example»";
    turn(db, "a", "t2", [
      { id: "ask", kind: "user", title: by, text: "ask this" },
      { id: "second", kind: "user", text: "and that" },
      { id: "first", kind: "assistant", text: "first draft" },
      { id: "answer", kind: "assistant", text: "old → $HOME" },
      { id: "empty", kind: "assistant", text: "\r\n \t " },
      { id: "agent", kind: "assistant", scope: "subagent", text: "wrong" },
    ]);
    db.append([{ type: "workspace.diff", conversationId: "a", diff: {
      conversationId: "a", runId: "t2", turnId: "t2", revision: 1, state: "complete", attribution: "workspace-observed",
      files: 1, additions: 2, deletions: 3, binaryFiles: 0, updatedAt: 4,
    } }]);
    const child = fork(db, "a", "t2");
    const old = db.answerByRun(child, "t2");
    db.append([{ type: "item.part", conversationId: "a", itemId: "answer", part: { id: "body", kind: "text", format: "text" }, operation: "replace", baseRevision: 0, revision: 1, text: "new home" }]);
    turn(db, "a", "outside", [{ id: "hidden", kind: "assistant", text: "after cut" }]);
    turn(db, child, "t3", []);
    const fork2 = fork(db, child, "t3");
    turn(db, fork2, "t4", []);
    turn(db, fork2, "active", [], "running");
    const [, t2, t3, t4] = db.turns(fork2);
    expect((db.history(fork2, "turns") as any[])[0]).toMatchObject({ id: "active", endSeq: null, ordinal: 5 });
    expect(db.history(fork2, "turns", "", "", 0, 10, 0)).toHaveLength(4);
    expect(db.history(fork2, "turns", "", "", 0, 10, after)).toMatchObject([
      { id: "t4", ordinal: 4, endSeq: t4!.endSeq },
      { id: "t3", ordinal: 3, endSeq: t3!.endSeq },
      { id: "t2", ordinal: 2, startSeq: t2!.startSeq, endSeq: t2!.endSeq, askId: "ask", askedBy: by, answerId: "answer", answer: "old → $HOME" },
    ]);
    expect(db.history(fork2, "turns", "", "", 1, 1, after, undefined, "", { oldest: true })).toMatchObject([{ id: "t3", ordinal: 3 }]);
    const digest = db.bridgeDigest(fork2, after, { excludeTurnId: "t3" });
    expect(digest).toMatchObject({
      total: 2, fromOrdinal: 2, toOrdinal: 4, firstStartedAt: 1, lastEndedAt: 2,
      providers: [{ provider: "codex", model: "gpt", count: 2 }],
      turns: [{ id: "t4", ordinal: 4 }, {
        id: "t2", ordinal: 2, endSeq: t2!.endSeq, files: { changed: 1, additions: 2, deletions: 3 },
        ask: { itemId: "ask", by, head: "ask this" }, answer: { itemId: "answer", head: "old → $HOME" },
      }],
    });
    expect(db.bridgeDigest(fork2, after, { newest: 1 })).toMatchObject({ total: 3, turns: [{ id: "t4" }] });
    expect(db.bridgeDigest(fork2, t4!.endSeq!)).toEqual({ total: 0, fromOrdinal: 0, toOrdinal: 0, firstStartedAt: null, lastEndedAt: null, providers: [], turns: [] });
    expect(db.answerByRun(fork2, "outside")).toBeNull();
    expect(db.answerByRun(fork2, "t2")).toEqual(old);
    expect(db.answerByRun("a", "t2")!.revision).toBeGreaterThan(old!.revision);
    for (const query of ["→", "$HOME"]) {
      expect(search(db, fork2, query)).toMatchObject([{ id: "answer", excerpt: "old → $HOME" }]);
      expect(search(db, "a", query)).toEqual([]);
    }
    expect(db.reads(fork2 + "-binding")).toEqual([]);
    expect(db.history(fork2, "stats", "", "", 0, 10, 0, {
      runId: "active", turnId: "active", sessionBindingId: fork2 + "-binding",
    })).toMatchObject({ turns: 4, missed: { afterSeq: t4!.endSeq, turns: 0 } });
  });

  it("returns raw bounded SQL windows in code points and counts turns beyond the newest eight", () => {
    const db = open("a");
    for (let i = 0; i < 9; i++) turn(db, "a", "t" + i, []);
    const key = "sk-abcdefghijklmnopqrstuvwxyz123456";
    const text = "🙂" + "x ".repeat(2 ** 21) + "🐈";
    turn(db, "a", "large", [
      { id: "ask", kind: "user", text: key + "a".repeat(9000) },
      { id: "answer", kind: "assistant", text },
    ]);
    const result = db.bridgeDigest("a", 0);
    expect(result.total).toBe(10);
    expect(result.providers[0]!.count).toBe(10);
    expect(result.turns.map((t) => t.ordinal)).toEqual([10, 9, 8, 7, 6, 5, 4, 3]);
    const { ask, answer } = result.turns[0]!;
    expect(ask!.head).toBe(key + "a".repeat(9000));
    expect(answer!.length).toBe(2 ** 22 + 2);
    expect(answer!.head).toBe(text.slice(0, 3513));
    expect(answer!.tail).toBe(text.slice(-1513));
    expect(db.reads("a-binding")).toEqual([]);
  });
});

it("resolves final root answers by run, preserving offsets and falling back only within that run", () => {
  const db = open("a", "b");
  const text = " \n\t🙂🐈  ";
  turn(db, "a", "old", [
    { id: "first", kind: "assistant", text: "early", responsePhase: "final" },
    { id: "final", kind: "assistant", text, responsePhase: "final" },
    { id: "later", kind: "assistant", text: "comment", responsePhase: "commentary" },
    { id: "nested", kind: "assistant", text: "wrong", responsePhase: "final", parentItemId: "first" },
    { id: "sub", kind: "assistant", text: "wrong", responsePhase: "final", scope: "agent-2" },
    { id: "blank", kind: "assistant", text: "  \n", responsePhase: "final" },
    ...Array.from({ length: 65 }, (_, i) => ({ id: "tool" + i, kind: "tool" as const, text: "x" })),
  ]);
  turn(db, "a", "next", [{ id: "other", kind: "assistant", text: "other run" }]);
  const shown = db.history("a", "show", "", "final") as { seq: number; length: number };
  expect(db.answerByRun("a", "old")).toEqual({
    itemId: "final", kind: "assistant", revision: shown.seq, text, rawLength: 7, leadingTrimCodePoints: 3,
  });
  expect(shown.length).toBe(7);
  expect(db.history("a", "show", "", "final", 3)).toMatchObject({ text: "🙂🐈  " });
  expect(db.answerByRun("a", "next")?.itemId).toBe("other");
  expect(db.answerByRun("b", "old")).toBeNull();
  turn(db, "a", "success", [{ id: "ignore", kind: "notice", text: "ignore", failed: true }]);
  expect(db.answerByRun("a", "success")).toBeNull();
  turn(db, "a", "failed", [
    { id: "reason", kind: "notice", text: "error", failed: true },
    { id: "notice", kind: "notice", text: "ordinary notice" },
  ], "failed");
  expect(db.answerByRun("a", "failed")).toMatchObject({ itemId: "reason", kind: "notice", text: "error" });
  expect(db.bridgeDigest("a", 0).turns[0]).toMatchObject({ status: "failed", failure: "provider failed" });
  expect(db.reads("a-binding")).toEqual([]);
});
