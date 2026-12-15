import { expect, it } from "vitest";
import { voiceSettingsSchema, type Conversation, type Push, type VoiceConnection, type VoiceRealtimeEvent } from "@cadrega/contracts";
import { RealtimeVoice, type FrontHost, type RunView } from "./front";

// The way out of the echo filter (third reading, decision 6): words held back as a possible
// echo are offered in the chat; a press sends them as typed text in this call, once; the
// offer goes at the next boundary and at the call's end. No files, network or agents.
function harness() {
  let chat: Conversation = { id: "chat", provider: "demo", title: "Offer", model: "", cwd: "/offer", state: "idle", runId: null, updatedAt: 0 };
  let running: RunView | undefined;
  const commands: Array<Record<string, any>> = [];
  const pushes: Push[] = [];
  const host: FrontHost = {
    get: (id) => (id === chat.id ? chat : undefined),
    all: () => [chat],
    update: (c) => void (chat = c),
    flush: async () => {},
    request: async (raw) => {
      const cmd = raw as Record<string, any>;
      commands.push(cmd);
      if (cmd.method === "run.start") running = { id: "agent-run", turnId: "agent-turn", provider: "demo" };
      return {};
    },
    running: () => running,
    emit: () => {},
    voiceEnd: () => {},
    broadcast: (p) => void pushes.push(p),
    page: async () => ({ items: [], before: null }),
    approvals: () => [],
    settings: async () => voiceSettingsSchema.parse({ realtime: { engine: "grok" } }),
    newChat: async () => chat,
    codexVoice: async () => false,
  };
  const voice = new RealtimeVoice(host, {
    grok: { status: async () => ({ available: true }), connect: async () => ({ url: "wss://fake.invalid", protocols: ["fake"] }), defaultVoice: "eve", sampleRate: 24000, audio: () => ({}) },
  });
  let connection!: VoiceConnection;
  const offers = () => pushes.filter((p): p is Extract<Push, { type: "voice.offer" }> => p.type === "voice.offer");
  return {
    voice,
    commands,
    offers,
    connect: async () => (connection = await voice.connect({ conversationId: "chat", clientId: "window-1" })),
    event: (e: VoiceRealtimeEvent) => voice.event("chat", connection.callId, e),
    callId: () => connection.callId,
  };
}

it("offers words held back as a possible echo, sends them once as typed, and takes the offer back at the boundary", async () => {
  const t = harness();
  await t.connect();
  const now = Date.now();
  await t.event({ type: "said", text: "Vuoi che conti i file della cartella?", startedAt: now - 3000, endedAt: now - 2000, interrupted: false, audible: true });
  // The person answers with the voice's own words: held back, and offered.
  await t.event({ type: "heard", text: "Sì, conta i file della cartella", overVoice: false, startedAt: now - 1000 });
  const refused = (await t.event({ type: "call", callId: "c1", name: "ask_agent", arguments: "{}" })).output!;
  expect(refused).toContain("«L'ho scritta nella chat: premi Invia se è tua.»");
  expect(refused).not.toContain("Ripeti");
  const offer = t.offers().at(-1)!;
  expect(offer).toMatchObject({ conversationId: "chat", callId: t.callId(), offer: { text: "Sì, conta i file della cartella" } });
  expect(t.commands.filter((c) => c.method === "run.start")).toHaveLength(0);
  // A press sends the offer shown in this call: used once, with the words the core kept.
  expect(await t.voice.text("chat", "words from the window", t.callId(), offer.offer!.id)).toBe("sent");
  expect(t.offers().at(-1)!.offer).toBeNull();
  expect(await t.voice.text("chat", offer.offer!.text, t.callId(), offer.offer!.id)).toBe("stale");
  await t.event({ type: "call", callId: "c2", name: "ask_agent", arguments: "{}" });
  expect(t.commands.find((c) => c.method === "run.start")?.text).toBe(
    "Sì, conta i file della cartella\n\n[Prima, la voce di Cadrega aveva detto alla persona: «Vuoi che conti i file della cartella?»]",
  );
  // A press from an earlier call is refused.
  expect(await t.voice.text("chat", offer.offer!.text, "an-earlier-call")).toBe("other");
});

it("takes an offer back at the next boundary and when the call ends", async () => {
  const t = harness();
  await t.connect();
  await t.event({ type: "heard", text: "Cancella i file temporanei", overVoice: true });
  await t.event({ type: "call", callId: "c1", name: "ask_agent", arguments: "{}" });
  expect(t.offers().at(-1)!.offer).toMatchObject({ text: "Cancella i file temporanei" });
  // The agent's news is a boundary.
  t.voice.observe({ type: "turn.completed", conversationId: "chat", turnId: "t", status: "completed", endedAt: Date.now(), context: { runId: "other-run", turnId: "t" } });
  expect(t.offers().at(-1)!.offer).toBeNull();
  // Its note to the voice (another boundary) comes a moment later.
  await new Promise((r) => setImmediate(r));
  await t.event({ type: "heard", text: "Cancella i file temporanei", overVoice: true });
  await t.event({ type: "call", callId: "c2", name: "ask_agent", arguments: "{}" });
  expect(t.offers().at(-1)!.offer).not.toBeNull();
  await t.voice.stop("chat");
  expect(t.offers().at(-1)!.offer).toBeNull();
});
