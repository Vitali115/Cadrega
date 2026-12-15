import { afterEach, expect, it, vi } from "vitest";
import type { QueuedMessage } from "../../contracts/src/index";
import { studio } from "./k-chat-rig";
import { until } from "./rig";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

it("reconciles an accepted native message through the helper after losing the send answer", async () => {
  const w = await studio(cleanup, { codex: async () => {} });
  const chat = await w.create();
  const client = w.page();
  const add = {
    method: "queue.add" as const, conversationId: chat.id, id: crypto.randomUUID(),
    text: "once", attachments: [], chats: [],
    selection: { provider: "codex" as const, model: "studio-codex", effort: "", fast: false },
  };
  const row = await client.request<QueuedMessage>(add);
  w.onRequest(async (command, perform) => {
    const result = await perform();
    if (command.method === "queue.send") w.disconnect();
    return result;
  });
  await expect(client.request({ method: "queue.send", conversationId: chat.id, id: row.id, revision: row.revision, mode: "next_turn" })).rejects.toThrow();
  w.reconnect();
  await until(() => w.db.outbox(row.id).some(r => r.id === row.id && r.state === "sent"));
  expect(await client.request<QueuedMessage>(add)).toMatchObject({id: row.id, state: "sent"});
  expect(w.db.page(chat.id).items.filter(item => item.kind === "user")).toHaveLength(1);
  expect(w.db.turns(chat.id)).toHaveLength(1);
});
