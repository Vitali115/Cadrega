import { personEnvironment } from "../../shared/src/person-environment";
import { randomUUID } from "node:crypto";
import type { Answers, PermissionOption, Question } from "@cadrega/contracts";
import { answerValues } from "@cadrega/contracts";
import {
  type Adapter,
  type SessionLostDetail,
  type SessionLostRecovery,
  ProviderInterrupted,
  SteerUnavailable,
  TurnEmitter,
  sessionLostAsker,
  sessionLostContext,
} from "./types";
import { type RpcMessage } from "./json-rpc";
import { grokFailure, ProviderFailure } from "./failure";
import {
  array,
  grokMcp,
  grokModels,
  grokPrompt,
  initializeGrok,
  grokResult,
  number,
  record,
  string,
} from "./grok-protocol";
import { ContextSampler, grokContext } from "./context";
import { GrokSession } from "./grok-session";
import { GrokNormalizer } from "./grok-normalizer";
import { nativeQuestions } from "./questions";
import { json, part } from "./activity";

/** Question text is the native response key; free text is an annotation, not an invented option. */
export function grokAnswers(questions: Question[], answers: Answers = {}) {
  const entries = questions.flatMap((q) => {
    const values = answerValues(answers[q.id]);
    if (!values.length) return [];
    const selected = values.filter((v) => q.options.includes(v));
    const notes = values.filter((v) => !q.options.includes(v)).join("\n");
    return [
      {
        text: q.question,
        selected: selected.length ? selected : ["Other"],
        notes,
      },
    ];
  });
  return entries.length
    ? {
        outcome: "accepted",
        answers: Object.fromEntries(entries.map((e) => [e.text, e.selected])),
        annotations: Object.fromEntries(
          entries
            .filter((e) => e.notes)
            .map((e) => [e.text, { notes: e.notes }]),
        ),
      }
    : { outcome: "cancelled" };
}

export function grokPermissionOptions(raw: unknown): {
  options: PermissionOption[];
  native: Map<string, string>;
} {
  const options: PermissionOption[] = [
    { id: "deny", label: "Nega", allow: false, scope: "once" },
  ];
  const native = new Map<string, string>();
  for (const o of array(raw)) {
    if (!string(o.optionId)) continue;
    const id =
      o.kind === "allow_once"
        ? "once"
        : o.kind === "allow_always"
          ? `native:${o.optionId}`
          : o.kind === "reject_once"
            ? "deny"
            : undefined;
    if (!id || native.has(id)) continue;
    native.set(id, o.optionId);
    if (id === "deny") continue;
    options.push({
      id,
      label:
        string(o.name) ??
        (id === "once" ? "Consenti una volta" : "Consenti sempre"),
      allow: true,
      scope: id === "once" ? "once" : "persistent",
      ...(id !== "once"
        ? {
            description:
              "Regola proposta da Grok; può essere conservata dal provider anche fuori da questo turno.",
          }
        : {}),
    });
  }
  return { options, native };
}

/**
 * Grok's answer to a `session/load` of a session it no longer has (grok-4.7 CLI, tried on 13 Dec 2026
 * with an id it never had: `{"code":-32603,"message":"Path not found.","data":{"detail":"No such file
 * or directory (os error 2)","code":"FS_NOT_FOUND"}}`): it keeps a session as files under its home, by
 * folder and id, and the load found none. Or the words other ACP agents use for it.
 */
const GROK_NOT_FOUND = /\bsession not found\b|\bunknown session\b|\bno such session\b/i;
/**
 * A load of a session Grok no longer has (types.ts `SessionLostDetail`). Undefined for anything else
 * (auth, network, limits, a model): the turn fails as it always has.
 */
export function grokSessionLost(error: unknown, method: string): SessionLostDetail | undefined {
  if (method !== "session/load") return undefined;
  const e = record(error),
    data = record(e.data);
  const message = typeof e.message === "string" ? e.message : "";
  if (data.code !== "FS_NOT_FOUND" && !GROK_NOT_FOUND.test(message)) return undefined;
  const detail = typeof data.detail === "string" ? data.detail : "";
  return { reason: "not_found", method, said: [message, detail].filter(Boolean).join(" ") };
}

export const grok: Adapter = async (c) => {
  c.signal.throwIfAborted();
  const env = { ...personEnvironment(), ...c.env };
  const live =
    c.runtime instanceof GrokSession ? c.runtime : new GrokSession(c);
  const rpc = live.rpc;
  const emit = new TurnEmitter(c);
  let normalizer: GrokNormalizer | undefined;
  let sessionId: string | undefined = live.sessionId || undefined;
  /** The turn's one question about a session Grok no longer has (types.ts `sessionLost`), and the core's answer. */
  const ask = sessionLostAsker(c);
  let recovered: SessionLostRecovery | undefined;
  let accepting = false;
  let closed = false;
  let kept = false;
  let outcome: "completed" | "failed" | "interrupted" = "failed";
  let unregisterSteer: (() => void) | undefined;
  let unregisterContext: (() => void) | undefined;
  let sampler: ContextSampler | undefined;
  let startIndex: number | null = null;
  let activePromptId: string | undefined;
  let unregisterControl: (() => void) | undefined;
  const promptId = randomUUID();
  let finish!: (result: any) => void;
  let fail!: (error: Error) => void;
  const completion = new Promise<any>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  // Startup failures happen before the completion promise is awaited.
  void completion.catch(() => {});
  const requests = new Set<Promise<void>>();
  const decisions = new AbortController();
  let cancellation: Promise<unknown> | undefined;
  let nativePrompt: Promise<any> | undefined;
  const abort = () => {
    accepting = false;
    decisions.abort();
    if (sessionId) {
      try {
        rpc.send({ method: "session/cancel", params: { sessionId } });
      } catch {}
      // The native prompt response acknowledges cancellation after persistence.
      cancellation = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1500);
        void nativePrompt?.then(
          () => {
            clearTimeout(timer);
            resolve();
          },
          () => {
            clearTimeout(timer);
            resolve();
          },
        );
      });
    } else void rpc.dispose();
    // Settle the adapter immediately; final cleanup still gives the process time.
    fail(new ProviderInterrupted("Grok turn interrupted"));
  };
  c.signal.addEventListener("abort", abort, { once: true });
  live.onFailure = (error) => fail(error);
  const reply = (id: string | number, result: unknown) => {
    if (!closed) rpc.send({ id, result });
  };
  async function request(m: RpcMessage) {
    const id = m.id!;
    const outer = record(m.params),
      p = record(outer.params ?? outer);
    if (
      !sessionId ||
      !normalizer?.ownsSession(p.sessionId) ||
      !accepting ||
      c.signal.aborted
    ) {
      reply(
        id,
        m.method === "session/request_permission"
          ? { outcome: { outcome: "cancelled" } }
          : { outcome: "cancelled" },
      );
      return;
    }
    const native = {
      sessionId: p.sessionId,
      threadId: p.sessionId,
      itemId: string(p.toolCallId) ?? string(p.toolCall?.toolCallId),
    };
    const method = m.method?.replace(/^_/, "");
    if (method === "x.ai/ask_user_question") {
      const questions = nativeQuestions(p.questions);
      if (!questions.length) {
        reply(id, { outcome: "cancelled" });
        return;
      }
      const decision = await c.approve(
        {
          title: "Grok question",
          detail: questions.map((q) => q.question).join("\n"),
          questions,
          native,
        },
        decisions.signal,
      );
      reply(
        id,
        decision.allow && !c.signal.aborted
          ? grokAnswers(questions, decision.answers)
          : { outcome: "cancelled" },
      );
    } else if (method === "x.ai/exit_plan_mode") {
      const content = string(p.planContent);
      if (!content) {
        reply(id, {
          outcome: "abandoned",
          feedback: "A non-empty plan is required for user review.",
        });
        return;
      }
      const key = `plan:${p.toolCallId ?? id}`;
      emit.start(key, "tool", "Grok plan", "", native, {
        activity: { kind: "plan", planActionable: true },
      });
      emit.snapshot(key, part("plan", "plan"), content);
      const decision = await c.approve(
        { title: "Implementare il piano di Grok?", detail: content, native },
        decisions.signal,
      );
      reply(id, {
        outcome: decision.allow && !c.signal.aborted ? "approved" : "abandoned",
      });
      emit.complete(key, decision.interrupted ? "interrupted" : false);
    } else if (method === "session/request_permission") {
      const { options, native: ids } = grokPermissionOptions(p.options);
      // ACP launch modes distinguish Ask/Auto/YOLO. Cadrega's edit-only policy
      // grants one native edit request, never a shell/MCP call or persistent rule.
      if (
        c.permissionMode === "acceptEdits" &&
        p.toolCall?.kind === "edit" &&
        ids.has("once")
      ) {
        reply(id, {
          outcome: { outcome: "selected", optionId: ids.get("once") },
        });
        return;
      }
      const decision = await c.approve(
        {
          title: `Grok: ${string(p.toolCall?.title) ?? "autorizzare lo strumento?"}`,
          detail: json(p.toolCall?.rawInput ?? p.toolCall ?? {}),
          native,
          options,
        },
        decisions.signal,
      );
      const chosen = ids.get(
        decision.optionId ?? (decision.allow ? "once" : "deny"),
      );
      reply(
        id,
        chosen && !decision.interrupted && !c.signal.aborted
          ? { outcome: { outcome: "selected", optionId: chosen } }
          : { outcome: { outcome: "cancelled" } },
      );
    } else
      rpc.send({
        id,
        error: {
          code: -32601,
          message: `Unsupported Grok client method: ${m.method}`,
        },
      });
  }
  const sink = (m: RpcMessage) => {
    try {
      if (m.id !== undefined && m.method) {
        if (requests.size >= 64)
          throw new Error("Grok exceeded 64 pending client requests");
        const task = request(m)
          .catch((e) => {
            fail(e instanceof Error ? e : new Error(String(e)));
          })
          .finally(() => requests.delete(task));
        requests.add(task);
        return;
      }
      if (!normalizer || !accepting || c.signal.aborted) return;
      const method = m.method?.replace(/^_/, "");
      if (record(m.params?._meta).isReplay === true) return;
      if (m.params?.sessionId === sessionId) {
        const observed =
          string(m.params?._meta?.promptId) ??
          (method === "x.ai/queue/changed"
            ? string(m.params.runningPromptId)
            : undefined);
        if (observed && observed !== activePromptId) {
          activePromptId = observed;
          emit.nativeTurn({ sessionId, threadId: sessionId, turnId: observed });
        }
      }
      if (method === "session/update" || method === "x.ai/session/update")
        normalizer.update(m.params);
      else if (
        [
          "x.ai/session_notification",
          "x.ai/task_backgrounded",
          "x.ai/task_completed",
        ].includes(method ?? "")
      ) {
        normalizer.notification(m.params);
        const update = record(m.params?.update);
        if (
          m.params?.sessionId === sessionId &&
          update.sessionUpdate === "turn_completed" &&
          (update.prompt_id === activePromptId ||
            (c.continuation && !activePromptId))
        ) {
          finish({
            stopReason: update.stop_reason,
            promptId: update.prompt_id,
            agentResult: update.agent_result ?? update.error_message,
          });
        }
        if (
          c.continuation &&
          m.params?.sessionId === sessionId &&
          ["subagent_finished", "task_completed"].includes(
            m.params?.update?.sessionUpdate,
          ) &&
          m.params.update.will_wake !== true &&
          !live.parentWorking &&
          !live.liveTasks()
        )
          finish({ stopReason: "end_turn", childOnly: true });
      } else if (
        method === "x.ai/session/prompt_complete" &&
        m.params?.sessionId === sessionId &&
        (m.params.promptId === activePromptId ||
          m.params.promptId === promptId ||
          (c.continuation && !activePromptId))
      )
        finish(m.params);
    } catch (e) {
      fail(e instanceof Error ? e : new Error(String(e)));
    }
  };
  try {
    if (!live.sessionId) live.attach(sink);
    const init = live.sessionId ? null : await initializeGrok(rpc, env);
    if (init) live.credential = init.credential;
    c.signal.throwIfAborted();
    const mcpServers = grokMcp({ ...(await live.mcpAccess(c)), ...(c.wallet ? { wallet: c.wallet } : {}) });
    if (
      mcpServers.length &&
      init &&
      !init.agentCapabilities?.mcpCapabilities?.http
    )
      throw new Error(
        "Grok needs HTTP MCP support for Browser, Canvas and Bots. Update the CLI.",
      );
    if (c.session && init && !init.agentCapabilities?.loadSession)
      throw new Error(
        "This Grok CLI cannot resume native sessions. Update the CLI.",
      );
    // Load suppresses transcript replay. Cadrega-2 observed incomplete new-turn
    // subscriptions with session/resume; never feed replay back into our journal.
    /** The session the answer must name: the one loaded, none once a fresh one replaces it. */
    let expected = c.session?.nativeId;
    const open = (load?: string) =>
      rpc.request(
        load ? "session/load" : "session/new",
        {
          ...(load ? { sessionId: load } : {}),
          cwd: c.cwd,
          mcpServers,
          _meta: {
            yoloMode: c.permissionMode === "fullAccess",
            autoMode: c.permissionMode === "auto",
          },
        },
        60000,
      );
    let setup: any;
    if (live.sessionId)
      setup = { sessionId: live.sessionId, models: live.modelState };
    else
      try {
        setup = await open(expected);
      } catch (error) {
        // Only a session Grok no longer has, and only with the core's word: same process, a new session.
        const detail =
          expected && !c.signal.aborted
            ? grokSessionLost(error, "session/load")
            : undefined;
        recovered = detail ? ask(detail) : undefined;
        if (!recovered) throw error;
        expected = undefined;
        setup = await open();
      }
    sessionId = expected ?? string(setup.sessionId);
    if (!sessionId || (setup.sessionId && setup.sessionId !== sessionId))
      throw new Error("Grok did not acknowledge the expected native session");
    const state = setup.models ?? init?._meta?.modelState;
    const model =
      c.model && c.model !== "grok-build"
        ? c.model
        : string(state?.currentModelId);
    if (!model) throw new Error("Grok did not report its current model");
    const descriptor = grokModels(state).find((m) => m.model === model);
    if (c.effort && descriptor && !descriptor.efforts.includes(c.effort))
      throw new Error(
        `Grok does not advertise reasoning effort ${c.effort} for ${model}`,
      );
    if (model !== state?.currentModelId || c.effort)
      await rpc.request("session/set_model", {
        sessionId,
        modelId: model,
        ...(c.effort ? { _meta: { reasoningEffort: c.effort } } : {}),
      });
    live.sessionId = sessionId;
    live.model = model;
    live.modelState = state;
    if (init)
      live.images = init.agentCapabilities?.promptCapabilities?.image === true;
    emit.session(sessionId, model);
    normalizer = new GrokNormalizer(
      emit,
      sessionId,
      model,
      number(
        array(state?.availableModels).find((m) => m.modelId === model)?._meta
          ?.totalContextTokens,
      ),
    );
    normalizer.seed(
      (c.agents ?? []).filter((a) => {
        const id =
          a.kind === "command" ? a.taskId : (a.nativeThreadId ?? a.taskId);
        return !!id && (live.isLive(id) || live.pendingFor(id));
      }),
    );
    emit.nativeTurn({ sessionId, threadId: sessionId, turnId: promptId });
    c.permissionsReady?.(c.permissionMode ?? "ask");
    // Grok currently changes permissions by notification, with no acknowledgement.
    // The core applies a newly selected policy on the next native process.
    const images = live.images;
    const info = grokResult(
      await rpc.request("_x.ai/session/info", { sessionId }, 10000),
    );
    startIndex = number(info.turnIndex);
    sampler = new ContextSampler(
      () => rpc.request("_x.ai/session/info", { sessionId }, 10000),
      () => emit.contextEpoch,
      (raw) => {
        const measurement = grokContext(raw);
        if (measurement) emit.observeContext(measurement);
      },
    );
    unregisterContext = c.registerContextReader?.(() => sampler!.sample(true));
    const prompt = await grokPrompt(
      recovered ? sessionLostContext(c, recovered) : c,
      images,
    );
    c.signal.throwIfAborted();
    accepting = true;
    if (c.runtime) live.attach(sink);
    unregisterSteer = c.registerSteer?.(async (input) => {
      if (!accepting || c.signal.aborted)
        throw new SteerUnavailable("Grok has finished accepting input", !c.signal.aborted);
      const content = await grokPrompt(input, images);
      if (!accepting || c.signal.aborted)
        throw new SteerUnavailable("Grok has finished accepting input", !c.signal.aborted);
      const result = grokResult(
        await rpc.request(
          "_x.ai/interject",
          {
            sessionId,
            text: input.text,
            content,
            interjectionId: input.id,
            ...(normalizer!.promptIndex !== null
              ? { targetPromptIndex: normalizer!.promptIndex }
              : {}),
            conversationOnly: false,
          },
          15000,
        ),
      );
      if (result.status !== "queued")
        throw new Error("Grok did not acknowledge the interjection");
      return { delivery: "provider" };
    });
    unregisterControl = c.registerExecutionControl?.(async (native) => {
      if (native.taskId && native.taskId !== native.threadId) {
        const value = grokResult(
          await rpc.request("_x.ai/task/kill", {
            sessionId: native.threadId ?? sessionId,
            taskId: native.taskId,
          }),
        );
        return ["killed", "already_exited"].includes(
          value.outcome?.kind ?? value.outcome,
        );
      }
      if (native.threadId && native.threadId !== sessionId) {
        const response = await rpc.request("_x.ai/subagent/cancel", {
          subagentId: native.threadId,
        });
        const value = grokResult(response);
        return (
          value.cancelled === true || value.outcome?.kind === "already_finished"
        );
      }
      return false;
    });
    // Prompt RPCs last for the whole turn, including human approvals. The normal
    // 45-second control timeout is inappropriate; abort and process exit settle it.
    if (!c.continuation) live.parentWorking = true;
    if (!c.continuation)
      nativePrompt = rpc.request(
        "session/prompt",
        { sessionId, prompt, _meta: { requestId: promptId } },
        0,
      );
    const result = c.continuation
      ? await completion
      : await Promise.race([nativePrompt!, completion]);
    accepting = false;
    live.completedPrompt(
      activePromptId ??
        string(result._meta?.promptId) ??
        string(result.promptId),
    );
    live.detach();
    decisions.abort();
    if (c.signal.aborted || result.stopReason === "cancelled")
      throw new ProviderInterrupted("Grok turn interrupted");
    if (["error", "rate_limit"].includes(result.stopReason))
      throw new Error(
        string(result.agentResult) ??
          string(result.agentResult?.message) ??
          `Grok stopped: ${result.stopReason}`,
      );
    if (!result.stopReason)
      throw new Error("Grok returned no confirmed completion reason");
    const finalInfo = grokResult(
      await rpc.request("_x.ai/session/info", { sessionId }, 10000),
    );
    const measurement = grokContext(finalInfo);
    if (measurement) emit.observeContext(measurement);
    const endIndex = number(finalInfo.turnIndex);
    if (endIndex !== null && startIndex !== null && endIndex > startIndex)
      normalizer.promptIndex = endIndex - 1;
    normalizer.finish();
    // A checkpoint is published only after native completion and an observed index.
    if (normalizer.promptIndex !== null)
      emit.nativeTurn(
        {
          sessionId,
          threadId: sessionId,
          turnId: activePromptId ?? string(result._meta?.promptId) ?? promptId,
        },
        { kind: "grok-prompt", id: String(normalizer.promptIndex) },
      );
    outcome = "completed";
  } catch (e) {
    outcome =
      c.signal.aborted || e instanceof ProviderInterrupted
        ? "interrupted"
        : "failed";
    if (outcome === "interrupted")
      throw new ProviderInterrupted("Grok turn interrupted");
    // Grok's own JSON-RPC answer refusing the account, never its words (failure.ts `grokFailure`).
    const refused = grokFailure(e, live.credential);
    if (refused) throw new ProviderFailure(refused);
    throw e;
  } finally {
    accepting = false;
    decisions.abort();
    unregisterSteer?.();
    unregisterControl?.();
    unregisterContext?.();
    sampler?.stop();
    c.signal.removeEventListener("abort", abort);
    if (cancellation) await cancellation;
    live.detach();
    live.onFailure = undefined;
    live.pauseMcp();
    kept =
      outcome === "completed" &&
      !live.closed &&
      !!c.keepRuntime &&
      (live.liveTasks() > 0 || live.pendingActivity());
    await emit.flushMedia();
    emit.seal(
      outcome,
      kept
        ? (item) =>
            !!item.detail.activity?.taskId &&
            live.isLive(item.detail.activity.taskId)
        : undefined,
    );
    closed = true;
    if (kept) c.keepRuntime!(live);
    else await live.close();
  }
};
