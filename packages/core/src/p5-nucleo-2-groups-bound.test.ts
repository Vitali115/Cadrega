// Rule 1 adversarial probe: the 4 MB pending bound met by an admission group's head
// (openTurn's turn.started). Real Engine, real SQLite in memory, a held journal write. Synthetic data.
// Copied into the branch by the builder from the second independent reading (Claude Opus 5.5,
// p5-nucleo-verifica-2.md), as it was; green with part C.
import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Conversation } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";

const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
function barrier() {
  let release!: () => void;
  const entered = new Promise<void>((resolve) => { release = resolve; });
  return { entered, release };
}

it("RED a send refused by the 4 MB pending bound leaves the chat able to take its next turn", async () => {
  const root = await mkdtemp(join(tmpdir(), "r2-groups-bound-"));
  const cwd = join(root, "project");
  await mkdir(cwd);
  cleanup.push(() => rm(root, { force: true, recursive: true }));
  const db = new Database(":memory:");
  cleanup.push(async () => { db.close(); });
  const held = barrier(), release = barrier();
  let hold = false, calls = 0;
  const storage = Object.fromEntries(methods.map((key) => [key, async (...args: unknown[]) => {
    if (key === "append" && hold) { hold = false; held.release(); await release.entered; }
    return (db[key] as (...args: unknown[]) => unknown).apply(db, args);
  }])) as AsyncPersistence;
  const e = new Engine(storage, { codex: async () => { calls++; } }, { defaultCwd: cwd, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await e.init();
  cleanup.push(() => e.close().catch(() => {}));
  const chat = (await e.request({ method: "conversation.create", cwd, provider: "codex" })) as Conversation;
  const busy = (await e.request({ method: "conversation.create", cwd, provider: "codex" })) as Conversation;
  await e.flush();
  const engine = e as unknown as { update(c: Conversation): void; queuedBytes: number };
  // A slow archive: one write in flight, and another chat's records pile up behind it.
  hold = true;
  engine.update({ ...e.conversations.get(busy.id)!, title: "x".repeat(900_000) });
  await held.entered;
  for (let i = 0; i < 3; i++) engine.update({ ...e.conversations.get(busy.id)!, title: `${i}`.repeat(900_000) });
  const base = engine.queuedBytes;
  engine.update({ ...e.conversations.get(busy.id)!, title: "" });
  const empty = engine.queuedBytes - base;
  engine.update({ ...e.conversations.get(busy.id)!, title: "y".repeat(4_000_000 - engine.queuedBytes - empty - 300) });
  expect(engine.queuedBytes).toBeGreaterThan(3_999_000);
  // Since 26 Nov 2026 the bound is each chat's own (engine.ts `CHAT_PENDING_BYTES`): the chat whose
  // records wait meets it, another chat's send does not (before, «chat» was the one refused here).
  // The person sends to the busy chat now: the admission's head meets its bound and is refused.
  await expect(e.request({ method: "run.start", conversationId: busy.id, text: "hello" })).rejects.toThrow("4 MB pending");
  // The other chat's send is admitted while the archive is still behind; it waits for it, unrefused.
  const other = e.request({ method: "run.start", conversationId: chat.id, text: "hello" });
  release.release();
  await expect(other).resolves.toMatchObject({ runId: expect.any(String) });
  await e.runs.get(chat.id)?.done;
  await e.flush();
  expect(engine.queuedBytes).toBeLessThan(1_000);
  // The archive caught up: the refused chat takes the person's next message.
  await expect(e.request({ method: "run.start", conversationId: busy.id, text: "hello again" })).resolves.toMatchObject({ runId: expect.any(String) });
  await e.runs.get(busy.id)?.done;
  expect(calls).toBe(2);
});
