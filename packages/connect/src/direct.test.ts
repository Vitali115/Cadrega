import { once } from "node:events";
import { connect as h2Connect } from "node:http2";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { connectSettingsWriter } from "./app-files";
import { openChannel } from "./channel";
import { askHello, startClient, type Client } from "./client";
import { DIRECT, KnockGate, makeKnock, windowOf } from "./direct-knock";
import { directListeners, PREFACE } from "./direct-listen";
import { askCatalogue, directRoad, DIRECT_ROAD, knockAt, readCachedCatalogue, type KnownCatalogue } from "./direct-road";
import { fakeHouse, type FakeMac } from "./direct-rig";
import { dialTcp, fakeCore, remember, call } from "./fake-core";
import { startHost, type Host } from "./host";
import { loadIdentity, readIdentity } from "./identity";
import { Meter } from "./meter";
import { SESSION_MEMORY, SETTINGS } from "./mux";
import { stage, until, within } from "./rig";
import { forgetDevice, trustDevice } from "./trust";

/**
 * The direct road whole (docs/connect.md, «La strada diretta»), on a house's network made up on
 * loopback (direct-rig.ts): no test here binds or dials anything but 127.0.0.1. The five ways in a
 * blocking review looks for, each with its own tests:
 *   (1) an unpaired neighbour gets nothing said by the host;
 *   (2) a Mac dialing an address that is not its Computer's presents nothing of its own;
 *   (3) a neighbour cannot exhaust the host and take the bridge or the loopback port with it;
 *   (4) a late answer never opens a listener closed or a session revoked;
 *   (5) nothing listens beyond the private addresses.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { scratch } = stage(cleanup);
const PING = { every: 150, within: 1_000 };
const MINI = { en0: ["192.168.50.2"], en1: ["fd12:3456:789a::2"], utun4: ["100.101.102.103"], bridge0: ["192.168.99.1"], awdl0: ["fd00::5"] };
const LAPTOP = { en0: ["192.168.50.30"], utun3: ["10.8.0.2"] };

function house() {
  const made = fakeHouse();
  cleanup.push(() => made.close());
  return made;
}

/** A mini (host) on the made-up network, a laptop's identity it trusts (or not), a core behind it. */
async function mini(options: { trusted?: boolean; net: FakeMac; gate?: KnockGate; direct?: boolean; dir?: string }) {
  const dir = options.dir ?? (await scratch());
  const hostDir = join(dir, "host"), clientDir = join(dir, "client"), dataDir = join(dir, "data");
  await loadIdentity(hostDir, "Studio");
  const laptop = await loadIdentity(clientDir, "Laptop");
  if (options.trusted !== false) await trustDevice(hostDir, laptop.fingerprint, "Laptop");
  await mkdir(dataDir, { recursive: true });
  const core = await fakeCore(dataDir);
  cleanup.push(() => core.close());
  // A host started two windows ago, unless a test says otherwise: knocks of this window are taken
  // (a host that has just started takes none from the window it started in: the restart's own test).
  const host = await startHost(
    { dataDir, listen: "127.0.0.1:0", identityDir: hostDir, direct: options.direct ?? true, ping: PING },
    { directNet: options.net.net, directGate: options.gate ?? new KnockGate(Date.now() - 2 * DIRECT.windowMs) },
  );
  cleanup.push(() => host.close());
  return { dir, hostDir, clientDir, dataDir, host, laptop };
}

/** A session over the loopback port (standing for the bridge), its hello, and the catalogue asked on it. */
async function catalogueOver(host: Host, clientDir: string) {
  const identity = await readIdentity(clientDir);
  const socket = await openChannel(await dialTcp(host.address.port), identity, host.fingerprint);
  const session = h2Connect("http://cadrega-core", { createConnection: () => socket, settings: SETTINGS, maxSessionMemory: SESSION_MEMORY });
  session.on("error", () => {});
  cleanup.push(() => session.destroy());
  await once(session, "connect");
  const hello = await askHello(session);
  const catalogue = await askCatalogue(session);
  return { hello, catalogue, session };
}

/** Waits for a condition read asynchronously (a file, a catalogue). */
async function eventually(condition: () => Promise<boolean>, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Bytes a neighbour's socket received, and its end (a reset, ECONNRESET, is an end with no byte: what the host does). */
function watch(socket: Socket) {
  let received = 0;
  socket.on("data", (chunk: Buffer) => (received += chunk.length));
  socket.on("error", () => {});
  const closed = new Promise<number>((resolve) => socket.once("close", () => resolve(received)));
  return { closed, received: () => received };
}
/** Connected, or already gone (a host that cut it at once). */
const connected = (socket: Socket) => new Promise<void>((resolve) => {
  socket.once("connect", () => resolve());
  socket.once("close", () => resolve());
});

/** A pairing file in a data folder, so that the catalogue may be kept for it (direct-road.ts `keepCatalogue`). */
async function paired(data: string, pin: string) {
  const computers = join(data, "connect", "computers");
  await mkdir(computers, { recursive: true, mode: 0o700 });
  await writeFile(join(computers, `${pin}.json`), "{}", { mode: 0o600 });
}

describe("(5) where the host listens", () => {
  it("on its Wi-Fi and Ethernet private addresses only, each exactly, on a high port it remembers", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: MINI });
    const { host, hostDir, clientDir } = await mini({ net });
    await until(() => lan.listening().length === 2);
    const listened = lan.listening();
    expect(listened.map((l) => l.address).sort()).toEqual(["192.168.50.2", "fd12:3456:789a::2"]);
    expect(net.listened.map((l) => l.address)).not.toContain("100.101.102.103");
    const { hello, catalogue } = await catalogueOver(host, clientDir);
    expect(hello.capabilities).toEqual(["direct-v1"]);
    const known = catalogue as KnownCatalogue;
    expect(known.endpoints.map((e) => e.address).sort()).toEqual(["192.168.50.2", "fd12:3456:789a::2"]);
    expect(known.endpoints.every((e) => e.port >= 1024 && e.kind === "lan")).toBe(true);
    expect(known.secret).toHaveLength(32);
    const port = known.endpoints[0]!.port;
    const kept = JSON.parse(await readFile(join(hostDir, "connect-direct.json"), "utf8"));
    expect(kept).toEqual({ port });
    expect(((await stat(join(hostDir, "connect-direct.json"))).mode & 0o777).toString(8)).toBe("600");
    // A restart asks for the same port first.
    await host.close();
    const again = await startHost({ dataDir: join(hostDir, "..", "data"), listen: "127.0.0.1:0", identityDir: hostDir, direct: true, ping: PING }, { directNet: net.net });
    cleanup.push(() => again.close());
    await until(() => lan.listening().length === 2);
    expect(net.listened.at(-1)?.port).toBe(port);
    expect(lan.listening().every((l) => l.port === port)).toBe(true);
  });

  it("nothing without the direct road asked, nothing while nobody is let in; then listening, then closed at the last removal and at the end", async () => {
    const lan = house();
    const off = lan.mac({ interfaces: MINI });
    const plain = await mini({ net: off, direct: false });
    expect(off.listened).toEqual([]);
    const { hello, catalogue } = await catalogueOver(plain.host, plain.clientDir);
    // A host without the direct road still says it understands the catalogue, which is empty: a window drops what it kept.
    expect(hello.capabilities).toEqual(["direct-v1"]);
    expect(catalogue).toBe("none");

    const net = lan.mac({ interfaces: { en0: ["192.168.60.2"] } });
    const { host, hostDir, laptop } = await mini({ net, trusted: false });
    expect(lan.listening().filter((l) => l.address === "192.168.60.2")).toEqual([]);
    await trustDevice(hostDir, laptop.fingerprint, "Laptop");
    await until(() => lan.listening().some((l) => l.address === "192.168.60.2"));
    await forgetDevice(hostDir, laptop.fingerprint);
    await until(() => !lan.listening().some((l) => l.address === "192.168.60.2"));
    await trustDevice(hostDir, laptop.fingerprint, "Laptop");
    await until(() => lan.listening().some((l) => l.address === "192.168.60.2"));
    await host.close();
    expect(lan.listening().some((l) => l.address === "192.168.60.2")).toBe(false);
  });

  it("a host secret that cannot be used leaves the direct road off, never the host: the loopback port still serves", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.71.2"] } });
    const dir = await scratch();
    const hostDir = join(dir, "host");
    await loadIdentity(hostDir, "Studio");
    await writeFile(join(hostDir, DIRECT.hostSecretFile), "not a secret\n", { mode: 0o644 });
    const laptop = await loadIdentity(join(dir, "client"), "Laptop");
    await trustDevice(hostDir, laptop.fingerprint, "Laptop");
    await mkdir(join(dir, "data"));
    const core = await fakeCore(join(dir, "data"));
    cleanup.push(() => core.close());
    const said: string[] = [];
    const host = await startHost({ dataDir: join(dir, "data"), listen: "127.0.0.1:0", identityDir: hostDir, direct: true, ping: PING, log: (line) => said.push(line) }, { directNet: net.net });
    cleanup.push(() => host.close());
    expect(said.some((line) => /direct road stays off/.test(line))).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(net.listened).toEqual([]);
    const client = remember(await startClient({ carrier: () => dialTcp(host.address.port), hostFingerprint: host.fingerprint, identityDir: join(dir, "client"), linkPath: join(dir, "s.sock"), startTimeout: 3000 }));
    cleanup.push(() => client.close());
    expect((await call(client.origin, "/rpc", { method: "POST", headers: { origin: client.origin }, body: "{}" })).status).toBe(200);
  });

  it("a bind the system reports elsewhere (the wildcard, another address) is closed, never published", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.70.2"] }, boundAs: () => "0.0.0.0" });
    const { host, clientDir } = await mini({ net });
    await until(() => net.listened.length > 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lan.listening()).toEqual([]);
    expect((await catalogueOver(host, clientDir)).catalogue).toBe("none");
  });

  it("an address taken away from the interface takes its listener with it", async () => {
    const lan = house();
    const interfaces: Record<string, string[]> = { en0: ["192.168.80.2"], en1: ["10.0.80.2"] };
    const net = lan.mac({ interfaces });
    await mini({ net });
    await until(() => lan.listening().length === 2);
    interfaces.en1 = [];
    await until(() => lan.listening().length === 1);
    expect(lan.listening()[0]!.address).toBe("192.168.80.2");
  });
});

describe("(1) an unpaired neighbour", () => {
  async function listening() {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const rig = await mini({ net });
    await until(() => lan.listening().length === 1);
    const at = lan.listening()[0]!;
    return { lan, at, ...rig };
  }

  it("random bytes, a stranger's knock, a TLS hello, too many bytes: closed, not one byte sent", async () => {
    const { lan, at, host } = await listening();
    const tries: Buffer[] = [
      Buffer.from(new Uint8Array(48).map(() => Math.floor(Math.random() * 256))),
      makeKnock(Buffer.alloc(32, 9)).bytes,
      Buffer.concat([Buffer.from([0x16, 0x03, 0x01, 0x00, 0xc4, 0x01]), Buffer.alloc(200, 7)]),
      Buffer.alloc(49, 1),
    ];
    for (const bytes of tries) {
      const socket = lan.neighbour("192.168.50.77", at);
      const seen = watch(socket);
      await connected(socket);
      socket.write(bytes);
      expect(await within(seen.closed, 3000, "the close")).toBe(0);
    }
    void host;
  });

  it("silence: closed after the knock's time, not one byte sent", async () => {
    const { lan, at } = await listening();
    const socket = lan.neighbour("192.168.50.78", at);
    const seen = watch(socket);
    const began = Date.now();
    expect(await within(seen.closed, DIRECT.readMs + 2000, "the close")).toBe(0);
    expect(Date.now() - began).toBeGreaterThanOrEqual(DIRECT.readMs - 50);
  });

  it("a knock seen on the network and sent again is closed, with no byte, while the first went through", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const laptopNet = lan.mac({ interfaces: LAPTOP });
    const { host, clientDir } = await mini({ net });
    await until(() => lan.listening().length === 1);
    const known = (await catalogueOver(host, clientDir)).catalogue as KnownCatalogue;
    const at = known.endpoints[0]!;
    const knock = makeKnock(known.secret);
    // The first: answered.
    const first = lan.neighbour("192.168.50.30", at);
    const firstSeen = watch(first);
    await connected(first);
    first.write(knock.bytes);
    await until(() => firstSeen.received() === DIRECT.answer);
    first.destroy();
    // The same bytes again, from anywhere: nothing.
    const again = lan.neighbour("192.168.50.66", at);
    const seen = watch(again);
    await connected(again);
    again.write(knock.bytes);
    expect(await within(seen.closed, 3000, "the close")).toBe(0);
    void laptopNet;
  });

  it("after a restart, no knock of a window the host could have taken before it gets a byte; window start + 2 is answered", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    // Restarted a window ago: it may have taken windows up to its own + 1 before.
    const startedAt = Date.now() - DIRECT.windowMs;
    const { host, clientDir } = await mini({ net, gate: new KnockGate(startedAt) });
    await until(() => lan.listening().length === 1);
    const known = (await catalogueOver(host, clientDir)).catalogue as KnownCatalogue;
    const at = known.endpoints[0]!;
    for (const window of [windowOf(startedAt), windowOf(startedAt) + 1]) {
      const old = lan.neighbour("192.168.50.30", at);
      const oldSeen = watch(old);
      await connected(old);
      old.write(makeKnock(known.secret, window * DIRECT.windowMs + 10).bytes);
      expect(await within(oldSeen.closed, 3000, "the close")).toBe(0);
    }
    // The caller's clock in the window after (within the host's ±1): taken, answered.
    const next = lan.neighbour("192.168.50.30", at);
    const nextSeen = watch(next);
    await connected(next);
    next.write(makeKnock(known.secret, (windowOf(startedAt) + 2) * DIRECT.windowMs + 10).bytes);
    await until(() => nextSeen.received() === DIRECT.answer);
    next.destroy();
  });

  it("a computer no longer let in gets no answer to its knock, with the secret it was given", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const { host, hostDir, clientDir, laptop } = await mini({ net });
    await until(() => lan.listening().length === 1);
    const known = (await catalogueOver(host, clientDir)).catalogue as KnownCatalogue;
    // Another computer stays, so the listener stays.
    await trustDevice(hostDir, Buffer.alloc(32, 5).toString("base64url"), "Other");
    await forgetDevice(hostDir, laptop.fingerprint);
    await new Promise((resolve) => setTimeout(resolve, PING.every * 3));
    const socket = lan.neighbour("192.168.50.30", known.endpoints[0]!);
    const seen = watch(socket);
    await connected(socket);
    socket.write(makeKnock(known.secret).bytes);
    expect(await within(seen.closed, 3000, "the close")).toBe(0);
  });
});

describe("(2) a Mac dialing an address that is not its Computer's", () => {
  it("random bytes for an answer: closed before TLS, nothing of its own presented", async () => {
    const lan = house();
    const laptop = lan.mac({ interfaces: LAPTOP });
    const received: Buffer[] = [];
    let answered = false;
    const stranger = await lan.stranger("192.168.50.2", 51000, (socket) => {
      socket.on("data", (chunk: Buffer) => {
        received.push(chunk);
        if (!answered) {
          answered = true;
          socket.write(Buffer.from(new Uint8Array(32).map(() => Math.floor(Math.random() * 256))));
        }
      });
      socket.on("error", () => {});
    });
    cleanup.push(() => stranger.close());
    const secret = Buffer.alloc(32, 4);
    await expect(knockAt(laptop.net, { address: "192.168.50.2", port: 51000, family: 4, from: "192.168.50.30" }, secret, new AbortController().signal)).rejects.toThrow(/no answer/);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Exactly the knock, and nothing after it: no TLS hello, no certificate.
    expect(Buffer.concat(received)).toHaveLength(DIRECT.knock);
  });

  it("a stranger that says nothing, or an answer to another knock: the same", async () => {
    const lan = house();
    const laptop = lan.mac({ interfaces: LAPTOP });
    const got: number[] = [];
    const silent = await lan.stranger("192.168.50.3", 51001, (socket) => {
      let n = 0;
      socket.on("data", (chunk: Buffer) => got.push((n += chunk.length)));
      socket.on("error", () => {});
    });
    cleanup.push(() => silent.close());
    const secret = Buffer.alloc(32, 4);
    await expect(knockAt(laptop.net, { address: "192.168.50.3", port: 51001, family: 4, from: "192.168.50.30" }, secret, new AbortController().signal)).rejects.toThrow(/no answer/);
    expect(got.at(-1)).toBe(DIRECT.knock);
    // A replayer that answers with a recorded answer to another knock.
    const replayed = Buffer.alloc(32, 1);
    const replayer = await lan.stranger("192.168.50.4", 51002, (socket) => {
      socket.once("data", () => socket.write(replayed));
      socket.on("error", () => {});
    });
    cleanup.push(() => replayer.close());
    await expect(knockAt(laptop.net, { address: "192.168.50.4", port: 51002, family: 4, from: "192.168.50.30" }, secret, new AbortController().signal)).rejects.toThrow(/no answer/);
  });

  it("a socket whose ends are not the ones asked (another path, a VPN's) is closed before the knock", async () => {
    const lan = house();
    const laptop = lan.mac({ interfaces: LAPTOP, lie: true });
    const got: Buffer[] = [];
    const stranger = await lan.stranger("192.168.50.5", 51003, (socket) => {
      socket.on("data", (chunk: Buffer) => got.push(chunk));
      socket.on("error", () => {});
    });
    cleanup.push(() => stranger.close());
    await expect(knockAt(laptop.net, { address: "192.168.50.5", port: 51003, family: 4, from: "192.168.50.30" }, Buffer.alloc(32), new AbortController().signal)).rejects.toThrow(/another path/);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(got).toEqual([]);
  });

  it("what the Computer suggests beyond the rule is never dialed: a gateway, itself, loopback, a privileged port, the internet", async () => {
    const lan = house();
    const laptop = lan.mac({ interfaces: LAPTOP, gateways: ["192.168.50.1"] });
    const data = join(await scratch(), "data");
    const pin = Buffer.alloc(32, 6).toString("base64url");
    await paired(data, pin);
    // Switched on, so that only the rule keeps these from being dialed.
    await connectSettingsWriter(data).patch({ direct: true });
    const catalogue = { generation: "g1", fetchedAt: Date.now(), expiresAt: Date.now() + 60_000, skew: 0, secret: Buffer.alloc(32, 1) };
    const road = directRoad(pin, async () => {
      throw new Error("no bridge here");
    }, { net: laptop.net, data });
    // Kept as a peer could send it, through the reader (which drops what is beyond the rule) and the dial (which drops the rest).
    const { keepCatalogue } = await import("./direct-road");
    const { pairingSeen } = await import("./contacts");
    await keepCatalogue(data, pin, await pairingSeen(data, pin), { ...catalogue, endpoints: [
      { address: "192.168.50.1", port: 50000, kind: "lan" },
      { address: "192.168.50.30", port: 50000, kind: "lan" },
      { address: "10.8.0.2", port: 50000, kind: "lan" },
      { address: "192.168.50.2", port: 80, kind: "lan" },
    ] as any });
    await expect(road.dial(async () => {
      throw new Error("never verified");
    }, AbortSignal.timeout(3000))).rejects.toThrow();
    expect(laptop.dialed).toEqual([]);
  });
});

describe("(3) a neighbour that tries to exhaust the host", () => {
  it("past its share it is cut at once, and the loopback port and the bridge's way in still let the laptop in", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const { host, clientDir } = await mini({ net });
    await until(() => lan.listening().length === 1);
    const at = lan.listening()[0]!;
    // Many sources, each holding its share of silent sockets, more than the whole road takes.
    const held: Array<ReturnType<typeof watch>> = [];
    for (let source = 0; source < 12; source++)
      for (let i = 0; i < PREFACE.perSource + 2; i++) {
        const socket = lan.neighbour(`192.168.50.${100 + source}`, at);
        cleanup.push(() => socket.destroy());
        held.push(watch(socket));
      }
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Beyond the per-source and total shares: cut already, not one byte sent.
    const cut = await Promise.all(held.map((h) => Promise.race([h.closed.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), 50))])));
    expect(cut.filter(Boolean).length).toBeGreaterThanOrEqual(held.length - PREFACE.total);
    expect(held.every((h) => h.received() === 0)).toBe(true);
    // Meanwhile the loopback port (and so the bridge, which comes in by the same admission) lets the laptop in.
    const client = remember(await startClient({ carrier: () => dialTcp(host.address.port), hostFingerprint: host.fingerprint, identityDir: clientDir, linkPath: join(clientDir, "..", "l.sock"), startTimeout: 3000 }));
    cleanup.push(() => client.close());
    expect((await call(client.origin, "/rpc", { method: "POST", headers: { origin: client.origin }, body: "{}" })).status).toBe(200);
    // And the relay's way in (Host.accept) admits a carrier too.
    const identity = await readIdentity(clientDir);
    const { PassThrough } = await import("node:stream");
    const [a, b] = [new PassThrough(), new PassThrough()];
    const { Duplex } = await import("node:stream");
    const hostSide = Duplex.from({ readable: a, writable: b });
    const clientSide = Duplex.from({ readable: b, writable: a });
    host.accept(hostSide);
    const tls = await openChannel(clientSide, identity, host.fingerprint, 3000);
    expect(tls.authorized === false || tls.authorized === true).toBe(true);
    tls.destroy();
  });

  it("a source whose knocks keep failing only goes first: its sockets are still read, and a knock that proves the secret is answered", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const laptopNet = lan.mac({ interfaces: LAPTOP });
    const { host, clientDir } = await mini({ net });
    await until(() => lan.listening().length === 1);
    const known = (await catalogueOver(host, clientDir)).catalogue as KnownCatalogue;
    const at = known.endpoints[0]!;
    // Ten wrong knocks from the laptop's own address (something behind the same NAT), each closed at its time.
    await Promise.all(
      Array.from({ length: PREFACE.failures + 2 }, async (_, i) => {
        const socket = lan.neighbour("192.168.50.30", at);
        const seen = watch(socket);
        await connected(socket);
        socket.write(Buffer.alloc(48, i));
        expect(await seen.closed).toBe(0);
      }),
    );
    const socket = await knockAt(laptopNet.net, { address: at.address, port: at.port, family: 4, from: "192.168.50.30" }, known.secret, AbortSignal.timeout(3000));
    socket.destroy();
  });
});

describe("(4) late answers", () => {
  it("a bind that comes back after the listeners closed, or after the last computer went, is closed, never kept", async () => {
    const lan = house();
    for (const ending of ["close", "revoke"] as const) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const net = lan.mac({ interfaces: { en0: [ending === "close" ? "192.168.52.2" : "192.168.53.2"] }, listenGate: () => gate });
      const dir = join(await scratch(), "id");
      await loadIdentity(dir, "Studio");
      let wanted = true;
      const listeners = directListeners({
        identityDir: dir,
        net: net.net,
        gate: new KnockGate(Date.now()),
        wanted: () => wanted,
        secrets: () => [],
        stillTrusted: async () => true,
        admit: () => {},
      });
      const step = listeners.reconcile();
      await until(() => net.listened.length === 1);
      if (ending === "close") void listeners.close();
      else wanted = false;
      release();
      await step;
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(lan.listening(), ending).toEqual([]);
      expect(listeners.listening, ending).toEqual([]);
      await listeners.close();
    }
  });

  it("a session on the local network is cut when its computer is removed, as on every road", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const laptopNet = lan.mac({ interfaces: LAPTOP });
    const { host, hostDir, clientDir, laptop, dir } = await mini({ net });
    await until(() => lan.listening().length === 1);
    const meter = new Meter("chat");
    const road = directRoad(host.fingerprint, () => dialTcp(host.address.port), { net: laptopNet.net, meter, on: true });
    // The first composition by the bridge, which brings the catalogue; the next one by the house's network.
    const first = remember(await startClient({ dial: road.dial, meter, hostFingerprint: host.fingerprint, identityDir: clientDir, linkPath: join(dir, "a.sock"), startTimeout: 3000 }));
    cleanup.push(() => first.close());
    expect(first.road).toBe("relay");
    await eventually(async () => !!(await road.catalogue()));
    await first.close();
    const second = remember(await startClient({ dial: road.dial, meter, hostFingerprint: host.fingerprint, identityDir: clientDir, linkPath: join(dir, "b.sock"), startTimeout: 3000 }));
    cleanup.push(() => second.close());
    expect(second.road).toBe("lan");
    const lost = once(second.events, "down");
    await forgetDevice(hostDir, laptop.fingerprint);
    await within(lost, 3000, "the cut");
    expect(second.road).toBeNull();
  });
});

describe("the choice of a road", () => {
  async function house2() {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const laptopNet = lan.mac({ interfaces: LAPTOP, gateways: ["192.168.50.1"] });
    const rig = await mini({ net });
    const data = join(rig.dir, "laptop-data");
    await paired(data, rig.host.fingerprint);
    // Off unless switched on, on each Mac: here the laptop's person switched it on.
    await connectSettingsWriter(data).patch({ direct: true });
    return { lan, net, laptopNet, data, ...rig };
  }
  const startOn = async (rig: { host: Host; clientDir: string; dir: string }, dial: Parameters<typeof startClient>[0]["dial"], meter: Meter, name: string): Promise<Client> => {
    const client = remember(await startClient({ dial, meter, hostFingerprint: rig.host.fingerprint, identityDir: rig.clientDir, linkPath: join(rig.dir, `${name}.sock`), startTimeout: 4000 }));
    cleanup.push(() => client.close());
    return client;
  };

  it("first the bridge, which brings the catalogue (kept 0600); then the house's network wins, verified, before the bridge's turn", async () => {
    const rig = await house2();
    let bridged = 0;
    const bridge = () => (bridged++, dialTcp(rig.host.address.port));
    const meter = new Meter("chat");
    const one = await startOn(rig, directRoad(rig.host.fingerprint, bridge, { net: rig.laptopNet.net, data: rig.data, meter }).dial, meter, "one");
    expect(one.road).toBe("relay");
    expect(meter.state().lan?.state).toBe("no-catalogue");
    await eventually(async () => !!(await readCachedCatalogue(rig.data, rig.host.fingerprint)));
    expect(rig.laptopNet.dialed).toEqual([]);
    const file = join(rig.data, "connect", "direct", `${rig.host.fingerprint}.json`);
    expect(((await stat(file)).mode & 0o777).toString(8)).toBe("600");
    expect(((await stat(join(rig.data, "connect", "direct"))).mode & 0o777).toString(8)).toBe("700");
    await one.close();
    // A new process: from the kept catalogue.
    const meter2 = new Meter("chat");
    const two = await startOn(rig, directRoad(rig.host.fingerprint, bridge, { net: rig.laptopNet.net, data: rig.data, meter: meter2 }).dial, meter2, "two");
    expect(two.road).toBe("lan");
    expect(meter2.state().lan?.state).toBe("used");
    expect(bridged).toBe(1);
    expect(rig.laptopNet.dialed).toEqual([{ address: "192.168.50.2", port: expect.any(Number), from: "192.168.50.30" }]);
    expect((await call(two.origin, "/rpc", { method: "POST", headers: { origin: two.origin }, body: "{}" })).status).toBe(200);
    expect(meter2.state().roads.lan?.classes.rpc.streams).toBe(1);
  });

  it("a candidate that does not answer: the bridge after its head start, the attempt cancelled", async () => {
    const rig = await house2();
    const silentNet = rig.lan.mac({ interfaces: LAPTOP, connectDelayMs: 10_000 });
    const meter = new Meter("chat");
    await startOn(rig, directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: rig.laptopNet.net, data: rig.data, meter }).dial, meter, "seed");
    await eventually(async () => !!(await readCachedCatalogue(rig.data, rig.host.fingerprint)));
    const meter2 = new Meter("chat");
    const began = Date.now();
    const client = await startOn(rig, directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: silentNet.net, data: rig.data, meter: meter2 }).dial, meter2, "slow");
    expect(client.road).toBe("relay");
    expect(Date.now() - began).toBeGreaterThanOrEqual(DIRECT_ROAD.bridgeAfterMs - 20);
    expect(Date.now() - began).toBeLessThan(DIRECT_ROAD.attemptMs);
    expect(meter2.state().lan?.state).toBe("lost-race");
  });

  it("a catalogue whose address is someone else's now: the knock fails, the bridge at once", async () => {
    const rig = await house2();
    const meter = new Meter("chat");
    await startOn(rig, directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: rig.laptopNet.net, data: rig.data, meter }).dial, meter, "seed");
    await eventually(async () => !!(await readCachedCatalogue(rig.data, rig.host.fingerprint)));
    const known = (await readCachedCatalogue(rig.data, rig.host.fingerprint))!;
    // The mini went; another machine answers at its address, saying nothing.
    await rig.host.close();
    await until(() => rig.lan.listening().length === 0);
    const stranger = await rig.lan.stranger(known.endpoints[0]!.address, known.endpoints[0]!.port, (socket) => socket.on("error", () => {}));
    cleanup.push(() => stranger.close());
    const meter2 = new Meter("chat");
    let bridgedAt = 0;
    const began = Date.now();
    const road = directRoad(rig.host.fingerprint, async () => {
      bridgedAt = Date.now() - began;
      throw new Error("the bridge is not here either");
    }, { net: rig.laptopNet.net, data: rig.data, meter: meter2 });
    await expect(road.dial(async () => {
      throw new Error("never verified");
    }, AbortSignal.timeout(5000))).rejects.toThrow(/bridge is not here/);
    expect(meter2.state().lan?.state).toBe("not-answered");
    expect(bridgedAt).toBeGreaterThan(0);
  });

  it("a candidate whose route, as the system says it, leaves by a VPN's tunnel is not dialed, and it is said", async () => {
    const rig = await house2();
    const meter = new Meter("chat");
    await startOn(rig, directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: rig.laptopNet.net, data: rig.data, meter }).dial, meter, "seed");
    await eventually(async () => !!(await readCachedCatalogue(rig.data, rig.host.fingerprint)));
    // The same Mac with a subnet route of a VPN (Tailscale's, say) over the house's prefix.
    const tunnelled = rig.lan.mac({ interfaces: { ...LAPTOP, utun3: ["100.101.102.4"] }, routeVia: "utun3" });
    const meter2 = new Meter("chat");
    const client = await startOn(rig, directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: tunnelled.net, data: rig.data, meter: meter2 }).dial, meter2, "tunnel");
    expect(client.road).toBe("relay");
    expect(meter2.state().lan?.state).toBe("other-route");
    expect(tunnelled.dialed).toEqual([]);
  });

  it("candidates whose route is a tunnel are passed over for the next one: a third with the house's route is tried and wins", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"], en1: ["10.0.0.2"], en2: ["172.16.0.2"] } });
    const rig = await mini({ net });
    await until(() => lan.listening().length === 3);
    // The laptop routes two of the mini's addresses by a VPN's tunnel, the third by its Wi-Fi.
    const laptopNet = lan.mac({ interfaces: { ...LAPTOP, utun3: ["100.101.102.4"] }, routes: { "192.168.50.2": "utun3", "10.0.0.2": "utun3", "172.16.0.2": "en0" } });
    const meter = new Meter("chat");
    const road = directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: laptopNet.net, meter, on: true });
    const first = remember(await startClient({ dial: road.dial, meter, hostFingerprint: rig.host.fingerprint, identityDir: rig.clientDir, linkPath: join(rig.dir, "t1.sock"), startTimeout: 4000 }));
    cleanup.push(() => first.close());
    await eventually(async () => !!(await road.catalogue()));
    await first.close();
    const second = remember(await startClient({ dial: road.dial, meter, hostFingerprint: rig.host.fingerprint, identityDir: rig.clientDir, linkPath: join(rig.dir, "t2.sock"), startTimeout: 4000 }));
    cleanup.push(() => second.close());
    expect(second.road).toBe("lan");
    expect(laptopNet.dialed).toEqual([{ address: "172.16.0.2", port: expect.any(Number), from: "192.168.50.30" }]);
  });

  it("switched off on this Mac: no candidate is dialed", async () => {
    const rig = await house2();
    const meter = new Meter("chat");
    await startOn(rig, directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: rig.laptopNet.net, data: rig.data, meter }).dial, meter, "seed");
    await eventually(async () => !!(await readCachedCatalogue(rig.data, rig.host.fingerprint)));
    await connectSettingsWriter(rig.data).patch({ direct: false });
    const meter2 = new Meter("chat");
    const dialedBefore = rig.laptopNet.dialed.length;
    const client = await startOn(rig, directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: rig.laptopNet.net, data: rig.data, meter: meter2 }).dial, meter2, "off");
    expect(client.road).toBe("relay");
    expect(meter2.state().lan?.state).toBe("off");
    expect(rig.laptopNet.dialed.length).toBe(dialedBefore);
  });

  it("clocks too far apart: the direct road is not tried, and it is said", async () => {
    const rig = await house2();
    // This Mac's clock two minutes ahead of the mini's.
    const ahead = () => Date.now() + 120_000;
    const meter = new Meter("chat");
    const road = directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: rig.laptopNet.net, meter, now: ahead, on: true });
    const first = await startOn(rig, road.dial, meter, "skew1");
    expect(first.road).toBe("relay");
    await eventually(async () => !!(await road.catalogue()));
    expect(Math.abs((await road.catalogue())!.skew)).toBeGreaterThan(100_000);
    await first.close();
    const second = await startOn(rig, road.dial, meter, "skew2");
    expect(second.road).toBe("relay");
    expect(meter.state().lan?.state).toBe("clock");
    expect(rig.laptopNet.dialed).toEqual([]);
  });
});

describe("old and new, both ways (no version of the wire or of Connect raised)", () => {
  it("a new window and an old host: the hello says nothing, the catalogue is never asked, the bridge serves", async () => {
    const lan = house();
    const laptopNet = lan.mac({ interfaces: LAPTOP });
    // An old host: its hello has no capabilities and anything else under its prefix is 404 (host.ts of c809cb2b).
    const { stand } = await import("./direct-old-host-rig");
    const old = await stand(await scratch());
    cleanup.push(() => old.close());
    const meter = new Meter("chat");
    const road = directRoad(old.fingerprint, () => dialTcp(old.port), { net: laptopNet.net, meter, on: true });
    const client = remember(await startClient({ dial: road.dial, meter, hostFingerprint: old.fingerprint, identityDir: old.clientDir, linkPath: join(old.dir, "o.sock"), startTimeout: 3000 }));
    cleanup.push(() => client.close());
    expect(client.road).toBe("relay");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(old.asked.filter((p) => p !== "/.cadrega-connect/v1/hello")).toEqual([]);
    expect(await road.catalogue()).toBeUndefined();
    expect(laptopNet.dialed).toEqual([]);
  });

  it("an old window and a new host: the capability is ignored, nothing more is asked, everything works as before", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const { host, clientDir, dir } = await mini({ net });
    // An old window: a plain carrier, no dial, never asks the catalogue (its askHello reads only its fields).
    const client = remember(await startClient({ carrier: () => dialTcp(host.address.port), hostFingerprint: host.fingerprint, identityDir: clientDir, linkPath: join(dir, "old.sock") }));
    cleanup.push(() => client.close());
    expect((await call(client.origin, "/rpc", { method: "POST", headers: { origin: client.origin }, body: "{}" })).status).toBe(200);
  });
});

describe("no test opens the direct road on this Mac's own network", () => {
  it("every test that starts a host with the direct road gives it the made-up network; no test passes --direct to a real host", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const root = join(__dirname, "../../..");
    const tests: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name.startsWith(".") || name === "dist" || name === "target") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.test\.(ts|tsx|mjs)$/.test(name)) tests.push(path);
      }
    };
    for (const top of ["packages", "apps", "services", "scripts"]) walk(join(root, top));
    const offenders: string[] = [];
    for (const file of tests) {
      const text = readFileSync(file, "utf8");
      if (/startHost\([^]*?direct:\s*(true|options\.direct)/.test(text) && !/directNet:/.test(text)) offenders.push(`${file}: a host with the direct road and no made-up network`);
      if (text.includes('"--direct"') && !file.endsWith("connect-host.test.ts") && !file.endsWith("direct.test.ts")) offenders.push(`${file}: --direct`);
      // A test that runs the built core (a real host) with «Raggiungibile» on says the direct road is off.
      if (/withS1Core|dist\/core\/core\.mjs/.test(text) && /reachable:\s*true/.test(text) && !/direct:\s*false/.test(text)) offenders.push(`${file}: a built core reachable without direct: false`);
    }
    expect(offenders).toEqual([]);
    expect(tests.length).toBeGreaterThan(100);
  });
});
