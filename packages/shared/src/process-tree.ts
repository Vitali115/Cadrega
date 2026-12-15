// A process Cadrega started, ended with what it started (a provider's command line tool and its
// children, a terminal's command). On macOS and Linux it is exactly what it always was: a signal to
// the process group (`process.kill(-pid, signal)`), the child having been started `detached`. Windows
// has neither process groups nor POSIX signals (Node's own `kill` there is TerminateProcess, forced,
// on one process), so the tree is ended by Windows' taskkill (`/PID <pid> /T /F`), through
// processes.ts's reason "system tree".
import { own } from "./processes";
import { windowsSystemTool, windowsTreeArgs } from "./windows-tools";

export interface TreeOptions {
  platform?: NodeJS.Platform;
  /** Windows: ask the tree to close (taskkill without `/F`) instead of ending it. Console programs mostly refuse. */
  graceful?: boolean;
  /** Tests: what runs taskkill (Windows), and what sends a signal (POSIX). */
  run?: (file: string, args: string[]) => void;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
}

/** The arguments taskkill is given for `pid` (pure: what the tests read). SIGKILL is always forced. */
export function treeKillArgs(pid: number, signal: NodeJS.Signals = "SIGTERM", graceful = false): string[] {
  return windowsTreeArgs(pid, signal === "SIGKILL" || !graceful);
}

/**
 * Ends `pid` and its tree. POSIX: `process.kill(-pid, signal)`, the group, as every caller did (an
 * error is the caller's, as it was: ESRCH for a group already gone). Windows: taskkill, started and
 * not waited for (its failure, a tree already gone, is not an error: nothing is left to end).
 * Returns whether something was asked.
 */
export function signalProcessTree(pid: number, signal: NodeJS.Signals = "SIGTERM", options: TreeOptions = {}): boolean {
  if (!Number.isInteger(pid) || pid < 1) return false;
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    (options.kill ?? ((p, s) => process.kill(p, s)))(-pid, signal);
    return true;
  }
  const args = treeKillArgs(pid, signal, options.graceful);
  const taskkill = windowsSystemTool("taskkill.exe");
  if (options.run) {
    options.run(taskkill, args);
    return true;
  }
  try {
    own("system tree").execFile(taskkill, args, { windowsHide: true, timeout: 10_000 }, () => {});
    return true;
  } catch {
    // The policy refused it (not Windows after all): nothing was started.
    return false;
  }
}

/** The same, waited for: resolves once taskkill has answered (Windows), at once elsewhere. Never rejects on Windows. */
export function endProcessTree(pid: number, signal: NodeJS.Signals = "SIGTERM", options: Omit<TreeOptions, "run"> = {}): Promise<boolean> {
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") return Promise.resolve(signalProcessTree(pid, signal, options));
  if (!Number.isInteger(pid) || pid < 1) return Promise.resolve(false);
  return new Promise((resolve) => {
    try {
      own("system tree").execFile(windowsSystemTool("taskkill.exe"), treeKillArgs(pid, signal, options.graceful), { windowsHide: true, timeout: 10_000 }, (error) => resolve(!error));
    } catch {
      resolve(false);
    }
  });
}
