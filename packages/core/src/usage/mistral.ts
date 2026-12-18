import type { UsageLimits } from "@cadrega/contracts";
import { ProviderFailure } from "../../../providers/src/failure";
import { mistralLimits, type MistralAccount } from "../../../providers/src/mistral-protocol";

/** How long the catalog's reading of the account stands for a read of the usage panel's own. */
export const MISTRAL_ACCOUNT_FRESH_MS = 5 * 60_000;
/** What a signed-out Vibe shows in the usage panel. */
export const MISTRAL_USAGE_SIGNED_OUT = "Sign in to Mistral Vibe with vibe-acp --setup, or set MISTRAL_API_KEY.";

/**
 * Mistral Vibe's allowance in the usage panel (docs/usage.md), as `mistral:default`. Vibe tells
 * its account only to an open session (`_account/read`, mistral-protocol.ts `readMistralAccount`):
 * the catalog's probe reads it (`Catalog.onMistralAccount`, given to `observed`), and every Mistral
 * turn reports its budget as it ends (mistral.ts `reportBudget`, a live update of the service). A
 * read of the service takes the catalog's account when it is at most five minutes old, else asks
 * Vibe itself, once at a time: one probe session, opened, read and deleted (`probeMistral`).
 *
 * The window is the plan's monthly budget (`budget`: the share used, `usagePercentage`, and its
 * reset, `resetAt`). On an API key there is none: the plan reads «API key», billed per token,
 * which the renderer names «Chiave API · Mistral» and «A consumo». Signed out is said as such,
 * never retried as a failure.
 */
export class MistralUsage {
  private seen?: { account: MistralAccount; at: number };
  private probing?: Promise<{ limits: UsageLimits }>;

  constructor(private options: { probe: () => Promise<{ account?: MistralAccount }>; now?: () => number }) {}

  private now() {
    return this.options.now?.() ?? Date.now();
  }

  /** What the catalog's probe read: an account, or nothing (signed out, not installed, an error). */
  observed(account: MistralAccount | undefined) {
    this.seen = account ? { account, at: this.now() } : undefined;
  }

  /** The account's limits now: the catalog's fresh reading, else one probe of Vibe's own. */
  read(): Promise<{ limits: UsageLimits }> {
    const seen = this.seen;
    if (seen && this.now() - seen.at < MISTRAL_ACCOUNT_FRESH_MS) return Promise.resolve({ limits: mistralLimits(seen.account, seen.at) });
    return (this.probing ??= this.probe().finally(() => {
      this.probing = undefined;
    }));
  }

  private async probe(): Promise<{ limits: UsageLimits }> {
    let account: MistralAccount | undefined;
    try {
      ({ account } = await this.options.probe());
    } catch (error) {
      // `requireMistralAuth`: no Mistral login and no API key.
      if (error instanceof ProviderFailure && error.failure.class === "auth")
        return { limits: { checkedAt: this.now(), source: "probe", windows: [], unavailable: { reason: "signedOut", message: MISTRAL_USAGE_SIGNED_OUT } } };
      throw error;
    }
    // Vibe answered neither `_account/read` nor `_identity/read`: a failed read, the last values kept.
    if (!account) throw new Error("Mistral Vibe did not report its account.");
    const at = this.now();
    this.seen = { account, at };
    return { limits: mistralLimits(account, at) };
  }
}
