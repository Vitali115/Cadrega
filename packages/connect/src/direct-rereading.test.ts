import { mkdir, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { connect as h2Connect } from "node:http2";
import type { Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { connectSettingsWriter } from "./app-files";
import { openChannel } from "./channel";
import { askHello, startClient } from "./client";
import type { DirectNet } from "./direct-address";
import { confirmOf, DIRECT, KnockGate, makeKnock, readAnswer, readExactly } from "./direct-knock";
import { askCatalogue, directRoad, knockAt, type KnownCatalogue } from "./direct-road";
import { fakeHouse } from "./direct-rig";
import { call, dialTcp, fakeCore, remember } from "./fake-core";
import { startHost, type Host } from "./host";
import { loadIdentity, readIdentity } from "./identity";
import { Meter } from "./meter";
import { SESSION_MEMORY, SETTINGS } from "./mux";
import { stage, until, within } from "./rig";
import { trustDevice } from "./trust";

/**
 * The targeted re-reading of the direct road at 64f66bbc (strada-diretta-rilettura.md),
 * its ten tests adopted: A, the edges between the confirmation and TLS, as they hold; B, the paired
 * Mac's right knocks against sockets opened without pause, now a threshold (12 of 12, from the same
 * address too, at the highest rate the model sustains); C and D with the outcome the re-reading asked
 * for (N-B, N-C). Only a house's network made up on loopback (direct-rig.ts).
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { scratch } = stage(cleanup);
const PING = { every: 150, within: 1_000 };
const W = DIRECT.windowMs;

function house() {
  const made = fakeHouse();
  cleanup.push(() => made.close());
  return made;
}

async function mini(net: ReturnType<ReturnType<typeof fakeHouse>["mac"]>, gate: KnockGate) {
  const base = await scratch();
  const hostDir = join(base, "host"), clientDir = join(base, "client"), dataDir = join(base, "data");
  await loadIdentity(hostDir, "Studio");
  const laptop = await loadIdentity(clientDir, "Laptop");
  await trustDevice(hostDir, laptop.fingerprint, "Laptop");
  await mkdir(dataDir, { recursive: true });
  const core = await fakeCore(dataDir);
  cleanup.push(() => core.close());
  const host = await startHost({ dataDir, listen: "127.0.0.1:0", identityDir: hostDir, direct: true, ping: PING }, { directNet: net.net, directGate: gate });
  cleanup.push(() => host.close());
  return { base, hostDir, clientDir, dataDir, host, laptop };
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

const connected = (socket: Socket) =>
  new Promise<void>((resolve) => {
    socket.once("connect", () => resolve());
    socket.once("close", () => resolve());
  });

async function listening() {
  const lan = house();
  const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
  const laptopNet = lan.mac({ interfaces: { en0: ["192.168.50.30"] } });
  const rig = await mini(net, new KnockGate(Date.now() - 2 * W));
  await until(() => lan.listening().length === 1);
  const known = await catalogueOver(rig.host, rig.clientDir);
  const at = known.endpoints[0]!;
  return { lan, laptopNet, known, at, ...rig };
}

/** The knock and the answer by hand, from the laptop's address: the host's number, and the socket. */
async function knockByHand(lan: ReturnType<typeof house>, at: { address: string; port: number }, secret: Buffer) {
  const socket = lan.neighbour("192.168.50.30", at);
  socket.on("error", () => {});
  await connected(socket);
  const knock = makeKnock(secret);
  socket.write(knock.bytes);
  const answer = await readExactly(socket, DIRECT.answer, 3_000);
  const hostNonce = answer && readAnswer(secret, knock, answer);
  expect(hostNonce).toBeDefined();
  return { socket, confirm: confirmOf(secret, knock.window, knock.nonce, hostNonce!) };
}

describe("A · fra la conferma e il TLS", () => {
  it("la conferma spezzata in due segmenti, poi il TLS: la sessione nasce", async () => {
    const { lan, known, at, clientDir, host } = await listening();
    const { socket, confirm } = await knockByHand(lan, at, known.secret);
    socket.write(confirm.subarray(0, 16));
    await new Promise((resolve) => setTimeout(resolve, 80));
    socket.write(confirm.subarray(16));
    const tls = await openChannel(socket, await readIdentity(clientDir), host.fingerprint, 3_000);
    expect(tls.alpnProtocol).toBe("h2");
    tls.destroy();
  });

  it("byte estranei subito dopo una conferma giusta: arrivano al TLS, che fallisce; nessuna sessione", async () => {
    const { lan, known, at, clientDir, host } = await listening();
    const { socket, confirm } = await knockByHand(lan, at, known.secret);
    socket.write(Buffer.concat([confirm, Buffer.from([0x16, 0x03, 0x01, 0x00, 0x02, 0xde, 0xad])]));
    await expect(openChannel(socket, await readIdentity(clientDir), host.fingerprint, 3_000)).rejects.toThrow();
  });

  it("il ClientHello al posto della conferma: chiusa, nessun byte del TLS dell'host", async () => {
    const { lan, known, at, clientDir, host } = await listening();
    const { socket } = await knockByHand(lan, at, known.secret);
    let received = 0;
    const counting = new Promise<number>((resolve) => {
      socket.on("data", (chunk: Buffer) => (received += chunk.length));
      socket.once("close", () => resolve(received));
    });
    // A TLS hello straight away, as a caller that skips the confirmation would send.
    void openChannel(socket, await readIdentity(clientDir), host.fingerprint, 3_000).catch(() => {});
    expect(await within(counting, 4_000, "the close")).toBe(0);
  });

  it("la conferma mandata insieme alla bussata (prima della risposta): nessuna risposta", async () => {
    const { lan, known, at } = await listening();
    const socket = lan.neighbour("192.168.50.30", at);
    let received = 0;
    socket.on("data", (chunk: Buffer) => (received += chunk.length));
    socket.on("error", () => {});
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    await connected(socket);
    socket.write(Buffer.concat([makeKnock(known.secret).bytes, Buffer.alloc(DIRECT.confirm, 1)]));
    await within(closed, 4_000, "the close");
    expect(received).toBe(0);
  });
});

describe("B · «esce la più vecchia» usata da chi sta dietro lo stesso indirizzo", () => {
  async function attempts(lan: ReturnType<typeof house>, laptopNet: ReturnType<ReturnType<typeof fakeHouse>["mac"]>, at: { address: string; port: number }, secret: Buffer, churnFrom: string | undefined, perTick: number) {
    let stop = false;
    let opened = 0;
    const churn = churnFrom
      ? (async () => {
          while (!stop) {
            for (let i = 0; i < perTick; i++) {
              const socket = lan.neighbour(churnFrom, at);
              socket.on("error", () => {});
              cleanup.push(() => socket.destroy());
              opened++;
            }
            await new Promise((resolve) => setTimeout(resolve, 1));
          }
        })()
      : Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 300));
    let ok = 0;
    const tries = 12;
    for (let i = 0; i < tries; i++) {
      try {
        const socket = await knockAt(laptopNet.net, { address: at.address, port: at.port, family: 4, from: "192.168.50.30" }, secret, AbortSignal.timeout(2_500));
        socket.destroy();
        ok++;
      } catch {
        // refused or evicted
      }
    }
    stop = true;
    await churn;
    return { ok, tries, opened };
  }

  it("prese mute aperte senza sosta dallo STESSO indirizzo del MacBook: passano tutte le bussate giuste", async () => {
    const { lan, laptopNet, known, at } = await listening();
    const result = await attempts(lan, laptopNet, at, known.secret, "192.168.50.30", 4);
    expect(`${result.ok}/${result.tries} (${result.opened} prese del disturbatore)`).toBe(`${result.tries}/${result.tries} (${result.opened} prese del disturbatore)`);
  }, 60_000);

  it("le stesse prese da un ALTRO indirizzo (quota totale): passano tutte", async () => {
    const { lan, laptopNet, known, at } = await listening();
    const result = await attempts(lan, laptopNet, at, known.secret, "192.168.50.99", 4);
    expect(`${result.ok}/${result.tries} (${result.opened} prese del disturbatore)`).toBe(`${result.tries}/${result.tries} (${result.opened} prese del disturbatore)`);
  }, 60_000);

  // What holds, measured on 21 Nov (three rounds each, docs/connect.md «La strada diretta»): 12 of 12
  // at every rate on a quiet Mac; under the load of the suites beside it, 12 of 12 up to 8 sockets a
  // millisecond, and at 16 a millisecond from the same address 11, 12, 12. So: all of them up to 8,
  // at least 10 of 12 at 16 (the model's highest).
  it("stesso indirizzo, ritmi diversi fino al più alto che il modello regge: tutte fino a 8 al ms, almeno 10 su 12 a 16", async () => {
    for (const perTick of [1, 2, 8, 16]) {
      const { lan, laptopNet, known, at } = await listening();
      const result = await attempts(lan, laptopNet, at, known.secret, "192.168.50.30", perTick);
      const enough = perTick <= 8 ? result.tries : 10;
      expect(result.ok, `${perTick} per giro: ${result.ok}/${result.tries} (${result.opened} prese)`).toBeGreaterThanOrEqual(enough);
    }
  }, 120_000);

  it("controllo senza disturbo", async () => {
    const { lan, laptopNet, known, at } = await listening();
    const result = await attempts(lan, laptopNet, at, known.secret, undefined, 0);
    expect(result.ok).toBe(result.tries);
  }, 60_000);
});

describe("C · l'interruttore spento mentre una composizione è in corso", () => {
  it("una composizione partita prima dello spegnimento non resta sulla rete di casa: spento vuol dire spento", async () => {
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
    // The laptop's network, with the system's route held when asked to (a slow `route`).
    let hold: Promise<void> | undefined;
    const held: DirectNet = { ...laptopNet.net, routeTo: async (at) => (await hold, laptopNet.net.routeTo(at)) };
    const meter = new Meter("chat");
    const road = directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: held, data, meter });
    const seed = remember(await startClient({ dial: road.dial, meter, hostFingerprint: rig.host.fingerprint, identityDir: rig.clientDir, linkPath: join(rig.base, "a.sock"), startTimeout: 4000 }));
    cleanup.push(() => seed.close());
    for (let i = 0; i < 100 && !(await road.catalogue()); i++) await new Promise((r) => setTimeout(r, 20));
    await seed.close();
    const client = remember(await startClient({ dial: road.dial, meter, hostFingerprint: rig.host.fingerprint, identityDir: rig.clientDir, linkPath: join(rig.base, "b.sock"), startTimeout: 8000 }));
    cleanup.push(() => client.close());
    expect(client.road).toBe("lan");
    const unwatch = road.watchSwitch(() => client.drop("lan"));
    cleanup.push(unwatch);
    // The session ends (a network hiccup); the next request composes again, and its route look is slow.
    let release!: () => void;
    hold = new Promise<void>((resolve) => (release = resolve));
    client.drop("lan");
    await until(() => client.road === null, 3_000);
    const request = call(client.origin, "/rpc", { method: "POST", headers: { origin: client.origin }, body: "{}" }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 200));
    // Switched off while that composition is under way; the watch sees it (and has nothing to drop yet).
    await connectSettingsWriter(data).patch({ direct: false });
    await new Promise((resolve) => setTimeout(resolve, 2_600));
    release();
    await request;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(client.road).not.toBe("lan");
    expect(meter.current).not.toBe("lan");
  }, 30_000);
});

describe("D · Wi-Fi ed Ethernet sulla stessa rete (un MacBook alla dock)", () => {
  it("la rotta esce dall'Ethernet: il candidato è composto dall'Ethernet, e la strada diretta nasce", async () => {
    const lan = house();
    const net = lan.mac({ interfaces: { en0: ["192.168.50.2"] } });
    // The laptop: Wi-Fi en0 and a USB Ethernet en7 on the same subnet; the system routes by en7 (higher in the service order).
    const laptopNet = lan.mac({ interfaces: { en0: ["192.168.50.30"], en7: ["192.168.50.31"] }, routeVia: "en7" });
    const rig = await mini(net, new KnockGate(Date.now() - 2 * W));
    await until(() => lan.listening().length === 1);
    const meter = new Meter("chat");
    const road = directRoad(rig.host.fingerprint, () => dialTcp(rig.host.address.port), { net: laptopNet.net, meter, on: true });
    const first = remember(await startClient({ dial: road.dial, meter, hostFingerprint: rig.host.fingerprint, identityDir: rig.clientDir, linkPath: join(rig.base, "d1.sock"), startTimeout: 4000 }));
    cleanup.push(() => first.close());
    for (let i = 0; i < 100 && !(await road.catalogue()); i++) await new Promise((r) => setTimeout(r, 20));
    await first.close();
    const second = remember(await startClient({ dial: road.dial, meter, hostFingerprint: rig.host.fingerprint, identityDir: rig.clientDir, linkPath: join(rig.base, "d2.sock"), startTimeout: 4000 }));
    cleanup.push(() => second.close());
    expect(second.road).toBe("lan");
    expect(meter.state().lan?.state).toBe("used");
    expect(laptopNet.dialed.map((d) => d.from)).toEqual(["192.168.50.31"]);
  });
});
