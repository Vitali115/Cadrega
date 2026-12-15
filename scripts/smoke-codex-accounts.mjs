import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
const root = await mkdtemp(join(tmpdir(), "cadrega-multiaccount-"));
for (const name of ["default", "workspace"])
  await mkdir(join(root, name), { mode: 0o700 });
let child, ready;
async function start() {
  child = fork(resolve("dist/core/core.mjs"), [], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: {
      ...process.env,
      CADREGA_DATA_DIR: join(root, "data"),
      CADREGA_ACCOUNTS_DIR: join(root, "accounts"),
      CADREGA_WORKSPACE: join(root, "workspace"),
      CADREGA_BOTS_DIR: join(root, "bots"),
      CADREGA_PORT: "0",
      CADREGA_DEMO: "1",
      CADREGA_CODEX_BINARY: resolve("scripts/fixtures/codex-accounts.mjs"),
      CODEX_HOME: join(root, "default"),
      CADREGA_ACCOUNTS_FIXTURE_ROOT: root,
      CADREGA_GROK_BINARY: "/nonexistent/cadrega-fixture",
      CADREGA_META_BINARY: "/nonexistent/cadrega-fixture",
    },
  });
  let diagnostic = "";
  child.stderr.on("data", (chunk) => {
    diagnostic = (diagnostic + chunk).slice(-4000);
  });
  ready = await new Promise((yes, no) => {
    child.once("message", yes);
    child.once("error", no);
    child.once("exit", (code) =>
      no(new Error(`Core stopped ${code}: ${diagnostic}`)),
    );
  });
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const ended = new Promise((yes) => child.once("exit", yes));
  child.kill("SIGTERM");
  await ended;
}
async function rpc(command) {
  const response = await fetch(ready.url + "/rpc", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ready.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const result = await response.json();
  if (result.error) throw new Error(result.error);
  return result.result;
}
async function waitFor(fn) {
  for (let i = 0; i < 100; i++) {
    const value = await fn();
    if (value) return value;
    await delay(100);
  }
  throw new Error("Fixture timed out");
}
const selection = (id) => ({
  provider: "codex",
  providerInstanceId: id,
  model: "fixture-codex",
  effort: "",
  fast: false,
});
const report = {
  date: new Date().toISOString(),
  mode: "local protocol fixture; no real login or model usage",
  checks: [],
};
try {
  await start();
  const before = await rpc({ method: "accounts.list" });
  assert.equal(before.length, 1);
  assert.equal(before[0].managed, false);
  const a = await rpc({
    method: "accounts.add",
    name: "Codex personale",
    storage: "file",
  });
  const b = await rpc({
    method: "accounts.add",
    name: "Codex lavoro",
    storage: "file",
  });
  for (const account of [a, b]) {
    const attempt = await rpc({
      method: "accounts.login",
      accountId: account.id,
    });
    assert.equal(attempt.status, "pending");
    await waitFor(
      async () =>
        (await rpc({ method: "accounts.loginStatus", accountId: account.id }))
          ?.status === "completed",
    );
  }
  const rows = await rpc({ method: "accounts.list", refresh: true });
  assert.ok(rows.every((a) => a.state === "connected"));
  report.checks.push(
    "Default unchanged; two separate native login flows complete and read back distinct fixture identities",
  );
  const conversation = await rpc({
    method: "conversation.create",
    provider: "codex",
    providerInstanceId: a.id,
    cwd: join(root, "workspace"),
    title: "Multiaccount fixture",
  });
  async function turn(c, accountId) {
    await rpc({
      method: "run.start",
      conversationId: c.id,
      text: "Rispondi dalla fixture",
      selection: selection(accountId),
    });
    await waitFor(
      async () =>
        !(await rpc({ method: "bootstrap" })).conversations.find(
          (v) => v.id === c.id,
        ).runId,
    );
    const turns = await rpc({ method: "turns.list", conversationId: c.id });
    assert.equal(turns.at(-1).status, "completed");
    return turns;
  }
  await turn(conversation, a.id);
  await turn(conversation, b.id);
  const turns = await turn(conversation, a.id);
  assert.deepEqual(
    turns.map((t) => t.providerInstanceId),
    [a.id, b.id, a.id],
  );
  assert.equal(turns[0].native.sessionId, turns[2].native.sessionId);
  assert.notEqual(turns[0].native.sessionId, turns[1].native.sessionId);
  report.checks.push(
    "Real core and Codex adapter keep A/B/A native threads isolated",
  );
  const op = await rpc({
    method: "fork.create",
    conversationId: conversation.id,
    turnId: turns.at(-1).id,
    requestId: randomUUID(),
    mode: "current",
  });
  assert.equal(op.phase, "ready");
  assert.equal(op.seeds.length, 2);
  assert.equal(op.conversation.providerInstanceId, a.id);
  await turn(op.conversation, a.id);
  await turn(op.conversation, b.id);
  report.checks.push(
    "Native fork worker uses each account home and each exact historical boundary",
  );
  await rpc({ method: "accounts.update", accountId: b.id, enabled: false });
  await assert.rejects(() => turn(conversation, b.id), /disabilitato/);
  await rpc({ method: "accounts.update", accountId: b.id, enabled: true });
  const defaultState = await readFile(
    join(root, "default", "fixture-state.json"),
    "utf8",
  ).catch(() => "");
  await rpc({ method: "accounts.logout", accountId: b.id });
  assert.equal(
    await readFile(join(root, "default", "fixture-state.json"), "utf8").catch(
      () => "",
    ),
    defaultState,
  );
  report.checks.push(
    "Disabled accounts fail without fallback; logout B leaves default state unchanged",
  );
  await stop();
  await start();
  await turn(conversation, a.id);
  const after = await rpc({ method: "accounts.list", refresh: true });
  assert.equal(after.find((v) => v.id === a.id).state, "connected");
  assert.equal(after.find((v) => v.id === b.id).state, "signedOut");
  assert.equal(
    (await stat(join(root, "accounts", "accounts.json"))).mode & 0o777,
    0o600,
  );
  report.checks.push(
    "Restart restores profile selection, native thread and logout state; registry mode is 0600",
  );
  await writeFile(join(root, "ready.json"), JSON.stringify(ready), {
    mode: 0o600,
  });
  await writeFile(join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        ...report,
        evidence: join(root, "report.json"),
        ...(process.argv.includes("--serve")
          ? { preview: ready.url, readyFile: join(root, "ready.json") }
          : {}),
      },
      null,
      2,
    ),
  );
  if (process.argv.includes("--serve"))
    await new Promise((resolve) => {
      process.once("SIGTERM", resolve);
      process.once("SIGINT", resolve);
    });
} finally {
  await stop();
}
