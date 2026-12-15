import { afterEach, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { STRAY_LOGGED, logStrayRejections } from "./stray-rejections";

afterEach(() => void vi.useRealTimers());

it("writes the first rejections whole, then only a count a minute", () => {
  vi.useFakeTimers();
  const target = new EventEmitter();
  const lines: string[] = [];
  const strays = logStrayRejections(target as never, (line) => lines.push(line));
  for (let i = 0; i < STRAY_LOGGED + 5; i++) target.emit("unhandledRejection", new Error(`stray ${i}`));
  expect(strays.count()).toBe(STRAY_LOGGED + 5);
  expect(lines.filter((l) => l.includes("the core goes on: Error: stray"))).toHaveLength(STRAY_LOGGED);
  expect(lines.at(-1)).toContain("only counted");
  vi.advanceTimersByTime(60_000);
  expect(lines.at(-1)).toBe(`Cadrega core: 5 more unhandled rejections in the last minute (${STRAY_LOGGED + 5} since the start)`);
  vi.advanceTimersByTime(60_000);
  // A quiet minute writes nothing.
  expect(lines.filter((l) => l.includes("more unhandled"))).toHaveLength(1);
  strays.stop();
  expect(target.listenerCount("unhandledRejection")).toBe(0);
});

/** A process that installs the handler as the core does after its start, with work going on. */
function run(body: string) {
  const module = fileURLToPath(new URL("./stray-rejections.ts", import.meta.url));
  const script = `
    import { logStrayRejections } from ${JSON.stringify(module)};
    logStrayRejections();
    let ticks = 0;
    const turn = setInterval(() => ticks++, 10);
    ${body}
    setTimeout(() => { clearInterval(turn); console.log(JSON.stringify({ alive: true, ticks })); }, 400);
  `;
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", timeout: 20_000 });
}

it("a stray rejection no longer ends a core with work going on", () => {
  // 26 Nov 2026: before, Node (and Electron as Node, the core's runtime) ended with exit 1.
  const result = run(`setTimeout(() => void Promise.reject(new Error("nessuno l'aspetta")), 50);`);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout.trim().split("\n").at(-1)!)).toMatchObject({ alive: true });
  expect(JSON.parse(result.stdout.trim().split("\n").at(-1)!).ticks).toBeGreaterThan(10);
  expect(result.stderr).toContain("unhandled rejection 1, the core goes on: Error: nessuno l'aspetta");
});

it("an uncaught exception still ends the core", () => {
  const result = run(`setTimeout(() => { throw new Error("stato ignoto"); }, 50);`);
  expect(result.status).toBe(1);
  expect(result.stdout).not.toContain("alive");
  expect(result.stderr).toContain("stato ignoto");
});
