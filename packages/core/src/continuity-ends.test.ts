// Wire 4, «letta» (part B): an end cannot be written without its count, by construction. The core
// ends a chat's turn in ONE place, `Engine.endTurn`, which writes `turn.completed` and the record
// that counts it in one group and makes every caller say what the end counts (a pair, or a named
// «counts nothing»). The engine's `emit` refuses a terminal end however it was made; `emitEnd`
// (endTurn's alone) and the declared voice path (`voiceEnd`) write one. Every other place that
// writes a terminal end is on the declared list below, each with its reason. The search over the
// sources stays as a second net: a new literal fails it until it goes through `endTurn` or is declared.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { expect, it } from "vitest";
import type { Conversation } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";

const ROOT = join(__dirname, "../../..");
/** An object literal that makes a terminal end (a type names it before `;` or `}>`, not here). */
const END = /type:\s*"turn\.completed"\s*(?:,|\}(?!>))/g;
/** Where a terminal end is written outside `endTurn`, how many times, and why. */
const DECLARED: Record<string, { count: number; why: string }> = {
  "packages/core/src/realtime/front.ts": { count: 1, why: "the voice turn: written as on 161a14ab, outside any group; its end counts nothing (the person heard it live); a crash may leave it interrupted (decision A)" },
  "packages/core/src/import/importer.ts": { count: 2, why: "another app's history copied as it was, and a failed import's open turns closed: no outcome of this core's" },
  "packages/persistence/src/database.ts": { count: 1, why: "the recovery: each turn it closes is counted in its own transaction (database.ts `recover`)" },
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name === "dist" ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$|\.harness\.ts$/.test(name) ? [path] : [];
  });
}

/** The engine's private writers, for the tests that reach them. */
type Writers = { emit(event: unknown): void; queue: unknown[]; failure?: Error };

it("emit refuses a terminal end however it was made: a literal, a copy of a stored event, a spread, a name made at run time", async () => {
  const db = new Database(":memory:");
  const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
  const storage = Object.fromEntries(methods.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const e = new Engine(storage, {}, { defaultCwd: tmpdir(), history: () => ({ instruction: "", env: {}, revoke() {} }) });
  try {
    await e.init();
    const writers = e as unknown as Writers;
    const before = writers.queue.length;
    const end = { type: "turn.completed", conversationId: "c", turnId: "t", status: "completed", endedAt: 1, context: { turnId: "t", runId: "r" } };
    const kind = ["turn", "completed"].join(".");
    for (const made of [end, JSON.parse(JSON.stringify(end)), { ...end }, { ...end, type: kind }, Object.assign(Object.create(null), end)])
      expect(() => writers.emit(made), JSON.stringify(made)).toThrow("A turn's end is written with its count, by Engine.endTurn");
    // Refused before anything: nothing queued, the core not failed.
    expect([writers.queue.length, writers.failure]).toEqual([before, undefined]);
  } finally {
    await e.close().catch(() => {});
    db.close();
  }
});

it("in the engine, emitEnd is called by endTurn alone, and the voice turn's end goes by its declared path", () => {
  const text = readFileSync(join(ROOT, "packages/core/src/engine.ts"), "utf8");
  expect(text.match(/this\.emitEnd\(/g)?.length).toBe(1);
  const start = text.indexOf("  private endTurn("), end = text.indexOf("\n  }\n", start);
  expect(text.indexOf("this.emitEnd(") > start && text.indexOf("this.emitEnd(") < end).toBe(true);
  expect(text.match(/this\.voiceEnd\(/g)?.length).toBe(1);
  expect(text).toMatch(/voiceEnd: \(end\) => this\.voiceEnd\(end\),/);
  expect(readFileSync(join(ROOT, "packages/core/src/realtime/front.ts"), "utf8")).toMatch(/this\.host\.voiceEnd\(\{ type: "turn\.completed"/);
});

it("second net: every terminal end of a chat's turn in the sources goes through endTurn, or is on the declared list", () => {
  const found: Record<string, number> = {};
  for (const file of sources(join(ROOT, "packages"))) {
    const text = readFileSync(file, "utf8");
    const count = text.match(END)?.length ?? 0;
    if (count) found[relative(ROOT, file)] = count;
  }
  const engine = "packages/core/src/engine.ts";
  expect({ ...found, [engine]: undefined }).toEqual({ ...Object.fromEntries(Object.entries(DECLARED).map(([file, d]) => [file, d.count])), [engine]: undefined });
  // In the engine, exactly one: inside endTurn.
  expect(found[engine]).toBe(1);
  const text = readFileSync(join(ROOT, engine), "utf8");
  const start = text.indexOf("  private endTurn(");
  const end = text.indexOf("\n  }\n", start);
  const at = text.search(END);
  expect(start).toBeGreaterThan(0);
  expect(at > start && at < end, "the engine's terminal end is written inside endTurn").toBe(true);
});

it("committed together is a closed list: a group is opened by a name of the closed type, each name once", () => {
  const text = readFileSync(join(ROOT, "packages/core/src/engine.ts"), "utf8");
  // The type is the list (a sixth group needs it first, the typecheck refuses any other name).
  const names = [.../type Group = ([^;]+);/.exec(text)![1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  expect(names).toEqual(["a turn's admission", "a turn's end", "a Bot's words", "a group's post", "a question asked"]);
  expect(text).toMatch(/A CLOSED LIST, not a general promise\. Exactly five groups/);
  // Second net: each name opened once, and no group opened without one.
  const opened = [...text.matchAll(/this\.openGroup\(([^)]*)\)/g)].map((m) => m[1]!.replace(/"/g, ""));
  expect(opened.sort()).toEqual([...names].sort());
});

it("endTurn takes a count or a named «counts nothing», never an absent one, made before the end exists", () => {
  const text = readFileSync(join(ROOT, "packages/core/src/engine.ts"), "utf8");
  // The record and the count are arguments (made before the end is queued); no caller passes an
  // optional count.
  expect(text).toMatch(/private endTurn\(end: Omit<TurnEnd, "type">, made: \{ record: Conversation; count: ReadState \| NoCount \}\)/);
  expect(text).toMatch(/type NoCount = "a Bot's completed turn" \| "a turn the quit itself interrupted" \| "the person's own post" \| "a routine's silent run";/);
  // Two callers: a run's end, a group's post.
  expect(text.match(/this\.endTurn\(/g)?.length).toBe(2);
});

it("a turn the quit itself interrupts counts nothing, as on the installed line; one that ends on its own while quitting counts", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "ends-quit-"));
  const db = new Database(":memory:");
  const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
  const storage = Object.fromEntries(methods.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  let entered!: () => void;
  const working = new Promise<void>((resolve) => { entered = resolve; });
  const e = new Engine(storage, { codex: async (ctx) => { entered(); await new Promise((resolve) => ctx.signal.addEventListener("abort", resolve, { once: true })); } }, { defaultCwd: cwd, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  try {
    await e.init();
    const chat = (await e.request({ method: "conversation.create", cwd, provider: "codex" })) as Conversation;
    await e.request({ method: "run.start", conversationId: chat.id, text: "work" });
    await working;
    await e.close();
    expect(db.turns(chat.id).map((t) => t.status)).toEqual(["interrupted"]);
    expect(db.conversation(chat.id)).toMatchObject({ outcome: 0, seen: 0 });
  } finally {
    await e.close().catch(() => {});
    db.close();
    rmSync(cwd, { recursive: true, force: true });
  }
  // The other half (a provider's own end while quitting counts): p5-nucleo-2-count-closing.test.ts.
});
