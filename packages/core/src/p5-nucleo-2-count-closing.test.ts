// Rule 2 adversarial probes: an end that is committed «completed» while the app quits.
// Real Engine, real SQLite (in memory), synthetic adapter. Synthetic data only.
// Copied into the branch by the builder from the second independent reading (Claude Opus 5.5,
// p5-nucleo-verifica-2.md), as it was; green with part B.
import { afterEach, expect, it } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Conversation, Event } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";

type Hook = (batch: Event[]) => void | Promise<void>;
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

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), "r2-count-closing-"));
  const cwd = join(root, "project");
  await mkdir(cwd);
  cleanup.push(() => rm(root, { force: true, recursive: true }));
  return { cwd };
}

async function newCore(db: Database, cwd: string, adapter: Adapter, beforeAppend?: Hook) {
  const storage = Object.fromEntries(methods.map((key) => [key, async (...args: unknown[]) => {
    if (key === "append") await beforeAppend?.(args[0] as Event[]);
    return (db[key] as (...args: unknown[]) => unknown).apply(db, args);
  }])) as AsyncPersistence;
  const e = new Engine(storage, { codex: adapter }, {
    defaultCwd: cwd,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  await e.init();
  cleanup.push(() => e.close().catch(() => {}));
  return e;
}

it("RED a turn committed as completed while the app quits keeps its unread outcome", async () => {
  const { cwd } = await workspace();
  const db = new Database(":memory:");
  cleanup.push(async () => { db.close(); });
  const held = barrier(), release = barrier();
  let chatId = "", armed = true;
  const e = await newCore(db, cwd, async (ctx) => {
    const out = new TurnEmitter(ctx);
    out.start("a", "assistant", "Answer", "The finished answer.");
    out.complete("a");
  }, async (batch) => {
    // The end path's last flush before its group: the answer's item.complete, not yet the end.
    if (armed && batch.some((ev) => ev.type === "item.complete" && ev.conversationId === chatId) &&
        !batch.some((ev) => ev.type === "turn.completed")) {
      armed = false;
      held.release();
      await release.entered;
    }
  });
  const chat = (await e.request({ method: "conversation.create", cwd, provider: "codex" })) as Conversation;
  chatId = chat.id;
  await e.flush();
  await e.request({ method: "run.start", conversationId: chat.id, text: "finish it" });
  await held.entered;
  // The person quits while that write is in flight: the answer is complete, the turn's state too.
  const closing = e.close();
  release.release();
  await closing;
  const turns = db.turns(chat.id);
  expect(turns.map((t) => t.status)).toEqual(["completed"]);
  // A completed end is one readable outcome (design: «una fine completata ... conta»).
  expect(db.conversation(chat.id)).toMatchObject({ outcome: 1, seen: 0 });
});
