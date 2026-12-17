import { codexBinary } from "../../../providers/src/provider-binary";
import { person } from "../../../shared/src/processes";
import { mkdirSync } from "node:fs";
import { access, constants, mkdir } from "node:fs/promises";
import type { AccountInfo, Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeSdk, claudeSdkAvailable, ClaudeSdkUnavailableError, type ClaudeAgentSdk } from "../../../providers/src/claude-sdk";
import { instanceId, type ModelCatalog, type ModelDescriptor, type VoiceEngineStatus } from "@cadrega/contracts";
import { codexArgs, codexEnvironment, verifyCodexIdentity, type CodexAccountRead, type CodexLaunch } from "../../../providers/src/codex-instance";
import { JsonRpcProcess, type RpcMessage } from "../../../providers/src/json-rpc";
import { metaBinary } from "../../../providers/src/meta-protocol";
import { grokDictationAuth, museAccount } from "../../../providers/src/voice-auth";
import type { Cleaner, CleanupUsage } from "./cleanup";
import { terminate } from "./meta";

/**
 * Who can clean a dictation, each through the person's own sign-in and none
 * through a chat: an HTTP call (Grok), one Agent SDK turn with no tools (Claude),
 * an ephemeral Codex thread with no tools (Codex), Muse Code's headless run
 * (Meta). Measured on 15 November 2026 with 30 s of Italian speech
 * (.test-data/dettatura/cleanup-bench, scripts/smoke-dictation-real.mjs):
 * Grok's fast model about 1 s, Claude Haiku 3–5 s, Codex's smallest model about
 * 4 s; Muse Code answered 402 on an account without a subscription.
 */
export interface CleanerDependencies {
  env: NodeJS.ProcessEnv;
  /** The catalog as last read: which Claude and Codex models each account may use. */
  catalog(): Promise<ModelCatalog>;
  /** A Claude profile's environment (CLAUDE_CONFIG_DIR and the rest), as the adapter builds it. */
  claudeEnv(id: string): NodeJS.ProcessEnv;
  /** A Codex account's launch, as the adapter builds it. */
  codexLaunch(id: string): CodexLaunch;
  /** A scratch folder of Cadrega's own, where the cleaners' processes start (never a provider's home). */
  root: string;
  /**
   * Titles only (titles.ts `titleCleaners`): an account the person chose explicitly may be an API
   * key one. A dictation's cleanup, and a title's «Automatico», never use one.
   */
  allowApiKeys?: boolean;
  /**
   * Titles only: each call starts its own Codex app-server and ends it, so a call never shares a
   * process with another call (nor kills one when it times out, or when it runs on another account).
   */
  ownProcess?: boolean;
  /**
   * Titles only: before any text is sent, the launched process says who it is (Claude's own
   * `accountInfo()`, the Codex app-server's own `account/read`) and this decides; a throw refuses
   * the call, and nothing is sent.
   */
  identity?: {
    claude?(account: string, info: AccountInfo): void | Promise<void>;
    codex?(account: string, read: CodexAccountRead): void | Promise<void>;
  };
  /** Titles only: `-c` overrides for a Codex app-server, after the account's own (they win). */
  codexOverrides?: string[];
}

/** Rejects when `signal` aborts: a wait for a process's answer never outlives a cancel. */
function untilAborted(signal: AbortSignal) {
  return new Promise<never>((_, reject) => {
    if (signal.aborted) reject(new Error("Annullata."));
    else signal.addEventListener("abort", () => reject(new Error("Annullata.")), { once: true });
  });
}

/** A session readied while the person speaks is let go if no dictation comes. */
const WARM_MS = 120_000;

/* ------------------------------------------------------------------- Grok */

const XAI = "https://api.x.ai/v1";
/**
 * xAI's fast model without reasoning, the only one under the 1.5 s target
 * (0.8–1.1 s for 30 s of speech). Its price, as /v1/models lists it: $1.25 per
 * million tokens in, $0.20 cached, $2.50 out; about $0.0004–0.0012 a dictation.
 */
export const GROK_CLEANUP_MODELS = [{ id: "grok-4.20-0309-non-reasoning", label: "Grok 4.20 (veloce)" }];

export function grokCleaner(deps: Pick<CleanerDependencies, "env">): Cleaner {
  return {
    provider: "grok",
    async status(): Promise<VoiceEngineStatus> {
      const auth = await grokDictationAuth(deps.env);
      return {
        engine: "grok",
        available: !!auth,
        ...(auth ? {} : { reason: "Grok is not signed in: run «grok login»." }),
        models: GROK_CLEANUP_MODELS,
        note: "One call to xAI's API with your Grok sign-in, about a tenth of a cent per dictation: xAI counts it to your account, and it is not documented whether that is part of the subscription.",
      };
    },
    async clean({ system, input, model, maxTokens, signal }) {
      const auth = await grokDictationAuth(deps.env);
      if (!auth) throw new Error("Grok non ha un accesso.");
      const chosen = model ?? GROK_CLEANUP_MODELS[0]!.id;
      const response = await fetch(`${XAI}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${auth.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: chosen,
          messages: [
            { role: "system", content: system },
            { role: "user", content: input },
          ],
          max_tokens: maxTokens,
          temperature: 0,
          stream: false,
        }),
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(response.status === 401 || response.status === 403 ? "xAI ha rifiutato l'accesso di Grok." : `xAI ha risposto ${response.status}.`);
      }
      // An answer that is not JSON is said as such: the parse error would carry its text.
      const data = (await response.json().catch(() => {
        throw new Error("Risposta non leggibile da Grok.");
      })) as {
        model?: string;
        choices?: Array<{ message?: { content?: string } }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; cost_in_usd_ticks?: number };
      };
      return {
        output: data.choices?.[0]?.message?.content ?? "",
        model: data.model ?? chosen,
        usage: {
          inputTokens: data.usage?.prompt_tokens,
          outputTokens: data.usage?.completion_tokens,
          // 1e10 ticks to the dollar, as Imagine reads them.
          ...(typeof data.usage?.cost_in_usd_ticks === "number" ? { costUsd: data.usage.cost_in_usd_ticks / 1e10 } : {}),
        },
      };
    },
  };
}

/* ----------------------------------------------------------------- Claude */

/**
 * The Claude account and Haiku model to clean with: a Claude.ai sign-in, never an API key profile.
 * `account`: only that account's (a chat's title is written on the chat's own account, titles.ts).
 */
export function claudeChoice(catalog: ModelCatalog, wanted?: string, account?: string, allowApiKeys = false) {
  // An API key profile, or a sign-in the CLI itself reports as an API key («authType»), bills per token.
  const subscription = (m: ModelDescriptor) => {
    const entry = catalog.accounts?.find((a) => a.id === instanceId(m));
    return entry?.kind !== "apiKey" && entry?.authType !== "api_key";
  };
  const models = catalog.models.filter(
    (m) => m.provider === "claude" && (allowApiKeys || subscription(m)) && /haiku/i.test(`${m.model} ${m.label}`) && (account === undefined || instanceId(m) === account),
  );
  const chosen = (wanted && models.find((m) => m.model === wanted || m.aliases?.includes(wanted))) ?? models[0];
  return { chosen, models };
}

interface WarmQuery {
  key: string;
  release: (message: SDKUserMessage) => void;
  q: Query;
  controller: AbortController;
  timer: NodeJS.Timeout;
}

export function claudeCleaner(deps: CleanerDependencies): Cleaner {
  let warm: WarmQuery | undefined;
  const drop = () => {
    if (!warm) return;
    clearTimeout(warm.timer);
    warm.controller.abort();
    void warm.q.return?.(undefined).catch(() => {});
    warm = undefined;
  };
  /** One SDK session that waits for its single message: no tools, no settings, nothing saved. */
  const open = (sdk: ClaudeAgentSdk, account: string, model: string, system: string) => {
    const controller = new AbortController();
    let release!: (message: SDKUserMessage) => void;
    const message = new Promise<SDKUserMessage>((resolve) => (release = resolve));
    const prompt = (async function* () {
      yield await message;
    })();
    const q = sdk.query({
      prompt,
      options: {
        cwd: deps.root,
        env: deps.claudeEnv(account) as Record<string, string>,
        model,
        systemPrompt: system,
        tools: [],
        allowedTools: [],
        settingSources: [],
        strictMcpConfig: true,
        mcpServers: {},
        persistSession: false,
        maxTurns: 1,
        thinking: { type: "disabled" },
        effort: "low",
        abortController: controller,
      },
    });
    return { key: `${account}\n${model}\n${system}`, q, release, controller };
  };
  return {
    provider: "claude",
    async status(): Promise<VoiceEngineStatus> {
      // Claude's SDK is optional: without it this engine is unavailable, the others are not touched.
      if (!(await claudeSdkAvailable()))
        return { engine: "claude", available: false, reason: new ClaudeSdkUnavailableError().message, models: [] };
      const { chosen, models } = claudeChoice(await deps.catalog());
      return {
        engine: "claude",
        available: !!chosen,
        ...(chosen ? {} : { reason: "No Claude account signed in with Claude.ai offers Haiku: sign in under Settings › Providers." }),
        models: models.map((m) => ({ id: m.model, label: m.accountName ? `${m.label} · ${m.accountName}` : m.label })),
        note: "One Claude Haiku turn with no tools, on your Claude subscription: within your plan's limits. About 3–5 seconds.",
      };
    },
    async prepare({ system, model }) {
      const { chosen } = claudeChoice(await deps.catalog(), model);
      if (!chosen) return;
      // Loaded at its first use, never at the Core's boot.
      const sdk = await claudeSdk();
      const key = `${instanceId(chosen)}\n${chosen.model}\n${system}`;
      if (warm?.key === key) {
        warm.timer.refresh();
        return;
      }
      drop();
      const session = open(sdk, instanceId(chosen), chosen.model, system);
      warm = { ...session, timer: setTimeout(drop, WARM_MS) };
      void session.q.initializationResult().catch(() => warm?.q === session.q && drop());
    },
    async clean({ system, input, model, account, signal }) {
      const { chosen } = claudeChoice(await deps.catalog(), model, account, deps.allowApiKeys);
      // Loaded at its first use, never at the Core's boot.
      const sdk = chosen && (await claudeSdk());
      // After every await: a cancel means start nothing and send nothing.
      if (signal.aborted) throw new Error("Annullata.");
      if (!chosen || !sdk) throw new Error("Nessun account Claude offre Haiku.");
      const key = `${instanceId(chosen)}\n${chosen.model}\n${system}`;
      let session: Omit<WarmQuery, "timer">;
      if (warm?.key === key) {
        clearTimeout(warm.timer);
        session = warm;
        warm = undefined;
      } else session = open(sdk, instanceId(chosen), chosen.model, system);
      const abort = () => session.controller.abort();
      signal.addEventListener("abort", abort, { once: true });
      try {
        // Who the session is, from the session itself, before the text is yielded to it.
        if (deps.identity?.claude) {
          const info = await Promise.race([session.q.accountInfo(), untilAborted(signal)]);
          await deps.identity.claude(instanceId(chosen), info);
          if (signal.aborted) throw new Error("Annullata.");
        }
        session.release({ type: "user", message: { role: "user", content: input }, parent_tool_use_id: null } as SDKUserMessage);
        for await (const message of session.q) {
          if (message.type !== "result") continue;
          if (message.subtype !== "success") throw new Error(message.subtype === "error_max_turns" ? "Claude non ha finito in un turno." : "Claude non ha risposto.");
          const usage: CleanupUsage = {
            inputTokens: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
            outputTokens: message.usage.output_tokens,
          };
          return { output: message.result, model: Object.keys(message.modelUsage ?? {})[0] ?? chosen.model, usage };
        }
        throw new Error("Claude ha chiuso senza risposta.");
      } finally {
        signal.removeEventListener("abort", abort);
        session.controller.abort();
        void session.q.return?.(undefined).catch(() => {});
      }
    },
    close: drop,
  };
}

/* ------------------------------------------------------------------ Codex */

/** Codex's smallest models first: a rewrite needs no more. */
const CODEX_SMALL = [/luna/i, /mini/i, /spark/i, /nano/i];
/** `account`: only that account's models (titles.ts: a chat's title on the chat's own account). */
export function codexChoice(catalog: ModelCatalog, wanted?: string, account?: string, allowApiKeys = false) {
  const models = catalog.models
    .filter((m) => m.provider === "codex" && (allowApiKeys || catalog.voiceAccounts?.[instanceId(m)] !== false) && (account === undefined || instanceId(m) === account))
    .sort((a, b) => rank(a) - rank(b));
  function rank(m: ModelDescriptor) {
    const at = CODEX_SMALL.findIndex((r) => r.test(m.model));
    return at < 0 ? CODEX_SMALL.length : at;
  }
  const chosen = (wanted && models.find((m) => m.model === wanted)) ?? models[0];
  return { chosen, models: models.filter((m) => instanceId(m) === (chosen ? instanceId(chosen) : "")) };
}

interface CodexServer {
  account: string;
  rpc: JsonRpcProcess;
  ready: Promise<void>;
  listeners: Set<(message: RpcMessage) => void>;
  /** The warm one's: it is let go when no dictation comes. A call's own process has none. */
  timer?: NodeJS.Timeout;
}

export function codexCleaner(deps: CleanerDependencies): Cleaner {
  let server: CodexServer | undefined;
  /**
   * Every process this cleaner started that has not really exited: what `drain` waits for. One
   * leaves only once its end has been seen through (`retire`): a channel's error (a broken pipe)
   * reports `onExit` while the child may still be alive.
   */
  const living = new Set<JsonRpcProcess>();
  const retire = (rpc: JsonRpcProcess) =>
    rpc
      .dispose()
      .catch(() => {})
      .finally(() => living.delete(rpc));
  const drop = () => {
    if (!server) return;
    clearTimeout(server.timer);
    void server.rpc.dispose();
    server = undefined;
  };
  /** An app-server of its own: the person's MCP servers and turn notifier off for this process. */
  const start = (account: string) => {
    if (server?.account === account) {
      server.timer?.refresh();
      return server;
    }
    drop();
    server = spawn(account, true);
    return server;
  };
  /** One app-server; `kept`, the warm one (`server`) a later call may reuse. */
  const spawn = (account: string, kept = false): CodexServer => {
    const launch = deps.codexLaunch(account);
    const rpc = new JsonRpcProcess(
      codexBinary(deps.env),
      ["app-server", "-c", "mcp_servers={}", "-c", "notify=[]", ...codexArgs(launch), ...(deps.codexOverrides ?? [])],
      deps.root,
      codexEnvironment(launch, deps.env),
    );
    const listeners = new Set<(message: RpcMessage) => void>();
    rpc.onMessage = (message) => {
      // Nothing may be approved for a rewrite: every request of the server is declined.
      if (message.id !== undefined && message.method) rpc.send({ id: message.id, result: { decision: "decline" } });
      for (const listener of listeners) listener(message);
    };
    living.add(rpc);
    rpc.onExit = () => {
      void retire(rpc);
      if (kept && server?.rpc === rpc) server = undefined;
    };
    const ready = (async () => {
      await rpc.request("initialize", { clientInfo: { name: "cadrega_3_dictation", version: "0.1.0" }, capabilities: { experimentalApi: true } });
      rpc.send({ method: "initialized" });
      // With a decider of its own (titles), the account is read below, for every account.
      if (!deps.identity?.codex) await verifyCodexIdentity(rpc, launch);
    })();
    ready.catch(() => (kept && server?.rpc === rpc ? drop() : void rpc.dispose()));
    return { account, rpc, ready, listeners, ...(kept ? { timer: setTimeout(drop, WARM_MS) } : {}) };
  };
  return {
    provider: "codex",
    async status(): Promise<VoiceEngineStatus> {
      const { chosen, models } = codexChoice(await deps.catalog());
      return {
        engine: "codex",
        available: !!chosen,
        ...(chosen ? {} : { reason: "Needs a Codex account signed in with ChatGPT: sign in under Settings › Providers." }),
        models: models.map((m) => ({ id: m.model, label: m.label })),
        note: "An ephemeral Codex thread, with no tools and no saved session, on your ChatGPT account: within your plan's limits (about 13 thousand tokens per dictation). About 4 seconds.",
      };
    },
    async prepare() {
      if (deps.ownProcess) return;
      const { chosen } = codexChoice(await deps.catalog());
      if (chosen) start(instanceId(chosen));
    },
    async clean({ system, input, model, account, signal }) {
      const { chosen } = codexChoice(await deps.catalog(), model, account, deps.allowApiKeys);
      // After every await: a cancel means end what exists, start nothing, send nothing.
      if (signal.aborted) throw new Error("Annullata.");
      if (!chosen) throw new Error("Nessun account Codex con l'accesso ChatGPT.");
      const own = deps.ownProcess ? spawn(instanceId(chosen)) : start(instanceId(chosen));
      let threadId: string | undefined,
        turnId: string | undefined,
        text = "",
        usage: CleanupUsage | undefined,
        over = false,
        settle!: (error?: Error) => void;
      const done = new Promise<void>((resolve, reject) => (settle = (error) => (error ? reject(error) : resolve())));
      // Awaited only once the turn has started; a turn that never starts must
      // not leave it rejecting with nobody to hear it (that ended the core).
      done.catch(() => {});
      // From the moment the process exists a cancel ends it, at whatever step
      // it is; a turn already started is interrupted by its id first.
      const stop = () => {
        if (threadId && turnId && !over) void own.rpc.request("turn/interrupt", { threadId, turnId }).catch(() => {});
        over = true;
        if (server === own) drop();
        else void own.rpc.dispose();
        settle(new Error("Annullata."));
      };
      const listener = (message: RpcMessage) => {
        const params = (message.params ?? {}) as {
          threadId?: string;
          item?: { type?: string; text?: string };
          tokenUsage?: { last?: { inputTokens?: number; outputTokens?: number } };
          turn?: { status?: string };
        };
        if (params.threadId && params.threadId !== threadId) return;
        if (message.method === "item/completed" && params.item?.type === "agentMessage") text = params.item.text ?? text;
        else if (message.method === "thread/tokenUsage/updated" && params.tokenUsage?.last)
          usage = { inputTokens: params.tokenUsage.last.inputTokens, outputTokens: params.tokenUsage.last.outputTokens };
        else if (message.method === "turn/completed" && !over) {
          over = true;
          settle(params.turn?.status && params.turn.status !== "completed" ? new Error("Codex non ha finito il turno.") : undefined);
        }
      };
      signal.addEventListener("abort", stop, { once: true });
      try {
        await own.ready;
        if (signal.aborted) throw new Error("Annullata.");
        // Who the process is, from the process itself, before a thread gets the text: the default account too.
        if (deps.identity?.codex) {
          const read = await own.rpc.request<CodexAccountRead>("account/read", { refreshToken: false });
          await deps.identity.codex(instanceId(chosen), read);
          if (signal.aborted) throw new Error("Annullata.");
        }
        const started = await own.rpc.request<{ thread: { id: string }; model?: string }>("thread/start", {
          model: chosen.model,
          cwd: deps.root,
          approvalPolicy: "never",
          sandbox: "read-only",
          ephemeral: true,
          baseInstructions: system,
        });
        if (signal.aborted) throw new Error("Annullata.");
        threadId = started.thread.id;
        own.listeners.add(listener);
        const turn = await own.rpc.request<{ turn?: { id?: string } }>("turn/start", {
          threadId,
          input: [{ type: "text", text: input, text_elements: [] }],
          effort: "low",
          summary: "none",
        });
        turnId = turn?.turn?.id;
        await done;
        own.timer?.refresh();
        return { output: text, model: started.model ?? chosen.model, ...(usage ? { usage } : {}) };
      } finally {
        signal.removeEventListener("abort", stop);
        own.listeners.delete(listener);
        // A process of this call alone ends with it, whatever happened.
        if (deps.ownProcess) void retire(own.rpc);
      }
    },
    close: drop,
    /** Ends every process it started and waits until each has exited (the core's bounded close). */
    async drain() {
      drop();
      await Promise.all([...living].map(retire));
    },
  };
}

/* ------------------------------------------------------------------- Meta */

const META_CLEANUP_MODELS = [{ id: "muse-spark-1.3", label: "Muse Spark 1.3" }];

export function metaCleaner(deps: CleanerDependencies): Cleaner {
  return {
    provider: "meta",
    async status(): Promise<VoiceEngineStatus> {
      const binary = await metaBinary(deps.env)
        .then((path) => access(path, constants.X_OK).then(() => path))
        .catch(() => null);
      if (!binary) return { engine: "meta", available: false, reason: "Muse Code is not installed (no «muse» command)." };
      const account = await museAccount(deps.env);
      if (!account.signedIn) return { engine: "meta", available: false, reason: "Muse Code is not signed in to Meta: run «muse login»." };
      // Muse Code answers 402 to a run without a subscription (measured 15 November 2026).
      if (account.subscription === false)
        return { engine: "meta", available: false, reason: "Your Meta account has no active Muse Code subscription: requests are refused (402)." };
      return { engine: "meta", available: true, models: META_CLEANUP_MODELS, note: "One Muse Code run with no tools, on your Meta subscription. Slow to start: more than 2 seconds." };
    },
    async clean({ system, input, model, signal }) {
      const binary = await metaBinary(deps.env);
      const chosen = model ?? META_CLEANUP_MODELS[0]!.id;
      await mkdir(deps.root, { recursive: true });
      // No system prompt option: the instructions go before the dictation, as the Meta adapter does.
      const prompt = `[Instructions]\n${system}\n[End instructions]\n\n${input}`;
      const args = ["exec", "--json", "--model", chosen, "--reasoning-effort", "minimal", "--preset", "empty", "--no-session-log",
        "--disable-web-tools", "--disable-reminders", "--disable-request-user-input", "--no-foreign-personal-context",
        "--max-model-steps", "1", "--approval-judge", "off", "--disable-shell", "--disable-write", prompt];
      if (signal.aborted) throw new Error("Annullata.");
      return new Promise((resolve, reject) => {
        const child = person.spawn(binary, args, { cwd: deps.root, env: { ...deps.env, MUSE_NO_AUTO_UPDATE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
        let buffer = "",
          text = "",
          final: string | undefined,
          terminal: string | undefined,
          usage: CleanupUsage | undefined;
        const abort = () => terminate(child);
        signal.addEventListener("abort", abort, { once: true });
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
          buffer += chunk;
          for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
            const line = buffer.slice(0, at);
            buffer = buffer.slice(at + 1);
            try {
              const event = JSON.parse(line) as { payload_type?: string; payload?: { text?: string; terminal?: string; input_tokens?: number; output_tokens?: number } };
              if (event.payload_type === "run.output.delta") text += event.payload?.text ?? "";
              else if (event.payload_type === "run.usage") usage = { inputTokens: event.payload?.input_tokens, outputTokens: event.payload?.output_tokens };
              else if (event.payload_type?.startsWith("run.terminal")) {
                terminal = event.payload?.terminal;
                final = event.payload?.text;
              }
            } catch {}
          }
        });
        child.on("error", (error) => reject(error));
        child.on("close", (code) => {
          signal.removeEventListener("abort", abort);
          if (code === 0 && terminal === "completed") resolve({ output: (final ?? text).trim(), model: chosen, ...(usage ? { usage } : {}) });
          else reject(new Error(signal.aborted ? "Annullata." : `Muse Code non ha risposto (uscita ${code}).`));
        });
      });
    },
  };
}

/** The cleaners, fastest first: the order the default follows (measured, docs/voice.md). */
export function dictationCleaners(deps: CleanerDependencies): Cleaner[] {
  mkdirSync(deps.root, { recursive: true, mode: 0o700 });
  return [grokCleaner(deps), claudeCleaner(deps), codexCleaner(deps), metaCleaner(deps)];
}
