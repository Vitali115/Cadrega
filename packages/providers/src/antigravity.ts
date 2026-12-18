import {
  TurnEmitter,
  ProviderInterrupted,
  SteerUnavailable,
  sessionLostAsker,
  sessionLostContext,
  type Adapter,
  type SessionLostDetail,
  type SessionLostRecovery,
  type SteerInput,
  type SteerResult,
} from "./types";
import { accountNeed, ProviderFailure } from "./failure";
import { AntigravitySession } from "./antigravity-session";
import { AntigravityNormalizer } from "./antigravity-normalizer";
import type { RpcMessage } from "./json-rpc";
import {
  initializeAntigravity,
  authenticateAntigravity,
  antigravityRecord,
  antigravityConfig,
  antigravityModelOption,
  antigravityEffortOption,
  antigravityOptions,
  antigravityModels,
  antigravityNativeModes,
  antigravityMode,
  antigravityMcp,
  antigravityPrompt,
  antigravityQuestion,
  antigravityAnswer,
  antigravityApprovalOptions,
  antigravityHttpMcp,
  antigravityIsCli,
  antigravitySteers,
} from "./antigravity-protocol";
import { antigravityGateCall } from "./antigravity-mcp-gate";
import type { PermissionMode, TurnFailure } from "@cadrega/contracts";
import { MAX_FAILURE_MESSAGE } from "@cadrega/contracts";

/** Only native error evidence is classified. A 429 alone is transient throttling. */
export function antigravityFailure(
  error: unknown,
  transport = false,
): TurnFailure {
  const e = antigravityRecord(error),
    data = antigravityRecord(e.data);
  const message = (
    typeof e.message === "string" ? e.message : "Antigravity turn failed"
  ).slice(0, MAX_FAILURE_MESSAGE);
  const code =
    typeof e.code === "number" || typeof e.code === "string"
      ? String(e.code)
      : undefined;
  const native =
    typeof data.code === "string"
      ? data.code
      : typeof data.error === "string"
        ? data.error
        : undefined;
  const status = data.status ?? data.httpStatus ?? data.http_status;
  const base = {
    message,
    ...(native || code ? { code: native ?? code } : {}),
    evidence: "structured" as const,
  };
  if (transport) return { ...base, class: "transport", retryable: true };
  // What the account needs, by the one rule (failure.ts `accountNeed`): Antigravity signs in with Google.
  // Its status and codes only, never its words.
  const need = accountNeed({ code: native ?? code, status: typeof status === "number" ? status : undefined, credential: "login" });
  if (code === "-32000" || status === 401 || native === "UNAUTHENTICATED")
    return { ...base, class: "auth", retryable: false, ...(need ? { need } : {}) };
  if (
    native === "SUBSCRIPTION_REQUIRED" ||
    native === "PERMISSION_DENIED" ||
    status === 402 ||
    status === 403
  )
    return { ...base, class: "auth", retryable: false, ...(need ? { need } : {}) };
  if (native === "QUOTA_EXCEEDED" || native === "USAGE_LIMIT_EXCEEDED")
    return { ...base, class: "usage_limit", retryable: false };
  if (
    native === "CONTEXT_LENGTH_EXCEEDED" ||
    native === "CONTEXT_WINDOW_EXCEEDED"
  )
    return { ...base, class: "context_limit", retryable: false };
  if (status === 429 || native === "RESOURCE_EXHAUSTED")
    return { ...base, class: "rate_limit", retryable: true };
  return {
    ...base,
    class: "provider",
    retryable: status === 503 || status === 529,
  };
}

/**
 * agy's answer to a `session/resume` it cannot read (1.5.x, tried on 13 Dec 2026 with an id it never
 * had: `{"code":-32603,"message":"Failed to read session <id>; retry, or load it with session/load"}`).
 * Not a verdict by itself («retry»): `session/load` gives it.
 */
const ANTIGRAVITY_RESUME_UNREAD = /\bfailed to read session\b[\s\S]*\bsession\/load\b/i;
/**
 * A session agy no longer has, as its `session/load` says it (`{"code":-32002,"message":"Session not
 * found: <id>"}`, the same day), or in the other words ACP agents use for it.
 */
const ANTIGRAVITY_NOT_FOUND = /\bsession not found\b|\bunknown session\b|\bno such session\b|\bsession [\w.:-]+ (?:was )?not found\b/i;
/**
 * A resume or load of a session agy no longer has (types.ts `SessionLostDetail`). Undefined for
 * anything else (auth, quota, network, a read it may retry): the turn fails as it always has.
 */
export function antigravitySessionLost(error: unknown, method: string): SessionLostDetail | undefined {
  if (method !== "session/resume" && method !== "session/load") return undefined;
  const message = antigravityRecord(error).message;
  if (typeof message !== "string" || !ANTIGRAVITY_NOT_FOUND.test(message)) return undefined;
  return { reason: "not_found", method, said: message };
}

/** One `session/prompt`. Its settlement never rejects: a refused steer cannot fail the turn by itself. */
interface Prompt {
  settled: Promise<{ result: any } | { error: unknown }>;
  /** It holds the native turn: the first prompt, or one the earlier prompt gave the turn up to. */
  holds: boolean;
}

export const antigravity: Adapter = async (c) => {
  c.signal.throwIfAborted();
  if (c.voice)
    throw new Error("Antigravity does not support realtime voice sessions");
  if (c.continuation && !(c.runtime instanceof AntigravitySession))
    throw new Error(
      "An Antigravity continuation needs its live native session",
    );
  const live =
    c.runtime instanceof AntigravitySession
      ? c.runtime
      : new AntigravitySession(c);
  const emit = new TurnEmitter(c);
  /** The turn's one question about a session agy no longer has (types.ts `sessionLost`), and the core's answer. */
  const ask = sessionLostAsker(c);
  let recovered: SessionLostRecovery | undefined;
  let normalizer: AntigravityNormalizer | undefined;
  let accepting = false;
  let outcome: "completed" | "failed" | "interrupted" = "failed";
  // The prompt that answers for the native turn. A steer is another prompt, which takes it over.
  let owner: Prompt | undefined;
  let cancellation: Promise<void> | undefined;
  // What the person allows now; full access is answered here on the agy CLI (antigravity-protocol.ts `MODES`).
  let policy: PermissionMode = c.permissionMode ?? "ask";
  let unregisterSteer: (() => void) | undefined;
  // Steers go one at a time: agy takes or refuses each within milliseconds.
  let steering: Promise<unknown> = Promise.resolve();
  let endTurn!: () => void;
  const over = new Promise<void>((resolve) => {
    endTurn = resolve;
  });
  let fail!: (error: Error) => void;
  const failed = new Promise<never>((_, reject) => {
    fail = reject;
  });
  void failed.catch(() => {});
  const stopped = failed.then(
    () => {},
    () => {},
  );
  const decisions = new Map<
    string,
    { signature: string; controller: AbortController; work: Promise<void> }
  >();
  const unregister: (() => void)[] = [];
  const abort = () => {
    accepting = false;
    for (const decision of decisions.values()) decision.controller.abort();
    if (live.rpc && live.sessionId) {
      try {
        live.rpc.send({
          method: "session/cancel",
          params: { sessionId: live.sessionId },
        });
      } catch {}
      // ACP has no cancel receipt. The response of the prompt holding the turn
      // (a steered one, if a steer took it over) follows persistence. A broken
      // process still cannot hold the Stop action indefinitely.
      if (owner)
        cancellation = new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 10_000);
          void answered().then(() => {
            clearTimeout(timer);
            resolve();
          });
        });
    }
    // No prompt owns native work during initialization/configuration. Closing
    // this process makes those pending RPCs reject immediately on Stop.
    if (!owner) void live.close().catch(fail);
    fail(new ProviderInterrupted("Antigravity turn interrupted"));
  };
  c.signal.addEventListener("abort", abort, { once: true });
  live.onFailure = (error) =>
    fail(new ProviderFailure(antigravityFailure(error, true)));
  async function permission(message: RpcMessage) {
    if (!live.rpc) return;
    const p = antigravityRecord(message.params);
    const reply = (result: unknown) => {
      if (!live.closed) live.rpc!.send({ id: message.id!, result });
    };
    const cancelled = { outcome: { outcome: "cancelled" } };
    if (!accepting || c.signal.aborted || p.sessionId !== live.sessionId) {
      reply(cancelled);
      return;
    }
    const id = String(message.id),
      signature = JSON.stringify(p);
    const prior = decisions.get(id);
    if (prior?.signature === signature) return prior.work;
    if (prior)
      throw new Error("Antigravity changed a pending request identity");
    if (decisions.size >= 64)
      throw new Error("Antigravity exceeded 64 pending permission requests");
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, c.signal]);
    const work = (async () => {
      const native = {
        sessionId: live.sessionId,
        threadId: live.sessionId,
        itemId:
          typeof p.toolCall?.toolCallId === "string"
            ? p.toolCall.toolCallId
            : undefined,
      };
      const question = antigravityQuestion(p);
      // interaction_* is a fixed-choice question even if full access is on.
      if (
        typeof p.toolCall?.toolCallId === "string" &&
        p.toolCall.toolCallId.startsWith("interaction_")
      ) {
        if (!question) {
          reply(cancelled);
          return;
        }
        const answer = await c.approve(
          {
            title: "Antigravity question",
            detail: question.question,
            questions: [question],
            native,
          },
          signal,
        );
        reply(
          answer.allow && !signal.aborted
            ? (antigravityAnswer(p, answer.answers) ?? cancelled)
            : cancelled,
        );
        return;
      }
      const options = antigravityApprovalOptions(p);
      if (!options.length) {
        reply(cancelled);
        return;
      }
      // The agy CLI has no yolo mode: full access runs in `default` and is allowed here.
      const allowed =
        policy === "fullAccess"
          ? options.find((option) => option.allow)
          : undefined;
      if (allowed) {
        reply({ outcome: { outcome: "selected", optionId: allowed.id } });
        return;
      }
      // A tool reached through cadrega_tools is asked for by its own name and input.
      // Never unwrap an unnamed record for a non-MCP tool kind (execute/edit/delete/...) or command input.
      const toolKind = p.toolCall?.kind;
      const parsedRaw =
        typeof p.toolCall?.rawInput === "string"
          ? (() => {
              try {
                return JSON.parse(p.toolCall.rawInput);
              } catch {
                return undefined;
              }
            })()
          : p.toolCall?.rawInput;
      const rawInput =
        parsedRaw && typeof parsedRaw === "object" && !Array.isArray(parsedRaw)
          ? (parsedRaw as Record<string, unknown>)
          : undefined;
      const hasCommand =
        typeof rawInput?.CommandLine === "string" ||
        typeof rawInput?.command_line === "string" ||
        typeof rawInput?.commandLine === "string" ||
        typeof rawInput?.command === "string";
      const through =
        typeof p.toolCall?.name === "string" ||
        ((!toolKind || toolKind === "other") && !hasCommand)
          ? antigravityGateCall(p.toolCall?.name, p.toolCall?.rawInput)
          : undefined;
      const answer = await c.approve(
        {
          title: through
            ? `Run mcp_${through.server}_${through.tool}`
            : typeof p.toolCall?.title === "string"
              ? p.toolCall.title
              : "Antigravity permission",
          detail: through
            ? JSON.stringify(through.arguments ?? {})
            : typeof p.toolCall?.rawInput === "string"
              ? p.toolCall.rawInput
              : JSON.stringify(p.toolCall?.rawInput ?? {}),
          options,
          native,
        },
        signal,
      );
      const selected =
        options.find((option) => option.id === answer.optionId) ??
        options.find(
          (option) => option.allow === answer.allow && option.scope === "once",
        );
      reply(
        !signal.aborted && selected && selected.allow === answer.allow
          ? { outcome: { outcome: "selected", optionId: selected.id } }
          : cancelled,
      );
    })().finally(() => decisions.delete(id));
    decisions.set(id, { signature, controller, work });
    return work;
  }
  const sink = (message: RpcMessage) => {
    try {
      if (message.id !== undefined && message.method) {
        if (message.method === "session/request_permission")
          void permission(message).catch((error) => {
            if (!c.signal.aborted)
              fail(error instanceof Error ? error : new Error(String(error)));
          });
        else
          live.rpc?.send({
            id: message.id,
            error: {
              code: -32601,
              message: `Unsupported Antigravity client method: ${message.method}`,
            },
          });
        return;
      }
      if (!accepting || c.signal.aborted || message.method !== "session/update")
        return;
      const p = antigravityRecord(message.params);
      if (p.sessionId !== live.sessionId) return;
      if (p.update?.sessionUpdate === "config_option_update") {
        live.config = antigravityConfig({
          configOptions: p.update.configOptions,
        });
        const selected = antigravityModelOption(live.config)?.currentValue;
        if (typeof selected === "string" && selected) {
          live.model = selected;
          normalizer?.setModel(selected);
          emit.session(live.sessionId, selected);
        }
      }
      normalizer?.update(message.params);
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  };
  async function mode(selected: PermissionMode) {
    const native = antigravityMode(
      selected,
      antigravityNativeModes({ ...live.setup, configOptions: live.config }),
    );
    if (!native) return false;
    const option = live.config.find(
      (entry) =>
        entry.type === "select" &&
        (entry.category === "mode" || entry.id === "mode"),
    );
    if (option) {
      const result = await live.rpc!.request(
        "session/set_config_option",
        { sessionId: live.sessionId, configId: option.id, value: native },
        15_000,
      );
      live.config = antigravityConfig(result);
      if (
        live.config.find((entry) => entry.id === option.id)?.currentValue !==
        native
      )
        throw new Error(
          "Antigravity did not acknowledge the selected permission mode",
        );
    } else
      await live.rpc!.request(
        "session/set_mode",
        { sessionId: live.sessionId, modeId: native },
        15_000,
      );
    policy = selected;
    return true;
  }
  /**
   * agy takes a prompt sent during a turn into that turn: it answers the earlier prompt at once
   * (end_turn), and the new one when the turn ends. A refused one (-32603 while a permission or
   * question waits) leaves the turn to the earlier prompt.
   */
  function send(content: unknown[], previous?: Prompt): Prompt {
    const entry: Prompt = { holds: !previous, settled: undefined! };
    if (previous)
      void previous.settled.then(() => {
        entry.holds = true;
      });
    entry.settled = live.rpc!.request(
      "session/prompt",
      { sessionId: live.sessionId, prompt: content },
      0,
    ).then(
      (result) => {
        entry.holds = true;
        return { result };
      },
      (error) => {
        if (!entry.holds && owner === entry) owner = previous;
        return { error };
      },
    );
    return entry;
  }
  /** Until the prompt holding the turn has answered, following a steer that took it over. */
  async function answered() {
    for (let held = owner; held; held = owner) {
      await held.settled;
      if (owner === held) return;
    }
  }
  async function steer(input: SteerInput, images: boolean): Promise<SteerResult> {
    const closed = () =>
      new SteerUnavailable(
        "Antigravity has finished accepting input",
        !c.signal.aborted,
      );
    if (!accepting || c.signal.aborted || !owner) throw closed();
    const content = await antigravityPrompt(
      { text: input.text, attachments: input.attachments, instruction: "" },
      images,
    );
    // agy refuses a prompt while one waits for an answer: this one goes once it is given.
    while (decisions.size && accepting && !c.signal.aborted)
      await Promise.race([
        Promise.allSettled([...decisions.values()].map((entry) => entry.work)),
        over,
        stopped,
      ]);
    if (!accepting || c.signal.aborted || !owner) throw closed();
    const previous = owner;
    const steered = send(content, previous);
    owner = steered;
    const taken = await Promise.race([
      previous.settled.then(() => true),
      steered.settled.then((settled) => !("error" in settled)),
      over.then(() => undefined),
      stopped.then(() => undefined),
    ]);
    if (taken === undefined) throw closed();
    if (!taken)
      throw new SteerUnavailable(
        "Antigravity did not take the message into this turn. It stays in the queue.",
      );
    // What the model writes from here on follows the steered message.
    normalizer?.steered();
    return { delivery: "provider" };
  }
  try {
    if (!live.rpc) await live.open();
    c.signal.throwIfAborted();
    live.attach(sink);
    const rpc = live.rpc!;
    if (!live.sessionId) {
      live.initialized = antigravityRecord(await initializeAntigravity(rpc));
      await authenticateAntigravity(rpc, live.initialized);
      c.signal.throwIfAborted();
      const offered = antigravityMcp({ ...(await live.mcpAccess(c)), ...(c.wallet ? { wallet: c.wallet } : {}) });
      if (offered.length && !antigravityHttpMcp(live.initialized))
        throw new Error(
          "Antigravity needs HTTP MCP support for Browser, Canvas, Bots and pull requests. Update its runtime.",
        );
      // The agy CLI declares only the smallest schemas of what it is given: Cadrega chooses.
      const mcpServers = antigravityIsCli(live.initialized)
        ? await live.mcpServers(offered, c.signal)
        : offered;
      c.signal.throwIfAborted();
      const capabilities = antigravityRecord(
        live.initialized.agentCapabilities,
      );
      const resume =
        c.session && antigravityRecord(capabilities.sessionCapabilities).resume;
      if (c.session && !resume && capabilities.loadSession !== true)
        throw new Error(
          "Antigravity does not support resuming native sessions. Update its runtime.",
        );
      const open = (method: string, sessionId?: string) =>
        rpc.request(
          method,
          { ...(sessionId ? { sessionId } : {}), cwd: c.cwd, mcpServers },
          60_000,
        );
      /** The session the answer must name: the one resumed, none once a fresh one replaces it. */
      let expected = c.session?.nativeId;
      let setup: any;
      if (!expected) setup = await open("session/new");
      else {
        let method = resume ? "session/resume" : "session/load";
        try {
          try {
            setup = await open(method, expected);
          } catch (error) {
            // A resume agy could not read: its load says whether the session is still there.
            if (
              method !== "session/resume" ||
              capabilities.loadSession !== true ||
              !ANTIGRAVITY_RESUME_UNREAD.test(String(antigravityRecord(error).message ?? ""))
            )
              throw error;
            method = "session/load";
            try {
              setup = await open(method, expected);
            } catch (loadError) {
              throw antigravitySessionLost(loadError, method) ? loadError : error;
            }
          }
        } catch (error) {
          // Only a session agy no longer has, and only with the core's word: same process, a new session.
          const detail = c.signal.aborted ? undefined : antigravitySessionLost(error, method);
          recovered = detail ? ask(detail) : undefined;
          if (!recovered) throw error;
          expected = undefined;
          setup = await open("session/new");
        }
      }
      const sessionId = setup.sessionId ?? expected;
      if (
        typeof sessionId !== "string" ||
        !sessionId ||
        (expected && sessionId !== expected)
      )
        throw new Error(
          "Antigravity did not acknowledge the expected native session",
        );
      live.sessionId = sessionId;
      live.setup = antigravityRecord(setup);
      live.config = antigravityConfig(setup);
    } else await live.mcpAccess(c);
    const models = antigravityModels({
      ...live.setup,
      configOptions: live.config,
    });
    const requested = c.model || models.find((entry) => entry.isDefault)?.model;
    if (!requested || !models.some((entry) => entry.model === requested))
      throw new Error(
        "The selected Antigravity model is unavailable for this account. Refresh models in Settings.",
      );
    const modelOption = antigravityModelOption(live.config);
    if (modelOption && modelOption.currentValue !== requested) {
      const result = await rpc.request(
        "session/set_config_option",
        {
          sessionId: live.sessionId,
          configId: modelOption.id,
          value: requested,
        },
        15_000,
      );
      live.config = antigravityConfig(result);
      if (antigravityModelOption(live.config)?.currentValue !== requested)
        throw new Error("Antigravity did not acknowledge the selected model");
    } else if (
      !modelOption &&
      antigravityRecord(live.setup.models).currentModelId !== requested
    )
      await rpc.request(
        "session/set_model",
        { sessionId: live.sessionId, modelId: requested },
        15_000,
      );
    live.model = requested;
    if (c.effort) {
      const effort = antigravityEffortOption(live.config);
      if (
        !effort ||
        !antigravityOptions(effort).some((entry) => entry.value === c.effort)
      )
        throw new Error(
          `Antigravity does not advertise reasoning effort: ${c.effort}`,
        );
      if (effort.currentValue !== c.effort) {
        const result = await rpc.request(
          "session/set_config_option",
          { sessionId: live.sessionId, configId: effort.id, value: c.effort },
          15_000,
        );
        live.config = antigravityConfig(result);
        if (antigravityEffortOption(live.config)?.currentValue !== c.effort)
          throw new Error(
            "Antigravity did not acknowledge the selected reasoning effort",
          );
      }
    }
    if (!(await mode(c.permissionMode ?? "ask")))
      throw new Error(
        "Antigravity did not advertise the selected permission mode. Refresh its catalog in Settings.",
      );
    c.permissionsReady?.(c.permissionMode ?? "ask");
    const permissionControl = c.registerPermissionControl?.(mode);
    if (permissionControl) unregister.push(permissionControl);
    emit.session(live.sessionId, live.model);
    emit.nativeTurn({ sessionId: live.sessionId, threadId: live.sessionId });
    normalizer = new AntigravityNormalizer(emit, live.sessionId, live.model);
    const images =
      live.initialized.agentCapabilities?.promptCapabilities?.image === true;
    const content = await antigravityPrompt(recovered ? sessionLostContext(c, recovered) : c, images);
    c.signal.throwIfAborted();
    accepting = true;
    owner = send(content);
    if (antigravitySteers(live.initialized))
      unregisterSteer = c.registerSteer?.((input) => {
        const taken = steering.then(() => steer(input, images));
        steering = taken.catch(() => {});
        return taken;
      });
    let settled: Awaited<Prompt["settled"]>;
    for (;;) {
      const awaited: Prompt = owner!;
      settled = await Promise.race([awaited.settled, failed]);
      // A steer took the turn over: the steered prompt answers for it now.
      if (owner === awaited) break;
    }
    accepting = false;
    for (const decision of decisions.values()) decision.controller.abort();
    if ("error" in settled) throw settled.error;
    const result = settled.result ?? {};
    if (c.signal.aborted || result.stopReason === "cancelled")
      throw new ProviderInterrupted("Antigravity turn interrupted");
    // Antigravity sends `refusal` only for the model API's QUOTA_EXHAUSTED
    // (T3 Code, AntigravityTurnOutcome.ts): a usage limit, not a refusal of the request.
    if (result.stopReason === "refusal")
      throw new ProviderFailure({
        message: "You have reached your Antigravity quota for this period.",
        class: "usage_limit",
        retryable: false,
        code: "QUOTA_EXHAUSTED",
        evidence: "structured",
      });
    if (
      !["end_turn", "max_tokens", "max_turn_requests"].includes(
        result.stopReason,
      )
    )
      throw new ProviderFailure(
        antigravityFailure({
          message: `Antigravity returned an unrecognized completion reason: ${String(result.stopReason)}`,
        }),
      );
    normalizer.finish();
    outcome = "completed";
  } catch (error) {
    outcome =
      c.signal.aborted || error instanceof ProviderInterrupted
        ? "interrupted"
        : "failed";
    if (outcome === "interrupted")
      throw new ProviderInterrupted("Antigravity turn interrupted");
    if (error instanceof ProviderFailure) throw error;
    if (typeof antigravityRecord(error).code === "number")
      throw new ProviderFailure(antigravityFailure(error));
    throw error;
  } finally {
    accepting = false;
    unregisterSteer?.();
    endTurn();
    for (const decision of decisions.values()) decision.controller.abort();
    for (const remove of unregister) remove();
    c.signal.removeEventListener("abort", abort);
    if (cancellation) await cancellation;
    live.detach();
    live.onFailure = undefined;
    await emit.flushMedia();
    emit.seal(outcome);
    await live.close();
  }
};
