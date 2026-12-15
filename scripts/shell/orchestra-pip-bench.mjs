// The starter's picture-in-picture with its tree's pages (docs/orchestra.md, "I browser delle
// chat avviate"): a chat starts N others that each drive pages through the real browser
// (the diagnostic provider's "pagine"), while the starter stays in front. Real core, the
// diagnostic provider, throwaway data; the release shell of this checkout.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/orchestra-pip-bench.mjs [--chats 3] [--pages 2] [--seconds 30]
//        [--shot out.png] [--keep] [--out report.json]
//
// Prints the CPU seconds of each process of the app's tree over 15 s while the pages are
// driven (each page rewritten four times a second). --shot: a picture of the shell's window
// rectangle from the screen (`screencapture -R`), which holds the deck: it is a panel of the
// helper's over the shell's window, not in the shell's own pictures.
import { launchShell } from "../check-shell.mjs";
import { execFileSync, fork } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const args = process.argv.slice(2);
const value = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback;
};
const chats = Number(value("chats", 3));
const pages = Number(value("pages", 2));
const seconds = Number(value("seconds", 30));
const shot = value("shot", null);
const binary = join(root, "target/release/cadrega-shell");
// --env NAME=value, as often as needed: a variable for the shell. --log file: what it says.
const extra = Object.fromEntries(args.flatMap((arg, i) => (arg === "--env" && args[i + 1]?.includes("=") ? [[args[i + 1].slice(0, args[i + 1].indexOf("=")), args[i + 1].slice(args[i + 1].indexOf("=") + 1)]] : [])));
const logFile = value("log", null);
const WINDOW = 15;

// A shell inside Cadrega carries the running app's own variables: a core or a shell started
// with them would take the app's socket and data for its own.
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR"));
const dir = await mkdtemp(join(tmpdir(), "cadrega-orchestra-pip-"));
const data = join(dir, "data"), cwd = join(dir, "workspace");
for (const d of [data, cwd]) await mkdir(d, { recursive: true });
const places = {
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dir, "bots"),
  CADREGA_CHATS_DIR: join(dir, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
  CADREGA_DEMO: "1",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
};
async function call(url, token, command) {
  const response = await fetch(url + "/rpc", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(command) });
  const body = await response.json();
  if (body.error) throw new Error(`${command.method}: ${body.error}`);
  return body.result;
}

// The starter, made by a core of its own before the shell's.
const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
const ready = await new Promise((done, reject) => {
  first.once("message", done);
  first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
});
await call(ready.url, ready.token, { method: "orchestra.settings.save", settings: { enabled: true, parallel: 16, depth: 2, total: 200, wakes: 24, providers: [], shown: false, resume: true } });
const director = (await call(ready.url, ready.token, { method: "conversation.create", title: "Direttore", cwd, provider: "demo", permissions: { demo: "ask" } })).id;
first.kill("SIGTERM");
await new Promise((done) => first.once("exit", done));

const coreFile = join(dir, "core.txt");
const shell = launchShell(binary, ["--chat", director, "--input", "wait 100", "--", "--use-mock-keychain"], {
  stdio: ["ignore", "ignore", "pipe"],
  env: { ...clean, ...places, CADREGA_ROOT: root, CADREGA_NATIVE_TIMELINE: "1", CADREGA_SHELL_CORE_FILE: coreFile, CADREGA_SHELL_SHIELD: "1", ...extra },
});
let log = "";
shell.stderr.on("data", (chunk) => {
  log = (log + chunk).slice(-8000);
  // --log: all the shell says (CADREGA_DECK_LOG=1: what the deck is told), kept in a file.
  if (logFile) appendFileSync(logFile, chunk);
});
const gone = new Promise((done) => shell.once("exit", done));

/** The shell and everything under it: pid, CPU seconds, what it is. */
function tree() {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,cputime=,command="], { encoding: "utf8" }).split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line)).filter(Boolean);
  const under = new Set([shell.pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [, pid, ppid] of rows) if (under.has(Number(ppid)) && !under.has(Number(pid))) grew = under.add(Number(pid));
  }
  const kind = (command) =>
    command.includes("cadrega-shell") ? "shell"
    : command.includes("core.mjs") ? "core"
    : command.includes("--type=gpu-process") ? "helper gpu"
    : command.includes("--type=renderer") ? "pages"
    : command.includes("--type=") ? "helper other"
    : /Electron|electron/.test(command) ? "helper"
    : "other";
  const cpu = (text) => text.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return rows.filter(([, pid]) => under.has(Number(pid))).map(([, pid, , time, command]) => ({ pid: Number(pid), cpu: cpu(time), kind: kind(command) }));
}
/** Whether the deck is on screen: a floating panel of the app's tree (layer 3). It shows only
 * over a shell in front, so a run with the person in another app measures no deck at all. */
function deckShown() {
  const pids = JSON.stringify(tree().map((p) => p.pid));
  const script = `ObjC.import("CoreGraphics");const l=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1,0)));const t=${pids};JSON.stringify(l.some(w=>w.kCGWindowLayer===3&&t.includes(w.kCGWindowOwnerPID)))`;
  return JSON.parse(execFileSync("osascript", ["-l", "JavaScript", "-e", script], { encoding: "utf8" }));
}
/** The deck's panel on screen (the app's floating window, layer 3), in points: over the shell's window when all is well. */
function deckFrame() {
  const pids = JSON.stringify(tree().map((p) => p.pid));
  const script = `ObjC.import("CoreGraphics");const l=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1,0)));const t=${pids};JSON.stringify(l.filter(w=>w.kCGWindowLayer===3&&t.includes(w.kCGWindowOwnerPID)).map(w=>w.kCGWindowBounds))`;
  return JSON.parse(execFileSync("osascript", ["-l", "JavaScript", "-e", script], { encoding: "utf8" }));
}
/** The shell's window on screen, in points (CGWindowList through JXA): where the deck floats. */
function frame() {
  const script = `ObjC.import("CoreGraphics");const l=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1,0)));JSON.stringify(l.filter(w=>w.kCGWindowOwnerPID===${shell.pid}&&w.kCGWindowLayer===0).map(w=>w.kCGWindowBounds))`;
  const list = JSON.parse(execFileSync("osascript", ["-l", "JavaScript", "-e", script], { encoding: "utf8" }));
  return list.sort((a, b) => b.Width * b.Height - a.Width * a.Height)[0];
}

let report;
try {
  let url, token;
  for (let i = 0; i < 600 && !(url && token); i++) {
    try {
      [url, token] = readFileSync(coreFile, "utf8").trim().split("\n");
    } catch {}
    await delay(100);
  }
  if (!url || !token) throw new Error("the shell's core never said where it is\n" + log);
  await delay(1500);
  await call(url, token, { method: "run.start", conversationId: director, text: `orchestra ${chats} ${seconds} pagine ${pages}`, selection: { provider: "demo", model: "" } });
  // The started chats open their pages, the deck gathers them.
  await delay(9000);
  const all = (await call(url, token, { method: "bootstrap" })).conversations.filter((c) => c.orchestra?.parent === director);
  if (shot) {
    const f = frame();
    execFileSync("screencapture", ["-x", `-R${Math.round(f.X)},${Math.round(f.Y)},${Math.round(f.Width)},${Math.round(f.Height)}`, resolve(shot)]);
    console.log(`picture: ${resolve(shot)} (${all.length} started chats)`);
    console.log(`windows: shell ${JSON.stringify(f)} deck ${JSON.stringify(deckFrame())}`);
  }
  const front = deckShown();
  const before = tree();
  await delay(WINDOW * 1000);
  const after = tree();
  const spent = {};
  for (const p of after) spent[p.kind] = (spent[p.kind] ?? 0) + p.cpu - (before.find((b) => b.pid === p.pid)?.cpu ?? 0);
  const round = (n) => Math.round(n * 100) / 100;
  report = { deck: front && deckShown(), chats: all.length, pages: all.length * pages, seconds: WINDOW, cpu: Object.fromEntries(Object.entries(spent).map(([k, v]) => [k, round(v)])) };
  console.log(JSON.stringify(report, null, 1));
  const out = value("out", null);
  if (out) await writeFile(resolve(out), JSON.stringify(report, null, 1));
} finally {
  shell.kill("SIGTERM");
  await Promise.race([gone, delay(5000)]);
  if (!args.includes("--keep")) await rm(dir, { recursive: true, force: true }).catch(() => {});
  else console.log(`kept: ${dir}`);
}
