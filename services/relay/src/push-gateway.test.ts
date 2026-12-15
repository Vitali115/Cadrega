import { generateKeyPairSync, randomBytes, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import type { Credential, Transport } from "./apns";
import { Gateway, type GatewayStorage } from "./push-gateway";
import { randomId } from "./protocol";
import type { PushCommand, PushHost } from "./push-protocol";

const MIN = 60000, DAY = 1440 * MIN;
const token = () => randomBytes(32).toString("hex");
const owner = (): PushHost => ({ room: randomId(32), hostKey: randomId(44) });
const registration = () => ({
  v: 1 as const, id: randomId(16), link: randomId(16), revision: 1, env: "production" as const, tokenHex: token(),
});
type Registration = ReturnType<typeof registration>;
const begin = (r: Registration) => ({ ...r, t: "push.begin" as const });
const confirm = (r: Registration, nonce: string) => ({ ...r, t: "push.confirm" as const, nonce });
const send = (r: Registration) => ({ ...r, t: "push.send" as const, eid: randomId(16), box: randomId(180), ttl: 300 });
const drop = ({ tokenHex: _token, ...r }: Registration) => ({ ...r, t: "push.drop" as const });
const makeKey = (): Credential => ({
  env: "production", topic: "app.cadrega.test", kid: "K123456789", team: "T123456789",
  pem: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
});
const key = makeKey();
const accepted = async () => new Response(null, { status: 200 });
const databases: DatabaseSync[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const db of databases.splice(0)) db.close();
});

function fixture() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  const clock = { now: 1800000000000, alarm: null as number | null };
  let locked = false;
  const store: GatewayStorage = {
    sql: { exec: (query, ...values) => {
      const rows = db.prepare(query).all(...values);
      return { toArray: () => rows };
    } },
    transactionSync(work) {
      db.exec("BEGIN IMMEDIATE");
      locked = true;
      try {
        const value = work();
        db.exec("COMMIT");
        return value;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      } finally { locked = false; }
    },
    getAlarm: async () => clock.alarm,
    setAlarm: async at => void (clock.alarm = at),
  };
  const provider = vi.fn<Transport>(accepted);
  const equal = vi.fn((a: Uint8Array, b: Uint8Array) => timingSafeEqual(a, b));
  const service = () => new Gateway(store, {
    equal, now: () => clock.now,
    transport: (url, init) => {
      if (locked) throw Error("fetch under lock");
      return provider(url, init);
    },
  });
  const control = { gateway: service(), enabled: true, credential: key };
  const restart = () => { control.gateway = service(); };
  const host = owner(), reg = registration();
  const run = (cmd: PushCommand, who = host) => control.gateway.command(who, cmd, control.credential, () => control.enabled);
  const last = () => provider.mock.calls.at(-1)![1];
  const challenge = () => JSON.parse(String(last().body)).c.nonce as string;
  const jwt = () => new Headers(last().headers).get("authorization")!.slice(7);
  const verify = async (r = reg, h = host) => {
    expect((await run(begin(r), h)).code).toBe("pending");
    expect((await run(confirm(r, challenge()), h)).code).toBe("verified");
  };
  const rows = (table: string) => db.prepare("SELECT * FROM " + table).all();
  const dump = () => JSON.stringify(["registrations", "quota", "events", "pauses", "provider"].map(rows));
  return { db, control, restart, clock, host, reg, provider, run, last, challenge, jwt, verify, rows, dump, equal };
}

it("binds a one-time challenge to the host, generation, environment, topic and token", async () => {
  const f = fixture();
  const { reg, run, host, clock } = f;
  expect((await run(send(reg))).code).toBe("invalid-registration");
  expect(await run(begin(reg))).toEqual({ code: "pending", validUntilMs: clock.now + 5 * MIN });
  const nonce = f.challenge();
  expect(Buffer.from(nonce, "base64url")).toHaveLength(16);
  expect(f.dump()).not.toContain(nonce);
  f.restart();
  const cmd = confirm(reg, nonce);
  for (const change of [{ room: randomId(32) }, { hostKey: randomId(44) }])
    expect((await run(cmd, { ...host, ...change })).code).toBe("invalid-registration");
  for (const change of [{ revision: 2 }, { link: randomId(16) }, { tokenHex: token() }, { nonce: randomId(16) }])
    expect((await run({ ...cmd, ...change })).code).toBe("invalid-registration");
  f.control.credential = { ...key, topic: "app.another.test" };
  expect((await run(cmd)).code).toBe("invalid-registration");
  f.control.credential = key;
  expect((await run({ ...cmd, env: "development" })).code).toBe("unavailable");
  expect((await run(send(reg))).code).toBe("invalid-registration");
  clock.now += 5 * MIN - 1;
  const both = await Promise.all([run(cmd), run(cmd)]);
  expect(both.map(r => r.code).sort()).toEqual(["invalid-registration", "verified"]);
  expect(f.equal).toHaveBeenCalled();
  expect(await run(begin(reg))).toEqual({ code: "verified", validUntilMs: clock.now + 90 * DAY });
  expect(f.provider).toHaveBeenCalledTimes(1);
  expect(f.rows("registrations")[0].proof).toBeNull();
  clock.now += 90 * DAY - 1;
  expect((await run(send(reg))).code).toBe("accepted");
  clock.now++;
  expect((await run(send(reg))).code).toBe("invalid-registration");
  expect(f.rows("events")).toEqual([]);
});

it("cleans up at the exact challenge deadline and on the gateway's own alarms after eviction", async () => {
  const f = fixture();
  await f.run(begin(f.reg));
  const cmd = confirm(f.reg, f.challenge());
  expect(f.clock.alarm).toBe(f.clock.now + 5 * MIN);
  f.clock.now = f.clock.alarm!;
  expect((await f.run(cmd)).code).toBe("invalid-registration");
  f.restart();
  f.clock.alarm = null;
  await f.control.gateway.alarm();
  expect(f.clock.alarm).toBe(f.clock.now + 45 * MIN);
  f.clock.now = f.clock.alarm!;
  f.clock.alarm = null;
  await f.control.gateway.alarm();
  expect(f.rows("provider")).toEqual([]);
  f.clock.now += DAY;
  f.clock.alarm = null;
  await f.control.gateway.alarm();
  expect(f.clock.alarm).toBeNull();
  expect(f.dump()).toBe("[[],[],[],[],[]]");
});

it("reserves dedup before transport, retains uncertain sends and stores no raw material", async () => {
  const f = fixture();
  await f.verify();
  const challenge = f.challenge(), jwt = f.jwt();
  const cmd = send(f.reg);
  let reject!: (error: Error) => void;
  f.provider.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  const first = f.run(cmd);
  await vi.waitFor(() => expect(f.provider).toHaveBeenCalledTimes(2));
  expect(await f.run({ ...cmd, id: randomId(16) })).toEqual({ code: "duplicate" });
  const dump = f.dump();
  for (const raw of [challenge, jwt, f.reg.tokenHex, cmd.link, cmd.id, cmd.eid, cmd.box, f.host.room, f.host.hostKey,
    key.pem.slice(40, 100), "Cadrega", "https:", "apns", "bearer "]) expect(dump).not.toContain(raw);
  reject(new Error("provider " + f.reg.tokenHex));
  expect(await first).toEqual({ code: "temporary" });
  f.restart();
  expect(await f.run(cmd)).toEqual({ code: "duplicate" });
  expect(f.provider).toHaveBeenCalledTimes(2);
  f.clock.now += 15 * MIN;
  expect(await f.run(cmd)).toEqual({ code: "accepted" });
});

it("permits scoped drop and room invalidation while disabled, retaining other Macs and anti-abuse limits", async () => {
  const f = fixture();
  const other = owner(), next = { ...f.reg, revision: 2 };
  await f.verify();
  f.clock.now += 10 * MIN;
  await f.verify(f.reg, other);
  f.clock.now += 10 * MIN;
  await f.verify(next);
  f.control.enabled = false;
  f.control.credential = { ...key, pem: "" };
  expect(await f.run(send(f.reg))).toEqual({ code: "disabled" });
  expect(await f.run(drop(f.reg))).toEqual({ code: "accepted" });
  expect(await f.run(drop(f.reg))).toEqual({ code: "accepted" });
  f.control.enabled = true;
  f.control.credential = key;
  expect((await f.run(send(f.reg))).code).toBe("invalid-registration");
  expect((await f.run(send(next))).code).toBe("accepted");
  await f.control.gateway.invalidateRoom(f.host);
  expect((await f.run(send(next))).code).toBe("invalid-registration");
  expect((await f.run(send(f.reg), other)).code).toBe("accepted");
  expect((await f.run(begin(f.reg))).code).toBe("throttled");
  expect(f.rows("registrations")).toHaveLength(1);
});

it("limits proofs across rooms to one per ten minutes and three per rolling day, even after failure", async () => {
  const f = fixture();
  f.provider.mockRejectedValueOnce(new Error("test"));
  expect(await f.run(begin(f.reg))).toEqual({ code: "temporary" });
  expect(f.rows("registrations")).toHaveLength(0);
  expect(await f.run(begin(f.reg), owner())).toEqual({ code: "throttled", retryAfterMs: 10 * MIN });
  for (let i = 0; i < 2; i++) {
    f.clock.now += 10 * MIN;
    expect((await f.run(begin(f.reg), owner())).code).toBe("pending");
  }
  f.clock.now += 10 * MIN;
  expect(await f.run(begin(f.reg), owner())).toEqual({ code: "throttled", retryAfterMs: DAY - 30 * MIN });
  f.clock.now += DAY - 30 * MIN;
  expect((await f.run(begin(f.reg), owner())).code).toBe("pending");
});

it("limits a host to two pending proofs and a room to five per hour", async () => {
  const f = fixture();
  for (let i = 0; i < 5; i++) {
    if (i === 2 || i === 4) {
      expect((await f.run(begin(registration()))).code).toBe("throttled");
      f.clock.now += 5 * MIN;
    }
    expect((await f.run(begin(registration()))).code).toBe("pending");
  }
  expect(await f.run(begin(registration()), { ...f.host, hostKey: randomId(44) })).toEqual({ code: "throttled", retryAfterMs: 50 * MIN });
  expect(f.provider).toHaveBeenCalledTimes(5);
});

it("checks global budgets before allocating keys even with fresh rooms, devices and eids", async () => {
  const f = fixture();
  await f.verify();
  for (let i = 1; i < 60; i++) expect((await f.run(begin(registration()), owner())).code).toBe("pending");
  const before = f.dump();
  expect(await f.run(begin(registration()), owner())).toEqual({ code: "throttled", retryAfterMs: MIN });
  expect(f.dump()).toEqual(before);
  const insert = f.db.prepare("INSERT INTO quota VALUES ('send', ?, ?, ?, ?)");
  for (let i = 0; i < 600; i++) insert.run(randomId(32), randomId(32), f.clock.now, f.clock.now + 60 * MIN);
  expect(await f.run(send(f.reg))).toEqual({ code: "throttled", retryAfterMs: MIN });
  expect(f.rows("events")).toHaveLength(0);
});

it("bounds bursts by room and across rooms by device", async () => {
  const f = fixture(), other = owner(), second = registration();
  await f.verify();
  f.clock.now += 10 * MIN;
  await f.verify(f.reg, other);
  await f.verify(second);
  for (let i = 0; i < 3; i++) expect((await f.run(send(f.reg))).code).toBe("accepted");
  expect((await f.run(send(f.reg), other)).code).toBe("throttled");
  expect((await f.run(send(second))).code).toBe("throttled");
  f.clock.now += 6000;
  expect((await f.run(send(second))).code).toBe("accepted");
  expect(await f.run(send(second))).toEqual({ code: "throttled", retryAfterMs: 6000 });
});

it("enforces 10/minute and 100/hour over sliding windows", async () => {
  const f = fixture();
  await f.verify();
  for (let minute = 0; minute < 10; minute++) {
    for (let n = 0; n < 10; n++) {
      expect((await f.run(send(f.reg))).code).toBe("accepted");
      f.clock.now += 5000;
    }
    expect(await f.run(send(f.reg))).toEqual({ code: "throttled", retryAfterMs: 10000 });
    f.clock.now += 10000;
  }
  expect(await f.run(send(f.reg))).toEqual({ code: "throttled", retryAfterMs: 50 * MIN });
  f.clock.now += 50 * MIN;
  expect((await f.run(send(f.reg))).code).toBe("accepted");
});

it("reuses encrypted JWT through cold starts at 49 min, renews once at 50, keeps it at 60 and rotates with the key", async () => {
  const f = fixture();
  const sign = vi.spyOn(crypto.subtle, "sign");
  await f.verify();
  const original = f.jwt();
  f.clock.now += 49 * MIN;
  f.restart();
  await f.run(send(f.reg));
  expect(f.jwt()).toBe(original);
  f.clock.now += MIN;
  f.restart();
  const results = await Promise.all([f.run(send(f.reg)), f.run(send(f.reg)), f.run(send(f.reg))]);
  expect(results.map(r => r.code)).toEqual(["accepted", "accepted", "accepted"]);
  const renewed = f.jwt();
  expect(renewed).not.toBe(original);
  expect(sign).toHaveBeenCalledTimes(2);
  f.clock.now += 10 * MIN;
  f.restart();
  await f.run(send(f.reg));
  expect(f.jwt()).toBe(renewed);
  f.control.credential = makeKey();
  await f.run(send(f.reg));
  expect(f.jwt()).not.toBe(renewed);
  expect(sign).toHaveBeenCalledTimes(3);
});

it("coordinates concurrent 403 refresh, retries each rejection only once and limits a second wave", async () => {
  const f = fixture();
  const sign = vi.spyOn(crypto.subtle, "sign");
  await f.verify();
  const rejected = f.jwt();
  const expired = () => Response.json({ reason: "ExpiredProviderToken" }, { status: 403 });
  f.provider.mockImplementation(async (_url, init) => new Headers(init.headers).get("authorization")!.endsWith(rejected) ? expired() : accepted());
  expect(await Promise.all([f.run(send(f.reg)), f.run(send(f.reg))])).toEqual([{ code: "accepted" }, { code: "accepted" }]);
  expect(sign).toHaveBeenCalledTimes(2);
  expect(f.provider).toHaveBeenCalledTimes(5);
  f.provider.mockImplementation(async () => expired());
  expect(await f.run(send(f.reg))).toEqual({ code: "configuration" });
  expect(sign).toHaveBeenCalledTimes(2);
  expect(f.provider).toHaveBeenCalledTimes(6);
});

it("stops a retry on revoke, TTL expiry or disabled provider", async () => {
  for (const cause of ["drop", "expired", "disabled", "immediate"]) {
    const f = fixture();
    await f.verify();
    f.provider.mockImplementationOnce(async () => {
      if (cause === "drop") await f.run(drop(f.reg));
      if (cause === "disabled") f.control.enabled = false;
      if (cause === "expired") f.clock.now += 300 * MIN;
      return Response.json({ reason: "ExpiredProviderToken" }, { status: 403 });
    });
    const result = await f.run({ ...send(f.reg), ttl: cause === "immediate" ? 0 : 300 });
    expect(result.code).not.toBe("accepted");
    expect(f.provider).toHaveBeenCalledTimes(2);
  }
});

it("honors token and provider backoff separately without a signing storm", async () => {
  const f = fixture();
  const sign = vi.spyOn(crypto.subtle, "sign");
  await f.verify();
  const limited = (reason: string) => Response.json({ reason }, { status: 429, headers: { "Retry-After": "120" } });
  f.provider.mockImplementationOnce(async () => limited("TooManyRequests"));
  expect(await f.run(send(f.reg))).toEqual({ code: "throttled", retryAfterMs: 120000 });
  expect((await f.run(send(f.reg))).code).toBe("throttled");
  f.provider.mockImplementationOnce(async () => limited("TooManyProviderTokenUpdates"));
  expect((await f.run(begin(registration()), owner())).code).toBe("throttled");
  f.restart();
  expect((await f.run(begin(registration()), owner())).code).toBe("throttled");
  expect(f.provider).toHaveBeenCalledTimes(3);
  expect(sign).toHaveBeenCalledTimes(1);
});

it("only a matching invalidation can remove a verifier, even after rotation during fetch", async () => {
  const f = fixture();
  await f.verify();
  const gone = (timestamp: number) => Response.json({ reason: "Unregistered", timestamp }, { status: 410 });
  f.provider.mockImplementationOnce(async () => gone(f.clock.now - 1));
  expect(await f.run(send(f.reg))).toEqual({ code: "temporary" });
  const next = { ...f.reg, revision: 2, tokenHex: token() };
  f.provider.mockImplementationOnce(async () => {
    await f.run(drop(f.reg));
    await f.verify(next);
    return gone(f.clock.now);
  });
  expect(await f.run(send(f.reg))).toEqual({ code: "temporary" });
  expect(await f.run(send(next))).toEqual({ code: "accepted" });
  f.clock.now += MIN;
  f.provider.mockImplementationOnce(async () => gone(f.clock.now));
  expect(await f.run(send(next))).toEqual({ code: "invalid-registration" });
  expect(f.rows("registrations")).toHaveLength(0);
});

it("avoids mass deletion on a wave of bad device tokens and preserves verifiers on configuration errors", async () => {
  const f = fixture();
  const regs = Array.from({ length: 5 }, registration);
  for (const reg of regs) await f.verify(reg);
  f.provider.mockImplementationOnce(async () => Response.json({ reason: "BadTopic" }, { status: 400 }));
  expect(await f.run(send(regs[0]))).toEqual({ code: "configuration" });
  expect(f.rows("registrations")).toHaveLength(5);
  f.provider.mockImplementation(async () => Response.json({ reason: "BadDeviceToken" }, { status: 400 }));
  for (const reg of regs) {
    f.clock.now += 6000;
    await f.run(send(reg));
  }
  expect(f.rows("registrations")).toHaveLength(1);
  expect((await f.run(begin(registration()), owner())).code).toBe("throttled");
});

it("authenticates the encrypted lease and its expiry, failing closed on storage damage", async () => {
  const f = fixture();
  await f.verify();
  f.db.exec("UPDATE provider SET until = until - 1000");
  f.restart();
  expect(await f.run(send(f.reg))).toEqual({ code: "configuration" });
  expect((await f.run(send(f.reg))).code).toBe("throttled");
  expect(f.provider).toHaveBeenCalledTimes(1);
});

it("limits repeated ExpiredProviderToken to one retry with the same delivery, and never replays a 5xx", async () => {
  const f = fixture();
  await f.verify();
  f.provider.mockImplementation(async () => Response.json({ reason: "ExpiredProviderToken" }, { status: 403 }));
  expect(await f.run(send(f.reg))).toEqual({ code: "configuration" });
  const [, first, second] = f.provider.mock.calls;
  expect(f.provider).toHaveBeenCalledTimes(3);
  expect(first[1].body).toBe(second[1].body);
  expect(new Headers(first[1].headers).get("apns-id")).toBe(new Headers(second[1].headers).get("apns-id"));
  expect(new Headers(first[1].headers).get("authorization")).not.toBe(new Headers(second[1].headers).get("authorization"));
  f.provider.mockImplementation(async () => new Response(null, { status: 503 }));
  const event = send(f.reg);
  expect(await f.run(event)).toEqual({ code: "temporary" });
  expect(await f.run(event)).toEqual({ code: "duplicate" });
  expect(f.provider).toHaveBeenCalledTimes(4);
});

it("replaces a cold lease after a full hour and does not sign in a loop on an invalid credential", async () => {
  const f = fixture();
  await f.verify();
  const first = f.jwt();
  f.clock.now += 60 * MIN;
  f.restart();
  expect(await f.run(send(f.reg))).toEqual({ code: "accepted" });
  expect(f.jwt()).not.toBe(first);
  f.control.credential = { ...key, pem: "-----BEGIN PRIVATE KEY-----\nYQ==\n-----END PRIVATE KEY-----" };
  expect(await f.run(send(f.reg))).toEqual({ code: "configuration" });
  expect((await f.run(begin(registration()), owner())).code).toBe("throttled");
  expect(f.provider).toHaveBeenCalledTimes(2);
});
