// The thin desktop's payload for Windows and Linux (Wave Win/Linux): Electron's app folder, which
// scripts/package-installers.mjs wraps into a Linux .deb / .AppImage or a Windows NSIS Setup.exe
// and portable .zip, assembled from a build (scripts/build.mjs) for one target: linux-x64,
// linux-arm64, win32-x64, win32-arm64. macOS is not one: its app is the native shell's
// (scripts/shell/bundle.mjs).
//
//   node scripts/package-desktop.mjs [--os linux|win32] [--arch x64|arm64] [--out out/desktop]
//                                    [--dist dist] [--build] [--allow-incomplete] [--sourcemaps]
//
// What it holds (out/desktop/cadrega-desktop-<os>-<arch>/):
//   package.json             the app's name, version and main (dist/desktop/main.cjs), for Electron
//   dist/core, dist/connect  the core and Cadrega Connect, built again here without sourcemaps
//                            (package-core.mjs's way: their metafiles name the packages they load)
//   dist/desktop             the desktop's bundles, never macOS's addons (*.node)
//   dist/renderer            the pages
//   dist/bin                 the agents' history command, only when it was built for this target
//   node_modules             what the core and Connect load, and what those load, laid out flat
//                            (npm's way: no links, which Windows and its installers do not keep),
//                            each native file this target's, Claude's Agent SDK never
//   bin/cadrega(.cmd)        starts the payload with an Electron runtime (CADREGA_ELECTRON, or
//                            `electron` on PATH): a smoke test on the target before it is wrapped
//   desktop-manifest.json    target, versions, what native files it needs and has, every file's SHA-256
//
// Run on the target itself (CI), every native file is there and checked. Run for another target
// (a cross staging from this Mac, say), what was installed for this machine is left out and what
// the target would need is named; it is refused unless --allow-incomplete.
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { excludedPackage, keepFile, validatePayload } from "./package-core.mjs";

/** The targets this payload is made for. */
export const TARGETS = ["linux-x64", "linux-arm64", "win32-x64", "win32-arm64"];
/** The parts of a build the desktop runs (bin, when built for the target, besides). */
export const DIST_PARTS = ["core", "connect", "desktop", "renderer"];
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const posixPath = (path) => path.split(sep).join("/");

/**
 * Whether a file of a build goes into the payload (`part`: its folder in dist; `path`: its path
 * there). macOS's addons (dist/desktop/*.node) never do, nor the shielded checks' own core
 * (dist/core/check-core.cjs, macOS's repository checks), nor sourcemaps unless asked.
 */
export function keepDistFile(part, path, { sourcemaps = false } = {}) {
  if (!DIST_PARTS.includes(part)) return false;
  if (!sourcemaps && path.endsWith(".map")) return false;
  if (part === "desktop" && path.endsWith(".node")) return false;
  if (part === "core" && path === "check-core.cjs") return false;
  return true;
}

/** Whether a file of a package goes into the payload: package-core.mjs's rule, and no debug symbols (Windows's .pdb). */
export function keepModuleFile(name, path, os, arch) {
  return keepFile(name, path, os, arch) && !path.endsWith(".pdb");
}

/** The binary format each target runs. */
export const FORMAT = { darwin: "mach-o", linux: "elf", win32: "pe" };
const ELF_MACHINES = { 0x03: "ia32", 0x28: "arm", 0x3e: "x64", 0xb7: "arm64" };
const PE_MACHINES = { 0x014c: "ia32", 0x01c4: "arm", 0x8664: "x64", 0xaa64: "arm64" };

/**
 * What a file's first bytes say it is: a Mach-O (thin or fat), an ELF or a PE, with its
 * architecture when it says one; anything else is null. Read from its header only.
 */
export function binaryKind(head) {
  if (head.length < 4) return null;
  const magic = head.readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) {
    const little = magic === 0xcefaedfe || magic === 0xcffaedfe;
    const cpu = head.length >= 8 ? (little ? head.readUInt32LE(4) : head.readUInt32BE(4)) : 0;
    return { format: "mach-o", arch: cpu === 0x01000007 ? "x64" : cpu === 0x0100000c ? "arm64" : undefined };
  }
  if (magic === 0xcafebabe && head.length >= 8 && head.readUInt32BE(4) < 32) return { format: "mach-o", arch: "universal" };
  if (magic === 0x7f454c46 && head.length >= 20) {
    const machine = head[5] === 2 ? head.readUInt16BE(18) : head.readUInt16LE(18);
    return { format: "elf", arch: ELF_MACHINES[machine] };
  }
  if (head[0] === 0x4d && head[1] === 0x5a && head.length >= 0x40) {
    const at = head.readUInt32LE(0x3c);
    if (at + 6 <= head.length && head.readUInt32BE(at) === 0x50450000) return { format: "pe", arch: PE_MACHINES[head.readUInt16LE(at + 4)] };
    return { format: "pe" };
  }
  return null;
}

/** A file's first bytes (enough for a PE's header), without reading the rest. */
function headOf(path, size = 4096) {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(size);
    return buffer.subarray(0, readSync(fd, buffer, 0, size, 0));
  } finally {
    closeSync(fd);
  }
}

/** Every regular file under a folder, by its path from there (forward slashes), never through a link. */
function filesOf(root) {
  const out = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(posixPath(relative(root, path)));
    }
  };
  walk(root);
  return out.sort();
}

/**
 * The native files of a payload that its target cannot load: another system's format (a macOS
 * Mach-O in a Linux payload), or another architecture's. On Windows an executable of another
 * architecture runs (emulated, or 32-bit on 64-bit) and is let be; a library (.node, .dll) never.
 */
export function foreignBinaries(root, os, arch) {
  const found = [];
  for (const path of filesOf(root)) {
    const kind = binaryKind(headOf(join(root, path)));
    if (!kind) continue;
    const executable = os === "win32" && /\.exe$/i.test(path);
    if (kind.format !== FORMAT[os]) found.push({ path, ...kind });
    else if (!executable && kind.arch && kind.arch !== arch) found.push({ path, ...kind });
  }
  return found;
}

/**
 * The native files a payload must have for its target, by package: node-pty's terminal (its build
 * or its prebuild for the target; ConPTY's on Windows), onnxruntime's binding for search by meaning,
 * esbuild's binary for the target. A package the payload does not hold asks for nothing.
 */
export const NATIVES = [
  {
    name: "node-pty",
    needs: (os, arch) => (os === "win32" ? [[`prebuilds/${os}-${arch}/pty.node`, `build/Release/pty.node`], [`prebuilds/${os}-${arch}/conpty.node`, `build/Release/conpty.node`]] : [[`build/Release/pty.node`, `prebuilds/${os}-${arch}/pty.node`]]),
  },
  { name: "onnxruntime-node", needs: (os, arch) => [[`bin/napi-v6/${os}/${arch}/onnxruntime_binding.node`]] },
  { name: "esbuild", needs: (os, arch) => [[`node_modules/@esbuild/${os}-${arch}/${os === "win32" ? "esbuild.exe" : "bin/esbuild"}`, `../@esbuild/${os}-${arch}/${os === "win32" ? "esbuild.exe" : "bin/esbuild"}`]] },
];

/** What a payload lacks of `NATIVES` for its target: `<package>: one of <paths>`. */
export function missingNatives(root, os, arch) {
  const missing = [];
  for (const { name, needs } of NATIVES) {
    const folder = join(root, "node_modules", ...name.split("/"));
    if (!existsSync(folder)) continue;
    for (const choices of needs(os, arch))
      if (!choices.some((path) => existsSync(join(folder, ...path.split("/"))))) missing.push(`${name}: one of ${choices.join(", ")}`);
  }
  return missing;
}

/**
 * The packages `roots` load and what those load, as pnpm resolved them for this machine
 * (node_modules/.pnpm): each package once, by its folder in the store, with the dependency it
 * resolves for each name (declared, optional or peer: package-core.mjs's rule). Claude's Agent
 * SDK is never one; a package for another system or architecture is left out when optional and
 * refused otherwise.
 */
export function moduleGraph(roots, { modules = "node_modules", os, arch }) {
  const store = realpathSync(join(modules, ".pnpm"));
  const nodes = new Map();
  const visit = (name, from, optional) => {
    if (excludedPackage(name)) return undefined;
    const link = join(from, ...name.split("/"));
    if (!existsSync(link)) {
      if (optional) return undefined;
      throw new Error(`Missing dependency: ${name} (from ${relative(store, from) || modules})`);
    }
    const source = realpathSync(link);
    const id = posixPath(relative(store, source));
    if (id.startsWith("..")) throw new Error(`Unexpected dependency location: ${name}`);
    if (nodes.has(id)) return id;
    const pkg = readJson(join(source, "package.json"));
    if ((pkg.os && !pkg.os.includes(os)) || (pkg.cpu && !pkg.cpu.includes(arch))) {
      if (optional) return undefined;
      throw new Error(`Unsupported dependency for ${os}-${arch}: ${name}`);
    }
    const node = { id, name, version: pkg.version, source, deps: new Map() };
    nodes.set(id, node);
    // pnpm puts a package's dependencies beside it: <store>/<id>/node_modules/<dep>.
    const beside = join(store, id.split("/")[0], "node_modules");
    const optionals = { ...pkg.optionalDependencies };
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
      if (dep === name) continue;
      const resolved = visit(dep, beside, dep in optionals || pkg.peerDependenciesMeta?.[dep]?.optional === true);
      if (resolved) node.deps.set(dep, resolved);
    }
    return id;
  };
  const top = new Map();
  for (const name of roots) {
    const id = visit(name, modules, false);
    if (id) top.set(name, id);
  }
  return { nodes, roots: top };
}

/**
 * Where each package of a graph goes in a flat node_modules (npm's hoisting): at the top when its
 * name is free there, else under the package that needs it, so that Node's resolution from every
 * package finds the very version pnpm resolved for it. Returns [location, id] pairs, a location
 * being the package's path under node_modules (`a/node_modules/b`).
 */
export function hoist(graph) {
  const folders = new Map([["", new Map()]]);
  const placed = new Map();
  const queue = [];
  const put = (at, name, id) => {
    if (!folders.has(at)) folders.set(at, new Map());
    folders.get(at).set(name, id);
    const location = at ? `${at}/node_modules/${name}` : name;
    placed.set(location, id);
    queue.push(location);
  };
  for (const [name, id] of graph.roots) put("", name, id);
  // The folders Node looks in from a package, nearest first: its own node_modules, each package above, the top.
  const chain = (location) => {
    const parts = location.split("/node_modules/");
    return parts.map((_, i) => parts.slice(0, parts.length - i).join("/node_modules/")).concat("");
  };
  while (queue.length) {
    const location = queue.shift();
    if (location.split("/node_modules/").length > 32) throw new Error(`Dependencies nest too deep at ${location}`);
    for (const [dep, id] of graph.nodes.get(placed.get(location)).deps) {
      let found;
      for (const at of chain(location)) {
        const there = folders.get(at)?.get(dep);
        if (there) {
          found = there;
          break;
        }
      }
      if (found === id) continue;
      put(found ? location : "", dep, id);
    }
  }
  return [...placed].sort(([a], [b]) => a.localeCompare(b));
}

/** The packages a graph holds, laid out flat in `dest` (its node_modules), each file by `keepModuleFile`. */
export function copyModules(graph, dest, os, arch) {
  const placements = hoist(graph);
  for (const [location, id] of placements) {
    const node = graph.nodes.get(id);
    const to = join(dest, ...location.split("/"));
    mkdirSync(to, { recursive: true });
    cpSync(node.source, to, {
      recursive: true,
      dereference: true,
      filter: (file) => {
        const path = posixPath(relative(node.source, file));
        return !path || keepModuleFile(node.name, path, os, arch);
      },
    });
  }
  return placements.length;
}

/** The packages a build's metafiles load from node_modules (package names, not builtins nor relative files). */
export function externalPackages(metafiles) {
  const modules = new Set(["node-pty"]); // loaded with createRequire (packages/terminal)
  for (const metafile of metafiles)
    for (const output of Object.values(metafile.outputs))
      for (const { external, path } of output.imports)
        if (external && !isBuiltin(path) && !path.startsWith(".") && !path.startsWith("/"))
          modules.add(path.split("/").slice(0, path.startsWith("@") ? 2 : 1).join("/"));
  for (const name of modules) if (excludedPackage(name)) modules.delete(name);
  return [...modules].sort();
}

/** The target a binary of the build was made for: the agents' history command goes only into its own target's payload. */
function builtFor(path, os, arch) {
  const kind = binaryKind(headOf(path));
  return !!kind && kind.format === FORMAT[os] && kind.arch === arch;
}

/** The payload's launchers: Electron (CADREGA_ELECTRON, or `electron` on PATH) given the payload's folder. */
export function launchers(os) {
  if (os === "win32")
    return {
      "bin/cadrega.cmd": [
        "@echo off",
        "rem Starts Cadrega's thin desktop from this payload with an Electron runtime: CADREGA_ELECTRON, or electron on PATH.",
        "setlocal",
        'set "ROOT=%~dp0.."',
        'if defined CADREGA_ELECTRON (set "ELECTRON=%CADREGA_ELECTRON%") else (set "ELECTRON=electron")',
        '"%ELECTRON%" "%ROOT%" %*',
        "",
      ].join("\r\n"),
    };
  return {
    "bin/cadrega": [
      "#!/bin/sh",
      "# Starts Cadrega's thin desktop from this payload with an Electron runtime: CADREGA_ELECTRON, or electron on PATH.",
      "set -eu",
      'root=$(CDPATH= cd -P "$(dirname "$0")/.." && pwd)',
      'exec "${CADREGA_ELECTRON:-electron}" "$root" "$@"',
      "",
    ].join("\n"),
  };
}

/** The payload's own package.json: what Electron and a wrapper read of the app. */
export function appManifest(pkg) {
  return {
    name: pkg.name,
    productName: "Cadrega 3",
    version: pkg.version,
    description: "Cadrega: agents' chats, workspace and browser on your computer",
    license: pkg.license,
    homepage: pkg.homepage,
    author: "Cadrega",
    private: true,
    main: "dist/desktop/main.cjs",
  };
}

/** Every file of the payload with its SHA-256, by its path there (forward slashes). */
function hashes(root, skip) {
  const files = {};
  for (const path of filesOf(root)) if (path !== skip) files[path] = createHash("sha256").update(readFileSync(join(root, path))).digest("hex");
  return files;
}

/**
 * Assembles the payload of one target (see the head of this file). `buildCore` builds the core and
 * Connect into a folder and returns their metafiles (scripts/build-core.mjs's); `modules` is the
 * node_modules pnpm installed. Returns where the payload is and what its manifest says.
 */
export async function packageDesktop({
  os,
  arch,
  out = "out/desktop",
  dist = "dist",
  modules = "node_modules",
  sourcemaps = false,
  allowIncomplete = false,
  buildCore,
  log = console.log,
}) {
  const target = `${os}-${arch}`;
  if (!TARGETS.includes(target)) throw new Error(`Not a desktop target: ${target} (one of ${TARGETS.join(", ")}; macOS's app is scripts/shell/bundle.mjs's)`);
  const manifestFile = join(dist, "build-manifest.json");
  if (!existsSync(manifestFile)) throw new Error(`No build in ${dist}: run pnpm build first (or pass --build)`);
  const built = readJson(manifestFile).files ?? {};
  const host = `${process.platform}-${process.arch}`;
  const pkg = readJson("package.json");
  const electron = existsSync(join(modules, "electron", "package.json")) ? readJson(join(modules, "electron", "package.json")).version : null;
  const finalDir = resolve(out, `cadrega-desktop-${target}`);
  mkdirSync(resolve(out), { recursive: true });
  const stage = mkdtempSync(join(resolve(out), ".stage-"));
  const root = join(stage, `cadrega-desktop-${target}`);
  try {
    mkdirSync(root);
    // The core and Connect again, here, without sourcemaps: their metafiles name what they load.
    const metafiles = await buildCore(join(root, "dist"), { sourcemap: sourcemaps });
    const fromDist = [];
    for (const [path, sha256] of Object.entries(built)) {
      const [part, ...rest] = path.split("/");
      const inPart = rest.join("/");
      // core and connect: as built here; bin: below, when it is the target's.
      if (part === "core" || part === "connect" || part === "bin" || !keepDistFile(part, inPart, { sourcemaps })) continue;
      const from = join(dist, ...path.split("/"));
      const bytes = readFileSync(from);
      if (createHash("sha256").update(bytes).digest("hex") !== sha256) throw new Error(`${from} is not the file its build made: build again`);
      mkdirSync(dirname(join(root, "dist", ...path.split("/"))), { recursive: true });
      writeFileSync(join(root, "dist", ...path.split("/")), bytes);
      fromDist.push(path);
    }
    // The history command, only when built for this target (else the core uses its Node script).
    const history = Object.keys(built).find((path) => /^bin\/cadrega-history(?:\.exe)?$/.test(path));
    const historyHere = !!history && builtFor(join(dist, ...history.split("/")), os, arch);
    if (historyHere) {
      mkdirSync(join(root, "dist", "bin"), { recursive: true });
      copyFileSync(join(dist, ...history.split("/")), join(root, "dist", ...history.split("/")));
    }
    for (const part of DIST_PARTS) if (!existsSync(join(root, "dist", part))) throw new Error(`The build has no dist/${part}`);
    // The desktop window icon (Linux/Windows BrowserWindow); absent only in minimal fixture checkouts.
    const desktopIcon = resolve("apps/desktop/resources/desktop/icon-512.png");
    if (existsSync(desktopIcon)) copyFileSync(desktopIcon, join(root, "dist", "desktop", "icon.png"));
    const names = externalPackages(metafiles);
    const graph = moduleGraph(names, { modules, os, arch });
    const packages = copyModules(graph, join(root, "node_modules"), os, arch);
    // What this machine installed for itself and the target cannot load: out, and said.
    const foreign = foreignBinaries(root, os, arch);
    if (foreign.length && target === host) throw new Error(`Native files that ${target} cannot load: ${foreign.map((f) => `${f.path} (${f.format} ${f.arch ?? "?"})`).join(", ")}`);
    for (const { path } of foreign) rmSync(join(root, ...path.split("/")));
    const missing = missingNatives(root, os, arch);
    if (missing.length && !allowIncomplete)
      throw new Error(`The payload for ${target} lacks native files${target === host ? "" : ` (packaged on ${host}: run it on ${target})`}: ${missing.join("; ")}`);
    writeFileSync(join(root, "package.json"), JSON.stringify(appManifest(pkg), null, 2) + "\n");
    for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]) if (existsSync(file)) copyFileSync(file, join(root, file));
    for (const [path, text] of Object.entries(launchers(os))) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text, { mode: 0o755 });
    }
    validatePayload(root);
    if (foreignBinaries(root, os, arch).length) throw new Error("A native file of another target is still in the payload");
    const manifest = {
      format: 1,
      target,
      os,
      arch,
      version: pkg.version,
      electron,
      main: "dist/desktop/main.cjs",
      layout: "flat node_modules, no links",
      packages: names,
      installed: packages,
      historyCommand: historyHere,
      natives: { needed: NATIVES.map(({ name }) => name).filter((name) => existsSync(join(root, "node_modules", name))), missing },
      left: foreign.map(({ path, format, arch: a }) => `${path} (${format}${a ? ` ${a}` : ""})`),
      // Native files a wrapper must keep out of an asar archive (electron-builder `asarUnpack`).
      unpack: ["node_modules/node-pty/**", "node_modules/onnxruntime-node/**", "node_modules/@esbuild/**", "node_modules/esbuild/**", "dist/bin/**"],
      files: hashes(root, "desktop-manifest.json"),
    };
    writeFileSync(join(root, "desktop-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    rmSync(finalDir, { recursive: true, force: true });
    renameSync(root, finalDir);
    log(`${basename(finalDir)}: ${Object.keys(manifest.files).length} files, ${packages} packages${missing.length ? `, INCOMPLETE (${missing.join("; ")})` : ""}`);
    return { dir: finalDir, manifest };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

/** The command line's target: --os and --arch, or this machine when it is one of the targets. */
export function targetOf(values, platform = process.platform, machine = process.arch) {
  const os = values.os ?? (platform === "darwin" ? undefined : platform);
  if (!os) throw new Error("On macOS name the target: --os linux|win32 (macOS's app is scripts/shell/bundle.mjs's)");
  return { os, arch: values.arch ?? machine };
}

async function main() {
  const { values } = parseArgs({
    options: {
      os: { type: "string" },
      arch: { type: "string" },
      out: { type: "string", default: "out/desktop" },
      dist: { type: "string", default: "dist" },
      build: { type: "boolean", default: false },
      "allow-incomplete": { type: "boolean", default: false },
      sourcemaps: { type: "boolean", default: false },
    },
  });
  const { os, arch } = targetOf(values);
  if (values.build) await (await import("./build.mjs")).buildAll();
  const { buildCore } = await import("./build-core.mjs");
  await packageDesktop({ os, arch, out: values.out, dist: values.dist, sourcemaps: values.sourcemaps, allowIncomplete: values["allow-incomplete"], buildCore });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();
