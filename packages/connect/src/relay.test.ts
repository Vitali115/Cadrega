import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startNodeRelay } from "../../../services/relay/src/node";
import { ROUTES, STORED, ticketSeat } from "../../../services/relay/src/protocol";
import { keptBy, relayDependenciesInstalled, startLocalWorker, type LocalWorker } from "../../../services/relay/test/local.mjs";
import { startRelayWatch } from "../../../services/relay/test/rig.mjs";
import { carrierFor, readComputer } from "./computer-file";
import { loadIdentity } from "./identity";
import { acceptPairing, newCode, normalizeCode, offerPairing, wordsOf } from "./pairing";
import { forgetRoom } from "./relay-agent";
import { RelayRefused } from "./relay-socket";
import { readRoom, ROOM_FILE, roomAt, RoomInUse, seatOf, ticket, withRoom, type Room } from "./room";
import { hostRoom, makeRoom } from "./room-rig";
import { readTrust } from "./trust";

/**
 * The relay, the same tests in both its homes (docs/connect.md, «Il relay»): the plain Node server
 * and the Worker with its Durable Objects under Cloudflare's local runtime (workerd), on loopback.
 */
const temp = mkdtempSync(join(tmpdir(), "cadrega-relay-"));
const dir = (name: string) => mkdtempSync(join(temp, `${name}-`));
const until = () => Date.now() + 3600_000;
const seat = "s".repeat(22);
const echo = (carrier: Duplex) => void carrier.pipe(carrier).on("error", () => {});

interface Home {
  url: string;
  /** Restarts the relay as a crash would, on the same address, with what it stored. */
  restart(): Promise<void>;
  /** Everything stored, field names per room. */
  kept(): Record<string, string[]>;
  close(): Promise<void>;
}

async function nodeHome(): Promise<Home> {
  const data = dir("node-relay");
  let relay = await startNodeRelay({ listen: "127.0.0.1:0", dataDir: data });
  const port = new URL(relay.url).port;
  return {
    url: relay.url,
    restart: async () => {
      await relay.close();
      relay = await startNodeRelay({ listen: `127.0.0.1:${port}`, dataDir: data });
    },
    kept: () => Object.fromEntries(Object.entries(relay.kept()).map(([name, fields]) => [name, Object.keys(fields).sort()])),
    close: () => relay.close(),
  };
}

async function workerHome(): Promise<Home> {
  const persistTo = dir("worker-state");
  const home = dir("wrangler-home");
  const log = join(home, "wrangler.log");
  let worker: LocalWorker = await startLocalWorker({ persistTo, home, log });
  return {
    url: worker.url,
    restart: async () => {
      await worker.kill();
      worker = await startLocalWorker({ persistTo, home, log, port: worker.port });
    },
    // In a Durable Object `wake` is a stored field, and the alarm is set at it (or before, for a waiting socket).
    kept: () => Object.fromEntries(keptBy(persistTo).filter((o) => Object.keys(o.kv).length || o.alarm).map((o) => [o.file, [...new Set([...Object.keys(o.kv), ...(o.alarm ? ["wake"] : [])])].sort()])),
    close: () => worker.close(),
  };
}

afterAll(() => rmSync(temp, { recursive: true, force: true }));
describe("the relay, as Node", () => relayHome(nodeHome));
describe.skipIf(!relayDependenciesInstalled)("the relay, as Worker (workerd requires pnpm install in services/relay)", () => relayHome(workerHome));

function relayHome(make: () => Promise<Home>) {
  let home: Home;
  const open: Array<{ close(): unknown }> = [];
  beforeAll(async () => void (home = await make()), 90_000);
  afterAll(async () => {
    for (const thing of open.splice(0).reverse()) await thing.close();
    await home?.close();
  });
  // A Computer's host on the room in its folder, through the one wrapper (the agent reads the room there at every registration).
  const agent = async (roomDir: string, admits: (seat: string) => Promise<boolean> = async () => true, accept = echo) => {
    const lines: string[] = [];
    const started = Object.assign(await hostRoom(roomDir, home.url, { accept, admits: (seat) => admits(seat), log: (line) => lines.push(line), keepAlive: 1000 }), { lines });
    open.push(started);
    return started;
  };
  const window = (room: Room, t: string) => carrierFor({ name: "B", pin: "x".repeat(43), identity: "/", relay: { url: home.url, room: room.room, ticket: t } })();
  const roundTrip = async (carrier: Duplex, text: string) => {
    const back = new Promise<string>((resolve) => carrier.once("data", (d: Buffer) => resolve(d.toString())));
    carrier.write(text);
    return back;
  };

  it("answers its routes and nothing else, whatever the prefix", async () => {
    const http = home.url.replace("ws", "http");
    const room = "r".repeat(43);
    expect((await fetch(`${http}/v1/health`)).status).toBe(200);
    for (const route of ROUTES.filter((r) => r.socket)) {
      const path = route.path.replace(":room", room).replace(":pairing", room).replace(":conn", "c".repeat(22));
      expect((await fetch(`${http}${path}`)).status, path).toBe(426);
    }
    for (const path of ["/", "/v1", "/v1/rooms", `/v1/rooms/${room}`, `/v1/rooms/${room}/admin`, `/v1/rooms/${room}/host/x`, `/v1/rooms/${room}/connect?ticket=1`, `/v1/health?x`, `/v1/health/`, `/v1/rooms/short/host`, `/v1/pairings/${room}/accept`, "/v2/health", "/cdn-cgi/x"])
      expect((await fetch(`${http}${path}`)).status, path).toBe(404);
    expect((await fetch(`${http}/v1/health`, { method: "POST" })).status).toBe(404);
  });

  it("joins a window to its Computer and keeps the room's key and its alarm, nothing else", async () => {
    const roomDir = dir("room");
    const room = await makeRoom(roomDir, home.url);
    const computer = await agent(roomDir);
    await computer.ready;
    const carrier = await window(room, ticket(room, seat, until()));
    expect(await roundTrip(carrier, "sealed bytes")).toBe("sealed bytes");
    carrier.destroy();
    for (const fields of Object.values(home.kept())) expect(fields.every((f) => f in STORED)).toBe(true);
    expect(Object.values(home.kept())).toContainEqual(["key", "wake"]);
  });

  it("lets in only a window with the Computer's ticket, and only while the Computer is there", async () => {
    const roomDir = dir("room");
    const room = await makeRoom(roomDir, home.url);
    // No Computer yet: refused (the room has no key to check a ticket with).
    await expect(window(room, ticket(room, seat, until()))).rejects.toBeInstanceOf(RelayRefused);
    const computer = await agent(roomDir);
    await computer.ready;
    const other: Room = { ...room, key: generateKeyPairSync("ed25519").privateKey };
    const good = ticket(room, seat, until());
    const forged = good.replace(seat, "t".repeat(22)); // another seat under the same signature
    for (const bad of [ticket(other, seat, until()), ticket(room, seat, Date.now() - 1000), forged])
      await expect(window(room, bad)).rejects.toMatchObject({ code: 4003 });
    const carrier = await window(room, good);
    expect(await roundTrip(carrier, "in")).toBe("in");
    carrier.destroy();
  });

  it("closes the Computer's end when the window goes, and the window when the Computer's end goes", async () => {
    const roomDir = dir("room");
    const ends: Duplex[] = [];
    const computer = await agent(roomDir, async () => true, (c) => (ends.push(c), echo(c)));
    await computer.ready;
    const room = computer.room;
    // The window goes: the relay closes the Computer's end (the hub, from the window's close).
    const first = await window(room, ticket(room, seat, until()));
    expect(await roundTrip(first, "one")).toBe("one");
    // One write larger than a frame may be (as TLS hands over a whole response): it crosses whole.
    const big = Buffer.alloc(3 << 20, 7);
    const back: Buffer[] = [];
    let got = 0;
    const whole = new Promise<void>((done) => first.on("data", (d: Buffer) => (back.push(d), (got += d.length) >= big.length && done())));
    first.write(big);
    await whole;
    expect(Buffer.concat(back).equals(big)).toBe(true);
    const computerEnd = new Promise((done) => ends[0]!.once("close", done));
    first.destroy();
    await computerEnd;
    // The Computer's end goes: the relay closes the window.
    const second = await window(room, ticket(room, seat, until()));
    second.on("error", () => {});
    expect(await roundTrip(second, "two")).toBe("two");
    const windowGone = new Promise((done) => second.once("close", done));
    // Read as a channel reads its carrier: to the end.
    second.resume();
    ends[1]!.destroy();
    await windowGone;
  });

  it("asks the Computer with the seat, and a seat it no longer admits gets no socket at all", async () => {
    const roomDir = dir("room");
    const room = await makeRoom(roomDir, home.url);
    const seats: string[] = [];
    let accepted = 0;
    const computer = await agent(roomDir, async (s) => (seats.push(s), s === seat), (c) => (accepted++, echo(c)));
    await computer.ready;
    const removed = "r".repeat(22);
    await expect(window(room, ticket(room, removed, until()))).rejects.toMatchObject({ code: 4003 });
    expect(accepted).toBe(0);
    const carrier = await window(room, ticket(room, seat, until()));
    await expect.poll(() => accepted).toBe(1);
    carrier.destroy();
    expect(seats).toEqual([removed, seat]);
  });

  it("keeps a room to the key that first claimed it", async () => {
    const roomDir = dir("room");
    const room = await makeRoom(roomDir, home.url);
    const computer = await agent(roomDir);
    await computer.ready;
    // Another key claiming this room: a room file of its own, naming this room's id.
    const thiefDir = dir("thief");
    await makeRoom(thiefDir, home.url);
    const file = join(thiefDir, ROOM_FILE);
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), room: room.room }), { mode: 0o600 });
    const stolen = await agent(thiefDir);
    await expect.poll(() => stolen.lines.join("\n"), { timeout: 5000 }).toMatch(/4003/);
    // The Computer's own room still works.
    const carrier = await window(room, ticket(room, seat, until()));
    expect(await roundTrip(carrier, "still mine")).toBe("still mine");
    carrier.destroy();
  });

  it("pairs a window with a Computer when both screens show the same four words, and keeps nothing of it", async () => {
    const [hostDir, windowDir] = [dir("host"), dir("window")];
    const room = await makeRoom(hostDir, home.url);
    const before = JSON.stringify(home.kept());
    const shown: Record<string, string[]> = {};
    let code = "";
    let coded!: () => void;
    const codeShown = new Promise<void>((resolve) => (coded = resolve));
    const offer = offerPairing({ room, identityDir: hostDir, name: "Computer B", onCode: (c) => ((code = c), coded()), confirm: async (words) => ((shown.host = words), true) });
    await codeShown;
    const computers = dir("computers");
    const accepted = await acceptPairing({ relay: home.url, code, identityDir: windowDir, name: "Mac A", confirm: async (...seen) => ((shown.window = seen[0]), seen.length === 1), computers });
    const paired = await offer;
    expect(paired.kept).toBe(true);
    expect(shown.host).toHaveLength(4);
    expect(shown.host).toEqual(shown.window);
    expect(paired.name).toBe("Mac A");
    const windowKey = (await loadIdentity(windowDir)).fingerprint;
    expect(paired.fingerprint).toBe(windowKey);
    expect((await readTrust(hostDir)).map((d) => d.fingerprint)).toEqual([windowKey]);
    // Saved as <its key>.json, and read back whole.
    const hostKey = (await loadIdentity(hostDir)).fingerprint;
    expect(accepted.file).toBe(join(computers, `${hostKey}.json`));
    expect(await readComputer(accepted.file)).toMatchObject({ name: "Computer B", pin: hostKey, relay: { url: home.url, room: room.room, ticket: accepted.ticket } });
    expect(accepted).toMatchObject({ name: "Computer B", fingerprint: hostKey, relay: home.url, room: room.room });
    // The ticket gives the seat of this window's key, signed by the room's key.
    expect(await ticketSeat(room.publicKey, room.room, accepted.ticket, Date.now())).toBe(seatOf(room, windowKey));
    // The relay kept nothing of the pairing.
    expect(JSON.stringify(home.kept())).toBe(before);
  });

  it("pairs nothing when the relay in the middle tampers: the words differ, the person says no", async () => {
    const watch = await startRelayWatch({ upstream: home.url, tamper: await loadIdentity(dir("thief")) });
    open.push(watch);
    const [hostDir, windowDir] = [dir("host"), dir("window")];
    const room = await makeRoom(hostDir, home.url);
    const shown: Record<string, string[]> = {};
    // The person looks at both screens: yes only if the words are the same.
    const compare = () =>
      new Promise<boolean>((resolve) => {
        const look = () => (shown.host && shown.window ? resolve(shown.host.join() === shown.window.join()) : setTimeout(look, 10));
        look();
      });
    let code = "";
    let coded!: () => void;
    const codeShown = new Promise<void>((resolve) => (coded = resolve));
    const offer = offerPairing({ room, identityDir: hostDir, onCode: (c) => ((code = c), coded()), confirm: async (words) => ((shown.host = words), compare()) });
    await codeShown;
    const computers = dir("computers");
    const accept = acceptPairing({ relay: watch.url, code, identityDir: windowDir, confirm: async (words) => ((shown.window = words), compare()), computers });
    const [offered, accepted] = await Promise.allSettled([offer, accept]);
    expect(watch.seen.tampered).toBe(1);
    expect(shown.host).toHaveLength(4);
    expect(shown.window).toHaveLength(4);
    expect(shown.host).not.toEqual(shown.window);
    expect(offered.status).toBe("rejected");
    expect(accepted.status).toBe("rejected");
    expect(await readTrust(hostDir)).toEqual([]);
    // Nothing saved, not even begun.
    expect(readdirSync(computers)).toEqual([]);
  });

  it("forgets a room when its Computer asks, and its tickets stop working", async () => {
    const roomDir = dir("room");
    const room = await makeRoom(roomDir, home.url);
    const computer = await agent(roomDir);
    await computer.ready;
    const before = Object.keys(home.kept()).length;
    await computer.close();
    await withRoom(roomDir, (token) => forgetRoom(token));
    expect(Object.keys(home.kept()).length).toBe(before - 1);
    await expect(window(room, ticket(room, seat, until()))).rejects.toBeInstanceOf(RelayRefused);
  });

  it("lets one window into a pairing, even when two come at the same moment", async () => {
    const id = "p".repeat(43);
    const url = (side: string) => `${home.url}/v1/pairings/${id}/${side}`;
    const host = new WebSocket(url("host"));
    await new Promise((resolve) => host.addEventListener("open", resolve));
    const outcomes = await Promise.all(
      [0, 1, 2].map(
        () =>
          new Promise<string>((resolve) => {
            const ws = new WebSocket(url("client"));
            ws.addEventListener("message", (e) => e.data === '{"t":"open"}' && resolve("in"));
            ws.addEventListener("error", () => resolve("refused"));
            setTimeout(() => resolve("waiting"), 3000);
          }),
      ),
    );
    host.close();
    expect(outcomes.filter((o) => o === "in")).toHaveLength(1);
    expect(outcomes.filter((o) => o === "refused")).toHaveLength(2);
  });

  it("restarted, it finds its rooms again, and the Computer comes back by itself", async () => {
    const roomDir = dir("room");
    const room = await makeRoom(roomDir, home.url);
    const computer = await agent(roomDir);
    await computer.ready;
    await home.restart();
    const t = ticket(room, seat, until());
    let carrier: Duplex | undefined;
    for (const end = Date.now() + 30_000; !carrier && Date.now() < end; ) carrier = await window(room, t).catch(() => new Promise<undefined>((r) => setTimeout(r, 300)));
    expect(carrier).toBeDefined();
    expect(await roundTrip(carrier!, "after")).toBe("after");
    carrier!.destroy();
  }, 60_000);
}

describe("pairing's pieces", () => {
  it("reads a typed code as the person means it", () => {
    const code = newCode();
    expect(normalizeCode(`${code.slice(0, 5).toLowerCase()} - ${code.slice(5)}`)).toBe(code);
    expect(normalizeCode("0O1IL-23456")).toBe("00111" + "23456");
    expect(normalizeCode("short")).toBeUndefined();
  });

  it("draws the words from the session and both nonces", () => {
    const [m, a, b] = [Buffer.alloc(32, 1), Buffer.alloc(32, 2), Buffer.alloc(32, 3)];
    expect(wordsOf(m, a, b)).toHaveLength(4);
    expect(wordsOf(m, a, b)).toEqual(wordsOf(m, a, b));
    expect(wordsOf(m, a, b)).not.toEqual(wordsOf(m, b, a));
    expect(wordsOf(Buffer.alloc(32, 9), a, b)).not.toEqual(wordsOf(m, a, b));
  });

  it("makes a room once, under its lock; a reader never makes one", async () => {
    const d = dir("room-once");
    mkdirSync(d, { recursive: true, mode: 0o700 });
    expect(await readRoom(d)).toBeUndefined();
    // Two at once: one holds the lock, the other is refused having touched nothing.
    const both = await Promise.allSettled([makeRoom(d, "ws://127.0.0.1:1"), makeRoom(d, "ws://127.0.0.1:1")]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((r) => r.status === "rejected")).toMatchObject({ reason: expect.any(RoomInUse) });
    const a = await makeRoom(d, "ws://127.0.0.1:1");
    const b = (await readRoom(d))!;
    expect(a.room).toBe(b.room);
    await expect(makeRoom(d, "ws://127.0.0.1:2")).rejects.toThrow(/room is at/);
    await expect(makeRoom(d, "ws://example.com")).rejects.toThrow(/wss/);
    await expect(withRoom(d, (token) => withRoom(d, () => roomAt(token)))).rejects.toBeInstanceOf(RoomInUse);
    expect(seatOf(a, "f".repeat(43))).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(seatOf(a, "f".repeat(43))).not.toBe(seatOf(a, "g".repeat(43)));
  });
});
