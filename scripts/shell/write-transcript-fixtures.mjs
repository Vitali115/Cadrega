// Writes crates/transcript/fixtures/*.json from the web build's timeline (see
// transcript-fixtures.ts):
//
//   node scripts/shell/write-transcript-fixtures.mjs
//
// then `cargo test -p cadrega-transcript` says where the native timeline answers otherwise.
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = await mkdtemp(join(tmpdir(), "cadrega-transcript-"));
try {
  const bundle = join(scratch, "fixtures.mjs");
  await build({
    entryPoints: [join(root, "scripts/shell/transcript-fixtures.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: bundle,
    absWorkingDir: root,
    alias: { "@cadrega/contracts": "./packages/contracts/src/index.ts", "@cadrega/i18n": "./packages/i18n/src/index.ts", "@cadrega/client": "./packages/client/src/index.ts" },
    logLevel: "warning",
  });
  const { fixtures } = await import(pathToFileURL(bundle).href);
  // One case a line: a change shows as the cases it changed.
  const lines = (value) =>
    Array.isArray(value)
      ? `[\n${value.map((v) => ` ${JSON.stringify(v)}`).join(",\n")}\n]`
      : value && typeof value === "object"
        ? `{\n${Object.entries(value).map(([k, v]) => ` ${JSON.stringify(k)}: ${Array.isArray(v) ? lines(v).replace(/\n/g, "\n ") : JSON.stringify(v)}`).join(",\n")}\n}`
        : JSON.stringify(value);
  for (const [name, value] of Object.entries(await fixtures())) {
    const out = join(root, "crates/transcript/fixtures", name);
    await writeFile(out, lines(value) + "\n");
    console.log(`wrote ${out}`);
  }
} finally {
  await rm(scratch, { recursive: true, force: true });
}
