import { Client } from "@cadrega/client";
import type { Conversation, VoiceCallCard, VoiceCallRecord, VoiceCallState, VoiceTranscriptEntry } from "@cadrega/contracts";
import { CALL_IDLE, callStore, type CallUiState } from "./callStore";

/** What the call's tests draw from: a chat, a Bot, a call in each state, a saved call. */
export const chat: Conversation = { id: "chat-1", cwd: "/work/site", title: "Sito nuovo", provider: "claude", model: "", state: "idle", runId: null, updatedAt: 1 } as Conversation;
export const ada: Conversation = {
  id: "bot-1",
  cwd: "/bots/ada",
  title: "Ada",
  provider: "codex",
  model: "",
  state: "idle",
  runId: null,
  updatedAt: 1,
  bot: { name: "Ada", label: "Ricerca", description: "", shape: "hex", color: "violet", photo: "", display: "messages" },
} as Conversation;

export const liveCall = (patch: Partial<VoiceCallState> = {}): VoiceCallState => ({
  id: "call-1",
  conversationId: "chat-1",
  kind: "chat",
  direction: "outgoing",
  engine: "grok",
  voice: "liora",
  speed: 1,
  language: "auto",
  videoEnabled: false,
  startedAt: Date.now() - 14_000,
  status: "live",
  summaryStatus: "none",
  entryCount: 0,
  ...patch,
});
export const entries: VoiceTranscriptEntry[] = [
  { id: "e1", role: "assistant", text: "Ciao Vitali, buongiorno.", at: 1000 },
  { id: "e2", role: "user", text: "Ehi, dai, come andiamo?", at: 2000 },
  { id: "e3", role: "assistant", text: "Bene! Tranquillo qui, pronto a darti una mano.", at: 3000, interrupted: true },
];
export const savedCall = (patch: Partial<VoiceCallRecord> = {}): VoiceCallRecord => ({
  id: "call-0",
  conversationId: "chat-1",
  kind: "linked",
  direction: "outgoing",
  engine: "grok",
  voice: "liora",
  speed: 1,
  language: "it",
  videoEnabled: false,
  startedAt: Date.UTC(2026, 11, 13, 3, 7),
  endedAt: Date.UTC(2026, 11, 13, 3, 7, 18),
  durationMs: 18_000,
  status: "ended",
  summaryStatus: "ready",
  summary: "Hai scambiato qualche battuta informale con la voce, senza decisioni specifiche.",
  entries,
  ...patch,
});
export const card = (patch: Partial<VoiceCallCard> = {}): VoiceCallCard => ({
  callId: "call-0",
  kind: "chat",
  direction: "outgoing",
  durationMs: 18_000,
  status: "ended",
  summaryStatus: "ready",
  summary: "Hai scambiato qualche battuta informale con la voce.",
  engine: "grok",
  voice: "liora",
  videoEnabled: false,
  entryCount: 5,
  startedAt: 1000,
  endedAt: 19_000,
  ...patch,
});

/** A page's client with its chats, and its call in the state given. */
export function clientWith(state: Partial<CallUiState> = {}, conversations: Conversation[] = [chat, ada]) {
  const client = new Client({ request: async () => null, subscribe: () => () => {} } as never);
  client.conversations.set(conversations);
  callStore(client).state.set({ ...CALL_IDLE, ...state });
  return client;
}
export const decode = (html: string) => html.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
