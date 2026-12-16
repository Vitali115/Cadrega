import { afterEach, describe, expect, it, vi } from "vitest";
import type { Event } from "@cadrega/contracts";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderContext } from "./types";
const mock = vi.hoisted(() => ({
  messages: [] as unknown[],
  close: vi.fn(),
  cancel: vi.fn(async (_uuid: string) => true),
  permission: undefined as undefined | ((options: any) => Promise<void>),
  contextUsage: undefined as undefined | (() => Promise<object>),
  interrupt: vi.fn(async () => {}),
  setPermissionMode: vi.fn(async (_mode: string) => {}),
  /** What the CLI answers for `accountInfo` (none: the SDK of a test that never asks). */
  account: undefined as undefined | object,
  stream: undefined as
    | undefined
    | ((prompt: AsyncIterable<any>) => AsyncIterable<any>),
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: ({ options, prompt }: any) =>
    Object.assign(
      (async function* () {
        if (mock.permission) await mock.permission(options);
        if (mock.stream) yield* mock.stream(prompt);
        else yield* mock.messages;
      })(),
      {
        close: mock.close,
        getContextUsage: async () => (await mock.contextUsage?.()) ?? {},
        cancelAsyncMessage: mock.cancel,
        interrupt: mock.interrupt,
        setPermissionMode: mock.setPermissionMode,
        ...(mock.account ? { accountInfo: async () => mock.account } : {}),
      },
    ),
}));
import { claude } from "./claude";
import { ClaudeSession } from "./claude-session";
import { ProviderInterrupted } from "./types";
it("hands steered media to the live SDK input reader and rejects delivery after the result", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cadrega-claude-steer-")),
    path = join(directory, "photo.png");
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM3sAAAAASUVORK5CYII=",
    "base64",
  );
  writeFileSync(path, bytes);
  const messages: any[] = [];
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  mock.stream = async function* (prompt) {
    const input = prompt[Symbol.asyncIterator]();
    messages.push((await input.next()).value);
    yield { type: "system", subtype: "init", session_id: "native" };
    messages.push((await input.next()).value);
    yield { type: "result", subtype: "success" };
  };
  try {
    const run = claude({
      conversationId: "c",
      runId: "r",
      turnId: "t",
      provider: "claude",
      cwd: directory,
      model: "",
      text: "start",
      instruction: "",
      session: null,
      signal: new AbortController().signal,
      env: {},
      emit: () => {},
      approve: async () => ({ allow: false }),
      registerSteer: (fn) => {
        steer = fn;
        return () => {};
      },
    });
    await vi.waitFor(() => expect(steer).toBeTypeOf("function"));
    const id = crypto.randomUUID();
    expect(
      await steer({
        id,
        text: "Inspect",
        attachments: [
          {
            id: crypto.randomUUID(),
            name: "photo.png",
            path,
            type: "image/png",
            size: bytes.length,
          },
        ],
      }),
    ).toEqual({ delivery: "input_channel" });
    await run;
    expect(messages[1].uuid).toBe(id);
    // The picture first, then the text that names every path.
    expect(messages[1].message.content[0].source).toEqual({
      type: "base64",
      media_type: "image/png",
      data: bytes.toString("base64"),
    });
    expect(messages[1].message.content[1].text).toContain(path);
    await expect(steer({ id, text: "late", attachments: [] })).rejects.toThrow(
      "finished",
    );
  } finally {
    mock.stream = undefined;
    rmSync(directory, { recursive: true, force: true });
  }
});
it("normalizes partial arguments, tool progress, result and assistant text without replay", async () => {
  const stream = (event: unknown) => ({ type: "stream_event", event });
  mock.messages = [
    { type: "system", subtype: "init", session_id: "claude-native" },
    stream({ type: "message_start", message: { id: "m1" } }),
    stream({
      type: "content_block_start",
      index: 0,
      content_block: { type: "tool_use", id: "t", name: "Bash" },
    }),
    stream({
      type: "content_block_delta",
      index: 0,
      delta: { partial_json: '{"command":"pwd"}' },
    }),
    stream({ type: "content_block_stop", index: 0 }),
    {
      type: "tool_progress",
      tool_use_id: "t",
      tool_name: "Bash",
      elapsed_time_seconds: 1,
    },
    {
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: "t", content: "/tmp\n" }],
      },
    },
    stream({ type: "message_start", message: { id: "m2" } }),
    stream({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    }),
    stream({ type: "content_block_delta", index: 0, delta: { text: "Done" } }),
    stream({ type: "content_block_stop", index: 0 }),
    {
      type: "assistant",
      uuid: "assistant-transcript-uuid",
      message: { id: "m2", content: [{ type: "text", text: "Done" }] },
    },
    { type: "result", subtype: "success", uuid: "result-envelope-uuid" },
  ];
  const events: Event[] = [];
  await claude({
    conversationId: "c",
    runId: "r",
    turnId: "turn-r",
    provider: "claude",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "history CLI",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (e) => {
      events.push(e);
    },
    approve: async () => ({ allow: false }),
  });
  expect(events[0]).toMatchObject({
    type: "session",
    nativeId: "claude-native",
  });
  const starts = events.filter((e) => e.type === "item.start");
  expect(starts.map((e) => e.item.kind)).toEqual(["tool", "assistant"]);
  const tool = starts[0]!.item.id;
  expect(
    events
      .filter(
        (e): e is Extract<Event, { type: "item.part" }> =>
          e.type === "item.part" && e.itemId === tool,
      )
      .map((e) => e.text)
      .join(""),
  ).toContain("pwd");
  expect(
    events
      .filter(
        (e): e is Extract<Event, { type: "item.part" }> =>
          e.type === "item.part" && e.itemId !== tool,
      )
      .map((e) => e.text)
      .join(""),
  ).toBe("Done");
  expect(events.filter((e) => e.type === "item.complete")).toHaveLength(2);
  expect(events.filter((e) => e.type === "turn.native").at(-1)).toMatchObject({
    turnId: "turn-r",
    native: { assistantMessageId: "assistant-transcript-uuid" },
    checkpoint: { kind: "claude-assistant", id: "assistant-transcript-uuid" },
  });
  expect(starts[1]?.item.native?.messageId).toBe("m2");
  expect(mock.close).toHaveBeenCalled();
});

it("returns structured Claude question answers, including multiple choices and free text, to the SDK", async () => {
  mock.messages = [{ type: "result", subtype: "success" }];
  const input = {
    questions: [
      {
        question: "Choose colors",
        multiSelect: true,
        options: [{ label: "Blue", description: "Ocean" }, { label: "Red" }],
      },
    ],
  };
  let permission: any;
  mock.permission = async (options) => {
    permission = await options.canUseTool("AskUserQuestion", input, {
      toolUseID: "ask-1",
    });
  };
  try {
    await claude({
      conversationId: "c",
      runId: "r",
      turnId: "t",
      provider: "claude",
      cwd: "/tmp",
      model: "",
      text: "go",
      instruction: "",
      session: null,
      signal: new AbortController().signal,
      env: {},
      emit: () => {},
      approve: async (request) => {
        expect(request.questions?.[0]).toMatchObject({
          question: "Choose colors",
          multiSelect: true,
          options: ["Blue", "Red"],
          descriptions: { Blue: "Ocean" },
        });
        return {
          allow: true,
          answers: { [request.questions![0]!.id]: ["Blue", "My custom color"] },
        };
      },
    });
    expect(permission).toEqual({
      behavior: "allow",
      updatedInput: {
        ...input,
        answers: { "Choose colors": "Blue, My custom color" },
      },
    });
  } finally {
    mock.permission = undefined;
  }
});

it("pauses the parent while background agents run, then resumes in the same logical turn", async () => {
  mock.close.mockClear();
  const frames: any[] = [
    { type: "system", subtype: "init", session_id: "native" },
    {
      type: "system",
      subtype: "task_started",
      task_id: "t1",
      tool_use_id: "spawn",
      task_type: "local_agent",
      is_backgrounded: true,
      description: "Alfa",
      subagent_type: "general-purpose",
      uuid: "ts1",
    },
    {
      type: "assistant",
      uuid: "a1",
      message: {
        id: "m1",
        content: [
          {
            type: "tool_use",
            id: "spawn",
            name: "Agent",
            input: { prompt: "go", run_in_background: true },
          },
        ],
      },
    },
    {
      type: "user",
      uuid: "u1",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "spawn",
            content: "Async agent launched",
          },
        ],
      },
    },
    { type: "result", subtype: "success", uuid: "r1" },
    // The CLI goes on by itself once the agent reports: a turn nobody asked for.
    {
      type: "system",
      subtype: "task_notification",
      task_id: "t1",
      tool_use_id: "spawn",
      status: "completed",
      summary: "done",
      usage: { total_tokens: 1, tool_uses: 0, duration_ms: 5 },
      uuid: "tn1",
    },
    { type: "system", subtype: "init", session_id: "native", uuid: "i2" },
    {
      type: "assistant",
      uuid: "a2",
      message: { id: "m2", content: [{ type: "text", text: "Alfa finished" }] },
    },
    { type: "result", subtype: "success", uuid: "r2" },
  ];
  // A live CLI keeps its stream open after a result; the agent reports later.
  let report!: () => void;
  const reported = new Promise<void>((resolve) => (report = resolve));
  mock.stream = async function* () {
    for (const frame of frames.slice(0, 5)) yield frame;
    await reported;
    for (const frame of frames.slice(5)) yield frame;
    await new Promise(() => {});
  };
  const events: Event[] = [];
  const base: ProviderContext = {
    conversationId: "c",
    runId: "r1",
    turnId: "t1",
    text: "spawn",
    provider: "claude",
    cwd: "/tmp",
    model: "",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (e) => {
      events.push(e);
    },
    approve: async () => ({ allow: false }),
  };
  let settled = false;
  const run = claude(base).then(() => {
    settled = true;
  });
  try {
    await vi.waitFor(() =>
      expect(
        events.some(
          (e) => e.type === "turn.phase" && e.phase === "waiting_for_agents",
        ),
      ).toBe(true),
    );
    expect(settled).toBe(false);
    expect(mock.close).not.toHaveBeenCalled();
    report();
    await run;
    expect(
      events.filter((e) => e.type === "turn.phase").map((e) => e.phase),
    ).toEqual(["waiting_for_agents", "working"]);
    const starts = events.filter(
      (e) => e.type === "item.start" && e.item.activity?.kind === "agent",
    );
    expect(starts).toHaveLength(1);
    expect(
      events.some((e) => e.type === "item.part" && e.text === "Alfa finished"),
    ).toBe(true);
    expect(mock.close).toHaveBeenCalledTimes(1);
  } finally {
    report();
    await run;
    mock.stream = undefined;
  }
});
it("hands rate_limit_event to the core as the account's window, out of the transcript", async () => {
  mock.stream = undefined;
  mock.permission = undefined;
  mock.messages = [
    { type: "system", subtype: "init", session_id: "claude-native" },
    {
      type: "rate_limit_event",
      session_id: "claude-native",
      uuid: "u",
      rate_limit_info: { status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.83, resetsAt: 1790606399 },
    },
    { type: "result", subtype: "success" },
  ];
  const usage = vi.fn();
  const events: Event[] = [];
  await claude({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "claude",
    cwd: tmpdir(),
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (event) => events.push(event),
    usage,
    approve: async () => ({ allow: false }),
  });
  expect(usage).toHaveBeenCalledWith({
    windows: [{ id: "five_hour", kind: "session", usedPercent: 83, windowMinutes: 300, resetsAt: 1790606399000 }],
  });
  expect(JSON.stringify(events)).not.toContain("rate_limit");
});

const limitTurn = async (messages: unknown[]) => {
  mock.stream = undefined;
  mock.permission = undefined;
  mock.messages = messages;
  const events: Event[] = [];
  const error = await claude({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "claude",
    cwd: tmpdir(),
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (event) => events.push(event),
    usage: () => {},
    approve: async () => ({ allow: false }),
  }).then(
    () => undefined,
    (e) => e,
  );
  return { error, events };
};
const resetsAt = Math.floor(Date.now() / 1000) + 3600;
const quota = {
  type: "rate_limit_event",
  session_id: "claude-native",
  uuid: "rl",
  rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt, overageStatus: "rejected", isUsingOverage: false },
};
const synthetic = {
  type: "assistant",
  uuid: "synthetic-uuid",
  session_id: "claude-native",
  parent_tool_use_id: null,
  error: "rate_limit",
  message: {
    id: "m-synthetic",
    model: "<synthetic>",
    role: "assistant",
    type: "message",
    content: [{ type: "text", text: "You've hit your session limit · resets 1:20am (Europe/Rome)" }],
  },
};
const limited = {
  type: "result",
  subtype: "success",
  is_error: true,
  api_error_status: 429,
  terminal_reason: "api_error",
  result: "You've hit your session limit · resets 1:20am (Europe/Rome)",
};

it("ends a quota stop as a classified failure at the CLI's own message, said once", async () => {
  const { error, events } = await limitTurn([
    { type: "system", subtype: "init", session_id: "claude-native" },
    quota,
    synthetic,
    limited,
  ]);
  expect(error?.name).toBe("ProviderFailure");
  expect(error.failure).toMatchObject({
    class: "usage_limit",
    resetAt: resetsAt * 1000,
    windows: ["five_hour"],
    evidence: "structured",
  });
  // The fork and the resume start right after the synthetic message.
  expect(error.checkpoint).toEqual({ kind: "claude-assistant", id: "synthetic-uuid" });
  // The failure notice says it; no assistant row repeats the CLI's text.
  expect(
    events.some((e) => e.type === "item.start" && e.item.kind === "assistant"),
  ).toBe(false);
});

it("keeps no boundary when the parent stopped with a tool call pending", async () => {
  const { error } = await limitTurn([
    { type: "system", subtype: "init", session_id: "claude-native" },
    {
      type: "assistant",
      uuid: "tool-uuid",
      session_id: "claude-native",
      parent_tool_use_id: null,
      message: {
        id: "m-tool",
        model: "claude",
        role: "assistant",
        type: "message",
        content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "ls" } }],
      },
    },
    { type: "result", subtype: "error_during_execution", is_error: true, errors: ["Stream closed"] },
  ]);
  expect(error.failure).toMatchObject({ class: "provider", message: "Stream closed" });
  expect(error.checkpoint).toBeUndefined();
});

const steerContext = (overrides: Partial<ProviderContext>): ProviderContext => ({
  conversationId: "c",
  runId: "r",
  turnId: "t",
  provider: "claude",
  cwd: tmpdir(),
  model: "",
  text: "start",
  instruction: "",
  session: null,
  signal: new AbortController().signal,
  env: {},
  emit: () => {},
  approve: async () => ({ allow: false }),
  ...overrides,
});
it("uses native Plan for one SDK session without opting into bypass, then restores the selected mode", async () => {
  const options: any[] = [];
  mock.permission = async (value) => { options.push(value); };
  try {
    for (const plan of [true, false]) {
      mock.messages = [
        { type: "system", subtype: "init", session_id: "s", permissionMode: plan ? "plan" : "bypassPermissions" },
        { type: "result", subtype: "success" },
      ];
      await claude(steerContext({ permissionMode: "fullAccess", modes: plan ? ["plan"] : [] }));
    }
    expect(options[0].permissionMode).toBe("plan");
    expect(options[0].allowDangerouslySkipPermissions).toBeUndefined();
    expect(options[1]).toMatchObject({ permissionMode: "bypassPermissions", allowDangerouslySkipPermissions: true });
  } finally {
    mock.permission = undefined;
    mock.messages = [];
  }
});

const lifecycle = (uuid: string, state: string) => ({
  type: "command_lifecycle",
  command_uuid: uuid,
  state,
  uuid: crypto.randomUUID(),
  session_id: "s",
});
const said = (text: string, uuid = crypto.randomUUID()) => ({
  type: "assistant",
  uuid,
  parent_tool_use_id: null,
  message: { id: crypto.randomUUID(), role: "assistant", content: [{ type: "text", text }] },
});

it("keeps the run for a steer the parent did not reach, and reports when the model reads it", async () => {
  const states: [string, string][] = [];
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  const id = crypto.randomUUID();
  let resultsSeen = 0;
  mock.stream = async function* (prompt) {
    const input = prompt[Symbol.asyncIterator]();
    await input.next();
    yield { type: "system", subtype: "init", session_id: "s" };
    yield lifecycle("first", "queued");
    yield said("Working");
    // The steer arrives as the parent finishes: the CLI starts the next turn with it.
    const sent = (await input.next()).value;
    expect(sent.uuid).toBe(id);
    yield lifecycle(id, "queued");
    yield { type: "result", subtype: "success" };
    resultsSeen++;
    yield lifecycle(id, "started");
    yield said("Read your message");
    yield lifecycle(id, "completed");
    yield { type: "result", subtype: "success" };
    resultsSeen++;
  };
  try {
    const run = claude(
      steerContext({
        registerSteer: (fn) => {
          steer = fn;
          return () => {};
        },
        inputState: (queueId, state) => states.push([queueId, state]),
      }),
    );
    await vi.waitFor(() => expect(steer).toBeTypeOf("function"));
    // The init's lifecycle frame tells this CLI reports when it takes input.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await steer({ id, text: "Also this", attachments: [] })).toEqual({
      delivery: "input_channel",
      awaiting: true,
    });
    await run;
    expect(resultsSeen).toBe(2);
    expect(states).toEqual([
      [id, "queued"],
      [id, "seen"],
    ]);
  } finally {
    mock.stream = undefined;
  }
});

it("takes back a steer still in the queue, or sends it now at once", async () => {
  const states: [string, string][] = [];
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  let control!: Parameters<NonNullable<ProviderContext["registerInputControl"]>>[0];
  const sent: any[] = [];
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  mock.cancel.mockClear();
  mock.stream = async function* (prompt) {
    const input = prompt[Symbol.asyncIterator]();
    await input.next();
    yield { type: "system", subtype: "init", session_id: "s" };
    yield lifecycle("first", "queued");
    for (let i = 0; i < 3; i++) sent.push((await input.next()).value);
    await hold;
    yield lifecycle(sent[2].uuid, "started");
    yield said("Now");
    yield { type: "result", subtype: "success" };
  };
  try {
    const run = claude(
      steerContext({
        registerSteer: (fn) => {
          steer = fn;
          return () => {};
        },
        registerInputControl: (fn) => {
          control = fn;
          return () => {};
        },
        inputState: (queueId, state) => states.push([queueId, state]),
      }),
    );
    await vi.waitFor(() => expect(steer).toBeTypeOf("function"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const withdrawn = crypto.randomUUID(),
      hurried = crypto.randomUUID();
    await steer({ id: withdrawn, text: "Never mind", attachments: [] });
    await steer({ id: hurried, text: "Do this first", attachments: [] });
    expect(await control.withdraw(withdrawn)).toBe(true);
    expect(await control.now(hurried)).toBe(true);
    // Nothing of the withdrawn one can be hurried any more.
    expect(await control.now(withdrawn)).toBe(false);
    release();
    await run;
    expect(mock.cancel.mock.calls.map(([uuid]) => uuid)).toEqual([withdrawn, hurried]);
    // The hurried message goes again, at priority now, under a new uuid.
    expect(sent[2]).toMatchObject({ priority: "now", message: { content: "Do this first" } });
    expect(sent[2].uuid).not.toBe(hurried);
    expect(states).toEqual([
      [withdrawn, "withdrawn"],
      [hurried, "seen"],
    ]);
  } finally {
    mock.stream = undefined;
  }
});

it("keeps a message sent now when the CLI reports its queued copy cancelled before answering", async () => {
  const states: [string, string][] = [];
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  let control!: Parameters<NonNullable<ProviderContext["registerInputControl"]>>[0];
  const frames: unknown[] = [];
  let wake: (() => void) | undefined;
  const push = (frame: unknown) => {
    frames.push(frame);
    wake?.();
  };
  const sent: any[] = [];
  mock.cancel.mockImplementation(async (uuid: string) => {
    // As the CLI does: the terminal lifecycle goes out with the cancel, first.
    push(lifecycle(uuid, "cancelled"));
    await new Promise((resolve) => setTimeout(resolve, 5));
    return true;
  });
  mock.stream = async function* (prompt) {
    const input = prompt[Symbol.asyncIterator]();
    await input.next();
    yield { type: "system", subtype: "init", session_id: "s" };
    yield lifecycle("first", "queued");
    void (async () => {
      for (let i = 0; i < 2; i++) sent.push((await input.next()).value);
      push(lifecycle(sent[1].uuid, "started"));
      push(said("Now"));
      push({ type: "result", subtype: "success" });
      push(null);
    })();
    for (;;) {
      while (!frames.length) await new Promise<void>((resolve) => (wake = resolve));
      const frame = frames.shift();
      if (frame === null) return;
      yield frame;
    }
  };
  try {
    const run = claude(
      steerContext({
        registerSteer: (fn) => {
          steer = fn;
          return () => {};
        },
        registerInputControl: (fn) => {
          control = fn;
          return () => {};
        },
        inputState: (queueId, state) => states.push([queueId, state]),
      }),
    );
    await vi.waitFor(() => expect(steer).toBeTypeOf("function"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const id = crypto.randomUUID();
    await steer({ id, text: "With a photo", attachments: [] });
    expect(await control.now(id)).toBe(true);
    await run;
    // Never withdrawn: only read.
    expect(states).toEqual([[id, "seen"]]);
    expect(sent[1]).toMatchObject({ priority: "now" });
  } finally {
    mock.stream = undefined;
    mock.cancel.mockImplementation(async () => true);
  }
});

/** A stream the test feeds frame by frame, and reads the session's input from. */
function feed() {
  const frames: unknown[] = [];
  let wake: (() => void) | undefined;
  const push = (frame: unknown) => {
    frames.push(frame);
    wake?.();
  };
  const sent: any[] = [];
  let input!: AsyncIterator<any>;
  const stream = async function* (prompt: AsyncIterable<any>) {
    input = prompt[Symbol.asyncIterator]();
    await input.next();
    void (async () => {
      for (;;) {
        const next = await input.next();
        if (next.done) return;
        sent.push(next.value);
      }
    })();
    for (;;) {
      while (!frames.length) await new Promise<void>((resolve) => (wake = resolve));
      const frame = frames.shift();
      if (frame === null) return;
      yield frame;
    }
  };
  return { push, sent, stream };
}
const steering = (states: [string, string][]) => {
  const hooks: {
    steer?: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  } = {};
  return {
    hooks,
    context: (signal = new AbortController().signal) =>
      steerContext({
        signal,
        registerSteer: (fn) => {
          hooks.steer = fn;
          return () => {};
        },
        registerInputControl: () => () => {},
        inputState: (queueId, state) => states.push([queueId, state]),
      }),
  };
};

it("marks a steer sent before the CLI said it reports input as waiting, once its queued frame arrives", async () => {
  const states: [string, string][] = [];
  const { push, sent, stream } = feed();
  const { hooks, context } = steering(states);
  mock.stream = stream;
  try {
    const run = claude(context());
    await vi.waitFor(() => expect(hooks.steer).toBeTypeOf("function"));
    const id = crypto.randomUUID();
    // Before init and before any lifecycle frame: nothing says it waits yet.
    expect(await hooks.steer!({ id, text: "tranne il sito locale", attachments: [] })).toEqual({ delivery: "input_channel" });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    push(lifecycle("first", "queued"));
    push(lifecycle(id, "queued"));
    push({ type: "system", subtype: "init", session_id: "s", capabilities: ["msg_lifecycle_v1"] });
    push(said("First"));
    // The parent finishes before reaching it: the CLI starts the next turn with it.
    push({ type: "result", subtype: "success" });
    push(lifecycle(id, "started"));
    push(said("Second"));
    push(lifecycle(id, "completed"));
    push({ type: "result", subtype: "success" });
    await run;
    expect(states).toEqual([
      [id, "queued"],
      [id, "seen"],
    ]);
  } finally {
    mock.stream = undefined;
  }
});

it("drops a steer the CLI refuses, and one still queued at Stop, so the core can queue it again", async () => {
  const states: [string, string][] = [];
  const { push, stream } = feed();
  const { hooks, context } = steering(states);
  const controller = new AbortController();
  mock.cancel.mockClear();
  mock.stream = stream;
  try {
    const run = claude(context(controller.signal));
    await vi.waitFor(() => expect(hooks.steer).toBeTypeOf("function"));
    push({ type: "system", subtype: "init", session_id: "s", capabilities: ["msg_lifecycle_v1"] });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const refused = crypto.randomUUID(),
      pending = crypto.randomUUID();
    await hooks.steer!({ id: refused, text: "/unknown", attachments: [] });
    await hooks.steer!({ id: pending, text: "after this", attachments: [] });
    push(lifecycle(refused, "refused"));
    await vi.waitFor(() => expect(states).toContainEqual([refused, "dropped"]));
    controller.abort();
    push(null);
    await run.catch(() => {});
    // Taken back from the CLI before the Stop, never left to start a turn.
    expect(mock.cancel.mock.calls.map(([uuid]) => uuid)).toEqual([pending]);
    expect(states).toEqual([
      [refused, "dropped"],
      [pending, "dropped"],
    ]);
  } finally {
    mock.stream = undefined;
  }
});

// The frames of a real CLI 0.3.311 session: the shell says nothing for as long
// as it runs, so the steer is what speaks first after the parent's result.
it("wakes a parent paused on a silent background shell, and the shell goes on", async () => {
  const phases: string[] = [];
  const states: [string, string][] = [];
  const sent: any[] = [];
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  let finishShell!: () => void;
  const shell = new Promise<void>((resolve) => (finishShell = resolve));
  const task = { task_id: "b44altmd0", session_id: "s", uuid: "task" };
  mock.stream = async function* (prompt) {
    const input = prompt[Symbol.asyncIterator]();
    await input.next();
    yield { type: "system", subtype: "init", session_id: "s", capabilities: ["msg_lifecycle_v1"] };
    yield { type: "system", subtype: "task_started", task_type: "local_bash", ...task };
    yield said("STARTED");
    yield { type: "result", subtype: "success" };
    sent.push((await input.next()).value);
    yield lifecycle(sent[0].uuid, "queued");
    yield lifecycle(sent[0].uuid, "started");
    yield { type: "system", subtype: "init", session_id: "s" };
    yield said("Four");
    yield { type: "result", subtype: "success" };
    yield lifecycle(sent[0].uuid, "completed");
    await shell;
    yield { type: "system", subtype: "task_notification", status: "completed", ...task };
    yield { type: "system", subtype: "init", session_id: "s" };
    yield said("The shell finished");
    yield { type: "result", subtype: "success" };
  };
  try {
    const run = claude(
      steerContext({
        emit: (e) => {
          if (e.type === "turn.phase") phases.push(e.phase);
        },
        registerSteer: (fn) => {
          steer = fn;
          return () => {};
        },
        inputState: (queueId, state) => states.push([queueId, state]),
      }),
    );
    await vi.waitFor(() => expect(phases).toEqual(["waiting_for_agents"]));
    const id = crypto.randomUUID();
    await expect(steer({ id, text: "2+2?", attachments: [] })).resolves.toMatchObject({
      delivery: "input_channel",
    });
    await vi.waitFor(() =>
      expect(phases).toEqual(["waiting_for_agents", "working", "waiting_for_agents"]),
    );
    expect(sent[0]).toMatchObject({ uuid: id, message: { content: "2+2?" } });
    expect(states).toEqual([
      [id, "queued"],
      [id, "seen"],
    ]);
    finishShell();
    await run;
    expect(phases.at(-1)).toBe("working");
    await expect(steer({ id, text: "late", attachments: [] })).rejects.toThrow("finished");
  } finally {
    mock.stream = undefined;
  }
});
it("says a steer came too late while the turn is closing, so it can open the next one", async () => {
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  let sampled!: () => void;
  const sampling = new Promise<void>((resolve) => (sampled = resolve));
  let closing!: () => void;
  const atResult = new Promise<void>((resolve) => (closing = resolve));
  // The last reading of the context holds the run open after its result.
  mock.contextUsage = async () => {
    await sampling;
    return {};
  };
  mock.stream = async function* (prompt) {
    const input = prompt[Symbol.asyncIterator]();
    await input.next();
    yield { type: "system", subtype: "init", session_id: "s" };
    yield said("Done");
    yield { type: "result", subtype: "success" };
    closing();
    await new Promise(() => {});
  };
  try {
    const run = claude(
      steerContext({
        registerSteer: (fn) => {
          steer = fn;
          return () => {};
        },
      }),
    );
    await atResult;
    await expect(
      steer({ id: crypto.randomUUID(), text: "late", attachments: [] }),
    ).rejects.toMatchObject({ closing: true });
    sampled();
    await run;
  } finally {
    mock.stream = undefined;
    mock.contextUsage = undefined;
  }
});

// Frames of a real CLI 0.3.311: the interrupt's ack comes first, then the last
// words, its note and an error result, with a shell still alive behind them.
it("keeps a stopped turn's last frames in its run, which ends interrupted and not failed", async () => {
  const events: Event[] = [];
  const controller = new AbortController();
  let release!: () => void;
  const interrupted = new Promise<void>((resolve) => (release = resolve));
  mock.interrupt.mockClear();
  mock.interrupt.mockImplementationOnce(async () => release());
  const task = { task_id: "b44altmd0", session_id: "s", uuid: "task" };
  mock.stream = async function* (prompt) {
    const input = prompt[Symbol.asyncIterator]();
    await input.next();
    yield { type: "system", subtype: "init", session_id: "s" };
    yield { type: "system", subtype: "task_started", task_type: "local_bash", ...task };
    yield said("A first");
    controller.abort();
    await interrupted;
    await new Promise((resolve) => setTimeout(resolve, 20));
    yield said("A last word");
    yield {
      type: "user",
      uuid: crypto.randomUUID(),
      message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] },
    };
    yield {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      errors: ["[ede_diagnostic] result_type=user last_content_type=n/a stop_reason=null"],
    };
    await new Promise(() => {});
  };
  let kept: unknown;
  try {
    await claude(
      steerContext({
        signal: controller.signal,
        emit: (e) => {
          events.push(e);
        },
        keepRuntime: (runtime) => {
          kept = runtime;
        },
      }),
    );
    expect(mock.interrupt).toHaveBeenCalledOnce();
    expect(kept).toBeDefined();
    const texts = events.flatMap((e) => (e.type === "item.start" ? [e.item.text] : e.type === "item.part" ? [e.text] : []));
    expect(texts.join(" ")).toContain("A last word");
    expect(texts.join(" ")).not.toContain("Request interrupted");
    expect(events.some((e) => e.type === "item.start" && e.item.kind === "user")).toBe(false);
  } finally {
    mock.stream = undefined;
    await (kept as { close?: () => Promise<void> } | undefined)?.close?.();
  }
});
it("changes the permissions of a parent waiting on its work", async () => {
  const phases: string[] = [];
  let setMode!: Parameters<NonNullable<ProviderContext["registerPermissionControl"]>>[0];
  let finishShell!: () => void;
  const shell = new Promise<void>((resolve) => (finishShell = resolve));
  const task = { task_id: "b44altmd0", session_id: "s", uuid: "task" };
  mock.setPermissionMode.mockClear();
  mock.stream = async function* (prompt) {
    const input = prompt[Symbol.asyncIterator]();
    await input.next();
    yield { type: "system", subtype: "init", session_id: "s", permissionMode: "default" };
    yield { type: "system", subtype: "task_started", task_type: "local_bash", ...task };
    yield said("STARTED");
    yield { type: "result", subtype: "success" };
    await shell;
    yield { type: "system", subtype: "task_notification", status: "completed", ...task };
    yield { type: "system", subtype: "init", session_id: "s" };
    yield said("The shell finished");
    yield { type: "result", subtype: "success" };
  };
  try {
    const run = claude(
      steerContext({
        emit: (e) => {
          if (e.type === "turn.phase") phases.push(e.phase);
        },
        registerPermissionControl: (fn) => {
          setMode = fn;
          return () => {};
        },
      }),
    );
    await vi.waitFor(() => expect(phases).toEqual(["waiting_for_agents"]));
    await expect(setMode("auto")).resolves.toBe(true);
    expect(mock.setPermissionMode).toHaveBeenCalledOnce();
    finishShell();
    await run;
    // The next turn of the parent shows from its init on.
    expect(phases).toEqual(["waiting_for_agents", "working"]);
  } finally {
    mock.stream = undefined;
  }
});
it("answers a message on a resumed session whose agents were lost, past the CLI's empty turn for them", async () => {
  // The frames Claude Code 0.3.321 sent on 2026-11-14 when a session was resumed
  // after the process that ran its background agent had been closed: the lost
  // agent's outcome, an empty turn of the CLI's own (no model call), then the
  // turn that answers the message.
  const events: Event[] = [];
  const lost = { task_id: "a5f4ac025e767e66f", session_id: "s" };
  let resumed = false;
  mock.stream = async function* (prompt) {
    const input = prompt[Symbol.asyncIterator]();
    await input.next();
    yield { type: "system", subtype: "task_notification", status: "stopped", uuid: crypto.randomUUID(), ...lost };
    yield { type: "system", subtype: "init", session_id: "s", uuid: crypto.randomUUID() };
    yield { type: "result", subtype: "success", result: "", num_turns: 0, is_error: false, uuid: crypto.randomUUID() };
    await new Promise((resolve) => setTimeout(resolve, 20));
    resumed = true;
    yield { type: "system", subtype: "init", session_id: "s", uuid: crypto.randomUUID() };
    yield said("pronto");
    yield { type: "result", subtype: "success", result: "pronto", num_turns: 1, is_error: false, uuid: crypto.randomUUID() };
  };
  let kept: unknown;
  try {
    await claude(
      steerContext({
        text: "di' solo: pronto",
        session: { nativeId: "s" } as ProviderContext["session"],
        agents: [{ agentId: "agent-1", name: "Ricerca", taskId: lost.task_id, toolUseIds: ["toolu_1"], kind: "agent", activationId: "activation-1" }],
        emit: (e) => {
          events.push(e);
        },
        keepRuntime: (runtime) => {
          kept = runtime;
        },
      }),
    );
    expect(resumed).toBe(true);
    const texts = events.flatMap((e) => (e.type === "item.start" ? [e.item.text] : e.type === "item.part" ? [e.text] : []));
    expect(texts.join(" ")).toContain("pronto");
    // The lost agent ends as the CLI says, on its saved activation: no new start.
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item.update",
        itemId: "activation-1",
        patch: expect.objectContaining({ activity: expect.objectContaining({ agentStatus: "stopped", resolution: "provider" }) }),
      }),
    );
    // Nothing of the answer is left for a turn of its own.
    expect(kept).toBeUndefined();
  } finally {
    mock.stream = undefined;
    await (kept as { close?: () => Promise<void> } | undefined)?.close?.();
  }
});

it("does not end the person's message as answered when the CLI never answers it after the lost tasks' empty turn: interrupted, said once, kept for Riprendi", async () => {
  // The independent review of 14 November 2026: the 20 seconds ran out, the turn ended
  // completed with no answer, and the message was lost in silence.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let reached = false;
  let release!: () => void;
  mock.stream = async function* (prompt) {
    await prompt[Symbol.asyncIterator]().next();
    yield { type: "system", subtype: "task_notification", task_id: "lost", status: "stopped", session_id: "s", uuid: crypto.randomUUID() };
    yield { type: "system", subtype: "init", session_id: "s", uuid: crypto.randomUUID() };
    yield { type: "result", subtype: "success", result: "", num_turns: 0, is_error: false, uuid: crypto.randomUUID() };
    reached = true;
    // A CLI still alive that never starts the prompt's turn.
    await new Promise<void>((resolve) => (release = resolve));
  };
  const events: Event[] = [];
  let outcome: unknown;
  const run = claude(
    steerContext({
      text: "di' solo: pronto",
      session: { nativeId: "s" } as ProviderContext["session"],
      emit: (e) => void events.push(e),
    }),
  ).then(
    () => (outcome = "completed"),
    (error) => (outcome = error),
  );
  try {
    await vi.waitFor(() => expect(reached).toBe(true));
    await vi.advanceTimersByTimeAsync(20_001);
    await run;
    expect(outcome).toBeInstanceOf(ProviderInterrupted);
    expect(events.filter((e) => e.type === "item.start" && e.item.kind === "assistant")).toEqual([]);
    const notices = events.flatMap((e) => (e.type === "item.start" && e.item.kind === "notice" ? [e.item] : []));
    expect(notices.map((n) => n.title)).toEqual(["Nessuna risposta"]);
    // Its words follow its start, as a notice's do.
    expect(JSON.stringify(events.filter((e) => "itemId" in e && e.itemId === notices[0]!.id))).toMatch(/Riprendi/);
  } finally {
    release?.();
    mock.stream = undefined;
    vi.useRealTimers();
  }
});

it("goes on with a new session when the kept one it was given has closed, for a turn with a prompt", async () => {
  mock.messages = [];
  const closed = await ClaudeSession.open({ cwd: tmpdir(), env: {}, instruction: "", permissionMode: "ask" }, "old");
  await closed.close();
  expect(closed.closed).toBe(true);
  mock.messages = [
    { type: "system", subtype: "init", session_id: "s", uuid: crypto.randomUUID() },
    said("pronto"),
    { type: "result", subtype: "success", result: "pronto", num_turns: 1, is_error: false, uuid: crypto.randomUUID() },
  ];
  const events: Event[] = [];
  try {
    await claude(steerContext({ text: "di' solo: pronto", runtime: closed, emit: (e) => void events.push(e) }));
    const texts = events.flatMap((e) => (e.type === "item.start" ? [e.item.text] : e.type === "item.part" ? [e.text] : []));
    expect(texts.join(" ")).toContain("pronto");
  } finally {
    mock.messages = [];
  }
});

it("asks for a turn of its own between turns only when something is to be taken up: a task's report, not a sub-agent's progress", async () => {
  // 2026-11-14: a sub-agent's first frame after a Stop opened «Ripresa automatica: un agente
  // in background ha riportato il suo esito» before anything had reported.
  const queue: unknown[] = [];
  let wake: (() => void) | undefined;
  let done = false;
  mock.stream = async function* () {
    for (;;) {
      while (queue.length) yield queue.shift();
      if (done) return;
      await new Promise<void>((resolve) => (wake = resolve));
    }
  };
  const session = await ClaudeSession.open({ cwd: tmpdir(), env: {}, instruction: "", permissionMode: "ask" }, "hello");
  const asked = vi.fn();
  session.onContinuation = asked;
  void session.start();
  const send = async (m: unknown) => {
    queue.push(m);
    wake?.();
    await new Promise((resolve) => setTimeout(resolve, 5));
  };
  try {
    // As Claude Code 0.3.321 sent them on 2026-11-14 after a Stop: the sub-agent's long Bash
    // becomes a task of its own with no parent_tool_use_id, and reports before the agent does.
    const of = { parent_tool_use_id: "toolu_agent", session_id: "s", uuid: crypto.randomUUID() };
    await send({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_bash", name: "Bash", input: {} }] }, ...of });
    await send({ type: "system", subtype: "task_started", task_id: "bash1", task_type: "local_bash", tool_use_id: "toolu_bash", session_id: "s", uuid: crypto.randomUUID() });
    await send({ type: "tool_progress", tool_use_id: "toolu_bash", tool_name: "Bash", elapsed_time_seconds: 5, ...of });
    await send({ type: "system", subtype: "task_notification", task_id: "bash1", status: "completed", session_id: "s", uuid: crypto.randomUUID() });
    await send({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_bash", content: "ok" }] }, ...of });
    await send({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "fatto" }] }, ...of });
    expect(asked).not.toHaveBeenCalled();
    expect(session.pendingActivity()).toBe(false);
    await send({ type: "system", subtype: "task_notification", task_id: "t1", status: "completed", session_id: "s", uuid: crypto.randomUUID() });
    expect(asked).toHaveBeenCalledTimes(1);
    expect(session.wakeCause()).toBe("report");
    expect(session.pendingActivity()).toBe(true);
  } finally {
    done = true;
    wake?.();
    mock.stream = undefined;
    await session.close();
  }
});

it("ends a Stop at once when the parent is paused on its background agent, though the CLI does not acknowledge the interrupt, and keeps the session for the agent", async () => {
  // Claude Code 0.3.321, 2026-11-14: the interrupt went unanswered while the sub-agent's tool
  // ran (57 s), and the Stop held the turn open all that time.
  let release!: () => void;
  mock.stream = async function* (prompt) {
    await prompt[Symbol.asyncIterator]().next();
    yield { type: "system", subtype: "init", session_id: "s", uuid: crypto.randomUUID() };
    yield { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_agent", name: "Agent", input: { run_in_background: true } }] }, parent_tool_use_id: null, session_id: "s", uuid: crypto.randomUUID() };
    yield { type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "agent1", task_type: "local_agent" }], session_id: "s", uuid: crypto.randomUUID() };
    yield { type: "system", subtype: "task_started", task_id: "agent1", task_type: "local_agent", tool_use_id: "toolu_agent", session_id: "s", uuid: crypto.randomUUID() };
    yield said("aspetto");
    yield { type: "result", subtype: "success", result: "aspetto", num_turns: 2, is_error: false, uuid: crypto.randomUUID() };
    await new Promise<void>((resolve) => (release = resolve));
  };
  mock.interrupt.mockImplementationOnce(() => new Promise<void>(() => {}));
  const controller = new AbortController();
  let kept: { close(): Promise<void> } | undefined;
  let paused = false;
  try {
    const run = claude(
      steerContext({
        text: "lavora",
        signal: controller.signal,
        emit: (e) => {
          if (e.type === "turn.phase" && e.phase === "waiting_for_agents") paused = true;
        },
        keepRuntime: (runtime) => void (kept = runtime as never),
      }),
    );
    await vi.waitFor(() => expect(paused).toBe(true));
    const stoppedAt = Date.now();
    controller.abort();
    await run;
    expect(Date.now() - stoppedAt).toBeLessThan(2000);
    expect(kept).toBeDefined();
  } finally {
    release?.();
    mock.stream = undefined;
    await kept?.close();
  }
});

// Astra's second reading of 48ffe8e8 (review-tests/second-claude.test.ts), as a tracked test, and
// what the default profile's CLI reports deciding the remedy (rule C).
describe("what a refusal on the default profile needs: what its CLI reports it signs in with", () => {
  const refusal = (extra: Partial<ProviderContext> = {}) =>
    claude({
      conversationId: "c", runId: "r", turnId: "t", provider: "claude", cwd: "/tmp", model: "", text: "test", instruction: "",
      session: null, signal: new AbortController().signal, env: {},
      claudeLaunch: { instanceId: "claude:default", key: "claude:default" }, emit() {}, approve: async () => ({ allow: false }),
      ...extra,
    } as ProviderContext).catch((e) => e);
  afterEach(() => {
    mock.account = undefined;
    mock.messages = [];
  });

  it("S6 default Claude with an inherited API key must not request a subscription login", async () => {
    mock.messages = [{ type: "system", subtype: "init", session_id: "fixture" }, { type: "result", is_error: true, api_error_status: 401, result: "Unauthorized" }];
    const error = await refusal({ env: { ANTHROPIC_API_KEY: "fixture-only" } });
    expect(error.failure.class).toBe("auth");
    expect(error.failure.need).not.toBe("signin");
  });

  it("a key its CLI reported at the turn's start: the key", async () => {
    mock.messages = [{ type: "system", subtype: "init", session_id: "fixture", apiKeySource: "ANTHROPIC_API_KEY" }, { type: "result", is_error: true, api_error_status: 401, result: "Unauthorized" }];
    expect((await refusal()).failure).toMatchObject({ class: "auth", need: "key" });
  });

  it("a claude.ai sign-in its CLI reported as its account: a sign-in", async () => {
    mock.account = { apiProvider: "firstParty", apiKeySource: "none", tokenSource: "claude.ai", email: "fixture@example.test" };
    mock.messages = [{ type: "system", subtype: "init", session_id: "fixture", apiKeySource: "none" }, { type: "result", is_error: true, api_error_status: 401, result: "Unauthorized" }];
    expect((await refusal()).failure).toMatchObject({ class: "auth", need: "signin" });
  });

  // Astra's third reading of 0b6893f6 (review-tests/third-claude.test.ts). Adapted only in how the
  // SDK stand-in gives its account: this file's `mock.account`, with the proof's own values.
  it("T7 the current Claude turn reports an API key after the session reported a login", async () => {
    mock.account = { apiProvider: "firstParty", apiKeySource: "none", email: "previous@example.test" };
    mock.messages = [{ type: "system", subtype: "init", session_id: "fixture", apiKeySource: "ANTHROPIC_API_KEY" }, { type: "result", is_error: true, api_error_status: 401, result: "Unauthorized" }];
    const error = await refusal({ env: { ANTHROPIC_API_KEY: "fixture-only" } });
    expect(error.failure.class).toBe("auth");
    expect(error.failure.need).not.toBe("signin");
    expect(error.failure.need).toBe("key");
  });

  it("a turn with no key after a session that said a key: irreconcilable, no remedy named", async () => {
    mock.account = { apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY" };
    mock.messages = [{ type: "system", subtype: "init", session_id: "fixture", apiKeySource: "none" }, { type: "result", is_error: true, api_error_status: 401, result: "Unauthorized" }];
    const error = await refusal();
    expect(error.failure.class).toBe("auth");
    expect(error.failure.need).toBeUndefined();
  });

  it("nothing reported: no remedy named", async () => {
    mock.messages = [{ type: "system", subtype: "init", session_id: "fixture", apiKeySource: "none" }, { type: "result", is_error: true, api_error_status: 401, result: "Unauthorized" }];
    const error = await refusal();
    expect(error.failure.class).toBe("auth");
    expect(error.failure.need).toBeUndefined();
  });
});
