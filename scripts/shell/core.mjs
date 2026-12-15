// The core as the native shell starts it (apps/shell/src/core.rs, docs/shell.md "Resilience"),
// for the checks that play the shell: Electron's binary as Node running dist/core/core.mjs,
// a desktop link at `link`, stdin held open (closing it is how the shell lets the core go),
// and the line on stdout that says it is up.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { join } from "node:path";

const PREFIX = "cadrega-core-ready ";

/** Starts the core; `ready` resolves with {url, token, link: {path, token}}. */
export function startCore({ root, env, link, log }) {
  const electron = createRequire(import.meta.url)("electron");
  const child = spawn(electron, [join(root, "dist/core/core.mjs")], {
    env: { ...env, ELECTRON_RUN_AS_NODE: "1", CADREGA_DESKTOP_BROWSER: "1", CADREGA_DESKTOP_LINK: link },
    stdio: ["pipe", "pipe", log ?? "inherit"],
  });
  const ready = new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (line.startsWith(PREFIX)) resolve(JSON.parse(line.slice(PREFIX.length)));
    });
    child.once("exit", (code, signal) => reject(new Error(`the core stopped (${code ?? signal})`)));
  });
  const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
  return {
    child,
    ready,
    exited,
    /** As the shell lets it go: its stdin closes. */
    release: () => child.stdin.end(),
  };
}
