import type { BinaryProvider } from "@cadrega/contracts";
import { personEnvironment } from "../../shared/src/person-environment";

export const programNames = { codex: "codex", opencode: "opencode", grok: "grok", meta: "muse", mistral: "vibe-acp" } as const;

// One data directory per core. Look up the current selection on every launch, including
// clients whose environment was captured at startup. Never write into process.env.
let selected: (provider: BinaryProvider) => string | undefined = () => undefined;
export function bindProviderBinaries(read: typeof selected) {
  selected = read;
}

export function environmentBinary(provider: BinaryProvider, env: NodeJS.ProcessEnv) {
  switch (provider) {
    case "codex": return process.env.CADREGA_CODEX_BINARY ?? env.CADREGA_CODEX_BINARY;
    case "opencode": return env.CADREGA_OPENCODE_BINARY;
    case "grok": return env.CADREGA_GROK_BINARY;
    case "meta": return env.CADREGA_META_BINARY;
    case "mistral": return env.CADREGA_MISTRAL_BINARY;
  }
}

export function binaryOverride(provider: BinaryProvider, env: NodeJS.ProcessEnv) {
  return environmentBinary(provider, env) ?? selected(provider);
}

export function codexBinary(env = personEnvironment()) {
  return binaryOverride("codex", env) ?? programNames.codex;
}
