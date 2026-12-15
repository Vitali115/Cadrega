import { build } from "esbuild";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fork } from "node:child_process";
const dir = await mkdtemp(join(tmpdir(), "cadrega-activities-"));
await build({
  entryPoints: ["scripts/activity-fixture.ts"],
  outfile: join(dir, "fixture.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
});
const { fixture } = await import(pathToFileURL(join(dir, "fixture.mjs")).href);
fixture(join(dir, "cadrega.sqlite"), dir);
const child = fork(resolve("dist/core/core.mjs"), [], {
  stdio: ["ignore", "ignore", "pipe", "ipc"],
  env: {
    ...process.env,
    CADREGA_DATA_DIR: dir,
    CADREGA_WORKSPACE: dir,
    CADREGA_DEMO: "1",
    CADREGA_PORT: "0",
  },
});
child.stderr.on("data", (data) => process.stderr.write(data));
child.once("message", (ready) =>
  console.log(
    JSON.stringify({ url: `${ready.url}/#${ready.token}`, directory: dir }),
  ),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => child.kill(signal));
child.on("exit", (code) => {
  process.exitCode = code ?? 0;
});
