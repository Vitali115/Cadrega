// Makes packages/core/src/device/deviceToolLock.json: for each Dispositivo tool pinned in
// deviceToolVersions.json, every package its tree may hold on a Mac (darwin arm64 and x64), with
// its exact version, its strongest published digest, and its edges (dependencies, optional and peer
// ones, bundled ones, os/cpu/libc) read from its own package.json inside its verified tarball, never
// from the registry's metadata. Dispositivo installs only what this lock names and follows only
// these edges (packages/core/src/device/npmInstaller.ts), so a new release of a dependency reaches
// people only when this is run again, on purpose, and the result reviewed and committed.
//
//   node scripts/device-tools-lock.mjs           write the lock
//   node scripts/device-tools-lock.mjs --check   exit 1 if the lock differs from what it would write
//
// It reads the npm registry (or `--registry <url>`) with Cadrega's own resolver, never npm.
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const device = `${root}packages/core/src/device/`;
const lockPath = `${device}deviceToolLock.json`;
const args = process.argv.slice(2);
const check = args.includes("--check");
const registryAt = args.indexOf("--registry");
const registry = registryAt >= 0 ? args[registryAt + 1] : undefined;

// The resolver is TypeScript: bundled in memory and loaded from a data URL, nothing written.
const bundled = await build({
  stdin: {
    contents: `export { resolveLock } from "./npmInstaller"; export { RegistryClient } from "./npmRegistry";`,
    resolveDir: device,
    loader: "ts",
  },
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  target: "node24",
  logLevel: "warning",
});
const { resolveLock, RegistryClient } = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);

const versions = JSON.parse(await readFile(`${device}deviceToolVersions.json`, "utf8"));
const client = new RegistryClient({ registry, env: process.env });
const platforms = [
  { os: "darwin", cpu: "arm64" },
  { os: "darwin", cpu: "x64" },
];
const lock = {
  "//": "Made by `node scripts/device-tools-lock.mjs` from deviceToolVersions.json: every package each tool may install on a Mac (darwin arm64 and x64), exact version → sha512 and the edges of its own package.json (read from its verified tarball). Run it again after changing the versions; review the diff.",
};
for (const [name, version] of Object.entries(versions).sort(([a], [b]) => (a < b ? -1 : 1))) {
  lock[`${name}@${version}`] = await resolveLock({ client, name, version, platforms });
}
const text = `${JSON.stringify(lock, null, 2)}\n`;

if (check) {
  const current = await readFile(lockPath, "utf8").catch(() => "");
  if (current !== text) {
    console.error("deviceToolLock.json differs from what the registry resolves today: run `node scripts/device-tools-lock.mjs` and review the diff.");
    process.exit(1);
  }
  console.log("deviceToolLock.json is current.");
} else {
  await writeFile(lockPath, text, "utf8");
  for (const [tool, packages] of Object.entries(lock)) {
    if (tool.startsWith("//")) continue;
    console.log(`${tool}: ${Object.keys(packages).length} packages`);
  }
}
