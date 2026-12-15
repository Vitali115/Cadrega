import { z } from "zod";
import { botRevisionSchema } from "./bot-door";
import { botVoiceSchema } from "./bots";
import { CHAT_ID } from "./projects";
import { voiceLanguageSchema, voiceSpeedSchema } from "./voice-engines";

/** Connect mobile v1. Keep this entry point usable by the renderer. The host's
 * Node-only AEAD implementation lives in mobile-push-crypto.ts. */
export const MOBILE_PUSH_ENVIRONMENTS = ["development", "production"] as const;
export const MOBILE_PUSH_STATES = ["disabled", "pending", "verified"] as const;
export const MOBILE_PUSH_ERROR_CODES = [
  "unavailable", "disabled", "stale", "forbidden", "throttled", "invalid-registration", "temporary", "configuration",
] as const;
export const MOBILE_PUSH_CATEGORIES = [
  "replyDone", "question", "approval", "blockingError", "botMessage", "botRing", "callback", "scoreDone", "scoreFailed",
] as const;
export type MobilePushEnvironment = (typeof MOBILE_PUSH_ENVIRONMENTS)[number];
export type MobilePushState = (typeof MOBILE_PUSH_STATES)[number];
export type MobilePushErrorCode = (typeof MOBILE_PUSH_ERROR_CODES)[number];
export type MobilePushCategory = (typeof MOBILE_PUSH_CATEGORIES)[number];

/** ASCII bytes in tokenHex, including two digits for every leading zero. */
export const MOBILE_PUSH_MAX_TOKEN_HEX_BYTES = 512;
export const mobileTokenHexSchema = z.string().max(MOBILE_PUSH_MAX_TOKEN_HEX_BYTES).regex(/^(?:[0-9a-f]{2}){32,256}$/);
// Unpadded base64url, including the zero unused bits of the final character.
// The 128-bit IDs, challenge and box limits agree with relay push v1.
export const mobileOpaqueIdSchema = z.string().regex(/^[A-Za-z0-9_-]{21}[AQgw]$/);
export const mobilePinSchema = z.string().regex(/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/);
export const mobilePushKeySchema = mobilePinSchema;
export const mobileInstallationIdSchema = z.union([mobileOpaqueIdSchema, z.uuidv4().lowercase()]);
const topic = z.string().max(255).regex(/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/);
const env = z.enum(MOBILE_PUSH_ENVIRONMENTS);
const clientId = z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/);
const conversationId = z.string().regex(CHAT_ID);
const subjectId = z.string().regex(/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,199}$/);
const kind = z.enum(MOBILE_PUSH_CATEGORIES);
const ms = z.number().int().nonnegative();
const revision = z.number().int().nonnegative();
const version = z.literal(1);
const transport = z.enum(["grok", "codex"]);
const nonempty = (patch: object) => Object.values(patch).some(value => value !== undefined);

const categoryShape = Object.fromEntries(MOBILE_PUSH_CATEGORIES.map(k => [k, z.boolean()])) as Record<MobilePushCategory, z.ZodBoolean>;
const categories = z.strictObject(categoryShape);
const off = Object.fromEntries(MOBILE_PUSH_CATEGORIES.map(k => [k, false])) as Record<MobilePushCategory, boolean>;
export const mobilePushSettingsSchema = z.strictObject({
  v: version.default(1),
  enabled: z.boolean().default(false),
  categories: categories.partial().prefault({}).transform(values => {
    const result = { ...off };
    for (const k of MOBILE_PUSH_CATEGORIES) result[k] = values[k] === true;
    return result;
  }),
});
export type MobilePushSettings = z.infer<typeof mobilePushSettingsSchema>;
export const mobilePushSettingsPatchSchema = z.strictObject({
  enabled: z.boolean().optional(),
  categories: categories.partial().refine(nonempty).optional(),
}).refine(nonempty);
export type MobilePushSettingsPatch = z.infer<typeof mobilePushSettingsPatchSchema>;

export function applyMobilePushPatch(settings: MobilePushSettings, patch: MobilePushSettingsPatch): MobilePushSettings {
  const change = mobilePushSettingsPatchSchema.parse(patch);
  return mobilePushSettingsSchema.parse({
    ...settings,
    enabled: change.enabled ?? settings.enabled,
    categories: { ...settings.categories, ...change.categories },
  });
}

export const mobileCapabilitiesRequestSchema = z.strictObject({
  method: z.literal("mobile.capabilities"),
  clientVersion: z.string().regex(/^[A-Za-z0-9.+_-]{1,64}$/).optional(),
  clientId: clientId.optional(),
});
export const mobileCapabilitiesSchema = z.strictObject({
  version,
  nowMs: ms,
  voice: z.strictObject({
    transports: z.array(transport).max(2).refine(values => new Set(values).size === values.length),
    notesV2: z.boolean(),
    botVoiceUpdate: z.boolean(),
    invites: z.boolean(),
    callback: z.boolean(),
  }),
  push: z.strictObject({
    enabled: z.boolean(),
    environments: z.array(env).max(2).refine(values => new Set(values).size === values.length),
    maxTokenHexBytes: z.number().int().positive().max(MOBILE_PUSH_MAX_TOKEN_HEX_BYTES),
  }).refine(push => push.enabled === (push.environments.length > 0)),
});
export type MobileCapabilities = z.infer<typeof mobileCapabilitiesSchema>;

export const mobileInviteCurrentRequestSchema = z.strictObject({ method: z.literal("mobile.invite.current") });
export const mobileActiveInviteSchema = z.strictObject({
  kind: z.enum(["botRing", "callback"]),
  conversationId,
  callId: subjectId,
  runId: subjectId.optional(),
  at: ms,
  expiresAt: ms,
  botName: z.string().max(160).optional(),
}).refine(invite => invite.expiresAt > invite.at);
export type MobileActiveInvite = z.infer<typeof mobileActiveInviteSchema>;
export const mobileInviteCurrentResultSchema = z.strictObject({ invite: mobileActiveInviteSchema.nullable() });
export type MobileInviteCurrentResult = z.infer<typeof mobileInviteCurrentResultSchema>;

export const mobileBotVoicePatchSchema = z.strictObject({
  engine: transport.optional(),
  voice: z.string().regex(/^[A-Za-z0-9_.-]{0,80}$/).nullable().optional(),
  language: voiceLanguageSchema.optional(),
  speed: voiceSpeedSchema.optional(),
  allowIncomingCalls: z.boolean().optional(),
}).refine(nonempty);
export type MobileBotVoicePatch = z.infer<typeof mobileBotVoicePatchSchema>;
export const mobileBotVoiceUpdateRequestSchema = z.strictObject({
  method: z.literal("mobile.botVoice.update"),
  conversationId,
  expectedRevision: botRevisionSchema,
  patch: mobileBotVoicePatchSchema,
  consent: z.strictObject({ computerPin: mobilePinSchema, conversationId }).optional(),
}).refine(c => c.patch.allowIncomingCalls !== true || c.consent?.conversationId === c.conversationId);
export const mobileBotVoiceUpdateResultSchema = z.strictObject({
  conversationId, botRevision: botRevisionSchema, voice: botVoiceSchema,
});
export type MobileBotVoiceUpdateResult = z.infer<typeof mobileBotVoiceUpdateResultSchema>;

const installationId = mobileInstallationIdSchema;
const link = mobileOpaqueIdSchema;
const eid = mobileOpaqueIdSchema;
const expectedRevision = revision;
export const mobilePushRegisterSchema = z.strictObject({
  method: z.literal("mobile.push.register"), v: version, installationId, link, clientId, env, topic,
  tokenHex: mobileTokenHexSchema, key: mobilePushKeySchema, expectedRevision,
});
export const mobilePushConfirmSchema = z.strictObject({
  method: z.literal("mobile.push.confirm"), link, expectedRevision, nonce: mobileOpaqueIdSchema,
});
export const mobilePushStatusSchema = z.strictObject({
  method: z.literal("mobile.push.status"), installationId: installationId.optional(),
});
export const mobilePushUnregisterSchema = z.strictObject({
  method: z.literal("mobile.push.unregister"), installationId, link: link.optional(), expectedRevision: expectedRevision.optional(),
});
export const mobileNoticeSeenSchema = z.strictObject({ method: z.literal("mobile.notice.seen"), eid, conversationId });
export const mobilePushDevicesSchema = z.strictObject({ method: z.literal("mobile.push.devices") });
export const mobilePushConfigureSchema = z.strictObject({
  method: z.literal("mobile.push.configure"), installationId, expectedRevision, patch: mobilePushSettingsPatchSchema,
});
export const mobilePushRemoveSchema = z.strictObject({
  method: z.literal("mobile.push.remove"), installationId, expectedRevision: expectedRevision.optional(),
});

export const mobilePushCommands = [
  mobilePushRegisterSchema, mobilePushConfirmSchema, mobilePushStatusSchema, mobilePushUnregisterSchema, mobileNoticeSeenSchema,
  mobilePushDevicesSchema, mobilePushConfigureSchema, mobilePushRemoveSchema,
] as const;
export const mobileCommands = [
  mobileCapabilitiesRequestSchema, mobileInviteCurrentRequestSchema, mobileBotVoiceUpdateRequestSchema, ...mobilePushCommands,
] as const;
export type MobileCommand = z.infer<(typeof mobileCommands)[number]>;
export type MobilePushCommand = z.infer<(typeof mobilePushCommands)[number]>;
export type MobileRequest<M extends MobileCommand["method"]> = Extract<MobileCommand, { method: M }>;

/** Never echo a registration. Even the Mac's device list only carries policy and public metadata. */
export const mobilePushErrorSchema = z.strictObject({
  ok: z.literal(false), code: z.enum(MOBILE_PUSH_ERROR_CODES), retryAfterMs: ms.optional(),
});
export type MobilePushError = z.infer<typeof mobilePushErrorSchema>;
const state = { state: z.enum(MOBILE_PUSH_STATES), revision, validUntilMs: ms.optional() };
export const mobilePushDeviceSchema = z.strictObject({
  installationId, peerPin: mobilePinSchema, env, ...state, settings: mobilePushSettingsSchema,
});
export type MobilePushDevice = z.infer<typeof mobilePushDeviceSchema>;
const ok = z.literal(true);
const status = z.union([z.strictObject({ ok, ...state }), mobilePushErrorSchema]);
const done = z.union([z.strictObject({ ok }), mobilePushErrorSchema]);
export const mobilePushResultSchemas = {
  "mobile.push.register": status,
  "mobile.push.confirm": status,
  "mobile.push.status": status,
  "mobile.push.unregister": done,
  "mobile.notice.seen": done,
  "mobile.push.devices": z.union([z.strictObject({ ok, devices: z.array(mobilePushDeviceSchema).max(256) }), mobilePushErrorSchema]),
  "mobile.push.configure": z.union([z.strictObject({ ok, device: mobilePushDeviceSchema }), mobilePushErrorSchema]),
  "mobile.push.remove": done,
} satisfies Record<MobilePushCommand["method"], z.ZodType>;
export type MobilePushResults = { [M in keyof typeof mobilePushResultSchemas]: z.infer<(typeof mobilePushResultSchemas)[M]> };
export type MobileResults = MobilePushResults & {
  "mobile.capabilities": MobileCapabilities;
  "mobile.invite.current": MobileInviteCurrentResult;
  "mobile.botVoice.update": MobileBotVoiceUpdateResult;
};

/** Ephemeral, for one registered window. It has no place in a journal or a generic fanout. */
const destination = { kind, conversationId, subjectId: subjectId.optional() };
export const mobileNoticeSchema = z.strictObject({ type: z.literal("mobile.notice"), eid, ...destination, at: ms });
export type MobileNotice = z.infer<typeof mobileNoticeSchema>;

export const mobilePushContextSchema = z.strictObject({
  v: version, macPin: mobilePinSchema, visitorPin: mobilePinSchema, installationId, link, topic, env,
}).refine(c => c.macPin !== c.visitorPin);
export type MobilePushContext = z.infer<typeof mobilePushContextSchema>;
export const mobilePushRouteSchema = z.strictObject({
  ...destination,
  issuedAtMs: ms,
  validUntilMs: ms,
  actionUntilMs: ms.optional(),
}).refine(r => r.validUntilMs > r.issuedAtMs && (r.actionUntilMs === undefined ||
  ((r.kind === "botRing" || r.kind === "callback") && r.actionUntilMs >= r.issuedAtMs && r.actionUntilMs <= r.validUntilMs)));
export type MobilePushRoute = z.infer<typeof mobilePushRouteSchema>;
