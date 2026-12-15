import { beforeEach, expect, it, vi } from "vitest";
import type { Event } from "@cadrega/contracts";
import type { ProviderContext } from "./types";
import { ProviderInterrupted } from "./types";
const wire = vi.hoisted(() => ({
  hosts: [] as any[],
  command: null as any,
  read: null as any,
}));
vi.mock("./meta-protocol", async (original) => {
  const actual = await original<typeof import("./meta-protocol")>();
  return {
    ...actual,
    metaHost: vi.fn(async (cwd, env, mode, handlers) => {
      const host: any = {
        cwd,
        env,
        mode,
        handlers,
        initializeResult: { grantedCapabilities: ["sessionMcp"] },
        exited: new Promise(() => {}),
        close: vi.fn(async () => {}),
        connection: {
          command: vi.fn(async (method, params) => {
            if (wire.command) {
              const result = await wire.command(host, method, params);
              if (result !== undefined) return result;
            }
            if (method === "session/start" || method === "session/resume")
              return {
                session: {
                  sessionId: params.sessionId ?? "root",
                  workspaceRoot: cwd,
                  modelId: "muse",
                  activeTurnId: null,
                },
              };
            if (method === "turn/start") {
              host.handlers.notify({
                method: "turn/started",
                params: {
                  sessionId: "root",
                  turnId: "turn",
                  viewCursor: "start",
                },
              });
              host.handlers.notify({
                method: "item/completed",
                params: {
                  sessionId: "root",
                  viewCursor: "answer",
                  item: {
                    itemId: "answer",
                    turnId: "turn",
                    kind: "agentMessage",
                    status: "completed",
                    revision: 2,
                    text: "DONE",
                  },
                },
              });
              host.handlers.notify({
                method: "turn/completed",
                params: {
                  sessionId: "root",
                  turnId: "turn",
                  viewCursor: "end",
                  terminal: "completed",
                },
              });
              return {
                turnId: "turn",
                status: "accepted",
                disposition: "started",
                startedNewTurn: true,
              };
            }
            return { status: "accepted" };
          }),
          request: vi.fn(async (method, params) => {
            if (wire.read) return wire.read(host, method, params);
            return {};
          }),
        },
      };
      wire.hosts.push(host);
      return host;
    }),
  };
});
import { meta, metaAnswers, metaApprovalOptions } from "./meta";
import { metaModels, metaPermissionMode } from "./meta-protocol";
function context(extra: Partial<ProviderContext> = {}) {
  const events: Event[] = [];
  const controller = new AbortController();
  const c: ProviderContext = {
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "meta",
    cwd: "/tmp",
    model: "muse",
    text: "hello",
    instruction: "HISTORY_CLI and BOT_PROFILE",
    session: null,
    env: { CADREGA_HISTORY_TOKEN: "scoped" },
    permissionMode: "ask",
    signal: controller.signal,
    emit: (e) => events.push(e),
    approve: async () => ({ allow: false }),
    ...extra,
  };
  return { c, events, controller };
}
beforeEach(() => {
  wire.hosts = [];
  wire.command = null;
  wire.read = null;
});
it("runs through the SDK with scoped instructions and emits a native checkpoint", async () => {
  const { c, events } = context();
  await meta(c);
  const host = wire.hosts[0];
  expect(host.env.CADREGA_HISTORY_TOKEN).toBe("scoped");
  const start = host.connection.command.mock.calls.find(
    ([method]: string[]) => method === "turn/start",
  )[1];
  expect(start.input[0].text).toContain("HISTORY_CLI and BOT_PROFILE");
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "turn.native",
      checkpoint: { kind: "meta-turn", id: "turn" },
    }),
  );
  expect(host.close).toHaveBeenCalledOnce();
});
it("classifies a refusal of the account at its own border: Muse's terminal error kind, never its words", async () => {
  const { ProviderFailure } = await import("./failure");
  const failWith = (error: { kind: string; message: string }) => {
    wire.command = (host: any, method: string) => {
      if (method !== "turn/start") return undefined;
      host.handlers.notify({ method: "turn/started", params: { sessionId: "root", turnId: "turn", viewCursor: "start" } });
      host.handlers.notify({ method: "turn/completed", params: { sessionId: "root", turnId: "turn", viewCursor: "end", terminal: "failed", error } });
      return { turnId: "turn", status: "accepted", disposition: "started", startedNewTurn: true };
    };
  };
  failWith({ kind: "authRequired", message: "Sign in again, fixture.person@example.test" });
  const refused = await meta(context().c).catch((e: unknown) => e);
  expect(refused).toBeInstanceOf(ProviderFailure);
  expect((refused as InstanceType<typeof ProviderFailure>).failure).toMatchObject({ class: "auth", evidence: "structured", need: "signin" });
  // Another kind, whatever its words say: the chat's own failure, no need.
  failWith({ kind: "providerError", message: "402 Payment Required: subscription inactive, /login" });
  const words = await meta(context().c).catch((e: unknown) => e);
  expect(words).not.toBeInstanceOf(ProviderFailure);
  expect((words as Error).message).toContain("402 Payment Required");
});
it("resumes the exact session and resets policy before delivering any input", async () => {
  const { c } = context({ session: { nativeId: "existing" } as any });
  wire.command = (host: any, method: string) => {
    if (method === "turn/start") {
      host.handlers.notify({
        method: "turn/started",
        params: { sessionId: "existing", turnId: "new" },
      });
      host.handlers.notify({
        method: "turn/completed",
        params: { sessionId: "existing", turnId: "new", terminal: "completed" },
      });
      return { turnId: "new", disposition: "started", startedNewTurn: true };
    }
  };
  await meta(c);
  const calls = wire.hosts[0].connection.command.mock.calls;
  expect(calls[0].slice(0, 2)).toMatchObject([
    "session/resume",
    { sessionId: "existing", excludeItems: true },
  ]);
  expect(calls[1].slice(0, 2)).toMatchObject([
    "session/setApprovalMode",
    { mode: "onRequest" },
  ]);
});
it("keeps one ordered turn through background children and the parent's automatic wake", async () => {
  const childItem = {
    itemId: "spawn",
    kind: "subagent",
    revision: 1,
    status: "inProgress",
    subagentId: "a",
    childSessionId: "child",
    role: "Child",
  };
  const started = {
    method: "turn/started",
    params: { sessionId: "root", turnId: "turn", viewCursor: "start" },
  };
  const terminal = {
    method: "turn/completed",
    params: {
      sessionId: "root",
      turnId: "turn",
      viewCursor: "end",
      terminal: "completed",
    },
  };
  wire.command = (host: any, method: string) => {
    if (method !== "turn/start") return;
    for (const e of [
      started,
      {
        method: "item/started",
        params: { sessionId: "root", viewCursor: "spawn", item: childItem },
      },
      terminal,
    ])
      host.handlers.notify(e);
    setTimeout(() => {
      host.handlers.notify({
        method: "turn/started",
        params: { sessionId: "root", turnId: "wake", viewCursor: "wake" },
      });
      host.handlers.notify({
        method: "item/completed",
        params: {
          sessionId: "child",
          viewCursor: "late",
          item: {
            itemId: "late",
            kind: "agentMessage",
            revision: 1,
            status: "completed",
            text: "LATE",
          },
        },
      });
      host.handlers.notify({
        method: "item/completed",
        params: {
          sessionId: "root",
          viewCursor: "child-done",
          item: { ...childItem, revision: 2, status: "completed" },
        },
      });
      host.handlers.notify({
        method: "turn/completed",
        params: {
          sessionId: "root",
          turnId: "wake",
          viewCursor: "wake-end",
          terminal: "completed",
        },
      });
    }, 20);
    return { turnId: "turn", disposition: "started", startedNewTurn: true };
  };
  wire.read = (_host: any, method: string) =>
    method === "session/read"
      ? { viewCursor: "child-head" }
      : method === "view/page"
        ? {
            events: [
              {
                method: "item/completed",
                params: {
                  sessionId: "child",
                  viewCursor: "child-answer",
                  item: {
                    itemId: "reply",
                    kind: "agentMessage",
                    revision: 2,
                    status: "completed",
                    text: "CHILD",
                  },
                },
              },
            ],
            nextCursor: null,
          }
        : {};
  const { c, events } = context({
    canvas: { url: "http://127.0.0.1:1/mcp", token: "scoped" },
  });
  await meta(c);
  const replies = events.filter(
    (e) => e.type === "item.start" && e.item.kind === "assistant",
  );
  expect(replies).toHaveLength(2);
  expect(
    replies.every((e) => e.type === "item.start" && e.item.agent?.id === "a"),
  ).toBe(true);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "turn.native",
      checkpoint: { kind: "meta-turn", id: "wake" },
    }),
  );
  expect(wire.hosts[0].close).toHaveBeenCalledOnce();
});
it("cancels the native turn and closes its host without waiting for model completion", async () => {
  const { c, controller } = context();
  wire.command = (host: any, method: string) => {
    if (method === "turn/start") {
      host.handlers.notify({
        method: "turn/started",
        params: { sessionId: "root", turnId: "turn" },
      });
      setTimeout(() => controller.abort(), 5);
      return { turnId: "turn", disposition: "started", startedNewTurn: true };
    }
  };
  await expect(meta(c)).rejects.toBeInstanceOf(ProviderInterrupted);
  expect(
    wire.hosts[0].connection.command.mock.calls.some(
      ([m]: string[]) => m === "turn/cancel",
    ),
  ).toBe(true);
  expect(wire.hosts[0].close).toHaveBeenCalledOnce();
});
it("preserves offered approval scopes and distinguishes choices from free text", () => {
  expect(
    metaApprovalOptions({
      availableChoices: [
        {
          choiceId: "once",
          label: "Allow once",
          decision: "approved",
          scope: "once",
        },
        {
          choiceId: "persist",
          label: "Remember",
          decision: "approvedPolicyAmendment",
          scope: "localPersistent",
          rulePreview: "Read /tmp",
        },
        { choiceId: "unknown", decision: "newChoice", scope: "once" },
      ],
    } as any),
  ).toEqual([
    { id: "once", label: "Allow once", allow: true, scope: "once" },
    {
      id: "persist",
      label: "Remember",
      allow: true,
      scope: "persistent",
      description: "Read /tmp",
    },
  ]);
  expect(
    metaAnswers(
      {
        questions: [
          {
            id: "q",
            selection: { mode: "multiple" },
            options: [{ label: "Blue" }],
          },
        ],
      } as any,
      { q: ["Blue", "Custom"] },
    ),
  ).toEqual([
    { questionId: "q", selectedLabels: ["Blue"], freeText: "Custom" },
  ]);
});
it("offers the native model variants and rejects unsupported permission claims", () => {
  const model = metaModels([
    {
      providerId: "meta",
      modelId: "current",
      displayLabel: "Current",
      description: "Contributor terms",
      isDefault: true,
      variants: ["minimal", "high", "max"],
    } as any,
  ])[0];
  expect(model).toMatchObject({
    provider: "meta",
    efforts: ["minimal", "high", "max"],
    effort: "high",
    description: "Contributor terms",
  });
  expect(
    metaModels(
      ["muse-spark-1.3", "muse-spark-1.2-contributor"].map((id) => ({
        providerId: "meta",
        modelId: id,
        displayLabel: id,
      })) as any,
    ).map((m) => m.label),
  ).toEqual(["Muse Spark 1.3", "Muse Spark 1.2 Contributor"]);
  expect(metaPermissionMode("fullAccess")).toBe("allowAll");
  expect(() => metaPermissionMode("auto")).toThrow();
});
it("replaces approval stages with exact native choices while keeping the original tool context", async () => {
  const asked: any[] = [];
  const permission = {
    sessionId: "root",
    approvalId: "a",
    itemId: "tool",
    toolName: "bash",
    rawArgs: '{"command":"read"}',
    subject: { kind: "shell" },
    currentRequirementId: { approvalId: "a", sourceIndex: 0 },
    availableChoices: [
      {
        choiceId: "native-once",
        label: "Allow",
        decision: "approved",
        scope: "once",
      },
    ],
  };
  wire.command = (host: any, method: string, params: any) => {
    if (method === "turn/start") {
      host.handlers.notify({
        method: "turn/started",
        params: { sessionId: "root", turnId: "turn" },
      });
      host.handlers.notify({
        method: "approval/requested",
        params: permission,
      });
      setTimeout(
        () =>
          host.handlers.notify({
            method: "approval/updated",
            params: {
              sessionId: "root",
              approvalId: "a",
              currentRequirementId: { approvalId: "a", sourceIndex: 1 },
              availableChoices: [
                {
                  choiceId: "stage-two",
                  label: "Allow second stage",
                  decision: "approved",
                  scope: "once",
                },
              ],
              subject: { kind: "shell" },
            },
          }),
        10,
      );
      return { turnId: "turn", disposition: "started", startedNewTurn: true };
    }
    if (method === "approval/decide") {
      expect(params).toMatchObject({
        choiceId: "stage-two",
        requirementId: { sourceIndex: 1 },
      });
      host.handlers.notify({
        method: "turn/completed",
        params: { sessionId: "root", turnId: "turn", terminal: "completed" },
      });
    }
  };
  const { c } = context({
    approve: async (request, signal) => {
      asked.push(request);
      if (asked.length === 1)
        return new Promise((resolve) =>
          signal!.addEventListener("abort", () => resolve({ allow: false }), {
            once: true,
          }),
        );
      return { allow: true, optionId: "stage-two" };
    },
  });
  await meta(c);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toMatchObject({
    title: "Meta Code: bash",
    detail: permission.rawArgs,
    native: { itemId: "tool" },
  });
});
it("does not fail the turn over a decision the host had already settled", async () => {
  wire.command = (host: any, method: string) => {
    if (method === "turn/start") {
      host.handlers.notify({ method: "turn/started", params: { sessionId: "root", turnId: "turn" } });
      host.handlers.notify({
        method: "approval/requested",
        params: {
          sessionId: "root",
          approvalId: "a",
          itemId: "tool",
          toolName: "tool",
          subject: { kind: "tool" },
          currentRequirementId: { approvalId: "a", sourceIndex: 1 },
          availableChoices: [{ choiceId: "once", label: "Allow", decision: "approved", scope: "once" }],
        },
      });
      return { turnId: "turn", disposition: "started", startedNewTurn: true };
    }
    if (method === "approval/decide") {
      // What Meta Code answers on the second requirement of an MCP tool.
      setTimeout(() => host.handlers.notify({ method: "turn/completed", params: { sessionId: "root", turnId: "turn", terminal: "completed" } }), 5);
      throw new Error("approval a is already resolved");
    }
  };
  const { c } = context({ approve: async () => ({ allow: true, optionId: "once" }) });
  await expect(meta(c)).resolves.toBeUndefined();
});
it("still fails the turn when a decision is refused for any other reason", async () => {
  wire.command = (host: any, method: string) => {
    if (method === "turn/start") {
      host.handlers.notify({ method: "turn/started", params: { sessionId: "root", turnId: "turn" } });
      host.handlers.notify({
        method: "approval/requested",
        params: {
          sessionId: "root",
          approvalId: "a",
          itemId: "tool",
          toolName: "tool",
          subject: { kind: "tool" },
          currentRequirementId: { approvalId: "a", sourceIndex: 0 },
          availableChoices: [{ choiceId: "once", label: "Allow", decision: "approved", scope: "once" }],
        },
      });
      return { turnId: "turn", disposition: "started", startedNewTurn: true };
    }
    if (method === "approval/decide") throw new Error("the host broke");
  };
  const { c } = context({ approve: async () => ({ allow: true, optionId: "once" }) });
  await expect(meta(c)).rejects.toThrow("the host broke");
});
it("applies full access to known child approval subjects without persisting a wider grant", async () => {
  const approve = vi.fn();
  wire.command = (host: any, method: string, params: any) => {
    if (method === "turn/start") {
      host.handlers.notify({
        method: "turn/started",
        params: { sessionId: "root", turnId: "turn" },
      });
      host.handlers.notify({
        method: "approval/requested",
        params: {
          sessionId: "root",
          approvalId: "a",
          subject: { kind: "tool" },
          subagentOrigin: { childSessionId: "child" },
          currentRequirementId: { approvalId: "a", sourceIndex: 0 },
          availableChoices: [
            {
              choiceId: "one-action",
              label: "Allow",
              decision: "approved",
              scope: "once",
            },
            {
              choiceId: "remember",
              label: "Remember",
              decision: "approvedPolicyAmendment",
              scope: "localPersistent",
            },
          ],
        },
      });
      return { turnId: "turn", disposition: "started", startedNewTurn: true };
    }
    if (method === "approval/decide") {
      expect(params.choiceId).toBe("one-action");
      host.handlers.notify({
        method: "turn/completed",
        params: { sessionId: "root", turnId: "turn", terminal: "completed" },
      });
    }
  };
  await meta(context({ permissionMode: "fullAccess", approve }).c);
  expect(approve).not.toHaveBeenCalled();
});
it("does not consume Muse 1.4's provisional incomplete child cursor before the real result", async () => {
  const { MetaSession } = await import("./meta-session");
  const { MetaNormalizer } = await import("./meta-normalizer");
  const { TurnEmitter } = await import("./types");
  const { c, events } = context();
  const session = new MetaSession(c);
  session.sessionId = "root";
  const n = new MetaNormalizer(new TurnEmitter(c), "root", "muse");
  const child = {
    sessionId: "child",
    parentSessionId: "root",
    item: {
      itemId: "spawn",
      kind: "subagent",
      revision: 1,
      status: "inProgress",
      childSessionId: "child",
      subagentId: "agent",
    },
  };
  session.children.set("child", child);
  n.child(child);
  const state = session as any;
  state.nativeChildren = { read: async () => [] };
  state.sink = (event: any) => n.event(event);
  let completed = false;
  const item = {
    itemId: "tool",
    kind: "toolCall",
    tool: "bash",
    args: '{"command":"sleep 6"}',
  };
  const requests: any[] = [];
  state.host = {
    connection: {
      request: async (_method: string, params: any) => {
        requests.push(params);
        return {
          events: completed
            ? [
                {
                  method: "item/completed",
                  params: {
                    sessionId: "child",
                    viewCursor: "two",
                    item: {
                      ...item,
                      revision: 2,
                      status: "completed",
                      visibleOutput: "OK",
                    },
                  },
                },
              ]
            : [
                {
                  method: "item/started",
                  params: {
                    sessionId: "child",
                    viewCursor: "one",
                    item: { ...item, revision: 1, status: "inProgress" },
                  },
                },
                {
                  method: "item/completed",
                  params: {
                    sessionId: "child",
                    viewCursor: "two",
                    item: {
                      ...item,
                      revision: 2,
                      status: "failed",
                      failureReason: "incomplete",
                    },
                  },
                },
              ],
          nextCursor: null,
        };
      },
    },
  };
  await state.page("child");
  expect(events.filter((e) => e.type === "item.complete")).toHaveLength(0);
  completed = true;
  await state.page("child", state.pageCursors.get("child"));
  expect(requests[1].cursor).toBe("one");
  expect(events.filter((e) => e.type === "item.complete")).toEqual([
    expect.objectContaining({ status: "completed" }),
  ]);
  expect(events).toContainEqual(
    expect.objectContaining({ type: "item.part", text: "OK" }),
  );
});
it("retries a child announced before MSP has registered its durable session", async () => {
  const { MetaSession } = await import("./meta-session");
  const { MspError } = await import("@muse-code/sdk");
  const session = new MetaSession(context().c);
  const state = session as any;
  session.sessionId = "root";
  state.nativeChildren = { read: async () => [], add: async () => {} };
  const child = {
    sessionId: "child",
    parentSessionId: "root",
    item: {
      itemId: "task",
      kind: "subagent",
      status: "inProgress",
      revision: 1,
    },
  };
  session.children.set("child", child);
  let reads = 0;
  state.host = {
    connection: {
      request: async (method: string) => {
        if (method === "session/read") {
          if (++reads === 1)
            throw new MspError({
              code: -32001,
              message: "not registered yet",
              data: { kind: "sessionNotFound" },
            });
          return { session: {}, viewCursor: "head" };
        }
        return method === "view/page" ? { events: [], nextCursor: null } : {};
      },
    },
  };
  await state.follow(child);
  expect(state.followed.has("child")).toBe(false);
  await state.process({ method: "meta/poll", params: { sessionId: "root" } });
  expect(reads).toBe(2);
  expect(state.followed.has("child")).toBe(true);
});

it("opens the next turn with a message sent while the parent waits for its children", async () => {
  const childItem = {
    itemId: "spawn",
    kind: "subagent",
    revision: 1,
    status: "inProgress",
    subagentId: "a",
    childSessionId: "child",
    role: "Child",
  };
  const ended = (turnId: string) => ({
    method: "turn/completed",
    params: { sessionId: "root", turnId, viewCursor: `${turnId}-end`, terminal: "completed" },
  });
  const started = (turnId: string) => ({
    method: "turn/started",
    params: { sessionId: "root", turnId, viewCursor: `${turnId}-start` },
  });
  const inputs: any[] = [];
  let turns = 0;
  wire.command = (host: any, method: string, params: any) => {
    if (method !== "turn/start") return;
    inputs.push(params);
    const turnId = `turn-${++turns}`;
    host.handlers.notify(started(turnId));
    if (turns === 1)
      host.handlers.notify({
        method: "item/started",
        params: { sessionId: "root", viewCursor: "spawn", item: childItem },
      });
    host.handlers.notify(ended(turnId));
    return { turnId, disposition: "started", startedNewTurn: true };
  };
  wire.read = (_host: any, method: string) =>
    method === "session/read"
      ? { viewCursor: "child-head" }
      : method === "view/page"
        ? { events: [], nextCursor: null }
        : {};
  let steer!: Parameters<NonNullable<ProviderContext["registerSteer"]>>[0];
  const { c, events } = context({
    registerSteer: (fn) => {
      steer = fn;
      return () => {};
    },
  });
  const run = meta(c);
  const phases = () =>
    events.filter((e) => e.type === "turn.phase").map((e) => e.phase);
  await vi.waitFor(() => expect(phases()).toEqual(["waiting_for_agents"]));
  await expect(
    steer({ id: crypto.randomUUID(), text: "2+2?", attachments: [] }),
  ).resolves.toEqual({ delivery: "provider" });
  expect(inputs).toHaveLength(2);
  expect(inputs[1].displayText).toBe("2+2?");
  expect(phases()).toEqual(["waiting_for_agents", "working", "waiting_for_agents"]);
  const host = wire.hosts[0];
  host.handlers.notify({
    method: "item/completed",
    params: {
      sessionId: "root",
      viewCursor: "child-done",
      item: { ...childItem, revision: 2, status: "completed" },
    },
  });
  host.handlers.notify(started("wake"));
  host.handlers.notify(ended("wake"));
  await run;
  expect(phases().at(-1)).toBe("working");
});

it("recovers into a fresh session when session/resume reports sessionNotFound and the core grants sessionLost", async () => {
  const { MspError } = await import("@muse-code/sdk");
  const OLD_BRIDGE = "[Cadrega session bridge: 2 turns]\nOLD\n\n";
  const NEW_BRIDGE = "[Cadrega session bridge: fresh session]\nNEW\n\n";
  wire.command = (host: any, method: string, params: any) => {
    if (method === "session/resume")
      throw new MspError({
        code: -32004,
        message: `Session not found: ${params.sessionId}`,
        data: { kind: "sessionNotFound" },
      });
    if (method === "session/start")
      return {
        session: {
          sessionId: "fresh-meta",
          workspaceRoot: host.cwd,
          modelId: "muse",
          activeTurnId: null,
        },
      };
    if (method === "turn/start") {
      host.handlers.notify({
        method: "turn/started",
        params: { sessionId: "fresh-meta", turnId: "turn-fresh", viewCursor: "s" },
      });
      host.handlers.notify({
        method: "turn/completed",
        params: { sessionId: "fresh-meta", turnId: "turn-fresh", viewCursor: "e", terminal: "completed" },
      });
      return { turnId: "turn-fresh", disposition: "started", startedNewTurn: true };
    }
  };
  const sessionLost = vi.fn(() => ({
    instruction: "FRESH_INSTRUCTION",
    textPrefix: NEW_BRIDGE,
  }));
  const { c, events } = context({
    session: { nativeId: "gone-meta" } as any,
    bridgePrefix: OLD_BRIDGE,
    text: OLD_BRIDGE + "continua pure",
    sessionLost,
  });
  await meta(c);

  expect(sessionLost).toHaveBeenCalledTimes(1);
  expect(sessionLost).toHaveBeenCalledWith({
    reason: "not_found",
    method: "session/resume",
    said: "Session not found: gone-meta",
  });
  expect(wire.hosts).toHaveLength(2);
  expect(wire.hosts[0].close).toHaveBeenCalledOnce();
  expect(wire.hosts[1].close).toHaveBeenCalledOnce();

  const startCall = wire.hosts[1].connection.command.mock.calls.find(
    ([method]: string[]) => method === "turn/start",
  )[1];
  expect(startCall.sessionId).toBe("fresh-meta");
  expect(startCall.input[0].text).toContain("FRESH_INSTRUCTION");
  expect(startCall.input[0].text).toContain(NEW_BRIDGE + "continua pure");
  expect(startCall.input[0].text).not.toContain(OLD_BRIDGE);
  expect(startCall.displayText).toBe(NEW_BRIDGE + "continua pure");

  const bound = events.filter((e) => e.type === "session");
  expect(bound).toHaveLength(1);
  expect(bound[0]).toMatchObject({ nativeId: "fresh-meta" });
});

it("does not invoke sessionLost for non-sessionNotFound errors, fresh starts, or when refused by the core", async () => {
  const { MspError } = await import("@muse-code/sdk");

  // Non-sessionNotFound MspError kinds never trigger recovery.
  for (const kind of ["sessionInUse", "internal", "notFound"] as const) {
    wire.hosts = [];
    wire.command = (_host: any, method: string) => {
      if (method === "session/resume")
        throw new MspError({ code: -32000, message: `failed: ${kind}`, data: { kind } });
    };
    const sessionLost = vi.fn(() => ({ instruction: "NEVER" }));
    const { c } = context({ session: { nativeId: "existing" } as any, sessionLost });
    await expect(meta(c)).rejects.toThrow(`failed: ${kind}`);
    expect(sessionLost).not.toHaveBeenCalled();
  }

  // Fresh start (no session to resume) never triggers sessionLost.
  wire.hosts = [];
  wire.command = (_host: any, method: string) => {
    if (method === "session/start")
      throw new MspError({ code: -32004, message: "unexpected", data: { kind: "sessionNotFound" } });
  };
  const freshLost = vi.fn(() => ({ instruction: "NEVER" }));
  await expect(meta(context({ session: null, sessionLost: freshLost }).c)).rejects.toThrow("unexpected");
  expect(freshLost).not.toHaveBeenCalled();

  // Refused by the core (`undefined`) or legacy `sessionUnreadable` only: original error stands.
  wire.hosts = [];
  wire.command = (_host: any, method: string) => {
    if (method === "session/resume")
      throw new MspError({ code: -32004, message: "gone", data: { kind: "sessionNotFound" } });
  };
  const refused = vi.fn(() => undefined);
  await expect(
    meta(context({ session: { nativeId: "gone" } as any, sessionLost: refused }).c),
  ).rejects.toThrow("gone");
  expect(refused).toHaveBeenCalledTimes(1);
  expect(wire.hosts).toHaveLength(1);

  wire.hosts = [];
  const unreadable = vi.fn(() => ({ instruction: "NEVER" }));
  await expect(
    meta(context({ session: { nativeId: "gone" } as any, sessionUnreadable: unreadable }).c),
  ).rejects.toThrow("gone");
  expect(unreadable).not.toHaveBeenCalled();

  // Recovery fails if fresh session/start also fails, asking sessionLost only once.
  wire.hosts = [];
  wire.command = (_host: any, method: string) => {
    if (method === "session/resume")
      throw new MspError({ code: -32004, message: "gone", data: { kind: "sessionNotFound" } });
    if (method === "session/start")
      throw new MspError({ code: -32000, message: "fresh failed", data: { kind: "internal" } });
  };
  const once = vi.fn(() => ({ instruction: "FRESH" }));
  await expect(
    meta(context({ session: { nativeId: "gone" } as any, sessionLost: once }).c),
  ).rejects.toThrow("fresh failed");
  expect(once).toHaveBeenCalledTimes(1);
  expect(wire.hosts).toHaveLength(2);
  expect(wire.hosts[0].close).toHaveBeenCalledOnce();
  expect(wire.hosts[1].close).toHaveBeenCalledOnce();
});
