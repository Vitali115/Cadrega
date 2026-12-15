// Group 1 of «one window, every Computer» (docs/connect-finestra-unica.md: see, open, scroll), on
// the shielded launcher (docs/shield-checks.md), audited: `node scripts/check-audit.mjs passo1
// <new output directory> <frontmost PID> [--only=a,c,…]`. The S1 scene of the branch
// (guscio-check.mjs, on guscio-rig.mjs) brought under the shield: two throwaway installations of
// this checkout, «Portatile» and «Studio», each its own check data, the relay as the Worker under
// Cloudflare's local runtime on loopback (supervised: `connect-relay`), behind the tap that keeps
// every frame, and a gate of each installation's own in front of it (Studio's cuts Studio off).
// Every window shielded and never focused, its pages driven through the DevTools protocol on
// loopback, the demo provider only, the native timeline always (CADREGA_NATIVE_TIMELINE=1).
// Portatile has the single-window switch on (`<data>/connect/single-window.enabled`), but in `off`.
//
//   setup. Studio reachable from its page, two chats of its own; Portatile pairs from its page and
//          has one chat; both windows closed;
//   a. Portatile's one window lists Studio's chats with Studio's mark, in the one list;
//   b-wanted. a Studio chat named on the command line while Studio's road is cut waits, then comes
//          in front with one lease (the branch's b-hidden cannot run under the shield: a window
//          below the desktop is in sight, and `hide` is refused);
//   c. a Studio chat in front (`--chat <pin>/chat/<id>`), drawn natively; a turn started on
//          Studio arrives live; j. one `connect` socket for the directory and the reader; and
//          the ending presented here is read on Studio too;
//   d. ⌃⌘→ and ⌃⌘← cross between a Studio chat and Portatile's chat;
//   file. «Apri la scheda File» of the quit sheet with a Studio chat in front: the File tab's own
//          chat of Portatile comes in front with that tab (apps/shell/src/app.rs
//          `reveal_quit_file`), the sheet answered through the check's prompt channel;
//   p1a-start (P1a, gruppo2/p1a). With the switch on a Studio chat in front starts Studio's helper
//          in the window: its client --helper and an Electron for its pages, no pill, no deck;
//   p1a-restart. Studio's core restarts: its client ends with 3, Studio's client and helper start
//          again on the port they had, and the window goes on;
//   p1a-composer. A Studio chat in front: Studio's composer page placed under its native timeline,
//          the native line gone;
//   p1a-cold. A draft typed in Portatile's field (clicked first, as a person does); Studio's chat asked
//          cold: the letters typed at once not sent (as for this Mac's composer page); once its field
//          is there, a message typed and sent: one message on Studio's core; back on Portatile, its
//          draft as it was;
//   p1a-permit. Studio's chat asking a permission, arrived at typing blind: still open, nothing sent;
//   p1a-permit-late. Studio's chat in front, its field empty and in view, then a permission comes;
//          ⌘↵, Return, Esc, 1 and 3: still open, nothing sent (the card never takes the focus);
//   p1a-search. Studio's chat in front, the search (⌘K) opened over it and typed in: its text is the
//          search's, none of it reaches Studio's page, nothing sent;
//   p1a-back. Studio's chat asked cold, a reply typed at once (not taken), Portatile's chat taken
//          before Studio's page confirmed it, then back to Studio's: the reply nowhere, neither on
//          Studio nor in Portatile's draft; a word typed once the field is there, sent once;
//   p1a-look. Studio's chat in front, its field in view: «ciao…» then ⌘↵ 60 ms later sends once;
//   p1a-apri. «Apri» (Studio in a window of its own) and Studio's helper in this window, in both
//          orders: both live, each on its own profile, Studio's field here, its helper started once;
//   p1a-send-now. A reply typed at once on a cold arrival, ⌘↵ every 400 ms: nothing sent before the
//          field (the reply dropped, the sends on an empty field); a word typed then, sent once;
//   p1a-aba. A reply typed for Studio's chat A, B taken, A again: the reply nowhere; A's field
//          clicked (as a person does), a word typed, sent once in A, nothing in B;
//   p1a-permit-tab. ⇧Tab onto the permission's buttons, then Return and Space: still open;
//   p1a-jump. A reply typed for Studio's chat A while it arrives, then at once Studio's chat B: a
//          word typed in B is sent alone in B (A's text never in B), back in A Return sends nothing;
//   p1b-island. A Studio chat asks a permission while Portatile's chat is in front with a draft:
//          the island says it (title, «Su «Studio»»), «Apri» brings it in front; back with a press
//          on Portatile's row, its draft and keyboard as they were.
//   p5-cut. «La rete cade» (P5): Studio cut off while I type in its chat: what is typed after the cut
//          is kept on this Mac, sealed, before any Return; the Return sends nothing and (wire 4,
//          stage 3) takes the text into a held attempt, sealed, shown as the row above the field;
//   p5-back. Studio cut off, a reply and Return (not sent: the attempt held, its row), Studio back:
//          nothing by itself; Return again sends it ONCE, and nothing is left kept;
//   p5-reopen. A half-written reply, the app closed and opened again: the draft is there (in the
//          field, and kept sealed meanwhile), Return sends it once;
//   p5-restart. A half-written reply, Studio's core restarts (code 3): its page comes back with the
//          draft in the field, Return sends it once.
//   p2-new. The launcher (gruppo2/launcher), reached as a person does: from this Mac's new chat,
//          Studio's row in «Lavora in» (`--chat <pin>/new` never brings a Computer in front), the
//          keyboard Studio's page's checked before typing; a message sent: ONE chat on Studio, in
//          its project, the message once, none on Portatile; then that chat in front if Studio's
//          catalog listed it when the send answered, else the launcher saying where it is and its
//          row arriving. Measured: landed or not, the ms to the row;
//   p2-down. Studio cut off while its launcher's page is here: Return makes no chat, the attempt held
//          (sealed, its row); back, nothing made by itself; Return again: ONE chat, the message once;
//   p2-away. Studio cut off before its row is chosen: the native line, no field, nothing made on
//          either Computer; back, its page in place of the line;
//   p2-chip. «Lavora in»: from this Mac's new chat, Studio's row brings Studio's launcher in front
//          in this window; from there, the row of this Mac brings this Mac's new chat back, its
//          chip and row clicked where Studio's page itself is drawn (pictures of the window, three
//          starts of the same size).
// The helper's table (what Studio's page may ask from this window) is held where it is proved
// well: packages/connect/src/helper-table.test.ts, with the real client and door. No scene attaches
// to the DevTools of another Computer's helper: a bundle has none, and that helper has none either.
//   rif-righe, rif-scorta (the polish pass before delivery 4, rif-scenes.mjs): the window's own pictures
//          of a held send's card and of the store's card, each beside the same view with no card, dark
//          and light.
//   p3-ritiro, p3-ritiro-avvio, p3-lettura-studio, p3-domanda, p3-accento, p3-pressione, p3-catalogo, p3-piu-in-uscita,
//   p3-chiudi-offline, p3-gesto, p3-giro, p3-rapido, p3-permesso-locale, p3-permesso-studio, p3-misure. Independent
//          mixed Panoramica scenes, observable field input, reading anchors and permission clicks.
//   e. Studio's core restarts: Portatile's window stays and its reader catches up;
//   f. Studio cut off the relay: its rows dim and say when Studio was last seen;
//   g. Portatile restarts while Studio is down: the saved rows;
//   off. the switch off, Studio up and reachable: nothing of Studio is drawn, opened or asked
//          (no broker, no `connect` socket, no reader, `--chat` of Studio's ignored), saved
//          catalog and presentation notwithstanding;
//   h. Studio on another wire integer (CADREGA_TEST_WIRE): «versione diversa», nothing opens;
//   i. «Dimentica» Studio from Portatile's page, Studio's helper running in the window for its chat
//          in front: the window lets go of Studio first (its helper and client, its window held),
//          then Studio's rows, chat in front, saved catalog and folder go (the door's reading of the
//          merge: refused until the app restarted);
//   k. Studio's unread chat shown in the Panoramica keeps its mark. Its pins and archive stay
//      as they were, and Portatile's core holds nothing of Studio's.
// Not here, and why (the shield): the requests counted at each core (rpc-counter.cjs) and the
// reader's pushes traced (guscio-faults.cjs) need an injected `--require` through CADREGA_ELECTRON,
// which a check's environment drops; a tooltip's own window; OCR of the drawn footer (a Swift
// process); hiding the window. What stands in for each is said at its step.
import { digest, observeWindow, runP3Scenes } from "./p3-scenes.mjs";
import { readArbiterFile } from "./arbiter-file.mjs";
import { runContinuityScenes } from "./c3-scenes.mjs";
import { runRecoveryScenes } from "./c3-recovery-scenes.mjs";
import { runRifinituraScenes } from "./rif-scenes.mjs";
import { runT2Scenes } from "./t2-scenes.mjs";
import { runT3Scenes } from "./t3-scenes.mjs";
import { botPictures, panelPictures } from "./bot-pictures.mjs";
import { runT4Scenes } from "./t4-scenes.mjs";
import { jobRadioToPress, jobSettingsHome, needsReversePair, ownedSettingsPage } from "./t4-job-settings.mjs";
import { runT1Scenes } from "./t1-scenes.mjs";
import { runP4MediaScenes } from "./p4-media-scenes.mjs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { checkFailure, createCheckData, createCheckPromptChannel, launchCheckNode, launchLoggedShell, untilCheckFailure } from "../check-shell.mjs";
import { CheckProcesses } from "../check-processes.mjs";
import { startLocalWorker } from "../../services/relay/test/local.mjs";
import { startRelayTap } from "../../services/relay/test/tap.mjs";
import { connectTo, page as pageWith, portOwner } from "../shell/pill-cdp.mjs";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const shellBinary = join(root, "target/release/cadrega-shell");
for (const [path, how] of [[shellBinary, "cargo build --release -p cadrega-shell"], [join(root, "dist/core/core.mjs"), "pnpm build"], [join(root, "dist/connect/connect.mjs"), "pnpm build"], [join(root, "services/relay/node_modules/.bin/wrangler"), "pnpm install in services/relay"]])
  if (!existsSync(path)) {
    console.error(`${path} is missing: ${how}`);
    process.exit(1);
  }
if (!process.env.CADREGA_CHECK_AUDIT_DIR) {
  console.error("Run through scripts/check-audit.mjs passo1 <new output directory> <frontmost PID> [--only=…]");
  process.exit(1);
}
const only = process.argv.slice(2).find((arg) => arg.startsWith("--only="))?.slice(7).split(",");
const want = (step) => !only || only.includes(step);
const wait = (ms) => sleep(ms, undefined, { signal: checkFailure });
// A short path: Unix socket paths are limited to 104 bytes on macOS. Its name is the one the
// supervised relay admits for this scene (scripts/check-target.mjs `relayEnvironment`).
const temp = mkdtempSync(join(realpathSync(tmpdir()), "cadrega-passo1-check-"));
const pictures = join(temp, "pictures");
mkdirSync(pictures, { recursive: true });
const botEvidence = want("t4-bot-pannello") ? botPictures(pictures, process.env.CADREGA_CHECK_AUDIT_DIR, panelPictures) : null;
const pic = (name) => join(pictures, `${name}.png`);
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const measures = [];
const measure = (line) => {
  measures.push(line);
  console.log(`  measured: ${line}`);
};

// ---- Installations and their windows.

/** An installation: its folders, and the only variables of its own a check's window keeps. */
function installation(name, label, project) {
  const dir = join(temp, name);
  const workspace = join(dir, "workspace", project);
  mkdirSync(workspace, { recursive: true });
  const data = createCheckData(dir);
  const env = {
    CADREGA_DATA_DIR: data,
    CADREGA_SHELL_CORE_FILE: join(dir, "core.txt"),
    CADREGA_SHELL_SHIELD: "1",
    // Its pages stay live below the desktop.
    CADREGA_SHELL_SEEN: "1",
    CADREGA_NATIVE_TIMELINE: "1",
    // The reader's life said in the log (`paired: …`).
    CADREGA_SHELL_DEBUG: "1",
    CADREGA_DEMO: "1",
    CADREGA_USAGE: "0",
    CADREGA_PULL_REQUESTS: "0",
    CADREGA_PROVIDER_VERSIONS: "0",
    CADREGA_IMPORT: "0",
    CADREGA_LOGIN_SHELL: "0",
    CADREGA_WORKSPACE: workspace,
    CADREGA_CHATS_DIR: join(dir, "chats"),
    CADREGA_BOTS_DIR: join(dir, "bots"),
    TMPDIR: realpathSync(tmpdir()),
    CADREGA_CHECK_AUDIT_DIR: process.env.CADREGA_CHECK_AUDIT_DIR,
  };
  return { name, label, dir, env, data, workspace, coreFile: join(dir, "core.txt"), runs: 0, processes: new CheckProcesses() };
}

/** One start of an installation's window, its output to a log of this start alone. */
function start(it, args = [], { port, env } = {}) {
  checkFailure.throwIfAborted();
  const run = ++it.runs;
  const log = join(it.dir, `shell-${String(run).padStart(2, "0")}.log`);
  writeFileSync(log, "");
  const child = launchLoggedShell(shellBinary, [...args, "--", "--use-mock-keychain", ...(port ? [`--remote-debugging-port=${port}`] : [])], env ?? it.env, log);
  it.processes.record(child);
  const exited = new Promise((done) => child.once("exit", (code, signal) => done({ code, signal })));
  it.current = { child, log, exited };
  return it.current;
}
/** Whether a start ended by itself (its `--a11y` quits it) within `ms`. */
const ended = (s, ms) => Promise.race([s.exited.then(() => true), wait(ms).then(() => false)]);
/** The window closes as the person's does (SIGTERM, its own quit), then whatever is left is stopped. */
async function quit(it, ms = 30_000) {
  const s = it.current;
  it.current = undefined;
  if (s && s.child.exitCode === null && s.child.signalCode === null) s.child.kill("SIGTERM");
  if (await it.processes.waitEmpty(ms)) return true;
  return it.processes.stop();
}
/** Waits for a line of a start's log (a pattern), at most `ms`; the line, or undefined. */
async function heard(log, pattern, ms = 60_000, count = 1) {
  const end = Date.now() + ms;
  for (;;) {
    const lines = readFileSync(log, "utf8").split("\n").filter((l) => pattern.test(l));
    if (lines.length >= count) return lines[count - 1];
    if (Date.now() > end) return undefined;
    await wait(250);
  }
}
const touch = (file) => writeFileSync(file, "");
const flag = (name) => join(temp, `go-${name}-${Date.now()}`);
/** Frames drawn on purpose, three seconds apart: a window below the desktop draws none by itself. */
const frames_ = (it, n) => Array.from({ length: n }, () => `picture ${join(it.dir, "frame.png")}; wait 3000`).join("; ");

// ---- Cores, as a window reaches them (the address and token its shell wrote).
const coreOf = (file) => {
  const [url, token] = readFileSync(file, "utf8").trim().split("\n");
  return { url, token };
};
const rpcAt = (core) => async (command) => {
  const response = await fetch(core.url + "/rpc", { method: "POST", headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" }, body: JSON.stringify(command), signal: AbortSignal.any([checkFailure, AbortSignal.timeout(15_000)]) });
  const data = await response.json();
  if (data.error) throw new Error(`${command.method}: ${JSON.stringify(data.error)}`);
  return data.result;
};
async function coreUp(it, since, ms = 90_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(250)) {
    if (!existsSync(it.coreFile)) continue;
    const core = coreOf(it.coreFile);
    const ok = await rpcAt(core)({ method: "bootstrap" }).then(() => true, () => false);
    if (ok && (!since || core.url !== since.url || core.token !== since.token)) return core;
  }
  throw new Error(`${it.label}'s core did not come up`);
}
async function settled(rpc, id, ms = 120_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) {
    const found = (await rpc({ method: "bootstrap" }).catch(() => undefined))?.conversations.find((c) => c.id === id);
    if (found && !found.runId) return found.state;
  }
  return "still running";
}

// ---- The pages, as a person uses them (app-check.mjs's).
async function press(p, text, within = "") {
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
/** The window's Settings › Computer page: the shell opens `--open` once, three seconds after it starts. */
async function computerPage(port, ms = 120_000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return await pageWith(port, ".cp-mac", 5_000, checkFailure);
    } catch (error) {
      checkFailure.throwIfAborted();
      if (Date.now() > end) throw error;
    }
    const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: checkFailure }).then((r) => r.json()).catch(() => []);
    for (const target of list.filter((t) => t.type === "page")) {
      const p = connectTo(target.webSocketDebuggerUrl);
      const asked = await p.evaluate(`window.cadregaDesktop?.shell?.request ? window.cadregaDesktop.shell.request({ action: "settings.open", section: "computer" }).then(() => true, () => false) : false`).catch(() => false);
      p.close();
      if (asked) break;
    }
  }
}
/** A page of a helper on a DevTools port whose shell query names `surface` (P1a). */
async function surfacePage(port, surface, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(500)) {
    const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: checkFailure }).then((r) => r.json()).catch(() => []);
    for (const target of list.filter((t) => t.type === "page")) {
      const p = connectTo(target.webSocketDebuggerUrl);
      const query = await p.evaluate(`window.cadregaDesktop?.shell?.query || ""`).catch(() => "");
      if (new URLSearchParams(query).get("surface") === surface) return p;
      p.close();
    }
  }
  return undefined;
}
/** A free port of loopback (the OS's choice, let go at once). */
async function freePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}
/** A pipe in front of the tap that can be cut: its connections ended and new ones refused until opened. */
async function gate(upstream, name = "road") {
  const target = new URL(upstream.replace(/^ws/, "http"));
  const sockets = new Set();
  let cut = false;
  let holding = false;
  // What comes in from the relay, delayed by this many ms (0: at once), until the next cut.
  let delay = 0;
  const incoming = new Map();
  // An unpiped socket is left PAUSED, and a 'data' listener does not resume a stream paused that way:
  // resumed here, or nothing would come in at all (the first window run of c3-recupero-lancio).
  const slowly = (far, near) => {
    far.on("data", (chunk) => setTimeout(() => { if (!near.destroyed) near.write(chunk); }, delay));
    far.resume();
  };
  const resume = () => {
    if (!holding) return;
    holding = false;
    for (const [far, near] of incoming) far.pipe(near);
  };
  const server = createServer((near) => {
    if (cut) return void near.destroy();
    const far = createConnection({ host: target.hostname, port: Number(target.port) });
    sockets.add(near);
    sockets.add(far);
    near.pipe(far);
    incoming.set(far, near);
    if (delay) slowly(far, near);
    else if (!holding) far.pipe(near);
    const end = () => {
      near.destroy();
      far.destroy();
      sockets.delete(near);
      sockets.delete(far);
      incoming.delete(far);
    };
    near.on("close", end).on("error", end);
    far.on("close", end).on("error", end);
  });
  await new Promise((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  return {
    url: `ws://127.0.0.1:${server.address().port}`,
    cut: () => {
      console.log(`gate ${name}: cut${delay ? ` (its ${delay} ms delay ends)` : ""}, ${sockets.size / 2} roads`);
      cut = true;
      for (const socket of sockets) socket.destroy();
    },
    // Leave the established road alive while the Portatile's read travels.
    holdIncoming: () => { holding = true; for (const [far, near] of incoming) far.unpipe(near); },
    resumeIncoming: resume,
    // Everything that comes in from the relay arrives `ms` late, in order, until the next cut: what a
    // scene needs to see the other side act before its answer arrives (c3-recovery-scenes.mjs cuts there).
    delayIncoming: (ms) => {
      console.log(`gate ${name}: what comes in is ${ms} ms late from now, ${incoming.size} roads`);
      delay = ms;
      for (const [far, near] of incoming) {
        if (!holding) far.unpipe(near);
        slowly(far, near);
      }
    },
    open: () => {
      if (cut || delay) console.log(`gate ${name}: open${delay ? ` (its ${delay} ms delay ends)` : ""}`);
      cut = false;
      delay = 0;
      resume();
    },
    close: () => new Promise((done) => {
      for (const socket of sockets) socket.destroy();
      server.close(() => done());
    }),
  };
}

// ---- What a window said.
/** The rows of the sidebar as the AX API read them (`--a11y`): role, title, value, frame. */
/**
 * Studio's chat rows the sidebar draws, and how many chats its folder says it has. A folder draws
 * its five most recent chats and the chat in front (apps/shell/src/sidebar/merged.rs `shape`): once
 * the P1a steps have made more chats on Studio, the setup's older chats fold behind «show more».
 */
function studioRows(file) {
  const all = rowsOf(file).filter((row) => /Su «Studio»/.test(row.value));
  const header = all.find((row) => /^(expanded|collapsed), \d+ chats?, /.test(row.value));
  const rows = all.filter((row) => row !== header);
  const count = Number(/(\d+) chats?/.exec(header?.value ?? "")?.[1] ?? rows.length);
  return { rows, count, drawn: (front) => Math.min(count, 5) + (front && !rows.slice(0, 5).some((row) => row.title === front) ? 1 : 0) };
}
function rowsOf(file) {
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = text.split("\n");
  const from = lines.findIndex((l) => /AXGroup "Sidebar"/.test(l));
  if (from < 0) return [];
  const out = [];
  for (const line of lines.slice(from + 1)) {
    if (!/^ {4,}/.test(line)) break;
    const m = /^\s+(AX\w+) "([^"]*)"(?: = (.*?))? \[(-?\d+) (-?\d+) (\d+) (\d+)\]/.exec(line);
    if (m) out.push({ role: m[1], title: m[2], value: m[3] ?? "", x: +m[4], y: +m[5], w: +m[6], h: +m[7] });
  }
  return out;
}
const frontOf = (log, label) => new RegExp(`^say ${label}: .*, front (\\S+)$`, "m").exec(readFileSync(log, "utf8"))?.[1];
const sayOf = (log, label) => new RegExp(`^say ${label}: (.*)$`, "m").exec(readFileSync(log, "utf8"))?.[1];
const recordCount = (line) => Number(/paired records (\d+)/.exec(line ?? "")?.[1] ?? 0);
const pairedLines = (log) => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("paired: "));
const leases = (log) => pairedLines(log).filter((l) => /lease asked/.test(l)).length;
const grants = (log) => pairedLines(log).filter((l) => /granted/.test(l)).length;
const brokerStarts = (log) => readFileSync(log, "utf8").split("\n").filter((l) => /^broker: started/.test(l)).length;
function said_(lines) {
  const out = [];
  for (const line of lines.map((l) => l.replace(/^paired: /, ""))) {
    const last = out.at(-1);
    if (last?.line === line) last.n++;
    else out.push({ line, n: 1 });
  }
  return out.map(({ line, n }) => (n > 1 ? `${line} ×${n}` : line)).join(" / ") || "no reader";
}
const footerLine = (say) => / footer "([^"]*)"/.exec(say ?? "")?.[1] ?? "";
const sight = (log) => (readFileSync(log, "utf8").includes("Shell: the window is in sight") ? "the window in sight" : "the window never in sight");

// ---- The relay, as the tap saw it.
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
/** The `connect` sockets (a window's road to a Computer's room) of those the tap saw from `index` on: open now, or all. */
const connects = (tap, index = 0, open = true) => tap.connections().slice(index).filter((c) => c.status === "101" && /\/connect$/.test(c.url) && (!open || !c.closed));

// ---- The scene.
const a = installation("portatile", "Portatile", "bottega");
const b = installation("studio", "Studio", "orto");
const switchFile = join(a.data, "connect", "single-window.enabled");
let worker, tap;
const gates = {};
let pin, coreB, jobHomes;
const chats = { studio: [], portatile: [] };
const key = (chat) => `${pin}/chat/${chat.id}`;

async function makeReachable(page, name, url) {
  await type(page, ".cp-name-field", name);
  await until(page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.name === ${JSON.stringify(name)})`, 10_000, `${name}'s name saved`);
  await press(page, "Avanzate");
  await type(page, ".cp-bridge-field", url);
  await until(page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.bridge === ${JSON.stringify(url)})`, 10_000, `${name}'s bridge saved`);
  await reachable(page, true);
  await until(page, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.state === "reachable")`, 60_000, `«Pronto» on ${name}`);
}

async function pairOnPages(local, remote, name, verifyWords = false) {
  await press(remote, "Abbina un computer");
  const code = (await until(remote, `document.querySelector(".cp-code")?.getAttribute("aria-label")`, 30_000, "the code")).replace(/^Il codice: /, "").replace(/ /g, "");
  await press(local, "Aggiungi");
  await type(local, ".cp-code-input", code);
  await until(remote, `!!document.querySelector(".cp-words")`, 30_000, "the words on the offering Computer");
  await until(local, `!!document.querySelector(".cp-words")`, 30_000, "the words on the adding Computer");
  if (verifyWords) {
    const words = "[...document.querySelectorAll('.cp-words .cp-word')].map(e=>e.textContent.trim())";
    const [ours,theirs] = await Promise.all([local.evaluate(words),remote.evaluate(words)]);
    if (ours.length !== 4 || theirs.length !== 4 || !ours.every((v,n) => v && v === theirs[n]))
      throw new Error("Le quattro parole dei due Computer sintetici non coincidono");
  }
  for (let i = 0; i < 4; i++) {
    const next = await local.centre(".cp-word.is-next");
    if (next) await local.click(next.x, next.y);
  }
  await press(local, "Coincidono");
  await press(remote, "Coincidono");
  await until(local, `document.body.innerText.includes(${JSON.stringify(`Apri ${name}`)})`, 30_000, `«Apri ${name}» on the adding Computer`);
  await press(remote, "Fine").catch(() => {});
  await press(local, "Fine").catch(() => {});
}

/** Studio's window, its core up and its host on the relay before Portatile looks. */
async function studio(env = {}) {
  const before = existsSync(b.coreFile) ? coreOf(b.coreFile) : undefined;
  start(b, [], { env: { ...b.env, ...env } });
  const core = await coreUp(b, before);
  await wait(3000);
  return core;
}
// The live-browser scenes change consent only in Studio's own Settings. Its window
// stays on Settings while its chat's browser pages are observed on Portatile.
async function studioBrowserSession() {
  const before = coreOf(b.coreFile);
  await quit(b);
  const port = await freePort();
  let settings, previous;
  const set = async on => {
    await settings.evaluate("window.cadregaDesktop.computers.setBrowserFromOthers(" + (on ? "true":"false") + ").then(() => true)");
    await until(settings, "window.cadregaDesktop.computers.view().then(v => v.browserFromOthers === " + (on ? "true":"false") + ")", 10000, "consenso del browser su Studio");
  };
  const close = async () => {
    try {
      if (typeof previous === "boolean") await set(previous);
    } finally {
      settings?.close();
      await quit(b);
      coreB = await studio();
    }
    return coreB;
  };
  try {
    start(b, ["--open","settings:computer"], {port});
    coreB = await coreUp(b,before);
    settings = await computerPage(port);
    previous = await settings.evaluate("window.cadregaDesktop.computers.view().then(v => v.browserFromOthers)");
    if (typeof previous !== "boolean") throw new Error("Studio non espone il consenso del browser.");
    await set(true);
    return {core:coreB, set, close};
  } catch (error) {
    await close();
    throw error;
  }
}

// A Settings page of this run's installation. Its public pairing and its listener are checked
// again at every gesture, including on the second Computer while the first stays open.
async function withJobSettings(it, use) {
  const port = await freePort();
  await quit(it);
  let page;
  try {
    const { child } = start(it, ["--open", "settings:computer"], { port });
    const end = Date.now() + 60_000;
    for (;;) {
      const listener = portOwner(port, child.pid);
      if (listener.ours) break;
      if (listener.pid || child.exitCode !== null || child.signalCode !== null || Date.now() >= end)
        throw new Error("La porta delle Impostazioni non appartiene al Computer sintetico " + it.label);
      await wait(250);
    }
    const connected = await pageWith(port, ".cp-mac", 60_000, checkFailure);
    const read = async () => {
      const state = await connected.evaluate("window.cadregaDesktop.computers.view().then(v => ({ name:v.thisMac.name, bridge:v.thisMac.bridge, jobs:v.jobsFromOthers, reachable:v.thisMac.reachable, kept:v.computers.slice(0,2).map(c=>c.id), visitors:v.visitors.slice(0,2).map(c=>c.id) }))");
      const actual = jobSettingsHome(state,jobHomes);
      if (!actual || actual !== (it === a ? jobHomes.a.pin : jobHomes.b.pin) || state.name !== it.label ||
          typeof state.jobs !== "boolean" || typeof state.reachable !== "boolean") throw new Error("Identità dei lavori non confermata nelle Impostazioni di " + it.label);
      return state;
    };
    page = ownedSettingsPage(connected, read, () => child.exitCode === null && child.signalCode === null && portOwner(port, child.pid).ours);
    return await use(page, await read());
  } finally {
    page?.close();
    await quit(it);
  }
}

// Remove only the reverse pairing this scene made. Both changes use their Computer's own
// Settings, the public id of the row and that row's ordinary confirmation.
async function removeScenePair(laptop, laptopState, studioPage, studioState) {
  const {a:portatile,b:studioMac} = jobHomes;
  try {
    if (studioState.kept.includes(portatile.pin)) {
      const tile = '.cp-tile[data-computer="' + portatile.pin + '"]';
      await press(studioPage, a.label, ".cp-tiles");
      await until(studioPage, 'document.querySelector(' + JSON.stringify(tile) + ')?.getAttribute("aria-pressed") === "true"', 10_000, "la scheda del Portatile della scena");
      await press(studioPage, "Altro per Portatile", ".cp-detail");
      const item = await until(studioPage, `(() => {
        const e = [...document.querySelectorAll('[role="menuitem"]')].find(e => e.textContent.trim() === "Dimentica Portatile");
        if (!e) return; const r = e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};
      })()`, 5000, "Dimentica Portatile");
      await studioPage.click(item.x,item.y);
      const dialog = 'form.st-dialog[aria-label="Dimenticare Portatile?"]';
      await until(studioPage, '!!document.querySelector(' + JSON.stringify(dialog) + ')', 5000, "la conferma per Portatile");
      await press(studioPage, "Dimentica", dialog);
      await until(studioPage, "window.cadregaDesktop.computers.view().then(v=>!v.computers.length)", 15_000, "Studio ha tolto il solo abbinamento inverso");
    }
  } finally {
    if (laptopState.visitors.includes(studioMac.pin)) {
      await press(laptop, "Rimuovi", '[data-visitor="' + studioMac.pin + '"]');
      const dialog = 'form.st-dialog[aria-label="Rimuovere Studio?"]';
      await until(laptop, '!!document.querySelector(' + JSON.stringify(dialog) + ')', 5000, "la conferma per Studio");
      await press(laptop, "Rimuovi", dialog);
      await until(laptop, "window.cadregaDesktop.computers.view().then(v=>!v.visitors.length)", 15_000, "Portatile ha tolto il solo visitatore della scena");
    }
  }
}

async function setJobSwitches(page, state, wanted) {
  if (state.reachable !== wanted.reachable && wanted.reachable) await reachable(page,true);
  const selector = jobRadioToPress(state.jobs, wanted.jobs);
  if (selector) {
    const option = `document.querySelector(${JSON.stringify(selector)})`;
    await until(page, `!!${option}`, 10_000, "l’opzione dei lavori su " + state.name);
    await page.evaluate(`${option}?.scrollIntoView({block:"center"}), true`);
    const at = await page.centre(selector);
    if (!at) throw new Error("Opzione dei lavori assente su " + state.name);
    await page.click(at.x, at.y);
    await until(page, "window.cadregaDesktop.computers.view().then(v => v.jobsFromOthers === " + wanted.jobs + ")", 10000, "lavori accettati su " + state.name);
  }
  if (state.reachable !== wanted.reachable && !wanted.reachable) await reachable(page,false);
}

// Only the destination's own synthetic Settings enables jobs. Both switches are put back even
// if provisioning fails, with Portatile closed and Studio serving again before the next scene.
async function acceptSceneJobs(which) {
  if (which !== "Portatile" && which !== "Studio") throw new Error("Computer di prova sconosciuto");
  const it = which === "Portatile" ? a : b;
  let previous, reverseAdded = false;
  async function reverse(laptop, laptopState, restore) {
    try {
      await withJobSettings(b, async (studioPage, studioState) => {
        if (restore) {
          await removeScenePair(laptop,laptopState,studioPage,studioState);
          reverseAdded = false;
        } else if (needsReversePair(laptopState,studioState,jobHomes)) {
          await until(laptop, 'window.cadregaDesktop.computers.view().then(v=>v.thisMac.state === "reachable")', 60_000, "Portatile può offrire l’abbinamento");
          reverseAdded = true; // A partially completed pairing also gets its own half cleaned up.
          await pairOnPages(studioPage,laptop,a.label,true);
          await until(studioPage, "window.cadregaDesktop.computers.view().then(v=>v.computers.length === 1 && v.computers[0].id === " + JSON.stringify(jobHomes.a.pin) + ")", 15_000, "Studio conserva il pin del Portatile");
          await until(laptop, "window.cadregaDesktop.computers.view().then(v=>v.visitors.length === 1 && v.visitors[0].id === " + JSON.stringify(jobHomes.b.pin) + ")", 15_000, "Portatile riconosce il pin di Studio");
        }
      });
    } finally {
      await quit(b);
      coreB = await studio();
    }
  }
  async function settings(restore) {
    return withJobSettings(it, async (page,state) => {
      if (restore) {
        try { if (reverseAdded) await reverse(page,state,true); }
        finally { await setJobSwitches(page,state,previous); }
      } else {
        previous = {jobs:state.jobs, reachable:state.reachable};
        await setJobSwitches(page,state,{jobs:true, reachable:true});
        if (it === a) await reverse(page,state,false);
      }
    });
  }
  const close = async () => {
    try { if (previous) await settings(true); }
    finally { if (it === b) coreB = await studio(); }
    return coreB;
  };
  try {
    await settings(false);
    if (it === b) coreB = await studio();
    return {core:coreB, close};
  } catch (error) {
    await close();
    throw error;
  }
}

const setProjects = async (byComputer) => {
  const core = await coreUp(a);
  await rpcAt(core)({ method: "sidebar.apply", ops: [{ type: "view.set", view: { byComputer, groupBy: "project" } }] });
};
// Studio owns these read marks and its sidebar arrangement.
let studioBefore;
const studioState = async (core) => {
  const rpc = rpcAt(core);
  const boot = await rpc({ method: "bootstrap" });
  const { sidebar } = await rpc({ method: "sidebar.get" });
  const mine = Object.fromEntries(boot.conversations.map(c => [c.id, {outcome:c.outcome, seen:c.seen}]));
  return { chats: mine, pinned: sidebar.pinned, archived: sidebar.archived };
};

async function setup() {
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
  gates.a = await gate(tap.url, "Portatile");
  gates.b = await gate(tap.url, "Studio");
  check("the relay runs supervised on loopback, behind a tap and a gate for each installation", /^ws:\/\/127\.0\.0\.1:\d+$/.test(tap.url));

  // Studio, reachable from its page, with two chats.
  const pb = await freePort();
  start(b, ["--open", "settings:computer"], { port: pb });
  const pageB = await computerPage(pb);
  await makeReachable(pageB, b.label, gates.b.url);
  coreB = coreOf(b.coreFile);
  for (const [title, text] of [["Rifare il menu del sito", "Proponi un menu più semplice per il sito dell'orto"], ["Controllare le prenotazioni", "Controlla le prenotazioni di sabato"]]) {
    const chat = await rpcAt(coreB)({ method: "conversation.create", cwd: b.workspace, provider: "demo" });
    await rpcAt(coreB)({ method: "run.start", conversationId: chat.id, text });
    await settled(rpcAt(coreB), chat.id);
    await rpcAt(coreB)({ method: "conversation.rename", conversationId: chat.id, title });
    chats.studio.push({ id: chat.id, title });
  }

  // Portatile pairs from its page, and has a chat of its own.
  const pa = await freePort();
  start(a, ["--open", "settings:computer"], { port: pa });
  const pageA = await computerPage(pa);
  await type(pageA, ".cp-name-field", a.label);
  await until(pageA, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.name === ${JSON.stringify(a.label)})`, 10_000, "Portatile's name saved");
  await press(pageA, "Avanzate");
  await type(pageA, ".cp-bridge-field", gates.a.url);
  await until(pageA, `window.cadregaDesktop.computers.view().then((v) => v.thisMac.bridge === ${JSON.stringify(gates.a.url)})`, 10_000, "Portatile's bridge saved");
  await pairOnPages(pageA, pageB, b.label);
  const coreA = coreOf(a.coreFile);
  const own = await rpcAt(coreA)({ method: "conversation.create", cwd: a.workspace, provider: "demo" });
  await rpcAt(coreA)({ method: "run.start", conversationId: own.id, text: "Scrivi la bozza della newsletter di novembre" });
  await settled(rpcAt(coreA), own.id);
  await rpcAt(coreA)({ method: "conversation.rename", conversationId: own.id, title: "Bozza della newsletter" });
  chats.portatile.push({ id: own.id, title: "Bozza della newsletter" });
  pin = readdirSync(join(a.data, "connect", "computers")).find((f) => f.endsWith(".json"))?.replace(/\.json$/, "");
  if (!pin) throw new Error("Portatile kept no pairing");
  if (["t4-lavoro-fasce","t4-lavoro-inverso","t4-lavoro-arresto"].some(want)) {
    const [seenB,seenA] = await Promise.all([
      pageA.evaluate("window.cadregaDesktop.computers.view().then(v => v.computers.length === 1 && v.computers[0].id)"),
      pageB.evaluate("window.cadregaDesktop.computers.view().then(v => v.visitors.length === 1 && v.visitors[0].id)"),
    ]);
    if (seenB !== pin || typeof seenA !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(seenA) || seenA === seenB)
      throw new Error("I due lati dell’abbinamento sintetico non confermano le identità dei Computer");
    jobHomes = {a:{pin:seenA,bridge:gates.a.url}, b:{pin:seenB,bridge:gates.b.url}};
  }
  pageA.close();
  pageB.close();
  studioBefore = await studioState(coreB);
  await quit(a);
  await quit(b);
  // The switch, in the synthetic data only: this installation's main window lists other Computers.
  touch(switchFile);
  check("setup: Portatile paired with Studio from its page, Studio with two chats, Portatile one; Portatile's switch on",
    !!pin && existsSync(join(a.data, "connect", "computers", `${pin}.json`)) && chats.studio.length === 2 && existsSync(switchFile), `pin ${pin.slice(0, 8)}…`);
}

async function scene() {
  await setup();
  const [first, second] = chats.studio;
  const own = chats.portatile[0];
  const setupRuns = new Map([[a,a.runs],[b,b.runs]]);
  coreB = await studio();

  const explicitStudio = new Set();
  async function checkUnvisited(label) {
    const allowed = new Set(explicitStudio);
    for (const it of [a,b]) {
      for (let run = setupRuns.get(it) + 1; run <= it.runs; run++) {
        const name = "shell-" + String(run).padStart(2,"0") + ".log";
        const lines = createInterface({ input:createReadStream(join(it.dir,name)), crlfDelay:Infinity });
        for await (const line of lines) {
          const front = /^c3\.(?:present|gesture) (\S+)$/.exec(line)?.[1];
          if (it === a && front?.startsWith(pin + "/chat/")) allowed.add(front.slice(pin.length + 6));
          if (it === b && front && !front.includes("/")) allowed.add(front);
        }
      }
    }
    const { chats: current } = await studioState(coreB);
    const ids = new Set([...Object.keys(studioBefore.chats), ...Object.keys(current)]);
    const remaining = [...ids].filter(id => !allowed.has(id));
    const changed = remaining.filter(id => current[id]?.seen !== (studioBefore.chats[id]?.seen ?? 0));
    check(label + ". Studio conserva la lettura di ogni chat senza visita o gesto", changed.length === 0,
      remaining.length + " chat confrontate, " + allowed.size + " visitate o toccate, cambiate: " + changed.join(", "));
  }

  // ---- a. The one list. Measured meanwhile: a minute idle with Studio paired, the sidebar alone.
  if (want("a")) {
    const out = join(temp, "a.txt");
    const tapFrom = tap.connections().length;
    const s = start(a, ["--a11y", out, "100", "--input", `${frames_(a, 6)}; wait 70000; picture ${pic("a-una-lista")}; say a`]);
    for (let i = 0; i < 240 && !connects(tap, tapFrom).length; i++) await wait(250);
    await wait(5000);
    const openWhileListing = connects(tap, tapFrom).length;
    const idleFrom = frames(tap);
    await wait(60_000);
    measure(`idle a minute, Studio paired, the sidebar alone: ${said(since(idleFrom, frames(tap)))}`);
    await ended(s, 90_000);
    const rows = rowsOf(out);
    const remote = rows.filter((row) => row.value.includes("Su «Studio»"));
    const titles = remote.map((row) => row.title);
    check("a. the switch on: one broker started for the window", brokerStarts(s.log) === 1, `${brokerStarts(s.log)} starts`);
    check(
      "a. Portatile's one window lists Studio's two chats and its folder, each with Studio's mark («Su «Studio»»), in the one list beside its own chat",
      chats.studio.every((c) => titles.includes(c.title)) && titles.includes("orto") && rows.some((row) => row.title === own.title && !row.value.includes("Su «")),
      rows.map((row) => `${row.title}${row.value ? ` = ${row.value}` : ""}`).join(" | ") || "no rows (no a11y tree?)",
    );
    check("a. a live Computer's mark says its name alone", remote.length > 0 && remote.every((row) => /Su «Studio»$/.test(row.value)), remote.map((row) => row.value).join(" | "));
    check("a. one list: no group or header of its own for Studio (the «Per computer» view is off)", !rows.some((row) => row.title === "Studio"));
    check("a. while Portatile lists Studio, one `connect` socket and no reader", openWhileListing === 1 && leases(s.log) === 0 && frontOf(s.log, "a") === "new", `${openWhileListing} open while listing, ${leases(s.log)} leases, front ${frontOf(s.log, "a")}`);
    await quit(a);
  }

  // ---- b-wanted. A Studio chat named on the command line while Studio's road is cut: the window
  // waits with this Mac's new chat in front, asks no lease, and brings the Studio chat in front once
  // the road opens (paired.rs `wanted`), with one lease. The branch's «b-hidden» (a hidden window
  // reads without drawing) cannot run here: under the shield a window below the desktop is still in
  // sight, and the shield refuses `hide` (docs/shield-checks.md, «Parked checks»).
  if (want("b-wanted")) {
    const done = flag("b-wanted");
    gates.a.cut();
    const s = start(a, ["--chat", key(second), "--input", `${frames_(a, 2)}; say waiting; await ${done}; ${frames_(a, 2)}; say came`]);
    const waiting = await heard(s.log, /^say waiting: /, 60_000);
    const asksWhileCut = leases(s.log);
    gates.a.open();
    const granted = await heard(s.log, /paired: «Studio»: its reader granted/, 90_000);
    await wait(5000);
    touch(done);
    const came = await heard(s.log, /^say came: /, 30_000);
    check(
      "b-wanted. a Studio chat named while Studio cannot be reached waits, with no lease, and comes in front with one lease once it can",
      !!waiting && frontOf(s.log, "waiting") !== key(second) && asksWhileCut === 0 && !!granted && leases(s.log) === 1 && frontOf(s.log, "came") === key(second) && recordCount(came) > 0,
      `front while cut ${frontOf(s.log, "waiting")}, leases while cut ${asksWhileCut}; then front ${frontOf(s.log, "came")}, leases ${leases(s.log)}, records ${recordCount(came)}; ${said_(pairedLines(s.log))}`,
    );
    await quit(a);
  }

  // ---- b, c, j. A Studio chat in front, drawn natively; a turn on Studio arrives live; one socket.
  if (want("c")) {
    const out = join(temp, "b.txt");
    const [fb, fc] = [flag("b"), flag("c")];
    const tapFrom = tap.connections().length;
    // The timeline's own tree is built only while something asks for it (timeline/access): built
    // every frame here, as --timeline-a11y does, so the window's --a11y reading finds it whole.
    const s = start(a, ["--chat", key(first), "--a11y", out, "200", "--input", `${frames_(a, 8)}; await ${fb}; picture ${pic("b-davanti")}; say b; await ${fc}; ${frames_(a, 2)}; picture ${pic("c-dal-vivo")}; say c`], { env: { ...a.env, CADREGA_SHELL_ACCESSIBILITY: "1" } });
    const granted = await heard(s.log, /paired: «Studio»: its reader granted/, 90_000);
    // With the switch on, Studio's composer page comes in this window (P1a): b is read once it is.
    await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
    await wait(6000);
    touch(fb);
    const beforeTurn = recordCount(await heard(s.log, /^say b: /, 60_000));
    check("b. a Studio chat comes in front from the command line, read under a lease of its own", !!granted && frontOf(s.log, "b") === key(first), `front ${frontOf(s.log, "b")}; ${sight(s.log)}`);
    // Who has the keys on a Studio chat (keyboard.rs `Follow`): with Studio's composer page there
    // (P1a), that page, through the window's pages; with none, its reader (and `f` below, Studio cut
    // off, checks that branch on the same build).
    const sayB = sayOf(s.log, "b") ?? "";
    const withPage = /footer "composer composer@/.test(sayB);
    check("b. a Studio chat with Studio's composer page here: the page has the keys (the window's pages); with none, its reader",
      withPage ? /, focus pages, keyboard composer@/.test(sayB) : /, focus timeline,/.test(sayB),
      `Studio's page ${withPage ? "there" : "not there"}; focus ${/, focus ([^,]+),/.exec(sayB)?.[1] ?? "no say line"}, keyboard ${/, keyboard ([^,]+),/.exec(sayB)?.[1] ?? "-"}`);
    const drawn = existsSync(pic("b-davanti")) ? statSync(pic("b-davanti")).size : 0;
    check("b. drawn natively: the window's own picture of it", drawn > 50_000, `${pic("b-davanti")}, ${drawn} B`);
    const open = connects(tap, tapFrom);
    // P1a: with a Studio chat in front Studio's helper runs too, its client one session of its own
    // (the broker's reads, the helper's client the composer's, until the second trial swaps them),
    // through the relay or by the direct road (then not seen by the tap).
    const helperRuns = /^computer helper: «Studio» starts/m.test(readFileSync(s.log, "utf8"));
    check("j. one `connect` socket from Portatile for the directory and the reader together (P1a: and one for Studio's helper)", open.length >= 1 && open.length <= (helperRuns ? 2 : 1), `${open.length} open (Studio's helper ${helperRuns ? "runs" : "does not run"}); ${connects(tap, tapFrom, false).length} made in this window's life`);
    const idleFrom = frames(tap);
    await wait(60_000);
    measure(`idle a minute, Studio paired, a Studio chat in front: ${said(since(idleFrom, frames(tap)))}`);
    // c. A turn started on Studio, by Studio's own core.
    const words = `Un turno da Studio, dal vivo ${Date.now().toString(36)}`;
    const turnFrom = frames(tap);
    const startedAt = Date.now();
    await rpcAt(coreB)({ method: "run.start", conversationId: first.id, text: words });
    const state = await settled(rpcAt(coreB), first.id);
    measure(`one turn of the demo provider on Studio, read live by Portatile's window: ${said(since(turnFrom, frames(tap)))}; done in ${Date.now() - startedAt} ms`);
    await wait(3000);
    touch(fc);
    const afterTurn = recordCount(await heard(s.log, /^say c: /, 60_000));
    const differs = existsSync(pic("c-dal-vivo")) && existsSync(pic("b-davanti")) && readFileSync(pic("c-dal-vivo")).compare(readFileSync(pic("b-davanti"))) !== 0;
    check(
      "c. a turn started on Studio arrives live: the chat stays in front, read under the one lease it had, more records, the window's picture changes",
      state === "completed" && frontOf(s.log, "c") === key(first) && grants(s.log) === 1 && leases(s.log) === 1 && afterTurn > beforeTurn && differs,
      `turn ${state}; front ${frontOf(s.log, "c")}; records ${beforeTurn} → ${afterTurn}; ${said_(pairedLines(s.log))}`,
    );
    const there = (await studioState(coreB)).chats[first.id];
    check("c. the live ending presented here is also read on Studio",
      there.outcome > studioBefore.chats[first.id].outcome && there.seen === there.outcome,
      JSON.stringify(there));
    await ended(s, 150_000);
    // What a screen reader reads of the Studio chat in front (its reader's tree in the window's).
    const tree = existsSync(out) ? readFileSync(out, "utf8") : "";
    const firstText = "Proponi un menu più semplice per il sito dell'orto";
    check("c. a screen reader reads the Studio chat: its timeline with its first message, no message editor, its header's title and Computer",
      tree.includes('"Conversation timeline"') && tree.includes(firstText) && !tree.includes('"Edit message"') && new RegExp(`"${first.title}" = Studio \\[`).test(tree),
      `timeline ${tree.includes('"Conversation timeline"')}, first message ${tree.includes(firstText)}, an editor offered ${tree.includes('"Edit message"')}, header ${new RegExp(`"${first.title}" = Studio \\[`).test(tree)}`);
    await quit(a);
  }

  // ---- d. Crossing between a Studio chat and Portatile's chat, by keys (⌃⌘→, ⌃⌘←), from project to
  // project in the folders' order the window showed last.
  if (want("d")) {
    const shown = [join(temp, "b.txt"), join(temp, "a.txt")].find(existsSync);
    const folders = shown ? rowsOf(shown).filter((row) => /^expanded|^folded/.test(row.value)).map((row) => row.title) : [];
    const studioFirst = folders.length ? folders.indexOf("orto") < folders.indexOf("bottega") : true;
    const [toward, back] = studioFirst ? ["right", "left"] : ["left", "right"];
    const arrow = (k) => (k === "left" ? "←" : "→");
    const s = start(a, ["--chat", key(first), "--input", `${frames_(a, 7)}; say d0; key ctrl-cmd-${toward}; wait 90; ${frames_(a, 1)}; wait 2000; say d1; key ctrl-cmd-${back}; wait 90; ${frames_(a, 1)}; wait 2000; say d2; wait 1000; key cmd-q`]);
    await heard(s.log, /^say d2: /, 120_000);
    const [d0, d1, d2] = ["d0", "d1", "d2"].map((l) => frontOf(s.log, l));
    check(
      `d. a swipe by keys crosses from a Studio chat to Portatile's chat (⌃⌘${arrow(toward)}) and back (⌃⌘${arrow(back)})`,
      d0 === key(first) && d1 === own.id && d2 === key(first),
      `folders ${folders.join(" → ") || "unknown (no earlier a11y tree)"}; fronts ${d0} → ${d1} → ${d2}`,
    );
    check("d. the Studio reader is asked for once and kept across the crossing", leases(s.log) === 1, said_(pairedLines(s.log)));
    await ended(s, 30_000);
    await quit(a);
  }

  // ---- file. «Apri la scheda File» of the quit sheet, a Studio chat in front.
  if (want("file")) await fileTab(own, first);

  // ---- P1a (gruppo2/p1a, connect-finestra-unica-gruppo2-p1a.md). p1a-start: with the switch on,
  // a Studio chat in front starts Studio's helper in this window: its client with the helper's
  // table, an Electron for its pages beside this window's own, which makes no pill and no deck.
  // p1a-restart: Studio's core restarts; the client ends with 3 (another core), Studio's client
  // and helper start again on the port they had, and the window goes on.
  if (want("p1a-start") || want("p1a-restart")) {
    const [r1, r2] = [flag("p1a-1"), flag("p1a-2")];
    const s = start(a, ["--chat", key(first), "--input", `${frames_(a, 2)}; await ${r1}; ${frames_(a, 2)}; say p1a-1; await ${r2}; ${frames_(a, 2)}; say p1a-2`]);
    const starts = await heard(s.log, /^computer helper: «Studio» starts \(its client --helper, port new\)/m, 120_000);
    const ready = await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
    const log = () => readFileSync(s.log, "utf8");
    touch(r1);
    await heard(s.log, /^say p1a-1: /m, 60_000);
    check("p1a-start. with the switch on, a Studio chat in front starts Studio's helper in this window: its client --helper, its Electron ready, no pill and no deck of its own",
      !!starts && !!ready && /helper: started beside the window's own, for another Computer's pages: no pill, no deck/.test(log()) && frontOf(s.log, "p1a-1") === key(first) && (log().match(/^computer helper: «Studio» starts/gm) ?? []).length === 1,
      `${(log().match(/^computer helper: .*$/gm) ?? []).join(" | ") || "no line of Studio's helper"}; front ${frontOf(s.log, "p1a-1")}`);
    if (want("p1a-restart")) {
      await quit(b);
      await wait(4000);
      coreB = await studio();
      const ended = await heard(s.log, /^computer helper: «Studio»'s client ended \(Some\(3\)\)/m, 180_000);
      const again = await heard(s.log, /^computer helper: «Studio»'s core is another one: its client and helper start again; the app goes on/m, 30_000);
      const restarted = await heard(s.log, /^computer helper: «Studio» starts \(its client --helper, port \d+\)/m, 30_000);
      const readyAgain = await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000, 2);
      touch(r2);
      await heard(s.log, /^say p1a-2: /m, 60_000);
      check("p1a-restart. Studio's core restarts: its client ends with 3, Studio's client and helper start again on the port they had, ready again; the window goes on with the Studio chat in front",
        !!ended && !!again && !!restarted && !!readyAgain && s.child.exitCode === null && s.child.signalCode === null && frontOf(s.log, "p1a-2") === key(first) && !/Cadrega has to quit|core: stopped/.test(log()),
        `${(log().match(/^computer helper: .*$/gm) ?? []).join(" | ")}; front ${frontOf(s.log, "p1a-2")}`);
    }
    await quit(a);
  }

  // ---- p1a-composer. A Studio chat in front: Studio's composer page, its helper's, placed under
  // the native timeline (placed only once it laid out Studio's chat, which it was told by its id
  // there); the native line «Da qui, per ora, la leggi» no longer drawn.
  if (want("p1a-composer")) {
    const fc = flag("p1a-c");
    const s = start(a, ["--chat", key(first), "--input", `${frames_(a, 2)}; await ${fc}; ${frames_(a, 2)}; say p1a-c; beliefs p1a-c`]);
    const ready = await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
    await wait(8000);
    touch(fc);
    await heard(s.log, /^beliefs p1a-c: /m, 60_000);
    const beliefs = /^beliefs p1a-c: (.*)$/m.exec(readFileSync(s.log, "utf8"))?.[1] ?? "";
    const page = `composer@${pin}`;
    const placed = beliefs.split("; ").map((entry) => /^(\S+): at (-?\d+),(-?\d+) (\d+)x(\d+) o([\d.]+)/.exec(entry)).find((m) => m?.[1] === page);
    check("p1a-composer. a Studio chat in front: Studio's composer page placed under its native timeline, the native line gone",
      !!ready && !!placed && +placed[4] > 0 && +placed[5] > 0 && +placed[6] > 0.01 && frontOf(s.log, "p1a-c") === key(first) && !/la leggi/.test(sayOf(s.log, "p1a-c") ?? ""),
      `${placed ? placed[0] : `no ${page} placed`}; front ${frontOf(s.log, "p1a-c")}; ${(readFileSync(s.log, "utf8").match(/^(computer helper|Shell: another Computer's composer).*$/gm) ?? []).join(" | ")}`);
    await quit(a);
  }

  // ---- p1a-cold. A draft on Portatile's chat; then Studio's chat asked cold (its helper not
  // started): the letters typed at once go nowhere, as for this Mac's composer page before it
  // shows a chat (no target, or refused by the helper before its confirmation); once its field is there, a message typed and sent (Return): ONE message on
  // Studio's core, the blind letters in none; back on Portatile's chat, its draft as it was.
  if (want("p1a-cold")) {
    const [c1, c2] = [flag("p1a-cold-1"), flag("p1a-cold-2")];
    const port = await freePort();
    const stamp = Date.now().toString(36);
    const [blind, text] = [`cieca${stamp}`, `ciao studio ${stamp}`];
    const draft = "bozza di Portatile";
    const tapFrom = tap.connections().length;
    // Portatile's field clicked first, as a person does (and as the typing scene does), in a window of
    // the typing scene's size; every key said (CADREGA_CHECK_TYPED), so what was dropped is counted.
    const s = start(a, ["--chat", own.id, "--input", `size 1450 950; ${frames_(a, 2)}; await ${c1}; click 640 902; wait 300; type 20 ${draft}; wait 800; press chat:${key(first)}; type 10 ${blind}; wait 12000; type 20 ${text}; key enter; wait 4000; press chat:${own.id}; wait 2000; say p1a-cold; await ${c2}; ${frames_(a, 1)}`], { port, env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    for (let i = 0; i < 240 && !connects(tap, tapFrom).length; i++) await wait(250);
    await wait(5000);
    touch(c1);
    await heard(s.log, /^say p1a-cold: /m, 120_000);
    await settled(rpcAt(coreB), first.id).catch(() => {});
    const timeline = await rpcAt(coreB)({ method: "timeline.page", conversationId: first.id, scope: "root", limit: 100, wholeRuns: true }).catch(() => ({ items: [] }));
    const texts = (timeline.items ?? []).filter((item) => item.kind === "user").map((item) => String(item.text ?? ""));
    const [sent, blindSent] = [texts.filter((t) => t.includes(text)).length, texts.filter((t) => t.includes(blind)).length];
    const composer = await surfacePage(port, "composer");
    const kept = composer ? await composer.evaluate(`document.querySelector('[data-composer-chat="${own.id}"] textarea')?.value ?? ""`).catch(() => "") : "";
    composer?.close();
    const log = readFileSync(s.log, "utf8");
    // The letters typed before Studio's page shows the chat go nowhere, as for this Mac's composer
    // page (the base's own: no target with no page, refused by the helper before its confirmation).
    check("p1a-cold. Studio's chat asked cold: the letters typed at once are not sent; once its field is there, a message typed and sent: ONE message on Studio's core; back on Portatile, its draft as it was",
      sent === 1 && blindSent === 0 && kept.includes(draft) && frontOf(s.log, "p1a-cold") === own.id,
      `messages with the text on Studio ${sent}, with the blind letters ${blindSent}; Portatile's draft «${kept}»; front ${frontOf(s.log, "p1a-cold")}; ${(log.match(/^computer helper: .*$/gm) ?? []).join(" | ")}`);
    touch(c2);
    await quit(a);
  }

  // ---- p1a-permit. Studio's chat asking a permission, arrived at cold with 1, 3, Escape, ⌘↵ and a
  // letter typed blind for 2 s: the request stays open and nothing typed blind is SENT: keys that
  // are not text dropped while the chat arrives, and once arrived, while the permission waits, the
  // keyboard does not send there (the conductor's rule 8, extended after p1a-7, which queued 6).
  // Then the permission decided (from Studio's side: the scene cannot click its button): ⌘↵ sends
  // what was typed, once.
  if (want("p1a-permit")) {
    const rpcB = rpcAt(coreB);
    const { id } = await rpcB({ method: "conversation.create", title: "Chiede un permesso", provider: "demo", cwd: b.workspace });
    await rpcB({ method: "run.start", conversationId: id, text: "approval" });
    for (const end = Date.now() + 60_000; Date.now() < end; await wait(500)) if (((await rpcB({ method: "bootstrap" })).approvals ?? []).some((x) => x.conversationId === id)) break;
    const open = async () => ((await rpcB({ method: "bootstrap" })).approvals ?? []).filter((x) => x.conversationId === id).length;
    const queued = async () => ((await rpcB({ method: "bootstrap" })).outbox ?? []).filter((m) => m.conversationId === id).length;
    const users = async () => ((await rpcB({ method: "timeline.page", conversationId: id, scope: "root", limit: 100, wholeRuns: true }).catch(() => ({ items: [] }))).items ?? []).filter((item) => item.kind === "user").length;
    const [openBefore, usersBefore] = [await open(), await users()];
    const [fp, fd] = [flag("p1a-permit"), flag("p1a-permit-decided")];
    const blind = Array.from({ length: 8 }, () => ["type 0 1", "wait 50", "type 0 3", "wait 50", "key escape", "wait 50", "key cmd-enter", "wait 50", "type 0 x", "wait 50"]).flat().join("; ");
    const tapFrom = tap.connections().length;
    const s = start(a, ["--chat", own.id, "--input", `${frames_(a, 2)}; await ${fp}; press chat:${pin}/chat/${id}; ${blind}; wait 6000; say p1a-permit; await ${fd}; key cmd-enter; wait 5000; say p1a-permit-decided; ${frames_(a, 1)}`]);
    for (let i = 0; i < 240 && !connects(tap, tapFrom).length; i++) await wait(250);
    await wait(8000);
    touch(fp);
    await heard(s.log, /^say p1a-permit: /m, 120_000);
    const [openAfter, sentBlind, usersAfter] = [await open(), await queued(), await users()];
    const log = readFileSync(s.log, "utf8");
    check("p1a-permit. arrived cold at Studio's chat asking a permission, typing 1, 3, Esc, ⌘↵ and a letter blind: the request still open, nothing sent",
      openBefore === 1 && openAfter === 1 && sentBlind === 0 && usersAfter === usersBefore && frontOf(s.log, "p1a-permit") === `${pin}/chat/${id}`,
      `requests open ${openBefore} → ${openAfter}; queued ${sentBlind}; messages ${usersBefore} → ${usersAfter}; keys said dropped ${(log.match(/a key was not delivered|key .* dropped/g) ?? []).length}; front ${frontOf(s.log, "p1a-permit")}`);
    // Decided from Studio's side; then ⌘↵ in Portatile's window sends what was typed, once.
    const waiting = ((await rpcB({ method: "bootstrap" })).approvals ?? []).find((x) => x.conversationId === id);
    if (waiting) await rpcB({ method: "approval.resolve", conversationId: id, runId: waiting.runId, id: waiting.id, allow: false });
    for (const end = Date.now() + 30_000; Date.now() < end && (await open()); await wait(500));
    await wait(3000);
    touch(fd);
    await heard(s.log, /^say p1a-permit-decided: /m, 60_000);
    await settled(rpcB, id).catch(() => {});
    const [queuedDecided, usersDecided] = [await queued(), await users()];
    check("p1a-permit. the permission decided, ⌘↵ sends what was typed: once",
      (await open()) === 0 && queuedDecided + usersDecided - (sentBlind + usersAfter) === 1,
      `requests open ${await open()}; queued ${sentBlind} → ${queuedDecided}; messages ${usersAfter} → ${usersDecided}`);
    await quit(a);
  }

  // Studio's chats made for the steps below, each its own (a permission asked once, messages counted).
  const studioChat = async (title) => (await rpcAt(coreB)({ method: "conversation.create", title, provider: "demo", cwd: b.workspace })).id;
  const userTexts = async (id) => ((await rpcAt(coreB)({ method: "timeline.page", conversationId: id, scope: "root", limit: 100, wholeRuns: true }).catch(() => ({ items: [] }))).items ?? []).filter((item) => item.kind === "user").map((item) => String(item.text ?? ""));
  const approvalsOf = async (id) => ((await rpcAt(coreB)({ method: "bootstrap" })).approvals ?? []).filter((x) => x.conversationId === id).length;
  const queuedOf = async (id) => ((await rpcAt(coreB)({ method: "bootstrap" })).outbox ?? []).filter((m) => m.conversationId === id).length;

  // ---- p1a-permit-late. Studio's chat in front, its composer page here, the field empty and in
  // view; then a permission comes. ⌘↵, 1, 3, Return and Esc: the request stays open and nothing is
  // sent. There it is decided only by activating one of its controls on purpose (the conductor's
  // rule 5; PermissionCard.tsx `deliberate`): the card never takes the focus by itself, and the keys
  // go where the focus is, as on this Mac's pages (the gate opened by the page's announcement,
  // surfaces/showing.ts; while a permission waits the keyboard does not send, inWindow.ts).
  if (want("p1a-permit-late")) {
    const id = await studioChat("Chiede dopo");
    const fl = flag("p1a-permit-late");
    // ⌘↵ and Return on the empty field, Esc, then 1 and 3: the digits are the reply's text, never
    // the card's choice (no Return after them: that would send them as a reply, rightly).
    const keys = ["key cmd-enter", "wait 120", "key enter", "wait 120", "key escape", "wait 120", "type 0 1", "wait 120", "type 0 3"].join("; ");
    const s = start(a, ["--chat", `${pin}/chat/${id}`, "--input", `${frames_(a, 2)}; await ${fl}; ${keys}; wait 4000; say p1a-permit-late; ${frames_(a, 1)}`], { env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
    await wait(6000);
    const usersBefore = (await userTexts(id)).length;
    await rpcAt(coreB)({ method: "run.start", conversationId: id, text: "approval" });
    for (const end = Date.now() + 60_000; Date.now() < end && !(await approvalsOf(id)); await wait(500));
    const openBefore = await approvalsOf(id);
    // The card drawn in Studio's page before the keys come.
    await wait(3000);
    const usersWith = (await userTexts(id)).length;
    touch(fl);
    await heard(s.log, /^say p1a-permit-late: /m, 60_000);
    const [openAfter, queued, usersAfter] = [await approvalsOf(id), await queuedOf(id), (await userTexts(id)).length];
    check("p1a-permit-late. Studio's chat in front, its field empty and in view, a permission comes: ⌘↵, Return, Esc, 1 and 3 leave it open and send nothing",
      openBefore === 1 && openAfter === 1 && queued === 0 && usersAfter === usersWith && frontOf(s.log, "p1a-permit-late") === `${pin}/chat/${id}`,
      `requests open ${openBefore} → ${openAfter}; queued ${queued}; messages ${usersBefore} → ${usersWith} → ${usersAfter}; front ${frontOf(s.log, "p1a-permit-late")}; the click that decides is not driven here (its button's place in Studio's page is not known to the scene)`);
    await quit(a);
  }

  // ---- p1a-search. Studio's chat in front, its page here; the search (⌘K) opened over it and typed
  // in, then closed: its text was the search's, none of it went to Studio's page (the keyboard's
  // owner is the overlay, and Studio's page is told hidden meanwhile), nothing sent.
  if (want("p1a-search")) {
    const id = await studioChat("Con la ricerca davanti");
    const fs = flag("p1a-search");
    const words = "ricercalocale";
    const s = start(a, ["--chat", `${pin}/chat/${id}`, "--input", `${frames_(a, 2)}; await ${fs}; key cmd-k; wait 1500; type 30 ${words}; wait 800; key escape; wait 1500; key enter; wait 3000; say p1a-search; ${frames_(a, 1)}`], { env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
    await wait(6000);
    touch(fs);
    await heard(s.log, /^say p1a-search: /m, 60_000);
    const log = readFileSync(s.log, "utf8");
    const letters = [...words];
    const toStudio = (log.match(/^typed: shell "(.)" to composer@.*$/gm) ?? []).filter((line) => letters.includes(/"(.)"/.exec(line)?.[1] ?? "")).length;
    const toOverlay = (log.match(/^typed: shell "(.)" to overlay$/gm) ?? []).length;
    const users = await userTexts(id);
    check("p1a-search. the search opened over Studio's chat: its text is the search's, none of it reaches Studio's page, nothing sent",
      toOverlay >= letters.length && toStudio === 0 && !users.some((t) => t.includes(words)) && (await queuedOf(id)) === 0,
      `letters to the search ${toOverlay}, to Studio's page ${toStudio}; Studio's messages ${users.length}`);
    await quit(a);
  }

  // ---- p1a-back. Studio's chat asked cold, a reply typed at once (not taken), Portatile's
  // chat taken before Studio's page confirmed it, then back to Studio's chat: the reply is nowhere,
  // neither on Studio (Return on its empty field sends nothing) nor in Portatile's draft; a word
  // typed once Studio's field is there is sent once.
  if (want("p1a-back")) {
    const id = await studioChat("Rispondo e torno");
    const fb = flag("p1a-back");
    const port = await freePort();
    const stamp = Date.now().toString(36);
    const [reply, word] = [`risposta${stamp}`, `dopo ${stamp}`];
    const tapFrom = tap.connections().length;
    const s = start(a, ["--chat", own.id, "--input", `size 1450 950; ${frames_(a, 2)}; await ${fb}; press chat:${pin}/chat/${id}; type 10 ${reply}; press chat:${own.id}; wait 1500; press chat:${pin}/chat/${id}; wait 12000; key enter; wait 3000; type 20 ${word}; key enter; wait 4000; say p1a-back; ${frames_(a, 1)}`], { port, env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    for (let i = 0; i < 240 && !connects(tap, tapFrom).length; i++) await wait(250);
    await wait(5000);
    touch(fb);
    await heard(s.log, /^say p1a-back: /m, 120_000);
    await settled(rpcAt(coreB), id).catch(() => {});
    const texts = await userTexts(id);
    const composer = await surfacePage(port, "composer");
    const draft = composer ? await composer.evaluate(`document.querySelector('[data-composer-chat="${own.id}"] textarea')?.value ?? ""`).catch(() => "") : "";
    composer?.close();
    check("p1a-back. a reply typed for Studio's chat before its page came, Portatile's chat taken, then back: the reply nowhere (not on Studio, not in Portatile's draft); a word typed once the field is there, sent once",
      texts.length === 1 && texts[0].includes(word) && !texts.some((t) => t.includes(reply)) && !draft.includes(reply) && frontOf(s.log, "p1a-back") === `${pin}/chat/${id}`,
      `Studio's messages ${JSON.stringify(texts.map((t) => t.slice(0, 60)))}; Portatile's draft «${draft}»; front ${frontOf(s.log, "p1a-back")}`);
    await quit(a);
  }

  // ---- p1a-look. Studio's chat in front, its field in view for seconds; «ciao…» then ⌘↵ 60 ms
  // later: sent once (arrived long before, every key goes to the page).
  if (want("p1a-look")) {
    const id = await studioChat("Guardo e scrivo");
    const fk = flag("p1a-look");
    const word = `ciao${Date.now().toString(36)}`;
    const s = start(a, ["--chat", `${pin}/chat/${id}`, "--input", `${frames_(a, 2)}; await ${fk}; type 15 ${word}; wait 60; key cmd-enter; wait 4000; say p1a-look; ${frames_(a, 1)}`], { env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
    await wait(8000);
    touch(fk);
    await heard(s.log, /^say p1a-look: /m, 60_000);
    await settled(rpcAt(coreB), id).catch(() => {});
    const sent = (await userTexts(id)).filter((t) => t.includes(word)).length;
    const log = readFileSync(s.log, "utf8");
    check("p1a-look. Studio's chat in front, its field in view: a word then ⌘↵ 60 ms later sends it once",
      sent === 1,
      `messages with the word on Studio ${sent}; keys typed ${(log.match(/^typed: shell /gm) ?? []).length}`);
    await quit(a);
  }

  // ---- p1a-apri. R2 of the door's reading of P1a: «Apri» (Studio in a window of its own) and
  // Studio's helper inside this window used one folder as Electron's profile, and the second to come
  // quit on Electron's single-instance lock, restarted in a loop. Each has its own now (the window
  // folder for «Apri», `<window folder>/in-window` for this window's: computer_hold.rs
  // `in_window_profile`). In both orders both live: each Electron's profile lock (SingletonLock,
  // `<host>-<pid>`) names a process alive, Studio's field is here, its helper started once.
  if (want("p1a-apri")) {
    // A chat of Studio's made now: the most recent, always drawn in the sidebar (a folder draws its
    // five most recent and the chat in front: after the steps before, the setup's chats fold behind
    // «show more», and run p1a-7's press on one of them fell on nothing, «not drawn»).
    const apriChat = { id: await studioChat("Con Apri aperta") };
    const windowFolder = join(a.data, "computers", pin);
    const alive = (folder) => {
      try {
        if (!lstatSync(join(folder, "SingletonLock")).isSymbolicLink()) return false;
        const pid = Number(/-(\d+)$/.exec(readlinkSync(join(folder, "SingletonLock")))?.[1]);
        return pid > 0 && (process.kill(pid, 0), true);
      } catch {
        return false;
      }
    };
    for (const order of ["apri-first", "chat-first"]) {
      const port = await freePort();
      const go = flag(`p1a-apri-${order}`);
      const name = `p1a-apri-${order}`;
      const script = order === "apri-first"
        ? `${frames_(a, 2)}; await ${go}; key escape; wait 1500; press chat:${key(apriChat)}; wait 15000; say ${name}; ${frames_(a, 1)}`
        : `${frames_(a, 2)}; await ${go}; key escape; wait 6000; say ${name}; ${frames_(a, 1)}`;
      const s = start(a, ["--chat", order === "apri-first" ? own.id : key(apriChat), "--open", "settings:computer", "--input", script], { port });
      if (order === "chat-first") {
        await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
        await wait(4000);
      }
      const page = await computerPage(port);
      // «Apri» is in Studio's detail, which shows once its tile is chosen (ComputerSettings.tsx
      // `ComputerDetail`): the page never writes «Apri Studio» (run p1a-6 waited for it).
      await until(page, `!!document.querySelector(".cp-tiles [data-computer]")`, 30_000, "Studio's tile");
      await press(page, "Studio", ".cp-tiles");
      await until(page, `[...document.querySelectorAll(".cp-detail button")].some((e) => e.textContent.trim() === "Apri" && !e.disabled)`, 30_000, "«Apri» offered in Studio's detail");
      await press(page, "Apri", ".cp-detail");
      for (const end = Date.now() + 60_000; Date.now() < end && !alive(windowFolder); await wait(500));
      page.close();
      touch(go);
      await heard(s.log, new RegExp(`^say ${name}: `, "m"), 120_000);
      const log = readFileSync(s.log, "utf8");
      const starts = (log.match(/^computer helper: «Studio» starts/gm) ?? []).length;
      const line = sayOf(s.log, name) ?? "";
      const [mirror, here] = [alive(windowFolder), alive(join(windowFolder, "in-window"))];
      check(`${name}. «Apri» and Studio's helper in this window live together, each on its own profile: the mirror window there, Studio's field here, its helper started once`,
        mirror && here && starts === 1 && /footer "composer composer@/.test(line),
        `mirror window ${mirror ? "alive" : "not alive"}; this window's helper of Studio ${here ? "alive" : "not alive"}; its starts ${starts}; footer ${/footer ("[^"]*")/.exec(line)?.[1] ?? "-"}`);
      await quit(a);
    }
  }

  // ---- p1a-send-now. The keyboard's two states: a reply typed at once on a cold arrival, then ⌘↵
  // every 400 ms. Nothing reaches the page before its field: the reply is not taken, the
  // sends while it arrives too, and those after find an empty field: NO message. A word typed then
  // and ⌘↵: ONE message on Studio, with the word alone.
  if (want("p1a-send-now")) {
    const id = await studioChat("Invio subito");
    const fs = flag("p1a-send-now");
    const stamp = Date.now().toString(36);
    const [reply, word] = [`risposta${stamp}`, `parola ${stamp}`];
    const sends = Array.from({ length: 20 }, () => "wait 400; key cmd-enter").join("; ");
    const tapFrom = tap.connections().length;
    const s = start(a, ["--chat", own.id, "--input", `${frames_(a, 2)}; await ${fs}; press chat:${pin}/chat/${id}; type 10 ${reply}; ${sends}; wait 3000; type 20 ${word}; key cmd-enter; wait 4000; say p1a-send-now; ${frames_(a, 1)}`], { env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    for (let i = 0; i < 240 && !connects(tap, tapFrom).length; i++) await wait(250);
    await wait(5000);
    touch(fs);
    await heard(s.log, /^say p1a-send-now: /m, 120_000);
    await settled(rpcAt(coreB), id).catch(() => {});
    const texts = await userTexts(id);
    check("p1a-send-now. a reply typed at once, ⌘↵ every 400 ms: nothing sent before the field; a word typed then, sent once, alone",
      texts.length === 1 && texts[0].includes(word) && !texts[0].includes(reply) && (await queuedOf(id)) === 0,
      `Studio's messages ${JSON.stringify(texts.map((t) => t.slice(0, 60)))}`);
    await quit(a);
  }

  // ---- p1a-aba. A reply typed at once for Studio's chat A, B taken before A's page confirmed it,
  // then A again: the reply is nowhere (Return on A's empty field sends nothing); a word typed once
  // A's field is there for its NEW selection is sent once in A; nothing reaches B.
  if (want("p1a-aba")) {
    const [ida, idb] = [await studioChat("Andata"), await studioChat("Passaggio")];
    const fa = flag("p1a-aba");
    const stamp = Date.now().toString(36);
    const [reply, word] = [`ritorno${stamp}`, `in A ${stamp}`];
    const tapFrom = tap.connections().length;
    // A's field clicked after the last press on the sidebar, before typing, as a person does (the
    // keys after a press on a row stay where the base leaves them: docs/connect.md, the limit).
    const s = start(a, ["--chat", own.id, "--input", `size 1450 950; ${frames_(a, 2)}; await ${fa}; press chat:${pin}/chat/${ida}; type 10 ${reply}; press chat:${pin}/chat/${idb}; wait 700; press chat:${pin}/chat/${ida}; wait 12000; click 640 902; wait 300; key enter; wait 3000; type 20 ${word}; key enter; wait 4000; say p1a-aba; ${frames_(a, 1)}`], { env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    for (let i = 0; i < 240 && !connects(tap, tapFrom).length; i++) await wait(250);
    await wait(5000);
    touch(fa);
    await heard(s.log, /^say p1a-aba: /m, 120_000);
    await settled(rpcAt(coreB), ida).catch(() => {});
    const [inA, inB] = [await userTexts(ida), await userTexts(idb)];
    check("p1a-aba. a reply typed for A, B taken, A again: the reply nowhere; a word typed once A's field is there, sent once in A, nothing in B",
      inA.length === 1 && inA[0].includes(word) && !inA[0].includes(reply) && inB.length === 0 && frontOf(s.log, "p1a-aba") === `${pin}/chat/${ida}`,
      `A's messages ${JSON.stringify(inA.map((t) => t.slice(0, 60)))}; B's ${inB.length}; front ${frontOf(s.log, "p1a-aba")}`);
    await quit(a);
  }

  // ---- p1a-permit-tab. The conductor's rule 8: Studio's chat asking a permission, its field
  // focused; ⇧Tab onto the card's buttons, Return and Space on each: the request stays open, nothing
  // sent. In another Computer's page the keyboard never decides a permission.
  if (want("p1a-permit-tab")) {
    const id = await studioChat("Tab sul permesso");
    const ft = flag("p1a-permit-tab");
    const keys = ["key shift-tab", "wait 200", "key enter", "wait 200", "key space", "wait 200", "key shift-tab", "wait 200", "key enter", "wait 200", "key space"].join("; ");
    const s = start(a, ["--chat", `${pin}/chat/${id}`, "--input", `${frames_(a, 2)}; await ${ft}; ${keys}; wait 4000; say p1a-permit-tab; ${frames_(a, 1)}`], { env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
    await wait(6000);
    await rpcAt(coreB)({ method: "run.start", conversationId: id, text: "approval" });
    for (const end = Date.now() + 60_000; Date.now() < end && !(await approvalsOf(id)); await wait(500));
    const openBefore = await approvalsOf(id);
    await wait(3000);
    const usersWith = (await userTexts(id)).length;
    touch(ft);
    await heard(s.log, /^say p1a-permit-tab: /m, 60_000);
    const [openAfter, queued, usersAfter] = [await approvalsOf(id), await queuedOf(id), (await userTexts(id)).length];
    check("p1a-permit-tab. ⇧Tab onto the permission's buttons, Return and Space on each: the request stays open, nothing sent",
      openBefore === 1 && openAfter === 1 && queued === 0 && usersAfter === usersWith,
      `requests open ${openBefore} → ${openAfter}; queued ${queued}; messages ${usersWith} → ${usersAfter}`);
    await quit(a);
  }

  // ---- p1a-jump. The fourth reading of d906018f, rule 1: a confirmation of A arriving after the
  // person chose B (same Computer) wrote A's text in B's field. A reply typed for A while it
  // arrives, B chosen at once, a wait for A's word to come late, then a word typed in B and Return:
  // B's message is the word alone; back in A, Return sends nothing (the reply was dropped).
  if (want("p1a-jump")) {
    const [ida, idb] = [await studioChat("Salto A"), await studioChat("Salto B")];
    const fj = flag("p1a-jump");
    const stamp = Date.now().toString(36);
    const [reply, word] = [`perA${stamp}`, `in B ${stamp}`];
    const tapFrom = tap.connections().length;
    const s = start(a, ["--chat", own.id, "--input", `${frames_(a, 2)}; await ${fj}; press chat:${pin}/chat/${ida}; type 10 ${reply}; press chat:${pin}/chat/${idb}; wait 10000; type 20 ${word}; key enter; wait 3000; press chat:${pin}/chat/${ida}; wait 10000; key enter; wait 4000; say p1a-jump; ${frames_(a, 1)}`], { env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    for (let i = 0; i < 240 && !connects(tap, tapFrom).length; i++) await wait(250);
    await wait(5000);
    touch(fj);
    await heard(s.log, /^say p1a-jump: /m, 120_000);
    await settled(rpcAt(coreB), idb).catch(() => {});
    const [inA, inB] = [await userTexts(ida), await userTexts(idb)];
    check("p1a-jump. a reply typed for A while it arrives, B chosen at once: B's message is the word typed there alone (A's text never in B), nothing sent in A",
      inB.length === 1 && inB[0].includes(word) && !inB[0].includes(reply) && inA.length === 0 && (await queuedOf(ida)) === 0,
      `A's messages ${JSON.stringify(inA.map((t) => t.slice(0, 60)))}; B's ${JSON.stringify(inB.map((t) => t.slice(0, 60)))}`);
    await quit(a);
  }

  // ---- p1b-island. «Rispondo al mini e torno» (P1b): a Studio chat asks a permission while
  // Portatile's own chat is in front with a draft typed; the island says it with its title and
  // «Su «Studio»», its «Apri» brings that chat in front; a press on Portatile's row brings it back,
  // its draft as it was and the keyboard in its field.
  if (want("p1b-island")) {
    const id = await studioChat("Isola chiede");
    const fi = flag("p1b-island");
    const fb = flag("p1b-island-back");
    const port = await freePort();
    const draft = `bozza ${Date.now().toString(36)}`;
    const s = start(a, ["--chat", own.id, "--input", `size 1450 950; ${frames_(a, 2)}; click 640 902; wait 300; type 15 ${draft}; await ${fi}; wait 2000; say p1b-island-away; await ${fb}; press chat:${own.id}; wait 3000; say p1b-island-back; ${frames_(a, 1)}`], { port, env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    await wait(12_000);
    await rpcAt(coreB)({ method: "run.start", conversationId: id, text: "approval" });
    for (const end = Date.now() + 60_000; Date.now() < end && !(await approvalsOf(id)); await wait(500));
    const notch = await surfacePage(port, "notch");
    const seen = notch ? await until(notch, `document.body.innerText.includes("Isola chiede") && document.body.innerText.includes("Studio")`, 60_000, "the island's notice").then(() => true, () => false) : false;
    // «Apri»: the notice's own button (the pill opened first if it shows only its title).
    const apri = `(() => { const b = [...document.querySelectorAll("button")].find((e) => e.textContent.trim() === "Apri"); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`;
    let at = notch ? await notch.evaluate(apri).catch(() => null) : null;
    if (notch && !at) {
      const pill = await notch.evaluate(`(() => { const e = [...document.querySelectorAll("*")].reverse().find((n) => n.children.length === 0 && n.textContent.includes("Isola chiede")); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`).catch(() => null);
      if (pill) await notch.click(pill.x, pill.y);
      await wait(800);
      at = await notch.evaluate(apri).catch(() => null);
    }
    if (notch && at) await notch.click(at.x, at.y);
    notch?.close();
    touch(fi);
    await heard(s.log, /^say p1b-island-away: /m, 60_000);
    const away = frontOf(s.log, "p1b-island-away");
    touch(fb);
    await heard(s.log, /^say p1b-island-back: /m, 60_000);
    const composer = await surfacePage(port, "composer");
    const kept = composer ? await composer.evaluate(`document.querySelector('[data-composer-chat="${own.id}"] textarea')?.value ?? ""`).catch(() => "") : "";
    composer?.close();
    const back = sayOf(s.log, "p1b-island-back") ?? "";
    // Three parts read apart, so a failure says which: the shell told the island (the product),
    // the press came with that chat's key (the click on the island's page, the fragile part), and
    // the chat came in front (the product again).
    const log = readFileSync(s.log, "utf8");
    const wanted = `${pin}/chat/${id}`;
    const told = log.split("\n").some((line) => line.startsWith("notch: tells the island ") && line.includes(wanted));
    const pressed = log.includes(`notch: «Apri» for ${wanted}: brought in front`);
    check("p1b-island. the shell tells the island Studio's chat waiting, and the island shows it (its title, Studio)",
      told && seen, `told ${told}; shown ${seen}`);
    check("p1b-island. «Apri» on the island's notice reaches the shell with that chat's key, and the chat comes in front",
      pressed && away === wanted, `«Apri» ${at ? "clicked" : "not found on the page"}; press heard ${pressed}; front then ${away}`);
    check("p1b-island. back with a press on Portatile's row: Portatile's chat in front, its draft and keyboard as they were",
      frontOf(s.log, "p1b-island-back") === own.id && kept.includes(draft) && /, keyboard composer,/.test(back),
      `front ${frontOf(s.log, "p1b-island-back")}; draft «${kept}»; keyboard ${/, keyboard ([^,]+),/.exec(back)?.[1] ?? "-"}`);
    const waiting = (await rpcAt(coreB)({ method: "bootstrap" })).approvals.find(x => x.conversationId === id);
    if (waiting) await rpcAt(coreB)({ method: "approval.resolve", conversationId: id, runId: waiting.runId, id: waiting.id, allow: false });
    await quit(a);
  }

  // ---- P5, «la rete cade». Each step its own Studio chat, and it leaves the road open and Studio's
  // core up, so that none depends on another (short steps: an audit may be cut at any time).
  //
  // Wire 4 (stage 3, the pages' half): what a Return to Studio leaves on this Mac is no longer P5's
  // kept-draft file. One arbiter per Computer, the helper's main process here (apps/desktop/
  // drafts-store.ts), keeps in ONE file, at the same place, per key (a chat's id, `new` for the
  // launcher): the typed draft and the attempt of a Return, each sealed by this Mac. A Return takes the
  // field's text into an attempt in one write (the draft emptied) and only then sends; with Studio cut
  // off the attempt stays held, and the person sees it as a row above an empty field, to verify
  // («Verifica e completa», or Return on the empty field, sends it once when Studio is back).
  //
  // The arbiter's file as it is (arbiter-file.mjs `readArbiterFile`, probed against the real arbiter in
  // apps/desktop/arbiter-file-reader.test.ts): for each key the sealed bytes of its draft and of its
  // attempt, never opened; a file in a shape it does not know is said as such, never «nothing kept».
  const draftsOf = () => readArbiterFile(join(a.data, "computers", pin, "bozze.json"));
  /**
   * The arbiter's file once a key's draft has stopped changing (each keystroke's save is a durable write
   * of its own, in order): three readings 250 ms apart with the same size, or 15 s.
   */
  const draftSettled = async (key) => {
    let last = draftsOf(), same = 0;
    for (const end = Date.now() + 15_000; same < 3 && Date.now() < end; ) {
      await wait(250);
      const now = draftsOf();
      same = !now.unknown && now.drafts[key] !== undefined && now.drafts[key] === last.drafts[key] ? same + 1 : 0;
      last = now;
    }
    return last;
  };
  /** One key's state in a reading of the arbiter's file, as the checks say it. */
  const keptSaid = (file, key) => file.unknown ?? `draft ${file.drafts[key] ?? 0} bytes, attempt ${file.attempts[key] ?? 0} bytes`;
  // What the person sees in Studio's page, as the recovery scenes read it (c3-recovery-scenes.mjs): the
  // shell's `p3-watch <label>` asks the composer's page (check-p3-page.ts), every 250 ms, for digests and
  // lengths of its field, its held attempt's row and its alert, never their words, until this check has
  // seen what it waits for (or a minute) and says so (`p3-seen-<label>.json`); the script then goes on.
  // The last observation is what the check asserts. Both switches are the checks'.
  const P3_PAGE_ENV = { CADREGA_SHELL_CHECK: "1", CADREGA_CHECK_P3_SCENE: "1" };
  const pageWhen = async (log, label, accept) => {
    const seen = observeWindow(log);
    const end = Date.now() + 60_000;
    let last;
    try {
      for (;;) {
        last = seen.get("page", label) ?? last;
        if ((last && accept(last)) || Date.now() > end) return last;
        await wait(250);
      }
    } finally {
      seen.close();
      touch(join(a.data, `p3-seen-${label}.json`));
    }
  };
  // A text as the page says it (its length and digest), from the text itself or from what the page said.
  // (Not named `said_`: that is this file's own summary of the paired lines, used by the steps above and
  // below inside this same function; a `const` of that name here made every earlier use fail before its line.)
  const textSaid = (text) => (typeof text === "string" ? { length: text.length, hash: digest(text) } : text);
  const sameText = (said, text) => !!said && !!text && said.length === textSaid(text).length && said.hash === textSaid(text).hash;
  // The row's lines for an attempt to verify (apps/renderer/src/attempt.ts `rowLine`), exact.
  const TO_VERIFY = ["Studio non è raggiungibile ora: non l'ha ricevuto.", "Non si sa se Studio l'ha ricevuto.", "Consegna da verificare su Studio.", "Da verificare su Studio."];
  /** The row of an attempt held, with that text, to verify (not sending), above an empty field. */
  const heldRow = (page, text) => !!page?.attempt && sameText(page.attempt.text, text) && page.attempt.state !== "sending" && TO_VERIFY.some((line) => sameText(page.attempt.line, line)) && page.length === 0;
  const rowSaid = (page) => (page ? `row ${page.attempt ? `${page.attempt.state}, ${TO_VERIFY.find((line) => sameText(page.attempt.line, line)) ?? "another line"}` : "none"}, field ${page.length ?? "-"} characters` : "no page reported");
  // How many of Studio's messages in that chat are exactly that text.
  const exactly = (texts, text) => texts.filter((t) => t.trim() === text.trim()).length;
  // Studio's page here and laid out for the chat in front (its arrival over): a few seconds after ready.
  const pageHere = async (s) => {
    await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
    await wait(8000);
  };

  // ---- p5-cut. Studio cut off while I type: what is typed after the cut is kept, sealed, before any
  // Return; the Return sends nothing. P5 kept the text in the field and in its draft file; wire 4 takes
  // it, at the Return, into the attempt held on this Mac (sealed), shown as a row above the field.
  // Before: «kept at the end ≥ kept before the cut + 32 bytes», read after the Return. Now the same
  // growth is read where it is promised, while cut and BEFORE the Return (the draft), and the Return's
  // effect is read as it is: the draft gone into the attempt in one write, the row with that exact text.
  // Then Studio back: the attempt stays held, its row there, and nothing reaches Studio by itself (no
  // Return, no «Verifica e completa»): a hold that only a person's gesture ends.
  if (want("p5-cut")) {
    const id = await studioChat("Rete tagliata");
    const [c1, c2, c3, c4] = [flag("p5-cut-1"), flag("p5-cut-2"), flag("p5-cut-3"), flag("p5-cut-4")];
    const stamp = Date.now().toString(36);
    // What is written after the cut at least 32 bytes long: its draft seals at least two blocks longer.
    const [before, after] = [`metà${stamp}`, ` e il resto scritto dopo il taglio ${stamp}`];
    const s = start(a, ["--chat", `${pin}/chat/${id}`, "--input", `${frames_(a, 2)}; await ${c1}; type 20 ${before}; wait 800; say p5-cut-1; await ${c2}; type 20 ${after}; wait 1500; p3-watch p5-cut-typed; say p5-cut-2; await ${c3}; key enter; p3-watch p5-cut-row; say p5-cut; await ${c4}; p3-watch p5-cut-back; say p5-cut-back; ${frames_(a, 1)}`], { env: { ...a.env, ...P3_PAGE_ENV, CADREGA_CHECK_TYPED: "1" } });
    await pageHere(s);
    touch(c1);
    await heard(s.log, /^say p5-cut-1: /m, 60_000);
    // The draft as kept before the cut, once its saves have landed.
    const mid = await draftSettled(id);
    gates.b.cut();
    await wait(4000);
    touch(c2);
    // The field as the person sees it before the Return (the text typed, as the window typed it).
    // (Its length within two characters of the text: an accented letter may come as two.)
    const near = (page) => typeof page?.length === "number" && Math.abs(page.length - (before + after).length) <= 2;
    const field = await pageWhen(s.log, "p5-cut-typed", near);
    await heard(s.log, /^say p5-cut-2: /m, 60_000);
    // While cut, before any Return: what was written after the cut is kept too, not only what came before.
    const typed = await draftSettled(id);
    touch(c3);
    // The row holds exactly what the field showed.
    const shown = field && { length: field.length, hash: field.hash };
    const row = await pageWhen(s.log, "p5-cut-row", (page) => heldRow(page, shown));
    await heard(s.log, /^say p5-cut: /m, 60_000);
    const sent = (await userTexts(id)).filter((t) => t.includes(before)).length;
    const kept = draftsOf();
    gates.b.open();
    // Its client dials again within its backoff (at most 10 s), its page's link with it: nothing by itself.
    await wait(15_000);
    touch(c4);
    const backRow = await pageWhen(s.log, "p5-cut-back", (page) => heldRow(page, shown));
    await heard(s.log, /^say p5-cut-back: /m, 60_000);
    const byItself = (await userTexts(id)).filter((t) => t.includes(before)).length;
    const backFile = draftsOf();
    const grew = (typed.drafts[id] ?? 0) >= (mid.drafts[id] ?? 0) + 32;
    check("p5-cut. Studio cut off while I type: what is typed after the cut is kept on this Mac, sealed, before any Return; Return sends nothing and holds it, sealed, as the row above the field; Studio back, nothing by itself",
      sent === 0 && byItself === 0 && ![mid, typed, kept, backFile].some((f) => f.unknown || f.raw.includes(stamp)) &&
        mid.drafts[id] > 0 && grew && !typed.attempts[id] &&
        !kept.drafts[id] && kept.attempts[id] > 0 && !backFile.drafts[id] && backFile.attempts[id] > 0 &&
        near(shown) && heldRow(row, shown) && heldRow(backRow, shown),
      `messages with the text on Studio ${sent}; before the cut ${keptSaid(mid, id)}; while cut, before the Return ${keptSaid(typed, id)} (what was written after the cut ${grew ? "kept" : "NOT kept"}); after the Return ${keptSaid(kept, id)}; text in clear ${[mid, typed, kept, backFile].some((f) => f.raw.includes(stamp))}; once Studio back, by itself ${byItself} (${keptSaid(backFile, id)}; ${rowSaid(backRow)}); the field before the Return ${shown ? `${shown.length} characters, ${sameText(shown, before + after) ? "the text typed" : "not exactly the text typed"}` : "not reported"}; ${rowSaid(row)}${row?.attempt ? `, its text ${sameText(row.attempt.text, shown) ? "the field's" : "another"}` : ""}`);
    await quit(a);
  }

  // ---- p5-back. Cut, a reply and Return (not sent), back: Return again sends it ONCE.
  // P5 kept the text in the field and its draft in its file until the second Return; wire 4 holds it as
  // the attempt the first Return made (sealed, its row above an empty field), and the second Return, on
  // that empty field, completes it (`claim`): ONE message, and nothing is left kept.
  if (want("p5-back")) {
    const id = await studioChat("Rete che torna");
    const [b1, b2] = [flag("p5-back-1"), flag("p5-back-2")];
    const text = `torna${Date.now().toString(36)}`;
    const s = start(a, ["--chat", `${pin}/chat/${id}`, "--input", `${frames_(a, 2)}; await ${b1}; type 20 ${text}; key enter; p3-watch p5-back-held; say p5-back-1; await ${b2}; p3-watch p5-back-before; key enter; p3-watch p5-back-after; say p5-back; ${frames_(a, 1)}`], { env: { ...a.env, ...P3_PAGE_ENV, CADREGA_CHECK_TYPED: "1" } });
    await pageHere(s);
    gates.b.cut();
    await wait(4000);
    touch(b1);
    const held = await pageWhen(s.log, "p5-back-held", (page) => heldRow(page, text));
    await heard(s.log, /^say p5-back-1: /m, 60_000);
    const whileCut = (await userTexts(id)).filter((t) => t.includes(text)).length;
    const cutFile = draftsOf();
    gates.b.open();
    // Its client dials again within its backoff (at most 10 s), its page's link with it.
    await wait(15_000);
    // Just before the person's Return: nothing on Studio, the attempt still held (nothing by itself).
    const before = exactly(await userTexts(id), text);
    const beforeFile = draftsOf();
    touch(b2);
    const still = await pageWhen(s.log, "p5-back-before", (page) => heldRow(page, text));
    const after = await pageWhen(s.log, "p5-back-after", (page) => !page.attempt);
    await heard(s.log, /^say p5-back: /m, 60_000);
    await settled(rpcAt(coreB), id).catch(() => {});
    const sent = exactly(await userTexts(id), text);
    const queued = await queuedOf(id);
    const afterFile = draftsOf();
    check("p5-back. Studio cut off, Return not sent (held, its row); Studio back, nothing by itself; Return again: ONE message, and nothing is left kept",
      whileCut === 0 && before === 0 && sent === 1 && queued === 0 &&
        ![cutFile, beforeFile, afterFile].some((f) => f.unknown || f.raw.includes(text)) &&
        cutFile.attempts[id] > 0 && !cutFile.drafts[id] && beforeFile.attempts[id] > 0 && !beforeFile.drafts[id] &&
        !afterFile.attempts[id] && !afterFile.drafts[id] &&
        heldRow(held, text) && heldRow(still, text) && !!after && !after.attempt,
      `while cut ${whileCut} (${keptSaid(cutFile, id)}; ${rowSaid(held)}); just before the Return ${before} (${keptSaid(beforeFile, id)}; ${rowSaid(still)}); after ${sent}; queued ${queued}; then ${keptSaid(afterFile, id)}; ${rowSaid(after)}; text in clear ${[cutFile, beforeFile, afterFile].some((f) => f.raw.includes(text))}`);
    await quit(a);
  }

  // ---- p5-reopen. A half-written reply, the app closed and opened again: the draft is there.
  // As P5: kept sealed while closed, sent once. Read now from the arbiter's file (the draft of that
  // chat, no attempt), and in the field the person sees before the Return (its digest, the text typed).
  if (want("p5-reopen")) {
    const id = await studioChat("Da finire domani");
    const [r1, r2] = [flag("p5-reopen-1"), flag("p5-reopen-2")];
    const text = `domani${Date.now().toString(36)}`;
    const first_ = start(a, ["--chat", `${pin}/chat/${id}`, "--input", `${frames_(a, 2)}; await ${r1}; type 20 ${text}; wait 2000; say p5-reopen-1; ${frames_(a, 1)}`], { env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    await pageHere(first_);
    touch(r1);
    await heard(first_.log, /^say p5-reopen-1: /m, 60_000);
    await quit(a);
    const closed = draftsOf();
    const again = start(a, ["--chat", `${pin}/chat/${id}`, "--input", `${frames_(a, 2)}; await ${r2}; p3-watch p5-reopen-before; key enter; p3-watch p5-reopen-after; say p5-reopen; ${frames_(a, 1)}`], { env: { ...a.env, ...P3_PAGE_ENV, CADREGA_CHECK_TYPED: "1" } });
    await pageHere(again);
    // Just before the person's Return: nothing on Studio, the draft still kept.
    const before = exactly(await userTexts(id), text);
    const beforeFile = draftsOf();
    touch(r2);
    const shown = await pageWhen(again.log, "p5-reopen-before", (page) => sameText(page, text));
    const after = await pageWhen(again.log, "p5-reopen-after", (page) => page.length === 0 && !page.attempt);
    await heard(again.log, /^say p5-reopen: /m, 60_000);
    await settled(rpcAt(coreB), id).catch(() => {});
    const texts = await userTexts(id);
    const afterFile = draftsOf();
    check("p5-reopen. a half-written reply, the app closed and opened again: its draft is there (in the field, kept sealed meanwhile), Return sends it once",
      ![closed, beforeFile, afterFile].some((f) => f.unknown || f.raw.includes(text)) &&
        closed.drafts[id] > 0 && !closed.attempts[id] && beforeFile.drafts[id] > 0 && !beforeFile.attempts[id] &&
        before === 0 && sameText(shown, text) && !shown?.attempt &&
        exactly(texts, text) === 1 && !afterFile.drafts[id] && !afterFile.attempts[id] && !!after && after.length === 0 && !after.attempt,
      `kept while closed: ${keptSaid(closed, id)}, in clear ${closed.raw.includes(text)}; just before the Return ${before}, ${keptSaid(beforeFile, id)}, the field ${shown ? (sameText(shown, text) ? "shows the text typed" : `shows ${shown.length} other characters`) : "not reported"}; Studio's messages ${JSON.stringify(texts.map((t) => t.slice(0, 40)))}; then ${keptSaid(afterFile, id)}; ${rowSaid(after)}`);
    await quit(a);
  }

  // ---- p5-restart. A half-written reply, Studio's core restarts (code 3): its page comes back with it.
  // As P5, read now from the arbiter's file (the draft, no attempt) and the field the person sees. The
  // client's end with code 3 is now read as seen or not (before, a missed line still counted as seen).
  if (want("p5-restart")) {
    const id = await studioChat("Core che riparte");
    const [t1, t2] = [flag("p5-restart-1"), flag("p5-restart-2")];
    const text = `riparte${Date.now().toString(36)}`;
    const s = start(a, ["--chat", `${pin}/chat/${id}`, "--input", `${frames_(a, 2)}; await ${t1}; type 20 ${text}; wait 2000; say p5-restart-1; await ${t2}; p3-watch p5-restart-before; key enter; p3-watch p5-restart-after; say p5-restart; ${frames_(a, 1)}`], { env: { ...a.env, ...P3_PAGE_ENV, CADREGA_CHECK_TYPED: "1" } });
    await pageHere(s);
    touch(t1);
    await heard(s.log, /^say p5-restart-1: /m, 60_000);
    await quit(b);
    await wait(4000);
    coreB = await studio();
    const ended3 = !!(await heard(s.log, /^computer helper: «Studio»'s client ended \(Some\(3\)\)/m, 180_000));
    await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000, 2);
    await wait(8000);
    // Just before the person's Return: nothing on Studio, the draft still kept.
    const before = exactly(await userTexts(id), text);
    const beforeFile = draftsOf();
    touch(t2);
    const shown = await pageWhen(s.log, "p5-restart-before", (page) => sameText(page, text));
    const after = await pageWhen(s.log, "p5-restart-after", (page) => page.length === 0 && !page.attempt);
    await heard(s.log, /^say p5-restart: /m, 60_000);
    await settled(rpcAt(coreB), id).catch(() => {});
    const texts = await userTexts(id);
    const afterFile = draftsOf();
    check("p5-restart. a half-written reply, Studio's core restarts (code 3): its page comes back with the draft in the field, Return sends it once",
      ended3 && ![beforeFile, afterFile].some((f) => f.unknown || f.raw.includes(text)) &&
        before === 0 && beforeFile.drafts[id] > 0 && !beforeFile.attempts[id] && sameText(shown, text) && !shown?.attempt &&
        exactly(texts, text) === 1 && !afterFile.drafts[id] && !afterFile.attempts[id] && !!after && after.length === 0 && !after.attempt,
      `client ended with 3 ${ended3}; just before the Return ${before}, ${keptSaid(beforeFile, id)}, the field ${shown ? (sameText(shown, text) ? "shows the text typed" : `shows ${shown.length} other characters`) : "not reported"}; Studio's messages ${JSON.stringify(texts.map((t) => t.slice(0, 40)))}; then ${keptSaid(afterFile, id)}; ${rowSaid(after)}`);
    await quit(a);
  }

  // ---- Pictures of the window, read by the scene (p2-chip's way back from Studio's launcher, whose
  // page is never read from here): a PNG as the shell writes it (`picture`), 8-bit RGB(A), not
  // interlaced (scripts/shell/timeline-compare.mjs `decodePng`, the same reading). Geometry in the
  // window's points: the picture's width over the window's (`size 1450 950`).
  function decodePng(buffer) {
    if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
    let at = 8, width = 0, height = 0, type = 0;
    const data = [];
    while (at < buffer.length) {
      const length = buffer.readUInt32BE(at), kind = buffer.toString("latin1", at + 4, at + 8), body = buffer.subarray(at + 8, at + 8 + length);
      if (kind === "IHDR") {
        width = body.readUInt32BE(0);
        height = body.readUInt32BE(4);
        type = body[9];
        if (body[8] !== 8 || ![2, 6].includes(type) || body[12]) throw new Error("only 8-bit RGB(A), not interlaced");
      } else if (kind === "IDAT") data.push(body);
      else if (kind === "IEND") break;
      at += 12 + length;
    }
    const channels = type === 6 ? 4 : 3, stride = width * channels, raw = inflateSync(Buffer.concat(data)), out = new Uint8Array(width * height * 4);
    let previous = new Uint8Array(stride);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), current = new Uint8Array(stride);
      for (let i = 0; i < stride; i++) {
        const a = i >= channels ? current[i - channels] : 0, b = previous[i], c = i >= channels ? previous[i - channels] : 0;
        let v = line[i];
        if (filter === 1) v += a;
        else if (filter === 2) v += b;
        else if (filter === 3) v += (a + b) >> 1;
        else if (filter === 4) {
          const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        current[i] = v & 255;
      }
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        out[o] = current[x * channels];
        out[o + 1] = current[x * channels + 1];
        out[o + 2] = current[x * channels + 2];
        out[o + 3] = channels === 4 ? current[x * channels + 3] : 255;
      }
      previous = current;
    }
    return { width, height, data: out };
  }
  const WINDOW_WIDTH = 1450;
  const picture = (file) => {
    const img = decodePng(readFileSync(file));
    return { ...img, scale: img.width / WINDOW_WIDTH, luma: (x, y) => { const o = (y * img.width + x) * 4; return 0.2126 * img.data[o] + 0.7152 * img.data[o + 1] + 0.0722 * img.data[o + 2]; } };
  };
  // The runs of [from, to) where `on(i)` holds, as [first, last].
  const runsOf = (from, to, on) => {
    const out = [];
    let start = -1;
    for (let i = from; i < to; i++) {
      if (on(i) && start < 0) start = i;
      else if (!on(i) && start >= 0) out.push([start, i - 1]), (start = -1);
    }
    if (start >= 0) out.push([start, to - 1]);
    return out;
  };
  // A text's pixels as the theme draws the chips' labels and the menus' rows (the placeholder, the
  // note under the field and the model's chip are dimmer: measured on the launcher as the shell drew
  // it, the chips' labels reach 252, the rest of the page stays under 160).
  const BRIGHT = 200;
  // Studio's launcher's bar as drawn, in Studio's page's place (`placed`, points): the first band of
  // bright text from the top, split into chips where a gap is wider than 22 points (a glyph is 12 from
  // its label, a chip 35 from the next). Each chip in points.
  function launcherChips(file, placed) {
    const img = picture(file), s = img.scale;
    const [x0, y0, w, h] = placed.map((v) => Math.round(v * s));
    const bright = (x, y) => img.luma(x, y) >= BRIGHT;
    const band = runsOf(y0, Math.min(y0 + h, img.height), (y) => { for (let x = x0; x < x0 + w; x++) if (bright(x, y)) return true; return false; })[0];
    if (!band) return { error: "no bright text on Studio's page" };
    const chips = [];
    for (const [a, b] of runsOf(x0, x0 + w, (x) => { for (let y = band[0]; y <= band[1]; y++) if (bright(x, y)) return true; return false; })) {
      const last = chips.at(-1);
      if (last && (a - last[1]) / s < 22) last[1] = b;
      else chips.push([a, b]);
    }
    return { chips: chips.map(([a, b]) => ({ x: a / s, w: (b - a + 1) / s, y: band[0] / s, h: (band[1] - band[0] + 1) / s })) };
  }
  // The rows of the menu a chip opened: bright text new in `after` against `before` (its luma moved by
  // more than 40), below the chip, from its left edge over the menu's width (300 points, ContextBar's
  // «Lavora in»), as bands from the top at least 6 points high (a text's line, never a rim). Each row
  // as the middle of its text, in points.
  function menuRows(beforeFile, afterFile, chip) {
    const before = picture(beforeFile), after = picture(afterFile), s = after.scale;
    const [x0, x1] = [Math.max(0, Math.round((chip.x - 12) * s)), Math.min(after.width, Math.round((chip.x + 320) * s))];
    const y0 = Math.round((chip.y + chip.h + 4) * s);
    const fresh = (x, y) => after.luma(x, y) >= BRIGHT && Math.abs(after.luma(x, y) - before.luma(x, y)) > 40;
    return runsOf(y0, after.height, (y) => { for (let x = x0; x < x1; x++) if (fresh(x, y)) return true; return false; })
      .filter(([a, b]) => (b - a + 1) / s >= 6)
      .map(([a, b]) => {
        const cols = runsOf(x0, x1, (x) => { for (let y = a; y <= b; y++) if (fresh(x, y)) return true; return false; });
        return { x: (cols[0][0] + cols.at(-1)[1] + 1) / 2 / s, y: (a + b + 1) / 2 / s };
      });
  }
  const middle = (r) => ({ x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) });

  // ---- P2, the launcher (gruppo2/launcher): a new chat on Studio from this window, its page
  // Studio's composer in its new chat's mode. Each step on its own (Studio's core up and its road
  // open at its end), like the p1a-* and p5-* ones; none needs another to have run. A Computer's new
  // chat never comes in front from the command line (`--chat <pin>/new` gives this Mac's new chat,
  // main.rs): each step goes there as a person does, from this Mac's new chat, by Studio's row in
  // «Lavora in» (`toStudioLauncher`), and checks it is there, the keyboard Studio's page's, before it
  // types anything. Each step also checks that no chat was born on Portatile.
  const launcherKey = `${pin}/new`;
  const studioPage = `composer@${pin}`;
  const studioIds = async () => new Set(((await rpcAt(coreB)({ method: "bootstrap" })).conversations ?? []).map((c) => c.id));
  const newOnStudio = async (before) => [...(await studioIds())].filter((id) => !before.has(id));
  const portatileIds = async () => new Set(((await rpcAt(await coreUp(a))({ method: "bootstrap" })).conversations ?? []).map((c) => c.id));
  const newOnPortatile = async (before) => [...(await portatileIds())].filter((id) => !before.has(id));
  // What the window said of the launcher: its own lines and those of Studio's page's requests.
  const launcherSaid = (log) => (readFileSync(log, "utf8").match(/^(launcher|--chat|computer helper): .*$/gm) ?? []).filter((l) => !/ is ready| starts| started/.test(l)).join(" | ") || "nothing said";
  // Studio's page's band at its top, as the shell hears it (step f's reading), after line `from`.
  const pageTops = (log, from = 0) =>
    readFileSync(log, "utf8").split("\n").slice(from)
      .filter((l) => l.startsWith(`helper: Request { from: "${studioPage}", request: Footer {`))
      .map((l) => Math.max(...[...l.matchAll(/top: ([0-9.]+)/g)].map((m) => Number(m[1]))))
      .filter(Number.isFinite);
  const keyboardOf = (say) => /, keyboard ([^,]+),/.exec(say ?? "")?.[1] ?? "-";
  // From this Mac's new chat to Studio's launcher, as a person goes: this Mac's composer page (its
  // DevTools, never Studio's) shows the shell's list with Studio, its chip pressed, then Studio's
  // row. What was measured on the way: the chip, the chip as it is drawn with Studio's project and
  // name (its labels' text nodes changed for one layout, then back), the menu's rows, and where the
  // row of this Mac is from the chip (p2-chip's way back).
  async function toStudioLauncher(port) {
    const composer = await surfacePage(port, "composer", 120_000);
    if (!composer) return { error: "no composer page of this Mac" };
    try {
      const listed = await until(composer, `new Promise((done) => { const stop = window.cadregaDesktop.shell.onContext((c) => { if (c && c.launcher && c.launcher.computers.some((m) => m.name === "Studio")) { stop(); done(c.launcher); } }); setTimeout(() => { stop(); done(null); }, 1500); })`, 90_000, "the launcher's list with Studio");
      const measured = await until(composer, `(() => {
        const bar = document.querySelector('[data-composer-chat="new"] .cb-bar');
        const chips = bar ? [...bar.querySelectorAll(':scope > .cb-chip')] : [];
        if (chips.length < 2) return null;
        const r = (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
        const chip = r(chips[1]);
        const texts = chips.slice(0, 2).map((c) => c.querySelector(".cb-label")?.firstChild);
        if (texts.some((t) => !t || t.nodeType !== Node.TEXT_NODE)) return null;
        const was = texts.map((t) => t.data);
        texts[0].data = ${JSON.stringify(b.workspace.split("/").pop())};
        texts[1].data = "Studio";
        const there = r(chips[1]);
        texts.forEach((t, i) => (t.data = was[i]));
        return { chip, there, label: was[1] };
      })()`, 30_000, "the chip «Lavora in»");
      const mid = (rect) => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
      await composer.click(mid(measured.chip).x, mid(measured.chip).y);
      const menu = await until(composer, `(() => {
        const items = [...document.querySelectorAll('.ctx-where-menu [role^="menuitem"]')];
        if (items.length < 2) return null;
        return items.map((e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, label: e.textContent.trim(), id: e.dataset.whereComputer ?? null }; });
      })()`, 10_000, "the chip's menu");
      // The row of this Mac from the chip: the menu below it, its left on the chip's (CxMenu).
      const offset = { dx: mid(menu[0]).x - measured.chip.x, dy: mid(menu[0]).y - measured.chip.y };
      // Studio's row by its Computer's key (the shell's list, `data-where-computer`), never by its
      // words (delivery 2: they say the Computer's readiness too).
      const studioId = listed?.computers.find((m) => m.name === "Studio")?.id;
      const row = studioId ? menu.find((item) => item.id === studioId) : undefined;
      if (!row) return { listed, measured, menu, offset, error: "no row «Studio» in the chip's menu" };
      await composer.click(mid(row).x, mid(row).y);
      return { listed, measured, menu, offset };
    } catch (error) {
      return { error: error.message };
    } finally {
      composer.close();
    }
  }
  // Studio's launcher reached, its page here and ready (8 s after its helper's ready, as `pageHere`),
  // then the script says where it is (`say <label>`, after flag `go`): in front Studio's new chat, the
  // keyboard its page's. Nothing is typed unless this holds; else the step fails with its words.
  async function atStudioLauncher(s, port, go, label, keyboard = studioPage) {
    const way = await toStudioLauncher(port);
    if (keyboard === studioPage) {
      await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
      await wait(8000);
    } else await wait(4000);
    touch(go);
    await heard(s.log, new RegExp(`^say ${label}: `, "m"), 60_000);
    const say = sayOf(s.log, label);
    const ok = !way.error && frontOf(s.log, label) === launcherKey && (keyboard === studioPage ? keyboardOf(say) === studioPage : keyboardOf(say) !== "composer");
    const where = `${way.error ? `the way there: ${way.error}; ` : ""}front ${frontOf(s.log, label) ?? "-"}, keyboard ${keyboardOf(say)}`;
    if (!ok) check(`${label.replace(/-at$/, "")}. NOT on Studio's launcher with its keyboard: nothing typed`, false, `${where}; ${launcherSaid(s.log)}`);
    return { ok, way, say, where };
  }

  // ---- p2-new. Studio's launcher reached by its row in «Lavora in», its page here: a message typed
  // and sent (Return) makes ONE chat on Studio, in the project Studio lists, with the message once,
  // and none on Portatile. Where the window goes is the conductor's (B): into that chat only if
  // Studio's catalog lists it when the send answered (the page's Created, after `run.start`); else it
  // stays on the launcher, Studio's page saying where the chat is (its band, as step f reads it; its
  // words are proved by composerOtherPage.test.ts), and the chat's row arrives. It passes either way.
  // Measured: landed at the Created or not, and the ms from the Created to the catalog's row
  // (negative: listed before). The check's lines (`launcher::lands`, `paired: … lists the chat`).
  if (want("p2-new")) {
    const port = await freePort();
    const [n0, n1, n2] = [flag("p2-new-0"), flag("p2-new-1"), flag("p2-new-2")];
    const text = `nuova dal portatile ${Date.now().toString(36)}`;
    const before = await studioIds();
    const s = start(a, ["--chat", "new", "--input", `size 1450 950; ${frames_(a, 2)}; await ${n0}; ${frames_(a, 2)}; say p2-new-at; await ${n1}; type 20 ${text}; key enter; wait 6000; say p2-new; await ${n2}; ${frames_(a, 1)}`], { port, env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    const here = await portatileIds();
    const at = await atStudioLauncher(s, port, n0, "p2-new-at");
    if (at.ok) {
      touch(n1);
      await heard(s.log, /^say p2-new: /m, 90_000);
      const made = await newOnStudio(before);
      const id = made[0];
      if (id) await settled(rpcAt(coreB), id).catch(() => {});
      const sent = id ? exactly(await userTexts(id), text) : 0;
      const chat = id ? ((await rpcAt(coreB)({ method: "bootstrap" })).conversations ?? []).find((c) => c.id === id) : undefined;
      const lines = readFileSync(s.log, "utf8").split("\n");
      const line = id ? lines.findIndex((l) => l.startsWith(`computer helper: «Studio»'s new chat ${id} at `)) : -1;
      const created = line < 0 ? null : / at (\d+): (.*)$/.exec(lines[line]);
      const landed = !!created && /brought in front/.test(created[2]);
      const listed = id ? await heard(s.log, new RegExp(`^paired: «Studio» lists the chat ${id} at \\d+`), 30_000) : undefined;
      const gap = created && listed ? Number(/ at (\d+)$/.exec(listed)?.[1]) - Number(created[1]) : undefined;
      const front = frontOf(s.log, "p2-new");
      const tops = line < 0 ? [] : pageTops(s.log, line + 1);
      const born = await newOnPortatile(here);
      measure(`p2-new: landed at the Created ${landed ? "yes" : "no"}; Studio's catalog row ${gap === undefined || !Number.isFinite(gap) ? "not seen" : `${gap} ms after the Created`}`);
      const where = landed ? front === `${pin}/chat/${id}` : !!created && front === launcherKey && !!listed && tops.some((top) => top > 0);
      check("p2-new. Studio's launcher reached by its row in «Lavora in»: a message sent makes ONE chat on Studio, in its project, the message once, none on Portatile; then that chat in front (listed at the Created), or the launcher saying where it is and its row arriving",
        made.length === 1 && sent === 1 && !!chat?.cwd?.startsWith(b.workspace) && born.length === 0 && where,
        `${at.where}; new chats on Studio ${made.length}, on Portatile ${born.length}; messages with the text ${sent}; its project ${chat?.cwd ?? "-"}; landed ${landed ? "yes" : "no"} (${created?.[2] ?? "no Created line"}); front ${front}; the row ${listed ? "arrived" : "not seen"}; the page's band after the Created ${tops.join(", ") || "none reported"}; ${launcherSaid(s.log)}`);
      touch(n2);
    }
    await quit(a);
  }

  // ---- p2-down. Studio's launcher reached, its page here, then Studio cut off: Return makes no chat
  // (503, not received). P5 kept the draft under `new` and the text in the field; wire 4 (stage 3) holds
  // the launcher's attempt under `new` on this Mac (sealed), its row above an empty field. Studio back,
  // nothing is made by itself; Return again on that empty field completes the attempt: ONE chat with the
  // message once, and nothing is left kept under `new`. Nothing is born on Portatile.
  if (want("p2-down")) {
    const port = await freePort();
    const [d0, d1, d2] = [flag("p2-down-0"), flag("p2-down-1"), flag("p2-down-2")];
    const text = `rete giu ${Date.now().toString(36)}`;
    const before = await studioIds();
    const s = start(a, ["--chat", "new", "--input", `size 1450 950; ${frames_(a, 2)}; await ${d0}; ${frames_(a, 2)}; say p2-down-at; await ${d1}; type 20 ${text}; key enter; p3-watch p2-down-held; say p2-down-1; await ${d2}; p3-watch p2-down-before; key enter; wait 6000; say p2-down; ${frames_(a, 1)}`], { port, env: { ...a.env, ...P3_PAGE_ENV, CADREGA_CHECK_TYPED: "1" } });
    const here = await portatileIds();
    const at = await atStudioLauncher(s, port, d0, "p2-down-at");
    if (at.ok) {
      gates.b.cut();
      await wait(4000);
      touch(d1);
      const held = await pageWhen(s.log, "p2-down-held", (page) => heldRow(page, text));
      await heard(s.log, /^say p2-down-1: /m, 60_000);
      const whileCut = (await newOnStudio(before)).length;
      const cutFile = draftsOf();
      gates.b.open();
      // Its client dials again within its backoff (at most 10 s), its page's link with it.
      await wait(15_000);
      const byItself = (await newOnStudio(before)).length;
      const beforeFile = draftsOf();
      touch(d2);
      const still = await pageWhen(s.log, "p2-down-before", (page) => heldRow(page, text));
      await heard(s.log, /^say p2-down: /m, 60_000);
      const made = await newOnStudio(before);
      if (made[0]) await settled(rpcAt(coreB), made[0]).catch(() => {});
      const sent = made[0] ? exactly(await userTexts(made[0]), text) : 0;
      const afterFile = draftsOf();
      const born = await newOnPortatile(here);
      check("p2-down. Studio cut off: its launcher's Return makes no chat and holds the attempt (sealed, its row); Studio back, nothing made by itself; Return again: ONE chat with the message once, nothing left kept; none on Portatile",
        whileCut === 0 && byItself === 0 && made.length === 1 && sent === 1 && born.length === 0 &&
          ![cutFile, beforeFile, afterFile].some((f) => f.unknown || f.raw.includes(text)) &&
          cutFile.attempts.new > 0 && !cutFile.drafts.new && beforeFile.attempts.new > 0 && !beforeFile.drafts.new &&
          !afterFile.attempts.new && !afterFile.drafts.new &&
          heldRow(held, text) && heldRow(still, text),
        `${at.where}; chats made while cut ${whileCut} (${keptSaid(cutFile, "new")}; ${rowSaid(held)}), by themselves once back ${byItself} (${keptSaid(beforeFile, "new")}; ${rowSaid(still)}); after the Return ${made.length} chat(s), messages with the text ${sent}; then ${keptSaid(afterFile, "new")}; text in clear ${[cutFile, beforeFile, afterFile].some((f) => f.raw.includes(text))}; born on Portatile ${born.length}; ${launcherSaid(s.log)}`);
    }
    gates.b.open();
    await quit(a);
  }

  // ---- p2-away. Studio cut off before its row is chosen: no page of it comes, so no field; the
  // column says the native line («non è raggiungibile ora»). The keyboard is not this Mac's page's
  // (checked before typing): a Return there makes nothing, on Studio or on Portatile. Studio back:
  // its page comes in place of the line, and still nothing was made. (A page of Studio still here
  // from before the cut is the other case: its field with its band, P5's rule B, docs/connect.md.)
  if (want("p2-away")) {
    const port = await freePort();
    const [w0, w1, w2] = [flag("p2-away-0"), flag("p2-away-1"), flag("p2-away-2")];
    const before = await studioIds();
    gates.b.cut();
    const s = start(a, ["--chat", "new", "--input", `size 1450 950; ${frames_(a, 2)}; await ${w0}; ${frames_(a, 2)}; say p2-away-at; await ${w1}; type 20 cieca; key enter; wait 2000; say p2-away-1; await ${w2}; ${frames_(a, 2)}; say p2-away`], { port, env: { ...a.env, CADREGA_CHECK_TYPED: "1" } });
    const here = await portatileIds();
    const at = await atStudioLauncher(s, port, w0, "p2-away-at", "not this Mac's page");
    if (at.ok) {
      const away = at.say;
      touch(w1);
      await heard(s.log, /^say p2-away-1: /m, 60_000);
      gates.b.open();
      const ready = await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
      await wait(8000);
      touch(w2);
      await heard(s.log, /^say p2-away: /m, 60_000);
      const back = sayOf(s.log, "p2-away");
      const made = (await newOnStudio(before)).length;
      const born = await newOnPortatile(here);
      check("p2-away. Studio cut off: its launcher has the native line «non è raggiungibile ora» and no field, a Return makes nothing; Studio back, its page in place of the line; nothing made on Studio or on Portatile",
        /non è raggiungibile ora/.test(footerLine(away)) && !!ready && footerLine(back) === `composer ${studioPage}` && frontOf(s.log, "p2-away") === launcherKey && made === 0 && born.length === 0,
        `${at.where}; the line while cut «${footerLine(away)}»; once back «${footerLine(back)}», front ${frontOf(s.log, "p2-away")}; chats made on Studio ${made}, on Portatile ${born.length}`);
    }
    gates.b.open();
    await quit(a);
  }

  // ---- p2-chip. «Lavora in» with the switch on. This Mac's new chat: its chip lists Studio (the
  // shell's list in the page's context), and Studio's row brings Studio's launcher in front in this
  // window, Studio's page placed there (never «Apri»). Studio's launcher: its chip's row of this Mac
  // brings this Mac's new chat back, the keyboard this Mac's page's. Studio's page is never read from
  // here, and nothing measured on this Mac's page stands for it (the note under its field puts its bar
  // higher): the way back is clicked where Studio's page itself is drawn, in pictures of the window.
  // A start's script is fixed when it starts, so three starts of the same size, each gone to Studio's
  // launcher the same way:
  // 1. it pictures Studio's launcher, which gives the chip (`launcherChips`: the second of the bar's
  //    two chips, project and machine, no branch's on another Computer's page);
  // 2. it checks its own picture puts the chip at the same place, clicks it and pictures the menu,
  //    which gives the rows (`menuRows`: the row of this Mac is the one before the Computers');
  // 3. it clicks the chip and that row.
  // Nothing is born on either Computer. A `chat.new` served from Studio's page is not said in the log
  // (only a refusal is), so the check reads the front, the keyboard and the absence of a refusal.
  if (want("p2-chip")) {
    const studioBefore = await studioIds();
    const shot = (name) => join(a.dir, `p2-chip-${name}-${Date.now()}.png`);
    const backCheck = "p2-chip. Studio's launcher in this window: its chip's row of this Mac brings this Mac's new chat back, the keyboard this Mac's page's; nothing made on either Computer";
    // 1. There by this Mac's chip; Studio's launcher pictured.
    const port = await freePort();
    const [c1, c2] = [flag("p2-chip-1"), flag("p2-chip-2")];
    const launcherShot = shot("launcher");
    const s = start(a, ["--chat", "new", "--input", `size 1450 950; ${frames_(a, 2)}; await ${c1}; ${frames_(a, 2)}; picture ${launcherShot}; say p2-chip-there; beliefs p2-chip-there; await ${c2}`], { port });
    const here = await portatileIds();
    const way = await toStudioLauncher(port);
    const ready = await heard(s.log, /^computer helper: «Studio» is ready/m, 120_000);
    await wait(8000);
    touch(c1);
    await heard(s.log, /^beliefs p2-chip-there: /m, 60_000);
    const beliefs = /^beliefs p2-chip-there: (.*)$/m.exec(readFileSync(s.log, "utf8"))?.[1] ?? "";
    const placed = beliefs.split("; ").map((entry) => /^(\S+): at (-?\d+),(-?\d+) (\d+)x(\d+)/.exec(entry)).find((m) => m?.[1] === studioPage);
    const place = placed ? placed.slice(2, 6).map(Number) : null;
    const there = frontOf(s.log, "p2-chip-there");
    const menu = way.menu ?? [];
    check("p2-chip. this Mac's new chat: «Lavora in» lists Studio (the shell's list), and its row brings Studio's launcher in front in this window, Studio's page placed there",
      !way.error && menu.length === 1 + (way.listed?.computers.length ?? 0) && there === launcherKey && !!ready && !!placed && footerLine(sayOf(s.log, "p2-chip-there")) === `composer ${studioPage}`,
      `${way.error ? `${way.error}; ` : ""}the shell's list ${way.listed ? JSON.stringify([way.listed.here, ...way.listed.computers.map((m) => m.name)]) : "never reached the page"}; the menu ${JSON.stringify(menu.map((item) => item.label))}; front ${there}; Studio's page ${placed ? placed[0] : "not placed"}; ${launcherSaid(s.log)}`);
    const bar = place && existsSync(launcherShot) ? launcherChips(launcherShot, place) : { error: "no picture of Studio's launcher, or its page not placed" };
    touch(c2);
    await quit(a);
    const chip = bar.chips?.length === 2 && there === launcherKey ? bar.chips[1] : null;
    if (!chip) {
      check(backCheck, false, `not tried: Studio's chip not found as drawn (${bar.error ?? `chips ${JSON.stringify(bar.chips)}`}; front ${there})`);
    } else {
      const at = middle(chip);
      const computers = way.listed?.computers.length ?? 1;
      // 2. There again; its own picture before; the chip clicked; the menu pictured.
      const port2 = await freePort();
      const [m0, m1] = [flag("p2-chip-3"), flag("p2-chip-4")];
      const [beforeShot, menuShot] = [shot("before"), shot("menu")];
      const opened = start(a, ["--chat", "new", "--input", `size 1450 950; ${frames_(a, 2)}; await ${m0}; ${frames_(a, 2)}; say p2-chip-menu-at; await ${m1}; picture ${beforeShot}; click ${at.x} ${at.y}; wait 1500; ${frames_(a, 1)}; picture ${menuShot}; say p2-chip-menu; key escape; wait 500; ${frames_(a, 1)}`], { port: port2 });
      const reached = await atStudioLauncher(opened, port2, m0, "p2-chip-menu-at");
      let rows = [], again = null;
      if (reached.ok) {
        touch(m1);
        await heard(opened.log, /^say p2-chip-menu: /m, 60_000);
        if (existsSync(beforeShot) && existsSync(menuShot)) {
          again = launcherChips(beforeShot, place).chips?.[1] ?? null;
          rows = menuRows(beforeShot, menuShot, chip);
        }
      }
      const menuSaid = launcherSaid(opened.log);
      await quit(a);
      const same = !!again && Math.abs(again.x - chip.x) <= 2 && Math.abs(again.y - chip.y) <= 2;
      const row = rows.length >= 1 + computers ? rows[rows.length - 1 - computers] : null;
      const seen = (list) => JSON.stringify(list.map((r) => [Math.round(r.x), Math.round(r.y)]));
      if (!reached.ok) {
        // Already failed with its words (not on Studio's launcher: nothing clicked).
      } else if (!same) {
        check(backCheck, false, `not tried: in the second start Studio's chip is drawn at ${again ? `${again.x},${again.y}` : "no place"}, in the first at ${chip.x},${chip.y}; ${menuSaid}`);
      } else if (!row) {
        check(backCheck, false, `the chip clicked at ${at.x},${at.y} (drawn at ${chip.x}..${chip.x + chip.w}, ${chip.y}..${chip.y + chip.h}) opened no menu of ${1 + computers} rows on Studio's page as drawn (new bright rows ${seen(rows)}): a click on the chip that opens nothing is the product's; ${menuSaid}`);
      } else {
        // 3. There again; the chip and the row of this Mac clicked.
        const to = { x: Math.round(row.x), y: Math.round(row.y) };
        const port3 = await freePort();
        const [k0, k1] = [flag("p2-chip-5"), flag("p2-chip-6")];
        const back = start(a, ["--chat", "new", "--input", `size 1450 950; ${frames_(a, 2)}; await ${k0}; ${frames_(a, 2)}; say p2-chip-at; await ${k1}; click ${at.x} ${at.y}; wait 1500; click ${to.x} ${to.y}; wait 3000; say p2-chip-back; ${frames_(a, 1)}`], { port: port3 });
        const reached3 = await atStudioLauncher(back, port3, k0, "p2-chip-at");
        if (reached3.ok) {
          touch(k1);
          await heard(back.log, /^say p2-chip-back: /m, 60_000);
          const front = frontOf(back.log, "p2-chip-back"), keyboard = keyboardOf(sayOf(back.log, "p2-chip-back"));
          const refused = /^launcher: .*$/m.exec(readFileSync(back.log, "utf8"))?.[0];
          const born = await newOnPortatile(here);
          const made = await newOnStudio(studioBefore);
          check(backCheck,
            front === "new" && keyboard === "composer" && !refused && born.length === 0 && made.length === 0,
            `front ${front}, keyboard ${keyboard}; Studio's chip clicked at ${at.x},${at.y} (drawn at ${chip.x}..${chip.x + chip.w}, ${chip.y}..${chip.y + chip.h}), the row of this Mac at ${to.x},${to.y} (the menu's new bright rows ${seen(rows)}); ${refused ? `refused: ${refused}` : "no refusal said"}; chats made on Portatile ${born.length}, on Studio ${made.length}; ${launcherSaid(back.log)}`);
        }
        await quit(a);
      }
    }
  }

  await runP3Scenes({ want, a, b, coreB, pin, wait, start, quit, coreUp, rpcAt, flag, touch, check, checkFailure, measure, studioRoad:gates.b, portatileRoad:gates.a, roadState:() => ({opened:connects(tap,0,false).length,open:connects(tap).length}), allowStudioGesture:id => explicitStudio.add(id), freePort, surfacePage, studioBrowserSession, acceptSceneJobs, extraScenes:async rig => { await runP4MediaScenes(rig); await runT1Scenes(rig); await runT2Scenes(rig); await runT3Scenes(rig); await runT4Scenes({ ...rig, pictures: botEvidence }); await runContinuityScenes(rig); await runRecoveryScenes({ ...rig, studioWorkspace:b.workspace }); await runRifinituraScenes({ ...rig, pic }); },
    restartStudio:async () => { await quit(b); await wait(4000); coreB = await studio(); return coreB; } });

  // ---- e. Studio's core restarts: the window stays and the reader catches up.
  if (want("e")) {
    const [f1, f2] = [flag("e1"), flag("e2")];
    const s = start(a, ["--chat", key(first), "--input", `${frames_(a, 2)}; await ${f1}; say e1; await ${f2}; ${frames_(a, 1)}; wait 2000; say e2`]);
    await heard(s.log, /paired: «Studio»: its reader granted/, 90_000);
    await wait(3000);
    await quit(b);
    await wait(4000);
    touch(f1);
    await heard(s.log, /^say e1: /, 30_000);
    const asksBefore = leases(s.log);
    await wait(20_000);
    const asksWhileDown = leases(s.log) - asksBefore;
    coreB = await studio();
    const again = await heard(s.log, /paired: «Studio»: its reader granted again: the same timeline reads again/, 150_000);
    if (again) {
      await rpcAt(coreB)({ method: "run.start", conversationId: first.id, text: `Di nuovo su Studio ${Date.now().toString(36)}` });
      await settled(rpcAt(coreB), first.id);
    }
    await wait(1000);
    touch(f2);
    await heard(s.log, /^say e2: /, 300_000);
    check("e. Studio's core restarts: Portatile's window stays", s.child.exitCode === null && s.child.signalCode === null && frontOf(s.log, "e2") === key(first), `front ${frontOf(s.log, "e2")}`);
    check(
      "e. while Studio is down its chat stays in front and no lease is asked; back, ONE lease and the same timeline reads again",
      frontOf(s.log, "e1") === key(first) && asksWhileDown === 0 && !!again && leases(s.log) === 2,
      `leases asked while down (20 s) ${asksWhileDown}, in all ${leases(s.log)}; ${said_(pairedLines(s.log))}; ${sight(s.log)}`,
    );
    await quit(a);
  }

  // ---- f. Studio cut off the relay: its rows dim and say when it was last seen.
  if (want("f")) {
    const out = join(temp, "f.txt");
    const ff = flag("f");
    const s = start(a, ["--chat", key(first), "--a11y", out, "60", "--input", `${frames_(a, 2)}; await ${ff}; ${frames_(a, 3)}; say f`]);
    await setProjects(false);
    await heard(s.log, /paired: «Studio»: its reader granted/, 90_000);
    await wait(3000);
    const asksBefore = leases(s.log);
    gates.b.cut();
    await wait(5000);
    touch(ff);
    await ended(s, 180_000);
    const f = sayOf(s.log, "f");
    const footer = footerLine(f);
    // Every row of Studio's the sidebar draws (its five most recent and the chat in front: the P1a
    // steps before made more chats on Studio than the setup's two), each saying when it was seen.
    const { rows, count, drawn } = studioRows(out);
    check(
      "f. Studio cut off the relay: its rows stay, saying when Studio was last seen («visto …»)",
      rows.length >= 2 && rows.length === drawn(first.title) && rows.some((row) => row.title === first.title) && rows.every((row) => /Su «Studio» · .*visto (oggi|ieri) alle \d+:\d\d/.test(row.value)),
      `${rows.length} drawn of ${count} in Studio's folder: ${rows.map((row) => `${row.title} = ${row.value}`).join(" | ") || "no rows"}`,
    );
    // P5, rule B: Studio's composer page, here before the cut, stays where it is with Studio cut off
    // (the footer the model draws, as `say` reads it, is still that page) and shows its status band:
    // once the session is lost it reports to the shell a band at its top (`top` above 0), and never
    // before. What it says (inWindow.ts `notLinkedLine`, «… non è raggiungibile ora») is proved by
    // p5PageReview.test.ts: the page of another Computer's helper is not read from here (no checks'
    // road there, on purpose). Only whole lines count: a line another process wrote into is skipped.
    const page = `composer@${pin}`;
    const lines = readFileSync(s.log, "utf8").split("\n");
    const lost = lines.findIndex((l) => l.startsWith("connect: the session with Studio was lost"));
    const tops = (from, to) =>
      lines
        .slice(from, to)
        .filter((l) => l.startsWith(`helper: Request { from: "${page}", request: Footer {`))
        .map((l) => Math.max(...[...l.matchAll(/top: ([0-9.]+)/g)].map((m) => Number(m[1]))))
        .filter(Number.isFinite);
    const [before, after] = lost < 0 ? [[], []] : [tops(0, lost), tops(lost + 1)];
    const band = before.length > 0 && before.every((top) => top === 0) && after.some((top) => top > 0);
    check(
      "f. Studio cut off, its chat in front without a lease: its composer page stays in its place and shows its status band (its words are proved by p5PageReview.test.ts)",
      frontOf(s.log, "f") === key(first) && leases(s.log) - asksBefore === 0 && pairedLines(s.log).some((l) => /spent/.test(l)) &&
        /live false lease false reach Unreachable/.test(f ?? "") && footer === `composer ${page}` && band,
      `leases asked after the cut ${leases(s.log) - asksBefore}; footer «${footer}»; the page's band at its top: before the session's loss ${before.join(", ") || "none reported"}, after ${after.join(", ") || "none reported"}${lost < 0 ? " (no session's loss in the log)" : ""}`,
    );
    // The keys stay with that page; there a Return with text sends nothing and the draft stays (p5-cut).
    check("f. Studio cut off, its chat in front: its composer page keeps the window's keys (a Return there sends nothing, the draft stays: p5-cut)",
      /, focus pages,/.test(f ?? "") && new RegExp(`, keyboard ${page},`).test(f ?? ""),
      `focus ${/, focus ([^,]+),/.exec(f ?? "")?.[1] ?? "no say line"}; keyboard ${/, keyboard ([^,]+),/.exec(f ?? "")?.[1] ?? "-"}`);
    await quit(a);
  }

  // ---- g. Portatile restarts while Studio is down: the saved rows.
  if (want("g")) {
    gates.b.cut();
    await quit(b);
    const out = join(temp, "g.txt");
    const saved = join(a.data, "connect", "catalogs", `${pin}.json`);
    const s = start(a, ["--a11y", out, "45", "--input", `${frames_(a, 8)}; say g`]);
    await setProjects(false);
    await ended(s, 90_000);
    const { rows, count, drawn } = studioRows(out);
    check("g. Portatile restarts while Studio is down: Studio's saved rows show, saying when it was last seen",
      existsSync(saved) && rows.length >= 2 && rows.length === drawn() && rows.every((row) => /visto/.test(row.value)),
      `${rows.length} drawn of ${count} in Studio's folder: ${rows.map((row) => `${row.title} = ${row.value}`).join(" | ") || "no rows"}`);
    await quit(a);
  }

  // Studio up and reachable again for what follows.
  gates.b.open();
  if (!b.current) coreB = await studio();

  // ---- off. The switch off: Studio up and reachable, its saved catalog and this window's
  // presentation of it on disk, a Studio chat asked on the command line: nothing of Studio.
  if (want("off")) {
    const out = join(temp, "off.txt");
    const savedCatalog = existsSync(join(a.data, "connect", "catalogs", `${pin}.json`));
    unlinkSync(switchFile);
    const tapFrom = tap.connections().length;
    const s = start(a, ["--chat", key(first), "--a11y", out, "45", "--input", `${frames_(a, 8)}; say off`]);
    await ended(s, 90_000);
    const rows = rowsOf(out);
    const studioRows = rows.filter((row) => /Su «Studio»/.test(row.value) || chats.studio.some((c) => c.title === row.title) || row.title === "orto");
    touch(switchFile);
    // This Mac's kind is asked only at a paired Mac's authenticated hello to its Connect host
    // (machine.ts `machineOnDemand`, connect-host.ts `machine-wanted`): never by Portatile, which
    // is not reachable, switch or no switch; always by Studio, whose host Portatile's broker greets
    // (the positive control of the same line).
    const kindAsked = (log) => readFileSync(log, "utf8").includes("core: this Mac's kind is asked");
    const studioLogs = readdirSync(b.dir).filter((f) => /^shell-\d+\.log$/.test(f)).map((f) => join(b.dir, f));
    check("off. with the switch off and no host, Portatile's core asks nothing of this Mac's kind; Studio's, whose host tells Portatile, does",
      !kindAsked(s.log) && studioLogs.some(kindAsked), `Portatile asked ${kindAsked(s.log)}; Studio's windows that asked ${studioLogs.filter(kindAsked).length} of ${studioLogs.length}`);
    // P1a: nothing of a paired Computer's helper with the switch off.
    check("off. P1a: with the switch off no paired Computer's helper or client starts",
      !/^computer helper:/m.test(readFileSync(s.log, "utf8")) && !/no pill, no deck/.test(readFileSync(s.log, "utf8")),
      (readFileSync(s.log, "utf8").match(/^computer helper: .*$/gm) ?? []).join(" | ") || "none");
    check(
      "off. the switch off: no broker, no `connect` socket, no reader, no row of Studio's, the Studio chat of the command line not in front",
      brokerStarts(s.log) === 0 && connects(tap, tapFrom, false).length === 0 && pairedLines(s.log).length === 0 && studioRows.length === 0 &&
        rows.some((row) => row.title === own.title) && frontOf(s.log, "off") !== key(first) && !/paired rows/.test(sayOf(s.log, "off") ?? ""),
      `saved catalog on disk ${savedCatalog}; broker starts ${brokerStarts(s.log)}; connect sockets ${connects(tap, tapFrom, false).length}; paired lines ${pairedLines(s.log).length}; Studio's rows ${studioRows.length}; front ${frontOf(s.log, "off")}`,
    );
    await quit(a);
  }

  // ---- h. This build with Studio on wires 1 and 2.
  for (const wire of want("h") ? ["1", "2"] : []) {
    await quit(b);
    coreB = await studio({ CADREGA_TEST_WIRE: wire });
    const words = "versione diversa: aggiorna «Studio»";
    const show = async (grouped) => {
      const part = grouped ? "group" : "rows";
      const file = join(temp, `h-wire-${wire}-${part}.txt`);
      const ready = flag(`h-${wire}-${part}`);
      const window = start(a, ["--chat", key(first), "--a11y", file, "30", "--input", `await ${ready}; ${frames_(a, 5)}; say h`]);
      await setProjects(grouped);
      touch(ready);
      await ended(window, 60_000);
      return { window, rows: rowsOf(file) };
    };
    const shown = await show(false);
    const marked = shown.rows.filter((row) => row.value.includes("versione diversa"));
    const chatMarks = marked.filter((row) => chats.studio.some((c) => c.title === row.title));
    const folder = marked.find((row) => row.title === "orto" && row.role === "AXButton");
    check(`h/${wire}. both chat indicators and Studio's folder say «${words}»`, chatMarks.length === 2 && !!folder && marked.every((row) => row.value.includes(words)), marked.map((row) => `${row.title} = ${row.value}`).join(" | ") || "none marked");
    await quit(a);
    const grouped = await show(true);
    // The heading's line starts with a capital, as its other states do; a chat's indicator does not.
    const heading = words[0].toUpperCase() + words.slice(1);
    const marks = grouped.rows.filter((row) => /versione diversa/i.test(row.value));
    check(`h/${wire}. Per computer says «${heading}»`, marks.some((row) => row.title === "Studio" && row.value.includes(heading)) && marks.every((row) => row.value.includes(row.title === "Studio" ? heading : words)), marks.map((row) => row.value).join(" | ") || "none marked");
    check(`h/${wire}. no Studio chat opens and zero reader leases are asked`, [shown.window, grouped.window].every((s) => frontOf(s.log, "h") === "new" && leases(s.log) === 0),
      [shown.window, grouped.window].map((s) => `${frontOf(s.log, "h")}: ${said_(pairedLines(s.log))}`).join(" | "));
    await quit(a);
  }
  if (want("h")) {
    await quit(b);
    coreB = await studio();
  }

  // ---- k. A thumbnail of Studio's unread chat and the two cores' separate arrangements.
  if (want("k")) {
    await checkUnvisited("k-prima");
    explicitStudio.add(first.id);
    await rpcAt(coreB)({ method: "conversation.read", conversationId: first.id, unread: true });
    const before = await studioState(coreB);
    const fk = flag("k"), ready = flag("k-start");
    const s = start(a, ["--chat", own.id, "--input",
      `await ${ready}; double-command; wait 850; p3-watch k-aperta; p3-browse ${key(first)}; wait 850; p3-sample k-miniatura; ${frames_(a, 2)}; say k; await ${fk}; key cmd-q`]);
    const coreA = await coreUp(a);
    await rpcAt(coreA)({ method: "sidebar.apply", ops: [{ type: "view.set", view: { byComputer: false, groupBy: "project" } }] });
    const observed = observeWindow(s.log);
    touch(ready);
    let thumbnail;
    try {
      for (const end = Date.now() + 55_000; Date.now() < end; await wait(150)) {
        const frame = observed.get("shell","k-aperta");
        if (frame?.open && frame.chips.includes(key(first))) break;
      }
      touch(join(a.data,"p3-seen-k-aperta.json"));
      await heard(s.log, /^say k: /, 60_000);
      thumbnail = observed.get("shell","k-miniatura");
    } finally { observed.close(); }
    const after = await studioState(coreB);
    check("k. Studio's unread chat stays unread as a thumbnail, with its pins and archive as they were",
      thumbnail?.open && thumbnail.window && thumbnail.front === key(first) &&
        before.chats[first.id].outcome > before.chats[first.id].seen &&
        chats.studio.every(c => after.chats[c.id].seen === before.chats[c.id].seen) &&
        JSON.stringify(after.pinned) === JSON.stringify(studioBefore.pinned) && JSON.stringify(after.archived) === JSON.stringify(studioBefore.archived),
      `thumbnail ${thumbnail?.front}; before ${JSON.stringify(before)}; after ${JSON.stringify(after)}`);
    const held = JSON.stringify([await rpcAt(coreA)({ method: "bootstrap" }), await rpcAt(coreA)({ method: "workspace.get" }).catch(() => null), await rpcAt(coreA)({ method: "sidebar.get" }).catch(() => null)]);
    touch(fk);
    const naming = [pin, ...chats.studio.map((c) => c.id)].filter((name) => held.includes(name));
    check("k. Portatile's own core holds nothing that names Studio or a chat of Studio's (conversations, workspace, sidebar)", naming.length === 0, naming.join(", ") || "none");
    await ended(s, 30_000);
    await quit(a);
  }

  // ---- i. «Dimentica» Studio, from Portatile's page, with its chat in front.
  if (want("i")) {
    const out = join(temp, "i.txt");
    const fi = flag("i");
    const port = await freePort();
    const saved = join(a.data, "connect", "catalogs", `${pin}.json`);
    const s = start(a, ["--chat", key(first), "--a11y", out, "120", "--input", `${frames_(a, 2)}; await ${fi}; ${frames_(a, 2)}; say i`], { port });
    await heard(s.log, /paired: «Studio»: its reader granted/, 90_000);
    // Studio's helper in this window, for its chat in front: it holds Studio's window folder.
    const helperUp = await heard(s.log, /^computer helper: «Studio» is ready/m, 90_000).then(() => true, () => false);
    await wait(3000);
    const savedBefore = existsSync(saved);
    const folder = join(a.data, "computers", pin);
    const folderBefore = existsSync(folder);
    const page = await computerPage(port);
    await press(page, "Studio", ".cp-tiles").catch(() => {});
    await until(page, `!!document.querySelector('[aria-label="Altro per Studio"]')`, 10_000, "Studio's detail");
    await press(page, "Altro per Studio");
    const item = await until(page, `(() => { const e = [...document.querySelectorAll('[role="menuitem"]')].find((e) => e.textContent.trim() === "Dimentica Studio"); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`, 5000, "«Dimentica Studio»");
    await page.click(item.x, item.y);
    await until(page, `!!document.querySelector("form.st-dialog")`, 5000, "the confirmation");
    await wait(600);
    await press(page, "Dimentica", "form.st-dialog");
    await until(page, `window.cadregaDesktop.computers.view().then((v) => v.computers.length === 0)`, 15_000, "Studio forgotten");
    await page.evaluate(`(() => { void window.cadregaDesktop.shell.request({ action: "settings.close" }).catch(() => {}); return true; })()`);
    page.close();
    await wait(2000);
    touch(fi);
    await ended(s, 270_000);
    const sidebar = rowsOf(out);
    const rows = sidebar.filter((row) => /Su «Studio»/.test(row.value) || chats.studio.some((c) => c.title === row.title));
    const released = /^computer helper: «Studio» is being forgotten: its helper and client close, its window lets go/m.test(readFileSync(s.log, "utf8"));
    check(
      "i. «Dimentica» Studio with its helper running in the window: let go first, then its rows, its chat in front, its saved catalog and its folder are gone",
      helperUp && released && folderBefore && !existsSync(folder) && savedBefore && !existsSync(saved) && !existsSync(join(a.data, "connect", "computers", `${pin}.json`)) && sidebar.some((row) => row.title === own.title) && rows.length === 0 && frontOf(s.log, "i") === own.id,
      `Studio's helper ${helperUp ? "ready" : "not seen"}; let go ${released}; folder ${folderBefore} → ${existsSync(folder)}; catalog before ${savedBefore}, after ${existsSync(saved)}; rows ${rows.length}; front ${frontOf(s.log, "i")}; ${said_(pairedLines(s.log))}`,
    );
    await quit(a);
  }

  await checkUnvisited("fine");
}

/**
 * A page's synchronous task of `ms` (its renderer answers nothing meanwhile), on a connection of its
 * own; `started` once its console says it began (quit-check.mjs's barrier).
 */
function withhold(url, ms, started) {
  const marker = "passo1: File page withholding its receipt";
  const socket = new WebSocket(url);
  const timer = setTimeout(() => socket.close(), ms + 12_000);
  return new Promise((done, fail) => {
    socket.onerror = () => fail(new Error("the File page's connection failed"));
    socket.onclose = () => fail(new Error("the File page's connection closed"));
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: "Runtime.enable" }));
    socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id === 1) {
        socket.send(JSON.stringify({ id: 2, method: "Runtime.evaluate", params: { expression: `(() => { console.debug(${JSON.stringify(marker)}); const end = performance.now() + ${ms}; while (performance.now() < end) {} return true; })()`, returnByValue: true } }));
      } else if (message.method === "Runtime.consoleAPICalled" && message.params?.args?.[0]?.value === marker) {
        started();
      } else if (message.id === 2) {
        done(message.result?.result?.value === true);
      }
    };
  }).finally(() => {
    clearTimeout(timer);
    socket.onclose = null;
    socket.close();
  });
}

/**
 * «Apri la scheda File» with a Studio chat in front. Portatile's own chat has a File tab
 * (`file.open`, the tab's page holds the file's session, so the quit asks it); a press on Studio's
 * row brings the Studio chat in front (a person's click); ⌘Q while that File page cannot answer (a
 * synchronous task, as B4-shell-question's) brings «Cadrega non si è chiusa», answered «Apri la
 * scheda File» through the check's prompt channel. Its chat of Portatile comes in front with the
 * tab, and a second ⌘Q, the page answering, ends the window cleanly.
 */
async function fileTab(own, remote) {
  writeFileSync(join(a.workspace, "nota.txt"), "prima riga\n");
  const tabId = randomUUID();
  const [f0, f1, f2, f3, f4] = ["file-0", "file-1", "file-2", "file-3", "file-4"].map(flag);
  const port = await freePort();
  const tapFrom = tap.connections().length;
  const s = start(a, ["--chat", own.id, "--input",
    `await ${f0}; ${frames_(a, 4)}; await ${f1}; ${frames_(a, 2)}; say file-local; press chat:${key(remote)}; ${frames_(a, 2)}; wait 2000; say file-remote; await ${f2}; key cmd-q; await ${f3}; ${frames_(a, 2)}; say file-revealed; beliefs file-revealed; await ${f4}; key cmd-q`], { port });
  let answers;
  try {
    const coreA = await coreUp(a);
    await rpcAt(coreA)({ method: "workspace.apply", ops: [{ type: "file.open", owner: own.id, path: "nota.txt", cwd: a.workspace, preview: false, id: tabId }] });
    touch(f0);
    // The helper names the surface with its generation (`tab:<id>#<n> ready, renderer <webContents>`).
    const ready = await heard(s.log, new RegExp(`surface tab:${tabId}(?:#\\d+)? ready, renderer (\\d+)`), 60_000);
    const renderer = /renderer (\d+)/.exec(ready ?? "")?.[1];
    if (!renderer) throw new Error(`the File tab's page tab:${tabId} never said it was ready`);
    // Its page on the DevTools port (its query names the tab).
    let target;
    for (const end = Date.now() + 30_000; !target && Date.now() < end; await wait(500)) {
      const list = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: checkFailure }).then((r) => r.json()).catch(() => []);
      for (const t of list.filter((t) => t.type === "page")) {
        const p = connectTo(t.webSocketDebuggerUrl);
        const query = await p.evaluate(`window.cadregaDesktop?.shell?.query || ""`).catch(() => "");
        p.close();
        const params = new URLSearchParams(query);
        if (params.get("surface") === "tab" && params.get("tab") === tabId) target = t;
      }
    }
    if (!target) throw new Error("the File tab's page is not on the DevTools port");
    const filePage = connectTo(target.webSocketDebuggerUrl);
    // The editor draws its code in a shadow root (Pierre's): the page's text, shadow roots included.
    await until(filePage, `(() => { const text = (n) => (n.shadowRoot ? text(n.shadowRoot) : "") + [...n.childNodes].map((c) => c.nodeType === 3 ? c.data : text(c)).join(""); return document.readyState === "complete" && text(document.body).includes("prima riga"); })()`, 30_000, "the file in its tab");
    const title = await filePage.evaluate("document.title");
    // The Studio row is drawn once the broker's catalog came: its `connect` socket, then a moment.
    for (let i = 0; i < 240 && !connects(tap, tapFrom).length; i++) await wait(250);
    await wait(5000);
    touch(f1);
    await heard(s.log, /^say file-remote: /, 90_000);
    check("file. the File tab open in Portatile's chat, then a press on Studio's row brings the Studio chat in front",
      frontOf(s.log, "file-local") === own.id && frontOf(s.log, "file-remote") === key(remote),
      `fronts ${frontOf(s.log, "file-local")} → ${frontOf(s.log, "file-remote")}${readFileSync(s.log, "utf8").match(/^press chat:.*not drawn.*$/m)?.[0] ? "; the row was not drawn" : ""}`);
    const label = "Scheda File #" + renderer + (title ? " · " + title : "");
    answers = await createCheckPromptChannel(a.data, [{
      prompt: {
        source: "shell", level: "warning", title: "Cadrega non si è chiusa",
        detail: "Modifiche non salvate o senza conferma:\n" + label + " (senza risposta)",
        buttons: [
          { label: "Apri la scheda File", default: false, focus: false, cancel: false },
          { label: "Riprova", default: false, focus: true, cancel: false },
          { label: "Esci senza salvare", default: false, focus: false, cancel: false },
          { label: "Annulla", default: true, focus: false, cancel: true },
        ],
      },
      response: 0,
    }]);
    // The File page withholds its receipt: a synchronous task; its console word starts the quit.
    const stalled = withhold(target.webSocketDebuggerUrl, 6000, () => touch(f2));
    const answered = await heard(s.log, /shield prompt answer: 0/, 20_000);
    await stalled.catch((error) => console.log(`  the File page's task: ${error.message}`));
    await wait(1500);
    touch(f3);
    await heard(s.log, /^beliefs file-revealed: /, 60_000);
    const beliefs = /^beliefs file-revealed: (.*)$/m.exec(readFileSync(s.log, "utf8"))?.[1] ?? "";
    const placed = beliefs.split("; ").some((entry) => {
      const page = /^(\S+): at -?\d+,-?\d+ (\d+)x(\d+) o([\d.]+)/.exec(entry);
      return page?.[1] === `tab:${tabId}` && +page[2] > 0 && +page[3] > 0 && +page[4] > 0.01;
    });
    // `workspace.get` answers the document with its revision (`{ workspace, revision }`).
    const workspace = (await rpcAt(coreA)({ method: "workspace.get" }).catch(() => null))?.workspace;
    const layout = workspace?.layouts?.[own.id];
    const evidence = existsSync(join(a.data, "prompt-evidence.jsonl")) ? readFileSync(join(a.data, "prompt-evidence.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : [];
    check("file. ⌘Q with the Studio chat in front and the File page silent: «Cadrega non si è chiusa», answered «Apri la scheda File»",
      !!answered && evidence.some((r) => r.prompt?.source === "shell") && evidence.some((r) => r.response === 0),
      evidence.map((r) => JSON.stringify(r)).join(" | ") || "no prompt evidence");
    check("file. Portatile's chat that owns the File tab comes in front with that tab shown",
      frontOf(s.log, "file-revealed") === own.id && placed && layout?.open === true && layout?.active === tabId,
      `front ${frontOf(s.log, "file-revealed")}; tab placed ${placed}; layout ${JSON.stringify(layout ?? null)}`);
    filePage.close();
    touch(f4);
    const closed = await ended(s, 30_000);
    check("file. a second ⌘Q, the File page answering, ends the window cleanly", closed && s.child.exitCode === 0, `exit ${s.child.exitCode ?? s.child.signalCode ?? "still running"}`);
  } finally {
    await answers?.close().catch(() => {});
    await quit(a);
  }
}

try {
  await untilCheckFailure(scene);
} catch (error) {
  check("the scene ran to its end", false, error.stack ?? error.message);
} finally {
  for (const it of [a, b]) {
    if (!checkFailure.aborted && it.current?.child.exitCode === null && it.current.child.signalCode === null) {
      const quitted = await quit(it, 12_000);
      check(`${it.label}: the shell's own quit left no process`, quitted);
    }
    const stopped = await it.processes.stop();
    check(`${it.label}'s recorded process groups are empty`, stopped);
  }
  const bounded = (work) => Promise.race([Promise.resolve(work).catch(() => {}), sleep(8000)]);
  for (const g of Object.values(gates)) await bounded(g.close());
  await bounded(tap?.close?.());
  await bounded(worker?.close?.());
  botEvidence?.report();
  console.log(`pictures in ${pictures}; logs in ${temp}`);
  for (const line of measures) console.log(`measure: ${line}`);
  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? `${failed.length} of ${results.length} failed` : `all ${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}
