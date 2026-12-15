import { afterEach, expect, it } from "vitest";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import {
  TurnEmitter,
  type Adapter,
  type ProviderContext,
} from "../../providers/src/types";
import type { AsyncPersistence } from "../../persistence/src/client";
import {
  ONCE_OPTIONS,
  type Conversation,
  type Provider,
} from "@cadrega/contracts";
import {
  codexPermissionOptions,
  codexPermissionResult,
} from "../../providers/src/permissions";
import { approvalSubject } from "@cadrega/contracts";

/** Wire 4: what a page names with a Stop or an answer, from the chat and the requests as this core holds them. */
const openSubject = (e: { approvals: Map<string, { data: { id: string; conversationId: string; runId: string } }> }, id: string) => approvalSubject([...e.approvals.values()].map((p) => p.data), id);
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});
function gate() {
  let open!: () => void;
  const promise = new Promise<void>((r) => {
    open = r;
  });
  return { promise, open };
}
async function setup(adapters: Partial<Record<Provider, Adapter>>) {
  const db = new Database(":memory:");
  const storage = Object.fromEntries(
    [
      "append",
      "list",
      "inventoryPage",
      "conversation",
      "page",
      "session",
      "history",
      "turns",
      "questions",
      "outbox",
    ].map((method) => [
      method,
      async (...args: any[]) => (db as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  const options = {
    defaultCwd: "/tmp",
    maxRuns: 6,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  };
  const engine = new Engine(storage, adapters, options);
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
  });
  const c = (await engine.request({
    method: "conversation.create",
    cwd: "/tmp",
    provider: "codex",
  })) as Conversation;
  return { engine, c, db, storage, options };
}
it("persists independent provider modes across restart without inheriting active full access", async () => {
  const { engine, c, storage, options } = await setup({});
  await engine.request({
    method: "permissions.configure",
    conversationId: c.id,
    provider: "codex",
    mode: "fullAccess",
  });
  await engine.request({
    method: "permissions.configure",
    conversationId: c.id,
    provider: "claude",
    mode: "auto",
  });
  const restored = new Engine(storage, {}, options);
  await restored.init();
  expect(restored.conversations.get(c.id)?.permissions).toEqual({
    codex: "fullAccess",
    claude: "auto",
  });
  expect(
    restored.conversations.get(c.id)?.runningPermissionMode,
  ).toBeUndefined();
  await expect(
    restored.request({
      method: "permissions.configure",
      conversationId: c.id,
      provider: "codex",
      mode: "acceptEdits",
    }),
  ).rejects.toThrow("Unsupported");
  await restored.close();
});
it("keeps Codex's active policy and pending prompt unchanged when selecting the next turn", async () => {
  const ready = gate();
  let context!: ProviderContext;
  let answer: any;
  const { engine, c, db } = await setup({
    codex: async (ctx) => {
      context = ctx;
      ctx.permissionsReady?.(ctx.permissionMode!);
      const pending = ctx.approve({
        title: "Read",
        detail: "/etc/hosts",
        options: [...ONCE_OPTIONS],
      });
      ready.open();
      answer = await pending;
    },
  });
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "go",
  });
  const done = engine.runs.get(c.id)!.done;
  await ready.promise;
  const id = [...engine.approvals.keys()][0]!;
  expect(
    await engine.request({
      method: "permissions.configure",
      conversationId: c.id,
      provider: "codex",
      mode: "fullAccess",
    }),
  ).toEqual({ applied: "next_turn" });
  expect(engine.conversations.get(c.id)?.runningPermissionMode).toBe("ask");
  expect(context.permissionMode).toBe("ask");
  expect(engine.approvals.has(id)).toBe(true);
  await expect(
    engine.request({
      method: "approval.resolve",
      ...openSubject(engine, id),
      id,
      allow: true,
      optionId: "remember",
    }),
  ).rejects.toThrow("not offered");
  await engine.request({
    method: "approval.resolve",
    ...openSubject(engine, id),
    id,
    allow: false,
    optionId: "deny",
  });
  await done;
  expect(answer.allow).toBe(false);
  expect(db.turns(c.id).at(-1)?.permissionMode).toBe("ask");
  expect(engine.conversations.get(c.id)?.permissions?.codex).toBe("fullAccess");
});
it("publishes live changes only after acknowledgement and rejects concurrent changes", async () => {
  const ready = gate(),
    acknowledged = gate(),
    finish = gate();
  const { engine, c } = await setup({
    claude: async (ctx) => {
      ctx.permissionsReady?.("ask");
      const unregister = ctx.registerPermissionControl?.(async () => {
        await acknowledged.promise;
        return true;
      });
      ready.open();
      await finish.promise;
      unregister?.();
    },
  });
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "go",
    selection: { provider: "claude" },
  });
  const done = engine.runs.get(c.id)!.done;
  await ready.promise;
  const changing = engine.request({
    method: "permissions.configure",
    conversationId: c.id,
    provider: "claude",
    mode: "auto",
  });
  expect(engine.conversations.get(c.id)?.runningPermissionMode).toBe("ask");
  await expect(
    engine.request({
      method: "permissions.configure",
      conversationId: c.id,
      provider: "claude",
      mode: "fullAccess",
    }),
  ).rejects.toThrow("in progress");
  acknowledged.open();
  expect(await changing).toEqual({ applied: "live" });
  expect(engine.conversations.get(c.id)?.runningPermissionMode).toBe("auto");
  finish.open();
  await done;
  expect(engine.conversations.get(c.id)?.runningPermissionMode).toBeUndefined();
});
it("expires native requests without stopping unrelated parallel approvals", async () => {
  const ready = gate(),
    cancel = new AbortController();
  let expired: any;
  const { engine, c } = await setup({
    codex: async (ctx) => {
      const first = ctx.approve(
        { title: "First", detail: "one" },
        cancel.signal,
      );
      const second = ctx.approve({ title: "Second", detail: "two" });
      ready.open();
      expired = await first;
      await second;
    },
  });
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "go",
  });
  const done = engine.runs.get(c.id)!.done;
  await ready.promise;
  const [first, second] = [...engine.approvals.keys()];
  cancel.abort();
  expect(engine.approvals.has(first!)).toBe(false);
  expect(engine.approvals.has(second!)).toBe(true);
  await expect(
    engine.request({ method: "approval.resolve", ...openSubject(engine, first!), id: first!, allow: true }),
  ).rejects.toThrow("expired");
  await engine.request({
    method: "approval.resolve",
    ...openSubject(engine, second!),
    id: second!,
    allow: false,
  });
  await done;
  expect(expired).toMatchObject({ allow: false, interrupted: true });
});
it("records a remembered decision durably before resuming its native callback", async () => {
  const ready = gate();
  let answer: any;
  const { engine, c, db } = await setup({
    codex: async (ctx) => {
      const pending = ctx.approve({
        title: "Fetch",
        detail: "git fetch",
        options: [
          ...ONCE_OPTIONS,
          {
            id: "remember",
            label: "Consenti sempre",
            allow: true,
            scope: "persistent",
            description: "git fetch only",
          },
        ],
      });
      ready.open();
      answer = await pending;
      expect(
        db
          .page(c.id)
          .items.some(
            (i) =>
              i.kind === "notice" && i.text.includes('"scope":"persistent"'),
          ),
      ).toBe(true);
    },
  });
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "go",
  });
  const done = engine.runs.get(c.id)!.done;
  await ready.promise;
  const id = [...engine.approvals.keys()][0]!;
  await engine.request({
    method: "approval.resolve",
    ...openSubject(engine, id),
    id,
    allow: true,
    optionId: "remember",
  });
  await done;
  expect(engine.conversations.get(c.id)?.state).toBe("completed");
  expect(answer).toMatchObject({ allow: true, optionId: "remember" });
  await expect(
    engine.request({
      method: "approval.resolve",
      ...openSubject(engine, id),
      id,
      allow: true,
      optionId: "remember",
    }),
  ).rejects.toThrow("expired");
});
it("does not bypass questionnaires even when the requested mode is full access", async () => {
  const ready = gate();
  let answer: any;
  const { engine, c } = await setup({
    claude: async (ctx) => {
      new TurnEmitter(ctx).session("native");
      const pending = ctx.approve({
        title: "Question",
        detail: "Choose",
        questions: [{ id: "q", question: "Color?", options: ["Blue", "Red"] }],
      });
      ready.open();
      answer = await pending;
    },
  });
  await engine.request({
    method: "permissions.configure",
    conversationId: c.id,
    provider: "claude",
    mode: "fullAccess",
  });
  await engine.request({
    method: "run.start",
    conversationId: c.id,
    text: "go",
    selection: { provider: "claude" },
  });
  const done = engine.runs.get(c.id)!.done;
  await ready.promise;
  const id = [...engine.approvals.keys()][0]!;
  await expect(
    engine.request({
      method: "approval.resolve",
      ...openSubject(engine, id),
      id,
      allow: true,
      optionId: "remember",
    }),
  ).rejects.toThrow("questionnaire");
  await engine.request({
    method: "approval.resolve",
    ...openSubject(engine, id),
    id,
    allow: true,
    answers: { q: "Blue" },
  });
  await done;
  expect(engine.conversations.get(c.id)?.state).toBe("completed");
  expect(answer.answers.q).toEqual(["Blue"]);
});
it.each(["turn", "session"])(
  "records the exact %s lifetime before granting a native permission profile",
  async (scope) => {
    const ready = gate();
    const method = "item/permissions/requestApproval";
    const params = {
      permissions: { network: { enabled: true }, fileSystem: null },
    };
    let result: unknown;
    const { engine, c, db } = await setup({
      codex: async (ctx) => {
        const pending = ctx.approve({
          title: "Network",
          detail: "Network access",
          options: codexPermissionOptions(method, params),
        });
        ready.open();
        const answer = await pending;
        const receipt = db
          .page(c.id)
          .items.find(
            (i) => i.kind === "notice" && i.text.includes('"requestId"'),
          );
        expect(JSON.parse(receipt!.text)).toMatchObject({
          optionId: scope,
          scope,
        });
        result = codexPermissionResult(method, params, answer);
      },
    });
    await engine.request({
      method: "run.start",
      conversationId: c.id,
      text: "go",
    });
    const done = engine.runs.get(c.id)!.done;
    await ready.promise;
    const id = [...engine.approvals.keys()][0]!;
    await expect(
      engine.request({ method: "approval.resolve", ...openSubject(engine, id), id, allow: true }),
    ).rejects.toThrow("not offered");
    await expect(
      engine.request({
        method: "approval.resolve",
        ...openSubject(engine, id),
        id,
        allow: true,
        optionId: "once",
      }),
    ).rejects.toThrow("not offered");
    expect(engine.approvals.has(id)).toBe(true);
    await engine.request({
      method: "approval.resolve",
      ...openSubject(engine, id),
      id,
      allow: true,
      optionId: scope,
    });
    await done;
    expect(engine.conversations.get(c.id)?.state).toBe("completed");
    expect(result).toEqual({ permissions: params.permissions, scope });
  },
);
