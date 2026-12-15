/**
 * An account a turn cannot use now: turned off, removed, or signing in (Codex, Claude, Gemini).
 * The turn does not open; its message keeps the account's own words; `code` is a bounded code for
 * closed words (an agent's «It could not start», docs/archive-compatibility.md, departure E).
 */
/** The closed words a started chat's starter reads for it (start-words.ts): it is not retried. */
export const ACCOUNT_UNAVAILABLE_WORDS = "Its account is unavailable (turned off, removed or signing in): choose another account for it";
export class AccountUnavailable extends Error {
  readonly code = "ACCOUNT_UNAVAILABLE";
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "AccountUnavailable";
  }
}
