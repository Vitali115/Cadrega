// Read-only audit probes against the real normalizers/presentation code.
// The Claude SDK is replaced at build time: no provider process or network call.
// Run from the repository root: node scripts/audit-event-parity.mjs
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dir = await mkdtemp(join(tmpdir(), "cadrega-event-audit-"));
try {
  const outfile = join(dir, "probe.mjs");
  await build({
    stdin: {
      contents: `
        export { TurnEmitter } from './packages/providers/src/types';
        export { normalizeCodex } from './packages/providers/src/codex-normalizer';
        export { transcriptRows } from './packages/client/src/work-log';
        export { claude } from './packages/providers/src/claude';
        export { permissionResult } from '@anthropic-ai/claude-agent-sdk';
      `,
      resolveDir: resolve("."),
    },
    bundle: true,
    outfile,
    platform: "node",
    format: "esm",
    target: "node24",
    plugins: [
      {
        name: "audit-sdk-stub",
        setup(b) {
          b.onResolve({ filter: /^@anthropic-ai\/claude-agent-sdk$/ }, () => ({
            path: "sdk",
            namespace: "audit-stub",
          }));
          b.onLoad({ filter: /.*/, namespace: "audit-stub" }, () => ({
            contents: `
            export let permissionResult;
            export function query({ options }) {
              return {
                close() {},
                async getContextUsage() { return {}; },
                async *[Symbol.asyncIterator]() {
                  yield { type: 'system', subtype: 'init', session_id: 'fixture', model: 'fixture' };
                  permissionResult = await options.canUseTool('AskUserQuestion', {
                    questions: [{ question: 'Choose a color', options: [{ label: 'Blue' }, { label: 'Red' }] }]
                  }, { toolUseID: 'ask-1' });
                  yield { type: 'result', subtype: 'success' };
                }
              };
            }
          `,
            loader: "js",
          }));
        },
      },
    ],
  });
  const code = await import(pathToFileURL(outfile).href);
  const events = [];
  let approval;
  const context = {
    conversationId: "fixture-c",
    runId: "fixture-r",
    turnId: "fixture-t",
    provider: "codex",
    cwd: dir,
    model: "",
    text: "fixture",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (e) => events.push(e),
    approve: async (request) => {
      approval = request;
      return { allow: true, answers: { "Choose a color": "Blue" } };
    },
  };
  const emitter = new code.TurnEmitter(context);
  function accept(method, params) {
    const before = events.length;
    code.normalizeCodex({ method, params }, emitter, "root");
    return events.slice(before);
  }
  accept("item/started", {
    threadId: "root",
    item: { id: "edit", type: "fileChange", changes: [] },
  });
  const patch = accept("item/fileChange/patchUpdated", {
    threadId: "root",
    itemId: "edit",
    path: "a.ts",
    patch: "-old\n+new",
  });
  const output = accept("item/fileChange/outputDelta", {
    threadId: "root",
    itemId: "edit",
    delta: "Applying patch…",
  });
  const goal = accept("thread/goal/updated", {
    threadId: "root",
    goal: { id: "goal", objective: "fixture", status: "active" },
  });
  const read = accept("item/started", {
    threadId: "root",
    item: { id: "read", type: "fileRead", path: "a.ts" },
  });
  const item = (id, kind, extra = {}) => ({
    id,
    kind,
    runId: "fixture-r",
    conversationId: "fixture-c",
    provider: "codex",
    status: "completed",
    text: id,
    title: id,
    length: id.length,
    order: 1,
    seq: 1,
    ...extra,
  });
  const turns = new Map([["fixture-r", { status: "completed" }]]);
  const rows = code.transcriptRows(
    [
      item("user", "user"),
      item("plan", "tool", { activity: { kind: "plan" } }),
      item("answer", "assistant"),
    ],
    turns,
  );
  const work = rows.find((r) => r.type === "work");
  await code.claude({ ...context, provider: "claude" });
  const report = {
    fixtureOnly: true,
    nativeProcessesStarted: 0,
    codexPatchUpdated: { emittedEvents: patch.length },
    codexFileChangeOutputDelta: { emittedEvents: output.length },
    codexGoalUpdated: { emittedEvents: goal.length },
    codexFileRead: {
      activityKind: read.find((e) => e.type === "item.start")?.item.activity
        ?.kind,
      preservedInMetadata: read.some(
        (e) => e.type === "item.part" && e.text.includes("a.ts"),
      ),
    },
    claudeAskUserQuestion: {
      approvalTitle: approval?.title,
      structuredQuestionsPassedToCore: Array.isArray(approval?.questions),
      answersReturnedToSdk:
        code.permissionResult?.updatedInput?.answers ?? null,
    },
    completedPlanBeforeAnswer: {
      collapsedWorkIds: work.entries.flatMap((e) => e.ids),
      visibleTailIds: work.tail.flatMap((e) => e.ids),
    },
  };
  console.log(JSON.stringify(report, null, 2));
} finally {
  await rm(dir, { recursive: true, force: true });
}
