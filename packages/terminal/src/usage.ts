/**
 * What a managed process costs, for its row (docs/shell.md, «Quanto costa»): the resident memory
 * and the CPU of the command and of everything it started, and whether the row marks it. A dev
 * server a chat started grew to 15 GB in thirteen hours and nothing said so. The mark is a word,
 * never an act: nothing is stopped for it.
 */

/** Past this resident memory, all its processes together, the row is marked. */
export const HEAVY_MB = 4096;
/** A CPU this high (percent of one core, all its processes)… */
export const HIGH_CPU = 80;
/** …for this long marks it too: a build's moment is not a cost, a loop's hour is. */
export const STEADY_MS = 60_000;

export interface Usage {
  memoryMb: number;
  cpu: number;
  heavy?: "memory" | "cpu";
}

/** A process's use, with when it started: the identity that comes with the reading itself. */
export interface ProcessUsage {
  rssKb: number;
  cpu: number;
  started: string;
}

/**
 * `ps -axo pid=,rss=,%cpu=,lstart=`: each process's resident memory (KB), CPU (percent of a
 * core) and start, written as processes.ts's identities write it.
 */
export function parseUsage(text: string) {
  const out = new Map<number, ProcessUsage>();
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\S+\s+\S+\s+\d+\s+\S+\s+\d+)\s*$/.exec(line);
    if (m) out.set(Number(m[1]), { rssKb: Number(m[2]), cpu: Number(m[3]), started: m[4]!.replace(/\s+/g, " ") });
  }
  return out;
}

/**
 * The processes' sum, rounded for a row. Each counts only if the reading of its use is of that
 * very process, started when its identity says: the identities and the use are two readings, and
 * a PID the system gave to another process between them is not charged to this one.
 */
export function sum(processes: Iterable<{ pid: number; started: string }>, all: Map<number, ProcessUsage>) {
  let rssKb = 0,
    cpu = 0;
  const seen = new Set<number>();
  for (const p of processes) {
    if (seen.has(p.pid)) continue;
    seen.add(p.pid);
    const u = all.get(p.pid);
    if (!u || u.started !== p.started) continue;
    rssKb += u.rssKb;
    cpu += u.cpu;
  }
  return { memoryMb: Math.round(rssKb / 1024), cpu: Math.round(cpu) };
}

/**
 * Whether the row is marked now, and since when its CPU has been high (to carry to the next
 * reading): memory at once past `HEAVY_MB`, CPU once it has stayed past `HIGH_CPU` for `STEADY_MS`.
 */
export function judge(memoryMb: number, cpu: number, highSince: number | undefined, now: number): { heavy?: Usage["heavy"]; highSince?: number } {
  const since = cpu >= HIGH_CPU ? (highSince ?? now) : undefined;
  const heavy = memoryMb >= HEAVY_MB ? "memory" : since !== undefined && now - since >= STEADY_MS ? "cpu" : undefined;
  return { ...(heavy ? { heavy } : {}), ...(since !== undefined ? { highSince: since } : {}) };
}
