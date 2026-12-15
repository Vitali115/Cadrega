import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import type { Conversation } from "@cadrega/contracts";
import { Engine } from "./engine";
import { startWithStorage } from "./startup-read";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";

it("identifies the primary key of a shape-valid ingress event rejected by replay", async () => {
  const root = await mkdtemp(join(tmpdir(), "coda-riga-semantic-"));
  const path = join(root, "fixture.sqlite");
  const db = new Database(path);
  const raw = new DatabaseSync(path);
  try {
    const eventId = randomUUID(), conversationId = randomUUID();
    db.stageIngress([{ type: "conversation", conversation: {
      id: conversationId, title: "fixture", cwd: root, provider: "demo", model: "", runId: null, state: "idle", updatedAt: 1,
    } }]);
    const event = {
      eventId, schemaVersion: 2, occurredAt: 1, type: "outbox.updated", conversationId,
      message: { id: randomUUID(), conversationId, state: "queued", revision: 2 },
    };
    const { lastInsertRowid } = raw.prepare("INSERT INTO event_ingress(event_id,data) VALUES(?,?)").run(eventId, JSON.stringify(event));
    raw.exec("BEGIN IMMEDIATE");
    try {
      expect(() => db.replayIngress()).toThrow(expect.objectContaining({ code: "ERR_SQLITE_ERROR", errcode: 5 }));
    } finally { raw.exec("ROLLBACK"); }
    expect(() => db.replayIngress()).toThrow(`tabella event_ingress, riga "${lastInsertRowid}": message.conversationId`);
    expect(raw.prepare("SELECT count(*) AS n FROM events").get()?.n).toBe(0);
    expect(raw.prepare("SELECT count(*) AS n FROM event_ingress").get()?.n).toBe(2);
  } finally { raw.close(); db.close(); await rm(root, { recursive: true, force: true }); }
});

it("names a malformed selected turn where the installed startup stopped", async () => {
  const root = await mkdtemp(join(tmpdir(), "coda-riga-turn-"));
  const path = join(root, "fixture.sqlite");
  const db = new Database(path);
  const raw = new DatabaseSync(path);
  const c: Conversation = {
    id: randomUUID(), title: "fixture", cwd: root, provider: "demo", model: "", runId: null, state: "idle", updatedAt: 1,
  };
  const turnId = randomUUID(), runId = randomUUID();
  db.append([{ type: "conversation", conversation: c }]);
  raw.prepare("INSERT INTO turns VALUES(?, ?, ?, 'completed', 1, 2, NULL, ?)").run(
    turnId, c.id, runId, JSON.stringify({ id: turnId, runId, conversationId: c.id, status: "completed", selection: null }),
  );
  raw.close();
  const storage = {
    inventoryPage: async (after?: string) => db.inventoryPage(after),
    turns: async (...args: Parameters<Database["turns"]>) => db.turns(...args),
    locate: async (method: string, args: unknown[], index: number, digest?: string) => db.locate(method, args, index, digest),
    onFailure: () => {},
    questions: async () => [], outbox: async () => [], append: async () => [],
  } as unknown as AsyncPersistence & { onFailure(): void };
  const engine = new Engine(storage, {}, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  const warning = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(startWithStorage(engine, storage, path)).resolves.toBeUndefined();
    expect(engine.storageFailure?.message).toContain(`tabella turns, riga "${turnId}"`);
    expect(engine.storageFailure?.message).toContain("selection");
    expect(engine.conversations.has(c.id)).toBe(false);
  } finally {
    warning.mockRestore();
    await engine.close().catch(() => {});
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  ["inbox", { inbox: {} }],
  ["orchestra.resumed", { orchestra: { parent: "p", root: "p", depth: 1, key: "child", resumed: "yesterday" } }],
  ["scores.0.tasks.0.needs", { scores: [{ id: "s", title: "", createdAt: 1, tasks: [{ id: "t", title: "", prompt: "", state: "blocked", needs: {} }] }] }],
 ])("preserves the installed inventory reader and reports %s only in the writer lint", async (field, extra) => {
  const root = await mkdtemp(join(tmpdir(), "coda-row-shape-"));
  const path = join(root, "fixture.sqlite");
  const db = new Database(path), raw = new DatabaseSync(path);
  try {
    const conversation = { id: randomUUID(), cwd: root, title: "synthetic", updatedAt: 1, provider: "demo" } as Conversation;
    db.append([{ type: "conversation", conversation }]);
    raw.prepare("UPDATE conversations SET data=? WHERE id=?").run(JSON.stringify({ ...conversation, ...extra }), conversation.id);
    expect(db.inventoryPage()[0]).toMatchObject(extra as object);
    const {lintRow} = await import("../../persistence/src/lint/shapes");
    expect(() => lintRow("conversations",conversation.id,JSON.stringify({...conversation,...extra}))).toThrow(String(field));
  } finally { raw.close(); db.close(); await rm(root, { recursive: true, force: true }); }
});

it("reads a fork's ancestry for inventory independently of its optional phase", async () => {
  const root = await mkdtemp(join(tmpdir(), "coda-row-fork-"));
  const path = join(root, "fixture.sqlite");
  const db = new Database(path), raw = new DatabaseSync(path);
  try {
    const id = randomUUID(), op = randomUUID(), parent = randomUUID();
    db.append([{ type: "conversation", conversation: {
      id, forkOperationId: op, title: "fixture", cwd: root, provider: "demo", model: "", runId: null, state: "idle", updatedAt: 1,
    } }]);
    raw.prepare("INSERT INTO fork_operations VALUES(?,?,?)").run(op, id, JSON.stringify({ sourceConversationId: parent, phase: null }));
    expect(db.inventoryPage()[0]).toMatchObject({ id, forkOf: parent });
    expect(db.forkOperation(op)).toHaveProperty("sourceConversationId",parent);
    const {lintRow} = await import("../../persistence/src/lint/shapes");
    expect(() => lintRow("fork_operations",op,JSON.stringify(db.forkOperation(op)))).toThrow("campo phase");
  } finally { raw.close(); db.close(); await rm(root, { recursive: true, force: true }); }
});
