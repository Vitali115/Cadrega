import { describe, expect, it } from "vitest";
import { HEAVY_MB, HIGH_CPU, STEADY_MS, judge, parseUsage, sum } from "./usage";

describe("what a managed process costs", () => {
  const at = "Tue Nov 17 01:00:00 2026";
  const p = (pid: number, started = at) => ({ pid, started });
  it("adds up the command and everything it started", () => {
    const all = parseUsage(` 101  2048000  45.0 Tue Nov 17 01:00:00 2026\n 102  1048576 50.5 Tue Nov 17  01:00:00 2026\n 900 9999999 99 Tue Nov 17 01:00:00 2026\n`);
    expect(sum([p(101), p(102), p(101)], all)).toEqual({ memoryMb: 3024, cpu: 96 });
    // A process gone since does not count.
    expect(sum([p(103)], all)).toEqual({ memoryMb: 0, cpu: 0 });
  });
  it("counts a reading of the use only if it is of the same process, not of one given its PID since", () => {
    const all = parseUsage(" 101  8388608  95.0 Tue Nov 17 02:00:00 2026\n");
    expect(all.get(101)?.started).toBe("Tue Nov 17 02:00:00 2026");
    expect(sum([p(101)], all)).toEqual({ memoryMb: 0, cpu: 0 });
    expect(sum([p(101, "Tue Nov 17 02:00:00 2026")], all)).toEqual({ memoryMb: 8192, cpu: 95 });
  });
  it("marks memory at once past 4 GB, and a CPU only once it stays high for a minute", () => {
    expect(judge(HEAVY_MB, 1, undefined, 0)).toEqual({ heavy: "memory" });
    expect(judge(HEAVY_MB - 1, 1, undefined, 0)).toEqual({});
    // High now: noted, not marked.
    const first = judge(100, HIGH_CPU, undefined, 1000);
    expect(first).toEqual({ highSince: 1000 });
    expect(judge(100, HIGH_CPU + 10, first.highSince, 1000 + STEADY_MS - 1)).toEqual({ highSince: 1000 });
    expect(judge(100, HIGH_CPU + 10, first.highSince, 1000 + STEADY_MS)).toEqual({ heavy: "cpu", highSince: 1000 });
    // A moment below and it starts again.
    expect(judge(100, HIGH_CPU - 1, 1000, 1000 + STEADY_MS * 2)).toEqual({});
  });
});
