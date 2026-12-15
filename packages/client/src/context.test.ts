import { expect, it } from "vitest";
import { Client } from "./index";
import { reduceContext, selectContext } from "./context";
import type {
  ContextView,
  ContextSnapshot,
  Session,
  Turn,
  Conversation,
  Push,
  Page,
} from "@cadrega/contracts";
const selection = {
  provider: "codex" as const,
  model: "model-a",
  effort: "high",
  fast: false,
};
const session: Session = {
  bindingId: "a",
  conversationId: "c",
  provider: "codex",
  providerInstanceId: "codex:default",
  workspace: "/tmp",
  generation: 1,
  nativeId: "native-a",
  runtimeSignature: "codex",
  model: "model-a",
  lastTurnEndSeq: 3,
  legacy: false,
};
const snapshot: ContextSnapshot = {
  status: "observed",
  source: "provider",
  method: "codex-last-request",
  measuredAt: 1,
  selectedModel: "model-a",
  model: "model-a",
  nativeSessionId: "native-a",
  used: 100,
  capacity: 1000,
  effectiveLimit: null,
  autoCompactThreshold: null,
  autoCompactEnabled: null,
  categories: {},
  seq: 2,
  turnId: "old",
  runId: "old-run",
  sessionBindingId: "a",
  sessionGeneration: 1,
};
const turn: Turn = {
  id: "t",
  conversationId: "c",
  runId: "r",
  selection,
  effectiveModel: "model-a",
  workspace: "/tmp",
  providerInstanceId: "codex:default",
  sessionBindingId: "a",
  sessionGeneration: 1,
  status: "running",
  startedAt: 3,
  endedAt: null,
  startSeq: 4,
  endSeq: null,
  native: {},
  checkpoint: null,
  legacy: false,
};
const conversation: Conversation = {
  id: "c",
  title: "Test",
  cwd: "/tmp",
  provider: "codex",
  model: "model-a",
  state: "completed",
  runId: null,
  updatedAt: 1,
};
const view: ContextView = {
  sessions: [
    { session, snapshot },
    {
      session: {
        ...session,
        bindingId: "b",
        nativeId: "native-b",
        provider: "claude",
        providerInstanceId: "claude:default",
        model: "model-b",
      },
      snapshot: {
        ...snapshot,
        selectedModel: "model-b",
        sessionBindingId: "b",
        nativeSessionId: "native-b",
        model: "model-b",
        used: 900,
      },
    },
  ],
  activeTurn: null,
  seq: 3,
};
const b = { ...selection, provider: "claude" as const, model: "model-b" };

it("selects A → B → A independently and keeps active A when the next draft selects B", () => {
  expect(selectContext(view, conversation, selection).snapshot?.used).toBe(100);
  expect(selectContext(view, conversation, b).snapshot?.used).toBe(900);
  expect(selectContext(view, conversation, selection).snapshot?.used).toBe(100);
  const active = selectContext(
    { ...view, activeTurn: turn },
    { ...conversation, runId: "r" },
    b,
  );
  expect(active.provider).toBe("codex");
  expect(active.historical).toBe(true);
  expect(active.snapshot?.used).toBe(100);
  expect(
    selectContext(
      { ...view, activeTurn: { ...turn, effectiveModel: "new-model" } },
      { ...conversation, runId: "r" },
      selection,
    ).snapshot,
  ).toBeNull();
  expect(
    selectContext(view, conversation, { ...selection, model: "new-model" })
      .reason,
  ).toBe("model-changed");
  expect(
    selectContext(view, conversation, { ...selection, model: "" }).snapshot,
  ).toBeNull();
  const defaultView = {
    ...view,
    sessions: [
      {
        ...view.sessions[1]!,
        snapshot: { ...view.sessions[1]!.snapshot!, selectedModel: "" },
      },
    ],
  };
  expect(
    selectContext(defaultView, conversation, { ...b, model: "default" })
      .snapshot?.used,
  ).toBe(900);
});

it("does not reuse old generations or compacted reports, and rejects replay behind the watermark", () => {
  const newer = reduceContext(view, {
    type: "session.bound",
    conversationId: "c",
    session: { ...session, bindingId: "new", generation: 2 },
    seq: 5,
  });
  expect(selectContext(newer, conversation, selection).snapshot).toBeNull();
  const compacted = {
    ...view,
    sessions: [
      {
        session,
        snapshot: { ...snapshot, status: "invalidated" as const, used: null },
      },
    ],
  };
  expect(selectContext(compacted, conversation, selection).reason).toBe(
    "compacted",
  );
  expect(
    reduceContext(view, {
      type: "turn.started",
      conversationId: "c",
      turn,
      seq: 2,
    }),
  ).toBe(view);
});

it("reconciles context during page loading without notifying transcript layout or token subscribers", async () => {
  let listener!: (p: Push) => void, resolve!: (p: Page) => void;
  const pending = new Promise<Page>((r) => {
    resolve = r;
  });
  const client = new Client(
    {
      request: async <T>() => (await pending) as T,
      subscribe: (fn) => {
        listener = fn;
        return () => {};
      },
    },
    () => {},
  );
  let layouts = 0;
  client.layout.subscribe(() => layouts++);
  const select = client.select("c");
  await Promise.resolve();
  listener({
    type: "events",
    events: [
      {
        type: "context.updated",
        conversationId: "c",
        seq: 8,
        context: {
          turnId: "t",
          runId: "r",
          sessionBindingId: "a",
          sessionGeneration: 1,
        },
        observation: { ...snapshot, used: 200 },
      },
    ],
  });
  client.drain();
  resolve({
    items: [],
    before: null,
    context: { ...view, activeTurn: turn, seq: 5 },
  });
  await select;
  expect(client.context.get().sessions[0]?.snapshot?.used).toBe(200);
  const before = layouts;
  listener({
    type: "events",
    events: [
      {
        type: "context.updated",
        conversationId: "c",
        seq: 9,
        context: {
          turnId: "t",
          runId: "r",
          sessionBindingId: "a",
          sessionGeneration: 1,
        },
        observation: { ...snapshot, used: 300 },
      },
    ],
  });
  client.drain();
  expect(layouts).toBe(before);
  await client.select("");
  expect(client.context.get().sessions).toHaveLength(0);
  client.dispose();
});
