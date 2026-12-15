import { own } from "../../shared/src/processes";
import { readFile } from "node:fs/promises";
import { signalProcessTree } from "../../shared/src/process-tree";
import { windowsPowerShell, windowsPsArgs, windowsSystemTool } from "../../shared/src/windows-tools";

import { parseUsage } from "./usage";
import { parseNetstatListeners, parseWindowsProcesses, parseWindowsUsage, startedAfter } from "./windows";
export interface ProcessIdentity {
  pid: number;
  ppid: number;
  started: string;
  command: string;
}
/** The system's ps, by its path (Cadrega's own: processes.ts `own("system ps")`). */
const PS = process.platform === "darwin" ? "/bin/ps" : "ps";
const WINDOWS = process.platform === "win32";

export function run(
  binary: string,
  args: string[],
  emptyExit = false,
): Promise<string> {
  return new Promise((resolve, reject) =>
    own("system ps").execFile(
      binary,
      args,
      {
        // PowerShell's CIM may take seconds to answer the first time; no console window flashes.
        ...(WINDOWS ? { timeout: 20_000, windowsHide: true } : { timeout: 4000 }),
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, LC_ALL: "C" },
      },
      (error, stdout) =>
        error && !(emptyExit && error.code === 1 && !stdout)
          ? reject(new Error(`${binary}: ${error.message}`))
          : resolve(stdout),
    ),
  );
}
export function parseProcesses(text: string): ProcessIdentity[] {
  return text.split("\n").flatMap((line) => {
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s+(.+)$/.exec(line);
    return match
      ? [
          {
            pid: +match[1]!,
            ppid: +match[2]!,
            started: match[3]!.replace(/\s+/g, " "),
            command: match[4]!,
          },
        ]
      : [];
  });
}
/**
 * Each process's resident memory and CPU, for what a managed process costs (usage.ts), with its
 * start: the reading of the use carries its own identity, checked against the scan's.
 */
export async function usage() {
  // Windows: PowerShell's CIM (windows.ts `parseWindowsUsage`), the start written as processes() writes it.
  if (WINDOWS) return parseWindowsUsage(await run(windowsPowerShell(), windowsPsArgs("usage")));
  return parseUsage(await run(PS, ["-axo", "pid=,rss=,%cpu=,lstart="]));
}
export async function processes() {
  // Windows: PowerShell's CIM (windows.ts `parseWindowsProcesses`): pid, parent, start, image name.
  if (WINDOWS) return parseWindowsProcesses(await run(windowsPowerShell(), windowsPsArgs("processes")));
  return parseProcesses(await run(PS, ["-axo", "pid=,ppid=,lstart=,comm="]));
}
/**
 * `root` and everything under it. On Windows a process keeps its parent's number after the parent
 * ended, and the number may be given to a later process: a child counts only if it started after
 * the parent it names (windows.ts `startedAfter`). Elsewhere a parent's end reparents its children.
 */
export function descendants(root: ProcessIdentity, all: ProcessIdentity[], platform: NodeJS.Platform = process.platform) {
  const owned = new Map([[root.pid, root]]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const child of all)
      if (!owned.has(child.pid) && owned.has(child.ppid) && (platform !== "win32" || startedAfter(child, owned.get(child.ppid)!))) {
        owned.set(child.pid, child);
        changed = true;
      }
  }
  return [...owned.values()];
}
export function sameProcess(a: ProcessIdentity, b?: ProcessIdentity) {
  return !!b && a.pid === b.pid && a.started === b.started;
}
export function parseListeners(text: string) {
  const found = new Map<number, number[]>();
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    if (pid && line.startsWith("n")) {
      const port = Number(/:(\d+)$/.exec(line)?.[1]);
      if (port > 0 && port <= 65535)
        found.set(pid, [...new Set([...(found.get(pid) ?? []), port])]);
    }
  }
  return found;
}
export async function listeners() {
  // Windows: netstat, IPv4 and IPv6 (windows.ts `parseNetstatListeners`). Every user's sockets are
  // listed there; only those whose process carries this core's mark are ever taken (processOwner,
  // or a terminal's descendants: service.ts).
  if (WINDOWS) {
    const netstat = windowsSystemTool("netstat.exe");
    const [v4, v6] = await Promise.all([run(netstat, ["-ano", "-p", "TCP"]), run(netstat, ["-ano", "-p", "TCPv6"])]);
    const found = parseNetstatListeners(v4);
    for (const [pid, ports] of parseNetstatListeners(v6)) found.set(pid, [...new Set([...(found.get(pid) ?? []), ...ports])]);
    return found;
  }
  return parseListeners(
    await run(
      process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof",
      [
        "-nP",
        "-a",
        "-u",
        String(process.getuid?.() ?? 0),
        "-iTCP",
        "-sTCP:LISTEN",
        "-Fpn",
      ],
      true,
    ),
  );
}
/** Read only an inherited ownership marker. Environment contents are never stored or returned. */
export async function processOwner(pid: number, namespace: string) {
  // Windows gives no reading of another process's environment (no `ps eww`, no /proc): nothing is
  // claimed from it. A terminal's servers are still found, by descent (service.ts).
  if (WINDOWS) return undefined;
  const env =
    process.platform === "linux"
      ? await readFile(`/proc/${pid}/environ`, "utf8")
      : await run(PS, ["eww", "-p", String(pid), "-o", "command="]);
  const owner = new RegExp(
    `(?:^|[\\s\\0])CADREGA_PROCESS_OWNER=${namespace}:([0-9a-f-]{36})(?=[\\s\\0]|$)`,
  ).exec(env)?.[1];
  const terminalId =
    /(?:^|[\s\0])CADREGA_TERMINAL_ID=([0-9a-f-]{36})(?=[\s\0]|$)/.exec(
      env,
    )?.[1];
  const source = /(?:^|[\s\0])CADREGA_PROCESS_SOURCE=user(?=[\s\0]|$)/.test(env)
    ? ("user" as const)
    : ("agent" as const);
  return owner ? { conversationId: owner, terminalId, source } : undefined;
}

/** Capture before TERM; retain identities after reparenting; check again before KILL. */
export async function stopProcesses(
  targets: ProcessIdentity[],
  graceMs = 1200,
) {
  const captured = new Map(targets.map((p) => [p.pid, p]));
  const signal = async (kind: NodeJS.Signals) => {
    const all = await processes();
    const now = new Map(all.map((p) => [p.pid, p]));
    // A watcher may fork replacements while handling TERM. Capture those before escalation too.
    for (const root of [...captured.values()])
      if (sameProcess(root, now.get(root.pid)))
        for (const child of descendants(root, all))
          captured.set(child.pid, child);
    const alive = [...captured.values()].filter(
      (p) =>
        p.pid > 1 && p.pid !== process.pid && sameProcess(p, now.get(p.pid)),
    );
    for (const p of alive.reverse()) {
      // Windows has no TERM: taskkill asks each tree to close (`/T`, not forced) first; KILL is
      // Node's own, TerminateProcess of that very process (its identity checked just above).
      if (WINDOWS && kind === "SIGTERM") {
        signalProcessTree(p.pid, kind, { graceful: true });
        continue;
      }
      try {
        process.kill(p.pid, kind);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
    }
    return alive.length;
  };
  if (!(await signal("SIGTERM"))) return;
  await new Promise((resolve) => setTimeout(resolve, graceMs));
  await signal("SIGKILL");
  // Do not report an unverified successful stop.
  for (let retry = 0; retry < 10; retry++) {
    const now = new Map((await processes()).map((p) => [p.pid, p]));
    if (![...captured.values()].some((p) => sameProcess(p, now.get(p.pid))))
      return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    "Alcuni processi non risultano ancora terminati. Aggiorna Ambiente e riprova.",
  );
}
