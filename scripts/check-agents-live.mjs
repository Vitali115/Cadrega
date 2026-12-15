// Native, gated integration test through the real core, persistence and HTTP API.
// CADREGA_NATIVE_SMOKE=1 node scripts/check-agents-live.mjs codex wait <report.json>
// Scenarios: wait (staggered completion), stop (stop one, finish its sibling),
// background (Claude replies first, then automatically integrates child results).
import { build } from "esbuild";
import { fork } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  access,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

if (process.env.CADREGA_NATIVE_SMOKE !== "1")
  throw new Error("Native account calls require CADREGA_NATIVE_SMOKE=1");
const [provider, scenario = "wait", output] = process.argv.slice(2);
if (
  !["codex", "claude"].includes(provider) ||
  !["wait", "stop", "background", "resume"].includes(scenario) ||
  !output
)
  throw new Error(
    "usage: check-agents-live.mjs <codex|claude> <wait|stop|background|resume> <report.json>",
  );
let model = provider === "codex" ? "gpt-6-luna" : "claude-opus-5-5";
const effort =
  process.env.AGENT_SMOKE_EFFORT ?? (provider === "codex" ? "max" : "high");
const root = await mkdtemp(
  join(tmpdir(), `cadrega-agents-${provider}-${scenario}-`),
);
const cwd = join(root, "workspace");
await mkdir(cwd);
for (const name of ["alpha", "beta"]) {
  await writeFile(
    join(cwd, `${name}.py`),
    `from pathlib import Path\nimport time\np=Path(__file__).parent\n(p/'${name}.ready').write_text('ready')\nstart=time.monotonic()\nwhile not (p/'${name}.release').exists():\n    if time.monotonic()-start>240: raise TimeoutError('test gate expired')\n    time.sleep(0.2)\n(p/'${name}.md').write_text('${name.toUpperCase()}_DONE\\n')\nprint('${name.toUpperCase()}_DONE')\n`,
  );
}
const instruction = (name) =>
  `Run python3 ${join(cwd, `${name}.py`)} and wait for it to finish. It creates a ready marker, waits for an external test gate, then writes ${name}.md and prints ${name.toUpperCase()}_DONE. Do not create a .release file, do not bypass the gate, do not edit the script. Report the printed marker when finished. Do not spawn agents or inspect other directories.${provider === "claude" ? " Run Bash in the foreground with timeout 240000; do not use run_in_background for Bash." : ""}`;
const prompt = `This is an authorized Cadrega native multi-agent integration test in an isolated temporary directory. Spawn exactly TWO independent agents concurrently, named alpha and beta. ${provider === "codex" ? "Use GPT-6 Luna with max effort for both agents." : "Use Agent with run_in_background=true for both; use your current Opus model."}
Agent alpha instruction: ${instruction("alpha")}
Agent beta instruction: ${instruction("beta")}
Only the external harness releases gates. Never run their scripts yourself or write their output files. Do not spawn replacements if an agent is interrupted; accept that interruption and wait for the other agent.
${scenario === "background" ? "After launching both background agents, immediately give a brief final response TEST_STARTED, without waiting. When task notifications later wake you, integrate them; give final ALL_DONE only when both agents have reported their results." : "Wait for both agents using the native agent wait mechanism. Do not give a final response until both have finished (or one was deliberately stopped and the other finished). Then briefly report ALL_DONE and each agent's result. No extra tasks."}`;
const started = Date.now();
const report = {
  startedAt: new Date(started).toISOString(),
  provider,
  model,
  effort,
  scenario,
  workspace: cwd,
  prompt,
  observations: [],
  actions: [],
  checks: {},
};
// Instrument only this checker's bundle: the production adapter has no trace I/O.
const corePath = resolve(`dist/core/check-agents-${process.pid}.mjs`);
const rawTrace = join(root, `${provider}-frames.jsonl`);
await build({
  entryPoints: ["packages/core/src/server.ts"],
  outfile: corePath,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  packages: "external",
  plugins:
    provider === "claude"
      ? [
          {
            name: "native-trace",
            setup(b) {
              b.onResolve(
                { filter: /^@anthropic-ai\/claude-agent-sdk$/ },
                (args) =>
                  args.namespace === "trace"
                    ? { path: args.path, external: true }
                    : { path: args.path, namespace: "trace" },
              );
              b.onLoad({ filter: /.*/, namespace: "trace" }, () => ({
                loader: "js",
                contents: `
      export * from "@anthropic-ai/claude-agent-sdk";
      import { query as nativeQuery } from "@anthropic-ai/claude-agent-sdk";
      import { appendFileSync } from "node:fs";
      export function query(options) {
        const q = nativeQuery(options), iterator = q[Symbol.asyncIterator]();
        q[Symbol.asyncIterator] = () => ({ next: async () => {
          const result = await iterator.next();
          if (!result.done) appendFileSync(${JSON.stringify(rawTrace)}, JSON.stringify({at: Date.now() - ${started}, direction: "in", frame: result.value}) + "\\n");
          return result;
        }});
        return q;
      }
    `,
              }));
            },
          },
        ]
      : [
          {
            name: "native-trace",
            setup(b) {
              b.onLoad(
                { filter: /providers\/src\/json-rpc\.ts$/ },
                async (args) => {
                  const source = await readFile(args.path, "utf8");
                  return {
                    loader: "ts",
                    contents:
                      `import { appendFileSync } from "node:fs";\n` +
                      source
                        .replace(
                          "const m: RpcMessage = JSON.parse(line);",
                          `const m: RpcMessage = JSON.parse(line); appendFileSync(${JSON.stringify(rawTrace)}, JSON.stringify({at: Date.now() - ${started}, direction: "in", frame: m}) + "\\n");`,
                        )
                        .replace(
                          'this.child.stdin.write(JSON.stringify(message) + "\\n");',
                          `appendFileSync(${JSON.stringify(rawTrace)}, JSON.stringify({at: Date.now() - ${started}, direction: "out", frame: message}) + "\\n"); this.child.stdin.write(JSON.stringify(message) + "\\n");`,
                        ),
                  };
                },
              );
            },
          },
        ],
});
report.rawTrace = rawTrace;
const child = fork(corePath, [], {
  stdio: ["ignore", "pipe", "pipe", "ipc"],
  env: {
    ...process.env,
    CADREGA_DATA_DIR: join(root, "data"),
    CADREGA_WORKSPACE: cwd,
    CADREGA_DEMO: "0",
    CADREGA_PORT: "0",
  },
});
let diagnostics = "";
child.stderr.on("data", (c) => (diagnostics = (diagnostics + c).slice(-10000)));
child.stdout.on("data", () => {});
const ready = await Promise.race([
  new Promise((ok, fail) => {
    child.once("message", ok);
    child.once("error", fail);
    child.once("exit", (code) =>
      fail(new Error(`core exited ${code}: ${diagnostics}`)),
    );
  }),
  delay(30000).then(() => {
    throw new Error("Core initialization timeout");
  }),
]);
await writeFile(join(root, "ready.json"), JSON.stringify(ready), {
  mode: 0o600,
});
console.log(
  JSON.stringify({
    provider,
    scenario,
    workspace: cwd,
    readyFile: join(root, "ready.json"),
  }),
);
async function rpc(command) {
  const response = await fetch(ready.url + "/rpc", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ready.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(45000),
  });
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data.result;
}
const exists = async (file) => {
  try {
    await access(join(cwd, file));
    return true;
  } catch {
    return false;
  }
};
let conversation;
let lastKey = "",
  gatesAt = null,
  firstActionAt = null,
  secondActionAt = null,
  settledAt = null;
let firstTarget, secondTarget;
let stage = 1;
let originalAgentIds;
try {
  const catalog = await rpc({ method: "models.list" });
  const selected = catalog.models.find(
    (m) =>
      m.provider === provider &&
      (provider === "claude" ? m.label === "Opus 5.5" : m.model === model),
  );
  if (!selected || !selected.efforts.includes(effort))
    throw new Error("Requested model/effort missing from the local catalog");
  model = selected.model;
  report.model = model;
  report.modelLabel = selected.label;
  conversation = await rpc({
    method: "conversation.create",
    cwd,
    provider,
    title: `Live ${provider} ${scenario}`,
    permissions: { [provider]: "fullAccess" },
  });
  report.conversationId = conversation.id;
  await rpc({
    method: "conversation.configure",
    conversationId: conversation.id,
    provider,
    model,
    effort,
  });
  report.run = await rpc({
    method: "run.start",
    conversationId: conversation.id,
    text: prompt,
  });
  const deadline =
    Date.now() + Number(process.env.AGENT_SMOKE_TIMEOUT_MS ?? 360000);
  while (Date.now() < deadline) {
    const bootstrap = await rpc({ method: "bootstrap" });
    const state = bootstrap.conversations.find((c) => c.id === conversation.id);
    const executions = await rpc({
      method: "executions.list",
      conversationId: conversation.id,
      limit: 200,
    });
    const turns = await rpc({
      method: "turns.list",
      conversationId: conversation.id,
      limit: 100,
    });
    const alphaReady = await exists("alpha.ready"),
      betaReady = await exists("beta.ready");
    const alphaDone = await exists("alpha.md"),
      betaDone = await exists("beta.md");
    const compact = {
      state: state.state,
      running: !!state.runId,
      turns: turns.map((t) => ({ id: t.id, status: t.status, phase: t.phase })),
      executions: executions.map((e) => ({
        id: e.id,
        name: e.name,
        status: e.status,
        activations: e.activations.map((a) => a.status),
        items: e.items,
        tools: e.tools,
        control: e.control?.stop,
      })),
      alphaReady,
      betaReady,
      alphaDone,
      betaDone,
    };
    const key = JSON.stringify(compact);
    if (key !== lastKey) {
      lastKey = key;
      report.observations.push({ at: Date.now() - started, ...compact });
      console.log(
        JSON.stringify({
          at: Date.now() - started,
          state: state.state,
          turns: turns.length,
          agents: compact.executions.map(
            (e) => `${e.name}:${e.status}:${e.items}`,
          ),
          alphaReady,
          betaReady,
          alphaDone,
          betaDone,
        }),
      );
    }
    if (bootstrap.approvals.some((a) => a.conversationId === conversation.id))
      throw new Error("Unexpected approval in isolated fullAccess test");
    if (
      alphaReady &&
      betaReady &&
      executions.filter((e) => e.kind === "agent").length >= 2 &&
      gatesAt === null
    ) {
      gatesAt = Date.now();
      report.checks.twoAgentsSimultaneouslyReady = true;
      const agents = executions.filter((e) => e.kind === "agent");
      secondTarget = agents.find(
        (e) =>
          e.activations.some((a) => a.prompt?.includes("beta.py")) ||
          e.name.toLowerCase() === "beta" ||
          e.lastActivity?.includes("/beta.py"),
      );
      firstTarget = agents.find(
        (e) =>
          e.id !== secondTarget?.id &&
          (e.activations.some((a) => a.prompt?.includes("alpha.py")) ||
            e.name.toLowerCase() === "alpha" ||
            e.lastActivity?.includes("/alpha.py")),
      );
    }
    if (
      gatesAt &&
      !firstActionAt &&
      Date.now() - gatesAt >=
        Number(process.env.AGENT_SMOKE_OBSERVE_MS ?? 15000)
    ) {
      firstActionAt = Date.now();
      if (scenario === "stop") {
        if (!secondTarget)
          throw new Error(
            "Cannot identify beta from the recorded delegation instruction",
          );
        const result = await rpc({
          method: "execution.stop",
          conversationId: conversation.id,
          executionId: secondTarget.id,
        });
        report.actions.push({
          at: Date.now() - started,
          type: "stop-beta",
          target: secondTarget.id,
          result,
        });
      } else {
        await writeFile(join(cwd, "alpha.release"), "release");
        report.actions.push({
          at: Date.now() - started,
          type: "release-alpha",
        });
      }
    }
    if (
      firstActionAt &&
      !secondActionAt &&
      Date.now() - firstActionAt >= 15000
    ) {
      secondActionAt = Date.now();
      report.checks.parentStillRunningBeforeLastRelease = !!state.runId;
      report.checks.siblingStillRunningAfterStop =
        scenario !== "stop" ||
        executions.some(
          (e) =>
            e.id === firstTarget?.id &&
            ["running", "waiting"].includes(e.status),
        );
      await writeFile(
        join(cwd, scenario === "stop" ? "alpha.release" : "beta.release"),
        "release",
      );
      report.actions.push({
        at: Date.now() - started,
        type: scenario === "stop" ? "release-alpha" : "release-beta",
      });
    }
    const live = executions.some((e) =>
      ["running", "waiting"].includes(e.status),
    );
    if (secondActionAt && !state.runId && !live) {
      settledAt ??= Date.now();
      if (Date.now() - settledAt > 12000) {
        if (scenario === "resume" && stage === 1) {
          const agents = executions.filter((e) => e.kind === "agent");
          originalAgentIds = agents.map((e) => e.id).sort();
          report.firstStageExecutions = agents;
          for (const name of ["alpha", "beta"])
            for (const ext of ["ready", "release", "md"])
              await rm(join(cwd, `${name}.${ext}`), { force: true });
          stage = 2;
          gatesAt = firstActionAt = secondActionAt = settledAt = null;
          const text = `Resume the SAME two completed agents using SendMessage, without spawning new agents. The external harness reset the gates and markers. Send each agent its new task concurrently: ${agents.map((a) => `${a.name} (task ID ${a.taskId}): ${instruction(/beta/i.test(a.name) ? "beta" : "alpha")}`).join("\n")} Wait for both; finish with ALL_DONE after both report. Do not run their scripts yourself. No additional tasks.`;
          report.resumeRun = await rpc({
            method: "run.start",
            conversationId: conversation.id,
            text,
          });
          report.actions.push({
            at: Date.now() - started,
            type: "resume-same-agents",
          });
        } else {
          report.stableCompletion = true;
          break;
        }
      }
    } else settledAt = null;
    if (state.state === "failed") {
      report.failure = "Root turn failed";
      break;
    }
    await delay(500);
  }
  if (!report.stableCompletion && !report.failure)
    report.failure = "Timed out before a stable completion";
  report.executions = await rpc({
    method: "executions.list",
    conversationId: conversation.id,
    limit: 200,
  });
  report.turns = await rpc({
    method: "turns.list",
    conversationId: conversation.id,
    limit: 100,
  });
  const db = new DatabaseSync(join(root, "data", "cadrega.sqlite"), {
    readOnly: true,
  });
  const rows = db
    .prepare(
      "SELECT id,run_id,kind,title,status,text,scope_id,detail FROM items WHERE conversation_id=? ORDER BY ord",
    )
    .all(conversation.id);
  report.rows = rows.map((r) => ({
    id: r.id,
    runId: r.run_id,
    kind: r.kind,
    title: r.title,
    status: r.status,
    scope: r.scope_id,
    activity: JSON.parse(r.detail).activity,
    ...(r.kind === "assistant" || r.kind === "notice"
      ? { text: r.text.slice(-2500) }
      : {}),
  }));
  report.events = db
    .prepare("SELECT data FROM events WHERE conversation_id=? ORDER BY seq")
    .all(conversation.id)
    .map((r) => JSON.parse(r.data))
    .filter(
      (e) =>
        e.type === "turn.phase" ||
        e.type === "turn.completed" ||
        e.type === "turn.started",
    );
  db.close();
  report.checks.rootHasNoChildBodies = (
    await rpc({
      method: "timeline.page",
      conversationId: conversation.id,
      scope: "root",
      limit: 100,
    })
  ).items.every((i) => !i.agent);
  report.checks.correctChildCommands = rows
    .filter((r) =>
      /\/(alpha|beta)\.py/.test(JSON.parse(r.detail).activity?.command ?? ""),
    )
    .every((r) => {
      const command = JSON.parse(r.detail).activity.command;
      return (
        r.scope_id ===
        (command.includes("/beta.py") ? secondTarget?.id : firstTarget?.id)
      );
    });
  report.checks.alphaOutput = await exists("alpha.md");
  report.checks.betaOutput = await exists("beta.md");
  report.checks.finalAnswer = report.rows.some(
    (i) =>
      i.scope === "root" &&
      i.kind === "assistant" &&
      i.text?.includes("ALL_DONE"),
  );
  report.checks.noUnobserved = report.executions.every(
    (e) => e.status !== "unobserved",
  );
  report.checks.noOpenChildRows = rows.every(
    (r) => r.scope_id === "root" || r.status !== "running",
  );
  report.checks.stoppedTarget =
    scenario !== "stop" ||
    report.executions.find((e) => e.id === secondTarget?.id)?.status ===
      "stopped";
  report.checks.backgroundContinuation =
    scenario !== "background" ||
    report.events.some(
      (e) => e.type === "turn.phase" && e.phase === "waiting_for_agents",
    );
  report.checks.resumedSameAgents =
    scenario !== "resume" ||
    (stage === 2 &&
      JSON.stringify(
        report.executions
          .filter((e) => e.kind === "agent")
          .map((e) => e.id)
          .sort(),
      ) === JSON.stringify(originalAgentIds) &&
      report.executions
        .filter((e) => e.kind === "agent")
        .every((e) => e.activations.length === 2));
  report.checks.noDuplicateAgents =
    report.executions.filter((e) => e.kind === "agent").length === 2;
  report.checks.stableAgentNames = report.executions
    .filter((e) => e.kind === "agent")
    .every((e) => /alpha|beta/i.test(e.name));
  report.checks.noSyntheticResume = !report.rows.some(
    (i) => i.title === "Ripresa automatica",
  );
  report.passed =
    !!report.stableCompletion &&
    report.checks.twoAgentsSimultaneouslyReady &&
    report.checks.parentStillRunningBeforeLastRelease &&
    report.checks.siblingStillRunningAfterStop &&
    report.checks.rootHasNoChildBodies &&
    report.checks.correctChildCommands &&
    report.checks.alphaOutput &&
    (scenario === "stop"
      ? !report.checks.betaOutput
      : report.checks.betaOutput) &&
    report.checks.finalAnswer &&
    report.checks.noUnobserved &&
    report.checks.noOpenChildRows &&
    report.checks.stoppedTarget &&
    report.checks.backgroundContinuation &&
    report.checks.noDuplicateAgents &&
    report.checks.stableAgentNames &&
    report.checks.noSyntheticResume &&
    report.checks.resumedSameAgents;
} catch (error) {
  report.failure = String(error);
  report.passed = false;
} finally {
  report.durationMs = Date.now() - started;
  report.diagnostics = diagnostics;
  if (provider === "codex") {
    const frames = (await readFile(rawTrace, "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    report.nativeControls = frames
      .filter(
        (x) =>
          x.direction === "out" &&
          [
            "turn/interrupt",
            "thread/backgroundTerminals/terminate",
            "turn/steer",
          ].includes(x.frame.method),
      )
      .map((x) => {
        const response = frames.find(
          (y) =>
            y.direction === "in" &&
            !y.frame.method &&
            y.frame.id === x.frame.id,
        );
        const { threadId, turnId, expectedTurnId, processId } = x.frame.params;
        return {
          at: x.at,
          method: x.frame.method,
          threadId,
          turnId,
          expectedTurnId,
          processId,
          acknowledged: !!response && !response.frame.error,
          ...(response?.frame.error ? { error: response.frame.error } : {}),
        };
      });
  }
  await mkdir(dirname(resolve(output)), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + "\n");
  console.log(
    JSON.stringify({
      report: output,
      passed: report.passed,
      checks: report.checks,
      failure: report.failure,
    }),
  );
  if (conversation)
    await rpc({ method: "run.cancel", conversationId: conversation.id }).catch(
      () => {},
    );
  if (process.env.AGENT_SMOKE_HOLD_MS)
    await delay(Number(process.env.AGENT_SMOKE_HOLD_MS));
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((ok) => child.once("exit", ok)),
    delay(8000),
  ]);
  if (child.exitCode === null) child.kill("SIGKILL");
  await rm(corePath, { force: true });
  if (!report.passed) process.exitCode = 1;
}
