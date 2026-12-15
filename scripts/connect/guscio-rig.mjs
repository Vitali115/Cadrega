import { launchLoggedShell } from "../check-shell.mjs";
import { CheckProcesses } from "../check-processes.mjs";
// The rig of «one window, every Computer» (scripts/connect/guscio-check.mjs, guscio-pictures.mjs),
// on app-check.mjs's: two throwaway installations, «Portatile» and «Studio» (data folders and homes
// of their own), the relay as the Worker under Cloudflare's local runtime on loopback behind the tap
// that keeps every frame, each installation's road to it through a gate of its own (Studio's gate
// cuts Studio off the relay, the tap still counting what passed), windows shielded and never
// focused, every page driven through the DevTools protocol on loopback, the demo provider only.
// Always the native timeline (CADREGA_NATIVE_TIMELINE=1), the owner's mode, and the reader's life
// said by the shell (CADREGA_SHELL_DEBUG). Each core counts what it was asked (rpc-counter.cjs).
//
// A rig made once can be kept (`--keep`) and used again (`--from <folder>`): pairing is the long
// part, and the pictures need the same two Computers the checks saw.
import { createHash, createHmac } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { startLocalWorker } from "../../services/relay/test/local.mjs";
import { startRelayTap } from "../../services/relay/test/tap.mjs";
import { connectTo, page as pageWith } from "../shell/pill-cdp.mjs";

export const root = resolve(new URL("../..", import.meta.url).pathname);
export const shellBinary = join(root, "target/release/cadrega-shell");
const counter = join(root, "scripts/connect/rpc-counter.cjs");

export function needs() {
  for (const [path, how] of [[shellBinary, "cargo build --release -p cadrega-shell"], [join(root, "dist/core/core.mjs"), "pnpm build"], [join(root, "dist/connect/connect.mjs"), "pnpm build"], [join(root, "services/relay/node_modules/.bin/wrangler"), "pnpm install in services/relay"]])
    if (!existsSync(path)) {
      console.error(`${path} is missing: ${how}`);
      process.exit(1);
    }
}

export const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};

/** A pipe in front of the tap that can be cut: every connection through it ended, and new ones refused, until opened again. */
async function gate(upstream, port = 0) {
  const target = new URL(upstream.replace(/^ws/, "http"));
  const sockets = new Set();
  let cut = false;
  const server = createServer((near) => {
    if (cut) return void near.destroy();
    const far = createConnection({ host: target.hostname, port: Number(target.port) });
    sockets.add(near);
    sockets.add(far);
    near.pipe(far);
    far.pipe(near);
    const end = () => {
      near.destroy();
      far.destroy();
      sockets.delete(near);
      sockets.delete(far);
    };
    near.on("close", end).on("error", end);
    far.on("close", end).on("error", end);
  });
  await new Promise((done, fail) => server.once("error", fail).listen(port, "127.0.0.1", done));
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    port: server.address().port,
    cut: () => {
      cut = true;
      for (const socket of sockets) socket.destroy();
    },
    open: () => void (cut = false),
    close: () => new Promise((done) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => done());
    }),
  };
}

/**
 * The Electron the scene's shells start (`CADREGA_ELECTRON`, a repository's switch): the repository's
 * own, given `--require rpc-counter.cjs` when it runs a core, unchanged for the helper and the broker.
 * Electron takes no NODE_OPTIONS from a process another app started, so the counter goes on the core's
 * own command line.
 */
function counting(temp) {
  const file = join(temp, "electron-counting");
  if (!existsSync(file)) {
    const real = join(root, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
    writeFileSync(file, `#!/bin/sh\ncase "$1" in\n  */dist/core/core.mjs) exec "${real}" --require "${counter}" "$@" ;;\nesac\nexec "${real}" "$@"\n`, { mode: 0o755 });
  }
  return file;
}

export function instrument(r) {
  const { temp } = r;
  const wrapper = join(temp, "electron-review");
  const electron = join(root, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
  const log = join(root, "scripts/connect/rpc-counter.cjs");
  const fault = join(root, "scripts/connect/guscio-faults.cjs");
  writeFileSync(wrapper, `#!/bin/sh\ncase "$1" in\n  */dist/core/core.mjs) exec "${electron}" --require "${log}" --require "${fault}" "$@" ;;\n  */dist/connect/connect.mjs) exec "${electron}" --require "${fault}" "$@" ;;\nesac\nexec "${electron}" "$@"\n`, { mode: 0o755 });
  return (it) => {
    const dir = join(it.dir, "review-faults");
    mkdirSync(dir, { recursive: true });
    Object.assign(it.env, { CADREGA_GUSCIO_FAULTS: dir, CADREGA_ELECTRON: wrapper });
    it.faults = dir;
  };
}
export function faultTrace(it) {
  const file = join(it.faults, "trace.jsonl");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
}

/** An installation: its folders, and an environment that keeps everything of it inside them. */
export function installation(temp, name, label, project) {
  const dir = join(temp, name);
  const workspace = join(dir, "home", project);
  const env = {
    ...process.env,
    HOME: join(dir, "home"),
    CADREGA_ROOT: root,
    CADREGA_DEMO: "1",
    CADREGA_USAGE: "0",
    CADREGA_PULL_REQUESTS: "0",
    CADREGA_IMPORT: "0",
    CADREGA_LOGIN_SHELL: "0",
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_SHELL_DEBUG: "1",
    CADREGA_WORKSPACE: workspace,
    // What its core is asked, counted (rpc-counter.cjs, given to the core alone by `counting`).
    CADREGA_RPC_COUNT: join(dir, "asked"),
    CADREGA_ELECTRON: counting(temp),
  };
  for (const [key, sub] of [["CADREGA_ACCOUNTS_DIR", "accounts/codex"], ["CADREGA_CLAUDE_ACCOUNTS_DIR", "accounts/claude"], ["CADREGA_ANTIGRAVITY_DIR", "accounts/antigravity"], ["CADREGA_BOTS_DIR", "bots"], ["CADREGA_CHATS_DIR", "chats"]])
    env[key] = join(dir, sub);
  for (const key of ["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "CADREGA_CORE_RESIDENT", "CADREGA_COMPUTER", "CADREGA_SHELL_CHECK", "CADREGA_TEST_WIRE"]) delete env[key];
  for (const sub of ["home", "data", "asked"]) mkdirSync(join(dir, sub), { recursive: true });
  mkdirSync(workspace, { recursive: true });
  env.CADREGA_DATA_DIR = join(dir, "data");
  env.CADREGA_SHELL_CORE_FILE = join(dir, "core.txt");
  return { name, label, dir, env, data: join(dir, "data"), workspace, coreFile: join(dir, "core.txt"), runs: 0, processes: new CheckProcesses() };
}

/** The shielded window draws its own frames without coming forward. */
export function framesFor(dir, count) {
  return Array.from({ length: count }, () => `picture ${join(dir, "frame.png")}; wait 3000`).join("; ");
}

/** Warm the Settings surface while its DevTools client starts and pairs the Macs. */
function computerWindow(it, port) {
  start(it, ["--open", "settings:computer", "--input", framesFor(it.dir, 40)], { port });
}


/**
 * One start of an installation's window: the shell with these arguments, its helper given the mock
 * Keychain (and a DevTools port of loopback when `port`), its output to a log of this start alone.
 */
export function start(it, args = [], { port, env = {} } = {}) {
  const run = ++it.runs;
  const log = join(it.dir, `shell-${String(run).padStart(2, "0")}.log`);
  writeFileSync(log, "");
  const child = launchLoggedShell(shellBinary, [...args, "--", "--use-mock-keychain", ...(port ? [`--remote-debugging-port=${port}`] : [])], { ...it.env, ...env }, log);
  const pid = child.pid;
  it.processes.record(pid);
  it.shell = pid;
  it.log = log;
  return { pid, log, run };
}

/** Waits for a line of a start's log (a pattern), at most `ms`; the line, or undefined. */
export async function heard(log, pattern, ms = 60_000, count = 1) {
  const end = Date.now() + ms;
  for (;;) {
    const lines = readFileSync(log, "utf8").split("\n").filter((l) => pattern.test(l));
    if (lines.length >= count) return lines[count - 1];
    if (Date.now() > end) return undefined;
    await wait(250);
  }
}

/** The window closes first so it can shut down its helper and core normally. */
export async function quit(it, ms = 30_000) {
  if (it.shell && it.processes.pids().includes(it.shell)) {
    try {
      it.processes.handle(it.shell).kill("SIGTERM");
    } catch (error) {
      if (it.processes.pids().includes(it.shell)) throw error;
    }
  }
  it.shell = undefined;
  if (await it.processes.waitEmpty(ms)) return true;
  return it.processes.stop();
}

// ---- A core, as a window reaches it (its address and token as the shell wrote them).
export const coreOf = (file) => {
  const [url, token] = readFileSync(file, "utf8").trim().split("\n");
  return { url, token };
};
export const rpcAt = (core) => async (command) => {
  const response = await fetch(core.url + "/rpc", { method: "POST", headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" }, body: JSON.stringify(command), signal: AbortSignal.timeout(15000) });
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data.result;
};
/** The core of an installation's window, once it is up (its core file written by this start). */
export async function coreUp(it, since, ms = 90_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) {
    if (!existsSync(it.coreFile)) continue;
    const core = coreOf(it.coreFile);
    const ok = await rpcAt(core)({ method: "bootstrap" }).then(() => true, () => false);
    if (ok && (!since || core.url !== since.url || core.token !== since.token)) return core;
  }
  throw new Error(`${it.label}'s core did not come up`);
}
export async function settled(rpc, id, ms = 120_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) {
    const found = (await rpc({ method: "bootstrap" }).catch(() => undefined))?.conversations.find((c) => c.id === id);
    if (found && !found.runId) return found.state;
  }
  return "still running";
}
/** Pushes a core makes to a page attached to it: every one kept, to read what it carried. */
export function observe(core, conversationId = "", { leases = false } = {}) {
  const heard = [];
  const socket = new WebSocket(`${core.url.replace("http", "ws")}/events?token=${core.token}&conversationId=${conversationId}&client=scene-${Date.now()}${leases ? "&leases=1" : ""}`);
  const open = new Promise((done, fail) => (socket.addEventListener("open", () => done()), socket.addEventListener("error", () => fail(new Error("the observer's socket could not open")))));
  socket.addEventListener("message", (message) => heard.push(String(message.data)));
  return { open, heard, close: () => socket.close() };
}
/** The bearer's short hash, as rpc-counter.cjs writes it. */
export const short = (bearer) => createHash("sha256").update(bearer).digest("hex").slice(0, 12);
/** A core's remote credential as the core makes it (packages/core/src/connect-proof.ts, remoteCredentialOf). */
export const remoteOf = (token) => createHmac("sha256", token).update("cadrega-connect-remote-credential").digest("hex");
/** What an installation's cores were asked, so far: every line rpc-counter.cjs wrote. */
export function asked(it) {
  const folder = join(it.dir, "asked");
  return readdirSync(folder).filter((f) => f.endsWith(".jsonl")).flatMap((f) => readFileSync(join(folder, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
}

// ---- The page, as a person uses it (app-check.mjs's).
export const view = (p) => p.evaluate("window.cadregaDesktop.computers.view()");
export async function press(p, text, within = "") {
  const at = await p.evaluate(`(() => {
    const scope = ${JSON.stringify(within)} ? document.querySelector(${JSON.stringify(within)}) : document;
    if (!scope) return null;
    const all = [...scope.querySelectorAll('button, [role="button"], [role="switch"]')];
    const words = (e) => (e.textContent ?? "").replace(/\\s+/g, " ").trim();
    const el = all.find((e) => !e.disabled && e.getAttribute("aria-disabled") !== "true" && (words(e) === ${JSON.stringify(text)} || e.getAttribute("aria-label") === ${JSON.stringify(text)} || [...e.querySelectorAll("span")].some((s) => words(s) === ${JSON.stringify(text)})));
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (!at) throw new Error(`nothing to press called «${text}»`);
  await p.click(at.x, at.y);
}
export async function until(p, expression, ms = 30_000, what = expression) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await p.evaluate(expression).catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`the page never showed ${what}`);
    await wait(250);
  }
}
export async function type(p, selector, text, enter = true) {
  await p.evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "center" }), true`);
  await wait(300);
  const at = await p.centre(selector);
  if (!at) throw new Error(`no field ${selector}`);
  await p.click(at.x, at.y);
  await p.evaluate(`document.querySelector(${JSON.stringify(selector)}).select?.()`);
  await p.send("Input.insertText", { text });
  if (enter) {
    await p.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
    await p.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
  }
}
async function reachable(p, on) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await p.evaluate(`document.querySelector('[role="switch"][aria-label="Raggiungibile"]')?.scrollIntoView({ block: "center" }), true`);
    await wait(300);
    const at = await p.centre('[role="switch"][aria-label="Raggiungibile"]');
    if (!at) throw new Error("no switch «Raggiungibile»");
    await p.click(at.x, at.y);
    const done = await until(p, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.reachable === ${on})`, 5000, "the switch").catch(() => false);
    if (done) return;
  }
  throw new Error(`the switch «Raggiungibile» did not go ${on ? "on" : "off"}`);
}
/**
 * The window's Settings › Computer page: the shell opens `--open` three seconds after it starts, and
 * a helper slower than that misses it; then the window's own page asks the shell for it.
 */
export async function computerPage(port, ms = 120_000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return await pageWith(port, ".cp-mac", 5_000);
    } catch (error) {
      if (Date.now() > end) throw error;
    }
    const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []);
    for (const target of list.filter((t) => t.type === "page")) {
      const p = connectTo(target.webSocketDebuggerUrl);
      const asked = await p.evaluate(`window.cadregaDesktop?.shell?.request ? window.cadregaDesktop.shell.request({ action: "settings.open", section: "computer" }).then(() => true, () => false) : false`).catch(() => false);
      p.close();
      if (asked) break;
    }
  }
}

/** A free port of loopback (the OS's choice, let go at once). */
export async function freePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function makeReachable(page, name, url) {
  await type(page, ".cp-name-field", name);
  await until(page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.name === ${JSON.stringify(name)})`, 10_000, `${name}'s name saved`);
  await press(page, "Avanzate");
  await type(page, ".cp-bridge-field", url);
  await until(page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.bridge === ${JSON.stringify(url)})`, 10_000, `${name}'s bridge saved`);
  await reachable(page, true);
  await until(page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.state === "reachable")`, 60_000, `«Pronto» on ${name}`);
}

async function pairOnPages(local, remote, name) {
  await press(remote, "Abbina un computer");
  const code = (await until(remote, `document.querySelector(".cp-code")?.getAttribute("aria-label")`, 30_000, "the code")).replace(/^Il codice: /, "").replace(/ /g, "");
  await press(local, "Aggiungi");
  await type(local, ".cp-code-input", code);
  await until(remote, `!!document.querySelector(".cp-words")`, 30_000, "the words on Studio");
  await until(local, `!!document.querySelector(".cp-words")`, 30_000, "the words on Portatile");
  for (let i = 0; i < 4; i++) {
    const next = await local.centre(".cp-word.is-next");
    if (next) await local.click(next.x, next.y);
  }
  await press(local, "Coincidono");
  await press(remote, "Coincidono");
  await until(local, `document.body.innerText.includes(${JSON.stringify(`Apri ${name}`)})`, 30_000, `«Apri ${name}» on Portatile`);
  await press(remote, "Fine").catch(() => {});
  await press(local, "Fine").catch(() => {});
}

/** Pair a third installation to Portatile through the same Settings pages as the first. */
export async function addComputer(scene, name, label, project) {
  const computer = installation(scene.temp, name, label, project);
  const road = await gate(scene.tap.url);
  scene.installations.push(computer);
  scene.gates[name] = road;
  const [localPort, remotePort] = await Promise.all([freePort(), freePort()]);
  const pairings = join(scene.a.data, "connect", "computers");
  const before = new Set(readdirSync(pairings));
  let local, remote;
  try {
    computerWindow(computer, remotePort);
    remote = await computerPage(remotePort);
    await makeReachable(remote, label, road.url);
    computerWindow(scene.a, localPort);
    local = await computerPage(localPort);
    await pairOnPages(local, remote, label);
    const added = readdirSync(pairings).filter((file) => file.endsWith(".json") && !before.has(file));
    if (added.length !== 1) throw new Error(`expected one new pairing for ${label}, got ${added.length}`);
    return { computer, pin: added[0].replace(/\.json$/, "") };
  } finally {
    local?.close();
    remote?.close();
    await Promise.all([quit(scene.a), quit(computer)]);
  }
}

/**
 * The rig: made new in a folder of its own, or taken again from one kept (`from`). Made new, Studio
 * is made reachable from its page and given two chats of the demo provider in its project, Portatile
 * one in its own, and Portatile pairs with Studio from its page as a person does. Both windows are
 * closed at the end: every check starts the windows it needs.
 */
export async function rig({ from, say = console.log } = {}) {
  const temp = from ? resolve(from) : mkdtempSync("/tmp/cadrega-guscio-");
  const saved = from && existsSync(join(temp, "rig.json")) ? JSON.parse(readFileSync(join(temp, "rig.json"), "utf8")) : undefined;
  const a = installation(temp, "portatile", "Portatile", "bottega");
  const b = installation(temp, "studio", "Studio", "orto");
  for (const it of [a, b]) it.runs = readdirSync(it.dir).filter((f) => /^shell-\d+\.log$/.test(f)).length;
  const worker = await startLocalWorker({ persistTo: join(temp, "relay-state"), home: join(temp, "wrangler-home"), log: join(temp, "relay.log"), module: readFileSync(join(root, "services/relay/deploy/worker.js"), "utf8") });
  const tap = await startRelayTap({ upstream: worker.url });
  const gates = { a: await gate(tap.url, saved?.ports.a), b: await gate(tap.url, saved?.ports.b) };
  const it = { temp, a, b, worker, tap, gates, installations: [a, b], chats: saved?.chats, pin: saved?.pin };
  it.remaining = () => it.installations.flatMap((one) => one.processes.pids());
  it.close = async () => {
    for (const one of it.installations) await quit(one, 10_000);
    const bounded = (work) => Promise.race([Promise.resolve(work).catch(() => {}), wait(8000)]);
    for (const g of Object.values(gates)) await bounded(g.close());
    await bounded(tap.close());
    await bounded(worker.close());
  };
  if (saved) {
    say(`  the rig of ${temp}, taken again: Studio paired as ${saved.pin.slice(0, 8)}…`);
    return it;
  }

  try {
    // ---- Studio, reachable from its page, with two chats.
    const pb = await freePort();
    computerWindow(b, pb);
    b.page = await computerPage(pb);
    await makeReachable(b.page, b.label, gates.b.url);
    const coreB = coreOf(b.coreFile);
    const chats = { studio: [], portatile: [] };
    for (const [title, text] of [["Rifare il menu del sito", "Proponi un menu più semplice per il sito dell'orto"], ["Controllare le prenotazioni", "Controlla le prenotazioni di sabato"]]) {
      const chat = await rpcAt(coreB)({ method: "conversation.create", cwd: b.workspace, provider: "demo" });
      await rpcAt(coreB)({ method: "run.start", conversationId: chat.id, text });
      await settled(rpcAt(coreB), chat.id);
      await rpcAt(coreB)({ method: "conversation.rename", conversationId: chat.id, title });
      chats.studio.push({ id: chat.id, title });
    }

    // ---- Portatile pairs from its page, and has a chat of its own.
    const pa = await freePort();
    computerWindow(a, pa);
    a.page = await computerPage(pa);
    await type(a.page, ".cp-name-field", a.label);
    await until(a.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.name === ${JSON.stringify(a.label)})`, 10_000, "Portatile's name saved");
    await press(a.page, "Avanzate");
    await type(a.page, ".cp-bridge-field", gates.a.url);
    await until(a.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.bridge === ${JSON.stringify(gates.a.url)})`, 10_000, "Portatile's bridge saved");
    await pairOnPages(a.page, b.page, b.label);
    const coreA = coreOf(a.coreFile);
    const own = await rpcAt(coreA)({ method: "conversation.create", cwd: a.workspace, provider: "demo" });
    await rpcAt(coreA)({ method: "run.start", conversationId: own.id, text: "Scrivi la bozza della newsletter di novembre" });
    await settled(rpcAt(coreA), own.id);
    await rpcAt(coreA)({ method: "conversation.rename", conversationId: own.id, title: "Bozza della newsletter" });
    chats.portatile.push({ id: own.id, title: "Bozza della newsletter" });
    const pin = readdirSync(join(a.data, "connect", "computers")).find((f) => f.endsWith(".json"))?.replace(/\.json$/, "");
    if (!pin) throw new Error("Portatile kept no pairing");
    for (const one of [a, b]) {
      one.page?.close();
      one.page = undefined;
      await quit(one);
    }
    Object.assign(it, { chats, pin });
    writeFileSync(join(temp, "rig.json"), JSON.stringify({ ports: { a: gates.a.port, b: gates.b.port }, chats, pin }, null, 2));
    say(`  rig made in ${temp}: Studio paired as ${pin.slice(0, 8)}…, ${chats.studio.length} chats there, ${chats.portatile.length} here`);
    return it;
  } catch (error) {
    a.page?.close();
    b.page?.close();
    await it.close();
    throw error;
  }
}
