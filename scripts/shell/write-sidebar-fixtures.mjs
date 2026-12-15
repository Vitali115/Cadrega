// Writes crates/sidebar/fixtures/sidebar.json from the web build's sidebar (see
// sidebar-fixtures.ts):
//
//   node scripts/shell/write-sidebar-fixtures.mjs
//
// then `cargo test -p cadrega-sidebar` says where the native sidebar answers otherwise.
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = await mkdtemp(join(tmpdir(), "cadrega-sidebar-"));
try {
  const bundle = join(scratch, "fixtures.mjs");
  await build({
    entryPoints: [join(root, "scripts/shell/sidebar-fixtures.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: bundle,
    absWorkingDir: root,
    alias: { "@cadrega/contracts": "./packages/contracts/src/index.ts", "@cadrega/i18n": "./packages/i18n/src/index.ts" },
    logLevel: "warning",
  });
  const { fixtures } = await import(pathToFileURL(bundle).href);
  const out = join(root, "crates/sidebar/fixtures/sidebar.json");
  await writeFile(out, JSON.stringify(fixtures(), null, 2) + "\n");
  console.log(`wrote ${out}`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
