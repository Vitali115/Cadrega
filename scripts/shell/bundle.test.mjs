// What bundle.mjs and bundle-check.mjs decide (scripts/shell/bundle-lib.mjs), on fixtures:
// a name, what may be removed, what of a version goes in and how it is verified, a version's
// number, the three ways a broken bundle once passed the check (an absolute link, a library
// that is not there, a listener on every interface), and the notarization's last step.
//
//   node --test scripts/shell/bundle.test.mjs
//
// From GPT-6.2 Sol's reviews of 65309a0d, 797c9ece and 86034318 (its bundle-pieces,
// bundle-second and bundle-third proofs). Adapted: they evaluated slices of bundle.mjs and
// bundle-check.mjs in a sandbox with otool, lsof and git stood in for; the pieces are now
// functions of bundle-lib.mjs, called as the scripts call them, and the library, the listener
// and the repository are real (clang, a socket, git). The first bundle's order is proved on
// `sourcesFor` with a build that writes its manifest through the real writer
// (scripts/build-manifest.mjs); a shallow clone is refused with its reason. Of the third:
// bytes changed after the manifest was read are caught by `copyVerified`, which assembleApp
// calls for dist (the proof evaluated assembleApp in a sandbox; it now holds a single call);
// the proof of a marker alone is gone with what it proved (bundle.mjs no longer accepts a
// build script changed "only by its manifest writer": --dist takes a version whose own build
// wrote its manifest). Notarization's steps are proved with stand-ins for xcrun and spctl:
// nothing here reaches Apple.
import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { bundleEnvironment, commitVersion, copyVerified, distManifest, linkProblems, loadCommands, loadProblems, machOType, notarize, notaryProfile, pruneDependencies, pruneLocales, removeInside, sameBytes, sha256, shellRustflags, socketProblems, sourcesFor, uncommitted, unrunnable, validName } from "./bundle-lib.mjs";
import { copyDependencies, runtimeDependencies } from "./bundle.mjs";
import { recordFile, writeBuildManifest } from "../build-manifest.mjs";
import { createBundleCheckRoot, createCheckHome, launchShellSync } from "../check-shell.mjs";
import { checkedShell, checkDataIdentity, checkTarget, privateCheckEnvironment } from "../check-target.mjs";
import { armedHelper, computerRefusal, packagedComputerLaunch, packagedHeadlessProcesses, psEnvironmentValue } from "./bundle-process-evidence.mjs";
import { KEEPER } from "../../packages/core/src/keeper-program.ts";
import { hold } from "../../packages/shared/src/held.ts";

const REPOSITORY = path.resolve(new URL("../..", import.meta.url).pathname);
test("only --demo opts the bundle into the diagnostic provider", () => {
  const env = { CADREGA_DEMO: "1", CADREGA_NATIVE_COMPOSER: "1" };
  const expected = { CADREGA_NATIVE_TIMELINE: "1", CADREGA_NATIVE_COMPOSER: "1" };
  assert.deepEqual(bundleEnvironment([], env), expected);
  assert.deepEqual(bundleEnvironment(["--demo"], {}), { ...expected, CADREGA_NATIVE_COMPOSER: "0", CADREGA_DEMO: "1" });
});

function scratch(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), "cadrega-bundle-test-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Node imports in verified workers, Connect and desktop override renderer exclusions", (t) => {
  const dist = scratch(t);
  const files = {
    "core/core.mjs": 'import "ws";',
    "core/workspace-worker.mjs": 'import "react/jsx-runtime";',
    "connect/connect.mjs": 'await import("@pierre/trees");',
    "desktop/main.cjs": 'require("three/addons");',
    "renderer/assets/main.js": 'import "vgpu";',
  };
  for (const [file, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
    fs.writeFileSync(path.join(dist, file), contents);
  }
  fs.writeFileSync(path.join(dist, "core/stale.js"), 'import "vgpu";');
  const deps = { ws: "1", react: "1", "@pierre/trees": "1", three: "1", vgpu: "1", "future-package": "1" };
  assert.deepEqual(runtimeDependencies(dist, files, deps), ["ws", "react", "@pierre/trees", "three", "future-package"]);
  assert.deepEqual(runtimeDependencies(dist, { "core/core.mjs": {} }, deps), ["ws", "future-package"]);
  assert.throws(() => runtimeDependencies(dist, {}, deps), /No Node entry points/);
  for (const [file, contents] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(dist, file), "utf8"), contents);
});

test("the helper keeps shared transitive packages, their hoists and the removed packages' notices", { skip: process.platform !== "darwin" }, (t) => {
  const root = scratch(t);
  const modules = path.join(root, "node_modules");
  const target = path.join(root, "app/node_modules");
  const store = path.join(modules, ".pnpm");
  const folder = (name) => path.join(store, name.replace("/", "+") + "@1", "node_modules");
  const link = (parent, name) => {
    const file = path.join(parent, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(file), path.join(folder(name), name)), file);
  };
  const deps = { ws: "1", react: "1", "@pierre/diffs": "1" };
  for (const name of [...Object.keys(deps), "shiki"]) {
    const dir = path.join(folder(name), name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version: "1" }));
    fs.writeFileSync(path.join(dir, "LICENSE.md"), "Terms for " + name);
    if (name in deps) link(modules, name);
  }
  link(folder("ws"), "react");
  link(folder("@pierre/diffs"), "react");
  link(folder("@pierre/diffs"), "shiki");
  for (const name of ["react", "shiki"]) link(path.join(store, "node_modules"), name);
  assert.equal(copyDependencies(modules, target, ["ws"], deps), 2);
  assert.deepEqual(linkProblems(target), []);
  const shared = fs.realpathSync(path.join(target, ".pnpm/node_modules/react"));
  assert.equal(fs.realpathSync(path.join(path.dirname(fs.realpathSync(path.join(target, "ws"))), "react")), shared);
  assert.deepEqual(fs.readdirSync(path.join(target, ".pnpm")).sort(), ["node_modules", "react@1", "ws@1"]);
  assert.deepEqual(fs.readdirSync(path.join(target, ".pnpm/node_modules")), ["react"]);
  assert.deepEqual(fs.readdirSync(target).sort(), [".pnpm", "ws"]);
  const notices = fs.readFileSync(path.join(root, "app/renderer-licenses.txt"), "utf8");
  assert.match(notices, /Terms for @pierre\/diffs/);
  assert.match(notices, /Terms for shiki/);
  assert.doesNotMatch(notices, /Terms for (react|ws)/);
  assert.ok(fs.existsSync(path.join(modules, "@pierre/diffs/LICENSE.md")));
});

/** What a build writes, as far as these fixtures need: workers, the desktop's native module, the history command. */
const BUILT = ["core/core.mjs", "core/core.mjs.map", "core/workspace-worker.mjs", "core/compact-database.mjs", "desktop/main.cjs", "desktop/remote.node", "bin/cadrega-history"];
const git = (cwd, env = {}) => (...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, ...env } }).trim();

test("a modified tracked core source is refused, and the docs are not", (t) => {
  const root = scratch(t);
  const run = git(root);
  run("init", "-q");
  for (const file of ["packages/core/src/server.ts", "docs/shell.md", "pnpm-lock.yaml"]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), "committed");
  }
  run("add", ".");
  run("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "commit", "-qm", "synthetic installed version");
  fs.appendFileSync(path.join(root, "packages/core/src/server.ts"), "\ndifferent from installed");
  fs.appendFileSync(path.join(root, "docs/shell.md"), "\nnotes");
  fs.appendFileSync(path.join(root, "pnpm-lock.yaml"), "\nchanged");
  fs.mkdirSync(path.join(root, "apps/shell/src"), { recursive: true });
  fs.writeFileSync(path.join(root, "apps/shell/src/new.rs"), "untracked");
  const status = run("status", "--porcelain=v1", "--untracked-files=all");
  assert.deepEqual(uncommitted(status, false), ["packages/core/src/server.ts", "pnpm-lock.yaml"]);
  assert.deepEqual(uncommitted(status, true), ["packages/core/src/server.ts", "pnpm-lock.yaml", "apps/shell/src/new.rs"]);
});

test("what the build wrote is in whatever its date, and what it did not write is out however new", (t) => {
  const dist = scratch(t);
  for (const file of BUILT) {
    fs.mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
    fs.writeFileSync(path.join(dist, file), file);
    recordFile(path.join(dist, file));
  }
  const old = new Date(Date.now() - 60 * 24 * 3600_000);
  fs.utimesSync(path.join(dist, "core/workspace-worker.mjs"), old, old);
  writeBuildManifest(dist);
  fs.writeFileSync(path.join(dist, "core/check-agents-1.mjs"), "a leftover written a minute ago");
  const manifest = distManifest(dist);
  assert.ok(manifest.files["core/workspace-worker.mjs"], "the old file the build wrote is in");
  assert.deepEqual(Object.keys(manifest.files).sort(), BUILT.filter((f) => !f.endsWith(".map")).sort());
  assert.equal(manifest.files["core/core.mjs.map"], undefined, "Node sourcemaps are excluded from the bundle");
  assert.ok(fs.existsSync(path.join(dist, "core/core.mjs.map")), "sourcemaps stay in dist/ for local dev");
  assert.deepEqual(manifest.left, ["core/check-agents-1.mjs"]);
  // A file the manifest names missing: the version is not whole, and is refused.
  fs.rmSync(path.join(dist, "desktop/remote.node"));
  assert.throws(() => distManifest(dist), /desktop\/remote\.node, which its manifest names, is not there/);
  // No manifest at all: refused, whatever dist holds.
  fs.rmSync(path.join(dist, "build-manifest.json"));
  assert.throws(() => distManifest(dist), /its build wrote no manifest/);
});

test("an absolute link inside the app is refused, as one leaving it and one dangling", (t) => {
  const root = scratch(t);
  const app = path.join(root, "Cadrega 3.app");
  fs.mkdirSync(path.join(app, "Contents"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents/target"), "fixture");
  fs.symlinkSync(path.join(app, "Contents/target"), path.join(app, "Contents/absolute"));
  fs.symlinkSync("target", path.join(app, "Contents/relative"));
  fs.symlinkSync("../../elsewhere", path.join(app, "Contents/leaving"));
  fs.symlinkSync("missing", path.join(app, "Contents/dangling"));
  const kinds = Object.fromEntries(linkProblems(app).map((p) => [path.basename(p.path), p.kind]));
  assert.deepEqual(kinds, { absolute: "absolute", leaving: "leaves", dangling: "dangling" });
});

// What of the dependencies never runs on this Mac goes (bundle.mjs `copyDependencies`): other
// systems' payloads, pnpm's shims, node-pty's Windows sources (deps/winpty, third_party/conpty: its
// loader reads build/ and prebuilds/ only), and onnxruntime's library shipped twice byte for byte
// becomes one file and one relative link to it, which linkProblems (and codesign) accept.
test("the dependencies keep only what runs here, and a library shipped twice becomes one file and a link", (t) => {
  const root = scratch(t);
  const app = path.join(root, "app/node_modules");
  const put = (file, content = "x") => {
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
    fs.writeFileSync(path.join(app, file), content);
  };
  const pty = ".pnpm/node-pty@1.1.0/node_modules/node-pty";
  for (const file of ["deps/winpty/src/agent.cc", "third_party/conpty/1.23/win10-x64/conpty.txt", "lib/utils.js", "src/unix/pty.cc", "prebuilds/darwin-arm64/pty.node", "prebuilds/darwin-arm64/spawn-helper", "prebuilds/darwin-x64/pty.node", "prebuilds/win32-x64/pty.node"]) put(`${pty}/${file}`);
  // A `deps` or `third_party` of another package, or of a folder named node-pty that is no package, stays.
  put(".pnpm/other@1.0.0/node_modules/other/deps/kept.js");
  put(".pnpm/other@1.0.0/node_modules/other/lib/node-pty/third_party/kept.js");
  const onnx = ".pnpm/onnxruntime-node@1.31.1/node_modules/onnxruntime-node/bin/napi-v6";
  const library = Buffer.alloc((1 << 20) + 17, 7); // past one read of sameBytes
  put(`${onnx}/darwin/arm64/libonnxruntime.1.31.1.dylib`, library);
  put(`${onnx}/darwin/arm64/libonnxruntime.1.dylib`, library);
  put(`${onnx}/darwin/arm64/onnxruntime_binding.node`);
  put(`${onnx}/linux/x64/libonnxruntime.so.1`);
  put(`${onnx}/win32/x64/onnxruntime.dll`);
  // Not the same bytes (the last one differs), no short name beside it, a short name that is a link: all kept.
  const changed = Buffer.from(library);
  changed[changed.length - 1] = 8;
  put("lib/libdiffer.2.0.dylib", library);
  put("lib/libdiffer.2.dylib", changed);
  put("lib/libalone.3.1.dylib", library);
  put("lib/libelsewhere.4.dylib", library);
  put("lib/liblinked.4.1.dylib", library);
  fs.symlinkSync("libelsewhere.4.dylib", path.join(app, "lib/liblinked.4.dylib"));
  put(".bin/tsc");

  const { removed, linked } = pruneDependencies(app, "arm64");
  assert.deepEqual(removed.sort(), [
    ".bin",
    `${pty}/deps`,
    `${pty}/prebuilds/darwin-x64`,
    `${pty}/prebuilds/win32-x64`,
    `${pty}/third_party`,
    `${onnx}/linux`,
    `${onnx}/win32`,
  ]);
  assert.deepEqual(linked, [`${onnx}/darwin/arm64/libonnxruntime.1.31.1.dylib → libonnxruntime.1.dylib`]);
  const versioned = path.join(app, onnx, "darwin/arm64/libonnxruntime.1.31.1.dylib");
  assert.ok(fs.lstatSync(versioned).isSymbolicLink());
  assert.equal(fs.readlinkSync(versioned), "libonnxruntime.1.dylib");
  assert.ok(fs.lstatSync(path.join(app, onnx, "darwin/arm64/libonnxruntime.1.dylib")).isFile(), "the name the binding loads stays the file");
  assert.ok(fs.readFileSync(versioned).equals(library), "and the other name still reads its bytes");
  for (const kept of [`${pty}/lib/utils.js`, `${pty}/src/unix/pty.cc`, `${pty}/prebuilds/darwin-arm64/pty.node`, `${pty}/prebuilds/darwin-arm64/spawn-helper`,
    ".pnpm/other@1.0.0/node_modules/other/deps/kept.js", ".pnpm/other@1.0.0/node_modules/other/lib/node-pty/third_party/kept.js",
    "lib/libdiffer.2.0.dylib", "lib/libdiffer.2.dylib", "lib/libalone.3.1.dylib", "lib/liblinked.4.1.dylib"])
    assert.ok(fs.lstatSync(path.join(app, kept)).isFile(), kept);
  assert.deepEqual(linkProblems(path.join(root, "app")), []);
  // Once is enough: a second pass finds nothing more.
  assert.deepEqual(pruneDependencies(app, "arm64"), { removed: [], linked: [] });
  // On an Intel Mac the other way round.
  const intel = path.join(root, "intel/node_modules");
  for (const arch of ["darwin-arm64", "darwin-x64"]) {
    fs.mkdirSync(path.join(intel, "node-pty/prebuilds", arch), { recursive: true });
    fs.writeFileSync(path.join(intel, "node-pty/prebuilds", arch, "pty.node"), "x");
  }
  assert.deepEqual(pruneDependencies(intel, "x64").removed, ["node-pty/prebuilds/darwin-arm64"]);
});

test("pruneDependencies removes duplicate esbuild binary, type defs, maps, non-license docs and zod/src while keeping runtime assets", (t) => {
  const root = scratch(t);
  const app = path.join(root, "app/node_modules");
  const put = (file, content = "x") => {
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
    fs.writeFileSync(path.join(app, file), content);
  };
  const esbuildPkg = ".pnpm/esbuild@0.25.12/node_modules/esbuild";
  const esbuildPlatform = ".pnpm/@esbuild+darwin-arm64@0.25.12/node_modules/@esbuild/darwin-arm64";
  put(`${esbuildPkg}/bin/esbuild`, "macho-esbuild");
  put(`${esbuildPkg}/lib/main.js`, "export {};");
  put(`${esbuildPkg}/lib/main.d.ts`, "export {};");
  put(`${esbuildPkg}/README.md`, "# esbuild");
  put(`${esbuildPkg}/LICENSE.md`, "MIT");
  put(`${esbuildPlatform}/bin/esbuild`, "macho-esbuild");
  put(`${esbuildPlatform}/README.md`, "# platform");
  fs.mkdirSync(path.join(app, ".pnpm/esbuild@0.25.12/node_modules/@esbuild"), { recursive: true });
  fs.symlinkSync(
    "../../../@esbuild+darwin-arm64@0.25.12/node_modules/@esbuild/darwin-arm64",
    path.join(app, ".pnpm/esbuild@0.25.12/node_modules/@esbuild/darwin-arm64"),
  );
  const zod = ".pnpm/zod@4.4.3/node_modules/zod";
  put(`${zod}/index.js`, "export {};");
  put(`${zod}/index.d.ts`, "export {};");
  put(`${zod}/index.d.cts`, "export {};");
  put(`${zod}/index.d.mts`, "export {};");
  put(`${zod}/index.js.map`, "{}");
  put(`${zod}/README.md`, "# zod");
  put(`${zod}/LICENSE`, "MIT");
  put(`${zod}/src/index.ts`, "export {};");
  put(`${zod}/v4/core/index.js`, "export {};");
  put(".pnpm/other@1.0.0/node_modules/other/src/runtime.js", "export {};");
  put(".pnpm/other@1.0.0/node_modules/other/NOTICE.md", "Notice");

  const { removed } = pruneDependencies(app, "arm64");
  assert.deepEqual(removed.sort(), [
    `${esbuildPlatform}/README.md`,
    `${esbuildPkg}/README.md`,
    `${esbuildPkg}/bin`,
    `${esbuildPkg}/lib/main.d.ts`,
    `${zod}/README.md`,
    `${zod}/index.d.cts`,
    `${zod}/index.d.mts`,
    `${zod}/index.d.ts`,
    `${zod}/index.js.map`,
    `${zod}/src`,
  ]);
  for (const kept of [
    `${esbuildPkg}/lib/main.js`,
    `${esbuildPkg}/LICENSE.md`,
    `${esbuildPlatform}/bin/esbuild`,
    `${zod}/index.js`,
    `${zod}/LICENSE`,
    `${zod}/v4/core/index.js`,
    ".pnpm/other@1.0.0/node_modules/other/src/runtime.js",
    ".pnpm/other@1.0.0/node_modules/other/NOTICE.md",
  ]) assert.ok(fs.lstatSync(path.join(app, kept)).isFile(), kept);
  assert.deepEqual(linkProblems(path.join(root, "app")), []);
  assert.deepEqual(pruneDependencies(app, "arm64"), { removed: [], linked: [] });
});

test("pruneLocales keeps only en.lproj, Base.lproj and it.lproj in Electron helper bundles", (t) => {
  const root = scratch(t);
  const helper = path.join(root, "Cadrega 3 Helper.app");
  for (const dir of [
    "Contents/Resources/en.lproj",
    "Contents/Resources/Base.lproj",
    "Contents/Resources/it.lproj",
    "Contents/Resources/de.lproj",
    "Contents/Resources/ja.lproj",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/en.lproj",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/it.lproj",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/fr.lproj",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/it_FEMININE.lproj",
  ]) {
    fs.mkdirSync(path.join(helper, dir), { recursive: true });
    fs.writeFileSync(path.join(helper, dir, "locale.pak"), "data");
  }
  const removed = pruneLocales(helper).sort();
  assert.deepEqual(removed, [
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/fr.lproj",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/it_FEMININE.lproj",
    "Contents/Resources/de.lproj",
    "Contents/Resources/ja.lproj",
  ]);
  for (const kept of [
    "Contents/Resources/en.lproj/locale.pak",
    "Contents/Resources/Base.lproj/locale.pak",
    "Contents/Resources/it.lproj/locale.pak",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/en.lproj/locale.pak",
    "Contents/Frameworks/Electron Framework.framework/Versions/A/Resources/it.lproj/locale.pak",
  ]) assert.ok(fs.existsSync(path.join(helper, kept)), kept);
  assert.deepEqual(pruneLocales(helper), []);
});

test("shellRustflags remaps home, cargo, rustup and repository root with specific prefixes last", () => {
  const flags = shellRustflags("/Users/dev/Documents/Cadrega-3", { RUSTFLAGS: "-C target-cpu=native" }, "/Users/dev");
  const parts = flags.split(" ");
  assert.equal(parts[0], "-C");
  assert.equal(parts[1], "target-cpu=native");
  assert.ok(parts.includes("--remap-path-prefix=/Users/dev=/home"));
  assert.ok(parts.includes("--remap-path-prefix=/Users/dev/.cargo=/cargo"));
  assert.ok(parts.includes("--remap-path-prefix=/Users/dev/.rustup=/rustup"));
  assert.ok(parts.includes("--remap-path-prefix=/Users/dev/Documents/Cadrega-3=/cadrega"));
  // Broadest prefix comes before specific ones so rustc's last-match-wins keeps specific mappings.
  assert.ok(parts.indexOf("--remap-path-prefix=/Users/dev=/home") < parts.indexOf("--remap-path-prefix=/Users/dev/.cargo=/cargo"));
  assert.ok(parts.indexOf("--remap-path-prefix=/Users/dev=/home") < parts.indexOf("--remap-path-prefix=/Users/dev/Documents/Cadrega-3=/cadrega"));
  const script = fs.readFileSync(path.join(REPOSITORY, "scripts/shell/bundle.mjs"), "utf8");
  const shellFn = script.slice(script.indexOf("function assembleShell("), script.indexOf("\n}\n", script.indexOf("function assembleShell(")));
  assert.match(shellFn, /dsymutil/);
  assert.match(shellFn, /strip.*-x/);
});

test("two files are the same only byte for byte", (t) => {
  const root = scratch(t);
  const file = (name, bytes) => (fs.writeFileSync(path.join(root, name), bytes), path.join(root, name));
  const big = Buffer.alloc(3 * (1 << 20) + 5, 1);
  const late = Buffer.from(big);
  late[big.length - 1] = 2;
  assert.equal(sameBytes(file("a", big), file("b", Buffer.from(big))), true);
  assert.equal(sameBytes(file("c", big), file("d", late)), false);
  assert.equal(sameBytes(file("e", big), file("f", big.subarray(1))), false);
  assert.equal(sameBytes(file("g", ""), file("h", "")), true);
});

test("a second file that cannot be opened leaves the first one's descriptor closed", { skip: process.platform === "win32" || process.getuid?.() === 0 }, (t) => {
  const root = scratch(t);
  const [a, b] = [path.join(root, "a"), path.join(root, "b")];
  fs.writeFileSync(a, "same");
  fs.writeFileSync(b, "same");
  fs.chmodSync(b, 0o000); // stat answers, open is refused (the scratch folder still removes it)
  const open = () => fs.readdirSync("/dev/fd").length;
  const before = open();
  assert.throws(() => sameBytes(a, b), { code: "EACCES" });
  assert.equal(open(), before);
});

test("a library a Mach-O asks for that the bundle does not hold is refused", { skip: process.platform !== "darwin" }, (t) => {
  const root = scratch(t);
  const app = path.join(root, "Fixture.app");
  const frameworks = path.join(app, "Contents/Frameworks");
  const macos = path.join(app, "Contents/MacOS");
  fs.mkdirSync(frameworks, { recursive: true });
  fs.mkdirSync(macos, { recursive: true });
  fs.writeFileSync(path.join(root, "missing.c"), "int missing(void) { return 1; }\n");
  fs.writeFileSync(path.join(root, "main.c"), "int missing(void);\nint main(void) { return missing(); }\n");
  execFileSync("clang", ["-dynamiclib", "-install_name", "@rpath/libmissing.dylib", path.join(root, "missing.c"), "-o", path.join(frameworks, "libmissing.dylib")]);
  execFileSync("clang", [path.join(root, "main.c"), "-L", frameworks, "-lmissing", "-Wl,-rpath,@executable_path/../Frameworks", "-o", path.join(macos, "Fixture")]);
  // A module beside its library, found by an LC_RPATH of `@loader_path` alone (as onnxruntime's binding).
  const modules = path.join(app, "Contents/Resources/modules");
  fs.mkdirSync(modules, { recursive: true });
  fs.copyFileSync(path.join(frameworks, "libmissing.dylib"), path.join(modules, "libmissing.dylib"));
  fs.writeFileSync(path.join(root, "module.c"), "int missing(void);\nint module_entry(void) { return missing(); }\n");
  execFileSync("clang", ["-dynamiclib", path.join(root, "module.c"), "-L", modules, "-lmissing", "-Wl,-rpath,@loader_path", "-o", path.join(modules, "binding.node")]);
  const commands = (file) => loadCommands(execFileSync("otool", ["-l", file], { encoding: "utf8" }));
  const exe = path.join(macos, "Fixture");
  assert.deepEqual(loadProblems(exe, app, commands), [], "found where the rpath says");
  assert.deepEqual(loadProblems(path.join(modules, "binding.node"), app, commands), [], "found beside it by @loader_path");
  // Gone from beside it, it is still found as dyld finds it: by the executable's LC_RPATH.
  fs.rmSync(path.join(modules, "libmissing.dylib"));
  assert.deepEqual(loadProblems(path.join(modules, "binding.node"), app, commands), []);
  // Gone from the bundle: both refuse.
  fs.rmSync(path.join(frameworks, "libmissing.dylib"));
  assert.match(loadProblems(exe, app, commands).join("\n"), /Contents\/MacOS\/Fixture → @rpath\/libmissing\.dylib \(not in the bundle\)/);
  assert.match(loadProblems(path.join(modules, "binding.node"), app, commands).join("\n"), /binding\.node → @rpath\/libmissing\.dylib/);
});

test("a listener on every interface is not loopback only, one on 127.0.0.1 is", async (t) => {
  const listen = async (host) => {
    const child = spawn(process.execPath, ["-e", `require("node:net").createServer().listen(0, ${JSON.stringify(host)}, () => console.log("up"))`], { stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => child.kill("SIGKILL"));
    await new Promise((done) => child.stdout.once("data", done));
    return socketProblems(spawnSync("lsof", ["-n", "-P", "-a", "-i", "-p", String(child.pid), "-F", "n"], { encoding: "utf8" }));
  };
  const wildcard = await listen("0.0.0.0");
  assert.ok(wildcard.known && wildcard.sockets.length === 1);
  assert.equal(wildcard.away.length, 1, JSON.stringify(wildcard));
  const loopback = await listen("127.0.0.1");
  assert.ok(loopback.known && loopback.sockets.length === 1 && loopback.away.length === 0, JSON.stringify(loopback));
  // An lsof that does not answer is no pass.
  assert.equal(socketProblems({ status: 2, stdout: "", stderr: "lsof: status error" }).known, false);
});

test("a package name with spaces stays below out", () => {
  const out = "/repo/out";
  const name = validName("Cadrega Mini Review");
  assert.equal(path.join(out, `${name}.app`), "/repo/out/Cadrega Mini Review.app");
  assert.equal(path.basename(path.join(out, `${name}.app`, "Contents/Helpers", `${name} Helper.app`)), "Cadrega Mini Review Helper.app");
});

test("a malformed name is refused, and nothing outside its folder is ever removed", (t) => {
  for (const name of ["../existing", "a/b", "..", ".hidden", "", " lead", "x".repeat(70)]) assert.throws(() => validName(name), /one plain name/, name);
  const root = scratch(t);
  const out = path.join(root, "out");
  const elsewhere = path.join(root, "elsewhere");
  fs.mkdirSync(path.join(out, "Cadrega 3.app"), { recursive: true });
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, "keep"), "keep");
  assert.throws(() => removeInside(path.join(out, "../elsewhere"), out), /not inside/);
  assert.throws(() => removeInside(out, out), /not inside/);
  // Through a link out of the folder: its parent resolves outside.
  fs.symlinkSync(elsewhere, path.join(out, "link"));
  assert.throws(() => removeInside(path.join(out, "link/keep"), out), /not inside/);
  assert.ok(fs.existsSync(path.join(elsewhere, "keep")));
  // The link itself goes, not what it points to.
  removeInside(path.join(out, "link"), out);
  assert.ok(!fs.existsSync(path.join(out, "link")) && fs.existsSync(path.join(elsewhere, "keep")));
  removeInside(path.join(out, "Cadrega 3.app"), out);
  assert.ok(!fs.existsSync(path.join(out, "Cadrega 3.app")));
});

test("one commit has one updater version in any time zone, and a later commit a higher one", (t) => {
  const root = scratch(t);
  const run = git(root);
  run("init", "-q");
  for (let i = 0; i < 2; i++) run("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-qm", "fixture " + i);
  const head = run("rev-parse", "HEAD");
  const at = (tz) => commitVersion(git(root, { TZ: tz }), head, "3.5.0");
  const rome = at("Europe/Rome");
  assert.deepEqual(at("Pacific/Honolulu"), rome);
  assert.match(rome.build, /^\d+$/);
  const parent = commitVersion(run, run("rev-parse", "HEAD~1"), "3.5.0");
  assert.ok(Number(rome.build) > Number(parent.build));
  assert.match(rome.name, /^\d{8}-\d{6}-[0-9a-f]{8}$/);
});

// Sol's second reading (797c9ece).

/** A repository's root as sourcesFor reads it, and a build that writes what build.mjs would, through the real writer. */
function checkout(t) {
  const root = scratch(t);
  fs.mkdirSync(path.join(root, "scripts"));
  fs.copyFileSync(path.join(REPOSITORY, "scripts/build.mjs"), path.join(root, "scripts/build.mjs"));
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  const builds = [];
  const build = (what) => {
    builds.push(what);
    for (const file of BUILT) {
      const target = path.join(root, "dist", file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, `built ${builds.length}: ${file}`);
      recordFile(target);
    }
    fs.mkdirSync(path.join(root, "dist/renderer"), { recursive: true });
    fs.writeFileSync(path.join(root, "dist/renderer/index.html"), `<html> ${builds.length}`);
    writeBuildManifest(path.join(root, "dist"));
  };
  return { root, build, builds };
}

test("a first bundle without --dist builds before it needs any dist, and takes that build's manifest", (t) => {
  const { root, build, builds } = checkout(t);
  assert.ok(!fs.existsSync(path.join(root, "dist")));
  const from = sourcesFor({ root, build, git: () => "", preparedElectron: () => null });
  assert.deepEqual(builds, [{ app: true, shell: true }]);
  assert.match(from.manifest.from, /written by the build/);
  assert.ok(from.manifest.files["core/core.mjs"] && from.manifest.files["renderer/index.html"]);
  // With --no-build and nothing built, a plain refusal.
  const empty = checkout(t);
  assert.throws(() => sourcesFor({ root: empty.root, noBuild: true, build: empty.build, git: () => "", preparedElectron: () => null }), /nothing built/);
});

test("a stale dist is rebuilt first, and what the new build did not make is left out", (t) => {
  const { root, build } = checkout(t);
  build({ app: true, shell: true });
  fs.writeFileSync(path.join(root, "dist/core/check-agents-1.mjs"), "an old build's leftover");
  fs.appendFileSync(path.join(root, "dist/core/core.mjs"), "\nstale");
  const from = sourcesFor({ root, build, git: () => "", preparedElectron: () => null });
  assert.match(fs.readFileSync(path.join(root, "dist/core/core.mjs"), "utf8"), /^built 2:/);
  assert.equal(from.manifest.files["core/core.mjs"], sha256(path.join(root, "dist/core/core.mjs")));
  assert.deepEqual(from.manifest.left, ["core/check-agents-1.mjs"]);
});

test("--dist takes a version whose own build wrote its manifest, and refuses one without", (t) => {
  const { root } = checkout(t);
  const installed = path.join(root, "installed version");
  fs.mkdirSync(path.join(installed, "dist/core"), { recursive: true });
  fs.writeFileSync(path.join(installed, "dist/core/core.mjs"), "data");
  fs.writeFileSync(path.join(installed, "versione.json"), JSON.stringify({ commit: "fixture", "modifiche non salvate": 0 }));
  fs.writeFileSync(path.join(installed, "package.json"), "{}");
  fs.writeFileSync(path.join(installed, "cadrega-shell"), "fixture");
  const git = () => "";
  const take = () => sourcesFor({ root, dist: installed, git, build: () => assert.fail("nothing to build"), preparedElectron: () => "fixture" });
  assert.throws(take, /its build wrote no manifest/);
  fs.writeFileSync(path.join(installed, "dist/build-manifest.json"), JSON.stringify({ files: { "core/core.mjs": sha256(path.join(installed, "dist/core/core.mjs")) } }));
  const from = take();
  assert.ok(from.manifest.files["core/core.mjs"]);
  assert.match(from.manifest.from, /written by the build/);
  const checkOnly = (op) => op === "diff" ?
    ["scripts/shell/bundle-check.mjs", "scripts/check-shell.mjs", "scripts/check-target.mjs",
      "scripts/check-audit.mjs", "scripts/check-observer.swift"].join("\n") : "";
  assert.equal(sourcesFor({ root, dist: installed, git: checkOnly, build: () => assert.fail("nothing to build"),
    preparedElectron: () => "fixture" }).shell, path.join(installed, "cadrega-shell"));
  // A change to what dist is built from since the version's commit, scripts/build.mjs among them, is refused.
  const changed = (op) => (op === "diff" ? "scripts/build.mjs\n" : "");
  assert.throws(() => sourcesFor({ root, dist: installed, git: changed, build: () => {}, preparedElectron: () => "fixture" }), /what dist is built from changed since fixture:\n  scripts\/build\.mjs/);
});

test("a staged archive can carry a different checkout's native shell only for the packaged headless doors", (t) => {
  const folder = createBundleCheckRoot();
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  assert.equal(path.dirname(folder), path.join(fs.realpathSync(REPOSITORY), "out"));
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  const contents = path.join(folder, "Fixture.app", "Contents");
  const helper = path.join(contents, "Helpers", "Fixture Helper.app", "Contents");
  const shell = path.join(contents, "MacOS", "Fixture");
  for (const executable of [shell, path.join(helper, "MacOS", "Fixture Helper")]) {
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(path.join(path.dirname(executable), "..", "Info.plist"), "");
    fs.writeFileSync(executable, "");
  }
  fs.writeFileSync(shell, Buffer.concat([Buffer.from("cffaedfe", "hex"),
    Buffer.from("cadrega-shield-policy-v2 cadrega-shield-root=0000000000000000;")]));
  assert.throws(() => checkedShell(shell, ["--bundle-check"]), /missing the headless bundle check/);
  fs.appendFileSync(shell, "bundle-check: layout bundle-check: duplicate reaches the existing instance without changing its lock");
  const key = "x".repeat(43);
  for (const args of [["--bundle-check"], ["--bundle-check", "--headless"], ["--window-log", key]]) {
    assert.equal(checkedShell(shell, args), shell);
  }
  assert.throws(() => checkedShell(shell, ["--computer", key]), /cannot open a window/);
  assert.throws(() => checkedShell(shell, ["--bundle-check", "--computer", key]), /invalid packaged headless/);
  assert.throws(() => checkedShell(shell, ["--window-log", key, "--input"]), /invalid packaged headless/);
  const temporary = scratch(t);
  const home = createCheckHome(temporary);
  const data = path.join(home, "Library/Application Support/app.cadrega.desktop");
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  const receipts = [0, 1, 2].map((n) => {
    const folder = path.join(temporary, `anchor-${n}`);
    fs.mkdirSync(folder);
    return path.join(folder, "start");
  });
  const shield = { CADREGA_SHELL_SHIELD: "1" };
  const env = { ...shield, CADREGA_CHECK_LOGGER_HOME: checkDataIdentity(home) };
  const [, , child] = checkTarget("shell", shell, ["--window-log", key], env, receipts[0]);
  assert.equal(child.HOME, home);
  assert.equal(child.CADREGA_CHECK_LOGGER_HOME, undefined);
  assert.throws(() => checkTarget("shell", shell, ["--bundle-check"], env, receipts[1]), /only the packaged logger/);
  assert.throws(() => launchShellSync(shell, ["--window-log", key], { env: shield, packagedLoggerHome: temporary }),
    /home this launcher created/);
  fs.rmdirSync(data);
  fs.symlinkSync(temporary, data);
  assert.throws(() => checkTarget("shell", shell, ["--window-log", key], env, receipts[2]), /aliased data folder/);
});

test("the packaged process inventory accepts the Node lock keeper and rejects every extra process", () => {
  const shell = "/out/Cadrega 3.app/Contents/MacOS/Cadrega 3";
  const electron = "/out/Cadrega 3 Helper.app/Contents/MacOS/Cadrega 3 Helper";
  const coreEntry = "/out/Resources/app/dist/core/core.mjs";
  const data = "/tmp/check home/Library/Application Support/app.cadrega.desktop";
  const expected = { shellPid: 11, shell, electron, coreEntry, data };
  const keeperArgs = `${electron} -e ${KEEPER.replaceAll("\n", "\\012")} ${data}/.locks/core.lock 14999`;
  const processes = [
    { pid: 11, ppid: 10, command: shell, args: `${shell} --bundle-check` },
    { pid: 12, ppid: 11, command: electron, args: `${electron} --max-semi-space-size=8 ${coreEntry} --native-wallet`, runAsNode: true },
    { pid: 13, ppid: 12, command: electron, args: keeperArgs, runAsNode: true },
  ];
  const result = packagedHeadlessProcesses(processes, expected);
  assert.equal(result.onlyHeadless, true);
  assert.deepEqual(result.evidence.map(({ role }) => role), ["shell", "Node core", "Node lock keeper"]);
  const extra = { pid: 14, ppid: 11, command: electron, args: electron, runAsNode: false };
  assert.equal(packagedHeadlessProcesses([...processes, extra], expected).onlyHeadless, false);
  for (const invalid of [
    { ...processes[2], runAsNode: false },
    { ...processes[2], ppid: 11 },
    { ...processes[2], args: keeperArgs.replace("core.lock", "different.lock") },
    { ...processes[2], args: `${electron} --type=renderer` },
  ]) assert.equal(packagedHeadlessProcesses([processes[0], processes[1], invalid], expected).onlyHeadless, false);
});

test("the armed helper is the live shell peer, regardless of Electron executable aliases", () => {
  const keeper = { pid: 13, ppid: 12, command: "/real/Electron" };
  const actual = { pid: 14, ppid: 11, command: "/node_modules/electron/Electron" };
  const log = "2026-11-20T17:11:00Z shield pid 11: shield.armed helper pid 14\n";
  assert.equal(armedHelper(log, 11, [keeper, actual]), actual);
  assert.equal(armedHelper(log, 11, [keeper, { ...actual, ppid: 17 }]), undefined);
  assert.equal(armedHelper(log, 12, [keeper, actual]), undefined);
  const env = "electron --use-mock-keychain CADREGA_DATA_DIR=/tmp/Profile With Spaces CADREGA_WINDOW_FOLDER_ID=1:2";
  assert.equal(psEnvironmentValue(env, "CADREGA_DATA_DIR"), "/tmp/Profile With Spaces");
  assert.equal(psEnvironmentValue(env, "CADREGA_WINDOW_FOLDER_ID"), "1:2");
  assert.equal(psEnvironmentValue(env, "CADREGA_COMPUTER"), undefined);
});

test("mixed bundle and Computer words are refused before the Computer gate", () => {
  const shield = "shield pid 36700: verified cadrega-shield-image-v3 [fixture]\n";
  const outside = "bundle-check: the executable is outside a bundle";
  const noPairing = "computer: there is no pairing; this window does not open";
  assert.equal(computerRefusal(["--bundle-check", "--computer", "key"], 2, shield + outside + "\n"), outside);
  assert.equal(computerRefusal(["--computer", "key"], 2, shield + noPairing + "\n"), noPairing);
  assert.equal(computerRefusal(["--computer", "key"], 2, shield + outside), undefined);
  assert.equal(computerRefusal(["--computer", "key"], 2, shield), undefined);
  assert.equal(computerRefusal(["--computer", "key"], 79, shield + noPairing), undefined);
});

test("the packaged helper's launch check checks both the single spawn and the shell path wiring", () => {
  const built = 'child = (0, imported.spawn)(shell2, ["--computer", key2]);\n' +
    'const shellExecutable = process.env.CADREGA_SHELL_EXE || void 0; openWindow: (k) => openComputerWindow(actor(), shellExecutable, k)';
  assert.deepEqual(packagedComputerLaunch(built), { spawns: 1, sites: 1, fromEnv: true });
  assert.equal(packagedComputerLaunch(built.replace("CADREGA_SHELL_EXE", "OTHER")).fromEnv, false);
  assert.equal(packagedComputerLaunch(built + '\ncall(["--computer", key]);').sites, 2);
});

test("the login fixture reads only its synthetic zprofile and the checked child gets a separate home", (t) => {
  const folder = scratch(t);
  const home = createCheckHome(folder);
  assert.equal(fs.statSync(home).mode & 0o777, 0o700);
  const env = { HOME: home, ZDOTDIR: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" };
  fs.writeFileSync(path.join(home, ".zprofile"), "export BUNDLE_CHECK_PERSON_MARK=fixture\n");
  const login = spawnSync("/bin/zsh", ["-lc", 'print -r -- "$BUNDLE_CHECK_PERSON_MARK"'], { env, encoding: "utf8" });
  assert.equal(login.status, 0, login.stderr);
  assert.equal(login.stdout.trim(), "fixture");
  const checked = privateCheckEnvironment(env, path.join(folder, "receipt"));
  assert.equal(checked.HOME, path.join(folder, "home"));
  assert.equal(checked.CADREGA_LOGIN_SHELL, "0");
  assert.equal(checked.ZDOTDIR, undefined);
  assert.deepEqual(fs.readdirSync(checked.HOME), []);
});

test("bytes that differ from the manifest's are caught where they land, before any signature", (t) => {
  const root = scratch(t);
  const dist = path.join(root, "dist");
  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(dist, "worker.mjs"), "tampered or accidentally edited");
  fs.writeFileSync(path.join(dist, "build-manifest.json"), JSON.stringify({ files: { "worker.mjs": "0".repeat(64) } }));
  const manifest = distManifest(dist);
  assert.throws(() => copyVerified(manifest, dist, path.join(root, "bundle-dist")), /worker\.mjs: the bytes copied into the bundle are not the ones its build wrote/);
  // A path that leaves dist is no file of it.
  fs.writeFileSync(path.join(dist, "build-manifest.json"), JSON.stringify({ files: { "../worker.mjs": "0".repeat(64) } }));
  assert.throws(() => distManifest(dist), /not a file of dist/);
});

test("a shallow clone is refused with the reason, and a full one gives the commit's count", (t) => {
  const root = scratch(t), full = path.join(root, "full"), shallow = path.join(root, "shallow");
  const run = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  fs.mkdirSync(full);
  run(full, "init", "-q");
  for (let i = 0; i < 3; i++) run(full, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-qm", "fixture " + i);
  run(root, "clone", "-q", "--depth=1", "file://" + full, shallow);
  const commit = run(full, "rev-parse", "HEAD");
  const built = (dir) => commitVersion((...args) => run(dir, ...args), commit, "0.1.0").build;
  assert.equal(built(full), "3");
  assert.throws(() => built(shallow), /shallow clone: it counts fewer commits/);
});

// Sol's third reading (86034318).

test("manifest membership cannot follow a directory symlink outside dist", (t) => {
  // As written.
  const dir = scratch(t), dist = path.join(dir, "dist"), outside = path.join(dir, "elsewhere");
  fs.mkdirSync(dist);
  fs.mkdirSync(outside);
  const file = path.join(outside, "fixture.mjs");
  fs.writeFileSync(file, "export {};");
  fs.symlinkSync(outside, path.join(dist, "core"));
  fs.writeFileSync(path.join(dist, "build-manifest.json"), JSON.stringify({ format: 1, files: { "core/fixture.mjs": sha256(file) } }));
  assert.throws(() => distManifest(dist), /symlink|outside|not a file|leaves/i);
  // A link as the file itself, inside dist, is no file of dist either.
  fs.unlinkSync(path.join(dist, "core"));
  fs.mkdirSync(path.join(dist, "core"));
  fs.symlinkSync(file, path.join(dist, "core/fixture.mjs"));
  assert.throws(() => distManifest(dist), /not a file of dist itself/);
});

test("assembly rejects bytes that changed after manifest verification", (t) => {
  // Adapted: bundle.mjs's assembleApp copies dist by one call, copyVerified, which is proved here.
  const dir = scratch(t), dist = path.join(dir, "dist");
  fs.mkdirSync(dist);
  const file = path.join(dist, "fixture.mjs");
  fs.writeFileSync(file, "export const fixture = 1;");
  fs.writeFileSync(path.join(dist, "build-manifest.json"), JSON.stringify({ format: 1, files: { "fixture.mjs": sha256(file) } }));
  const manifest = distManifest(dist);
  fs.writeFileSync(file, "export const fixture = 2;");
  assert.throws(() => copyVerified(manifest, dist, path.join(dir, "Contents/Resources/app/dist")), /sha|hash|digest|changed/i);
  // Unchanged, it is copied and is what the manifest says.
  fs.writeFileSync(file, "export const fixture = 1;");
  const target = path.join(dir, "whole/dist");
  assert.equal(copyVerified(manifest, dist, target), 1);
  assert.equal(sha256(path.join(target, "fixture.mjs")), manifest.files["fixture.mjs"]);
  const script = fs.readFileSync(path.join(REPOSITORY, "scripts/shell/bundle.mjs"), "utf8");
  const from = script.indexOf("function assembleApp(");
  const assemble = script.slice(from, script.indexOf("\n}\n", from));
  assert.match(assemble, /copyVerified\(from\.manifest, from\.dist, join\(target, "dist"\)\)/);
  assert.doesNotMatch(assemble, /cpSync|copyFileSync/, "dist reaches the bundle only through copyVerified");
});

// The last step, --notarize <profile>: stand-ins for xcrun (notarytool, stapler), ditto and
// spctl record what is asked, in order, and act on fixture files. Nothing reaches Apple.
function notary(t, { status = "Accepted", stapled = true, gatekeeper = "accepted\nsource=Notarized Developer ID" } = {}) {
  const root = scratch(t);
  const app = path.join(root, "out/Cadrega 3.app");
  fs.mkdirSync(path.join(app, "Contents"), { recursive: true });
  fs.writeFileSync(path.join(app, "Contents/Info.plist"), "fixture");
  const zip = path.join(root, "out/Cadrega-3-fixture.zip");
  fs.writeFileSync(zip, "the archive made before stapling");
  const unpack = path.join(root, "unpack");
  fs.mkdirSync(unpack);
  const steps = [];
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
  const run = (command, args) => {
    const step = [command, ...args.slice(0, 2)].join(" ");
    steps.push(step);
    if (step === "xcrun notarytool submit") return ok(`Conducting pre-submission checks\n${JSON.stringify({ id: "fixture-id", status, message: "Processing complete" })}\n`);
    if (step === "xcrun notarytool log") return ok('{"issues":[{"message":"The binary is not signed."}]}');
    if (step === "xcrun stapler staple") {
      if (!stapled) return { status: 65, stdout: "", stderr: "Could not staple" };
      fs.writeFileSync(path.join(args[2], "Contents/ticket"), "ticket");
      return ok("The staple and validate action worked!");
    }
    if (step === "ditto -c -k") {
      // The new archive lists what the app holds now: the ticket proves it was made after stapling.
      const [app, zip] = args.slice(-2);
      fs.writeFileSync(zip, `archive of ${path.basename(app)}: ${fs.readdirSync(path.join(app, "Contents")).sort().join(",")}`);
      return ok();
    }
    if (step === "ditto -x -k") {
      const [zip, into] = args.slice(-2);
      const [name, listed] = fs.readFileSync(zip, "utf8").replace(/^archive of /, "").split(": ");
      fs.mkdirSync(path.join(into, name, "Contents"), { recursive: true });
      for (const file of listed.split(",")) fs.writeFileSync(path.join(into, name, "Contents", file), "unpacked");
      return ok();
    }
    if (step === "xcrun stapler validate") {
      const has = args[2].startsWith(unpack) && fs.existsSync(path.join(args[2], "Contents/ticket"));
      return has ? ok("The validate action worked!") : { status: 65, stdout: "", stderr: "does not have a ticket stapled to it" };
    }
    if (command === "spctl") return { status: args.at(-1).startsWith(unpack) ? 0 : 3, stdout: "", stderr: `${args.at(-1)}: ${gatekeeper}` };
    throw new Error(`unexpected step ${command} ${args.join(" ")}`);
  };
  return { app, zip, unpack, steps, run };
}

test("notarization goes in order: submit and wait, staple the app, archive again from it, verify the unpacked copy", (t) => {
  const n = notary(t);
  const done = notarize({ zip: n.zip, app: n.app, profile: "fixture-profile", run: n.run, unpack: n.unpack });
  assert.deepEqual(n.steps, ["xcrun notarytool submit", "xcrun stapler staple", "ditto -c -k", "ditto -x -k", "xcrun stapler validate", "spctl -a -t"]);
  // The final archive is the stapled app's; what was verified is the copy unpacked from it.
  assert.equal(fs.readFileSync(n.zip, "utf8"), "archive of Cadrega 3.app: Info.plist,ticket");
  assert.ok(fs.existsSync(path.join(n.unpack, "Cadrega 3.app/Contents/ticket")));
  assert.deepEqual([done.zip, done.bytes, done.sha256, done.id], [n.zip, fs.statSync(n.zip).size, sha256(n.zip), "fixture-id"]);
  assert.match(done.gatekeeper, /Notarized Developer ID/);
});

test("the profile is asked for by the command, and the submission names it and waits", (t) => {
  const n = notary(t);
  const asked = [];
  notarize({ zip: n.zip, app: n.app, profile: "fixture-profile", run: (c, a) => (asked.push([c, ...a]), n.run(c, a)), unpack: n.unpack });
  assert.deepEqual(asked[0], ["xcrun", "notarytool", "submit", n.zip, "--keychain-profile", "fixture-profile", "--wait", "--output-format", "json"]);
  for (const bad of [undefined, "", "-x", "a b", "../profile", "x".repeat(65)]) assert.throws(() => notaryProfile(bad), /the name of a notarytool Keychain profile is asked/, String(bad));
});

test("an answer that is not Accepted fails plainly, with the submission's log, and nothing is stapled", (t) => {
  for (const status of ["Invalid", "Rejected", "In Progress"]) {
    const n = notary(t, { status });
    assert.throws(() => notarize({ zip: n.zip, app: n.app, profile: "fixture-profile", run: n.run, unpack: n.unpack }), (error) => {
      assert.match(error.message, new RegExp(`the notary answered ${status} for fixture-id`));
      assert.match(error.message, /The binary is not signed\./, "the submission's log is in the message");
      return true;
    });
    assert.deepEqual(n.steps, ["xcrun notarytool submit", "xcrun notarytool log"]);
    assert.equal(fs.readFileSync(n.zip, "utf8"), "the archive made before stapling", "the archive is left as it was");
  }
  // No readable answer at all: refused too.
  const n = notary(t);
  const silent = (c, a) => (c === "xcrun" && a[1] === "submit" ? { status: 69, stdout: "", stderr: "No Keychain password item found for profile" } : n.run(c, a));
  assert.throws(() => notarize({ zip: n.zip, app: n.app, profile: "fixture-profile", run: silent, unpack: n.unpack }), /the notary answered nothing readable \(status 69\)/);
});

test("a staple that fails, or an unpacked copy Gatekeeper does not take as notarized, fails the step", (t) => {
  const unstapled = notary(t, { stapled: false });
  assert.throws(() => notarize({ zip: unstapled.zip, app: unstapled.app, profile: "fixture-profile", run: unstapled.run, unpack: unstapled.unpack }), /xcrun stapler staple failed \(status 65\)/);
  assert.deepEqual(unstapled.steps, ["xcrun notarytool submit", "xcrun stapler staple"]);
  const unnotarized = notary(t, { gatekeeper: "rejected\nsource=Unnotarized Developer ID" });
  assert.throws(() => notarize({ zip: unnotarized.zip, app: unnotarized.app, profile: "fixture-profile", run: unnotarized.run, unpack: unnotarized.unpack }), /spctl does not accept the unpacked final archive as notarized/);
});

test("--notarize without a profile is refused before any work", () => {
  const r = spawnSync(process.execPath, [path.join(REPOSITORY, "scripts/shell/bundle.mjs"), "--no-build", "--notarize"], { encoding: "utf8", env: { ...process.env, PATH: "/usr/bin:/bin" } });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--notarize null: the name of a notarytool Keychain profile is asked/);
  // A profile's name never sits in a tracked file.
  assert.throws(
    () => execFileSync("git", ["-C", REPOSITORY, "grep", "-l", ["electron", "notary"].join("-")], { encoding: "utf8" }),
    (err) => err?.status === 1 && !String(err.stdout ?? "").trim(),
  );
});

// Found by the one command of 86034318's answer: pnpm leaves node-pty's spawn-helper 0644, the
// bundle carried it so, and a terminal could not start.
test("a program without its execute bits is found, a library is not, and a universal one is read", { skip: process.platform !== "darwin" }, (t) => {
  const root = scratch(t);
  fs.writeFileSync(path.join(root, "main.c"), "int main(void) { return 0; }\n");
  fs.writeFileSync(path.join(root, "lib.c"), "int lib(void) { return 0; }\n");
  fs.mkdirSync(path.join(root, "bundle/prebuilds"), { recursive: true });
  const helper = path.join(root, "bundle/prebuilds/spawn-helper");
  execFileSync("clang", [path.join(root, "main.c"), "-o", helper]);
  execFileSync("clang", ["-dynamiclib", path.join(root, "lib.c"), "-o", path.join(root, "bundle/prebuilds/pty.node")]);
  execFileSync("clang", ["-arch", "arm64", "-arch", "x86_64", path.join(root, "main.c"), "-o", path.join(root, "bundle/universal")]);
  fs.writeFileSync(path.join(root, "bundle/script.sh"), "#!/bin/sh\n");
  assert.equal(machOType(helper), 2);
  assert.equal(machOType(path.join(root, "bundle/prebuilds/pty.node")), 6);
  assert.equal(machOType(path.join(root, "bundle/universal")), 2);
  assert.equal(machOType(path.join(root, "bundle/script.sh")), null);
  assert.deepEqual(unrunnable(path.join(root, "bundle")), []);
  fs.chmodSync(helper, 0o644);
  fs.chmodSync(path.join(root, "bundle/universal"), 0o744);
  fs.chmodSync(path.join(root, "bundle/prebuilds/pty.node"), 0o644);
  assert.deepEqual(unrunnable(path.join(root, "bundle")), ["prebuilds/spawn-helper", "universal"]);
  const script = fs.readFileSync(path.join(REPOSITORY, "scripts/shell/bundle.mjs"), "utf8");
  assert.ok(script.indexOf("unrunnable(APP)") < script.indexOf("const signed = sign(roles)"), "made runnable before it is signed");
});

// Sol's fourth reading (9a5cb92f): as written.
function notaryFixture(t, { pretty, accepts }) {
  const dir = scratch(t);
  const zip = path.join(dir, "Cadrega.zip");
  const app = path.join(dir, "Cadrega.app");
  const unpack = path.join(dir, "unpack");
  fs.mkdirSync(app);
  fs.writeFileSync(zip, "checked zip before notarizing");
  function run(command, args) {
    let stdout = "";
    if (command === "xcrun" && args[0] === "notarytool") {
      assert.equal(args[1], "submit");
      stdout = JSON.stringify({ status: "Accepted", id: "fixture-id" }, null, pretty ? 2 : 0);
    } else if (command === "ditto" && args[0] === "-c") {
      fs.writeFileSync(args.at(-1), "new archive");
    } else if (command === "spctl") {
      stdout = accepts ? "accepted\nsource=Notarized Developer ID" : "rejected";
      if (!accepts) return { status: 1, stdout, stderr: "" };
    }
    return { status: 0, stdout, stderr: "" };
  }
  return { zip, app, unpack, run, profile: "fixture" };
}

test("notarytool may reply with a complete multiline Accepted JSON document", (t) => {
  const fixture = notaryFixture(t, { pretty: true, accepts: true });
  assert.equal(notarize(fixture).id, "fixture-id");
  // And the verified archive took the checked one's place.
  assert.equal(fs.readFileSync(fixture.zip, "utf8"), "new archive");
});

test("a final archive that Gatekeeper rejects must not replace the checked zip", (t) => {
  const fixture = notaryFixture(t, { pretty: false, accepts: false });
  assert.throws(() => notarize(fixture), /spctl/);
  assert.equal(fs.readFileSync(fixture.zip, "utf8"), "checked zip before notarizing");
  // Nothing of the rejected one is left beside it.
  assert.deepEqual(fs.readdirSync(path.dirname(fixture.zip)).filter((n) => n.includes("notarized")), []);
});

// Sol's eleventh reading: the notarized archive's identity and digest are taken before it is
// unpacked for verification and checked again before the release name is touched; an archive
// replaced after the unpack (or changed in place) is never published as verified.
test("a notarized archive replaced or changed after it was unpacked never takes the checked archive's place", (t) => {
  for (const change of ["replaced", "rewritten"]) {
    const n = notary(t);
    const run = (command, args) => {
      const answer = n.run(command, args);
      if (command === "spctl") {
        const next = fs.readdirSync(path.dirname(n.zip)).filter((name) => name.startsWith(".notarize-")).map((room) => path.join(path.dirname(n.zip), room, path.basename(n.zip)))[0];
        if (change === "replaced") {
          fs.renameSync(next, `${next}.prior`);
          fs.writeFileSync(next, "an unverified replacement", { flag: "wx" });
        } else fs.appendFileSync(next, " and bytes nobody unpacked");
      }
      return answer;
    };
    assert.throws(() => notarize({ zip: n.zip, app: n.app, profile: "fixture-profile", run, unpack: n.unpack, held: hold(n.zip), appHeld: hold(n.app) }), /no longer the archive that was unpacked and verified/);
    assert.equal(fs.readFileSync(n.zip, "utf8"), "the archive made before stapling", change);
  }
});
