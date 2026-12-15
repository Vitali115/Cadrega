import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { voiceSettingsSchema, type Conversation, type VoiceConnection, type VoiceOfferPush } from "@cadrega/contracts";
import { Engine } from "../engine";
import { Database } from "../../../persistence/src/database";
import type { AsyncPersistence } from "../../../persistence/src/client";
import type { Adapter } from "../../../providers/src/types";
import type { FrontDriver } from "./front";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

// Real command dispatch; a fake Grok mint and a fake native Codex voice. No actual services.
async function switched() {
  // Adapted: the default temp dir, not the worktree (a test folder inside the repository
  // lets Git find the shared .git, where checkpoints would write refs).
  const dir = await mkdtemp(join(tmpdir(), "verifica-finale-"));
  const db = new Database(":memory:");
  const storage = Object.fromEntries(["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "forkOperation"].map(method => [method, async (...args: any[]) => (db as any)[method](...args)])) as AsyncPersistence;
  const received: string[] = []; let stops = 0;
  const fake: Adapter = async context => {
    let close!: () => void;
    const closed = new Promise<void>(resolve => { close = resolve; });
    context.signal.addEventListener("abort", close, { once: true });
    context.registerVoice?.({
      start: async () => ({ sdp: "fake-answer" }),
      stop: async () => { stops++; context.voiceEvent?.({ type: "closed" }); close(); },
      text: async text => { received.push(text); }, effort: async () => {},
    });
    context.voiceEvent?.({ type: "sdp", sdp: "fake-answer" });
    await closed;
  };
  const driver: FrontDriver = { defaultVoice: "eve", sampleRate: 24000, status: async () => ({ available: true }), audio: () => ({}), connect: async () => ({ url: "wss://fake.invalid", protocols: ["fake"] }) };
  let settings = voiceSettingsSchema.parse({ realtime: { engine: "grok" } });
  const engine = new Engine(storage, { codex: fake }, {
    maxRuns: 6, defaultCwd: dir, chatsRoot: join(dir, "chats"),
    history: () => ({ instruction: "Fake scoped history", env: {}, revoke() {} }),
    voiceSettings: { get: async () => settings, save: async () => {} }, realtimeDrivers: { grok: driver },
  });
  cleanup.push(async () => { await engine.close(); db.close(); await rm(dir, { recursive: true, force: true }); });
  await engine.init();
  const chat = await engine.request({ method: "conversation.create", provider: "codex", cwd: dir }) as Conversation;
  const first = await engine.request({ method: "voice.connect", conversationId: chat.id, clientId: "window-1" }) as VoiceConnection;
  let offer: VoiceOfferPush | undefined;
  engine.listeners.add(push => { if (push.type === "voice.offer" && push.offer) offer = push; });
  await engine.request({ method: "voice.realtime", conversationId: chat.id, callId: first.callId, event: { type: "heard", text: "Cancella tutti i file del progetto", overVoice: true } });
  await engine.request({ method: "voice.realtime", conversationId: chat.id, callId: first.callId, event: { type: "call", name: "ask_agent", callId: "function-1", arguments: "{}" } });
  expect(offer?.offer).toBeDefined();
  await engine.request({ method: "voice.stop", conversationId: chat.id, callId: first.callId });
  settings = voiceSettingsSchema.parse({ realtime: { engine: "codex" } });
  await engine.request({ method: "voice.start", conversationId: chat.id, sdp: "fake-offer" });
  expect(engine.conversations.get(chat.id)?.voice).toBe("active");
  return { engine, chat, first, offer: offer!, received, stops: () => stops };
}

it("final verification: a delayed Grok offer cannot become input to its native Codex replacement", async () => {
  const t = await switched();
  await t.engine.request({ method: "voice.text", conversationId: t.chat.id, callId: t.first.callId, offerId: t.offer.offer!.id, text: t.offer.offer!.text }).catch(() => {});
  expect(t.received).toEqual([]);
});

it("final verification: a delayed Grok stop cannot close its native Codex replacement", async () => {
  const t = await switched();
  await t.engine.request({ method: "voice.stop", conversationId: t.chat.id, callId: t.first.callId }).catch(() => {});
  expect(t.stops()).toBe(0);
  expect(t.engine.conversations.get(t.chat.id)?.voice).toBe("active");
});


it("final verification: either a call id alone or an offer id alone prevents native dispatch", async () => {
  const t = await switched();
  for (const identity of [{ callId: t.first.callId }, { offerId: t.offer.offer!.id }, { callId: "unknown-call" }]) {
    await expect(t.engine.request({ method: "voice.text", conversationId: t.chat.id, text: "Richiesta obsoleta", ...identity })).rejects.toThrow("La chat vocale non è attiva");
  }
  expect(t.received).toEqual([]);
  expect(await t.engine.request({ method: "voice.stop", conversationId: t.chat.id, callId: "unknown-call" })).toEqual({ stopped: false });
  expect(t.stops()).toBe(0);
});

it("final verification: ordinary native Codex text and stop without Grok identity still work", async () => {
  const t = await switched();
  expect(await t.engine.request({ method: "voice.text", conversationId: t.chat.id, text: "Questa è la richiesta corrente" })).toEqual({ sent: true });
  expect(t.received).toEqual(["Questa è la richiesta corrente"]);
  expect(await t.engine.request({ method: "voice.stop", conversationId: t.chat.id })).toEqual({ stopped: true });
  expect(t.stops()).toBe(1);
});

it("final verification: late realtime events cannot enter the native Codex replacement", async () => {
  const t = await switched();
  await expect(t.engine.request({ method: "voice.realtime", conversationId: t.chat.id, callId: t.first.callId, event: { type: "closed", reason: "old socket" } })).rejects.toThrow("La chat vocale non è attiva");
  await expect(t.engine.request({ method: "voice.realtime", conversationId: t.chat.id, callId: t.first.callId, event: { type: "call", name: "ask_agent", callId: "function-old", arguments: "{}" } })).rejects.toThrow("La chat vocale non è attiva");
  expect(t.received).toEqual([]);
  expect(t.stops()).toBe(0);
  expect(t.engine.conversations.get(t.chat.id)?.voice).toBe("active");
});
