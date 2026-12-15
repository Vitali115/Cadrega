import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mobileNoticeSchema, mobileOpaqueIdSchema, mobilePushResultSchemas, mobilePushRouteSchema,
  notificationSettingsSchema, orchestraSettingsSchema, type Conversation, type MobileNotice,
  type MobilePushCategory, type MobilePushEnvironment, type MobileRequest, type NotificationSettings,
} from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import { ProviderFailure } from "../../providers/src/failure";
import { ProviderInterrupted, TurnEmitter } from "../../providers/src/types";
import { chat, cleanup, idle, open, say, setup, until } from "./orchestra.harness";
import { pushReaches } from "./request-actor";
import { MobilePushService, type MobileNoticeTarget, type MobilePushHostBridge } from "./mobile-push";
import { MobilePushSettingsStore } from "./mobile-push-settings";
import type { MobileEvent } from "./mobile-push-policy";
import type { MobileVisitor } from "./remote-commands";

const id = (n: number) => Buffer.alloc(16, n).toString("base64url");
const pin = (n: number) => Buffer.alloc(32, n).toString("base64url");
const selfPin = pin(4);
const visitor = (n: number): MobileVisitor => ({ actor: "remote", peerPin: pin(n), selfPin, window: "ios-" + id(n) });
const local = { actor: "local" } as const;
const a = visitor(1), b = visitor(2);
const register = (n = 1): MobileRequest<"mobile.push.register"> => ({
  method: "mobile.push.register", v: 1, installationId: id(n), link: id(n + 10), clientId: "phone",
  env: "development", topic: "app.cadrega.ios", key: pin(9), tokenHex: "00" + "ab".repeat(34), expectedRevision: 0,
});
const confirm = (n = 1): MobileRequest<"mobile.push.confirm"> =>
  ({ method: "mobile.push.confirm", link: id(n + 10), expectedRevision: 7, nonce: id(15) });
const list = { method: "mobile.push.devices" } as const;
const seen = (eid: string, conversationId = "chat") => ({ method: "mobile.notice.seen", eid, conversationId } as const);
const denied = { ok: false, code: "forbidden" };
const stale = { ok: false, code: "stale" };
const event = (kind: MobilePushCategory = "replyDone", subjectId = "subject"): MobileEvent => ({
  kind, conversationId: "chat", subjectId, runId: "run", at: Date.now(),
  ...(kind === "botRing" || kind === "callback" ? { expiresAt: Date.now() + 1000, allowIncomingCalls: true } : {}),
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
async function rig() {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(10_000);
  const root = await mkdtemp(join(tmpdir(), "mobile-push-"));
  const trusted = [a, b].map(({ peerPin }) => ({ fingerprint: peerPin, name: "test", addedAt: 1 }));
  const store = new MobilePushSettingsStore(root, async () => trusted);
  const desktop = notificationSettingsSchema.parse({ enabled: true });
  const desktopSettings = vi.fn(async (): Promise<NotificationSettings> => desktop);
  const capabilities: MobilePushEnvironment[] = ["development"];
  const host = {
    pushCapabilities: () => capabilities,
    onPushCapabilities: vi.fn<MobilePushHostBridge["onPushCapabilities"]>(() => () => {}),
    pushRegister: vi.fn<MobilePushHostBridge["pushRegister"]>().mockResolvedValue({ code: "pending", revision: 7, validUntilMs: 90_000 }),
    pushConfirm: vi.fn<MobilePushHostBridge["pushConfirm"]>().mockResolvedValue({ code: "verified", revision: 7, validUntilMs: 100_000 }),
    pushSend: vi.fn<MobilePushHostBridge["pushSend"]>().mockResolvedValue({ code: "accepted", revision: 7 }),
    pushDrop: vi.fn<MobilePushHostBridge["pushDrop"]>().mockResolvedValue({ code: "accepted", revision: 7 }),
    pushStatus: vi.fn<MobilePushHostBridge["pushStatus"]>().mockResolvedValue({ code: "verified", revision: 7, validUntilMs: 100_000 }),
  } satisfies MobilePushHostBridge;
  const connected = new Set<string>();
  const notices: { target: MobileNoticeTarget; notice: MobileNotice }[] = [];
  const sendMobileNotice = (target: MobileNoticeTarget, notice: MobileNotice) => {
    if (!connected.has(target.peerPin)) return;
    notices.push({ target, notice: mobileNoticeSchema.parse(notice) });
    return () => connected.has(target.peerPin);
  };
  const options = { store, host, desktopSettings, sendMobileNotice };
  const service = new MobilePushService(options);
  cleanup.push(async () => {
    service.close();
    await store.snapshot().catch(() => {});
    await rm(root, { recursive: true, force: true });
  });
  const devices = async () => {
    const result = mobilePushResultSchemas[list.method].parse(await service.request(list, local));
    if (!result.ok) throw new Error(result.code);
    return result.devices;
  };
  const enroll = async (n = 1, categories: MobilePushCategory[] = ["replyDone"]) => {
    const who = visitor(n);
    expect(await service.environments(who, "phone")).toEqual(["development"]);
    expect(await service.request(register(n), who)).toMatchObject({ ok: true, state: "pending", revision: 7 });
    expect(await service.request(confirm(n), who)).toMatchObject({ ok: true, state: "verified", revision: 7 });
    const row = (await devices()).find(d => d.installationId === id(n))!;
    const result = mobilePushResultSchemas["mobile.push.configure"].parse(await service.request({
      method: "mobile.push.configure", installationId: id(n), expectedRevision: row.revision,
      patch: { enabled: true, categories: Object.fromEntries(categories.map(kind => [kind, true])) },
    }, local));
    if (!result.ok) throw new Error(result.code);
    return result.device;
  };
  // Flush the serialized file operations started by timer callbacks without advancing wall time.
  const tick = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 3; ++i) await store.snapshot().catch(() => {});
  };
  return { root, store, service, options, host, enroll, devices, notices, tick, connected, desktop, desktopSettings, trusted, capabilities };
}

describe("registration and revocation", () => {
  it("binds actor, stamps, window, client, link and CAS before the host, without echoing or persisting credentials", async () => {
    const { host, service, root, devices } = await rig();
    expect(await service.request(list, a)).toEqual(denied);
    for (const source of [local, visitor(3), { ...a, selfPin: a.peerPin }, { ...a, window: "desktop" }])
      expect(await service.request(register(), source)).toEqual(denied);
    expect(await service.environments(a, "phone")).toEqual(["development"]);
    expect(await service.request({ ...register(), clientId: "another" }, a)).toEqual(denied);
    expect(host.pushRegister).not.toHaveBeenCalled();
    const pending = await service.request(register(), a);
    expect(pending).toEqual({ ok: true, state: "pending", revision: 7, validUntilMs: 90_000 });
    expect(host.pushRegister).toHaveBeenCalledWith({
      peerPin: a.peerPin, selfPin, installationId: id(1), link: id(11), tokenHex: register().tokenHex,
      key: register().key, topic: register().topic, env: "development", expectedRevision: 0,
    });
    expect(await service.request(register(), b)).toEqual(denied);
    expect(await service.request({ ...confirm(), expectedRevision: 6 }, a)).toEqual(stale);
    expect(await service.request({ ...confirm(), link: id(12) }, a)).toEqual(stale);
    expect(await service.request(confirm(), { ...a, window: b.window })).toEqual(denied);
    expect(await service.request(confirm(), { ...a, selfPin: pin(5) })).toEqual(denied);
    expect(host.pushConfirm).not.toHaveBeenCalled();
    expect(await service.request(confirm(), a)).toMatchObject({ state: "verified", revision: 7 });
    const row = (await devices())[0]!;
    expect(row.settings.enabled).toBe(false);
    expect(Object.values(row.settings.categories)).toEqual(Array(9).fill(false));
    const status = { method: "mobile.push.status", installationId: id(1) } as const;
    expect(await service.request(status, b)).toEqual(denied);
    expect(await service.request(status, a)).toMatchObject({ state: "verified", revision: 7 });
    const bytes = await readFile(join(root, "mobile-push-settings.json"), "utf8");
    for (const secret of [register().tokenHex, register().key, confirm().nonce, register().topic]) {
      expect(bytes).not.toContain(secret);
      expect(JSON.stringify([row, pending])).not.toContain(secret);
    }
    expect(JSON.stringify(row)).not.toContain(register().link);
    expect(await service.request({ method: "mobile.push.configure", installationId: id(1), expectedRevision: 0, patch: { enabled: true } }, local)).toEqual(stale);
  });

  it("keeps verified no-ops, rotates without consent, and drops by host revision, not the desktop CAS", async () => {
    const { service, host, devices, enroll } = await rig();
    const first = await enroll();
    host.pushRegister.mockResolvedValueOnce({ code: "verified", revision: 7, validUntilMs: 110_000 });
    await service.request({ ...register(), expectedRevision: 7 }, a);
    expect((await devices())[0]).toEqual({ ...first, validUntilMs: 110_000 });
    host.pushRegister.mockResolvedValueOnce({ code: "pending", revision: 8 });
    await service.request({ ...register(), link: id(20), expectedRevision: 7 }, a);
    const second = (await devices())[0]!;
    expect(second.settings.enabled).toBe(false);
    expect(second.settings.categories.replyDone).toBe(false);
    const remove = { method: "mobile.push.remove", installationId: id(1), expectedRevision: first.revision } as const;
    expect(await service.request(remove, local)).toEqual(stale);
    expect(await service.request({ ...remove, expectedRevision: second.revision }, local)).toEqual({ ok: true });
    expect(host.pushDrop).toHaveBeenCalledWith({ peerPin: a.peerPin, selfPin, installationId: id(1), link: id(20), expectedRevision: 8 });
    expect(await devices()).toEqual([]);
  });

  it("starts over with no consent following host expiry, including a new, smaller host epoch", async () => {
    const { service, host, devices, enroll } = await rig();
    await enroll();
    const status = { method: "mobile.push.status", installationId: id(1) } as const;
    host.pushStatus.mockResolvedValue({ code: "disabled", revision: 0 });
    expect(await service.request(status, a)).toEqual({ ok: true, state: "disabled", revision: 0 });
    expect((await devices())[0]).toMatchObject({ state: "disabled", settings: { enabled: false, categories: { replyDone: false } } });
    host.pushRegister.mockResolvedValueOnce({ code: "pending", revision: 3, validUntilMs: 120_000 });
    expect(await service.request(register(), a)).toMatchObject({ state: "pending", revision: 3 });
    host.pushConfirm.mockResolvedValueOnce({ code: "verified", revision: 3, validUntilMs: 130_000 });
    expect(await service.request({ ...confirm(), expectedRevision: 3 }, a)).toMatchObject({ state: "verified", revision: 3 });
    const row = (await devices())[0]!;
    expect(row.settings.enabled).toBe(false);
    expect(Object.values(row.settings.categories)).toEqual(Array(9).fill(false));
  });

  it("requires a corroborated host revision when recovering a lost response and reports a refused drop", async () => {
    const { service, host, devices } = await rig();
    expect(await service.request({ ...register(), expectedRevision: 42 }, a)).toEqual(stale);
    expect(host.pushRegister).not.toHaveBeenCalled();
    host.pushRegister.mockResolvedValueOnce({ code: "verified", revision: 7 });
    expect(await service.request({ ...register(), expectedRevision: 7 }, a)).toMatchObject({ state: "verified", revision: 7 });
    const row = (await devices())[0]!;
    expect(row.settings.enabled).toBe(false);
    host.pushDrop.mockResolvedValueOnce({ code: "invalid-registration", revision: 0 });
    expect(await service.request({ method: "mobile.push.remove", installationId: id(1), expectedRevision: row.revision }, local))
      .toEqual({ ok: false, code: "invalid-registration" });
    expect(await devices()).toEqual([]);
  });

  it("can unregister offline, even if a pending confirmation resolves late, and never logs host failures", async () => {
    const { service, host, devices, capabilities } = await rig();
    host.pushRegister.mockRejectedValueOnce(new Error(register().tokenHex));
    expect(await service.request(register(), a)).toEqual({ ok: false, code: "unavailable" });
    await service.request(register(), a);
    let resolve!: () => void, entered!: () => void;
    const confirming = new Promise<void>(r => { entered = r; });
    host.pushConfirm.mockImplementationOnce(() => new Promise(r => {
      resolve = () => r({ code: "verified", revision: 7 });
      entered();
    }));
    const answer = service.request(confirm(), a);
    await confirming;
    capabilities.length = 0;
    const drop = { method: "mobile.push.unregister", installationId: id(1), expectedRevision: 7, link: id(11) } as const;
    expect(await service.request(drop, b)).toEqual(denied);
    expect(await service.request({ ...drop, expectedRevision: 8 }, a)).toEqual(stale);
    expect(await service.request(drop, a)).toEqual({ ok: true });
    resolve();
    expect(await answer).toEqual(stale);
    expect(await devices()).toEqual([]);
    expect(await service.request(drop, a)).toEqual({ ok: true });
  });
});

describe("per-installation delivery", () => {
  it("addresses only the matching global socket even across simultaneous reconnects", async () => {
    const file = await readFile(join(__dirname, "server.ts"), "utf8");
    const source = ts.createSourceFile("server.ts", file, ts.ScriptTarget.Latest, true);
    const functions = source.statements.filter(s => ts.isFunctionDeclaration(s) && ["sendPush", "sendMobileNotice"].includes(s.name?.text ?? ""));
    const js = ts.transpileModule(functions.map(f => f.getText(source)).join("\n"),
      { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText;
    const clients = new Map();
    const send = new Function("clients", "pushReaches", js + "\nreturn sendMobileNotice;")(clients, pushReaches);
    const target = { peerPin: a.peerPin, selfPin, window: a.window, clientId: "phone", trustAddedAt: 1 };
    const entry = { actor: "remote", conversationId: "", clientId: "phone", selfPin, asker: { computer: a.peerPin, window: a.window } };
    const add = (extra: object) => {
      const client = { send: vi.fn() };
      clients.set(client, { ...entry, ...extra });
      return client;
    };
    const others = [
      { actor: "local" }, { conversationId: "chat" }, { clientId: "other" }, { selfPin: pin(8) }, { asker: null },
      { asker: { computer: b.peerPin, window: a.window } }, { asker: { computer: a.peerPin, window: b.window } },
    ].map(add);
    const notice = { type: "mobile.notice", eid: id(14), kind: "approval", at: 1, conversationId: "chat" };
    expect(send(target, notice)).toBeUndefined();
    const socket = add({});
    const active = send(target, notice);
    expect(active()).toBe(true);
    expect(JSON.parse(socket.send.mock.calls[0]![0])).toEqual(notice);
    const reconnected = add({});
    expect(active()).toBe(false);
    send(target, notice);
    expect(reconnected.send).toHaveBeenCalledTimes(1);
    expect(socket.send).toHaveBeenCalledTimes(1);
    for (const other of others) expect(other.send).not.toHaveBeenCalled();
  });

  it("keeps receipts distinct for two peers with identical client ids, rejects late and misdirected ACKs", async () => {
    const { service, host, connected, notices, enroll, tick } = await rig();
    await enroll(1);
    await enroll(2);
    connected.add(a.peerPin).add(b.peerPin);
    await service.publish(event(), () => true);
    await service.publish(event(), () => true);
    expect(notices).toHaveLength(2);
    const [one, two] = notices.map(n => mobileOpaqueIdSchema.parse(n.notice.eid)) as [string, string];
    expect(one).not.toBe(two);
    expect(notices.map(n => n.target.clientId)).toEqual(["phone", "phone"]);
    expect(await service.request(seen(one), b)).toEqual(denied);
    expect(await service.request(seen(one, "wrong-chat"), a)).toEqual(denied);
    expect(await service.request(seen(one), { ...a, window: b.window })).toEqual(denied);
    expect(await service.request(seen(one), a)).toEqual({ ok: true });
    expect(await service.request(seen(one), a)).toEqual(denied);
    await tick(349);
    expect(host.pushSend).not.toHaveBeenCalled();
    await tick(1);
    expect(await service.request(seen(two), b)).toEqual(denied);
    expect(host.pushSend).toHaveBeenCalledTimes(1);
    expect(host.pushSend).toHaveBeenCalledWith(expect.objectContaining({ peerPin: b.peerPin, eid: two, ttlSec: 600 }));
  });

  it.each(["disconnect", "client", "window"])("does not grant credit after a %s change", async mode => {
    const { service, host, connected, notices, enroll, tick } = await rig();
    await enroll();
    connected.add(a.peerPin);
    await service.publish(event(), () => true);
    if (mode === "disconnect") connected.clear();
    else if (mode === "client") await service.environments(a, "different");
    else await service.environments({ ...a, window: b.window }, "phone");
    expect(await service.request(seen(notices[0]!.notice.eid), a)).toEqual(denied);
    await tick(350);
    expect(host.pushSend).toHaveBeenCalledTimes(1);
  });

  it.each(["approval", "question", "blockingError", "replyDone", "botRing", "callback"] as const)(
    "delivers %s immediately offline with a content-free route and the proper TTL", async kind => {
      const { service, host, enroll, tick, notices } = await rig();
      const device = await enroll(1, [kind]);
      await service.publish(event(kind), () => true);
      await tick(0);
      expect(notices).toEqual([]);
      const sent = host.pushSend.mock.calls[0]![0];
      const ring = kind === "botRing" || kind === "callback";
      expect(sent.ttlSec).toBe(ring ? 0 : kind === "approval" || kind === "question" ? 300 : 600);
      expect(mobilePushRouteSchema.parse(sent.route)).toEqual({
        conversationId: "chat", kind, subjectId: "subject", issuedAtMs: 10_000, validUntilMs: 86_410_000,
        ...(ring ? { actionUntilMs: 11_000 } : {}),
      });
      expect(await service.desktopStatus()).toEqual({ [device.revision]: { available: true, lastOutcome: { code: "accepted", at: 10_000 } } });
    });

  it("gives a live ring only 150ms and never sends after answer", async () => {
    const { service, host, enroll, tick, connected } = await rig();
    await enroll(1, ["botRing"]);
    connected.add(a.peerPin);
    let ringing = true;
    await service.publish(event("botRing"), () => ringing);
    await tick(149);
    ringing = false;
    await tick(1);
    expect(host.pushSend).not.toHaveBeenCalled();
    await service.publish(event("botRing", "next"), () => true);
    await tick(149);
    expect(host.pushSend).not.toHaveBeenCalled();
    await tick(1);
    expect(host.pushSend).toHaveBeenCalledTimes(1);
  });

  it.each(["master", "category", "permission", "quiet", "resolution", "expired", "trust", "relay", "policy", "desktop"])(
    "rechecks %s during foreground suppression and never replays the backlog", async reason => {
      const { service, desktop, desktopSettings, root, trusted, host, capabilities, notices, enroll, tick, connected } = await rig();
      const row = await enroll(1, ["question"]);
      connected.add(a.peerPin);
      const question = event("question");
      let pending = true;
      await service.publish(question, () => pending);
      expect(notices).toHaveLength(1);
      if (reason === "master") desktop.enabled = false;
      if (reason === "category") desktop.categories.ask = false;
      if (reason === "quiet") desktop.dnd = "on";
      if (reason === "resolution") pending = false;
      if (reason === "expired") vi.setSystemTime(100_000);
      if (reason === "trust") trusted[0]!.addedAt++;
      if (reason === "relay") capabilities.length = 0;
      if (reason === "policy") await writeFile(join(root, "mobile-push-settings.json"), "broken");
      if (reason === "desktop") desktopSettings.mockRejectedValueOnce(new Error("broken"));
      if (reason === "permission") await service.request({
        method: "mobile.push.configure", installationId: id(1), expectedRevision: row.revision, patch: { enabled: false },
      }, local);
      await tick(350);
      desktop.dnd = "off";
      await service.publish(question, () => true);
      await tick(1000);
      expect(host.pushSend).not.toHaveBeenCalled();
    });

  it("keeps the end-of-Quiete boundary across a slow lookup and only delivers a new event", async () => {
    const { service, desktop, host, enroll, tick } = await rig();
    await enroll();
    desktop.dnd = "morning";
    desktop.dndUntil = Date.now() + 1;
    const silent = service.publish(event(), () => true);
    vi.setSystemTime(desktop.dndUntil);
    await silent;
    await service.publish(event("replyDone", "new"), () => true);
    await tick(0);
    expect(host.pushSend.mock.calls.map(([s]) => s.route.subjectId)).toEqual(["new"]);
  });

  it("observes a revocation completed while the final desktop settings read was stalled", async () => {
    const { service, desktop, desktopSettings, host, enroll, tick } = await rig();
    const row = await enroll();
    let release!: () => void;
    desktopSettings.mockResolvedValueOnce(desktop).mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve(desktop);
    }));
    await service.publish(event(), () => true);
    await tick(0);
    expect(await service.request({
      method: "mobile.push.configure", installationId: id(1), expectedRevision: row.revision, patch: { enabled: false },
    }, local)).toMatchObject({ ok: true });
    release();
    await tick(0);
    expect(host.pushSend).not.toHaveBeenCalled();
  });

  it.each(["resolved", "capabilities", "shutdown"])("cancels the live receipt and its timer on %s", async change => {
    const { service, host, enroll, connected, notices, tick } = await rig();
    await enroll(1, ["question"]);
    connected.add(a.peerPin);
    await service.publish(event("question"), () => true);
    expect(notices).toHaveLength(1);
    if (change === "resolved") service.resolved("subject");
    else if (change === "capabilities") host.onPushCapabilities.mock.calls[0]![0]([]);
    else service.close();
    expect(await service.request(seen(notices[0]!.notice.eid), a)).toMatchObject({ ok: false });
    await tick(360);
    expect(host.pushSend).not.toHaveBeenCalled();
  });

  it("resumes policy after restart without restoring old sockets or replaying requests", async () => {
    const { service, host, enroll, connected, options, notices, tick } = await rig();
    await enroll();
    connected.add(a.peerPin);
    await service.publish(event(), () => true);
    service.close();
    const restarted = new MobilePushService(options);
    try {
      await tick(350);
      expect(host.pushSend).not.toHaveBeenCalled();
      await restarted.publish(event("replyDone", "fresh"), () => true);
      await tick(0);
      expect(notices).toHaveLength(1);
      expect(host.pushSend.mock.calls.map(([s]) => s.route.subjectId)).toEqual(["fresh"]);
    } finally { restarted.close(); }
  });

  it("reuses the exact eid and route once on transient failure, never resends a duplicate", async () => {
    const { service, host, enroll, tick } = await rig();
    await enroll();
    host.pushSend.mockResolvedValueOnce({ code: "temporary", revision: 7, retryAfterMs: 300 })
      .mockResolvedValueOnce({ code: "duplicate", revision: 7 });
    const message = event();
    await service.publish(message, () => true);
    await tick(0);
    await service.publish(message, () => true);
    await tick(299);
    expect(host.pushSend).toHaveBeenCalledTimes(1);
    await tick(1);
    await tick(1000);
    expect(host.pushSend).toHaveBeenCalledTimes(2);
    expect(host.pushSend.mock.calls[1]).toEqual(host.pushSend.mock.calls[0]);
  });

  it.each([true, false])("prefers an eligible call over a question over an outcome, in either order (reverse=%s)", async reverse => {
    const { service, enroll, host, tick } = await rig();
    await enroll(1, ["replyDone", "question", "callback"]);
    await enroll(2, ["replyDone", "question"]);
    const events = [event(), event("question", "ask"), event("callback", "call")];
    for (const e of reverse ? events.reverse() : events) await service.publish(e, () => true);
    await tick(25);
    expect(host.pushSend.mock.calls.map(([s]) => [s.peerPin, s.route.kind]).sort()).toEqual([[a.peerPin, "callback"], [b.peerPin, "question"]].sort());
  });
});

describe("engine post-commit boundary", () => {
  function sink() {
    return {
      publish: vi.fn<(event: MobileEvent, useful: () => boolean) => Promise<void> | void>(),
      resolved: vi.fn(), request: vi.fn(),
    };
  }

  it("uses only the committed ordinary turn, with a visible answer or a final error, and isolates sink failures", async () => {
    const mobilePush = sink();
    const { engine, db, root, pushes } = await setup(async ctx => {
      if (ctx.text === "stop") throw new ProviderInterrupted();
      if (ctx.text === "failed" || ctx.text === "retry") throw new ProviderFailure({
        class: "provider", message: "private diagnostic", retryable: ctx.text === "retry", evidence: "structured",
      });
      if (ctx.text === "silent") return;
      const out = new TurnEmitter(ctx);
      out.start("reply", "assistant", "Answer", "private answer", {}, {
        ...(ctx.text === "comment" ? { responsePhase: "commentary" } : {}),
        ...(ctx.text === "voice" ? { voice: true } : {}),
      });
      out.complete("reply");
    }, {}, { mobilePush });
    const conversationId = (await chat(engine, root)).id;
    const committed: boolean[] = [];
    mobilePush.publish.mockImplementation((event, useful) => {
      committed.push(useful() && db.turns(conversationId).some(t => t.id === event.subjectId && !!t.endSeq) &&
        pushes.some(p => p.type === "events" && p.events.some(e => e.type === "turn.completed" && e.turnId === event.subjectId)));
      if (event.kind === "blockingError") throw new Error("offline");
      return Promise.reject(new Error("offline"));
    });
    for (const text of ["silent", "voice", "comment", "retry", "stop", "failed", "normal"]) {
      await engine.request({ method: "run.start", conversationId, text });
      await idle(engine);
    }
    expect(committed).toEqual([true, true]);
    expect(mobilePush.publish.mock.calls.map(([e]) => e.kind)).toEqual(["blockingError", "replyDone"]);
    expect(JSON.stringify(mobilePush.publish.mock.calls)).not.toContain("private");
    expect(db.turns(conversationId).at(-1)?.status).toBe("completed");
    expect(engine.storageFailure).toBeUndefined();
    expect(pushes.some(p => p.type === "mobile.notice")).toBe(false);
  });

  it("never dispatches a rolled-back terminal group", async () => {
    const mobilePush = sink();
    const root = await mkdtemp(join(tmpdir(), "mobile-rollback-"));
    const { engine, db } = await open(root, async ctx => say(ctx, "a", "answer"), orchestraSettingsSchema.parse({}), { mobilePush });
    cleanup.push(async () => {
      await engine.close().catch(() => {});
      db.close();
      await rm(root, { force: true, recursive: true });
    });
    const conversationId = (await chat(engine, root)).id;
    const append = db.append.bind(db);
    vi.spyOn(db, "append").mockImplementation(events => {
      if (events.some(e => e.type === "turn.completed")) throw new Error("disk full");
      return append(events);
    });
    await engine.request({ method: "run.start", conversationId, text: "work" });
    await until(() => engine.storageFailure);
    expect(mobilePush.publish).not.toHaveBeenCalled();
    expect(db.turns(conversationId).at(-1)?.endSeq).toBeNull();
  });

  it("publishes only new committed requests, cancels on resolution and ignores the recovered baseline", async () => {
    const mobilePush = sink();
    const { engine, root, db } = await setup(async ctx => {
      new TurnEmitter(ctx).session("provider");
      await ctx.approve({ title: "title", detail: "private", questions: [{ id: "q", question: "private", options: ["a", "b"] }] });
      await ctx.approve({ title: "title", detail: "private" });
    }, {}, { mobilePush });
    const conversationId = (await chat(engine, root)).id;
    await engine.request({ method: "run.start", conversationId, text: "work" });
    const [question, pending] = await until(() => mobilePush.publish.mock.calls[0]);
    expect(question.kind).toBe("question");
    expect(pending()).toBe(true);
    expect(db.questions()[0]?.approval.id).toBe(question.subjectId);
    const copy = await mkdtemp(join(tmpdir(), "mobile-recovery-"));
    const journal = new Database(join(copy, "test.sqlite"));
    journal.append(db.journal(conversationId, 0, 1000));
    journal.close();
    const after = sink();
    const reopened = await open(copy, async () => {}, orchestraSettingsSchema.parse({}), { mobilePush: after });
    cleanup.push(async () => {
      await reopened.engine.close();
      reopened.db.close();
      await rm(copy, { recursive: true, force: true });
    });
    expect(reopened.engine.approvals.size).toBe(1);
    (reopened.engine as unknown as { pushApprovals(id: string): void }).pushApprovals(question.subjectId);
    expect(after.publish).not.toHaveBeenCalled();

    const answer = (request: MobileEvent) => engine.request({
      method: "approval.resolve", conversationId, runId: request.runId, id: request.subjectId, allow: true,
      ...(request.kind === "question" ? { answers: { q: "a" } } : {}),
    });
    (engine as unknown as { pushApprovals(id: string): void }).pushApprovals(question.subjectId);
    expect(mobilePush.publish).toHaveBeenCalledTimes(1);
    await answer(question);
    expect(pending()).toBe(false);
    expect(mobilePush.resolved).toHaveBeenCalledWith(question.subjectId);
    const [permission, openPermission] = await until(() => mobilePush.publish.mock.calls[1]);
    expect(permission.kind).toBe("approval");
    expect(openPermission()).toBe(true);
    await answer(permission);
    await idle(engine);
    expect(openPermission()).toBe(false);
    expect(mobilePush.publish).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mobilePush.publish.mock.calls)).not.toContain("private");
  });

  it("uses the saved private invitation, not a Bot's reply or a human-readable call reason", async () => {
    const mobilePush = sink();
    const root = await mkdtemp(join(tmpdir(), "mobile-ring-"));
    cleanup.push(() => rm(root, { recursive: true, force: true }));
    const { engine } = await setup(async ctx => say(ctx, "r", "never a reply push"), {}, {
      mobilePush, botsRoot: join(root, "bots"), voiceCallsDir: join(root, "calls"),
      realtimeDrivers: { grok: { defaultVoice: "eve", sampleRate: 24000, status: async () => ({ available: true }) } },
    });
    const { id: conversationId } = await engine.request({
      method: "bot.create", selection: { provider: "codex" }, profile: { name: "Ada", description: "Test" },
    }) as Conversation;
    await engine.request({ method: "run.start", conversationId, text: "work" });
    await idle(engine);
    expect(mobilePush.publish).not.toHaveBeenCalled();
    await engine.request({ method: "bot.update", conversationId, patch: { voice: { engine: "grok", allowIncomingCalls: true } } });
    const { id: callId } = await engine.request({ method: "voice.call.ring", conversationId, reason: "Richiamata privata" }) as { id: string };
    const [invite, ringing] = mobilePush.publish.mock.calls[0]!;
    expect(invite).toMatchObject({ kind: "botRing", subjectId: callId, allowIncomingCalls: true });
    expect(JSON.stringify(invite)).not.toMatch(/Ada|privata/);
    expect(ringing()).toBe(true);
    await engine.request({ method: "voice.call.decline", callId });
    expect(ringing()).toBe(false);
  });

  it("exposes synthetic status only on the owner's settings read, never to remote or agent callers", async () => {
    const desktopStatus = vi.fn(async () => ({ 1: { available: false } }));
    const { engine } = await setup(async () => {}, {}, { mobilePush: { ...sink(), desktopStatus } });
    const cmd = { method: "notifications.settings.read" };
    const read = (actor: "local" | "remote", by: "user" | "agent") =>
      engine.request(cmd, undefined, undefined, undefined, by, actor, a.peerPin, selfPin, { mobileOwner: true });
    expect(await engine.request(cmd)).not.toHaveProperty("mobile");
    expect(await read("remote", "user")).not.toHaveProperty("mobile");
    expect(await read("local", "agent")).not.toHaveProperty("mobile");
    expect(await read("local", "user")).toMatchObject({ mobile: { 1: { available: false } } });
    expect(desktopStatus).toHaveBeenCalledTimes(1);
  });
});
