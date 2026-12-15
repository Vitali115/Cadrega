import { build } from "esbuild";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
await mkdir(".test-data/reports", { recursive: true });
const dir = await mkdtemp(join(tmpdir(), "cadrega-benchmark-"));
await build({
  entryPoints: ["scripts/benchmark-case.ts"],
  outfile: join(dir, "case.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
});
const { benchmark } = await import(pathToFileURL(join(dir, "case.mjs")).href);
const result = await benchmark(
  join(dir, "data.sqlite"),
  resolve("dist/core/persistence-worker.mjs"),
);
await writeFile(
  ".test-data/reports/stream-benchmark.json",
  JSON.stringify(result, null, 2) + "\n",
);
console.log(JSON.stringify(result, null, 2));
