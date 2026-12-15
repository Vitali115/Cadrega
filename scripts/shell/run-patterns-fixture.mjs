// The run indicator's patterns as runPatterns.ts paints them, for the shell's port to be held
// to (apps/shell/src/sidebar/run_patterns.rs): each pattern's nine dots, opacity and scale, at
// a dozen moments of its first three seconds.
//
//   node scripts/shell/run-patterns-fixture.mjs
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const work = await mkdtemp(join(tmpdir(), "cadrega-run-patterns-"));
try {
  await build({ entryPoints: [resolve("apps/renderer/src/runPatterns.ts")], bundle: true, platform: "node", format: "esm", outfile: join(work, "p.mjs"), logLevel: "error" });
  const { RUN_PATTERNS } = await import(join(work, "p.mjs"));
  const LO = 0.17,
    cl = (x) => (x < 0 ? 0 : x > 1 ? 1 : x),
    fr = (x) => x - Math.floor(x);
  const out = RUN_PATTERNS.map((pattern) => ({
    id: pattern.id,
    frames: Array.from({ length: 12 }, (_, k) => {
      const t = k * 0.2537;
      const p = fr(t / pattern.dur);
      return {
        t,
        dots: Array.from({ length: 9 }, (_, i) => {
          const c = i % 3,
            r = (i / 3) | 0;
          const v = pattern.f({ t, p, i, c, r, x: c - 1, y: r - 1 });
          const o = typeof v === "number" ? LO + (1 - LO) * cl(v) : (v.o ?? LO + (1 - LO) * cl(v.b ?? 0));
          const s = typeof v === "number" ? 1 : (v.s ?? 1);
          return [Math.round(cl(o) * 1e4) / 1e4, Math.round(Math.max(0, s) * 1e4) / 1e4];
        }),
      };
    }),
  }));
  await writeFile("apps/shell/tests/run-patterns.json", JSON.stringify(out));
  console.log(`${out.length} patterns`);
} finally {
  await rm(work, { recursive: true, force: true });
}
