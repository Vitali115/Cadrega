import { Database } from "../packages/persistence/src/database";
import { TurnEmitter } from "../packages/providers/src/types";
import { CodexNormalizer } from "../packages/providers/src/codex-normalizer";
export function fixture(path: string, cwd: string) {
  const db = new Database(path),
    id = "normalization-fixture",
    runId = "fixture-run",
    turnId = "fixture-turn";
  const c = {
    id,
    title: "Diagnostic · normalized activities",
    cwd,
    provider: "demo" as const,
    model: "",
    state: "running" as const,
    runId,
    updatedAt: Date.now(),
  };
  db.append([
    { type: "conversation", conversation: c },
    {
      type: "turn.started",
      conversationId: id,
      turn: {
        id: turnId,
        conversationId: id,
        runId,
        selection: { provider: "demo", model: "", effort: "", fast: false },
        effectiveModel: null,
        workspace: cwd,
        providerInstanceId: "demo:default",
        sessionBindingId: null,
        sessionGeneration: null,
        status: "running",
        startedAt: Date.now() - 12000,
        endedAt: null,
        native: {},
        checkpoint: null,
        legacy: false,
      },
    },
    {
      type: "item.start",
      item: {
        id: "fixture-user",
        conversationId: id,
        runId,
        turnId,
        kind: "user",
        title: "You",
        text: "Diagnostic fixture: inspect normalized commands, file changes, tool input/output and agent lanes. All content below is simulated.",
        provider: "demo",
        status: "completed",
      },
    },
  ]);
  const e = new TurnEmitter({
    conversationId: id,
    runId,
    turnId,
    provider: "demo",
    cwd,
    model: "",
    text: "",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    approve: async () => ({ allow: false }),
    emit: (event) => {
      db.append([event]);
    },
  });
  const n = new CodexNormalizer(e);
  n.setRoot("fixture-thread");
  const item = (item: any, done = false, thread = "fixture-thread") =>
    n.accept({
      method: done ? "item/completed" : "item/started",
      params: { threadId: thread, turnId: "fixture-native-turn", item },
    });
  item(
    {
      id: "intro",
      type: "agentMessage",
      text: "Controllo i file e verifico lo streaming. Le attività rimangono nell'ordine in cui sono iniziate, con i dettagli apribili sotto ogni riga.",
    },
    true,
  );
  n.accept({
    method: "turn/plan/updated",
    params: {
      threadId: "fixture-thread",
      plan: [
        { step: "Inspect native events", status: "completed" },
        { step: "Normalize streaming parts", status: "completed" },
        { step: "Verify reopened activity", status: "completed" },
      ],
    },
  });
  item({ id: "command", type: "commandExecution", command: "pnpm test", cwd });
  n.accept({
    method: "item/commandExecution/outputDelta",
    params: {
      threadId: "fixture-thread",
      itemId: "command",
      delta: "partial output superseded by final snapshot",
    },
  });
  item(
    {
      id: "command",
      type: "commandExecution",
      command: "pnpm test",
      cwd,
      aggregatedOutput:
        "✓ Contracts\n✓ Tool streaming\n✓ Unicode snapshots\n50 tests passed",
      exitCode: 0,
      durationMs: 1250,
    },
    true,
  );
  item(
    {
      id: "files",
      type: "fileChange",
      changes: [
        {
          path: "src/stream.ts",
          kind: { type: "update" },
          diff: "- append(finalText)\n+ replacePart(finalText)\n+ preserveNativeIdentity()",
        },
      ],
    },
    true,
  );
  e.start(
    "fixture-approval",
    "tool",
    "Write",
    "",
    { itemId: "files", threadId: "fixture-thread" },
    {
      activity: {
        kind: "approval",
        decision: "allowed",
        requestId: "diagnostic-approval",
      },
    },
  );
  e.snapshot(
    "fixture-approval",
    { id: "input", kind: "input", format: "json" },
    JSON.stringify({ file_path: "src/stream.ts" }),
  );
  e.complete("fixture-approval");
  item(
    {
      id: "update",
      type: "agentMessage",
      text: "La prima verifica è completata. Ora l'agente controlla la corrispondenza tra streaming e storico; ogni passaggio resta consultabile.",
    },
    true,
  );
  item(
    {
      id: "spawn",
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      agentNickname: "Inspector",
      prompt: "Check replay parity",
      receiverThreadIds: ["fixture-child"],
    },
    true,
  );
  item(
    {
      id: "read",
      type: "mcpToolCall",
      server: "files",
      tool: "read",
      arguments: { path: "src/stream.ts" },
    },
    false,
    "fixture-child",
  );
  n.accept({
    method: "item/mcpToolCall/progress",
    params: {
      threadId: "fixture-child",
      itemId: "read",
      message: "Read complete",
    },
  });
  item(
    {
      id: "read",
      type: "mcpToolCall",
      server: "files",
      tool: "read",
      result: {
        content: [
          {
            type: "text",
            text: "The final snapshot replaces the partial revision.",
          },
        ],
      },
    },
    true,
    "fixture-child",
  );
  item(
    {
      id: "answer",
      type: "agentMessage",
      text: "Replay matches the live activity, including the original input and output.",
    },
    true,
    "fixture-child",
  );
  n.accept({
    method: "turn/completed",
    params: {
      threadId: "fixture-child",
      turn: { id: "fixture-native-turn", status: "completed" },
    },
  });
  item(
    {
      id: "large",
      type: "commandExecution",
      command: "diagnostic --large-output",
      aggregatedOutput: Array.from(
        { length: 1400 },
        (_, i) =>
          `Line ${String(i + 1).padStart(4, "0")} · preserved original output 🪑\n`,
      ).join(""),
      exitCode: 0,
    },
    true,
  );
  e.start(
    "summary",
    "assistant",
    "",
    "Diagnostic fixture complete. Expand **Input**, **Output**, **Changes** or **Event details**; the large output can be read from the beginning without loading the entire transcript.",
  );
  e.complete("summary");
  e.seal("completed");
  db.append([
    {
      type: "turn.completed",
      conversationId: id,
      turnId,
      status: "completed",
      endedAt: Date.now(),
    },
    {
      type: "conversation",
      conversation: { ...c, state: "completed", runId: null },
    },
  ]);
  db.close();
  return id;
}
