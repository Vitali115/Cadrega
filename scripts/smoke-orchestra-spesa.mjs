// Priorities, what chats use and budgets through the real core, with the
// diagnostic provider (docs/orchestra.md, "Priorità, consumi e budget"): real
// MCP server, workers, persistence and usage ledger, no model. The usage records
// hold only the diagnostic provider's (CADREGA_USAGE=demo): no real transcript
// is read. "spesa 0.40" makes a diagnostic turn cost forty cents.
//
//   pnpm build && node scripts/smoke-orchestra-spesa.mjs
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const dir = await mkdtemp(join(tmpdir(), "cadrega-orchestra-spesa-"));
const data = join(dir, "data"),
  cwd = join(dir, "workspace");
await mkdir(data, { recursive: true });
await mkdir(cwd);
// A shell inside Cadrega carries the running app's own variables: a core started
// with them would take the app's socket and data for its own.
const clean = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith("CADREGA_") && key !== "CLAUDE_CONFIG_DIR"),
);
const env = {
  ...clean,
  CADREGA_DATA_DIR: data,
  CADREGA_WORKSPACE: cwd,
  CADREGA_BOTS_DIR: join(dir, "bots"),
  CADREGA_CHATS_DIR: join(dir, "chats"),
  CADREGA_ACCOUNTS_DIR: join(dir, "codex-accounts"),
  CADREGA_CLAUDE_ACCOUNTS_DIR: join(dir, "claude-accounts"),
  CADREGA_DEMO: "1",
  CADREGA_PORT: "0",
  // Only the diagnostic provider's records: nothing of the person's is read.
  CADREGA_USAGE: "demo",
  CADREGA_USAGE_RATES: "0",
  CADREGA_PULL_REQUESTS: "0",
  CADREGA_DESKTOP_BROWSER: "0",
};
let child, ready;
async function start() {
  child = fork(resolve("dist/core/core.mjs"), [], { stdio: ["ignore", "ignore", "pipe", "ipc"], env });
  let diagnostic = "";
  child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-4000)));
  ready = await new Promise((done, reject) => {
    child.once("message", done);
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`Core stopped ${code}: ${diagnostic}`)));
  });
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const stopped = new Promise((r) => child.once("exit", r));
  child.kill("SIGTERM");
  await Promise.race([stopped, delay(8000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}
async function rpc(command) {
  const response = await fetch(ready.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${ready.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error);
  return body.result;
}
const until = async (read, what, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await delay(60);
  }
};
const chats = async () => (await rpc({ method: "bootstrap" })).conversations;
const newChat = () =>
  rpc({ method: "conversation.create", title: "Direttore", cwd, provider: "demo", permissions: { demo: "ask" } });
const send = (conversationId, text) =>
  rpc({ method: "run.start", conversationId, text, selection: { provider: "demo", model: "" } });
const tree = async (id) => (await rpc({ method: "orchestra.chats", conversationId: id }));
/** The starter is idle, and every chat it started has ended and been read. */
const settled = async (parent, count) => {
  const all = await chats();
  const mine = all.filter((c) => c.orchestra?.parent === parent);
  const self = all.find((c) => c.id === parent);
  return mine.length === count && !self.runId && mine.every((c) => !c.runId && c.orchestra.report?.read) && self;
};
const check = (name, detail) => console.error(`✓ ${name}${detail ? ` ${JSON.stringify(detail)}` : ""}`);

try {
  await start();
  await rpc({
    method: "orchestra.settings.save",
    settings: { enabled: true, parallel: 4, depth: 2, total: 24, wakes: 24, providers: [], shown: false, resume: true },
  });

  // Two chats that cost forty cents each: counted from the records as they end.
  const first = await newChat();
  await send(first.id, "orchestra 2 1 spesa 0.40");
  await until(() => settled(first.id, 2), "two chats that spent");
  const spent = await until(async () => {
    const t = (await tree(first.id)).tree;
    return t.spent?.cost >= 0.8 - 1e-9 && t.spent;
  }, "what they used, in the tree");
  assert.equal(spent.tokens, 80_000);
  assert.ok(Math.abs(spent.cost - 0.8) < 1e-9);
  const rows = await rpc({ method: "executions.list", conversationId: first.id });
  for (const row of rows.filter((r) => r.chat)) assert.deepEqual(row.chat.spent, { tokens: 40_000, cost: 0.4 });
  check("what each chat and the tree used", { tokens: spent.tokens, cost: spent.cost });

  // The person gives the work a budget it is already past: it is reached, and nothing starts.
  await rpc({ method: "orchestra.budget", conversationId: first.id, budget: 0.5 });
  const over = await until(async () => (await tree(first.id)).tree.budget?.reached && (await tree(first.id)).tree, "the budget reached");
  assert.deepEqual({ limit: over.budget.limit, own: over.budget.own }, { limit: 0.5, own: true });
  assert.ok((await chats()).find((c) => c.id === first.id).orchestraOver);
  check("the work past the person's budget", over.budget);

  // The person allows a dollar more: it is no longer reached.
  const more = await rpc({ method: "orchestra.more", conversationId: first.id, budget: 1 });
  assert.equal(more.budget, 1.5);
  await until(async () => !(await tree(first.id)).tree.budget?.reached, "the budget allowed more");
  assert.ok(!(await chats()).find((c) => c.id === first.id).orchestraOver);
  check("the person allows more", (await tree(first.id)).tree.budget);

  // A budget on each chat's branch ("budget 0.30"): past it, the starter is told; nothing stops.
  const second = await newChat();
  await send(second.id, "orchestra 1 1 spesa 0.40 budget 0.30");
  await until(() => settled(second.id, 1), "the chat past its branch's budget");
  const branch = await until(async () => (await startedBy(second.id))[0]?.orchestra?.overBudget, "its starter told");
  assert.ok(branch.spent >= 0.4 - 1e-9);
  check("a branch past its budget, told", branch);
} finally {
  await stop();
  await rm(dir, { recursive: true, force: true });
}

async function startedBy(parent) {
  return (await chats()).filter((c) => c.orchestra?.parent === parent);
}
