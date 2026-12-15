import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { mobileCapabilitiesSchema, type Conversation } from "@cadrega/contracts";
import type { Engine, MobilePushHandler } from "./engine";
import { chat, cleanup, setup } from "./orchestra.harness";
import type { MobileVisitor } from "./remote-commands";

const peerPin = Buffer.alloc(32, 1).toString("base64url"), selfPin = Buffer.alloc(32, 2).toString("base64url");
const other = Buffer.alloc(32, 3).toString("base64url");
const window = "ios-" + Buffer.alloc(16, 5).toString("base64url");
const visitor: MobileVisitor = { actor: "remote", peerPin, selfPin, window };
const mobile = (engine: Engine, command: object, peer = peerPin) =>
  engine.request(command, undefined, undefined, undefined, "user", "remote", peer, selfPin, { window });
const capabilities = { method: "mobile.capabilities", clientId: "phone" };
const disabled = { enabled: false, environments: [], maxTokenHexBytes: 512 };
const unavailable = { ok: false, code: "unavailable" };
const installationId = Buffer.alloc(16, 1).toString("base64url"), link = Buffer.alloc(16, 2).toString("base64url");
const nonce = Buffer.alloc(16, 3).toString("base64url");
const register = {
  method: "mobile.push.register", v: 1, installationId, link, clientId: "phone", env: "development",
  topic: "app.cadrega.ios", key: Buffer.alloc(32, 7).toString("base64url"), tokenHex: "01".repeat(32), expectedRevision: 0,
};

it("negotiates protocol features without querying providers and reports unavailable until a push service exists", async () => {
  const catalog = vi.fn();
  const { engine } = await setup(async () => {}, {}, { catalog });
  catalog.mockClear();
  const result = mobileCapabilitiesSchema.parse(await mobile(engine, capabilities));
  expect(result.nowMs).toBeGreaterThan(0);
  expect(result).toEqual({ version: 1, nowMs: result.nowMs, voice: {
    transports: ["grok", "codex"], notesV2: true, botVoiceUpdate: false, invites: true, callback: true,
  }, push: disabled });
  expect(catalog).not.toHaveBeenCalled();
  await expect(mobile(engine, { method: "mobile.invite.current" })).resolves.toEqual({ invite: null });
  await expect(engine.request(capabilities)).rejects.toThrow();
  for (const command of [
    register, { method: "mobile.push.confirm", link, nonce, expectedRevision: 1 }, { method: "mobile.push.status" },
    { method: "mobile.push.unregister", installationId }, { method: "mobile.notice.seen", eid: nonce, conversationId: "c" },
  ]) {
    await expect(mobile(engine, command)).resolves.toEqual(unavailable);
    await expect(engine.request(command)).rejects.toThrow();
  }
  for (const command of [
    { method: "mobile.push.devices" }, { method: "mobile.push.configure", installationId, expectedRevision: 1, patch: { enabled: true } },
    { method: "mobile.push.remove", installationId },
  ]) {
    await expect(engine.request(command)).resolves.toEqual(unavailable);
    await expect(mobile(engine, command)).rejects.toThrow();
  }
});

it("checks ACL before dispatch, forwards host stamps only, never publishes or echoes a secret", async () => {
  const state = { ok: true, state: "pending", revision: 1 } as const;
  const request = vi.fn<MobilePushHandler["request"]>().mockResolvedValue(state);
  const environments = vi.fn<NonNullable<MobilePushHandler["environments"]>>().mockResolvedValue(["development"]);
  const { engine, pushes } = await setup(async () => {}, {}, { mobilePush: { request, environments } });
  await expect(mobile(engine, capabilities)).resolves.toMatchObject({ push: { enabled: true, environments: ["development"] } });
  expect(environments).toHaveBeenCalledWith(visitor, "phone");
  environments.mockRejectedValueOnce(new Error("offline"));
  await expect(mobile(engine, capabilities)).resolves.toMatchObject({ push: disabled });
  for (const command of [register, { method: "mobile.push.devices" }]) {
    const actor = command === register ? "remote" : "local";
    await expect(engine.request(command, undefined, undefined, undefined, "agent", actor, peerPin, selfPin)).rejects.toThrow();
  }
  await expect(mobile(engine, { method: "mobile.push.remove", installationId })).rejects.toThrow();
  await expect(mobile(engine, { ...register, peerPin: other })).rejects.toThrow();
  await expect(engine.request(register, undefined, undefined, undefined, "user", "remote", peerPin)).rejects.toThrow();
  await expect(mobile(engine, register, "invalid")).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  await expect(mobile(engine, register)).resolves.toEqual(state);
  expect(request).toHaveBeenCalledWith(register, visitor);
  request.mockResolvedValueOnce({ ...state, ...{ key: register.key } });
  await expect(mobile(engine, register)).resolves.toEqual(unavailable);
  request.mockRejectedValueOnce(new Error(register.tokenHex));
  await expect(mobile(engine, register)).resolves.toEqual(unavailable);
  request.mockResolvedValueOnce({ ok: true, devices: [] });
  await expect(engine.request({ method: "mobile.push.devices" })).resolves.toEqual({ ok: true, devices: [] });
  expect(request).toHaveBeenLastCalledWith({ method: "mobile.push.devices" }, { actor: "local" });
  request.mockResolvedValueOnce({ ok: true });
  const seen = { method: "mobile.notice.seen", eid: nonce, conversationId: "c" };
  await expect(mobile(engine, seen)).resolves.toEqual({ ok: true });
  expect(request).toHaveBeenLastCalledWith(seen, visitor);
  expect(pushes).toEqual([]);
});

async function botFixture() {
  const botsRoot = await mkdtemp(join(tmpdir(), "mobile-bot-"));
  cleanup.push(() => rm(botsRoot, { recursive: true, force: true }));
  const allowed = vi.fn(async (v: MobileVisitor) => v.peerPin === peerPin);
  const t = await setup(async () => {}, {}, { botsRoot, mobileBotVoiceAllowed: allowed });
  const bot = await t.engine.request({ method: "bot.create", selection: { provider: "codex" }, profile: {
    name: "Ada", label: "Prova", description: "Test", readsChats: false,
    voice: { engine: "grok", voice: "ara", language: "it", speed: 1.1, allowIncomingCalls: false },
  } }) as Conversation;
  const base = { method: "mobile.botVoice.update", conversationId: bot.id, expectedRevision: 0 };
  const change = (patch: object, expectedRevision = 0, consent?: object) =>
    mobile(t.engine, { ...base, patch, expectedRevision, consent });
  return { ...t, bot, allowed, base, change };
}

it("checks a fresh grant and explicit consent for this Mac and Bot without opening the ordinary remote editor", async () => {
  const { engine, bot, change, allowed, base } = await botFixture();
  const patch = { allowIncomingCalls: true };
  const consent = { computerPin: selfPin, conversationId: bot.id };
  await expect(mobile(engine, capabilities, other)).resolves.toMatchObject({ voice: { botVoiceUpdate: false } });
  await expect(mobile(engine, { ...base, patch, consent }, other)).rejects.toMatchObject({ code: "home-only" });
  await expect(mobile(engine, capabilities)).resolves.toMatchObject({ voice: { botVoiceUpdate: true } });
  allowed.mockRejectedValueOnce(new Error("unreadable"));
  await expect(change(patch, 0, consent)).rejects.toMatchObject({ code: "home-only" });
  await expect(change(patch)).rejects.toThrow();
  await expect(change(patch, 0, { ...consent, conversationId: "other" })).rejects.toThrow();
  await expect(change(patch, 0, { ...consent, computerPin: peerPin })).rejects.toMatchObject({ code: "home-only" });
  await expect(engine.request({ ...base, patch, consent })).rejects.toThrow();
  await expect(mobile(engine, { ...base, method: "bot.update", patch: { voice: patch } })).rejects.toMatchObject({ code: "home-only", current: "voice" });
  for (const field of ["permissions", "folder", "delete", "restore", "name", "readsChats"])
    await expect(change({ speed: 1, [field]: "injected" })).rejects.toThrow();
  expect(engine.conversations.get(bot.id)?.botRevision).toBeUndefined();
  await expect(change(patch, 0, consent)).resolves.toEqual({
    conversationId: bot.id, botRevision: 1, voice: { ...bot.bot!.voice, allowIncomingCalls: true },
  });
  await expect(change({ allowIncomingCalls: false }, 1)).resolves.toEqual({ conversationId: bot.id, botRevision: 2, voice: bot.bot!.voice });
});

it("merges just the requested fields, persists resets and shares CAS with the local editor", async () => {
  const { engine, db, bot, change } = await botFixture();
  const voice = { engine: "codex", language: "it", speed: 1.1, allowIncomingCalls: false };
  await expect(change({ engine: "codex" })).resolves.toEqual({ conversationId: bot.id, botRevision: 1, voice });
  expect(db.conversation(bot.id)).toMatchObject({
    title: bot.title, permissions: bot.permissions, cwd: bot.cwd, botRevision: 1, bot: { ...bot.bot, voice },
  });
  await change({ voice: "sol", speed: 1.5 }, 1);
  await change({ language: "fr" }, 2);
  expect(db.conversation(bot.id)?.bot?.voice).toEqual({ ...voice, voice: "sol", speed: 1.5, language: "fr" });
  await change({ engine: "grok" }, 3);
  expect(db.conversation(bot.id)?.bot?.voice).not.toHaveProperty("voice");
  for (const [i, reset] of ["", null].entries()) {
    await change({ voice: "eve" }, 4 + 2 * i);
    await change({ voice: reset }, 5 + 2 * i);
    expect(db.conversation(bot.id)?.bot?.voice).not.toHaveProperty("voice");
  }
  await engine.request({ method: "bot.update", conversationId: bot.id, expectedRevision: 8, patch: { name: "Nuovo" } });
  await expect(change({ speed: 2 }, 8)).rejects.toMatchObject({
    code: "stale", current: { botRevision: 9, profile: { name: "Nuovo", voice: { speed: 1.5 } } },
  });
  const race = await Promise.allSettled([change({ speed: 1.3 }, 9), change({ language: "en" }, 9)]);
  expect(race.filter(r => r.status === "fulfilled")).toHaveLength(1);
  expect(race.find(r => r.status === "rejected")).toMatchObject({ reason: { code: "stale" } });
  expect(db.conversation(bot.id)?.botRevision).toBe(10);
});

it("rejects a chat, a group, an absent or deleted Bot even after waiting for authorization", async () => {
  const { engine, root, bot, base, change, allowed } = await botFixture();
  const ordinary = await chat(engine, root);
  engine.conversations.set("group", { ...bot, id: "group", group: { members: [bot.id], createdBy: bot.id, budget: 1 } });
  for (const conversationId of [ordinary.id, "group", "absent"])
    await expect(mobile(engine, { ...base, conversationId, patch: { speed: 2 } })).rejects.toMatchObject({ code: "not-bot" });
  allowed.mockImplementationOnce(async () => {
    await engine.request({ method: "bot.delete", conversationId: bot.id });
    return true;
  });
  await expect(change({ speed: 2 })).rejects.toMatchObject({ code: "not-bot" });
});
