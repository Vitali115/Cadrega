import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appendFile, writeFile } from "node:fs/promises";
import os from "node:os";
const run = promisify(execFile);
const timeSeconds = (t) => {
  const p = t.split(":").map(Number);
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
};
export function monitor(rootPid, file, active) {
  let sampling = false;
  const samples = [];
  const seen = new Map();
  const sample = async () => {
    if (sampling) return;
    sampling = true;
    try {
      const [{ stdout: ps }, { stdout: vm }, { stdout: swap }] =
        await Promise.all([
          run("ps", ["-axo", "pid=,ppid=,%cpu=,rss=,time=,comm="]),
          run("vm_stat", []).catch(() => ({ stdout: "" })),
          run("sysctl", ["-n", "vm.swapusage"]).catch(() => ({ stdout: "" })),
        ]);
      const all = ps
        .split("\n")
        .map((l) =>
          l.trim().match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(.+)$/),
        )
        .filter(Boolean)
        .map((m) => ({
          pid: +m[1],
          ppid: +m[2],
          cpu: +m[3],
          rssKiB: +m[4],
          cpuSeconds: timeSeconds(m[5]),
          name: m[6].split("/").pop(),
        }));
      const ids = new Set([rootPid]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const p of all)
          if (ids.has(p.ppid) && !ids.has(p.pid)) {
            ids.add(p.pid);
            changed = true;
          }
      }
      const processes = all.filter((p) => ids.has(p.pid) || seen.has(p.pid));
      for (const p of processes) seen.set(p.pid, p.cpuSeconds);
      const pages = Object.fromEntries(
        [...vm.matchAll(/^([^:]+):\s+(\d+)\./gm)].map((m) => [m[1], +m[2]]),
      );
      const s = {
        at: new Date().toISOString(),
        active: active(),
        system: {
          load: os.loadavg(),
          logicalCPUs: os.cpus().length,
          totalBytes: os.totalmem(),
          freeBytes: os.freemem(),
          pageBytes: +(vm.match(/page size of (\d+)/)?.[1] ?? 4096),
          pages,
          swap: swap.trim(),
          allProcessCpuPercent: all.reduce((n, p) => n + p.cpu, 0),
        },
        tree: {
          processCount: processes.length,
          rssMiB: processes.reduce((n, p) => n + p.rssKiB, 0) / 1024,
          cpuPercent: processes.reduce((n, p) => n + p.cpu, 0),
          observedCpuSeconds: [...seen.values()].reduce((a, b) => a + b, 0),
          processes,
        },
      };
      samples.push(s);
      await appendFile(file, JSON.stringify(s) + "\n");
    } catch (e) {
      await appendFile(
        file,
        JSON.stringify({ at: new Date().toISOString(), error: String(e) }) +
          "\n",
      );
    } finally {
      sampling = false;
    }
  };
  const timer = setInterval(() => void sample(), 2000);
  void sample();
  return {
    sample,
    async stop(path) {
      clearInterval(timer);
      await sample();
      const states = [...new Set(samples.flatMap((s) => s.active))];
      const summary = {
        intervalMs: 2000,
        samples: samples.length,
        scope:
          "Electron harness + core + native providers + renderers; RSS summed (shared pages may be counted more than once), ps CPU may exceed 100% on multiple cores; short-lived processes between samples may be missed",
        phases: states.map((phase) => {
          const a = samples.filter((s) => s.active.includes(phase));
          return {
            phase,
            samples: a.length,
            peakRssMiB: Math.max(...a.map((s) => s.tree.rssMiB)),
            peakCpuPercent: Math.max(...a.map((s) => s.tree.cpuPercent)),
            peakProcesses: Math.max(...a.map((s) => s.tree.processCount)),
            meanRssMiB: a.reduce((n, s) => n + s.tree.rssMiB, 0) / a.length,
            first: a[0]?.at,
            last: a.at(-1)?.at,
          };
        }),
        first: samples[0],
        last: samples.at(-1),
      };
      await writeFile(path, JSON.stringify(summary, null, 2));
      return summary;
    },
  };
}
