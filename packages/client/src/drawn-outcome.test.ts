import { expect, it } from "vitest";
import { Client } from "./index";

/**
 * bot-remoto, REVISION 3: GPT-6.2 Sol's third reading of 1aff7493, its proof adopted. A page parked
 * by its stream following no chat (`watch("")`, `Client.active` unchanged) still hears the global
 * conversation records the server sends every client, without the timeline's records: they never
 * certify content it did not draw. Extended: shown again, a read of its tail certifies the new
 * outcome, and only then.
 */
it("a summary pushed while the stream follows no chat cannot certify unseen Bot content; only a new read does", async () => {
  let receive: (push: any) => void = () => {};
  let watched = "";
  let outcome = 3;
  const client = new Client({
    request: async <T>() => ({ items: [], before: null, state: { outcome, seen: 2 } }) as T,
    subscribe(fn) { receive = fn; return () => {}; },
    async watch(id) { watched = id; },
  }, () => {});
  try {
    await client.select("bot-1");
    expect(client.drawnOutcome.get()).toBe(3);
    // useFollowedChat parks by changing the transport, without clearing Client.active.
    await client.transport.watch?.("");
    expect(watched).toBe("");
    // server.ts sends conversation summaries to all clients, but no item records here.
    receive({ type: "events", events: [
      { type: "conversation", seq: 20, conversation: { id: "bot-1", outcome: 4, updatedAt: 4 } },
    ] });
    client.drain();
    expect(client.ids.get()).toEqual([]);
    expect(client.drawnOutcome.get()).toBe(3);
    // Shown again: its tail read again; that page's outcome, after it answered.
    outcome = 4;
    const reading = client.select("bot-1");
    expect(client.drawnOutcome.get()).toBeNull();
    await reading;
    expect(watched).toBe("bot-1");
    expect(client.drawnOutcome.get()).toBe(4);
  } finally {
    client.dispose();
  }
});
