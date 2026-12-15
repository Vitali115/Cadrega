import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { buildAll } from "./build.mjs";
if (!process.argv.includes("--web")) {
  console.error("Run pnpm dev:web for the diagnostic web renderer or node scripts/shell/bundle.mjs to build the native macOS app.");
  process.exit(1);
}
await buildAll();
const child = spawn(
  process.execPath,
  ["dist/core/core.mjs"],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      CADREGA_DEMO: "1",
      CADREGA_DATA_DIR: mkdtempSync(join(tmpdir(), "cadrega-web-dev-")),
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => {
  process.exitCode = code ?? 0;
});
