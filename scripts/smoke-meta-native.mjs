import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
await mkdir(".test-data/reports", { recursive: true });
if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error(
    "Uses the local Meta Code account. Set CADREGA_NATIVE_SMOKE=1.",
  );
const dir = await mkdtemp(join(tmpdir(), "cadrega-meta-smoke-"));
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "ignore", "pipe", "ipc"],
  env: {
    ...process.env,
    CADREGA_DATA_DIR: dir,
    CADREGA_BOTS_DIR: join(dir, "bots"),
    CADREGA_WORKSPACE: dir,
    CADREGA_PORT: "0",
    CADREGA_DEMO: "1",
  },
});
let diagnostic = "";
child.stderr.on("data", (c) => (diagnostic = (diagnostic + c).slice(-8000)));
const ready = await new Promise((yes, no) => {
  child.once("message", yes);
  child.once("error", no);
  child.once("exit", (code) =>
    no(new Error(`Core exited ${code}: ${diagnostic}`)),
  );
});
async function rpc(command) {
  const response = await fetch(`${ready.url}/rpc`, {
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
async function page(c) {
  return rpc({ method: "timeline.page", conversationId: c.id, limit: 100 });
}
async function wait(c, runId, { question = false, cancelled = false } = {}) {
  let answered = false;
  for (let i = 0; i < 1200; i++) {
    const state = await rpc({ method: "bootstrap" });
    for (const a of state.approvals ?? [])
      if (a.conversationId === c.id) {
        if (!a.questions?.length)
          throw new Error(`Unexpected approval: ${a.title}`);
        answered = true;
        await rpc({
          method: "approval.resolve",
          id: a.id,
          allow: true,
          answers: Object.fromEntries(a.questions.map((q) => [q.id, "Blue"])),
        });
      }
    const current = state.conversations.find((x) => x.id === c.id);
    if (!current.runId) {
      const result = await page(c);
      await writeFile(
        join(dir, `${c.id}.json`),
        JSON.stringify(result, null, 2),
      );
      assert.equal(
        current.state,
        cancelled ? "interrupted" : "completed",
        JSON.stringify(result.items.filter((i) => i.runId === runId)),
      );
      if (question) assert(answered, "Native question did not arrive");
      return result;
    }
    await delay(150);
  }
  await rpc({ method: "run.cancel", conversationId: c.id });
  throw new Error(`Meta Code smoke timeout: ${dir}`);
}
async function run(c, text, options) {
  const { runId } = await rpc({
    method: "run.start",
    conversationId: c.id,
    text,
  });
  const result = await wait(c, runId, options);
  console.log(
    JSON.stringify({
      check: text.slice(0, 80),
      items: result.items.length,
      directory: dir,
    }),
  );
  return result;
}
const selection = {
  provider: "meta",
  model: process.env.CADREGA_META_MODEL ?? "",
  effort: "minimal",
};
const report = { date: new Date().toISOString(), checks: [], success: false };
try {
  const catalog = await rpc({ method: "models.list" });
  assert(
    catalog.models.some(
      (m) => m.provider === "meta" && m.efforts.includes("minimal"),
    ),
  );
  report.checks.push("native model catalog and reasoning variants");
  const c = await rpc({
    method: "bot.create",
    selection,
    profile: {
      name: "Meta integration",
      description:
        "For this integration test, end every final answer with PROFILE_META.",
    },
  });
  if (process.argv.includes("--agents-only")) {
    await run(
      c,
      "Integration test: spawn exactly one background subagent. Tell it to run sleep 6, then use cadrega_canvas canvas_list, then reply CHILD_META_FINISHED. Immediately reply PARENT_META_STARTED after spawning; do not wait or poll the child. No project edits.",
    );
    let found = false;
    for (let i = 0; i < 800; i++) {
      const result = await page(c);
      const executions = await rpc({
        method: "executions.list",
        conversationId: c.id,
      });
      const current = (await rpc({ method: "bootstrap" })).conversations.find(
        (x) => x.id === c.id,
      );
      await writeFile(
        join(dir, "agents.json"),
        JSON.stringify({ result, executions, current }, null, 2),
      );
      if (
        result.items.some(
          (x) =>
            x.agent &&
            x.kind === "assistant" &&
            x.text.includes("CHILD_META_FINISHED"),
        ) &&
        result.items.some(
          (x) =>
            x.agent &&
            x.title.includes("canvas_list") &&
            x.status === "completed",
        ) &&
        !current.runId
      ) {
        found = true;
        break;
      }
      if (current.state === "failed") throw new Error(JSON.stringify(result));
      await delay(150);
    }
    assert(found, `Child timeline or MCP access missing: ${dir}`);
    report.checks.push(
      "ordered child timeline",
      "child MCP after parent completion",
      "parent wake within the same Cadrega turn",
    );
    const { runId: stopRun } = await rpc({
      method: "run.start",
      conversationId: c.id,
      text: "Spawn one NEW background subagent with objective: use bash to sleep 60, then reply STOP_FIXTURE. Immediately reply STARTED without waiting or polling. Do not reuse the previous child.",
    });
    let target;
    for (let i = 0; i < 400; i++) {
      const executions = await rpc({
        method: "executions.list",
        conversationId: c.id,
      });
      target = executions.find((x) => x.status === "running");
      if (target) break;
      await delay(150);
    }
    assert(target, "Stoppable child did not appear");
    await rpc({
      method: "execution.stop",
      conversationId: c.id,
      executionId: target.id,
    });
    await wait(c, stopRun);
    const stopped = (
      await rpc({ method: "executions.list", conversationId: c.id })
    ).find((x) => x.id === target.id);
    assert.equal(stopped?.status, "stopped", JSON.stringify(stopped));
    report.checks.push("native subagent Stop control");
  } else if (process.argv.includes("--controls-only")) {
    const chat = await rpc({
      method: "conversation.create",
      cwd: dir,
      provider: "meta",
      permissions: { meta: "fullAccess" },
    });
    await rpc({
      method: "conversation.configure",
      conversationId: chat.id,
      ...selection,
    });
    async function sleeping(seconds) {
      const { runId } = await rpc({
        method: "run.start",
        conversationId: chat.id,
        text: `Use bash to run sleep ${seconds} with yield_time_ms 10000. Wait for it, then reply AWAKE.`,
      });
      for (let i = 0; i < 400; i++) {
        const p = await page(chat);
        if (
          p.items.some(
            (x) =>
              x.runId === runId &&
              x.kind === "tool" &&
              x.status === "running" &&
              JSON.stringify(x).includes("sleep"),
          )
        )
          return runId;
        await delay(150);
      }
      throw new Error("Native sleep tool did not start");
    }
    const steerRun = await sleeping(8);
    const queued = await rpc({
      method: "queue.add",
      id: randomUUID(),
      conversationId: chat.id,
      text: "After sleep, reply STEER_META_OK instead of AWAKE.",
      selection,
    });
    await rpc({
      method: "queue.send",
      id: queued.id,
      revision: queued.revision,
      mode: "steer",
    });
    let result = await wait(chat, steerRun);
    assert(
      result.items.some(
        (x) => x.kind === "assistant" && x.text.includes("STEER_META_OK"),
      ),
    );
    report.checks.push("native live steer acknowledged and consumed");
    const cancelRun = await sleeping(20);
    await rpc({ method: "run.cancel", conversationId: chat.id });
    await wait(chat, cancelRun, { cancelled: true });
    report.checks.push("native cancellation");
    result = await run(
      chat,
      "Remember marker META_FORK_EARLY. Reply READY without tools.",
    );
    const cut = result.turns.at(-1);
    const forked = await rpc({
      method: "fork.create",
      conversationId: chat.id,
      turnId: cut.id,
      requestId: randomUUID(),
      mode: "current",
    });
    assert.equal(forked.phase, "ready", JSON.stringify(forked));
    await run(
      chat,
      "Remember marker META_FORK_LATE. Reply READY without tools.",
    );
    result = await run(
      forked.conversation,
      "Without tools, list every META_FORK marker you remember. Do not invent markers.",
    );
    const answer = result.items
      .filter(
        (x) => x.runId === result.turns.at(-1).runId && x.kind === "assistant",
      )
      .map((x) => x.text)
      .join("\n");
    assert(answer.includes("META_FORK_EARLY"));
    assert(!answer.includes("META_FORK_LATE"));
    report.checks.push(
      "native fork at the current head, independent from subsequent source turns",
    );
  } else if (process.argv.includes("--bots-only")) {
    await rpc({
      method: "bots.settings.save",
      settings: { chatMessages: true },
    });
    await rpc({
      method: "bot.update",
      conversationId: c.id,
      patch: {
        description:
          "Integration fixture. When a chat asks for META_BOT_PING, reply exactly META_BOT_PONG using bots_send to the sender, then finish. Never respond to acknowledgements.",
      },
    });
    const chat = await rpc({
      method: "conversation.create",
      cwd: dir,
      ...selection,
      permissions: { meta: "fullAccess" },
    });
    await run(
      chat,
      `Use cadrega_bots to send exactly META_BOT_PING to the bot named Meta integration (${c.id}). Send it once, then end the turn. When its reply arrives, just repeat its contents to me without sending anything else.`,
    );
    let found = false;
    for (let i = 0; i < 900; i++) {
      const result = await page(chat);
      const bot = await page(c);
      const state = await rpc({ method: "bootstrap" });
      const busy = state.conversations.some(
        (x) => [c.id, chat.id].includes(x.id) && x.runId,
      );
      if (
        result.items.some(
          (i) => i.botMessage && i.text.includes("META_BOT_PONG"),
        ) &&
        bot.items.some(
          (i) => i.botMessage && i.text.includes("META_BOT_PING"),
        ) &&
        !busy
      ) {
        found = true;
        break;
      }
      await delay(150);
    }
    assert(found, `Chat/Bot round trip missing: ${dir}`);
    report.checks.push(
      "normal Meta chat sends a bot message",
      "Meta bot receives and replies",
      "reply starts a continuation in the original chat",
    );
  } else {
    let result = await run(
      c,
      "Write exactly META_FILE_OK to relative file proof.txt using a native file tool, then read it back. Also use the Cadrega history CLI from your instructions to run stats. Reply with the file contents and the number of history records.",
    );
    assert.equal(
      (await readFile(join(c.cwd, "proof.txt"), "utf8")).trim(),
      "META_FILE_OK",
    );
    assert(
      result.items.some(
        (i) => i.kind === "assistant" && i.text.includes("PROFILE_META"),
      ),
    );
    assert(
      result.items.some(
        (i) =>
          i.kind === "tool" &&
          (i.text.includes('"records"') || i.text.includes('"items"')),
      ),
    );
    report.checks.push(
      "bot profile",
      "isolated bot cwd and native file tools",
      "scoped history CLI",
    );
    result = await run(
      c,
      "Read proof.txt again and tell me the contents. Use cadrega_canvas canvas_list, then create a canvas titled META_CANVAS_TEST, add a sticky note containing META_NOTE with canvas_apply, and read it back with canvas_read. Do not edit project files.",
    );
    assert(
      result.items.some(
        (i) => i.title.includes("canvas_list") && i.status === "completed",
      ),
    );
    for (const name of ["canvas_create", "canvas_apply", "canvas_read"])
      assert(
        result.items.some(
          (i) => i.title.includes(name) && i.status === "completed",
        ),
        `Missing ${name}`,
      );
    report.checks.push(
      "native resume",
      "Canvas MCP discovery, creation, editing and readback",
    );
    await run(
      c,
      "Use request_user_input to ask: Which color? Offer exactly Blue and Red. Wait for my choice and then repeat it.",
      { question: true },
    );
    report.checks.push("native questionnaire");
  }
  report.success = true;
} finally {
  await writeFile(
    `.test-data/reports/meta-${process.argv.includes("--agents-only") ? "agents" : process.argv.includes("--bots-only") ? "bots" : process.argv.includes("--controls-only") ? "controls" : "native"}.json`,
    JSON.stringify(report, null, 2) + "\n",
  );
  child.kill("SIGTERM");
  await Promise.race([new Promise((r) => child.once("exit", r)), delay(5000)]);
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
}
