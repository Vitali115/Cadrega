import { expect, it } from "vitest";
import type { Conversation, Push, Transport } from "../../contracts/src";
import { Client } from "./index";

/**
 * A record pushed again with its time unchanged (a reading, the live flag `silent`: the core's,
 * packages/core/src/silence.ts) keeps its place in the client's list: nothing that lists chats by
 * position moves because a chat fell silent or woke (Sol's reading of 27 Nov). A new time still
 * sorts it.
 */
it("keeps a record in place when its time is unchanged, and sorts it again when its time moves", () => {
  const chat = (id: string, updatedAt: number, over: Partial<Conversation> = {}) =>
    ({ id, title: id, cwd: "/w", provider: "codex", model: "m", state: "running", runId: `run-${id}`, updatedAt, ...over }) as Conversation;
  let receive: (push: Push) => void = () => {};
  const client = new Client({ request: async <T>() => null as T, subscribe: (callback) => ((receive = callback), () => {}) } satisfies Transport, () => {});
  const ids = () => client.conversations.get().map((c) => c.id);
  const push = (c: Conversation) => {
    receive({ type: "events", events: [{ type: "conversation", conversation: c, seq: 1 }] });
    client.drain();
  };
  try {
    client.conversations.set([chat("a", 5), chat("b", 5), chat("c", 5), chat("d", 1)]);
    push(chat("c", 5, { silent: true }));
    expect(ids()).toEqual(["a", "b", "c", "d"]);
    expect(client.conversations.get()[2]?.silent).toBe(true);
    push(chat("c", 5));
    expect(ids()).toEqual(["a", "b", "c", "d"]);
    expect(client.conversations.get()[2]).not.toHaveProperty("silent");
    // A new time: sorted again, first among the most recent.
    push(chat("d", 9));
    expect(ids()).toEqual(["d", "a", "b", "c"]);
    // A chat not held yet is placed by its time.
    push(chat("e", 3));
    expect(ids()).toEqual(["d", "a", "b", "c", "e"]);
  } finally {
    client.dispose();
  }
});

it("a record pushed while a bootstrap is on its way keeps its chat's place when its time is unchanged; a new time still goes first", async () => {
  const chat = (id: string, updatedAt: number, over: Partial<Conversation> = {}) =>
    ({ id, title: id, cwd: "/w", provider: "codex", model: "m", state: "running", runId: `run-${id}`, updatedAt, ...over }) as Conversation;
  let receive: (push: Push) => void = () => {};
  let answer: (value: unknown) => void = () => {};
  const snapshot = [chat("a", 5), chat("b", 5), chat("c", 5), chat("d", 1)];
  const client = new Client(
    {
      request: <T>() => new Promise<T>((resolve) => (answer = resolve as (value: unknown) => void)),
      subscribe: (callback) => ((receive = callback), () => {}),
    } satisfies Transport,
    () => {},
  );
  const push = (c: Conversation) => {
    receive({ type: "events", events: [{ type: "conversation", conversation: c, seq: 1 }] });
    client.drain();
  };
  try {
    client.conversations.set(snapshot);
    const asked = client.refresh();
    // While the snapshot is on its way: c falls silent (same time), d gets a new time.
    push(chat("c", 5, { silent: true }));
    push(chat("d", 7));
    answer({ conversations: snapshot, approvals: [], pulses: {} });
    await asked;
    const list = client.conversations.get();
    expect(list.map((c) => c.id)).toEqual(["d", "a", "b", "c"]);
    expect(list.find((c) => c.id === "c")?.silent).toBe(true);
    expect(list.find((c) => c.id === "d")?.updatedAt).toBe(7);
  } finally {
    client.dispose();
  }
});
