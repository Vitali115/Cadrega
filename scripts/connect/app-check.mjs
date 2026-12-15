import { checkFailure, createCheckData, launchCheckNode, launchLoggedShell, untilCheckFailure } from "../check-shell.mjs";
import { controlCheck } from "../check-control.mjs";
import { CheckProcesses } from "../check-processes.mjs";
// Cadrega Connect from the app, on one Mac (docs/connect.md, «Il Computer dall'app»): two throwaway
// installations, A («Portatile») and B («Studio»), each its own data folder and home, and the relay
// as the Worker under Cloudflare's local runtime on loopback, behind a tap that keeps every frame.
// Everything a person does is done in the real Settings › Computer page of each one's window
// (shielded: no focus, nothing of the person's screen), through the DevTools protocol on loopback:
// real presses on the page's own buttons, its own fields typed into.
//
// The scene: B made reachable from its page (the bridge's address, the switch; no restart); A
// pairs from its page (the code B shows, typed as a person types it, the four words, both answers,
// the names); A opens B (a window of its own, named) and starts a streaming chat there; B's core
// (the one B's window shows) has it; off on B ends its host at once and on brings it back, with no
// restart; «Rimuovi» on B cuts A at once; last, Cadrega quit on B: nothing of B answers A, and no
// process of B is left.
// Measured, not improved: the frames the relay was given on each socket, idle for a minute with a
// window open and during one turn, their bytes, and the time to the first live text.
//
//   pnpm build && cargo build --release -p cadrega-shell && node scripts/connect/app-check.mjs [pictures folder]
//
// `--schede` (the audit's S1-schede) adds, once A's window on B has run its chat, the browser tabs
// of a Computer (docs/connect.md, «Le schede del browser di un Computer»; the night of 2026-11-21):
// a page in B's browser, in a tab of the chat both windows have in front; A's window says where it
// is and opens no copy, nobody rewrites B's tabs, no surface is opened in a burst; A's window
// closed and opened again finds the tab; and the window lives with its logger stopped while it
// writes more than the pipe between them holds. No process of a new kind: the page is served by
// this script itself, on loopback. A's window on B takes no check input (powers.ts gives it the
// door's one argument), so it is not pictured: what it showed is read from its own log.
// The page is loaded once, by B's browser: in a window on another Computer the browser's panel
// never opens a page on this Mac (apps/desktop/computer.ts: the power `browser` is refused), so
// a second load, or a page that is not among B's helper's own, fails the scene.
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { freePort, startLocalWorker } from "../../services/relay/test/local.mjs";
import { startRelayTap } from "../../services/relay/test/tap.mjs";
import { connectTo, page as pageWith } from "../shell/pill-cdp.mjs";

const wait = (ms) => sleep(ms, undefined, { signal: checkFailure });
const root = resolve(new URL("../..", import.meta.url).pathname);
const shellBinary = join(root, "target/release/cadrega-shell");
for (const [path, how] of [[shellBinary, "cargo build --release -p cadrega-shell"], [join(root, "dist/core/core.mjs"), "pnpm build"], [join(root, "dist/connect/connect.mjs"), "pnpm build"], [join(root, "services/relay/node_modules/.bin/wrangler"), "pnpm install in services/relay"]])
  if (!existsSync(path)) {
    console.error(`${path} is missing: ${how}`);
    process.exit(1);
  }
createRequire(import.meta.url)("electron");
// A short path: Unix socket paths are limited to 104 bytes on macOS.
const temp = mkdtempSync(join(tmpdir(), "cadrega-app-check-"));
const tabsScene = process.argv.includes("--schede");
const picturesGiven = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
const pictures = picturesGiven ? resolve(picturesGiven) : join(temp, "pictures");
mkdirSync(pictures, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
/** An installation: its folders, and an environment that keeps everything of it inside them. */
function installation(name, label) {
  const dir = join(temp, name);
  const env = { ...process.env, HOME: join(dir, "home"), CADREGA_ROOT: root, CADREGA_DEMO: "1", CADREGA_USAGE: "0", CADREGA_PULL_REQUESTS: "0", CADREGA_IMPORT: "0", CADREGA_LOGIN_SHELL: "0", CADREGA_SHELL_SHIELD: "1", CADREGA_WORKSPACE: join(dir, "workspace") };
  // This scene keeps its pages live even when the native window is below the desktop.
  // The paired shell inherits this setting from the helper that opens it.
  env.CADREGA_SHELL_SEEN = "1";
  for (const [key, sub] of [["CADREGA_ACCOUNTS_DIR", "accounts/codex"], ["CADREGA_CLAUDE_ACCOUNTS_DIR", "accounts/claude"], ["CADREGA_ANTIGRAVITY_DIR", "accounts/antigravity"], ["CADREGA_BOTS_DIR", "bots"], ["CADREGA_CHATS_DIR", "chats"]])
    env[key] = join(dir, sub);
  for (const key of ["ELECTRON_RUN_AS_NODE", "CADREGA_CORE_RESIDENT", "CADREGA_COMPUTER", "CADREGA_SHELL_CHECK"]) delete env[key];
  for (const sub of ["home", "workspace"]) mkdirSync(join(dir, sub), { recursive: true });
  const data = createCheckData(dir);
  env.CADREGA_DATA_DIR = data;
  env.CADREGA_SHELL_CORE_FILE = join(dir, "core.txt");
  return { name, label, dir, env, data, workspace: join(dir, "workspace"), coreFile: join(dir, "core.txt"), processes: new CheckProcesses() };
}

/** Its window: the shell, on Settings › Computer, its pages reachable on a DevTools port of loopback. */
async function openWindow(it, input = []) {
  // The shell opens `--open` once, three seconds after it starts: a window whose helper took
  // longer (a Mac under load) never shows Settings, and its host page may not ask for it. Such a
  // window is closed (SIGTERM, the person's quit) and opened again, at most three times, said.
  for (let attempt = 1; ; attempt++) {
    checkFailure.throwIfAborted();
    // A port of its own each time it is opened.
    it.port = await freePort();
    it.control = join(it.dir, `control-${Date.now()}.txt`);
    it.env.CADREGA_SHELL_SHIELD_CONTROL = it.control;
    const child = launchLoggedShell(shellBinary, ["--open", "settings:computer", ...input, "--", "--use-mock-keychain", `--remote-debugging-port=${it.port}`], it.env, join(it.dir, "shell.log"));
    const shell = child.pid;
    it.processes.record(child);
    it.child = child;
    it.shell = shell;
    try {
      it.page = await pageWith(it.port, ".cp-mac", 90_000, checkFailure);
      console.log("  " + it.label + ": Settings › Computer rendered");
      return it.page;
    } catch (error) {
      checkFailure.throwIfAborted();
      if (attempt >= 3) throw error;
      console.log(`  ${it.label}'s window did not show Settings › Computer (attempt ${attempt}): closed and opened again`);
      await it.processes.stop();
    }
  }
}
/**
 * The window's Settings › Computer page. The shell opens `--open` once, three seconds after it
 * starts: a helper slower than that to start (a Mac under load) misses it, and so may a helper
 * started again. Then the window's own page asks the shell for it (`settings.open`, as the
 * catalog's surface does), and the wait goes on.
 */
async function computerPage(port, ms = 120_000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return await pageWith(port, ".cp-mac", 5_000, checkFailure);
    } catch (error) {
      checkFailure.throwIfAborted();
      if (Date.now() > end) throw error;
    }
    // Every page of the window is asked; the host page is refused («Untrusted shell request»), a
    // surface's page (a chat's) opens it.
    const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: checkFailure }).then((r) => r.json()).catch(() => []);
    for (const target of list.filter((t) => t.type === "page")) {
      const p = connectTo(target.webSocketDebuggerUrl);
      const asked = await p.evaluate(`window.cadregaDesktop?.shell?.request ? window.cadregaDesktop.shell.request({ action: "settings.open", section: "computer" }).then(() => true, () => false) : false`).catch(() => false);
      p.close();
      if (asked) break;
    }
  }
}
/** The pid holding a file open (the shell's instance lock: the shell of a data folder, whoever started it). */
function holderOf(file) {
  try {
    return Number(execFileSync("lsof", ["-t", file], { encoding: "utf8" }).trim().split("\n")[0]) || undefined;
  } catch {
    return undefined;
  }
}

// ---- The page, as a person uses it.
const view = (p) => p.evaluate("window.cadregaDesktop.computers.view()");
/** The centre of the first button, switch or tile whose words (or label) are `text`. */
async function press(p, text, within = "") {
  const at = await p.evaluate(`(() => {
    const scope = ${JSON.stringify(within)} ? document.querySelector(${JSON.stringify(within)}) : document;
    if (!scope) return null;
    const all = [...scope.querySelectorAll('button, [role="button"], [role="switch"]')];
    const words = (e) => (e.textContent ?? "").replace(/\\s+/g, " ").trim();
    // Its words, its label, or one of its own lines (a fold's title over its hint, a tile's name over its line).
    const el = all.find((e) => !e.disabled && e.getAttribute("aria-disabled") !== "true" && (words(e) === ${JSON.stringify(text)} || e.getAttribute("aria-label") === ${JSON.stringify(text)} || [...e.querySelectorAll("span")].some((s) => words(s) === ${JSON.stringify(text)})));
    if (!el) return null;
    el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (!at) throw new Error(`nothing to press called «${text}»`);
  await p.click(at.x, at.y);
}
/** A confirmation: its dialog (Settings' own sheet, `form.st-dialog`: Settings itself is a role="dialog") opened by `open`, given time to come in, then its button pressed. */
async function confirm(p, open, action) {
  await press(p, open);
  await until(p, `!!document.querySelector("form.st-dialog")`, 5000, "the confirmation");
  await wait(600);
  await press(p, action, "form.st-dialog");
}
/** The switch «Raggiungibile» pressed until the helper has it as asked (a press that lands on a drawing in change is pressed again once). */
async function turn_(p, on) {
  for (let attempt = 0; attempt < 2; attempt++) {
    checkFailure.throwIfAborted();
    // The page is longer than the window (the projects' group): the switch brought into view first.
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
/** Types into a field, as the keyboard would (each character an input event), then Return. */
async function type(p, selector, text, enter = true) {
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
/** Waits for the page to show something (a value its script returns truthy). */
async function until(p, expression, ms = 30_000, what = expression) {
  const end = Date.now() + ms;
  for (;;) {
    checkFailure.throwIfAborted();
    const value = await p.evaluate(expression).catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`the page never showed ${what}`);
    await wait(250);
  }
}
const shown = (text) => `document.body.innerText.includes(${JSON.stringify(text)})`;
let shot = 0;
async function picture(it, name) {
  const file = join(pictures, `${String(++shot).padStart(2, "0")}-${it.name}-${name}.png`);
  writeFileSync(file, await it.page.picture());
  return file;
}

// ---- A core, as a window reaches it (its address and token as the shell wrote them).
const coreOf = (file) => {
  const [url, token] = readFileSync(file, "utf8").trim().split("\n");
  return { url, token };
};
const rpcAt = (core) => async (command) => {
  const response = await fetch(core.url + "/rpc", { method: "POST", headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" }, body: JSON.stringify(command), signal: AbortSignal.any([checkFailure, AbortSignal.timeout(15000)]) });
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data.result;
};
function observe(core, conversationId) {
  const heard = [];
  const socket = new WebSocket(`${core.url.replace("http", "ws")}/events?token=${core.token}&conversationId=${conversationId}&client=page-${Date.now()}`);
  const open = new Promise((done, fail) => (socket.addEventListener("open", () => done()), socket.addEventListener("error", () => fail(new Error("the page's socket could not open")))));
  socket.addEventListener("message", (message) => {
    const push = JSON.parse(String(message.data));
    if (push.type === "events") for (const e of push.events) heard.push({ at: performance.now(), e });
  });
  return { open, heard, close: () => socket.close() };
}
async function settled(rpc, id, ms = 120_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) {
    const found = (await rpc({ method: "bootstrap" }).catch(() => undefined))?.conversations.find((c) => c.id === id);
    if (found && !found.runId) return found.state;
  }
  return "still running";
}
/** One turn from a window: its first live text, its end. */
async function turn(core, cwd, text) {
  const rpc = rpcAt(core);
  const chat = await rpc({ method: "conversation.create", cwd, provider: "demo" });
  const page = observe(core, chat.id);
  await page.open;
  const asked = performance.now();
  await rpc({ method: "run.start", conversationId: chat.id, text });
  const state = await settled(rpc, chat.id);
  await wait(300);
  page.close();
  // The first text of the agent's own the page hears: a piece of a reply (item.delta), or an item
  // that is not the person's message coming with its text.
  const answers = new Set(page.heard.filter(({ e }) => e.type === "item.start" && e.item?.kind !== "user").map(({ e }) => e.item.id));
  const live = page.heard.find(
    ({ e }) => ((e.type === "item.delta" || e.type === "item.part") && answers.has(e.itemId) && e.text) || (e.type === "item.start" && e.item?.kind !== "user" && e.item?.text) || (e.type === "item.update" && answers.has(e.itemId) && e.patch?.text),
  );
  const kinds = [...new Set(page.heard.map(({ e }) => e.type))].join(", ");
  return { chat: chat.id, state, events: page.heard.length, kinds, firstText: live ? Math.round(live.at - asked) : undefined, done: Math.round(performance.now() - asked) };
}

/** The relay's frames so far, per socket: which side, which way, how many and how many bytes. */
function frames(tap) {
  return tap.connections().filter((c) => c.status === "101").map((c) => ({
    url: c.url.replace(/[A-Za-z0-9_-]{16,}/g, "…"),
    up: c.up.length,
    down: c.down.length,
    upBytes: c.up.reduce((n, f) => n + f.data.length, 0),
    downBytes: c.down.reduce((n, f) => n + f.data.length, 0),
    open: !c.closed,
  }));
}
const since = (before, after) => after.map((c, i) => ({ ...c, up: c.up - (before[i]?.up ?? 0), down: c.down - (before[i]?.down ?? 0), upBytes: c.upBytes - (before[i]?.upBytes ?? 0), downBytes: c.downBytes - (before[i]?.downBytes ?? 0) }));
const said = (list) => list.filter((c) => c.open && (c.up || c.down)).map((c) => `${c.url}: in ${c.up} (${c.upBytes} B), out ${c.down} (${c.downBytes} B)`).join("; ") || "none";

const commandOf = (pid) => spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
const parentOf = (pid) => Number(spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim());
let worker, tap;
const a = installation("portatile", "Portatile");
const b = installation("studio", "Studio");

// ---- S1-schede: the browser tabs of a Computer, from a window on it.
/** What A's windows on B have said: their logs, the older copy first (`<data>/computers/<key>/window.log`). */
function windowLogs() {
  const computers = join(a.data, "computers");
  if (!existsSync(computers)) return "";
  const read = (file) => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return "";
    }
  };
  return readdirSync(computers).filter((name) => /^[A-Za-z0-9_-]{43}$/.test(name)).map((name) => read(join(computers, name, "window.log.1")) + read(join(computers, name, "window.log"))).join("");
}
/** The brake's line (apps/shell/src/surfaces.rs `may_open`): a surface opened again and again. In a scene nobody presses a key: it is never the person's doing. */
const BURST = /was opened \d+ times in/;
/** The surface trace's openings and closings of tabs, if a trace was written. */
const tabTurns = (text) => text.split("\n").filter((line) => /tab:/.test(line) && /\b(Opened|Closed)\b/.test(line)).length;
const AWAY = "is a page of the other Computer's browser";
/** A's window on B (the shell «Apri» started, in A's own process group) and its logger. */
const windowShells = () => a.processes.pids().filter((pid) => / --computer [A-Za-z0-9_-]{43}( |$)/.test(commandOf(pid)));
const windowLoggers = () => a.processes.pids().filter((pid) => / --window-log [A-Za-z0-9_-]{43}( |$)/.test(commandOf(pid)));
async function eventually(test, ms, step = 250) {
  for (const end = Date.now() + ms; ; await wait(step)) {
    const value = await test();
    if (value || Date.now() > end) return value;
  }
}
/**
 * The steps of `--schede`. `windowCore`: A's window on B; returns the core of the window opened
 * again, which the rest of the scene goes on with.
 */
async function browserTabs(windowCore, bCore, ownCore) {
  const evidence = { started: new Date().toISOString() };
  const rpcB = rpcAt(bCore);
  // The page, served here: nothing of the internet, and every load of it is counted.
  let loads = 0;
  const server = createServer((request, response) => {
    const page = request.url === "/";
    if (page) loads++;
    response.writeHead(page ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" });
    response.end(page ? "<!doctype html><title>Scheda di prova</title><p>Una pagina nel browser di Studio.</p>" : "");
  });
  await new Promise((done, fail) => (server.once("error", fail), server.listen(0, "127.0.0.1", done)));
  // It serves until the scene ends: B's helper, started again later in the scene, opens the page again.
  server.unref();
  const address = `http://127.0.0.1:${server.address().port}/`;
  try {
    // ---- On B, a browser tab with a page, in the new chat's panel: the chat B's window and A's
    // window on B both have in front. Made as a tab that remembers its address is (a restart
    // leaves such tabs): the workspace names the tab and where its page was, and B's own shell
    // opens the page in B's browser, whose helper then publishes it. Nothing here stands in for
    // B's browser after that: the page is real, and loaded from this script.
    const before = await rpcB({ method: "workspace.get" });
    const tab = randomUUID();
    const home = before.workspace.browserHome ?? randomUUID();
    await rpcB({
      method: "workspace.apply",
      ops: [
        { type: "tab.new", owner: "new", id: tab },
        { type: "browser.own", tabId: tab, conversationId: home, home: true },
        { type: "browser.sync", scope: "new", first: false, pages: [{ id: tab, conversationId: home, url: address, title: "Scheda di prova" }] },
      ],
    });
    const tabsOf = async (rpc) => (await rpc({ method: "workspace.get" })).workspace.tabs.filter((t) => t.id === tab || t.browser?.tabId === tab);
    const one = (tabs) => tabs.length === 1 && tabs[0].id === tab && tabs[0].browser?.tabId === tab && tabs[0].browser?.url === address;
    const opened = await eventually(() => loads > 0, 60_000);
    // Whose browser loaded it: the page must be one of B's helper's own (its DevTools list, on
    // B's port). One load says a browser opened it; this says it was B's.
    const ofB = async () => (await fetch(`http://127.0.0.1:${b.port}/json/list`, { signal: checkFailure }).then((r) => r.json()).catch(() => [])).some((t) => typeof t.url === "string" && t.url.startsWith(address));
    const targetOfB = !!opened && !!(await eventually(ofB, 15_000));
    evidence.opened = { loads, targetOfB };
    check("schede: B's own browser opened the tab's page (loaded once from the scene's server, and among B's helper's pages)", !!opened && loads === 1 && targetOfB, `${loads} load(s); among B's helper's pages: ${targetOfB}`);
    const said = await eventually(() => windowLogs().includes(AWAY), 60_000);
    const onB = await tabsOf(rpcB);
    const throughA = await tabsOf(rpcAt(windowCore));
    check("schede: B's workspace has the tab once, with B's page, and A's window reads the same", one(onB) && one(throughA), JSON.stringify({ onB, throughA }));
    check("schede: A's window says the page is in the other Computer's browser (its log), and no copy was opened anywhere", !!said && loads === 1, `${loads} load(s)`);
    // ---- Left alone: nobody rewrites B's tabs, nothing is closed and opened in turn.
    const quietFrom = await rpcB({ method: "workspace.get" });
    await wait(8000);
    const quietTo = await rpcB({ method: "workspace.get" });
    const log = windowLogs();
    evidence.quiet = { revisions: [quietFrom.revision, quietTo.revision], loads, burst: BURST.test(log), tabTurns: tabTurns(log) };
    check(
      "schede: eight seconds with A's window open: B's tabs as they were, no surface closed and opened in turn, none «opened 6 times»",
      JSON.stringify(quietFrom.workspace.tabs) === JSON.stringify(quietTo.workspace.tabs) && one(await tabsOf(rpcB)) && loads === 1 && !BURST.test(log) && tabTurns(log) < 12,
      `workspace revision ${quietFrom.revision} → ${quietTo.revision}; ${tabTurns(log)} openings and closings of tabs in the window's log`,
    );

    // ---- The fall of 2026-11-21: the window wrote to a pipe nobody was reading fast enough, and
    // ended on the write. Its logger (a process of this scene's: the window's own, in A's group)
    // is stopped; the workspace is changed again and again from A's window, each change a frame
    // of the window, each frame a line of its own (CADREGA_SHELL_DEBUG, set for this scene);
    // the window must live, answer, and go on saying what it does once the logger is let go.
    //
    // On the FIRST window, which is then closed and opened again (below): a helper that has
    // lived through this keeps running, but what its native shield says no longer reaches the
    // log. Those lines go through C's stderr, and after one write refused by the full pipe
    // none of them arrives again (seen in the first two runs: the helper's quarter-second
    // samples stop for good at this step, and so would the reason of a later refusal: the run
    // of 2026-11-21 08:08 ended on a helper's exit 79 with no reason said, for this). The rest
    // of the scene runs on a window opened after it, whose helper has its whole voice.
    //
    // What this proves: the window lives and answers through 1,500 changes with nobody reading
    // what it writes, and writes again after; and that the pipe held data meanwhile (what the
    // log grows by once the logger goes on: 8 KiB at least).
    // What it does not prove: that a write of the shell's was refused (EAGAIN), which is what
    // ended the window that night. How much the shell tried to write is not known here, so a
    // pipe that held everything it was given looks the same. That a refused write does not end
    // the shell is proved elsewhere, without a window: the print macros are shadowed and the
    // rule reads the sources (apps/shell/src/say.rs), and the one print of the registry GPUI
    // reaches was measured on a full non-blocking pipe (GPT-6.2 Astra's probe, second reading).
    const [shell] = windowShells();
    const loggers = windowLoggers();
    if (!shell || loggers.length !== 1) throw new Error(`A's window on B: wanted one shell and one logger, found shell ${shell ?? "none"}, loggers ${loggers.join(",") || "none"}`);
    const width = before.workspace.width;
    const change = (n) => rpcAt(windowCore)({ method: "workspace.apply", ops: [{ type: "width.set", width: width + 1 + (n % 2) }] });
    await wait(1500);
    const sizeBefore = windowLogs().length;
    let changes = 0, alive = true, answered = false, sizeHeld, sizeLet, sizeAfter;
    process.kill(loggers[0], "SIGSTOP");
    try {
      for (; changes < 1500 && alive; changes++) {
        await change(changes);
        if (changes % 100 === 99) alive = windowShells().includes(shell);
      }
      await wait(1000);
      sizeHeld = windowLogs().length;
      alive = windowShells().includes(shell);
      answered = await rpcAt(windowCore)({ method: "bootstrap" }).then(() => true, () => false);
    } finally {
      process.kill(loggers[0], "SIGCONT");
    }
    await wait(2500);
    sizeLet = windowLogs().length;
    for (let n = 0; n < 6; n++) await change(n);
    await wait(2500);
    sizeAfter = windowLogs().length;
    await rpcAt(windowCore)({ method: "workspace.apply", ops: [{ type: "width.set", width }] });
    const still = windowShells().includes(shell);
    evidence.fall = { changes, alive, answered, still, wroteWhileStopped: sizeHeld - sizeBefore, heldByThePipe: sizeLet - sizeHeld, saidAfter: sizeAfter - sizeLet };
    check(
      "schede: the window's logger stopped while the window writes a line a frame: the window lives and answers, the pipe was holding what it could, and once the logger goes on the window still says what it does",
      alive && answered && still && sizeLet - sizeHeld >= 8192 && sizeAfter > sizeLet,
      `${changes} changes; the log grew ${sizeHeld - sizeBefore} characters while its logger was stopped, ${sizeLet - sizeHeld} once it went on (what the pipe held: a pipe holds 16 to 64 KiB), ${sizeAfter - sizeLet} for six changes after`,
    );
    // ---- A's window closed (as its quit: SIGTERM, to the shell «Apri» started) and opened again
    // from A's page: B's tabs are there still. The window closed is the one that lived through
    // the full pipe: it must quit as any other.
    const shells = windowShells();
    const atClose = windowLogs().length;
    if (shells.length !== 1) throw new Error(`A's window on B: wanted one shell, found ${shells.join(",") || "none"}`);
    process.kill(shells[0], "SIGTERM");
    const closed = await eventually(() => !windowShells().includes(shells[0]), 30_000);
    await until(a.page, `window.cadregaDesktop.computers.view().then((v) => v.computers[0]?.open === false)`, 30_000, "A's page: Studio's window closed");
    const afterClose = await tabsOf(rpcB);
    if (!(await a.page.evaluate(`!!document.querySelector(".cp-detail")`))) await press(a.page, "Studio", ".cp-tiles");
    // «Apri» is dimmed until the page knows the window is gone.
    if (!(await eventually(() => press(a.page, "Apri", ".cp-detail").then(() => true, () => false), 20_000, 500))) throw new Error("nothing to press called «Apri» on Studio's detail");
    let again;
    for (let i = 0; i < 240 && !again; i++) {
      await wait(250);
      const now = existsSync(a.coreFile) ? coreOf(a.coreFile) : undefined;
      const fresh = now && now.url !== ownCore.url && (now.url !== windowCore.url || now.token !== windowCore.token);
      if (fresh && (await rpcAt(now)({ method: "bootstrap" }).then(() => true, () => false))) again = now;
    }
    if (!again) throw new Error("A's window on B did not open again");
    const saidAgain = await eventually(() => windowLogs().slice(atClose).includes(AWAY), 60_000);
    await wait(3000);
    const reopened = { onB: await tabsOf(rpcB), throughA: await tabsOf(rpcAt(again)) };
    const logAgain = windowLogs().slice(atClose);
    evidence.reopened = { closed: !!closed, loads, burst: BURST.test(logAgain), tabTurns: tabTurns(logAgain) };
    check(
      "schede: A's window closed and opened again: B's tab is there, once, with the same page; the window says where it is, and opens nothing in a burst",
      !!closed && one(afterClose) && one(reopened.onB) && one(reopened.throughA) && !!saidAgain && loads === 1 && !BURST.test(logAgain) && tabTurns(logAgain) < 12,
      `${loads} load(s); ${tabTurns(logAgain)} openings and closings of tabs in the window's log since`,
    );

    const end = windowLogs();
    evidence.said = end.split("\n").filter((line) => line.includes(AWAY) || BURST.test(line) || /panic|fatal runtime error|failed printing/.test(line)).slice(-40);
    check("schede: the window's log has no panic, no failed print, no «opened 6 times»", !BURST.test(end) && !/panicked|fatal runtime error|failed printing to stderr/.test(end));
    return again;
  } finally {
    evidence.ended = new Date().toISOString();
    if (process.env.CADREGA_CHECK_AUDIT_DIR) writeFileSync(join(process.env.CADREGA_CHECK_AUDIT_DIR, "s1-schede.json"), JSON.stringify(evidence, null, 2) + "\n", { mode: 0o600 });
    console.log(`  schede: ${JSON.stringify(evidence)}`);
  }
}
async function runScene() {
  // S1-schede: the windows say what they open (one line a frame for a tab with no page here).
  if (tabsScene) a.env.CADREGA_SHELL_DEBUG = "1";
  // ---- The relay on loopback, behind the tap.
  worker = await startLocalWorker({
    persistTo: join(temp, "relay-state"), home: join(temp, "wrangler-home"),
    log: join(temp, "relay.log"), module: readFileSync(join(root, "services/relay/deploy/worker.js"), "utf8"),
    supervise: (args, options) => {
      const processes = new CheckProcesses();
      const child = launchCheckNode("connect-relay", args, options);
      processes.record(child);
      return { child, signal: (signal) => processes.signalGroups(signal) };
    },
  });
  tap = await startRelayTap({ upstream: worker.url });
  const bridge = tap.url;
  check("the relay runs on loopback, behind a tap", /^ws:\/\/127\.0\.0\.1:\d+$/.test(bridge));

  // ---- B, made reachable from its page. First its name: unnamed, a Mac proposes its own host name.
  // Its window closes as the person's does (⌘Q) once the scene says so: the shell's check input
  // (each wait gives up after two minutes; four of them).
  const closeB = join(temp, "close-studio");
  await openWindow(b, ["--input", `await ${closeB}; await ${closeB}; await ${closeB}; await ${closeB}; key cmd-q`]);
  await type(b.page, ".cp-name-field", b.label);
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.name === ${JSON.stringify(b.label)})`, 10_000, "B's name saved");
  const off = await view(b.page);
  check("B's page opens with everything off (its name the one thing saved)", off.thisMac.reachable === false && off.thisMac.state === "off" && readdirSync(join(b.data, "connect")).join() === "settings.json", off.thisMac.state);
  await picture(b, "off");
  await press(b.page, "Avanzate");
  await type(b.page, ".cp-bridge-field", bridge);
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.bridge === ${JSON.stringify(bridge)})`, 10_000, "the bridge saved");
  const shellB = holderOf(join(b.data, "shell.lock"));
  await turn_(b.page, true);
  // No restart: the core starts its host, which dials out to the bridge.
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.state === "reachable")`, 60_000, "«Pronto»");
  const coreB = coreOf(b.coreFile);
  const hostsOf = (it) => it.processes.pids().filter((pid) => /connect\.mjs host /.test(commandOf(pid)));
  const hostB = hostsOf(b);
  const corePid = Number(spawnSync("lsof", ["-t", "-iTCP:" + new URL(coreB.url).port, "-sTCP:LISTEN"], { encoding: "utf8" }).stdout.trim().split("\n")[0]);
  check(
    "B reachable at once, no restart: its host one child of its core, the same shell still, no core.json",
    holderOf(join(b.data, "shell.lock")) === shellB && hostB.length === 1 && parentOf(hostB[0]) === corePid && !existsSync(join(b.data, "core.json")),
    `host ${hostB.join(",")}, its parent ${hostB.length ? parentOf(hostB[0]) : "-"}, the core ${corePid}`,
  );
  await picture(b, "reachable");
  // B's person has a project: its workspace, where one of its own chats works (a window of another
  // Mac reaches only this Computer's projects: packages/core/src/folder-rule.ts).
  await rpcAt(coreOf(b.coreFile))({ method: "conversation.create", cwd: b.workspace, provider: "demo" });

  // ---- A pairs from its page.
  await openWindow(a);
  await type(a.page, ".cp-name-field", a.label);
  await until(a.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.name === ${JSON.stringify(a.label)})`, 10_000, "A's name saved");
  await press(a.page, "Avanzate");
  await type(a.page, ".cp-bridge-field", bridge);
  await until(a.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.bridge === ${JSON.stringify(bridge)})`, 10_000, "A's bridge saved");
  await press(b.page, "Abbina un computer");
  const code = (await until(b.page, `document.querySelector(".cp-code")?.getAttribute("aria-label")`, 30_000, "the code")).replace(/^Il codice: /, "").replace(/ /g, "");
  await picture(b, "offer-code");
  await press(a.page, "Aggiungi");
  // As a person types it: small letters, a dash, O for 0, L for 1.
  const typed = `${code.slice(0, 5)}-${code.slice(5)}`.toLowerCase().replace(/0/g, "o").replace(/1/g, "l");
  await type(a.page, ".cp-code-input", typed);
  await until(b.page, `!!document.querySelector(".cp-words")`, 30_000, "the words on B");
  await until(a.page, `!!document.querySelector(".cp-words")`, 30_000, "the words on A");
  const words = { a: await a.page.evaluate(`[...document.querySelectorAll(".cp-word")].map((w) => w.textContent.replace(/^\\d+/, "").trim())`), b: await b.page.evaluate(`[...document.querySelectorAll(".cp-word")].map((w) => w.textContent.replace(/^\\d+/, "").trim())`) };
  await picture(b, "offer-words");
  for (let i = 0; i < 4; i++) {
    const next = await a.page.centre(".cp-word.is-next");
    if (next) await a.page.click(next.x, next.y);
  }
  await picture(a, "accept-words");
  await press(a.page, "Coincidono");
  await press(b.page, "Coincidono");
  await until(a.page, shown("Apri Studio"), 30_000, "«Apri Studio» on A");
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.visitors.length === 1)`, 30_000, "A among who may come in");
  await picture(a, "accept-done");
  await picture(b, "offer-done");
  await press(b.page, "Fine");
  await until(b.page, `!document.querySelector(".cp-sheet")`, 5000, "B's sheet closed").catch(() => {});
  check("paired from the two pages: the code typed as a person types it, the same four words, both answers", words.a.length === 4 && words.a.join(" ") === words.b.join(" "), `code ${code} typed «${typed}», words «${words.a.join(" ")}»`);
  const onB = await view(b.page);
  check("B's page: A may come in, named as A proposed", onB.visitors.length === 1 && onB.visitors[0].name === "Portatile");

  // ---- The screen's consent on B (docs/connect.md, «Lo schermo di un Computer»): off by default,
  // asked first, on, off again. Pictured from the real page. «Schermo» is never pressed in this
  // scene: B's host is a production one, whose screen service is this Mac's own 127.0.0.1:5900.
  const screenSwitch = '[role="switch"][aria-label="Portatile può controllare lo schermo"]';
  const showSwitch = async () => {
    await b.page.evaluate(`document.querySelector(${JSON.stringify(screenSwitch)})?.scrollIntoView({ block: "center" }), true`);
    await wait(400);
  };
  const pressSwitch = async () => {
    await showSwitch();
    const at = await b.page.centre(screenSwitch);
    if (!at) throw new Error("no switch «Portatile può controllare lo schermo»");
    await b.page.click(at.x, at.y);
  };
  await until(b.page, `!!document.querySelector(${JSON.stringify(screenSwitch)})`, 10_000, "the screen's switch");
  const offFirst = (await view(b.page)).visitors[0]?.screen !== true;
  await showSwitch();
  await picture(b, "screen-switch-off");
  await pressSwitch();
  await until(b.page, `!!document.querySelector("form.st-dialog") && ${shown("Lasciare che Portatile controlli lo schermo?")}`, 5000, "the screen's confirmation");
  await wait(600);
  const screenConsent = "Portatile potrà vedere e controllare lo schermo di questo Mac con Condivisione schermo di macOS, ogni volta che lo apre, finché non spegni questo permesso. Chi controlla lo schermo agisce come l'utente collegato a questo Mac, e Condivisione schermo può passare appunti e file. L'autenticazione è di macOS: Cadrega non vede e non tiene nome utente e password.";
  await until(b.page, shown(screenConsent), 5000, "the screen's consent text");
  await picture(b, "screen-confirm");
  await press(b.page, "Consenti", "form.st-dialog");
  const consentOn = await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.visitors[0]?.screen === true)`, 10_000, "the consent on").catch(() => false);
  await showSwitch();
  await picture(b, "screen-switch-on");
  await pressSwitch();
  const consentOff = await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.visitors[0]?.screen !== true)`, 10_000, "the consent off").catch(() => false);
  check("B's page: «Portatile può controllare lo schermo» is off by default, asks «Lasciare che Portatile controlli lo schermo?» first, goes on, and off again", offFirst && !!consentOn && !!consentOff);

  // ---- «Apri»: B in a window of its own, from A.
  const ownCore = coreOf(a.coreFile);
  await press(a.page, "Apri Studio");
  let windowCore;
  for (let i = 0; i < 240 && !windowCore; i++) {
    await wait(250);
    const now = existsSync(a.coreFile) ? coreOf(a.coreFile) : undefined;
    if (now && now.url !== ownCore.url) windowCore = now;
  }
  const bCore = coreOf(b.coreFile);
  // B's remote credential as B's core makes it (packages/core/src/connect-proof.ts, remoteCredentialOf).
  const bRemote = createHmac("sha256", bCore.token).update("cadrega-connect-remote-credential").digest("hex");
  check(
    "«Apri» opened a window of its own on B, through the bridge: an address of its own, and its client's own secret, neither B's token nor B's remote credential",
    !!windowCore && windowCore.url !== bCore.url && /^[0-9a-f]{64}$/.test(windowCore.token) && windowCore.token !== bCore.token && windowCore.token !== bRemote,
    windowCore?.url ?? "no window",
  );
  // R1: at A's window, what is shown decides nothing; only the window's own secret opens it.
  const opens = [];
  for (const [name, token] of [["B's token", bCore.token], ["B's remote credential", bRemote], ["none", ""]])
    opens.push(`${name}: ${await rpcAt({ url: windowCore.url, token })({ method: "bootstrap" }).then(() => "opened", (error) => error.message)}`);
  check("at A's window, B's own token and B's remote credential open nothing", opens.every((line) => !line.endsWith("opened")), opens.join("; "));
  // What another Mac may ask: B's projects, never Connect's folder nor the app's data.
  const refusedRead = await rpcAt(windowCore)({ method: "files.read", cwd: b.data, path: "connect/settings.json" }).then(() => "read", (error) => error.message);
  const refusedOutside = await rpcAt(windowCore)({ method: "files.read", cwd: b.dir, path: "core.txt" }).then(() => "read", (error) => error.message);
  check("from A's window, B's Connect folder and anything outside B's projects are refused", refusedRead !== "read" && refusedOutside !== "read", `«${refusedRead}»; «${refusedOutside}»`);
  await press(a.page, "Fine").catch(() => {});
  const tiles = await view(a.page);
  check("A's page: Studio, its window open", tiles.computers.length === 1 && tiles.computers[0].name === "Studio" && tiles.computers[0].open === true);
  await picture(a, "tiles");
  // Studio's detail offers «Schermo»: pictured, never pressed (above).
  if (!(await a.page.evaluate(`!!document.querySelector(".cp-detail")`))) await press(a.page, "Studio", ".cp-tiles");
  const offered = await until(a.page, `[...document.querySelectorAll(".cp-detail button")].some((e) => e.textContent.trim() === "Schermo")`, 10_000, "«Schermo» on Studio's detail").catch(() => false);
  await a.page.evaluate(`document.querySelector(".cp-detail")?.scrollIntoView({ block: "end" }), true`);
  await wait(400);
  await picture(a, "screen-tile");
  check("A's page: Studio's detail offers «Schermo»", !!offered);

  // ---- Idle for a minute with the window open, then one turn: what the relay was given.
  await wait(3000);
  const idleFrom = frames(tap);
  await wait(60_000);
  const idle = since(idleFrom, frames(tap));
  const turnFrom = frames(tap);
  const first = await turn(windowCore, b.workspace, "Ciao da Portatile, attraverso il ponte");
  const during = since(turnFrom, frames(tap));
  check("a streaming chat started from A's window on B runs there, live", first.state === "completed" && first.firstText !== undefined, `${first.events} events (${first.kinds}), first live text ${first.firstText} ms, done ${first.done} ms`);
  const onBCore = await rpcAt(bCore)({ method: "bootstrap" });
  check("B's own window's core has the chat (B's window reads that core)", onBCore.conversations.some((c) => c.id === first.chat));
  console.log(`  measured, idle a minute with a window open: ${said(idle)}`);
  console.log(`  measured, one turn: ${said(during)}`);

  // ---- S1-schede: the browser tabs of a Computer; the scene goes on with the window opened again.
  if (tabsScene) windowCore = await browserTabs(windowCore, bCore, ownCore);

  // ---- Off and on again: the host ends at once, and comes back with no restart.
  await turn_(b.page, false);
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.state === "off")`, 20_000, "«Spento»");
  const goneAtOff = hostsOf(b).length === 0;
  const cutAtOff = await rpcAt(windowCore)({ method: "bootstrap" }).then(() => false, () => true);
  await turn_(b.page, true);
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.state === "reachable")`, 60_000, "«Pronto» again");
  check("off: B's host gone before the page says «Spento», A's window cut; on again: a new host, no restart", goneAtOff && cutAtOff && hostsOf(b).length === 1 && holderOf(join(b.data, "shell.lock")) === shellB);
  let back = false;
  for (let i = 0; i < 240 && !back; i++) {
    back = await rpcAt(windowCore)({ method: "bootstrap" }).then(() => true, () => false);
    if (!back) await wait(250);
  }
  check("A's window on B came back by itself once B's host was there again", back);

  // ---- «Rimuovi» cuts A at once.
  await press(b.page, "Rimuovi", "[data-visitor]");
  await until(b.page, `!!document.querySelector("form.st-dialog")`, 5000, "the confirmation");
  await wait(600);
  await press(b.page, "Rimuovi", "form.st-dialog");
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.visitors.length === 0)`, 10_000, "nobody may come in");
  let cut = false;
  for (let i = 0; i < 40 && !cut; i++) {
    cut = await rpcAt(windowCore)({ method: "bootstrap" }).then(() => false, () => true);
    if (!cut) await wait(250);
  }
  check("«Rimuovi» on B: A's window on B is cut at once", cut);
  await picture(b, "removed");
  const refused = await a.page.evaluate("window.cadregaDesktop.computers.check().then(() => window.cadregaDesktop.computers.view())");
  const status = refused.computers[0]?.status;
  check("A's page then says access not confirmed, never «removed» (no signed refusal yet)", status?.access.state !== "ok" && status?.access.state !== "removed", JSON.stringify(status?.access));

  // ---- F1 (GPT-6.2 Astra's fourth reading): the bridge changed while the link to the core is
  // down. The save made as the helper makes it (the values and a new revision in one write),
  // then the helper gone before it told the core; the shell starts another. From the moment its
  // page is up, the page never says «Pronto»: the old host's word is of an older revision, and
  // the new bridge (nothing listens there) never registers the new one.
  const settingsAt = join(b.data, "connect", "settings.json");
  const helperOf = (it) => [...readFileSync(join(it.dir, "shell.log"), "utf8").matchAll(/helper: started \(pid (\d+), start (\d+)\)/g)].map((m) => Number(m[1])).at(-1);
  const silent = `ws://127.0.0.1:${await freePort()}`;
  const hostsBefore = hostsOf(b);
  writeFileSync(settingsAt, JSON.stringify({ ...JSON.parse(readFileSync(settingsAt, "utf8")), bridge: silent, revision: randomBytes(16).toString("base64url") }), { mode: 0o600 });
  const helperBeforeF1 = helperOf(b);
  await controlCheck(b.control, "helper", "end", helperBeforeF1);
  for (let i = 0; i < 120 && (helperOf(b) === helperBeforeF1 || !helperOf(b)); i++) await wait(250);
  b.page = await computerPage(b.port);
  const f1States = [];
  for (let i = 0; i < 60; i++) {
    const v = await view(b.page).catch(() => undefined);
    if (v) f1States.push(`${v.thisMac.state}@${v.thisMac.bridge === silent ? "new" : v.thisMac.bridge === bridge ? "old" : v.thisMac.bridge}`);
    await wait(250);
  }
  const shownPronto = await b.page.evaluate(`document.querySelector(".cp-mac")?.textContent ?? ""`);
  check(
    "F1: a bridge changed while the helper could not tell the core: the page never says «Pronto», for the old bridge or the new",
    hostsBefore.length === 1 && f1States.length > 20 && f1States.every((w) => !w.startsWith("reachable")) && f1States.at(-1)?.endsWith("@new") && !/Pronto/.test(shownPronto),
    [...new Set(f1States)].join(", "),
  );
  await picture(b, "bridge-changed-unconfirmed");
  // The bridge back, through the page's own call (what its field saves with): «Pronto» again.
  await b.page.evaluate(`window.cadregaDesktop.computers.setBridge(${JSON.stringify(bridge)}).then(() => true)`);
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.state === "reachable" && v.thisMac.bridge === ${JSON.stringify(bridge)})`, 60_000, "«Pronto» on the bridge again");

  // ---- T1 (GPT-6.2 Astra's third reading): Off saved while the link to the core is down. The
  // helper's save made as the helper makes it, then the helper gone before it told the core
  // (SIGKILL, the helper alone: the core also runs as Electron, and is not touched); the shell
  // starts another, which meets the same core and reconciles from the settings.
  const settingsFile = join(b.data, "connect", "settings.json");
  writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(readFileSync(settingsFile, "utf8")), reachable: false, revision: randomBytes(16).toString("base64url") }), { mode: 0o600 });
  const helperB = helperOf(b);
  const upWhileLost = hostsOf(b).length === 1;
  await controlCheck(b.control, "helper", "end", helperB);
  for (let i = 0; i < 120 && (helperOf(b) === helperB || !helperOf(b)); i++) await wait(250);
  b.page = await computerPage(b.port);
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.state === "off")`, 60_000, "«Spento» once the new helper met the core");
  const saysOff = await b.page.evaluate(`document.querySelector('[role="switch"][aria-label="Raggiungibile"]')?.getAttribute("aria-checked") === "false"`);
  const newHelper = helperOf(b);
  check(
    "T1: Off saved while the helper could not tell the core; the next helper meets the core: the host gone, the page says «Spento»",
    upWhileLost && !!helperB && !!newHelper && newHelper !== helperB && hostsOf(b).length === 0 && saysOff && holderOf(join(b.data, "shell.lock")) === shellB,
    `host up while the word was lost: ${upWhileLost}; helper ${helperB} → ${newHelper}; hosts now ${hostsOf(b).length}`,
  );
  await picture(b, "off-after-lost-word");
  await turn_(b.page, true);
  await until(b.page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.state === "reachable")`, 60_000, "«Pronto» again after T1");

  // ---- Last: Cadrega quit on B (⌘Q, the switch still on): nothing of B answers A, nothing of B left.
  writeFileSync(closeB, "");
  const stoppedB = await b.processes.waitEmpty(20_000);
  checkFailure.throwIfAborted();
  b.page.close();
  b.page = undefined;
  const leftB = b.processes.pids();
  const looked = await a.page.evaluate("window.cadregaDesktop.computers.check().then(() => window.cadregaDesktop.computers.view())");
  const reach = looked.computers[0]?.status.reach;
  const sockets = existsSync(join(b.data, ".locks")) ? readdirSync(join(b.data, ".locks")).filter((f) => f.endsWith(".sock")) : [];
  check(
    "Cadrega quit on B with the switch on: no process of B left (core, host), nothing of B answers A",
    stoppedB && b.child.exitCode === 0 && leftB.length === 0 && sockets.length === 0 && reach?.state === "unreachable",
    `exit ${b.child.exitCode ?? b.child.signalCode ?? "pending"}; left ${leftB.join(", ") || (stoppedB ? "none" : "supervisor still running")}; A's look: ${reach?.state} (${reach?.why ?? ""})`,
  );
  // A never made itself reachable: its switch off all along, no host of A's ever.
  check("off means off on A: its switch never on, no host of A's ever ran", !existsSync(join(a.data, "connect", "host.log")) && hostsOf(a).length === 0);
}
try {
  await untilCheckFailure(runScene);
} catch (error) {
  check("the scene ran to its end", false, error.message);
  // What each page showed when it stopped.
  for (const it of [a, b])
    if (it.page && !checkFailure.aborted)
      await Promise.race([picture(it, "at-failure"), sleep(5000).then(() => Promise.reject(new Error("no picture")))]).then(
        (file) => console.log(`  ${it.name} at the failure: ${file}`),
        () => {},
      );
} finally {
  // The helper may have launched a second shell during an unsuccessful «Apri».
  for (const it of [a, b]) {
    // Let the shell flush and close its helper and core before group cleanup.
    // The supervisor still cleans up any surviving paired window and descendants.
    if (!checkFailure.aborted && it.child?.exitCode === null && it.child.signalCode === null &&
        it.child.kill("SIGTERM")) {
      const quit = await it.processes.waitEmpty(12_000);
      check(`${it.label}: the shell's own quit left no process`, quit,
        quit ? "" : `remaining before group stop: ${it.processes.pids().join(",") || "supervisor still running"}`);
    }
    const stopped = await it.processes.stop();
    check(`${it.label}'s recorded process groups are empty`, stopped, it.processes.pids().join(","));
  }
  // In every variant: a surface opened again and again fails the scene (docs/shell.md, «No surface
  // opened in a burst»: a scene presses no key, so the line is never the person's doing).
  const logsOf = (it) => {
    try {
      return readFileSync(join(it.dir, "shell.log"), "utf8");
    } catch {
      return "";
    }
  };
  const bursts = [logsOf(a), logsOf(b), windowLogs()].join("\n").split("\n").filter((line) => BURST.test(line));
  check("no window opened a surface again and again («was opened 6 times»)", bursts.length === 0, bursts.slice(0, 3).join(" | "));
  // Neither waits past a few seconds: a socket the tap still counts must not hold the scene.
  const bounded = (work) => Promise.race([Promise.resolve(work).catch(() => {}), sleep(8000)]);
  await bounded(tap?.close?.());
  await bounded(worker?.close?.());
  console.log(`pictures in ${pictures}; logs in ${temp}`);
  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? `${failed.length} of ${results.length} failed` : `all ${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}
