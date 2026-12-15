/**
 * The harness of the Orchestra tests: the real engine on a throwaway database,
 * fake adapters, and a stand-in for the MCP server. Shared by every
 * `orchestra*.test.ts`, so that each area keeps its tests in a file of its own.
 */
import { afterEach } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "./engine";
import {
  parseOrchestraCall,
  type OrchestraToolName,
  type OrchestraToolRunner,
} from "./orchestra-mcp";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import {
  orchestraSettingsSchema,
  type Conversation,
  type ExecutionSummary,
  type Item,
  type OrchestraSettings,
  type Push,
} from "@cadrega/contracts";
import {
  TurnEmitter,
  type Adapter,
  type ProviderContext,
} from "../../providers/src/types";

export const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

/** A stand-in for the MCP server: the token is the conversation id, calls go straight to the engine. */
export function fakeMcp() {
  let runner: OrchestraToolRunner | undefined;
  let offer: ((owner: { conversationId: string }) => readonly string[]) | undefined;
  const issued: string[] = [],
    revoked: string[] = [];
  return {
    issued,
    revoked,
    /** The tools a chat is offered, as the MCP server asks for them. */
    offered: (conversationId: string) => offer?.({ conversationId }),
    /** A call as an agent makes it: arguments parsed with the tool's own schema. */
    call: (
      conversationId: string,
      name: OrchestraToolName,
      args: Record<string, unknown> = {},
      signal = new AbortController().signal,
    ) =>
      runner!(
        { conversationId },
        name,
        parseOrchestraCall(name, args).args as never,
        signal,
      ) as Promise<any>,
    mcp: {
      issue: (owner: { conversationId: string }) => {
        issued.push(owner.conversationId);
        return {
          access: {
            url: "http://127.0.0.1:1/mcp",
            token: owner.conversationId,
          },
          revoke: () => void revoked.push(owner.conversationId),
        };
      },
      bind: (run: OrchestraToolRunner) => void (runner = run),
      offer: (
        tools: (owner: { conversationId: string }) => readonly string[],
      ) => void (offer = tools),
    },
  };
}
export type Fake = ReturnType<typeof fakeMcp>;
export const PACE = {
  cohort: 40,
  cohortMax: 200,
  presence: 20,
  retry: 30,
  grace: 60,
};
export const STORAGE = [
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
  "executions",
  "workspaceDiff",
  "forkOperation",
  "attachedChats",
];

export async function open(
  root: string,
  adapter: (c: ProviderContext, orchestra: Fake) => Promise<void>,
  settings: OrchestraSettings,
  extra: Record<string, unknown> = {},
) {
  const db = new Database(join(root, "test.sqlite"));
  db.recover();
  const storage = Object.fromEntries(
    STORAGE.map((method) => [
      method,
      async (...args: any[]) => (db as any)[method](...args),
    ]),
  ) as AsyncPersistence;
  const orchestra = fakeMcp();
  const run: Adapter = (c) => adapter(c, orchestra);
  const engine = new Engine(
    storage,
    // The diagnostic provider too: Orchestra offers it only where it is asked for.
    { codex: run, claude: run, demo: run },
    {
      defaultCwd: root,
      orchestraMcp: orchestra.mcp,
      orchestraPace: PACE,
      orchestraSettings: {
        get: async () => settings,
        save: async (value) => void Object.assign(settings, value),
      },
      history: () => ({ instruction: "", env: {}, revoke() {} }),
      ...extra,
    },
  );
  await engine.init();
  const pushes: Push[] = [];
  engine.listeners.add((push) => void pushes.push(push));
  return { engine, db, orchestra, pushes };
}

export async function setup(
  adapter: (c: ProviderContext, orchestra: Fake) => Promise<void>,
  overrides: Partial<OrchestraSettings> = {},
  extra: Record<string, unknown> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-orchestra-"));
  const settings = orchestraSettingsSchema.parse({
    enabled: true,
    ...overrides,
  });
  const opened = await open(root, adapter, settings, extra);
  cleanup.push(async () => {
    await opened.engine.close();
    opened.db.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, settings, ...opened };
}
export const chat = (
  e: Engine,
  cwd: string,
  provider: "codex" | "claude" = "codex",
  permissions: Conversation["permissions"] = {
    codex: "fullAccess",
    claude: "fullAccess",
  },
) =>
  e.request({
    method: "conversation.create",
    title: "Direttore",
    cwd,
    provider,
    permissions,
  }) as Promise<Conversation>;
export const page = async (e: Engine, id: string) =>
  (
    (await e.request({ method: "timeline.page", conversationId: id })) as {
      items: Item[];
    }
  ).items;
export const executions = (e: Engine, id: string) =>
  e.request({ method: "executions.list", conversationId: id }) as Promise<
    ExecutionSummary[]
  >;
export const say = (c: ProviderContext, key: string, text: string) => {
  const e = new TurnEmitter(c);
  e.start(key, "assistant", "Answer", text);
  e.complete(key);
};
/** Waits for something that timers and other chats' turns bring about. */
export async function until<T>(
  read: () => T | Promise<T>,
  what = "condition",
  ms = 4000,
): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value) return value as NonNullable<T>;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}
export const idle = (e: Engine) =>
  until(async () => {
    await e.flush();
    return !e.runs.size;
  }, "every turn to end");
export const children = (e: Engine, parent: string) =>
  [...e.conversations.values()].filter((c) => c.orchestra?.parent === parent);

/** What each turn of a chat read, in order. */
export const texts = (seen: ProviderContext[], id: string) =>
  seen.filter((c) => c.conversationId === id).map((c) => c.text);

export const model = (
  provider: "codex" | "claude",
  name: string,
  account?: string,
  efforts = ["low", "high"],
  isDefault = false,
) => ({
  provider,
  ...(account ? { providerInstanceId: account } : {}),
  model: name,
  label: name,
  description: "",
  efforts,
  isDefault,
});

/** Holds a turn until the test opens its gate, or until it is stopped. */
export const held = (
  c: ProviderContext,
  gates: Map<string, () => void>,
  key: string,
) =>
  new Promise<void>((resolve, reject) => {
    gates.set(key, resolve);
    c.signal.addEventListener("abort", () => reject(new Error("stopped")));
  });

/** The task a started chat read, without the frame around it. */
export const task = (c: ProviderContext) =>
  c.text.includes("[Task from the chat") ? c.text.split("]\n").pop()! : "";

/** A Claude account as Settings › Providers lists it. */
export const account = (
  id: string,
  name: string,
  more: Record<string, unknown> = {},
) => ({
  id,
  name,
  provider: "claude" as const,
  kind: "account" as const,
  managed: id !== "claude:default",
  enabled: true,
  state: "connected" as const,
  ...more,
});
/** The person's Claude accounts, as the engine lists and leases them. */
export const accounts = (list: ReturnType<typeof account>[]) => ({
  claudeAccounts: {
    list: async () => list,
    acquire: (id: string) => ({
      launch: { instanceId: id, key: id },
      release() {},
    }),
    verifyHome: async () => {},
  },
});
export const THREE = [
  account("claude:default", "Personale", { plan: "max" }),
  account("claude:lavoro", "Lavoro"),
  account("claude:chiave", "Chiave", { kind: "apiKey" }),
  account("claude:spento", "Spento", { enabled: false }),
];
export const opusOnAll = async () => ({
  errors: {},
  models: [
    model("codex", "gpt", undefined, ["low", "high"], true),
    model("claude", "opus", undefined, ["low", "high"], true),
    model("claude", "opus", "claude:lavoro", ["low", "high"], true),
    model("claude", "solo-lavoro", "claude:lavoro"),
    model("claude", "opus", "claude:chiave", ["low", "high"], true),
    model("claude", "opus", "claude:spento", ["low", "high"], true),
  ],
});
export const fails = (call: Promise<unknown>) =>
  call.then(
    () => "started",
    (e: Error) => e.message,
  );
