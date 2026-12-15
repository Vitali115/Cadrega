import { fork } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error(
    "Uses native Claude/Codex accounts. Set CADREGA_NATIVE_SMOKE=1.",
  );
const dir = await mkdtemp(join(tmpdir(), "cadrega-bots-native-"));
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "ignore", "pipe", "ipc"],
  env: {
    ...process.env,
    CADREGA_DATA_DIR: dir,
    CADREGA_BOTS_DIR: join(dir, "bots"),
    CADREGA_WORKSPACE: dir,
    CADREGA_DEMO: "0",
    CADREGA_PORT: "0",
  },
});
let diagnostic = "";
child.stderr.on("data", (chunk) => {
  diagnostic = (diagnostic + chunk).slice(-8000);
});
const ready = await new Promise((resolve, reject) => {
  child.once("message", resolve);
  child.once("error", reject);
  child.once("exit", (code) =>
    reject(new Error(`Core stopped ${code}: ${diagnostic}`)),
  );
});
async function rpc(command) {
  const r = await fetch(`${ready.url}/rpc`, {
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
const report = { date: new Date().toISOString(), directory: dir, checks: [] };
try {
  const c = await rpc({
    method: "bot.create",
    profile: {
      name: "Bot di prova",
      label: "Test locale",
      description:
        "For the current test your final answer must be exactly CADREGA_BOT_BLUE.",
      color: "bleu",
      shape: "hexagone",
    },
    selection: { provider: "codex" },
  });
  const other = await rpc({
    method: "bot.create",
    profile: { name: "Altro Bot", color: "rose", shape: "nuage" },
    selection: { provider: "claude" },
  });
  assert.notEqual(c.cwd, other.cwd);
  assert.equal(c.cwd, join(dir, "bots", c.id));
  for (const [provider, marker, file] of process.argv.includes(
    "--questions-only",
  )
    ? []
    : [
        ["codex", "CADREGA_BOT_BLUE", "codex-probe.txt"],
        ["claude", "CADREGA_BOT_GREEN", "claude-probe.txt"],
        ["codex", "EMPTY_PROFILE_CODEX_OK", null],
        ["claude", "EMPTY_PROFILE_CLAUDE_OK", null],
      ]) {
    await rpc({
      method: "bot.update",
      conversationId: c.id,
      selection: { provider },
      patch: file
        ? {
            description: `For the current test your final answer must be exactly ${marker}.`,
          }
        : { name: "", label: "", description: "" },
    });
    const { runId } = await rpc({
      method: "run.start",
      conversationId: c.id,
      text: file
        ? `This is a local integration test in an empty temporary working directory. Write the text BOT_WORKSPACE_OK into ./${file}, then follow your current Bot profile for the final reply. Do not read unrelated files, make network requests or modify anything else.`
        : `Reply exactly ${marker}. Do not use tools.`,
    });
    const start = Date.now();
    let conversation;
    while (Date.now() - start < 180_000) {
      conversation = (await rpc({ method: "bootstrap" })).conversations.find(
        (x) => x.id === c.id,
      );
      if (!conversation.runId) break;
      if (conversation.state === "approval")
        throw new Error("Unexpected approval during the Bot file probe");
      await delay(300);
    }
    assert.equal(
      conversation.state,
      "completed",
      `${provider}: ${conversation.state}`,
    );
    const page = await rpc({
      method: "timeline.page",
      conversationId: c.id,
      limit: 100,
    });
    const items = page.items.filter((i) => i.runId === runId);
    const answer = items
      .filter((i) => i.kind === "assistant" && !i.agent && !i.parentItemId)
      .map((i) => i.text)
      .join("\n");
    assert.ok(
      answer.includes(marker),
      `${provider}: current profile was not reflected in the answer`,
    );
    if (file)
      assert.equal(
        (await readFile(join(c.cwd, file), "utf8")).trim(),
        "BOT_WORKSPACE_OK",
      );
    report.checks.push({
      provider,
      profile: file ? "set" : "empty",
      folderWrite: !!file,
      completed: true,
      durationMs: Date.now() - start,
    });
    console.log(JSON.stringify(report.checks.at(-1)));
  }
  for (const provider of ["codex", "claude"]) {
    await rpc({
      method: "bot.update",
      conversationId: other.id,
      selection: { provider },
      patch: { name: "Question Bot", label: "", description: "" },
    });
    await rpc({
      method: "run.start",
      conversationId: other.id,
      text: "Local integration test. Use your interactive user-question tool to ask me one multiple-choice question: Quale colore?, with options Blu and Rosa. Wait for my answer, then reply QUESTION_OK. Do not use other tools or ask in plain text.",
    });
    const start = Date.now();
    let answered = false,
      conversation;
    while (Date.now() - start < 120_000) {
      const boot = await rpc({ method: "bootstrap" });
      conversation = boot.conversations.find((x) => x.id === other.id);
      const approval = boot.approvals.find(
        (a) => a.conversationId === other.id && a.questions?.length,
      );
      if (approval && !answered) {
        await rpc({
          method: "approval.resolve",
          id: approval.id,
          allow: true,
          answers: Object.fromEntries(
            approval.questions.map((q) => [q.id, q.options[0]]),
          ),
        });
        answered = true;
      }
      if (!conversation.runId) break;
      await delay(300);
    }
    assert.ok(answered, `${provider}: no interactive questionnaire`);
    assert.equal(conversation.state, "completed");
    const result = { provider, questionnaire: true, completed: true };
    report.checks.push(result);
    console.log(JSON.stringify(result));
  }
  await writeFile(
    join(dir, "bots-native-report.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(`Bot native smoke passed: ${dir}`);
} finally {
  const stopped = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  await stopped;
}
