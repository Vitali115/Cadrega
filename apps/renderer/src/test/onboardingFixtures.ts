import type { ModelCatalog, ModelDescriptor, ProviderVersion, ProviderVersions } from "@cadrega/contracts";

/** The computers the welcome and the versions' panel are tried on: the same facts the core tells. */
export const version = (provider: ProviderVersion["provider"], label: string, more: Partial<ProviderVersion> = {}): ProviderVersion => ({
  provider,
  label,
  installed: null,
  latest: null,
  via: "cli",
  newer: false,
  ...more,
});
export const model = (provider: string, label: string, more: Partial<ModelDescriptor> = {}): ModelDescriptor =>
  ({ provider, model: label.toLowerCase().replaceAll(" ", "-"), label, description: "", efforts: [], effort: "", fast: false, isDefault: false, ...more }) as ModelDescriptor;
export const versions = (list: ProviderVersion[], more: Partial<ProviderVersions> = {}): ProviderVersions => ({ versions: list, checkedAt: Date.UTC(2026, 11, 16, 9, 42), checking: false, ...more });

/** Codex is there and signed in, but two hundred releases behind, with a newer copy inside Codex.app. */
export const OUTDATED: ProviderVersions = versions([
  version("codex", "Codex", {
    installed: "0.158.0",
    latest: "0.178.0",
    newer: true,
    binaryPath: "/opt/homebrew/bin/codex",
    installMethod: "brew",
    updateCommand: "brew upgrade codex",
    canUpdate: true,
    alternateBinaries: [{ path: "/Applications/Codex.app/Contents/Resources/codex", version: "0.178.0", source: "codex-app", newer: true }],
  }),
  version("claude", "Claude Code", { installed: "2.4.1", latest: "2.4.1", via: "cadrega", installMethod: "cadrega" }),
  version("antigravity", "Antigravity", { canInstall: true }),
  version("opencode", "OpenCode", { installed: "1.4.23", latest: "1.4.23", binaryPath: "/usr/local/bin/opencode", installMethod: "npm", updateCommand: "npm install -g opencode-ai@latest", customBinaryPath: "/usr/local/bin/opencode" }),
  version("grok", "Grok", { via: "self", canInstall: true, installCommand: "curl -fsSL https://x.ai/cli/install.sh | bash" }),
  version("meta", "Muse", { via: "self", installCommand: "curl -fsSL https://meta.ai/muse/install.sh | bash" }),
]);
export const OUTDATED_CATALOG: ModelCatalog = {
  models: [model("codex", "GPT-6.1 Sol", { isDefault: true }), model("codex", "GPT-6 Astra")],
  accounts: [{ id: "codex:default", provider: "codex", name: "Codex", enabled: true, state: "connected", plan: "pro" }] as ModelCatalog["accounts"],
  errors: {},
};

/** A new computer: nothing installed but what Cadrega carries, no account anywhere. */
export const EMPTY: ProviderVersions = versions([
  version("codex", "Codex", { canInstall: true, installCommand: "brew install codex" }),
  version("claude", "Claude Code", { installed: "2.4.1", latest: "2.4.1", via: "cadrega", installMethod: "cadrega" }),
  version("antigravity", "Antigravity", { canInstall: true }),
  version("opencode", "OpenCode", { canInstall: true, installCommand: "npm install -g opencode-ai@latest" }),
  version("grok", "Grok", { via: "self", canInstall: true }),
  version("meta", "Muse", { via: "self", canInstall: true }),
]);
export const EMPTY_CATALOG: ModelCatalog = { models: [], errors: {} };

/** Cadrega Collaudo: the demo's own models, and the real commands of the computer beside them. */
export const DEMO_CATALOG: ModelCatalog = { models: [model("demo", "Demo", { isDefault: true })], errors: {} };

/** OpenCode and Grok already work on this computer, from their own commands; Codex is there but signed out. */
export const CLI_READY: ProviderVersions = versions([
  version("codex", "Codex", { installed: "0.178.0", latest: "0.178.0", binaryPath: "/opt/homebrew/bin/codex", installMethod: "brew", updateCommand: "brew upgrade codex", canUpdate: true }),
  version("claude", "Claude Code", { installed: "2.4.1", latest: "2.4.1", via: "cadrega", installMethod: "cadrega", runtimeAvailable: true }),
  version("antigravity", "Antigravity", { installed: "1.5.32", latest: "1.5.32", binaryPath: "/Users/me/.cadrega/antigravity/agy", runtimeAvailable: true }),
  version("opencode", "OpenCode", { installed: "1.4.23", latest: "1.4.23", binaryPath: "/usr/local/bin/opencode", installMethod: "npm", updateCommand: "npm install -g opencode-ai@latest", loginCommand: "opencode providers login" }),
  version("grok", "Grok", { installed: "0.9.6", latest: "0.9.6", via: "self", binaryPath: "/Users/me/.grok/bin/grok", loginCommand: "grok login" }),
  version("meta", "Muse", { installed: "1.2.0", latest: "1.2.0", via: "self", binaryPath: "/Users/me/.muse/bin/muse", loginCommand: "muse login" }),
]);
export const CLI_READY_CATALOG: ModelCatalog = {
  models: [model("opencode", "Zen Big Pickle", { isDefault: true }), model("opencode", "Zen Grok Code"), model("grok", "Grok 5")],
  errors: { meta: "Not signed in" },
};

/**
 * A packaged Cadrega on a new computer: Claude's runtime is not carried inside the app (its
 * licence), so it is installed on demand before anyone can sign in.
 */
export const PACKAGED: ProviderVersions = versions([
  version("codex", "Codex", { canInstall: true, installCommand: "brew install codex" }),
  version("claude", "Claude Code", { via: "cadrega", runtimeAvailable: false, canInstall: true, installCommand: "npm install -g @anthropic-ai/claude-agent-sdk" }),
  version("antigravity", "Antigravity", { installed: "1.5.32", latest: "1.5.32", binaryPath: "/Users/me/.cadrega/antigravity/agy", runtimeAvailable: true }),
  version("opencode", "OpenCode", { canInstall: true, installCommand: "npm install -g opencode-ai@latest" }),
  version("grok", "Grok", { via: "self", canInstall: true }),
  version("meta", "Muse", { via: "self", installCommand: "curl -fsSL https://meta.ai/muse/install.sh | bash" }),
]);
