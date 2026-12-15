import { subscribeLocale, t } from "../i18n";
import type { ModelSelection, RealtimeEngine, SurfaceContext } from "@cadrega/contracts";
import type { CallUiState, StartOptions } from "../voice/callStore";
import type { Rect } from "../voice/callFormat";

/**
 * The `call` surface and the native shell (Voce & Chiamate 3.5): what the page is asked
 * (`context.call`: a call to start) and what it says back (`call.state`, `call.takes`).
 * Pure, so the shell's side and a test read the same words.
 */
export type CallContext = NonNullable<SurfaceContext["call"]>;
export type CallStartAsk = NonNullable<CallContext["start"]>;

/** An ask older than this is the past: whoever asked has said so by then. */
export const CALL_ASK_FRESH_MS = 30_000;
let started = 0;
/**
 * What to do with the shell's ask, which stays in the context until this page answers it
 * (`call.state` with `active: true`, or `phase: "failed"`): `start` it, once per `n`; `done`,
 * already started here (the context said again); `expired`, too old to start, and answered
 * as failed so the shell lets it go. `start` marks it started.
 */
export function callAsk(ask: Pick<CallStartAsk, "n" | "at">, now: number): "start" | "done" | "expired" {
  if (ask.n <= started) return "done";
  started = ask.n;
  return now - ask.at > CALL_ASK_FRESH_MS ? "expired" : "start";
}
/** Whether an ask is still to start: newer than the last one started here, and not old. Marks it started. */
export const freshCallAsk = (ask: Pick<CallStartAsk, "n" | "at">, now: number) => callAsk(ask, now) === "start";
export let CALL_ASK_EXPIRED = t("chat.callShell.callRequestExpiredTryAgain");
/** For the checks: no ask started yet. */
export const resetCallAsks = () => {
  started = 0;
};

const ENGINES = new Set<string>(["codex", "grok", "gemini"]);
/** The shell's ask as the store starts it: on its chat, or a new one (in `cwd`, or with no project). */
export function callAskOptions(ask: CallStartAsk): StartOptions {
  return {
    ...(ask.conversationId ? { conversationId: ask.conversationId } : {}),
    ...(!ask.conversationId && ask.cwd ? { cwd: ask.cwd } : {}),
    ...(ask.selection ? { selection: ask.selection as unknown as ModelSelection } : {}),
    // A call is voice alone, in the chat it is asked on: no camera, no linked side chat
    // (the core chooses `inline` on a chat and `bot` on a Bot).
    ...(ask.mode && ask.mode !== "linked" ? { mode: ask.mode } : {}),
    ...(ask.engine && ENGINES.has(ask.engine) ? { engine: ask.engine as RealtimeEngine } : {}),
    ...(ask.voice ? { voice: ask.voice } : {}),
  };
}

export interface CallShellState {
  action: "call.state";
  active: boolean;
  phase: string;
  conversationId: string | null;
  callId: string | null;
  docked: boolean;
  error: string | null;
}
/**
 * What the shell hears of the call: on or not, its phase, its chat and record, what failed.
 * `docked` is always false: the pill is the call's one face and nothing puts it away.
 */
export function callShellState(state: Pick<CallUiState, "phase" | "conversationId" | "call" | "error" | "ringing">): CallShellState {
  const active = state.phase === "ringing" || state.phase === "connecting" || state.phase === "live" || state.phase === "ending";
  return {
    action: "call.state",
    active,
    phase: state.phase,
    conversationId: state.conversationId ?? state.call?.conversationId ?? state.ringing?.conversationId ?? null,
    callId: active ? (state.call?.id ?? state.ringing?.callId ?? null) : null,
    docked: false,
    error: state.phase === "failed" ? (state.error?.message ?? t("chat.callShell.theCallDidntStart")) : null,
  };
}
/** The key of what was last said: said again only when it changes. */
export const callShellKey = (s: CallShellState) => [s.active, s.phase, s.conversationId, s.callId, s.docked, s.error].join("\u0001");

/**
 * Whether a word waits for the pill to leave: a call (or a ring) that was on and is over.
 * A failure is said at once (the pill stays to say why), and so is anything while a call is on.
 */
export const waitsForExit = (wasActive: boolean, next: Pick<CallShellState, "active" | "phase">) => wasActive && !next.active && next.phase === "idle";

export const callTakes = (rects: Rect[]) => ({ action: "call.takes" as const, rects });

// Keep the public string bindings in sync for existing importers.
subscribeLocale(() => {
  CALL_ASK_EXPIRED = t("chat.callShell.callRequestExpiredTryAgain");
});
