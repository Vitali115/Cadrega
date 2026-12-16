import { t } from "@cadrega/i18n";
import type { PermissionMode, Turn } from "@cadrega/contracts";
import { ProviderFailure } from "./failure";
import { OpenCodeHttpError, type OpenCodeEvent, type OpenCodePromptBody } from "./opencode-client";
import { OpenCodeNormalizer } from "./opencode-normalizer";
import {
  opencodeAborted,
  opencodeAnswers,
  opencodeChildPermissionRules,
  opencodeFailure,
  opencodeMessageId,
  opencodeParts,
  opencodePermissionOptions,
  opencodePermissionReply,
  opencodePermissionRules,
  opencodeQuestions,
  opencodeTransportFailure,
  splitOpencodeModel,
  splitOpencodeTool,
} from "./opencode-protocol";
import { OpenCodeSession } from "./opencode-session";
import {
  ProviderInterrupted,
  SteerUnavailable,
  TurnEmitter,
  sessionLostAsker,
  sessionLostContext,
  turnWords,
  type Adapter,
  type SessionLostDetail,
  type SessionLostRecovery,
  type SteerInput,
  type SteerResult,
} from "./types";

/** An assistant message that ended on these is a step, not the answer: the run goes on. */
const NON_TERMINAL = new Set(["tool-calls", "tool-call", "continue", "unknown"]);
/** How long an idle root is read back before the turn ends on what it has (Synara's grace). */
const GRACE_MS = 10_000;
const POLL_MS = 250;

const record = (value: unknown): Record<string, any> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, any>) : {};

/** The words a session is titled by in the person's own OpenCode: the first line of the first message. */
export function opencodeTitle(text: string) {
  const line = text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  return (line.length > 80 ? `${line.slice(0, 79)}…` : line) || "Cadrega";
}

/**
 * OpenCode's answer for a session it no longer has (opencode 1.19.6, tried on 13 Dec 2026 against an
 * empty data dir: `GET /session/<id>` → HTTP 404 `{"name":"NotFoundError","data":{"message":"Session not
 * found: <id>"}}`). A 404 without those words (an older server without the route) is not one.
 */
const OPENCODE_NOT_FOUND = /"NotFoundError"|\bsession not found\b/i;
/**
 * A session the OpenCode server no longer has (types.ts `SessionLostDetail`). Undefined for anything
 * else (auth, a 500, the network): the turn fails as it always has.
 */
export function opencodeSessionLost(error: unknown): SessionLostDetail | undefined {
  if (!(error instanceof OpenCodeHttpError) || error.status !== 404 || !OPENCODE_NOT_FOUND.test(error.body)) return undefined;
  let said = error.body;
  try {
    const message = record(record(JSON.parse(error.body)).data).message;
    if (typeof message === "string" && message) said = message;
  } catch {
    /* the body as it came */
  }
  return { reason: "not_found", method: `${error.method} /session/:id`, said };
}

/** One permission request as the person reads it; a call through `cadrega_tools` as the call it makes. */
export function opencodePermissionPresentation(
  p: Record<string, any>,
  servers: Iterable<string>,
  through?: { server: string; tool: string; arguments?: unknown },
) {
  if (through) return { title: `Usa ${through.server} · ${through.tool}`, detail: JSON.stringify(through.arguments ?? {}).slice(0, 4000) };
  const permission = typeof p.permission === "string" ? p.permission : "permission";
  const patterns: string[] = Array.isArray(p.patterns) ? p.patterns.filter((x: unknown) => typeof x === "string") : [];
  const meta = record(p.metadata);
  const first = patterns[0];
  const titles: Record<string, string> = {
    bash: "Esegui un comando",
    edit: first ? `Modifica ${first}` : "Modifica un file",
    read: first ? `Leggi ${first}` : "Leggi un file",
    external_directory: "Accedi a una cartella fuori dal progetto",
    webfetch: "Apri una pagina web",
    websearch: "Cerca sul web",
    codesearch: "Cerca codice sul web",
    doom_loop: "Continua una chiamata ripetuta",
  };
  const mcp = titles[permission] ? undefined : splitOpencodeTool(permission, servers);
  const title = titles[permission] ?? (mcp ? `Usa ${mcp.server} · ${mcp.tool}` : `OpenCode: ${permission}`);
  const detail =
    (typeof meta.command === "string" && meta.command) ||
    patterns.join("\n") ||
    (Object.keys(meta).length ? JSON.stringify(meta).slice(0, 4000) : permission);
  return { title, detail };
}

/** A failure of the wire (not the model's): HTTP 5xx and broken connections are transport. */
function wireFailure(error: unknown) {
  if (error instanceof OpenCodeHttpError && error.status < 500)
    return new ProviderFailure({ class: "provider", message: error.message.slice(0, 4096), code: `http_${error.status}`, evidence: "structured", retryable: false });
  return new ProviderFailure(opencodeTransportFailure(error));
}

export const opencode: Adapter = async (c) => {
  c.signal.throwIfAborted();
  if (c.voice) throw new Error("OpenCode does not support realtime voice sessions");
  if (c.continuation && !(c.runtime instanceof OpenCodeSession)) throw new Error("An OpenCode continuation needs its live native session");
  const live = c.runtime instanceof OpenCodeSession ? c.runtime : new OpenCodeSession(c);
  const emit = new TurnEmitter(c);
  /** The turn's one question about a session the server no longer has (types.ts `sessionLost`), and the core's answer. */
  const ask = sessionLostAsker(c);
  let recovered: SessionLostRecovery | undefined;
  let normalizer: OpenCodeNormalizer | undefined;
  let outcome: "completed" | "failed" | "interrupted" = "failed";
  let policy: PermissionMode = c.permissionMode ?? "ask";
  let accepting = false;
  /** The root went idle after this turn's first prompt. */
  let idleSeen = false;
  let waitingForAgents = false;
  let rootError: { error: unknown; after?: string } | undefined;
  let images = true;
  let startedAt = Date.now();
  let cancellation: Promise<void> | undefined;
  let poll: ReturnType<typeof setTimeout> | undefined;
  let graceFrom: number | undefined;
  let promptBase: Omit<OpenCodePromptBody, "parts" | "messageID"> = {};
  /** This turn's own user messages, in order (ids it chose; OpenCode's own when it ignored one). */
  const sent: string[] = [];
  /** Sent and not yet persisted (the user message's echo), with the steer each one is. */
  const admissions = new Map<string, string | undefined>();
  /** Steers persisted and not yet answered: the model reads them at its next step. */
  const steers = new Map<string, string>();
  const decisions = new Map<string, AbortController>();
  const children = new Map<string, unknown>();
  const unregister: (() => void)[] = [];
  let steering: Promise<unknown> = Promise.resolve();
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  void done.catch(() => {});

  const abort = () => {
    const wasAccepting = accepting;
    accepting = false;
    clearTimeout(poll);
    for (const decision of decisions.values()) decision.abort();
    const client = live.client, sid = live.sessionId;
    if (client && sid && (wasAccepting || sent.length)) {
      cancellation = (async () => {
        // A root's abort leaves its children running: each is aborted too.
        await Promise.allSettled([client.abort(sid), ...(normalizer?.busyChildren() ?? []).map((id) => client.abort(id))]);
        const until = Date.now() + 5000;
        while (Date.now() < until && normalizer?.busy.has(sid)) await new Promise((resolve) => setTimeout(resolve, 100));
      })();
    }
    fail(new ProviderInterrupted("OpenCode turn interrupted"));
  };
  c.signal.addEventListener("abort", abort, { once: true });

  /* ---------------------------------------------------------------- the turn's end */

  /**
   * Whether an assistant message answers this turn: it answers the turn's last message, or a message
   * OpenCode wrote itself after it to compact (its request, its «Continue», the message it replays).
   */
  function answersTurn(parentID: string | undefined) {
    const last = sent.at(-1);
    if (!parentID || !last) return false;
    return parentID === last || !!normalizer?.compactionFollowUp(parentID, last);
  }

  /** The root's error that still stands: none after a later good answer, none for an overflow it compacted. */
  function standingError() {
    const last = normalizer?.lastAssistant();
    if (last?.error && !opencodeAborted(last.error)) return last.error;
    if (!rootError) return undefined;
    if (last && !last.error && last.completed && (!rootError.after || last.id > rootError.after)) return undefined;
    if (record(rootError.error).name === "ContextOverflowError" && normalizer?.compacted) return undefined;
    return rootError.error;
  }
  function checkpoint(): NonNullable<Turn["checkpoint"]> | undefined {
    const last = normalizer?.lastAssistant();
    return last && last.parentID && (sent.includes(last.parentID) || answersTurn(last.parentID)) ? { kind: "opencode-message", id: last.id } : undefined;
  }
  function settle(error?: unknown) {
    if (!accepting) return;
    accepting = false;
    clearTimeout(poll);
    if (error !== undefined) {
      const failure = opencodeFailure(error);
      if (failure) fail(new ProviderFailure(failure, checkpoint()));
      else fail(new ProviderInterrupted("OpenCode turn interrupted"));
    } else finish();
  }
  /**
   * Whether the turn is over: the root idle after this turn's prompt, every message of the turn
   * persisted, the last answer to the last of them ended, no child still at work. An idle alone
   * is never enough (OpenCode repeats it, and sends one before a steer's run has taken over).
   */
  function check() {
    if (!accepting || !normalizer || !idleSeen || normalizer.busy.has(live.sessionId)) return;
    const error = standingError();
    if (error && !admissions.size) return settle(error);
    const last = normalizer.lastAssistant();
    const answered =
      !admissions.size &&
      !!last &&
      answersTurn(last.parentID) &&
      (last.completed !== undefined || !!last.error) &&
      (!last.finish || !NON_TERMINAL.has(last.finish));
    if (!answered) return reconcileSoon();
    graceFrom = undefined;
    if (normalizer.busyChildren().length) {
      if (!waitingForAgents) {
        waitingForAgents = true;
        emit.phase("waiting_for_agents");
      }
      return;
    }
    settle();
  }
  /** An idle that does not end the turn yet: read back where the root stands, until the grace ends. */
  function reconcileSoon() {
    if (poll || !accepting) return;
    graceFrom ??= Date.now();
    poll = setTimeout(async () => {
      poll = undefined;
      const client = live.client, sid = live.sessionId;
      if (!accepting || !client || !normalizer) return;
      try {
        const status = record((await client.sessionStatus(c.signal))?.[sid]);
        if (status.type && status.type !== "idle") {
          // A run took over (a steer's): its own idle will come.
          normalizer.busy.add(sid);
          graceFrom = undefined;
          return;
        }
        await readBack(12);
      } catch {
        /* read again at the next poll */
      }
      if (!accepting) return;
      if (graceFrom !== undefined && Date.now() - graceFrom > GRACE_MS) {
        const error = standingError();
        return settle(error);
      }
      check();
    }, POLL_MS);
    poll.unref?.();
  }
  /** The root's latest messages of this turn, fed again: snapshots add only what was missed. */
  async function readBack(limit: number) {
    const client = live.client, sid = live.sessionId;
    if (!client || !normalizer || !sent.length) return;
    const page = await client.messages(sid, limit, c.signal);
    for (const entry of Array.isArray(page) ? page : []) {
      const info = record(entry?.info);
      const created = record(info.time).created;
      if (typeof info.id !== "string" || (info.id < sent[0]! && !(typeof created === "number" && created >= startedAt - 1000))) continue;
      normalizer.event({ type: "message.updated", properties: { sessionID: sid, info } });
      for (const p of Array.isArray(entry.parts) ? entry.parts : [])
        normalizer.event({ type: "message.part.updated", properties: { sessionID: sid, part: p } });
    }
  }
  /** The stream came back: requests and the run's state are read again. */
  async function reconnected() {
    const client = live.client;
    if (!client || !normalizer || !accepting) return;
    try {
      const [permissions, questions, status] = await Promise.all([
        client.pendingPermissions(c.signal).catch(() => []),
        client.pendingQuestions(c.signal).catch(() => []),
        client.sessionStatus(c.signal).catch(() => ({}) as Record<string, any>),
      ]);
      for (const [id, s] of Object.entries(status ?? {}))
        if (normalizer.owns(id)) record(s).type === "idle" ? normalizer.busy.delete(id) : normalizer.busy.add(id);
      if (!record(status?.[live.sessionId]).type || record(status?.[live.sessionId]).type === "idle") idleSeen = sent.length > 0;
      for (const p of permissions ?? []) void permission(record(p));
      for (const q of questions ?? []) void question(record(q));
      await readBack(20);
      check();
    } catch (error) {
      if (accepting) fail(wireFailure(error));
    }
  }

  /* ---------------------------------------------------------------- requests */

  async function permission(p: Record<string, any>) {
    const client = live.client;
    const id = typeof p.id === "string" ? p.id : undefined;
    if (!client || !id || decisions.has(id) || !normalizer?.owns(p.sessionID) || !accepting || c.signal.aborted) return;
    if (decisions.size >= 64) return fail(new Error("OpenCode exceeded 64 pending requests"));
    const controller = new AbortController();
    decisions.set(id, controller);
    try {
      // Full access answers here too: a rule of the person's own config may still ask.
      if (policy === "fullAccess") {
        await client.replyPermission(id, "once");
        return;
      }
      const tool = record(p.tool);
      const through = typeof tool.callID === "string" ? normalizer?.gateCall(p.sessionID, tool.callID) : undefined;
      const { title, detail } = opencodePermissionPresentation(p, live.servers, through);
      // «Always» for the gate would allow every tool behind it: a call through it is allowed once.
      const options = opencodePermissionOptions(Array.isArray(p.always) ? p.always : []).filter((option) => !through || option.id !== "always");
      const answer = await c.approve(
        {
          title,
          detail,
          options,
          native: { sessionId: live.sessionId, threadId: p.sessionID, ...(typeof tool.callID === "string" ? { itemId: tool.callID } : {}) },
        },
        AbortSignal.any([controller.signal, c.signal]),
      );
      if (controller.signal.aborted || c.signal.aborted) return;
      const reply = opencodePermissionReply(answer);
      await client.replyPermission(id, reply, reply === "reject" ? "The user declined this request in Cadrega." : undefined);
    } catch (error) {
      // Answered elsewhere meanwhile, or gone with its run: nothing left to decide.
      if (error instanceof OpenCodeHttpError && error.status === 404) return;
      if (!controller.signal.aborted && !c.signal.aborted && accepting) fail(error instanceof Error ? error : new Error(String(error)));
    } finally {
      decisions.delete(id);
    }
  }
  async function question(p: Record<string, any>) {
    const client = live.client;
    const id = typeof p.id === "string" ? p.id : undefined;
    if (!client || !id || decisions.has(id) || !normalizer?.owns(p.sessionID) || !accepting || c.signal.aborted) return;
    if (decisions.size >= 64) return fail(new Error("OpenCode exceeded 64 pending requests"));
    const controller = new AbortController();
    decisions.set(id, controller);
    try {
      const questions = opencodeQuestions(p.questions);
      if (!questions.length) {
        await client.rejectQuestion(id);
        return;
      }
      const tool = record(p.tool);
      const answer = await c.approve(
        {
          title: "Domanda di OpenCode",
          detail: questions.map((q) => q.question).join("\n"),
          questions,
          native: { sessionId: live.sessionId, threadId: p.sessionID, ...(typeof tool.callID === "string" ? { itemId: tool.callID } : {}) },
        },
        AbortSignal.any([controller.signal, c.signal]),
      );
      if (controller.signal.aborted || c.signal.aborted) return;
      if (answer.allow) await client.replyQuestion(id, opencodeAnswers(questions, answer.answers));
      else await client.rejectQuestion(id);
    } catch (error) {
      if (error instanceof OpenCodeHttpError && error.status === 404) return;
      if (!controller.signal.aborted && !c.signal.aborted && accepting) fail(error instanceof Error ? error : new Error(String(error)));
    } finally {
      decisions.delete(id);
    }
  }
  /** A sub-agent's ruleset: OpenCode copied only the parent's denies into it. */
  async function installChild(id: string) {
    const client = live.client;
    if (!client) return;
    try {
      await client.updateSession(id, { permission: opencodeChildPermissionRules(policy, (children.get(id) as any[]) ?? []) });
    } catch {
      /* the child keeps the parent's denies: it asks or is refused, never runs wider */
    }
  }

  /* ---------------------------------------------------------------- sending */

  async function send(parts: Array<Record<string, unknown>>, steerId?: string) {
    const client = live.client!;
    const messageID = opencodeMessageId();
    sent.push(messageID);
    admissions.set(messageID, steerId);
    if (steerId) steers.set(messageID, steerId);
    try {
      await client.promptAsync(live.sessionId, { messageID, ...promptBase, parts }, c.signal);
    } catch (error) {
      sent.splice(sent.indexOf(messageID), 1);
      admissions.delete(messageID);
      steers.delete(messageID);
      throw error;
    }
    return messageID;
  }
  async function steer(input: SteerInput): Promise<SteerResult> {
    const closed = () => new SteerUnavailable("OpenCode has finished accepting input", !c.signal.aborted);
    if (!accepting || c.signal.aborted || !live.client) throw closed();
    const parts = await opencodeParts({ text: input.text, attachments: input.attachments }, images);
    if (!accepting || c.signal.aborted) throw closed();
    try {
      await send(parts, input.id);
    } catch (error) {
      if (error instanceof OpenCodeHttpError) throw new SteerUnavailable(`OpenCode did not take the message (HTTP ${error.status}). It stays in the queue.`);
      throw error;
    }
    c.inputState?.(input.id, "queued", Date.now());
    // What the model writes from here on follows the steered message.
    normalizer?.steered();
    return { delivery: "provider", awaiting: true };
  }

  /* ---------------------------------------------------------------- events */

  const sink = (event: OpenCodeEvent) => {
    try {
      const p = event.properties;
      switch (event.type) {
        case "permission.asked":
          void permission(p);
          break;
        case "question.asked":
          void question(p);
          break;
        case "permission.replied":
        case "question.replied":
        case "question.rejected":
          if (typeof p.requestID === "string") {
            decisions.get(p.requestID)?.abort();
            decisions.delete(p.requestID);
          }
          break;
        case "session.error":
          if (p.sessionID === live.sessionId && p.error && !opencodeAborted(p.error))
            rootError = { error: p.error, after: normalizer?.lastAssistant()?.id };
          break;
      }
      normalizer?.event(event);
      if (["session.status", "session.idle", "session.error", "message.updated", "session.compacted"].includes(event.type)) check();
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
    }
  };

  try {
    if (!live.client) await live.open(c);
    else await live.mcpAccess(c);
    c.signal.throwIfAborted();
    const client = live.client!;
    const rules = opencodePermissionRules(policy);
    if (!live.sessionId) {
      const resumed = c.session?.nativeId;
      const found = resumed
        ? await client.getSession(resumed, c.signal).catch((error) => {
            // Only a session the server no longer has, and only with the core's word: a new session.
            const detail = c.signal.aborted ? undefined : opencodeSessionLost(error);
            recovered = detail ? ask(detail) : undefined;
            if (recovered) return undefined;
            if (error instanceof OpenCodeHttpError && error.status === 404)
              throw new Error(t("core.provider.opencode.sessionGone"));
            throw error;
          })
        : undefined;
      if (resumed && !recovered) {
        if (found?.id !== resumed) throw new Error("OpenCode did not acknowledge the expected native session");
        live.sessionId = found.id;
      } else {
        // Titled by the person's words, never by what the core wrote for the model before them.
        const created = await client.createSession({ title: opencodeTitle(turnWords(c)), permission: rules }, c.signal);
        if (typeof created?.id !== "string" || !created.id) throw new Error("OpenCode did not create a session");
        live.sessionId = created.id;
      }
    }
    const sid = live.sessionId;
    // Rules may have changed since the session was made (a resume, a mode changed meanwhile).
    await client.updateSession(sid, { permission: rules }, c.signal);
    const selected = splitOpencodeModel(c.model);
    if (c.model && !selected) throw new Error(`Modello OpenCode non valido: «${c.model}». Scegli un modello dal catalogo.`);
    const info = await live.modelInfo(c.model, c.signal);
    if (info.unavailable)
      throw new ProviderFailure({
        class: "auth",
        message: `OpenCode non ha un provider collegato per «${c.model}». Collegalo con \`opencode auth login\` e aggiorna i modelli.`,
        code: "provider_not_connected",
        evidence: "structured",
        retryable: false,
      });
    images = info.images;
    c.signal.throwIfAborted();
    emit.session(sid, c.model || undefined);
    emit.nativeTurn({ sessionId: sid, threadId: sid });
    normalizer = new OpenCodeNormalizer(emit, {
      rootId: sid,
      model: c.model || undefined,
      capacity: info.capacity,
      effectiveLimit: info.effectiveLimit,
      servers: () => live.servers,
    });
    normalizer.onUserMessage = (id, sessionID) => {
      if (sessionID !== sid) return;
      if (admissions.has(id)) admissions.delete(id);
      else if (admissions.size && !sent.includes(id)) {
        // An OpenCode that ignored the id it was given: the oldest message waiting is this one.
        const [oldest, steerId] = admissions.entries().next().value!;
        admissions.delete(oldest);
        sent[sent.indexOf(oldest)] = id;
        if (steerId) {
          steers.delete(oldest);
          steers.set(id, steerId);
        }
      }
    };
    normalizer.onAnswer = (parentID) => {
      const steerId = steers.get(parentID);
      if (!steerId) return;
      steers.delete(parentID);
      c.inputState?.(steerId, "seen", Date.now());
    };
    normalizer.onModel = (model) => emit.session(sid, model);
    normalizer.onChild = (child) => {
      children.set(child.id, child.permission);
      void installChild(child.id);
    };
    normalizer.onIdle = (sessionID) => {
      if (sessionID === sid && accepting && sent.length) idleSeen = true;
    };
    // The answer to OpenCode's own «Continue» filled the window again: it would compact forever.
    normalizer.onCompactionLoop = () => {
      if (!accepting) return;
      accepting = false;
      clearTimeout(poll);
      cancellation = Promise.allSettled([client.abort(sid), ...(normalizer?.busyChildren() ?? []).map((id) => client.abort(id))]).then(() => {});
      fail(
        new ProviderFailure(
          {
            class: "context_limit",
            message:
              t("core.provider.opencode.compactionLoop"),
            code: "compaction_loop",
            evidence: "structured",
            retryable: false,
          },
          checkpoint(),
        ),
      );
    };
    live.onFailure = (error) => fail(new ProviderFailure(opencodeTransportFailure(error)));
    live.onReconnect = () => void reconnected();
    live.attach(sink);
    c.permissionsReady?.(policy);
    const permissionControl = c.registerPermissionControl?.(async (mode) => {
      if (mode === "auto") return false;
      await client.updateSession(sid, { permission: opencodePermissionRules(mode) });
      policy = mode;
      await Promise.all([...children.keys()].map((id) => installChild(id)));
      return true;
    });
    if (permissionControl) unregister.push(permissionControl);
    const executionControl = c.registerExecutionControl?.(async (native) => {
      const child = normalizer?.childOf(native);
      if (!child) return false;
      await client.abort(child);
      return true;
    });
    if (executionControl) unregister.push(executionControl);
    // The servers behind cadrega_tools are named in the system text: their tools are not among the model's own.
    const turn = recovered ? sessionLostContext(c, recovered) : c;
    const system = [turn.instruction, live.gateInstruction()].filter(Boolean).join("\n\n");
    promptBase = {
      ...(selected ? { model: selected } : {}),
      agent: "build",
      ...(c.effort ? { variant: c.effort } : {}),
      // OpenCode runs each step with the system and agent of the latest user message: every prompt carries them.
      ...(system ? { system } : {}),
    };
    startedAt = Date.now();
    accepting = true;
    if (c.continuation) {
      idleSeen = !normalizer.busy.has(sid);
      if (!normalizer.busyChildren().length) settle();
    } else if (turn.text === "/compact" && !turn.attachments?.length && selected) {
      // Manual compaction has its own request and no user message to await.
      if (!await client.summarize(sid, selected, c.signal)) throw new Error("OpenCode declined context compaction");
      if (!normalizer.compacted) normalizer.event({ type: "session.compacted", properties: { sessionID: sid } });
      settle(standingError());
    } else await send(await opencodeParts(turn, images));
    const registered = c.registerSteer?.((input) => {
      const taken = steering.then(() => steer(input));
      steering = taken.catch(() => {});
      return taken;
    });
    if (registered) unregister.push(registered);
    await done;
    const point = checkpoint();
    emit.nativeTurn({ sessionId: sid, threadId: sid }, point);
    normalizer.finish();
    outcome = "completed";
  } catch (error) {
    outcome = c.signal.aborted || error instanceof ProviderInterrupted ? "interrupted" : "failed";
    if (outcome === "interrupted") throw new ProviderInterrupted("OpenCode turn interrupted");
    if (error instanceof ProviderFailure) throw error;
    if (error instanceof OpenCodeHttpError || (error instanceof TypeError && /fetch/i.test(error.message))) throw wireFailure(error);
    throw error;
  } finally {
    accepting = false;
    clearTimeout(poll);
    for (const decision of decisions.values()) decision.abort();
    for (const remove of unregister) remove();
    c.signal.removeEventListener("abort", abort);
    if (cancellation) await cancellation.catch(() => {});
    // Persisted in the native session: the model has them, in this run or at the next prompt.
    for (const steerId of steers.values()) c.inputState?.(steerId, "seen", Date.now());
    steers.clear();
    live.detach();
    live.onFailure = undefined;
    live.onReconnect = undefined;
    await emit.flushMedia();
    emit.seal(outcome);
    await live.close();
  }
};
