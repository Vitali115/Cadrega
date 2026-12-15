import { person } from "../../../shared/src/processes";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { WalletConnector } from "@cadrega/contracts";

/**
 * One line of `claude mcp list`: `claude.ai Gmail: https://… - ✔ Connected`. Only the name and the state
 * leave here: what stands between them can be a command with a key in it.
 */
export function parseClaudeMcpList(text: string): Omit<WalletConnector, "everywhere">[] {
  const found = new Map<string, Omit<WalletConnector, "everywhere">>();
  for (const line of text.split("\n")) {
    const match = /^(.+?): .+ - (.+)$/.exec(line.trim());
    if (!match) continue;
    const account = match[1]!.startsWith("claude.ai ");
    const name = account ? match[1]!.slice("claude.ai ".length) : match[1]!;
    const connected = /\bconnected\b/i.test(match[2]!) && !/\b(fail|not|needs)\b/i.test(match[2]!);
    const seen = found.get(name);
    found.set(name, { name, account, connected: connected || !!seen?.connected });
  }
  return [...found.values()];
}

const run = (binary: string, cwd: string, env: NodeJS.ProcessEnv) =>
  new Promise<string>((resolve) => {
    person.execFile(binary, ["mcp", "list"], { cwd, env, timeout: 30_000, maxBuffer: 2 * 1024 * 1024 }, (error, stdout) => resolve(error ? "" : stdout));
  });

/**
 * What Claude Code itself says it has, for each of its accounts, in the environment that account's sessions run
 * in: the only place that knows about the connectors of a claude.ai account, which live in no file. It starts the
 * person's servers to check them, as a session does, so it runs when asked and from the home folder, where no
 * repository can add any.
 */
export async function readClaudeConnectors(home: string, environments: readonly NodeJS.ProcessEnv[]): Promise<WalletConnector[]> {
  const local = join(home, ".local/bin/claude");
  const binary = existsSync(local) ? local : "claude";
  const lists = (await Promise.all(environments.map((env) => run(binary, home, env)))).map(parseClaudeMcpList);
  const merged = new Map<string, WalletConnector>();
  for (const entry of lists.flat()) {
    merged.set(entry.name, {
      ...entry,
      connected: entry.connected || !!merged.get(entry.name)?.connected,
      everywhere: lists.every((list) => list.some((other) => other.name === entry.name)),
    });
  }
  return [...merged.values()];
}
