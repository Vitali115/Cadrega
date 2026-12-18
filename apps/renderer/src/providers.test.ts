import { describe, expect, it } from "vitest";
import type {
  ClaudeAccount,
  CodexAccount,
  ModelCatalog,
  ModelDescriptor,
} from "@cadrega/contracts";
import {
  NATIVE_PRESETS,
  OWN_AGENT_PALETTE,
  PRESETS,
  adapterLabel,
  agentPreset,
  cardPreset,
  freeCodexName,
  freeClaudeName,
  freePreset,
  providerEntries,
  providerPlan,
  tintStyle,
  presetById,
  swatchOf,
  type ProviderPrefs,
} from "./providers";
import { PAGE, contrast } from "./agentShades";

const model = (
  provider: ModelDescriptor["provider"],
  id: string,
  account?: string,
  name?: string,
): ModelDescriptor => ({
  provider,
  model: id,
  label: id,
  description: "",
  efforts: [],
  effort: "",
  fast: false,
  isDefault: true,
  ...(account ? { providerInstanceId: account, accountName: name } : {}),
});
const account = (
  id: string,
  name: string,
  extra: Partial<CodexAccount> = {},
): CodexAccount => ({
  id,
  name,
  managed: id !== "codex:default",
  enabled: true,
  state: "connected",
  ...extra,
});
const claude = (
  id: string,
  name: string,
  extra: Partial<ClaudeAccount> = {},
): ClaudeAccount => ({
  ...account(id, name),
  managed: id !== "claude:default",
  provider: "claude",
  kind: "account",
  ...extra,
});
const catalog = (extra: Partial<ModelCatalog> = {}): ModelCatalog => ({
  accounts: [
    account("codex:default", "Codex"),
    account("codex:a", "Lavoro"),
    account("codex:b", "Personale"),
  ],
  models: [
    model("codex", "gpt-6-astra"),
    model("codex", "gpt-6-astra", "codex:a", "Lavoro"),
    model("codex", "gpt-6-astra", "codex:b", "Personale"),
    model("claude", "claude-opus-5-5"),
    model("meta", "muse-spark-1-3"),
    model("demo", "diagnostic"),
  ],
  errors: { grok: "CLI not found" },
  ...extra,
});
const none: ProviderPrefs = { order: [], colors: {}, hidden: [], subagentTint: false };

describe("providerEntries", () => {
  it("lists every instance in the default order, accounts in the registry's order", () => {
    expect(providerEntries(catalog(), none).map((e) => e.id)).toEqual([
      "claude:default",
      "codex:default",
      "codex:a",
      "codex:b",
      "grok:default",
      "meta:default",
      "demo:default",
    ]);
  });
  it("names accounts by their own name and marks what lists nothing", () => {
    const entries = providerEntries(catalog(), none);
    expect(entries.find((e) => e.id === "codex:a")?.name).toBe("Lavoro");
    const grok = entries.find((e) => e.id === "grok:default")!;
    expect(grok.ready).toBe(false);
    expect(grok.error).toBe("CLI not found");
  });
  it("keeps the saved order and puts an unknown account after the last of its kind", () => {
    const prefs = {
      ...none,
      order: ["meta:default", "codex:b", "claude:default", "codex:default"],
    };
    expect(providerEntries(catalog(), prefs).map((e) => e.id)).toEqual([
      "meta:default",
      "codex:b",
      "claude:default",
      "codex:default",
      "codex:a",
      "grok:default",
      "demo:default",
    ]);
  });
  it("keeps the default provider colours and gives Codex accounts the free presets", () => {
    const entries = providerEntries(catalog(), none);
    expect(
      entries.filter((e) => e.preset).map((e) => [e.id, e.preset!.id]),
    ).toEqual([
      ["claude:default", "terracotta"],
      ["codex:default", "violet"],
      ["codex:a", "aqua"],
      ["codex:b", "pink"],
    ]);
  });
  it("respects saved colours and skips them for the others", () => {
    const entries = providerEntries(catalog(), {
      ...none,
      colors: { "codex:b": "aqua" },
    });
    expect(entries.find((e) => e.id === "codex:a")?.preset?.id).toBe("pink");
    expect(entries.find((e) => e.id === "codex:b")?.preset?.id).toBe("aqua");
  });
  it("flags hidden instances and switched-off accounts", () => {
    const entries = providerEntries(
      catalog({
        accounts: [
          account("codex:default", "Codex"),
          account("codex:a", "Lavoro", { enabled: false, state: "disabled" }),
        ],
      }),
      { ...none, hidden: ["demo:default"] },
    );
    expect(entries.find((e) => e.id === "demo:default")?.hidden).toBe(true);
    expect(entries.find((e) => e.id === "codex:a")?.disabled).toBe(true);
  });
  it("lists Antigravity from its native catalog and keeps other accounts' colours unchanged", () => {
    const previous = providerEntries(catalog(), none);
    const entries = providerEntries(catalog({ models: [...catalog().models, model("antigravity", "native-model")] }), none);
    const entry = entries.find((e) => e.id === "antigravity:default")!;
    expect(entry).toMatchObject({ provider: "antigravity", name: "Antigravity", ready: true, preset: { id: "amber" } });
    expect(entries.indexOf(entry)).toBe(entries.findIndex((e) => e.id === "demo:default") - 1);
    expect(entries.filter((e) => e.provider !== "antigravity")).toEqual(previous);
    const saved = providerEntries(catalog({ models: [...catalog().models, model("antigravity", "native-model")] }), { ...none, hidden: [entry.id], colors: { [entry.id]: "green" } });
    expect(saved.find((e) => e.id === entry.id)).toMatchObject({ hidden: true, preset: { id: "green" } });
    expect(saved.filter((e) => e.provider !== "antigravity")).toEqual(previous);
  });
  it("keeps an unavailable Antigravity connection visible with its own error", () => {
    const entries = providerEntries(catalog({ errors: { antigravity: "Sign in with the Antigravity CLI" } }), none);
    expect(entries.find((e) => e.id === "antigravity:default")).toMatchObject({ name: "Antigravity", ready: false, error: "Sign in with the Antigravity CLI" });
    expect(entries.find((e) => e.provider === "claude")?.ready).toBe(true);
  });
  it("lists Claude account and API connections as separate instances, including signed-out ones", () => {
    const accounts = [
      ...catalog().accounts!,
      claude("claude:default", "Claude"),
      claude("claude:work", "Claude lavoro", { state: "signedOut" }),
      claude("claude:api", "API progetto", { kind: "apiKey" }),
    ];
    const entries = providerEntries(
      catalog({
        accounts,
        models: [
          ...catalog().models,
          model("claude", "claude-opus-5-5", "claude:api", "API progetto"),
        ],
        errors: { claude: "Default sign-in unavailable" },
        accountErrors: { "claude:work": "Sign in again" },
      }),
      none,
    );
    const rows = entries.filter((e) => e.provider === "claude");
    expect(rows.map((e) => [e.id, e.name, e.ready])).toEqual([
      ["claude:default", "Claude", true],
      ["claude:work", "Claude lavoro", false],
      ["claude:api", "API progetto", true],
    ]);
    expect(rows[1]!.error).toBe("Sign in again");
    expect(rows[2]!.error).toBeUndefined();
    expect(
      new Set(entries.flatMap((e) => (e.preset ? [e.preset.id] : []))).size,
    ).toBe(6);
  });
  it("preserves Claude order, visibility, enabled state, and saved colour independently of Codex", () => {
    const entries = providerEntries(
      catalog({
        accounts: [
          ...catalog().accounts!,
          claude("claude:default", "Claude"),
          claude("claude:api", "API progetto", {
            kind: "apiKey",
            enabled: false,
            state: "disabled",
          }),
          claude("claude:new", "Claude nuovo", { state: "signedOut" }),
        ],
      }),
      {
        order: ["claude:api", "codex:default", "claude:default"],
        hidden: ["claude:default"],
        colors: { "claude:api": "coral", "claude:default": "green" },
        subagentTint: false,
      },
    );
    expect(entries.map((e) => e.id).slice(0, 4)).toEqual([
      "claude:api",
      "codex:default",
      "claude:default",
      "claude:new",
    ]);
    expect(entries.find((e) => e.id === "claude:api")).toMatchObject({
      provider: "claude",
      disabled: true,
      preset: { id: "coral" },
    });
    expect(entries.find((e) => e.id === "claude:default")).toMatchObject({
      hidden: true,
      preset: { id: "green" },
    });
    expect(entries.find((e) => e.id === "codex:default")?.preset?.id).toBe(
      "violet",
    );
  });
  it("keeps the original Claude tint when an old catalogue has no account registry", () => {
    const entry = providerEntries(catalog({ accounts: undefined }), none).find(
      (e) => e.id === "claude:default",
    )!;
    const tint = tintStyle(entry.preset) as Record<string, string>;
    expect(tint["--tint-mark"]).toBe("#c6785c");
    expect(tint["--tint-accent"]).toBe("#dda48a");
    expect(tint["--c2"]).toBe("#c48061");
  });
});

describe("OpenCode", () => {
  const opencode = (extra: Partial<ModelCatalog> = {}) =>
    catalog({
      models: [...catalog().models, model("opencode", "opencode/big-pickle"), model("opencode", "anthropic/claude-sonnet-4-5")],
      ...extra,
    });
  it("is one provider, its CLI's, listed after Antigravity and before the diagnostic stream", () => {
    const entries = providerEntries(opencode(), none);
    expect(entries.map((e) => e.id)).toEqual(["claude:default", "codex:default", "codex:a", "codex:b", "grok:default", "meta:default", "opencode:default", "demo:default"]);
    const entry = entries.find((e) => e.id === "opencode:default")!;
    expect(entry).toMatchObject({ provider: "opencode", name: "OpenCode", ready: true });
    // No colour of its own until the person chooses one: its card wears Graphite, its sub-agents their own.
    expect(entry.preset).toBeUndefined();
  });
  it("keeps a colour the person chose, and moves no other account's", () => {
    const entries = providerEntries(opencode(), { ...none, colors: { "opencode:default": "aqua" } });
    expect(entries.find((e) => e.id === "opencode:default")?.preset?.id).toBe("aqua");
    expect(entries.find((e) => e.id === "codex:a")?.preset?.id).toBe("aqua");
  });
  it("stays listed with its error when its CLI does not answer", () => {
    const entry = providerEntries(catalog({ errors: { opencode: "opencode non trovato" } }), none).find((e) => e.id === "opencode:default")!;
    expect(entry).toMatchObject({ ready: false, name: "OpenCode", error: "opencode non trovato" });
  });
});

describe("Mistral Vibe", () => {
  const mistral = (extra: Partial<ModelCatalog> = {}) =>
    catalog({
      models: [...catalog().models, model("opencode", "opencode/big-pickle"), model("mistral", "devstral-2"), model("mistral", "mistral-medium-3.5")],
      ...extra,
    });
  it("is one provider, vibe-acp's, listed after OpenCode and before the diagnostic stream", () => {
    const entries = providerEntries(mistral(), none);
    expect(entries.map((e) => e.id)).toEqual(["claude:default", "codex:default", "codex:a", "codex:b", "grok:default", "meta:default", "opencode:default", "mistral:default", "demo:default"]);
    expect(entries.find((e) => e.id === "mistral:default")).toMatchObject({ provider: "mistral", name: "Mistral Vibe", ready: true });
    expect(adapterLabel("mistral")).toBe("Mistral Vibe");
  });
  it("wears its own Mistral colour until the person chooses one, and its cats keep their own palette", () => {
    const entry = providerEntries(mistral(), none).find((e) => e.id === "mistral:default")!;
    expect(NATIVE_PRESETS.mistral).toBe("mistral");
    expect(entry.preset).toBeUndefined();
    expect(cardPreset(entry)?.id).toBe("mistral");
    // Its sub-agents are Mistral's pixel cats in their own coats: no dye of one colour with the switch on.
    expect(OWN_AGENT_PALETTE.has("mistral")).toBe(true);
    expect(agentPreset(entry)).toBeUndefined();
  });
  it("has a colour of its own in Settings: its logo's orange, and its stripes for the swatch's flame", () => {
    const own = presetById("mistral")!;
    expect(own).toEqual({
      id: "mistral",
      name: "Mistral",
      mark: "#ff8205",
      accent: "#ffb84d",
      spark: "#ffe27a",
      scene: ["#e10500", "#fa500f", "#ff8205", "#ffd800"],
      light: { mark: "#c94f00", accent: "#b54700", spark: "#e06b00" },
    });
    // Its swatch runs from the logo's vermilion through its orange to its yellow.
    expect(swatchOf(own)).toBe("linear-gradient(135deg,#fa500f 0%,#ff8205 62%,#ffd800 100%)");
    // Its mark, accent and spark read on their pages as every preset's do.
    for (const c of [own.mark, own.accent, own.spark]) expect(contrast(c, PAGE.dark), c).toBeGreaterThanOrEqual(3);
    for (const c of [own.light.mark, own.light.accent, own.light.spark]) expect(contrast(c, PAGE.light), c).toBeGreaterThanOrEqual(3);
    // Among the swatches between Amber and Terracotta, the warm ones, eleven in all.
    expect(PRESETS.map((p) => p.id)).toEqual(["violet", "blue", "aqua", "green", "sage", "amber", "mistral", "terracotta", "coral", "pink", "graphite"]);
  });
  it("never gives Mistral's colour to another account by itself", () => {
    // Codex accounts take the free colours in the same order as before, past the ten: never Mistral's.
    const many = catalog({
      models: Array.from({ length: 12 }, (_, i) => model("codex", "gpt-5", `codex:n${i}`, `Codex ${i + 2}`)),
    });
    const colours = providerEntries(many, none).filter((e) => e.provider === "codex").map((e) => e.preset?.id);
    expect(colours).toHaveLength(15);
    expect(colours).not.toContain("mistral");
    expect(colours.slice(0, 10)).toEqual(["violet", "aqua", "pink", "green", "amber", "coral", "blue", "sage", "terracotta", "graphite"]);
    expect(freePreset(providerEntries(many, none))).toBe("violet");
  });
  it("keeps a colour the person chose, for its card and its cats, and moves no other account's", () => {
    const entries = providerEntries(mistral(), { ...none, colors: { "mistral:default": "aqua" } });
    const entry = entries.find((e) => e.id === "mistral:default")!;
    expect(entry.preset?.id).toBe("aqua");
    expect(agentPreset(entry)?.id).toBe("aqua");
    expect(entries.find((e) => e.id === "codex:a")?.preset?.id).toBe("aqua");
  });
  it("stays listed with its error when vibe-acp does not answer", () => {
    const entry = providerEntries(catalog({ errors: { mistral: "vibe-acp non trovato" } }), none).find((e) => e.id === "mistral:default")!;
    expect(entry).toMatchObject({ ready: false, name: "Mistral Vibe", error: "vibe-acp non trovato" });
  });
  it("reads its plan from its usage, an API key as a key's account", () => {
    const entry = providerEntries(mistral(), none).find((e) => e.id === "mistral:default")!;
    expect(providerPlan(entry, "Pro")).toBe("Pro");
    expect(providerPlan(entry, "api_key")).toBe("API key");
    expect(providerPlan(entry, "API key")).toBe("API key");
    expect(providerPlan(entry)).toBe("");
  });
});

describe("new accounts", () => {
  it("are named Codex N with the first free number", () => {
    const entries = providerEntries(catalog(), none);
    expect(freeCodexName(entries)).toBe("Codex 2");
    const named = entries.map((e) =>
      e.id === "codex:a" ? { ...e, name: "Codex 2" } : e,
    );
    expect(freeCodexName(named)).toBe("Codex 3");
  });
  it("take the first colour no Codex account has", () => {
    expect(freePreset(providerEntries(catalog(), none))).toBe("green");
  });
  it("names Claude connections with their own first free number", () => {
    const entries = providerEntries(
      catalog({
        accounts: [
          ...catalog().accounts!,
          claude("claude:api", "Claude 2", { kind: "apiKey" }),
        ],
      }),
      none,
    );
    expect(freeClaudeName(entries)).toBe("Claude 3");
    expect(freeCodexName(entries)).toBe("Codex 2");
  });
});

describe("providerPlan", () => {
  it("uses the plan from that account before the older usage plan", () => {
    const entry = providerEntries(catalog({ accounts: [account("codex:default", "Codex", { plan: "pro" })] }), none).find((e) => e.id === "codex:default")!;
    expect(providerPlan(entry, "plus")).toBe("Pro");
  });
  it("falls back to usage when the sign-in does not report a plan", () => {
    const entry = providerEntries(catalog(), none).find((e) => e.id === "claude:default")!;
    expect(providerPlan(entry, "max")).toBe("Max");
    expect(providerPlan(entry)).toBe("");
  });
  it("names a plan in one wording, whichever source reported it", () => {
    const entry = (plan: string) => providerEntries(catalog({ accounts: [claude("claude:default", "Claude", { plan })] }), none).find((e) => e.id === "claude:default")!;
    expect(providerPlan(entry("Claude Ultra"))).toBe("Ultra");
    expect(providerPlan(entry("Claude Max"))).toBe("Max");
    const codex = providerEntries(catalog({ accounts: [account("codex:default", "Codex", { plan: "prolite" })] }), none).find((e) => e.id === "codex:default")!;
    expect(providerPlan(codex)).toBe("Pro 5x");
  });
  it("identifies API keys separately from subscriptions", () => {
    const entries = providerEntries(catalog({ accounts: [
      claude("claude:api", "Anthropic API", { kind: "apiKey", plan: "max" }),
      account("codex:default", "OpenAI API", { authType: "apiKey" }),
    ] }), none);
    expect(providerPlan(entries.find((e) => e.id === "claude:api")!, "pro")).toBe("API key");
    expect(providerPlan(entries.find((e) => e.id === "codex:default")!, "plus")).toBe("API key");
  });
  it("does not reuse a cached usage plan for an account that is signed out", () => {
    const entry = providerEntries(catalog({ accounts: [claude("claude:default", "Claude", { state: "signedOut" })] }), none).find(e => e.id === "claude:default")!;
    expect(providerPlan(entry, "Claude Max")).toBe("");
  });
});

describe("tintStyle", () => {
  it("leaves Ultra's own lights alone for violet and derives them for the others", () => {
    const violet = tintStyle(presetById("violet")) as Record<string, string>;
    expect(violet["--ultra-veil-1"]).toBeUndefined();
    expect(violet["--tint-accent"]).toBe("#bca7f0");
    const aqua = tintStyle(presetById("aqua")) as Record<string, string>;
    expect(aqua["--ultra-veil-1"]).toBe("#1f5c66a8");
    expect(aqua["--c3"]).toBe("#8ed7e0");
  });
});
