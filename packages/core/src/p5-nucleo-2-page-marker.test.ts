import { afterEach, expect, it } from "vitest";
import type { Conversation } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";

// Copied into the branch by the builder from the second independent reading (Claude Opus 5.5,
// p5-nucleo-verifica-2.md), and adapted where the conductor's
// decision E changed what it observes («Adapted (E)»): the pair travels with the newest page only.
// Second independent reading, area 7. The contract (index.ts, timeline page `state`) says: «an
// outcome the page counts has its content in the page or before it». A page read with `before`
// (an older page, scrolled back) gets the chat's whole committed pair, which counts ends AFTER the
// page: the pair runs ahead of the page it travels with.
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const root = process.cwd();
const METHODS = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;

// Adapted (E): was «RED r2 an older page carries a pair that counts ends the page does not hold».
it("r2 an older page, a newer page and another lane carry no pair; the newest page carries the chat's", async () => {
  const db = new Database(":memory:");
  cleanup.push(async () => db.close());
  const storage = Object.fromEntries(METHODS.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const say: Adapter = async (ctx) => { const out = new TurnEmitter(ctx); out.start("a", "assistant", "Synthetic", "ok"); out.complete("a"); };
  const e = new Engine(storage, { codex: say }, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await e.init();
  cleanup.push(async () => { await e.close().catch(() => {}); });
  const chat = (await e.request({ method: "conversation.create", cwd: root, provider: "codex" })) as Conversation;
  for (const text of ["one", "two"]) {
    await e.request({ method: "run.start", conversationId: chat.id, text });
    await e.runs.get(chat.id)?.done;
    await e.flush();
  }
  type Page = { items: Array<{ order?: number; kind: string; text?: string }>; turns?: Array<{ status: string }>; state: { outcome: number; seen: number } };
  const newest = (await e.request({ method: "timeline.page", conversationId: chat.id })) as Page;
  expect(newest.state.outcome).toBe(2);
  // The order of the second turn's person message: the page strictly before it holds the first turn only.
  const second = newest.items.find((i) => i.kind === "user" && i.text === "two");
  expect(second?.order, JSON.stringify(newest.items.map((i) => [i.kind, i.order]))).toBeTypeOf("number");
  const older = (await e.request({ method: "timeline.page", conversationId: chat.id, before: second!.order })) as Page;
  expect(older.items.some((i) => i.text === "two")).toBe(false);
  // The contract's sentence: the pair counts only ends whose content is in the page or before it.
  // Adapted (E): an older page carries none; nor does a newer one, nor another agent's lane.
  expect(older).not.toHaveProperty("state");
  const newer = (await e.request({ method: "timeline.page", conversationId: chat.id, after: second!.order })) as Page;
  expect(newer).not.toHaveProperty("state");
  expect(await e.request({ method: "timeline.page", conversationId: chat.id, scope: "execution-1" })).not.toHaveProperty("state");
  // The root lane's newest page, as the footer reads it, is the chat's newest page.
  expect(((await e.request({ method: "timeline.page", conversationId: chat.id, scope: "root", limit: 1 })) as Page).state).toEqual({ outcome: 2, seen: 0 });
  // A chat whose record is not committed has no pair to give: none (not the pair held in memory).
  (e as unknown as { committed: Map<string, unknown> }).committed.delete(chat.id);
  expect(await e.request({ method: "timeline.page", conversationId: chat.id })).not.toHaveProperty("state");
});
