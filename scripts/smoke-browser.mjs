import { requireElectronEntry } from "./electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
import { build } from "esbuild";
import { mkdir, mkdtemp, rm, copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import electron from "electron";
import { startBrowserFixtures } from "./browser-fixtures/server.mjs";
await mkdir(".test-data/reports", { recursive: true });
const directory = await mkdtemp(join(tmpdir(), "cadrega-browser-smoke-"));
const fixture = await startBrowserFixtures();
try {
  await build({
    entryPoints: ["packages/browser/src/native-smoke.ts"],
    outfile: join(directory, "smoke.cjs"),
    platform: "node",
    format: "cjs",
    bundle: true,
    external: ["electron"],
  });
  const child = spawn(electron, [join(directory, "smoke.cjs")], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "",
      CADREGA_BROWSER_SMOKE_DATA: directory,
      CADREGA_BROWSER_FIXTURE: fixture.url,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  const timeout = setTimeout(
    () => child.kill("SIGKILL"),
    process.env.CADREGA_NATIVE_SMOKE === "1" ? 480000 : 80000,
  );
  const code = await new Promise((resolve) => child.once("exit", resolve));
  clearTimeout(timeout);
  if (!output.includes('"ok": true'))
    throw new Error("Native browser smoke exited without a successful report");
  if (code !== 0) throw new Error(`Native browser smoke failed (${code})`);
  const report = JSON.parse(output.match(/\{\n  "ok": true,[\s\S]*?\n\}/)[0]);
  await writeFile(
    process.env.CADREGA_NATIVE_SMOKE === "1"
      ? process.env.CADREGA_BROWSER_PROVIDER === "meta" ? ".test-data/reports/browser-meta.json" : process.env.CADREGA_BROWSER_PROVIDER === "grok" ? ".test-data/reports/browser-grok.json" : ".test-data/reports/browser-providers.json"
      : ".test-data/reports/browser-native.json",
    JSON.stringify({ date: new Date().toISOString(), ...report }, null, 2) +
      "\n",
  );
} finally {
  await fixture.close();
  await rm(directory, { recursive: true, force: true });
}
