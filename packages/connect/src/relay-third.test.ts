/**
 * GPT-6.2 Astra's third reading of the relay at 1be40713 (review-tests/third-pending.test.ts,
 * third-cli.test.ts, third-trust.test.ts, third-lock.test.ts, third-clock-bounds.test.ts), kept
 * next to the code after the four changes that removed the mechanisms her proofs found
 * (docs/connect.md, «Abbinare» and «Il relay»).
 *
 * As written: F10 (but for the window's folder of Computers), L5, R7. Every other case is adapted,
 * and says how at its place: the pending file is gone (F1–F9 aim at the one save, `saveComputer`,
 * and at the destination named by the Computer's key); the deadline no longer cancels a save that
 * began after the Computer's point of no return (F4); `Bounded` is gone (B10, B11 read the one
 * reader, read.ts); the carrier is the `ws` package's stream (B14, B15: her scenarios against the
 * real carrier on a loopback stand-in, not her file, which stubs a global WebSocket the carrier no
 * longer uses); the room is touched only through `withRoom` (L1–L4); the hub's place forgets and
 * sets its alarm under new names, and its fixtures keep what the hub writes (A1–A3).
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, lstat, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";
import { opened, settle, tagsOf, upgrade, type Peer, type Place } from "../../../services/relay/src/hub";
import { startNodeRelay } from "../../../services/relay/src/node";
import { LIMITS, PAIRING_TTL, type Attachment } from "../../../services/relay/src/protocol";
import { computerFile, readComputer, saveComputer, STAGING, type Computer } from "./computer-file";
import { loadIdentity } from "./identity";
import { standIn } from "./loopback-rig";
import { acceptPairing, HALF_WINDOW, lines, offerPairing } from "./pairing";
import { readPiece } from "./read";
import { rotateRoom } from "./relay-agent";
import { openRelaySocket } from "./relay-socket";
import { readRoom, ROOM_FILE, roomAt, RoomInUse, seatOf, ticket, withRoom } from "./room";
import { hostRoom, makeRoom } from "./room-rig";
import { readTrust } from "./trust";

// The disk, slowed or broken where a case says (the files are the test's own, in its folders).
const disk = vi.hoisted(() => ({
  rename: undefined as undefined | ((from: string, to: string) => Promise<void>),
  lstat: undefined as undefined | ((path: string) => Promise<void>),
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    rename: async (from: string, to: string) => {
      await disk.rename?.(from, to);
      return real.rename(from, to);
    },
    lstat: async (path: string) => {
      await disk.lstat?.(path);
      return real.lstat(path);
    },
  };
});
// F10: the trust's write, paused where the case says.
const task = vi.hoisted(() => ({ before: async () => {} }));
vi.mock("./trust", async (original) => {
  const real = await original<typeof import("./trust")>();
  return { ...real, trustDevice: async (...args: Parameters<typeof real.trustDevice>) => (await task.before(), real.trustDevice(...args)) };
});

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  disk.rename = undefined;
  disk.lstat = undefined;
  task.before = async () => {};
  for (const f of cleanup.splice(0).reverse()) await f();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function dir() {
  const d = await mkdtemp(join(tmpdir(), "third-"));
  cleanup.push(() => rm(d, { recursive: true, force: true }));
  return d;
}
function signal<T = void>() {
  let send!: (x: T) => void;
  const wait = new Promise<T>((r) => (send = r));
  return { send, wait };
}
const eio = () => Object.assign(new Error("rename: input/output error"), { code: "EIO" });

async function fixture() {
  // The folder above computers holds its locks and must be private too.
  const computers = await mkdtemp(join(await dir(), "computers-")), guest = await dir(), a = await dir(), b = await dir();
  const node = await startNodeRelay({ listen: "127.0.0.1:0" });
  cleanup.push(() => node.close());
  await loadIdentity(guest);
  /** One pairing, both sides confirming, the window saving in the folder `computers`. */
  async function run(hostdir: string, name: string) {
    const room = await makeRoom(hostdir, node.url);
    const code = signal<string>();
    const host = offerPairing({ room, identityDir: hostdir, name, ttl: 3500, onCode: code.send, confirm: async () => true });
    const window = acceptPairing({ code: await code.wait, relay: node.url, identityDir: guest, confirm: async () => true, computers });
    return Promise.allSettled([host, window]);
  }
  /** What the window would keep of the Computer in `hostdir`, named `name`. */
  async function sample(hostdir: string, name: string): Promise<Computer> {
    const id = await loadIdentity(hostdir, name);
    const room = await makeRoom(hostdir, node.url);
    const guestKey = (await loadIdentity(guest)).fingerprint;
    return { name, pin: id.fingerprint, identity: guest, relay: { url: room.relay, room: room.room, ticket: ticket(room, seatOf(room, guestKey), Date.now() + 100_000) } };
  }
  const key = async (hostdir: string, name: string) => (await loadIdentity(hostdir, name)).fingerprint;
  return { computers, guest, a, b, node, run, sample, key };
}

it("F1 two confirmed pairings in one folder each save their own Computer, whatever the order (adapted: two Computers, two files)", async () => {
  const f = await fixture();
  const casa = computerFile(f.computers, await f.key(f.a, "Casa"));
  const studio = computerFile(f.computers, await f.key(f.b, "Studio"));
  const atRename = signal(), go = signal();
  disk.rename = async (_from, to) => {
    if (to === casa) (atRename.send(), await go.wait);
  };
  const first = f.run(f.a, "Casa");
  await atRename.wait;
  const second = await f.run(f.b, "Studio");
  go.send();
  const finished = await first;
  expect([...finished, ...second].map((x) => x.status)).toEqual(["fulfilled", "fulfilled", "fulfilled", "fulfilled"]);
  expect((await readComputer(casa)).name).toBe("Casa");
  expect((await readComputer(studio)).name).toBe("Studio");
});

it("F2 a staged file is refused by the normal Computer reader (adapted: the staging is private and not named after a key)", async () => {
  const f = await fixture();
  const computer = await f.sample(f.a, "Casa");
  disk.rename = async () => {
    throw eio();
  };
  await expect(saveComputer(f.computers, computer)).rejects.toThrow(/input\/output/);
  const staged = readdirSync(join(f.computers, STAGING));
  expect(staged).toHaveLength(1);
  expect(await readComputer(join(f.computers, STAGING, staged[0]!)).then(() => true, () => false)).toBe(false);
  // Nothing was published.
  expect(await lstat(computerFile(f.computers, computer.pin)).then(() => true, () => false)).toBe(false);
});

it("F3 a failed final rename is said as the half-state, distinct from an untrusted Computer", async () => {
  const f = await fixture();
  const prima = await f.sample(f.b, "Prima");
  const file = await saveComputer(f.computers, prima);
  disk.rename = async (_from, to) => {
    if (to === file) throw eio();
  };
  const result = await f.run(f.b, "Dopo");
  expect(result.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect(result[0].status === "fulfilled" && result[0].value.kept).toBe(false);
  expect(await readTrust(f.b)).toHaveLength(1);
  expect((await readComputer(file)).name).toBe("Prima");
  const failure = result[1];
  expect(failure.status === "rejected" && String(failure.reason)).toContain(HALF_WINDOW);
  expect(failure.status === "rejected" && String(failure.reason)).toMatch(/input\/output error/);
});

it("F4 the window's deadline during its save cancels nothing: the save ends with its real outcome (adapted: rule 1 of the third reading)", async () => {
  const f = await fixture();
  const file = computerFile(f.computers, await f.key(f.b, "Dopo"));
  const clock = new AbortController(), orig = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((n) => (n === PAIRING_TTL ? clock.signal : orig(n)));
  const entered = signal(), resume = signal();
  disk.rename = async (_from, to) => {
    if (to === file) (entered.send(), await resume.wait);
  };
  const paired = f.run(f.b, "Dopo");
  await entered.wait;
  clock.abort();
  resume.send();
  const r = await paired;
  // The window saved; the Computer, which already trusted, heard no «kept»: it says it does not know.
  expect({ window: r[1].status, saved: (await readComputer(file)).name, computer: r[0].status === "fulfilled" && r[0].value.kept }).toEqual({ window: "fulfilled", saved: "Dopo", computer: undefined });
});

it("F5 a link planted as the staging folder is refused and its target untouched; a destination left 0644 is replaced by a 0600 file", async () => {
  const f = await fixture();
  const elsewhere = await dir();
  await writeFile(join(elsewhere, "keep"), "untouched");
  await symlink(elsewhere, join(f.computers, STAGING));
  const computer = await f.sample(f.a, "Casa");
  await expect(saveComputer(f.computers, computer)).rejects.toThrow(/private folder/);
  expect(readdirSync(elsewhere)).toEqual(["keep"]);
  expect(await readFile(join(elsewhere, "keep"), "utf8")).toBe("untouched");
  await rm(join(f.computers, STAGING));
  const file = computerFile(f.computers, computer.pin);
  await writeFile(file, "{}", { mode: 0o644 });
  await saveComputer(f.computers, computer);
  const st = await lstat(file);
  expect(st.isFile()).toBe(true);
  expect(st.mode & 0o777).toBe(0o600);
  expect((await readComputer(file)).name).toBe("Casa");
});

it("F6 a permission change after the write and before publication leaves the working file in place", async () => {
  const f = await fixture();
  const file = await saveComputer(f.computers, await f.sample(f.b, "Prima"));
  disk.lstat = async (path) => {
    if (dirname(path) === join(f.computers, STAGING)) await chmod(path, 0o644);
  };
  await expect(saveComputer(f.computers, await f.sample(f.b, "Dopo"))).rejects.toThrow(/not as it was written/);
  disk.lstat = undefined;
  expect(await readComputer(file).then((x) => x.name, () => "unreadable")).toBe("Prima");
});

it("F7 the staged write lost before its rename: the key is trusted, the earlier file whole, the half-state said", async () => {
  const f = await fixture();
  const file = await saveComputer(f.computers, await f.sample(f.b, "Prima"));
  disk.rename = async (from, to) => {
    if (to === file) await rm(from);
  };
  const result = await f.run(f.b, "Dopo");
  expect(result.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
  expect((await readComputer(file)).name).toBe("Prima");
  expect(await readTrust(f.b)).toHaveLength(1);
  const failed = result[1];
  expect(failed.status === "rejected" && String(failed.reason)).toContain(HALF_WINDOW);
});

// F8, F9: two real CLI processes, their disk paused or cut at the rename into the folder of Computers.
const hook = `
import fs from "node:fs/promises";
import {dirname} from "node:path";
import {syncBuiltinESMExports} from "node:module";
const rename=fs.rename;
async function point() {
 if(process.env.FIXTURE_PHASE==="crash")process.exit(77);
 const resumed=new Promise(r=>process.once("message",r));process.send("paused");await resumed;
}
fs.rename=async function(from,to){
 if(dirname(to)===process.env.FIXTURE_DIR)await point();
 await rename(from,to);
};
syncBuiltinESMExports();`;
async function cli(caseName: "concurrent" | "crash") {
  const root = await dir(), folder = join(root, "computers");
  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  cleanup.push(() => relay.close());
  const held: Array<{ end: Promise<unknown>; kill: () => void }> = [];
  const hosts: Promise<unknown>[] = [];
  cleanup.push(async () => {
    for (const c of held) c.kill();
    await Promise.allSettled(held.map((c) => c.end));
    await Promise.allSettled(hosts);
  });
  const script = join(root, "connect.mjs"), shim = join(root, "disk.mjs");
  await build({ banner:{js:'import { createRequire as __nodeRequire } from "node:module"; const require = __nodeRequire(import.meta.url);'}, entryPoints: ["packages/connect/src/main.ts"], bundle: true, platform: "node", target: "node24", format: "esm", outfile: script, logLevel: "silent" });
  await writeFile(shim, hook);
  const guest = join(root, "guest");
  await loadIdentity(guest);
  async function start(name: string, phase: string) {
    const hostdir = join(root, name);
    const room = await makeRoom(hostdir, relay.url);
    let issue!: (code: string) => void;
    const code = new Promise<string>((r) => (issue = r));
    const host = offerPairing({ room, identityDir: hostdir, name, ttl: 3500, onCode: issue, confirm: async () => true }).then((p) => p.kept, () => "failed" as const);
    hosts.push(host);
    const p = spawn(process.execPath, ["--import", pathToFileURL(shim).href, script, "pair-accept", "--relay", relay.url, "--code", await code, "--identity", guest, "--computers", folder], {
      stdio: ["pipe", "pipe", "pipe", "ipc"],
      env: { ...process.env, FIXTURE_DIR: folder, FIXTURE_PHASE: phase },
    });
    const exit = once(p, "close");
    const timer = setTimeout(() => p.kill("SIGKILL"), 5000);
    const end = exit.finally(() => clearTimeout(timer));
    let paused!: (v: boolean) => void;
    const stopped = new Promise<boolean>((r) => (paused = r));
    p.once("message", () => paused(true));
    void end.then(() => paused(false));
    const output: string[] = [];
    p.stdout!.on("data", (s) => {
      output.push(String(s));
      if (String(s).includes("words ")) p.stdin!.end("yes\n");
    });
    p.stderr!.resume();
    held.push({ end, kill: () => void (p.exitCode === null && p.signalCode === null && p.kill("SIGKILL")) });
    return { stopped, resume: () => p.send("continue"), host, end, output, hostdir, file: computerFile(folder, (await loadIdentity(hostdir)).fingerprint) };
  }
  if (caseName === "crash") {
    const a = await start("Casa", "crash");
    expect((await a.end)[0]).toBe(77);
    // Trusted, and no word from the window: the half-state, never «failed».
    expect(await a.host).toBeUndefined();
    expect(await readTrust(a.hostdir)).toHaveLength(1);
    expect(await lstat(a.file).then(() => true, () => false)).toBe(false);
    expect(readdirSync(join(folder, STAGING))).toHaveLength(1);
    const again = await start("Casa", "commit");
    expect(await again.stopped).toBe(true);
    again.resume();
    expect((await again.end)[0]).toBe(0);
    expect(await again.host).toBe(true);
    expect((await readComputer(again.file)).name).toBe("Casa");
  } else {
    const a = await start("Casa", "commit");
    expect(await a.stopped).toBe(true);
    const b = await start("Studio", "staged");
    expect(await b.stopped).toBe(true);
    a.resume();
    expect((await a.end)[0]).toBe(0);
    expect(a.output.join("")).toMatch(/paired .* Casa/);
    expect((await readComputer(a.file)).name).toBe("Casa");
    b.resume();
    expect((await b.end)[0]).toBe(0);
    expect(b.output.join("")).toMatch(/paired .* Studio/);
    expect((await readComputer(b.file)).name).toBe("Studio");
    expect((await readComputer(a.file)).name).toBe("Casa");
  }
}
it("F8 two separate CLI processes each announce and save their own Computer (adapted: --computers, two files)", () => cli("concurrent"), 20_000);
it("F9 a crash between trusted and rename leaves only a staged file nobody reads; a normal retry completes (adapted)", () => cli("crash"), 20_000);

// Adapted after the fourth reading (P1): the trust's transaction compares the deadline as an
// instant of the monotonic clock, not a signal, so the deadline here really passes during the
// disk wait (a 1.5 s pairing, its trust write held until 1.7 s) rather than a mocked signal
// being aborted early. The SQLite wait itself is P1's proof (relay-fourth-pair.test.ts).
it("F10 an offer cannot report success and newly trust a key after its own deadline during a disk wait", async () => {
  const root = await mkdtemp(join(tmpdir(), "trust-case-")), node = await startNodeRelay({ listen: "127.0.0.1:0" });
  const hostdir = join(root, "host"), guest = join(root, "window");
  const ttl = 1500;
  let pause!: () => void, release!: () => void, issue!: (s: string) => void;
  const reached = new Promise<void>((r) => (pause = r)), proceed = new Promise<void>((r) => (release = r)), code = new Promise<string>((r) => (issue = r));
  task.before = async () => {
    pause();
    await proceed;
  };
  const results: Promise<unknown>[] = [];
  try {
    const room = await makeRoom(hostdir, node.url);
    const started = performance.now();
    const host = offerPairing({ identityDir: hostdir, room, ttl, onCode: issue, confirm: async () => true }).then(() => true, () => false);
    results.push(host);
    const client = acceptPairing({ identityDir: guest, relay: node.url, code: await code, confirm: async () => true, computers: join(root, "computers") }).then(() => true, () => false);
    results.push(client);
    await reached;
    // The deadline passes while the trust write waits.
    await new Promise((r) => setTimeout(r, Math.max(0, ttl + 200 - (performance.now() - started))));
    expect(await client).toBe(false);
    release();
    expect({ host: await host, trusted: (await readTrust(hostdir)).length }).toEqual({ host: false, trusted: 0 });
  } finally {
    release();
    task.before = async () => {};
    await node.close();
    await Promise.allSettled(results);
    await rm(root, { recursive: true, force: true });
  }
});

const agentOptions = { admits: async () => false, accept: (s: import("node:stream").Duplex) => s.destroy() };

it("L1 stopping a host keeps the room's lock until its sockets have actually closed (adapted: through withRoom)", async () => {
  const root = await dir(), node = await startNodeRelay({ listen: "127.0.0.1:0" });
  cleanup.push(() => node.close());
  const host = await hostRoom(root, node.url, agentOptions);
  cleanup.push(() => host.close());
  await host.ready;
  await expect(hostRoom(root, node.url, agentOptions)).rejects.toBeInstanceOf(RoomInUse);
  const closing = host.close();
  const stillOpen = node.held().length;
  let refused = false;
  try {
    await withRoom(root, async () => {});
  } catch (e) {
    if (!(e instanceof RoomInUse)) throw e;
    refused = true;
  }
  await closing;
  await vi.waitFor(() => expect(node.held()).toHaveLength(0));
  expect(stillOpen).toBe(1);
  expect(refused).toBe(true);
  // Once every socket closed, the lock is free.
  await withRoom(root, async () => {});
});

it("L2 a host that does not get the room's lock does not make or change that room", async () => {
  const root = await dir(), data = await dir(), out = join(await dir(), "connect.mjs");
  await build({ banner:{js:'import { createRequire as __nodeRequire } from "node:module"; const require = __nodeRequire(import.meta.url);'}, entryPoints: ["packages/connect/src/main.ts"], bundle: true, platform: "node", format: "esm", target: "node24", outfile: out, logLevel: "silent" });
  const release = signal();
  const holding = withRoom(root, () => release.wait);
  try {
    const c = spawn(process.execPath, [out, "host", "--data", data, "--identity", root, "--listen", "127.0.0.1:0", "--relay", "ws://127.0.0.1:1"], { stdio: ["ignore", "ignore", "pipe"] });
    let why = "";
    c.stderr.on("data", (b) => (why += b.toString()));
    const timer = setTimeout(() => c.kill("SIGKILL"), 4000);
    try {
      const [code] = await once(c, "close");
      expect(code).not.toBe(0);
      expect(why).toMatch(/holds .*room.lock/);
    } finally {
      clearTimeout(timer);
    }
    expect(await lstat(join(root, ROOM_FILE)).then(() => true, () => false)).toBe(false);
  } finally {
    release.send();
    await holding;
  }
}, 15_000);

it("L3 a crashed holder lets the lock go, and the lock's file may stay (adapted: the holder runs withRoom)", async () => {
  const root = await dir(), out = join(await dir(), "room.mjs");
  await build({ banner:{js:'import { createRequire as __nodeRequire } from "node:module"; const require = __nodeRequire(import.meta.url);'}, entryPoints: ["packages/connect/src/room.ts"], bundle: true, platform: "node", format: "esm", target: "node24", outfile: out, logLevel: "silent" });
  const script = 'const {withRoom}=await import(process.argv[1]);await withRoom(process.argv[2],async()=>{process.stdout.write("held\\n");await new Promise(()=>{});});';
  const c = spawn(process.execPath, ["--input-type=module", "-e", script, out, root], { stdio: ["pipe", "pipe", "ignore"] });
  const exit = once(c, "close");
  const timer = setTimeout(() => c.kill("SIGKILL"), 4000);
  try {
    await once(c.stdout, "data");
    await expect(withRoom(root, async () => {})).rejects.toBeInstanceOf(RoomInUse);
  } finally {
    c.kill("SIGKILL");
    await exit;
    clearTimeout(timer);
  }
  expect((await lstat(join(root, ".locks", "room.lock"))).isFile()).toBe(true);
  await withRoom(root, async () => {});
}, 15_000);

it("L4 a rotation that has already started refuses a competing host (adapted: both through withRoom)", async () => {
  const root = await dir(), node = await startNodeRelay({ listen: "127.0.0.1:0" });
  cleanup.push(() => node.close());
  const previous = await makeRoom(root, node.url);
  const operation = withRoom(root, (token) => rotateRoom(token));
  try {
    await expect(hostRoom(root, node.url, agentOptions)).rejects.toBeInstanceOf(RoomInUse);
  } finally {
    expect((await operation).room.room).not.toBe(previous.room);
  }
});

it("L5 a pairing closing with the very same textual id leaves the room's key and alarm alone", async () => {
  const root = await dir(), node = await startNodeRelay({ listen: "127.0.0.1:0" });
  cleanup.push(() => node.close());
  const host = await hostRoom(root, node.url, agentOptions);
  cleanup.push(() => host.close());
  await host.ready;
  const before = node.kept()["room:" + host.room.room]!;
  expect(before.key).toBe(host.room.publicKey);
  const ws = new WebSocket(node.url + "/v1/pairings/" + host.room.room + "/host");
  const ended = new Promise<void>((resolve) => ws.addEventListener("close", () => resolve(), { once: true }));
  ws.addEventListener("open", () => ws.close());
  await ended;
  await vi.waitFor(() => expect(node.held().length).toBe(1));
  expect(node.kept()["room:" + host.room.room]).toEqual(before);
});

/** A stream holding `text`, ended or not, for the one reader. */
const holding = (text: string | Buffer, end = false) => {
  const stream = new PassThrough();
  stream.write(text);
  if (end) stream.end();
  return stream;
};

it("B10 an exact byte budget is read, one byte more fails for good (adapted: the one reader, read.ts)", async () => {
  // A pairing's line: its newline counts.
  const overhead = Buffer.byteLength('{"x":""}\n');
  const exact = JSON.stringify({ x: "a".repeat(LIMITS.pairingInput.value - overhead) }) + "\n";
  expect(Buffer.byteLength(exact)).toBe(LIMITS.pairingInput.value);
  expect(await lines(holding(exact), (p) => p).next()).toHaveProperty("x");
  const over = JSON.stringify({ x: "a".repeat(LIMITS.pairingInput.value - overhead + 1) }) + "\n";
  const reader = lines(holding(over + exact), (p) => p);
  await expect(reader.next()).rejects.toThrow(/too much/);
  await expect(reader.next()).rejects.toThrow(/too much/);
  // Read to the end (a hello, a proof) and up to a delimiter (a head), each at its own bound.
  for (const limit of ["hello", "proof"] as const) {
    expect((await readPiece(holding(Buffer.alloc(LIMITS[limit].value), true), limit)).length).toBe(LIMITS[limit].value);
    await expect(readPiece(holding(Buffer.alloc(LIMITS[limit].value + 1), true), limit)).rejects.toThrow(/More came/);
  }
  const head = (n: number) => "x".repeat(n - 4) + "\r\n\r\n";
  expect((await readPiece(holding(head(LIMITS.head.value)), "head", { delimiter: "\r\n\r\n" })).length).toBe(LIMITS.head.value - 4);
  await expect(readPiece(holding(head(LIMITS.head.value + 1)), "head", { delimiter: "\r\n\r\n" })).rejects.toThrow(/More came/);
});

// The Node relay's side of B11 (an empty frame costs one byte, and one past the bound closes) is
// proved by behaviour in services/relay/src/node-fourth.test.ts (Astra's N3), not by its text.
it("B11 no element is held without its cost (adapted: nothing is held between reads)", async () => {
  // Nine empty pieces: each read takes one, and the rest stays in the stream, not in the reader.
  const stream = holding("\n".repeat(LIMITS.waiting.value + 1));
  for (let i = LIMITS.waiting.value + 1; i > 0; i--) {
    expect(stream.readableLength).toBe(i);
    expect((await readPiece(stream, "pairingInput", { delimiter: "\n" })).length).toBe(0);
  }
  expect(stream.readableLength).toBe(0);
});

it("B12 the 64 KiB pairing budget is measured in UTF-8 bytes (adapted: a real stream, read on demand)", async () => {
  const stream = new PassThrough();
  const reader = lines(stream, (p) => p);
  const overhead = Buffer.byteLength('{"x":""}\n');
  const str = JSON.stringify({ x: "é".repeat(Math.ceil((LIMITS.pairingInput.value - overhead + 1) / 2)) }) + "\n";
  expect(Buffer.byteLength(str)).toBeGreaterThan(LIMITS.pairingInput.value);
  expect(str.length).toBeLessThan(LIMITS.pairingInput.value);
  stream.write(str);
  expect(await reader.next().then(() => true, () => false)).toBe(false);
});

// The bounds themselves (arrivals waiting, frames in hand: the exact bound, one past, the release
// after an error) are proved by behaviour in services/relay/src/node-fourth.test.ts (N2, N3).
it("B13 the inventory accounts for the Node relay's frames in hand and its arrivals (adapted to the pull)", () => {
  const rules = readFileSync(join(__dirname, "relay-rules.test.ts"), "utf8");
  const inventory = rules.slice(rules.indexOf("const ACCUMULATIONS:"), rules.indexOf("const GROWS"));
  expect(inventory).toMatch(/queue = queue\.then\(work\)[\s\S]*LIMITS\.queue/);
  expect(inventory).toMatch(/turn\.last = turn\.last[\s\S]*LIMITS\.waiting/);
});

it("B14 a resumed reader receives the already queued tail without new network traffic (her scenario, the real carrier on loopback)", async () => {
  const size = 65_536;
  const relay = await standIn((ws) => ws.once("message", () => (ws.send(Buffer.alloc(size)), ws.send(Buffer.alloc(8)))));
  cleanup.push(() => relay.close());
  const stream = await openRelaySocket(relay.url, { waitOpen: false });
  stream.on("error", () => {});
  cleanup.push(() => stream.destroy());
  stream.write(Buffer.from("go"));
  // Both frames reach this computer while nobody reads.
  await new Promise((r) => setTimeout(r, 150));
  let bytes = 0;
  stream.on("data", (chunk: Buffer) => (bytes += chunk.length));
  await new Promise((r) => setTimeout(r, 40));
  expect(bytes).toBe(size + 8);
});

it("B15 the carrier's frame limit applies to a text frame too, and a text frame after «open» ends the carrier", async () => {
  const big = await standIn((ws) => ws.once("message", () => ws.send("t".repeat(LIMITS.frame.value + 1))));
  cleanup.push(() => big.close());
  const stream = await openRelaySocket(big.url, { waitOpen: false });
  const failed = new Promise<Error>((resolve) => stream.on("error", resolve));
  let got = 0;
  stream.on("data", (c: Buffer) => (got += c.length));
  stream.write(Buffer.from("go"));
  expect(String(await failed)).toMatch(/Max payload/i);
  expect(got).toBe(0);
  expect(stream.destroyed).toBe(true);
  // After «open» the relay has nothing to say: text there ends the carrier, and is never read as bytes.
  const talker = await standIn((ws) => {
    ws.send('{"t":"open"}');
    ws.once("message", () => (ws.send(Buffer.from("abc")), ws.send("not bytes"), ws.send(Buffer.from("def"))));
  });
  cleanup.push(() => talker.close());
  const carrier = await openRelaySocket(talker.url, { waitOpen: true });
  const seen: string[] = [];
  carrier.on("data", (c: Buffer) => seen.push(c.toString()));
  const ended = new Promise<Error>((resolve) => carrier.on("error", resolve));
  carrier.write(Buffer.from("go"));
  expect(String(await ended)).toMatch(/after «open»/);
  expect(seen.join("")).not.toMatch(/not bytes|def/);
  expect(carrier.destroyed).toBe(true);
});

/** A place as Astra's fixtures give it, under the hub's present names: it forgets, and sets its alarm or none. */
function place(peers: Peer[], clock: { now: number; alarm: number }, record = new Map<string, string>()): Place {
  return {
    now: () => clock.now,
    peers: (tag) => peers.filter((p) => !tag || tagsOf(p.attachment).includes(tag)),
    get: async (k) => record.get(k),
    put: async (k, v) => void record.set(k, v),
    forget: async () => record.clear(),
    alarm: async (at) => void (clock.alarm = at ?? 0),
  };
}

it("A1 room retention expiry does not lose the later deadline of an already waiting window (adapted: the place's names)", async () => {
  const clock = { now: 1000, alarm: 0 }, peers: Peer[] = [], record = new Map([["key", "fixture"], ["wake", "2000"]]);
  const at = place(peers, clock, record);
  const response = await upgrade(at, { route: "room.connect", place: { kind: "room", id: "r".repeat(43) }, socket: true, path: "/" });
  if (!("attachment" in response)) throw Error("refused fixture");
  const close = vi.fn();
  let a = response.attachment;
  const peer: Peer = { get attachment() { return a; }, setAttachment: (x) => void (a = x), send() {}, close };
  peers.push(peer);
  await opened(at, peer);
  expect(clock.alarm).toBe(2000);
  clock.now = clock.alarm;
  await settle(at);
  expect(record.size).toBe(0);
  expect(close.mock.calls.length > 0 || clock.alarm === response.attachment.until).toBe(true);
});

it("A2 a late close from an old pairing cannot delete its successor's alarm for the same code (adapted: the fixture keeps what the hub writes)", async () => {
  const hub = await import("../../../services/relay/src/hub");
  const clock = { now: 1000, alarm: 0 }, peers: Peer[] = [];
  const at = place(peers, clock);
  const arrive = async (route: "pairing.host" | "pairing.client") => {
    const res = await upgrade(at, { route, path: "/", socket: true, place: { kind: "pairing", id: "r".repeat(43) } });
    if (!("attachment" in res)) throw Error(String(res.status));
    let a: Attachment = res.attachment;
    const p = { get attachment() { return a; }, setAttachment: (x: Attachment) => void (a = x), send() {}, close: vi.fn() };
    peers.push(p);
    await opened(at, p);
    return p;
  };
  const previous = await arrive("pairing.host"), closing = await arrive("pairing.client");
  await hub.closed(at, previous);
  peers.splice(peers.indexOf(previous), 1);
  clock.now++;
  const next = await arrive("pairing.host");
  expect(clock.alarm).toBe(next.attachment.until);
  await hub.closed(at, closing);
  expect({ closed: next.close.mock.calls.length, alarm: clock.alarm }).toEqual({ closed: 0, alarm: next.attachment.until });
});

it("A3 completing a window join at its deadline cannot revive a closing window (adapted: the place's names)", async () => {
  const peers: Peer[] = [], now = 10000, conn = "c".repeat(22), room = "r".repeat(43);
  const f = (a: Peer["attachment"]) => {
    const p: Peer = { get attachment() { return a; }, setAttachment(x) { a = x; }, close: vi.fn(), send: vi.fn() };
    peers.push(p);
    return p;
  };
  f({ id: "h", role: "host", room, authed: true });
  const window = f({ id: "w", role: "window", conn, stage: "dialing", until: now });
  const at = place(peers, { now, alarm: 0 });
  const admission = await upgrade(at, { path: "/", socket: true, route: "room.accept", conn, place: { kind: "room", id: room } });
  expect(window.close).toHaveBeenCalledWith(4008, expect.any(String));
  if ("attachment" in admission) await opened(at, f(admission.attachment));
  expect(window.attachment.stage).not.toBe("joined");
});

it("R7 the adapted S7 documentation check should go red when the global room-limit disclosure is removed", () => {
  const doc = readFileSync(join(__dirname, "./fixtures/relay-capacity.txt"), "utf8").replace(/\s+/g, " ");
  const begin = doc.indexOf("Non limitati dal relay:"), end = doc.length;
  const checked = doc.slice(begin, end), a = checked.indexOf(", quante stanze esistono in tutto"), b = checked.indexOf(", e quanto il runtime", a);
  expect(a).toBeGreaterThan(0);
  expect(b).toBeGreaterThan(a);
  const withoutRoomLimit = checked.slice(0, a) + checked.slice(b);
  expect(/stanz/i.test(withoutRoomLimit)).toBe(false);
});

// The private staging folder is made by the save itself, never by the caller (F5 relies on it).
it("the save makes its staging folder private, and refuses one others may enter", async () => {
  const f = await fixture();
  await saveComputer(f.computers, await f.sample(f.a, "Casa"));
  expect((await lstat(join(f.computers, STAGING))).mode & 0o777).toBe(0o700);
  await chmod(join(f.computers, STAGING), 0o755);
  await expect(saveComputer(f.computers, await f.sample(f.a, "Casa"))).rejects.toThrow(/private folder/);
});

// Beside the third reading: what the lead asked of change 3, and the half-state as the commands say it.

it("a pairing reading the room during rotations finds the old room whole or the new one whole, never a mix and never an empty file", async () => {
  const root = await dir();
  const written = new Map<string, string>();
  const first = await makeRoom(root, "ws://127.0.0.1:1");
  written.set(first.room, first.publicKey);
  let rotating = true;
  const rotations = withRoom(root, async (token) => {
    for (let i = 0; i < 150; i++) {
      const room = await roomAt(token, undefined, { fresh: true });
      written.set(room.room, room.publicKey);
    }
    rotating = false;
  });
  let reads = 0;
  const seen = new Set<string>();
  while (rotating) {
    const room = await readRoom(root);
    expect(room).toBeDefined();
    // Each id read goes with the key written with it: a mix of two rooms would not.
    const key = written.get(room!.room);
    if (key !== undefined) expect(room!.publicKey).toBe(key);
    else seen.add(`${room!.room} ${room!.publicKey}`);
    reads++;
  }
  await rotations;
  // A room read before its rotation returned is checked now, once its key is known.
  for (const pair of seen) {
    const [id, key] = pair.split(" ");
    expect(written.get(id!)).toBe(key);
  }
  expect(reads).toBeGreaterThan(20);
});

it("the half-state as the two commands say it: «trusted» and exit 3 on the Computer, the cause on the window", async () => {
  const root = await dir();
  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  cleanup.push(() => relay.close());
  const script = join(root, "connect.mjs");
  await build({ banner: { js: 'import { createRequire as __nodeRequire } from "node:module"; const require = __nodeRequire(import.meta.url);' }, entryPoints: ["packages/connect/src/main.ts"], bundle: true, platform: "node", target: "node24", format: "esm", outfile: script, logLevel: "silent" });
  const hostdir = join(root, "computer"), guest = join(root, "window");
  await makeRoom(hostdir, relay.url);
  // The window's folder of Computers is a file: nothing can be saved there.
  const computers = join(root, "computers");
  await writeFile(computers, "not a folder");
  const run = (args: string[]) => {
    const p = spawn(process.execPath, [script, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    p.stdout!.on("data", (b) => {
      out += b;
      if (String(b).includes("words ")) p.stdin!.end("sì\n");
    });
    p.stderr!.on("data", (b) => (err += b));
    const timer = setTimeout(() => p.kill("SIGKILL"), 15_000);
    const ended = once(p, "close").then(([code]) => (clearTimeout(timer), { code, out: () => out, err: () => err }));
    return { p, ended, out: () => out };
  };
  const computer = run(["pair-offer", "--identity", hostdir, "--name", "Casa"]);
  await vi.waitFor(() => expect(computer.out()).toMatch(/^code \S+/m), { timeout: 10_000 });
  const code = /^code (\S+)/m.exec(computer.out())![1]!;
  const window = run(["pair-accept", "--identity", guest, "--relay", relay.url, "--code", code, "--computers", computers]);
  const [c, w] = await Promise.all([computer.ended, window.ended]);
  expect(c.code).toBe(3);
  expect(c.out()).toMatch(/^trusted \S+ \S+/m);
  expect(c.err().trim()).toBe("fidato; l'altro computer non ha salvato nulla: ripeti l'abbinamento");
  expect(w.code).toBe(1);
  expect(w.out()).not.toMatch(/^paired/m);
  expect(w.err()).toContain(HALF_WINDOW);
  expect(w.err()).toMatch(/ENOTDIR|not a directory|EEXIST/);
  expect(await readTrust(hostdir)).toHaveLength(1);
}, 30_000);
