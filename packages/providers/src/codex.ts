import { t } from "@cadrega/i18n";
import { personEnvironment } from "../../shared/src/person-environment";
import { SessionMcp } from "./session-mcp";
import { codexPermissionConfig, codexTurnPermissions } from "./permissions";
import { attachmentText } from "./input";
import { codexImages, skippedImagesText } from "./images";
import {
  TurnEmitter,
  ProviderInterrupted,
  SteerUnavailable,
  type Adapter,
  type ProviderContext,
  type ResolvedAttachment,
  type SessionLostRecovery,
  type VoiceStart,
  sessionLostAsker,
  sessionLostText,
  turnWords,
} from "./types";
import type { RpcMessage } from "./json-rpc";
import { CodexNormalizer } from "./codex-normalizer";
import { CodexSession } from "./codex-session";
import { codexFailure, ProviderFailure } from "./failure";
import { codexContext } from "./context";
/** Text with every path, plus the images Codex can decode as `localImage`. */
async function codexInput(text: string, attachments: ResolvedAttachment[]) {
  const { paths, skipped } = await codexImages(attachments);
  return [
    {
      type: "text",
      text: text + attachmentText({ attachments }) + skippedImagesText(skipped),
      text_elements: [],
    },
    ...paths.map((path) => ({ type: "localImage", path })),
  ];
}
/**
 * Splits a turn's prompt into the Cadrega-authored bridge prefix (to inject
 * via `thread/inject_items` so the native thread keeps the person's own words
 * clean) and the person's text, plus the inline fallback identical to prepending.
 */
function codexBridgeSplit(
  c: Pick<ProviderContext, "text" | "bridgePrefix">,
  recovered?: SessionLostRecovery,
): { bridge?: string; prompt: string; fallback: string } {
  const fallback = recovered ? sessionLostText(c, recovered) : c.text;
  const rawPrefix =
    recovered?.textPrefix !== undefined ? recovered.textPrefix : c.bridgePrefix;
  if (!rawPrefix) return { prompt: fallback, fallback };
  if (recovered?.textPrefix === undefined && !c.text.startsWith(rawPrefix)) {
    return { prompt: fallback, fallback };
  }
  const bridge = rawPrefix.trim();
  if (!bridge) return { prompt: fallback, fallback };
  return { bridge, prompt: turnWords(c), fallback };
}
/**
 * One turn of a Codex conversation. The app-server process belongs to a
 * session that may already exist: a turn attaches to it, starts its native
 * turn on the root thread and keeps reading while that parent waits for its
 * children. Native standby turns resume inside the same logical run. Older
 * detached sessions can still attach a continuation to host their child work.
 */

export const codex: Adapter = async (c) => {
  const goalMode = c.modes?.includes("goal") && !c.modes.includes("plan");
  const emitter = new TurnEmitter(c);
  const normalizer = new CodexNormalizer(emitter);
  normalizer.seed(c.agents ?? []);
  // A kept session whose process ended while this turn was prepared: a turn with a prompt
  // goes on with a new one, as Claude's does (2026-11-14).
  let session =
    c.runtime instanceof CodexSession && (!c.runtime.closed || c.continuation)
      ? c.runtime
      : undefined;
  const fresh = !session;
  if (!session) {
    if (c.continuation)
      throw new Error("A continuation turn needs a live Codex session");
    const prepared = await SessionMcp.open(c, c.signal);
    try {
      session = new CodexSession(
        {
          launch: c.codexLaunch,
          cwd: c.cwd,
          env: { ...personEnvironment(), ...c.env } as Record<string, string>,
          model: c.model,
          effort: c.effort,
          fastTier: c.fastTier,
          permissionMode: c.permissionMode ?? "ask",
          instruction: c.instruction + (goalMode
            ? "\nFor the active native Codex thread goal, use update_goal when available to mark it complete once verified. If blocked, report the blocker. Avoid repeating a reply already delivered."
            : ""),
          browser: prepared?.access.browser,
          canvas: prepared?.access.canvas,
          bots: prepared?.access.bots,
          pullRequests: prepared?.access.pullRequests,
          imports: prepared?.access.imports,
          devices: prepared?.access.devices,
          orchestra: prepared?.access.orchestra,
          computers: prepared?.access.computers,
          turn: prepared?.access.turn,
          wallet: c.wallet,
          resume: c.session?.nativeId,
          bot: c.bot,
        },
        prepared?.bridge,
      );
    } catch (error) {
      await prepared?.bridge.close();
      throw error;
    }
  }
  const live = session;
  let turnId = "",
    ended = false;
  let waitingForChildren = false;
  let goalWake: NodeJS.Timeout | undefined;
  let continuing = false;
  let continuation: Promise<void> | undefined;
  /** A message opened a turn over paused agents: the parent still owes their results. */
  let owesContinuation = false;
  const retiredRootTurns = new Set<string>();
  const stoppedAgents = new Set<string>();
  let finish!: (error?: Error) => void;
  const done = new Promise<void>((resolve, reject) => {
    finish = (error) => {
      if (ended) return;
      ended = true;
      error ? reject(error) : resolve();
    };
  });
  // Attach rejection handling immediately while initialization requests are pending.
  void done.catch(() => {});
  const threadIdOf = () => live.threadId;
  let nativePlan = c.modes?.includes("plan");
  const startTurn = async (input: unknown[]) => {
    const model = c.model || live.model;
    const params = {
      threadId: threadIdOf(),
      ...codexTurnPermissions(c.permissionMode),
      ...(c.modes?.includes("plan")
        ? { approvalPolicy: "on-request", approvalsReviewer: "user", sandboxPolicy: { type: "readOnly" } }
        : {}),
      input,
      ...(c.effort ? { effort: c.effort } : {}),
      serviceTierForTurn: c.fastTier ?? "default",
      ...(c.model ? { model: c.model } : {}),
    };
    if (nativePlan && model) {
      try {
        return await live.request("turn/start", {
          ...params,
          collaborationMode: { mode: "plan", settings: {
            model, reasoning_effort: c.effort ?? null, developer_instructions: null,
          } },
        });
      } catch (error) {
        // Retry only on an explicit parameter rejection, never a transport
        // failure where the first request may have already started a turn.
        if (c.signal.aborted || live.closed || !(error instanceof Error) ||
            !/collaboration[_ ]?mode/i.test(error.message) ||
            !/unknown|unsupported|not supported|invalid|experimental|unrecognized/i.test(error.message)) throw error;
        nativePlan = false;
      }
    }
    return live.request("turn/start", params);
  };
  const continueParent = () => {
    if (
      !waitingForChildren ||
      continuing ||
      normalizer.hasActiveChildren ||
      // A continuation sees only the children that spoke in it: the session knows them all.
      (c.continuation && live.liveTasks() > 0) ||
      ended ||
      c.signal.aborted
    )
      return;
    continuing = true;
    owesContinuation = false;
    waitingForChildren = false;
    normalizer.rootWaiting = false;
    if (turnId) retiredRootTurns.add(turnId);
    continuation = startTurn([
      {
        type: "text",
        text:
          "Continue the current task now that the delegated agents have finished. Integrate their results, validate the work, and provide the final response. Do not repeat completed delegation." +
          (stoppedAgents.size
            ? ` The user deliberately stopped these agents: ${[...stoppedAgents].join(", ")}. Do not wait for their final responses or restart them.`
            : ""),
        text_elements: [],
      },
    ])
      .then((result) => {
        if (ended || c.signal.aborted) return;
        turnId = result.turn.id;
        emitter.nativeTurn({ turnId });
        emitter.phase("working");
      })
      .catch((error) =>
        finish(error instanceof Error ? error : new Error(String(error))),
      )
      .finally(() => {
        continuing = false;
        continueParent();
      });
  };
  // Realtime voice (thread/realtime/*, v3 over WebRTC). While it is on the run
  // stays open: the turns the voice hands to Codex land in it, as they come.
  let voiceActive = false;
  let voiceAnswer: { resolve(sdp: string): void; reject(error: Error): void } | null = null;
  /** Spoken items of the realtime session: role and whether they ended. */
  const spoken = new Map<string, { role: "user" | "assistant"; done: boolean }>();
  const realtime = (m: RpcMessage) => {
    const p = m.params ?? {};
    if (p.threadId && p.threadId !== threadIdOf()) return;
    switch (m.method) {
      case "thread/realtime/sdp":
        voiceAnswer?.resolve(String(p.sdp ?? ""));
        voiceAnswer = null;
        c.voiceEvent?.({ type: "active" });
        return;
      case "thread/realtime/error": {
        const message = String(p.message ?? t("core.provider.voice.interrupted"));
        if (voiceAnswer) {
          voiceAnswer.reject(new Error(message));
          voiceAnswer = null;
          return;
        }
        c.voiceEvent?.({ type: "error", message });
        return;
      }
      case "thread/realtime/closed":
        voiceActive = false;
        voiceAnswer?.reject(new Error(String(p.reason ?? t("core.provider.voice.closed"))));
        voiceAnswer = null;
        c.voiceEvent?.({ type: "closed", reason: p.reason ?? undefined });
        // No turn of Codex is running: the call was all this run was waiting for.
        if (!turnId && !waitingForChildren) finish();
        return;
      case "thread/realtime/item/started":
      case "thread/realtime/item/completed": {
        const item = p.item ?? {};
        if (item.type !== "transcriptSegment" || !item.id) return;
        const key = `voice:${item.id}`;
        let s = spoken.get(item.id);
        if (!s) {
          s = { role: item.role === "user" ? "user" : "assistant", done: false };
          spoken.set(item.id, s);
          emitter.start(key, s.role, s.role === "user" ? "You" : "", "", {}, { voice: true });
        }
        if (m.method === "thread/realtime/item/completed" && !s.done) {
          s.done = true;
          const text = String(item.text ?? "").trim();
          if (text) emitter.final(key, text);
          // A sentence takes its place in the timeline where it ends, as in
          // Codex: the work Codex did while it was being said stays above it.
          emitter.update(key, { saidAt: Date.now() });
          emitter.complete(key);
          if (text) c.voiceEvent?.({ type: "transcript", role: s.role, text });
        }
        return;
      }
      case "thread/realtime/item/transcript/delta": {
        const s = spoken.get(String(p.itemId));
        if (s && !s.done && p.delta) emitter.delta(`voice:${p.itemId}`, String(p.delta));
        return;
      }
    }
  };
  const startVoice = async (params: VoiceStart) => {
    if (voiceActive) throw new Error(t("core.provider.voice.alreadyActive"));
    const threadId = threadIdOf();
    if (!threadId || ended) throw new Error(t("core.provider.voice.codexNotReady"));
    voiceActive = true;
    const answer = new Promise<string>((resolve, reject) => {
      voiceAnswer = { resolve, reject };
    });
    const timeout = setTimeout(() => voiceAnswer?.reject(new Error("La chat vocale non ha risposto in tempo")), 20_000);
    try {
      await live.request("thread/realtime/start", {
        threadId,
        outputModality: "audio",
        // A ChatGPT login only accepts v3 over WebRTC (probed with codex 0.159).
        version: "v3",
        transport: { type: "webrtc", sdp: params.sdp },
        ...(params.voice ? { voice: params.voice } : {}),
        ...(params.instructions ? { realtimeStartInstructions: params.instructions } : {}),
      });
      return { sdp: await answer };
    } catch (error) {
      voiceActive = false;
      voiceAnswer = null;
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  };
  const stopVoice = async () => {
    if (!voiceActive || !threadIdOf()) return;
    await live.request("thread/realtime/stop", { threadId: threadIdOf() });
  };
  const sink = (m: RpcMessage) => {
    const p = m.params ?? {};
    if (ended) return;
    if (m.method?.startsWith("thread/realtime/")) {
      realtime(m);
      return;
    }
    const threadId = threadIdOf();
    const child = !!(p.threadId && threadId && p.threadId !== threadId);
    const nativeTurnId = p.turnId ?? p.turn?.id;
    if (!child && nativeTurnId && retiredRootTurns.has(nativeTurnId)) return;
    try {
      if (goalWake && !child && m.method?.startsWith("thread/goal/") && live.goal?.status !== "active") {
        finish();
        return;
      }
      if (!child && m.method === "turn/started") {
        clearTimeout(goalWake);
        goalWake = undefined;
        // Some provider versions wake the parent themselves. That native turn
        // wins over our fallback continuation once it has started.
        if (waitingForChildren && nativeTurnId && nativeTurnId !== turnId) {
          if (turnId) retiredRootTurns.add(turnId);
          waitingForChildren = false;
          normalizer.rootWaiting = false;
          emitter.phase("working");
        }
        turnId = p.turn?.id ?? turnId;
        if (turnId) emitter.nativeTurn({ turnId });
      }
      if (
        m.method === "thread/tokenUsage/updated" &&
        threadId &&
        p.threadId === threadId &&
        turnId &&
        p.turnId === turnId
      ) {
        const measurement = codexContext(p.tokenUsage);
        if (measurement) emitter.observeContext(measurement);
      }
      normalizer.accept(
        m,
        child && live.stopRequested(p.threadId, nativeTurnId),
      );
      if (!child && m.method === "turn/aborted") {
        if (continuing) return;
        if (
          !c.signal.aborted &&
          (normalizer.hasActiveChildren ||
            normalizer.rootWaiting ||
            waitingForChildren)
        ) {
          waitingForChildren = true;
          emitter.phase("waiting_for_agents");
          continueParent();
        } else if (voiceActive && !c.signal.aborted) turnId = "";
        else finish(new ProviderInterrupted("Codex aborted the turn"));
        return;
      }
      if (!child && m.method === "turn/cancelled") {
        if (voiceActive && !c.signal.aborted) {
          turnId = "";
          return;
        }
        finish(new ProviderInterrupted("Codex cancelled the turn"));
        return;
      }
      if (!child && m.method === "turn/completed") {
        if (
          p.turn?.status === "completed" &&
          !c.signal.aborted &&
          (normalizer.hasActiveChildren ||
            waitingForChildren ||
            owesContinuation)
        ) {
          // A final standby reply ends a native turn, not the user's task.
          // Keep the same normalizer/lanes until the parent integrates results.
          waitingForChildren = true;
          emitter.phase("waiting_for_agents");
          continueParent();
          return;
        }
        const completedTurnId = p.turn?.id ?? turnId;
        if (completedTurnId)
          emitter.nativeTurn(
            { turnId: completedTurnId },
            p.turn?.status === "completed"
              ? { kind: "codex-turn", id: completedTurnId }
              : undefined,
          );
        // A live goal can span several native turns. Codex wakes its own
        // next turn after the reply, including the final status check.
        if (goalMode && live.goal?.status === "active" && p.turn?.status === "completed" && !c.signal.aborted) {
          turnId = "";
          // A CLI which does not wake the parent must not strand an active
          // timer after the process is released. Leave that goal resumable.
          goalWake = setTimeout(() => {
            if (ended || c.signal.aborted || live.goal?.status !== "active") return finish();
            void live.setGoal({ status: "paused" }).then(() => finish(), finish);
          }, 5000);
          return;
        }
        // The voice is still on: this was one of the turns it handed to Codex.
        if (voiceActive && !c.signal.aborted) {
          if (p.turn?.status === "failed") {
            const key = `voice-turn-failed:${completedTurnId}`;
            emitter.start(key, "notice", "Turn failed", p.turn.error?.message ?? "Codex turn failed", {}, {});
            emitter.complete(key, true);
          }
          turnId = "";
          return;
        }
        finish(
          p.turn?.status === "failed"
            ? new ProviderFailure(
                codexFailure(
                  p.turn.error ?? normalizer.terminalError,
                  live.limits.values(),
                  Date.now(),
                  // What the session signs in with, as its app-server said at its start.
                  live.credential,
                ),
                // Codex forks at a failed turn exactly (thread/fork, 0.160).
                completedTurnId
                  ? { kind: "codex-turn", id: completedTurnId }
                  : undefined,
              )
            : p.turn?.status === "interrupted"
              ? new ProviderInterrupted("Codex interrupted the turn")
              : undefined,
        );
        return;
      }
      continueParent();
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  };
  let killTimer: NodeJS.Timeout | undefined;
  let unregisterGoal: (() => void) | undefined;
  let unregisterSteer: (() => void) | undefined;
  let unregisterControl: (() => void) | undefined;
  let unregisterVoice: (() => void) | undefined;
  const abort = () => {
    void stopVoice().catch(() => {});
    live.abortRequests();
    if (threadIdOf() && turnId)
      void live
        .request("turn/interrupt", { threadId: threadIdOf(), turnId })
        .catch(() => {});
    // The turn ends within a moment either way; the session's fate is the core's.
    killTimer = setTimeout(
      () => finish(new ProviderInterrupted("Turn interrupted")),
      2000,
    );
  };
  c.signal.addEventListener("abort", abort, { once: true });
  let outcome: "completed" | "failed" | "interrupted" = "failed";
  let kept = false;
  /** The core's word on a resume lost for good: the fresh thread's turn carries its text. */
  let recovered: SessionLostRecovery | undefined;
  const previousExit = live.onExit;
  live.onExit = (error) => {
    previousExit?.(error);
    finish(error ?? new Error("Codex exited"));
  };
  live.onFailure = (error) => finish(error);
  // A notification read past its limit is dropped and the turn goes on (json-rpc.ts): the chat says
  // which, since what it carried (an item's end, an image) will not show.
  const previousOversized = live.onOversized;
  let oversized = 0;
  live.onOversized = (frame) => {
    const key = `oversized:${++oversized}`;
    const size = (bytes: number) => `${(bytes / 1_000_000).toFixed(1).replace(".", ",")} MB`;
    emitter.start(key, "notice", "Messaggio di Codex troppo grande",
      t("core.provider.codex.frameSkipped", {
        size: size(frame.bytes),
        method: frame.method ? ` (${frame.method})` : "",
        limit: size(frame.limit),
      }));
    emitter.complete(key, true);
  };
  try {
    c.signal.throwIfAborted();
    if (fresh) {
      // A thread lost for good (an answer too large to read, a thread Codex no longer has) goes on
      // fresh only with the core's word, which says so on the chat, binds the new thread as the next
      // generation and may give the turn a new bridge (types.ts `sessionLost`, `sessionUnreadable`).
      const ask = sessionLostAsker(c);
      const started = await live.start(undefined, (detail) => (recovered = ask(detail))?.instruction);
      // Older CLIs may silently ignore unknown fields. Never claim native Auto
      // without its acknowledgement, and never fall back to full access.
      if (
        c.permissionMode === "auto" &&
        started.approvalsReviewer !== "auto_review"
      )
        throw new Error(
          "Codex did not enable native auto review. Update the CLI or select Richiedi approvazione.",
        );
      const expected = codexPermissionConfig(c.permissionMode);
      if (
        (started.approvalsReviewer &&
          started.approvalsReviewer !== expected.approvalsReviewer) ||
        (started.approvalPolicy &&
          started.approvalPolicy !== expected.approvalPolicy) ||
        (started.sandbox?.type &&
          started.sandbox.type !==
            (expected.sandbox === "danger-full-access"
              ? "dangerFullAccess"
              : "workspaceWrite"))
      )
        throw new Error(
          "Codex did not apply the selected permission policy. The turn was not started.",
        );
    }
    const threadId = threadIdOf();
    c.permissionsReady?.(c.permissionMode ?? "ask");
    normalizer.setRoot(threadId);
    // The model of this turn: each turn/start carries it, and a session started on another
    // runs this turn on it (2026-11-17: a turn on Astra was reported as the session's Sol).
    emitter.session(threadId, c.model || live.model);
    emitter.nativeTurn({ threadId });
    c.signal.throwIfAborted();
    // The session's own turn after a Stop: the parent waits on its children, and integrates
    // their results once they are done. Codex does not wake it by itself (codex-cli 0.160,
    // 2026-11-14: a child that ended after the parent's interrupt sent only a
    // subAgentActivity row), where Claude's CLI does: without this the turn ended with the
    // child's words alone, and a started chat had no answer of its own for its starter.
    if (c.continuation) waitingForChildren = true;
    // A thread/resume may replay the previous goal. Its objective and
    // status must never override the new request while turn/start is pending.
    let activating = goalMode && !c.continuation;
    live.attach(sink, { ...c, goalUpdated: goal => {
      if (!activating) c.goalUpdated?.(goal);
    } });
    if (live.closed) throw live.exited ?? new Error("Codex session is closed");
    unregisterVoice = c.registerVoice?.({
      start: startVoice,
      stop: stopVoice,
      async text(text) {
        if (!voiceActive) throw new Error(t("core.provider.voice.notActive"));
        await live.request("thread/realtime/appendText", { threadId: threadIdOf(), text });
      },
      async effort(effort) {
        await live.request("thread/settings/update", { threadId: threadIdOf(), effort });
      },
    });
    if (c.voice) {
      // A run that hosts the voice from its start: no prompt, only the call.
      const { sdp } = await startVoice(c.voice);
      c.voiceEvent?.({ type: "sdp", sdp });
    } else if (!c.continuation && c.text === "/compact" && !c.attachments?.length) {
      // The app-server starts its own turn and reports turn/started, compaction
      // items and turn/completed through the same stream as a normal prompt.
      await live.request("thread/compact/start", { threadId });
    } else if (!c.continuation) {
      const split = codexBridgeSplit(c, recovered);
      let prompt = split.fallback;
      if (split.bridge) {
        try {
          // Inject the session bridge into model-visible history before `turn/start`
          // with `role: "user"` (same privilege tier as inline text, never elevating
          // quoted turns to `developer`). On any CLI refusal, fall back silently inline.
          await live.request("thread/inject_items", {
            threadId,
            items: [
              {
                type: "message",
                role: "user",
                content: [{ type: "input_text", text: split.bridge }],
              },
            ],
          });
          prompt = split.prompt;
        } catch (error) {
          if (c.signal.aborted || live.closed) throw error;
        }
        c.signal.throwIfAborted();
      }
      if (goalMode && c.replaceGoal && !live.replaced) await live.clearGoal();
      const input = await codexInput(prompt, c.attachments ?? []);
      c.signal.throwIfAborted();
      const result = await startTurn(input);
      turnId = result.turn.id;
      emitter.nativeTurn({ turnId });
      // 0.177.1 auto-starts an idle thread on goal activation. Bind the goal
      // to the explicit turn so attachments, effort and sandbox apply once.
      if (goalMode && !c.signal.aborted) {
        const objective = c.goalObjective ? c.goalObjective() : split.prompt;
        if (objective) {
          try {
            activating = false;
            await live.setGoal({ objective, status: "active" });
          } catch (error) {
            // CLIs predating native goals run under Cadrega's goal lifecycle.
            if ((error as { code?: number })?.code !== -32601) throw error;
          }
        }
      }
    } else continueParent();
    unregisterGoal = c.registerGoalControl?.(live);
    unregisterSteer = c.registerSteer?.(async (input) => {
      if (continuing) await continuation;
      if (ended || c.signal.aborted || !turnId)
        throw new SteerUnavailable(
          "Codex has no active root turn accepting input",
          ended && !c.signal.aborted,
        );
      // A parent paused on its agents has no turn to steer: the message opens
      // the next one, and the agents go on behind it.
      const content = waitingForChildren
        ? await codexInput(input.text, input.attachments)
        : undefined;
      if (ended || c.signal.aborted)
        throw new SteerUnavailable(
          "Codex stopped before the message could be delivered",
          ended && !c.signal.aborted,
        );
      if (content && waitingForChildren && !continuing) {
        const retired = turnId,
          rootWaiting = normalizer.rootWaiting;
        continuing = true;
        waitingForChildren = false;
        normalizer.rootWaiting = false;
        retiredRootTurns.add(retired);
        const opening = startTurn(content);
        continuation = opening.then(
          () => {},
          () => {},
        );
        try {
          const result = await opening;
          if (ended || c.signal.aborted)
            throw new Error("Codex stopped while the message was being delivered");
          turnId = result.turn.id;
          owesContinuation = true;
          emitter.nativeTurn({ turnId });
          emitter.phase("working");
          return { delivery: "provider" };
        } catch (error) {
          retiredRootTurns.delete(retired);
          waitingForChildren = true;
          normalizer.rootWaiting = rootWaiting;
          throw error;
        } finally {
          continuing = false;
        }
      }
      const expectedTurnId = turnId;
      const response = await live.request("turn/steer", {
        threadId,
        expectedTurnId,
        clientUserMessageId: input.id,
        input: await codexInput(input.text, input.attachments),
      });
      if (
        (response.turnId ?? response.turn?.id ?? expectedTurnId) !==
        expectedTurnId
      )
        throw new Error(
          "Codex acknowledged a different turn; steering delivery is unconfirmed",
        );
      return { delivery: "provider" };
    });
    unregisterControl = c.registerExecutionControl?.(async (native) => {
      if (ended || !native.threadId) return false;
      const turn =
        normalizer.childTurn(native.threadId) ??
        live.childTurn(native.threadId);
      if (!turn) return false;
      stoppedAgents.add(native.threadId);
      try {
        await live.stopTask(native.threadId, turn);
      } catch (error) {
        stoppedAgents.delete(native.threadId);
        throw error;
      }
      // Interrupting a child via app-server does not deliver a collaboration
      // message to its parent. Otherwise native wait can keep waiting forever
      // for the deliberately stopped child, even after its process has exited.
      if (
        !ended &&
        !c.signal.aborted &&
        !waitingForChildren &&
        !continuing &&
        turnId
      ) {
        const text = `The user stopped delegated agent ${native.threadId}. Its interrupt request was acknowledged. Do not wait for a final response from this stopped activation or restart it. Continue waiting for any other agents that are still working, then finish the current task with the available results.`;
        await live.request("turn/steer", {
          threadId,
          expectedTurnId: turnId,
          input: [{ type: "text", text, text_elements: [] }],
        });
        const key = `agent-stop:${native.threadId}:${turn}`;
        emitter.start(
          key,
          "notice",
          "Agente interrotto",
          "Arresto comunicato al coordinatore.",
          {},
          {},
        );
        emitter.complete(key);
      }
      return true;
    });
    if (c.signal.aborted) abort();
    await done;
    outcome = "completed";
  } catch (error) {
    if (error instanceof ProviderInterrupted) outcome = "interrupted";
    throw error;
  } finally {
    live.detach();
    live.onExit = previousExit;
    live.onFailure = undefined;
    live.onOversized = previousOversized;
    live.abortRequests();
    await Promise.allSettled([...live.approvalTasks]);
    unregisterSteer?.();
    unregisterGoal?.();
    unregisterControl?.();
    unregisterVoice?.();
    if (voiceActive) {
      await stopVoice().catch(() => {});
      voiceActive = false;
      c.voiceEvent?.({ type: "closed", reason: "run-ended" });
    }
    c.signal.removeEventListener("abort", abort);
    clearTimeout(goalWake);
    if (killTimer) clearTimeout(killTimer);
    // Children still at work belong to the session, not to this turn: the core
    // keeps the session and opens a turn when they speak again.
    const activeThreads = new Set(
      normalizer.activeThreads.filter((t) => live.isLive(t)),
    );
    // After a Stop too: the person's Stop ends the parent's turn, not its children, as
    // Claude's does (docs/queue.md); a stop through Orchestra ends the session in the core
    // (`endSession`). Before, the first Stop always closed the session, children and all
    // (the independent review of 14 November 2026).
    kept =
      !live.closed &&
      activeThreads.size > 0 &&
      !!c.keepRuntime &&
      outcome !== "failed";
    await emitter.flushMedia();
    emitter.seal(
      c.signal.aborted ? "interrupted" : outcome,
      kept
        ? (item) =>
            item.detail.activity?.kind === "agent" &&
            !!item.native?.agentThreadId &&
            activeThreads.has(item.native.agentThreadId)
        : undefined,
    );
    if (kept) c.keepRuntime!(live);
    else await live.close();
  }
};
