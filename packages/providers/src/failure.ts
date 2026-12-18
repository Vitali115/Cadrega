import {
  MAX_FAILURE_MESSAGE,
  validResetAt,
  type AccountNeed,
  type Turn,
  type TurnFailure,
} from "@cadrega/contracts";
import { RpcRequestError } from "./json-rpc";
import type { CodexRateLimitSnapshot } from "./usage";

/**
 * A provider turn that failed for a reason the provider stated. It carries
 * the classified failure and, when the provider confirmed one, the native
 * boundary the failed turn ended at: a fork or a resume starts from there.
 */
export class ProviderFailure extends Error {
  constructor(
    readonly failure: TurnFailure,
    readonly checkpoint?: NonNullable<Turn["checkpoint"]>,
  ) {
    super(failure.message);
    this.name = "ProviderFailure";
  }
}

const clip = (text: string) =>
  text.length > MAX_FAILURE_MESSAGE ? text.slice(0, MAX_FAILURE_MESSAGE) : text;

/* ------------------------------------------------- What an account needs */

/** How an account signs in: a login (a subscription, OAuth) or an API key. Decides a bare 401. */
export type Credential = "login" | "key";

/**
 * What a provider's own answer said about a refusal: its status and its code, as the adapter
 * took them where the answer was whole. No words: a message can quote anything (a path, a test
 * result, a URL), and nothing is read from it.
 */
export interface NeedEvidence {
  /** The provider's code: `billing_error`, `unauthorized`, `UNAUTHENTICATED`, `authRequired`… */
  code?: string;
  /** The provider's HTTP status. */
  status?: number;
  /** How the account signs in, when the adapter knows it. */
  credential?: Credential;
}

/** A payment the provider refused. */
const BILLING_CODES = new Set(["billing_error", "payment_required", "insufficient_quota", "subscription_required"]);
/** A key the provider named invalid. */
const KEY_CODES = new Set(["invalid_api_key", "invalid_x_api_key", "api_key_invalid", "incorrect_api_key", "cloud_credential_error"]);
/** A sign-in the provider asked for by name. */
const LOGIN_CODES = new Set(["oauth_org_not_allowed", "verification_required", "token_expired", "not_logged_in", "authrequired"]);
/** The credentials refused, whichever they are: what the account signs in with decides. */
const CREDENTIAL_CODES = new Set(["authentication_failed", "authentication_error", "unauthorized", "unauthenticated", "-32000"]);

/**
 * What an account needs from the person (docs/notch.md, «What an account needs»): one rule for
 * every provider, on structured evidence only. A 402 or a billing code is a payment; a key named
 * invalid is the key (a sign-in for an account that logs in); a sign-in asked for by name is a
 * sign-in; credentials refused (a 401, `unauthorized`) need what the account signs in with, and
 * nothing when the adapter does not know it. A 403, an account on hold, anything else: nothing.
 */
export function accountNeed(e: NeedEvidence): AccountNeed | undefined {
  const code = e.code?.toLowerCase();
  if (e.status === 402 || (code && BILLING_CODES.has(code))) return "billing";
  if (code && KEY_CODES.has(code)) return e.credential === "login" ? "signin" : "key";
  if (code && LOGIN_CODES.has(code)) return "signin";
  if ((code && CREDENTIAL_CODES.has(code)) || e.status === 401) return e.credential === "key" ? "key" : e.credential === "login" ? "signin" : undefined;
  return undefined;
}

/** `need` beside an `auth` failure, when the evidence says one (spread into the failure). */
const needOf = (e: NeedEvidence) => {
  const need = accountNeed(e);
  return need ? { need } : {};
};

/**
 * A refusal of the account the provider stated in structure, as the turn's failure: the need from
 * the evidence alone, the provider's words kept only as the chat's own record of the failure.
 * Nothing when the evidence says no need.
 */
export function accountRefusal(message: string, e: NeedEvidence): TurnFailure | undefined {
  const need = accountNeed(e);
  if (!need) return undefined;
  const code = e.code ?? (e.status !== undefined ? `http_${e.status}` : "auth");
  return { class: "auth", message: clip(message), code, evidence: "structured", retryable: false, need };
}

/** A number a provider gave as a status, wherever its answer keeps it. */
const statusIn = (data: unknown): number | undefined => {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;
  const value = d.status ?? d.httpStatus ?? d.http_status ?? d.statusCode;
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
};

/* ------------------------------------------------- What a session signs in with */

/**
 * Codex: what its app-server answered (`account/read`) for the home it launched — a ChatGPT
 * login or an API key. Anything else, or no answer: unknown.
 */
export function codexCredential(read: { account?: { type?: string } | null } | null | undefined): Credential | undefined {
  const type = read?.account?.type;
  return type === "chatgpt" ? "login" : type === "apiKey" ? "key" : undefined;
}

/**
 * Codex: what its app-server's own later word says (`account/updated` `authMode`): `chatgpt…` a
 * login, `apikey` a key; signed out or anything else, unknown.
 */
export function codexAuthMode(mode: unknown): Credential | undefined {
  if (typeof mode !== "string") return undefined;
  const m = mode.toLowerCase();
  return m.startsWith("chatgpt") ? "login" : m === "apikey" ? "key" : undefined;
}

/** The credential sources Claude's CLI names for an API key (`apiKeySource`). */
const CLAUDE_KEY_SOURCES = new Set(["ANTHROPIC_API_KEY", "apiKeyHelper", "/login managed key"]);

/**
 * Claude: what a session signs in with, ascertained. A profile Cadrega made is launched with its
 * own key or its own sign-in and nothing else (claude-instance.ts `claudeEnvironment`, checked
 * by `verifyClaudeIdentity`). The default profile inherits whatever its CLI finds: only what the
 * CLI itself reports counts — its account (`accountInfo`: Anthropic's own API, a key source, or a
 * claude.ai sign-in) or, at a turn's start, the source of its key (`apiKeySource`). Otherwise
 * unknown: a refused credential then needs nothing named.
 */
export function claudeCredential(
  launch: { kind?: "account" | "apiKey" } | undefined,
  account?: { apiProvider?: string; apiKeySource?: string; tokenSource?: string; email?: string } | null,
  reported?: string,
): Credential | undefined {
  if (launch?.kind === "apiKey") return "key";
  if (launch?.kind === "account") return "login";
  // The session's account, as its CLI reported it at the start: `null` when it says neither.
  const earlier = account ? claudeAccountCredential(account) : undefined;
  // The turn's own report is the most recent evidence, and wins: a key source is the key.
  if (reported && CLAUDE_KEY_SOURCES.has(reported)) return "key";
  // No key in this turn: a sign-in only if the account said one; an account that said a key
  // cannot be reconciled with it, and leaves the remedy unnamed.
  if (reported === "none") return earlier === "login" ? "login" : undefined;
  return earlier ?? undefined;
}

/** What a Claude account (`accountInfo`) says it signs in with; `null`: neither, for sure. */
function claudeAccountCredential(account: { apiProvider?: string; apiKeySource?: string; tokenSource?: string; email?: string }): Credential | null {
  if (account.apiProvider !== undefined && account.apiProvider !== "firstParty") return null;
  if (account.apiKeySource && CLAUDE_KEY_SOURCES.has(account.apiKeySource)) return "key";
  // A claude.ai sign-in, read as `verifyClaudeIdentity` reads one: no key, no other token, an account.
  if ((!account.apiKeySource || account.apiKeySource === "none") && (!account.tokenSource || account.tokenSource === "claude.ai") && account.email) return "login";
  return null;
}

/* ------------------------------------------------------------------- Grok */

/**
 * Grok's own refusal: only a JSON-RPC error its CLI answered (`RpcRequestError`, from the
 * request itself), whose code is ACP's «authentication required» (-32000) or whose data carry a
 * status. Its free words (`agent_result`, `error_message`) and every local error say nothing.
 * `credential`: the method the session signed in with (`grokCredential`).
 */
export function grokFailure(error: unknown, credential?: Credential): TurnFailure | undefined {
  if (!(error instanceof RpcRequestError)) return undefined;
  return accountRefusal(error.message, { code: error.code === -32000 ? "-32000" : undefined, status: statusIn(error.data), credential });
}

/* ---------------------------------------------------------------- Mistral */

/** Mistral Vibe's own JSON-RPC error codes (vibe/acp/exceptions.py, 3.2.x). */
export const MISTRAL_ERRORS = {
  unauthenticated: -32000,
  invalidParams: -32602,
  internal: -32603,
  rateLimited: -31001,
  configuration: -31002,
  conversationLimit: -31003,
  contextTooLong: -31004,
  refusal: -31005,
  compactionFailed: -31006,
  credentialUnavailable: -31009,
  turnAlreadyRunning: -31010,
  sessionOpenElsewhere: -31011,
  modelRequiresUpgrade: -31012,
  sessionEnded: -31013,
} as const;
/** What Cadrega says for -31011: Vibe's own words speak of «another Vibe window». */
export const MISTRAL_SESSION_ELSEWHERE =
  "This Mistral Vibe session is still open in another process (another chat's turn, a fork, or the vibe CLI). Wait for it to end, then try again.";

/**
 * Mistral Vibe's refusal of a request, by its code and data alone (never its words): the sign-in
 * (-32000: a login or the key, as `credential` says), the allowance (-31001 with `reason:
 * "usage_limit"` and its `resetAt`), throttling (-31001), the context (-31004), a session another
 * process holds (-31011), and the rest as the provider's. Undefined for anything that is not Vibe's
 * own JSON-RPC answer: a local error fails the turn as it is.
 */
export function mistralFailure(error: unknown, credential?: Credential, at = Date.now()): TurnFailure | undefined {
  if (!(error instanceof RpcRequestError)) return undefined;
  const data = error.data && typeof error.data === "object" ? (error.data as Record<string, unknown>) : {};
  const message = clip(error.message || "Mistral Vibe turn failed");
  const base = { message, evidence: "structured" as const };
  const status = statusIn(data);
  switch (error.code) {
    case MISTRAL_ERRORS.unauthenticated:
      return { ...base, class: "auth", code: "-32000", retryable: false, ...needOf({ code: "-32000", credential }) };
    case MISTRAL_ERRORS.rateLimited: {
      if (data.reason === "usage_limit") {
        const resetAt = validResetAt(typeof data.resetAt === "string" ? Date.parse(data.resetAt) : NaN, at);
        return { ...base, class: "usage_limit", code: "usage_limit", ...(resetAt !== undefined ? { resetAt } : {}), windows: ["budget"], retryable: false };
      }
      return { ...base, class: "rate_limit", code: "rate_limit", retryable: true };
    }
    case MISTRAL_ERRORS.contextTooLong:
      return { ...base, class: "context_limit", code: "context_too_long", retryable: false };
    case MISTRAL_ERRORS.sessionOpenElsewhere:
      return { ...base, message: clip(MISTRAL_SESSION_ELSEWHERE), class: "provider", code: "session_open_elsewhere", retryable: false };
    case MISTRAL_ERRORS.credentialUnavailable:
      // Vibe could not read the saved credentials (a locked keychain): no sign-in is named.
      return { ...base, class: "auth", code: "credential_unavailable", retryable: true };
    case MISTRAL_ERRORS.turnAlreadyRunning:
      return { ...base, class: "provider", code: "turn_already_running", retryable: true };
    case MISTRAL_ERRORS.compactionFailed:
      return { ...base, class: "provider", code: typeof data.reason === "string" ? `compaction_failed:${data.reason}` : "compaction_failed", retryable: true };
    case MISTRAL_ERRORS.refusal:
      return { ...base, class: "provider", code: "refusal", retryable: false };
    case MISTRAL_ERRORS.modelRequiresUpgrade:
      return { ...base, class: "provider", code: "model_requires_upgrade", retryable: false };
    case MISTRAL_ERRORS.conversationLimit:
      return { ...base, class: "provider", code: "conversation_limit", retryable: false };
    case MISTRAL_ERRORS.sessionEnded:
      return { ...base, class: "provider", code: "session_ended", retryable: false };
    case MISTRAL_ERRORS.configuration:
      return { ...base, class: "provider", code: "configuration", retryable: false };
    case MISTRAL_ERRORS.invalidParams:
      return { ...base, class: "provider", code: "invalid_params", retryable: false };
  }
  // A status Vibe passed through (an HTTP answer of its API): the one rule for the account.
  const refused = accountRefusal(message, { status, credential });
  if (refused) return refused;
  if (status === 429) return { ...base, class: "rate_limit", code: "http_429", retryable: true };
  return {
    ...base,
    class: "provider",
    ...(error.code !== undefined ? { code: String(error.code) } : {}),
    retryable: status !== undefined && status >= 500,
  };
}

/* ------------------------------------------------------------------- Meta */

/**
 * Muse's terminal failure of the turn (`turn/completed`, `error: TurnError`): only its `kind`.
 * `authRequired` is a sign-in; nothing in Muse's terminal says a payment (SDK 1.4.13 gives it no
 * status), so a refused subscription stays the chat's own failure.
 */
export function metaFailure(error: { kind?: unknown; message?: unknown } | null | undefined): TurnFailure | undefined {
  if (error?.kind !== "authRequired") return undefined;
  return accountRefusal(typeof error.message === "string" ? error.message : "Meta Code needs a sign-in", { code: error.kind });
}

/* ----------------------------------------------------------------- Claude */

/** A `rate_limit_event`'s info, the fields read here (SDK `SDKRateLimitInfo`). */
export interface ClaudeLimitInfo {
  status?: string;
  /** Epoch seconds. */
  resetsAt?: number;
  rateLimitType?: string;
  overageStatus?: string;
  isUsingOverage?: boolean;
  overageInUse?: boolean;
}
/** What the turn showed besides its result frame. */
export interface ClaudeTurnEvidence {
  /** The error of the parent's last assistant frame: `rate_limit`, `authentication_failed`… */
  assistantError?: string;
  /** That frame was the CLI's own (`<synthetic>`): it builds one only from the quota headers. */
  synthetic?: boolean;
  /** The session's latest `rate_limit_event` per window. */
  limits: Iterable<ClaudeLimitInfo>;
  /** How the profile signs in (`claudeLaunch.kind`): a key's 401 is the key's. */
  credential?: Credential;
}
const CLAUDE_AUTH = new Set([
  "authentication_failed",
  "oauth_org_not_allowed",
  "account_on_hold",
  "verification_required",
  "billing_error",
  "cloud_credential_error",
]);
/** The CLI's "You've hit your session limit", for each of its limits. */
const CLAUDE_HIT_LIMIT = /\bhit your (session|usage credit|usage|weekly|daily|fable|opus|sonnet)? ?limit\b/i;
/** Paid extra usage keeps the turn going: a rejected window is not a stop then. */
const overageCovers = (l: ClaudeLimitInfo) =>
  l.overageStatus === "allowed" ||
  l.overageStatus === "allowed_warning" ||
  l.isUsingOverage === true ||
  l.overageInUse === true;

/**
 * Claude's failed `result`. The quota rule is the CLI's own: a rejected window
 * with a reset time and no overage in use; the synthetic `rate_limit` message
 * is built only from those headers. A 429 without it is plain throttling.
 */
export function claudeFailure(
  result: any,
  evidence: ClaudeTurnEvidence,
  at = Date.now(),
): TurnFailure {
  const message = clip(
    (result?.errors?.length
      ? result.errors
      : [result?.result ?? result?.subtype ?? "Claude turn failed"]
    ).join("\n"),
  );
  const status =
    typeof result?.api_error_status === "number"
      ? result.api_error_status
      : undefined;
  const terminal = result?.terminal_reason as string | undefined;
  const error = evidence.assistantError;
  // The account refused, by the API's own status or the assistant frame's code: first, so no
  // reading of the words below (a quoted «hit your limit») can take a 401 or a 402 for another class.
  if (status === 402 || (error && CLAUDE_AUTH.has(error)) || status === 401 || status === 403)
    return {
      class: "auth",
      message,
      code: error ?? `http_${status}`,
      evidence: "structured",
      retryable: false,
      ...needOf({ code: error, status, credential: evidence.credential }),
    };
  const hitLimit = CLAUDE_HIT_LIMIT.test(message);
  // A rejection whose reset has passed is over, as for the CLI: the session keeps
  // the last event per window, and no later one replaces it after a refill. Unless
  // the message itself says the limit was hit: then only the time is unusable.
  const rejected = [...evidence.limits].filter(
    (l) =>
      l.status === "rejected" &&
      !overageCovers(l) &&
      (hitLimit || l.resetsAt === undefined || l.resetsAt * 1000 > at),
  );
  const quota =
    rejected.length > 0 || (error === "rate_limit" && !!evidence.synthetic);
  const throttled = status === 429 || error === "rate_limit";
  if (quota && (throttled || terminal === "blocking_limit")) {
    const resets = rejected.map((l) =>
      validResetAt((l.resetsAt ?? NaN) * 1000, at),
    );
    // Every exhausted window must reset before a request can pass.
    const structured =
      resets.length && resets.every((r) => r !== undefined)
        ? Math.max(...(resets as number[]))
        : undefined;
    const text = structured === undefined ? claudeTextReset(message, at) : undefined;
    const windows = [
      ...new Set(rejected.flatMap((l) => (l.rateLimitType ? [l.rateLimitType] : []))),
    ];
    return {
      class: "usage_limit",
      message,
      code: "rate_limit",
      ...((structured ?? text) !== undefined ? { resetAt: structured ?? text } : {}),
      ...(windows.length ? { windows } : {}),
      // The reset read from the text is the less certain part.
      evidence: text !== undefined ? "text" : "structured",
      retryable: false,
    };
  }
  if (!throttled && hitLimit) {
    const resetAt = claudeTextReset(message, at);
    return {
      class: "usage_limit",
      message,
      ...(resetAt !== undefined ? { resetAt } : {}),
      evidence: "text",
      retryable: false,
    };
  }
  if (terminal === "prompt_too_long" || terminal === "blocking_limit")
    return { class: "context_limit", message, code: terminal, evidence: "structured", retryable: false };
  if (throttled || error === "overloaded" || status === 529)
    return {
      class: "rate_limit",
      message,
      code: error ?? `http_${status}`,
      evidence: "structured",
      retryable: true,
    };
  return {
    class: "provider",
    message,
    ...(error ? { code: error } : status ? { code: `http_${status}` } : {}),
    evidence: "structured",
    retryable: error === "server_error" || (status !== undefined && status >= 500),
  };
}

/** "resets 1:20am (Europe/Rome)": the next such time in that zone after the failure. */
export function claudeTextReset(message: string, at: number) {
  const m = /\bresets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([^)]+)\)/i.exec(message);
  if (!m) return undefined;
  return nextLocalTime(at, hour12(Number(m[1]), m[3]!), Number(m[2] ?? 0), m[4]!.trim());
}

/* ------------------------------------------------------------------ Codex */

/** `TurnError` of the app-server: on `turn/completed` and on `error`. */
export interface CodexTurnError {
  message?: string;
  codexErrorInfo?: unknown;
  additionalDetails?: string | null;
}
/** The newest snapshot per `limitId`, merged as they arrive (sparse updates). */
export function mergeCodexLimits(
  limits: Map<string, CodexRateLimitSnapshot>,
  snapshot: CodexRateLimitSnapshot | null | undefined,
) {
  if (!snapshot) return;
  const id = snapshot.limitId ?? snapshot.limit_id ?? "codex";
  const previous = limits.get(id) ?? {};
  const merged: Record<string, unknown> = { ...previous };
  for (const [key, value] of Object.entries(snapshot))
    if (value !== null && value !== undefined) merged[key] = value;
  limits.set(id, merged as CodexRateLimitSnapshot);
}
const codeOf = (info: unknown): { code?: string; http?: number } => {
  if (typeof info === "string") return { code: info };
  if (info && typeof info === "object") {
    const [code, value] = Object.entries(info)[0] ?? [];
    const http = (value as { httpStatusCode?: unknown } | undefined)?.httpStatusCode;
    return { code, ...(typeof http === "number" ? { http } : {}) };
  }
  return {};
};
const TRANSPORT = new Set([
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
]);

/**
 * Codex's failed turn. `usageLimitExceeded` is the quota; a 429 or
 * `rateLimitExceeded` is too only when a window is exhausted. The reset comes
 * from the exhausted windows, else from the message ("try again at 6:16 PM",
 * in the app-server's local time).
 */
export function codexFailure(
  error: CodexTurnError | null | undefined,
  limits: Iterable<CodexRateLimitSnapshot>,
  at = Date.now(),
  /** What the session signs in with, as the adapter ascertained it (`codexCredential`); unknown: none. */
  credential?: Credential,
): TurnFailure {
  const message = clip(
    String(error?.message || error?.additionalDetails || "Codex turn failed"),
  );
  const { code, http } = codeOf(error?.codexErrorInfo);
  // The account refused, by the app-server's own code or HTTP status: before any other reading.
  // What a refused credential needs is the session's ascertained method's; unknown, nothing.
  if (http === 402 || code === "unauthorized" || http === 401 || http === 403)
    return { class: "auth", message, code: code ?? `http_${http}`, evidence: "structured", retryable: false, ...needOf({ code, status: http, credential }) };
  const snapshots = [...limits];
  const exhausted = snapshots.flatMap((s) =>
    (["primary", "secondary"] as const).flatMap((position) => {
      const w = s[position];
      const used = w?.usedPercent ?? w?.used_percent;
      return typeof used === "number" && used >= 100
        ? [{ window: `${s.limitId ?? s.limit_id ?? "codex"}:${position}`, resetsAt: w?.resetsAt ?? w?.resets_at }]
        : [];
    }),
  );
  const reached = snapshots.some(
    (s) => (s as { rateLimitReachedType?: unknown }).rateLimitReachedType || (s as { spendControlReached?: unknown }).spendControlReached,
  );
  const quota =
    code === "usageLimitExceeded" ||
    ((code === "rateLimitExceeded" || http === 429) && (exhausted.length > 0 || reached));
  if (quota) {
    const resets = exhausted.map((w) => validResetAt((Number(w.resetsAt) || NaN) * 1000, at));
    const structured =
      resets.length && resets.every((r) => r !== undefined)
        ? Math.max(...(resets as number[]))
        : undefined;
    const text = structured === undefined ? codexTextReset(message, at) : undefined;
    return {
      class: "usage_limit",
      message,
      ...(code ? { code } : {}),
      ...((structured ?? text) !== undefined ? { resetAt: structured ?? text } : {}),
      ...(exhausted.length ? { windows: exhausted.map((w) => w.window) } : {}),
      evidence: text !== undefined ? "text" : "structured",
      retryable: false,
    };
  }
  if (code === "rateLimitExceeded" || http === 429 || code === "serverOverloaded")
    return { class: "rate_limit", message, code: code ?? "http_429", evidence: "structured", retryable: true };
  if (code === "contextWindowExceeded")
    return { class: "context_limit", message, code, evidence: "structured", retryable: false };
  if (code && TRANSPORT.has(code))
    return { class: "transport", message, code, evidence: "structured", retryable: true };
  return {
    class: "provider",
    message,
    ...(code ? { code } : {}),
    evidence: "structured",
    retryable: code === "internalServerError",
  };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** "try again at 6:16 PM." or "try again at Oct 12, 2026 6:16 PM.", in local time. */
export function codexTextReset(message: string, at: number, timeZone?: string) {
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const dated = /try again at ([A-Z][a-z]{2}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(message);
  if (dated) {
    const month = MONTHS.indexOf(dated[1]!.toLowerCase());
    if (month < 0) return undefined;
    const value = zonedTime(
      Number(dated[3]),
      month,
      Number(dated[2]),
      hour12(Number(dated[4]), dated[6]!),
      Number(dated[5]),
      zone,
    );
    return validResetAt(value, at);
  }
  const time = /try again at (\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(message);
  if (!time) return undefined;
  return nextLocalTime(at, hour12(Number(time[1]), time[3]!), Number(time[2]), zone);
}

/* ------------------------------------------------------------ Local times */

const hour12 = (hour: number, meridiem: string) =>
  (hour % 12) + (meridiem.toLowerCase() === "pm" ? 12 : 0);
/** Milliseconds the zone is ahead of UTC at `at`. */
function offset(at: number, zone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  );
  const local = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return local - Math.floor(at / 1000) * 1000;
}
/** The instant a wall-clock time in `zone` names (the later one across a DST change). */
function zonedTime(year: number, month: number, day: number, hour: number, minute: number, zone: string) {
  const wall = Date.UTC(year, month, day, hour, minute);
  let guess = wall - offset(wall, zone);
  guess = wall - offset(guess, zone);
  return guess;
}
/** The first `hour:minute` in `zone` at or after `at` (a minute of slack for rounding). */
export function nextLocalTime(at: number, hour: number, minute: number, zone: string) {
  if (hour > 23 || minute > 59) return undefined;
  let date: Intl.DateTimeFormatPart[];
  try {
    date = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    }).formatToParts(at);
  } catch {
    return undefined; // an unknown zone name
  }
  const part = (type: string) => Number(date.find((p) => p.type === type)?.value);
  for (const days of [0, 1, 2]) {
    const value = zonedTime(part("year"), part("month") - 1, part("day") + days, hour, minute, zone);
    if (value >= at - 60_000) return validResetAt(value, at);
  }
  return undefined;
}
