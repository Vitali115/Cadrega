// What a build made, written beside it as dist/build-manifest.json: every file it wrote, by
// its path in dist and its SHA-256 (docs/shell.md, "The app bundle"). scripts/shell/bundle.mjs
// carries exactly these files, and its check verifies them. It changes no other output:
// scripts/build.mjs only tells it what it wrote (each line it added ends in `// build-manifest`).
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";

const made = new Set();

/** An esbuild plugin that records the files a build wrote (its metafile's outputs). */
export const recordOutputs = {
  name: "build-manifest",
  setup(build) {
    build.onEnd((result) => {
      for (const output of Object.keys(result.metafile?.outputs ?? {})) made.add(resolve(output));
    });
  },
};

/** A file the build wrote by itself (a native module, the history command). */
export function recordFile(path) {
  made.add(resolve(path));
}

/**
 * Writes dist/build-manifest.json: what was recorded, and the renderer's folder whole (Vite
 * empties it on every build, so all it holds is this build's). A recorded file outside dist
 * or no longer there is a mistake of the build's, and fails it.
 */
export function writeBuildManifest(dist) {
  const root = resolve(dist);
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) made.add(path);
    }
  };
  if (existsSync(join(root, "renderer"))) walk(join(root, "renderer"));
  const files = {};
  for (const path of [...made].sort()) {
    if (!path.startsWith(root + sep) || !existsSync(path)) throw new Error(`build-manifest: ${path} is not a file the build left in ${dist}`);
    // By its path in dist with forward slashes on every system (Windows's relative() says backslashes).
    files[relative(root, path).split(sep).join("/")] = createHash("sha256").update(readFileSync(path)).digest("hex");
  }
  made.clear();
  writeFileSync(join(root, "build-manifest.json"), JSON.stringify({ format: 1, files }, null, 2) + "\n");
  return files;
}
