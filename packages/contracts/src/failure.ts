/**
 * Why a provider turn failed, as the provider reported it (docs/limits.md).
 * The attempt stays failed; this tells whether waiting, another account or
 * provider, or a plain retry can help.
 *
 * - `usage_limit`: the account's quota is exhausted until it resets.
 * - `rate_limit`: transient throttling or overload; a retry can work.
 * - `context_limit`: the conversation no longer fits the model's window.
 * - `auth`: login, billing or account state refused the request; `need` says
 *   what the account needs from the person, when the provider's answer says it.
 * - `transport`: the connection to the provider broke.
 * - `provider`: any other error the provider reported.
 */
/**
 * What an account needs from the person before its chats can run again
 * (docs/notch.md, «What feeds it»): to sign in again, a valid key, or a payment
 * that goes through. A closed set of words: a provider's own text never travels
 * with it (it can hold an e-mail, a key's fragment, a URL with a token).
 */
export type AccountNeed = "signin" | "key" | "billing";
export const ACCOUNT_NEEDS: readonly AccountNeed[] = ["signin", "key", "billing"];
export const isAccountNeed = (value: unknown): value is AccountNeed =>
  typeof value === "string" && (ACCOUNT_NEEDS as readonly string[]).includes(value);
/** Each account (provider instance id, `claude:work`) that needs the person, in this run of the core. */
export type AccountNeeds = Record<string, AccountNeed>;
export interface TurnFailure {
  class:
    | "usage_limit"
    | "rate_limit"
    | "context_limit"
    | "auth"
    | "transport"
    | "provider";
  /** The provider's own words, at most 4096 characters. */
  message: string;
  /** The provider's code: `rate_limit`, `usageLimitExceeded`, `http_429`… */
  code?: string;
  /** When the limit resets, epoch milliseconds; absent when the provider did not say. */
  resetAt?: number;
  /** The exhausted windows: `five_hour`, `seven_day`, `primary`… */
  windows?: string[];
  /** `structured`: native fields; `text`: read from the provider's message, less certain. */
  evidence: "structured" | "text";
  /** True when the same request may succeed without waiting for a reset. */
  retryable: boolean;
  /** With `auth`: what the account needs from the person, as the classifier read it (absent: not said). */
  need?: AccountNeed;
}

export const MAX_FAILURE_MESSAGE = 4096;

/** The windows of a usage limit are at most this far away: anything later is not a reset time. */
export const MAX_RESET_DELAY = 31 * 24 * 60 * 60 * 1000;

/** A reset time within reason after `at`, or undefined. */
export function validResetAt(value: unknown, at: number): number | undefined {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value > at - 60_000 &&
    value <= at + MAX_RESET_DELAY
    ? Math.round(value)
    : undefined;
}
