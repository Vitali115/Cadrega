// Everything for the heavy scene in one command (docs/shell.md, "A heavy scene to try by
// hand"): the heavy pages' server, a shell on the scene with its web timeline and another on
// a scene of its own with the native one (CADREGA_NATIVE_TIMELINE=1), each with load-run.mjs
// driving real runs in its chats. The scenes are made the first time (load-scene.mjs) and
// kept: a second start finds the chats where the first left them.
//
//   node scripts/shell/load-start.mjs [--shells both|web|native] [--chats 8] [--minutes 20]
//        [--claude-home <folder>] [--effort medium] [--codex 0] [--look <a data folder>]
//        [--fresh] [--no-runs] [--name carico]
//   node scripts/shell/load-start.mjs --stop [--name carico]
//
// Claude runs on the scenes' default account, which follows CLAUDE_CONFIG_DIR as the app's
// does: `--claude-home` names the folder of one of the app's own profiles
// (~/.cadrega/claude-accounts/<data folder's>/<profile>); without it, ~/.claude. Before
// anything starts, that sign-in must be a claude.ai subscription: never an API key.
//
// `--chats` is per shell: both shells together run twice as many agents. Ctrl-C, or --stop
// from another terminal, stops the runs, the shells and the server. When the minutes are up
// the runs stop and the shells stay, quiet but for their pages and terminals; closing both
// windows ends the rest.
//
// For checks: `--check <seconds>` starts the shells as the checks do (in front of the others
// at 2 % opacity, never the focus or the pointer, their pages awake) and has them take their
// picture into the scene's logs after that long, then quit; `--cdp <port>` opens the
// helpers' DevTools (the native shell's on the next port).
import { launchCheckNode, launchShell } from "../check-shell.mjs";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { PAGES_PORT, ROOT, claudeSignIn, coreFromFile, flag, has, log, sceneDir, sceneEnv, SCENES } from "./load-common.mjs";
import { makeScene } from "./load-scene.mjs";

const name = flag("--name", "carico");
const pidsFile = join(SCENES, `${name}.pids.json`);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const stopFile = join(SCENES, `${name}.stop`);

// A stop request is consumed by the starter that holds the child handles.
if (has("--stop")) {
  if (!existsSync(pidsFile)) {
    log(`nothing to stop: no ${pidsFile}`);
    process.exit(0);
  }
  const record = readFileSync(pidsFile, "utf8");
  writeFileSync(stopFile, JSON.parse(record).run);
  for (let i = 0; i < 100; i++) {
    if (!existsSync(pidsFile) || JSON.parse(readFileSync(pidsFile, "utf8")).run !== JSON.parse(record).run) {
      log("stopped");
      process.exit(0);
    }
    await sleep(500);
  }
  throw new Error("the check starter did not acknowledge the stop request");
}

const shells = { both: ["web", "native"], web: ["web"], native: ["native"] }[flag("--shells", "both")];
if (!shells) throw new Error("--shells is both, web or native");
const binary = join(ROOT, "target/release/cadrega-shell");
if (!existsSync(binary)) throw new Error("no target/release/cadrega-shell: run `cargo build --release -p cadrega-shell`");
if (!existsSync(join(ROOT, "dist/core/core.mjs"))) throw new Error("no dist/core: run `pnpm build`");
if (existsSync(pidsFile) && alive(JSON.parse(readFileSync(pidsFile, "utf8")).starter)) throw new Error(`a scene "${name}" is already running: --stop first`);
const check = flag("--check");
const cdp = flag("--cdp");
const chats = flag("--chats", "8"),
  minutes = flag("--minutes", "20");
const claudeHome = flag("--claude-home");
if (claudeHome && !existsSync(claudeHome)) throw new Error(`no folder ${claudeHome}`);
const account = claudeHome ? { CLAUDE_CONFIG_DIR: resolve(claudeHome) } : {};
if (!has("--no-runs")) {
  const status = claudeSignIn(sceneEnv(SCENES, account));
  if (!status.loggedIn || status.authMethod !== "claude.ai")
    throw new Error(`Claude ${claudeHome ? `in ${claudeHome}` : "(~/.claude)"} is not signed in with a claude.ai subscription (${status.authMethod ?? "no answer"}): --claude-home <a profile's folder>`);
  log(`Claude: claude.ai sign-in (${status.subscriptionType ?? "subscription"}) from ${claudeHome ?? "~/.claude"}`);
}

const pids = { run: randomUUID(), starter: process.pid, shells: [], drivers: [], pages: null };
const savePids = () => writeFileSync(pidsFile, JSON.stringify(pids));
const children = [];
let ending = false;
const stopPoll = setInterval(() => {
  if (existsSync(stopFile) && readFileSync(stopFile, "utf8") === pids.run) void end("asked");
}, 250);
stopPoll.unref();

// ── The heavy pages, on their fixed port; one already there (another scene's) is shared. ──
const served = await fetch(`http://127.0.0.1:${PAGES_PORT}/p/0`, { signal: AbortSignal.timeout(1500) })
  .then((r) => r.text())
  .then((t) => (t.includes("<title>Pagina 0</title>") ? "ours" : "other"), () => "free");
if (served === "other") throw new Error(`port ${PAGES_PORT} is taken by something else`);
if (served === "free") {
  const pages = launchCheckNode("heavy-pages", ["--port", String(PAGES_PORT)], { detached: true, stdio: "ignore" });
  pids.pages = pages.pid;
  children.push(pages);
  for (let i = 0; i < 40; i++) {
    if (await fetch(`http://127.0.0.1:${PAGES_PORT}/p/0`).then(() => true, () => false)) break;
    await sleep(100);
  }
  log(`heavy pages on http://127.0.0.1:${PAGES_PORT}/p/<n>`);
} else log(`heavy pages already served on :${PAGES_PORT}`);
savePids();

// ── Each shell on its own scene, then its driver. ──
const started = [];
for (const kind of shells) {
  const scene = `${name}-${kind === "web" ? "web" : "nativa"}`;
  const dir = sceneDir(scene);
  if (has("--fresh") || !existsSync(join(dir, "scene.json"))) await makeScene({ name: scene, force: true, look: flag("--look") });
  const coreFile = join(dir, "logs", "core.txt");
  rmSync(coreFile, { force: true });
  const first = JSON.parse(readFileSync(join(dir, "scene.json"), "utf8")).chats[0].id;
  const out = createWriteStream(join(dir, "logs", "shell.log"), { flags: "a" });
  const args = [
    ...(check ? ["--chat", first, "--shot", join(dir, "logs", `check-${kind}.png`), check] : []),
    ...(cdp ? ["--", `--remote-debugging-port=${Number(cdp) + (kind === "native" ? 1 : 0)}`] : []),
  ];
  const shell = launchShell(binary, args, {
    cwd: join(ROOT, "apps/shell"),
    env: { CADREGA_SHELL_SHIELD: "1", ...sceneEnv(dir, {
      ...account,
      CADREGA_ROOT: ROOT,
      CADREGA_SHELL_CORE_FILE: coreFile,
      CADREGA_LOGIN_SHELL: "0",
      ...(kind === "native" ? { CADREGA_NATIVE_TIMELINE: "1" } : {}),
      ...(check ? { CADREGA_SHELL_QUIET: "0.02", CADREGA_SHELL_SEEN: "1" } : {}),
    }) },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  shell.stdout.pipe(out);
  shell.stderr.pipe(out);
  pids.shells.push(shell.pid);
  children.push(shell);
  savePids();
  log(`${kind} shell (pid ${shell.pid}) on ${dir}${kind === "native" ? ", native timeline" : ", web timeline"}; its log: ${join(dir, "logs", "shell.log")}`);
  started.push({ kind, dir, shell, coreFile });
  shell.once("exit", (code, signal) => {
    log(`${kind} shell ended (${code ?? signal})`);
    if (started.every((s) => s.shell.exitCode !== null || s.shell.signalCode !== null)) void end("the shells are closed");
  });
}

for (const s of started) {
  const core = await coreFromFile(s.coreFile, 180_000);
  log(`${s.kind} shell's core: ${core.url}`);
  if (has("--no-runs")) continue;
  const driver = launchCheckNode(
    "load-driver",
    ["--core-file", s.coreFile, "--chats", chats, "--minutes", minutes, "--effort", flag("--effort", "medium"), "--codex", flag("--codex", "0"), "--tag", `[${s.kind}]`],
    { stdio: ["ignore", "inherit", "inherit"], detached: true },
  );
  pids.drivers.push(driver.pid);
  children.push(driver);
  s.driver = driver;
  savePids();
}
log(`running. Stop with Ctrl-C, or: node scripts/shell/load-start.mjs --stop${name === "carico" ? "" : ` --name ${name}`}`);

async function end(why) {
  if (ending) return;
  ending = true;
  log(`stopping: ${why}`);
  // The drivers first, while the cores answer: they stop the runs still going.
  const drivers = started.map((s) => s.driver).filter((d) => d && d.exitCode === null);
  for (const d of drivers) d.kill("SIGTERM");
  await Promise.race([Promise.all(drivers.map((d) => new Promise((r) => d.once("exit", r)))), sleep(20_000)]);
  // Each shell lets its core go (its end of the core's stdin closes), then its whole group.
  for (const s of started) if (s.shell.exitCode === null) s.shell.kill("SIGTERM");
  await Promise.race([Promise.all(started.map((s) => (s.shell.exitCode === null ? new Promise((r) => s.shell.once("exit", r)) : null))), sleep(8000)]);
  await sleep(2000);
  for (const child of children) child.stop();
  await Promise.all(children.map((child) => child.exitCode === null && child.signalCode === null
    ? new Promise((resolve) => child.once("exit", resolve))
    : undefined));
  rmSync(pidsFile, { force: true });
  rmSync(stopFile, { force: true });
  log("stopped");
  process.exit(0);
}
process.on("SIGINT", () => void end("asked"));
process.on("SIGTERM", () => void end("asked"));
