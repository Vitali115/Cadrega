// What Orchestra costs the app while its chats show: a chat that started N others, each open
// as a side chat in its panel, in the Panoramica (or at home), while they write as fast as a
// model does and then at rest (docs/orchestra.md, "Nella Panoramica"). Real core, the
// diagnostic provider, throwaway data; the release shell of this checkout.
//
//   pnpm build && cargo build --release -p cadrega-shell
//   node scripts/shell/orchestra-pano-bench.mjs [--chats 10] [--side 10] [--seconds 34]
//        [--home] [--agents] [--shot out.png] [--keep] [--out report.json]
//        [--env NAME=value]... [--log file] [--input "<script>"] [--shot-at seconds]
//        [--quality still|light|balanced|fluid|max | --quality live,rate,budget]
//
// --side: how many of the started chats are opened as side chats (default: all).
// --home: the Panoramica stays closed (the last side chat shows live beside its starter).
// --agents: the Subagenti tab is opened too.
// --block: each chat writes one paragraph without an end, not paragraphs.
// --places, --depth, --total: the tree's size (Settings › Orchestra): chats at work at once
// (16), levels (2), chats in all (200). A small --total shows a tree that fills.
// --quality: the Panoramica's quality (Settings › Moveset), a preset or its three numbers:
// how many side chats stay alive, redraws a second each, redraws a second in all.
// --shot: a picture of the window while the chats work, then the run ends (no measures).
// --env: a variable for the shell (CADREGA_PICTURE_LOG=1, CADREGA_TIMELINE_COSTS=1); --log:
// where what the shell says is written. --input: a script of the shell's own (script.rs:
// "wait 12000; pano; wait 2000; pano-close"), --shot-at: when the picture is taken.
// Prints, for the time the chats work and for the rest after them, the CPU seconds of each
// process of the app's tree and the frames the shell's window drew.
import { launchShell } from "../check-shell.mjs";
import { execFileSync, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback;
};
const chats = Number(value("chats", 10));
const side = Number(value("side", chats));
const seconds = Number(value("seconds", 34));
const home = flag("home");
const shot = value("shot", null);
const binary = resolve(value("shell", join(root, "target/release/cadrega-shell")));
const WINDOW = 15;
const extra = Object.fromEntries(args.flatMap((arg, i) => (arg === "--env" && args[i + 1]?.includes("=") ? [[args[i + 1].slice(0, args[i + 1].indexOf("=")), args[i + 1].slice(args[i + 1].indexOf("=") + 1)]] : [])));
const logFile = value("log", null);

// A shell inside Cadrega carries the running app's own variables: a core or a shell started
// with them would take the app's socket and data for its own.
const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR"));
const dir = await mkdtemp(join(tmpdir(), "cadrega-orchestra-pano-"));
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

// The chat that starts the others, made by a core of its own before the shell's.
const first = fork(join(root, "dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "inherit", "ipc"], env: { ...clean, ...places, CADREGA_PORT: "0", CADREGA_DESKTOP_BROWSER: "0" } });
const ready = await new Promise((done, reject) => {
  first.once("message", done);
  first.once("exit", (code) => reject(new Error(`core stopped ${code}`)));
});
await call(ready.url, ready.token, { method: "orchestra.settings.save", settings: { enabled: true, parallel: Number(value("places", 16)), depth: Number(value("depth", 2)), total: Number(value("total", 200)), wakes: 24, providers: [], shown: false, resume: true } });
const director = (await call(ready.url, ready.token, { method: "conversation.create", title: "Direttore", cwd, provider: "demo", permissions: { demo: "ask" } })).id;
// The quality asked for, saved as Settings would.
const PRESETS = { still: [0, 1, 4], light: [4, 5, 16], balanced: [8, 10, 40], fluid: [12, 20, 80], max: [16, 30, 120] };
const quality = value("quality", null);
if (quality) {
  const [live, rate, budget] = PRESETS[quality] ?? quality.split(",").map(Number);
  const appearance = (await call(ready.url, ready.token, { method: "appearance.get" })) ?? {};
  await call(ready.url, ready.token, { method: "appearance.save", appearance: { ...appearance, panoramica: { preset: PRESETS[quality] ? quality : "custom", live, rate, budget } } });
}
first.kill("SIGTERM");
await new Promise((done) => first.once("exit", done));

const coreFile = join(dir, "core.txt"), times = join(dir, "frames.txt");
const shellArgs = ["--chat", director];
if (!home) shellArgs.push("--open", "pano");
if (shot) shellArgs.push("--shot", resolve(shot), String(Number(value("shot-at", Math.min(seconds - 4, 22)))));
// A script always, if only a wait: with it the window leaves the person's own pointer alone
// (CADREGA_SHELL_SHIELD), which moved what was measured when they looked at it.
shellArgs.push("--input", value("input", "wait 100"));
const shell = launchShell(binary, [...shellArgs, "--", "--use-mock-keychain"], {
  stdio: ["ignore", "ignore", "pipe"],
  env: { ...clean, ...places, CADREGA_ROOT: root, CADREGA_NATIVE_TIMELINE: "1", CADREGA_SHELL_CORE_FILE: coreFile, CADREGA_SIDEBAR_TIMES: times, CADREGA_SHELL_SHIELD: "1", ...extra },
});
let log = "";
shell.stderr.on("data", (chunk) => (log = logFile ? log + chunk : (log + chunk).slice(-8000)));
const gone = new Promise((done) => shell.once("exit", done));

/** The shell and everything under it: pid, CPU seconds, resident MB, what it is. */
function tree() {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,cputime=,rss=,command="], { encoding: "utf8" }).split("\n").map((line) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean);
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
  return rows.filter(([, pid]) => under.has(Number(pid))).map(([, pid, , time, rss, command]) => ({ pid: Number(pid), cpu: cpu(time), mb: Number(rss) / 1024, kind: kind(command) }));
}
const frames = () => (existsSync(times) ? readFileSync(times, "utf8").split("\n").filter(Boolean).map((line) => Number(line.split(" ")[3]) / 1000) : []);

/** CPU and frames over `WINDOW` seconds. */
async function measure(label) {
  const [before, drawn] = [tree(), frames().length];
  await delay(WINDOW * 1000);
  const after = tree();
  const spent = {};
  for (const process of after) {
    const was = before.find((p) => p.pid === process.pid);
    spent[process.kind] = (spent[process.kind] ?? 0) + process.cpu - (was?.cpu ?? 0);
  }
  const ms = frames().slice(drawn).sort((a, b) => a - b);
  const at = (q) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(q * ms.length))] : 0);
  const round = (n) => Math.round(n * 100) / 100;
  return {
    label,
    seconds: WINDOW,
    cpu: Object.fromEntries(Object.entries(spent).map(([k, v]) => [k, round(v)])),
    total: round(Object.values(spent).reduce((a, b) => a + b, 0)),
    frames: { drawn: ms.length, median: round(at(0.5)), p90: round(at(0.9)), longest: round(ms.at(-1) ?? 0), over8: ms.filter((m) => m > 8.3).length, over16: ms.filter((m) => m > 16.7).length },
    memory: Object.fromEntries([...new Set(after.map((p) => p.kind))].map((k) => [k, Math.round(after.filter((p) => p.kind === k).reduce((sum, p) => sum + p.mb, 0))])),
  };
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
  await call(url, token, { method: "run.start", conversationId: director, text: `orchestra ${chats} ${seconds} veloce insieme${flag("block") ? " blocco" : ""}`, selection: { provider: "demo", model: "" } });
  const sent = Date.now();
  // The chats it started, then each open as a side chat in its panel (the last one in front).
  let started = [];
  // --started: how many of them are expected to start (fewer than asked, where the tree fills).
  const expected = Number(value("started", chats));
  for (let i = 0; i < 100 && started.length < expected; i++) {
    await delay(200);
    started = (await call(url, token, { method: "bootstrap" })).conversations.filter((c) => c.orchestra?.parent === director);
  }
  if (started.length < expected) throw new Error(`only ${started.length} of ${expected} chats started`);
  const ops = started.slice(0, side).map((c) => ({ type: "chat.open", owner: director, conversationId: c.id, title: c.title, id: randomUUID() }));
  if (flag("agents")) ops.unshift({ type: "agents.show", owner: director, executionId: null, id: randomUUID() });
  if (ops.length) await call(url, token, { method: "workspace.apply", ops });
  if (shot) {
    await gone;
    console.log(`picture: ${resolve(shot)}`);
  } else {
    // Settled a moment, then measured while every chat writes.
    await delay(Math.max(0, 7000 - (Date.now() - sent)));
    const working = await measure("working");
    // Until every turn has ended (the starter's last, woken by the answers), then past the
    // pages' rest (10 s out of sight) and the side chat's kept pieces.
    for (let i = 0; i < 120; i++) {
      await delay(1000);
      const all = (await call(url, token, { method: "bootstrap" })).conversations;
      if (!all.some((c) => c.runId || c.orchestra?.live || c.orchestra?.pending)) break;
    }
    await delay(14000);
    const rest = await measure("rest");
    report = { chats, side, home, agents: flag("agents"), block: flag("block"), quality: quality ?? "balanced", working, rest };
    console.log(JSON.stringify(report, null, 1));
    const out = value("out", null);
    if (out) await writeFile(resolve(out), JSON.stringify(report, null, 1));
  }
} finally {
  shell.kill("SIGTERM");
  await Promise.race([gone, delay(5000)]);
  if (logFile) await writeFile(resolve(logFile), log);
  if (!flag("keep")) await rm(dir, { recursive: true, force: true }).catch(() => {});
  else console.log(`kept: ${dir}`);
}
