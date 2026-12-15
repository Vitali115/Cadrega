import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { DatabaseSync } from "node:sqlite";
import { it, expect } from "vitest";
import { OrchestraPlanStore } from "./orchestra-plan-store";
import { Database } from "./database";
import { Storage, type MixedScore, type PlanIntent, type StoredPlan, type StoredRemoteReport } from "./client";
import { storedConversation } from "./lint/shapes";

const ref = { pin: "M".repeat(43), name: "mini", delegationId: randomUUID(), generation: 1, inputId: randomUUID() };
const score: MixedScore = { id: "s", title: "s", createdAt: 1, onFailure: "continue", tell: "end",
  tasks: [{ id: "t", title: "t", prompt: "go", needs: [], state: "blocked", computer: "mini" }] };

it("migrates idempotently and rolls promotion back together with the local writer", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const store = new OrchestraPlanStore(db);
    db.exec("CREATE TABLE legacy(id TEXT); INSERT INTO legacy VALUES ('s')");
    expect(() => store.save("parent", score, 0, () => {
      db.exec("DELETE FROM legacy");
      throw new Error("failed");
    })).toThrow("failed");
    expect(store.scores()).toEqual([]);
    expect(db.prepare("SELECT * FROM legacy").all()).toHaveLength(1);
    store.save("parent", score, 0, () => { db.exec("DELETE FROM legacy"); });
    const reopened = new OrchestraPlanStore(db);
    expect(reopened.scores("parent")).toEqual([{ score, parentId: "parent", version: 1 }]);
    expect(db.prepare("SELECT * FROM legacy").all()).toHaveLength(0);
    expect(() => reopened.save("parent", score, 0)).toThrow("stale_plan");
    expect(reopened.save("parent", { ...score, halted: true }, 1)).toBe(2);
    expect(() => store.save("parent", score, 1)).toThrow("stale_plan");
  } finally { db.close(); }
});

it("only replays matching intents, with stop precedence and compare-and-delete", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const store = new OrchestraPlanStore(db);
    const intent: PlanIntent = { parentId: "a", key: "s:t", action: "reserve", ref };
    store.putIntent(intent);
    store.putIntent(intent);
    expect(() => store.putIntent({ ...intent, ref: { ...ref, inputId: randomUUID() } })).toThrow("binding_conflict");
    store.putIntent({ ...intent, action: "dispatch" });
    const stop = { ...intent, action: "stop" as const };
    store.putIntent(stop);
    expect(store.complete(intent)).toBe(false);
    expect(() => store.putIntent(intent)).toThrow("pending_intent");
    expect(store.intents()).toEqual([stop]);
    expect(store.complete(stop)).toBe(true);
    expect(store.intents()).toEqual([]);
  } finally { db.close(); }
});

it("keeps unique bodies scoped to a parent, verifies digest and clears only that parent", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const store = new OrchestraPlanStore(db);
    const report = { generation: 1, seq: 1, inputId: ref.inputId, settled: true, turnId: "turn",
      startedAt: 0, at: 1, status: "completed" as const, text: "37" };
    const proof = { ...report, delegationId: ref.delegationId, digest: createHash("sha256").update("37").digest("hex") };
    for (const id of ["a", "b", "a"]) store.saveReport(id, ref.delegationId, report);
    expect(() => store.saveReport("a", ref.delegationId, { ...report, text: "42" })).toThrow("report_conflict");
    expect(store.result("a", { ...proof, digest: "x" })).toBeUndefined();
    store.deleteParent("a");
    expect(store.result("a", proof)).toBeUndefined();
    expect(store.result("b", proof)).toEqual(report);
    store.pruneReports("b", ref.delegationId, 1);
    expect(store.result("b", proof)).toBeUndefined();
  } finally { db.close(); }
});

const saved: StoredRemoteReport = { parentId: "a", delegationId: ref.delegationId,
  report: { generation: 1, seq: 1, inputId: ref.inputId, settled: true, turnId: "turn",
    startedAt: 0, at: 1, status: "completed", text: "37" } };

it("leaves the archive schema untouched until the first plan call and verifies report bodies", async () => {
  const sql = new DatabaseSync(":memory:");
  const db = new Database(sql);
  try {
    const tables = () => sql.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name GLOB 'orchestra_*'").all();
    db.replayIngress(false);
    db.recover();
    expect(tables()).toEqual([]);
    await db.planSaveReport(saved);
    expect(tables()).toHaveLength(3);
    const read = () => db.planResult("a", ref.delegationId, 1, 1);
    expect(await read()).toEqual(saved.report);
    sql.exec("UPDATE orchestra_remote_reports SET body=json_set(body,'$.text','changed')");
    expect(await read()).toBeUndefined();
    await db.planSave("a", score);
    await expect(db.planSave("a", score)).rejects.toThrow("stale_plan");
  } finally { db.close(); }
});

it("persists plans, replay intents and exact report keys across a real worker restart", async () => {
  const folder = mkdtempSync(join(tmpdir(), "cadrega-plan-"));
  const file = join(folder, "archive.sqlite"), worker = join(folder, "worker.cjs");
  const intent: PlanIntent = { parentId: "a", key: "s:t", action: "reserve", ref };
  const stop: PlanIntent = { ...intent, action: "stop" };
  const otherJob = randomUUID();
  const expected: StoredPlan = { parentId: "a", score: { ...score, halted: true }, version: 2 };
  try {
    await build({ entryPoints: ["packages/persistence/src/worker.ts"], outfile: worker, bundle: true, platform: "node" });
    const first = new Storage(file, worker);
    try {
      expect(await first.planScores()).toEqual([]);
      expect(await first.planSave("a", score)).toBe(1);
      expect(await first.planSave("a", expected.score, 1)).toBe(2);
      await first.planPutIntent(intent);
      await first.planPutIntent(stop);
      await first.planSaveReport(saved);
      await first.planSaveReport({ ...saved, report: { ...saved.report, seq: 2 } });
      await first.planSaveReport({ ...saved, delegationId: otherJob });
      await first.planSaveReport({ ...saved, parentId: "b" });
    } finally { await first.close(); }

    const next = new Storage(file, worker);
    try {
      expect(await next.planScores("a")).toEqual([expected]);
      expect(await next.planScores("b")).toEqual([]);
      expect(await next.planIntents("b")).toEqual([]);
      expect(await next.planIntents()).toEqual([stop]);
      expect(await next.planCompleteIntent(intent)).toBe(false);
      expect(await next.planCompleteIntent(stop)).toBe(true);
      expect(await next.planResult("a", ref.delegationId, 2, 1)).toBeUndefined();
      await next.planPruneReports("a", [
        { delegationId: ref.delegationId, generation: 1, seq: 1 },
        { delegationId: ref.delegationId, generation: 2, seq: 2 },
      ]);
      expect(await next.planResult("a", otherJob, 1, 1)).toBeUndefined();
      expect(await next.planResult("a", ref.delegationId, 1, 1)).toEqual(saved.report);
      expect(await next.planResult("a", ref.delegationId, 1, 2)).toBeUndefined();
      await next.planPutIntent(intent);
      await next.planDeleteParent("a");
      expect(await next.planScores()).toEqual([]);
      expect(await next.planIntents()).toEqual([]);
      expect(await next.planResult("a", ref.delegationId, 1, 1)).toBeUndefined();
      expect(await next.planResult("b", ref.delegationId, 1, 1)).toEqual(saved.report);
      await next.planPruneReports("b", []);
      expect(await next.planResult("b", ref.delegationId, 1, 1)).toBeUndefined();
    } finally { await next.close(); }
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("the archive linter retains optional Orchestra fields", () => {
  const record = { id: "c", title: "T", cwd: "/", updatedAt: 1, provider: "demo",
    orchestra: { parent: "p", root: "p", key: "t", depth: 1, context: "prompt", nextMinutes: 5,
      turnLimit: { origin: 10, deadlineAt: 20, revision: 1 }, handoff: "prefer", handoffSummary: "Done" },
    scores: [{ ...score, tasks: [{ ...score.tasks[0], nextMinutes: 2, project: "/repo", remote: ref, handoff: "required" }] }] };
  expect(storedConversation.parse(record)).toEqual(record);
});
