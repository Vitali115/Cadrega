import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
await mkdir(".test-data/reports", { recursive: true });
const dir = await mkdtemp(join(tmpdir(), "cadrega-runtime-"));
let child, ready;
async function start() {
  child = fork(resolve("dist/core/core.mjs"), [], {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env: {
      ...process.env,
      CADREGA_DATA_DIR: dir,
      CADREGA_WORKSPACE: dir,
      CADREGA_DEMO: "1",
      CADREGA_PORT: "0",
      // The runtime smoke must not read the machine's real accounts and transcripts.
      CADREGA_USAGE: "0",
      CADREGA_PULL_REQUESTS: "0",
      // A shell launched inside Cadrega inherits the desktop-host flag. This
      // headless parent only receives readiness; it cannot answer browser IPC.
      CADREGA_DESKTOP_BROWSER: "0",
    },
  });
  let diagnostic = "";
  child.stderr.on("data", (c) => (diagnostic += c));
  ready = await new Promise((resolve, reject) => {
    child.once("message", resolve);
    child.once("error", reject);
    child.once("exit", (code) =>
      reject(new Error(`Core stopped ${code}: ${diagnostic}`)),
    );
  });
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
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data.result;
}
async function stop(signal = "SIGTERM") {
  if (!child || child.exitCode !== null) return;
  const stopped = new Promise((r) => child.once("exit", r));
  child.kill(signal);
  await stopped;
}
const report = { date: new Date().toISOString(), checks: [] };
try {
  await start();
  assert.equal(
    (
      await fetch(ready.url + "/rpc", {
        method: "POST",
        body: '{"method":"bootstrap"}',
      })
    ).status,
    401,
  );
  assert.equal(
    (
      await fetch(ready.url + "/rpc", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ready.token}`,
          Origin: "https://untrusted.example",
        },
        body: '{"method":"bootstrap"}',
      })
    ).status,
    403,
  );
  report.checks.push(
    "Loopback RPC requires credentials and rejects foreign origins",
  );
  const conversations = await Promise.all(
    Array.from({ length: 7 }, () =>
      rpc({ method: "conversation.create", cwd: dir, provider: "demo" }),
    ),
  );
  const streamAbort = new AbortController();
  const response = await fetch(
    `${ready.url}/events?token=${ready.token}&conversationId=${conversations[0].id}`,
    { signal: streamAbort.signal },
  );
  const events = [];
  let buffer = "";
  const reading = (async () => {
    for await (const chunk of response.body) {
      buffer += Buffer.from(chunk).toString();
      let index;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (line.startsWith("data: ")) {
          const data = JSON.parse(line.slice(6));
          if (data.type === "events") events.push(...data.events);
        }
      }
    }
  })().catch(() => {});
  // No cap on simultaneous turns, all in the same folder (T3 Code, Synara).
  await Promise.all(
    conversations.map((c) =>
      rpc({ method: "run.start", conversationId: c.id, text: "stream" }),
    ),
  );
  assert.equal(
    (await rpc({ method: "bootstrap" })).conversations.filter((c) => c.runId)
      .length,
    7,
  );
  const deadline = Date.now() + 5000;
  while (!events.some((e) => e.type === "item.part" && e.text.includes("[01/80]"))) {
    assert(Date.now() < deadline, "No subscribed tool delta within 5 seconds");
    await delay(20);
  }
  assert(
    events
      .filter((e) => e.type === "item.start" || e.type === "item.part")
      .every(
        (e) =>
          (e.item?.conversationId ?? e.conversationId) === conversations[0].id,
      ),
  );
  report.checks.push(
    "Seven concurrent real core runs in one folder, no cap; subscribed tool deltas arrive while running; inactive transcript payloads are filtered",
  );
  // A Stop names the run it stops (`stopTargetSchema`), never the chat as a whole.
  const running = await rpc({ method: "bootstrap" });
  const runId = running.conversations.find((c) => c.id === conversations[0].id).runId;
  await rpc({ method: "run.cancel", conversationId: conversations[0].id, target: { kind: "run", runId } });
  await delay(120);
  const status = await rpc({ method: "bootstrap" });
  assert.equal(
    status.conversations.find((c) => c.id === conversations[0].id).state,
    "interrupted",
  );
  assert.equal(status.conversations.filter((c) => c.runId).length, 6);
  report.checks.push(
    "Cancelling one conversation leaves the other six running",
  );
  streamAbort.abort();
  await reading;
  await stop("SIGKILL");
  await start();
  const recovered = await rpc({ method: "bootstrap" });
  assert.equal(recovered.conversations.filter((c) => c.runId).length, 0);
  assert.equal(
    recovered.conversations.filter((c) => c.state === "interrupted").length,
    7,
  );
  const page = await rpc({
    method: "timeline.page",
    conversationId: conversations[1].id,
  });
  assert(
    page.items.some(
      (i) =>
        i.kind === "tool" &&
        i.status === "interrupted" &&
        i.text.includes("streaming output"),
    ),
  );
  report.checks.push(
    "Hard core restart recovers committed tool output and interrupts unfinished runs",
  );
  const turns = await rpc({
    method: "turns.list",
    conversationId: conversations[1].id,
  });
  assert.equal(turns.length, 1);
  assert.equal(turns[0].status, "interrupted");
  assert.equal(turns[0].checkpoint, null);
  assert(page.items.every((i) => i.turnId === turns[0].id));
  assert(
    events.every(
      (e) =>
        e.schemaVersion === 2 && e.eventId && Number.isInteger(e.occurredAt),
    ),
  );
  assert.equal(new Set(events.map((e) => e.eventId)).size, events.length);
  report.checks.push(
    "Versioned event identities and durable turn links survive a hard restart; unfinished native checkpoints remain unavailable",
  );
  const stats = await rpc({
    method: "history",
    conversationId: conversations[0].id,
    action: "stats",
  });
  assert(stats.items >= 3);
  report.checks.push("Paged history remains readable after recovery");
  await writeFile(
    ".test-data/reports/runtime-smoke.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await stop();
}
