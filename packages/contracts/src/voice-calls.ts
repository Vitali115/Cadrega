import { z } from "zod";
import { selectionSchema } from "./accounts";
import { realtimeEngineSchema, voiceLanguageSchema, voiceSpeedSchema } from "./voice-engines";
import type { VoiceConnection, VoiceNotePush } from "./voice-realtime";

/** Optional hints on voice.note. Older peers still understand text and speak.
 * IDs stay on the transport, outside the model's words. */
export interface VoiceCallNote extends VoiceNotePush {
  kind?: "work" | "idle" | "progress" | "result" | "question" | "resolved" | "typed" | "resume";
  runId?: string;
  questionId?: string;
}

const id = z.string().min(1).max(200);
const reason = z.string().trim().max(800).optional();
const at = z.number().nonnegative();
export const voiceTranscriptEntrySchema = z.strictObject({
  id,
  role: z.enum(["user", "assistant", "system"]),
  text: z.string().max(32_000),
  at,
  interrupted: z.boolean().optional(),
  partial: z.boolean().optional(),
});
export type VoiceTranscriptEntry = z.infer<typeof voiceTranscriptEntrySchema>;

const finished = z.enum(["ended", "missed", "declined", "failed"]);
const common = {
  kind: z.enum(["chat", "linked", "bot", "video"]),
  direction: z.enum(["outgoing", "incoming"]),
  engine: realtimeEngineSchema,
  voice: z.string().trim().min(1).max(80),
  videoEnabled: z.boolean(),
  startedAt: at,
  endedAt: at.optional(),
  summaryStatus: z.enum(["none", "pending", "ready", "unavailable"]),
  title: z.string().max(120).optional(),
  summary: z.string().max(2000).optional(),
};
const entryCount = z.number().int().nonnegative();
export const voiceCallCardSchema = z.strictObject({
  ...common,
  callId: id,
  durationMs: at,
  status: finished,
  entryCount,
});
export type VoiceCallCard = z.infer<typeof voiceCallCardSchema>;
export const voiceCallRecordSchema = z.strictObject({
  ...common,
  id,
  conversationId: id,
  linkedChatId: id.optional(),
  remoteComputerPin: id.optional(),
  speed: voiceSpeedSchema,
  language: voiceLanguageSchema,
  durationMs: at.optional(),
  status: z.enum(["ringing", "connecting", "live", "ending", ...finished.options]),
  reason,
  entries: z.array(voiceTranscriptEntrySchema),
});
export type VoiceCallRecord = z.infer<typeof voiceCallRecordSchema>;
export const voiceCallStateSchema = voiceCallRecordSchema.omit({ entries: true }).extend({ entryCount });
export type VoiceCallState = z.infer<typeof voiceCallStateSchema>;
export const voiceCallPushSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("voice.call.state"), call: voiceCallStateSchema }),
  z.strictObject({ type: z.literal("voice.call.transcript"), callId: id, conversationId: id, entry: voiceTranscriptEntrySchema }),
  z.strictObject({
    type: z.literal("voice.call.ring"),
    callId: id,
    conversationId: id,
    botName: z.string(),
    botColor: z.string().optional(),
    reason,
    video: z.boolean().optional(),
    at,
  }),
]);
export type VoiceCallPush = z.infer<typeof voiceCallPushSchema>;

const preferences = {
  engine: realtimeEngineSchema.optional(),
  voice: common.voice.optional(),
  speed: voiceSpeedSchema.optional(),
  language: voiceLanguageSchema.optional(),
};
const clientId = id.optional(),
  video = z.boolean().optional();
export const VOICE_FRAME_MAX_BYTES = 512 * 1024;
const frameData = z
  .string()
  .min(4)
  .max(4 * Math.ceil(VOICE_FRAME_MAX_BYTES / 3))
  .base64()
  .refine((value) => (value.length * 3) / 4 - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0) <= VOICE_FRAME_MAX_BYTES);
export const voiceCallCommands = [
  z.strictObject({
    method: z.literal("voice.call.start"),
    conversationId: id.optional(),
    mode: z.enum(["inline", "linked", "bot"]).optional(),
    newLinked: z.boolean().optional(),
    ...preferences,
    video,
    selection: selectionSchema.strict().optional(),
    clientId,
    remoteComputerPin: id.optional(),
  }),
  z.strictObject({ method: z.literal("voice.call.update"), callId: id, ...preferences, videoEnabled: video }),
  z.strictObject({ method: z.literal("voice.call.transcript"), callId: id, entry: voiceTranscriptEntrySchema }),
  z.strictObject({
    method: z.literal("voice.call.frame"),
    callId: id,
    mime: z.enum(["image/jpeg", "image/png"]),
    dataBase64: frameData,
    source: z.enum(["camera", "screen"]),
    note: z.string().max(500).optional(),
  }),
  z.strictObject({ method: z.literal("voice.call.get"), callId: id }),
  z.strictObject({
    method: z.literal("voice.call.list"),
    conversationId: id,
    limit: z.number().int().min(1).max(200).optional(),
  }),
  z.strictObject({ method: z.literal("voice.call.ring"), conversationId: id, reason, video }),
  z.strictObject({ method: z.literal("voice.call.answer"), callId: id, clientId, video }),
  z.strictObject({ method: z.literal("voice.call.decline"), callId: id, reason }),
  z.strictObject({ method: z.literal("voice.call.end"), callId: id, reason }),
] as const;
export type VoiceCallCommand = z.infer<(typeof voiceCallCommands)[number]>;
export interface VoiceCallStartResult {
  call: VoiceCallRecord;
  connection?: VoiceConnection;
  linkedChatId?: string;
  useCodexWebRtc?: boolean;
}
export interface VoiceCallUpdateResult extends VoiceCallStartResult {
  /** Send as the session field of session.update on the existing socket. */
  sessionPatch?: Record<string, unknown>;
}
export interface VoiceCallResults {
  "voice.call.start": VoiceCallStartResult;
  "voice.call.update": VoiceCallUpdateResult;
  "voice.call.transcript": { ok: true };
  "voice.call.frame": { ok: true };
  "voice.call.get": VoiceCallRecord;
  "voice.call.list": VoiceCallState[];
  "voice.call.ring": VoiceCallRecord;
  "voice.call.answer": VoiceCallStartResult;
  "voice.call.decline": VoiceCallRecord;
  "voice.call.end": VoiceCallRecord;
}
