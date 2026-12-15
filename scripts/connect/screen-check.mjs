// The screen of a Computer through the relay, on one Mac (docs/connect.md, «Lo schermo di un
// Computer», «La prova dello schermo»). The relay is the Worker with its Durable Objects under
// Cloudflare's own local runtime (workerd, through wrangler dev, on loopback; nothing deployed),
// behind a counting pipe that keeps no byte (it reads only the WebSocket frames' headers). The
// Computer is a process of the check (scripts/connect/screen-rig.ts): a fake core for its chats,
// the real Connect host and relay agent, and the host's screen connector pointed, through its
// internal argument, at a fake screen service of this check on a loopback port it owns. Each
// viewing is a process of its own running the real viewing (viewer.ts) with this check's client
// standing for Screen Sharing (the viewing's internal argument). Never Screen Sharing, never port
// 5900, never the screen; nothing listens beyond loopback.
//
// Checked and measured:
// - throughput and added delay of a viewing, and the relay's messages (an hour's cost, the formula);
// - the same viewing carries a second connection after the check’s client closes the first;
// - closed is closed: many viewings opened and closed in a row, in every way (Chiudi, the viewer
//   disconnecting, the consent off, the page's stop, «Rimuovi», the service ending): each time the
//   local port refuses, the viewing's process is gone, the service saw its socket end, the host holds
//   no viewing; before and after, the host's handles, descriptors and memory, and the relay's sockets;
// - bounded: a gigabyte in each direction, measuring per-hop queues while the reader is slow and
//   reporting collected Node memory and workerd RSS separately;
// - the network dropped mid-stream, the viewing's process killed, the Computer's app closed;
// - a window's chats on the same Computer answer throughout, its session never dropped.
//
//   node scripts/connect/screen-check.mjs [numbers | cycles [n] | cli | bounded | ends | idle [seconds]]   (one phase alone; idle: the memory control; cli needs pnpm build)
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { loadavg } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { build } from "esbuild";
import { startLocalWorker } from "../../services/relay/test/local.mjs";

const root = resolve(new URL("../..", import.meta.url).pathname);
const temp = mkdtempSync("/tmp/cadrega-screen-check-");
const results = [];
const numbers = {};
let cycleTrace;
const observe = (from, what, detail) => {
  if (cycleTrace) cycleTrace.push({ at: performance.timeOrigin + performance.now(), from, what, detail });
};
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (condition, timeout = 10_000, step = 25) => {
  const deadline = Date.now() + timeout;
  while (!(await condition())) {
    if (Date.now() > deadline) return false;
    await wait(step);
  }
  return true;
};
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};
const MiB = 1 << 20;
const children = new Set();
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const queueOf = (socket) => socket.readableLength + socket.writableLength;

function workerPids(parent) {
  const processes = execFileSync("/bin/ps", ["-ax", "-o", "pid=,ppid=,comm="], { encoding: "utf8" }).trim().split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean);
  const descendants = [parent];
  const workers = [];
  for (const pid of descendants) {
    for (const [, child, ppid, command] of processes) {
      if (Number(ppid) !== pid) continue;
      descendants.push(Number(child));
      if (basename(command) === "workerd") workers.push(child);
    }
  }
  if (!workers.length) throw new Error("Could not identify workerd under the local relay");
  return workers;
}

function rssOf(pids) {
  const rows = execFileSync("/bin/ps", ["-o", "rss=", "-p", pids.join(",")], { encoding: "utf8" }).trim().split(/\s+/);
  if (rows.length !== pids.length) throw new Error("A local relay process went away while sampling RSS");
  return rows.reduce((total, kib) => total + Number(kib) * 1024, 0);
}
const fdsOf = (pid) => {
  try {
    return execFileSync("/usr/sbin/lsof", ["-n", "-P", "-p", String(pid)], { encoding: "utf8" }).trim().split("\n").length - 1;
  } catch {
    return -1;
  }
};

// ── The rig, bundled here, outside the repository ──
const rig = join(temp, "rig.mjs");
await build({
  entryPoints: [join(root, "scripts/connect/screen-rig.ts")],
  outfile: rig,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["bufferutil", "utf-8-validate"],
  banner: { js: 'import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);' },
  logLevel: "error",
});
const node = process.execPath;
function child(args, name) {
  const proc = spawn(node, ["--expose-gc", rig, ...args], { stdio: ["pipe", "pipe", openSync(join(temp, `${name}.log`), "a")], cwd: temp });
  children.add(proc);
  proc.once("exit", () => children.delete(proc));
  const lines = createInterface({ input: proc.stdout });
  const heard = [];
  const waiters = new Set();
  lines.on("line", (line) => {
    let value;
    try {
      value = line.startsWith("screen-event ") ? { event: JSON.parse(line.slice(13)) } : JSON.parse(line);
    } catch {
      return;
    }
    if (name === "mini" || name === "viewer") observe(name, "rig output read", value);
    heard.push(value);
    for (const w of waiters) if (w.test(value)) (waiters.delete(w), w.done(value));
  });
  const next = (test, timeout = 20_000) =>
    new Promise((done, fail) => {
      const found = heard.find(test);
      if (found) return done(found);
      const w = { test, done };
      waiters.add(w);
      setTimeout(() => waiters.delete(w) && fail(new Error(`${name}: nothing heard in ${timeout} ms`)), timeout);
    });
  let ids = 0;
  const ask = (command) => {
    const id = ++ids;
    if (name === "mini") observe(name, "rig command sent", { id, command: command.t });
    proc.stdin.write(JSON.stringify({ ...command, id }) + "\n");
    return next((v) => v.id === id);
  };
  return { proc, heard, next, ask, exited: once(proc, "exit") };
}
const identity = async (dir, name) => (await child(["identity", dir, name], `identity-${name}`).next((v) => v.fingerprint)).fingerprint;

// ── The relay, and the counting pipe in front of it (it keeps no byte) ──
const worker = await startLocalWorker({ persistTo: join(temp, "relay-state"), home: join(temp, "relay-home"), log: join(temp, "relay.log") });
function countingPipe(upstreamPort) {
  const open = new Map();
  const totals = { frames: { up: 0, down: 0 }, bytes: { up: 0, down: 0 }, connections: 0 };
  /** One direction: the HTTP head, then WebSocket frames, only their headers read. */
  const counter = (dir) => {
    let head = true;
    let pending = Buffer.alloc(0);
    let skip = 0;
    return (chunk) => {
      totals.bytes[dir] += chunk.length;
      let data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      pending = Buffer.alloc(0);
      if (head) {
        const end = data.indexOf("\r\n\r\n");
        if (end < 0) return void (pending = data.length > 16384 ? Buffer.alloc(0) : data);
        head = false;
        data = data.subarray(end + 4);
      }
      while (data.length) {
        if (skip) {
          const n = Math.min(skip, data.length);
          skip -= n;
          data = data.subarray(n);
          continue;
        }
        if (data.length < 2) return void (pending = Buffer.from(data));
        let length = data[1] & 0x7f;
        let at = 2;
        if (length === 126) {
          if (data.length < 4) return void (pending = Buffer.from(data));
          length = data.readUInt16BE(2);
          at = 4;
        } else if (length === 127) {
          if (data.length < 10) return void (pending = Buffer.from(data));
          length = Number(data.readBigUInt64BE(2));
          at = 10;
        }
        if (data[1] & 0x80) at += 4;
        if (data.length < at) return void (pending = Buffer.from(data));
        if ((data[0] & 0x0f) === 2 || (data[0] & 0x0f) === 0) totals.frames[dir]++;
        skip = length;
        data = data.subarray(at);
      }
    };
  };
  const server = createServer((near) => {
    const far = connect(upstreamPort, "127.0.0.1");
    totals.connections++;
    open.set(near, far);
    const up = counter("up"),
      down = counter("down");
    // Plain pipes, with back-pressure; the counters only look.
    near.on("data", up);
    far.on("data", down);
    near.pipe(far);
    far.pipe(near);
    const end = () => (near.destroy(), far.destroy(), open.delete(near));
    near.on("close", end).on("error", end);
    far.on("close", end).on("error", end);
  });
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () =>
      done({
        url: `ws://127.0.0.1:${server.address().port}`,
        totals,
        open,
        queued: () => [...open].reduce((bytes, [near, far]) => bytes + queueOf(near) + queueOf(far), 0),
        cutAll: () => open.forEach((_far, near) => near.destroy()),
        close: () => new Promise((d) => (open.forEach((_far, near) => near.destroy()), server.close(d))),
      }),
    ),
  );
}
const pipe = await countingPipe(worker.port);

// ── The fake screen service (the check's own, on a loopback port it owns) ──
const service = { sockets: new Set(), ended: 0, mode: "echo", received: 0 };
const fakeServiceState = (socket, peerPort = socket.remotePort) => ({
  peerPort, readyState: socket.readyState, destroyed: socket.destroyed, closed: socket.closed,
});
const serviceServer = createServer((socket) => {
  const peerPort = socket.remotePort;
  service.sockets.add(socket);
  socket.setNoDelay(true);
  socket.on("error", () => {});
  observe("fake service", "accepted socket", fakeServiceState(socket, peerPort));
  socket.once("end", () => observe("fake service", "readable ended", fakeServiceState(socket, peerPort)));
  socket.once("close", () => {
    service.sockets.delete(socket);
    service.ended++;
    observe("fake service", "close observed", fakeServiceState(socket, peerPort));
  });
  socket.write("RFB 003.889\n");
  socket.on("data", (data) => {
    service.received += data.length;
    if (service.mode === "echo") socket.write(data);
  });
});
await new Promise((done) => serviceServer.listen(0, "127.0.0.1", done));
const servicePort = serviceServer.address().port;

// ── The two Macs ──
const viewerMac = join(temp, "macbook"),
  windowMac = join(temp, "window");
const viewerKey = await identity(join(viewerMac, "identity"), "MacBook Pro");
const windowKey = await identity(join(windowMac, "identity"), "Finestra");
const mini = child(["computer", join(temp, "mini"), pipe.url, String(servicePort)], "mini");
mini.proc.stdin.write(JSON.stringify({ viewer: viewerKey, window: windowKey }) + "\n");
const ready = await mini.next((v) => v.ready, 60_000);
function computerFile(mac, ticketOf) {
  const dir = join(mac, "computers");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${ready.pin}.json`);
  writeFileSync(file, JSON.stringify({ name: "Mac mini", pin: ready.pin, identity: join(mac, "identity"), relay: { url: pipe.url, room: ready.room, ticket: ticketOf } }), { mode: 0o600 });
  return file;
}
const viewerFile = computerFile(viewerMac, ready.tickets.viewer);
const windowFile = computerFile(windowMac, ready.tickets.window);
const win = child(["window", windowFile, temp], "window");
await win.next((v) => v.ready, 60_000);

/** A viewing once the Computer is back at the relay (after a cut its agent registers again: «unreachable» until then). */
async function viewAgain() {
  for (let i = 0; ; i++) {
    const v = await view();
    if (v.refused !== "unreachable" || i >= 20) return v;
    await wait(1000);
  }
}

/** Connect as the local app, and read only the service greeting before pausing for the check. */
async function attach(v, port) {
  const since = v.heard.length;
  const client = connect(port, "127.0.0.1");
  client.setNoDelay(true);
  client.on("error", () => {});
  const greeting = new Promise((done) => {
    const timer = setTimeout(() => client.destroy(), 20_000);
    let got = Buffer.alloc(0);
    const take = (d) => {
      got = Buffer.concat([got, d]);
      if (got.length < 12) return;
      clearTimeout(timer);
      client.off("close", closed).off("data", take).pause();
      done(got);
    };
    const closed = () => {
      clearTimeout(timer);
      done(undefined);
    };
    client.on("data", take).once("close", closed);
  });
  const [notice, firstBytes] = await Promise.all([
    v.next((x) => (x.event?.kind === "active" || x.event?.kind === "closed") && v.heard.indexOf(x) >= since),
    greeting,
  ]);
  if (notice.event.kind === "closed") return { refused: notice.event.why };
  if (!firstBytes) throw new Error("The service did not greet the local app");
  return { client, greeting: firstBytes };
}

/** One viewing: its process, its port, and the check's first verified connection. */
async function view({ acceptWithin = 30_000, reconnectWithin = 5_000 } = {}) {
  const v = child(["viewer", viewerFile, String(acceptWithin), String(reconnectWithin)], "viewer");
  const first = await v.next((x) => x.event && (x.event.kind === "ready" || x.event.kind === "closed"), 30_000);
  if (first.event.kind !== "ready") return { ...v, refused: first.event.why };
  const port = first.event.port;
  return { ...v, port, ...await attach(v, port) };
}
const portRefuses = (port) =>
  new Promise((done) => {
    const s = connect(port, "127.0.0.1");
    s.once("connect", () => (s.destroy(), done(false)));
    s.once("error", (e) => done(e.code === "ECONNREFUSED"));
  });
const closedEverywhere = async (v) => {
  const exited = await until(() => v.proc.exitCode !== null || v.proc.signalCode !== null, 10_000);
  const free = await until(() => service.sockets.size === 0, 10_000);
  const none = await until(async () => (await mini.ask({ t: "stats" })).screen === null, 10_000, 100);
  const refuses = await portRefuses(v.port);
  return exited && free && none && refuses;
};

numbers.loadAtStart = +loadavg()[0].toFixed(2);
const only = process.argv[2];
const phase = (name) => !only || only === name;
try {
  // ── 1. A viewing, its numbers ──
  if (phase("numbers")) {
    service.mode = "echo";
    const v = await view();
    check("the Computer let the viewing in and the greeting came first", v.greeting.toString("latin1") === "RFB 003.889\n");
    v.client.resume();
    // Added delay: 64-byte round trips through every hop, against the same straight to the service.
    const roundTrips = async (socket, n) => {
      const times = [];
      const ping = Buffer.alloc(64, 7);
      for (let i = 0; i < n; i++) {
        const start = process.hrtime.bigint();
        socket.write(ping);
        let got = 0;
        await new Promise((done) => {
          const take = (d) => {
            got += d.length;
            if (got >= 64) (socket.off("data", take), done());
          };
          socket.on("data", take);
        });
        times.push(Number(process.hrtime.bigint() - start) / 1e6);
      }
      return times;
    };
    v.client.removeAllListeners("data");
    const through = await roundTrips(v.client, 200);
    const direct = connect(servicePort, "127.0.0.1");
    direct.setNoDelay(true);
    direct.on("error", () => {});
    await once(direct, "connect");
    await new Promise((done) => direct.once("data", done));
    const straight = await roundTrips(direct, 200);
    direct.destroy();
    await until(() => service.sockets.size === 1);
    numbers.rttThroughMs = +median(through).toFixed(2);
    numbers.rttDirectMs = +median(straight).toFixed(3);
    numbers.addedDelayMs = +(median(through) - median(straight)).toFixed(2);
    check("a round trip through the viewing, the relay and the host", through.length === 200, `median ${numbers.rttThroughMs} ms, straight ${numbers.rttDirectMs} ms: added ${numbers.addedDelayMs} ms`);

    // Throughput, each way, 256 MiB, counting the relay's messages.
    const bulk = async (direction) => {
      const size = 256 * MiB;
      const framesBefore = { ...pipe.totals.frames };
      const start = Date.now();
      if (direction === "down") {
        service.mode = "none";
        const target = [...service.sockets][0];
        let got = 0;
        const done = new Promise((resolveDone) => {
          v.client.on("data", (d) => {
            got += d.length;
            if (got >= size) resolveDone();
          });
        });
        const chunk = Buffer.alloc(64 * 1024, 1);
        for (let sent = 0; sent < size; sent += chunk.length) if (!target.write(chunk)) await once(target, "drain");
        await done;
        v.client.removeAllListeners("data");
      } else {
        service.mode = "none";
        const base = service.received;
        const chunk = Buffer.alloc(64 * 1024, 2);
        for (let sent = 0; sent < size; sent += chunk.length) if (!v.client.write(chunk)) await once(v.client, "drain");
        await until(() => service.received - base >= size, 120_000, 20);
      }
      const ms = Date.now() - start;
      const frames = { up: pipe.totals.frames.up - framesBefore.up, down: pipe.totals.frames.down - framesBefore.down };
      return { mbPerS: +((size / MiB) / (ms / 1000)).toFixed(1), ms, frames };
    };
    numbers.down = await bulk("down");
    check("the screen's direction (service → viewer), 256 MiB", numbers.down.mbPerS > 0, `${numbers.down.mbPerS} MB/s, relay messages in ${numbers.down.frames.up}, out ${numbers.down.frames.down}`);
    numbers.up = await bulk("up");
    check("the input's direction (viewer → service), 256 MiB", numbers.up.mbPerS > 0, `${numbers.up.mbPerS} MB/s, relay messages in ${numbers.up.frames.up}, out ${numbers.up.frames.down}`);

    // A minute like a desktop: 30 updates a second of 32 KiB, and 60 input events of 10 bytes.
    service.mode = "none";
    const framesBefore = { ...pipe.totals.frames };
    const target = [...service.sockets][0];
    v.client.on("data", () => {});
    const minute = 20_000;
    const startLike = Date.now();
    while (Date.now() - startLike < minute) {
      target.write(Buffer.alloc(32 * 1024, 3));
      v.client.write(Buffer.alloc(10, 4));
      v.client.write(Buffer.alloc(10, 4));
      await wait(33);
    }
    await wait(500);
    const per = (n) => +(n / (minute / 1000)).toFixed(1);
    numbers.desktopLike = { seconds: minute / 1000, inPerSecond: per(pipe.totals.frames.up - framesBefore.up), outPerSecond: per(pipe.totals.frames.down - framesBefore.down) };
    check("a desktop-like stream: what reaches the relay", true, `${numbers.desktopLike.inPerSecond} messages/s in, ${numbers.desktopLike.outPerSecond} out (≈1 MiB/s of screen, 60 input events/s)`);
    v.client.removeAllListeners("data");
    v.proc.stdin.end();
    check("«Chiudi» (the life line): port, process, service socket, host: all closed", await closedEverywhere(v));
  }

  // ── 2. Closed is closed, many times in a row ──
  if (phase("cycles")) {
    service.mode = "echo";
    const ways = ["chiudi", "viewer-disconnects", "consent-off", "stop", "remove", "service-ends", "chiudi-while-sending", "reconnect-then-close", "stop-in-gap"];
    const expected = {
      chiudi: ["closed"],
      "viewer-disconnects": ["not-reconnected"],
      "consent-off": ["stopped"],
      stop: ["stopped"],
      remove: ["stopped", "lost"],
      "service-ends": ["not-reconnected"],
      "chiudi-while-sending": ["closed"],
      "reconnect-then-close": ["closed"],
      "stop-in-gap": ["stopped"],
    };
    const reconnects = { passed: 0, maxGapMs: 0 };
    async function exchange(socket, data) {
      const echoed = new Promise((done, fail) => {
        let got = Buffer.alloc(0);
        const timer = setTimeout(() => { socket.off("data", take); fail(new Error("The screen did not echo")); }, 5000);
        const take = (chunk) => {
          got = Buffer.concat([got, chunk]);
          if (got.length < data.length) return;
          socket.off("data", take);
          clearTimeout(timer);
          done(got.equals(data));
        };
        socket.on("data", take);
      });
      socket.write(data);
      socket.resume();
      return echoed;
    }
    async function confirmStop(i, way, failures) {
      const answer = await mini.ask({ t: "stop", peer: viewerKey });
      observe("check", "stop answer received", { answer, fakeService: [...service.sockets].map((socket) => fakeServiceState(socket)) });
      const resources = answer.resources;
      if (!answer.stopped || !resources || resources.door !== null || resources.streams.length || resources.sockets.length) {
        failures.push(`${i} ${way}: confirmed with host screen resources still open`);
      }
      // The rig's answer and the fake service's TCP close reach this process independently.
      if (!(await until(() => service.sockets.size === 0, 1000, 10))) {
        failures.push(`${i} ${way}: fake service still awaiting close after 1 s`);
      }
      return answer;
    }
    /** One viewing opened and closed one way; what did not close, or the wrong word, goes in `failures`. */
    const cycle = async (i, way, failures) => {
      cycleTrace = [];
      const before = failures.length;
      try {
        await mini.ask({ t: "trace" });
        await doCycle(i, way, failures);
      } catch (error) {
        failures.push(`${i} ${way}: ${error.message}`);
        throw error;
      } finally {
        if (failures.length > before) {
          const entry = { cycle: i, way, failures: failures.slice(before), timeline: cycleTrace };
          console.log("cycle trace " + JSON.stringify(entry));
        }
        cycleTrace = undefined;
      }
    };
    const doCycle = async (i, way, failures) => {
      const v = await view({ reconnectWithin: 1000 });
      if (v.refused) return void failures.push(`${i} ${way}: refused (${v.refused})`);
      if (way === "reconnect-then-close") {
        const firstEcho = await exchange(v.client, Buffer.from("before authentication"));
        const firstClosed = once(v.client, "close");
        v.client.end();
        await firstClosed;
        const closedAt = performance.now();
        const second = attach(v, v.port);
        const gapMs = performance.now() - closedAt;
        const next = await second;
        const secondEcho = next.client && await exchange(next.client, Buffer.from("after authentication"));
        const hostOpen = (await mini.ask({ t: "stats" })).screen?.state === "open";
        const reconnected = firstEcho && secondEcho && next.greeting?.toString() === "RFB 003.889\n" &&
          hostOpen && v.heard.filter((x) => x.event?.kind === "ready").length === 1 && gapMs < 100;
        if (reconnected) {
          reconnects.passed++;
          reconnects.maxGapMs = Math.max(reconnects.maxGapMs, gapMs);
        } else failures.push(`${i} ${way}: second connection did not carry data in the same viewing`);
        v.proc.stdin.end();
      } else if (way === "stop-in-gap") {
        v.client.destroy();
        await v.next((x) => x.event?.kind === "waiting");
        const drained = await until(() => service.sockets.size === 0);
        if (!drained || (await mini.ask({ t: "stats" })).screen?.state !== "waiting") failures.push(`${i} ${way}: no waiting viewing without sockets`);
        await confirmStop(i, way, failures);
      } else {
        v.client.resume();
        v.client.write(Buffer.alloc(32 * 1024, i));
      }
      if (way === "chiudi") v.proc.stdin.end();
      else if (way === "viewer-disconnects") v.client.destroy();
      else if (way === "consent-off") await mini.ask({ t: "deny", peer: viewerKey });
      else if (way === "stop") {
        await mini.ask({ t: "deny", peer: viewerKey });
        const answer = await confirmStop(i, way, failures);
        numbers.stopMs = Math.max(numbers.stopMs ?? 0, answer.ms);
      } else if (way === "remove") await mini.ask({ t: "remove", peer: viewerKey });
      else if (way === "service-ends") [...service.sockets].forEach((s) => s.end());
      else if (way === "chiudi-while-sending") {
        v.client.write(Buffer.alloc(4 * MiB, 9));
        v.proc.stdin.end();
      }
      if (!(await closedEverywhere(v))) failures.push(`${i} ${way}: not everything closed`);
      const said = v.heard.find((x) => x.event?.kind === "closed")?.event.why;
      if (!expected[way].includes(said)) failures.push(`${i} ${way}: said ${said}`);
      if (way === "consent-off" || way === "stop") await mini.ask({ t: "allow", peer: viewerKey });
      if (way === "remove") await mini.ask({ t: "trust", peer: viewerKey });
    };
    // One of each way first, uncounted: what the host makes once (code, caches) is made before the measure.
    const warmFailures = [];
    for (let i = 0; i < ways.length; i++) await cycle(i, ways[i], warmFailures);
    await wait(1500);
    const before = { host: (await mini.ask({ t: "stats" })).stats, fds: fdsOf(mini.proc.pid), relay: pipe.open.size };
    const chatsBefore = await win.ask({ t: "stats" });
    const failures = [...warmFailures];
    const n = Number(process.argv[3] ?? 84);
    for (let i = 0; i < n; i++) await cycle(i, ways[i % ways.length], failures);
    await wait(1500);
    const after = { host: (await mini.ask({ t: "stats" })).stats, fds: fdsOf(mini.proc.pid), relay: pipe.open.size };
    numbers.cycles = { n, warmups: ways.length, reconnects, before, after };
    check(`${n + ways.length} viewings opened and closed in ${ways.length} ways: each time port refused, process gone, service socket ended, host empty, the right word`, failures.length === 0, failures.slice(0, 5).join("; "));
    const reconnectAttempts = 1 + Array.from({ length: n }, (_, i) => ways[i % ways.length]).filter((way) => way === "reconnect-then-close").length;
    check("Apple-style reconnections carry bytes both ways in the same viewing", reconnects.passed === reconnectAttempts, `${reconnects.passed}/${reconnectAttempts} reconnections, maximum ${reconnects.maxGapMs.toFixed(2)} ms between closing the first and starting the second`);
    const count = (r) => Object.values(r).reduce((a, b) => a + b, 0);
    const kinds = (r) => Object.entries(r).map(([k, n]) => `${k} ${n}`).join(", ");
    check(
      "the host holds no more handles, timers or descriptors than before",
      after.host.handles <= before.host.handles && count(after.host.resources) <= count(before.host.resources) && after.fds <= before.fds,
      `handles ${before.host.handles} → ${after.host.handles}; resources (${kinds(before.host.resources)}) → (${kinds(after.host.resources)}); descriptors ${before.fds} → ${after.fds}`,
    );
    const grew = after.host.heapUsed - before.host.heapUsed;
    numbers.heapGrowth = grew;
    check(
      // The same host with no viewing at all drifts by as much over as long (the control, `idle`: +991 KiB in 200 s on 19 Nov).
      `the host's memory is back where it was (heap after a collection, within 2 MiB over ${n} viewings)`,
      grew < 2 * MiB,
      `heap ${(before.host.heapUsed / MiB).toFixed(2)} → ${(after.host.heapUsed / MiB).toFixed(2)} MiB (${(grew / 1024).toFixed(0)} KiB, ${(grew / n / 1024).toFixed(1)} KiB a viewing), rss ${(before.host.rss / MiB).toFixed(0)} → ${(after.host.rss / MiB).toFixed(0)} MiB`,
    );
    check("the relay's sockets are back where they were (the room's and the window's)", after.relay === before.relay, `${before.relay} → ${after.relay}`);
    const chatsAfter = await win.ask({ t: "stats" });
    numbers.chatsDuringCycles = { answered: chatsAfter.ok - chatsBefore.ok, failed: chatsAfter.failed - chatsBefore.failed, sessionsLost: chatsAfter.downs - chatsBefore.downs };
    check(
      "a window's chats on the same Computer answered all along, its session never lost, while the screens opened and closed",
      numbers.chatsDuringCycles.answered > 100 && numbers.chatsDuringCycles.failed === 0 && numbers.chatsDuringCycles.sessionsLost === 0,
      `${numbers.chatsDuringCycles.answered} answers, ${numbers.chatsDuringCycles.failed} failed, ${numbers.chatsDuringCycles.sessionsLost} sessions lost`,
    );
  }

  // ── A control for the memory measure: the same host for as long, its window's chats asking, no viewing at all ──
  if (only === "idle") {
    const seconds = Number(process.argv[3] ?? 180);
    await wait(1500);
    const before = (await mini.ask({ t: "stats" })).stats;
    await wait(seconds * 1000);
    const after = (await mini.ask({ t: "stats" })).stats;
    numbers.idle = { seconds, heapBefore: before.heapUsed, heapAfter: after.heapUsed };
    check(`control: ${seconds} s with no viewing, the window's chats asking every 200 ms`, true, `heap ${(before.heapUsed / MiB).toFixed(2)} → ${(after.heapUsed / MiB).toFixed(2)} MiB (${((after.heapUsed - before.heapUsed) / 1024).toFixed(0)} KiB)`);
  }

  // ── The production viewing, as the app starts it: dist/connect/connect.mjs screen, no seam ──
  // Its handoff is Apple's Screen Sharing or nothing: this check's client (this Node) must be refused,
  // and nothing of the Computer's reach it. Needs `pnpm build`; never opens Screen Sharing.
  if (phase("cli")) {
    const bundle = join(root, "dist/connect/connect.mjs");
    if (!existsSync(bundle)) check("the production viewing (dist/connect/connect.mjs screen)", false, "pnpm build first");
    else {
      // Its pairing handed over by descriptor, as powers.ts `startScreenViewer` hands it.
      const pairing = openSync(viewerFile, constants.O_RDONLY | constants.O_NOFOLLOW);
      const proc = spawn(node, [bundle, "screen", "--computer", viewerFile, "--computer-fd", "3", "--until-stdin-ends"], { stdio: ["pipe", "pipe", openSync(join(temp, "cli.log"), "a"), pairing], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
      closeSync(pairing);
      children.add(proc);
      const exited = once(proc, "exit").then(([code]) => code);
      const events = [];
      createInterface({ input: proc.stdout }).on("line", (line) => line.startsWith("screen-event ") && events.push(JSON.parse(line.slice(13))));
      await until(() => events.some((e) => e.kind === "ready" || e.kind === "closed"), 30_000);
      const ready = events.find((e) => e.kind === "ready");
      let got = 0;
      const heldService = service.sockets.size === 1;
      const serviceConnections = service.ended + service.sockets.size;
      if (ready) {
        const intruder = connect(ready.port, "127.0.0.1");
        intruder.on("error", () => {});
        intruder.on("data", (d) => (got += d.length));
      }
      const exit = await Promise.race([exited, wait(45_000).then(() => "running")]);
      const why = events.find((e) => e.kind === "closed")?.why;
      const freed = await until(async () => service.sockets.size === 0 && (await mini.ask({ t: "stats" })).screen === null, 10_000, 100);
      check(
        "the production viewing (connect.mjs screen, as «Schermo» starts it) refuses a connection that is not Apple's Screen Sharing, gives it zero bytes, opens no extra service socket and frees the held one",
        !!ready && heldService && why === "not-viewer" && got === 0 && exit === 6 && freed && service.ended === serviceConnections,
        `ready on port ${ready?.port}, said ${why}, ${got} bytes to the intruder, exit ${exit}`,
      );
    }
  }

  // ── 3. Bounded: a gigabyte to a slow reader, each way ──
  if (phase("bounded")) {
    const GiB = 1024 * MiB;
    const workerd = workerPids(worker.pid);
    // The screen's H2 stream window is 1 MiB in both directions. Allow four window sizes per
    // measured hop for simultaneous local read/write and transport buffers, packet overhead and
    // conservative accounting of queued H2 frames. In-flight also includes the opaque TCP/runtime
    // queues on the whole route, so keep a separate, looser end-to-end ceiling.
    const queueLimit = 4 * MiB;
    const inFlightLimit = 32 * MiB;
    const slowMemoryLimit = 32 * MiB;
    const drainMemoryLimit = 256 * MiB;
    const mib = (bytes) => +(bytes / MiB).toFixed(2);
    const mibRecord = (values) => Object.fromEntries(Object.entries(values).map(([key, bytes]) => [key, mib(bytes)]));
    const maxima = (records) => Object.fromEntries(Object.keys(records[0]).map((k) => [k, Math.max(...records.map((record) => record[k]))]));
    const growth = (records, base) => Object.fromEntries(
      Object.entries(maxima(records.map((record) => record.memory))).map(([key, peak]) => [key, peak - base[key]]),
    );
    for (const direction of ["down", "up"]) {
      service.mode = "none";
      const v = await view();
      if (v.refused) throw new Error(`the viewing for the gigabyte ${direction} was refused (${v.refused})`);
      const target = [...service.sockets][0];
      let sent = 0;
      let moved = 0;
      let inFlight = 0;
      const sample = async () => {
        const serviceQueued = queueOf(target);
        const clientQueued = queueOf(v.client);
        const tapQueued = pipe.queued();
        // Worker pass() sends straight to the partner WebSocket; it keeps no application queue.
        // workerd exposes neither its socket queues nor a collection hook.
        const relayRss = rssOf(workerd);
        const [host, viewer] = await Promise.all([mini.ask({ t: "sample" }), v.ask({ t: "sample" })]);
        return {
          queued: { service: serviceQueued, host: host.queued, tap: tapQueued, viewer: viewer.queued, client: clientQueued, relayApp: 0 },
          memory: { hostRetained: host.retained, viewerRetained: viewer.retained, hostRss: host.rss, viewerRss: viewer.rss, relayRss },
        };
      };
      const base = (await sample()).memory;
      // The slow side reads at most 256 KiB every 250 ms (1 MiB/s) for 20 s, then everything.
      const reader = direction === "down" ? v.client : target;
      const writer = direction === "down" ? target : v.client;
      reader.pause();
      let allowance = 0;
      const take = () => {
        while (allowance && reader.readableLength) {
          const chunk = reader.read(Math.min(allowance, reader.readableLength));
          if (!chunk) break;
          allowance -= chunk.length;
          moved += chunk.length;
        }
      };
      reader.on("readable", take);
      const drip = setInterval(() => {
        allowance = 256 * 1024;
        take();
      }, 250);
      const chunk = Buffer.alloc(256 * 1024, 5);
      const writeDeadline = AbortSignal.timeout(300_000);
      const writing = (async () => {
        while (sent < GiB) {
          const room = writer.write(chunk);
          sent += chunk.length;
          inFlight = Math.max(inFlight, sent - moved);
          if (!room) await once(writer, "drain", { signal: writeDeadline });
        }
      })();
      void writing.catch(() => {}); // The drain phase awaits this even if writing failed during the slow phase.
      // Sample one at a time; no overlapping collections or samples drifting into the next phase.
      const sampled = async (work) => {
        const samples = [];
        let pending;
        let failure;
        const collect = async () => samples.push(await sample());
        const timer = setInterval(() => {
          if (!pending) pending = collect().catch((error) => {
            failure = error;
            clearInterval(timer);
          }).finally(() => { pending = undefined; });
        }, 250);
        try {
          await work();
        } finally {
          clearInterval(timer);
          await pending;
        }
        if (failure) throw failure;
        return samples;
      };
      let slow;
      let drainStartSample;
      try {
        slow = await sampled(() => wait(20_000));
        clearInterval(drip);
        // Keep the readable handler installed through this sample: the service already has a data
        // listener and could otherwise resume before the drain's byte counter is attached.
        drainStartSample = await sample();
      } finally {
        clearInterval(drip);
        reader.off("readable", take);
      }
      const sentWhileSlow = sent;
      const readWhileSlow = moved;
      const drainStart = Date.now();
      reader.on("data", (d) => (moved += d.length));
      reader.resume();
      const drain = await sampled(async () => {
        await writing;
        if (!(await until(() => moved >= GiB, 300_000, 50))) throw new Error("The gigabyte did not arrive");
      });
      const drainMs = Date.now() - drainStart;
      drain.push(drainStartSample, await sample());
      const queued = maxima(slow.map((record) => record.queued));
      const slowGrowth = growth(slow, base);
      const drainGrowth = growth(drain, base);
      numbers[`bounded_${direction}`] = {
        movedMiB: mib(moved),
        sentWhileSlowMiB: mib(sentWhileSlow),
        readWhileSlowMiB: mib(readWhileSlow),
        inFlightMiB: mib(inFlight),
        slowSamples: slow.length,
        drainSamples: drain.length,
        peakQueuedSlowMiB: mibRecord(queued),
        peakGrowthSlowMiB: mibRecord(slowGrowth),
        peakGrowthDrainMiB: mibRecord(drainGrowth),
        drainMiBperS: Math.round((GiB - sentWhileSlow) / MiB / (drainMs / 1000)),
      };
      const said = numbers[`bounded_${direction}`];
      const retainedBelowLimit = (memory, limit) => memory.hostRetained < limit && memory.viewerRetained < limit;
      const format = (values) => Object.entries(values).map(([name, value]) => `${name} ${value}`).join(", ");
      check(
        `a gigabyte ${direction === "down" ? "from the service to a slow viewer" : "from the viewer to a slow service"}: under 4 MiB queued per measured hop when slow, under 32 MiB end-to-end in flight, growth in Node heap + external after GC under 32 MiB when slow and under 256 MiB while draining, Node and workerd RSS reported only, all bytes arrived`,
        moved === GiB && sentWhileSlow < GiB && inFlight < inFlightLimit && slow.length > 1 &&
          Object.values(queued).every((bytes) => bytes < queueLimit) && retainedBelowLimit(slowGrowth, slowMemoryLimit) && retainedBelowLimit(drainGrowth, drainMemoryLimit),
        `sent ${said.sentWhileSlowMiB} and read ${said.readWhileSlowMiB} MiB while slow, peak in flight ${said.inFlightMiB} MiB; queue peaks in MiB (${slow.length} samples): ${format(said.peakQueuedSlowMiB)}; memory growth in MiB while slow: ${format(said.peakGrowthSlowMiB)}; draining at ${said.drainMiBperS} MiB/s: ${format(said.peakGrowthDrainMiB)}`,
      );
      reader.removeAllListeners("data");
      v.proc.stdin.end();
      await closedEverywhere(v);
    }
  }

  // ── 4. The network dropped mid-stream, the viewing killed, the Computer's app closed ──
  if (phase("ends")) {
    service.mode = "echo";
    let v = await view();
    v.client.resume();
    pipe.cutAll();
    const said = (await v.next((x) => x.event?.kind === "closed", 30_000)).event.why;
    check("the network dropped mid-stream: the viewing ends («lost») and the Computer lets its service go", said === "lost" && (await closedEverywhere(v)), `said ${said}`);
    await win.ask({ t: "stats" });
    v = await viewAgain();
    v.client.resume();
    v.proc.kill("SIGKILL");
    check("the viewing's process killed: the Computer lets its service go", (await until(() => service.sockets.size === 0, 30_000)) && (await until(async () => (await mini.ask({ t: "stats" })).screen === null, 30_000, 200)));
    // After the network cut the window's session came back by itself: its chats answer again.
    const afterCut = await win.ask({ t: "stats" });
    const back = await until(async () => (await win.ask({ t: "stats" })).ok > afterCut.ok + 10, 30_000, 250);
    const chats = await win.ask({ t: "stats" });
    numbers.window = chats;
    check("a window's chats on the same Computer: the network cut lost its session once, and it came back by itself", back && chats.downs <= 1, `${chats.ok} answers in all, ${chats.failed} failed during the cut, ${chats.downs} session lost`);
    const held = child(["viewer", viewerFile], "viewer");
    const ready = await held.next((x) => x.event?.kind === "ready" || x.event?.kind === "closed", 30_000);
    const waitingForApp = ready.event.kind === "ready" && service.sockets.size === 1;
    mini.proc.stdin.write(JSON.stringify({ t: "close" }) + "\n");
    const end = (await held.next((x) => x.event?.kind === "closed", 30_000)).event.why;
    check(
      "the Computer's app closed while the first stream waited for the local app: «stopped», service socket and port closed, viewer gone",
      waitingForApp && end === "stopped" && (await until(() => service.sockets.size === 0)) &&
        (await until(() => held.proc.exitCode !== null, 10_000)) && (await portRefuses(ready.event.port)),
      `said ${end}`,
    );
  }
} catch (error) {
  check("the check ran to its end", false, error.stack ?? String(error));
} finally {
  for (const c of children) c.kill("SIGKILL");
  await pipe.close();
  await new Promise((done) => (service.sockets.forEach((s) => s.destroy()), serviceServer.close(done)));
  await worker.close();
}

// ── What an hour costs at the relay (Cloudflare Durable Objects, standard pricing) ──
{
  const like = numbers.desktopLike;
  if (like) {
    const messagesPerHour = Math.round(like.inPerSecond * 3600);
    const requests = messagesPerHour / 20;
    const gbSeconds = 3600 * 0.125;
    numbers.hour = { messagesIn: messagesPerHour, billedRequests: Math.round(requests), gbSeconds, usd: +((requests / 1e6) * 0.15 + (gbSeconds / 1e6) * 12.5).toFixed(4) };
    console.log(`an hour of a desktop-like stream at the relay: ${messagesPerHour} incoming messages → ${Math.round(requests)} billed requests (20:1), ${gbSeconds} GB-s (the object awake the whole hour, 128 MB): $${numbers.hour.usd} past the plan's included amounts`);
  }
}
numbers.loadAtEnd = +loadavg()[0].toFixed(2);
console.log(JSON.stringify(numbers, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed} checks of ${results.length} passed`);
if (!failed) rmSync(temp, { recursive: true, force: true });
else console.log(`logs in ${temp}`);
process.exit(failed ? 1 : 0);
