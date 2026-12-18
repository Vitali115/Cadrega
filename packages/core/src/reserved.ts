import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ReservedFolder } from "./folder-rule";

/**
 * Where Cadrega keeps the providers' homes for a data folder (server.ts uses these; the helper too,
 * to check a clone destination before saving it): native credentials and sessions, never in a
 * project. One formula, here.
 */
export function providerHomes(dataDir: string, env: NodeJS.ProcessEnv = process.env, home = homedir()) {
  const of = (variable: string, name: string) => resolve(env[variable] ?? join(home, ".cadrega", name, createHash("sha256").update(dataDir).digest("hex").slice(0, 24)));
  return {
    codex: of("CADREGA_ACCOUNTS_DIR", "codex-accounts"),
    claude: of("CADREGA_CLAUDE_ACCOUNTS_DIR", "claude-accounts"),
    antigravity: of("CADREGA_ANTIGRAVITY_DIR", "antigravity"),
    // Mistral Vibe's sessions, shared by every Cadrega on this account (mistral-protocol.ts `mistralDir`).
    mistral: resolve(env.CADREGA_MISTRAL_DIR?.trim() || join(home, ".cadrega", "mistral")),
  };
}

/**
 * What a clone destination may neither be nor contain (folder-rule.ts `admitDestination`): the
 * data folder, its Connect folder, the providers' homes. No exception inside them: a destination
 * is a folder of the person's, never one of Cadrega's.
 */
export function destinationReserved(dataDir: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): ReservedFolder[] {
  const homes = providerHomes(dataDir, env, home);
  return [{ path: dataDir }, { path: join(dataDir, "connect") }, { path: homes.codex }, { path: homes.claude }, { path: homes.antigravity }, { path: homes.mistral }];
}
