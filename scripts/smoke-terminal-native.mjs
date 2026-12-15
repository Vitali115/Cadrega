import { fork } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error(
    "Uses a native provider account. Set CADREGA_NATIVE_SMOKE=1.",
  );
await mkdir(".test-data", { recursive: true });
const root = await mkdtemp(resolve(".test-data/terminal-native-"));
const core = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "ignore", "pipe", "ipc"],
  env: {
    ...process.env,
    CADREGA_DATA_DIR: join(root, "data"),
    CADREGA_WORKSPACE: root,
    CADREGA_PORT: "0",
  },
});
let diagnostics = "";
core.stderr.on(
  "data",
  (chunk) => (diagnostics = (diagnostics + chunk).slice(-5000)),
);
try {
  const ready = await new Promise((resolve, reject) => {
    core.once("message", resolve);
    core.once("exit", (code) =>
      reject(new Error(`Core ${code}: ${diagnostics}`)),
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
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    return data.result;
  };
  const results = [];
  for (const provider of (
    process.env.CADREGA_TERMINAL_PROVIDERS ?? "codex"
  ).split(",")) {
    const c = await rpc({
      method: "conversation.create",
      provider,
      cwd: root,
      title: `Terminal native · ${provider}`,
      permissions: { [provider]: "fullAccess" },
    });
    await rpc({
      method: "run.start",
      conversationId: c.id,
      text: "This is an isolated Cadrega terminal integration test. Use the managed environment CLI from your instructions to start exactly `python3 -m http.server 0 --bind 127.0.0.1` with title `Native smoke server`. Use the CLI read command once to see the startup output. Then end your turn reporting the terminal ID. Leave this server running. Do not edit files, access other directories, open the browser, or contact external services.",
    });
    let done = false;
    for (let i = 0; i < 150; i++) {
      const bootstrap = await rpc({ method: "bootstrap" });
      // This test authorizes only the requested local server launch/read.
      if (bootstrap.approvals.length)
        throw new Error(
          "Native test unexpectedly requires approval; inspect the isolated test chat.",
        );
      const current = bootstrap.conversations.find(
        (value) => value.id === c.id,
      );
      if (!current.runId) {
        done = true;
        break;
      }
      await delay(1000);
    }
    assert(done, `${provider}: turn timed out`);
    let server;
    for (let i = 0; i < 10; i++) {
      server = (
        await rpc({ method: "environment.list", conversationId: c.id })
      ).resources.find((r) => r.kind === "server" && r.source === "agent");
      if (server) break;
      await delay(500);
    }
    assert(
      server,
      `${provider}: no managed agent server survived turn completion`,
    );
    const url = `http://127.0.0.1:${server.ports[0]}`;
    assert.equal((await fetch(url)).status, 200);
    const log = await rpc({
      method: "terminal.read",
      conversationId: c.id,
      id: server.terminalId,
    });
    assert(log.data.includes("Serving HTTP"));
    await rpc({
      method: "environment.stop",
      conversationId: c.id,
      id: server.id,
    });
    await assert.rejects(fetch(url));
    results.push({
      provider,
      checks: [
        "agent invokes scoped CLI",
        "server survives completed native turn",
        "agent source and port detected",
        "logs readable",
        "stop releases port",
      ],
    });
  }
  const report = { date: new Date().toISOString(), results };
  await writeFile(join(root, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ root, ...report }, null, 2));
} finally {
  if (core.exitCode === null) {
    const ended = new Promise((resolve) => core.once("exit", resolve));
    core.kill("SIGTERM");
    await ended;
  }
}
