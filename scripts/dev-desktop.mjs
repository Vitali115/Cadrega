// The thin desktop from this repository on Windows and Linux (Wave Win/Linux): built, then started
// standalone (`electron .`, apps/desktop/standalone.ts) on a data folder of its own, made for this
// run and removed after it, so that nothing of the person's own Cadrega is read or written. Not on
// macOS, where the desktop runs under its native shell (scripts/shell/bundle.mjs) and a repository
// desktop without it refuses to start.
//
//   node scripts/dev-desktop.mjs [--no-build] [--keep-data] [--native-frame] [-- <Electron's arguments>]
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

/** What this run is given of the caller's environment: nothing that names a shell, a Computer or a data folder. */
const NOT_PASSED = /^(?:CADREGA_(?:SHELL_|COMPUTER|DATA_DIR|DOWNLOADS_DIR|WINDOW_FOLDER_ID|SECOND_HELPER|CHECK_)|ELECTRON_RUN_AS_NODE$)/;

/** How the standalone desktop is started: Electron on this repository, its data folder the run's own. */
export function devDesktopPlan({ platform = process.platform, electron, data, env = process.env, nativeFrame = false, extra = [] }) {
  if (platform === "darwin") throw new Error("On macOS the desktop runs under its native shell: node scripts/shell/bundle.mjs");
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !NOT_PASSED.test(name)));
  return {
    command: electron,
    args: [".", ...extra],
    env: { ...kept, CADREGA_DATA_DIR: data, CADREGA_DOWNLOADS_DIR: join(data, "downloads"), ...(nativeFrame ? { CADREGA_WINDOW_FRAME: "native" } : {}) },
  };
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "no-build": { type: "boolean", default: false }, "keep-data": { type: "boolean", default: false }, "native-frame": { type: "boolean", default: false } },
  });
  if (process.platform === "darwin") throw new Error("On macOS the desktop runs under its native shell: node scripts/shell/bundle.mjs");
  if (!values["no-build"]) await (await import("./build.mjs")).buildAll();
  // The `electron` package's main is the path of its binary, as Node requires it.
  const electron = createRequire(import.meta.url)("electron");
  const data = mkdtempSync(join(tmpdir(), "cadrega-desktop-dev-"));
  const plan = devDesktopPlan({ electron, data, nativeFrame: values["native-frame"], extra: positionals });
  console.log(`cadrega: the standalone desktop on ${data}${values["keep-data"] ? " (kept)" : " (removed at the end)"}`);
  const child = spawn(plan.command, plan.args, { stdio: "inherit", env: plan.env });
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  child.on("exit", (code, signal) => {
    if (!values["keep-data"]) rmSync(data, { recursive: true, force: true });
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
