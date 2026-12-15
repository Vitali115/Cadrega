import { beforeEach, expect, it, vi } from "vitest";
import type { Event, Session } from "@cadrega/contracts";
import type { ProviderContext } from "./types";
const mock = vi.hoisted(() => ({ rpc: null as any, failLoad: false, failAuth: null as Error | null, failPrompt: null as Error | null }));
// The real error class stays: Grok's border reads it (failure.ts `grokFailure`).
vi.mock("./json-rpc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./json-rpc")>()),
  JsonRpcProcess: class {
    onMessage: (m: any) => void = () => {};
    onExit: (e: Error) => void = () => {};
    requests: { method: string; params: any; timeout?: number }[] = [];
    send = vi.fn();
    dispose = vi.fn(async () => {});
    resolvePrompt!: (value: any) => void;
    constructor(
      public binary: string,
      public args: string[],
      public cwd: string,
      public env: any,
    ) {
      mock.rpc = this;
    }
    async request(method: string, params: any, timeout?: number) {
      this.requests.push({ method, params, timeout });
      if (method === "initialize")
        return {
          agentCapabilities: {
            loadSession: true,
            mcpCapabilities: { http: true },
            promptCapabilities: { image: false },
          },
          authMethods: [{ id: "cached_token" }],
          _meta: { modelState: models },
        };
      if (method === "authenticate" && mock.failAuth) throw mock.failAuth;
      if (method === "session/new") return { sessionId: "native", models };
      if (method === "session/load") {
        if (mock.failLoad) throw new Error("missing native session");
        this.onMessage({
          method: "session/update",
          params: {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "OLD REPLAY" },
            },
            _meta: { isReplay: true },
          },
        });
        return { models };
      }
      if (method === "_x.ai/session/info")
        return {
          result: {
            turnIndex: this.requests.some((r) => r.method === "session/prompt")
              ? 1
              : 0,
            model: "grok-real",
            context: {
              used: 123,
              total: 500000,
              autoCompactThresholdPercent: 80,
            },
          },
        };
      if (method === "_x.ai/interject") return { status: "queued" };
      if (method === "session/prompt" && mock.failPrompt) throw mock.failPrompt;
      if (method === "session/prompt")
        return new Promise((resolve) => {
          this.resolvePrompt = resolve;
        });
      return {};
    }
  },
}));
const models = {
  currentModelId: "grok-real",
  availableModels: [
    {
      modelId: "grok-real",
      name: "Grok",
      _meta: {
        totalContextTokens: 500000,
        reasoningEfforts: [{ value: "high", default: true }],
      },
    },
  ],
};
import { grok, grokAnswers, grokPermissionOptions } from "./grok";
import { grokModels, grokPrompt } from "./grok-protocol";
const tick = () => new Promise<void>((r) => setImmediate(r));
const events: Event[] = [];
function context(extra: Partial<ProviderContext> = {}): ProviderContext {
  return {
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "grok",
    cwd: "/tmp",
    model: "",
    text: "hello",
    instruction: "Bot profile and history CLI",
    permissionMode: "ask",
    session: null,
    env: {},
    signal: new AbortController().signal,
    emit: (e) => events.push(e),
    approve: async () => ({ allow: true }),
    ...extra,
  };
}
function update(u: any, sid = "native", meta: any = {}) {
  mock.rpc.onMessage({
    method: "session/update",
    params: { sessionId: sid, update: u, _meta: meta },
  });
}
beforeEach(() => {
  events.length = 0;
  mock.failLoad = false;
  mock.failAuth = null;
  mock.failPrompt = null;
});
it("uses the native catalog without invented efforts, model IDs or speed tiers", () => {
  expect(grokModels(models)).toEqual([
    expect.objectContaining({
      provider: "grok",
      model: "grok-real",
      efforts: ["high"],
      effort: "high",
      fast: false,
      isDefault: true,
    }),
  ]);
});
it("starts an isolated ACP process with current instructions, scoped Canvas/Browser and no prompt timeout", async () => {
  const run = grok(
    context({
      bot: true,
      permissionMode: "fullAccess",
      canvas: { url: "http://127.0.0.1/canvas", token: "canvas-token" },
      browser: { url: "http://127.0.0.1/browser", token: "browser-token" },
      orchestra: { url: "http://127.0.0.1/orchestra", token: "orchestra-token" },
    }),
  );
  await tick();
  expect(mock.rpc.args).toEqual(
    expect.arrayContaining(["--no-leader", "bypassPermissions"]),
  );
  const setup = mock.rpc.requests.find((r: any) => r.method === "session/new");
  expect(setup.params.mcpServers).toEqual([
    {
      type: "http",
      name: "cadrega_browser",
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/browser$/),
      headers: [
        { name: "Authorization", value: expect.stringMatching(/^Bearer /) },
      ],
    },
    {
      type: "http",
      name: "cadrega_canvas",
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/canvas$/),
      headers: [
        { name: "Authorization", value: expect.stringMatching(/^Bearer /) },
      ],
    },
    {
      type: "http",
      name: "cadrega_orchestra",
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/orchestra$/),
      headers: [
        { name: "Authorization", value: expect.stringMatching(/^Bearer /) },
      ],
    },
  ]);
  // The session bridge holds the core's token: the native process never sees it.
  expect(JSON.stringify(setup.params.mcpServers)).not.toContain("orchestra-token");
  expect(
    mock.rpc.requests.find((r: any) => r.method === "session/prompt").timeout,
  ).toBe(0);
  expect(
    mock.rpc.requests.find((r: any) => r.method === "session/prompt").params
      .prompt[0].text,
  ).toContain("Bot profile and history CLI");
  update(
    {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Hello" },
    },
    "foreign",
  );
  update(
    {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Answer" },
    },
    "native",
    { eventId: "1" },
  );
  update(
    {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "Answer" },
    },
    "native",
    { eventId: "1" },
  );
  mock.rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
  expect(
    events
      .filter((e) => e.type === "item.part")
      .map((e) => (e.type === "item.part" ? e.text : ""))
      .join(""),
  ).toBe("Answer");
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "turn.native",
      checkpoint: { kind: "grok-prompt", id: "0" },
    }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "context.updated",
      observation: expect.objectContaining({
        used: 123,
        capacity: 500000,
        autoCompactThreshold: 400000,
      }),
    }),
  );
  expect(mock.rpc.dispose).toHaveBeenCalled();
});
it("resumes the original session and suppresses both setup replay and late replay", async () => {
  const run = grok(context({ session: { nativeId: "native" } as Session }));
  await tick();
  update(
    { sessionUpdate: "agent_message_chunk", content: { text: "LATE OLD" } },
    "native",
    { isReplay: true },
  );
  update({ sessionUpdate: "agent_message_chunk", content: { text: "new" } });
  mock.rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
  expect(mock.rpc.requests.some((r: any) => r.method === "session/new")).toBe(
    false,
  );
  expect(
    events
      .filter((e) => e.type === "item.part")
      .map((e) => (e.type === "item.part" ? e.text : ""))
      .join(""),
  ).toBe("new");
});
it("classifies a refusal of the account at its own border: its JSON-RPC answer, by how the session signed in", async () => {
  const { ProviderFailure } = await import("./failure");
  const { RpcRequestError } = await import("./json-rpc");
  // Signed in with Grok's cached login: ACP's «authentication required» on the prompt is a sign-in.
  mock.failPrompt = new RpcRequestError(-32000, "Authentication required for fixture.person@example.test");
  const refused = await grok(context()).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(ProviderFailure);
  expect((refused as InstanceType<typeof ProviderFailure>).failure).toMatchObject({ class: "auth", evidence: "structured", need: "signin" });
  // The same refusal at `authenticate`.
  mock.failPrompt = null;
  mock.failAuth = new RpcRequestError(-32000, "Authentication required");
  const atSignIn = await grok(context()).catch((e: unknown) => e);
  expect((atSignIn as InstanceType<typeof ProviderFailure>).failure).toMatchObject({ class: "auth", need: "signin" });
  // Its words, or a local error, are no refusal: they leave as they are.
  mock.failAuth = null;
  mock.failPrompt = new Error("401 Unauthorized: billing /tmp/402.json");
  const words = await grok(context()).catch((e: unknown) => e);
  expect(words).not.toBeInstanceOf(ProviderFailure);
  mock.failPrompt = new RpcRequestError(-32603, "401 Unauthorized");
  expect(await grok(context()).catch((e: unknown) => e)).not.toBeInstanceOf(ProviderFailure);
});
it("does not replace a failed native resume with a new session", async () => {
  mock.failLoad = true;
  await expect(
    grok(context({ session: { nativeId: "native" } as Session })),
  ).rejects.toThrow("missing native session");
  expect(mock.rpc.requests.some((r: any) => r.method === "session/new")).toBe(
    false,
  );
});
it("answers Bot questions and keeps free text distinct from chosen native labels", async () => {
  const approve = vi.fn(async () => ({
    allow: true,
    answers: { "question-1": ["Blue", "Dark shade"] },
  }));
  const run = grok(context({ bot: true, approve }));
  await tick();
  mock.rpc.onMessage({
    id: 4,
    method: "_x.ai/ask_user_question",
    params: {
      sessionId: "native",
      toolCallId: "q",
      questions: [{ question: "Color?", options: [{ label: "Blue" }] }],
    },
  });
  await tick();
  expect(approve).toHaveBeenCalledWith(
    expect.objectContaining({
      questions: [
        expect.objectContaining({ id: "question-1", options: ["Blue"] }),
      ],
    }),
    expect.any(AbortSignal),
  );
  expect(mock.rpc.send).toHaveBeenCalledWith({
    id: 4,
    result: {
      outcome: "accepted",
      answers: { "Color?": ["Blue"] },
      annotations: { "Color?": { notes: "Dark shade" } },
    },
  });
  mock.rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});
it("preserves native permission IDs and never invents a remembered grant", async () => {
  const approve = vi.fn(async () => ({ allow: true, optionId: "once" }));
  const run = grok(context({ approve }));
  await tick();
  mock.rpc.onMessage({
    id: 8,
    method: "session/request_permission",
    params: {
      sessionId: "native",
      toolCall: {
        toolCallId: "cmd",
        title: "shell",
        rawInput: { command: "pwd" },
      },
      options: [
        { optionId: "native-allow", kind: "allow_once", name: "Allow" },
      ],
    },
  });
  await tick();
  expect(mock.rpc.send).toHaveBeenCalledWith({
    id: 8,
    result: { outcome: { outcome: "selected", optionId: "native-allow" } },
  });
  expect(
    grokPermissionOptions([{ optionId: "unknown", kind: "something" }]).options,
  ).toHaveLength(1);
  mock.rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});
it("accepts only a correlated completion fallback and surfaces native quota failures", async () => {
  const run = grok(context());
  const checked = expect(run).rejects.toThrow("Grok stopped: rate_limit");
  await tick();
  mock.rpc.onMessage({
    method: "_x.ai/queue/changed",
    params: { sessionId: "native", runningPromptId: "active" },
  });
  mock.rpc.onMessage({
    method: "_x.ai/session/prompt_complete",
    params: { sessionId: "native", promptId: "stale", stopReason: "end_turn" },
  });
  expect(mock.rpc.dispose).not.toHaveBeenCalled();
  mock.rpc.onMessage({
    method: "_x.ai/session/prompt_complete",
    params: {
      sessionId: "native",
      promptId: "active",
      stopReason: "rate_limit",
    },
  });
  await checked;
  expect(events.some((e) => e.type === "turn.native" && e.checkpoint)).toBe(
    false,
  );
});
it("sends steering through native interjection and unregisters at completion", async () => {
  let steer: any;
  const unregister = vi.fn();
  const run = grok(
    context({
      registerSteer: (send) => {
        steer = send;
        return unregister;
      },
    }),
  );
  await tick();
  await expect(
    steer({ id: "input-1", text: "change direction", attachments: [] }),
  ).resolves.toEqual({ delivery: "provider" });
  expect(mock.rpc.requests).toContainEqual(
    expect.objectContaining({
      method: "_x.ai/interject",
      params: expect.objectContaining({
        interjectionId: "input-1",
        text: "change direction",
      }),
    }),
  );
  mock.rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
  expect(unregister).toHaveBeenCalled();
  await expect(
    steer({ id: "late", text: "late", attachments: [] }),
  ).rejects.toThrow("finished");
});
it("cancels pending questions, reaps its process and never checkpoints an interrupted turn", async () => {
  const controller = new AbortController();
  const approve = vi.fn(
    (_r: any, signal?: AbortSignal) =>
      new Promise<{ allow: boolean }>((resolve) =>
        signal?.addEventListener("abort", () => resolve({ allow: false })),
      ),
  );
  const run = grok(context({ signal: controller.signal, approve }));
  const checked = expect(run).rejects.toThrow("interrupted");
  await tick();
  mock.rpc.onMessage({
    id: 2,
    method: "_x.ai/ask_user_question",
    params: {
      sessionId: "native",
      questions: [{ question: "Which?", options: [] }],
    },
  });
  await tick();
  controller.abort();
  await checked;
  expect(mock.rpc.send).toHaveBeenCalledWith({
    method: "session/cancel",
    params: { sessionId: "native" },
  });
  expect(mock.rpc.dispose).toHaveBeenCalled();
  expect(events.some((e) => e.type === "turn.native" && e.checkpoint)).toBe(
    false,
  );
});
it("empty and skipped answers cancel the native question", () => {
  expect(
    grokAnswers([{ id: "q", question: "Question", options: [] }], {}),
  ).toEqual({ outcome: "cancelled" });
});

it("applies explicit safe modes when loading a previously privileged session", async () => {
  const run = grok(
    context({
      session: { nativeId: "native" } as Session,
      permissionMode: "ask",
    }),
  );
  await tick();
  expect(
    mock.rpc.requests.find((r: any) => r.method === "session/load").params
      ._meta,
  ).toEqual({ yoloMode: false, autoMode: false });
  expect(mock.rpc.args).toEqual([
    "--permission-mode",
    "default",
    "agent",
    "--no-leader",
    "stdio",
  ]);
  mock.rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});
it("accepts one edit in edit mode but still asks for commands and MCP tools", async () => {
  const approve = vi.fn(async () => ({ allow: false }));
  const run = grok(context({ permissionMode: "acceptEdits", approve }));
  await tick();
  for (const [id, kind] of [
    [1, "edit"],
    [2, "execute"],
    [3, "other"],
  ] as const)
    mock.rpc.onMessage({
      id,
      method: "session/request_permission",
      params: {
        sessionId: "native",
        toolCall: { kind },
        options: [{ kind: "allow_once", optionId: "native-once" }],
      },
    });
  await tick();
  expect(approve).toHaveBeenCalledTimes(2);
  expect(mock.rpc.send).toHaveBeenCalledWith({
    id: 1,
    result: { outcome: { outcome: "selected", optionId: "native-once" } },
  });
  expect(mock.rpc.send).toHaveBeenCalledWith({
    id: 2,
    result: { outcome: { outcome: "cancelled" } },
  });
  mock.rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});
it("retains background children, refreshes scoped MCP access and settles an automatic parent turn_completed", async () => {
  let runtime: any;
  const first = grok(
    context({
      keepRuntime: (r) => {
        runtime = r;
      },
      canvas: { url: "http://127.0.0.1/canvas", token: "old" },
    }),
  );
  await tick();
  mock.rpc.onMessage({
    method: "_x.ai/session_notification",
    params: {
      sessionId: "native",
      update: {
        sessionUpdate: "subagent_spawned",
        subagent_id: "child",
        description: "Worker",
      },
    },
  });
  mock.rpc.resolvePrompt({
    stopReason: "end_turn",
    _meta: { promptId: "first" },
  });
  await first;
  expect(runtime.liveTasks()).toBe(1);
  expect(mock.rpc.dispose).not.toHaveBeenCalled();
  update(
    { sessionUpdate: "agent_message_chunk", content: { text: "child answer" } },
    "child",
  );
  const next = grok(
    context({
      runId: "r2",
      turnId: "t2",
      runtime,
      continuation: true,
      agents: [
        {
          kind: "agent",
          agentId: "stable",
          name: "Worker",
          nativeThreadId: "child",
          toolUseIds: [],
        },
      ],
      canvas: { url: "http://127.0.0.1/canvas", token: "fresh" },
    }),
  );
  await tick();
  mock.rpc.onMessage({
    method: "_x.ai/session_notification",
    params: {
      sessionId: "native",
      update: {
        sessionUpdate: "subagent_finished",
        subagent_id: "child",
        status: "completed",
        output: "child answer",
        will_wake: true,
      },
    },
  });
  update(
    {
      sessionUpdate: "agent_message_chunk",
      content: { text: "parent answer" },
    },
    "native",
    { promptId: "automatic" },
  );
  mock.rpc.onMessage({
    method: "_x.ai/session_notification",
    params: {
      sessionId: "native",
      update: {
        sessionUpdate: "turn_completed",
        prompt_id: "first",
        stop_reason: "end_turn",
      },
    },
  });
  expect(mock.rpc.dispose).not.toHaveBeenCalled();
  mock.rpc.onMessage({
    method: "_x.ai/session_notification",
    params: {
      sessionId: "native",
      update: {
        sessionUpdate: "turn_completed",
        prompt_id: "automatic",
        stop_reason: "end_turn",
      },
    },
  });
  await next;
  expect(
    mock.rpc.requests.filter((r: any) => r.method === "session/prompt"),
  ).toHaveLength(1);
  expect(
    events.filter(
      (e) =>
        e.type === "item.start" &&
        e.item.kind === "assistant" &&
        e.item.agent?.id === "stable",
    ),
  ).toHaveLength(1);
  expect(
    mock.rpc.requests
      .filter((r: any) => r.method === "_x.ai/session/update_mcp_servers")
      .map((r: any) => r.params.sessionId),
  ).toEqual([]);
  expect(mock.rpc.dispose).toHaveBeenCalled();
});
it("does not inline images when the native capability is absent", async () => {
  const prompt = await grokPrompt(
    {
      text: "Inspect",
      attachments: [
        { path: "/not/read.png", type: "image/png", name: "image.png" } as any,
      ],
    },
    false,
  );
  expect(prompt).toHaveLength(1);
  expect(prompt[0]!.text).toContain("/not/read.png");
});
it("stops a child's command in its owner session without cancelling the child", async () => {
  let control: any;
  const run = grok(
    context({
      registerExecutionControl: (handler) => {
        control = handler;
        return () => {};
      },
    }),
  );
  await tick();
  expect(await control({ threadId: "child", taskId: "command" })).toBe(false); // unknown native outcome is not success
  expect(mock.rpc.requests).toContainEqual(
    expect.objectContaining({
      method: "_x.ai/task/kill",
      params: { sessionId: "child", taskId: "command" },
    }),
  );
  expect(
    mock.rpc.requests.some((r: any) => r.method === "_x.ai/subagent/cancel"),
  ).toBe(false);
  mock.rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
});
it("keeps background task rosters scoped to their native owner", async () => {
  let runtime: any;
  const run = grok(
    context({
      keepRuntime: (r) => {
        runtime = r;
      },
    }),
  );
  await tick();
  const notification = (sessionId: string, update: any) =>
    mock.rpc.onMessage({
      method: "_x.ai/session_notification",
      params: { sessionId, update },
    });
  notification("native", {
    sessionUpdate: "subagent_spawned",
    subagent_id: "child",
  });
  notification("native", {
    sessionUpdate: "task_backgrounded",
    task_id: "parent-command",
  });
  notification("child", {
    sessionUpdate: "task_backgrounded",
    task_id: "child-command",
  });
  notification("native", { sessionUpdate: "background_tasks", tasks: [] });
  mock.rpc.resolvePrompt({ stopReason: "end_turn" });
  await run;
  expect(runtime.isLive("parent-command")).toBe(false);
  expect(runtime.isLive("child-command")).toBe(true);
  await expect(runtime.stopTask("child-command")).rejects.toThrow(
    "did not acknowledge",
  );
  expect(mock.rpc.requests).toContainEqual(
    expect.objectContaining({
      method: "_x.ai/task/kill",
      params: { sessionId: "child", taskId: "child-command" },
    }),
  );
  await runtime.close();
});
