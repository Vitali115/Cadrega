// What happens when the shell's helper crashes (docs/shell.md, "Resilience"). It runs the
// shell's own supervision without its window (`cadrega-shell --headless`: the core it starts,
// the helper it keeps running, the overlay surface opened on every helper that is ready), in
// a temporary data folder with the demo provider. A demo turn calls the browser tool once a
// second at the address the core gave it; mid-turn the helper is killed, and the one started
// again is held 3 s, so a call surely finds no helper there. Then: the core and the turn go
// on, the shell starts the helper again, which connects to the core's link, its surface opens
// again under a new id, the call made meanwhile waits for it, the turn's browser address
// answers again, and the turn ends completed. Last, the shell's stdin closes and everything
// goes.
//
//   pnpm build && cargo build --release -p cadrega-shell && node scripts/shell/resilience-check.mjs
import { launchShell } from "../check-shell.mjs";
import { controlCheck } from "../check-control.mjs";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { join, resolve } from "node:path";

const root = resolve(new URL("../..", import.meta.url).pathname);
const shellBinary = join(root, "target/release/cadrega-shell");
for (const [path, how] of [[shellBinary, "cargo build --release -p cadrega-shell"], [join(root, "dist/core/core.mjs"), "pnpm build"]])
  if (!existsSync(path)) {
    console.error(`${path} is missing: ${how}`);
    process.exit(1);
  }
// A short path: Unix socket paths are limited to 104 bytes on macOS.
const temp = mkdtempSync("/tmp/cadrega-resilience-");
const workspace = join(temp, "workspace");
mkdirSync(workspace);
const logPath = join(temp, "shell.log");
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
};
const note = (text) => console.log(`     ${text}`);
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// The page the demo turn opens in the browser.
const site = createServer((_, response) => response.end("<!doctype html><title>Resilience</title><p>still here"));
await new Promise((done) => site.listen(0, "127.0.0.1", done));
const page = `http://127.0.0.1:${site.address().port}/`;

// Electron as the shell starts it, but a helper started again waits 3 s first: the outage a
// slow restart makes, long enough that a call of the turn falls in it.
const HOLD = 3;
const electron = join(temp, "electron.sh");
writeFileSync(
  electron,
  `#!/bin/sh
case "$1" in *core.mjs) ;; *) [ -e "${temp}/helper-started" ] && sleep ${HOLD}; touch "${temp}/helper-started" ;; esac
exec "${createRequire(import.meta.url)("electron")}" "$@"
`,
);
chmodSync(electron, 0o755);

// The shell, without its window: what it says comes one line at a time on its stdout.
const log = openSync(logPath, "w");
const control = join(temp, "control.txt");
const env = {
  ...process.env,
  CADREGA_ROOT: root,
  CADREGA_ELECTRON: electron,
  CADREGA_SHELL_SHIELD_CONTROL: control,
  CADREGA_DATA_DIR: join(temp, "data"),
  CADREGA_WORKSPACE: workspace,
  CADREGA_DEMO: "1",
  // Nothing of the machine's own accounts, transcripts or pull requests.
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
};
delete env.ELECTRON_RUN_AS_NODE;
const shell = launchShell(shellBinary, ["--headless"], { env: { CADREGA_SHELL_SHIELD: "1", ...env }, stdio: ["pipe", "pipe", log] });
const said = [];
const waiters = new Set();
createInterface({ input: shell.stdout }).on("line", (line) => {
  if (!line.startsWith("shell: ")) return;
  said.push({ line: line.slice(7), at: Date.now() });
  for (const waiter of [...waiters]) waiter();
});
let ended = null;
const exit = new Promise((done) => shell.once("exit", (code, signal) => done((ended = { code, signal }))));
/** The first line of the shell's that `match` takes, from `since` on. */
function heard(match, timeout = 30000, since = 0) {
  return new Promise((done) => {
    const look = () => {
      const found = said.slice(since).find((s) => match.test(s.line));
      if (!found) return false;
      waiters.delete(look);
      clearTimeout(timer);
      done({ ...found, match: match.exec(found.line) });
      return true;
    };
    const timer = setTimeout(() => {
      waiters.delete(look);
      done(null);
    }, timeout);
    if (!look()) waiters.add(look);
  });
}
const timeout = setTimeout(() => {
  console.error("Check timed out");
  shell.kill("SIGKILL");
  process.exit(1);
}, 240000);

let core;
const rpc = async (command) => {
  const response = await fetch(core.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${core.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data.result;
};
/** The demo's tool item, as the timeline has it. */
const toolText = async (conversationId) =>
  (await rpc({ method: "timeline.page", conversationId })).items.find((item) => item.kind === "tool" && item.title?.includes("cadrega_browser"))?.text ?? "";

try {
  const first = await heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  check("the shell starts the core and a helper, which connects to it", !!first, first ? first.line.replace(/ \S{64} /, " … ") : "no ready");
  if (!first) throw new Error("no ready");
  core = { url: first.match[1], token: first.match[2] };
  const helper = Number(first.match[3]);
  const surface = await heard(/^surface overlay#1 ready$/, 30000);
  check("a surface opens in it", !!surface);
  const cores = execFileSync("pgrep", ["-P", String(shell.pid), "-f", "dist/core/core.mjs"], { encoding: "utf8" }).trim().split("\n").filter(Boolean).map(Number);
  check("the core is the shell's own process, not the helper's", cores.length === 1 && helper !== cores[0], `core pid ${cores.join(", ")}, helper pid ${helper}`);

  // A demo turn on the browser tool, 24 calls a second apart.
  const conversation = await rpc({ method: "conversation.create", cwd: workspace, provider: "demo" });
  await rpc({ method: "run.start", conversationId: conversation.id, text: `browser 24 ${page}` });
  let before = "";
  for (let i = 0; i < 100 && !/\[03\] tabs/.test(before); i++) {
    await wait(100);
    before = await toolText(conversation.id);
  }
  check("the turn calls the browser at the address it was given", /\[03\] tabs ok/.test(before), before.split("\n").filter(Boolean).slice(0, 4).join(" | "));
  const address = /browser at (\S+)/.exec(before)?.[1];

  // The helper crashes, mid-turn.
  const since = said.length;
  const killed = Date.now();
  await controlCheck(control, "helper", "end", helper);
  const lost = await heard(/^lost$/, 10000, since);
  check("the shell sees the helper go", !!lost);
  const during = await rpc({ method: "bootstrap" }).catch(() => null);
  const running = during?.conversations.find((c) => c.id === conversation.id);
  check("the core goes on, and the turn with it", !!running?.runId && cores.every(alive), running ? `run ${running.runId}` : "no answer");
  const back = await heard(/^ready (\S+) (\S+) pid (\d+)$/, 30000, since);
  check(
    "it starts the helper again, which connects to the same core",
    !!back && back.match[1] === core.url && Number(back.match[3]) !== helper,
    back ? `${back.at - killed - HOLD * 1000} ms after the kill and the hold, pid ${back.match[3]}` : "not back",
  );
  const reopened = await heard(/^surface overlay#(\d+) ready$/, 30000, since);
  check("its surface opens again under a new id", !!reopened && Number(reopened.match[1]) > 1, reopened?.line ?? "");

  // The turn ends by itself; the browser's address answered through the restart.
  let state;
  for (let i = 0; i < 600; i++) {
    const found = (await rpc({ method: "bootstrap" })).conversations.find((c) => c.id === conversation.id);
    if (!found?.runId) {
      state = found?.state;
      break;
    }
    await wait(100);
  }
  check("the turn ends completed", state === "completed", state);
  const output = await toolText(conversation.id);
  const calls = [...output.matchAll(/^\[(\d+)\] (\w+) (ok|error|failed)(.*)\((\d+) ms\)$/gm)].map(([, n, action, outcome, rest, ms]) => ({ n: Number(n), action, outcome, rest: rest.trim(), ms: Number(ms) }));
  const failed = calls.filter((c) => c.outcome !== "ok");
  const waited = calls.filter((c) => c.ms > 1000);
  for (const c of [...failed, ...waited]) note(`call ${c.n}: ${c.action} ${c.outcome} ${c.rest.slice(0, 160)} (${c.ms} ms)`);
  check("every browser call of the turn was answered, at one address", calls.length === 25 && !failed.length && /browser at /.test(output) && output.match(/browser at /g).length === 1, `${calls.length - failed.length} of ${calls.length} ok at ${address}`);
  check("a call while the helper was away waited for it", waited.length >= 1, waited.map((c) => `${c.n}: ${c.ms} ms`).join(", "));
  const tabsBefore = /\[03\] tabs ok (\d+) tabs/.exec(output)?.[1];
  const tabsAfter = /\[24\] tabs ok (\d+) tabs/.exec(output)?.[1];
  note(`tabs the turn saw: ${tabsBefore} before the crash, ${tabsAfter} at the end (the pages open in the helper went with it)`);

  // The shell quits: its stdin closes, the helper and the core go.
  const pids = [Number(back?.match[3] ?? 0), ...cores];
  shell.stdin.end();
  const done = await Promise.race([exit, wait(20000).then(() => null)]);
  check("closing the shell's stdin ends it", !!done, done ? `exit ${done.code ?? done.signal}` : "still running");
  await wait(500);
  const left = pids.filter((pid) => pid && alive(pid));
  check("and the helper and the core with it", !left.length, left.length ? `still running: ${left.join(", ")}` : "");
} catch (error) {
  check("the check ran to its end", false, String(error));
} finally {
  clearTimeout(timeout);
  if (!ended) shell.kill("SIGKILL");
  site.close();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) console.log(`\nshell log (${logPath}):\n` + readFileSync(logPath, "utf8").split("\n").slice(-60).join("\n"));
  else rmSync(temp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
