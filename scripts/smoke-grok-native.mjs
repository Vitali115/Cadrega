import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
await mkdir(".test-data/reports", { recursive: true });

if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error("Uses the native Grok account. Set CADREGA_NATIVE_SMOKE=1.");
const dir = await mkdtemp(join(tmpdir(), "cadrega-grok-smoke-"));
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "ignore", "pipe", "ipc"],
  env: {
    ...process.env,
    CADREGA_DATA_DIR: dir,
    CADREGA_BOTS_DIR: join(dir, "bots"),
    CADREGA_WORKSPACE: dir,
    CADREGA_PORT: "0",
    CADREGA_DEMO: "0",
  },
});
let diagnostic = "";
child.stderr.on("data", (c) => {
  diagnostic = (diagnostic + c).slice(-8000);
});
const ready = await new Promise((res, rej) => {
  child.once("message", res);
  child.once("error", rej);
  child.once("exit", (code) =>
    rej(new Error(`Core exited ${code}: ${diagnostic}`)),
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
async function run(c, text, { question = false } = {}) {
  const { runId } = await rpc({
    method: "run.start",
    conversationId: c.id,
    text,
  });
  let answered = false;
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    const state = await rpc({ method: "bootstrap" });
    const current = state.conversations.find((x) => x.id === c.id);
    for (const a of state.approvals ?? [])
      if (a.conversationId === c.id) {
        if (!a.questions?.length)
          throw new Error(`Unexpected permission: ${a.title}`);
        answered = true;
        await rpc({
          method: "approval.resolve",
          id: a.id,
          allow: true,
          answers: Object.fromEntries(a.questions.map((q) => [q.id, "Blue"])),
        });
      }
    if (!current.runId) {
      const page = await rpc({
        method: "timeline.page",
        conversationId: c.id,
        limit: 100,
      });
      assert.equal(
        current.state,
        "completed",
        JSON.stringify(page.items.filter((i) => i.runId === runId)),
      );
      if (question)
        assert.equal(answered, true, "Native question did not arrive");
      console.log(
        JSON.stringify({
          check: text.slice(0, 80),
          runId,
          state: current.state,
          items: page.items.filter((i) => i.runId === runId).length,
        }),
      );
      return { page, runId };
    }
    await delay(150);
  }
  await rpc({ method: "run.cancel", conversationId: c.id });
  throw new Error("Grok smoke timed out");
}
const report = {
  date: new Date().toISOString(),
  directory: dir,
  checks: [],
  success: false,
};
try {
  if (process.argv.includes("--controls-only")) {
    const c = await rpc({
      method: "bot.create",
      selection: { provider: "grok" },
      profile: { name: "Controls test" },
    });
    async function waitTool(runId) {
      for (let i = 0; i < 400; i++) {
        const page = await rpc({
          method: "timeline.page",
          conversationId: c.id,
          limit: 100,
        });
        if (
          page.items.some(
            (x) =>
              x.runId === runId &&
              x.activity?.kind === "command" &&
              x.status === "running",
          )
        )
          return;
        await delay(100);
      }
      throw new Error("No native command entered the running state");
    }
    const first = await rpc({
      method: "run.start",
      conversationId: c.id,
      text: "Run sleep 10 as a foreground command, without backgrounding it. After it ends reply OLD_ANSWER. Do not use any other tool.",
    });
    await waitTool(first.runId);
    const q = await rpc({
      method: "queue.add",
      id: randomUUID(),
      conversationId: c.id,
      text: "Update: your final answer must be exactly STEER_RECEIVED. Use no further tools.",
      selection: {
        provider: "grok",
        model: c.model,
        effort: c.effort ?? "",
        fast: false,
      },
    });
    await rpc({
      method: "queue.send",
      id: q.id,
      revision: q.revision,
      mode: "steer",
    });
    let settled = false;
    for (let i = 0; i < 900; i++) {
      const boot = await rpc({ method: "bootstrap" });
      if (!boot.conversations.find((x) => x.id === c.id).runId) {
        settled = true;
        break;
      }
      await delay(100);
    }
    assert(settled, "Steered turn never settled");
    const page = await rpc({
      method: "timeline.page",
      conversationId: c.id,
      limit: 100,
    });
    assert(
      page.items.some(
        (x) =>
          x.runId === first.runId &&
          x.kind === "assistant" &&
          x.text.includes("STEER_RECEIVED"),
      ),
      "Native steering was not delivered in the active turn",
    );
    report.checks.push("native steering in the active turn");
    const cancelled = await rpc({
      method: "run.start",
      conversationId: c.id,
      text: "Run sleep 30 in the foreground. After it finishes, reply FINISHED. Do not do anything else.",
    });
    await waitTool(cancelled.runId);
    await rpc({ method: "run.cancel", conversationId: c.id });
    settled = false;
    for (let i = 0; i < 150; i++) {
      const boot = await rpc({ method: "bootstrap" });
      const current = boot.conversations.find((x) => x.id === c.id);
      if (!current.runId) {
        assert.equal(current.state, "interrupted");
        settled = true;
        break;
      }
      await delay(100);
    }
    assert(settled, "Cancelled turn/process was not reaped");
    report.checks.push("native cancellation and bounded process cleanup");
  } else if (process.argv.includes("--commands-only")) {
    const c = await rpc({
      method: "bot.create",
      selection: { provider: "grok" },
      profile: { name: "Command test" },
    });
    await run(
      c,
      "Local provider integration test: use your native run_terminal_command tool to start sleep 5 && echo COMMAND_FINISHED as a background command. Immediately reply COMMAND_STARTED. Do not poll, wait, read or change files.",
    );
    let passed = false;
    for (let i = 0; i < 600; i++) {
      const page = await rpc({
        method: "timeline.page",
        conversationId: c.id,
        limit: 100,
      });
      const boot = await rpc({ method: "bootstrap" });
      const current = boot.conversations.find((x) => x.id === c.id);
      if (
        page.items.some(
          (x) =>
            x.activity?.kind === "command" &&
            x.activity?.background &&
            x.activity?.agentStatus === "completed" &&
            x.text.includes("COMMAND_FINISHED"),
        ) &&
        !current.runId
      ) {
        passed = true;
        break;
      }
      await delay(150);
    }
    assert(
      passed,
      "Background command output/completion was lost or continuation never settled",
    );
    report.checks.push(
      "background command output and native completion",
      "automatic command continuation settles",
    );
  } else if (process.argv.includes("--agents-only")) {
    const c = await rpc({
      method: "bot.create",
      selection: { provider: "grok" },
      profile: { name: "Agent test" },
    });
    await run(
      c,
      "Local provider integration test: spawn exactly one background subagent. Tell it to run sleep 5, then call the cadrega_canvas MCP canvas_list tool, then reply CHILD_FINISHED. Pass that instruction to the child explicitly. Do not read or change project files. You must immediately reply PARENT_STARTED after spawning it; do not poll or wait for the child. This tests background lifetime.",
    );
    let passed = false;
    for (let i = 0; i < 600; i++) {
      const page = await rpc({
        method: "timeline.page",
        conversationId: c.id,
        limit: 100,
      });
      const executions = await rpc({
        method: "executions.list",
        conversationId: c.id,
      });
      const boot = await rpc({ method: "bootstrap" });
      const current = boot.conversations.find((x) => x.id === c.id);
      if (
        page.items.some(
          (x) =>
            x.agent &&
            x.kind === "tool" &&
            x.title === "cadrega_canvas__canvas_list" &&
            x.status === "completed",
        ) &&
        page.items.some(
          (x) =>
            x.agent &&
            x.kind === "assistant" &&
            x.text.includes("CHILD_FINISHED"),
        ) &&
        !current.runId &&
        JSON.stringify(executions).includes('"completed"')
      ) {
        passed = true;
        break;
      }
      await delay(150);
    }
    assert(
      passed,
      "Background child output/completion was lost or continuation never settled",
    );
    report.checks.push(
      "background child survives parent result",
      "child lane and completion",
      "child Canvas MCP after parent result",
      "automatic continuation settles",
    );
  } else {
    const c = await rpc({
      method: "bot.create",
      selection: { provider: "grok" },
      profile: {
        name: "Grok test",
        description:
          "Your current profile requires the final reply to be exactly PROFILE_GROK_OK.",
      },
    });
    const first = await run(
      c,
      "Write GROK_NATIVE_OK to ./probe.txt in your Bot directory, then follow the current Bot profile in the runtime instructions for the final answer. Do not search for profile files or read parent directories. Do nothing else.",
    );
    assert.equal(
      (await readFile(join(c.cwd, "probe.txt"), "utf8")).trim(),
      "GROK_NATIVE_OK",
    );
    assert(
      first.page.items.some(
        (i) =>
          i.runId === first.runId &&
          i.kind === "assistant" &&
          i.text?.includes("PROFILE_GROK_OK"),
      ),
    );
    assert(
      !first.page.items.some(
        (i) => i.runId === first.runId && i.title?.includes("sqlite"),
      ),
      "The Bot profile must arrive through runtime instructions",
    );
    await rpc({
      method: "bot.update",
      conversationId: c.id,
      patch: { name: "", description: "", label: "" },
      selection: { provider: "grok" },
    });
    const resumed = await run(
      c,
      "What exact text did you write in probe.txt in the preceding turn? Reply with only that text; do not use tools. Ignore the previous Bot profile because it has been cleared.",
    );
    assert(
      resumed.page.items.some(
        (i) =>
          i.runId === resumed.runId &&
          i.kind === "assistant" &&
          i.text?.includes("GROK_NATIVE_OK"),
      ),
    );
    await run(
      c,
      "Use your native ask_user_question tool to ask 'Color?' with options Blue and Red. Wait for the answer. Then reply with the selected color. This test requires the interactive tool.",
      { question: true },
    );
    await run(
      c,
      "Using only the cadrega_canvas MCP tools, create a canvas named GROK_CANVAS_SMOKE, add a small HTML board named smoke.html with <h1>Grok Canvas OK</h1>, and open it. Do not create project files. Reply CANVAS_DONE.",
    );
    const canvases = await rpc({ method: "canvas.list" });
    assert(JSON.stringify(canvases).includes("GROK_CANVAS_SMOKE"));
    report.checks.push(
      "Bot workspace",
      "native Bot profile",
      "resume and cleared profile",
      "interactive question",
      "Canvas MCP",
    );
  }
  report.success = true;
  console.log(JSON.stringify(report));
} catch (error) {
  report.error = String(error);
  throw error;
} finally {
  const variant = process.argv.includes("--controls-only")
    ? "controls"
    : process.argv.includes("--agents-only")
      ? "agents"
      : process.argv.includes("--commands-only")
        ? "commands"
        : "bot-canvas";
  await writeFile(
    `.test-data/reports/grok-${variant}.json`,
    JSON.stringify(report, null, 2) + "\n",
  );
  child.kill("SIGTERM");
  await new Promise((res) => {
    if (child.exitCode !== null) return res();
    const t = setTimeout(() => child.kill("SIGKILL"), 2500);
    child.once("exit", () => {
      clearTimeout(t);
      res();
    });
  });
}
