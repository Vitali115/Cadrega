import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { buildCore } from "./build-core.mjs";
import { linkProblems } from "./shell/bundle-lib.mjs";

const forbidden = new Set(["react", "react-dom", "electron", "three"]);
// Claude's Agent SDK is an optional dependency under a proprietary license: an install from sources
// gets it, the Core tarball never redistributes it (the Core reports Claude as unavailable without it).
const CLAUDE_SDK = "@anthropic-ai/claude-agent-sdk";
export const excludedPackage = name => name === CLAUDE_SDK || name.startsWith(`${CLAUDE_SDK}-`);
const readJson = path => JSON.parse(readFileSync(path, "utf8"));

export function keepFile(name, path, os, arch) {
  const parts = path.split("/");
  if (parts.includes(".bin")) return false;
  if (name === "node-pty") {
    if (["deps", "third_party"].includes(parts[0])) return false;
    if (parts[0] === "build" && parts.length > 1)
      return parts[1] === "Release" && (parts.length === 2 || ["spawn-helper", "pty.node"].includes(parts[2]));
    if (parts[0] === "prebuilds" && parts[1]) return parts[1] === `${os}-${arch}`;
  }
  if (name === "onnxruntime-node" && parts[0] === "bin" && /^napi-v\d+$/.test(parts[1]))
    return (!parts[2] || parts[2] === os) && (!parts[3] || parts[3] === arch);
  return true;
}

export function validatePayload(root) {
  const problems = linkProblems(root);
  if (problems.length) throw new Error(JSON.stringify(problems));
  const top = realpathSync(root);
  for (const entry of readdirSync(top, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      const target = realpathSync(join(entry.parentPath, entry.name));
      if (target !== top && !target.startsWith(top + sep)) throw new Error(`External link at ${entry.parentPath}/${entry.name}`);
    }
    if ((basename(entry.parentPath) === "node_modules" && forbidden.has(entry.name)) ||
        (entry.name === "package.json" && entry.isFile() && forbidden.has(readJson(join(entry.parentPath, entry.name)).name)))
      throw new Error(`Forbidden package at ${entry.parentPath}/${entry.name}`);
    if ((basename(entry.parentPath) === "@anthropic-ai" && excludedPackage(`@anthropic-ai/${entry.name}`)) ||
        entry.name.startsWith("@anthropic-ai+claude-agent-sdk") || // pnpm's store folder
        (entry.name === "package.json" && entry.isFile() && excludedPackage(readJson(join(entry.parentPath, entry.name)).name ?? "")))
      throw new Error(`Excluded package at ${entry.parentPath}/${entry.name}`);
  }
}

// Preserve pnpm's version-specific dependency resolution, rebuilding relative links.
function copyModules(root, names, os, arch) {
  const store = realpathSync("node_modules/.pnpm");
  const dest = join(root, "node_modules");
  const visited = new Set();
  function install(name, modules, target, optional = false) {
    if (excludedPackage(name)) return;
    const src = join(modules, name);
    if (optional && !existsSync(src)) return;
    const source = realpathSync(src);
    const location = relative(store, source);
    if (location.startsWith("..")) throw new Error(`Unexpected dependency location: ${name}`);
    const pkg = readJson(join(source, "package.json"));
    if ((pkg.os && !pkg.os.includes(os)) || (pkg.cpu && !pkg.cpu.includes(arch))) {
      if (optional) return;
      throw new Error(`Unsupported dependency: ${name}`);
    }
    const to = join(dest, ".pnpm", location);
    const link = join(target, name);
    if (link !== to && !existsSync(link)) {
      mkdirSync(dirname(link), { recursive: true });
      symlinkSync(relative(dirname(link), to), link);
    }
    if (visited.has(source)) return;
    visited.add(source);
    cpSync(source, to, { recursive: true, verbatimSymlinks: true,
      filter: file => keepFile(name, relative(source, file), os, arch) });
    const peers = join(store, location.split("/")[0], "node_modules");
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
      install(dep, peers, join(dest, ".pnpm", relative(store, peers)), dep in (pkg.optionalDependencies ?? {}) || pkg.peerDependenciesMeta?.[dep]?.optional);
    }
  }
  for (const name of names) install(name, "node_modules", dest);
}

async function packageCore() {
  const { values } = parseArgs({ options: { "node-bin": { type: "string", default: process.execPath }, out: { type: "string", default: "out/core" } } });
  const [node, version, os, arch] = JSON.parse(execFileSync(resolve(values["node-bin"]),
    ["-p", "JSON.stringify([process.execPath, process.versions.node, process.platform, process.arch])"], { encoding: "utf8" }));
  const target = `${os}-${arch}`;
  if (!/^24\./.test(version) || Number(version.split(".")[1]) < 13 || os !== process.platform || arch !== process.arch ||
      !["darwin-arm64", "linux-arm64", "linux-x64"].includes(target)) throw new Error(`Unsupported Node runtime: ${version} ${target}`);
  const out = resolve(values.out);
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(out, ".stage-"));
  const root = join(stage, "cadrega-core");
  function copy(src, path) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    copyFileSync(src, join(root, path));
  }
  try {
    const builds = await buildCore(join(root, "dist"), { sourcemap: false });
    const modules = new Set(["node-pty"]); // loaded with createRequire
    for (const build of builds) for (const output of Object.values(build.outputs))
      for (const { external, path } of output.imports) if (external && !isBuiltin(path) && !path.startsWith("."))
        modules.add(path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/"));
    for (const name of modules) if (excludedPackage(name)) modules.delete(name);
    copyModules(root, modules, os, arch);
    copy(node, "runtime/bin/node");
    const licenses = [resolve(dirname(node), "../LICENSE")];
    if (version === process.versions.node) licenses.push(resolve(dirname(process.execPath), "../LICENSE"));
    const license = licenses.find(existsSync);
    if (license) copy(license, "licenses/node-LICENSE");
    else {
      const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/v${version}/LICENSE`);
      if (!response.ok) throw new Error(`Node license unavailable for v${version}`);
      mkdirSync(join(root, "licenses"));
      writeFileSync(join(root, "licenses/node-LICENSE"), await response.text());
    }
    for (const file of ["NOTICE.md", "LICENSE.md"]) copy(`node_modules/@pierre/trees/${file}`, `licenses/pierre-trees-${file}`);
    for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]) copy(file, file);
    const cli = "packages/core/bin/cadrega-core.mjs";
    copy(cli, cli);
    const pkgVersion = readJson("package.json").version;
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "cadrega-core", type: "module", version: pkgVersion }));
    mkdirSync(join(root, "bin"));
    writeFileSync(join(root, "bin/cadrega-core"), `#!/bin/sh
set -eu
root=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd)
exec "$root/runtime/bin/node" "$root/${cli}" "$@"
`, { mode: 0o755 });
    validatePayload(root);
    const archive = `cadrega-core-${target}.tar.gz`;
    const owner = os === "darwin" ? ["--uid", "0", "--gid", "0", "--uname", "root", "--gname", "root"] : ["--owner=0", "--group=0"];
    execFileSync("tar", [...owner, "-czf", archive, "cadrega-core"], { cwd: stage, env: { ...process.env, COPYFILE_DISABLE: "1" } });
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(join(stage, archive))) hash.update(chunk);
    const sha256 = hash.digest("hex");
    const bytes = statSync(join(stage, archive)).size;
    renameSync(join(stage, archive), join(out, archive));
    writeFileSync(join(out, "SHA256SUMS"), `${sha256}  ${archive}\n`);
    writeFileSync(join(out, "manifest.json"), JSON.stringify({ archive, target, version: pkgVersion, node: version, bytes, sha256 }, null, 2) + "\n");
    console.log(`${archive}: ${bytes} bytes, SHA-256 ${sha256}`);
  } finally { rmSync(stage, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await packageCore();
