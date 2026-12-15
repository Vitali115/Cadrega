import { ZodError } from "zod";

/**
 * What went wrong, in terms an agent can act on. The message says what to do
 * next; `retryable` says whether the same call can work later unchanged;
 * `effectMayHaveCommitted` says whether the page may already have received
 * the input, so a blind retry could act twice.
 */
export type BrowserErrorCode =
  | "InvalidArguments"
  | "TabClosed"
  | "TabNotOwned"
  | "LimitReached"
  | "StaleObservation"
  | "StaleRef"
  | "TargetNotFound"
  | "TargetAmbiguous"
  | "NotVisible"
  | "NotEnabled"
  | "NotEditable"
  | "Covered"
  | "OutsideViewport"
  | "NavigationFailed"
  | "DialogPending"
  | "NoDialog"
  | "SurfaceUnavailable"
  | "InterruptedByHuman"
  | "HeldByHuman"
  | "ScriptFailed"
  | "ResultTooLarge"
  | "UploadRejected"
  | "Unsupported"
  | "Timeout"
  | "ControlEnded"
  | "Internal";

export type BrowserErrorPhase =
  | "arguments"
  | "routing"
  | "observe"
  | "target"
  | "input"
  | "navigation"
  | "evaluate"
  | "capture"
  | "upload"
  | "wait";

export interface BrowserErrorInfo {
  code: BrowserErrorCode;
  message: string;
  phase: BrowserErrorPhase;
  retryable: boolean;
  effectMayHaveCommitted: boolean;
  [detail: string]: unknown;
}

export class BrowserError extends Error {
  readonly code: BrowserErrorCode;
  readonly phase: BrowserErrorPhase;
  readonly retryable: boolean;
  effectMayHaveCommitted: boolean;
  readonly details: Record<string, unknown>;
  constructor(
    code: BrowserErrorCode,
    message: string,
    options: {
      phase: BrowserErrorPhase;
      retryable?: boolean;
      effectMayHaveCommitted?: boolean;
      details?: Record<string, unknown>;
    },
  ) {
    super(message);
    this.name = "BrowserError";
    this.code = code;
    this.phase = options.phase;
    this.retryable = options.retryable ?? false;
    this.effectMayHaveCommitted = options.effectMayHaveCommitted ?? false;
    this.details = options.details ?? {};
  }
  toJSON(): BrowserErrorInfo {
    return {
      code: this.code,
      message: this.message,
      phase: this.phase,
      retryable: this.retryable,
      effectMayHaveCommitted: this.effectMayHaveCommitted,
      ...this.details,
    };
  }
}

/**
 * Any failure as a BrowserError. Errors from other layers (Zod, aborted
 * signals, CDP, Electron) become the closest code, keeping their message.
 */
export function asBrowserError(
  error: unknown,
  context: { phase?: BrowserErrorPhase; signal?: AbortSignal } = {},
): BrowserError {
  if (error instanceof BrowserError) return error;
  // An aborted wait (node:timers/promises) rejects with an AbortError whose
  // cause is the reason it was aborted for.
  const cause = (error as { cause?: unknown })?.cause;
  if (cause instanceof BrowserError) return cause;
  if (context.signal?.aborted && context.signal.reason instanceof BrowserError)
    return context.signal.reason;
  const phase = context.phase ?? "routing";
  if (error instanceof ZodError)
    return new BrowserError(
      "InvalidArguments",
      `Invalid arguments: ${error.issues
        .slice(0, 4)
        .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
        .join("; ")}. Check the tool schema and call again.`,
      { phase: "arguments" },
    );
  const reason = context.signal?.aborted ? context.signal.reason : undefined;
  const text = String(
    (error as { message?: unknown })?.message ?? error,
  ).replace(/^(Error: )+/, "");
  if (
    (reason as { name?: string })?.name === "TimeoutError" ||
    (error as { name?: string })?.name === "TimeoutError" ||
    (cause as { name?: string })?.name === "TimeoutError"
  )
    return new BrowserError(
      "Timeout",
      "The browser action did not finish in time. Observe the page before trying again: part of it may have happened.",
      { phase, retryable: true },
    );
  if (/Browser control ended|No further actions are authorized/.test(text))
    return new BrowserError(
      "ControlEnded",
      "Browser control for this turn has ended. No further browser actions are possible in this turn.",
      { phase },
    );
  if (/Browser tab is closed|Target closed|WebContents was destroyed/i.test(text))
    return new BrowserError(
      "TabClosed",
      "This tab is closed. List tabs or open a new one.",
      { phase },
    );
  if (/No node with given id|Could not find node|Node with given id does not belong|not attached to/i.test(text))
    return new BrowserError(
      "StaleRef",
      "That element is no longer in the page. Take a new snapshot and use a fresh ref.",
      { phase: "target", retryable: true },
    );
  return new BrowserError("Internal", text, { phase });
}
