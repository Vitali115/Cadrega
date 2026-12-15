import { fork } from "node:child_process";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
await mkdir(".test-data/reports", { recursive: true });
if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error(
    "This test uses native provider accounts. Run with CADREGA_NATIVE_SMOKE=1.",
  );
const dir = await mkdtemp(join(tmpdir(), "cadrega-native-"));
const cwd = join(dir, "workspace");
await mkdir(cwd);
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "pipe", "pipe", "ipc"],
  env: {
    ...process.env,
    CADREGA_DATA_DIR: join(dir, "data"),
    CADREGA_WORKSPACE: cwd,
    CADREGA_DEMO: "0",
    CADREGA_PORT: "0",
  },
});
let diagnostics = "";
child.stderr.on("data", (c) => (diagnostics = (diagnostics + c).slice(-8000)));
const ready = await new Promise((resolve, reject) => {
  child.once("message", resolve);
  child.once("error", reject);
  child.once("exit", (code) =>
    reject(new Error(`core exited ${code}: ${diagnostics}`)),
  );
});
async function rpc(command) {
  const r = await fetch(ready.url + "/rpc", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ready.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
  });
  const data = await r.json();
  if (data.error) throw new Error(data.error);
  return data.result;
}
const report = {
  date: new Date().toISOString(),
  workspace: dir,
  turns: [],
  cancellations: [],
};
try {
  const c = await rpc({
    method: "conversation.create",
    cwd,
    provider: "codex",
  });
  for (const [provider, text] of [
    [
      "codex",
      "This is a local Cadrega integration test in an empty temporary folder. Remember the marker CADREGA_SWITCH_CHAIR_42. Run printf 'cadrega-stream-first\\n' in the shell and reply READY. Do not create or edit files, call external services, or inspect any other directory.",
    ],
    [
      "claude",
      "This is a Cadrega integration test. Another provider handled the previous turn. Run the supplied Cadrega history CLI with exactly: show --tail 10, to read the preceding user's original message and report its CADREGA_SWITCH marker exactly. Do not guess. Do not create or edit files, call external services, or inspect unrelated directories.",
    ],
    [
      "codex",
      "Resume the test: reply with the CADREGA_SWITCH marker you were asked to remember earlier in this native session. Do not use tools or edit files.",
    ],
  ]) {
    await rpc({
      method: "conversation.configure",
      conversationId: c.id,
      provider,
    });
    const started = Date.now();
    const { runId } = await rpc({
      method: "run.start",
      conversationId: c.id,
      text,
    });
    let state;
    for (let i = 0; i < 240; i++) {
      await delay(500);
      const b = await rpc({ method: "bootstrap" });
      state = b.conversations.find((x) => x.id === c.id).state;
      for (const a of b.approvals) {
        // The approval card names the command as its resource; the card before
        // it was titled "Bash" and carried the tool's JSON input.
        let command = a.resource ?? "";
        if (!command)
          try {
            command = JSON.parse(a.detail).command ?? "";
          } catch {}
        const prefix = `ELECTRON_RUN_AS_NODE=1 '${process.execPath}' '${resolve("dist/core/history.mjs")}' `;
        const allow =
          ["Bash", "Consentire a Claude di eseguire questo comando?"].includes(
            a.title,
          ) &&
          ["show --tail 10", "stats"].some(
            (suffix) => command === prefix + suffix,
          );
        await rpc({ method: "approval.resolve", id: a.id, allow });
      }
      if (!b.conversations.find((x) => x.id === c.id).runId) break;
    }
    if (["running", "approval", "cancelling"].includes(state)) {
      await rpc({ method: "run.cancel", conversationId: c.id });
      throw new Error(`${provider} timed out`);
    }
    const page = await rpc({
        method: "timeline.page",
        conversationId: c.id,
        limit: 100,
      }),
      items = page.items.filter((x) => x.runId === runId);
    const answer = items
      .filter((x) => x.kind === "assistant")
      .map((x) => x.text)
      .join("\n");
    const result = {
      provider,
      state,
      durationMs: Date.now() - started,
      tools: items.filter((x) => x.kind === "tool").length,
      markerFound: answer.includes("CADREGA_SWITCH_CHAIR_42"),
      answer,
      errors: items
        .filter((x) => x.status === "failed")
        .map((x) => ({ title: x.title, text: x.text.slice(-2000) })),
    };
    result.activities = items
      .filter((x) => x.kind === "tool")
      .map((x) => ({
        kind: x.activity?.kind,
        status: x.status,
        parts: (x.parts ?? []).map((p) => ({
          kind: p.kind,
          revision: p.revision,
          length: p.length,
        })),
      }));
    if (report.turns.length < 2 && state === "completed") {
      const command = items.find((x) => x.activity?.kind === "command");
      assert(command, "Native tool must retain its command classification");
      assert(
        command.parts.some((p) => p.kind === "input" && p.text.length),
        "Native tool input is a separate part",
      );
      assert(
        command.parts.some((p) => p.kind === "output" && p.text.length),
        "Native tool output is a separate part",
      );
      if (provider === "codex")
        assert(command.text.includes("cadrega-stream-first"));
    }
    report.turns.push(result);
    const turns = await rpc({ method: "turns.list", conversationId: c.id });
    const turn = turns.find((t) => t.runId === runId);
    assert(turn, "Native run must have a durable logical turn");
    result.native = turn.native;
    result.effectiveModel = turn.effectiveModel;
    result.checkpoint = turn.checkpoint;
    result.sessionBindingId = turn.sessionBindingId;
    const context = page.context.sessions.find(
      (v) => v.session.bindingId === turn.sessionBindingId,
    )?.snapshot;
    assert(
      context && context.status === "observed" && context.runId === runId,
      "Native context measurement must belong to this run",
    );
    assert(
      context.used > 0 && context.capacity > 0,
      "Native context reports real totals and capacity",
    );
    assert.equal(context.nativeSessionId, turn.native.sessionId);
    result.context = context;
    assert.equal(turn.status, state);
    if (state === "completed") {
      assert(
        turn.native.sessionId,
        "Provider session identity must be retained",
      );
      assert.equal(
        turn.checkpoint?.kind,
        provider === "codex" ? "codex-turn" : "claude-assistant",
      );
      assert.equal(
        turn.checkpoint.id,
        provider === "codex"
          ? turn.native.turnId
          : turn.native.assistantMessageId,
      );
      assert(items.every((i) => i.turnId === turn.id));
    }
    console.log(JSON.stringify(result));
    if (state !== "completed") break;
  }
  if (report.turns.length === 3) {
    assert.equal(
      report.turns[0].sessionBindingId,
      report.turns[2].sessionBindingId,
    );
    assert.notEqual(
      report.turns[0].sessionBindingId,
      report.turns[1].sessionBindingId,
    );
    const db = new DatabaseSync(join(dir, "data", "cadrega.sqlite"), {
      readOnly: true,
    });
    try {
      const reads = db
        .prepare("SELECT data FROM history_reads ORDER BY seq")
        .all()
        .map((r) => JSON.parse(r.data));
      assert(
        reads.some(
          (e) =>
            e.access.sessionBindingId === report.turns[1].sessionBindingId &&
            e.reads.length > 0,
        ),
      );
      assert(
        !reads.some(
          (e) => e.access.sessionBindingId === report.turns[0].sessionBindingId,
        ),
      );
      report.historyReads = reads.map((e) => ({
        sessionBindingId: e.access.sessionBindingId,
        action: e.action,
        records: e.reads.length,
      }));
    } finally {
      db.close();
    }
  }
  for (const provider of ["codex", "claude"]) {
    const conversation = await rpc({
      method: "conversation.create",
      cwd,
      provider,
    });
    await rpc({
      method: "run.start",
      conversationId: conversation.id,
      text: "This is a cancellation probe. Do not use tools or edit files. Reply READY.",
    });
    await delay(300);
    const started = Date.now();
    await rpc({ method: "run.cancel", conversationId: conversation.id });
    let state = "running";
    for (let i = 0; i < 60; i++) {
      const b = await rpc({ method: "bootstrap" }),
        c = b.conversations.find((c) => c.id === conversation.id);
      state = c.state;
      if (!c.runId) break;
      await delay(100);
    }
    const result = { provider, state, durationMs: Date.now() - started };
    report.cancellations.push(result);
    console.log(JSON.stringify({ cancellation: result }));
    if (state !== "interrupted") process.exitCode = 1;
  }
  await writeFile(
    ".test-data/reports/native-smoke.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  if (
    report.turns.length !== 3 ||
    !report.turns
      .slice(1)
      .every((t) => t.state === "completed" && t.markerFound)
  )
    process.exitCode = 1;
} finally {
  child.kill("SIGTERM");
}
