// Cadrega Connect on one Mac (docs/connect.md, "La prova su un Mac solo"): a second Cadrega
// stands in for the other computer — its own resident core, its own data folder and home,
// its Connect host — and the first one's window reaches it only through the Connect channel,
// carried by a stand-in for the network that records every byte it carries.
//
// Checked: the window's shell and pages talk only to the Connect client's loopback address;
// the other computer's core is reached only by its host; the carrier never sees the token, a
// message, a command or an answer in clear; a chat runs on the other computer from the window;
// a carrier that drops mid-turn, and a window killed mid-turn, cost the turn nothing; a client
// with the wrong pin is refused; and a real window (shielded, never taking the focus) draws
// that chat, in a picture of its own window.
//
//   pnpm build && cargo build --release -p cadrega-shell && node scripts/connect/remote-check.mjs
import { launchShell, launchShellSync } from "../check-shell.mjs";
import { execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection, createServer } from "node:net";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline";

const root = resolve(new URL("../..", import.meta.url).pathname);
const shellBinary = join(root, "target/release/cadrega-shell");
const connect = join(root, "dist/connect/connect.mjs");
for (const [path, how] of [[shellBinary, "cargo build --release -p cadrega-shell"], [join(root, "dist/core/core.mjs"), "pnpm build"], [connect, "pnpm build"]])
  if (!existsSync(path)) {
    console.error(`${path} is missing: ${how}`);
    process.exit(1);
  }
const electron = createRequire(import.meta.url)("electron");
// A short path: Unix socket paths are limited to 104 bytes on macOS.
const temp = mkdtempSync("/tmp/cadrega-connect-");
const picture = process.argv[2] ? resolve(process.argv[2]) : join(temp, "window.png");
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
const ours = new Set();

/** A computer's folders, and an environment that keeps everything of it inside them. */
function computer(name) {
  const dir = join(temp, name);
  const env = { ...process.env, HOME: join(dir, "home"), CADREGA_SHELL_SHIELD: "1", CADREGA_DEMO: "1", CADREGA_USAGE: "0", CADREGA_PULL_REQUESTS: "0", CADREGA_IMPORT: "0", CADREGA_LOGIN_SHELL: "0" };
  for (const [key, sub] of [["CADREGA_ACCOUNTS_DIR", "accounts/codex"], ["CADREGA_CLAUDE_ACCOUNTS_DIR", "accounts/claude"], ["CADREGA_ANTIGRAVITY_DIR", "accounts/antigravity"], ["CADREGA_BOTS_DIR", "bots"], ["CADREGA_CHATS_DIR", "chats"]])
    env[key] = join(dir, sub);
  for (const key of ["ELECTRON_RUN_AS_NODE", "CADREGA_CORE_RESIDENT", "CADREGA_COMPUTER", "CADREGA_DATA_DIR"]) delete env[key];
  for (const sub of ["home", "data", "workspace", "connect"]) mkdirSync(join(dir, sub), { recursive: true });
  return { dir, env, data: join(dir, "data"), workspace: join(dir, "workspace"), identity: join(dir, "connect") };
}
const node = (args, env) => execFileSync(electron, [connect, ...args], { env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8" }).trim();
const fingerprintOf = (text) => /[A-Za-z0-9_-]{43}/.exec(text)?.[0];

/** The network between the two computers, standing in: it carries bytes and keeps them. */
function carrier(target) {
  const sockets = new Set();
  const seen = [];
  let size = 0;
  const keep = (chunk) => {
    if (size < 64 << 20) seen.push(Buffer.from(chunk));
    size += chunk.length;
  };
  const server = createServer((socket) => {
    const far = createConnection(target);
    sockets.add(socket);
    sockets.add(far);
    socket.on("data", (chunk) => (keep(chunk), far.write(chunk)));
    far.on("data", (chunk) => (keep(chunk), socket.write(chunk)));
    const close = () => (socket.destroy(), far.destroy(), sockets.delete(socket), sockets.delete(far));
    socket.on("close", close).on("error", close);
    far.on("close", close).on("error", close);
  });
  return {
    listen: () => new Promise((done) => server.listen(0, "127.0.0.1", () => done(server.address().port))),
    /** Every connection it carries, cut at once: Wi-Fi gone, a laptop asleep. */
    drop: () => sockets.forEach((s) => s.destroy()),
    bytes: () => Buffer.concat(seen),
    get carried() {
      return size;
    },
    close: () => (sockets.forEach((s) => s.destroy()), server.close()),
  };
}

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
/**
 * The first computer's shell, headless, on the Computer named by `file`. `asOpened`: its stderr a
 * pipe, read as «Apri» reads it (apps/desktop/powers.ts), so that once up the window keeps its own log.
 */
function openShell(a, file, args = ["--headless"], extra = {}, asOpened = false) {
  const shell = launchShell(shellBinary, ["--computer", basename(file, ".json"), ...args, "--", "--use-mock-keychain"], {
    env: { CADREGA_SHELL_SHIELD: "1", ...a.env, CADREGA_ROOT: root, CADREGA_DATA_DIR: appData(a), ...extra },
    stdio: ["pipe", "pipe", asOpened ? "pipe" : openSync(join(a.dir, "shell.log"), "a")],
  });
  let heardBeforeUp = "";
  let stderrEnded = false;
  shell.stderr?.setEncoding("utf8").on("data", (text) => (heardBeforeUp += text)).on("end", () => (stderrEnded = true));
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
  return { shell, exit, heard, said: () => heardBeforeUp, stderrEnded: () => stderrEnded };
}

const rpcAt = (core) => async (command) => {
  const response = await fetch(core.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data.result;
};
/** A page's live view of a chat, on the WebSocket of the address it was given. */
function observe(core, conversationId) {
  const heard = [];
  const socket = new WebSocket(`${core.url.replace("http", "ws")}/events?token=${core.token}&conversationId=${conversationId}&client=page-${Date.now()}`);
  const open = new Promise((done, fail) => {
    socket.addEventListener("open", () => done());
    socket.addEventListener("error", () => fail(new Error("the page's socket could not open")));
  });
  socket.addEventListener("message", (message) => {
    const push = JSON.parse(String(message.data));
    if (push.type === "events") heard.push(...push.events);
  });
  return { open, heard, close: () => socket.close() };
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

const timeout = setTimeout(() => {
  console.error("Check timed out");
  for (const child of ours) {
    if (child.stop) child.stop();
    else if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  process.exit(1);
}, 600000);
let net;
try {
  // ---- The other computer: a resident core, and its Connect host beside it.
  const b = computer("computer-b");
  const a = computer("mac-a");
  const bPrint = fingerprintOf(node(["identity", "--dir", b.identity, "--name", "Computer B"], b.env));
  const aPrint = fingerprintOf(node(["identity", "--dir", a.identity, "--name", "Mac A"], a.env));
  check("each computer has its own key", !!bPrint && !!aPrint && bPrint !== aPrint, `B ${bPrint?.slice(0, 8)}…, A ${aPrint?.slice(0, 8)}…`);
  // Pairing comes later: here each side is told the other's fingerprint, as pairing will.
  node(["trust", "--dir", b.identity, "--add", aPrint, "--name", "Mac A"], b.env);
  const core = spawn(electron, [join(root, "dist/core/core.mjs")], {
    env: { ...b.env, ELECTRON_RUN_AS_NODE: "1", CADREGA_CORE_RESIDENT: "1", CADREGA_DATA_DIR: b.data, CADREGA_WORKSPACE: b.workspace },
    stdio: ["ignore", openSync(join(b.dir, "core.log"), "a"), openSync(join(b.dir, "core.log"), "a")],
    detached: true,
  });
  ours.add(core);
  let bCore;
  for (let i = 0; i < 300 && !bCore; i++) {
    await wait(100);
    try {
      const record = JSON.parse(readFileSync(join(b.data, "core.json"), "utf8"));
      if (record.pid === core.pid) bCore = record;
    } catch {}
  }
  check("the other computer's core runs on its own, on its loopback", !!bCore && /^http:\/\/127\.0\.0\.1:\d+$/.test(bCore.url), bCore?.url);
  if (!bCore) throw new Error("no core on B");
  const bPort = Number(new URL(bCore.url).port);
  const hostPortFinder = createServer();
  const hostPort = await new Promise((done) => hostPortFinder.listen(0, "127.0.0.1", () => done(hostPortFinder.address().port)));
  await new Promise((done) => hostPortFinder.close(done));
  const host = spawn(electron, [connect, "host", "--data", b.data, "--identity", b.identity, "--listen", `127.0.0.1:${hostPort}`], {
    env: { ...b.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["ignore", openSync(join(b.dir, "host.log"), "a"), openSync(join(b.dir, "host.log"), "a")],
  });
  ours.add(host);
  for (let i = 0; i < 100 && !peersReady(hostPort); i++) await wait(100);

  // ---- The network between them, and the first computer's Computer file.
  net = carrier({ host: "127.0.0.1", port: hostPort });
  const netPort = await net.listen();
  // Named after the key it pins, 0600: the only Computer files a client reads (docs/connect.md).
  const file = join(pairings(a), `${bPrint}.json`);
  writeFileSync(file, JSON.stringify({ name: "Casa (prova)", remote: `127.0.0.1:${netPort}`, pin: bPrint, identity: a.identity }), { mode: 0o600 });

  // ---- The first computer's window, headless: on the Computer.
  // The command line's gate and the logger's entry, on the release binary (GPT-6.2 Astra's eighth
  // reading, review-tests/eighth-logger-entry.py, and GPT-6.2 Sol's of the bundle). Adapted: the logger
  // takes its key alone now (`--window-log <key>`), so her two-path line is one of the shapes refused.
  const run = (args, input = "") => launchShellSync(shellBinary, args, { env: { ...a.env, CADREGA_ROOT: root, CADREGA_DATA_DIR: appData(a), CADREGA_SHELL_SHIELD: "1" }, input, timeout: 8000, encoding: "utf8" });
  const alternate = join(a.dir, "second", "computers", bPrint);
  mkdirSync(alternate, { recursive: true });
  mkdirSync(join(a.dir, "second", "connect", "computers"), { recursive: true });
  writeFileSync(join(a.dir, "second", "connect", "computers", `${bPrint}.json`), JSON.stringify({ pin: bPrint }), { mode: 0o600 });
  const shapes = [
    ["--window-log", alternate, join(a.dir, "second", "connect", "computers", `${bPrint}.json`)],
    ["--window-log"],
    ["--computer"],
    ["--computer", bPrint, "--window-log", bPrint],
    [`--computer=${bPrint}`],
    ["--headless", "--computer", bPrint],
    ["--window-log", bPrint, "more"],
    ["--computer", "short"],
    ["--computer", bPrint, "--no-such-option"],
    ["--computer", bPrint, "--chat"],
    ["--computer", bPrint, "--shot", "out.png", "not-a-time"],
  ];
  const outcomes = shapes.map((args) => run(args, "ordinary line\n"));
  check(
    "a command line naming --computer or --window-log in any other shape ends with 2 and its reason, starting nothing, writing nothing",
    outcomes.every((r) => r.status === 2 && /nothing opens|does not open/.test(r.stderr)) && !existsSync(join(alternate, "window.log")),
    outcomes.map((r, i) => `${shapes[i].slice(0, 2).join(" ").slice(0, 40)} → ${r.status}`).join("; "),
  );
  // The ninth review's entry cases use a separate app profile, apart from the live test window.
  const refusedData = join(a.dir, "refused");
  const refusedRecords = join(refusedData, "connect", "computers");
  const refusedProfile = join(refusedData, "computers", bPrint);
  mkdirSync(refusedRecords, { recursive: true });
  const refusedEnv = { ...a.env, CADREGA_ROOT: refusedData, CADREGA_DATA_DIR: refusedData, CADREGA_ELECTRON: "/usr/bin/false", CADREGA_SHELL_SHIELD: "1" };
  const refuse = (...args) => launchShellSync(shellBinary, args, { env: { CADREGA_SHELL_SHIELD: "1", ...refusedEnv }, input: "", timeout: 8000, encoding: "utf8" });
  const missing = refuse("--computer", bPrint);
  check("a window with no pairing exits 2 with its reason", missing.status === 2 && /not paired/.test(missing.stderr));

  // Keep stdin open until it exits. A refused logger cannot wait for EOF before saying why.
  const missingLogger = launchShell(shellBinary, ["--window-log", bPrint], { env: { CADREGA_SHELL_SHIELD: "1", ...refusedEnv }, stdio: ["pipe", "pipe", "pipe"] });
  let refusal = "";
  missingLogger.stderr.setEncoding("utf8").on("data", (chunk) => (refusal += chunk));
  const closed = once(missingLogger, "close");
  const result = await Promise.race([closed, wait(4000).then(() => [])]);
  if (result.length === 0) missingLogger.kill("SIGKILL");
  missingLogger.stdin.end();
  await closed;
  check("a logger with no pairing exits 2 with its reason before stdin ends", result[0] === 2 && /^window-log: .*not paired/m.test(refusal));

  writeFileSync(join(refusedRecords, `${bPrint}.json`), JSON.stringify({ pin: bPrint }), { mode: 0o600 });
  const refusedLocks = join(refusedData, "connect", ".locks", "profiles");
  mkdirSync(refusedLocks, { recursive: true, mode: 0o700 });
  mkdirSync(refusedProfile, { recursive: true, mode: 0o700 });
  const marker = join(refusedProfile, "marker");
  writeFileSync(marker, "original");
  // Darwin O_EXLOCK (also used by the existing logger lifetime check below).
  const exclusive = constants.O_RDONLY | 0x20 | constants.O_NONBLOCK;
  const useLock = join(refusedLocks, `${bPrint}.lock`);
  writeFileSync(useLock, "", { mode: 0o600 });
  const heldUse = openSync(useLock, exclusive);
  try {
    const denied = refuse("--computer", bPrint);
    check(
      "an existing profile is untouched when the use lock refuses a window with exit 3",
      denied.status === 3 && /being forgotten/.test(denied.stderr) &&
        readdirSync(refusedProfile).join() === "marker" && readFileSync(marker, "utf8") === "original",
    );
  } finally {
    closeSync(heldUse);
  }

  const instanceLock = join(refusedProfile, "shell.lock");
  writeFileSync(instanceLock, join(refusedData, "offline.sock"), { mode: 0o600 });
  const heldInstance = openSync(instanceLock, exclusive);
  try {
    const stale = refuse("--computer", bPrint);
    check("a stale window handover exits 4", stale.status === 4 && /^instance: .*nothing was brought forward/m.test(stale.stderr));
  } finally {
    closeSync(heldInstance);
  }
  rmSync(instanceLock);
  mkdirSync(instanceLock);
  const broken = refuse("--computer", bPrint, "--headless");
  check(
    "a failed instance claim exits 4 before the window starts a client, helper, or logger",
    broken.status === 4 && /^instance: .*this window does not open/m.test(broken.stderr) &&
      !existsSync(join(refusedProfile, "window.log")),
  );

  const logger = launchShell(shellBinary, ["--window-log", bPrint], { env: { CADREGA_SHELL_SHIELD: "1", ...a.env, CADREGA_ROOT: root, CADREGA_DATA_DIR: appData(a) }, stdio: ["pipe", "pipe", "ignore"] });
  ours.add(logger);
  const answer = await Promise.race([new Promise((done) => createInterface({ input: logger.stdout }).once("line", done)), wait(5000).then(() => "")]);
  const lockFile = join(appData(a), "connect", ".locks", "profiles", `${bPrint}.lock`);
  const takeExclusive = () => {
    try {
      closeSync(openSync(lockFile, constants.O_RDONLY | 0x20 | constants.O_NONBLOCK));
      return true;
    } catch {
      return false;
    }
  };
  const heldWhileItReads = !takeExclusive();
  logger.stdin.end("diagnosis\n");
  const loggerEnd = await Promise.race([new Promise((done) => logger.once("exit", (code) => done(code))), wait(5000).then(() => "timeout")]);
  const loggerFile = join(appData(a), "computers", bPrint, "window.log");
  const loggerSaid = existsSync(loggerFile) ? readFileSync(loggerFile, "utf8") : "";
  check(
    "the logger by its key alone: answers, holds the window's folder until its input ends, writes its log 0600, lets go",
    answer === "cadrega window-log ready" && heldWhileItReads && loggerEnd === 0 && takeExclusive() && loggerSaid.includes("diagnosis") && (statSync(loggerFile).mode & 0o777) === 0o600,
    `answer «${answer}», held ${heldWhileItReads}, ended ${loggerEnd}`,
  );
  let open = openShell(a, file);
  const ready = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  check("the window's shell is up on the Computer", !!ready, ready ? `its address ${ready[1]}` : "no ready");
  if (!ready) throw new Error("no ready");
  const window = { url: ready[1], token: ready[2] };
  check("its address is its own loopback, not the other core's; its token its client's own secret, never the other core's", window.url !== bCore.url && /^http:\/\/127\.0\.0\.1:\d+$/.test(window.url) && ownSecret(window.token, bCore));
  check("a page of the app opens through the channel", !!(await open.heard(/^surface overlay#\d+ ready$/, 60000)));
  // A second «Apri» on the same Computer while its window is open: the door and the hold (shared)
  // let it through, the window's folder is held by the first (its single-instance lock), so it
  // ends at once, with 0, and the first stays (the helper does not take that for a failure).
  const second = openShell(a, file);
  const secondEnd = await Promise.race([second.exit, wait(30000).then(() => ({ code: "timeout" }))]);
  check("a second «Apri» on the same Computer ends at once with 0, its window still up", secondEnd.code === 0 && open.shell.exitCode === null, `ended ${JSON.stringify(secondEnd)}`);

  // A chat on the other computer, from the window's address only.
  const rpc = rpcAt(window);
  // A window on another Mac reaches only that Computer's projects (the folder rule, since 00901787):
  // B's workspace becomes one of B's projects as a person on B makes it, by a chat there.
  await rpcAt(bCore)({ method: "conversation.create", cwd: b.workspace, provider: "demo" });
  const chat = await rpc({ method: "conversation.create", cwd: b.workspace, provider: "demo" });
  const page = observe(window, chat.id);
  await page.open;
  const words = `Ciao dal Mac A ${process.pid}`;
  await rpc({ method: "run.start", conversationId: chat.id, text: words });
  const state = await settled(rpc, chat.id);
  await wait(400);
  const answered = page.heard.some((e) => e.type === "item.delta" || e.type === "item.start");
  check("a chat runs on the other computer from the window, and the page hears it live", state === "completed" && answered, `${state}, ${page.heard.length} events`);
  const peers = peersOf(bPort, bCore.pid);
  check("the other core is reached by its host alone", peers.length > 0 && peers.every((pid) => pid === host.pid), `connections from pids ${peers.join(", ")}; host ${host.pid}`);
  const onB = await textOf(rpcAt(bCore), chat.id);
  check("the chat is in the other computer's data", onB.includes(words) && /diagnostic provider/i.test(onB));
  const carried = net.bytes();
  const leaks = [window.token, words, "conversation.create", "run.start", "diagnostic provider", "Bearer"].filter((text) => carried.includes(Buffer.from(text)));
  check("the network carried only ciphertext: no token, message, command or answer in clear", net.carried > 10000 && leaks.length === 0, `${net.carried} bytes carried; in clear: ${leaks.length ? leaks.join(", ") : "nothing"}`);

  // The network drops mid-turn: the turn goes on there, the window comes back by itself.
  await rpc({ method: "run.start", conversationId: chat.id, text: "attesa 15 2" });
  await wait(2000);
  net.drop();
  let back = false;
  for (let i = 0; i < 150 && !back; i++) {
    await wait(200);
    back = !!(await stateOf(rpc, chat.id).catch(() => undefined));
  }
  const during = await stateOf(rpcAt(bCore), chat.id);
  check("the network cut mid-turn: the window's same address answers again, the turn still running there", back && !!during?.runId);
  check("and the turn ends completed", (await settled(rpc, chat.id)) === "completed");

  // The window killed mid-turn: the other computer goes on; opened again, it finds the turn done.
  await rpc({ method: "run.start", conversationId: chat.id, text: "attesa 12 1" });
  await wait(1500);
  open.shell.kill("SIGKILL");
  await open.exit;
  page.close();
  await wait(3000);
  const alone = await stateOf(rpcAt(bCore), chat.id);
  check("the window killed: the turn goes on on the other computer", !!alone?.runId, alone ? `state ${alone.state}` : "no answer");
  open = openShell(a, file, undefined, undefined, true);
  const again = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  check("opened again, the window reaches the same core, with a new secret of its client's", !!again && ownSecret(again[2], bCore) && again[2] !== window.token);
  const rpc2 = rpcAt({ url: again[1], token: again[2] });
  check("and finds the turn completed", (await settled(rpc2, chat.id)) === "completed");
  open.shell.stdin.end();
  await Promise.race([open.exit, wait(20000)]);
  check("closing the window leaves the other computer's core running", alive(core.pid));
  // That second session was opened as «Apri» opens it (its stderr a pipe): once up, what its shell,
  // helper and client said went to its own log (apps/shell/src/window_log.rs), private and redacted.
  const logFile = join(appData(a), "computers", bPrint, "window.log");
  for (let i = 0; i < 50 && !existsSync(logFile); i++) await wait(100);
  await wait(1000);
  const logged = existsSync(logFile) ? readFileSync(logFile, "utf8") : "";
  const secrets = [window.token, again?.[2], bCore.token, bCore.url, again?.[1]].filter(Boolean);
  check(
    "opened as «Apri» opens it, the window kept its own log: 0600, its helper in it, no token, secret or address",
    /helper: /.test(logged) && (statSync(logFile).mode & 0o777) === 0o600 && !secrets.some((s) => logged.includes(s)) && !/\b(?:wss?|https?):\/\/(?!\[REDACTED\])/.test(logged),
    `${logged.split("\n").length - 1} lines; the opener heard ${open.said().split("\n").length - 1} before it was up`,
  );

  // A bundle that does not take `--window-log` (its logger gone at once, no answer: the test's
  // stand-in, CADREGA_TEST_WINDOW_LOG=exit): the window opened as «Apri» opens it says so once, points
  // that output at /dev/null, and stays up; its opener's pipe reaches its end; nothing crashes.
  const unlogged = openShell(a, file, undefined, { CADREGA_TEST_WINDOW_LOG: "exit" }, true);
  const unloggedReady = await unlogged.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  for (let i = 0; i < 100 && !unlogged.stderrEnded(); i++) await wait(100);
  await wait(3000);
  check(
    "a logger that never answers (a bundle without --window-log): the window stays up, says so once, its opener's pipe ends",
    !!unloggedReady && unlogged.shell.exitCode === null && unlogged.shell.signalCode === null && unlogged.stderrEnded() && (unlogged.said().match(/its logger did not answer/g) ?? []).length === 1,
    `heard before it let go: ${JSON.stringify(unlogged.said().trim().split("\n").slice(-2))}`,
  );
  unlogged.shell.stdin.end();
  await Promise.race([unlogged.exit, wait(20000)]);

  // A client with the wrong pin (a man in the middle, or the wrong computer) is refused.
  mkdirSync(join(a.dir, "wrong"), { recursive: true, mode: 0o700 });
  const wrong = join(a.dir, "wrong", `${aPrint}.json`);
  writeFileSync(wrong, JSON.stringify({ name: "Sbagliato", remote: `127.0.0.1:${netPort}`, pin: aPrint, identity: a.identity }), { mode: 0o600 });
  const refused = await new Promise((done) => {
    const client = spawn(electron, [connect, "client", "--computer", wrong], { env: { ...a.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    client.stdout.on("data", (d) => (out += d));
    const timer = setTimeout(() => (client.kill("SIGKILL"), done({ code: "timeout", out })), 45000);
    client.once("exit", (code) => (clearTimeout(timer), done({ code, out })));
  });
  check("a client that does not find the pinned key is refused, and says no address", refused.code !== 0 && !refused.out.includes("cadrega-core-ready"), `exit ${refused.code}`);

  // ---- A real window, shielded, never the focus: it draws the chat it got from the other computer.
  const shot = openShell(a, file, ["--chat", chat.id, "--shot", picture, "20"], { CADREGA_SHELL_SHIELD: "1", CADREGA_NATIVE_TIMELINE: "1", CADREGA_SHELL_CORE_FILE: join(a.dir, "core.txt") });
  const shotEnd = await Promise.race([shot.exit, wait(120000).then(() => null)]);
  const drawn = existsSync(picture) && statSync(picture).size > 20000;
  check("a real window draws that chat, from the other computer", !!shotEnd && drawn, drawn ? picture : "no picture");
  const told = existsSync(join(a.dir, "core.txt")) ? readFileSync(join(a.dir, "core.txt"), "utf8").split("\n") : [];
  check("and it too was given only its own loopback address", told[0] !== bCore.url && /^http:\/\/127\.0\.0\.1:\d+$/.test(told[0] ?? "") && ownSecret(told[1], bCore));

  // The other computer stops when asked.
  host.kill("SIGTERM");
  core.kill("SIGTERM");
  for (let i = 0; i < 100 && alive(core.pid); i++) await wait(100);
  check("the other computer's core stops when asked", !alive(core.pid));
} catch (error) {
  check("the check ran to its end", false, String(error?.stack ?? error));
} finally {
  clearTimeout(timeout);
  net?.close();
  for (const child of ours) {
    if (child.stop) child.stop();
    else if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed)
    for (const file of ["mac-a/shell.log", "computer-b/core.log", "computer-b/host.log"]) {
      const path = join(temp, file);
      if (existsSync(path)) console.log(`\n${path}:\n` + readFileSync(path, "utf8").split("\n").slice(-30).join("\n"));
    }
  else if (!process.argv[2]) rmSync(temp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}

/** The host listens: a TCP connection to its port is accepted. */
function peersReady(port) {
  try {
    execFileSync("nc", ["-z", "127.0.0.1", String(port)], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
