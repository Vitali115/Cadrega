/** Pure preflight. All instants and elapsed durations are in milliseconds. */
export type ChangeTime = { minutes?: number; add_minutes?: number };
export type TurnLimit = { origin: number; deadlineAt: number; revision: number };
export interface DeadlineState {
  state: "live" | "held" | "resume" | "queued" | "blocked" | "closed";
  /** Logical turn start, including pending.resume.startedAt on restart. */
  origin?: number;
  minutes?: number;
  turnLimit?: TurnLimit;
  /** A one-off minimum for a queued turn that has never been admitted. */
  nextMinutes?: number;
}
export interface DeadlineChange {
  ok: true;
  patch: Pick<DeadlineState, "minutes" | "turnLimit" | "nextMinutes">;
  effective_deadline: number | null;
  remaining_seconds: number | null;
  applies_to: "current_turn" | "next_turn" | "default" | "current_and_default";
  default_minutes: number | null;
  unchanged: boolean;
}
export interface DeadlineRefusal {
  ok: false;
  code: "invalid_minutes" | "invalid_clock" | "exclusive_minutes" | "missing_of" |
    "deadline_in_past" | "limit_exceeded" | "no_open_turn";
  elapsed?: number;
  currentDeadline?: number | null;
  suggestion?: string;
}

const valid = (value: number, min: number) => Number.isInteger(value) && value >= min && value <= 600;
const clock = (ms: number) => Number.isSafeInteger(ms) && ms > 0;
const refuse = (code: DeadlineRefusal["code"]): DeadlineRefusal => ({ ok: false, code });

/** Used for arming and recovery. A stale override from an earlier logical turn is never inherited. */
export function effectiveLimit(
  state: Pick<DeadlineState, "origin" | "minutes" | "turnLimit">,
  minuteMs = 60_000,
): TurnLimit | undefined {
  const { origin, minutes, turnLimit } = state;
  if (origin === undefined) return;
  if (turnLimit?.origin === origin && Number.isFinite(turnLimit.deadlineAt)) return turnLimit;
  if (minutes) return { origin, deadlineAt: origin + minutes * minuteMs, revision: 0 };
}

/** Consume nextMinutes on first admission only. Resume reuses the saved origin and turnLimit. */
export function admitDeadline(
  state: Pick<DeadlineState, "minutes" | "turnLimit" | "nextMinutes">,
  origin: number,
  minuteMs = 60_000,
): Pick<DeadlineState, "turnLimit" | "nextMinutes"> {
  const deadlineAt = origin + Math.max(state.minutes ?? 0, state.nextMinutes ?? 0) * minuteMs;
  const turnLimit = state.turnLimit?.origin === origin ? state.turnLimit :
    state.nextMinutes ? { origin, deadlineAt, revision: 1 } : undefined;
  return { turnLimit, nextMinutes: undefined };
}

/** One already resolved target. No timer is touched on either path. */
export function planDeadline(
  change: ChangeTime,
  state: DeadlineState,
  now: number,
  minuteMs = 60_000,
): DeadlineChange | DeadlineRefusal {
  const { minutes, add_minutes: add } = change;
  if (minutes !== undefined && add !== undefined) return refuse("exclusive_minutes");
  if (minutes !== undefined ? !valid(minutes, 0) : add === undefined || !valid(add, 1))
    return refuse("invalid_minutes");
  const waiting = state.state === "queued" || state.state === "blocked";
  const origin = state.state === "closed" ? undefined : state.origin;
  if (!clock(minuteMs) || !Number.isSafeInteger(now) || !Number.isSafeInteger(now + 600 * minuteMs) ||
      (origin !== undefined && (!Number.isSafeInteger(origin) || origin > now)) ||
      (origin === undefined && !waiting && state.state !== "closed")) return refuse("invalid_clock");
  const current = origin === undefined ? undefined : effectiveLimit(state, minuteMs);
  const old = current?.deadlineAt;
  const patch: DeadlineChange["patch"] = {
    minutes: state.minutes || undefined, nextMinutes: state.nextMinutes,
    turnLimit: current?.revision ? current : undefined,
  };
  let deadline = old;
  let applies: DeadlineChange["applies_to"];
  if (minutes !== undefined) {
    deadline = minutes && origin !== undefined ? origin + minutes * minuteMs : undefined;
    if (deadline !== undefined && deadline <= now) return {
      ok: false, code: "deadline_in_past", elapsed: now - origin!, currentDeadline: old ?? null,
      suggestion: "Use add_minutes for time from now or stop to end the turn.",
    };
    patch.minutes = minutes || undefined;
    patch.turnLimit = undefined;
    patch.nextMinutes = undefined;
    applies = origin === undefined ? "default" : "current_and_default";
  } else if (origin !== undefined) {
    deadline = Math.max(old ?? 0, now + add! * minuteMs);
    if (deadline > origin + 600 * minuteMs) return {
      ok: false, code: "limit_exceeded", elapsed: now - origin, currentDeadline: old ?? null,
      suggestion: "Use minutes:0 to remove the time limit.",
    };
    if (deadline !== old) patch.turnLimit = { origin, deadlineAt: deadline, revision: (current?.revision ?? 0) + 1 };
    applies = "current_turn";
  } else if (waiting) {
    if (add! > Math.max(state.minutes ?? 0, state.nextMinutes ?? 0)) patch.nextMinutes = add!;
    applies = "next_turn";
  } else {
    return refuse("no_open_turn");
  }
  const remaining = deadline === undefined ? undefined : Math.max(0, deadline - now);
  const next = Math.max(patch.nextMinutes ?? 0, patch.minutes ?? 0);
  return {
    ok: true, patch, effective_deadline: deadline ?? null, applies_to: applies,
    remaining_seconds: remaining !== undefined ? Math.ceil(remaining / 1000) :
      waiting && next ? Math.ceil(next * minuteMs / 1000) : null,
    default_minutes: patch.minutes ?? null,
    unchanged: patch.minutes === state.minutes && patch.nextMinutes === state.nextMinutes && patch.turnLimit === state.turnLimit,
  };
}

/** Pass freshly re-resolved targets inside the plan locks. Never expose a partial batch on refusal. */
export function planDeadlineChanges(
  change: ChangeTime & { of?: readonly string[] },
  targets: readonly (DeadlineState & { id: string })[],
  now: number,
  minuteMs = 60_000,
) {
  if (!change.of?.length || !targets.length) return refuse("missing_of");
  const changes = new Map<string, DeadlineChange>();
  for (const target of targets) {
    if (changes.has(target.id)) continue;
    const result = planDeadline(change, target, now, minuteMs);
    if (!result.ok) return { ...result, id: target.id };
    changes.set(target.id, result);
  }
  return { ok: true as const, changes };
}

export type DeadlineTimer = TurnLimit & { runId: string; turnId: string };

/** Pass undefined for current when closed, held, not live, or no longer limited. */
export function deadlineCallback(expected: DeadlineTimer, current: DeadlineTimer | undefined, now: number) {
  if (!current || current.runId !== expected.runId || current.turnId !== expected.turnId ||
      current.origin !== expected.origin || current.revision !== expected.revision ||
      current.deadlineAt !== expected.deadlineAt) return { action: "ignore" as const };
  if (now < current.deadlineAt) return { action: "rearm" as const, delayMs: current.deadlineAt - now };
  return { action: "expire" as const };
}
