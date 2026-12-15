// A core that outlives the window (docs/connect.md), checked as the Rex study proposed: the
// shell attaches to a core already running, the shell is closed and then killed while a turn
// works with subagents and background commands, it is opened again, and the turn goes on with
// no gap and no repeat. Then the same with the core of today, which must lose the turn: the
// measure of what is gained.
//
// It runs the shell without its window (`cadrega-shell --headless`) in a temporary data folder
// and home, with the diagnostic provider; nothing of the person's is read or touched.
//
//   pnpm build && cargo build --release -p cadrega-shell && node scripts/connect/resident-check.mjs
import { launchShell } from "../check-shell.mjs";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

const root = resolve(new URL("../..", import.meta.url).pathname);
const shellBinary = join(root, "target/release/cadrega-shell");
for (const [path, how] of [[shellBinary, "cargo build --release -p cadrega-shell"], [join(root, "dist/core/core.mjs"), "pnpm build"]])
  if (!existsSync(path)) {
    console.error(`${path} is missing: ${how}`);
    process.exit(1);
  }
// A short path: Unix socket paths are limited to 104 bytes on macOS.
const temp = mkdtempSync("/tmp/cadrega-resident-");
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
  } catch (error) {
    return error.code === "EPERM";
  }
};
const ps = (pid, field) => {
  try {
    return execFileSync("ps", ["-o", `${field}=`, "-p", String(pid)], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
};
// Every pid this check started that may still run, ended in `finally` whatever happens.
const ours = new Set();

/** One instance of the person's app, in folders of its own: data, home, workspace. */
function instance(name, resident) {
  const dir = join(temp, name);
  const data = join(dir, "data");
  const home = join(dir, "home");
  const workspace = join(dir, "workspace");
  for (const folder of [data, home, workspace]) mkdirSync(folder, { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    CADREGA_ROOT: root,
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_DATA_DIR: data,
    CADREGA_WORKSPACE: workspace,
    CADREGA_DEMO: "1",
    // Nothing of the machine's own accounts, transcripts, imports or pull requests.
    CADREGA_USAGE: "0",
    CADREGA_PULL_REQUESTS: "0",
    CADREGA_IMPORT: "0",
    CADREGA_ACCOUNTS_DIR: join(dir, "accounts", "codex"),
    CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "accounts", "claude"),
    CADREGA_ANTIGRAVITY_DIR: join(dir, "accounts", "antigravity"),
    CADREGA_BOTS_DIR: join(dir, "bots"),
    CADREGA_CHATS_DIR: join(dir, "chats"),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  if (resident) env.CADREGA_CORE_RESIDENT = "1";
  else delete env.CADREGA_CORE_RESIDENT;
  return { name, dir, data, workspace, env, log: join(dir, "shell.log") };
}

/** The shell, without its window; what it says comes one line at a time. */
function openShell(app) {
  const shell = launchShell(shellBinary, ["--headless", "--", "--use-mock-keychain"], { env: { CADREGA_SHELL_SHIELD: "1", ...app.env }, stdio: ["pipe", "pipe", openSync(app.log, "a")] });
  ours.add(shell.pid);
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
      const timer = setTimeout(() => {
        waiters.delete(look);
        done(null);
      }, timeout);
      if (!look()) waiters.add(look);
    });
  return { shell, exit, heard };
}

const record = (app) => {
  try {
    return JSON.parse(readFileSync(join(app.data, "core.json"), "utf8"));
  } catch {
    return undefined;
  }
};

function client(core) {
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
  return rpc;
}

/** A page's view of a chat that never closes: every push it hears, on the core's WebSocket. */
function observe(core, conversationId) {
  const heard = [];
  const socket = new WebSocket(`${core.url.replace("http", "ws")}/events?token=${core.token}&conversationId=${conversationId}&client=observer-${Date.now()}`);
  const open = new Promise((done, fail) => {
    socket.addEventListener("open", () => done());
    socket.addEventListener("error", () => fail(new Error("observer could not connect")));
  });
  let closed = false;
  socket.addEventListener("close", () => (closed = true));
  socket.addEventListener("message", (message) => {
    const push = JSON.parse(String(message.data));
    if (push.type === "events") for (const event of push.events) heard.push(event);
  });
  return { open, heard, get closed() {
    return closed;
  }, close: () => socket.close() };
}

const items = async (rpc, conversationId) => (await rpc({ method: "timeline.page", conversationId, limit: 100 })).items;
const stateOf = async (rpc, conversationId) => (await rpc({ method: "bootstrap" })).conversations.find((c) => c.id === conversationId);

const timeout = setTimeout(() => {
  console.error("Check timed out");
  for (const pid of ours) if (alive(pid)) process.kill(pid, "SIGKILL");
  process.exit(1);
}, 420000);

try {
  // ---- A resident core.
  const app = instance("resident", true);
  let open = openShell(app);
  const first = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  check("the shell starts a resident core and a helper that reaches it", !!first, first ? `helper pid ${first[3]}` : "no ready");
  if (!first) throw new Error("no ready");
  const core = { url: first[1], token: first[2] };
  const said = record(app);
  check("the core says where it runs, and it is what the shell was told", said?.url === core.url && said?.token === core.token && said?.resident === true, said ? `pid ${said.pid}` : "no core.json");
  const pid = said.pid;
  ours.add(pid);
  check("in a session of its own, not the shell's", ps(pid, "pgid") === String(pid) && ps(pid, "pgid") !== ps(open.shell.pid, "pgid"), `pgid ${ps(pid, "pgid")}, shell's ${ps(open.shell.pid, "pgid")}`);
  const rpc = client(core);

  // A turn that delegates: three subagents and two background commands, for about 60 s.
  const conversation = await rpc({ method: "conversation.create", cwd: app.workspace, provider: "demo" });
  const watcher = observe(core, conversation.id);
  await watcher.open;
  await rpc({ method: "run.start", conversationId: conversation.id, text: "attesa 60 3" });
  // And a real process of the core's, in a terminal: it must outlive the shell too.
  const mark = `fatto-${process.pid}`;
  const terminal = await rpc({ method: "terminal.open", conversationId: conversation.id, command: `sleep 25; echo ${mark}`, title: "outlives" });
  const terminalId = terminal.id ?? terminal.terminalId ?? terminal.terminal?.id;
  check("a turn with subagents and background work, and a terminal command, are running", !!(await stateOf(rpc, conversation.id))?.runId && !!terminalId, `terminal ${terminalId}`);

  // The shell quits as a person quits (its stdin closes), and the core stays.
  await wait(3000);
  open.shell.stdin.end();
  const quit = await Promise.race([open.exit, wait(20000).then(() => null)]);
  check("closing the shell ends it", !!quit, quit ? `exit ${quit.code ?? quit.signal}` : "still running");
  await wait(1500);
  check("the resident core stays, with the turn", alive(pid) && !!(await stateOf(rpc, conversation.id))?.runId);

  // Opened again: it attaches to the same core.
  open = openShell(app);
  const second = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 60000);
  check("opened again, the shell attaches to the same core", second?.[1] === core.url && second?.[2] === core.token && record(app)?.pid === pid, second ? `same address and token, core pid ${pid}` : "no ready");
  // What the shell said it did (core.rs), and no core refused for a folder already held (resident.ts).
  const shellLog = readFileSync(app.log, "utf8");
  const starts = (shellLog.match(/^core: started resident/gm) ?? []).length;
  const attached = (shellLog.match(new RegExp(`^core: attached to the one running \\(pid ${pid}\\)`, "gm")) ?? []).length;
  const refused = /Another Cadrega core holds/.test(readFileSync(join(app.data, "core.log"), "utf8"));
  check("and starts no second core", starts === 1 && attached === 1 && !refused, `${starts} started, ${attached} attached, ${refused ? "one refused" : "none refused"}`);
  const helperOne = Number(second?.[3] ?? 0);

  // Now it crashes: killed with -9, the helper with it.
  await wait(2000);
  open.shell.kill("SIGKILL");
  await open.exit;
  const killedAt = Date.now();
  for (let i = 0; i < 50 && helperOne && alive(helperOne); i++) await wait(100);
  check("the helper goes with a shell that is killed", !helperOne || !alive(helperOne));
  // Thirty seconds without any window.
  await wait(30000);
  const during = await stateOf(rpc, conversation.id);
  check("thirty seconds later the core and the turn are still there", alive(pid) && !!during?.runId, during ? `state ${during.state}` : "no answer");
  const output = await rpc({ method: "terminal.read", conversationId: conversation.id, id: terminalId, offset: 0 });
  check("the terminal's process lived on and finished", output.data.includes(mark), output.data.trim().split("\n").slice(-1)[0]);

  open = openShell(app);
  const third = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 60000);
  check("opened after the crash, the shell attaches to the same core", third?.[1] === core.url && record(app)?.pid === pid, third ? `${Math.round((Date.now() - killedAt) / 1000)} s after the kill` : "no ready");
  const surface = await open.heard(/^surface overlay#\d+ ready$/, 30000);
  check("and a page opens on it", !!surface);

  // The turn ends by itself, with everything reported once.
  let ended;
  for (let i = 0; i < 900; i++) {
    const found = await stateOf(rpc, conversation.id);
    if (!found?.runId) {
      ended = found?.state;
      break;
    }
    await wait(100);
  }
  check("the turn ends completed", ended === "completed", ended);
  await wait(500);
  const list = await items(rpc, conversation.id);
  const finals = list.filter((item) => /Everything reported/.test(item.text ?? ""));
  const agents = list.filter((item) => item.activity?.kind === "agent");
  check("its subagents finished and its last answer came once", finals.length === 1 && agents.length === 3 && agents.every((a) => a.activity.agentStatus === "completed"), `${agents.length} agents, ${finals.length} final answer`);
  // The page that never closed saw every event once, in order; a page opened now sees the same chat.
  const seqs = watcher.heard.map((event) => event.seq);
  const repeated = seqs.length - new Set(seqs).size;
  const ordered = seqs.every((seq, i) => i === 0 || seq > seqs[i - 1]);
  const started = new Set(watcher.heard.filter((e) => e.type === "item.start").map((e) => e.item.id));
  const now = new Set(list.map((item) => item.id));
  const missing = [...now].filter((id) => !started.has(id));
  const extra = [...started].filter((id) => !now.has(id));
  check("no event repeated or out of order for a page that stayed", !watcher.closed && repeated === 0 && ordered, `${seqs.length} events, ${repeated} repeated`);
  check("a page opened after the crash reads the same chat: no gap", missing.length === 0 && extra.length === 0, `${now.size} items, missing ${missing.length}, extra ${extra.length}`);
  watcher.close();

  open.shell.stdin.end();
  await Promise.race([open.exit, wait(20000)]);

  // A copy of the folder (as test apps on cloned data are made) carries the record of the
  // original's core: a shell on the copy must start a core of its own, never attach to that one.
  const copy = { ...app, data: join(app.dir, "copy"), env: { ...app.env, CADREGA_DATA_DIR: join(app.dir, "copy") }, log: join(app.dir, "shell-copy.log") };
  execFileSync("cp", ["-R", app.data, copy.data]);
  rmSync(join(copy.data, "process-namespace"), { recursive: true, force: true });
  const copied = record(copy);
  open = openShell(copy);
  const onCopy = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  const copyPid = record(copy)?.pid;
  ours.add(copyPid);
  check("a copied folder carries the original's record, and a shell on it starts its own core", copied?.pid === pid && !!onCopy && onCopy[2] !== core.token && copyPid !== pid && alive(pid), `copy's core ${copyPid}, original ${pid} untouched`);
  open.shell.stdin.end();
  await Promise.race([open.exit, wait(20000)]);
  if (copyPid) process.kill(copyPid, "SIGTERM");

  // A core of another build (as after an update) is stopped, and one of this build started.
  const before = record(app);
  writeFileSync(join(app.data, "core.json"), JSON.stringify({ ...before, build: "0000000000000000" }), { mode: 0o600 });
  open = openShell(app);
  const updated = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  const fresh = record(app)?.pid;
  ours.add(fresh);
  check("a core of another build is stopped and one of this build started", !!updated && !alive(pid) && !!fresh && fresh !== pid && /another build; stopping it/.test(readFileSync(app.log, "utf8")), `${pid} → ${fresh}`);
  open.shell.stdin.end();
  await Promise.race([open.exit, wait(20000)]);

  // Stopped (the person's «quit and stop the agents»): it goes and says so.
  process.kill(fresh, "SIGTERM");
  for (let i = 0; i < 100 && alive(fresh); i++) await wait(100);
  check("asked to stop, the resident core goes and clears its record", !alive(fresh) && !record(app), alive(fresh) ? "still running" : "");

  // ---- The core of today, for comparison: it goes with the shell, and the turn with it.
  const today = instance("today", false);
  open = openShell(today);
  const was = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  if (!was) throw new Error("no ready (today)");
  const oldCore = { url: was[1], token: was[2] };
  // Today's core writes no record (its tokens stay off disk): it is the shell's own child.
  const oldPid = Number(execFileSync("pgrep", ["-P", String(open.shell.pid), "-f", "dist/core/core.mjs"], { encoding: "utf8" }).trim().split("\n")[0]);
  check("today's core is the shell's child and leaves no record", oldPid > 0 && !record(today), `pid ${oldPid}`);
  ours.add(oldPid);
  const oldRpc = client(oldCore);
  const oldChat = await oldRpc({ method: "conversation.create", cwd: today.workspace, provider: "demo" });
  await oldRpc({ method: "run.start", conversationId: oldChat.id, text: "attesa 60 3" });
  await wait(3000);
  open.shell.kill("SIGKILL");
  await open.exit;
  for (let i = 0; i < 150 && alive(oldPid); i++) await wait(100);
  check("today, a killed shell takes its core with it", !alive(oldPid), alive(oldPid) ? "still running" : `core ${oldPid} gone`);
  open = openShell(today);
  const again = await open.heard(/^ready (\S+) (\S+) pid (\d+)$/, 90000);
  const lost = again ? await stateOf(client({ url: again[1], token: again[2] }), oldChat.id) : undefined;
  check("and its turn is lost (interrupted), as the measure of what the resident core saves", !!lost && !lost.runId && lost.state !== "completed", lost ? `state ${lost.state}` : "no answer");
  open.shell.stdin.end();
  await Promise.race([open.exit, wait(20000)]);
} catch (error) {
  check("the check ran to its end", false, String(error?.stack ?? error));
} finally {
  clearTimeout(timeout);
  // A resident core lives in a session of its own: one this check started but never learned of
  // (a failure before the shell said it was up) is found by its record, and stopped too.
  for (const name of ["resident", "today"])
    for (const folder of ["data", "copy"])
      try {
        ours.add(JSON.parse(readFileSync(join(temp, name, folder, "core.json"), "utf8")).pid);
      } catch {}
  for (const pid of ours) if (pid && alive(pid)) process.kill(pid, "SIGKILL");
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) {
    for (const name of ["resident", "today"]) {
      for (const file of ["shell.log", "data/core.log"]) {
        const path = join(temp, name, file);
        if (existsSync(path)) console.log(`\n${path}:\n` + readFileSync(path, "utf8").split("\n").slice(-40).join("\n"));
      }
    }
  } else rmSync(temp, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
