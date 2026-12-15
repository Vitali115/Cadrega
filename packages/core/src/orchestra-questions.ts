/**
 * Live questions of started chats, passed on to their starter's agent without doubles
 * (02-orchestra-scale-and-multidevice.md §6.4).
 *
 * One record per `(childId, childRunId, requestId)`, indexed by chat:
 *
 *     pending ──begin──▶ sending ──confirmed──▶ acknowledged
 *        ▲                  │
 *        └──refused/failed──┘          any of them ──close──▶ closed
 *
 * - A forward is an attempt with its own guard (`current()`, `signal`): the host checks it right
 *   before `run.steer` and before `openTurn`, so an answer of the person, a close, a cancel or a
 *   new request that came during the await stops it there.
 * - `told` is `acknowledged`: set only when the provider confirmed the words reached the model,
 *   never before the await. `wake(parent)` only frees waiters: it is no delivery.
 * - A question a wait returned is the same receipt (`delivered`): a concurrent forward is shut out.
 * - Closing a question cancels only the wake made for it (`forwardHeld` included); one already
 *   delivered gets no new wake, and an answer to it is refused as stale.
 * - Permissions are the person's: tracked so their row shows them, never forwarded, never answered
 *   by an agent.
 *
 * The per-turn limits, the opt-in and the anti-repetition stay with `mayAnswer` (orchestra.ts).
 */

export type AskKind = "question" | "permission";
export type LiveState = "pending" | "sending" | "acknowledged" | "closed";
export type CloseReason = "answered" | "human" | "cancelled" | "replaced" | "dropped" | "expired";
export interface LiveKey {
  childId: string;
  childRunId: string;
  requestId: string;
}
export interface LiveQuestion extends LiveKey {
  parentId: string;
  kind: AskKind;
  state: LiveState;
  /** When it was asked. */
  at: number;
  /** The attempt in flight or last made: a guard of an older one is no longer current. */
  attempt: number;
  /** How it reached the starter's agent, once acknowledged. */
  via?: "forward" | "wait";
  /** The wake made for it (a held forward, a turn to open): the only one its close cancels. */
  wake?: string;
  /** A turn's end or a change of capacity came during the attempt: look again at its release. */
  recheck?: boolean;
  closed?: CloseReason;
  /** Whatever the caller keeps with it (the questions, their print). */
  data?: unknown;
}
/** One forward in flight. */
export interface ForwardAttempt {
  readonly key: Readonly<LiveKey>;
  readonly parentId: string;
  readonly id: number;
  /** Still the forward to make: checked right before `run.steer` and `openTurn`. */
  current(): boolean;
  /** Aborted when the attempt stops being current: a host may hand it to whatever it awaits. */
  readonly signal: AbortSignal;
}
export type SettleResult =
  /** The model has it: told. */
  | "acknowledged"
  /** Not delivered: pending again; try at the next change of capacity or turn end. */
  | "pending"
  /** Not delivered, and the turn ended or capacity changed meanwhile: try again now. */
  | "retry"
  /** The attempt was no longer current (closed, answered, delivered by a wait): nothing changes. */
  | "stale";
export type AnswerTarget =
  | { ok: true; question: LiveQuestion }
  | {
      ok: false;
      code: "no_question" | "ambiguous" | "closed" | "permission";
      /** Open request ids of the chat, at most five, when ambiguous. */
      open?: string[];
      message: string;
    };

const keyOf = (k: LiveKey) => `${k.childId}\u0000${k.childRunId}\u0000${k.requestId}`;
const open = (q: LiveQuestion) => q.state !== "closed";

export class LiveQuestions {
  private readonly all = new Map<string, LiveQuestion>();
  private readonly byChat = new Map<string, Set<string>>();
  private readonly controllers = new Map<string, AbortController>();
  private serial = 0;
  constructor(private readonly now: () => number = Date.now) {}

  /**
   * A started chat asks. The same request again is the same record; a request of a newer run of
   * the chat closes those of its older runs (`replaced`), whose wakes are given back to cancel.
   */
  ask(input: LiveKey & { parentId: string; kind: AskKind; at?: number; data?: unknown }): {
    question: LiveQuestion;
    fresh: boolean;
    cancelWakes: string[];
  } {
    const existing = this.all.get(keyOf(input));
    if (existing) return { question: existing, fresh: false, cancelWakes: [] };
    const cancelWakes: string[] = [];
    for (const old of this.ofChat(input.childId))
      if (open(old) && old.childRunId !== input.childRunId) {
        const wake = this.closeOne(old, "replaced");
        if (wake) cancelWakes.push(wake);
      }
    const question: LiveQuestion = {
      childId: input.childId,
      childRunId: input.childRunId,
      requestId: input.requestId,
      parentId: input.parentId,
      kind: input.kind,
      state: "pending",
      at: input.at ?? this.now(),
      attempt: 0,
      ...(input.data !== undefined ? { data: input.data } : {}),
    };
    const key = keyOf(question);
    this.all.set(key, question);
    const chat = this.byChat.get(question.childId) ?? new Set<string>();
    chat.add(key);
    this.byChat.set(question.childId, chat);
    return { question, fresh: true, cancelWakes };
  }

  /**
   * Starts a forward of a pending question: never a permission, never two at once, never one
   * already delivered or closed.
   */
  begin(key: LiveKey): ForwardAttempt | undefined {
    const q = this.all.get(keyOf(key));
    if (!q || q.kind !== "question" || q.state !== "pending") return undefined;
    q.state = "sending";
    q.attempt = ++this.serial;
    q.recheck = false;
    const id = q.attempt;
    const controller = new AbortController();
    this.controllers.get(keyOf(q))?.abort();
    this.controllers.set(keyOf(q), controller);
    return {
      key: { childId: q.childId, childRunId: q.childRunId, requestId: q.requestId },
      parentId: q.parentId,
      id,
      current: () => {
        const now = this.all.get(keyOf(key));
        return !!now && now.state === "sending" && now.attempt === id;
      },
      signal: controller.signal,
    };
  }

  /** The end of a forward: told only on the provider's confirmation. */
  settle(attempt: ForwardAttempt, outcome: "confirmed" | "refused" | "failed"): SettleResult {
    const q = this.all.get(keyOf(attempt.key));
    if (!q || q.state !== "sending" || q.attempt !== attempt.id) return "stale";
    this.controllers.delete(keyOf(q));
    if (outcome === "confirmed") {
      q.state = "acknowledged";
      q.via = "forward";
      q.recheck = false;
      return "acknowledged";
    }
    q.state = "pending";
    const again = !!q.recheck;
    q.recheck = false;
    return again ? "retry" : "pending";
  }

  /**
   * A wait returned the question to the starter's agent: the same receipt as a forward, and a
   * forward in flight is no longer current.
   */
  delivered(key: LiveKey, via: "wait" | "forward" = "wait"): boolean {
    const q = this.all.get(keyOf(key));
    if (!q || q.kind !== "question" || q.state === "closed" || q.state === "acknowledged") return false;
    this.invalidate(q);
    q.state = "acknowledged";
    q.via = via;
    return true;
  }

  /** The wake made for this question (a held forward, a turn to open): the one its close cancels. */
  wakeFor(key: LiveKey, wake: string | undefined) {
    const q = this.all.get(keyOf(key));
    if (!q || q.state === "closed") return false;
    if (wake === undefined) delete q.wake;
    else q.wake = wake;
    return true;
  }

  /**
   * The question was answered (by an agent or the person), skipped, cancelled, or dropped with its
   * turn: closed, its attempt stopped, its wake (only its own) given back to cancel.
   */
  close(childId: string, requestId: string, reason: CloseReason): { closed: LiveQuestion[]; cancelWakes: string[]; delivered: boolean } {
    const closed: LiveQuestion[] = [];
    const cancelWakes: string[] = [];
    let delivered = false;
    for (const q of this.ofChat(childId))
      if (q.requestId === requestId && open(q)) {
        delivered ||= q.state === "acknowledged";
        const wake = this.closeOne(q, reason);
        if (wake) cancelWakes.push(wake);
        closed.push(q);
      }
    return { closed, cancelWakes, delivered };
  }
  /** Every open question of a chat (its turn ended, it was stopped or deleted). */
  closeChat(childId: string, reason: CloseReason) {
    const cancelWakes: string[] = [];
    for (const q of this.ofChat(childId))
      if (open(q)) {
        const wake = this.closeOne(q, reason);
        if (wake) cancelWakes.push(wake);
      }
    return cancelWakes;
  }

  /**
   * A starter's turn ended or its capacity to take words changed: attempts in flight look again at
   * their release; the pending questions under it are the ones to try now.
   */
  changed(parentId: string): LiveQuestion[] {
    const pending: LiveQuestion[] = [];
    for (const q of this.all.values()) {
      if (q.parentId !== parentId || q.kind !== "question") continue;
      if (q.state === "sending") q.recheck = true;
      else if (q.state === "pending") pending.push(q);
    }
    return pending.sort((a, b) => a.at - b.at || keyOf(a).localeCompare(keyOf(b)));
  }

  /**
   * Which question an agent's answer is for. `requestId` may be left out while the chat has one
   * open question; with more, it is needed. Closed is stale; a permission is the person's.
   */
  target(childId: string, requestId?: string): AnswerTarget {
    const mine = this.ofChat(childId);
    if (requestId !== undefined) {
      const found = mine.filter((q) => q.requestId === requestId);
      const live = found.find(open);
      if (live?.kind === "permission")
        return { ok: false, code: "permission", message: "This is a permission: only the person grants it." };
      if (live) return { ok: true, question: live };
      return found.length
        ? { ok: false, code: "closed", message: "That question is closed already: it was answered or dropped." }
        : { ok: false, code: "no_question", message: "The chat asks nothing under that request id." };
    }
    const questions = mine.filter((q) => open(q) && q.kind === "question");
    if (questions.length === 1) return { ok: true, question: questions[0]! };
    if (questions.length > 1)
      return {
        ok: false,
        code: "ambiguous",
        open: questions.slice(0, 5).map((q) => q.requestId),
        message: `The chat asks ${questions.length} questions: answer one with its request_id.`,
      };
    return mine.some((q) => open(q) && q.kind === "permission")
      ? { ok: false, code: "permission", message: "It asks a permission: only the person grants it." }
      : { ok: false, code: "no_question", message: "It is not asking anything now." };
  }

  /**
   * After a restart: the questions kept (the first chat's asks) that are still open where they
   * were asked, as pending again — a permission gone is never made again, a delivered question
   * is not delivered twice.
   */
  restore(
    kept: ReadonlyArray<LiveKey & { parentId: string; kind: AskKind; at?: number; delivered?: boolean; data?: unknown }>,
    stillOpen: (key: LiveKey) => boolean,
  ): LiveQuestion[] {
    const restored: LiveQuestion[] = [];
    for (const k of kept) {
      if (!stillOpen(k) || this.all.has(keyOf(k))) continue;
      const { question } = this.ask(k);
      if (k.delivered && question.kind === "question") {
        question.state = "acknowledged";
        question.via = "forward";
      }
      restored.push(question);
    }
    return restored;
  }

  get(key: LiveKey) {
    return this.all.get(keyOf(key));
  }
  /** A chat's questions, open ones first then by when asked. */
  ofChat(childId: string): LiveQuestion[] {
    return [...(this.byChat.get(childId) ?? [])]
      .map((k) => this.all.get(k)!)
      .filter(Boolean)
      .sort((a, b) => Number(open(b)) - Number(open(a)) || a.at - b.at);
  }
  /** Open questions under a starter. */
  ofParent(parentId: string): LiveQuestion[] {
    return [...this.all.values()].filter((q) => q.parentId === parentId && open(q)).sort((a, b) => a.at - b.at);
  }
  /** Closed records let go, oldest first, past `keep` per chat (their state is said, then forgotten). */
  prune(keep = 8) {
    for (const [chat, keys] of this.byChat) {
      const closed = [...keys]
        .map((k) => this.all.get(k)!)
        .filter((q) => q && q.state === "closed")
        .sort((a, b) => a.at - b.at);
      for (const q of closed.slice(0, Math.max(0, closed.length - keep))) {
        keys.delete(keyOf(q));
        this.all.delete(keyOf(q));
      }
      if (!keys.size) this.byChat.delete(chat);
    }
  }

  private invalidate(q: LiveQuestion) {
    q.attempt = ++this.serial;
    const controller = this.controllers.get(keyOf(q));
    this.controllers.delete(keyOf(q));
    controller?.abort();
  }
  private closeOne(q: LiveQuestion, reason: CloseReason) {
    this.invalidate(q);
    q.state = "closed";
    q.closed = reason;
    const wake = q.wake;
    delete q.wake;
    return wake;
  }
}
