import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  applyMobilePushPatch, commandSchema, MOBILE_PUSH_CATEGORIES, mobileActiveInviteSchema, mobileCapabilitiesSchema,
  mobileCommands, mobileNoticeSchema, mobileOpaqueIdSchema, mobilePinSchema, mobilePushContextSchema, mobilePushResultSchemas,
  mobilePushRouteSchema, mobilePushSettingsSchema, mobileTokenHexSchema, type MobileCommand, type Push,
} from "./index";
import {
  deriveMobilePushRouteKey, mobilePushAAD, mobilePushContextBytes, openMobilePushRoute, sealMobilePushRoute,
} from "./mobile-push-crypto";
import vectors from "./mobile-push-vectors.json";

const { key, eid, context: { v, macPin, installationId, link, env, topic } } = vectors[0]!;
const clientId = "client-1", expectedRevision = 0, conversationId = "chat";
const register = { method: "mobile.push.register", v, installationId, link, env, topic, key, expectedRevision, clientId, tokenHex: "00".repeat(32) };
const voice = { method: "mobile.botVoice.update", conversationId, expectedRevision, patch: { allowIncomingCalls: true } };
const consent = { computerPin: macPin, conversationId };
const requests: Record<MobileCommand["method"], object> = {
  "mobile.capabilities": { clientVersion: "3.5.0", clientId },
  "mobile.invite.current": {},
  "mobile.botVoice.update": { ...voice, consent },
  "mobile.push.register": register,
  "mobile.push.confirm": { link, expectedRevision, nonce: eid },
  "mobile.push.status": {},
  "mobile.push.unregister": { installationId },
  "mobile.notice.seen": { eid, conversationId },
  "mobile.push.devices": {},
  "mobile.push.configure": { installationId, expectedRevision, patch: { categories: { approval: false } } },
  "mobile.push.remove": { installationId },
};

it("accepts exactly the mobile methods and never a caller-selected peer", () => {
  expect(mobileCommands).toHaveLength(Object.keys(requests).length);
  for (const [method, fields] of Object.entries(requests)) {
    const input = { method, ...fields };
    expect(commandSchema.parse(input)).toEqual(input);
    for (const field of ["peer", "peerPin", "visitorPin", "selfPin", "window"])
      expect(commandSchema.safeParse({ ...input, [field]: macPin }).success, method).toBe(false);
  }
  expect(commandSchema.safeParse({ method: "mobile.push.send" }).success).toBe(false);
});

it("requires a nonempty voice-only change and the matching Bot consent to turn calls on", () => {
  for (const patch of [{ voice: "" }, { voice: null }, { speed: 0.5 }, { language: "pt" }, { allowIncomingCalls: false }])
    expect(commandSchema.parse({ ...voice, patch })).toMatchObject({ patch });
  for (const patch of [{}, { speed: 1, voice: "x", permissions: {} }, { readsChats: false }, { name: "no" },
    { folder: "x" }, { engine: "gemini" }, { speed: 2.001 }, { language: "xx" }, { voice: "a".repeat(81) }])
    expect(commandSchema.safeParse({ ...voice, patch }).success).toBe(false);
  for (const bad of [undefined, { ...consent, conversationId: "other" }, { ...consent, scope: "any" }, { ...consent, computerPin: "bad" }])
    expect(commandSchema.safeParse({ ...voice, consent: bad }).success).toBe(false);
  for (const bad of [-1, 0.1, 2 ** 53, undefined])
    expect(commandSchema.safeParse({ ...voice, consent, expectedRevision: bad }).success).toBe(false);
});

it("bounds token bytes, identifiers and canonical trailing bits without normalizing incoming strings", () => {
  for (const n of [32, 33, 128, 256]) expect(mobileTokenHexSchema.parse("00".repeat(n))).toBe("00".repeat(n));
  for (const value of ["", "ff".repeat(31), "ff".repeat(257), "a".repeat(65), "A".repeat(64), "z".repeat(64)])
    expect(mobileTokenHexSchema.safeParse(value).success).toBe(false);
  for (let i = 0; i < 256; i++) {
    for (const [schema, size] of [[mobileOpaqueIdSchema, 16], [mobilePinSchema, 32]] as const) {
      const encoded = Buffer.alloc(size, i).toString("base64url");
      expect(schema.parse(encoded)).toBe(encoded);
      expect(schema.safeParse(encoded.slice(0, -1) + "B").success).toBe(false);
    }
  }
  for (const patch of [
    { link: "x".repeat(22) }, { link: link + "=" }, { key: key + "=" }, { key: key.slice(1) },
    { key: key.slice(0, -1) + "B" }, { installationId: "../test" }, { installationId: "00000000-0000-0000-0000-000000000000" },
    { topic: "https://host" }, { topic: "a..b" }, { topic: "a." + "a".repeat(254) },
    { clientId: "🚪" }, { clientId: "c".repeat(201) }, { env: "sandbox" }, { v: 2 }, { expectedRevision: -1 },
  ]) expect(commandSchema.safeParse({ ...register, ...patch }).success).toBe(false);
});

it("keeps all nine mobile choices off independently and rejects unknown categories", () => {
  const settings = mobilePushSettingsSchema.parse({});
  expect(settings).toEqual({ v: 1, enabled: false, categories: Object.fromEntries(MOBILE_PUSH_CATEGORIES.map(k => [k, false])) });
  for (const k of MOBILE_PUSH_CATEGORIES) {
    const changed = applyMobilePushPatch(settings, { categories: { [k]: true } });
    expect(changed).toEqual({ ...settings, categories: { ...settings.categories, [k]: true } });
    expect(applyMobilePushPatch(changed, { enabled: true })).toEqual({ ...changed, enabled: true });
    expect(applyMobilePushPatch(changed, { categories: { [k]: false } })).toEqual(settings);
  }
  for (const patch of [{}, { categories: {} }, { enabled: true, categories: { future: true } }, { dnd: "off" }])
    expect(commandSchema.safeParse({ method: "mobile.push.configure", installationId, expectedRevision, patch }).success).toBe(false);
  expect(mobilePushSettingsSchema.safeParse({ categories: { ask: true } }).success).toBe(false);
});

it("keeps push responses redacted and distinct by method, and notices out of the voice protocol", () => {
  const notice: Push = mobileNoticeSchema.parse({ type: "mobile.notice", eid, conversationId, kind: "approval", at: 1 });
  for (const extra of [{ key }, { tokenHex: register.tokenHex }, { box: "secret" }, { kind: "voice.offer" }, { reason: "why" }])
    expect(mobileNoticeSchema.safeParse({ ...notice, ...extra }).success).toBe(false);
  expect(mobileActiveInviteSchema.safeParse({ conversationId, kind: "voice.offer", callId: "a", at: 1, expiresAt: 2 }).success).toBe(false);
  for (const schema of Object.values(mobilePushResultSchemas)) {
    expect(schema.safeParse({ ok: false, code: "unavailable" }).success).toBe(true);
    expect(schema.safeParse({ ok: false, code: "unexpected" }).success).toBe(false);
    expect(schema.safeParse({ ok: false, code: "temporary", key }).success).toBe(false);
  }
  const status = { ok: true, state: "pending", revision: 1 };
  expect(mobilePushResultSchemas["mobile.push.register"].parse(status)).toEqual(status);
  expect(mobilePushResultSchemas["mobile.push.register"].safeParse({ ...status, nonce: eid }).success).toBe(false);
  expect(mobilePushResultSchemas["mobile.push.status"].safeParse({ ok: true, devices: [] }).success).toBe(false);
  expect(mobileCapabilitiesSchema.shape.voice.shape.transports.safeParse(["grok", "gemini"]).success).toBe(false);
});

describe("cadrega.push.route.v1 shared CryptoKit fixtures", () => {
  for (const vector of vectors) it(vector.name, () => {
    const { key, eid, box } = vector;
    const context = mobilePushContextSchema.parse(vector.context);
    const route = mobilePushRouteSchema.parse(vector.route);
    const bytes = mobilePushContextBytes(context);
    expect(bytes.toString("hex")).toBe(vector.contextHex);
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(vector.saltHex);
    expect(deriveMobilePushRouteKey(context, key).toString("hex")).toBe(vector.routeKeyHex);
    expect(mobilePushAAD(context, eid).toString("hex")).toBe(vector.aadHex);
    expect(JSON.stringify(route)).toBe(vector.plaintext);
    expect(openMobilePushRoute(context, key, eid, box)).toEqual(vector.valid ? route : null);
    if (vector.valid)
      expect(sealMobilePushRoute(context, key, eid, route, Buffer.from(vector.nonce, "base64url"))).toBe(box);
  });

  it("binds every context field and rejects noncanonical boxes, invalid destinations and time windows", () => {
    const ctx = mobilePushContextSchema.parse(vectors[0]!.context);
    const route = mobilePushRouteSchema.parse(vectors[0]!.route);
    const box = sealMobilePushRoute(ctx, key, eid, route);
    expect(sealMobilePushRoute(ctx, key, eid, route)).not.toBe(box);
    expect(openMobilePushRoute(ctx, key, eid, box)).toEqual(route);
    const other = vectors[1]!.context;
    for (const patch of [{ macPin: other.macPin }, { visitorPin: other.visitorPin }, { installationId: other.installationId },
      { link: other.link }, { topic: "com.example.other" }, { env: "production" as const }])
      expect(openMobilePushRoute({ ...ctx, ...patch }, key, eid, box)).toBeNull();
    expect(openMobilePushRoute(ctx, other.macPin, eid, box)).toBeNull();
    for (const bad of [box + "=", "x".repeat(3877), box.slice(2), "", (box[0] === "A" ? "B" : "A") + box.slice(1)])
      expect(openMobilePushRoute(ctx, key, eid, bad)).toBeNull();
    expect(() => sealMobilePushRoute(ctx, key, eid, route, randomBytes(11))).toThrow();
    for (const patch of [{ kind: "other" }, { url: "https://example.com" }, { text: "private" }, { subjectId: "a".repeat(201) },
      { conversationId: "https://example.com" }, { subjectId: "mailto:x" }, { conversationId: "a".repeat(129) },
      { validUntilMs: route.issuedAtMs }, { actionUntilMs: route.issuedAtMs }, { kind: "callback", actionUntilMs: route.validUntilMs + 1 }])
      expect(mobilePushRouteSchema.safeParse({ ...route, ...patch }).success).toBe(false);
  });
});
