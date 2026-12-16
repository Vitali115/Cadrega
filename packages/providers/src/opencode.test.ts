import { afterEach, beforeEach, expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Event, Session } from "@cadrega/contracts";
import { isTurnGoalsTool, isVisualTool } from "@cadrega/contracts";
import { ProviderInterrupted, type ProviderContext, type SteerInput, type SteerResult } from "./types";
import { ProviderFailure } from "./failure";
import { opencode } from "./opencode";
import { forkOpencode } from "./opencode-fork";
import { OPENCODE_MISSING } from "./opencode-session";
import { alive, FakeOpencode, fakeMcpServer, fakeOpencodeHome } from "./fixtures/opencode-fake";
import { antigravityToolBytes } from "./antigravity-mcp-gate";
import { OPENCODE_EAGER_BYTES } from "./opencode-protocol";

let fake: FakeOpencode;
let home: Awaited<ReturnType<typeof fakeOpencodeHome>>;
const others: FakeOpencode[] = [];

beforeEach(async () => {
  home = await fakeOpencodeHome();
  fake = await new FakeOpencode().start();
});
afterEach(async () => {
  await fake.close();
  for (const other of others.splice(0)) await other.close();
  await home.dispose();
});

function context(extra: Partial<ProviderContext> = {}, server = fake) {
  const events: Event[] = [];
  const states: Array<{ id: string; state: string }> = [];
  const controller = new AbortController();
  const hooks: {
    steer?: (input: SteerInput) => Promise<SteerResult>;
    permission?: (mode: any) => Promise<boolean>;
    execution?: (native: { taskId?: string; threadId?: string }) => Promise<boolean>;
  } = {};
  const approvals: any[] = [];
  const c: ProviderContext = {
    conversationId: "chat",
    runId: "run",
    turnId: "turn",
    provider: "opencode",
    cwd: home.work,
    model: "stub/m1",
    effort: "high",
    text: "hello",
    instruction: "Cadrega instructions",
    session: null,
    permissionMode: "ask",
    env: {
      CADREGA_OPENCODE_BINARY: home.binary,
      FAKE_OPENCODE_PORT: String(server.port),
      FAKE_OPENCODE_ENV_DIR: home.envs,
    },
    signal: controller.signal,
    emit: (event) => events.push(event),
    approve: async (request) => {
      approvals.push(request);
      return { allow: false };
    },
    registerSteer: (send) => {
      hooks.steer = send;
      return () => {
        if (hooks.steer === send) hooks.steer = undefined;
      };
    },
    registerPermissionControl: (set) => {
      hooks.permission = set;
      return () => {};
    },
    registerExecutionControl: (stop) => {
      hooks.execution = stop;
      return () => {};
    },
    inputState: (id, state) => states.push({ id, state }),
    ...extra,
  };
  return { c, events, controller, hooks, approvals, states };
}
async function eventually(test: () => boolean, ms = 5000) {
  const until = Date.now() + ms;
  while (!test()) {
    if (Date.now() > until) throw new Error("waited too long");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const starts = (events: Event[]) => events.flatMap((e) => (e.type === "item.start" ? [e.item] : []));
const partsOf = (events: Event[], itemId: string) =>
  events.flatMap((e) => (e.type === "item.part" && e.itemId === itemId ? [e] : []));
const textOf = (events: Event[], itemId: string, kind?: string) =>
  partsOf(events, itemId)
    .filter((p) => !kind || p.part.kind === kind)
    .reduce((t, p) => (p.operation === "replace" ? p.text : t + p.text), "");
const completed = (events: Event[], itemId: string) =>
  events.find((e) => e.type === "item.complete" && e.itemId === itemId) as Extract<Event, { type: "item.complete" }> | undefined;

it("runs a turn end to end: its own server, MCP with Bearer, rules, prompt, streamed text, usage, checkpoint, clean teardown", async () => {
  const { c, events } = context({
    canvas: { url: "http://127.0.0.1:9/canvas", token: "core-canvas-token" },
    wallet: { token: "wallet-token", servers: [{ name: "wallet_vercel", label: "Vercel", url: "http://127.0.0.1:9/wallet" }] },
  });
  let assistant = "";
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    assistant = fake.answer(sid, body.messageID, {
      text: "Hello",
      deltas: ["Hel", "lo"],
      tokens: { input: 60, output: 7, reasoning: 0, cache: { read: 40, write: 0 } },
    });
  };
  await opencode(c);
  const [started] = await home.started();
  expect(started).toBeDefined();
  // A password of its own, never inherited, and the requests all carry it.
  const password = started!.env.OPENCODE_SERVER_PASSWORD!;
  expect(password.length).toBeGreaterThanOrEqual(32);
  const basic = `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`;
  expect(fake.requests.every((r) => r.auth === basic)).toBe(true);
  expect(started!.env.OPENCODE_DISABLE_AUTOUPDATE).toBe("1");
  // Cadrega's MCP: the core's through the session bridge (its own token); a Wallet server that could
  // not be listed (its weight unknown) is reached through cadrega_tools, its token never in the config.
  const config = JSON.parse(started!.env.OPENCODE_CONFIG_CONTENT!);
  expect(config.mcp.cadrega_canvas).toMatchObject({ type: "remote", enabled: true, oauth: false });
  expect(config.mcp.cadrega_canvas.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/canvas$/);
  expect(config.mcp.cadrega_canvas.headers.Authorization).toMatch(/^Bearer \S{20,}$/);
  expect(config.mcp.cadrega_canvas.headers.Authorization).not.toContain("core-canvas-token");
  expect(config.mcp.wallet_vercel).toBeUndefined();
  expect(config.mcp.cadrega_tools).toMatchObject({ type: "remote", url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/) });
  expect(started!.env.OPENCODE_CONFIG_CONTENT).not.toContain("wallet-token");
  // Every call names the directory's real path.
  expect(fake.requests.filter((r) => r.path !== "/global/health").every((r) => r.query.get("directory")?.endsWith("/work"))).toBe(true);
  // The session: titled, with the «ask» ruleset; the prompt with model, variant, agent and system.
  const created = fake.find("POST", "/session")[0]!;
  expect(created.body.title).toBe("hello");
  expect(created.body.permission).toContainEqual({ permission: "*", pattern: "*", action: "ask" });
  expect(created.body.permission).toContainEqual({ permission: "read", pattern: "*", action: "allow" });
  const prompt = fake.find("POST", /prompt_async$/)[0]!;
  expect(prompt.body).toMatchObject({
    model: { providerID: "stub", modelID: "m1" },
    variant: "high",
    agent: "build",
    parts: [{ type: "text", text: "hello" }],
  });
  // Cadrega's instruction first, then where the kept-back servers' tools are.
  expect(prompt.body.system).toMatch(/^Cadrega instructions\n\nMCP servers of this chat whose tools are not declared to you: wallet_vercel\./);
  expect(prompt.body.messageID).toMatch(/^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/);
  // The answer streamed once, the person's words never echoed as a row.
  const items = starts(events);
  expect(items.filter((i) => i.kind === "assistant")).toHaveLength(1);
  const answer = items.find((i) => i.kind === "assistant")!;
  expect(textOf(events, answer.id)).toBe("Hello");
  expect(JSON.stringify(events)).not.toContain("the person's words");
  expect(events).toContainEqual(expect.objectContaining({ type: "item.update", itemId: answer.id, patch: expect.objectContaining({ responsePhase: "final" }) }));
  // Usage: input + cache + output, against the model's window.
  const usage = events.find((e) => e.type === "context.updated") as any;
  expect(usage.observation).toMatchObject({ method: "opencode-context-usage", used: 107, capacity: 100_000, effectiveLimit: 90_000, model: "stub/m1" });
  // The fork point of the turn.
  expect(events).toContainEqual(expect.objectContaining({ type: "turn.native", checkpoint: { kind: "opencode-message", id: assistant } }));
  // Gone, with its process.
  expect(alive(started!.pid)).toBe(false);
});

it("sends /compact to the manual summary endpoint and completes without waiting for an assistant reply", async () => {
  const { c, events } = context({ text: "/compact" });
  await opencode(c);
  expect(fake.find("POST", /summarize$/)[0]?.body).toEqual({ providerID: "stub", modelID: "m1", auto: false });
  expect(fake.find("POST", /prompt_async$/)).toHaveLength(0);
  expect(starts(events).filter(i => i.activity?.kind === "compaction")).toHaveLength(1);
});

it("gives two chats two servers, two passwords and their own MCP tokens", async () => {
  const second = await new FakeOpencode().start();
  others.push(second);
  for (const server of [fake, second])
    server.onPrompt = (sid, body) => {
      server.echo(sid, body.messageID);
      server.busy(sid);
      server.answer(sid, body.messageID, { text: "ok" });
    };
  const a = context({ conversationId: "a", canvas: { url: "http://127.0.0.1:9/canvas", token: "a" } }, fake);
  const b = context({ conversationId: "b", canvas: { url: "http://127.0.0.1:9/canvas", token: "b" } }, second);
  await Promise.all([opencode(a.c), opencode(b.c)]);
  const started = await home.started();
  expect(started).toHaveLength(2);
  expect(started[0]!.env.OPENCODE_SERVER_PASSWORD).not.toBe(started[1]!.env.OPENCODE_SERVER_PASSWORD);
  const tokens = started.map((s) => JSON.parse(s.env.OPENCODE_CONFIG_CONTENT!).mcp.cadrega_canvas.headers.Authorization);
  expect(tokens[0]).not.toBe(tokens[1]);
  expect(new Set(fake.requests.map((r) => r.auth)).size).toBe(1);
  expect(new Set(second.requests.map((r) => r.auth)).size).toBe(1);
  expect(fake.requests[0]!.auth).not.toBe(second.requests[0]!.auth);
  for (const s of started) expect(alive(s.pid)).toBe(false);
});

it("asks permissions in «ask», answers «always», takes a live mode change, and answers itself in full access", async () => {
  const { c, approvals, hooks } = context();
  c.approve = async (request) => {
    approvals.push(request);
    return { allow: true, optionId: "always" };
  };
  let replied: any;
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    fake.emit("permission.asked", {
      id: "per_1",
      sessionID: sid,
      permission: "bash",
      patterns: ["echo hi"],
      always: ["echo *"],
      metadata: { command: "echo hi" },
      tool: { messageID: "msg_x", callID: "call_1" },
    });
    fake.onPermissionReply = async (id, reply) => {
      replied = { id, reply };
      fake.emit("permission.replied", { sessionID: sid, requestID: id, reply: reply.reply });
      await hooks.permission!("fullAccess");
      fake.emit("permission.asked", { id: "per_2", sessionID: sid, permission: "edit", patterns: ["a.txt"], always: [], metadata: {} });
      fake.onPermissionReply = (second, reply2) => {
        expect(second).toBe("per_2");
        expect(reply2).toEqual({ reply: "once" });
        fake.answer(sid, body.messageID, { text: "done" });
      };
    };
  };
  await opencode(c);
  expect(approvals).toHaveLength(1);
  expect(approvals[0]).toMatchObject({
    title: "Esegui un comando",
    detail: "echo hi",
    native: { threadId: expect.stringMatching(/^ses_/), itemId: "call_1" },
  });
  expect(approvals[0].options.map((o: any) => o.id)).toEqual(["reject", "once", "always"]);
  expect(approvals[0].options[2].description).toContain("echo *");
  expect(replied).toEqual({ id: "per_1", reply: { reply: "always" } });
  const patches = fake.find("PATCH", /^\/session\/ses_/);
  expect(patches.at(-1)!.body.permission).toEqual([{ permission: "*", pattern: "*", action: "allow" }]);
});

it("rejects with a message the model reads, and answers questions with labels", async () => {
  const { c, approvals } = context({ permissionMode: "acceptEdits" });
  c.approve = async (request) => {
    approvals.push(request);
    return request.questions ? { allow: true, answers: { "question-0-choice": "B" } } : { allow: false };
  };
  const replies: any[] = [];
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    fake.emit("permission.asked", { id: "per_r", sessionID: sid, permission: "webfetch", patterns: ["https://x.test"], always: [], metadata: {} });
    fake.onPermissionReply = (id, reply) => {
      replies.push({ id, reply });
      fake.emit("question.asked", {
        id: "que_1",
        sessionID: sid,
        questions: [{ question: "Pick one", header: "Choice", options: [{ label: "A", description: "first" }, { label: "B", description: "second" }] }],
      });
    };
    fake.onQuestionReply = (id, reply, rejected) => {
      replies.push({ id, reply, rejected });
      fake.answer(sid, body.messageID, { text: "B it is" });
    };
  };
  await opencode(c);
  expect(fake.find("POST", "/session")[0]!.body.permission).toContainEqual({ permission: "edit", pattern: "*", action: "allow" });
  expect(replies[0]).toEqual({ id: "per_r", reply: { reply: "reject", message: "The user declined this request in Cadrega." } });
  expect(approvals[1]).toMatchObject({
    title: "Domanda di OpenCode",
    questions: [{ id: "question-0-choice", question: "Pick one", options: ["A", "B"], descriptions: { A: "first", B: "second" }, allowCustomAnswer: true }],
  });
  expect(replies[1]).toEqual({ id: "que_1", reply: { answers: [["B"]] }, rejected: false });
});

it("steers mid-turn: prompt_async while busy, a stale idle does not end the turn, read when answered, one completion", async () => {
  const { c, events, hooks, states } = context();
  let first = "";
  let steered: any;
  fake.onPrompt = (sid, body) => {
    if (!first) {
      first = body.messageID;
      fake.echo(sid, body.messageID);
      fake.busy(sid);
      fake.answer(sid, body.messageID, {
        text: "working",
        finish: "tool-calls",
        idle: false,
        parts: [{ type: "tool", callID: "call_b", tool: "bash", state: { status: "completed", input: { command: "ls" }, output: "a\n", title: "ls", metadata: { exit: 0 }, time: { start: 1, end: 2 } } }],
      });
      return;
    }
    steered = body;
    // An idle before the steer's echo: the run is not over.
    fake.emit("session.idle", { sessionID: sid });
    setTimeout(() => {
      fake.echo(sid, body.messageID);
      fake.busy(sid);
      fake.answer(sid, body.messageID, { text: "steered answer" });
    }, 120);
  };
  const run = opencode(c);
  await eventually(() => fake.find("POST", /prompt_async$/).length === 1 && !!hooks.steer);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const result = await hooks.steer!({ id: "steer-1", text: "also check README", attachments: [] });
  expect(result).toEqual({ delivery: "provider", awaiting: true });
  await run;
  expect(steered).toMatchObject({ model: { providerID: "stub", modelID: "m1" }, variant: "high", agent: "build", system: "Cadrega instructions", parts: [{ type: "text", text: "also check README" }] });
  expect(steered.messageID > first).toBe(true);
  expect(states).toEqual([{ id: "steer-1", state: "queued" }, { id: "steer-1", state: "seen" }]);
  const answers = starts(events).filter((i) => i.kind === "assistant");
  expect(answers).toHaveLength(2);
  // The text before the steer was closed before the answer to it began.
  const closed = events.findIndex((e) => e.type === "item.complete" && e.itemId === answers[0]!.id);
  const opened = events.findIndex((e) => e.type === "item.start" && e.item.id === answers[1]!.id);
  expect(closed).toBeLessThan(opened);
  expect(textOf(events, answers[1]!.id)).toBe("steered answer");
  expect(events.filter((e) => e.type === "turn.native" && e.checkpoint)).toHaveLength(1);
  // A steer after the end opens the next turn.
  await expect(hooks.steer?.({ id: "late", text: "x", attachments: [] }) ?? Promise.reject(new Error("closed"))).rejects.toBeTruthy();
});

it("nests a sub-agent's rows under its task, installs its ruleset and bubbles its permission requests", async () => {
  const { c, events, approvals } = context();
  c.approve = async (request) => {
    approvals.push(request);
    return { allow: true };
  };
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    const parent = fake.id("msg");
    fake.emit("message.updated", { sessionID: sid, info: { id: parent, sessionID: sid, role: "assistant", parentID: body.messageID, providerID: "stub", modelID: "m1", time: { created: 1 } } });
    const task = { id: fake.id("prt"), sessionID: sid, messageID: parent, type: "tool", callID: "call_task", tool: "task" };
    const input = { description: "probe child", prompt: "child hello", subagent_type: "general" };
    fake.emit("message.part.updated", { sessionID: sid, part: { ...task, state: { status: "pending", input: {}, raw: "" } } });
    fake.emit("session.created", { sessionID: "ses_child", info: { id: "ses_child", parentID: sid, title: "probe child (@general subagent)", permission: [{ permission: "task", pattern: "*", action: "deny" }] } });
    fake.emit("message.part.updated", { sessionID: sid, part: { ...task, state: { status: "running", input, title: "probe child", metadata: { sessionId: "ses_child" }, time: { start: 1 } } } });
    fake.busy("ses_child");
    fake.echo("ses_child", fake.id("msg"));
    const childAnswer = fake.answer("ses_child", "msg_whatever", { text: "child says hi", idle: false });
    void childAnswer;
    fake.emit("permission.asked", { id: "per_c", sessionID: "ses_child", permission: "bash", patterns: ["pwd"], always: ["pwd"], metadata: {}, tool: { messageID: "m", callID: "call_child" } });
    fake.onPermissionReply = () => {
      fake.idle("ses_child");
      fake.emit("message.part.updated", {
        sessionID: sid,
        part: {
          ...task,
          state: {
            status: "completed",
            input,
            title: "probe child",
            output: '<task id="ses_child" state="completed">\n<task_result>\nDone\n</task_result>\n</task>',
            metadata: { parentSessionId: sid, sessionId: "ses_child", model: { modelID: "m1", providerID: "stub" } },
            time: { start: 1, end: 2 },
          },
        },
      });
      fake.emit("message.updated", { sessionID: sid, info: { id: parent, sessionID: sid, role: "assistant", parentID: body.messageID, providerID: "stub", modelID: "m1", time: { created: 1, completed: 2 }, finish: "tool-calls" } });
      fake.answer(sid, body.messageID, { text: "child reported" });
    };
  };
  await opencode(c);
  const items = starts(events);
  const task = items.find((i) => i.activity?.kind === "agent")!;
  // Started before its input was known, named once it was.
  expect(task).toMatchObject({ activity: { kind: "agent", taskId: "call_task", depth: 1 } });
  expect(events).toContainEqual(
    expect.objectContaining({ type: "item.update", itemId: task.id, patch: expect.objectContaining({ title: "probe child", activity: expect.objectContaining({ taskType: "general" }) }) }),
  );
  const child = items.find((i) => i.kind === "assistant" && i.agent)!;
  expect(child).toMatchObject({ parentItemId: task.id, agent: { id: "ses_child", activationId: task.id, name: "general", nativeThreadId: "ses_child" } });
  expect(textOf(events, child.id)).toBe("child says hi");
  expect(textOf(events, task.id, "output")).toBe("Done");
  expect(completed(events, task.id)?.status).toBe("completed");
  expect(events).toContainEqual(expect.objectContaining({ type: "item.update", itemId: task.id, patch: expect.objectContaining({ activity: expect.objectContaining({ agentStatus: "completed", agentId: "ses_child" }) }) }));
  // The child got the parent's ruleset, with its own restriction kept.
  const childPatch = fake.find("PATCH", "/session/ses_child")[0]!;
  expect(childPatch.body.permission).toContainEqual({ permission: "*", pattern: "*", action: "ask" });
  expect(childPatch.body.permission.at(-1)).toEqual({ permission: "task", pattern: "*", action: "deny" });
  // Its permission came to this chat, in its lane.
  expect(approvals[0]).toMatchObject({ native: { threadId: "ses_child", itemId: "call_child" } });
});

it("sends an attached image as a data: file part", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  const path = join(home.root, "pixel.png");
  await writeFile(path, png);
  const { c } = context({
    attachments: [{ id: "00000000-0000-4000-8000-000000000001", name: "pixel.png", size: png.length, type: "image/png", path }],
  });
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    fake.answer(sid, body.messageID, { text: "a pixel" });
  };
  await opencode(c);
  const prompt = fake.find("POST", /prompt_async$/)[0]!;
  expect(prompt.body.parts[0].text).toContain("pixel.png");
  expect(prompt.body.parts[1]).toEqual({ type: "file", mime: "image/png", filename: "pixel.png", url: `data:image/png;base64,${png.toString("base64")}` });
});

it("resumes the stored session, and Stop aborts root and children with no phantom error after the abort", async () => {
  fake.sessions.set("ses_old", { id: "ses_old" });
  const session = { nativeId: "ses_old", provider: "opencode", conversationId: "chat" } as Session;
  const { c, events, controller } = context({ session });
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    fake.busy("ses_kid");
    fake.emit("session.created", { sessionID: "ses_kid", info: { id: "ses_kid", parentID: sid, title: "kid" } });
    fake.busy("ses_kid");
    setTimeout(() => controller.abort(), 30);
  };
  fake.onAbort = (sid) => {
    if (sid !== "ses_old") return;
    const aborted = { name: "MessageAbortedError", data: { message: "The operation was aborted." } };
    fake.emit("session.error", { sessionID: sid, error: aborted });
    fake.idle(sid);
    fake.emit("message.updated", { sessionID: sid, info: { id: fake.id("msg"), sessionID: sid, role: "assistant", parentID: "x", time: { created: 1, completed: 2 }, error: aborted } });
  };
  await expect(opencode(c)).rejects.toBeInstanceOf(ProviderInterrupted);
  expect(fake.find("GET", "/session/ses_old")).toHaveLength(1);
  expect(fake.find("POST", "/session")).toHaveLength(0);
  expect(fake.find("POST", "/session/ses_old/prompt_async")).toHaveLength(1);
  expect(fake.find("POST", "/session/ses_old/abort")).toHaveLength(1);
  expect(fake.find("POST", "/session/ses_kid/abort")).toHaveLength(1);
  expect(events.some((e) => e.type === "item.start" && e.item.kind === "notice")).toBe(false);
  const [started] = await home.started();
  expect(alive(started!.pid)).toBe(false);
});

it("fails with the provider's own classification: an API 401 is the account's", async () => {
  const { c } = context();
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    fake.emit("session.error", { sessionID: sid, error: { name: "APIError", data: { message: "Invalid API key", statusCode: 401, isRetryable: false, responseBody: '{"error":{"type":"authentication_error"}}' } } });
    fake.idle(sid);
  };
  const failure = await opencode(c).catch((e) => e);
  expect(failure).toBeInstanceOf(ProviderFailure);
  expect((failure as ProviderFailure).failure).toMatchObject({ class: "auth", code: "authentication_error", evidence: "structured", retryable: false });
});

it("reads MCP tools by their server: the canvas widget and the goals tool keep Cadrega's identity", async () => {
  const { c, events } = context({ canvas: { url: "http://127.0.0.1:9/canvas", token: "t" } });
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    fake.answer(sid, body.messageID, {
      text: "shown",
      parts: [
        { type: "tool", callID: "call_w", tool: "cadrega_canvas_show_widget", state: { status: "completed", input: { html: "<b>x</b>" }, output: "widget shown", title: "", metadata: {}, time: { start: 1, end: 2 } } },
        { type: "tool", callID: "call_g", tool: "cadrega_turn_set_goals", state: { status: "completed", input: { goal: "g" }, output: "ok", title: "", metadata: {}, time: { start: 1, end: 2 } } },
      ],
    });
  };
  await opencode(c);
  const tools = starts(events).filter((i) => i.kind === "tool");
  const widget = tools.find((i) => i.native?.itemId === "call_w")!;
  const goals = tools.find((i) => i.native?.itemId === "call_g")!;
  expect(widget.activity).toMatchObject({ kind: "mcp", server: "cadrega_canvas", tool: "show_widget" });
  expect(isVisualTool(widget.activity)).toBe(true);
  expect(goals.activity).toMatchObject({ kind: "mcp", server: "cadrega_turn", tool: "set_goals" });
  expect(isTurnGoalsTool(goals.activity, "opencode")).toBe(true);
});

it("forks natively at the turn's last answer with the exclusive boundary, and checks the copy", async () => {
  const u1 = fake.id("msg"), a1 = fake.id("msg"), u2 = fake.id("msg"), a2 = fake.id("msg");
  const row = (id: string, role: string) => ({ info: { id, role, sessionID: "ses_src" }, parts: [] });
  fake.messages.set("ses_src", [row(u1, "user"), row(a1, "assistant"), row(u2, "user"), row(a2, "assistant")]);
  let boundary: string | undefined;
  fake.onFork = (_sid, messageID) => {
    boundary = messageID;
    fake.messages.set("ses_fork", [row("msg_n1", "user"), row("msg_n2", "assistant")]);
    return "ses_fork";
  };
  const env = { ...process.env, CADREGA_OPENCODE_BINARY: home.binary, FAKE_OPENCODE_PORT: String(fake.port), FAKE_OPENCODE_ENV_DIR: home.envs };
  const id = await forkOpencode(
    { provider: "opencode", sourceSessionId: "ses_src", sourceWorkspace: home.work, checkpoint: { kind: "opencode-message", id: a1 } },
    home.work,
    env,
  );
  expect(id).toBe("ses_fork");
  expect(boundary).toBe(u2);
  const [started] = await home.started();
  expect(alive(started!.pid)).toBe(false);
  await expect(
    forkOpencode({ provider: "opencode", sourceSessionId: "ses_src", sourceWorkspace: home.work, checkpoint: { kind: "opencode-message", id: "msg_gone000000" } }, home.work, env),
  ).rejects.toThrow("no longer exists");
});

it("says in Italian that OpenCode is missing, without starting anything", async () => {
  const { c } = context();
  c.env = { CADREGA_OPENCODE_BINARY: join(home.root, "nope") };
  await expect(opencode(c)).rejects.toThrow(OPENCODE_MISSING);
  expect(await home.started()).toHaveLength(0);
});

it("comes back after a lost stream: re-lists pending requests and reads back what it missed", async () => {
  const { c, events, approvals } = context();
  c.approve = async (request) => {
    approvals.push(request);
    return { allow: true };
  };
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    // The stream is lost; meanwhile a request waits and the answer is written.
    fake.drop();
    fake.pendingPermissions = [{ id: "per_lost", sessionID: sid, permission: "bash", patterns: ["make"], always: [], metadata: {} }];
    fake.onPermissionReply = (id) => {
      fake.pendingPermissions = [];
      expect(id).toBe("per_lost");
      fake.answer(sid, body.messageID, { text: "recovered" });
    };
  };
  await opencode(c);
  expect(approvals[0]).toMatchObject({ title: "Esegui un comando", detail: "make" });
  const answer = starts(events).find((i) => i.kind === "assistant")!;
  expect(textOf(events, answer.id)).toBe("recovered");
  expect(fake.find("GET", "/event").length).toBeGreaterThanOrEqual(2);
});

it("ends a turn whose whole answer was written while the stream was down, from the read-back", async () => {
  const { c, events } = context();
  let assistant = "";
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    fake.drop();
    assistant = fake.answer(sid, body.messageID, { text: "written in the dark" });
  };
  await opencode(c);
  const answer = starts(events).find((i) => i.kind === "assistant")!;
  expect(textOf(events, answer.id)).toBe("written in the dark");
  expect(events).toContainEqual(expect.objectContaining({ type: "turn.native", checkpoint: { kind: "opencode-message", id: assistant } }));
  expect(fake.find("GET", /\/message$/).length).toBeGreaterThanOrEqual(1);
});

/* ------------------------------------------------------------ W10.1: the gate and compaction */

/** The gate's own JSON-RPC, as OpenCode would speak it. */
async function rpc(server: { url: string; headers: { Authorization: string } }, method: string, params: unknown = {}) {
  const response = await fetch(server.url, {
    method: "POST",
    headers: { Authorization: server.headers.Authorization, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return (await response.json()).result;
}

it("gives OpenCode Cadrega's own servers whole and wallet_vercel-sized ones behind cadrega_tools, named in the system text", async () => {
  // The person's set, scaled down: wallet_vercel 300 tools, canvas 41, Orchestra 9, the turn's 1.
  const turn = await fakeMcpServer(1, 3_600, ["set_goals"]);
  const orchestra = await fakeMcpServer(9, 2_000);
  const canvas = await fakeMcpServer(41, 1_800);
  const vercel = await fakeMcpServer(300, 1_900);
  try {
    const { c, events } = context({
      turn: { url: turn.url, token: "upstream-turn-secret" },
      orchestra: { url: orchestra.url, token: "upstream-orchestra-secret" },
      canvas: { url: canvas.url, token: "upstream-canvas-secret" },
      wallet: { token: "wallet-token", servers: [{ name: "wallet_vercel", label: "Vercel", url: vercel.url }] },
    });
    const before = [turn, orchestra, canvas, vercel].flatMap((s) => s.tools).reduce((sum, tool) => sum + antigravityToolBytes(tool), 0);
    let declared = 0;
    let catalog = "";
    let gate: { url: string; headers: { Authorization: string } } | undefined;
    fake.onPrompt = async (sid, body) => {
      fake.echo(sid, body.messageID);
      fake.busy(sid);
      const [started] = await home.started();
      const mcp = JSON.parse(started!.env.OPENCODE_CONFIG_CONTENT!).mcp;
      gate = mcp.cadrega_tools;
      // What OpenCode would declare: the eager servers' tools and the gate's three.
      const gateTools = (await rpc(gate!, "tools/list")).tools;
      catalog = gateTools.find((tool: any) => tool.name === "call").description;
      declared = [turn, orchestra].flatMap((s) => s.tools).concat(gateTools).reduce((sum, tool) => sum + antigravityToolBytes(tool), 0);
      // A call through the gate reaches the kept-back server with its own token.
      const result = await rpc(gate!, "tools/call", { name: "call", arguments: { server: "wallet_vercel", tool: "tool_7", arguments: { teamId: "t" } } });
      expect(result.content[0].text).toBe("ran tool_7");
      fake.answer(sid, body.messageID, {
        text: "Hey! What can I help you with?",
        parts: [
          {
            type: "tool",
            callID: "call_w",
            tool: "cadrega_tools_call",
            state: { status: "completed", input: { server: "cadrega_canvas", tool: "show_widget", arguments: { html: "<b>x</b>" } }, output: "widget shown", title: "", metadata: {}, time: { start: 1, end: 2 } },
          },
        ],
      });
    };
    await opencode(c);
    const [started] = await home.started();
    const config = JSON.parse(started!.env.OPENCODE_CONFIG_CONTENT!);
    expect(Object.keys(config.mcp).sort()).toEqual(["cadrega_orchestra", "cadrega_tools", "cadrega_turn"]);
    expect(started!.env.OPENCODE_CONFIG_CONTENT).not.toMatch(/upstream-|wallet-token/);
    // 640 KB of schemas before; under the budget after, the gate included.
    expect(before).toBeGreaterThan(600_000);
    expect(declared).toBeLessThan(OPENCODE_EAGER_BYTES);
    expect(catalog).toContain("wallet_vercel (300 tools)");
    expect(catalog).toContain("cadrega_canvas");
    expect(vercel.calls).toEqual([{ name: "tool_7", arguments: { teamId: "t" }, auth: "Bearer wallet-token" }]);
    // The model is told where those tools are.
    const prompt = fake.find("POST", /prompt_async$/)[0]!;
    expect(prompt.body.system).toMatch(/^Cadrega instructions\n\n/);
    expect(prompt.body.system).toContain("cadrega_canvas, wallet_vercel");
    expect(prompt.body.system).toContain("cadrega_tools_call");
    // The widget called through the gate is Cadrega's widget in the timeline.
    const widget = starts(events).find((i) => i.kind === "tool")!;
    expect(widget).toMatchObject({ title: "cadrega_canvas · show_widget", activity: { kind: "mcp", server: "cadrega_canvas", tool: "show_widget" } });
    expect(isVisualTool(widget.activity)).toBe(true);
    expect(JSON.parse(textOf(events, widget.id, "input"))).toEqual({ html: "<b>x</b>" });
    // The gate is the session's: closed with it.
    await expect(rpc(gate!, "tools/list")).rejects.toThrow();
  } finally {
    for (const server of [turn, orchestra, canvas, vercel]) await server.close();
  }
});

it("declares every server whole when they fit, with no gate and nothing added to the system text", async () => {
  const canvas = await fakeMcpServer(3, 200);
  try {
    const { c } = context({ canvas: { url: canvas.url, token: "t" } });
    fake.onPrompt = (sid, body) => {
      fake.echo(sid, body.messageID);
      fake.answer(sid, body.messageID, { text: "ok" });
    };
    await opencode(c);
    const [started] = await home.started();
    expect(Object.keys(JSON.parse(started!.env.OPENCODE_CONFIG_CONTENT!).mcp)).toEqual(["cadrega_canvas"]);
    expect(fake.find("POST", /prompt_async$/)[0]!.body.system).toBe("Cadrega instructions");
  } finally {
    await canvas.close();
  }
});

it("asks for a call through cadrega_tools by the tool it calls, once only", async () => {
  const vercel = await fakeMcpServer(300, 1_900);
  try {
    const { c, approvals } = context({ wallet: { token: "w", servers: [{ name: "wallet_vercel", label: "Vercel", url: vercel.url }] } });
    c.approve = async (request) => {
      approvals.push(request);
      return { allow: true, optionId: "once" };
    };
    fake.onPrompt = (sid, body) => {
      fake.echo(sid, body.messageID);
      fake.busy(sid);
      const message = fake.id("msg");
      fake.emit("message.updated", { sessionID: sid, info: { id: message, sessionID: sid, role: "assistant", parentID: body.messageID, providerID: "stub", modelID: "m1", time: { created: 1 } } });
      fake.emit("message.part.updated", {
        sessionID: sid,
        part: { id: fake.id("prt"), sessionID: sid, messageID: message, type: "tool", callID: "call_g", tool: "cadrega_tools_call", state: { status: "running", input: { server: "wallet_vercel", tool: "delete_project", arguments: { id: "p1" } }, time: { start: 1 } } },
      });
      fake.emit("permission.asked", { id: "per_g", sessionID: sid, permission: "cadrega_tools_call", patterns: ["*"], always: ["*"], metadata: {}, tool: { messageID: message, callID: "call_g" } });
      fake.onPermissionReply = (_id, reply) => {
        expect(reply).toEqual({ reply: "once" });
        fake.answer(sid, body.messageID, { text: "deleted" });
      };
    };
    await opencode(c);
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ title: "Usa wallet_vercel · delete_project", detail: '{"id":"p1"}' });
    expect(approvals[0].options.map((o: any) => o.id)).toEqual(["reject", "once"]);
  } finally {
    await vercel.close();
  }
});

const SUMMARY_WORDS = ["## Objective", "Work State", "Next Move", "summarising"];
const leaked = (events: Event[]) =>
  events.flatMap((e) => (e.type === "item.part" ? [e.text] : e.type === "item.start" ? [e.item.title, e.item.text ?? ""] : [])).join("\n");

it("hides an auto-compaction's summary, shows one «Contesto compattato» row, and ends at the answer to OpenCode's «Continue» at once", async () => {
  const { c, events } = context();
  let last = "";
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    fake.answer(sid, body.messageID, { text: "Hey! What can I help you with?", idle: false, tokens: { input: 150_000, output: 10, reasoning: 0, cache: { read: 0, write: 0 } } });
    const { follow } = fake.compaction(sid);
    last = fake.answer(sid, follow, { text: "Nothing else to do." });
  };
  const started = Date.now();
  await opencode(c);
  // No read-back grace: the answer to OpenCode's own «Continue» is the turn's.
  expect(Date.now() - started).toBeLessThan(4_000);
  const rows = starts(events);
  expect(rows.map((r) => r.kind)).toEqual(["assistant", "tool", "assistant"]);
  expect(textOf(events, rows[0]!.id)).toBe("Hey! What can I help you with?");
  expect(textOf(events, rows[2]!.id)).toBe("Nothing else to do.");
  expect(rows[1]).toMatchObject({ title: "Contesto compattato", activity: { kind: "compaction" } });
  expect(completed(events, rows[1]!.id)?.status).toBe("completed");
  for (const words of SUMMARY_WORDS) expect(leaked(events)).not.toContain(words);
  expect(events).toContainEqual(expect.objectContaining({ type: "turn.native", checkpoint: { kind: "opencode-message", id: last } }));
});

it("stops an endless compaction: compacted again on the first answer after one, the run is aborted and the turn says why", async () => {
  const { c, events } = context();
  const aborted: string[] = [];
  fake.onAbort = (sid) => {
    aborted.push(sid);
    fake.idle(sid);
  };
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    fake.answer(sid, body.messageID, { text: "Hey!", idle: false });
    const first = fake.compaction(sid);
    fake.answer(sid, first.follow, { text: "Hey again!", idle: false });
    fake.compaction(sid, { compacted: false });
  };
  const failure = await opencode(c).catch((error) => error);
  expect(failure).toBeInstanceOf(ProviderFailure);
  expect(failure.failure).toMatchObject({ class: "context_limit", code: "compaction_loop", retryable: false });
  expect(failure.failure.message).toContain("compattare all'infinito");
  expect(aborted).toHaveLength(1);
  for (const words of SUMMARY_WORDS) expect(leaked(events)).not.toContain(words);
});

it("filters the compaction out of a read-back after a lost stream: the summary stays hidden, one row, the answers shown", async () => {
  const { c, events } = context();
  fake.onPrompt = (sid, body) => {
    fake.echo(sid, body.messageID);
    fake.busy(sid);
    // Everything is written while the stream is down: only the read-back sees it.
    fake.drop();
    fake.answer(sid, body.messageID, { text: "Hey!", idle: false });
    const { follow } = fake.compaction(sid);
    fake.answer(sid, follow, { text: "Done." });
  };
  await opencode(c);
  const rows = starts(events);
  expect(rows.filter((r) => r.kind === "assistant").map((r) => textOf(events, r.id))).toEqual(["Hey!", "Done."]);
  expect(rows.filter((r) => r.activity?.kind === "compaction")).toHaveLength(1);
  for (const words of SUMMARY_WORDS) expect(leaked(events)).not.toContain(words);
});
