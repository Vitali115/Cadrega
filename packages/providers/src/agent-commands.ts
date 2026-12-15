// The command lines an agent is told to run for Cadrega's own commands: the history and the
// managed terminal (packages/core/src/server.ts `history`), written into the provider's
// instructions and run by the agent through its own shell. Pure: the paths and the platform are
// given, nothing is read or started here.
//
// macOS and Linux: exactly what server.ts always wrote. Each command starts through `env -i` with
// the two values it reads and nothing else of the agent's shell, whose environment is the
// person's (NODE_OPTIONS, DYLD_*…; docs/shell.md, "The app bundle"); its paths in single quotes;
// this Node preceded by what it needs to run as Node (server.ts `nodeCommand`, processes.ts
// `nodeShellPrefix`).
//
// Windows has no `/usr/bin/env`, and an agent's shell there is cmd, PowerShell or Git Bash, which
// share no syntax for an assignment before a command. So nothing wraps the command: the paths go
// in double quotes (cmd and Git Bash run such a line as written, PowerShell needs `&` before it,
// which the instruction says: `agentShellNote`), and the two values the commands read
// (CADREGA_HISTORY_URL, CADREGA_HISTORY_TOKEN) reach them from the session's own environment,
// where server.ts puts them (`env`). Windows' paths cannot hold a double quote, so the quoting
// needs no escape. On a standalone Node (CADREGA_NODE) this Node's words are its path alone; a
// core run by Electron as Node keeps `ELECTRON_RUN_AS_NODE=1 ` before it, which Git Bash honours
// and cmd and PowerShell do not (no line common to the three can say it): there the native
// history command, which needs nothing, is the one that works everywhere.

export interface AgentCommandPaths {
  /** The native history command (crates/history-cli), when it is built. */
  historyBinary?: string;
  /** The history in Node beside the core (history.mjs), without the native command. */
  historyScript: string;
  /** The managed terminal's command (environment.mjs). */
  environmentScript: string;
  /** This Node as the first words of a line: `${nodeShellPrefix()}${agentQuote(process.execPath)}` (server.ts `nodeCommand`). */
  nodeCommand: string;
}

/** A word of an agent's command line: single quotes on POSIX shells, double quotes on Windows. */
export function agentQuote(value: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return `"${value}"`;
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

/**
 * `command` started with Cadrega's own environment, never the agent's shell's: POSIX, through
 * `/usr/bin/env -i` with the two values it reads; Windows, as it is (no `env` there, the values
 * come from the session's environment).
 */
export function cleanEnvironmentCommand(command: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32"
    ? command
    : `/usr/bin/env -i CADREGA_HISTORY_URL="$CADREGA_HISTORY_URL" CADREGA_HISTORY_TOKEN="$CADREGA_HISTORY_TOKEN" ${command}`;
}

/** The history command and the managed terminal's, as an agent runs them on `platform`. */
export function agentCommands(paths: AgentCommandPaths, platform: NodeJS.Platform = process.platform): { history: string; environment: string } {
  const quote = (value: string) => agentQuote(value, platform);
  const own = (command: string) => cleanEnvironmentCommand(command, platform);
  return {
    history: paths.historyBinary ? own(quote(paths.historyBinary)) : own(`${paths.nodeCommand} ${quote(paths.historyScript)}`),
    environment: own(`${paths.nodeCommand} ${quote(paths.environmentScript)}`),
  };
}

/** What the instructions add on `platform` about running those lines: nothing on POSIX. */
export function agentShellNote(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32"
    ? "\nOn Windows these command lines run as written in cmd and Git Bash; in PowerShell put & and a space before them."
    : "";
}
