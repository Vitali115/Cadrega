import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry();
import { app, BrowserWindow } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { CanvasRenderer } from "../../apps/desktop/canvas-renderer.ts";
const root = process.env.CADREGA_CANVAS_LIVE_DIR;
const output = process.env.CADREGA_CANVAS_STRESS_OUTPUT ?? root;
const rounds = Math.min(
  10,
  Math.max(1, Number(process.env.CADREGA_CANVAS_STRESS_ROUNDS) || 1),
);
const jobsPerRound = Math.min(
  1000,
  Math.max(1, Number(process.env.CADREGA_CANVAS_STRESS_JOBS) || 60),
);
async function main() {
  app.setName("Cadrega canvas render stress");
  app.setPath("userData", join(output, "stress-electron"));
  app.on("window-all-closed", () => {});
  await app.whenReady();
  const ready = JSON.parse(await readFile(join(root, "ready.json"), "utf8")),
    report = JSON.parse(await readFile(join(root, "report.json"), "utf8"));
  const rpc = async (command) => {
    const res = await fetch(ready.url + "/rpc", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + ready.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
    });
    const data = await res.json();
    if (data.error) throw Error(data.error);
    return data.result;
  };
  const snapshots = await Promise.all(
    report.matrix
      .filter((r) => r.artifactId)
      .map((r) => rpc({ method: "canvas.get", id: r.artifactId })),
  );
  const { key } = await rpc({ method: "canvas.access" });
  const renderer = new CanvasRenderer();
  const rows = [],
    phases = [];
  const mark = async (phase) => {
    phases.push({
      phase,
      at: new Date().toISOString(),
      metrics: app.getAppMetrics(),
    });
    await writeFile(
      join(output, "stress-state.json"),
      JSON.stringify({ active: [phase] }),
    );
  };
  await mark("stress-idle-before");
  await delay(10000);
  for (let round = 1; round <= rounds; round++) {
    await mark(`stress-round-${round}-2-workers-${jobsPerRound}-renders`);
    let index = 0;
    const worker = async () => {
      while (index < jobsPerRound) {
        const n = index++,
          a = snapshots[n % snapshots.length],
          start = performance.now();
        try {
          const result = await renderer.render(randomUUID(), {
            artifact: a,
            options: {
              artifactId: a.id,
              ...(n % 4 === 0 ? { page: "main" } : { boardId: "planner.html" }),
              theme: "dark",
              settleMs: 200,
              screenshot: true,
              viewport: { width: 1200, height: 900 },
            },
            origin: ready.url,
            assetKey: key,
          });
          rows.push({
            round,
            n,
            at: new Date().toISOString(),
            artifactId: a.id,
            version: result.version,
            durationMs: performance.now() - start,
            imageBytes: result.image
              ? Buffer.byteLength(result.image, "base64")
              : 0,
            passed: result.passed,
            errors: result.diagnostics.errors,
          });
        } catch (error) {
          rows.push({
            round,
            n,
            durationMs: performance.now() - start,
            error: String(error),
          });
        }
        await writeFile(
          join(output, `stress-worker-${n % 2}.json`),
          JSON.stringify(rows),
        );
      }
    };
    await Promise.all([worker(), worker()]);
    await mark(`stress-idle-after-${round}`);
    await delay(15000);
  }
  renderer.close();
  await mark("stress-closed");
  await writeFile(
    join(output, "stress-report.json"),
    JSON.stringify(
      {
        phases,
        jobs: rows.sort((a, b) => a.round - b.round || a.n - b.n),
        rounds,
        jobsPerRound,
        remainingWindows: BrowserWindow.getAllWindows().length,
        finalMetrics: app.getAppMetrics(),
      },
      null,
      2,
    ),
  );
  app.exit(0);
}
main().catch((e) => {
  console.error(e);
  app.exit(1);
});
