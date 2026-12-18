import { z } from "zod";

/**
 * Whether a provider's command has a newer version (docs/notch.md, «Aggiornamenti»).
 * The core reads the installed version without running anything, asks each
 * provider's public channel for the latest (a GET with nothing of the person's),
 * at most once a day and when Settings › Providers opens.
 */
const versionedProvider = z.enum(["codex", "claude", "grok", "meta", "antigravity", "opencode", "mistral"]);
/** Whose command Cadrega finds on disk, and lets the person choose (Mistral Vibe's is `vibe-acp`). */
const binaryProvider = z.enum(["codex", "opencode", "grok", "meta", "mistral"]);
export type VersionedProvider = z.infer<typeof versionedProvider>;
export type BinaryProvider = z.infer<typeof binaryProvider>;

export interface ProviderVersion {
  provider: VersionedProvider;
  /** What the person reads: «Codex», «Claude Code», «Muse», «Mistral Vibe». */
  label: string;
  /** Read from the install on disk; null when it is not installed or cannot be read. */
  installed: string | null;
  /** The provider's channel; null before a check or when it failed. */
  latest: string | null;
  /**
   * How it updates: its own command (`cli`), with Cadrega (Claude Code ships
   * inside Cadrega's SDK), or by itself (Muse's launcher, Grok's own updater).
   */
  via: "cli" | "cadrega" | "self";
  /** The latest is newer than the installed. */
  newer: boolean;
  /** Why the latest could not be read, in a few words. */
  error?: string;
  /** A present executable may have no readable version. */
  binaryPath?: string | null;
  /** Whether this provider's runtime/SDK/binary is actually usable on this machine. */
  runtimeAvailable?: boolean;
  installMethod?: "brew" | "npm" | "pnpm" | "bun" | "standalone" | "app" | "cadrega" | "self" | "unknown" | null;
  updateCommand?: string | null;
  installCommand?: string | null;
  /** Terminal command to sign in when the provider authenticates through its own CLI. */
  loginCommand?: string | null;
  canUpdate?: boolean;
  canInstall?: boolean;
  customBinaryPath?: string | null;
  alternateBinaries?: Array<{ path: string; version: string | null; source: string; newer?: boolean }>;
  updating?: boolean;
  updatePhase?: "idle" | "checking" | "downloading" | "installing" | "verifying" | "refreshing" | "updating" | "done" | "error";
  /** Short human-readable progress detail for the current update/install phase. */
  updateDetail?: string;
  updateError?: string;
}

export interface ProviderVersions {
  versions: ProviderVersion[];
  /** When the channels were last asked; null before the first check. */
  checkedAt: number | null;
  checking: boolean;
}

export interface ProviderVersionsPush {
  type: "provider.versions";
  versions: ProviderVersions;
}

export const providerVersionCommands = [
  /** The versions as last read; `check` asks the channels again unless it was done a moment ago. */
  z.object({ method: z.literal("provider.versions"), check: z.boolean().optional(), force: z.boolean().optional() }),
  z.object({ method: z.literal("provider.cli.update"), provider: versionedProvider, action: z.enum(["update", "install"]).optional() }),
  z.object({ method: z.literal("provider.cli.binary.set"), provider: binaryProvider, path: z.string().max(1024).nullable() }),
] as const;

/** 0.169.1 < 0.170.0; 1.4.23-R8977.1 compares on its numbers; a suffix ranks below the plain release. */
export function compareVersions(a: string, b: string) {
  const parts = (v: string) => {
    const [core, ...rest] = v.trim().replace(/^v/i, "").split("-");
    return { nums: core!.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: rest.join("-") };
  };
  const x = parts(a);
  const y = parts(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.pre === y.pre) return 0;
  return x.pre.localeCompare(y.pre, "en", { numeric: true }) > 0 ? 1 : -1;
}
