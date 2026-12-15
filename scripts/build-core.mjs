import { build } from "esbuild";
import { fileURLToPath, pathToFileURL } from "node:url";
import { recordOutputs } from "./build-manifest.mjs";

export async function buildCore(dist = "dist", { sourcemap = true, write = true } = {}) {
  const core = await build({
    entryPoints: {
      cli: "packages/core/src/cli.ts",
      core: "packages/core/src/server.ts",
      "persistence-worker": "packages/persistence/src/worker.ts",
      history: "packages/history-cli/src/index.ts",
      environment: "packages/terminal/src/cli.ts",
      "fork-worker": "packages/providers/src/fork-worker.ts",
      "workspace-worker": "packages/workspace/src/worker.ts",
      "usage-worker": "packages/core/src/usage/worker.ts",
      "semantic-worker": "packages/semantic/src/worker.ts",
      "history-measure": "packages/semantic/src/measure.ts",
      "compact-database": "packages/persistence/src/compact.ts",
    },
    outdir: `${dist}/core`,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    packages: "external",
    sourcemap,
    write,
    metafile: true, // build-manifest
    alias: { "@pierre/trees": fileURLToPath(new URL("./preparedInput.js", import.meta.resolve("@pierre/trees"))) },
    plugins: write ? [recordOutputs] : [], // build-manifest
  });
  // Cadrega Connect (packages/connect): the host beside a core, the client the shell starts
  // in place of one when the core is on another Computer.
  const connect = await build({
    entryPoints: { connect: "packages/connect/src/main.ts" },
    outdir: `${dist}/connect`,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    packages: "external",
    sourcemap,
    write,
    metafile: true, // build-manifest
    plugins: write ? [recordOutputs] : [], // build-manifest
  });
  return [core.metafile, connect.metafile];
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await buildCore();
