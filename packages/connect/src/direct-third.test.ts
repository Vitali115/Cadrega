import { mkdir } from "node:fs/promises";
import { once } from "node:events";
import { connect as h2Connect } from "node:http2";
import type { Socket } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openChannel } from "./channel";
import { askHello } from "./client";
import { DIRECT, KnockGate } from "./direct-knock";
import { PREFACE } from "./direct-listen";
import { askCatalogue, knockAt, type KnownCatalogue } from "./direct-road";
import { fakeHouse } from "./direct-rig";
import { dialTcp, fakeCore } from "./fake-core";
import { startHost, type Host } from "./host";
import { loadIdentity, readIdentity } from "./identity";
import { SESSION_MEMORY, SETTINGS } from "./mux";
import { stage, until } from "./rig";
import { trustDevice } from "./trust";

/**
 * The third and fourth readings of the direct road (strada-diretta-terza.md,
 * strada-diretta-quarta.md), their tests on the share of one address adopted: one address never holds
 * more than PREFACE.perSource sockets waiting to be read, and every socket accepted is read; at its
 * full share one of its sockets goes, the failed, then the silent, then the oldest with an incomplete
 * knock; a whole knock is never among them (it is compared at once). Only loopback (direct-rig.ts).
 */
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
const { scratch } = stage(cleanup);
const W = DIRECT.windowMs;

async function listening() {
  const made = fakeHouse();
  cleanup.push(() => made.close());
  const net = made.mac({ interfaces: { en0: ["192.168.50.2"] } });
  const laptopNet = made.mac({ interfaces: { en0: ["192.168.50.30"] } });
  const base = await scratch();
  const hostDir = join(base, "host"), clientDir = join(base, "client"), dataDir = join(base, "data");
  await loadIdentity(hostDir, "Studio");
  const laptop = await loadIdentity(clientDir, "Laptop");
  await trustDevice(hostDir, laptop.fingerprint, "Laptop");
  await mkdir(dataDir, { recursive: true });
  const core = await fakeCore(dataDir);
  cleanup.push(() => core.close());
  const host: Host = await startHost({ dataDir, listen: "127.0.0.1:0", identityDir: hostDir, direct: true, ping: { every: 150, within: 1_000 } }, { directNet: net.net, directGate: new KnockGate(Date.now() - 2 * W) });
  cleanup.push(() => host.close());
  await until(() => made.listening().length === 1);
  const identity = await readIdentity(clientDir);
  const socket = await openChannel(await dialTcp(host.address.port), identity, host.fingerprint);
  const session = h2Connect("http://cadrega-core", { createConnection: () => socket, settings: SETTINGS, maxSessionMemory: SESSION_MEMORY });
  session.on("error", () => {});
  cleanup.push(() => session.destroy());
  await once(session, "connect");
  await askHello(session);
  const known = (await askCatalogue(session)) as KnownCatalogue;
  return { made, laptopNet, known, at: known.endpoints[0]! };
}

function tracked(made: ReturnType<typeof fakeHouse>, from: string, at: { address: string; port: number }, open: Set<Socket>) {
  const socket = made.neighbour(from, at);
  let received = 0;
  socket.on("data", (chunk: Buffer) => (received += chunk.length));
  socket.on("error", () => {});
  open.add(socket);
  const accepted = Date.now();
  const closed = new Promise<{ after: number; received: number }>((resolve) =>
    socket.once("close", () => {
      open.delete(socket);
      resolve({ after: Date.now() - accepted, received });
    }),
  );
  cleanup.push(() => socket.destroy());
  return { socket, closed };
}

describe("the share of one address", () => {
  it("one address that opens silent sockets fast never holds more than PREFACE.perSource of them", async () => {
    const { made, at } = await listening();
    const open = new Set<Socket>();
    for (let i = 0; i < 40; i++) tracked(made, "192.168.50.66", at, open);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(open.size).toBeLessThanOrEqual(PREFACE.perSource);
    expect(open.size).toBeGreaterThan(0);
  });

  it("at a full share of one address an incomplete knock goes, the oldest; the newcomer is read", async () => {
    const { made, at } = await listening();
    const open = new Set<Socket>();
    const four: Array<ReturnType<typeof tracked>> = [];
    for (let i = 0; i < PREFACE.perSource; i++) {
      const one = tracked(made, "192.168.50.66", at, open);
      four.push(one);
      await new Promise<void>((resolve) => one.socket.once("connect", () => resolve()));
      one.socket.write(Buffer.alloc(10, 1));
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    const began = Date.now();
    tracked(made, "192.168.50.66", at, open);
    // The oldest of the four goes at once, with no byte; the other three and the newcomer stay.
    const oldest = await four[0]!.closed;
    expect(oldest.received).toBe(0);
    expect(Date.now() - began).toBeLessThan(DIRECT.readMs / 2);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(open.size).toBe(PREFACE.perSource);
  });

  it("four sockets of the paired Mac's own address holding an incomplete knock, renewed at every closing time: every right knock still goes through", async () => {
    const { made, laptopNet, known, at } = await listening();
    let stop = false;
    let opened = 0;
    const keep = () => {
      if (stop) return;
      const s = made.neighbour("192.168.50.30", at);
      s.on("error", () => {});
      cleanup.push(() => s.destroy());
      opened++;
      s.once("connect", () => s.write(Buffer.alloc(10, 1)));
      s.once("close", () => keep());
    };
    for (let i = 0; i < PREFACE.perSource; i++) keep();
    await new Promise((r) => setTimeout(r, 300));
    let ok = 0;
    for (let i = 0; i < 12; i++) {
      try {
        (await knockAt(laptopNet.net, { address: at.address, port: at.port, family: 4, from: "192.168.50.30" }, known.secret, AbortSignal.timeout(2_500))).destroy();
        ok++;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    stop = true;
    expect(ok, `${ok}/12, ${opened} sockets of the other`).toBe(12);
  }, 60_000);

  it("with an address opening sockets without pause, the MacBook from another address and from the same one still goes through", async () => {
    const { made, laptopNet, known, at } = await listening();
    for (const from of ["192.168.50.66", "192.168.50.30"]) {
      let stop = false;
      let opened = 0;
      const churn = (async () => {
        while (!stop) {
          for (let i = 0; i < 8; i++) {
            const s = made.neighbour(from, at);
            s.on("error", () => {});
            cleanup.push(() => s.destroy());
            opened++;
          }
          await new Promise((r) => setTimeout(r, 1));
        }
      })();
      await new Promise((r) => setTimeout(r, 300));
      let ok = 0;
      for (let i = 0; i < 12; i++) {
        try {
          (await knockAt(laptopNet.net, { address: at.address, port: at.port, family: 4, from: "192.168.50.30" }, known.secret, AbortSignal.timeout(2_500))).destroy();
          ok++;
        } catch {}
      }
      stop = true;
      await churn;
      // 8 a millisecond: 12 of 12 measured, quiet and under load.
      expect(ok, `from ${from}: ${ok}/12, ${opened} sockets of the other`).toBe(12);
    }
  }, 60_000);
});
