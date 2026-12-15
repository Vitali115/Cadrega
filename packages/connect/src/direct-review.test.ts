import { mkdir, stat, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { connect as h2Connect } from "node:http2";
import type { Socket } from "node:net";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import { connectSettingsWriter } from "./app-files";
import { openChannel } from "./channel";
import { askHello, startClient } from "./client";
import { DIRECT, KnockGate, makeKnock, readExactly, windowOf } from "./direct-knock";
import { PREFACE } from "./direct-listen";
import { askCatalogue, DIRECT_ROAD, directRoad, knockAt, type KnownCatalogue } from "./direct-road";
import { fakeHouse } from "./direct-rig";
import { dialTcp, fakeCore, remember } from "./fake-core";
import { startHost, type Host } from "./host";
import { fingerprintOf, loadIdentity, readIdentity } from "./identity";
import { Meter } from "./meter";
import { SESSION_MEMORY, SETTINGS } from "./mux";
import { stage, until, within } from "./rig";
import { trustDevice } from "./trust";

/**
 * The blocking review of the direct road at a755a6d1 (strada-diretta-revisione.md),
 * its nine tests adopted: each showed a way in, and must now show it closed. Only a house's network
 * made up on loopback (direct-rig.ts): nothing here binds or dials anything but 127.0.0.1.
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { scratch } = stage(cleanup);
const PING = { every: 150, within: 1_000 };
const W = DIRECT.windowMs;
const secret = Buffer.alloc(32, 7);

function house() {
  const made = fakeHouse();
  cleanup.push(() => made.close());
  return made;
}

async function mini(net: ReturnType<ReturnType<typeof fakeHouse>["mac"]>, gate: KnockGate, dir?: string) {
  const base = dir ?? (await scratch());
  const hostDir = join(base, "host"), clientDir = join(base, "client"), dataDir = join(base, "data");
  await loadIdentity(hostDir, "Studio");
  const laptop = await loadIdentity(clientDir, "Laptop");
  await trustDevice(hostDir, laptop.fingerprint, "Laptop");
  await mkdir(dataDir, { recursive: true });
  const core = await fakeCore(dataDir);
  cleanup.push(() => core.close());
  const host = await startHost({ dataDir, listen: "127.0.0.1:0", identityDir: hostDir, direct: true, ping: PING }, { directNet: net.net, directGate: gate });
  let closed = false;
  cleanup.push(() => (closed ? undefined : host.close()));
  return { base, hostDir, clientDir, dataDir, host, laptop, close: async () => ((closed = true), await host.close()) };
}

async function catalogueOver(host: Host, clientDir: string) {
  const identity = await readIdentity(clientDir);
  const socket = await openChannel(await dialTcp(host.address.port), identity, host.fingerprint);
  const session = h2Connect("http://cadrega-core", { createConnection: () => socket, settings: SETTINGS, maxSessionMemory: SESSION_MEMORY });
  session.on("error", () => {});
  cleanup.push(() => session.destroy());
  await once(session, "connect");
  await askHello(session);
  return (await askCatalogue(session)) as KnownCatalogue;
}

function watch(socket: Socket) {
  let received = 0;
  socket.on("data", (chunk: Buffer) => (received += chunk.length));
  socket.on("error", () => {});
  const closed = new Promise<number>((resolve) => socket.once("close", () => resolve(received)));
  return { closed, received: () => received };
}
const connected = (socket: Socket) =>
  new Promise<void>((resolve) => {
    socket.once("connect", () => resolve());
    socket.once("close", () => resolve());
  });

/** What a TLS client without a paired key reads of the host on `socket`: its certificate's key, or nothing. */
function certificateOn(socket: Socket) {
  const tls = tlsConnect({ socket, minVersion: "TLSv1.3", maxVersion: "TLSv1.3", sigalgs: "ed25519", ALPNProtocols: ["h2"], rejectUnauthorized: false, checkServerIdentity: () => undefined });
  tls.on("error", () => {});
  cleanup.push(() => tls.destroy());
  return within(
    new Promise<string | undefined>((resolve) => {
      tls.once("secureConnect", () => {
        const cert = tls.getPeerX509Certificate();
        resolve(cert ? fingerprintOf(cert.publicKey) : undefined);
      });
      tls.once("close", () => resolve(undefined));
    }),
    5_000,
    "the TLS of the replay",
  );
}

describe("R1 · a repeat after a restart: the floor starts past what the host could have taken", () => {
  it("unit: a knock of the NEXT window (the caller's clock ahead), taken before the restart, is nobody after it, to the end of S + 2", () => {
    const S = 1_000_000;
    const restartAt = S * W + 20_000;
    const hostThen = restartAt - 5_000;
    const knock = makeKnock(secret, hostThen + 15_000);
    expect(knock.window).toBe(S + 1);
    expect(15_000).toBeLessThan(DIRECT_ROAD.skewMs);
    const before = new KnockGate(restartAt - 10 * W);
    expect(before.match(knock.bytes, [{ secret }], hostThen)).toBeDefined();
    const after = new KnockGate(restartAt);
    expect(after.match(knock.bytes, [{ secret }], restartAt + 1_000)).toBeUndefined();
    const after2 = new KnockGate(restartAt);
    expect(after2.match(knock.bytes, [{ secret }], (S + 2) * W + 29_000)).toBeUndefined();
  });

  it("whole host: the knock repeated after the restart gets no byte, and no TLS of the host", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const first = await mini(net, new KnockGate(Date.now() - 2 * W));
    await until(() => lan.listening().length === 1);
    const known = await catalogueOver(first.host, first.clientDir);
    // The caller's clock a window ahead (within the host's ±1): taken and answered.
    const knock = makeKnock(known.secret, Date.now() + W);
    const legit = lan.neighbour("192.168.50.30", known.endpoints[0]!);
    const legitSeen = watch(legit);
    await connected(legit);
    legit.write(knock.bytes);
    await until(() => legitSeen.received() === DIRECT.answer);
    legit.destroy();
    // The host restarts (same identity, secret and port), in the same window or the next.
    await first.close();
    const net2 = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    await mini(net2, new KnockGate(Date.now()), first.base);
    await until(() => lan.listening().length === 1);
    const at = lan.listening()[0]!;
    const replay = lan.neighbour("192.168.50.66", at);
    const seen = watch(replay);
    await connected(replay);
    replay.write(knock.bytes);
    expect(await readExactly(replay, DIRECT.answer, 3_000)).toBeUndefined();
    expect(await within(seen.closed, 3_000, "the close")).toBe(0);
  });
});

describe("R2 · cooling and shares never turned against the paired Mac", () => {
  async function listening() {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const laptopNet = lan.mac({ interfaces: { en0: ["192.168.50.30"] } });
    const rig = await mini(net, new KnockGate(Date.now() - 2 * W));
    await until(() => lan.listening().length === 1);
    const known = await catalogueOver(rig.host, rig.clientDir);
    const at = known.endpoints[0]!;
    const candidate = { address: at.address, port: at.port, family: 4 as const, from: "192.168.50.30" };
    return { lan, laptopNet, known, at, candidate, ...rig };
  }

  it("8 wrong knocks from the SAME address (a VM in NAT on the MacBook, a device behind the same mesh router): the MacBook's right knock still goes through", async () => {
    const { lan, laptopNet, known, at, candidate } = await listening();
    const ok = await knockAt(laptopNet.net, candidate, known.secret, AbortSignal.timeout(3_000));
    ok.destroy();
    await Promise.all(
      Array.from({ length: PREFACE.failures }, async (_, i) => {
        const socket = lan.neighbour("192.168.50.30", at);
        const seen = watch(socket);
        await connected(socket);
        socket.write(Buffer.alloc(48, i));
        await seen.closed;
      }),
    );
    const again = await knockAt(laptopNet.net, candidate, known.secret, AbortSignal.timeout(3_000));
    again.destroy();
  });

  it("4 silent sockets from the same address: the MacBook's right knock goes through (an older silent one goes, or its source borrows from the whole share)", async () => {
    const { lan, laptopNet, known, at, candidate } = await listening();
    const silent: Array<ReturnType<typeof watch>> = [];
    for (let i = 0; i < PREFACE.perSource; i++) {
      const socket = lan.neighbour("192.168.50.30", at);
      cleanup.push(() => socket.destroy());
      silent.push(watch(socket));
      await connected(socket);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const ok = await knockAt(laptopNet.net, candidate, known.secret, AbortSignal.timeout(3_000));
    ok.destroy();
    expect(silent.every((s) => s.received() === 0)).toBe(true);
  });

  it("32 silent sockets from 8 addresses of the neighbourhood: the right knock from another address goes through", async () => {
    const { lan, laptopNet, known, at, candidate } = await listening();
    for (let source = 0; source < PREFACE.total / PREFACE.perSource; source++)
      for (let i = 0; i < PREFACE.perSource; i++) {
        const socket = lan.neighbour(`192.168.50.${100 + source}`, at);
        cleanup.push(() => socket.destroy());
        watch(socket);
        await connected(socket);
      }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const ok = await knockAt(laptopNet.net, candidate, known.secret, AbortSignal.timeout(3_000));
    ok.destroy();
  });
});

describe("R1b · with no restart: a knock seen on the wire and repeated never reaches TLS", () => {
  it("the neighbour fills the shares, the MacBook's knock is still answered; repeated, it gets no byte; one the host never read gets an answer nobody can confirm, and no certificate", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const rig = await mini(net, new KnockGate(Date.now() - 2 * W));
    await until(() => lan.listening().length === 1);
    const known = await catalogueOver(rig.host, rig.clientDir);
    const at = known.endpoints[0]!;
    const idle: Socket[] = [];
    for (let source = 0; source < PREFACE.total / PREFACE.perSource; source++)
      for (let i = 0; i < PREFACE.perSource; i++) {
        const socket = lan.neighbour(`192.168.50.${100 + source}`, at);
        socket.on("error", () => {});
        idle.push(socket);
        cleanup.push(() => socket.destroy());
        await connected(socket);
      }
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The MacBook knocks: an older silent socket goes, its knock is read and answered.
    const knock = makeKnock(known.secret);
    const legit = lan.neighbour("192.168.50.30", at);
    const legitSeen = watch(legit);
    await connected(legit);
    legit.write(knock.bytes);
    await until(() => legitSeen.received() === DIRECT.answer);
    legit.destroy();
    // The neighbour, who saw it pass, frees the road and repeats it: no byte.
    for (const socket of idle) socket.destroy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const replay = lan.neighbour("192.168.50.150", at);
    const replaySeen = watch(replay);
    await connected(replay);
    replay.write(knock.bytes);
    expect(await within(replaySeen.closed, 3_000, "the close")).toBe(0);
    // A knock the host never read (one cut on its way, seen on the wire): answered, but whoever repeats
    // it cannot confirm. 32 bytes of its own for a confirmation, then its TLS hello: closed, no certificate.
    for (const confirmation of [Buffer.alloc(DIRECT.confirm, 9), Buffer.from(Array.from({ length: DIRECT.confirm }, () => Math.floor(Math.random() * 256)))]) {
      const unseen = makeKnock(known.secret);
      const repeater = lan.neighbour("192.168.50.151", at);
      repeater.on("error", () => {});
      await connected(repeater);
      repeater.write(unseen.bytes);
      expect((await readExactly(repeater, DIRECT.answer, 3_000))?.length).toBe(DIRECT.answer);
      repeater.write(confirmation);
      expect(await certificateOn(repeater)).toBeUndefined();
    }
  }, 30_000);
});

describe("R3 · the switch turned off on the Mac that dials", () => {
  it("ends the session on the house's network at once, and takes the catalogue and its secret off the disk", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    const laptopNet = lan.mac({ interfaces: { en0: ["192.168.50.30"] } });
    const rig = await mini(net, new KnockGate(Date.now() - 2 * W));
    await until(() => lan.listening().length === 1);
    const data = join(rig.base, "laptop-data");
    const computers = join(data, "connect", "computers");
    await mkdir(computers, { recursive: true, mode: 0o700 });
    await writeFile(join(computers, `${rig.host.fingerprint}.json`), "{}", { mode: 0o600 });
    await connectSettingsWriter(data).patch({ direct: true });
    const meter = new Meter("chat");
    const road = directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: laptopNet.net, data, meter });
    const seed = remember(await startClient({ dial: road.dial, meter, hostFingerprint: rig.host.fingerprint, identityDir: rig.clientDir, linkPath: join(rig.base, "a.sock"), startTimeout: 4000 }));
    cleanup.push(() => seed.close());
    for (let i = 0; i < 100 && !(await road.catalogue()); i++) await new Promise((r) => setTimeout(r, 20));
    await seed.close();
    const client = remember(await startClient({ dial: road.dial, meter, hostFingerprint: rig.host.fingerprint, identityDir: rig.clientDir, linkPath: join(rig.base, "b.sock"), startTimeout: 4000 }));
    cleanup.push(() => client.close());
    expect(client.road).toBe("lan");
    // As the window's client does (main.ts): the switch watched, a session on the house's network dropped.
    const unwatch = road.watchSwitch(() => client.drop("lan"));
    cleanup.push(unwatch);
    const cache = join(data, "connect", "direct", `${rig.host.fingerprint}.json`);
    expect(await stat(cache).then(() => true, () => false)).toBe(true);
    await connectSettingsWriter(data).patch({ direct: false });
    await until(() => client.road === null, 4_000);
    await until(() => meter.current === null);
    for (let i = 0; i < 100 && (await stat(cache).then(() => true, () => false)); i++) await new Promise((r) => setTimeout(r, 20));
    expect(await stat(cache).then(() => true, () => false)).toBe(false);
    expect(await road.catalogue()).toBeUndefined();
  });
});

describe("N1 · a scanner learns nothing from when the host closes", () => {
  it("47 bytes, 48 wrong bytes, 49 bytes, nothing: each closed at the same time from the acceptance, with no byte", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    await mini(net, new KnockGate(Date.now() - 2 * W));
    await until(() => lan.listening().length === 1);
    const at = lan.listening()[0]!;
    const timed = async (length: number, from: string) => {
      const socket = lan.neighbour(from, at);
      const seen = watch(socket);
      const began = Date.now();
      await connected(socket);
      if (length) socket.write(Buffer.alloc(length, 3));
      expect(await seen.closed).toBe(0);
      return Date.now() - began;
    };
    const times = await Promise.all([timed(47, "192.168.50.81"), timed(48, "192.168.50.82"), timed(49, "192.168.50.83"), timed(0, "192.168.50.84")]);
    for (const time of times) {
      expect(time).toBeGreaterThan(DIRECT.readMs - 100);
      expect(time).toBeLessThan(DIRECT.readMs + 400);
    }
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(300);
  });
});

describe("control: what must hold holds", () => {
  it("a knock of the window the host restarted in, taken before, is nobody (the case the branch's test covers)", () => {
    const S = 2_000_000;
    const restartAt = S * W + 20_000;
    const knock = makeKnock(secret, restartAt - 5_000);
    expect(knock.window).toBe(S);
    expect(new KnockGate(restartAt).match(knock.bytes, [{ secret }], restartAt + 1_000)).toBeUndefined();
    expect(windowOf(restartAt)).toBe(S);
  });
});
