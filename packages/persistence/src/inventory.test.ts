import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { sameInstance, type Turn } from "@cadrega/contracts";
import { expect, it, vi } from "vitest";
import { Storage } from "./client";
import { Database } from "./database";
import { startupInventory, startupModel } from "./inventory";
import { rowSource } from "./row-source";

it("returns only the latest compatible model, visible turns and current session for each physical chat", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-inventory-"));
  const file = join(dir, "inventory.sqlite");
  const worker = join(dir, "worker.cjs");
  try {
    await build({ entryPoints: ["packages/persistence/src/worker.ts"], outfile: worker, bundle: true, platform: "node" });
    const sql = new DatabaseSync(file);
    const db = new Database(sql);
    try {
      const chat = sql.prepare("INSERT INTO conversations VALUES(?,?,1)");
      for (const id of ["base", "child", "damaged", "empty"])
        chat.run("physical-" + id, JSON.stringify({ id, provider: "demo", cwd: "/tmp", state: "idle", createdAt: 1 }));
      sql.exec("INSERT INTO lineage VALUES('child','base',3)");
      const turn = sql.prepare("INSERT INTO turns VALUES(?,'base',?,'failed',?,?,'binding',?)");
      const add = (n: number, model: string | null, account?: string) => {
        const id = "turn-" + n;
        turn.run(id, id, n, n, JSON.stringify({
          id, conversationId: "base", startedAt: n, status: "failed", effectiveModel: model,
          selection: { provider: "demo", providerInstanceId: account, model: "asked-" + n },
          workspace: "/tmp", sessionBindingId: "binding", providerInstanceId: account, native: { threadId: "private" },
        }));
      };
      add(1, "matched");
      add(2, "wrong account", "demo:managed");
      add(3, null, "demo:default");
      add(4, "after cut");
      sql.exec("INSERT INTO turns VALUES('bad-turn','damaged','run','failed',1,1,NULL,'{bad')");
      const session = sql.prepare("INSERT INTO session_bindings VALUES(?,'base','demo','demo:default','/tmp',?,1,?)");
      for (const [i, bindingId] of ["old", "binding"].entries())
        session.run(bindingId, i, JSON.stringify({ bindingId, nativeId: "private" }));
    } finally { db.close(); }
    const storage = new Storage(file, worker);
    try {
      const page = await storage.startupInventoryPage({});
      expect(page.conversations.map(c => rowSource(c))).toEqual(["physical-base", "physical-child", "physical-damaged", "physical-empty"]);
      expect(page.startup).toEqual([
        expect.objectContaining({ last: expect.objectContaining({ id: "turn-4" }), ran: "after cut", session: { bindingId: "binding" } }),
        { last: expect.objectContaining({ id: "turn-3", sessionBindingId: null }), ran: "matched", ranFor: "asked-1" },
        null,
        {},
      ]);
      expect(JSON.stringify(page.startup)).not.toContain("private");
      await expect(storage.turns("damaged", undefined, 20)).rejects.toMatchObject({ table: "turns", key: "bad-turn" });
      expect((await storage.startupInventoryPage({ after: page.nextKey })).conversations).toEqual([]);
    } finally { await storage.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("falls back on the same physical page when a batch fails", async () => {
  const db = new Database(":memory:");
  try {
    for (let i = 0; i < 257; i++)
      db.append([{ type: "conversation", conversation: { id: String(i).padStart(3, "0"), title: "", cwd: "/tmp", provider: "demo", model: "", runId: null, state: "idle", updatedAt: 1 } }]);
    type Cursor = Parameters<Database["startupInventoryPage"]>[0];
    const inventoryPage = vi.fn(async (cursor: Cursor) => db.inventoryPage(cursor));
    const startupInventoryPage = vi.fn(async (cursor: Cursor) => {
      if (cursor.after) throw new Error("transport");
      return db.startupInventoryPage(cursor);
    });
    const rows = [];
    for await (const { stored, summary } of startupInventory({ inventoryPage, startupInventoryPage }))
      rows.push([stored.id, summary]);
    expect(rows).toHaveLength(257);
    expect(rows.slice(-2)).toEqual([["255", {}], ["256", undefined]]);
    expect(inventoryPage.mock.calls).toEqual(startupInventoryPage.mock.calls.slice(1));
  } finally { db.close(); }
});

it("matches the contracts account rule for historical, default, managed and mismatched selections", () => {
  const selections = [
    { provider: "demo" },
    { provider: "demo", providerInstanceId: "demo:default" },
    { provider: "demo", providerInstanceId: "demo:other" },
    { provider: "codex", providerInstanceId: "demo:other" },
  ];
  for (const a of selections) for (const b of selections) {
    const earlier = { selection: { ...a, model: "asked" }, effectiveModel: "ran" } as Turn;
    const last = { selection: b } as Turn;
    expect(startupModel([earlier, last], last)).toEqual(sameInstance(a, b) ? { ran: "ran", ranFor: "asked" } : {});
  }
});

it("releases the page snapshot on failure and keeps an outer transaction intact", () => {
  const sql = new DatabaseSync(":memory:");
  const db = new Database(sql);
  try {
    sql.exec("BEGIN; INSERT INTO conversations VALUES('physical','{bad',1)");
    expect(() => db.startupInventoryPage({})).toThrow(expect.objectContaining({ table: "conversations", key: "physical" }));
    expect(sql.isTransaction).toBe(true);
    sql.exec("ROLLBACK");
    expect(db.startupInventoryPage({})).toEqual({ conversations: [], startup: [] });
    expect(sql.isTransaction).toBe(false);
  } finally { db.close(); }
});
