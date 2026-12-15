import { z } from "zod";
import type { RealtimeEngine } from "./voice-engines";

/**
 * A realtime voice that is not the chat's own agent (Settings › Voice, an engine
 * other than codex) stands in front of it: the renderer holds the service's socket,
 * microphone and speaker; the core holds the login, the chat and the agent. These
 * are what goes between them (docs/voice.md, «Voce davanti all'agente»).
 */
export const voiceRealtimeEventSchema = z.discriminatedUnion("type", [
  /** The socket is open and configured: the call is on. */
  z.object({ type: z.literal("open") }),
  /**
   * A sentence of the person, transcribed by the service from the microphone.
   * `overVoice`: heard while the voice was speaking, just after it, or the same words
   * the voice just said (an echo, perhaps), or with no speech start the renderer saw:
   * it goes in the chat, but never counts as the person's consent to an action
   * (docs/voice.md, «Consenso»).
   */
  z.object({
    type: z.literal("heard"),
    text: z.string().trim().min(1).max(4000),
    overVoice: z.boolean().default(false),
    /**
     * When the person began saying it (ms since epoch, with its fraction: two moments a
     * millisecond apart must not look the same), from the microphone's speech start: a sentence begun before the agent's last news or question, or before the
     * last action, cannot authorize anything, however late its transcript comes.
     */
    startedAt: z.number().nonnegative().optional(),
  }),
  /** The voice began a reply that hands nothing to the agent. */
  z.object({ type: z.literal("replied") }),
  /**
   * A sentence of the voice, for the chat's history, once it has been played or cut
   * short when the person spoke over it (`interrupted`: the words it had generated).
   * `audible`: it played to its end at audible gain, so the person heard it all; only
   * such a sentence may go to the agent as what the person was answering.
   */
  z.object({
    type: z.literal("said"),
    text: z.string().trim().max(8000),
    startedAt: z.number().int().nonnegative(),
    endedAt: z.number().int().nonnegative(),
    interrupted: z.boolean().default(false),
    audible: z.boolean().default(false),
  }),
  /** A function the voice called; the core answers with its output. */
  z.object({
    type: z.literal("call"),
    callId: z.string().min(1).max(200),
    name: z.string().min(1).max(64),
    arguments: z.string().max(20_000),
  }),
  /** The service closed the socket by itself, or it failed. */
  z.object({ type: z.literal("closed"), reason: z.string().max(400).optional() }),
]);
export type VoiceRealtimeEvent = z.infer<typeof voiceRealtimeEventSchema>;

export interface VoiceRealtimeResult {
  output?: string;
  /** Play the next reply to completion, then send voice.call.end for this call. */
  autoEndAfterReply?: true;
}

/** What `voice.connect` answers: what the renderer opens, never the person's login. */
export interface VoiceConnection {
  conversationId: string;
  /** This call: every event and note carries it, and those of another call are refused. */
  callId: string;
  /** Notes already waiting when the call starts (a question of the agent), given once. */
  notes?: Array<{ id: string; text: string; speak: boolean }>;
  engine: RealtimeEngine;
  /** The service's websocket. */
  url: string;
  /** Subprotocols that carry the short-lived secret (a browser cannot set headers). */
  protocols: string[];
  /** When the secret stops opening sockets (ms since epoch). */
  expiresAt?: number;
  /** The session's configuration, sent as the first message: voice, instructions, tools, audio. */
  session: Record<string, unknown>;
  /** PCM sample rate of the audio both ways. */
  sampleRate: number;
}

/**
 * Something the voice should know, from the core to the window that holds the call:
 * the agent answered, asks something, failed; or the person typed during the call.
 * `speak`: the voice says it now; otherwise it only knows it.
 */
export type VoiceNotePush = { type: "voice.note"; conversationId: string; callId: string; id: string; text: string; speak: boolean };

/**
 * Words the core could not be sure were the person's (possibly the voice's echo): shown in
 * the chat with «Invia questa richiesta», which sends them as typed text in this call
 * (voice.text with its callId). Null: the offer is gone (the next boundary, or the call's end).
 */
export type VoiceOfferPush = { type: "voice.offer"; conversationId: string; callId: string; offer: { id: string; text: string } | null };
