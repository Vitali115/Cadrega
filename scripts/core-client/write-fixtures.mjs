// Writes crates/core-client/fixtures/contracts.json from the contracts (see fixtures.ts):
//
//   node scripts/core-client/write-fixtures.mjs
//
// then `cargo test -p cadrega-core-client` says what the Rust client no longer reads.
import { build } from "esbuild";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const scratch = await mkdtemp(join(tmpdir(), "cadrega-core-client-"));
try {
  const bundle = join(scratch, "fixtures.mjs");
  await build({
    entryPoints: [join(root, "scripts/core-client/fixtures.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: bundle,
    logLevel: "warning",
  });
  const { fixtures } = await import(pathToFileURL(bundle).href);
  const out = join(root, "crates/core-client/fixtures/contracts.json");
  await writeFile(out, JSON.stringify(fixtures(), null, 2) + "\n");
  console.log(`wrote ${out}`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
