import { MspError } from "@muse-code/sdk";
import type {
  ApprovalRequestParams,
  UserInputRequestParams,
} from "@muse-code/sdk/dist/src/msp";
import { answerValues, type PermissionOption } from "@cadrega/contracts";
import {
  type Adapter,
  ProviderInterrupted,
  type SessionLostDetail,
  SteerUnavailable,
  TurnEmitter,
  sessionLostAsker,
  sessionLostContext,
} from "./types";
import { MetaSession } from "./meta-session";
import { MetaNormalizer } from "./meta-normalizer";
import { metaInput } from "./meta-protocol";
import { nativeQuestions } from "./questions";
import { metaFailure, ProviderFailure } from "./failure";


export function metaApprovalOptions(
  p: ApprovalRequestParams,
): PermissionOption[] {
  return p.availableChoices.flatMap((choice) => {
    const allow = [
      "approved",
      "approvedForSession",
      "approvedPolicyAmendment",
    ].includes(choice.decision);
    if (
      !allow &&
      !["denied", "deniedPolicyAmendment", "abort"].includes(choice.decision)
    )
      return [];
    const scope =
      choice.scope === "localPersistent"
        ? "persistent"
        : choice.scope === "session"
          ? "session"
          : choice.scope === "once"
            ? "once"
            : null;
    return scope
      ? [
          {
            id: choice.choiceId,
            label: choice.label,
            allow,
            scope,
            ...(choice.rulePreview ? { description: choice.rulePreview } : {}),
          },
        ]
      : [];
  });
}
export function metaAnswers(
  p: UserInputRequestParams,
  answers: import("@cadrega/contracts").Answers = {},
) {
  return p.questions.map((q) => {
    const values = answerValues(answers[q.id]);
    const offered = new Set(q.options.map((o) => o.label));
    const selected = values.filter((v) => offered.has(v));
    const freeText = values.filter((v) => !offered.has(v)).join("\n");
    return {
      questionId: q.id,
      ...(q.selection.mode === "multiple"
        ? { selectedLabels: selected }
        : selected[0]
          ? { selectedLabel: selected[0] }
          : {}),
      ...(freeText ? { freeText } : {}),
    };
  });
}
/**
 * Whether `session/resume` failed because Muse no longer has the session (types.ts `sessionLost`):
 * only the structured `MspError` kind `sessionNotFound`, never another error or message guesswork.
 */
export function metaSessionLost(error: unknown): SessionLostDetail | undefined {
  if (!(error instanceof MspError) || error.kind !== "sessionNotFound")
    return undefined;
  return { reason: "not_found", method: "session/resume", said: error.message };
}

export const meta: Adapter = async (c) => {
  c.signal.throwIfAborted();
  let live =
    c.runtime instanceof MetaSession ? c.runtime : new MetaSession(c);
  const emit = new TurnEmitter(c);
  /** The turn's one question about a session Muse no longer has (types.ts `sessionLost`), and the core's answer. */
  const ask = sessionLostAsker(c);
  let turn = c;
  let normalizer: MetaNormalizer;
  let expectedTurn = c.continuation ? live.activeTurnId : null;
  let accepting = false;
  let waitingForAgents = false;
  let outcome: "completed" | "failed" | "interrupted" = "failed";
  let resolve!: (p: Record<string, any>) => void, reject!: (e: Error) => void;
  const completion = new Promise<Record<string, any>>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  void completion.catch(() => {});
  const decisions = new Map<
    string,
    { stage: string; controller: AbortController; prompt: Record<string, any> }
  >();
  const pending = new Set<Promise<void>>();
  const unregister: (() => void)[] = [];
  let cancellation: Promise<unknown> | undefined;
  const abort = () => {
    accepting = false;
    for (const d of decisions.values()) d.controller.abort();
    cancellation = live.sessionId
      ? live
          .command("turn/cancel", {
            sessionId: live.sessionId,
            ...(expectedTurn ? { turnId: expectedTurn } : {}),
          })
          .catch(() => {})
      : Promise.resolve();
    reject(new ProviderInterrupted("Meta Code turn interrupted"));
  };
  c.signal.addEventListener("abort", abort, { once: true });
  live.onFailure = reject;
  function decision(method: string, p: Record<string, any>) {
    const id = p.approvalId ?? p.userInputId;
    if (!id) return;
    if (method === "approval/resolved" || method === "userInput/settled") {
      decisions.get(id)?.controller.abort();
      decisions.delete(id);
      return;
    }
    if (!accepting || c.signal.aborted) return;
    p = { ...decisions.get(id)?.prompt, ...p };
    const stage = JSON.stringify(p.currentRequirementId ?? id);
    if (decisions.get(id)?.stage === stage) return;
    decisions.get(id)?.controller.abort();
    const controller = new AbortController();
    decisions.set(id, { stage, controller, prompt: p });
    if (decisions.size > 64) {
      reject(new Error("Meta Code exceeded 64 pending requests"));
      return;
    }
    const work = (async () => {
      const native = {
        sessionId: p.sessionId,
        threadId: p.subagentOrigin?.childSessionId ?? p.sessionId,
        itemId: p.itemId,
      };
      if (method === "userInput/requested") {
        const prompt = p as UserInputRequestParams;
        const questions = nativeQuestions(
          prompt.questions.map((q) => ({
            ...q,
            multiSelect: q.selection.mode === "multiple",
          })),
        );
        const answer = await c.approve(
          {
            title: "Meta Code question",
            detail: questions.map((q) => q.question).join("\n"),
            questions,
            native,
          },
          controller.signal,
        );
        if (controller.signal.aborted || c.signal.aborted) return;
        await live.command(
          answer.allow ? "userInput/answer" : "userInput/cancel",
          {
            sessionId: p.sessionId,
            userInputId: id,
            ...(answer.allow
              ? { answers: metaAnswers(prompt, answer.answers) }
              : { reason: "User declined the question" }),
          },
        );
      } else {
        const prompt = p as ApprovalRequestParams;
        const options = metaApprovalOptions(prompt);
        if (!options.length)
          throw new Error("Meta Code offered no supported approval choices");
        const automatic =
          c.permissionMode === "fullAccess" &&
          [
            "shell",
            "fileAccess",
            "network",
            "unixSocket",
            "process",
            "tool",
          ].includes(p.subject?.kind)
            ? options.find((o) => o.allow && o.scope === "once")
            : undefined;
        const answer = automatic
          ? { allow: true, optionId: automatic.id }
          : await c.approve(
              {
                title: `Meta Code: ${p.toolName ?? p.subject?.kind ?? "permission"}`,
                detail: p.rawArgs ?? JSON.stringify(p.subject),
                options,
                native,
              },
              controller.signal,
            );
        if (controller.signal.aborted || c.signal.aborted) return;
        const choice =
          options.find((o) => o.id === answer.optionId) ??
          options.find((o) => o.allow === answer.allow && o.scope === "once");
        if (!choice || choice.allow !== answer.allow)
          throw new Error("Meta Code approval choice was not offered");
        await live.command("approval/decide", {
          sessionId: p.sessionId,
          approvalId: id,
          choiceId: choice.id,
          requirementId: prompt.currentRequirementId,
        });
      }
    })()
      .catch((e) => {
        // The host settled it while the card was up, as it does with a tool's second
        // requirement: nothing is left to decide, and the turn goes on.
        if (/already resolved/i.test(String(e?.message))) return;
        if (!controller.signal.aborted && !c.signal.aborted) reject(e);
      })
      .finally(() => pending.delete(work));
    pending.add(work);
  }
  try {
    if (!live.host) {
      try {
        await live.open();
      } catch (error) {
        // Only a session Muse no longer has, before anything was emitted, and only with the core's word.
        const detail =
          c.session?.nativeId && !c.continuation && !c.signal.aborted
            ? metaSessionLost(error)
            : undefined;
        const recovered = detail ? ask(detail) : undefined;
        if (!recovered) throw error;
        live.onFailure = undefined;
        await live.close();
        c.signal.throwIfAborted();
        turn = sessionLostContext(c, recovered);
        live = new MetaSession(turn);
        live.onFailure = reject;
        await live.open();
      }
    }
    c.signal.throwIfAborted();
    emit.session(live.sessionId, live.model);
    normalizer = new MetaNormalizer(emit, live.sessionId, live.model, c.agents);
    for (const child of live.children.values())
      normalizer.child(child, child.item.status === "inProgress");
    accepting = true;
    await live.attach(turn, (event) => {
      const p = event.params;
      if (!p) return;
      if (p.item?.childSessionId) {
        const child = live.children.get(p.item.childSessionId);
        if (child) normalizer.child(child);
      }
      normalizer.event(event);
      if (
        [
          "approval/requested",
          "approval/updated",
          "approval/resolved",
          "userInput/requested",
          "userInput/settled",
        ].includes(event.method)
      )
        decision(event.method, p);
      if (p.sessionId !== live.sessionId) return;
      if (event.method === "turn/started") {
        if (waitingForAgents) {
          waitingForAgents = false;
          emit.phase("working");
        }
        expectedTurn = p.turnId;
        emit.nativeTurn({
          sessionId: live.sessionId,
          threadId: live.sessionId,
          turnId: p.turnId,
        });
      }
      if (event.method === "turn/completed" && p.turnId === expectedTurn) {
        if (p.terminal === "completed" && live.liveTasks()) {
          waitingForAgents = true;
          emit.phase("waiting_for_agents");
        } else resolve(p);
      }
      if (waitingForAgents && !live.activeTurnId && !live.liveTasks())
        resolve({ terminal: "completed" });
      if (c.continuation && !live.activeTurnId && !live.liveTasks())
        resolve({ terminal: "completed" });
    });
    c.permissionsReady?.(c.permissionMode ?? "ask");
    const permission = c.registerPermissionControl?.(async () => false);
    if (permission) unregister.push(permission);
    const execution = c.registerExecutionControl?.(async (n) => {
      const id = n.taskId ?? n.threadId;
      if (!id) return false;
      await live.stopTask(id);
      return true;
    });
    if (execution) unregister.push(execution);
    const steer = c.registerSteer?.(async (input) => {
      if (!accepting || !expectedTurn)
        throw new SteerUnavailable(
          "Meta Code has finished accepting input",
          !accepting && !c.signal.aborted,
        );
      try {
        // A parent paused on its agents has no turn to steer: the message opens
        // the next one, and the agents go on behind it.
        if (waitingForAgents && !live.activeTurnId) {
          const started = await live.command("turn/start", {
            sessionId: live.sessionId,
            input: await metaInput(input),
            displayText: input.text,
            ...(c.effort ? { reasoningEffort: c.effort } : {}),
          });
          if (
            !started.startedNewTurn ||
            started.disposition !== "started" ||
            typeof started.turnId !== "string"
          )
            throw new SteerUnavailable("Meta Code did not start the next turn");
          return { delivery: "provider" };
        }
        if (live.activeTurnId !== expectedTurn)
          throw new SteerUnavailable(
            "Meta Code has finished accepting input",
            !c.signal.aborted,
          );
        const result = await live.command("turn/steer", {
          sessionId: live.sessionId,
          expectedTurnId: expectedTurn,
          input: await metaInput(input),
          ...(c.effort ? { reasoningEffort: c.effort } : {}),
        });
        if (result.turnId !== expectedTurn || result.status !== "accepted")
          throw new Error("Meta Code did not acknowledge the steer");
      } catch (e) {
        if (
          e instanceof MspError &&
          ["commandRejected", "backpressured"].includes(e.kind)
        )
          throw new SteerUnavailable(e.message);
        throw e;
      }
      return { delivery: "provider" };
    });
    if (steer) unregister.push(steer);
    if (!c.continuation) {
      const started = await live.command("turn/start", {
        sessionId: live.sessionId,
        input: await metaInput(turn, turn.instruction),
        displayText: turn.text,
        ...(c.effort ? { reasoningEffort: c.effort } : {}),
      });
      if (
        !started.startedNewTurn ||
        started.disposition !== "started" ||
        typeof started.turnId !== "string"
      )
        throw new Error("Meta Code did not start the requested turn");
      expectedTurn = started.turnId;
      emit.nativeTurn({
        sessionId: live.sessionId,
        threadId: live.sessionId,
        turnId: expectedTurn,
      });
    } else if (!live.activeTurnId && !live.liveTasks())
      resolve({ terminal: "completed" });
    const result = await completion;
    await live.flush();
    if (c.signal.aborted || result.terminal === "cancelled")
      throw new ProviderInterrupted("Meta Code turn interrupted");
    // Muse's terminal error refusing the account, by its `kind` only (failure.ts `metaFailure`).
    const refused = result.terminal !== "completed" ? metaFailure(result.error) : undefined;
    if (refused) throw new ProviderFailure(refused);
    if (result.terminal !== "completed")
      throw new Error(
        result.error?.message ??
          result.reason ??
          `Meta Code turn ended: ${result.terminal}`,
      );
    if (result.turnId)
      emit.nativeTurn(
        {
          sessionId: live.sessionId,
          threadId: live.sessionId,
          turnId: result.turnId,
        },
        { kind: "meta-turn", id: result.turnId },
      );
    normalizer.finish();
    outcome = "completed";
  } catch (e) {
    outcome =
      c.signal.aborted || e instanceof ProviderInterrupted
        ? "interrupted"
        : "failed";
    if (outcome === "interrupted")
      throw new ProviderInterrupted("Meta Code turn interrupted");
    throw e;
  } finally {
    accepting = false;
    for (const d of decisions.values()) d.controller.abort();
    unregister.forEach((fn) => fn());
    c.signal.removeEventListener("abort", abort);
    if (cancellation) await cancellation;
    live.detach();
    live.onFailure = undefined;
    const keep =
      outcome === "completed" &&
      !live.closed &&
      (live.liveTasks() > 0 || live.pendingActivity()) &&
      !!c.keepRuntime;
    await emit.flushMedia();
    emit.seal(
      outcome,
      keep
        ? (item) =>
            !!item.detail.activity?.taskId &&
            [...live.tasks.values()].some(
              (t) =>
                t.item.subagentId === item.detail.activity?.taskId ||
                t.item.itemId === item.detail.activity?.taskId,
            )
        : undefined,
    );
    if (keep) c.keepRuntime!(live);
    else await live.close();
  }
};
