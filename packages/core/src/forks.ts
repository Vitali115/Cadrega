import { causeCode } from "../../persistence/src/start-words";
import { instanceId } from "@cadrega/contracts";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type {
  Conversation,
  Event,
  ForkOperation,
  ForkMode,
  ForkProviderSeed,
  Session,
  Turn,
} from "@cadrega/contracts";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { Workspace } from "../../workspace/src/client";
/** One step of a fork's history copy: what another request may wait behind it. */
const HISTORY_STEP_MS = 250;
/**
 * A fork's title: its source's without the suffixes forks before it added, then
 * "(fork)" for a family's first and "(fork N)" for the others, as ChatGPT names
 * them. Forks of forks used to pile "(fork) (fork) …" up.
 */
export function forkTitle(source: string, forks: number): string {
  const title = source.replace(/(?: \(fork(?: \d+)?\))+$/, "");
  return `${title} (fork${forks > 0 ? ` ${forks + 1}` : ""})`;
}
/**
 * What one fork asks beyond the usual, for the copies a fork of a chat brings
 * along of the chats it started (docs/orchestra.md): its conversation as it is
 * to be, its native sessions later, and who is told it is listed.
 */
export interface ForkExtra {
  /** The new conversation from the one a fork would have: a copy keeps its original's title and takes its place in the fork's tree. */
  conversation?(draft: Conversation): Conversation;
  /**
   * It stops once its history and files are ready; another create with the
   * same request id prepares the native sessions. A fork of a chat with eight
   * started chats must not wait for eight native forks.
   */
  nativeLater?: boolean;
  /** Told instead of the service's `ready`: a copy is no row of the sidebar, and needs no reset of every window. */
  ready?(conversation: Conversation): void;
  /** What the fork does with the chats its source started, kept with a new operation (a retry keeps the first). */
  orchestra?: "copy" | "leave";
  /**
   * The copies a fork brings along and their native sessions: a lane of their
   * own, outside the two operations at once that the person and the agents
   * share. Orchestra makes them one at a time; they never take another's place
   * nor fail for want of one.
   */
  lane?: "copies";
  /** The fork's chat, when the caller already knows it (a listed copy resumed): the door holds it from the reservation. */
  fork?: string;
}
/**
 * A fork command beyond what the fork service makes: what its caller adds to the one operation.
 * The service knows none of it, only that it belongs to that operation (docs/notch.md, «A fork's
 * outcome»).
 */
export interface ForkCommand {
  /** What the operation needs from its caller (Orchestra's choice for the source's chats): asked once admitted. */
  extra?(): Promise<ForkExtra>;
  /** The command's finalisation once the fork is made (Orchestra's own step): part of the same operation. */
  finish?(op: ForkOperation): Promise<void>;
  /**
   * Told once, where the operation settles, or where the door refused the request: whether it
   * succeeded, and the fork it made when it made one. Awaited before anyone hears the outcome.
   */
  settled?(outcome: { ok: boolean; fork?: string }): Promise<void>;
}
/**
 * A fork this request made and could not finish: its own chat (`fork`), for where its card is.
 * Carried by the failure of this request, never found again by its id (docs/notch.md).
 */
export class ForkFailure extends Error {
  /** The failure it carries, by its bounded code (an OS, SQLite or Node code, else its class): what
   * an agent is told of it (`caught`), never its message. The failure itself is its `cause`. */
  readonly code: string;
  constructor(
    message: string,
    readonly fork: string,
    inner?: unknown,
  ) {
    super(message, inner === undefined ? undefined : { cause: inner });
    this.name = "ForkFailure";
    this.code = causeCode(inner ?? this);
  }
}

export class Forks {
  /**
   * Operations at work, each the whole command, with the identity of the request that began it
   * (its source chat, turn and mode): only the same request may share it (`create`). `copy`: of the
   * copies' lane, which the limit of two at once does not count. `started`: it began to copy.
   * `tells`: its command is told its outcome (`ForkCommand.settled`): a public command, never the
   * copies' lane. `fork`: the fork's chat, once the operation knows it. `cancel`: ends an
   * admission that has not begun (`stop`).
   */
  private pending = new Map<string, { source: string; turnId: string; mode: ForkMode; copy: boolean; tells: boolean; started: boolean; fork?: string; cancel(): void; work: Promise<ForkOperation> }>();
  /** Stopping (`stop`): no public command is admitted, and none admitted begins to copy. */
  private closing = false;
  /** Closed (`close`): nothing at all, the copies' lane included. */
  private closed = false;
  constructor(
    private storage: AsyncPersistence,
    private workspace: Workspace,
    private options: {
      root: string;
      native(seed: ForkProviderSeed, cwd: string): Promise<string>;
      persist(event: Event): Promise<void>;
      ready(conversation: Conversation): void;
      /** How many forks the family of `root` has, archived ones too: the next one's number. */
      familySize?(root: string): number;
      /**
       * The fork's model, and a copy's: what the source ran on at that turn, never a moving
       * value such as "default" (docs/settings.md › «Modello della chat»). The turn's own otherwise.
       */
      model?(turn: Turn, source: Conversation): Promise<string>;
    },
  ) {}
  /**
   * The one door of a fork (docs/notch.md, «A fork's outcome»), in this order and before anything
   * waits: closed, the same request joins its operation, another identity with the id is refused,
   * the limit of two at once, admission. Whoever reserves an id first holds it. The operation it
   * admits is the whole command: `command.extra` asked, the fork made, `command.finish`, and
   * `command.settled` told once where it settles.
   */
  create(
    source: Conversation,
    turnId: string,
    requestId: string,
    mode: ForkMode = "worktree",
    extra: ForkExtra = {},
    command: ForkCommand = {},
  ): Promise<ForkOperation> {
    // Every road out of this door for a public command (one with `settled`) is told its outcome
    // once: refused here (`refuse`), joined to an operation that tells one, or admitted (`run`).
    if (this.closed || (this.closing && !extra.lane)) return this.refuse(command, new Error("Cadrega is shutting down"));
    const running = this.pending.get(requestId);
    if (running) {
      // Shared only by the same request: another chat, turn or mode with this id is refused, and
      // never receives this operation's outcome.
      if (running.source !== source.id || running.turnId !== turnId || running.mode !== mode)
        return this.refuse(command, new Error("Fork request identity reused for a different source"));
      // A command that is told its outcome joins only an operation that tells one: the copies'
      // lane (Orchestra's own preparation) tells none, so the person's «Riprendi» of a copy it
      // holds is refused, with its own outcome, naming that copy.
      if (command.settled && !running.tells)
        return this.refuse(command, new Error("This copy is being prepared by Orchestra: try again in a moment"), running.fork);
      return running.work;
    }
    if (!extra.lane && [...this.pending.values()].filter((p) => !p.copy).length >= 2)
      return this.refuse(command, new Error("Two fork operations are already being prepared"));
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => reject(new Error("Cadrega is shutting down"));
    });
    void cancelled.catch(() => {});
    const entry: { source: string; turnId: string; mode: ForkMode; copy: boolean; tells: boolean; started: boolean; fork?: string; cancel(): void; work: Promise<ForkOperation> } = {
      source: source.id,
      turnId,
      mode,
      copy: !!extra.lane,
      tells: !!command.settled,
      started: false,
      ...(extra.fork ? { fork: extra.fork } : {}),
      cancel,
      work: undefined as unknown as Promise<ForkOperation>,
    };
    entry.work = this.run(source, turnId, requestId, mode, extra, command, entry, cancelled).finally(() => {
      if (this.pending.get(requestId) === entry) this.pending.delete(requestId);
    });
    this.pending.set(requestId, entry);
    return entry.work;
  }
  /** A request the door refused: its own outcome, told once, and no operation; `fork`, the one it asked about. */
  private async refuse(command: ForkCommand, error: Error, fork?: string): Promise<never> {
    await command.settled?.({ ok: false, ...(fork ? { fork } : {}) }).catch(() => {});
    throw error;
  }
  /** The one operation: the caller's choice, the fork made, the caller's finalisation, its outcome told. */
  private async run(
    source: Conversation,
    turnId: string,
    id: string,
    mode: ForkMode,
    extra: ForkExtra,
    command: ForkCommand,
    entry: { started: boolean; copy: boolean; fork?: string },
    cancelled: Promise<never>,
  ): Promise<ForkOperation> {
    let made: string | undefined;
    try {
      const asked = command.extra ? { ...extra, ...(await Promise.race([command.extra(), cancelled])) } : extra;
      // Admitted, not begun: a close meanwhile ends it here, and nothing is copied after it.
      if (this.closed || (this.closing && !entry.copy)) throw new Error("Cadrega is shutting down");
      entry.started = true;
      const op = await this.execute(source, turnId, id, mode, asked, (fork) => (entry.fork = fork));
      made = op.conversation.id;
      await command.finish?.(op);
      await command.settled?.({ ok: true, fork: made }).catch(() => {});
      return op;
    } catch (error) {
      // The fork it made, when it made one: the failure names it, or the finalisation failed after it.
      const fork = error instanceof ForkFailure ? error.fork : made;
      await command.settled?.({ ok: false, ...(fork ? { fork } : {}) }).catch(() => {});
      throw error;
    }
  }
  private async execute(
    source: Conversation,
    turnId: string,
    id: string,
    mode: ForkMode,
    extra: ForkExtra = {},
    /** Told the fork's chat as soon as the operation knows it. */
    known?: (fork: string) => void,
  ): Promise<ForkOperation> {
    const ready = extra.ready ?? this.options.ready;
    let op = await this.storage.forkOperation(id);
    if (
      op &&
      (op.sourceConversationId !== source.id ||
        op.sourceTurnId !== turnId ||
        (op.mode ?? "worktree") !== mode)
    )
      throw new Error("Fork request identity reused for a different source");
    if (op) known?.(op.conversation.id);
    if (op?.phase === "ready") return op;
    if (!op) {
      const point = await this.storage.forkPoint(source.id, turnId, mode);
      const model = (await this.options.model?.(point.turn, source)) ?? point.turn.selection.model;
      const worktree =
        mode === "current" ? source.cwd : join(this.options.root, id);
      const root = source.forkRoot ?? source.id;
      op = {
        id,
        sourceConversationId: source.id,
        sourceTurnId: turnId,
        cutoff: point.turn.endSeq!,
        checkpoint: point.checkpoint,
        mode,
        branch: mode === "worktree" ? `cadrega/fork-${id}` : null,
        worktree,
        phase: "preparing",
        seeds: point.seeds,
        ...(point.handoffs?.length ? { handoffs: point.handoffs } : {}),
        updatedAt: Date.now(),
        conversation: {
          // A fork starts with no record of its source's fork commands: that record is the source's.
          ...withoutForkOutcome(source),
          id: randomUUID(),
          title: forkTitle(source.title, this.options.familySize?.(root) ?? 0),
          forkOf: source.id,
          forkRoot: root,
          cwd:
            mode === "current"
              ? source.cwd
              : join(worktree, point.checkpoint!.environment.relativeCwd),
          ...point.turn.selection,
          model,
          providerInstanceId: point.turn.selection.providerInstanceId,
          state: "idle",
          runId: null,
          canSteer: false,
          runningProvider: undefined,
          runningProviderInstanceId: undefined,
          runningPermissionMode: undefined,
          resume: undefined,
          // The turn plan is of a run of the source's: the fork's first run starts with none (docs/piano-di-turno.md).
          plan: undefined,
          forkOperationId: id,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
      };
      if (extra.conversation)
        op = { ...op, conversation: extra.conversation(op.conversation) };
      if (extra.orchestra) op = { ...op, orchestra: { mode: extra.orchestra } };
      await this.save(op);
      known?.(op.conversation.id);
    }
    try {
      // Both operations are idempotent. A crash never causes restoration over user edits.
      // The journal is copied in short steps: the chats in use keep reading and
      // writing in between, and no request waits behind a long copy. The fork
      // is listed after the first one, with its progress.
      op = await this.storage.forkHistory(op, HISTORY_STEP_MS);
      ready(op.conversation);
      while (op.phase === "preparing") {
        const through = op.history?.through;
        op = await this.storage.forkHistory(op, HISTORY_STEP_MS);
        if (op.phase === "preparing" && op.history?.through === through)
          throw new Error("The fork's history copy did not advance");
      }
      if ((op.mode ?? "worktree") === "worktree") {
        if (!op.checkpoint || !op.branch)
          throw new Error("Missing historical worktree checkpoint");
        await this.workspace.restore(
          op.checkpoint,
          op.worktree,
          op.branch,
          op.id,
        );
      }
      op = { ...op, phase: "workspace_ready", error: undefined };
      await this.save(op);
      if (extra.nativeLater) return op;
      for (let i = 0; i < op.seeds.length; i++) {
        const seed = op.seeds[i]!;
        if (op.handoffs?.includes(instanceId(seed))) continue;
        if (seed.nativeId) continue;
        const nativeId = await this.options.native(seed, op.conversation.cwd);
        op = {
          ...op,
          seeds: op.seeds.map((s, index) =>
            index === i ? { ...s, nativeId } : s,
          ),
        };
        await this.save(op);
      }
      op = { ...op, phase: "native_ready" };
      await this.save(op);
      for (const seed of op.seeds) {
        if (op.handoffs?.includes(instanceId(seed))) continue;
        const current = await this.storage.session(
          op.conversation.id,
          seed.provider,
          op.conversation.cwd,
          instanceId(seed),
        );
        if (current) {
          if (current.nativeId !== seed.nativeId)
            throw new Error("Fork session identity conflict");
          continue;
        }
        const session: Session = {
          bindingId: randomUUID(),
          conversationId: op.conversation.id,
          provider: seed.provider,
          providerInstanceId: instanceId(seed),
          workspace: op.conversation.cwd,
          generation: 1,
          nativeId: seed.nativeId!,
          runtimeSignature: `${seed.provider}:native-fork`,
          model: null,
          // The native transcript holds the chat through the cut: the session bridge counts as missed
          // only the turns after it (session-bridge.ts), so a native fork's first turn has none.
          lastTurnEndSeq: op.cutoff,
          legacy: false,
        };
        await this.options.persist({
          type: "session.bound",
          conversationId: op.conversation.id,
          session,
        });
      }
      op = { ...op, phase: "ready", error: undefined };
      await this.save(op);
      ready(op.conversation);
      return op;
    } catch (error) {
      op = {
        ...op,
        phase: "failed",
        error: error instanceof Error ? error.message : String(error),
      };
      await this.save(op);
      throw new ForkFailure(op.error!, op.conversation.id, error);
    }
  }
  /**
   * The door closes to public commands at once: none more is admitted; an admission that has not
   * begun to copy is cancelled; one that copies or finalises is awaited. The copies' lane stays
   * open for the finalisations still at work (`close` shuts it).
   */
  async stop() {
    this.closing = true;
    for (const entry of this.pending.values()) if (!entry.started && !entry.copy) entry.cancel();
    await Promise.allSettled([...this.pending.values()].map((p) => p.work));
  }
  /** Shut, the copies' lane too: nothing is admitted or begins after this returns. */
  async close() {
    this.closing = true;
    this.closed = true;
    for (const entry of this.pending.values()) if (!entry.started) entry.cancel();
    await Promise.allSettled([...this.pending.values()].map((p) => p.work));
  }
  private save(operation: ForkOperation) {
    // The copy's cursor is the copy's: the journal keeps the one it committed
    // last, which a reply lost on the way would otherwise roll back.
    const { history: _history, ...rest } = operation;
    return this.options.persist({
      type: "fork.updated",
      conversationId: operation.conversation.id,
      operation: { ...rest, updatedAt: Date.now() },
    });
  }
}

/**
 * A chat without what is its own alone: a new chat made from it starts with no fork outcome, no
 * launch (the recoverable creation that made the source names the source, wire 4) and no residual
 * work of the source's turns.
 */
function withoutForkOutcome(c: Conversation): Conversation {
  // A fork never copies its source's routines: two chats would wake for the same slot (docs/routine.md).
  const { forkOutcome: _theirs, launch: _launch, backgroundTurnId: _work, routines: _routines, ...rest } = c;
  return rest;
}
