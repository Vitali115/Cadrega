// Synthetic examples exercise the installed database. They carry fixed journal identities so
// the record of every durable result can be reproduced without a provider or an owner archive.
const run = { runId: "r", turnId: "t", startedAt: 1, queued: 1, order: 1 };
const report = {
  ...run,
  status: "completed",
  at: 2,
  read: false,
  unstarted: false,
};
const task = {
  id: "task",
  title: "Task",
  prompt: "Prompt",
  needs: ["other"],
  state: "started",
};
export const chat = {
  id: "c",
  title: "Chat",
  provider: "demo",
  model: "",
  cwd: "/fixture",
  updatedAt: 1,
  createdAt: 1,
  state: "idle",
  runId: null,
  providerInstanceId: "demo:default",
  forkOperationId: "op",
  forkOf: "parent",
  forkRoot: "parent",
  botDeletedAt: 1,
  bot: { name: "Bot", label: "", description: "" },
  group: { createdBy: "owner", members: ["bot"], budget: 0 },
  contacts: ["bot"],
  base: { conversationId: "parent", cutoff: 1 },
  orchestra: {
    parent: "parent",
    root: "parent",
    key: "child",
    depth: 1,
    priority: 1,
    budget: 1,
    minutes: 1,
    grant: { chats: 1, atOnce: 1 },
    live: run,
    held: report,
    report,
    resumed: [1],
    copyOf: "copy",
    row: "row",
    pending: { text: "wait", at: 1, order: 1, resume: run },
    score: { id: "score", task: "task" },
    notes: [{ id: "note", text: "", at: 1 }],
  },
  scores: [{ id: "score", title: "Score", tasks: [task], createdAt: 1 }],
  inbox: [
    {
      id: "mail",
      from: "sender",
      text: "hello",
      hop: 1,
      at: 1,
      group: "group",
      author: "person",
      replyTo: { itemId: "item", author: "person", text: "" },
    },
  ],
  orchestraOver: { at: 2 },
  orchestraPaused: false,
  orchestraAsks: [{ chat: "child", at: 2, kind: "approval" }],
  orchestraForked: { chats: [{ id: "child", key: "k", title: "Child" }] },
};
export const turn = {
  id: "t",
  runId: "r",
  conversationId: "c",
  workspace: "/fixture",
  providerInstanceId: "demo:default",
  selection: {
    provider: "demo",
    model: "",
    effort: "",
    fast: false,
    providerInstanceId: "demo:default",
  },
  native: {},
  status: "running",
  startSeq: 1,
  endSeq: null,
  sessionBindingId: null,
  sessionGeneration: null,
  effectiveModel: null,
  resumedQuestion: { id: "q" },
  startedAt: 1,
};
export const item = {
  id: "i",
  conversationId: "c",
  runId: "r",
  kind: "tool",
  status: "running",
  provider: "demo",
  title: "Tool",
  text: "",
  native: { itemId: "n" },
};
export const session = {
  bindingId: "s",
  conversationId: "c",
  provider: "demo",
  providerInstanceId: "demo:default",
  workspace: "/fixture",
  generation: 1,
  nativeId: "n",
  lastTurnEndSeq: 0,
  legacy: false,
};
export const diff = {
  runId: "r",
  turnId: "t",
  conversationId: "c",
  state: "live",
  revision: 1,
};
export const operation = {
  id: "op",
  phase: "preparing",
  sourceConversationId: "parent",
  sourceTurnId: "source-turn",
  conversation: { ...chat, id: "c", base: undefined },
  cutoff: 1,
};
export const message = {
  id: "m",
  conversationId: "c",
  text: "text",
  state: "queued",
  revision: 1,
};
export const question = {
  approval: {
    id: "q",
    conversationId: "c",
    questions: [{ id: "prompt", question: "Continue?" }],
  },
};
const observation = {
  status: "observed",
  source: "provider",
  method: "codex-last-request",
  measuredAt: 1,
  nativeSessionId: "n",
  model: "",
  used: 1,
  capacity: 10,
  effectiveLimit: null,
  autoCompactThreshold: null,
  autoCompactEnabled: null,
  categories: {},
};
const simple = {
  id: "c",
  title: "Target",
  provider: "demo",
  model: "",
  cwd: "/fixture",
  updatedAt: 1,
  createdAt: 1,
  state: "idle",
  runId: null,
};
export const sibling = {
  type: "conversation",
  conversation: { ...simple, id: "other" },
};
export const events = {
  conversation: { conversation: chat },
  "item.start": { item },
  "item.delta": { itemId: "i", text: "more" },
  "item.update": { itemId: "i", patch: { title: "New" } },
  "item.complete": { itemId: "i", status: "completed" },
  "item.part": {
    itemId: "i",
    part: { id: "p", kind: "text", format: "text", label: "part" },
    text: "part",
    revision: 1,
    baseRevision: 0,
    operation: "replace",
  },
  "turn.started": { turn },
  "turn.phase": { turnId: "t", phase: "thinking" },
  "turn.native": { turnId: "t", native: { turnId: "native-turn" } },
  "turn.completed": { turnId: "t", status: "completed", endedAt: 2 },
  session: { provider: "demo", nativeId: "n", watermark: 1 },
  "session.bound": { session },
  "workspace.diff": { diff },
  "fork.updated": { operation },
  "outbox.updated": { message },
  "question.opened": { checkpoint: question },
  "question.closed": { requestId: "q" },
  "history.read": { access: { sessionBindingId: "s" } },
  "context.updated": {
    observation,
    context: {
      runId: "r",
      turnId: "t",
      sessionBindingId: "s",
      sessionGeneration: 1,
    },
  },
};
export const eventOf = (type) => ({
  type,
  ...(type === "conversation" || type === "item.start"
    ? {}
    : { conversationId: "c" }),
  ...events[type],
});
export const stamp = (event, id) => ({
  ...event,
  eventId: id,
  occurredAt: 1,
  schemaVersion: 2,
});
export function prepareEvent(db, type) {
  const seed = [{ type: "conversation", conversation: simple }];
  if (type.startsWith("item.") && type !== "item.start")
    seed.push(eventOf("item.start"));
  if (
    (type.startsWith("turn.") && type !== "turn.started") ||
    type === "context.updated"
  )
    seed.push(eventOf("turn.started"));
  if (type === "context.updated")
    seed.push({
      ...eventOf("session.bound"),
      context: {
        turnId: "t",
        runId: "r",
        sessionBindingId: "s",
        sessionGeneration: 1,
      },
    });
  db.append(seed.map((e, i) => stamp(e, "seed-" + i)));
}

function* fields(value, path = []) {
  if (value && typeof value === "object")
    for (const [key, child] of Object.entries(value)) {
      if (child === undefined) continue;
      const next = [...path, key];
      yield next;
      yield* fields(child, next);
    }
}
export function* variants(value) {
  yield ["valid", JSON.stringify(value)];
  for (const [name, raw] of [
    ["syntax", "{"],
    ["null", "null"],
    ["array", "[]"],
    ["object", "{}"],
    ["number", "7"],
    ["string", '""'],
  ])
    yield ["root/" + name, raw];
  for (const path of fields(value)) {
    for (const action of ["missing", "wrong", "empty", "null"]) {
      const copy = structuredClone(value);
      let holder = copy;
      for (const key of path.slice(0, -1)) holder = holder[key];
      const key = path.at(-1),
        original = holder[key];
      if (action === "missing") {
        if (Array.isArray(holder)) holder.splice(Number(key), 1);
        else delete holder[key];
      }
      if (action === "wrong")
        holder[key] = typeof original === "number" ? "not-a-number" : 37;
      if (action === "empty")
        holder[key] = Array.isArray(original)
          ? []
          : typeof original === "object" && original !== null
            ? {}
            : "";
      if (action === "null") holder[key] = null;
      yield [path.join(".") + "/" + action, JSON.stringify(copy)];
    }
  }
}
