import { requireElectronEntry } from "./electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
import { build } from "esbuild";
import electron from "electron";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { monitor } from "./canvas-live/resources.mjs";
const root = resolve(process.argv[2]);
const output = resolve(process.argv[3] ?? root);
await mkdir(output, { recursive: true });
await build({
  entryPoints: ["scripts/canvas-live/stress.mjs"],
  outfile: join(output, "stress.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
});
const child = spawn(electron, [join(output, "stress.cjs")], {
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "",
    CADREGA_CANVAS_LIVE_DIR: root,
    CADREGA_CANVAS_STRESS_OUTPUT: output,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
const meter = monitor(child.pid, join(output, "stress-resources.jsonl"), () => {
  try {
    return JSON.parse(readFileSync(join(output, "stress-state.json"), "utf8"))
      .active;
  } catch {
    return ["stress-startup"];
  }
});
const code = await new Promise((r) => child.once("exit", r));
await meter.stop(join(output, "stress-resource-summary.json"));
console.log(JSON.stringify({ event: "stress-complete", code, root }));
