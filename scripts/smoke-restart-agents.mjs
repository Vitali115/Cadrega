// A Claude chat whose sub-agent is still running when Cadrega's core dies, then the
// next message after the restart (docs/limits.md, «Agenti al momento del limite»).
// Seen on 2026-11-14 in the owner's app: after a restart the message's turn ended in
// three seconds with no answer (the resumed CLI closes an empty turn of its own for
// the agents it lost, and that was taken for the turn's end), and the answer went to
// a continuation turn instead, which in an Orchestra chat failed with «A continuation
// turn needs a live Claude session».
//
// Real core from dist/, real Claude CLI on this machine's own login (it spends its
// limits): opt in with CADREGA_NATIVE_SMOKE=1.
//
//   pnpm build && CADREGA_NATIVE_SMOKE=1 node scripts/smoke-restart-agents.mjs [report.json]
import { execFileSync, fork } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error(
    "This check uses the Claude login of this machine. Run with CADREGA_NATIVE_SMOKE=1.",
  );
const out = process.argv[2] ?? ".test-data/reports/restart-agents.json";
const dir = await mkdtemp(join(tmpdir(), "cadrega-restart-agents-"));
const data = join(dir, "data"),
  cwd = join(dir, "workspace");
await mkdir(data, { recursive: true });
await mkdir(cwd);
await writeFile(join(cwd, "README.md"), "prova\n");
const git = (...args) => execFileSync("git", args, { cwd, stdio: "ignore" });
git("init", "-q");
git("add", "-A");
git("-c", "user.name=smoke", "-c", "user.email=smoke@example.invalid", "commit", "-q", "-m", "start");
// A shell inside Cadrega carries the running app's own variables: a core started with
// them would take the app's socket and data for its own. The accounts folders go in
// the throwaway folder too, not under ~/.cadrega.
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_")),
  ),
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dir, "bots"),
  CADREGA_CHATS_DIR: join(dir, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
  CADREGA_DEMO: "0",
  CADREGA_PORT: "0",
  CADREGA_USAGE: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_DESKTOP_BROWSER: "0",
};
const started = Date.now();
const note = (text) =>
  console.error(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${text}`);

/** A core on the throwaway data, and its RPC. */
async function startCore() {
  const child = fork(resolve("dist/core/core.mjs"), [], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env,
  });
  let diagnostic = "";
  child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-6000)));
  const ready = await new Promise((done, reject) => {
    child.once("message", done);
    child.once("error", reject);
    child.once("exit", (code) =>
      reject(new Error(`Core stopped ${code}: ${diagnostic}`)),
    );
  });
  const rpc = async (command) => {
    const response = await fetch(ready.url + "/rpc", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ready.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
    });
    const body = await response.json();
    if (body.error) throw new Error(body.error);
    return body.result;
  };
  return { child, rpc, diagnostic: () => diagnostic };
}
/** Every process under `pid`, deepest last: the Claude CLIs this core started. */
function descendants(pid) {
  let direct = [];
  try {
    direct = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" })
      .split("\n")
      .filter(Boolean)
      .map(Number);
  } catch {
    /* none */
  }
  return direct.flatMap((child) => [child, ...descendants(child)]);
}
const rows = async (rpc, id) =>
  (await rpc({ method: "timeline.page", conversationId: id, limit: 100 })).items;
const conversation = async (rpc, id) =>
  (await rpc({ method: "bootstrap" })).conversations.find((c) => c.id === id);

const report = { date: new Date().toISOString(), checks: {} };
let core;
try {
  core = await startCore();
  const catalog = await core.rpc({ method: "models.list" });
  const claudeModels = catalog.models.filter(
    (m) => m.provider === "claude" && (m.providerInstanceId ?? "claude:default") === "claude:default",
  );
  const haiku = claudeModels.find((m) => /haiku/i.test(`${m.model} ${m.label}`));
  if (!haiku) throw new Error(`No Claude Haiku in the catalogue: ${JSON.stringify(catalog.errors)}`);
  report.model = `${haiku.model} (${haiku.label})`;
  note(`model ${report.model}`);
  const selection = { provider: "claude", model: haiku.model };
  const chat = await core.rpc({
    method: "conversation.create",
    title: "Ripresa",
    cwd,
    provider: "claude",
    permissions: { claude: "fullAccess" },
  });
  await core.rpc({
    method: "run.start",
    conversationId: chat.id,
    selection,
    text:
      "Avvia un sotto-agente con lo strumento Agent, in background (run_in_background: true), che aspetti 90 secondi " +
      "eseguendo con Bash `for i in $(seq 18); do sleep 5; done` e poi risponda «fatto». Dopo averlo avviato scrivi solo «aspetto» " +
      "e attendi il suo esito, senza fare altro.",
  });
  // The sub-agent at work, the turn still open for it.
  const deadline = Date.now() + 120_000;
  let agent;
  for (;;) {
    if (Date.now() > deadline) throw new Error("The sub-agent never started");
    await delay(1000);
    agent = (await rows(core.rpc, chat.id)).find(
      (i) => i.activity?.kind === "agent" && i.activity.agentStatus === "running",
    );
    if (agent) break;
  }
  note(`sub-agent «${agent.title}» at work`);
  await delay(10_000);
  const before = await conversation(core.rpc, chat.id);
  report.beforeKill = { state: before.state, turnOpen: !!before.runId };
  if (!before.runId) throw new Error("The turn closed before the core was killed");
  // The core dies as in a crash; the CLIs it started go with it, as with the app's tree.
  const killed = descendants(core.child.pid);
  core.child.kill("SIGKILL");
  for (const pid of killed)
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  await new Promise((r) => (core.child.exitCode !== null || core.child.signalCode ? r() : core.child.once("exit", r)));
  const killedAt = Date.now();
  note(`core killed with ${killed.length} processes under it`);
  await delay(2000);

  core = await startCore();
  note("core started again");
  await core.rpc({ method: "run.start", conversationId: chat.id, selection, text: "di' solo: pronto" });
  // At rest: no turn open for five seconds in a row (a continuation opens within milliseconds).
  const end = Date.now() + 180_000;
  let quiet = 0;
  for (;;) {
    if (Date.now() > end) throw new Error("The chat never came to rest");
    await delay(1000);
    const now = await conversation(core.rpc, chat.id);
    quiet = now.runId ? 0 : quiet + 1;
    if (quiet >= 5) break;
  }
  const turns = await core.rpc({ method: "turns.list", conversationId: chat.id });
  const items = await rows(core.rpc, chat.id);
  const after = turns.filter((t) => t.startedAt >= killedAt);
  const message = after[0];
  const said = (turnId) =>
    items
      .filter((i) => i.turnId === turnId && i.kind === "assistant")
      .map((i) => i.text)
      .join(" ");
  report.turns = turns.map((t) => ({
    status: t.status,
    seconds: t.endedAt ? Number(((t.endedAt - t.startedAt) / 1000).toFixed(1)) : null,
    afterRestart: t.startedAt >= killedAt,
    answer: said(t.id).slice(0, 200),
  }));
  report.notices = items
    .filter((i) => i.kind === "notice")
    .map((i) => `${i.title}: ${(i.text ?? "").slice(0, 200)}`);
  const lost = items.find((i) => i.id === agent.id);
  report.lostAgent = lost?.activity && { agentStatus: lost.activity.agentStatus, resolution: lost.activity.resolution };
  report.checks = {
    "no turn failed": turns.every((t) => t.status !== "failed"),
    "no continuation after the restart": after.length === 1,
    "the message is answered in its own turn": !!message && message.status === "completed" && /pronto/i.test(said(message.id)),
    "no automatic resume and no failure notice": !report.notices.some((n) => /^(Ripresa automatica|Turn failed|Continuation failed)/.test(n)),
    "the lost sub-agent is closed": !!lost && lost.activity?.agentStatus !== "running",
  };
  for (const [name, ok] of Object.entries(report.checks)) note(`${ok ? "ok  " : "FAIL"} ${name}`);
} catch (error) {
  report.error = String(error?.stack ?? error);
  console.error(report.error);
} finally {
  if (core && core.child.exitCode === null && core.child.signalCode === null) {
    const under = descendants(core.child.pid);
    const stopped = new Promise((r) => core.child.once("exit", r));
    core.child.kill("SIGTERM");
    await Promise.race([stopped, delay(8000)]);
    if (core.child.exitCode === null && core.child.signalCode === null) core.child.kill("SIGKILL");
    // Nothing this script started may outlive it: what the core left behind, seconds ago.
    for (const pid of under)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* gone with the core */
      }
  }
  await mkdir(join(out, ".."), { recursive: true }).catch(() => {});
  await writeFile(out, JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.error || Object.values(report.checks).some((ok) => !ok) || !Object.keys(report.checks).length ? 1 : 0;
  await rm(dir, { recursive: true, force: true }).catch(() => {});
}
