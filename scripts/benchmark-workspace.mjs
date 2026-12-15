import { Worker } from "node:worker_threads";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { performance } from "node:perf_hooks";
await mkdir(".test-data/reports", { recursive: true });
const exec = promisify(execFile),
  root = await mkdtemp(join(tmpdir(), "cadrega-workspace-benchmark-"));
const worker = new Worker(resolve("dist/core/workspace-worker.mjs"));
let serial = 0;
const pending = new Map(),
  observed = new Map(),
  summaries = new Map();
worker.on("message", ({ id, result, error, diff }) => {
  if (diff) {
    summaries.set(diff.runId, diff);
    const waits = observed.get(diff.runId);
    if (waits && diff.files === waits.files) {
      observed.delete(diff.runId);
      waits.resolve(performance.now() - waits.started);
    }
    return;
  }
  const p = pending.get(id);
  pending.delete(id);
  if (p) error ? p.reject(new Error(error)) : p.resolve(result);
});
const rpc = (method, ...args) =>
  new Promise((resolve, reject) => {
    const id = ++serial;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, method, args });
  });
const percentile = (values, p) =>
  [...values].sort((a, b) => a - b)[
    Math.min(values.length - 1, Math.ceil(values.length * p) - 1)
  ];
const report = {
  date: new Date().toISOString(),
  fixture:
    "1,000 tracked text files per independent Git repository; 12 observed writes per environment; real worker and watcher",
  samples: [],
};
try {
  const dirs = await Promise.all(
    Array.from({ length: 6 }, async (_, i) => {
      const cwd = join(root, String(i));
      await mkdir(cwd);
      await Promise.all(
        Array.from({ length: 1000 }, (_, f) =>
          writeFile(join(cwd, `${f}.txt`), "before\n".repeat(20)),
        ),
      );
      for (const args of [
        ["init", "-b", "main"],
        ["config", "user.name", "Benchmark"],
        ["config", "user.email", "benchmark@invalid.example"],
        ["add", "."],
        ["commit", "-m", "fixture"],
      ])
        await exec("git", ["-C", cwd, ...args]);
      return cwd;
    }),
  );
  for (const count of [1, 3, 6]) {
    const checkpointMs = await Promise.all(
      dirs.slice(0, count).map(async (cwd, i) => {
        const t = performance.now();
        await rpc(
          "begin",
          cwd,
          `c-${count}-${i}`,
          `r-${count}-${i}`,
          `t-${count}-${i}`,
        );
        return performance.now() - t;
      }),
    );
    const latencies = [];
    for (let cycle = 0; cycle < 12; cycle++) {
      await Promise.all(
        dirs.slice(0, count).map(async (cwd, i) => {
          const runId = `r-${count}-${i}`;
          let timeout;
          const wait = new Promise((resolve, reject) => {
            timeout = setTimeout(
              () => reject(new Error("No live diff after 15 seconds")),
              15000,
            );
            observed.set(runId, {
              files: cycle + 1,
              started: performance.now(),
              resolve,
            });
          });
          await writeFile(
            join(cwd, `${count * 100 + cycle}.txt`),
            `after ${count} ${cycle}\n`,
          );
          try {
            latencies.push(await wait);
          } finally {
            clearTimeout(timeout);
          }
        }),
      );
    }
    const end = performance.now();
    await Promise.all(
      dirs.slice(0, count).map((_, i) => rpc("finish", `r-${count}-${i}`)),
    );
    report.samples.push({
      environments: count,
      checkpointMs: checkpointMs.map(Math.round),
      observationToWorkerNotificationMs: {
        p50: Math.round(percentile(latencies, 0.5)),
        p95: Math.round(percentile(latencies, 0.95)),
        max: Math.round(Math.max(...latencies)),
      },
      finalizationAllMs: Math.round(performance.now() - end),
      workerMemory: "not measured",
      rendererInputToPaint: "not measured by this backend benchmark",
    });
    console.log(report.samples.at(-1));
  }
  await writeFile(
    ".test-data/reports/workspace-benchmark.json",
    JSON.stringify(report, null, 2) + "\n",
  );
} finally {
  await worker.terminate();
  await rm(root, { recursive: true, force: true });
}
