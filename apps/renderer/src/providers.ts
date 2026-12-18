import type { CSSProperties } from "react";
import {
  instanceId,
  planLabel,
  type Appearance,
  type ProviderAccount,
  type ModelCatalog,
  type ModelSelection,
} from "@cadrega/contracts";

/**
 * An account's colour: its mark, the picker's accent (the effort's word, Speed,
 * the sparks) and the four colours of the effort bar's scene. Violet is Codex's own,
 * as the picker drew it before; Blue, Sage, Terracotta and Graphite are the colours
 * of Muse Code, Diagnostic, Claude and Grok. Mistral is Mistral Vibe's: the orange
 * stripe of its logo for the mark, its amber and yellow for the accent and the spark,
 * and its stripes, red to yellow, for the scene, so its swatch is the logo's flame.
 * The light values deepen the accents, as the picker's light theme does.
 */
export interface ProviderPreset {
  id: string;
  name: string;
  mark: string;
  accent: string;
  spark: string;
  scene: [string, string, string, string];
  light: { mark: string; accent: string; spark: string };
}
export const PRESETS: ProviderPreset[] = [
  { id: "violet", name: "Violet", mark: "#838aff", accent: "#bca7f0", spark: "#eedcff", scene: ["#514a92", "#8274cf", "#b493e0", "#6474bf"], light: { mark: "#5d56d8", accent: "#5532ae", spark: "#7349df" } },
  { id: "blue", name: "Blue", mark: "#459cff", accent: "#459cff", spark: "#b7dbff", scene: ["#1d4d98", "#2f7de2", "#7ab5ff", "#3c67cc"], light: { mark: "#1f6fe0", accent: "#1f5fc4", spark: "#3d82e8" } },
  { id: "aqua", name: "Aqua", mark: "#3fbfce", accent: "#8ed7e0", spark: "#d7f7fb", scene: ["#1f5c66", "#3a99a8", "#8ed7e0", "#3a7d9b"], light: { mark: "#13808f", accent: "#13707d", spark: "#2a95a5" } },
  { id: "green", name: "Green", mark: "#5cc38d", accent: "#98d6b2", spark: "#daf6e6", scene: ["#2c6348", "#4b996f", "#96d4b0", "#3f8371"], light: { mark: "#268250", accent: "#237a4b", spark: "#35a068" } },
  { id: "sage", name: "Sage", mark: "#b6bebc", accent: "#b9cdbf", spark: "#def5e5", scene: ["#546260", "#879c93", "#b2c7b9", "#727e80"], light: { mark: "#414947", accent: "#5d8369", spark: "#77b188" } },
  { id: "amber", name: "Amber", mark: "#e2a543", accent: "#eec47f", spark: "#fff0d0", scene: ["#76572a", "#ba8a40", "#ebc17e", "#a3763d"], light: { mark: "#a26a12", accent: "#94600f", spark: "#c7861f" } },
  { id: "mistral", name: "Mistral", mark: "#ff8205", accent: "#ffb84d", spark: "#ffe27a", scene: ["#e10500", "#fa500f", "#ff8205", "#ffd800"], light: { mark: "#c94f00", accent: "#b54700", spark: "#e06b00" } },
  { id: "terracotta", name: "Terracotta", mark: "#c6785c", accent: "#dda48a", spark: "#ffe0b4", scene: ["#79504a", "#c48061", "#e7b78c", "#a96c54"], light: { mark: "#b0603f", accent: "#ae5a32", spark: "#da7a4e" } },
  { id: "coral", name: "Coral", mark: "#ef7262", accent: "#f3a59b", spark: "#ffe2dd", scene: ["#793b35", "#c25f55", "#eea097", "#a64d49"], light: { mark: "#c4452f", accent: "#b23a2c", spark: "#d9564a" } },
  { id: "pink", name: "Pink", mark: "#e67daa", accent: "#efadcb", spark: "#ffe2ef", scene: ["#763f5a", "#bc668f", "#eaa6c6", "#9f567c"], light: { mark: "#bb4079", accent: "#a8336a", spark: "#cf4f8b" } },
  { id: "graphite", name: "Graphite", mark: "#f5f5f5", accent: "#d5d4df", spark: "#ffffff", scene: ["#53565e", "#92949d", "#d0d0d5", "#6e737e"], light: { mark: "#0a0a0a", accent: "#625f81", spark: "#7e79af" } },
];
/** Codex's own colour, and the order new accounts take the free ones in. */
export const CODEX_PRESET = "violet";
export const CLAUDE_PRESET = "terracotta";
export const ANTIGRAVITY_PRESET = "amber";
const AUTO = [
  "violet",
  "aqua",
  "pink",
  "green",
  "amber",
  "coral",
  "blue",
  "sage",
  "terracotta",
  "graphite",
];
export const presetById = (id: string | undefined) =>
  PRESETS.find((p) => p.id === id);
/**
 * The colour a provider wears where the person chose none and cannot choose one
 * (Grok, Meta, the diagnostic stream): the presets that were made from their marks.
 * OpenCode's card and picker wear Graphite, its monochrome mark's, until the person
 * chooses it a colour; Mistral Vibe's wear Mistral, its logo's orange and flame (the
 * colour the native shell draws its «M» in too), until then.
 */
export const NATIVE_PRESETS: Record<string, string> = {
  codex: CODEX_PRESET,
  claude: CLAUDE_PRESET,
  antigravity: ANTIGRAVITY_PRESET,
  grok: "graphite",
  meta: "blue",
  opencode: "graphite",
  mistral: "mistral",
  demo: "sage",
};
/** An account's colour as its card and its sub-agents show it: its own, or its provider's. */
export const cardPreset = (entry: { provider: string; preset?: ProviderPreset }) =>
  entry.preset ?? presetById(NATIVE_PRESETS[entry.provider]);
/**
 * Providers whose sub-agents have a palette of their own (OpenCode's twelve graphite
 * shades, Mistral Vibe's pixel cats in their coats, AgentAvatar.tsx): with the switch on
 * they take shades of a colour the person chose for the account, never of the provider's
 * own preset, which would flatten them into greys (Graphite's mark is #f5f5f5) or dye
 * every cat one orange, its black, white and yellow cats gone. The native shell's port
 * (tint.rs `OWN_AGENT_PALETTE`) leaves them out of `native_preset` for the same reason.
 */
export const OWN_AGENT_PALETTE: ReadonlySet<string> = new Set(["opencode", "mistral"]);
/** The colour an account's sub-agents take with the switch on: none keeps their own. */
export const agentPreset = (entry: { provider: string; preset?: ProviderPreset }) =>
  OWN_AGENT_PALETTE.has(entry.provider) ? entry.preset : cardPreset(entry);

/** The swatch of a preset: its scene's body to its light end. */
export const swatchOf = (p: ProviderPreset) =>
  `linear-gradient(135deg,${p.scene[1]} 0%,${p.scene[2]} 62%,${p.scene[3]} 100%)`;

/**
 * The CSS variables that tint a mark, the picker and a scene with a preset. Violet
 * leaves Ultra's hand-drawn lights as they are; any other preset derives them from
 * its own colours, with the reference's alphas (model-picker.css).
 */
export function tintStyle(p: ProviderPreset | undefined): CSSProperties {
  if (!p) return {};
  const [c1, c2, c3, c4] = p.scene,
    { accent, spark } = p.light;
  const ultra: Record<string, string> =
    p.id === CODEX_PRESET
      ? {}
      : {
          "--ultra-veil-1": c1 + "a8",
          "--ultra-veil-2": c2 + "59",
          "--ultra-veil-3": c3 + "5e",
          "--ultra-veil-4": c4 + "a6",
          "--ultra-orbit-1": c3 + "66",
          "--ultra-orbit-2": p.spark + "a8",
          "--ultra-orbit-3": c2 + "77",
          "--ultra-corona": p.spark + "7a",
          "--ultra-glow-1": c3 + "20",
          "--ultra-glow-2": c3 + "73",
          "--ultra-glow-3": c2 + "38",
          "--ultra-spark": p.spark + "26",
          "--ultra-orbit-1-light": accent + "8c",
          "--ultra-orbit-2-light": accent + "b8",
          "--ultra-orbit-3-light": spark + "99",
          "--ultra-corona-light": accent + "a6",
          "--ultra-glow-1-light": accent + "26",
          "--ultra-glow-2-light": spark + "66",
          "--ultra-glow-3-light": accent + "33",
          "--ultra-spark-light": accent + "26",
        };
  const vars: Record<string, string> = {
    ...ultra,
    "--tint-mark": p.mark,
    "--tint-mark-light": p.light.mark,
    "--tint-accent": p.accent,
    "--tint-accent-light": p.light.accent,
    "--tint-spark": p.spark,
    "--tint-spark-light": p.light.spark,
    "--c1": c1,
    "--c2": c2,
    "--c3": c3,
    "--c4": c4,
  };
  return vars as CSSProperties;
}

export type Adapter = ModelSelection["provider"];
export type ProviderPrefs = Appearance["providers"];
const ADAPTERS: Adapter[] = ["claude", "codex", "grok", "meta", "antigravity", "opencode", "mistral", "demo"];
const LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  grok: "Grok",
  meta: "Muse Code",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  mistral: "Mistral Vibe",
  demo: "Diagnostic",
};
export const adapterLabel = (provider: string) => LABELS[provider] ?? provider;
export const adapterOf = (id: string) =>
  id.slice(0, id.indexOf(":")) as Adapter;

export interface ProviderEntry {
  /** The instance id: claude:default, codex:default, or a managed account. */
  id: string;
  provider: Adapter;
  name: string;
  /** The default account read from a CLI, or a managed one. */
  account?: ProviderAccount;
  preset?: ProviderPreset;
  hidden: boolean;
  /** An account switched off in Settings: out of the picker, kept in the list. */
  disabled: boolean;
  /** The catalogue lists its models. */
  ready: boolean;
  /** Why it lists nothing: the catalogue's error, or the account's state. */
  error?: string;
}

/** An API key, however a sign-in or a usage report words it: «apiKey», «api_key», «API key». */
const API_KEY = /^api[\s_-]?key$/i;
/**
 * The account's plan comes from its sign-in; usage is a fallback for older catalogs, and the only
 * source for a provider with no account of Cadrega's own (Mistral Vibe's «Pro», read from its
 * `_account/read`). A key reported as the plan reads as a key's account does.
 */
export function providerPlan(entry: ProviderEntry, fallback?: string) {
  const account = entry.account;
  if (
    (account?.provider === "claude" && account.kind === "apiKey") ||
    API_KEY.test(account?.authType ?? "")
  ) return "API key";
  if (account && account.state !== "connected") return "";
  const plan = account?.plan?.trim() || fallback?.trim();
  return plan && API_KEY.test(plan) ? "API key" : planLabel(plan);
}

/**
 * Every provider instance in the person's order. Instances the saved order does not
 * know yet (a new account, a CLI installed later) go after the last one of their
 * kind, or where their kind stands in the default order.
 */
export function providerEntries(
  catalog: ModelCatalog,
  prefs: ProviderPrefs,
): ProviderEntry[] {
  const found = new Map<string, ProviderEntry>();
  const add = (id: string, provider: Adapter, name: string) => {
    if (!found.has(id))
      found.set(id, {
        id,
        provider,
        name,
        hidden: false,
        disabled: false,
        ready: false,
      });
    return found.get(id)!;
  };
  for (const account of catalog.accounts ?? [])
    add(account.id, account.provider ?? "codex", account.name).account =
      account;
  for (const m of catalog.models)
    add(
      instanceId(m),
      m.provider,
      m.accountName ?? adapterLabel(m.provider),
    ).ready = true;
  for (const provider of Object.keys(catalog.errors) as Adapter[])
    if (provider !== "codex")
      add(`${provider}:default`, provider, adapterLabel(provider));
  const rank = (e: ProviderEntry) => {
    const kind = ADAPTERS.indexOf(e.provider);
    return kind < 0 ? ADAPTERS.length : kind;
  };
  // Accounts keep the order the registry lists them in: the default first.
  const byDefault = [...found.values()].sort((a, b) => rank(a) - rank(b));
  const ordered = prefs.order.flatMap((id) =>
    found.has(id) ? [found.get(id)!] : [],
  );
  for (const entry of byDefault) {
    if (ordered.includes(entry)) continue;
    let at = -1;
    ordered.forEach((e, i) => {
      if (e.provider === entry.provider || rank(e) < rank(entry)) at = i;
    });
    ordered.splice(at + 1, 0, entry);
  }
  // Keep Codex's existing automatic colours; Claude's own account starts in its
  // original terracotta, then new accounts take colours that are still free.
  const taken = new Set(
    ordered
      .filter((e) => e.provider === "codex" || e.provider === "claude")
      .map((e) => prefs.colors[e.id])
      .filter((id) => !!presetById(id)),
  );
  const coloured = [
    ...byDefault.filter((e) => e.provider === "codex"),
    ...byDefault.filter((e) => e.provider === "claude"),
  ];
  for (const e of coloured) {
    let id = prefs.colors[e.id];
    if (!presetById(id)) {
      id =
        e.id === "claude:default"
          ? CLAUDE_PRESET
          : e.id === "codex:default" && !taken.has(CODEX_PRESET)
            ? CODEX_PRESET
            : (AUTO.find((p) => !taken.has(p)) ?? CODEX_PRESET);
      taken.add(id);
    }
    e.preset = presetById(id);
  }
  for (const e of ordered) {
    // Adding a provider must not reassign the colours of existing accounts.
    if (e.provider === "antigravity")
      e.preset = presetById(prefs.colors[e.id]) ?? presetById(ANTIGRAVITY_PRESET);
    // OpenCode's and Mistral Vibe's colour only once the person chose one: until then
    // OpenCode's own graphite, Mistral's own orange (NATIVE_PRESETS), and their sub-agents' own palettes.
    if (e.provider === "opencode" || e.provider === "mistral") e.preset = presetById(prefs.colors[e.id]);
    e.hidden = prefs.hidden.includes(e.id);
    e.disabled = e.account?.enabled === false;
    e.error =
      catalog.accountErrors?.[e.id] ??
      (e.ready || (e.account && e.id !== `${e.provider}:default`)
        ? undefined
        : catalog.errors[e.provider]);
  }
  return ordered;
}

/** The first preset no account has, for a new one. */
export function freePreset(entries: ProviderEntry[]) {
  const taken = new Set(entries.map((e) => e.preset?.id));
  return AUTO.find((p) => !taken.has(p)) ?? CODEX_PRESET;
}
/** "Codex N" with the first number no provider is named after. */
export function freeCodexName(entries: ProviderEntry[]) {
  return freeAccountName(entries, "codex");
}
/** "Claude N" with the first number no provider is named after. */
export function freeClaudeName(entries: ProviderEntry[]) {
  return freeAccountName(entries, "claude");
}
/** "Gemini N" with the first number no provider is named after (a Gemini account is an Antigravity one). */
export function freeGeminiName(entries: ProviderEntry[]) {
  return freeAccountName(entries, "antigravity", "Gemini");
}
function freeAccountName(
  entries: ProviderEntry[],
  provider: "codex" | "claude" | "antigravity",
  label = adapterLabel(provider),
) {
  let n = 2;
  while (entries.some((e) => e.name === `${label} ${n}`)) n++;
  return `${label} ${n}`;
}
