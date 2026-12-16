import { personEnvironment } from "../../shared/src/person-environment";
import { SessionMcp } from "./session-mcp";
import { claudePermissionConfig } from "./permissions";
import { claudePrompt } from "./input";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  TurnEmitter,
  SteerUnavailable,
  ProviderInterrupted,
  sessionLostAsker,
  sessionLostContext,
  type Adapter,
  type ProviderContext,
  type SessionLostDetail,
  type SessionLostRecovery,
} from "./types";
import { ClaudeNormalizer } from "./claude-normalizer";
import { claudeContext, ContextSampler } from "./context";
import { ClaudeSession } from "./claude-session";
import { claudeEnvironment } from "./claude-instance";
import { claudeCredential } from "./failure";
/**
 * Claude's own words for a session it no longer has (`--resume` of an id whose JSONL is gone: the
 * project folder renamed, another account's config dir). Tried on 13 Dec 2026 with the pinned SDK
 * 0.3.321 (CLI 2.1.321) and an empty CLAUDE_CONFIG_DIR: before any other frame, a `result` with
 * `subtype: "error_during_execution"`, `is_error: true`, `num_turns: 0` and
 * `errors: ["No conversation found with session ID: <id>"]`, then the query throws «Claude Code
 * returned an error result: No conversation found with session ID: <id>». An older CLI that only
 * printed it on stderr and exited 1 is read through the SDK's «… stderr: …» tail.
 */
const CLAUDE_NOT_FOUND = /\bNo conversation found with session ID\b/;
/**
 * A resume Claude no longer has (types.ts `SessionLostDetail`), from its error `result` frame or the
 * error its process ended with. Undefined for anything else: auth, network, limits, a model.
 */
export function claudeSessionLost(evidence: unknown): SessionLostDetail | undefined {
  let words: string[] = [];
  if (evidence instanceof Error) words = [evidence.message];
  else if (evidence && typeof evidence === "object") {
    const frame = evidence as { type?: unknown; is_error?: unknown; subtype?: unknown; errors?: unknown; result?: unknown };
    if (frame.type !== "result" || (frame.is_error !== true && !String(frame.subtype ?? "").startsWith("error"))) return undefined;
    words = [
      ...(Array.isArray(frame.errors) ? frame.errors.filter((e): e is string => typeof e === "string") : []),
      ...(typeof frame.result === "string" ? [frame.result] : []),
    ];
  }
  const said = words.find((text) => CLAUDE_NOT_FOUND.test(text));
  return said === undefined ? undefined : { reason: "not_found", method: "sdk.resume", said: said.slice(said.search(CLAUDE_NOT_FOUND)) };
}
/** The first try of a turn met a session Claude no longer has, and the core agreed to a fresh one. */
class ClaudeSessionLost extends Error {
  constructor(readonly recovery: SessionLostRecovery) {
    super("Claude no longer has the session this turn was to resume");
  }
}
/**
 * One turn of a Claude conversation. The CLI process belongs to a session that
 * may already exist: a turn attaches to it, sends its prompt through the open
 * input, and keeps reading through parent results while agents or background
 * work remain live. A paused parent and its children share one logical run.
 * Detached work and buffered frames still belong to the reusable session.
 * A session Claude no longer has (`claudeSessionLost`), met before the model
 * said anything, goes on in a fresh process with the core's word (types.ts
 * `sessionLost`): once, and never again in the same turn.
 */
export const claude: Adapter = async (c) => {
  try {
    await claudeTurn(c, sessionLostAsker(c));
  } catch (error) {
    if (!(error instanceof ClaudeSessionLost)) throw error;
    await claudeTurn(sessionLostContext(c, error.recovery));
  }
};
async function claudeTurn(
  c: ProviderContext,
  lost?: (detail: SessionLostDetail) => SessionLostRecovery | undefined,
): Promise<void> {
  const emit = new TurnEmitter(c);
  // What a refusal of the account needs is what the session signs in with, ascertained: the
  // profile Cadrega launched, or what the default profile's CLI reported (failure.ts `claudeCredential`).
  const normalizer = new ClaudeNormalizer(emit, (keySource) => claudeCredential(c.claudeLaunch, session?.account, keySource));
  normalizer.seed(c.agents ?? []);
  const plan = c.modes?.includes("plan") ?? false;
  const initialMode = plan ? "ask" : c.permissionMode ?? "ask";
  const input = c.continuation ? undefined : await claudePrompt(c);
  c.signal.throwIfAborted();
  // A kept session whose process ended while this turn was prepared: a turn with a prompt
  // goes on with a new one (2026-11-14: «Claude session is closed»). A continuation has
  // nothing to go on with without it.
  let session =
    c.runtime instanceof ClaudeSession && (!c.runtime.closed || c.continuation)
      ? c.runtime
      : undefined;
  const fresh = !session;
  if (!session) {
    if (input === undefined)
      throw new Error("A continuation turn needs a live Claude session");
    // A job's session is an ordinary chat's; its memory lives in a folder of its own the core made (never the person's auto memory): none, no start.
    if (c.job && !c.job.memory) throw new Error("This job has no memory folder of its own on this Computer: its Claude session does not start, so that it never reads or writes the owner's memory.");
    c.signal.throwIfAborted();
    const prepared = await SessionMcp.open(c, c.signal);
    try {
      session = await ClaudeSession.open(
        {
          cwd: c.cwd,
          env: claudeEnvironment(c.claudeLaunch, { ...personEnvironment(), ...c.env }) as Record<string, string>,
          accountKey: c.claudeLaunch?.home ? c.claudeLaunch.key : undefined,
          launch: c.claudeLaunch,
          model: c.model,
          effort: c.effort,
          fastTier: c.fastTier,
          permissionMode: initialMode,
          plan,
          instruction: c.instruction,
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
          ...(c.job?.memory ? { job: { memory: c.job.memory } } : {}),
          attachmentsRoot: c.attachmentsRoot,
        },
        input,
        prepared?.bridge,
      );
    } catch (error) {
      await prepared?.bridge.close();
      throw error;
    }
    void session.start();
  } else {
    session.mcp?.attach(c, c.signal);
    if (input !== undefined) await session.send(input);
  }
  const live = session;
  normalizer.limits = () => live.limits.values();
  let initialized = !fresh;
  let outcome: "completed" | "failed" | "interrupted" = "failed";
  let fatal: Error | undefined;
  let waitingForAgents = false;
  /**
   * Messages steered into this run, by the uuid the CLI reports them with
   * (`command_lifecycle`: queued → started → completed, or cancelled). A
   * message still queued when the parent ends starts the next native turn:
   * the run stays open for it. Old CLIs send no lifecycle: nothing waits.
   */
  const steered = new Map<
    string,
    {
      id: string;
      started: boolean;
      prompt: () => ReturnType<typeof claudePrompt>;
      /**
       * We are cancelling this copy: to withdraw the message, or to send it
       * again at once. The CLI may report the cancel before it answers it.
       */
      closing?: "withdraw" | "replace" | "drop";
    }
  >();
  // Known from system/init (`msg_lifecycle_v1`) or from the first frame,
  // which can come before init.
  let lifecycle = false;
  /**
   * A resumed session told the outcome of tasks an earlier process ran (a
   * restart, a closed session). Claude Code 0.3.321 then closes an empty turn
   * of its own (a `result` with `num_turns` 0, no model call) and only after
   * it answers the prompt, in the next turn: seen on 2026-11-14, when that
   * empty result ended the person's turn in three seconds and the answer was
   * left to a continuation turn.
   */
  let lostReported = false;
  let resultsSeen = false;
  /**
   * The session this turn was to resume is gone and the core agreed to a fresh one
   * (`claudeSessionLost`): this try ends without a word, and the turn starts again.
   */
  let recovered: SessionLostRecovery | undefined;
  /** A frame of the turn reached the model's side: past this, a lost session is the turn's failure. */
  let spoke = false;
  /** Only the try that resumes a session, for its own prompt, before anything was said. */
  const mayRecover = () =>
    !!lost && fresh && !!c.session && input !== undefined && !spoke && !c.signal.aborted && emit.items.size === 0;
  let waitingForInput = false;
  /** The run waits for a steered message: if the CLI says nothing more, it ends. */
  let inputWatch: ReturnType<typeof setTimeout> | undefined;
  /** A Stop waits for the stopped turn's last frames, for so long. */
  let stopWatch: ReturnType<typeof setTimeout> | undefined;
  /** And for the interrupt's ack no longer than this. */
  let stopCap: ReturnType<typeof setTimeout> | undefined;
  let finish!: () => void;
  const ended = new Promise<void>((resolve) => (finish = resolve));
  // A user Stop interrupts the turn. The process goes only when nothing of
  // this session still runs behind the turn.
  const abort = () => {
    // Messages still in the CLI's queue would start a turn after the Stop:
    // they go back to Cadrega's queue first.
    void dropQueued().finally(() => {
      if (live.liveTasks() > 0 && !live.closed) {
        const atWork =
          !normalizer.resultSeen && !waitingForAgents && !waitingForInput;
        // A parent paused on its work has no turn to interrupt: the run ends
        // now, the work goes on, and its report takes the chat up. Seen on
        // 2026-11-14 with Claude Code 0.3.321: the CLI did not acknowledge the
        // interrupt while a sub-agent's tool ran (57 s, until the tool ended),
        // and the Stop held the turn open all that time.
        if (!atWork) return finish();
        // A turn at work answers after the interrupt's own ack: its last words
        // and an error result. They are this run's: gone by then, they would
        // open a turn of their own, and it would fail. An ack that does not
        // come within 10 s does not hold the Stop either.
        stopCap = setTimeout(() => finish(), 10_000);
        void live.q
          .interrupt()
          .catch(() => void live.close())
          .finally(() => {
            if (!live.closed) stopWatch = setTimeout(() => finish(), 3000);
            else finish();
          });
      } else void live.close();
    });
  };
  c.signal.addEventListener("abort", abort, { once: true });
  if (c.signal.aborted) abort();
  /** The parent has answered and nothing keeps this run open for it. */
  const turnOver = () =>
    normalizer.resultSeen && !waitingForInput && !waitingForAgents;
  const unregisterPermission = c.registerPermissionControl?.(async (mode) => {
    // Bypass capability is opted into only when the user starts a full-access run.
    // Do not launch every manual/Auto session with the dangerous opt-in flag.
    if (
      plan ||
      !initialized ||
      turnOver() ||
      live.closed ||
      (mode === "fullAccess" && live.mode !== "fullAccess")
    )
      return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        live.q.setPermissionMode(claudePermissionConfig(mode).permissionMode),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new Error("Permission change acknowledgement timed out")),
            15000,
          );
        }),
      ]);
    } catch (error) {
      // An unconfirmed control change must not leave an apparently safer run alive.
      void live.close();
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
    return !turnOver() && !live.closed;
  });
  const sampler = new ContextSampler(
    () => live.q.getContextUsage(),
    () => emit.contextEpoch,
    (raw) => {
      const measurement = claudeContext(raw);
      if (measurement) emit.observeContext(measurement);
    },
  );
  const unregisterContext = c.registerContextReader?.(() =>
    sampler.sample(true),
  );
  const unregisterControl = c.registerExecutionControl?.(async (native) => {
    if (!native.taskId || live.closed) return false;
    await live.stopTask(native.taskId);
    return true;
  });
  const unregisterSteer = c.registerSteer?.(async (steer) => {
    // While the run waits for a steered message, more can join it. A parent
    // paused on background work takes one as its next turn at once, and the
    // work goes on behind it: a silent shell sends no frame that would say so.
    const closedToInput = () => turnOver() || c.signal.aborted || live.closed;
    if (closedToInput())
      throw new SteerUnavailable(
        "Claude has finished accepting live input",
        !c.signal.aborted && !live.closed,
      );
    const content = await claudePrompt({
      ...c,
      text: steer.text,
      attachments: steer.attachments,
    });
    if (closedToInput())
      throw new SteerUnavailable(
        "Claude finished while the attachments were being prepared",
        !c.signal.aborted && !live.closed,
      );
    steered.set(steer.id, {
      id: steer.id,
      started: false,
      prompt: () =>
        claudePrompt({ ...c, text: steer.text, attachments: steer.attachments }),
    });
    await live.send(content, steer.id);
    return { delivery: "input_channel", ...(lifecycle ? { awaiting: true } : {}) };
  });
  // In the SDK since 0.3.3xx, not yet in its declared Query type. An answer
  // that never comes counts as "not cancelled".
  const cancelQueued = (uuid: string) =>
    Promise.race([
      (
        live.q as unknown as {
          cancelAsyncMessage(uuid: string): Promise<boolean>;
        }
      ).cancelAsyncMessage(uuid),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 5000)),
    ]).catch(() => false);
  /**
   * The run ends (Stop, failure, closed process) with steered messages the
   * model never took: taken back from the CLI and reported dropped, so the
   * core returns them to the queue. One the CLI already took was read.
   */
  const dropQueued = async () => {
    if (!lifecycle) return;
    for (const [uuid, entry] of [...steered]) {
      if (entry.started || entry.closing) continue;
      entry.closing = "drop";
      if (!live.closed && !(await cancelQueued(uuid))) {
        entry.closing = undefined;
        if (steered.delete(uuid)) c.inputState?.(entry.id, "seen", Date.now());
        continue;
      }
      if (steered.delete(uuid)) c.inputState?.(entry.id, "dropped", Date.now());
    }
  };
  /** The queued copy of a steered message, by the steer's own id. */
  const queuedCopy = (id: string) =>
    [...steered].find(([, s]) => s.id === id && !s.started)?.[0];
  const unregisterInput = c.registerInputControl?.({
    withdraw: async (id) => {
      const uuid = queuedCopy(id);
      if (!uuid || live.closed) return false;
      const entry = steered.get(uuid)!;
      entry.closing = "withdraw";
      if (!(await cancelQueued(uuid))) {
        entry.closing = undefined;
        return false;
      }
      // Unless its cancelled lifecycle already said so.
      if (steered.delete(uuid)) c.inputState?.(id, "withdrawn", Date.now());
      return true;
    },
    now: async (id) => {
      const uuid = queuedCopy(id);
      if (!uuid || live.closed || c.signal.aborted) return false;
      const entry = steered.get(uuid)!;
      // The queued copy closes as cancelled, maybe before this answer: the
      // message is not withdrawn, the copy sent "now" takes over.
      entry.closing = "replace";
      if (!(await cancelQueued(uuid))) {
        entry.closing = undefined;
        return false;
      }
      steered.delete(uuid);
      const copy = crypto.randomUUID();
      steered.set(copy, { ...entry, started: false, closing: undefined });
      await live.send(await entry.prompt(), copy, "now");
      return true;
    },
  });
  const sink = (raw: SDKMessage) => {
    try {
      const frame = raw as unknown as {
        type: string;
        command_uuid?: string;
        state?: string;
      };
      if (frame.type === "command_lifecycle") {
        lifecycle = true;
        const entry = frame.command_uuid
          ? steered.get(frame.command_uuid)
          : undefined;
        if (!entry) return;
        if (frame.state === "queued") {
          // Sent before the CLI said it reports input: it waits, cancellable.
          if (!entry.started) c.inputState?.(entry.id, "queued", Date.now());
        } else if (frame.state === "started") {
          if (!entry.started) {
            entry.started = true;
            c.inputState?.(entry.id, "seen", Date.now());
          }
          // The paused parent took it: it works again from here, before its
          // first word.
          if (waitingForAgents) {
            waitingForAgents = false;
            normalizer.continue();
            emit.phase("working");
          }
        } else if (frame.state === "completed") {
          steered.delete(frame.command_uuid!);
          // Folded into a batch, it can complete without its own start.
          if (!entry.started) c.inputState?.(entry.id, "seen", Date.now());
        } else {
          // cancelled, discarded, refused: it never reached the model.
          steered.delete(frame.command_uuid!);
          if (!entry.started && entry.closing !== "replace")
            c.inputState?.(
              entry.id,
              entry.closing === "withdraw" ? "withdrawn" : "dropped",
              Date.now(),
            );
        }
        return;
      }
      if (c.signal.aborted) {
        // The answer to the Stop: the run is over, it did not fail. The CLI's
        // "[Request interrupted by user]" is its note, not the person's words.
        if (raw.type === "result") {
          live.detach();
          finish();
          return;
        }
        if (raw.type === "user") return;
      }
      if (waitingForInput) {
        clearTimeout(inputWatch);
        normalizer.continue();
        waitingForInput = false;
      }
      if (waitingForAgents) {
        normalizer.continue();
        if (
          ((raw.type === "assistant" || raw.type === "stream_event") &&
            !raw.parent_tool_use_id) ||
          (raw.type === "system" && raw.subtype === "init")
        ) {
          // The parent's next turn starts: by itself, or with what it was sent.
          waitingForAgents = false;
          emit.phase("working");
        }
      }
      if (raw.type === "result" && mayRecover()) {
        // The CLI's answer to a resume it cannot make, before init: never the person's turn.
        const detail = claudeSessionLost(raw);
        recovered = detail ? lost!(detail) : undefined;
        if (recovered) {
          live.detach();
          finish();
          return;
        }
      }
      // A system frame other than init (a hook, a task) says nothing of the session; init and the rest do.
      if (!(raw.type === "system" && raw.subtype !== "init")) spoke = true;
      if (
        fresh &&
        input !== undefined &&
        !resultsSeen &&
        raw.type === "system" &&
        raw.subtype === "task_notification"
      )
        lostReported = true;
      normalizer.accept(raw);
      if (raw.type === "system" && raw.subtype === "init") {
        const nativeMode = (raw as { permissionMode?: string }).permissionMode;
        if (
          nativeMode &&
          nativeMode !== claudePermissionConfig(initialMode, plan).permissionMode
        )
          throw new Error(
            `Claude selected an unexpected permission mode: ${nativeMode}`,
          );
        if (initialMode === "auto" && nativeMode !== "auto")
          throw new Error(
            "Claude did not enable Auto for this model/account. Select Manuale or update Claude Code.",
          );
        initialized = true;
        if (
          (raw as { capabilities?: string[] }).capabilities?.includes(
            "msg_lifecycle_v1",
          )
        )
          lifecycle = true;
        c.permissionsReady?.(initialMode);
      }
      if (raw.type === "result") {
        const first = !resultsSeen;
        resultsSeen = true;
        // The CLI starts its next turn at once with input it has not reached:
        // the same run hosts it; if nothing comes, the run ends. `prompt`: what
        // it has not reached is the turn's own prompt, which only this run
        // carries: if it never comes, the turn did not answer, and says so.
        // Before, it ended completed with nothing, its message lost in silence
        // (the independent review of 14 November 2026).
        const holdForNextTurn = (prompt = false) => {
          waitingForInput = true;
          inputWatch = setTimeout(() => {
            if (!waitingForInput) return;
            waitingForInput = false;
            if (prompt) {
              emit.start(
                "unanswered",
                "notice",
                "Nessuna risposta",
                "Claude ha riportato il lavoro in background che si era perso, poi non ha risposto al messaggio. Il messaggio resta: Riprendi lo manda di nuovo.",
              );
              emit.complete("unanswered");
              fatal = new ProviderInterrupted(
                "Claude did not answer the prompt after reporting its lost tasks",
              );
            }
            void dropQueued().finally(() => {
              live.detach();
              finish();
            });
          }, 20_000);
          void sampler.sample(true);
        };
        if (
          !c.signal.aborted &&
          first &&
          lostReported &&
          (raw as { num_turns?: number }).num_turns === 0
        ) {
          // The empty turn after the lost tasks' outcome: the prompt is next.
          holdForNextTurn(true);
          return;
        }
        if (
          !c.signal.aborted &&
          lifecycle &&
          [...steered.values()].some((s) => !s.started)
        ) {
          // A steered message the parent did not reach; it goes back to the
          // queue if the next turn does not come.
          holdForNextTurn();
          return;
        }
        if (!c.signal.aborted && live.liveTasks() > 0) {
          // The SDK stopped the parent, not its background work. Keep one
          // logical run and keep consuming the children's events in order.
          waitingForAgents = true;
          emit.phase("waiting_for_agents");
          void sampler.sample(true);
          return;
        }
        // From here the frames are the session's, not this turn's.
        live.detach();
        if (!c.signal.aborted) void sampler.sample(true).finally(finish);
        else finish();
        return;
      }
      if (
        (raw.type === "system" &&
          ["init", "compact_boundary"].includes(raw.subtype)) ||
        (raw.type === "assistant" && !raw.parent_tool_use_id)
      )
        void sampler.sample();
    } catch (error) {
      fatal = error instanceof Error ? error : new Error(String(error));
      finish();
    }
  };
  const exited = () => finish();
  const previousExit = live.onExit;
  live.onExit = (error) => {
    previousExit?.(error);
    exited();
  };
  let kept = false;
  try {
    /** An older CLI says it only on stderr and exits: the SDK's error carries its tail. */
    const lostOnExit = () => {
      if (recovered || fatal || normalizer.resultSeen || !mayRecover() || !live.exited) return;
      const detail = claudeSessionLost(live.exited);
      recovered = detail ? lost!(detail) : undefined;
    };
    live.attach(sink, c);
    if (live.closed) {
      lostOnExit();
      if (recovered) throw new ClaudeSessionLost(recovered);
      throw live.exited ?? new Error("Claude session is closed");
    }
    await ended;
    lostOnExit();
    if (recovered) throw new ClaudeSessionLost(recovered);
    if (fatal) {
      if (fatal instanceof ProviderInterrupted) outcome = "interrupted";
      throw fatal;
    }
    if (!normalizer.resultSeen && !c.signal.aborted)
      throw new Error(
        live.exited?.message ?? "Claude stream ended without a result",
      );
    outcome = c.signal.aborted ? "interrupted" : "completed";
  } finally {
    clearTimeout(inputWatch);
    clearTimeout(stopWatch);
    clearTimeout(stopCap);
    live.detach();
    await dropQueued();
    live.onExit = previousExit;
    unregisterPermission?.();
    unregisterSteer?.();
    unregisterInput?.();
    unregisterControl?.();
    unregisterContext?.();
    sampler.stop();
    await Promise.allSettled([...live.approvalTasks]);
    c.signal.removeEventListener("abort", abort);
    // Agents still running belong to the session, not to this turn: the
    // core keeps the session and opens a turn when it speaks again.
    kept =
      !fatal &&
      !live.closed &&
      (live.liveTasks() > 0 || live.pendingActivity()) &&
      !!c.keepRuntime &&
      outcome !== "failed";
    await emit.flushMedia();
    emit.seal(
      c.signal.aborted ? "interrupted" : outcome,
      kept
        ? (item) =>
            !!item.detail.activity?.taskId &&
            live.isLive(item.detail.activity.taskId)
        : undefined,
    );
    if (kept) c.keepRuntime!(live);
    else await live.close();
  }
}
