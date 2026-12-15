// Cadrega Connect through the relay, on one Mac (docs/connect.md, «La prova del relay su un Mac
// solo»). The relay is the Worker with its Durable Objects under Cloudflare's own local runtime
// (workerd, through wrangler dev, on loopback; nothing deployed). In front of it, standing in for
// the network, a proxy that keeps everything the relay is given. Two Cadregas stand in for two
// computers, each with its resident core and its Connect host, each dialling OUT to the relay:
// nothing of theirs listens for the other.
//
// Checked: the two are paired by a code and the same four words on both sides; a window on the
// first runs a chat on the second across the relay; the relay was given no token, message, title,
// path, name, code, words or key in clear, and keeps only rooms' public keys and alarms; a relay in
// the middle that tampers makes the words differ, and nothing is paired; the relay restarted
// mid-turn costs the turn nothing; a computer removed from the trust list is cut off at once, and
// the relay refuses it from then on without the other computer opening anything for it; every
// process of the check listens on loopback only; both Computers leave the relay, and in the end it
// keeps nothing at all (no object with a stored field or an alarm).
// It also measures, the same way each time: opening the channel, its first frame, a turn's frames;
// and three answers of the runtime itself (a waiting socket closed by the alarm, the keep-alive's
// automatic answer, a refused ticket).
//
//   pnpm build && cargo build --release -p cadrega-shell && node scripts/connect/relay-check.mjs [foto.png]
//
// CADREGA_RELAY_REMOTE=wss://… runs it once against a relay already deployed (DEPLOY.md), from this
// Mac: both computers here, throwaway data and identities, connections out only. What only a local
// relay shows (the bytes it was given, what it stores, a restart) is then not checked; the address
// is never printed.
import { launchShell } from "../check-shell.mjs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, createHmac, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { WebSocket as Ws } from "ws";
import { keptBy, startLocalWorker } from "../../services/relay/test/local.mjs";
import { startRelayWatch } from "../../services/relay/test/rig.mjs";
import { startRelayTap } from "../../services/relay/test/tap.mjs";

const root = resolve(new URL("../..", import.meta.url).pathname);
const shellBinary = join(root, "target/release/cadrega-shell");
const connect = join(root, "dist/connect/connect.mjs");
for (const [path, how] of [[shellBinary, "cargo build --release -p cadrega-shell"], [join(root, "dist/core/core.mjs"), "pnpm build"], [connect, "pnpm build"], [join(root, "services/relay/node_modules/.bin/wrangler"), "pnpm install in services/relay"]])
  if (!existsSync(path)) {
    console.error(`${path} is missing: ${how}`);
    process.exit(1);
  }
const electron = createRequire(import.meta.url)("electron");
// A short path: Unix socket paths are limited to 104 bytes on macOS.
const temp = mkdtempSync("/tmp/cadrega-relay-check-");
const picture = process.argv[2] ? resolve(process.argv[2]) : join(temp, "window.png");
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
// A relay already deployed, named only by this variable: never printed, never written.
const remote = process.env.CADREGA_RELAY_REMOTE;
if (remote && !/^wss:\/\/[A-Za-z0-9.-]+$/.test(remote)) {
  console.error("CADREGA_RELAY_REMOTE is a relay's wss:// origin");
  process.exit(1);
}
const hidden = (text) => (remote ? String(text).replaceAll(remote, "<relay>").replaceAll(remote.replace("wss:", "https:"), "<relay>") : String(text));
const skipped = (name) => console.log(`skip ${name} (only a relay on this Mac shows it)`);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const ours = new Set();
const log = (file) => openSync(file, "a");
const readLog = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");

/** A computer's folders, and an environment that keeps everything of it inside them. */
function computer(name) {
  const dir = join(temp, name);
  const env = { ...process.env, HOME: join(dir, "home"), CADREGA_SHELL_SHIELD: "1", CADREGA_DEMO: "1", CADREGA_USAGE: "0", CADREGA_PULL_REQUESTS: "0", CADREGA_IMPORT: "0", CADREGA_LOGIN_SHELL: "0" };
  for (const [key, sub] of [["CADREGA_ACCOUNTS_DIR", "accounts/codex"], ["CADREGA_CLAUDE_ACCOUNTS_DIR", "accounts/claude"], ["CADREGA_ANTIGRAVITY_DIR", "accounts/antigravity"], ["CADREGA_BOTS_DIR", "bots"], ["CADREGA_CHATS_DIR", "chats"]])
    env[key] = join(dir, sub);
  for (const key of ["ELECTRON_RUN_AS_NODE", "CADREGA_CORE_RESIDENT", "CADREGA_COMPUTER", "CADREGA_DATA_DIR"]) delete env[key];
  for (const sub of ["home", "data", "workspace", "connect"]) mkdirSync(join(dir, sub), { recursive: true });
  return { name, dir, env, data: join(dir, "data"), workspace: join(dir, "workspace"), identity: join(dir, "connect") };
}
const node = (args, env) => execFileSync(electron, [connect, ...args], { env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8" }).trim();
const fingerprintOf = (text) => /[A-Za-z0-9_-]{43}/.exec(text)?.[0];
/** A Connect identity's raw public key, as it would show in a certificate sent in clear. */
const rawKeyOf = (c) => {
  const stored = JSON.parse(readFileSync(join(c.identity, "connect-identity.json"), "utf8"));
  return new X509Certificate(stored.cert).publicKey.export({ type: "spki", format: "der" }).subarray(12);
};

/** A computer's resident core and its Connect host, which dials out to the relay. */
async function startComputer(c, relay) {
  const core = spawn(electron, [join(root, "dist/core/core.mjs")], {
    env: { ...c.env, ELECTRON_RUN_AS_NODE: "1", CADREGA_CORE_RESIDENT: "1", CADREGA_DATA_DIR: c.data, CADREGA_WORKSPACE: c.workspace },
    stdio: ["ignore", log(join(c.dir, "core.log")), log(join(c.dir, "core.log"))],
    detached: true,
  });
  ours.add(core);
  let record;
  for (let i = 0; i < 300 && !record; i++) {
    await wait(100);
    try {
      const read = JSON.parse(readFileSync(join(c.data, "core.json"), "utf8"));
      if (read.pid === core.pid) record = read;
    } catch {}
  }
  if (!record) throw new Error(`no core on ${c.name}`);
  const hostLog = join(c.dir, "host.log");
  const host = spawn(electron, [connect, "host", "--data", c.data, "--identity", c.identity, "--listen", "127.0.0.1:0", "--relay", relay], {
    env: { ...c.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", log(hostLog), log(hostLog)],
  });
  ours.add(host);
  const known = () => (readLog(hostLog).match(/the relay knows this Computer's room/g) ?? []).length;
  for (let i = 0; i < 150 && !known(); i++) await wait(100);
  return { core, record, host, hostLog, known };
}

/** One pairing: the Computer offers a code, the window types it; each «person» answers from what both screens show. */
async function pair({ offer, accept, relay, windowRelay, computers, as, answer }) {
  const run = (args, env) => {
    const child = spawn(electron, [connect, ...args], { env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    ours.add(child);
    const lines = [];
    let err = "";
    const waiters = new Set();
    createInterface({ input: child.stdout }).on("line", (line) => (lines.push(line), waiters.forEach((w) => w())));
    child.stderr.on("data", (d) => (err += d));
    const exit = new Promise((done) => child.once("exit", (code) => done(code)));
    const heard = (re, ms = 30000) =>
      new Promise((done) => {
        const look = () => {
          const found = lines.find((l) => re.test(l));
          if (found) (waiters.delete(look), clearTimeout(timer), done(re.exec(found)));
        };
        const timer = setTimeout(() => (waiters.delete(look), done(null)), ms);
        waiters.add(look);
        look();
      });
    return { child, lines, exit, heard, err: () => err };
  };
  const computerSide = run(["pair-offer", "--identity", offer.identity, "--relay", relay, "--name", offer.label], offer.env);
  const code = await computerSide.heard(/^code (\S+)$/);
  if (!code) throw new Error(`no code shown: ${computerSide.err()}`);
  const windowSide = run(["pair-accept", "--identity", accept.identity, "--relay", windowRelay ?? relay, "--code", code[1], "--computers", computers, "--name", accept.label, "--as", as], accept.env);
  // Each person sees the words alone: nothing of the other side before both say yes.
  const [onComputer, onWindow] = await Promise.all([computerSide.heard(/^words (.+)$/), windowSide.heard(/^words (.+)$/)]);
  const words = { computer: onComputer?.[1], window: onWindow?.[1] };
  const [yesComputer, yesWindow] = answer(words);
  computerSide.child.stdin.end(yesComputer ? "s\n" : "n\n");
  windowSide.child.stdin.end(yesWindow ? "s\n" : "n\n");
  const [exitComputer, exitWindow] = await Promise.all([computerSide.exit, windowSide.exit]);
  // The names, once paired: what each learned of the other.
  const named = (lines) => /^paired \S+ (.*)$/.exec(lines.find((l) => l.startsWith("paired ")) ?? "")?.[1];
  words.computerSees = named(computerSide.lines);
  words.windowSees = named(windowSide.lines);
  const file = /^file (.+)$/.exec(windowSide.lines.find((l) => l.startsWith("file ")) ?? "")?.[1];
  return { code: code[1], words, file, exitComputer, exitWindow, outComputer: computerSide.lines.join("\n"), outWindow: windowSide.lines.join("\n"), errComputer: computerSide.err(), errWindow: windowSide.err() };
}

/** The first computer's shell, headless, on the Computer named by `file`. */
/**
 * The first computer's app data folder, `<X>` = `<dir>/app`: the window opened by its door
 * (`--computer <key>`, apps/shell/src/core.rs `open_door`) finds its pairing in
 * `<X>/connect/computers/<key>.json` and makes its folder `<X>/computers/<key>`, the use lock in
 * `<X>/connect/.locks/profiles/<key>.lock` (computer_hold.rs). Nothing names them from outside.
 */
const appData = (a) => join(a.dir, "app");
const pairings = (a) => {
  mkdirSync(join(appData(a), "connect", "computers"), { recursive: true, mode: 0o700 });
  return join(appData(a), "connect", "computers");
};
/** A window's token is its Connect client's own secret (R1): 64 hex, never the core's token nor its remote credential. */
const ownSecret = (token, core) => /^[0-9a-f]{64}$/.test(token ?? "") && token !== core.token && token !== createHmac("sha256", core.token).update("cadrega-connect-remote-credential").digest("hex");
function openShell(a, file, args = ["--headless"], extra = {}) {
  const shell = launchShell(shellBinary, ["--computer", basename(file, ".json"), ...args, "--", "--use-mock-keychain"], {
    env: { CADREGA_SHELL_SHIELD: "1", ...a.env, CADREGA_ROOT: root, CADREGA_DATA_DIR: appData(a), ...extra },
    stdio: ["pipe", "pipe", log(join(a.dir, "shell.log"))],
  });
  ours.add(shell);
  const said = [];
  const waiters = new Set();
  createInterface({ input: shell.stdout }).on("line", (line) => {
    if (!line.startsWith("shell: ")) return;
    said.push(line.slice(7));
    for (const waiter of [...waiters]) waiter();
  });
  const exit = new Promise((done) => shell.once("exit", (code, signal) => done({ code, signal })));
  const heard = (match, timeout = 60000) =>
    new Promise((done) => {
      const look = () => {
        const found = said.find((line) => match.test(line));
        if (!found) return false;
        waiters.delete(look);
        clearTimeout(timer);
        done(match.exec(found));
        return true;
      };
      const timer = setTimeout(() => (waiters.delete(look), done(null)), timeout);
      if (!look()) waiters.add(look);
    });
  return { shell, exit, heard };
}

const rpcAt = (core) => async (command) => {
  const said = (error) => {
    const cause = error.cause ? ` (${[error.cause.code, error.cause.message].filter(Boolean).join(": ")})` : "";
    throw new Error(`${command.method} at ${core.url}: ${error.message}${cause}`);
  };
  const response = await fetch(core.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(15000),
  }).catch(said);
  const data = await response.json().catch(said);
  if (data.error) throw new Error(data.error);
  return data.result;
};
/** A page's live view of a chat, on the WebSocket of the address it was given. */
function observe(core, conversationId) {
  const heard = [];
  const socket = new WebSocket(`${core.url.replace("http", "ws")}/events?token=${core.token}&conversationId=${conversationId}&client=page-${Date.now()}`);
  let closedAt = 0;
  const open = new Promise((done, fail) => {
    socket.addEventListener("open", () => done());
    socket.addEventListener("error", () => fail(new Error("the page's socket could not open")));
  });
  socket.addEventListener("close", () => (closedAt = Date.now()));
  socket.addEventListener("message", (message) => {
    const push = JSON.parse(String(message.data));
    if (push.type === "events") heard.push(...push.events);
  });
  return { open, heard, closedAt: () => closedAt, close: () => socket.close() };
}
const stateOf = async (rpc, id) => (await rpc({ method: "bootstrap" })).conversations.find((c) => c.id === id);
async function settled(rpc, id, ms = 120000) {
  for (const until = Date.now() + ms; Date.now() < until; await wait(200)) {
    const found = await stateOf(rpc, id).catch(() => undefined);
    if (found && !found.runId) return found.state;
  }
  return "still running";
}
const textOf = async (rpc, id) => (await rpc({ method: "timeline.page", conversationId: id, limit: 100 })).items.map((i) => i.text ?? "").join("\n");
/** The processes holding a connection to a port of this Mac's loopback, other than its listener. */
function peersOf(port, listener) {
  let out = "";
  try {
    out = execFileSync("lsof", ["-nP", `-iTCP@127.0.0.1:${port}`, "-sTCP:ESTABLISHED", "-Fp"], { encoding: "utf8" });
  } catch {}
  return [...new Set(out.split("\n").filter((l) => l.startsWith("p")).map((l) => Number(l.slice(1))))].filter((pid) => pid !== listener);
}
/** Every process of the check: ours, the local Worker's group, and all their children. */
function everyProcess(groups) {
  const table = execFileSync("ps", ["-A", "-o", "pid=,ppid=,pgid="], { encoding: "utf8" })
    .trim()
    .split("\n")
    .map((l) => l.trim().split(/\s+/).map(Number));
  const found = new Set([process.pid, ...[...ours].filter(alive)]);
  for (const [pid, , pgid] of table) if (groups.includes(pgid)) found.add(pid);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [pid, ppid] of table) if (found.has(ppid) && !found.has(pid)) (found.add(pid), (grew = true));
  }
  return [...found];
}
/** What every one of them listens on, TCP and UDP (lsof says 1 when one of them has gone: read anyway). */
function listening(pids) {
  const names = [];
  for (const args of [["-iTCP", "-sTCP:LISTEN"], ["-iUDP"]]) {
    const out = spawnSync("lsof", ["-nP", ...args, "-a", "-p", pids.join(",")], { encoding: "utf8" }).stdout ?? "";
    for (const line of out.trim().split("\n").slice(1).filter(Boolean)) {
      const words = line.trim().split(/\s+/);
      names.push(words.at(-1) === "(LISTEN)" ? words.at(-2) : words.at(-1));
    }
  }
  return names;
}

/** The middle of a few numbers. */
const median = (xs) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)];
/**
 * The channel through the relay, measured the same way in both runs: a Connect client started on
 * A for the Computer in `file`, three times. `road`: from its start to the carrier through the
 * relay (the socket, the ticket, the Computer's own socket back); `ready`: to its ready line (the
 * channel's TLS, HTTP/2 and the Computer's hello on top); `first`: one command's answer, the first
 * frames after it; `turn`: a chat turn on B, from its start to its first live event and to its end,
 * with how many events the page heard.
 */
async function measure(a, file, workspace) {
  const runs = [];
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    const client = spawn(electron, [connect, "client", "--computer", file], { env: { ...a.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    ours.add(client);
    let road = 0;
    const said = [];
    createInterface({ input: client.stderr }).on("line", (line) => {
      said.push(line);
      if (!road && /by the relay road/.test(line)) road = performance.now() - started;
    });
    try {
    const up = await new Promise((done) => {
      const timer = setTimeout(() => done(undefined), 60000);
      createInterface({ input: client.stdout }).on("line", (line) => {
        const found = /cadrega-core-ready (\{.*\})/.exec(line);
        if (found) (clearTimeout(timer), done(JSON.parse(found[1])));
      });
    });
    const ready = performance.now() - started;
    if (!up) throw new Error("no channel to measure");
    const rpc = rpcAt(up);
    const asked = performance.now();
    await rpc({ method: "bootstrap" });
    const first = performance.now() - asked;
    const chat = await rpc({ method: "conversation.create", cwd: workspace, provider: "demo" });
    const page = observe(up, chat.id);
    await page.open;
    const turnAt = performance.now();
    let firstEvent = 0;
    const watching = setInterval(() => !firstEvent && page.heard.length && (firstEvent = performance.now() - turnAt), 5);
    await rpc({ method: "run.start", conversationId: chat.id, text: `misura ${i}` });
    const state = await settled(rpc, chat.id);
    const turn = performance.now() - turnAt;
    clearInterval(watching);
    await wait(300);
    runs.push({ road, ready, first, firstEvent, turn, events: page.heard.length, state });
    page.close();
    } catch (error) {
      // What the client said of its channel goes with the failure.
      await wait(300);
      const state = client.exitCode !== null || client.signalCode ? `it ended (${client.exitCode ?? client.signalCode})` : "it still runs";
      throw new Error(`${error.message}; ${state}; the client said: ${said.join(" | ") || "nothing"}`);
    } finally {
      client.kill("SIGTERM");
      await new Promise((done) => (client.exitCode !== null ? done() : client.once("exit", done)));
    }
  }
  const of = (key) => Math.round(median(runs.map((r) => r[key])));
  return { road: of("road"), ready: of("ready"), first: of("first"), firstEvent: of("firstEvent"), turn: of("turn"), events: of("events"), states: runs.map((r) => r.state) };
}

/** A socket to the relay, as the computers open it (the ws package, never compressed). */
function relaySocket(url) {
  const ws = new Ws(url, { perMessageDeflate: false, maxPayload: 1 << 20 });
  ws.on("error", () => {});
  const closed = new Promise((done) => ws.once("close", (code, reason) => done({ code, reason: reason.toString() })));
  const message = () => new Promise((done) => ws.once("message", (data) => done(String(data))));
  const opened = new Promise((done, fail) => (ws.once("open", done), ws.once("unexpected-response", (_r, res) => fail(new Error(`HTTP ${res.statusCode}`)))));
  return { ws, closed, message, opened };
}
const randomRoom = () => createHash("sha256").update(`probe ${process.pid} ${Math.random()}`).digest("base64url");
/**
 * Three answers of the runtime, the same way in both runs, each in a room of its own that keeps
 * nothing: a window that never says its ticket is closed by the room's alarm (4008, after
 * LIMITS.waitMs: how late the alarm is); the keep-alive is answered (on Cloudflare by the runtime,
 * without waking the object); a ticket the room cannot check is refused (4003).
 */
async function probes(relay) {
  const late = relaySocket(`${relay}/v1/rooms/${randomRoom()}/connect`);
  await late.opened;
  const lateAt = performance.now();
  const ping = relaySocket(`${relay}/v1/rooms/${randomRoom()}/host`);
  const challenge = ping.message();
  await ping.opened;
  const challenged = JSON.parse(await challenge);
  const pingAt = performance.now();
  const pong = ping.message();
  ping.ws.send('{"t":"ping"}');
  const ponged = await pong;
  const pingMs = performance.now() - pingAt;
  ping.ws.close(1000);
  const refused = relaySocket(`${relay}/v1/rooms/${randomRoom()}/connect`);
  await refused.opened;
  refused.ws.send(JSON.stringify({ t: "enter", ticket: `${Date.now() + 60000}.${"s".repeat(22)}.${"x".repeat(86)}` }));
  const refusal = await refused.closed;
  const closedLate = await late.closed;
  return { challenge: challenged.t, pong: ponged, pingMs: Math.round(pingMs), refusal, late: { ...closedLate, afterMs: Math.round(performance.now() - lateAt) } };
}

const timeout = setTimeout(() => {
  console.error("Check timed out");
  for (const child of ours) {
    if (child.stop) child.stop();
    else if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  process.exit(1);
}, 900000);
let worker, watch, tamper;
try {
  // ---- The relay: the Worker under workerd, and the network in front of it, which keeps what it is given.
  // Or, with CADREGA_RELAY_REMOTE, the relay already deployed, reached directly.
  const persistTo = join(temp, "relay-state");
  const wranglerHome = join(temp, "wrangler-home");
  const relayLog = join(temp, "relay.log");
  // The module that is uploaded (services/relay/deploy/worker.js, which the structure test holds to the sources).
  // CADREGA_RELAY_MODULE=<file> runs another built module instead (an earlier version, to compare).
  const module = readFileSync(process.env.CADREGA_RELAY_MODULE ?? join(root, "services/relay/deploy/worker.js"), "utf8");
  let relay;
  if (remote) {
    relay = remote;
    const health = await fetch(remote.replace("wss:", "https:") + "/v1/health").then((r) => r.text());
    check("the relay already deployed answers, in its jurisdiction", /^ok eu$/.test(health.trim()), `health «${health.trim()}»`);
  } else {
    worker = await startLocalWorker({ persistTo, home: wranglerHome, log: relayLog, module });

    watch = await startRelayTap({ upstream: worker.url });
    relay = watch.url;
    const health = await fetch(relay.replace("ws", "http") + "/v1/health").then((r) => r.text());
    check("the relay runs as the Worker under Cloudflare's local runtime, on loopback", /^ok /.test(health) && /^ws:\/\/127\.0\.0\.1:\d+$/.test(worker.url), `${worker.url}, deploy/worker.js ${createHash("sha256").update(module).digest("hex").slice(0, 12)}…, health «${health.trim()}»`);
  }
  const texts = (way) => (watch ? watch.connections().flatMap((c) => c[way].filter((f) => f.type === 1).map((f) => f.data.toString("utf8"))) : []);
  // The runtime's own answers, measured while the rest runs (the alarm takes LIMITS.waitMs).
  const probing = probes(relay);
  probing.catch(() => {});

  // ---- Two computers, each with its resident core and its host, each dialling out to the relay.
  const a = computer("mac-a");
  const b = computer("computer-b");
  a.label = "Mac A di prova";
  b.label = "Computer B di prova";
  const aPrint = fingerprintOf(node(["identity", "--dir", a.identity, "--name", a.label], a.env));
  const bPrint = fingerprintOf(node(["identity", "--dir", b.identity, "--name", b.label], b.env));
  const B = await startComputer(b, relay);
  const A = await startComputer(a, relay);
  check("both computers' hosts dialled out to the relay and hold their rooms", B.known() >= 1 && A.known() >= 1);

  // ---- Pairing: a code on B, typed on A; the same four words on both screens; yes on both.
  // A keeps its Computers in a folder, each named after its key.
  const casa = join(pairings(a), `${bPrint}.json`);
  const paired = await pair({ offer: b, accept: a, relay, computers: pairings(a), as: "Casa (via relay)", answer: (w) => [w.computer === w.window, w.computer === w.window] });
  const trustB = JSON.parse(node(["trust", "--dir", b.identity], b.env));
  check(
    "paired by a code and the same four words on both computers",
    paired.exitComputer === 0 && paired.exitWindow === 0 && !!paired.words.computer && paired.words.computer === paired.words.window && /^\S+ \S+ \S+ \S+$/.test(paired.words.computer),
    `code ${paired.code}, words «${paired.words.computer}» (each person saw the words alone); then B learned «${paired.words.computerSees}», A «${paired.words.windowSees}»`,
  );
  const kept = existsSync(casa) ? JSON.parse(readFileSync(casa, "utf8")) : {};
  check(
    "B trusts A's key, and A keeps B's key, its room and a ticket (0600), named as the person chose",
    trustB.length === 1 && trustB[0].fingerprint === aPrint && paired.file === casa && kept.pin === bPrint && kept.relay?.url === relay && !kept.remote && kept.name === "Casa (via relay)" && (statSync(casa).mode & 0o777) === 0o600,
    `${paired.file?.replace(a.dir, "A")}`,
  );

  // ---- The channel, measured: opened three times by a Connect client on A.
  // A window on another Mac reaches only that Computer's projects (the folder rule, since 00901787):
  // B's workspace becomes one of B's projects as a person on B makes it, by a chat there.
  await rpcAt(B.record)({ method: "conversation.create", cwd: b.workspace, provider: "demo" });
  const timing = await measure(a, casa, b.workspace);
  check(
    "the channel through the relay, measured (median of three)",
    timing.states.every((s) => s === "completed"),
    `relay road ${timing.road} ms, ready ${timing.ready} ms, first answer ${timing.first} ms; a turn: first event ${timing.firstEvent} ms, done ${timing.turn} ms, ${timing.events} events`,
  );

  // ---- A window on A, on B, across the relay.
  let open = openShell(a, casa);
  const ready = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  check("the window's shell is up on B, through the relay", !!ready, ready ? `its address ${ready[1]}` : "no ready");
  if (!ready) throw new Error("no ready");
  const window = { url: ready[1], token: ready[2] };
  check("its address is its own loopback; its token its client's own secret, never B's core's", window.url !== B.record.url && /^http:\/\/127\.0\.0\.1:\d+$/.test(window.url) && ownSecret(window.token, B.record));
  check("a page of the app opens through the relay", !!(await open.heard(/^surface overlay#\d+ ready$/, 60000)));
  const rpc = rpcAt(window);
  const chat = await rpc({ method: "conversation.create", cwd: b.workspace, provider: "demo" });
  const page = observe(window, chat.id);
  await page.open;
  const message = `Ciao dal Mac A attraverso il relay ${process.pid}`;
  await rpc({ method: "run.start", conversationId: chat.id, text: message });
  const state = await settled(rpc, chat.id);
  await wait(400);
  const live = page.heard.some((e) => e.type === "item.delta" || e.type === "item.start");
  check("a chat started from the window runs on B, and the page hears it live", state === "completed" && live, `${state}, ${page.heard.length} events`);
  const peers = peersOf(Number(new URL(B.record.url).port), B.record.pid);
  check("B's core is reached by B's host alone", peers.length > 0 && peers.every((pid) => pid === B.host.pid), `pids ${peers.join(", ")}; host ${B.host.pid}`);
  const onB = await textOf(rpcAt(B.record), chat.id);
  check("the chat is in B's data", onB.includes(message) && /diagnostic provider/i.test(onB));
  const title = (await stateOf(rpcAt(B.record), chat.id))?.title ?? "";
  console.log(`  (the chat's title: «${title}»)`);

  // ---- B also reaches A: the other direction, the other room.
  const macA = join(b.dir, "computers", `${aPrint}.json`);
  const back = await pair({ offer: a, accept: b, relay, computers: join(b.dir, "computers"), as: "Mac A", answer: (w) => [w.computer === w.window, w.computer === w.window] });
  const reverse = await new Promise((done) => {
    const client = spawn(electron, [connect, "client", "--computer", macA], { env: { ...b.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    ours.add(client);
    let out = "";
    client.stdout.on("data", (d) => {
      out += d;
      const line = /cadrega-core-ready (\{.*\})/.exec(out);
      if (line) {
        const said = JSON.parse(line[1]);
        void rpcAt(said)({ method: "bootstrap" }).then(
          (r) => (client.kill("SIGTERM"), done({ token: said.token, ok: Array.isArray(r.conversations) })),
          () => (client.kill("SIGTERM"), done({ token: said.token, ok: false })),
        );
      }
    });
    setTimeout(() => (client.kill("SIGKILL"), done({ ok: false })), 45000);
  });
  check("and B, paired the other way, reaches A's core through A's own room", back.exitComputer === 0 && back.exitWindow === 0 && reverse.ok && ownSecret(reverse.token, A.record));

  // ---- What the relay was given, and what it keeps (seen only with a relay on this Mac).
  if (watch) {
  await watch.settled();
  const given = watch.everything();
  const secrets = {
    "B's core token": window.token,
    "A's core token": A.record.token,
    "the message": message,
    "the chat's title": title.length >= 6 ? title : undefined,
    "the command conversation.create": "conversation.create",
    "the command run.start": "run.start",
    "the answer": "diagnostic provider",
    "B's workspace path": b.workspace,
    "B's data path": b.data,
    "A's folder": a.dir,
    "the name B gave itself": b.label,
    "the name A gave itself": a.label,
    "the name the person gave B": "Casa (via relay)",
    "the pairing code": paired.code,
    "the pairing code, unformatted": paired.code.replace("-", ""),
    "the words": paired.words.computer,
    "Bearer": "Bearer",
  };
  const leaks = Object.entries(secrets).filter(([, text]) => text && given.includes(Buffer.from(text)));
  const keys = { "A's public key": rawKeyOf(a), "B's public key": rawKeyOf(b) };
  const keyLeaks = Object.entries(keys).filter(([, raw]) => given.includes(raw));
  check(
    "the relay was given only sealed bytes: no token, message, title, path, name, code, words or Connect key in clear",
    given.length > 20000 && leaks.length === 0 && keyLeaks.length === 0,
    `${given.length} bytes; in clear: ${[...leaks, ...keyLeaks].map(([n]) => n).join(", ") || "nothing"}`,
  );
  const seen = watch.connections();
  const paths = [...new Set(seen.map((c) => (c.url ?? "").replace(/[A-Za-z0-9_-]{43}/g, "<id>").replace(/[A-Za-z0-9_-]{22}/g, "<conn>")))];
  const headers = [...new Set(seen.flatMap((c) => Object.keys(c.headers)))].sort();
  const agents = [...new Set(seen.map((c) => c.headers["user-agent"]))];
  const kinds = [...new Set([...texts("up"), ...texts("down")].map((t) => JSON.parse(t).t))];
  const binary = seen.reduce((n, c) => n + c.up.filter((f) => f.type === 2).length + c.down.filter((f) => f.type === 2).length, 0);
  const deflated = seen.reduce((n, c) => n + [...c.up, ...c.down].filter((f) => f.compressed).length, 0);
  console.log(`  (what the relay was given: paths ${paths.join(" ")}; headers ${headers.join(", ")}; user-agent ${agents.join(", ")}; text frames ${kinds.join(", ")}; ${binary} binary frames; ${deflated} frames compressed by wrangler dev's own entry, read inflated)`);
  check("its text frames are only those of its list, and every frame reads as one", kinds.every((t) => ["challenge", "auth", "ready", "dial", "refuse", "enter", "open", "ping", "pong"].includes(t)) && !seen.some((c) => c.garbled), kinds.join(", "));
  const objects = keptBy(persistTo).filter((o) => Object.keys(o.kv).length || o.alarm);
  const storedKeys = objects.flatMap((o) => Object.keys(o.kv));
  const storedText = JSON.stringify(objects);
  // Values are read from SQLite as the runtime serialized them: the digits of `wake` are its time.
  const days = (at) => Math.round((Number(String(at).replace(/\D/g, "")) - Date.now()) / 86400000);
  check(
    "it keeps, per room, the room's public key and when to forget it (90 days on), nothing else, and nothing of the pairings",
    objects.length === 2 && storedKeys.every((k) => k === "key" || k === "wake") && objects.every((o) => o.kv.key && days(o.kv.wake) === 90 && o.alarm) && !Object.values(secrets).some((t) => t && storedText.includes(t)),
    objects.map((o) => `${Object.keys(o.kv).join("+")}, forgotten in ${days(o.kv.wake)} days unless its Computer comes back; alarm in ${Math.round((o.alarm - Date.now()) / 1000)} s`).join("; "),
  );
  } else for (const name of ["the bytes the relay was given", "its text frames", "what it keeps"]) skipped(name);

  // ---- A relay in the middle that tampers: the words differ, the persons say no, nothing is paired.
  const thief = computer("in-the-middle");
  node(["identity", "--dir", thief.identity, "--name", "in the middle"], thief.env);
  const stolen = JSON.parse(readFileSync(join(thief.identity, "connect-identity.json"), "utf8"));
  tamper = await startRelayWatch({ upstream: remote ?? worker.url, tamper: { keyPem: stolen.key, certPem: stolen.cert } });
  const c = computer("mac-c");
  c.label = "Mac C di prova";
  node(["identity", "--dir", c.identity, "--name", c.label], c.env);
  const intruded = join(c.dir, "computers", `${bPrint}.json`);
  const attempt = await pair({ offer: b, accept: c, relay, windowRelay: tamper.url, computers: join(c.dir, "computers"), as: "Casa", answer: (w) => [w.computer === w.window, w.computer === w.window] });
  const trustAfter = JSON.parse(node(["trust", "--dir", b.identity], b.env));
  check(
    "a relay in the middle that tampers: the words on the two screens differ, and nothing is paired",
    tamper.seen.tampered === 1 && !!attempt.words.computer && !!attempt.words.window && attempt.words.computer !== attempt.words.window && attempt.exitComputer !== 0 && attempt.exitWindow !== 0 && !attempt.words.computerSees && !attempt.words.windowSees && trustAfter.length === 1 && !existsSync(intruded),
    `B saw «${attempt.words.computer}», C saw «${attempt.words.window}»; neither learned a name (${attempt.words.computerSees ?? "none"}, ${attempt.words.windowSees ?? "none"}); B's list ${trustAfter.length}, C's file ${existsSync(intruded) ? "written" : "absent"}`,
  );

  // ---- The relay restarted mid-turn: the turn on B goes on, the window comes back by itself.
  if (worker) {
  const longTurn = observe(window, chat.id);
  await longTurn.open;
  await rpc({ method: "run.start", conversationId: chat.id, text: "attesa 25 2" });
  await wait(2500);
  const knownBefore = B.known();
  await worker.kill();
  const downAt = Date.now();
  const during = await stateOf(rpcAt(B.record), chat.id);
  worker = await startLocalWorker({ persistTo, home: wranglerHome, log: relayLog, port: worker.port });

  console.log(`  (the relay was down ${((Date.now() - downAt) / 1000).toFixed(1)} s)`);
  let backAt = 0;
  for (let i = 0; i < 300 && !backAt; i++) {
    await wait(200);
    if (await stateOf(rpc, chat.id).catch(() => undefined)) backAt = Date.now();
  }
  const still = await stateOf(rpcAt(B.record), chat.id);
  check("the relay restarted mid-turn: the turn kept running on B", !!during?.runId, during ? `state ${during.state}` : "no answer");
  check("the window's same address answers again, by itself, while the turn still runs there", !!backAt && !!still?.runId, backAt ? `${((backAt - downAt) / 1000).toFixed(1)} s after the relay went` : "never");
  check("B's host came back to its room by itself", B.known() > knownBefore);
  const ended = await settled(rpc, chat.id);
  const fromWindow = await textOf(rpc, chat.id);
  const fromB = await textOf(rpcAt(B.record), chat.id);
  check("and the turn ends completed, the window's timeline the same as B's", ended === "completed" && fromWindow === fromB, ended);
  longTurn.close();
  } else skipped("the relay restarted mid-turn");
  page.close();

  // ---- A real window, shielded, never the focus: it draws the chat it got through the relay.
  open.shell.stdin.end();
  await Promise.race([open.exit, wait(20000)]);
  const shot = openShell(a, casa, ["--chat", chat.id, "--shot", picture, "20"], { CADREGA_SHELL_SHIELD: "1", CADREGA_NATIVE_TIMELINE: "1", CADREGA_SHELL_CORE_FILE: join(a.dir, "core.txt") });
  const shotEnd = await Promise.race([shot.exit, wait(120000).then(() => null)]);
  const drawn = existsSync(picture) && statSync(picture).size > 20000;
  check("a real window draws that chat, from B, through the relay", !!shotEnd && drawn, drawn ? picture : "no picture");

  // ---- Every process of the check listens on loopback only.
  open = openShell(a, casa);
  const again = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  const pids = everyProcess(worker ? [worker.pid] : []);
  const bound = listening(pids);
  check("every process of the check listens on loopback only", bound.length > 0 && bound.every((addr) => /^(127\.0\.0\.1|\[::1\]|localhost):(\d+|\*)$/.test(addr)), `${pids.length} processes, ${bound.length} sockets: ${[...new Set(bound.map((x) => x.replace(/:\d+$/, "")))].join(", ")}`);

  // ---- A removed from B's trust list: cut off at once; the relay refuses it from then on.
  const windowAgain = { url: again[1], token: again[2] };
  const watching = observe(windowAgain, chat.id);
  await watching.open;
  const rpc2 = rpcAt(windowAgain);
  await rpc2({ method: "bootstrap" });
  await watch?.settled();
  const refusalsBefore = texts("up").filter((t) => t.includes('"refuse"')).length;
  const removedAt = Date.now();
  node(["trust", "--dir", b.identity, "--remove", aPrint], b.env);
  for (let i = 0; i < 100 && !watching.closedAt(); i++) await wait(50);
  const cut = watching.closedAt() ? watching.closedAt() - removedAt : Infinity;
  check("A removed from B's list: the window's live connection is cut at once", cut < 3000, `${cut} ms`);
  const tries = [];
  for (let i = 0; i < 4; i++) {
    tries.push(await rpc2({ method: "bootstrap" }).then(() => "answered", (e) => e.message.slice(0, 60)));
    await wait(1500);
  }
  await watch?.settled();
  const refusals = texts("up").filter((t) => t.includes('"refuse"')).length - refusalsBefore;
  const saidNo = (readLog(B.hostLog).match(/no longer admits/g) ?? []).length;
  check("from then on nothing of B answers it", tries.every((t) => t !== "answered"), tries.join(" | "));
  check("and the relay turns it away at B's word, with no socket opened for it", (watch ? refusals >= 1 : true) && saidNo >= 1, watch ? `${refusals} refusals` : `${saidNo} refusals said by B's host (the frames are not seen from here)`);
  watching.close();
  open.shell.stdin.end();
  await Promise.race([open.exit, wait(20000)]);

  // ---- B stops when asked; its room stays at the relay for when it comes back.
  for (const x of [A, B]) {
    x.host.kill("SIGTERM");
    x.core.kill("SIGTERM");
  }
  for (let i = 0; i < 100 && (alive(A.core.pid) || alive(B.core.pid) || alive(A.host.pid) || alive(B.host.pid)); i++) await wait(100);
  check("both computers' cores stop when asked", !alive(A.core.pid) && !alive(B.core.pid));

  // ---- Both leave the relay: their rooms forgotten there (the hosts stopped, so the lock is free).
  const forgetAt = watch ? Date.now() - watch.started : 0;
  // Not with execFileSync: the network in front of the relay runs in this process, and must keep running.
  const left = [];
  for (const x of [a, b]) {
    const forgetting = spawn(electron, [connect, "forget-room", "--identity", x.identity], { env: { ...x.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    forgetting.stdout.on("data", (d) => (out += d));
    forgetting.stderr.on("data", (d) => (out += d));
    const [code] = await once(forgetting, "close");
    left.push(code === 0 ? out.trim() : `${x.name}: ${out.trim()} (exit ${code}; its host ${alive((x === a ? A : B).host.pid) ? "still runs" : "has ended"})`);
  }
  const remaining = worker ? keptBy(persistTo).filter((o) => Object.keys(o.kv).length || o.alarm) : undefined;
  if (watch && !left.every((l) => l === "forgotten")) {
    await watch.settled();
    const seenThen = watch.connections().filter((c) => c.closed === undefined || c.closed.at >= forgetAt).filter((c) => /\/host$/.test(c.url ?? ""));
    console.log(`  (the relay's /host sockets since the forgetting: ${seenThen.map((c) => `${c.status} up ${c.up.map((f) => (f.type === 1 ? f.data.toString().slice(0, 30) : `[${f.type}]`)).join(",")} down ${c.down.map((f) => (f.type === 1 ? f.data.toString().slice(0, 30) : `[${f.type}]`)).join(",")} closed ${JSON.stringify(c.closed)}`).join(" ; ") || "none"})`);
  }
  check("both Computers leave the relay: their rooms are forgotten there", left.every((l) => l === "forgotten") && (!remaining || remaining.length === 0), `${left.join(", ")}${remaining ? `; ${remaining.length} objects keep anything` : ""}`);

  // ---- The runtime's own answers.
  const probed = await probing;
  check(
    "the runtime: a waiting window closed by the alarm (4008), the keep-alive answered, a ticket refused (4003)",
    probed.late.code === 4008 && probed.challenge === "challenge" && probed.pong === '{"t":"pong"}' && probed.refusal.code === 4003,
    `closed ${probed.late.code} «${probed.late.reason}» ${probed.late.afterMs} ms after it opened (the wait is 15000 ms); pong in ${probed.pingMs} ms; refused ${probed.refusal.code} «${probed.refusal.reason}»`,
  );

  // ---- In the end the relay keeps nothing at all: every object it made (the rooms, the pairings,
  // the probes' rooms, health) with its storage deleted whole, or never written. Not only no field
  // and no alarm: no table either, for an object that ever set an alarm keeps its metadata (on
  // Cloudflare it then goes on existing) until its storage is deleted whole. Read from its SQLite
  // files, where miniflare's own record of an object's name is the one table that may stay; an
  // alarm still due within a socket's wait is given that long to come.
  if (worker) {
    // Each object's own database (the namespace's `metadata.sqlite` is workerd's index of alarms, not an object).
    const keeping = () => keptBy(persistTo).filter((o) => !/(^|\/)metadata\.sqlite$/.test(o.file) && o.tables.some((t) => t !== "__miniflare_do_name"));
    let kept = keeping();
    for (let i = 0; i < 40 && kept.length; i++) (await wait(500), (kept = keeping()));
    const said = (o) => `${o.file.slice(-16)}: ${[...o.tables.filter((t) => t !== "__miniflare_do_name"), ...Object.keys(o.kv), ...(o.alarm ? [`alarm in ${Math.round((o.alarm - Date.now()) / 1000)} s`] : [])].join(", ")}`;
    check("in the end the relay keeps nothing at all: every object deleted whole or never written", kept.length === 0, kept.length ? `${kept.length} objects keep: ${kept.map(said).join("; ")}` : `${keptBy(persistTo).filter((o) => !/(^|\/)metadata\.sqlite$/.test(o.file)).length} objects made, none keeps anything`);
  }
} catch (error) {
  check("the check ran to its end", false, hidden(error?.stack ?? error));
  await wait(1500);
  if (watch)
    console.log(
      `now ${Date.now() - watch.started} ms; the relay's connections:\n` +
        watch
          .connections()
          .filter((c) => !c.url?.includes("/pairings/"))
          .map((c) => `  ${c.url?.replace(/[A-Za-z0-9_-]{43}/, "<room>")}: last up ${c.last.up} ms, last down ${c.last.down} ms, closed ${c.closed ? `${c.closed.at} ms by ${c.closed.by}` : "no"}${c.garbled ? ", GARBLED" : ""}`)
          .join("\n"),
    );
} finally {
  clearTimeout(timeout);
  await watch?.close().catch(() => {});
  await tamper?.close().catch(() => {});
  await worker?.close().catch(() => {});
  for (const child of ours) {
    if (child.stop) child.stop();
    else if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  const failed = results.filter((r) => !r.ok).length;
  // A run against a deployed relay leaves nothing behind on this Mac either.
  if (remote && !process.argv[2]) rmSync(temp, { recursive: true, force: true });
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed)
    for (const file of ["mac-a/shell.log", "mac-a/host.log", "computer-b/core.log", "computer-b/host.log", "relay.log"]) {
      const path = join(temp, file);
      if (existsSync(path)) console.log(`\n${path}:\n` + hidden(readFileSync(path, "utf8").split("\n").slice(-30).join("\n")));
    }
  else if (!process.argv[2]) rmSync(temp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
