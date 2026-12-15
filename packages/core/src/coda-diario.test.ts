/**
 * What a chat may have waiting for the archive (engine.ts `CHAT_PENDING_BYTES`, docs/limits.md ›
 * «Frame dei provider»). 2026-11-15, chat bfd8dbdf: one Codex command printed a 4.38 M-character
 * JSON line, and its turn failed with «Provider output exceeded the 4 MB pending queue». The bound
 * was one counter for the whole engine: a burst or a slow archive failed whichever chat enqueued
 * next. Real engine, real archive in memory, a journal write that can be held. Synthetic data.
 */
import { afterEach, expect, it } from "vitest";
import type { Conversation } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type ProviderContext } from "../../providers/src/types";

const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open };
}
/** An engine whose journal writes wait while `held` is set, as a stalled archive's would. */
async function engineWith(adapter: (c: ProviderContext) => Promise<void>) {
  const db = new Database(":memory:");
  const archive = { held: undefined as undefined | ReturnType<typeof gate>, writes: 0 };
  const storage = Object.fromEntries(methods.map((key) => [key, async (...args: unknown[]) => {
    if (key === "append") {
      archive.writes++;
      if (archive.held) await archive.held.opened;
    }
    return (db[key] as (...args: unknown[]) => unknown).apply(db, args);
  }])) as AsyncPersistence;
  const engine = new Engine(storage, { codex: adapter }, { defaultCwd: "/tmp", history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await engine.init();
  cleanup.push(async () => { archive.held?.open(); await engine.close().catch(() => {}); db.close(); });
  const chat = () => engine.request({ method: "conversation.create", cwd: "/tmp", provider: "codex" }) as Promise<Conversation>;
  const settle = async (id: string) => { await engine.runs.get(id)?.done; await engine.flush(); };
  return { engine, db, archive, chat, settle };
}
/** One tool row whose whole output comes in one frame, as Codex's item/completed gives it. */
function output(c: ProviderContext, key: string, text: string) {
  const e = new TurnEmitter(c);
  e.start(key, "tool", "Big output");
  e.final(key, text);
  e.complete(key);
}
const said = (e: Engine, id: string) =>
  e.request({ method: "timeline.page", conversationId: id }) as Promise<{ items: Array<{ kind: string; text?: string; status: string }> }>;

it("writes an item the item cap allows, given whole in one frame, however large: 5 MB, 7.9 MB and 7.9 M two-byte characters", async () => {
  const sizes = [["x", 5_000_000], ["x", 7_900_000], ["è", 7_900_000]] as const;
  let n = 0;
  const { engine, db, chat, settle } = await engineWith(async (c) => {
    new TurnEmitter(c).session("native");
    const [letter, size] = sizes[n++]!;
    output(c, "big", letter.repeat(size));
  });
  const c = await chat();
  for (let i = 0; i < sizes.length; i++) {
    await engine.request({ method: "run.start", conversationId: c.id, text: `item ${i}` });
    await settle(c.id);
  }
  expect(db.turns(c.id).map((t) => t.status)).toEqual(["completed", "completed", "completed"]);
  // Written whole: the archive's own parts, not the page's excerpt.
  const sql = (db as unknown as { db: { prepare(q: string): { all(...a: unknown[]): Array<{ n: number }> } } }).db;
  const stored = sql.prepare("SELECT length(p.text) AS n FROM item_parts p JOIN items i ON i.id = p.item_id WHERE i.kind = 'tool' AND i.conversation_id = ? ORDER BY i.seq").all(c.id);
  expect(stored.map((row) => row.n)).toEqual([5_000_000, 7_900_000, 7_900_000]);
  expect((await said(engine, c.id)).items.filter((i) => i.kind === "notice")).toEqual([]);
}, 60_000);

it("never fails a chat's turn for another chat's burst while the archive is slow", async () => {
  const go = { a: gate(), b: gate() };
  const waiting = { a: gate(), b: gate() };
  const ids: Record<string, "a" | "b"> = {};
  const { engine, db, archive, chat, settle } = await engineWith(async (c) => {
    const who = ids[c.conversationId]!;
    new TurnEmitter(c).session(`native-${who}`);
    waiting[who].open();
    await go[who].opened;
    // A: 3.9 MB at once; B: an ordinary 300 KB output a moment later.
    output(c, "out", "x".repeat(who === "a" ? 3_900_000 : 300_000));
  });
  const a = await chat(), b = await chat();
  ids[a.id] = "a";
  ids[b.id] = "b";
  await engine.request({ method: "run.start", conversationId: a.id, text: "burst" });
  await engine.request({ method: "run.start", conversationId: b.id, text: "work" });
  await Promise.all([waiting.a.opened, waiting.b.opened]);
  await engine.flush();
  // The archive stalls (a checkpoint, a busy disk): what both chats write waits in the engine.
  archive.held = gate();
  go.a.open();
  await new Promise((r) => setTimeout(r, 20));
  go.b.open();
  await new Promise((r) => setTimeout(r, 20));
  const held = archive.held;
  archive.held = undefined;
  held.open();
  await Promise.all([settle(a.id), settle(b.id)]);
  expect(db.turns(a.id).at(-1)?.status).toBe("completed");
  expect(db.turns(b.id).at(-1)?.status).toBe("completed");
}, 60_000);

it("ends a lasting stall in one clear failure of the chat that keeps writing, with bounded memory, and its next turn starts clean", async () => {
  let turn = 0, peak = 0, rows = 0;
  const go = gate(), ready = gate(), wrote = gate();
  const { engine, db, archive, chat, settle } = await engineWith(async (c) => {
    new TurnEmitter(c).session("native");
    if (turn++ > 0) return output(c, "after", "ok");
    ready.open();
    await go.opened;
    // Row after row while nothing reaches the archive: it must end, and early.
    try {
      for (let i = 0; i < 200; i++) {
        output(c, `row-${i}`, "y".repeat(200_000));
        rows++;
        const pending = (engine as unknown as { pendingByChat?: Map<string, number> }).pendingByChat?.get(c.conversationId) ?? 0;
        peak = Math.max(peak, pending);
      }
    } finally { wrote.open(); }
  });
  const c = await chat();
  await engine.request({ method: "run.start", conversationId: c.id, text: "stall" });
  await ready.opened;
  await engine.flush();
  archive.held = gate();
  go.open();
  await wrote.opened;
  expect(rows).toBeLessThan(200);
  // Bounded: the chat's own 4 MB and the one row it was writing, never the 40 MB it tried.
  expect(peak).toBeLessThan(4_000_000 + 400_000);
  const held = archive.held;
  archive.held = undefined;
  held.open();
  await settle(c.id);
  expect(db.turns(c.id).map((t) => t.status)).toEqual(["failed"]);
  const failures = (await said(engine, c.id)).items.filter((i) => i.kind === "notice" && i.status === "failed");
  expect(failures.map((i) => i.text)).toEqual(["Output exceeded the 4 MB pending this chat may have for the archive (the archive is not keeping up); turn interrupted"]);
  await engine.request({ method: "run.start", conversationId: c.id, text: "again" });
  await settle(c.id);
  expect(db.turns(c.id).map((t) => t.status)).toEqual(["failed", "completed"]);
  expect((engine as unknown as { pendingByChat: Map<string, number> }).pendingByChat.size).toBe(0);
}, 60_000);
