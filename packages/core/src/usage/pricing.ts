import type { Tier, Tokens } from "./transcripts";

/**
 * API list prices per token, from LiteLLM's public table (the source T3 Code
 * uses): a trimmed copy ships with Cadrega (rates.json, `node
 * scripts/usage-rates.mjs`), and a fresh one is fetched at most once a day
 * when someone opens the usage window. The cost is an estimate of what the
 * same tokens would cost on the API, not what a subscription charged.
 *
 * Better than a flat rate: hour-long cache writes are priced as such (Claude
 * records them apart), and Codex's priority and flex tiers use their own rates.
 */

/** input, output, cache read, cache write (5 minutes), cache write (1 hour). */
export type Rate = [number, number, number, number, number];
export interface ModelRates {
  s: Rate;
  /** Priority ("fast") tier, when it has its own rates or a multiplier. */
  p?: Rate;
  f?: Rate;
}
export interface RateTable {
  fetchedAt: number | null;
  source: "litellm" | "bundled";
  models: Record<string, ModelRates>;
}

export const LITELLM_URL = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

/** The model families Cadrega's harnesses run. */
const FAMILY = /^(claude-|gpt-|o[1-9]|codex-|grok-|gemini-|muse-)/;
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);

/** The trimmed table from LiteLLM's document: one entry per bare model name. */
export function ratesFromLiteLLM(doc: Record<string, unknown>, fetchedAt: number): RateTable {
  const models: Record<string, ModelRates> = {};
  const bareKeys = new Set<string>();
  const read = (entry: Record<string, unknown>, suffix: string, base?: Rate): Rate | null => {
    const input = num(entry[`input_cost_per_token${suffix}`]);
    const output = num(entry[`output_cost_per_token${suffix}`]);
    if (input === null || output === null) return null;
    // A missing cache rate keeps the standard tier's ratio, or the input rate.
    const scaled = (i: number) => (base && base[0] > 0 ? (base[i]! / base[0]) * input : input);
    const read = num(entry[`cache_read_input_token_cost${suffix}`]) ?? scaled(2);
    const write = num(entry[`cache_creation_input_token_cost${suffix}`]) ?? scaled(3);
    const hour = num(entry[`cache_creation_input_token_cost_above_1hr${suffix}`]) ?? (base ? scaled(4) : write);
    return [input, output, read, write, hour];
  };
  for (const [name, value] of Object.entries(doc)) {
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    const key = name.toLowerCase();
    // Bare names, plus Meta's (`meta/muse-*`) and Google's newer Gemini 4 (`gemini/gemini-*`)
    // entries that LiteLLM publishes only under their provider prefix. Bare entries win on ties.
    const isMeta = key.startsWith("meta/muse-");
    const isGemini = key.startsWith("gemini/gemini-");
    if (key.includes("/") && !isMeta && !isGemini) continue;
    const bare = isMeta ? key.slice(5) : isGemini ? key.slice(7) : key;
    if (bare.includes("/") || !FAMILY.test(bare)) continue;
    if ((isMeta || isGemini) && bareKeys.has(bare)) continue;
    const s = read(entry, "");
    if (!s || (s[0] === 0 && s[1] === 0)) continue;
    const rates: ModelRates = { s };
    const fast = num((entry.provider_specific_entry as Record<string, unknown> | undefined)?.fast);
    const p = read(entry, "_priority", s) ?? (fast ? (s.map((v) => v * fast) as Rate) : null);
    const f = read(entry, "_flex", s);
    if (p) rates.p = p;
    if (f) rates.f = f;
    models[bare] = rates;
    if (!isMeta && !isGemini) bareKeys.add(bare);
  }
  return { fetchedAt, source: "litellm", models };
}

/** Bare family names are ambiguous across generations: never guessed. */
const AMBIGUOUS = new Set(["<synthetic>", "synthetic", "opus", "sonnet", "haiku", "fable", "grok", "default"]);

const PER_MILLION = 1e-6;
/** Mistral's input, output and cache-read prices per million tokens; a cache write costs the input's. */
const mistralRates = (input: number, output: number, cached: number): ModelRates => ({
  s: [input * PER_MILLION, output * PER_MILLION, cached * PER_MILLION, input * PER_MILLION, input * PER_MILLION],
});
/**
 * Mistral's own list prices for the models Mistral Vibe runs, by the ids and aliases its catalog
 * gives them (docs.mistral.ai/inference/pricing, Standard, read 18 December 2026). LiteLLM keeps
 * Mistral's models under `mistral/` and lags its previews, and its daily table replaces the shipped
 * one whole: these stand beside whatever table is loaded. Mistral Medium 3.5
 * (`mistral-medium-latest`) is on no Mistral price list (deprecated on 31 October 2026): unpriced,
 * as are the other publishers' models Vibe hosts (GLM, DeepSeek).
 */
export const MISTRAL_RATES: Readonly<Record<string, ModelRates>> = (() => {
  const large = mistralRates(0.7, 2.1, 0.07);
  const flash = mistralRates(0.21, 0.6, 0.025);
  const nano = mistralRates(0.105, 0.3, 0.0125);
  return {
    "mistral-large-4-0": large,
    "mistral-large-4": large,
    "mistral-5-0-flash": flash,
    "mistral-5-flash": flash,
    "mistral-flash-5-0": flash,
    "mistral-5-0-nano": nano,
    "mistral-5-nano": nano,
    "mistral-nano-5-0": nano,
  };
})();

/** The table's entry for a transcript's model name, or null. */
export function lookup(table: RateTable, model: string): ModelRates | null {
  let key = model.trim().toLowerCase();
  // `claude-fable-5-1[1m]`: Claude Code's 1M-context variant, priced at the base tier.
  const bracket = key.indexOf("[");
  if (bracket !== -1) key = key.slice(0, bracket);
  const slash = key.lastIndexOf("/");
  if (slash !== -1) key = key.slice(slash + 1);
  if (!key || AMBIGUOUS.has(key)) return null;
  return (
    table.models[key] ??
    // A dated snapshot (`claude-haiku-4-5-20251001`) or `-latest` priced as its model.
    table.models[key.replace(/-(\d{8}|latest)$/, "")] ??
    (Object.hasOwn(MISTRAL_RATES, key) ? MISTRAL_RATES[key]! : null)
  );
}

/** Dollars of one model's tokens at a tier, and what its cache saved. */
export function price(rates: ModelRates | null, tier: Tier | undefined, t: Tokens) {
  if (!rates) return null;
  const r = (tier === "priority" ? rates.p : tier === "flex" ? rates.f : undefined) ?? rates.s;
  const hour = Math.min(t.cacheWrite, t.cacheWrite1h ?? 0);
  return {
    cost: t.input * r[0] + t.output * r[1] + t.cachedInput * r[2] + (t.cacheWrite - hour) * r[3] + hour * r[4],
    savings: t.cachedInput * Math.max(0, r[0] - r[2]),
  };
}
