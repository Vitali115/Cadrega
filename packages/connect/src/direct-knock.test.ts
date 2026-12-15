import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { createServer, connect as tcpConnect, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { candidatesOf, directAddress, directPort, ownDirectAddresses, routeOf } from "./direct-address";
import { answerTo, confirmOf, DIRECT, KnockGate, loadHostSecret, makeKnock, pairSecret, readAnswer, readExactly, rightConfirm, windowOf } from "./direct-knock";
import { loopbackAddress } from "./host";
import { loadIdentity } from "./identity";

/**
 * The direct road's one rule for addresses and its knock (docs/connect.md, «La strada diretta»):
 * the pieces alone. The host and the dial with them are in direct.test.ts.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "direct-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const pinA = Buffer.alloc(32, 1).toString("base64url");
const pinB = Buffer.alloc(32, 2).toString("base64url");

describe("the one rule for an address of the direct road", () => {
  it("takes the private IPv4 ranges and IPv6 unique local addresses, in their one spelling", () => {
    for (const ok of ["10.0.0.1", "10.255.255.254", "172.16.0.1", "172.31.255.1", "192.168.1.20", "fd12:3456:789a::2", "fc00::1"]) expect(directAddress(ok)?.address).toBe(ok);
    expect(directAddress("192.168.1.20")?.family).toBe(4);
    expect(directAddress("fd12:3456:789a::2")?.family).toBe(6);
  });

  it("refuses everything else: loopback, wildcard, link-local, CGNAT, public, multicast, broadcast, mapped, other spellings", () => {
    for (const no of [
      "127.0.0.1", "::1", "0.0.0.0", "::", "169.254.1.1", "fe80::1", "fe80::1%en0", "100.64.0.1", "100.101.102.103", "8.8.8.8", "172.32.0.1", "172.15.255.255",
      "11.0.0.1", "224.0.0.1", "255.255.255.255", "ff02::1", "2001:db8::1", "2a00:1450::1", "::ffff:192.168.1.20", "::ffff:c0a8:114", "64:ff9b::c0a8:114",
      "192.168.001.020", "192.168.1.020", "FD12:3456:789A::2", "fd12:3456:789a:0:0:0:0:2", "fd12::3456::2", " 192.168.1.20", "192.168.1.20 ", "localhost", "", 192, null, undefined,
    ])
      expect(directAddress(no), String(no)).toBeUndefined();
  });

  it("takes only high ports", () => {
    expect([1024, 49152, 65535].every(directPort)).toBe(true);
    expect([0, 22, 80, 443, 1023, 65536, 1.5, "8080", -1].some(directPort)).toBe(false);
  });

  it("does not widen the loopback listener: --listen still takes only 127.0.0.1 and [::1]", () => {
    for (const no of ["192.168.1.20:0", "10.0.0.1:4000", "0.0.0.0:0", "[::]:0", "[fd12::2]:0", "localhost:0"]) expect(() => loopbackAddress(no), no).toThrow(/listens only on 127\.0\.0\.1/);
    expect(loopbackAddress("127.0.0.1:0")).toEqual({ host: "127.0.0.1", port: 0 });
  });

  it("listens only on Wi-Fi and Ethernet (en<N>), private addresses, at most eight", () => {
    const iface = (address: string, internal = false) => ({ address, netmask: "255.255.255.0", family: address.includes(":") ? "IPv6" : "IPv4", mac: "", internal, cidr: null }) as any;
    const own = ownDirectAddresses({
      en0: [iface("192.168.50.2"), iface("fe80::1"), iface("fd12:3456:789a::2")],
      en7: [iface("10.0.0.5"), iface("8.8.4.4")],
      utun4: [iface("100.101.102.103"), iface("fd7a:115c:a1e0::1")],
      bridge0: [iface("192.168.2.1")],
      awdl0: [iface("fd00::99")],
      lo0: [iface("127.0.0.1", true)],
      en9: Array.from({ length: 12 }, (_, i) => iface(`10.1.0.${i + 1}`)),
    });
    // IPv4 first, at most four of each family: twelve IPv4 never leave the IPv6 out.
    expect(own.map((o) => `${o.name} ${o.address}`)).toEqual(["en0 192.168.50.2", "en7 10.0.0.5", "en9 10.1.0.1", "en9 10.1.0.2", "en0 fd12:3456:789a::2"]);
    expect(own.some((o) => /utun|bridge|awdl|lo/.test(o.name))).toBe(false);
    // Nor many IPv6 prefixes (a false router's announcements) the IPv4.
    const flood = ownDirectAddresses({ en0: [...Array.from({ length: 12 }, (_, i) => iface(`fd00:${i + 1}::2`)), iface("192.168.50.2")] });
    expect(flood[0]!.address).toBe("192.168.50.2");
    expect(flood).toHaveLength(5);
  });
});

describe("what a caller dials of what its Computer suggests", () => {
  const iface = (address: string, netmask = "255.255.255.0") => ({ address, netmask, family: address.includes(":") ? "IPv6" : "IPv4", mac: "", internal: false, cidr: null }) as any;
  const own = { interfaces: { en0: [iface("192.168.50.30"), iface("fd12:3456:789a::30")], utun3: [iface("10.8.0.2")] }, gateways: ["192.168.50.1"] };

  it("never a gateway, itself, loopback, a privileged port, the internet, its subnet's ends, or another kind", () => {
    const offered = [
      { address: "192.168.50.1", port: 50000, kind: "lan" },
      { address: "192.168.50.30", port: 50000, kind: "lan" },
      { address: "10.8.0.2", port: 50000, kind: "lan" },
      { address: "127.0.0.1", port: 50000, kind: "lan" },
      { address: "192.168.50.2", port: 22, kind: "lan" },
      { address: "93.184.216.34", port: 50000, kind: "lan" },
      { address: "192.168.50.0", port: 50000, kind: "lan" },
      { address: "192.168.50.255", port: 50000, kind: "lan" },
      { address: "192.168.50.2", port: 50000, kind: "tailnet" },
    ];
    expect(candidatesOf(offered, own, 8)).toEqual([]);
  });

  it("the same subnet first, IPv4 before IPv6, at most two, each dialed from an address of its own family", () => {
    const offered = [
      { address: "fd12:3456:789a::2", port: 50001, kind: "lan" },
      { address: "10.20.0.2", port: 50002, kind: "lan" },
      { address: "192.168.50.2", port: 50003, kind: "lan" },
    ];
    expect(candidatesOf(offered, own)).toEqual([
      { address: "192.168.50.2", port: 50003, kind: "lan", family: 4, from: "192.168.50.30", via: "en0", near: true },
      { address: "10.20.0.2", port: 50002, kind: "lan", family: 4, from: "192.168.50.30", via: "en0", near: false },
    ]);
    // Past the eighth tuple nothing is looked at, whatever it is.
    expect(candidatesOf([...Array(8).fill({ address: "8.8.8.8", port: 50000, kind: "lan" }), { address: "192.168.50.2", port: 50000, kind: "lan" }], own)).toEqual([]);
    // No address of its own of that family: not dialed.
    expect(candidatesOf([{ address: "fd00::7", port: 50000, kind: "lan" }], { interfaces: { en0: [iface("192.168.50.30")] }, gateways: [] })).toEqual([]);
  });
});

describe("where a candidate is dialed from: the interface the system's route names", () => {
  const iface = (address: string) => ({ address, netmask: "255.255.255.0", family: address.includes(":") ? "IPv6" : "IPv4", mac: "", internal: false, cidr: null }) as any;
  const net = (leaves: string | undefined | Error, interfaces: Record<string, string[]> = { en0: ["192.168.50.30"], en7: ["192.168.50.31"], utun3: ["100.101.102.4"] }) =>
    ({
      routeTo: async () => (leaves instanceof Error ? Promise.reject(leaves) : leaves),
      interfaces: () => Object.fromEntries(Object.entries(interfaces).map(([name, list]) => [name, list.map(iface)])),
    }) as unknown as Parameters<typeof routeOf>[0];
  const candidate = { address: "192.168.50.2", family: 4 as const };
  it("the route first: dialed from the Wi-Fi or Ethernet it names, even with both on one network (a laptop at its dock)", async () => {
    expect(await routeOf(net("en0"), candidate)).toEqual({ via: "en0", from: "192.168.50.30" });
    expect(await routeOf(net("en7"), candidate)).toEqual({ via: "en7", from: "192.168.50.31" });
    // A hop between private networks (a mesh in router mode): dialed from that interface's own private address.
    expect(await routeOf(net("en0"), { address: "10.20.0.2", family: 4 })).toEqual({ via: "en0", from: "192.168.50.30" });
  });
  it("a tunnel, an interface with no private address of that family, no word from the system: not dialed", async () => {
    expect(await routeOf(net("utun3"), candidate)).toBeUndefined();
    expect(await routeOf(net("bridge0", { bridge0: ["192.168.2.1"] }), candidate)).toBeUndefined();
    expect(await routeOf(net("en1", { en0: ["192.168.50.30"], en1: ["8.8.4.4"] }), candidate)).toBeUndefined();
    expect(await routeOf(net("en0"), { address: "fd12::2", family: 6 })).toBeUndefined();
    expect(await routeOf(net(undefined), candidate)).toBeUndefined();
    expect(await routeOf(net(new Error("route failed")), candidate)).toBeUndefined();
  });
});

describe("the host's own secret and a pairing's", () => {
  it("is made once, 0600, a file of its own; read again the same", async () => {
    const dir = join(await scratch(), "id");
    await loadIdentity(dir, "Studio");
    const first = await loadHostSecret(dir);
    expect(first).toHaveLength(32);
    const file = join(dir, DIRECT.hostSecretFile);
    expect(((await stat(file)).mode & 0o777).toString(8)).toBe("600");
    expect(await loadHostSecret(dir)).toEqual(first);
    // Two at once end with the one on disk.
    const [a, b] = await Promise.all([loadHostSecret(dir), loadHostSecret(dir)]);
    expect(a).toEqual(first);
    expect(b).toEqual(first);
  });

  it("refuses a secret others can read, a link, or one that is not a secret", async () => {
    const dir = join(await scratch(), "id");
    await loadIdentity(dir, "Studio");
    const file = join(dir, DIRECT.hostSecretFile);
    await loadHostSecret(dir);
    await chmod(file, 0o644);
    await expect(loadHostSecret(dir)).rejects.toThrow(/permissions/);
    await chmod(file, 0o600);
    const kept = await readFile(file, "utf8");
    await unlink(file);
    const elsewhere = join(dir, "..", "elsewhere");
    await writeFile(elsewhere, kept, { mode: 0o600 });
    await symlink(elsewhere, file);
    await expect(loadHostSecret(dir)).rejects.toThrow();
    await unlink(file);
    await writeFile(file, "not a secret\n", { mode: 0o600 });
    await expect(loadHostSecret(dir)).rejects.toThrow(/not a secret/);
  });

  it("a pairing's secret is its own: another direction, another host's secret, another caller give another", () => {
    const host = randomBytes(32), other = randomBytes(32);
    const ab = pairSecret(host, pinA, pinB);
    expect(pairSecret(host, pinA, pinB)).toEqual(ab);
    expect(pairSecret(host, pinB, pinA)).not.toEqual(ab);
    expect(pairSecret(other, pinA, pinB)).not.toEqual(ab);
    expect(pairSecret(host, pinA, Buffer.alloc(32, 3).toString("base64url"))).not.toEqual(ab);
    expect(() => pairSecret(host, pinA, "not a key")).toThrow();
  });
});

describe("the knock", () => {
  const secret = randomBytes(32);
  const start = 1_800_000_000_000 - (1_800_000_000_000 % DIRECT.windowMs) + 7_000; // 7 s into a window

  it("has the sizes and windows of one place; three steps, each made only by the secret's holder", () => {
    const knock = makeKnock(secret, start + 40_000);
    expect(knock.bytes).toHaveLength(DIRECT.knock);
    expect([DIRECT.knock, DIRECT.answer, DIRECT.confirm]).toEqual([48, 48, 32]);
    const answer = answerTo(secret, knock.window, knock.nonce);
    expect(answer.bytes).toHaveLength(DIRECT.answer);
    expect(readAnswer(secret, knock, answer.bytes)).toEqual(answer.hostNonce);
    // Every answer carries a fresh number of the host's: two answers to one knock differ.
    expect(answerTo(secret, knock.window, knock.nonce).bytes.equals(answer.bytes)).toBe(false);
    // A host that does not hold the secret answers random bytes, or another knock's answer.
    expect(readAnswer(secret, knock, randomBytes(48))).toBeUndefined();
    expect(readAnswer(secret, knock, answerTo(randomBytes(32), knock.window, knock.nonce).bytes)).toBeUndefined();
    expect(readAnswer(secret, knock, answerTo(secret, knock.window, randomBytes(16)).bytes)).toBeUndefined();
    expect(readAnswer(secret, knock, answerTo(secret, knock.window + 1, knock.nonce).bytes)).toBeUndefined();
    expect(readAnswer(secret, knock, Buffer.alloc(47))).toBeUndefined();
    // The confirmation: over both numbers; another number, another secret, another window is wrong.
    const confirm = confirmOf(secret, knock.window, knock.nonce, answer.hostNonce);
    expect(confirm).toHaveLength(DIRECT.confirm);
    expect(rightConfirm(secret, knock.window, knock.nonce, answer.hostNonce, confirm)).toBe(true);
    expect(rightConfirm(secret, knock.window, knock.nonce, randomBytes(16), confirm)).toBe(false);
    expect(rightConfirm(randomBytes(32), knock.window, knock.nonce, answer.hostNonce, confirm)).toBe(false);
    expect(rightConfirm(secret, knock.window + 1, knock.nonce, answer.hostNonce, confirm)).toBe(false);
    expect(rightConfirm(secret, knock.window, knock.nonce, answer.hostNonce, randomBytes(32))).toBe(false);
    // The answer's MAC is not a confirmation (sides are kept apart).
    expect(rightConfirm(secret, knock.window, knock.nonce, answer.hostNonce, answer.bytes.subarray(16))).toBe(false);
  });

  it("whoever repeats a knock it saw gets an answer it cannot confirm: without the secret it never has the confirmation", () => {
    const knock = makeKnock(secret, start + 40_000);
    // The host answers the repeated knock (say its memory was empty): a fresh number of its own.
    const answer = answerTo(secret, knock.window, knock.nonce);
    // The repeater has the knock and the answer, not the secret: what it can send is not the confirmation.
    const tries = [randomBytes(32), knock.bytes.subarray(16), answer.bytes.subarray(16), confirmOf(secret, knock.window, knock.nonce, randomBytes(16))];
    for (const given of tries) expect(rightConfirm(secret, knock.window, knock.nonce, answer.hostNonce, given)).toBe(false);
    // A confirmation recorded from an earlier exchange of the same knock does not serve: the host's number is new.
    const earlier = answerTo(secret, knock.window, knock.nonce);
    expect(rightConfirm(secret, knock.window, knock.nonce, answer.hostNonce, confirmOf(secret, knock.window, knock.nonce, earlier.hostNonce))).toBe(false);
  });

  it("the host names who knocked, once; another secret, random bytes, a window too far are nobody", () => {
    const gate = new KnockGate(start);
    const others = [{ secret: randomBytes(32), name: "other" }, { secret, name: "laptop" }];
    // Three windows after the host's start: the window before is after it too.
    const now = start + 100_000;
    const knock = makeKnock(secret, now);
    expect(gate.match(knock.bytes, others, now)?.who.name).toBe("laptop");
    // The same knock again: nobody (seen).
    expect(gate.match(knock.bytes, others, now)).toBeUndefined();
    expect(gate.match(randomBytes(48), others, now)).toBeUndefined();
    expect(gate.match(makeKnock(randomBytes(32), now).bytes, others, now)).toBeUndefined();
    expect(gate.match(makeKnock(secret, now).bytes.subarray(0, 47), others, now)).toBeUndefined();
    // A window either side is taken, two away is not.
    expect(gate.match(makeKnock(secret, now + DIRECT.windowMs).bytes, others, now)).toBeDefined();
    expect(gate.match(makeKnock(secret, now - DIRECT.windowMs).bytes, others, now)).toBeDefined();
    expect(gate.match(makeKnock(secret, now + 2 * DIRECT.windowMs).bytes, others, now)).toBeUndefined();
    expect(gate.match(makeKnock(secret, now - 2 * DIRECT.windowMs).bytes, others, now)).toBeUndefined();
  });

  it("after a restart, no knock of a window the host could have taken before it: the floor starts past S + 1", () => {
    // Seen on the network before the restart, in the window the host restarts in.
    const seen = makeKnock(secret, start - 1_000);
    const restarted = new KnockGate(start);
    expect(restarted.match(seen.bytes, [{ secret }], start + 500)).toBeUndefined();
    // A caller a window ahead before the restart (window S + 1, taken then): nobody after it either.
    const ahead = makeKnock(secret, start - 1_000 + DIRECT.windowMs);
    expect(ahead.window).toBe(windowOf(start) + 1);
    expect(restarted.match(ahead.bytes, [{ secret }], start + 500)).toBeUndefined();
    expect(restarted.match(ahead.bytes, [{ secret }], (windowOf(start) + 2) * DIRECT.windowMs + 29_000)).toBeUndefined();
    // Window S + 2 is taken (the direct road comes back within one to two windows; the bridge serves meanwhile).
    const next = (windowOf(start) + 2) * DIRECT.windowMs + 10;
    expect(restarted.match(makeKnock(secret, next).bytes, [{ secret }], next)).toBeDefined();
  });

  it("a clock set back does not take a knock again: below the floor is nobody, at or above it is remembered", () => {
    const gate = new KnockGate(start);
    const later = start + 10 * DIRECT.windowMs;
    const old = makeKnock(secret, later);
    expect(gate.match(old.bytes, [{ secret }], later)).toBeDefined();
    expect(gate.match(makeKnock(secret, later + 3 * DIRECT.windowMs).bytes, [{ secret }], later + 3 * DIRECT.windowMs)).toBeDefined();
    // The host's clock goes back to `later`: the old knock's window is now below the floor.
    expect(gate.match(old.bytes, [{ secret }], later)).toBeUndefined();
    expect(gate.match(makeKnock(secret, later).bytes, [{ secret }], later)).toBeUndefined();
    // Only the nonces at or above the floor are kept.
    expect(gate.size).toBe(1);
  });

  it("past its memory it refuses, never lets one in unseen", () => {
    const gate = new KnockGate(start);
    const now = start + 100_000;
    for (let i = 0; i < DIRECT.remembered; i++) expect(gate.match(makeKnock(secret, now).bytes, [{ secret }], now)).toBeDefined();
    expect(gate.match(makeKnock(secret, now).bytes, [{ secret }], now)).toBeUndefined();
  });
});

describe("reading exactly a knock", () => {
  async function pair() {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen({ host: "127.0.0.1", port: 0 }, resolve));
    cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
    const client = tcpConnect({ host: "127.0.0.1", port: (server.address() as AddressInfo).port });
    cleanup.push(() => client.destroy());
    const socket = await accepted;
    cleanup.push(() => socket.destroy());
    return { client, socket };
  }

  it("the whole of it, in pieces; nothing more", async () => {
    const { client, socket } = await pair();
    const reading = readExactly(socket, 48, 1000);
    client.write(Buffer.alloc(20, 1));
    setTimeout(() => client.write(Buffer.alloc(28, 2)), 20);
    expect((await reading)?.length).toBe(48);
  });

  it("nothing when more comes than a knock, when it ends first, or past its time", async () => {
    const more = await pair();
    more.client.write(Buffer.alloc(49));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await readExactly(more.socket, 48, 1000)).toBeUndefined();
    const short = await pair();
    short.client.end(Buffer.alloc(10));
    expect(await readExactly(short.socket, 48, 1000)).toBeUndefined();
    const silent = await pair();
    const began = Date.now();
    expect(await readExactly(silent.socket, 48, 200)).toBeUndefined();
    expect(Date.now() - began).toBeGreaterThanOrEqual(190);
  });
});

