import { statSync, symlinkSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { connect as netConnect, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { remoteCredentialOf } from "../../core/src/connect-proof";
import { PeerTable, wireInMemory, type PeerAsking } from "../../core/src/peer-road";
import { peerAskerOf, servePeerCall, servePeerPushes } from "../../core/src/peer-route";
import { computersDir, identityDir } from "./app-files";
import { startBroker } from "./broker";
import { loadIdentity, readIdentity } from "./identity";
import { trustDevice } from "./trust";
import { saveComputer } from "./computer-file";
import { dialTcp } from "./fake-core";
import { dialsLoopbackOnly, startLink, type Link, type LinkOptions } from "./link";
import { PeerLink } from "../../core/src/peer-link";
import { notPairedThereWords, type PeerPush, type PeerReach } from "../../contracts/src/peer";
import { failOnUnhandled, resettingComputer, stage, until } from "./rig";

/**
 * Delivery 4, THE LINK end to end on one Mac: the real link (link.ts) → its own session of the channel
 * → the real host (the road's session, the stamps) → the rig's core running the fenced table
 * (peer-route.ts). The core's side is a socket client here, as peer-link.ts is.
 */
const cleanup: Array<() => unknown> = [];
// Any error nobody handled fails the test it happened in, by name (registered first: it checks after the cleanup).
failOnUnhandled();
// The cleanup closes links, hosts, a broker: under load it may take longer than vitest's 10 s.
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
}, 30_000);

/**
 * A carrier that can go silent without closing (a Mac asleep, a network gone without a word): from
 * `freeze` on, what this side writes is taken and dropped, and nothing of the other side arrives.
 */
function freezable(socket: Socket) {
  let frozen = false;
  const carrier = new Duplex({
    read: () => void socket.resume(),
    write: (chunk, _encoding, done) => (frozen ? done() : void socket.write(chunk, done)),
    final: (done) => (socket.end(), done()),
    destroy: (error, done) => (socket.destroy(), done(error)),
  });
  socket.on("data", (chunk: Buffer) => {
    if (!frozen && !carrier.push(chunk)) socket.pause();
  });
  socket.once("end", () => carrier.push(null));
  // Its error is the carrier's (the session says it as the road does: a reset after the key is proven
  // is `not-paired-there`); a raw socket with no listener would throw it at the whole process.
  socket.on("error", (error) => carrier.destroy(error));
  socket.once("close", () => carrier.destroy());
  return { carrier, freeze: () => void (frozen = true) };
}

async function world(options: { old?: boolean; link?: Partial<LinkOptions>; trusted?: boolean; corePid?: number } = {}) {
  const { rig, scratch } = stage(cleanup);
  const table = new PeerTable({ jobsAccepted: async () => true });
  let ran = 0;
  let release: (() => void) | undefined;
  const held = () => new Promise<void>((resolve) => (release = resolve));
  table.register("peer.catalog", { schema: z.object({}).strict(), handle: async (_b, asker) => ({ you: asker.name }) });
  table.register("peer.who", { schema: z.object({}).strict(), handle: async (_b, asker) => asker });
  table.register("peer.slow", { schema: z.object({}).strict(), handle: async () => (ran++, await held(), "done") });
  const hostLines: string[] = [];
  const built = await rig({
    ...(options.trusted === false ? { trusted: false } : {}),
    host: { log: (line) => void hostLines.push(line) },
    core: {
      ...(options.corePid ? { pid: options.corePid } : {}),
      handle: (req, res) => {
        const path = new URL(req.url!, "http://core").pathname;
        if (path !== "/peer" && path !== "/peer/pushes") return false;
        if (options.old) return void res.writeHead(404).end(), true;
        if (req.headers.authorization !== `Bearer ${remoteCredentialOf(built.core.file.token)}`) return void res.writeHead(403).end(), true;
        const asker = peerAskerOf(req.headers);
        if (!asker) return void res.writeHead(403).end(), true;
        if (path === "/peer") void servePeerCall(req, res, table, asker);
        else servePeerPushes(req, res, table, asker, 100);
        return true;
      },
    },
  });
  const dir = await scratch();
  const data = join(dir, "data-link");
  await mkdir(computersDir(data), { recursive: true });
  await saveComputer(computersDir(data), { name: "Studio", pin: built.host.fingerprint, identity: built.clientDir, remote: { host: "127.0.0.1", port: built.host.address.port } });
  const carriers: Socket[] = [];
  const freezes: Array<() => void> = [];
  const link: Link = await startLink({
    data,
    socket: join(dir, "link.sock"),
    carrier: () => async () => {
      const socket = (await dialTcp(built.host.address.port)) as Socket;
      carriers.push(socket);
      const made = freezable(socket);
      freezes.push(made.freeze);
      return made.carrier;
    },
    dialMs: 3000,
    callMs: 3000,
    idleMs: 300,
    clockMs: 50,
    silenceMs: 2000,
    backoff: () => 100,
    probe: 500,
    ...options.link,
  });
  cleanup.push(() => link.close());
  /** The core's side: the socket, the hello, the lines. */
  const core = async (token = link.token) => {
    const socket = netConnect(join(dir, "link.sock"));
    cleanup.push(() => socket.destroy());
    await new Promise((resolve) => socket.once("connect", resolve));
    const heard: any[] = [];
    createInterface({ input: socket }).on("line", (line) => heard.push(JSON.parse(line)));
    socket.write(`${JSON.stringify({ type: "hello", token })}\n`);
    let n = 0;
    const call = async (verb: string, body: unknown = {}) => {
      const id = `c${++n}`;
      socket.write(`${JSON.stringify({ type: "call", id, pin: built.host.fingerprint, verb, body })}\n`);
      await until(() => heard.some((m) => m.type === "answer" && m.id === id), 8000);
      return heard.find((m) => m.type === "answer" && m.id === id).answer;
    };
    const keep = (pins: string[]) => socket.write(`${JSON.stringify({ type: "keep", pins })}\n`);
    return { socket, heard, call, keep };
  };
  return { ...built, dir, data, table, link, carriers, freezes, hostLines, core, ran: () => ran, release: () => release?.() };
}

it("the control socket: the owner's alone, never bound over anything there, a wrong token closed at once", async () => {
  const w = await world();
  expect(statSync(join(w.dir, "link.sock")).mode & 0o777).toBe(0o600);
  await expect(startLink({ data: w.dir, socket: join(w.dir, "link.sock") })).rejects.toThrow(/there already/);
  symlinkSync(join(w.dir, "elsewhere.sock"), join(w.dir, "link2.sock"));
  await expect(startLink({ data: w.dir, socket: join(w.dir, "link2.sock") })).rejects.toThrow(/there already/);
  const intruder = await w.core("0".repeat(64));
  await until(() => intruder.socket.destroyed, 3000);
  expect(intruder.heard).toEqual([]);
});

it("a call: answered through its own session, who asks stamped by the host; the reach said once", async () => {
  const w = await world();
  const c = await w.core();
  expect(await c.call("peer.catalog")).toEqual({ ok: true, body: { you: "Laptop" } });
  expect(await c.call("peer.catalog")).toEqual({ ok: true, body: { you: "Laptop" } });
  expect(c.heard.filter((m) => m.type === "reach").map((m) => m.reach.state)).toEqual(["reachable"]);
  expect(await c.call("peer.nothing")).toMatchObject({ ok: false, refusal: { code: "unknown-verb" } });
});

it("an older Computer (no such route): `old`", async () => {
  const w = await world({ old: true });
  const c = await w.core();
  expect(await c.call("peer.catalog")).toMatchObject({ ok: false, refusal: { code: "old" } });
});

it("a call written and its session cut before the answer: `unknown`, run once, never sent again; the next call dials anew", async () => {
  const w = await world();
  const c = await w.core();
  const pending = c.call("peer.slow");
  await until(() => w.ran() === 1, 5000);
  for (const carrier of w.carriers) carrier.destroy();
  expect(await pending).toMatchObject({ ok: false, refusal: { code: "unknown" } });
  w.release();
  expect(await c.call("peer.catalog")).toEqual({ ok: true, body: { you: "Laptop" } });
  expect(w.ran()).toBe(1);
});

it("at most 8 calls at once to one Computer: the ninth is `busy` with its bound", async () => {
  const w = await world();
  const c = await w.core();
  const calls = Array.from({ length: 8 }, () => c.call("peer.slow"));
  await until(() => w.ran() >= 1, 5000);
  expect(await c.call("peer.catalog")).toMatchObject({ ok: false, refusal: { code: "busy", bound: 8 } });
  for (let i = 0; i < 8; i++) {
    w.release();
    await new Promise((r) => setTimeout(r, 20));
  }
  await Promise.race([Promise.all(calls), new Promise((r) => setTimeout(r, 3000))]);
});

it("the keep-list: a kept Computer's pushes reach the core; released, its session ends; a session for calls alone ends after its quiet time", async () => {
  const w = await world();
  const c = await w.core();
  c.keep([w.host.fingerprint]);
  await until(() => c.heard.some((m) => m.type === "reach" && m.reach.state === "reachable"), 5000);
  await new Promise((r) => setTimeout(r, 200));
  w.table.push(w.clientIdentity.fingerprint, "peer.job.state", { phase: "working" });
  await until(() => c.heard.some((m) => m.type === "push"), 5000);
  expect(c.heard.find((m) => m.type === "push")).toMatchObject({ pin: w.host.fingerprint, push: { topic: "peer.job.state", body: { phase: "working" } } });
  const kept = w.carriers.at(-1)!;
  c.keep([]);
  await until(() => kept.destroyed, 3000);
  // A call alone: its session goes after the quiet time.
  expect((await c.call("peer.catalog")).ok).toBe(true);
  const alone = w.carriers.at(-1)!;
  await until(() => alone.destroyed, 3000);
});

it("a kept Computer dropped: unreachable once, dialled again by itself, reachable once more", async () => {
  const w = await world();
  const c = await w.core();
  c.keep([w.host.fingerprint]);
  await until(() => c.heard.some((m) => m.type === "reach" && m.reach.state === "reachable"), 5000);
  for (const carrier of w.carriers) carrier.destroy();
  await until(() => c.heard.filter((m) => m.type === "reach").length >= 3, 8000);
  expect(c.heard.filter((m) => m.type === "reach").map((m) => m.reach.state)).toEqual(["reachable", "unreachable", "reachable"]);
});

it("the core's PeerLink over the real link: the same as the in-memory wiring for call, refusal, push and reach; a link gone mid-call is `unknown`", async () => {
  const w = await world();
  let stops = 0;
  const peer = new PeerLink({
    dataDir: w.dir,
    connectBundle: "unused",
    runDir: w.dir,
    paired: async () => true,
    start: async () => ({ socket: join(w.dir, "link.sock"), token: w.link.token, stop: () => void stops++ }),
  });
  cleanup.push(() => peer.close());
  const reaches: PeerReach["state"][] = [];
  const pushes: PeerPush[] = [];
  peer.onReach((_pin, reach) => reaches.push(reach.state));
  peer.onPush((_pin, push) => pushes.push(push));
  expect(await peer.call(w.host.fingerprint, "peer.catalog", {})).toEqual({ ok: true, body: { you: "Laptop" } });
  expect(await peer.call(w.host.fingerprint, "peer.nothing", {})).toMatchObject({ ok: false, refusal: { code: "unknown-verb" } });
  expect(peer.reach(w.host.fingerprint).state).toBe("reachable");
  peer.keep([w.host.fingerprint]);
  await new Promise((r) => setTimeout(r, 300));
  w.table.push(w.clientIdentity.fingerprint, "peer.job.state", { n: 1 });
  await until(() => pushes.length === 1, 5000);
  expect(pushes[0]).toMatchObject({ topic: "peer.job.state", body: { n: 1 } });
  expect(reaches[0]).toBe("reachable");
  // The link goes while a call is out: `unknown`, never sent again from here.
  const pending = peer.call(w.host.fingerprint, "peer.slow", {});
  await until(() => w.ran() === 1, 5000);
  await w.link.close();
  expect(await pending).toMatchObject({ ok: false, refusal: { code: "unknown" } });
  peer.close();
  expect(stops).toBe(1);
});

it("this Mac's pin is one string: the broker's welcome `selfPin`, its identity's fingerprint, and the pin the other Computer's host stamps on the link's call", async () => {
  const w = await world();
  // The app's own identity (data/connect/identity), trusted by the other Computer, named by the pairing.
  const mine = await loadIdentity(identityDir(w.data), "Portatile");
  await trustDevice(w.hostDir, mine.fingerprint, "Portatile");
  await saveComputer(computersDir(w.data), { name: "Studio", pin: w.host.fingerprint, identity: identityDir(w.data), remote: { host: "127.0.0.1", port: w.host.address.port } });
  const broker = await startBroker({ data: w.data, socket: join(w.dir, "broker.sock"), backoff: () => 60_000, dialTimeout: 1000, saveQuiet: 50, saveEvery: 100, carrier: () => async () => Promise.reject(new Error("not in this test")) });
  cleanup.push(() => broker.close());
  const shell = netConnect(join(w.dir, "broker.sock"));
  cleanup.push(() => shell.destroy());
  await new Promise((resolve) => shell.once("connect", resolve));
  const lines: any[] = [];
  createInterface({ input: shell }).on("line", (line) => lines.push(JSON.parse(line)));
  shell.write(`${JSON.stringify({ type: "hello", token: broker.token })}\n`);
  await until(() => lines.some((m) => m.type === "welcome"), 5000);
  const selfPin = lines.find((m) => m.type === "welcome").selfPin;
  const c = await w.core();
  const stamped = await c.call("peer.who");
  expect(stamped).toEqual({ ok: true, body: { pin: mine.fingerprint, name: "Portatile" } });
  expect(selfPin).toBe(mine.fingerprint);
  expect(new Set([selfPin, mine.fingerprint, stamped.body.pin]).size).toBe(1);
});

/** The reach states the core heard for the other Computer, in order. */
const reaches = (c: { heard: any[] }) => c.heard.filter((m) => m.type === "reach").map((m) => m.reach.state);

it("the Mac slept (the clock fired late): every session is probed; a carrier gone silent is replaced; unreachable once, reachable once more", async () => {
  // Only the wake can notice here: the kept stream's silence and the session's own PING are far away.
  const w = await world({ link: { wakeGapMs: 300, silenceMs: 600_000 } });
  const c = await w.core();
  c.keep([w.host.fingerprint]);
  await until(() => reaches(c).includes("reachable"), 5000);
  await new Promise((r) => setTimeout(r, 200));
  for (const freeze of w.freezes) freeze();
  // Nothing noticed while nothing woke.
  await new Promise((r) => setTimeout(r, 300));
  expect(reaches(c)).toEqual(["reachable"]);
  // The loop held for longer than the gap: as a sleep looks to the clock.
  const held = Date.now() + 500;
  while (Date.now() < held);
  await until(() => reaches(c).length >= 3, 5000);
  expect(reaches(c)).toEqual(["reachable", "unreachable", "reachable"]);
});

it("a kept Computer's push stream silent past its time: its session is probed and replaced; no wake needed", async () => {
  const w = await world({ link: { wakeGapMs: 600_000, silenceMs: 400 } });
  const c = await w.core();
  c.keep([w.host.fingerprint]);
  await until(() => reaches(c).includes("reachable"), 5000);
  await new Promise((r) => setTimeout(r, 200));
  for (const freeze of w.freezes) freeze();
  await until(() => reaches(c).length >= 3, 5000);
  expect(reaches(c)).toEqual(["reachable", "unreachable", "reachable"]);
});

it("a Computer this Mac is not paired with: no session, no entry, `unreachable` at once", async () => {
  const w = await world();
  const c = await w.core();
  const socket = c.socket;
  const id = "x1";
  socket.write(`${JSON.stringify({ type: "call", id, pin: "Q".repeat(43), verb: "peer.catalog", body: {} })}\n`);
  await until(() => c.heard.some((m) => m.type === "answer" && m.id === id), 3000);
  expect(c.heard.find((m) => m.type === "answer" && m.id === id).answer).toMatchObject({ ok: false, refusal: { code: "unreachable" } });
  expect(w.carriers).toHaveLength(0);
  expect(reaches(c)).toEqual([]);
});

it("in-memory = real: the same scenario through wireInMemory and through PeerLink → link → host → fenced table gives the same answers, reach and pushes", async () => {
  const w = await world();
  const me = w.clientIdentity.fingerprint;
  const other = w.host.fingerprint;
  const memory = wireInMemory([
    { pin: other, table: w.table, names: { [me]: "Laptop" } },
    { pin: me, table: new PeerTable({ jobsAccepted: async () => false }), names: { [other]: "Studio" } },
  ]);
  const real = new PeerLink({ dataDir: w.dir, connectBundle: "unused", runDir: w.dir, paired: async () => true, start: async () => ({ socket: join(w.dir, "link.sock"), token: w.link.token, stop: () => {} }) });
  cleanup.push(() => real.close());
  const trace = (asking: PeerAsking) => {
    const said: unknown[] = [];
    asking.onReach((pin, reach) => said.push({ reach: pin === other && reach.state }));
    asking.onPush((pin, push) => said.push({ push: pin === other && { topic: push.topic, body: push.body } }));
    const ask = async (verb: string, body: unknown) => {
      const answer = await asking.call(other, verb, body);
      said.push(answer.ok ? { ok: answer.body } : { refused: answer.refusal.code });
    };
    return { said, ask };
  };
  const sides = [trace(memory.asking(me)), trace(real)];
  for (const side of sides) {
    await side.ask("peer.catalog", {});
    await side.ask("peer.nothing", {});
    await side.ask("peer.catalog", { as: "someone else" });
  }
  memory.asking(me).keep([other]);
  real.keep([other]);
  await new Promise((r) => setTimeout(r, 400));
  w.table.push(me, "peer.job.state", { phase: "working" });
  await until(() => sides.every((side) => side.said.some((m) => (m as { push?: unknown }).push)), 5000);
  expect(sides[1]!.said).toEqual(sides[0]!.said);
  expect(sides[0]!.said).toEqual([
    { reach: "reachable" },
    { ok: { you: "Laptop" } },
    { refused: "unknown-verb" },
    { refused: "fields" },
    { push: { topic: "peer.job.state", body: { phase: "working" } } },
  ]);
});

it("in-memory = real for an older Computer: reachable (its host answered), the call `old`", async () => {
  const w = await world({ old: true });
  const me = w.clientIdentity.fingerprint;
  const other = w.host.fingerprint;
  const memory = wireInMemory([
    { pin: other, table: w.table, names: { [me]: "Laptop" } },
    { pin: me, table: new PeerTable({ jobsAccepted: async () => false }), names: { [other]: "Studio" } },
  ]);
  memory.old(other);
  const real = new PeerLink({ dataDir: w.dir, connectBundle: "unused", runDir: w.dir, paired: async () => true, start: async () => ({ socket: join(w.dir, "link.sock"), token: w.link.token, stop: () => {} }) });
  cleanup.push(() => real.close());
  const run = async (asking: PeerAsking) => {
    const said: unknown[] = [];
    asking.onReach((_pin, reach) => said.push(reach.state));
    const answer = await asking.call(other, "peer.catalog", {});
    said.push(answer.ok ? "ok" : answer.refusal.code);
    return said;
  };
  expect(await run(real)).toEqual(await run(memory.asking(me)));
  expect(await run(memory.asking(me))).toEqual(["old"]);
});

it("bounds at the link: a call's envelope past its bound is `too-large` with nothing dialled; a control line past its bound closes the socket", async () => {
  const w = await world();
  const c = await w.core();
  expect(await c.call("peer.catalog", { text: "x".repeat(256 * 1024) })).toMatchObject({ ok: false, refusal: { code: "too-large" } });
  expect(w.carriers).toHaveLength(0);
  c.socket.write("x".repeat(320 * 1024 + 16));
  await until(() => c.socket.destroyed, 3000);
});

/** A check's link over the rig: the check's own identity (data/connect/identity), trusted by the other Computer and named by the pairing. */
async function checkWorld() {
  const violations: string[] = [];
  const read: string[] = [];
  const w = await world({ link: { loopbackOnly: true, violation: (message) => void violations.push(message), readIdentity: async (dir) => (read.push(dir), readIdentity(dir)) } });
  const own = await loadIdentity(identityDir(w.data), "Laptop");
  await trustDevice(w.hostDir, own.fingerprint, "Laptop");
  await saveComputer(computersDir(w.data), { name: "Studio", pin: w.host.fingerprint, identity: identityDir(w.data), remote: { host: "127.0.0.1", port: w.host.address.port } });
  const c = await w.core();
  const ask = async (pin: string, id: string) => {
    c.socket.write(`${JSON.stringify({ type: "call", id, pin, verb: "peer.catalog", body: {} })}\n`);
    await until(() => c.heard.some((m) => m.type === "answer" && m.id === id), 3000);
    return c.heard.find((m) => m.type === "answer" && m.id === id).answer;
  };
  return { ...w, c, violations, read, ask };
}

it("a check's link dials loopback alone: a pairing naming any other road is a violation and nothing is dialled; a loopback one is dialled", async () => {
  const w = await checkWorld();
  // The check's pairing: its address by hand on loopback, its own identity.
  expect(await w.c.call("peer.catalog")).toEqual({ ok: true, body: { you: "Laptop" } });
  expect(w.violations).toEqual([]);
  const dialled = w.carriers.length;
  // Another pairing whose road is not loopback (an address of the house's network).
  const far = `${"C".repeat(42)}A`;
  await saveComputer(computersDir(w.data), { name: "Lontano", pin: far, identity: identityDir(w.data), remote: { host: "10.0.0.7", port: 7000 } });
  expect(await w.ask(far, "far")).toMatchObject({ ok: false, refusal: { code: "unreachable" } });
  expect(w.violations).toHaveLength(1);
  expect(w.violations[0]).toMatch(/dials only loopback/);
  expect(w.violations[0]).not.toMatch(/10\.0\.0\.7/);
  expect(w.carriers.length).toBe(dialled);
});

it("a check's link reads only the check's own identity: a loopback pairing naming another identity folder (a person's real key) is a violation, that folder never read, nothing dialled", async () => {
  const w = await checkWorld();
  // A hand-made pairing on loopback that names a real, valid identity folder, trusted by the other side: the case.
  const other = `${"D".repeat(42)}A`;
  await saveComputer(computersDir(w.data), { name: "Copiato", pin: other, identity: w.clientDir, remote: { host: "127.0.0.1", port: w.host.address.port } });
  expect(await w.ask(other, "other")).toMatchObject({ ok: false, refusal: { code: "unreachable" } });
  expect(w.violations).toHaveLength(1);
  expect(w.violations[0]).toMatch(/reads only the check's own identity/);
  expect(w.violations[0]).not.toContain(w.clientDir);
  expect(w.read).not.toContain(w.clientDir);
  expect(w.carriers).toHaveLength(0);
  // The check's own: read, dialled.
  expect(await w.c.call("peer.catalog")).toEqual({ ok: true, body: { you: "Laptop" } });
  expect(w.read).toEqual([identityDir(w.data)]);
});

it("dialsLoopbackOnly: every road on loopback, at least one; ws/http only, no credentials", () => {
  const base = { name: "x", pin: `${"C".repeat(42)}A`, identity: "/i" };
  expect(dialsLoopbackOnly({ ...base, remote: { host: "127.0.0.1", port: 1 } })).toBe(true);
  expect(dialsLoopbackOnly({ ...base, remote: { host: "::1", port: 1 } })).toBe(true);
  expect(dialsLoopbackOnly({ ...base, relay: { url: "ws://127.0.0.1:9", room: "r", ticket: "t" } })).toBe(true);
  expect(dialsLoopbackOnly({ ...base, remote: { host: "127.0.0.1", port: 1 }, relay: { url: "ws://localhost:9", room: "r", ticket: "t" } })).toBe(true);
  expect(dialsLoopbackOnly(base)).toBe(false);
  expect(dialsLoopbackOnly({ ...base, remote: { host: "192.168.1.5", port: 1 } })).toBe(false);
  expect(dialsLoopbackOnly({ ...base, remote: { host: "127.0.0.1", port: 1 }, relay: { url: "wss://relay.invalid", room: "r", ticket: "t" } })).toBe(false);
  expect(dialsLoopbackOnly({ ...base, relay: { url: "wss://127.0.0.1:9", room: "r", ticket: "t" } })).toBe(false);
  expect(dialsLoopbackOnly({ ...base, relay: { url: "ws://user:pw@127.0.0.1:9", room: "r", ticket: "t" } })).toBe(false);
  expect(dialsLoopbackOnly({ ...base, relay: { url: "ws://127.0.0.1.example:9", room: "r", ticket: "t" } })).toBe(false);
});

// ---- The end-to-end failure of the bench (passo1 --only=affida) and the reader's three races in keep ----

it("THE BENCH'S FAILURE: a call right after keep (the kept session still dialling) waits for it, never `unreachable` at once", async () => {
  const w = await world();
  const c = await w.core();
  c.keep([w.host.fingerprint]);
  expect(await c.call("peer.catalog")).toEqual({ ok: true, body: { you: "Laptop" } });
});

it("(a) keep arriving while an on-demand call is in flight does not end that call", async () => {
  const w = await world();
  const c = await w.core();
  const pending = c.call("peer.slow");
  await until(() => w.ran() === 1, 5000);
  c.keep([w.host.fingerprint]);
  await new Promise((r) => setTimeout(r, 300));
  w.release();
  expect(await pending).toEqual({ ok: true, body: "done" });
});

it("(b) keep arriving while the call's session is still being made: the session stays up by itself (it is redialled when cut)", async () => {
  const w = await world();
  const c = await w.core();
  const first = c.call("peer.catalog");
  c.keep([w.host.fingerprint]);
  expect(await first).toEqual({ ok: true, body: { you: "Laptop" } });
  await new Promise((r) => setTimeout(r, 300));
  for (const carrier of w.carriers) carrier.destroy();
  await until(() => c.heard.filter((m) => m.type === "reach").map((m) => m.reach.state).join() === "reachable,unreachable,reachable", 8000);
});

it("(c) the LAST keep decides: keep([pin]) then keep([]) at once leaves nothing kept, no session, no timer", async () => {
  const w = await world();
  const c = await w.core();
  c.keep([w.host.fingerprint]);
  c.keep([]);
  await new Promise((r) => setTimeout(r, 800));
  expect(w.carriers.filter((carrier) => !carrier.destroyed)).toEqual([]);
});

// ---- Item 3: the reason said each time, on every side ----

it("a one-way pairing (paired here, not trusted there): `not-paired-there`, and the other Computer's host says which rule", async () => {
  const lines: string[] = [];
  const w = await world({ trusted: false, link: { log: (line) => void lines.push(line) } });
  const c = await w.core();
  const answer = await c.call("peer.catalog");
  expect(answer, JSON.stringify(answer) + lines.join("|")).toMatchObject({ ok: false, refusal: { code: "not-paired-there" } });
  expect(w.hostLines.some((line) => /not in the trust list/.test(line)), w.hostLines.join("|")).toBe(true);
  expect(lines.some((line) => /refused this Mac at its hello .*rule untrusted/.test(line)), lines.join("|")).toBe(true);
});

it("its Cadrega not ready (the core named is not running): `unreachable` in its own words; the host names the rule `core`", async () => {
  const lines: string[] = [];
  const w = await world({ corePid: 2 ** 22 + 12345, link: { log: (line) => void lines.push(line) } });
  const c = await w.core();
  const answer = await c.call("peer.catalog");
  expect(answer, JSON.stringify(answer) + lines.join("|")).toMatchObject({ ok: false, refusal: { code: "unreachable", words: "Il Cadrega di quel Computer non è pronto ora." } });
  expect(w.hostLines.some((line) => /of Laptop was refused \(core\)/.test(line)), w.hostLines.join("|")).toBe(true);
  expect(lines.some((line) => /refused this Mac at its hello .*status 503, rule core/.test(line)), lines.join("|")).toBe(true);
});

it("in-memory = real for a ONE-WAY pairing (paired here, not trusted there): the same code, the same one sentence, the reach unreachable", async () => {
  const w = await world({ trusted: false });
  const me = w.clientIdentity.fingerprint;
  const other = w.host.fingerprint;
  // Staged as the wiring documents it: named here (as this Mac's pairing names it), not there.
  const memory = wireInMemory([
    { pin: other, table: w.table, names: {} },
    { pin: me, table: new PeerTable({ jobsAccepted: async () => false }), names: { [other]: "Studio" } },
  ]);
  const real = new PeerLink({ dataDir: w.dir, connectBundle: "unused", runDir: w.dir, paired: async () => true, start: async () => ({ socket: join(w.dir, "link.sock"), token: w.link.token, stop: () => {} }) });
  cleanup.push(() => real.close());
  const fromReal = await real.call(other, "peer.catalog", {});
  const fromMemory = await memory.asking(me).call(other, "peer.catalog", {});
  expect(fromReal).toEqual({ ok: false, refusal: { code: "not-paired-there", words: notPairedThereWords("Studio") } });
  expect(fromMemory).toEqual(fromReal);
  expect(real.reach(other).state).toBe("unreachable");
  expect(memory.asking(me).reach(other).state).toBe("unreachable");
});

it("a Computer that RESETS the connection right after proving its key (an untrusted key's host, as the network makes it): `not-paired-there`, nothing unhandled, through the link's own carrier and through this suite's", async () => {
  const { scratch } = stage(cleanup);
  const dir = await scratch();
  const data = join(dir, "data");
  await mkdir(computersDir(data), { recursive: true });
  await loadIdentity(identityDir(data), "Laptop");
  const there = await resettingComputer(cleanup, dir);
  await saveComputer(computersDir(data), { name: "Studio", pin: there.pin, identity: identityDir(data), remote: { host: "127.0.0.1", port: there.port } });
  // The product's own carrier (carrierFor → dial), then this suite's (freezable over a raw socket).
  const carriers: Array<LinkOptions["carrier"] | undefined> = [
    undefined,
    () => async () => freezable((await dialTcp(there.port)) as Socket).carrier,
  ];
  for (const [n, carrier] of carriers.entries()) {
    const socket = join(dir, `reset-${n}.sock`);
    const link = await startLink({ data, socket, dialMs: 3000, callMs: 3000, backoff: () => 60_000, ...(carrier ? { carrier } : {}) });
    cleanup.push(() => link.close());
    const core = netConnect(socket);
    cleanup.push(() => core.destroy());
    await new Promise((resolve) => core.once("connect", resolve));
    const heard: any[] = [];
    createInterface({ input: core }).on("line", (line) => heard.push(JSON.parse(line)));
    core.write(`${JSON.stringify({ type: "hello", token: link.token })}\n`);
    core.write(`${JSON.stringify({ type: "call", id: "c", pin: there.pin, verb: "peer.catalog", body: {} })}\n`);
    await until(() => heard.some((m) => m.type === "answer"), 8000);
    expect(heard.find((m) => m.type === "answer").answer, `carrier ${n}`).toEqual({ ok: false, refusal: { code: "not-paired-there", words: notPairedThereWords("Studio") } });
  }
});
