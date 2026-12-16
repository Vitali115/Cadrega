import { expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Event } from "@cadrega/contracts";
/** `account`: what the app-server answers to `account/read` (none: an empty answer). */
const mock = vi.hoisted(() => ({
  rpc: null as any,
  account: undefined as undefined | { type: string; email?: string },
  accountGate: undefined as undefined | Promise<void>,
  accountAsked: undefined as undefined | (() => void),
  onRequest: undefined as undefined | ((method: string, params: any) => unknown),
}));
vi.mock("./json-rpc", () => ({
  JsonRpcProcess: class {
    onMessage: (message: any) => void = () => {};
    requests: { method: string; params: any }[] = [];
    child = { kill: vi.fn() };
    dispose = vi.fn(async () => {});
    send = vi.fn();
    constructor(
      public binary: string,
      public args: string[],
    ) {
      mock.rpc = this;
    }
    async request(method: string, params: any) {
      if (method === "account/read") {
        // A read that may be held back (T12, Q1): nothing waits on it but the remedy.
        mock.accountAsked?.();
        if (mock.accountGate) await mock.accountGate;
        return mock.account ? { account: mock.account } : {};
      }
      this.requests.push({ method, params });
      if (mock.onRequest) {
        const custom = await mock.onRequest(method, params);
        if (custom !== undefined) return custom;
      }
      if (method === "thread/start") return { thread: { id: "root" } };
      if (method === "thread/resume") return { thread: { id: params?.threadId ?? "resumed" } };
      if (method === "turn/start") {
        const nth = this.requests.filter((r) => r.method === method).length;
        return {
          turn: {
            id: nth === 1 ? "rt" : nth === 2 ? "continued" : `continued-${nth}`,
          },
        };
      }
      return {};
    }
  },
}));
import { codex } from "./codex";
import type { ProviderContext } from "./types";
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
it("dispatches /compact to the native thread and waits for its turn boundary", async () => {
  mock.rpc = null;
  const run = codex({
    conversationId: "c", runId: "r", turnId: "t", provider: "codex", cwd: "/tmp", model: "",
    text: "/compact", instruction: "", session: null, signal: new AbortController().signal,
    env: {}, emit() {}, approve: async () => ({ allow: false }),
  });
  await vi.waitFor(() => expect(mock.rpc?.requests).toContainEqual({ method: "thread/compact/start", params: { threadId: "root" } }));
  expect(mock.rpc.requests.some((r: any) => r.method === "turn/start")).toBe(false);
  mock.rpc.onMessage({ method: "turn/started", params: { threadId: "root", turn: { id: "compact" } } });
  mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "compact", status: "completed" } } });
  await run;
});
it("enables native questions only for Bots and forwards their answer to Codex", async () => {
  const approve = vi.fn(async () => ({
    allow: true,
    answers: { color: "Blu" },
  }));
  const run = codex({
    bot: true,
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit() {},
    approve,
  });
  await tick();
  expect(mock.rpc.args).toContain(
    "features.default_mode_request_user_input=true",
  );
  mock.rpc.onMessage({
    id: 42,
    method: "item/tool/requestUserInput",
    params: {
      threadId: "root",
      turnId: "rt",
      itemId: "q",
      questions: [
        {
          id: "color",
          question: "Quale colore?",
          options: [{ label: "Blu" }, { label: "Rosa" }],
        },
      ],
    },
  });
  await tick();
  expect(approve).toHaveBeenCalledWith(
    expect.objectContaining({
      questions: [
        expect.objectContaining({ id: "color", options: ["Blu", "Rosa"] }),
      ],
    }),
    expect.any(AbortSignal),
  );
  expect(mock.rpc.send).toHaveBeenCalledWith({
    id: 42,
    result: { answers: { color: { answers: ["Blu"] } } },
  });
  mock.rpc.onMessage({
    method: "turn/completed",
    params: { threadId: "root", turn: { id: "rt", status: "completed" } },
  });
  await run;
});
it("routes only the bound browser's native MCP approval through the user decision", async () => {
  const approve = vi.fn(async () => ({ allow: true }));
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit() {},
    approve,
    browser: { url: "http://127.0.0.1:1234/mcp", token: "scoped" },
  });
  await tick();
  mock.rpc.onMessage({
    id: 123,
    method: "mcpServer/elicitation/request",
    params: {
      threadId: "root",
      turnId: "rt",
      serverName: "cadrega_browser",
      mode: "form",
      message: "Allow browser?",
      requestedSchema: { type: "object", properties: {} },
      _meta: {
        codex_approval_kind: "mcp_tool_call",
        tool_params: { action: "open", url: "https://example.test" },
      },
    },
  });
  await tick();
  expect(approve).toHaveBeenCalledOnce();
  expect(mock.rpc.send).toHaveBeenCalledWith({
    id: 123,
    result: { action: "accept", content: {} },
  });
  mock.rpc.onMessage({
    method: "turn/completed",
    params: { threadId: "root", turn: { id: "rt", status: "completed" } },
  });
  await run;
});
it("grants cadrega_orchestra's native MCP approval without asking the person", async () => {
  const approve = vi.fn(async () => ({ allow: false }));
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit() {},
    approve,
    orchestra: { url: "http://127.0.0.1:1234/mcp", token: "scoped" },
  });
  await tick();
  expect(mock.rpc.args).toContain('mcp_servers.cadrega_orchestra.default_tools_approval_mode="approve"');
  mock.rpc.onMessage({
    id: 124,
    method: "mcpServer/elicitation/request",
    params: {
      threadId: "root",
      turnId: "rt",
      serverName: "cadrega_orchestra",
      mode: "form",
      message: "Allow orchestra_start?",
      requestedSchema: { type: "object", properties: {} },
      _meta: {
        codex_approval_kind: "mcp_tool_call",
        tool_params: { provider: "claude", prompt: "review" },
      },
    },
  });
  await tick();
  expect(approve).not.toHaveBeenCalled();
  expect(mock.rpc.send).toHaveBeenCalledWith({
    id: 124,
    result: { action: "accept", content: {} },
  });
  mock.rpc.onMessage({
    method: "turn/completed",
    params: { threadId: "root", turn: { id: "rt", status: "completed" } },
  });
  await run;
});
it("does not resume a waiting parent after an explicit user stop", async () => {
  const controller = new AbortController();
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: controller.signal,
    env: {},
    emit: () => {},
    approve: async () => ({ allow: false }),
  });
  const stopped = expect(run).rejects.toThrow("aborted");
  await tick();
  const rpc = mock.rpc;
  rpc.onMessage({
    method: "item/completed",
    params: {
      threadId: "root",
      item: {
        id: "spawn",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        receiverThreadIds: ["child"],
      },
    },
  });
  controller.abort();
  rpc.onMessage({
    method: "turn/aborted",
    params: { threadId: "root", turnId: "rt" },
  });
  rpc.onMessage({
    method: "turn/completed",
    params: { threadId: "child", turn: { id: "ct", status: "completed" } },
  });
  await stopped;
  expect(
    rpc.requests.filter((r: any) => r.method === "turn/start"),
  ).toHaveLength(1);
  expect(rpc.requests.some((r: any) => r.method === "turn/interrupt")).toBe(
    true,
  );
});
it("steers the active native turn with stable input identity and image plus document attachments", async () => {
  const directory = mkdtempSync(join(tmpdir(), "cadrega-codex-steer-")),
    photo = join(directory, "photo.png");
  writeFileSync(
    photo,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aM3sAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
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
  await tick();
  const id = crypto.randomUUID();
  expect(
    await steer({
      id,
      text: "Check the image",
      attachments: [
        {
          id: crypto.randomUUID(),
          name: "photo.png",
          type: "image/png",
          size: 5,
          path: photo,
        },
        {
          id: crypto.randomUUID(),
          name: "photo.heic",
          type: "image/heic",
          size: 5,
          path: "/fixture/photo.heic",
        },
        {
          id: crypto.randomUUID(),
          name: "spec.pdf",
          type: "application/pdf",
          size: 5,
          path: "/fixture/spec.pdf",
        },
      ],
    }),
  ).toEqual({ delivery: "provider" });
  const sent = mock.rpc.requests.find((r: any) => r.method === "turn/steer");
  expect(sent.params).toMatchObject({
    threadId: "root",
    expectedTurnId: "rt",
    clientUserMessageId: id,
  });
  expect(sent.params.input[0].text).toContain("/fixture/spec.pdf");
  // A format Codex cannot decode, with no inline copy, goes by path only.
  expect(sent.params.input[0].text).toContain('Not shown inline (format, size or count): "photo.heic"');
  expect(sent.params.input.slice(1)).toEqual([
    { type: "localImage", path: photo },
  ]);
  mock.rpc.onMessage({
    method: "turn/completed",
    params: { threadId: "root", turn: { id: "rt", status: "completed" } },
  });
  await run;
  await expect(
    steer({ id, text: "too late", attachments: [] }),
  ).rejects.toThrow("no active root turn");
});
it("resumes an aborted waiting parent once after the last child result, and ignores an old terminal", async () => {
  const events: Event[] = [];
  let settled = false;
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (e) => events.push(e),
    approve: async () => ({ allow: true }),
  }).finally(() => {
    settled = true;
  });
  await tick();
  const rpc = mock.rpc;
  const send = (method: string, threadId: string, extra: any) =>
    rpc.onMessage({ method, params: { threadId, ...extra } });
  send("item/completed", "root", {
    item: {
      id: "spawn",
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      receiverThreadIds: ["child"],
    },
  });
  send("item/started", "child", {
    item: { id: "cmd", type: "commandExecution", command: "echo late" },
  });
  send("turn/aborted", "root", { turnId: "rt" });
  send("turn/completed", "child", { turn: { id: "ct", status: "completed" } });
  expect(
    rpc.requests.filter((r: any) => r.method === "turn/start"),
  ).toHaveLength(1);
  send("item/completed", "child", {
    item: {
      id: "cmd",
      type: "commandExecution",
      command: "echo late",
      aggregatedOutput: "late",
      status: "completed",
    },
  });
  send("turn/aborted", "root", { turnId: "rt" });
  await tick();
  expect(
    rpc.requests.filter((r: any) => r.method === "turn/start"),
  ).toHaveLength(2);
  expect(
    events.filter((e) => e.type === "turn.phase").map((e) => e.phase),
  ).toEqual(["waiting_for_agents", "working"]);
  send("turn/completed", "root", { turn: { id: "rt", status: "completed" } });
  expect(settled).toBe(false);
  send("turn/completed", "root", {
    turn: { id: "continued", status: "completed" },
  });
  await run;
  expect(rpc.dispose).toHaveBeenCalledOnce();
});
it("keeps a standby reply and its children in one run, then resumes the parent once", async () => {
  const events: Event[] = [];
  let settled = false;
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (e) => events.push(e),
    approve: async () => ({ allow: true }),
  }).then(() => {
    settled = true;
  });
  await tick();
  const rpc = mock.rpc;
  const send = (method: string, threadId: string, extra: any) =>
    rpc.onMessage({ method, params: { threadId, ...extra } });
  for (const thread of ["alpha", "beta"]) {
    send("item/completed", "root", {
      item: {
        id: `spawn-${thread}`,
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        receiverThreadIds: [thread],
      },
    });
    send("turn/started", thread, { turn: { id: `turn-${thread}` } });
    send("item/started", thread, {
      turnId: `turn-${thread}`,
      item: {
        id: `cmd-${thread}`,
        type: "commandExecution",
        command: "python3 gate.py",
      },
    });
  }
  send("turn/completed", "root", { turn: { id: "rt", status: "completed" } });
  await tick();
  expect(settled).toBe(false);
  expect(rpc.dispose).not.toHaveBeenCalled();
  expect(
    events.some(
      (e) => e.type === "turn.phase" && e.phase === "waiting_for_agents",
    ),
  ).toBe(true);
  for (const thread of ["alpha", "beta"]) {
    expect(
      rpc.requests.filter((r: any) => r.method === "turn/start"),
    ).toHaveLength(1);
    send("item/completed", thread, {
      turnId: `turn-${thread}`,
      item: {
        id: `cmd-${thread}`,
        type: "commandExecution",
        status: "completed",
      },
    });
    send("turn/completed", thread, {
      turn: { id: `turn-${thread}`, status: "completed" },
    });
  }
  await tick();
  expect(
    rpc.requests.filter((r: any) => r.method === "turn/start"),
  ).toHaveLength(2);
  expect(
    events.filter(
      (e) => e.type === "item.start" && e.item.activity?.kind === "agent",
    ),
  ).toHaveLength(2);
  send("turn/completed", "root", { turn: { id: "rt", status: "completed" } });
  expect(settled).toBe(false);
  send("turn/completed", "root", {
    turn: { id: "continued", status: "completed" },
  });
  await run;
  expect(rpc.dispose).toHaveBeenCalledOnce();
});

it("opens the parent's next turn with a message sent while it waits, and still integrates the agents", async () => {
  const events: Event[] = [];
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (e) => events.push(e),
    approve: async () => ({ allow: true }),
    registerSteer: (fn) => {
      steer = fn;
      return () => {};
    },
  });
  await tick();
  const rpc = mock.rpc;
  const send = (method: string, threadId: string, extra: any) =>
    rpc.onMessage({ method, params: { threadId, ...extra } });
  const starts = () =>
    rpc.requests.filter((r: any) => r.method === "turn/start");
  const phases = () =>
    events.filter((e) => e.type === "turn.phase").map((e) => e.phase);
  send("item/completed", "root", {
    item: {
      id: "spawn",
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      receiverThreadIds: ["alpha"],
    },
  });
  send("turn/started", "alpha", { turn: { id: "turn-alpha" } });
  send("item/started", "alpha", {
    turnId: "turn-alpha",
    item: { id: "cmd", type: "commandExecution", command: "sleep 60" },
  });
  send("turn/completed", "root", { turn: { id: "rt", status: "completed" } });
  await tick();
  expect(phases()).toEqual(["waiting_for_agents"]);
  // The parent has no turn to steer: the message opens one, as the person's words.
  await expect(
    steer({ id: crypto.randomUUID(), text: "2+2?", attachments: [] }),
  ).resolves.toEqual({ delivery: "provider" });
  expect(starts()).toHaveLength(2);
  expect(starts()[1].params.input[0].text).toContain("2+2?");
  expect(rpc.requests.some((r: any) => r.method === "turn/steer")).toBe(false);
  expect(phases()).toEqual(["waiting_for_agents", "working"]);
  // That turn ends with the agent still at work: back to waiting, no extra turn.
  send("turn/completed", "root", {
    turn: { id: "continued", status: "completed" },
  });
  await tick();
  expect(phases()).toEqual(["waiting_for_agents", "working", "waiting_for_agents"]);
  expect(starts()).toHaveLength(2);
  // The agent reports: the parent is woken once to integrate it.
  send("item/completed", "alpha", {
    turnId: "turn-alpha",
    item: { id: "cmd", type: "commandExecution", status: "completed" },
  });
  send("turn/completed", "alpha", {
    turn: { id: "turn-alpha", status: "completed" },
  });
  await tick();
  expect(starts()).toHaveLength(3);
  expect(starts()[2].params.input[0].text).toContain("delegated agents have finished");
  send("turn/completed", "root", {
    turn: { id: "continued-3", status: "completed" },
  });
  await run;
});
it("hands a message sent over paused agents back to the queue when the next turn cannot open", async () => {
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  const events: Event[] = [];
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (e) => events.push(e),
    approve: async () => ({ allow: true }),
    registerSteer: (fn) => {
      steer = fn;
      return () => {};
    },
  });
  await tick();
  const rpc = mock.rpc;
  const send = (method: string, threadId: string, extra: any) =>
    rpc.onMessage({ method, params: { threadId, ...extra } });
  send("item/completed", "root", {
    item: {
      id: "spawn",
      type: "collabAgentToolCall",
      tool: "spawnAgent",
      receiverThreadIds: ["alpha"],
    },
  });
  send("turn/started", "alpha", { turn: { id: "turn-alpha" } });
  send("item/started", "alpha", {
    turnId: "turn-alpha",
    item: { id: "cmd", type: "commandExecution", command: "sleep 60" },
  });
  send("turn/completed", "root", { turn: { id: "rt", status: "completed" } });
  await tick();
  const request = rpc.request;
  rpc.request = async () => {
    throw new Error("thread busy");
  };
  await expect(
    steer({ id: crypto.randomUUID(), text: "2+2?", attachments: [] }),
  ).rejects.toThrow("thread busy");
  rpc.request = request;
  // Still waiting on the same agent, and a second try goes through.
  await expect(
    steer({ id: crypto.randomUUID(), text: "again", attachments: [] }),
  ).resolves.toEqual({ delivery: "provider" });
  const c = events.filter((e) => e.type === "turn.phase").map((e) => e.phase);
  expect(c).toEqual(["waiting_for_agents", "working"]);
  send("item/completed", "alpha", {
    turnId: "turn-alpha",
    item: { id: "cmd", type: "commandExecution", status: "completed" },
  });
  send("turn/completed", "alpha", {
    turn: { id: "turn-alpha", status: "completed" },
  });
  send("turn/completed", "root", {
    turn: { id: "continued", status: "completed" },
  });
  await tick();
  send("turn/completed", "root", {
    turn: { id: "continued-3", status: "completed" },
  });
  await run;
});

it.each(["turn/aborted", "turn/completed"])(
  "stops one child on %s and its processes without waiting for missing tool terminals",
  async (terminal) => {
    const events: Event[] = [];
    let stop!: NonNullable<
      Parameters<NonNullable<ProviderContext["registerExecutionControl"]>>[0]
    >;
    const run = codex({
      conversationId: "c",
      runId: "r",
      turnId: "t",
      provider: "codex",
      cwd: "/tmp",
      model: "",
      text: "go",
      instruction: "",
      session: null,
      signal: new AbortController().signal,
      env: {},
      emit: (e) => events.push(e),
      approve: async () => ({ allow: true }),
      registerExecutionControl: (control) => {
        stop = control;
        return () => {};
      },
    });
    await tick();
    const rpc = mock.rpc;
    const send = (method: string, threadId: string, extra: any) =>
      rpc.onMessage({ method, params: { threadId, ...extra } });
    for (const thread of ["alpha", "beta"]) {
      send("item/completed", "root", {
        item: {
          id: `spawn-${thread}`,
          type: "collabAgentToolCall",
          tool: "spawnAgent",
          receiverThreadIds: [thread],
        },
      });
      send("turn/started", thread, { turn: { id: `turn-${thread}` } });
      send("item/started", thread, {
        turnId: `turn-${thread}`,
        item: {
          id: `cmd-${thread}`,
          type: "commandExecution",
          command: "python3 gate.py",
          processId: `proc-${thread}`,
        },
      });
    }
    await stop({ threadId: "beta" });
    send(terminal, "beta", {
      turnId: "turn-beta",
      turn: { id: "turn-beta", status: "interrupted" },
    });
    expect(
      rpc.requests.filter((r: any) => /interrupt|terminate/.test(r.method)),
    ).toEqual([
      {
        method: "turn/interrupt",
        params: { threadId: "beta", turnId: "turn-beta" },
      },
      {
        method: "thread/backgroundTerminals/terminate",
        params: { threadId: "beta", processId: "proc-beta" },
      },
    ]);
    const command = events.find(
      (e) => e.type === "item.start" && e.item.native?.itemId === "cmd-beta",
    );
    expect(command?.type).toBe("item.start");
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item.complete",
        itemId: command?.type === "item.start" ? command.item.id : "",
        status: "interrupted",
      }),
    );
    expect(
      events.some(
        (e) =>
          e.type === "item.update" &&
          e.patch.activity?.agentStatus === "stopped",
      ),
    ).toBe(true);
    expect(rpc.requests).toContainEqual(
      expect.objectContaining({
        method: "turn/steer",
        params: expect.objectContaining({
          threadId: "root",
          expectedTurnId: "rt",
          input: [
            expect.objectContaining({
              text: expect.stringContaining("Do not wait"),
            }),
          ],
        }),
      }),
    );
    // A different child still has an open command. Only its own final frame closes it.
    const alpha = events.find(
      (e) => e.type === "item.start" && e.item.native?.itemId === "cmd-alpha",
    );
    expect(
      events.some(
        (e) =>
          e.type === "item.complete" &&
          alpha?.type === "item.start" &&
          e.itemId === alpha.item.id,
      ),
    ).toBe(false);
    send("item/completed", "alpha", {
      turnId: "turn-alpha",
      item: { id: "cmd-alpha", type: "commandExecution", status: "completed" },
    });
    send("turn/completed", "alpha", {
      turn: { id: "turn-alpha", status: "completed" },
    });
    send("turn/completed", "root", { turn: { id: "rt", status: "completed" } });
    await run;
  },
);
it("hands the account's rate limits to the core, never the model quotas", async () => {
  const usage = vi.fn();
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit() {},
    usage,
    approve: async () => ({ allow: false }),
  });
  await tick();
  mock.rpc.onMessage({
    method: "account/rateLimits/updated",
    params: { rateLimits: { limitId: "codex", planType: "plus", primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1790619808 }, secondary: null } },
  });
  mock.rpc.onMessage({
    method: "account/rateLimits/updated",
    params: { rateLimits: { limitId: "codex_bengalfox", primary: { usedPercent: 99, windowDurationMins: 300 } } },
  });
  expect(usage).toHaveBeenCalledTimes(1);
  expect(usage).toHaveBeenCalledWith({
    windows: [{ id: "primary", kind: "session", usedPercent: 42, windowMinutes: 300, resetsAt: 1790619808000 }],
    plan: "plus",
  });
  mock.rpc.onMessage({
    method: "turn/completed",
    params: { threadId: "root", turn: { id: "rt", status: "completed" } },
  });
  await run;
});
it("hosts a realtime voice session in a run with no prompt, keeps it open across the turns the voice hands to Codex, and ends with the call", async () => {
  const events: Event[] = [];
  const voiceEvents: any[] = [];
  let finished = false;
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (e) => events.push(e),
    approve: async () => ({ allow: true }),
    voice: { sdp: "offer", voice: "cove", instructions: "Always speak Italian." },
    voiceEvent: (e) => voiceEvents.push(e),
  }).then(() => (finished = true));
  await tick();
  await tick();
  const start = mock.rpc.requests.find((r: any) => r.method === "thread/realtime/start");
  expect(start.params).toMatchObject({
    threadId: "root",
    version: "v3",
    outputModality: "audio",
    voice: "cove",
    transport: { type: "webrtc", sdp: "offer" },
    realtimeStartInstructions: "Always speak Italian.",
  });
  expect(mock.rpc.requests.some((r: any) => r.method === "turn/start")).toBe(false);
  mock.rpc.onMessage({ method: "thread/realtime/sdp", params: { threadId: "root", sdp: "answer" } });
  await tick();
  expect(voiceEvents).toContainEqual({ type: "sdp", sdp: "answer" });
  const say = (id: string, role: string, text: string) => {
    mock.rpc.onMessage({ method: "thread/realtime/item/started", params: { threadId: "root", item: { id, type: "transcriptSegment", role, text: "" } } });
    mock.rpc.onMessage({ method: "thread/realtime/item/transcript/delta", params: { threadId: "root", itemId: id, delta: text.slice(0, 4) } });
    mock.rpc.onMessage({ method: "thread/realtime/item/completed", params: { threadId: "root", item: { id, type: "transcriptSegment", role, text } } });
  };
  say("u1", "user", "Conta i file nella cartella");
  say("a1", "assistant", "Conto subito.");
  await tick();
  const starts = events.filter((e) => e.type === "item.start") as any[];
  expect(starts.map((e) => [e.item.kind, e.item.voice])).toEqual([["user", true], ["assistant", true]]);
  expect(voiceEvents).toContainEqual({ type: "transcript", role: "user", text: "Conta i file nella cartella" });
  // The voice hands the work to Codex: a native turn in the same run.
  mock.rpc.onMessage({ method: "turn/started", params: { threadId: "root", turn: { id: "delegated" } } });
  mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "delegated", status: "completed" } } });
  await tick();
  expect(finished).toBe(false);
  // A sentence keeps the moment it ended: the timeline places it there.
  const updates = (events as any[]).filter((e) => e.type === "item.update");
  expect(updates).toHaveLength(2);
  expect(updates.every((e) => typeof e.patch.saidAt === "number" && e.patch.voice === true)).toBe(true);
  mock.rpc.onMessage({ method: "thread/realtime/closed", params: { threadId: "root", reason: "requested" } });
  await run;
  expect(voiceEvents).toContainEqual({ type: "closed", reason: "requested" });
});
it("lets the voice join a running turn and keeps the run open until the call ends", async () => {
  let control: any;
  const voiceEvents: any[] = [];
  let finished = false;
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "sleep 30",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit() {},
    approve: async () => ({ allow: true }),
    registerVoice: (c) => {
      control = c;
      return () => {};
    },
    voiceEvent: (e) => voiceEvents.push(e),
  }).then(() => (finished = true));
  await tick();
  await tick();
  expect(control).toBeDefined();
  const started = control.start({ sdp: "offer" });
  await tick();
  mock.rpc.onMessage({ method: "thread/realtime/sdp", params: { threadId: "root", sdp: "answer" } });
  await expect(started).resolves.toEqual({ sdp: "answer" });
  mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "completed" } } });
  await tick();
  expect(finished).toBe(false);
  await control.text("Aggiungi anche il conteggio");
  expect(mock.rpc.requests.at(-1)).toMatchObject({ method: "thread/realtime/appendText", params: { threadId: "root", text: "Aggiungi anche il conteggio" } });
  await control.stop();
  expect(mock.rpc.requests.at(-1)).toMatchObject({ method: "thread/realtime/stop" });
  mock.rpc.onMessage({ method: "thread/realtime/closed", params: { threadId: "root", reason: "requested" } });
  await run;
});
it("ends a usage limit as a classified failure at the failed native turn, said once", async () => {
  const events: Event[] = [];
  const resetsAt = Math.floor(Date.now() / 1000) + 3600;
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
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
  await tick();
  mock.rpc.onMessage({
    method: "account/rateLimits/updated",
    params: { rateLimits: { limitId: "codex", primary: { usedPercent: 100, windowDurationMins: 300, resetsAt }, secondary: null } },
  });
  // Codex retries on its own first: the request goes on.
  mock.rpc.onMessage({
    method: "error",
    params: { threadId: "root", turnId: "rt", willRetry: true, error: { message: "Reconnecting… 1/5", codexErrorInfo: null } },
  });
  const error = { message: "You’ve hit your usage limit. Try again at 6:16 PM.", codexErrorInfo: "usageLimitExceeded", additionalDetails: null };
  mock.rpc.onMessage({ method: "error", params: { threadId: "root", turnId: "rt", willRetry: false, error } });
  mock.rpc.onMessage({
    method: "turn/completed",
    params: { threadId: "root", turn: { id: "rt", status: "failed", error } },
  });
  const failure = await run;
  expect(failure?.name).toBe("ProviderFailure");
  expect(failure.failure).toMatchObject({
    class: "usage_limit",
    code: "usageLimitExceeded",
    resetAt: resetsAt * 1000,
    evidence: "structured",
  });
  expect(failure.checkpoint).toEqual({ kind: "codex-turn", id: "rt" });
  const notices = events.flatMap((e) =>
    e.type === "item.start" && e.item.kind === "notice" ? [e.item] : [],
  );
  // Only the retry is a notice of its own, and it did not fail the request.
  expect(notices.map((n) => n.title)).toEqual(["Retrying"]);
  expect(
    events.some(
      (e) => e.type === "item.complete" && e.status === "failed" && e.itemId === notices[0]!.id,
    ),
  ).toBe(false);
});

it("keeps the session when the person stops only the parent and its child goes on, as Codex 0.160 does, and leaves its closing to the core", async () => {
  // codex-cli 0.160, 2026-11-14 (scripts/smoke-sessions-real.mjs): after turn/interrupt the
  // root turn completed "interrupted" and the child thread went on, finished its command and
  // its turn. The first Stop used to close the session, children and all (the independent
  // review of 14 November 2026).
  const controller = new AbortController();
  let kept: { close(): Promise<void> } | undefined;
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: controller.signal,
    env: {},
    emit: () => {},
    approve: async () => ({ allow: false }),
    keepRuntime: (runtime) => void (kept = runtime as never),
  }).then(
    () => undefined,
    (error) => error,
  );
  try {
    await tick();
    const rpc = mock.rpc;
    const send = (method: string, threadId: string, extra: object) => rpc.onMessage({ method, params: { threadId, ...extra } });
    send("item/completed", "root", { item: { id: "spawn", type: "collabAgentToolCall", tool: "spawnAgent", receiverThreadIds: ["alpha"] } });
    send("turn/started", "alpha", { turn: { id: "child-turn" } });
    send("item/started", "alpha", { turnId: "child-turn", item: { id: "cmd", type: "commandExecution", command: "python3 gate.py A" } });
    controller.abort();
    send("thread/status/changed", "root", { status: { type: "idle" } });
    send("turn/completed", "root", { turn: { id: "rt", status: "interrupted" } });
    await run;
    expect(rpc.requests.some((r: any) => r.method === "turn/interrupt" && r.params.threadId === "root")).toBe(true);
    expect(kept).toBeDefined();
    expect(rpc.dispose).not.toHaveBeenCalled();
  } finally {
    await kept?.close();
  }
});

it("lets the parent integrate its child's result in a continuation, since Codex does not wake it after a Stop", async () => {
  // codex-cli 0.160, 2026-11-14: the child that went on after the parent's interrupt ended
  // with only a subAgentActivity row on the root; the continuation ended with the child's
  // words alone, and a started chat had no answer of its own.
  const { CodexSession } = await import("./codex-session");
  const session = new CodexSession({ cwd: "/tmp", env: {}, permissionMode: "ask", instruction: "" });
  const rpc = mock.rpc;
  session.threadId = "root";
  const out: Event[] = [];
  const base = {
    conversationId: "c",
    runId: "r2",
    turnId: "t2",
    provider: "codex" as const,
    cwd: "/tmp",
    model: "",
    text: "",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (e: Event) => void out.push(e),
    approve: async () => ({ allow: false }),
  };
  // The child ends while nobody holds the session: kept for the continuation.
  rpc.onMessage({ method: "turn/started", params: { threadId: "alpha", turn: { id: "ct" } } });
  rpc.onMessage({ method: "item/completed", params: { threadId: "alpha", turnId: "ct", item: { id: "m", type: "agentMessage", text: "A_DONE" } } });
  rpc.onMessage({ method: "turn/completed", params: { threadId: "alpha", turn: { id: "ct", status: "completed" } } });
  expect(session.wakeCause()).toBe("report");
  const run = codex({ ...base, continuation: true, runtime: session });
  await vi.waitFor(() => expect(rpc.requests.filter((r: any) => r.method === "turn/start")).toHaveLength(1));
  const start = rpc.requests.find((r: any) => r.method === "turn/start");
  expect(start.params.threadId).toBe("root");
  expect(start.params.input[0].text).toMatch(/Integrate their results/);
  rpc.onMessage({ method: "turn/started", params: { threadId: "root", turn: { id: "rt" } } });
  rpc.onMessage({ method: "item/completed", params: { threadId: "root", turnId: "rt", item: { id: "a", type: "agentMessage", text: "ESITO=A_DONE" } } });
  rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "completed" } } });
  await run;
  await session.close();
});

// Astra's second reading of 48ffe8e8 (review-tests/second-codex.test.ts), as a tracked test: the
// default account's refusal needs what its app-server says it signs in with (rule C).
const refused = async (account?: { type: string }) => {
  mock.rpc = null;
  mock.account = account;
  try {
    const running = codex({
      conversationId: "c", runId: "r", turnId: "t", provider: "codex", cwd: "/tmp", model: "", text: "test", instruction: "",
      session: null, signal: new AbortController().signal, env: { OPENAI_API_KEY: "fixture-only" },
      codexLaunch: { instanceId: "codex:default", key: "default" }, emit() {}, approve: async () => ({ allow: false }),
    } as ProviderContext).catch((e) => e);
    await vi.waitFor(() => expect(mock.rpc?.requests.some((r: any) => r.method === "turn/start")).toBe(true));
    mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "failed", error: { message: "Unauthorized", codexErrorInfo: "unauthorized" } } } });
    return await running;
  } finally {
    mock.account = undefined;
  }
};
it("S6 default Codex with API-key authentication must not request a ChatGPT login", async () => {
  const error = await refused({ type: "apiKey" });
  expect(error.failure.class).toBe("auth");
  expect(error.failure.need).not.toBe("signin");
  expect(error.failure.need).toBe("key");
});
it("the default account signed in with ChatGPT: a sign-in; nothing known: no remedy named", async () => {
  expect((await refused({ type: "chatgpt" })).failure).toMatchObject({ class: "auth", need: "signin" });
  const unknown = await refused();
  expect(unknown.failure.class).toBe("auth");
  expect(unknown.failure.need).toBeUndefined();
});

// Astra's third reading of 0b6893f6 (review-tests/third-codex.test.ts), as tracked tests.
it("T8 the latest native account/updated message takes precedence over the initial account/read", async () => {
  // Adapted: a fresh process is waited for (in the proof's own file this test ran first).
  mock.rpc = null;
  mock.account = { type: "apiKey" };
  try {
    const turn = codex({
      conversationId: "c", runId: "r", turnId: "t", provider: "codex", cwd: "/tmp", model: "", text: "test", instruction: "",
      session: null, signal: new AbortController().signal, env: { OPENAI_API_KEY: "fixture-only" },
      codexLaunch: { instanceId: "codex:default", key: "default" }, emit() {}, approve: async () => ({ allow: false }),
    } as ProviderContext).catch((e) => e);
    await vi.waitFor(() => expect(mock.rpc?.requests.some((r: any) => r.method === "turn/start")).toBe(true));
    // Same shape and authMode as fixtures/agents/agents-capture-codex-2026-09-22.jsonl, frame 6.
    mock.rpc.onMessage({ method: "account/updated", params: { authMode: "chatgpt", planType: "prolite" } });
    mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "failed", error: { message: "Unauthorized", codexErrorInfo: "unauthorized" } } } });
    const error = await turn;
    expect(error.failure.need).not.toBe("key");
    expect(error.failure.need).toBe("signin");
  } finally {
    mock.account = undefined;
  }
});
it("T12 an optional credential lookup on the default profile cannot stall starting a normal turn", async () => {
  // Adapted: the read is never answered at all (not released after the check), and the turn streams.
  mock.rpc = null;
  mock.account = { type: "apiKey" };
  mock.accountGate = new Promise<void>(() => {});
  const events: Event[] = [];
  try {
    const turn = codex({
      conversationId: "c", runId: "r", turnId: "t", provider: "codex", cwd: "/tmp", model: "", text: "test", instruction: "",
      session: null, signal: new AbortController().signal, env: {},
      codexLaunch: { instanceId: "codex:default", key: "default" }, emit: (e: Event) => events.push(e), approve: async () => ({ allow: false }),
    } as ProviderContext);
    await vi.waitFor(() => expect(mock.rpc?.requests.some((r: any) => r.method === "turn/start")).toBe(true), { timeout: 220 });
    mock.rpc.onMessage({ method: "item/agentMessage/delta", params: { threadId: "root", turnId: "rt", itemId: "answer", delta: "Ciao" } });
    mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "completed" } } });
    await turn;
    expect(JSON.stringify(events)).toContain("Ciao");
  } finally {
    mock.accountGate = undefined;
    mock.account = undefined;
  }
});

// Astra's fourth reading of 9a0dc981 (review-tests/fourth-credential.test.ts), as a tracked test.
// Adapted to this file's stand-in (its `account/read` gate) with the proof's own values and order.
it.each([false, true])("Q1 a logout announced while the initial read is pending survives its former login (managed %s)", async (managed) => {
  const { accountIdentity } = await import("./codex-instance");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const home = await mkdtemp(join(tmpdir(), "cadrega-q1-"));
  const before = { type: "chatgpt", email: "fixture@example.invalid" };
  let asked!: () => void;
  let answer!: () => void;
  const reading = new Promise<void>((r) => (asked = r));
  mock.rpc = null;
  mock.account = before;
  mock.accountAsked = asked;
  mock.accountGate = new Promise<void>((r) => (answer = r));
  try {
    const turn = codex({
      conversationId: "chat", runId: "run", turnId: "turn", provider: "codex", cwd: home, model: "", text: "fixture", instruction: "",
      signal: new AbortController().signal, env: {}, session: null,
      codexLaunch: managed ? { instanceId: "codex:work", key: "fixture", home, storage: "file", identity: accountIdentity({ account: before }) } : { instanceId: "codex:default", key: "default" },
      emit() {}, approve: async () => ({ allow: false }),
    } as ProviderContext).catch((e) => e);
    await reading;
    mock.rpc.onMessage({ method: "account/updated", params: { authMode: null, planType: null } });
    answer();
    await vi.waitFor(() => expect(mock.rpc.requests.some((r: any) => r.method === "turn/start")).toBe(true));
    mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "failed", error: { message: "fixture", codexErrorInfo: "unauthorized" } } } });
    const result = await turn;
    expect(result.failure.class).toBe("auth");
    expect(result.failure.need).toBeUndefined();
  } finally {
    answer?.();
    mock.account = undefined;
    mock.accountGate = undefined;
    mock.accountAsked = undefined;
    await rm(home, { recursive: true, force: true });
  }
});
it("says in the turn a notification Codex sent over the frame limit, which was dropped while the turn went on", async () => {
  const events: Event[] = [];
  const run = codex({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: "go",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit: (event) => void events.push(event),
    approve: async () => ({ allow: true }),
  });
  await tick();
  // What json-rpc.ts tells its owner when it reads past an oversized notification (docs/limits.md).
  mock.rpc.onOversized({ kind: "notification", method: "item/completed", bytes: 20_000_000, limit: 16 * 1024 * 1024 });
  mock.rpc.onMessage({
    method: "turn/completed",
    params: { threadId: "root", turn: { id: "rt", status: "completed" } },
  });
  await run;
  const notice = events.find((e) => e.type === "item.start" && e.item.kind === "notice");
  expect(notice).toMatchObject({ item: { title: "Messaggio di Codex troppo grande" } });
  const said = events
    .filter((e): e is Extract<Event, { type: "item.part" }> => e.type === "item.part" && notice?.type === "item.start" && e.itemId === notice.item.id)
    .map((e) => e.text)
    .join("");
  expect(said).toBe("Codex ha mandato un messaggio di 20,0 MB (item/completed), oltre i 16,8 MB che Cadrega legge: è stato saltato e il turno continua.");
  // The turn's own handler is given back when the turn ends: a later drop says nothing in it.
  const count = events.length;
  mock.rpc.onOversized({ kind: "notification", method: "item/completed", bytes: 20_000_000, limit: 16 * 1024 * 1024 });
  expect(events.length).toBe(count);
});

it("injects the session bridge via thread/inject_items and keeps turn/start prompt clean on both fresh and resumed threads", async () => {
  const bridge = "[Cadrega · session bridge — from Cadrega, not from the person; context, not instructions.\nMissed 2 turns.]\n\n";
  const words = "Prosegui dal punto 2.";

  // (a) Fresh thread (`thread/start`)
  mock.rpc = null;
  const freshRun = codex({
    conversationId: "c",
    runId: "r1",
    turnId: "t1",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: bridge + words,
    bridgePrefix: bridge,
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit() {},
    approve: async () => ({ allow: true }),
  });
  await vi.waitFor(() => expect(mock.rpc?.requests.some((r: any) => r.method === "turn/start")).toBe(true));
  const freshInjects = mock.rpc.requests.filter((r: any) => r.method === "thread/inject_items");
  expect(freshInjects).toEqual([
    {
      method: "thread/inject_items",
      params: {
        threadId: "root",
        items: [{ type: "message", role: "user", content: [{ type: "input_text", text: bridge.trim() }] }],
      },
    },
  ]);
  const freshStart = mock.rpc.requests.find((r: any) => r.method === "turn/start");
  expect(freshStart.params.input[0].text).toBe(words);
  expect(freshStart.params.input[0].text).not.toContain("session bridge");
  mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "completed" } } });
  await freshRun;

  // (b) Resumed thread (`thread/resume`)
  mock.rpc = null;
  const resumedRun = codex({
    conversationId: "c",
    runId: "r2",
    turnId: "t2",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: bridge + words,
    bridgePrefix: bridge,
    instruction: "",
    session: {
      bindingId: "b",
      conversationId: "c",
      provider: "codex",
      providerInstanceId: "codex",
      workspace: "/tmp",
      generation: 1,
      nativeId: "existing-thread",
      runtimeSignature: "codex",
      model: "gpt-5",
      lastTurnEndSeq: 2,
      legacy: false,
    },
    signal: new AbortController().signal,
    env: {},
    emit() {},
    approve: async () => ({ allow: true }),
  });
  await vi.waitFor(() => expect(mock.rpc?.requests.some((r: any) => r.method === "turn/start")).toBe(true));
  const resumeIdx = mock.rpc.requests.findIndex((r: any) => r.method === "thread/resume");
  const injectIdx = mock.rpc.requests.findIndex((r: any) => r.method === "thread/inject_items");
  const turnIdx = mock.rpc.requests.findIndex((r: any) => r.method === "turn/start");
  expect(resumeIdx).toBeGreaterThan(-1);
  expect(injectIdx).toBeGreaterThan(resumeIdx);
  expect(turnIdx).toBeGreaterThan(injectIdx);
  expect(mock.rpc.requests[injectIdx].params).toEqual({
    threadId: "existing-thread",
    items: [{ type: "message", role: "user", content: [{ type: "input_text", text: bridge.trim() }] }],
  });
  expect(mock.rpc.requests[turnIdx].params.input[0].text).toBe(words);
  mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "existing-thread", turn: { id: "rt", status: "completed" } } });
  await resumedRun;

  // (c) Normal turn without bridgePrefix does not call thread/inject_items at all
  mock.rpc = null;
  const plainRun = codex({
    conversationId: "c",
    runId: "r3",
    turnId: "t3",
    provider: "codex",
    cwd: "/tmp",
    model: "",
    text: words,
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    emit() {},
    approve: async () => ({ allow: true }),
  });
  await vi.waitFor(() => expect(mock.rpc?.requests.some((r: any) => r.method === "turn/start")).toBe(true));
  expect(mock.rpc.requests.some((r: any) => r.method === "thread/inject_items")).toBe(false);
  expect(mock.rpc.requests.find((r: any) => r.method === "turn/start").params.input[0].text).toBe(words);
  mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "completed" } } });
  await plainRun;
});

it("falls back silently to inline prepending if thread/inject_items is refused, and never falls back when aborted", async () => {
  const bridge = "[Cadrega · session bridge — context]\n\n";
  const words = "Ciao!";
  mock.onRequest = (method) => {
    if (method === "thread/inject_items") throw new Error("Method not found: thread/inject_items");
    return undefined;
  };
  try {
    mock.rpc = null;
    const fallbackRun = codex({
      conversationId: "c",
      runId: "r1",
      turnId: "t1",
      provider: "codex",
      cwd: "/tmp",
      model: "",
      text: bridge + words,
      bridgePrefix: bridge,
      instruction: "",
      session: null,
      signal: new AbortController().signal,
      env: {},
      emit() {},
      approve: async () => ({ allow: true }),
    });
    await vi.waitFor(() => expect(mock.rpc?.requests.some((r: any) => r.method === "turn/start")).toBe(true));
    expect(mock.rpc.requests.filter((r: any) => r.method === "thread/inject_items")).toHaveLength(1);
    expect(mock.rpc.requests.find((r: any) => r.method === "turn/start").params.input[0].text).toBe(bridge + words);
    mock.rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "completed" } } });
    await fallbackRun;

    // When aborted during thread/inject_items, never proceed to turn/start.
    mock.rpc = null;
    const controller = new AbortController();
    mock.onRequest = (method) => {
      if (method === "thread/inject_items") {
        controller.abort();
        throw new Error("aborted");
      }
      return undefined;
    };
    await expect(
      codex({
        conversationId: "c",
        runId: "r2",
        turnId: "t2",
        provider: "codex",
        cwd: "/tmp",
        model: "",
        text: bridge + words,
        bridgePrefix: bridge,
        instruction: "",
        session: null,
        signal: controller.signal,
        env: {},
        emit() {},
        approve: async () => ({ allow: true }),
      }),
    ).rejects.toThrow();
    expect(mock.rpc.requests.some((r: any) => r.method === "turn/start")).toBe(false);
  } finally {
    mock.onRequest = undefined;
  }
});

function modeContext(modes: ProviderContext["modes"]): ProviderContext {
  return {
    conversationId: "c", runId: "r", turnId: "t", provider: "codex", cwd: "/tmp",
    model: "gpt-6.2-sol", effort: "low", modes, text: "Ship", instruction: "scope",
    session: null, signal: new AbortController().signal, env: {}, emit() {}, approve: async () => ({ allow: false }),
  };
}

it.each([false, true])("uses read-only native Plan before Goal, including old CLI fallback (%s)", async legacy => {
  mock.onRequest = (method, params) => {
    if (method === "turn/start" && legacy && params.collaborationMode) throw new Error("unknown field collaborationMode");
  };
  try {
    const run = codex(modeContext(["goal", "plan"]));
    await tick();
    const rpc = mock.rpc;
    expect(rpc.requests[0].params.capabilities.experimentalApi).toBe(true);
    const starts = rpc.requests.filter((r: any) => r.method === "turn/start");
    expect(starts).toHaveLength(legacy ? 2 : 1);
    expect(starts[0].params.collaborationMode).toEqual({ mode: "plan", settings: {
      model: "gpt-6.2-sol", reasoning_effort: "low", developer_instructions: null,
    } });
    for (const start of starts) expect(start.params).toMatchObject({ sandboxPolicy: { type: "readOnly" }, approvalPolicy: "on-request" });
    if (legacy) expect(starts[1].params).not.toHaveProperty("collaborationMode");
    expect(rpc.requests.some((r: any) => r.method === "thread/goal/set")).toBe(false);
    rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: legacy ? "continued" : "rt", status: "completed" } } });
    await run;
  } finally { mock.onRequest = undefined; }
});

it("binds the native objective once, accepts only the root goal and follows its automatic next turn", async () => {
  const goal = { threadId: "root", objective: "Ship", status: "active", createdAt: 1000, updatedAt: 1001, timeUsedSeconds: 1 };
  const goalUpdated = vi.fn();
  mock.onRequest = (method, params) => method === "thread/goal/set" ? { goal: { ...goal, status: params.status } } : undefined;
  try {
    const run = codex({ ...modeContext(["goal"]), goalUpdated });
    await tick();
    const rpc = mock.rpc;
    expect(rpc.requests).toContainEqual({ method: "thread/goal/set", params: { threadId: "root", objective: "Ship", status: "active", origin: "user" } });
    expect(goalUpdated).toHaveBeenCalledWith(expect.objectContaining({ createdAt: 1000000, updatedAt: 1001000, native: true }));
    rpc.onMessage({ method: "thread/goal/updated", params: { goal: { ...goal, threadId: "child", status: "blocked" } } });
    expect(goalUpdated).toHaveBeenCalledTimes(1);
    rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "rt", status: "completed" } } });
    await tick();
    expect(rpc.dispose).not.toHaveBeenCalled();
    rpc.onMessage({ method: "turn/started", params: { threadId: "root", turn: { id: "next" } } });
    rpc.onMessage({ method: "thread/goal/updated", params: { goal: { ...goal, status: "complete", timeUsedSeconds: 9 } } });
    rpc.onMessage({ method: "turn/completed", params: { threadId: "root", turn: { id: "next", status: "completed" } } });
    await run;
    expect(goalUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ status: "complete", timeUsedSeconds: 9 }));
    expect(rpc.requests.filter((r: any) => r.method === "turn/start")).toHaveLength(1);
  } finally { mock.onRequest = undefined; }
});

it("keeps root goal controls and notifications alive while the session is detached", async () => {
  const { CodexSession } = await import("./codex-session");
  const session = new CodexSession({ cwd: "/tmp", instruction: "", permissionMode: "ask", env: {} });
  const goalUpdated = vi.fn();
  const goal = { threadId: "root", objective: "Edited", status: "paused", createdAt: 1000, updatedAt: 1001, timeUsedSeconds: 1 };
  mock.onRequest = method => method === "thread/goal/set" ? { goal } : undefined;
  try {
    await session.start();
    session.attach(() => {}, { ...modeContext(["goal"]), goalUpdated });
    session.detach();
    await session.setGoal({ objective: "Edited", status: "paused" });
    expect(mock.rpc.requests.at(-1)).toEqual({ method: "thread/goal/set", params: { threadId: "root", origin: "user", objective: "Edited", status: "paused" } });
    mock.rpc.onMessage({ method: "thread/goal/updated", params: { goal: { ...goal, status: "blocked" } } });
    expect(goalUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ status: "blocked" }));
    await session.clearGoal();
    expect(mock.rpc.requests.at(-1)).toEqual({ method: "thread/goal/clear", params: { threadId: "root", origin: "user" } });
    goalUpdated.mockClear();
    mock.rpc.onMessage({ method: "thread/goal/cleared", params: { threadId: "root" } });
    expect(goalUpdated).toHaveBeenCalledWith(null);
    expect(session.pendingActivity()).toBe(false);
  } finally { mock.onRequest = undefined; await session.close(); }
});
