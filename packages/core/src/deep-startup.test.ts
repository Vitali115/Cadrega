import { strict as assert } from "node:assert";
import { expect, it } from "vitest";
import { explainStoredValue, InvalidStorageRow } from "../../persistence/src/stored-row";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
// @ts-expect-error The baseline corpus uses portable JavaScript fixtures.
import { eventOf } from "../../../scripts/archive-oracle/samples.mjs";

async function trial(Db: typeof Database, Product: typeof Engine) {
  const db = new Db(":memory:");
  const conversation = { id: "chat", cwd: "/fixture", title: "synthetic", updatedAt: 1, provider: "demo", model: "fixture", state: "idle", runId: null };
  db.append([{ type: "conversation", conversation }] as never);
  const turn = { ...eventOf("turn.started").turn, id: "turn", runId: "run", conversationId: conversation.id, status: "completed" };
  // SQLite and JSON.parse accept this. Neither startup projection needs the extra field.
  const json = JSON.stringify(turn).slice(0, -1) + ',"extra":' + "[".repeat(12_000) + "0" + "]".repeat(12_000) + "}";
  const sql = (db as any).db;
  sql.prepare("INSERT INTO turns(id,conversation_id,run_id,status,start_seq,end_seq,data) VALUES(?,?,?,'completed',1,1,?)")
    .run(turn.id, conversation.id, turn.runId, json);
  const storage = Object.fromEntries(["inventoryPage", "append", "turns", "session", "questions", "outbox", "executions"].map(method =>
    [method, async (...args: unknown[]) => (db as any)[method](...args)]));
  const engine = new Product(storage as never, {}, { defaultCwd: "/fixture", history: () => ({ instruction: "", env: {}, revoke() {} }) });
  const durable = () => ["conversations", "turns", "events", "event_ingress"].map(table => sql.prepare("SELECT * FROM " + table + " ORDER BY rowid").all());
  const before = durable();
  let status = "completed";
  try {
    await engine.init();
  } catch (error) {
    status = (error as Error).name + ": " + (error as Error).message;
  } finally {
    try { await engine.close(); } finally {
      assert.deepEqual(durable(), before);
      db.close();
    }
  }
  return status;
}

it("does not add a new startup failure for a completed turn with an unused deeply nested value", async () => {
  expect(await trial(Database, Engine)).toBe("completed");
});

it("retains the original failure category when a value cannot be described", () => {
  const value = { toJSON() { throw new Error("private payload"); } };
  const unavailable = new Error("database unavailable");
  expect(explainStoredValue("turns", "t", value, unavailable)).toBe(unavailable);
  const failure = explainStoredValue("turns", "t", value, new TypeError());
  expect(failure).toBeInstanceOf(InvalidStorageRow);
  expect((failure as InvalidStorageRow).details).toEqual({
    table: "turns", key: "t", problem: "impossibile descrivere il record",
  });
});
