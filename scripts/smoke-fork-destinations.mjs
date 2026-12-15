// Explicit native integration gate, isolated from the user's projects and chats.
import { fork, execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
await mkdir(".test-data/reports", { recursive: true });
if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error(
    "Set CADREGA_NATIVE_SMOKE=1 to use native provider accounts.",
  );
const root = await mkdtemp(join(tmpdir(), "cadrega-fork-destinations-")),
  cwd = join(root, "workspace");
await mkdir(cwd);
const git = (...args) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
git("init", "-b", "main");
await writeFile(join(cwd, "marker.txt"), "initial\n");
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "pipe", "pipe", "ipc"],
  env: {
    ...process.env,
    CADREGA_DATA_DIR: join(root, "data"),
    CADREGA_WORKSPACE: cwd,
    CADREGA_PORT: "0",
    CADREGA_DEMO: "0",
  },
});
let diagnostics = "";
child.stderr.on("data", (c) => {
  diagnostics = (diagnostics + c).slice(-12000);
});
const ready = await new Promise((resolve, reject) => {
  child.once("message", resolve);
  child.once("error", reject);
  child.once("exit", (code) =>
    reject(new Error(`Core exited ${code}: ${diagnostics}`)),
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
  root,
  turns: [],
  success: false,
};
async function run(conversationId, provider, text) {
  await rpc({ method: "conversation.configure", conversationId, provider });
  const began = Date.now(),
    started = await rpc({ method: "run.start", conversationId, text });
  for (let i = 0; i < 360; i++) {
    await delay(500);
    const b = await rpc({ method: "bootstrap" });
    if (b.approvals.length)
      throw new Error(
        "Unexpected approval in isolated full-access native test",
      );
    if (!b.conversations.find((c) => c.id === conversationId).runId) break;
    if (i === 359) throw new Error("Native turn timeout");
  }
  const page = await rpc({
    method: "timeline.page",
    conversationId,
    limit: 100,
  });
  const turn = page.turns.find((t) => t.runId === started.runId),
    items = page.items.filter((i) => i.runId === started.runId);
  const result = {
    provider,
    conversationId,
    elapsed: Date.now() - began,
    turn,
    answer: items
      .filter((i) => i.kind === "assistant")
      .map((i) => i.text)
      .join("\n"),
    errors: items.filter((i) => i.kind === "notice" && i.status === "failed"),
  };
  report.turns.push(result);
  console.log(provider, turn?.status, result.elapsed, result.errors);
  assert.equal(turn?.status, "completed");
  assert(turn.checkpoint);
  return result;
}
try {
  const c = await rpc({
    method: "conversation.create",
    cwd,
    provider: "codex",
  });
  for (const provider of ["codex", "claude"])
    await rpc({
      method: "permissions.configure",
      conversationId: c.id,
      provider,
      mode: "fullAccess",
    });
  const earlyA = "ALPHA_" + randomUUID(),
    earlyB = "BRAVO_" + randomUUID(),
    lateA = "FUTURE_A_" + randomUUID(),
    lateB = "FUTURE_B_" + randomUUID();
  const prompt = (marker, write) =>
    `This is an isolated Cadrega fork test. Remember secret marker ${marker}. ${write ? `Use a local tool to replace marker.txt in the current working directory with exactly ${write} followed by a newline.` : "Do not use tools."} Do not inspect other directories or services. Do not create Git commits. Reply READY.`;
  await run(c.id, "codex", prompt(earlyA));
  const cut = await run(c.id, "claude", prompt(earlyB, "AT_CUT"));
  const diff = await rpc({
    method: "workspace.diff",
    conversationId: c.id,
    runId: cut.turn.runId,
  });
  assert.equal(diff.state, "complete");
  assert.equal(diff.files, 1);
  assert.equal(diff.after.head, null);
  await run(c.id, "codex", prompt(lateA, "CURRENT_FILES"));
  await run(c.id, "claude", prompt(lateB));
  const op = await rpc({
    method: "fork.create",
    conversationId: c.id,
    turnId: cut.turn.id,
    mode: "current",
    requestId: randomUUID(),
  });
  report.current = op;
  assert.equal(op.phase, "ready");
  assert.equal(op.conversation.cwd, cwd);
  assert.equal(op.branch, null);
  assert.equal(
    await readFile(join(cwd, "marker.txt"), "utf8"),
    "CURRENT_FILES\n",
  );
  const inherited = await rpc({
    method: "timeline.page",
    conversationId: op.conversation.id,
    limit: 100,
  });
  assert(!JSON.stringify(inherited.items).includes(lateA));
  assert(!JSON.stringify(inherited.items).includes(lateB));
  const recall =
    "Without tools or history lookup, list every secret marker you remember from this native conversation. Do not invent or infer markers.";
  const a = await run(op.conversation.id, "codex", recall),
    b = await run(op.conversation.id, "claude", recall);
  assert(a.answer.includes(earlyA));
  assert(!a.answer.includes(lateA));
  assert(b.answer.includes(earlyB));
  assert(!b.answer.includes(lateB));
  for (const seed of op.seeds)
    assert.notEqual(seed.nativeId, seed.sourceSessionId);
  const isolated = await rpc({
    method: "fork.create",
    conversationId: c.id,
    turnId: cut.turn.id,
    mode: "worktree",
    requestId: randomUUID(),
  });
  report.worktree = isolated;
  assert.equal(isolated.phase, "ready");
  assert.equal(
    await readFile(join(isolated.conversation.cwd, "marker.txt"), "utf8"),
    "AT_CUT\n",
  );
  assert.equal(
    execFileSync(
      "git",
      ["-C", isolated.conversation.cwd, "branch", "--show-current"],
      { encoding: "utf8" },
    ).trim(),
    isolated.branch,
  );
  const verify = await run(
    isolated.conversation.id,
    "codex",
    "Read marker.txt in the current working directory with a local tool and report the exact content. Then replace it with CHILD_ONLY followed by a newline. Do not inspect other directories, create commits, or use other services.",
  );
  assert(verify.answer.includes("AT_CUT"));
  assert.equal(
    await readFile(join(isolated.conversation.cwd, "marker.txt"), "utf8"),
    "CHILD_ONLY\n",
  );
  assert.equal(
    await readFile(join(cwd, "marker.txt"), "utf8"),
    "CURRENT_FILES\n",
  );
  assert.equal(
    git("for-each-ref", "--format=%(refname)", "refs/heads").trim(),
    "",
  );
  report.success = true;
} catch (error) {
  report.error = String(error);
  console.error(error);
  process.exitCode = 1;
} finally {
  await writeFile(
    ".test-data/reports/native-fork-destinations.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  if (report.success && process.env.CADREGA_KEEP_PREVIEW === "1") {
    await writeFile(join(root, "preview.json"), JSON.stringify(ready), {
      mode: 0o600,
    });
    console.log("Preview", ready.url, "data", root, "— press Enter to stop");
    await new Promise((resolve) => process.stdin.once("data", resolve));
    process.stdin.pause();
  }
  child.kill("SIGTERM");
}
