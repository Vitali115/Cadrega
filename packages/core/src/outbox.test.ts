import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { Event, ParsedCommand } from "@cadrega/contracts";
import { Outbox } from "./outbox";
import { SteerUnavailable } from "../../providers/src/types";
const selection = {
  provider: "codex" as const,
  model: "",
  effort: "",
  fast: false,
};
const attachment = {
  id: crypto.randomUUID(),
  name: "clip.mov",
  type: "video/quicktime",
  size: 42,
  path: "/fixture/clip.mov",
};
const add = (): Extract<ParsedCommand, { method: "queue.add" }> => ({
  method: "queue.add",
  id: crypto.randomUUID(),
  conversationId: "c",
  text: "Keep media",
  attachments: [attachment.id],
  selection,
});
function box(
  db: Database,
  dispatch: ConstructorParameters<typeof Outbox>[1]["dispatch"],
) {
  const pending: Event[] = [];
  return new Outbox(
    { outbox: async (id) => db.outbox(id) } as AsyncPersistence,
    {
      emit: (e) => {
        pending.push(e);
      },
      flush: async () => {
        db.ingest(pending.splice(0));
      },
      requireConversation() {},
      attachments: async () => [attachment],
      chats: () => [],
      dispatch,
    },
  );
}
it("restores queued media after restart and marks an interrupted delivery unconfirmed instead of replaying it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cadrega-outbox-")),
    path = join(dir, "db.sqlite");
  let db = new Database(path),
    deliveries = 0;
  const dispatch = async () => {
    deliveries++;
    return { runId: "r", delivery: "provider" as const };
  };
  try {
    const first = box(db, dispatch);
    await first.init();
    const queued = await first.command(add());
    db.append([
      {
        type: "outbox.updated",
        conversationId: "c",
        message: { ...queued, state: "sending", revision: 2 },
      },
    ]);
    db.close();
    db = new Database(path);
    db.recover();
    const second = box(db, dispatch);
    await second.init();
    const restored = second.list()[0]!;
    expect(restored).toMatchObject({
      text: "Keep media",
      state: "uncertain",
      attachments: [{ id: attachment.id, name: "clip.mov" }],
    });
    expect(deliveries).toBe(0);
    const send = {
      method: "queue.send" as const,
      conversationId: restored.conversationId,
      id: restored.id,
      revision: restored.revision,
      mode: "steer" as const,
      retryUncertain: false,
    };
    await expect(second.command(send)).rejects.toThrow("not confirmed");
    await second.command({ ...send, retryUncertain: true });
    expect(deliveries).toBe(1);
    expect(second.list()).toEqual([]);
    db.rebuild();
    expect(db.outbox()).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it("keeps pre-delivery rejections queued and prevents stale edits from removing media", async () => {
  const db = new Database(":memory:");
  try {
    const outbox = box(db, async () => {
      throw new SteerUnavailable("Turn ended");
    });
    await outbox.init();
    const cmd = add(),
      queued = await outbox.command(cmd);
    expect(await outbox.command(cmd)).toEqual(queued);
    const kept = await outbox.command({
      method: "queue.send",
      conversationId: queued.conversationId,
      id: queued.id,
      revision: 1,
      mode: "steer",
      retryUncertain: false,
    });
    expect(kept.state).toBe("queued");
    expect(kept.attachments).toHaveLength(1);
    await expect(
      outbox.command({
        method: "queue.edit",
        conversationId: kept.conversationId,
        id: kept.id,
        revision: 1,
        text: "stale",
        attachments: [],
        selection,
      }),
    ).rejects.toThrow("changed");
    expect(outbox.list()[0]?.attachments).toHaveLength(1);
  } finally {
    db.close();
  }
});
