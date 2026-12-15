import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Conversation, Item } from "@cadrega/contracts";
import { Engine } from "../engine";
import { Database } from "../../../persistence/src/database";
import type { AsyncPersistence } from "../../../persistence/src/client";

/**
 * A routine through the real engine: «Esegui ora» opens the turn in its chat with the run's frame,
 * the opening row carries the routine, the run ends with the turn, and all of it is on the
 * conversation's record in the archive (the run and its turn written together).
 */
it("a routine's run opens a turn in its chat, written with the run, and ends with it", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "routine-engine-"));
  const db = new Database(":memory:");
  const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"] as const;
  const storage = Object.fromEntries(methods.map((m) => [m, async (...a: unknown[]) => (db[m] as (...x: unknown[]) => unknown).apply(db, a)])) as AsyncPersistence;
  const prompts: string[] = [];
  let turned!: () => void;
  const ran = new Promise<void>((resolve) => (turned = resolve));
  const e = new Engine(storage, { codex: async (ctx) => { prompts.push(ctx.text); turned(); } }, { defaultCwd: cwd, history: () => ({ instruction: "", env: {}, revoke() {} }), computerName: () => "Mac mini" });
  try {
    await e.init();
    const chat = (await e.request({ method: "conversation.create", cwd, provider: "codex" })) as Conversation;
    const routine = e.routines.create(chat.id, { name: "Il filo di ieri", instruction: "Dimmi cosa era rimasto aperto.", triggers: [{ id: "", kind: "schedule", cron: "0 9 * * 1-5", timeZone: "Europe/Rome", window: 10 }] }, { kind: "agent", conversationId: chat.id });
    await e.request({ method: "routine.action", conversationId: chat.id, routineId: routine.id, action: "run" });
    await ran;
    // The turn's end is written after the adapter returns.
    for (let i = 0; i < 50 && e.routines.list(chat.id)[0]!.runs!.at(-1)!.state === "running"; i++) await new Promise((r) => setTimeout(r, 20));
    expect(prompts[0]).toContain("[Routine «Il filo di ieri» di questa chat");
    expect(prompts[0]).toContain("Mac mini");
    expect(prompts[0]).toContain("Dimmi cosa era rimasto aperto.");
    const run = e.routines.list(chat.id)[0]!.runs!.at(-1)!;
    expect(run).toMatchObject({ state: "delivered", trigger: { kind: "manual" } });
    expect(run.turnId).toBeTruthy();
    // On the archive's record: the routine and its run.
    const stored = db.conversation(chat.id) as Conversation;
    expect(stored.routines?.[0]?.runs?.at(-1)).toMatchObject({ id: run.id, turnId: run.turnId });
    // The opening row is Cadrega's (a notice that names the routine), not the person's words.
    const items = db.page(chat.id).items as Item[];
    const opening = items.find((i) => i.routine?.event === "run");
    expect(opening).toMatchObject({ kind: "notice", title: "Routine «Il filo di ieri»", routine: { id: routine.id, runId: run.id } });
    expect(db.turns(chat.id).find((t) => t.id === run.turnId)?.status).toBe("completed");
  } finally {
    await e.close().catch(() => {});
    db.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
