import type { OrchestraSettings, OrchestraSettingsPatch } from "@cadrega/contracts";

/**
 * What Settings › Orchestra writes for its providers, apart from the page so a test can go
 * through it without drawing anything. Every change is a patch of what the person changed
 * (contracts' `applyOrchestraPatch`). The sizes' are `choosePreset` and `changeNumber`
 * (OrchestraSize.tsx), an account's `allowAccount` (OrchestraAccounts.tsx), the budget's
 * `parseBudget` (OrchestraBudget.tsx).
 */

/** The providers the app knows, in the app's order. */
export const PROVIDER_ORDER = ["claude", "codex", "grok", "meta", "antigravity", "opencode", "mistral", "demo"];

/**
 * The providers the page shows, in the app's order: every one the app runs, those the
 * catalogue offers and those the settings name. The diagnostic one is not among them unless
 * the settings name it: the core offers it to agents only then (a person's app runs with it
 * for the app's own checks, and agents took it for a provider like the others).
 */
export function knownProviders(settings: Pick<OrchestraSettings, "providers">, catalogue: string[]): string[] {
  const rank = (p: string) => PROVIDER_ORDER.indexOf(p) + 1 || 99;
  return [...new Set([...PROVIDER_ORDER.filter((p) => p !== "demo"), ...catalogue.filter((p) => p !== "demo"), ...settings.providers])].sort(
    (a, b) => rank(a) - rank(b),
  );
}

/** An empty list means every provider: each one is allowed until the person narrows it. */
export const providerAllowed = (settings: Pick<OrchestraSettings, "providers">, provider: string) =>
  !settings.providers.length || settings.providers.includes(provider);

/** The last provider allowed cannot be turned off: an empty list would mean every one again. */
export const providerLocked = (settings: Pick<OrchestraSettings, "providers">, known: string[], provider: string) =>
  providerAllowed(settings, provider) && known.filter((p) => providerAllowed(settings, p)).length === 1;

/**
 * The change a provider's switch makes: that provider, on or off, and the providers the page
 * shows. The core applies it to the saved list: every one on is the empty list again, so a
 * provider signed in later is allowed too; the last one on stays.
 */
export function toggleProvider(known: string[], provider: string, on: boolean): OrchestraSettingsPatch {
  return { providers: { set: { [provider]: on }, known } };
}

/** The budgets one press away, beside the field; 0 is none. */
export const QUICK_BUDGETS = [5, 15, 25, 50, 0] as const;
