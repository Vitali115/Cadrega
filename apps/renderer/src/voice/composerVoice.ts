import type { RealtimeEngine } from "@cadrega/contracts";

/**
 * Whether the composer's voice button shows, and with which engine the call starts (Voce &
 * Chiamate 3.5). One engine ready is enough: Codex's own voice speaks in Codex chats with a
 * ChatGPT login, Grok stands in front of any chat's agent and of the Bots. The engine
 * Settings › Voce names is used when it can speak here; otherwise the one that can, said to
 * the core, so a chat never waits on an engine that cannot answer. A group of Bots has no
 * voice of its own.
 */
export function composerVoice(input: { configured: RealtimeEngine; codexReady: boolean; grokReady: boolean; group?: boolean }): {
  ready: boolean;
  /** The engine to name to the core; none: the core's own choice (the Bot's voice, Settings). */
  engine?: RealtimeEngine;
} {
  const { configured, codexReady, grokReady } = input;
  if (input.group || (!codexReady && !grokReady)) return { ready: false };
  if (configured === "codex") return codexReady ? { ready: true } : { ready: true, engine: "grok" };
  if (configured === "grok") return grokReady ? { ready: true } : { ready: true, engine: "codex" };
  // An engine with no voice here yet (Gemini): whichever can speak.
  return { ready: true, engine: grokReady ? "grok" : "codex" };
}
