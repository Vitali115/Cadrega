import { requireElectronEntry } from "../electron-entry.cjs";
requireElectronEntry("This check is disabled until it has a shielded launcher");
// The omnibox and error-page check on the real browser host (harness.ts): bundled, run in a
// throwaway data folder against the local fixture server, its pictures in .test-data/omnibox/.
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import electron from "electron";
import { startBrowserFixtures } from "../browser-fixtures/server.mjs";

const directory = await mkdtemp(join(tmpdir(), "cadrega-omnibox-"));
const fixture = await startBrowserFixtures();
let code = 1;
try {
  await build({ entryPoints: ["scripts/browser-omnibox/harness.ts"], outfile: join(directory, "harness.cjs"), platform: "node", format: "cjs", bundle: true, external: ["electron"], logLevel: "warning" });
  // The web build's field, as a page of its own (web-field.tsx).
  await build({
    entryPoints: ["scripts/browser-omnibox/web-field.tsx"],
    outfile: join(directory, "web-field.js"),
    platform: "browser",
    format: "iife",
    bundle: true,
    jsx: "automatic",
    loader: { ".css": "text", ".svg": "text" },
    alias: { "@cadrega/contracts": resolve("packages/contracts/src/index.ts"), "@cadrega/i18n": resolve("packages/i18n/src/index.ts"), "@cadrega/client": resolve("packages/client/src/index.ts") },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "warning",
  });
  await writeFile(join(directory, "web-field.html"), '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="web-field.js"></script>');
  const env = { ...process.env, OMNIBOX_DATA: join(directory, "data"), OMNIBOX_OUT: resolve(".test-data/omnibox"), OMNIBOX_FIXTURE: fixture.url, OMNIBOX_WEB: join(directory, "web-field.html") };
  for (const key of Object.keys(env)) if (/^(CADREGA_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS)/.test(key)) delete env[key];
  const child = spawn(electron, [join(directory, "harness.cjs")], { env, stdio: ["ignore", "inherit", "inherit"] });
  const timeout = setTimeout(() => child.kill("SIGKILL"), 120000);
  code = await new Promise((r) => child.once("exit", (c) => r(c ?? 1)));
  clearTimeout(timeout);
} finally {
  await fixture.close().catch(() => {});
  await rm(directory, { recursive: true, force: true });
}
process.exit(code);
