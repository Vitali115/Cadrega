import { expect, it } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import type { Push } from "@cadrega/contracts";
import { VoiceOffers } from "./offers";

it("shows an offer per chat, sends it once as typed text in its call, and drops it when the core takes it back", async () => {
  const listeners = new Set<(push: Push) => void>();
  const sent: unknown[] = [];
  const client = {
    pushes: { add: (fn: (push: Push) => void) => listeners.add(fn) },
    error: new Cell(""),
    request: async (cmd: unknown) => void sent.push(cmd),
  } as unknown as Client;
  const offers = new VoiceOffers(client);
  const push = (p: Push) => listeners.forEach((fn) => fn(p));
  push({ type: "voice.offer", conversationId: "chat", callId: "call-1", offer: { id: "o1", text: "Sì, conta i file" } });
  expect(offers.state.get().chat).toMatchObject({ callId: "call-1", text: "Sì, conta i file" });
  await offers.send("chat");
  await offers.send("chat");
  expect(sent).toEqual([{ method: "voice.text", conversationId: "chat", callId: "call-1", offerId: "o1", text: "Sì, conta i file" }]);
  expect(offers.state.get().chat).toBeUndefined();
  push({ type: "voice.offer", conversationId: "chat", callId: "call-1", offer: { id: "o2", text: "Altro" } });
  push({ type: "voice.offer", conversationId: "chat", callId: "call-1", offer: null });
  expect(offers.state.get().chat).toBeUndefined();
});
