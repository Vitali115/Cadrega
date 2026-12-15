// Access to a check process comes from the supervisor's pipe, never from a PID lookup.
import { spawnSync } from "node:child_process";
import { setTimeout as wait } from "node:timers/promises";

// The child's receipt cannot hide a failed supervisor. Only the supervisor's
// recorded final escalation may account for its own SIGKILL.
export function supervisorOutcome(reported, code, signal, forced) {
  const unexpected = signal ? signal !== "SIGKILL" || !forced : !!reported && code !== (reported.code ?? 1);
  return { outcome: unexpected || !reported ? { code, signal } : reported, unexpected };
}

const supervisors = new WeakMap();
export function supervise(child, supervisor) {
  supervisors.set(child, supervisor);
}

export class CheckProcesses {
  #runs = new Set();

  record(child) {
    const run = supervisors.get(child);
    if (!run) throw new Error("check process has no supervisor pipe");
    this.#runs.add(run);
  }

  ownsPromptGroup(group, identity) {
    return [...this.#runs].some((run) => !run.done && run.group === group && run.promptIdentity === identity);
  }

  pids() {
    const groups = new Set([...this.#runs].filter((run) => !run.done).map((run) => run.group));
    if (!groups.size) return [];
    const result = spawnSync("/bin/ps", ["-axo", "pid=,ppid=,pgid=,stat="], { encoding: "utf8" });
    if (result.status !== 0) throw new Error("could not enumerate check processes");
    const rows = result.stdout.split("\n").flatMap((line) => {
      const [pid, ppid, group, state] = line.trim().split(/\s+/);
      if (!pid || !ppid || !group || state?.startsWith("Z")) return [];
      return [{ pid: Number(pid), ppid: Number(ppid), group: Number(group) }];
    });
    const owned = new Set(rows.filter((r) => groups.has(r.group) && r.group !== r.pid).map((r) => r.pid));
    // Children that start their own process group (e.g. the Electron helper) remain descendants of an owned process.
    for (let grew = true; grew; ) {
      grew = false;
      for (const row of rows) {
        if (owned.has(row.ppid) && !owned.has(row.pid)) {
          owned.add(row.pid);
          grew = true;
        }
      }
    }
    return [...owned];
  }

  handle(pid) {
    const run = [...this.#runs].find((run) => !run.done && run.pid === pid);
    if (!run) throw new Error(`PID ${pid} has no direct child handle`);
    return { pid, kill: (signal) => run.childSignal(signal) };
  }

  signalGroups(signal) {
    for (const run of this.#runs) {
      if (!run.done) run.groupSignal(signal);
    }
  }

  async waitEmpty(ms) {
    const end = Date.now() + ms;
    while ([...this.#runs].some((run) => !run.done)) {
      if (Date.now() >= end) return false;
      await wait(50);
    }
    return true;
  }

  async stop(ms = 2000) {
    this.signalGroups("SIGTERM");
    if (await this.waitEmpty(ms)) return true;
    this.signalGroups("SIGKILL");
    return this.waitEmpty(3000);
  }
}
