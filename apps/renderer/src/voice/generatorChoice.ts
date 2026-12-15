import type { VoiceEngineStatus } from "@cadrega/contracts";

/** Who a one-shot generator is: a provider, one of its accounts when it has several, a model. Left out: «automatic». */
export interface GeneratorChoice {
  provider?: string;
  account?: string;
  model?: string;
}
export type GeneratorStatus = VoiceEngineStatus & { modelsByAccount?: Record<string, Array<{ id: string; label: string }>> };

/**
 * The account the lines show: the one saved, even when it is gone (`gone`: shown as not available,
 * never another account in its place); none saved, the first.
 */
export function shownAccount(generator: GeneratorStatus | undefined, value: GeneratorChoice): { id?: string; gone: boolean } {
  const accounts = generator?.accounts ?? [];
  if (value.account) return { id: value.account, gone: !accounts.some((a) => a.id === value.account) };
  return { id: accounts[0]?.id, gone: false };
}

/** The models a generator offers on one account (its own when the core lists them per account). */
export function modelsOf(generator: GeneratorStatus, account?: string) {
  return (account && generator.modelsByAccount?.[account]) || generator.models || [];
}

/**
 * What the lines store when the person picks (`pinned`, titles): exactly what they then show, the
 * provider with its first account and that account's first model, written at the moment of
 * choosing, so a later change in the catalog's order never changes them silently. Not pinned
 * (dictation's cleanup, unchanged): the provider alone, as before.
 */
export function pick(generator: GeneratorStatus | undefined, provider: string, pinned: boolean, account?: string): GeneratorChoice {
  if (!pinned || !generator) return { provider };
  const accounts = generator.accounts ?? [];
  const chosen = account ?? accounts[0]?.id;
  const model = modelsOf(generator, chosen)[0]?.id;
  return { provider, ...(chosen && accounts.length ? { account: chosen } : {}), ...(model ? { model } : {}) };
}
