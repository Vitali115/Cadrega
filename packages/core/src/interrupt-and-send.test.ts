import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import {
  ProviderInterrupted,
  TurnEmitter,
  type Adapter,
  type ProviderContext,
} from "../../providers/src/types";
import {
  orchestraSettingsSchema,
  type Conversation,
  type Provider,
  type QueuedMessage,
} from "@cadrega/contracts";
import { fakeMcp, PACE, STORAGE, until, idle, children } from "./orchestra.harness";

const dirs: string[] = [];
const engines: Array<{ engine: Engine; db: Database }> = [];

afterEach(async () => {
  while (engines.length) {
    const item = engines.pop()!;
    await item.engine.close();
    item.db.close();
  }
  while (dirs.length) {
    await rm(dirs.pop()!, { recursive: true, force: true });
  }
});

async function makeEngine(
  handler: (c: ProviderContext, o: ReturnType<typeof fakeMcp>) => Promise<void>,
  provider: Provider = "antigravity",
) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-interrupt-send-"));
  dirs.push(root);
  const db = new Database(join(root, "cadrega.db"));
  db.recover();
  const storage = Object.fromEntries(
    STORAGE.map((method) => [method, async (...args: any[]) => (db as any)[method](...args)]),
  ) as AsyncPersistence;
  const mcp = fakeMcp();
  const run: Adapter = (c) => handler(c, mcp);
  const settings = orchestraSettingsSchema.parse({ enabled: true });
  const engine = new Engine(
    storage,
    {
      codex: run,
      claude: run,
      antigravity: run,
      grok: run,
      meta: run,
      demo: run,
    },
    {
      defaultCwd: root,
      orchestraMcp: mcp.mcp,
      orchestraSettings: {
        get: async () => settings,
        save: async (value) => void Object.assign(settings, value),
      },
      orchestraPace: PACE,
      history: () => ({ instruction: "", env: {}, revoke() {} }),
    },
  );
  await engine.init();
  engines.push({ engine, db });
  const chat = (await engine.request({
    method: "conversation.create",
    title: "Chat",
    cwd: root,
    provider,
    model: provider === "antigravity" ? "gemini-4-hydrogen" : "default",
    permissions: { [provider]: "fullAccess" },
  })) as Conversation;
  return { engine, chat, root };
}

it("antigravity interrupt_and_send cleanly cancels active run, starts queued message in same session with system note, and does not pause Orchestra", async () => {
  const seen: ProviderContext[] = [];
  let releaseFirstCancel!: () => void;
  const firstCancelGate = new Promise<void>((r) => {
    releaseFirstCancel = r;
  });
  let firstStarted = false;
  let releaseChild!: () => void;
  const childGate = new Promise<void>((r) => {
    releaseChild = r;
  });

  const { engine, chat } = await makeEngine(async (c, o) => {
    seen.push(c);
    const e = new TurnEmitter(c);
    if (c.text.includes("compito figlio")) {
      await childGate;
      e.start("c1", "assistant", "Answer", "Risposta figlio");
      e.complete("c1");
      return;
    }
    if (c.text === "turno uno") {
      e.session("ag-session-1");
      await o.call(c.conversationId, "orchestra_start", {
        key: "a",
        title: "A",
        prompt: "compito figlio",
        provider: "antigravity",
        model: "gemini-4-hydrogen",
      });
      firstStarted = true;
      await new Promise<void>((_, reject) => {
        c.signal.addEventListener(
          "abort",
          () => {
            void firstCancelGate.then(() => reject(new ProviderInterrupted("cancelled")));
          },
          { once: true },
        );
      });
      return;
    }
    e.session(c.session?.nativeId ?? "ag-session-1");
    e.start("a2", "assistant", "Answer", "Secondo turno completato");
    e.complete("a2");
  });

  await engine.request({ method: "run.start", conversationId: chat.id, text: "turno uno" });
  await until(() => firstStarted, "first turn running");

  const running = engine.conversations.get(chat.id)!;
  expect(running.canInterruptAndSend).toBe(true);
  expect(running.canSteer).toBe(false);
  const firstRunId = running.runId!;

  const queued = (await engine.request({
    method: "queue.add",
    id: randomUUID(),
    conversationId: chat.id,
    text: "cambia rotta subito",
    attachments: [],
    selection: { provider: "antigravity", model: "gemini-4-hydrogen" },
  })) as QueuedMessage;

  // Trigger interrupt_and_send; release cancel receipt shortly after to simulate ACP settle wait.
  const sendPromise = engine.request({
    method: "queue.send",
    conversationId: chat.id,
    id: queued.id,
    revision: queued.revision,
    mode: "interrupt_and_send",
    expectedRunId: firstRunId,
  }) as Promise<QueuedMessage>;

  await until(() => engine.conversations.get(chat.id)?.state === "cancelling", "run entering cancelling");
  // Even if child finishes right during the handoff, Orchestra must NOT steal the turn slot!
  releaseChild();
  await new Promise((r) => setTimeout(r, 30));
  releaseFirstCancel();

  const sent = await sendPromise;
  expect(sent.state).toBe("sent");
  expect(sent.delivery).toBe("new_turn");

  await until(
    () => seen.some((ctx) => ctx.conversationId === chat.id && ctx.text.includes("cambia rotta subito")),
    "second turn started on same conversation",
  );
  await idle(engine);

  const secondCtx = seen.find(
    (ctx) => ctx.conversationId === chat.id && ctx.text.includes("cambia rotta subito"),
  )!;
  expect(secondCtx.session?.nativeId).toBe("ag-session-1");
  expect(secondCtx.text).toContain("interrupted your previous turn early");

  // User bubble text must remain clean (without the system handoff note).
  const pageResult = await engine.request({
    method: "timeline.page",
    conversationId: chat.id,
    limit: 50,
  }) as { items: Array<{ kind: string; text: string }> };
  const userItem = pageResult.items.find(
    (it) => it.kind === "user" && it.text.includes("cambia rotta subito"),
  )!;
  expect(userItem.text).toBe("cambia rotta subito");

  // Orchestra must NOT have been paused by interrupt_and_send, and child's answer was delivered!
  const finalChat = engine.conversations.get(chat.id)!;
  expect(finalChat.orchestraPaused).toBeUndefined();
  expect(finalChat.canInterruptAndSend).toBeFalsy();
  expect(children(engine, chat.id)[0]?.orchestra?.report?.read).toBe(true);
});

it("interrupt_and_send refuses cleanly on expectedRunId mismatch without cancelling the active run", async () => {
  let releaseRun!: () => void;
  const runGate = new Promise<void>((r) => {
    releaseRun = r;
  });
  let started = false;

  const { engine, chat } = await makeEngine(async (c) => {
    started = true;
    const e = new TurnEmitter(c);
    await runGate;
    e.start("a1", "assistant", "Answer", "Finito");
    e.complete("a1");
  });

  await engine.request({ method: "run.start", conversationId: chat.id, text: "primo" });
  await until(() => started, "run started");
  const activeRunId = engine.conversations.get(chat.id)!.runId!;

  const queued = (await engine.request({
    method: "queue.add",
    id: randomUUID(),
    conversationId: chat.id,
    text: "secondo",
    attachments: [],
    selection: { provider: "antigravity", model: "gemini-4-hydrogen" },
  })) as QueuedMessage;

  const res = (await engine.request({
    method: "queue.send",
    conversationId: chat.id,
    id: queued.id,
    revision: queued.revision,
    mode: "interrupt_and_send",
    expectedRunId: "stale-run-id",
  })) as QueuedMessage;

  expect(res.state).toBe("queued");
  expect(res.error).toContain("Il turno è cambiato");
  expect(engine.conversations.get(chat.id)!.runId).toBe(activeRunId);
  expect(engine.conversations.get(chat.id)!.state).toBe("running");

  releaseRun();
  await idle(engine);
});

it("human Stop during interrupt_and_send handoff aborts resend and keeps queued message in queue", async () => {
  let releaseCancel!: () => void;
  const cancelGate = new Promise<void>((r) => {
    releaseCancel = r;
  });
  let started = false;
  const seenTexts: string[] = [];

  const { engine, chat } = await makeEngine(async (c) => {
    seenTexts.push(c.text);
    started = true;
    await new Promise<void>((_, reject) => {
      c.signal.addEventListener(
        "abort",
        () => {
          void cancelGate.then(() => reject(new ProviderInterrupted("cancelled")));
        },
        { once: true },
      );
    });
  });

  await engine.request({ method: "run.start", conversationId: chat.id, text: "primo" });
  await until(() => started, "run started");
  const firstRunId = engine.conversations.get(chat.id)!.runId!;

  const queued = (await engine.request({
    method: "queue.add",
    id: randomUUID(),
    conversationId: chat.id,
    text: "non inviare se fermo",
    attachments: [],
    selection: { provider: "antigravity", model: "gemini-4-hydrogen" },
  })) as QueuedMessage;

  const sendPromise = engine.request({
    method: "queue.send",
    conversationId: chat.id,
    id: queued.id,
    revision: queued.revision,
    mode: "interrupt_and_send",
    expectedRunId: firstRunId,
  }) as Promise<QueuedMessage>;

  await until(() => engine.conversations.get(chat.id)?.state === "cancelling", "entering cancelling");

  // User presses Stop on the run during the handoff window.
  const stopRes = (await engine.request({
    method: "run.cancel",
    conversationId: chat.id,
    target: { kind: "run", runId: firstRunId },
  })) as { cancelled: boolean; stop: string };
  expect(stopRes.cancelled).toBe(true);

  releaseCancel();
  const res = await sendPromise;
  await idle(engine);

  expect(res.state).toBe("queued");
  expect(res.error).toContain("Fermato prima dell'invio");
  expect(seenTexts).toEqual(["primo"]);
});
