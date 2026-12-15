import { createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { isPushCommand, type PushCommand, type PushEnv } from "../../../services/relay/src/push-protocol";
import { mobilePushContextSchema, mobilePushRouteSchema } from "../../contracts/src/mobile";
import { openMobilePushRoute, sealMobilePushRoute } from "../../contracts/src/mobile-push-crypto";
import vectors from "../../contracts/src/mobile-push-vectors.json";
import { pushCommandLine, readPushCommand, type HostPushCommand, type HostPushOutcome } from "./host-events";
import { MobilePushHost } from "./mobile-push";
import { DEFAULT_RELAY_URL, roomAt, withRoom, type Room } from "./room";
import { findTrusted, forgetDevice, trustDevice } from "./trust";

const vector = vectors[0]!;
const context = mobilePushContextSchema.parse(vector.context);
const route = mobilePushRouteSchema.parse(vector.route);
const { visitorPin: peerPin, macPin: selfPin, env, installationId, link, topic } = context;
const { eid, key } = vector;
const pins = { peerPin, selfPin };
const tokenHex = "00" + "fe".repeat(63);
const registration = { ...pins, installationId, link, env, topic, key, tokenHex, expectedRevision: 0 };
const nonce = randomBytes(16).toString("base64url");
const delivery = { ...pins, installationId, link, eid, route, ttlSec: 600 };
const DAY = 86_400_000;

function deferred() {
  let resolve!: (outcome: HostPushOutcome) => void;
  const promise = new Promise<HostPushOutcome>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(work: (rig: Awaited<ReturnType<typeof setup>>) => Promise<void>, origin = DEFAULT_RELAY_URL + ":443/") {
  const dir = await mkdtemp(join(tmpdir(), "connect-push-"));
  try {
    await withRoom(dir, async token => {
      const rig = await setup(token, origin);
      try { await work(rig); } finally { await rig.close(); }
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function setup(token: import("./room").RoomHeld, origin: string) {
  const { dir } = token;
  const room = await roomAt(token, origin);
  await trustDevice(dir, peerPin, "Phone");
  const frames: PushCommand[] = [];
  let now = route.issuedAtMs;
  let envs: PushEnv[] = [env];
  const respond = vi.fn(async (command: PushCommand): Promise<HostPushOutcome> => {
    const { revision } = command;
    if (command.t === "push.begin") return { code: "pending", revision, validUntilMs: now + 300_000 };
    if (command.t === "push.confirm") return { code: "verified", revision, validUntilMs: now + 90 * DAY };
    return { code: "accepted", revision };
  });
  const relay = {
    pushCapabilities: () => envs,
    requestPush(_room: Room, command: PushCommand) {
      frames.push(command);
      return respond(command);
    },
  };
  let host = await MobilePushHost.open(token, selfPin, relay, () => now);
  const run = (command: HostPushCommand) => host.handle(readPushCommand(pushCommandLine(command)!.trim())!);
  const register = (input = registration) => run({ id: nonce, t: "register", input });
  const confirm = (expectedRevision: number, current = link) =>
    run({ id: nonce, t: "confirm", input: { ...pins, link: current, expectedRevision, nonce } });
  const status = () => run({ id: nonce, t: "status", input: { ...pins, installationId } });
  const send = (input = delivery) => run({ id: nonce, t: "send", input });
  const verify = async (input = registration) => {
    const pending = await register(input);
    expect(pending.code).toBe("pending");
    const verified = await confirm(pending.revision, input.link);
    expect(verified).toMatchObject({ code: "verified", revision: pending.revision, validUntilMs: now + 30 * DAY });
    return verified.revision;
  };
  return {
    dir, path: join(dir, "mobile-push.bin"), room, frames, respond, run, register, confirm, send, status, verify,
    advance: (ms: number) => { now += ms; },
    environments: (next: PushEnv[]) => { envs = next; },
    async reopen(pin = selfPin, rotate = false) {
      await host.close();
      if (rotate) await roomAt(token, undefined, { fresh: true });
      host = await MobilePushHost.open(token, pin, relay, () => now);
    },
    flush: () => host.flushDrops(),
    reconcile: () => host.reconcile(),
    close: () => host.close(),
  };
}

describe("Connect's private mobile registration", () => {
  it("uses a separate HKDF domain, fresh GCM nonce, private atomic file and authenticated room and trust context", () =>
    fixture(async r => {
      const revision = await r.verify();
      const sealed = await readFile(r.path);
      if (process.platform !== "win32") {
        expect((await stat(r.dir)).mode & 0o777).toBe(0o700);
        expect((await stat(r.path)).mode & 0o777).toBe(0o600);
      }
      for (const secret of [key, peerPin, tokenHex, link, nonce]) expect(sealed.includes(secret)).toBe(false);
      const open = (domain: string) => {
        const raw = r.room.key.export({ type: "pkcs8", format: "der" });
        const wrapping = Buffer.from(hkdfSync("sha256", raw, Buffer.from(r.room.room, "base64url"), domain, 32));
        const cipher = createDecipheriv("aes-256-gcm", wrapping, sealed.subarray(0, 12));
        const aad = Buffer.from(JSON.stringify(["cadrega.push.storage.v1", selfPin, r.room.room, DEFAULT_RELAY_URL]));
        cipher.setAAD(Buffer.concat([aad, sealed.subarray(12, 44)]));
        cipher.setAuthTag(sealed.subarray(-16));
        return JSON.parse(Buffer.concat([cipher.update(sealed.subarray(44, -16)), cipher.final()]).toString());
      };
      expect(() => open("cadrega.push.route.v1")).toThrow();
      expect(open("cadrega.push.storage.v1")).toEqual([{
        v: 1, peerPin, trustAddedAt: (await findTrusted(r.dir, peerPin))!.addedAt, installationId, link, env, topic,
        key, tokenHex, revision, createdAt: route.issuedAtMs, lastConfirmedAt: route.issuedAtMs, state: "verified",
        validUntilMs: route.issuedAtMs + 90 * DAY, expiresAt: route.issuedAtMs + 30 * DAY,
      }]);
      await r.reopen();
      expect((await r.status()).code).toBe("verified");
      await r.register({ ...registration, expectedRevision: revision });
      expect((await readFile(r.path)).subarray(0, 12)).not.toEqual(sealed.subarray(0, 12));
      expect((await readdir(r.dir)).some(name => name.endsWith(".tmp"))).toBe(false);
      expect(r.frames.map(f => f.t)).toEqual(["push.begin", "push.confirm"]);
    }));

  it.each(["ciphertext", "identity", "room"])("does not recover a registration after %s replacement", what =>
    fixture(async r => {
      await r.verify();
      if (what === "ciphertext") {
        const data = await readFile(r.path);
        data[50]! ^= 1;
        await writeFile(r.path, data);
      }
      await r.reopen(what === "identity" ? randomBytes(32).toString("base64url") : selfPin, what === "room");
      expect((await r.send()).code).toBe("invalid-registration");
      expect(existsSync(r.path)).toBe(false);
    }));

  it("interoperates with the Swift vector, binds both pins and reuses a sealed box on retry", () =>
    fixture(async r => {
      const revision = await r.verify();
      expect(sealMobilePushRoute(context, key, eid, route, Buffer.from(vector.nonce, "base64url"))).toBe(vector.box);
      expect(await r.send()).toEqual({ code: "accepted", revision });
      const sent = r.frames.at(-1)!;
      if (sent.t !== "push.send") throw new Error("Missing send");
      expect(r.frames.every(isPushCommand)).toBe(true);
      expect(sent).toMatchObject({ tokenHex, revision, link, env, eid, ttl: 600 });
      expect(openMobilePushRoute(context, key, eid, sent.box)).toEqual(route);
      for (const field of ["macPin", "visitorPin"]) {
        expect(openMobilePushRoute({ ...context, [field]: randomBytes(32).toString("base64url") }, key, eid, sent.box)).toBeNull();
      }
      for (const secret of [key, peerPin, selfPin, route.conversationId, installationId, topic])
        expect(JSON.stringify(r.frames)).not.toContain(secret);
      await r.send();
      expect(r.frames.at(-1)).toMatchObject({ box: sent.box });
      expect((await r.send({ ...delivery, route: { ...route, conversationId: "other" } })).code).toBe("invalid-registration");
    }));

  it("denies custom relay despite advertised capability", () =>
    fixture(async r => {
      expect((await r.register()).code).toBe("unavailable");
      expect((await r.send()).code).toBe("unavailable");
      expect(r.frames).toEqual([]);
    }, "wss://relay.cadrega.app.example.org"));

  it("requires an announcement for this environment and drops locally even while offline", () =>
    fixture(async r => {
      r.environments(["production"]);
      expect((await r.register()).code).toBe("disabled");
      expect(r.frames).toHaveLength(0);
      r.environments([env]);
      const revision = await r.verify();
      r.environments([]);
      expect((await r.send()).code).toBe("unavailable");
      const drop = { t: "drop", id: nonce, input: { ...pins, installationId, link, expectedRevision: revision } } as const;
      expect((await r.run(drop)).code).toBe("accepted");
      expect((await r.run(drop)).code).toBe("accepted");
      expect(r.frames).toHaveLength(2);
      expect(existsSync(r.path)).toBe(false);
      r.environments([env]);
      r.flush();
      expect(r.frames.at(-1)).toMatchObject({ t: "push.drop", link, revision });
    }));

  it("rejects cross-peer operations, wrong self, stale CAS and partial rotations", () =>
    fixture(async r => {
      const other = randomBytes(32).toString("base64url");
      await trustDevice(r.dir, other, "Other");
      const { revision } = await r.register();
      const stranger = { peerPin: other, selfPin };
      expect((await r.register({ ...registration, ...stranger })).code).toBe("invalid-registration");
      expect((await r.run({ t: "confirm", id: nonce, input: { ...stranger, nonce, link, expectedRevision: revision } })).code).toBe("invalid-registration");
      expect((await r.send()).code).toBe("invalid-registration");
      expect((await r.confirm(revision + 1)).code).toBe("invalid-registration");
      expect((await r.confirm(revision)).code).toBe("verified");
      expect((await r.confirm(revision)).code).toBe("invalid-registration");
      for (const patch of [stranger, { selfPin: other }, { installationId: nonce }, { link: nonce }])
        expect((await r.send({ ...delivery, ...patch })).code).toBe("invalid-registration");
      expect((await r.run({ t: "drop", id: nonce, input: { ...stranger, installationId, link } })).code).toBe("accepted");
      expect((await r.run({ t: "drop", id: nonce, input: { ...pins, installationId, expectedRevision: revision + 1 } })).code).toBe("invalid-registration");
      expect((await r.register({ ...registration, expectedRevision: revision, link: nonce })).code).toBe("invalid-registration");
      expect((await r.register({ ...registration, expectedRevision: revision, tokenHex: "12".repeat(32) })).code).toBe("invalid-registration");
      expect((await r.status()).code).toBe("verified");
      expect(r.frames).toHaveLength(2);
    }));

  it.each(["register", "confirm", "send", "status", "reconcile", "startup"] as const)("rechecks the trust epoch on %s and removes stale secrets", op =>
    fixture(async r => {
      const revision = op === "confirm" ? (await r.register()).revision : await r.verify();
      const first = (await findTrusted(r.dir, peerPin))!;
      await forgetDevice(r.dir, peerPin);
      if (op !== "send") {
        const time = vi.spyOn(Date, "now").mockReturnValue(first.addedAt);
        try { await trustDevice(r.dir, peerPin, "Repaired"); } finally { time.mockRestore(); }
        expect((await findTrusted(r.dir, peerPin))!.addedAt).toBeGreaterThan(first.addedAt);
      }
      if (op === "startup") await r.reopen();
      else if (op === "reconcile") await r.reconcile();
      else if (op === "register") expect((await r.register({ ...registration, expectedRevision: revision })).code).toBe("invalid-registration");
      else if (op === "confirm") expect((await r.confirm(revision)).code).toBe("invalid-registration");
      else expect((await r[op]()).code).toBe("invalid-registration");
      expect(existsSync(r.path)).toBe(false);
      expect(r.frames.at(-1)).toMatchObject({ t: "push.drop", revision, link });
      expect(r.frames.some(f => f.t === "push.send")).toBe(false);
    }));

  it("expires after 30 days despite sends or status requests and renews only on unchanged active contact", () =>
    fixture(async r => {
      const revision = await r.verify();
      r.advance(29 * DAY);
      const renewed = await r.register({ ...registration, expectedRevision: revision });
      expect(renewed.validUntilMs).toBe(route.issuedAtMs + 59 * DAY);
      r.advance(29 * DAY);
      const at = route.issuedAtMs + 58 * DAY;
      expect((await r.send({ ...delivery, route: { ...route, issuedAtMs: at, validUntilMs: at + DAY } })).code).toBe("accepted");
      expect((await r.status()).validUntilMs).toBe(renewed.validUntilMs);
      r.advance(DAY);
      expect((await r.send()).code).toBe("invalid-registration");
      expect(existsSync(r.path)).toBe(false);
    }));

  it("caps renewal at the gateway's fixed expiry and never renews pending proof", () =>
    fixture(async r => {
      const first = await r.register();
      r.advance(299_000);
      expect(await r.register({ ...registration, expectedRevision: first.revision })).toEqual(first);
      r.advance(1_000);
      expect((await r.confirm(first.revision)).code).toBe("invalid-registration");
      const revision = await r.verify();
      for (let i = 0; i < 3; i++) {
        r.advance(29 * DAY);
        await r.register({ ...registration, expectedRevision: revision });
      }
      r.advance(3 * DAY);
      expect((await r.status()).code).toBe("invalid-registration");
    }));

  it("rejects confirmation completed after revocation", () =>
    fixture(async r => {
      const { revision } = await r.register();
      const held = deferred();
      r.respond.mockImplementationOnce(() => held.promise);
      const confirm = r.confirm(revision);
      await vi.waitFor(() => expect(r.frames.at(-1)?.t).toBe("push.confirm"));
      await forgetDevice(r.dir, peerPin);
      held.resolve({ code: "verified", revision });
      expect((await confirm).code).toBe("invalid-registration");
      expect(existsSync(r.path)).toBe(false);
    }));

  it("limits a late 410 to the generation sent, including a rotation in flight", () =>
    fixture(async r => {
      const revision = await r.verify();
      r.respond.mockResolvedValueOnce({ code: "invalid-registration", revision: revision + 1 });
      expect((await r.send()).code).toBe("unavailable");
      expect((await r.status()).code).toBe("verified");
      const held = deferred();
      r.respond.mockImplementationOnce(() => held.promise);
      const late = r.send();
      await vi.waitFor(() => expect(r.frames).toHaveLength(4));
      const next = await r.verify({ ...registration, link: nonce, key: randomBytes(32).toString("base64url"), expectedRevision: revision });
      held.resolve({ code: "invalid-registration", revision });
      await late;
      expect(await r.status()).toMatchObject({ code: "verified", revision: next });
      r.respond.mockResolvedValueOnce({ code: "invalid-registration", revision: next });
      expect((await r.send({ ...delivery, link: nonce })).code).toBe("invalid-registration");
      expect(existsSync(r.path)).toBe(false);
    }));
});
