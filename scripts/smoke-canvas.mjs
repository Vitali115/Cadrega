import { requireElectronEntry } from "./electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
import { build } from "esbuild";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import electron from "electron";
import { createRequire } from "node:module";
await mkdir(".test-data/reports", { recursive: true });
const directory = await mkdtemp(join(tmpdir(), "cadrega-canvas-smoke-"));
await build({
  entryPoints: ["packages/core/src/canvas-native-smoke.ts"],
  outfile: join(directory, "smoke.cjs"),
  platform: "node",
  format: "cjs",
  bundle: true,
  external: ["electron"],
  plugins: [
    {
      name: "native-esbuild",
      setup(b) {
        b.onResolve({ filter: /^esbuild$/ }, () => ({
          path: createRequire(import.meta.url).resolve("esbuild"),
          external: true,
        }));
      },
    },
  ],
});
const child = spawn(electron, [join(directory, "smoke.cjs")], {
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: "",
    CADREGA_CANVAS_SMOKE_DATA: directory,
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let output = "";
child.stdout.on("data", (chunk) => (output += chunk));
child.stdout.pipe(process.stdout);
child.stderr.pipe(process.stderr);
const timeout = setTimeout(() => child.kill("SIGKILL"), 80000);
const code = await new Promise((resolve) => child.once("exit", resolve));
clearTimeout(timeout);
if (code !== 0 || !output.includes('"ok": true'))
  throw new Error(`Canvas smoke failed (${code})`);
const report = JSON.parse(output.slice(output.indexOf('{\n  "ok": true')));
await writeFile(
  ".test-data/reports/canvas-native.json",
  JSON.stringify({ date: new Date().toISOString(), ...report }, null, 2) + "\n",
);
