import { requireElectronEntry } from "./electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
import { build } from "esbuild";
import electron from "electron";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { monitor } from "./canvas-live/resources.mjs";
const root = resolve(process.argv[2]);
await build({
  entryPoints: ["scripts/canvas-live/ui.mjs"],
  outfile: join(root, "ui.cjs"),
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
});
const child = spawn(electron, [join(root, "ui.cjs")], {
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "",
    CADREGA_CANVAS_LIVE_DIR: root,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
const meter = monitor(child.pid, join(root, "ui-resources.jsonl"), () => [
  "visible-ui",
]);
const code = await new Promise((r) => child.once("exit", r));
await meter.stop(join(root, "ui-resource-summary.json"));
console.log(JSON.stringify({ event: "ui-complete", code, root }));
