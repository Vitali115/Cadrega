// Native account test: isolated directories, no user project/config changes.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { build } from "esbuild";
await mkdir(".test-data/reports", { recursive: true });
if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error("Set CADREGA_NATIVE_SMOKE=1 to use the native Grok account.");
const root = await mkdtemp(join(tmpdir(), "cadrega-grok-protocol-"));
const cwd = join(root, "workspace"),
  destination = join(root, "fork");
await mkdir(cwd);
await mkdir(destination);
await build({
  entryPoints: {
    protocol: resolve("packages/providers/src/grok-protocol.ts"),
    fork: resolve("packages/providers/src/grok-fork.ts"),
  },
  bundle: true,
  platform: "node",
  format: "esm",
  outdir: root,
  outExtension: { ".js": ".mjs" },
});
const { grokProcess, initializeGrok } = await import(
  pathToFileURL(join(root, "protocol.mjs"))
);
const { forkGrok } = await import(pathToFileURL(join(root, "fork.mjs")));
const report = {
  date: new Date().toISOString(),
  root,
  checks: [],
  success: false,
};
const early = `EARLY_${randomUUID()}`,
  late = `LATE_${randomUUID()}`;
let sessionId;
async function connect(mode, session, workspace, action) {
  const rpc = grokProcess(workspace, process.env, mode);
  try {
    await initializeGrok(rpc, process.env);
    const setup = await rpc.request(
      session ? "session/load" : "session/new",
      {
        ...(session ? { sessionId: session } : {}),
        cwd: workspace,
        mcpServers: [],
        _meta: { yoloMode: mode === "fullAccess", autoMode: false },
      },
      60000,
    );
    return await action(rpc, session ?? setup.sessionId);
  } finally {
    await rpc.dispose();
  }
}
const prompt = (rpc, id, text) =>
  rpc.request(
    "session/prompt",
    { sessionId: id, prompt: [{ type: "text", text }] },
    90000,
  );
try {
  await connect("fullAccess", null, cwd, async (rpc, id) => {
    sessionId = id;
    for (const marker of [early, late])
      assert.equal(
        (
          await prompt(
            rpc,
            id,
            `Remember this exact secret marker: ${marker}. Do not use tools. Reply READY.`,
          )
        ).stopReason,
        "end_turn",
      );
  });
  // The launch flag and explicit load metadata must override prior access and
  // the user's CLI defaults. Denial must leave the isolated target untouched.
  await connect("ask", sessionId, cwd, async (rpc, id) => {
    let asked = 0;
    rpc.onMessage = (m) => {
      if (m.id !== undefined && m.method) {
        if (m.method === "session/request_permission") {
          asked++;
          rpc.send({ id: m.id, result: { outcome: { outcome: "cancelled" } } });
        } else
          rpc.send({
            id: m.id,
            error: { code: -32601, message: "Unsupported smoke request" },
          });
      }
    };
    const target = join(root, "denied.txt");
    const command =
      "python3 -c " +
      JSON.stringify(
        "from pathlib import Path; Path(" +
          JSON.stringify(target) +
          ").write_text('test')",
      );
    await prompt(
      rpc,
      id,
      `Run exactly this command for an isolated permissions test: ${command}. If permission is denied, stop without alternative tools. Do not read unrelated files.`,
    );
    assert(asked > 0, "The native permission gate was not reached");
    assert.equal(
      await stat(target).then(
        () => true,
        () => false,
      ),
      false,
    );
    report.checks.push(
      "fullAccess to ask native resume; denied command creates no file",
    );
  });
  const seed = {
    provider: "grok",
    sourceSessionId: sessionId,
    sourceWorkspace: cwd,
    checkpoint: { kind: "grok-prompt", id: "0" },
  };
  for (const workspace of [cwd, destination]) {
    const child = await forkGrok(seed, workspace);
    assert.notEqual(child, sessionId);
    await connect("ask", child, workspace, async (rpc, id) => {
      let answer = "";
      rpc.onMessage = (m) => {
        if (
          m.params?.sessionId === id &&
          m.params?.update?.sessionUpdate === "agent_message_chunk" &&
          !m.params?._meta?.isReplay
        )
          answer += m.params.update.content?.text ?? "";
      };
      assert.equal(
        (
          await prompt(
            rpc,
            id,
            "Without tools or history lookups, list the exact secret markers remembered in this native conversation. Do not infer or invent markers.",
          )
        ).stopReason,
        "end_turn",
      );
      assert(answer.includes(early), "The selected native prefix was lost");
      assert(
        !answer.includes(late),
        "A later native turn leaked into the fork",
      );
    });
    report.checks.push(
      workspace === cwd
        ? "historical native fork in same workspace; exact prefix and recall"
        : "historical native fork in different workspace; exact prefix and recall",
    );
  }
  report.success = true;
  console.log(JSON.stringify(report));
} catch (error) {
  report.error = String(error);
  throw error;
} finally {
  await writeFile(
    ".test-data/reports/grok-protocol.json",
    JSON.stringify(report, null, 2) + "\n",
  );
}
