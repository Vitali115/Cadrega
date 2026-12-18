import {
  MAX_FAILURE_MESSAGE,
  answerValues,
  type Answers,
  type PermissionMode,
  type PermissionOption,
  type Question,
  type Turn,
} from "@cadrega/contracts";
import { json } from "./activity";
import { RpcRequestError, type RpcMessage } from "./json-rpc";
import { mistralFailure, ProviderFailure } from "./failure";
import {
  array,
  initializeMistral,
  mistralBudget,
  mistralConfig,
  mistralMcp,
  mistralOption,
  mistralPrompt,
  readMistralAccount,
  record,
  requireMistralAuth,
  string,
} from "./mistral-protocol";
import { MistralNormalizer } from "./mistral-normalizer";
import { MistralSession } from "./mistral-session";
import { MistralSubagents } from "./mistral-subagents";
import {
  ProviderInterrupted,
  TurnEmitter,
  sessionLostAsker,
  sessionLostContext,
  type Adapter,
  type SessionLostDetail,
  type SessionLostRecovery,
} from "./types";

/**
 * Vibe's eight answers to a permission request (vibe/acp/utils.py `ToolOption`) as Cadrega's
 * options, by their ids: once, for the session (all, the exact path or its folder), always (the
 * same three, kept by Vibe beyond Cadrega), and deny (reject_once, which tells the model to change
 * its plan). Labels are Vibe's own where they carry the scope it grants.
 */
const VIBE_OPTIONS: Record<string, { id: string; scope: PermissionOption["scope"] }> = {
  allow_once: { id: "once", scope: "once" },
  allow_always: { id: "session", scope: "session" },
  allow_session_exact: { id: "session:exact", scope: "session" },
  allow_session_directory_recursive: { id: "session:directory", scope: "session" },
  allow_always_permanent: { id: "always", scope: "persistent" },
  allow_permanent_exact: { id: "always:exact", scope: "persistent" },
  allow_permanent_directory_recursive: { id: "always:directory", scope: "persistent" },
  reject_once: { id: "deny", scope: "once" },
};
export function mistralPermissionOptions(raw: unknown): { options: PermissionOption[]; native: Map<string, string> } {
  const options: PermissionOption[] = [{ id: "deny", label: "Nega", allow: false, scope: "once" }];
  const native = new Map<string, string>();
  for (const option of array(raw)) {
    const optionId = string(option?.optionId);
    if (!optionId) continue;
    const known =
      VIBE_OPTIONS[optionId] ??
      (option.kind === "allow_once"
        ? { id: "once", scope: "once" as const }
        : option.kind === "reject_once"
          ? { id: "deny", scope: "once" as const }
          : option.kind === "allow_always"
            ? { id: `native:${optionId}`, scope: "persistent" as const }
            : undefined);
    if (!known || native.has(known.id)) continue;
    native.set(known.id, optionId);
    if (known.id === "deny") continue;
    options.push({
      id: known.id,
      label: known.id === "once" ? "Consenti una volta" : (string(option.name) ?? (known.scope === "session" ? "Consenti per questa sessione" : "Consenti sempre")),
      allow: true,
      scope: known.scope,
      ...(known.scope === "session"
        ? { description: "Regola di Mistral Vibe per il resto di questa sessione." }
        : known.scope === "persistent"
          ? { description: "Regola permanente di Mistral Vibe: resta valida anche fuori da Cadrega." }
          : {}),
    });
  }
  return { options, native };
}

/** What the person did not answer, as Vibe receives it: it requires every field of its form. */
const UNANSWERED = "(no answer)";
const RECOMMENDED = /\s*\(recommended\)\s*$/i;
/**
 * Vibe's `ask_user_question` form (ACP `elicitation/create`, vibe/acp/agent.py
 * `_build_elicitation_schema`) as Cadrega's questions: one per property (`q0`, `q1`…), its options
 * the `const` of each `oneOf` (or of `items.anyOf` for a multiple choice), free text allowed (Vibe
 * takes an answer outside them).
 */
export function mistralQuestions(schema: unknown): Question[] {
  const s = record(schema);
  const required = new Set(array(s.required).filter((key): key is string => typeof key === "string"));
  return Object.entries(record(s.properties))
    .slice(0, 50)
    .flatMap(([id, raw]) => {
      const property = record(raw);
      const multiSelect = property.type === "array";
      const items = record(property.items);
      const choices = array(multiSelect ? (items.anyOf ?? items.any_of ?? items.oneOf ?? items.enum) : (property.oneOf ?? property.one_of ?? property.anyOf ?? property.enum));
      const options: string[] = [];
      const descriptions: Record<string, string> = {};
      for (const choice of choices) {
        const value = typeof choice === "string" ? choice : string(choice?.const);
        if (!value || options.includes(value)) continue;
        options.push(value);
        const title = typeof choice === "string" ? undefined : string(choice.title);
        if (title && RECOMMENDED.test(title)) descriptions[value] = "Consigliata";
        else if (title && title !== value) descriptions[value] = title;
      }
      const question = string(property.description) ?? string(property.title);
      if (!question) return [];
      return [
        {
          id,
          question,
          options,
          ...(Object.keys(descriptions).length ? { descriptions } : {}),
          multiSelect,
          required: required.has(id),
        },
      ];
    });
}
/** The form's content from Cadrega's answers; undefined when nothing was answered (the form is declined). */
export function mistralAnswers(questions: Question[], answers: Answers = {}): Record<string, string | string[]> | undefined {
  let answered = 0;
  const content: Record<string, string | string[]> = {};
  for (const question of questions) {
    const values = answerValues(answers[question.id]);
    if (values.length) answered++;
    content[question.id] = question.multiSelect ? (values.length ? values : [UNANSWERED]) : values.length ? values.join(", ") : UNANSWERED;
  }
  return answered ? content : undefined;
}

/**
 * A resume or load of a session Vibe no longer has (`SessionNotFoundError`: -32602 «Session not
 * found: <id>», data `session_id`; types.ts `SessionLostDetail`). Anything else, -31011 included
 * (the session is open in another process), is no lost session.
 */
export function mistralSessionLost(error: unknown, method: string): SessionLostDetail | undefined {
  if (method !== "session/resume" && method !== "session/load") return undefined;
  if (!(error instanceof RpcRequestError) || error.code !== -32602) return undefined;
  if (!/^session not found\b/i.test(error.message) && !string(record(error.data).session_id)) return undefined;
  return { reason: "not_found", method, said: error.message };
}

const STOPS = ["end_turn", "max_tokens", "max_turn_requests"];

export const mistral: Adapter = async (c) => {
  c.signal.throwIfAborted();
  if (c.voice) throw new Error("Mistral Vibe does not support realtime voice sessions");
  if (c.continuation && !(c.runtime instanceof MistralSession)) throw new Error("A Mistral Vibe continuation needs its live native session");
  const live = c.runtime instanceof MistralSession ? c.runtime : new MistralSession(c);
  const emit = new TurnEmitter(c);
  /** The turn's one question about a session Vibe no longer has (types.ts `sessionLost`), and the core's answer. */
  const ask = sessionLostAsker(c);
  let recovered: SessionLostRecovery | undefined;
  let normalizer: MistralNormalizer | undefined;
  /** The child sessions of the subagents this turn activates, read from Vibe's store (mistral-subagents.ts). */
  let subagents: MistralSubagents | undefined;
  /** The session's context as Vibe reported it before the turn's activity began. */
  let earlyUsage: unknown;
  let accepting = false;
  let outcome: "completed" | "failed" | "interrupted" = "failed";
  let prompt: Promise<unknown> | undefined;
  let cancellation: Promise<void> | undefined;
  let policy: PermissionMode = c.permissionMode ?? "ask";
  const unregister: (() => void)[] = [];
  let fail!: (error: Error) => void;
  const failed = new Promise<never>((_, reject) => {
    fail = reject;
  });
  void failed.catch(() => {});
  const decisions = new Map<string, { controller: AbortController; work: Promise<void> }>();
  const checkpoint = (): NonNullable<Turn["checkpoint"]> | undefined =>
    normalizer?.lastAssistantId ? { kind: "mistral-assistant", id: normalizer.lastAssistantId } : undefined;
  const abort = () => {
    accepting = false;
    for (const decision of decisions.values()) decision.controller.abort();
    if (live.rpc && live.sessionId && prompt) {
      try {
        live.rpc.send({ method: "session/cancel", params: { sessionId: live.sessionId } });
      } catch {}
      // Vibe answers the prompt `cancelled` once the turn stopped; a broken process cannot hold Stop.
      cancellation = new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 10_000);
        void prompt!.then(
          () => (clearTimeout(timer), resolve()),
          () => (clearTimeout(timer), resolve()),
        );
      });
    } else void live.close().catch(() => {});
    fail(new ProviderInterrupted("Mistral Vibe turn interrupted"));
  };
  c.signal.addEventListener("abort", abort, { once: true });
  live.onFailure = (error) =>
    fail(new ProviderFailure({ class: "transport", message: error.message.slice(0, MAX_FAILURE_MESSAGE), evidence: "structured", retryable: true }));

  async function permission(message: RpcMessage, signal: AbortSignal) {
    const rpc = live.rpc!;
    const p = record(message.params);
    const reply = (result: unknown) => {
      if (!live.closed) rpc.send({ id: message.id!, result });
    };
    const cancelled = { outcome: { outcome: "cancelled" } };
    if (!accepting || signal.aborted || !normalizer?.ownsSession(p.sessionId)) return reply(cancelled);
    const { options, native: ids } = mistralPermissionOptions(p.options);
    const toolCall = record(p.toolCall);
    const itemId = string(toolCall.toolCallId);
    // The session's own calls come by id (streamed before); a subagent's call comes whole.
    const call = { ...(normalizer.call(itemId) ?? {}), ...Object.fromEntries(Object.entries(toolCall).filter(([, value]) => value !== null && value !== undefined)) };
    // Full access is Vibe's auto-approve, which asks nothing: a request that still comes (an
    // organization's rule) is allowed once, never as a lasting rule.
    if (policy === "fullAccess" && ids.has("once")) return reply({ outcome: { outcome: "selected", optionId: ids.get("once") } });
    if (ids.size === 0) return reply(cancelled);
    const decision = await c.approve(
      {
        title: `Mistral Vibe: ${string(call.title) ?? "autorizzare lo strumento?"}`,
        detail: json(call.rawInput ?? call),
        native: { sessionId: live.sessionId, threadId: live.sessionId, ...(itemId ? { itemId } : {}) },
        options,
      },
      signal,
    );
    const chosen = ids.get(decision.optionId ?? (decision.allow ? "once" : "deny"));
    reply(chosen && !decision.interrupted && !signal.aborted ? { outcome: { outcome: "selected", optionId: chosen } } : cancelled);
  }
  async function elicitation(message: RpcMessage, signal: AbortSignal) {
    const rpc = live.rpc!;
    const p = record(message.params);
    const reply = (result: unknown) => {
      if (!live.closed) rpc.send({ id: message.id!, result });
    };
    if (!accepting || signal.aborted || !normalizer?.ownsSession(p.sessionId) || (p.mode !== undefined && p.mode !== "form"))
      return reply({ action: "cancel" });
    const questions = mistralQuestions(p.requestedSchema);
    if (!questions.length) return reply({ action: "decline" });
    const itemId = string(p.toolCallId);
    const decision = await c.approve(
      {
        title: "Mistral Vibe question",
        detail: questions.map((q) => q.question).join("\n"),
        questions,
        native: { sessionId: live.sessionId, threadId: live.sessionId, ...(itemId ? { itemId } : {}) },
      },
      signal,
    );
    if (decision.interrupted || signal.aborted) return reply({ action: "cancel" });
    const content = decision.allow ? mistralAnswers(questions, decision.answers) : undefined;
    reply(content ? { action: "accept", content } : { action: "decline" });
  }
  const sink = (message: RpcMessage) => {
    try {
      if (message.id !== undefined && message.method) {
        const rpc = live.rpc!;
        if (decisions.size >= 64) throw new Error("Mistral Vibe exceeded 64 pending client requests");
        const handle =
          message.method === "session/request_permission" ? permission : message.method === "elicitation/create" ? elicitation : undefined;
        if (!handle) {
          rpc.send({ id: message.id, error: { code: -32601, message: `Unsupported Mistral Vibe client method: ${message.method}` } });
          return;
        }
        const id = String(message.id);
        const controller = new AbortController();
        const work = handle(message, AbortSignal.any([controller.signal, c.signal]))
          .catch((error) => {
            if (!c.signal.aborted) fail(error instanceof Error ? error : new Error(String(error)));
          })
          .finally(() => decisions.delete(id));
        decisions.set(id, { controller, work });
        return;
      }
      if (message.method !== "session/update") return;
      const p = record(message.params);
      if (live.sessionId && p.sessionId !== live.sessionId) return;
      const update = record(p.update);
      if (update.sessionUpdate === "config_option_update") {
        live.config = mistralConfig(update.configOptions);
        const model = mistralOption(live.config, "model")?.currentValue;
        if (model && live.model && model !== live.model) {
          live.model = model;
          normalizer?.setModel(model);
          emit.session(live.sessionId, model);
        }
        return;
      }
      if (!normalizer) {
        if (update.sessionUpdate === "usage_update") earlyUsage = message.params;
        return;
      }
      // Vibe reports the context once more as the turn ends, sometimes after its answer.
      if (update.sessionUpdate === "usage_update" || (accepting && !c.signal.aborted)) normalizer.update(message.params);
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  };
  /** The account's allowance after the turn, bounded: the usage panel's live row. */
  async function reportBudget() {
    if (!c.usage || !live.rpc || !live.sessionId || live.closed) return;
    const update = mistralBudget(await readMistralAccount(live.rpc, live.sessionId, 3_000, live.credential).catch(() => undefined));
    if (update) c.usage(update);
  }
  try {
    if (!live.proc) await live.open();
    c.signal.throwIfAborted();
    const rpc = live.rpc!;
    const fresh = !live.sessionId;
    if (fresh) {
      live.attach(sink);
      live.initialized = await initializeMistral(rpc);
      live.credential = (await requireMistralAuth(rpc)).credential;
      c.signal.throwIfAborted();
      const mcpServers = mistralMcp({ ...(await live.mcpAccess(c)), ...(c.wallet ? { wallet: c.wallet } : {}) });
      const capabilities = record(live.initialized.agentCapabilities);
      if (mcpServers.length && record(capabilities.mcpCapabilities).http !== true)
        throw new Error("Mistral Vibe needs HTTP MCP support for Cadrega's tools. Update Mistral Vibe.");
      const resume = record(capabilities.sessionCapabilities).resume !== undefined;
      if (c.session && !resume && capabilities.loadSession !== true)
        throw new Error("This Mistral Vibe cannot resume sessions. Update Mistral Vibe.");
      const open = (method: string, sessionId?: string) =>
        rpc.request(method, { ...(sessionId ? { sessionId } : {}), cwd: c.cwd, mcpServers }, 90_000);
      /** The session the answer must name: the one resumed, none once a fresh one replaces it. */
      let expected = c.session?.nativeId;
      let setup: Record<string, any>;
      if (!expected) setup = record(await open("session/new"));
      else {
        // `session/resume` takes the session back without replaying it; `session/load` replays it.
        const method = resume ? "session/resume" : "session/load";
        try {
          setup = record(await open(method, expected));
        } catch (error) {
          // Only a session Vibe no longer has, and only with the core's word: same process, a new session.
          const detail = c.signal.aborted ? undefined : mistralSessionLost(error, method);
          recovered = detail ? ask(detail) : undefined;
          if (!recovered) throw error;
          expected = undefined;
          setup = record(await open("session/new"));
        }
      }
      const sessionId = string(setup.sessionId) ?? expected;
      if (!sessionId || (expected && string(setup.sessionId) && setup.sessionId !== expected))
        throw new Error("Mistral Vibe did not acknowledge the expected native session");
      live.sessionId = sessionId;
      live.config = mistralConfig(setup.configOptions);
    } else await live.mcpAccess(c);
    // Model, thinking and policy are set on every session, new or resumed: a session opens on
    // accept-edits, whatever the chat says.
    await live.applyModel(c.model, c.effort);
    if (!(await live.setMode(policy)))
      throw new Error("Mistral Vibe did not acknowledge the selected permission mode. Refresh its catalog in Settings.");
    c.permissionsReady?.(policy);
    const control = c.registerPermissionControl?.(async (mode) => {
      const taken = await live.setMode(mode);
      if (taken) policy = mode;
      return taken;
    });
    if (control) unregister.push(control);
    emit.session(live.sessionId, live.model);
    emit.nativeTurn({ sessionId: live.sessionId, threadId: live.sessionId });
    subagents = new MistralSubagents(emit, live.sessions, live.sessionId);
    // A message names its agent by path: the agents an earlier turn spawned are read from the
    // registry Vibe saved for the session, once, before the prompt (bounded: never holds the turn).
    if (c.session?.nativeId || !fresh) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([subagents.preload().catch(() => {}), new Promise((resolve) => (timer = setTimeout(resolve, 2_000)))]);
      clearTimeout(timer);
    }
    normalizer = new MistralNormalizer(emit, live.sessionId, live.model, subagents);
    normalizer.seed(c.agents ?? []);
    if (earlyUsage) normalizer.update(earlyUsage);
    const reader = c.registerContextReader?.(async () => normalizer?.observe());
    if (reader) unregister.push(reader);
    const images = record(record(live.initialized.agentCapabilities).promptCapabilities).image === true;
    const content = c.continuation ? [] : await mistralPrompt(recovered ? sessionLostContext(c, recovered) : c, images);
    c.signal.throwIfAborted();
    accepting = true;
    if (!fresh) live.attach(sink);
    let result: Record<string, any>;
    if (c.continuation) {
      // The session spoke by itself (a request while kept): the turn answers what it asks, no prompt.
      while (decisions.size) await Promise.race([Promise.allSettled([...decisions.values()].map((d) => d.work)), failed]);
      result = { stopReason: "end_turn" };
    } else {
      // A prompt lasts the whole turn, approvals included: abort and process exit settle it.
      prompt = rpc.request("session/prompt", { sessionId: live.sessionId, prompt: content }, 0);
      result = record(await Promise.race([prompt, failed]));
    }
    accepting = false;
    for (const decision of decisions.values()) decision.controller.abort();
    normalizer.prompt(result.usage);
    if (c.signal.aborted || result.stopReason === "cancelled") throw new ProviderInterrupted("Mistral Vibe turn interrupted");
    if (result.stopReason === "refusal")
      throw new ProviderFailure({ class: "provider", code: "refusal", message: "Mistral Vibe's model declined this request.", evidence: "structured", retryable: false }, checkpoint());
    if (!STOPS.includes(result.stopReason)) throw new Error(`Mistral Vibe returned an unrecognized completion reason: ${String(result.stopReason)}`);
    normalizer.finish();
    // The turn's boundary: its last assistant message, the same id live and on Vibe's replay.
    const boundary = checkpoint();
    if (boundary) emit.nativeTurn({ sessionId: live.sessionId, threadId: live.sessionId }, boundary);
    outcome = "completed";
  } catch (error) {
    outcome = c.signal.aborted || error instanceof ProviderInterrupted ? "interrupted" : "failed";
    if (outcome === "interrupted") throw new ProviderInterrupted("Mistral Vibe turn interrupted");
    if (error instanceof ProviderFailure) throw error;
    // Vibe's own JSON-RPC answer, by its code and data (failure.ts `mistralFailure`).
    const refused = mistralFailure(error, live.credential);
    if (refused) throw new ProviderFailure(refused, checkpoint());
    throw error;
  } finally {
    accepting = false;
    for (const decision of decisions.values()) decision.controller.abort();
    for (const remove of unregister) remove();
    c.signal.removeEventListener("abort", abort);
    if (cancellation) await cancellation;
    if (outcome === "completed") await reportBudget();
    live.detach();
    live.onFailure = undefined;
    const kept = outcome === "completed" && !live.closed && !!c.keepRuntime && (live.liveTasks() > 0 || live.pendingActivity());
    // The children's last word before the seal: what they did, and the end of the turns that ended.
    await subagents?.close();
    await emit.flushMedia();
    emit.seal(outcome);
    if (kept) c.keepRuntime!(live);
    else await live.close();
  }
};
