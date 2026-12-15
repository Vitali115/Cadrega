import { it, expect, vi } from "vitest";
import { Client } from "./index";
import type { Conversation, QueuedMessage } from "@cadrega/contracts";
import { MessageQueue } from "../../../apps/renderer/src/queue";
const selection = {
  provider: "codex" as const,
  model: "m",
  effort: "high",
  fast: false,
};
function setup() {
  const request = vi.fn();
  const client = new Client({ request, subscribe: () => () => {} });
  const queue = new MessageQueue(client),
    stop = queue.start();
  return { request, client, queue, stop };
}
it("keeps a durable queue under user control after completion and sends the selected row with its media", async () => {
  const { request, client, queue, stop } = setup();
  const attachment = {
    id: crypto.randomUUID(),
    name: "image.png",
    size: 12,
    type: "image/png",
  };
  const first: QueuedMessage = {
    id: crypto.randomUUID(),
    conversationId: "c",
    text: "first",
    attachments: [],
    selection,
    state: "queued",
    revision: 1,
    updatedAt: 1,
  };
  const second = {
    ...first,
    id: crypto.randomUUID(),
    text: "second",
    attachments: [attachment],
  };
  client.mergeQueued(first);
  client.mergeQueued(second);
  client.conversations.set([
    { id: "c", state: "completed", runId: null } as Conversation,
  ]);
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValue({
    ...second,
    revision: 3,
    state: "sent",
    delivery: "provider",
  });
  await queue.send(second, "steer");
  expect(request).toHaveBeenCalledWith({
    method: "queue.send",
    conversationId: second.conversationId,
    id: second.id,
    revision: 1,
    mode: "steer",
    retryUncertain: false,
  });
  expect(queue.entries.get().c?.map((m) => m.id)).toEqual([first.id]);
  client.mergeQueued(second); // Delayed snapshot must not resurrect an acknowledged row.
  expect(queue.entries.get().c?.map((m) => m.id)).toEqual([first.id]);
  stop();
  client.dispose();
});
it("retains failed dispatches and does not acknowledge an addition before persistence", async () => {
  const { request, client, queue, stop } = setup();
  const id = crypto.randomUUID(),
    media = {
      id: crypto.randomUUID(),
      name: "clip.mov",
      type: "video/quicktime",
      size: 5,
    };
  request.mockRejectedValue(new Error("offline"));
  await expect(
    queue.add("c", { text: "keep", attachments: [media], selection }, id),
  ).rejects.toThrow("offline");
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({ id, attachments: [media.id] }),
  );
  const pending: QueuedMessage = {
    id,
    conversationId: "c",
    text: "keep",
    attachments: [media],
    selection,
    state: "queued",
    revision: 1,
    updatedAt: 1,
  };
  client.mergeQueued(pending);
  await queue.send(pending, "steer");
  expect(queue.entries.get().c?.[0]?.attachments).toEqual([media]);
  expect(client.error.get()).toContain("offline");
  stop();
  client.dispose();
});
