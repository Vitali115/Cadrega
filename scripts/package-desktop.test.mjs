import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { validatePayload } from "./package-core.mjs";
import {
  appManifest,
  binaryKind,
  copyModules,
  externalPackages,
  foreignBinaries,
  hoist,
  keepDistFile,
  keepModuleFile,
  launchers,
  missingNatives,
  moduleGraph,
  packageDesktop,
  targetOf,
  TARGETS,
} from "./package-desktop.mjs";

// Headers as each format starts (enough of them for binaryKind).
const macho = (cpu) => {
  const b = Buffer.alloc(32);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(cpu, 4);
  return b;
};
const elf = (machine) => {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(0x7f454c46, 0);
  b[4] = 2;
  b[5] = 1;
  b.writeUInt16LE(machine, 18);
  return b;
};
const pe = (machine) => {
  const b = Buffer.alloc(0x100);
  b.write("MZ", 0, "latin1");
  b.writeUInt32LE(0x80, 0x3c);
  b.writeUInt32BE(0x50450000, 0x80);
  b.writeUInt16LE(machine, 0x84);
  return b;
};
const write = (path, data) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
};
const tree = (root) => readdirSync(root, { recursive: true }).map(String).map((p) => p.split("\\").join("/")).sort();

test("tells each system's binaries and their architecture from their first bytes", () => {
  assert.deepEqual(binaryKind(macho(0x0100000c)), { format: "mach-o", arch: "arm64" });
  assert.deepEqual(binaryKind(macho(0x01000007)), { format: "mach-o", arch: "x64" });
  const fat = Buffer.alloc(8);
  fat.writeUInt32BE(0xcafebabe, 0);
  fat.writeUInt32BE(2, 4);
  assert.deepEqual(binaryKind(fat), { format: "mach-o", arch: "universal" });
  assert.deepEqual(binaryKind(elf(0x3e)), { format: "elf", arch: "x64" });
  assert.deepEqual(binaryKind(elf(0xb7)), { format: "elf", arch: "arm64" });
  assert.deepEqual(binaryKind(pe(0x8664)), { format: "pe", arch: "x64" });
  assert.deepEqual(binaryKind(pe(0xaa64)), { format: "pe", arch: "arm64" });
  assert.deepEqual(binaryKind(pe(0x014c)), { format: "pe", arch: "ia32" });
  assert.equal(binaryKind(Buffer.from("#!/bin/sh\necho\n")), null);
  assert.equal(binaryKind(Buffer.from("{}")), null);
});

test("keeps of a build what the desktop runs: never macOS's addons, the checks' core or sourcemaps", () => {
  for (const addon of ["check-shield.node", "glass.node", "openwith.node", "trackpad.node", "remote.node", "nlembed.node"]) assert.equal(keepDistFile("desktop", addon), false, addon);
  assert.equal(keepDistFile("desktop", "main.cjs"), true);
  assert.equal(keepDistFile("desktop", "main.cjs.map"), false);
  assert.equal(keepDistFile("desktop", "main.cjs.map", { sourcemaps: true }), true);
  assert.equal(keepDistFile("core", "check-core.cjs"), false);
  assert.equal(keepDistFile("core", "core.mjs"), true);
  assert.equal(keepDistFile("renderer", "index.html"), true);
  assert.equal(keepDistFile("bin", "cadrega-history"), false);
  // And of a package: package-core.mjs's rule, and no Windows debug symbols.
  assert.equal(keepModuleFile("node-pty", "prebuilds/win32-x64/pty.node", "win32", "x64"), true);
  assert.equal(keepModuleFile("node-pty", "prebuilds/win32-x64/pty.pdb", "win32", "x64"), false);
  assert.equal(keepModuleFile("node-pty", "prebuilds/darwin-arm64/pty.node", "win32", "x64"), false);
  assert.equal(keepModuleFile("onnxruntime-node", "bin/napi-v6/linux/arm64/onnxruntime_binding.node", "linux", "x64"), false);
  assert.equal(keepModuleFile("onnxruntime-node", "bin/napi-v6/linux/x64/onnxruntime_binding.node", "linux", "x64"), true);
});

test("lays a graph out flat, each package finding the version pnpm resolved for it", () => {
  const nodes = new Map([
    ["a", { name: "a", deps: new Map([["b", "b"], ["c", "c1"]]) }],
    ["b", { name: "b", deps: new Map([["c", "c2"], ["d", "d"]]) }],
    ["c1", { name: "c", deps: new Map() }],
    ["c2", { name: "c", deps: new Map([["d", "d"]]) }],
    ["d", { name: "d", deps: new Map([["a", "a"]]) }],
  ]);
  const placed = hoist({ nodes, roots: new Map([["a", "a"]]) });
  assert.deepEqual(placed, [["a", "a"], ["b", "b"], ["b/node_modules/c", "c2"], ["c", "c1"], ["d", "d"]]);
});

test("copies a pnpm store flat: no links, foreign and optional packages for other systems left out, Claude's Agent SDK never", (t) => {
  const root = mkdtempSync(join(tmpdir(), "package-desktop-store-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = join(root, "node_modules", ".pnpm");
  const pkg = (id, name, json, files = {}) => {
    const dir = join(store, id, "node_modules", ...name.split("/"));
    write(join(dir, "package.json"), JSON.stringify({ name, ...json }));
    for (const [path, data] of Object.entries(files)) write(join(dir, path), data);
    return dir;
  };
  const link = (fromId, name, toId) => {
    const at = join(store, fromId, "node_modules", ...name.split("/"));
    mkdirSync(dirname(at), { recursive: true });
    symlinkSync(relative(dirname(at), join(store, toId, "node_modules", ...name.split("/"))), at);
  };
  pkg("a@1.0.0", "a", { version: "1.0.0", dependencies: { b: "1", c: "1" }, optionalDependencies: { "only-mac": "1", "@anthropic-ai/claude-agent-sdk": "0.3" } }, { "index.js": "module.exports = 1;", ".bin/x": "x" });
  pkg("b@1.0.0", "b", { version: "1.0.0", dependencies: { c: "2" } });
  pkg("c@1.0.0", "c", { version: "1.0.0" });
  pkg("c@2.0.0", "c", { version: "2.0.0" });
  pkg("only-mac@1.0.0", "only-mac", { version: "1.0.0", os: ["darwin"] });
  pkg("@anthropic-ai+claude-agent-sdk@0.3.0", "@anthropic-ai/claude-agent-sdk", { version: "0.3.0" });
  pkg("node-pty@1.1.0", "node-pty", { version: "1.1.0" }, {
    "lib/index.js": "",
    "prebuilds/darwin-arm64/pty.node": macho(0x0100000c),
    "prebuilds/win32-x64/pty.node": pe(0x8664),
    "prebuilds/win32-x64/conpty.node": pe(0x8664),
    "prebuilds/win32-x64/pty.pdb": "symbols",
    "prebuilds/win32-x64/conpty/OpenConsole.exe": pe(0x8664),
  });
  link("a@1.0.0", "b", "b@1.0.0");
  link("a@1.0.0", "c", "c@1.0.0");
  link("a@1.0.0", "only-mac", "only-mac@1.0.0");
  link("a@1.0.0", "@anthropic-ai/claude-agent-sdk", "@anthropic-ai+claude-agent-sdk@0.3.0");
  link("b@1.0.0", "c", "c@2.0.0");
  symlinkSync(join(".pnpm", "a@1.0.0", "node_modules", "a"), join(root, "node_modules", "a"));
  symlinkSync(join(".pnpm", "node-pty@1.1.0", "node_modules", "node-pty"), join(root, "node_modules", "node-pty"));

  const graph = moduleGraph(["a", "node-pty", "@anthropic-ai/claude-agent-sdk"], { modules: join(root, "node_modules"), os: "win32", arch: "x64" });
  assert.deepEqual([...graph.roots.keys()], ["a", "node-pty"]);
  const out = join(root, "payload");
  assert.equal(copyModules(graph, join(out, "node_modules"), "win32", "x64"), 5);
  assert.deepEqual(tree(join(out, "node_modules")).filter((p) => p.endsWith("package.json")), [
    "a/package.json", "b/node_modules/c/package.json", "b/package.json", "c/package.json", "node-pty/package.json",
  ]);
  assert.equal(JSON.parse(readFileSync(join(out, "node_modules/b/node_modules/c/package.json"), "utf8")).version, "2.0.0");
  assert.equal(JSON.parse(readFileSync(join(out, "node_modules/c/package.json"), "utf8")).version, "1.0.0");
  const files = tree(out);
  assert.ok(!files.some((p) => p.includes(".bin")), "no .bin");
  assert.ok(!files.some((p) => p.includes("claude-agent-sdk")), "never Claude's Agent SDK");
  assert.ok(!files.some((p) => p.includes("only-mac")), "no package for another system");
  assert.ok(!files.some((p) => p.includes("darwin-arm64") || p.endsWith(".pdb")), "no other target's prebuild, no symbols");
  assert.ok(files.includes("node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe"));
  for (const p of files) assert.equal(lstatSync(join(out, p)).isSymbolicLink(), false, p);
  validatePayload(out);
  assert.deepEqual(foreignBinaries(out, "win32", "x64"), []);
  assert.deepEqual(missingNatives(out, "win32", "x64"), []);
  // A required dependency for another system is a refusal, not a silent gap.
  pkg("needs-mac@1.0.0", "needs-mac", { version: "1.0.0", os: ["darwin"] });
  symlinkSync(join(".pnpm", "needs-mac@1.0.0", "node_modules", "needs-mac"), join(root, "node_modules", "needs-mac"));
  assert.throws(() => moduleGraph(["needs-mac"], { modules: join(root, "node_modules"), os: "linux", arch: "x64" }), /Unsupported dependency for linux-x64/);
  assert.throws(() => moduleGraph(["missing"], { modules: join(root, "node_modules"), os: "linux", arch: "x64" }), /Missing dependency/);
});

test("finds the native files a target cannot load, and the ones it lacks", (t) => {
  const root = mkdtempSync(join(tmpdir(), "package-desktop-natives-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(join(root, "dist/desktop/glass.node"), macho(0x0100000c));
  write(join(root, "node_modules/x/lib.so"), elf(0xb7));
  write(join(root, "node_modules/x/ok.node"), elf(0x3e));
  write(join(root, "node_modules/x/script.js"), "console.log(1)");
  assert.deepEqual(foreignBinaries(root, "linux", "x64").map(({ path, format, arch }) => `${path} ${format} ${arch}`), [
    "dist/desktop/glass.node mach-o arm64",
    "node_modules/x/lib.so elf arm64",
  ]);
  const win = mkdtempSync(join(tmpdir(), "package-desktop-natives-win-"));
  t.after(() => rmSync(win, { recursive: true, force: true }));
  write(join(win, "node_modules/y/agent.exe"), pe(0x014c));
  write(join(win, "node_modules/y/lib.dll"), pe(0x014c));
  write(join(win, "node_modules/y/good.node"), pe(0x8664));
  write(join(win, "node_modules/y/linux.node"), elf(0x3e));
  // A 32-bit executable runs on 64-bit Windows; a 32-bit library does not load in a 64-bit process.
  assert.deepEqual(foreignBinaries(win, "win32", "x64").map(({ path }) => path), ["node_modules/y/lib.dll", "node_modules/y/linux.node"]);

  write(join(root, "node_modules/node-pty/package.json"), "{}");
  write(join(root, "node_modules/onnxruntime-node/bin/napi-v6/linux/x64/onnxruntime_binding.node"), elf(0x3e));
  write(join(root, "node_modules/esbuild/package.json"), "{}");
  assert.deepEqual(missingNatives(root, "linux", "x64"), [
    "node-pty: one of build/Release/pty.node, prebuilds/linux-x64/pty.node",
    "esbuild: one of node_modules/@esbuild/linux-x64/bin/esbuild, ../@esbuild/linux-x64/bin/esbuild",
  ]);
  write(join(root, "node_modules/node-pty/build/Release/pty.node"), elf(0x3e));
  write(join(root, "node_modules/@esbuild/linux-x64/bin/esbuild"), elf(0x3e));
  assert.deepEqual(missingNatives(root, "linux", "x64"), []);
});

test("names the targets, the launchers and the app's manifest", () => {
  assert.deepEqual(TARGETS, ["linux-x64", "linux-arm64", "win32-x64", "win32-arm64"]);
  assert.deepEqual(targetOf({}, "linux", "arm64"), { os: "linux", arch: "arm64" });
  assert.deepEqual(targetOf({ os: "win32", arch: "x64" }, "darwin", "arm64"), { os: "win32", arch: "x64" });
  assert.throws(() => targetOf({}, "darwin", "arm64"), /name the target/);
  const sh = launchers("linux")["bin/cadrega"];
  assert.match(sh, /^#!\/bin\/sh\n/);
  assert.match(sh, /exec "\$\{CADREGA_ELECTRON:-electron\}" "\$root" "\$@"/);
  const cmd = launchers("win32")["bin/cadrega.cmd"];
  assert.match(cmd, /\r\n/);
  assert.match(cmd, /"%ELECTRON%" "%ROOT%" %\*/);
  const manifest = appManifest({ name: "cadrega-3", version: "3.5.0", license: "Apache-2.0", homepage: "https://example.invalid" });
  assert.equal(manifest.main, "dist/desktop/main.cjs");
  assert.equal(manifest.version, "3.5.0");
  assert.equal(manifest.productName, "Cadrega 3");
  assert.deepEqual(externalPackages([{ outputs: { "core.mjs": { imports: [
    { external: true, path: "ws" }, { external: true, path: "node:fs" }, { external: true, path: "@modelcontextprotocol/sdk/client/index.js" },
    { external: true, path: "@anthropic-ai/claude-agent-sdk" }, { external: false, path: "zod" }, { external: true, path: "./x.mjs" },
  ] } } }]), ["@modelcontextprotocol/sdk", "node-pty", "ws"]);
});

// The real build, packaged for Linux and Windows from this machine (a cross staging: what pnpm
// installed for this machine's natives is left out and named). Needs `pnpm build` first.
const built = existsSync("dist/build-manifest.json") && existsSync("node_modules/.pnpm");
for (const [os, arch] of [["linux", "x64"], ["win32", "x64"]]) {
  test(`packages the real build for ${os}-${arch}: its structure, its natives, its manifest`, { skip: !built && "no build: run pnpm build first", timeout: 300_000 }, async (t) => {
    const out = mkdtempSync(join(tmpdir(), `package-desktop-${os}-`));
    t.after(() => rmSync(out, { recursive: true, force: true }));
    const { buildCore } = await import("./build-core.mjs");
    const host = `${process.platform}-${process.arch}` === `${os}-${arch}`;
    if (!host) await assert.rejects(packageDesktop({ os, arch, out, buildCore, log: () => {} }), /lacks native files/);
    const { dir, manifest } = await packageDesktop({ os, arch, out, buildCore, allowIncomplete: !host, log: () => {} });
    const files = tree(dir);
    for (const need of ["package.json", "desktop-manifest.json", "dist/core/core.mjs", "dist/connect/connect.mjs", "dist/desktop/main.cjs", "dist/desktop/preload.cjs", "dist/renderer/index.html", "LICENSE", os === "win32" ? "bin/cadrega.cmd" : "bin/cadrega"])
      assert.ok(files.includes(need), need);
    const app = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    assert.equal(app.main, "dist/desktop/main.cjs");
    assert.ok(existsSync(join(dir, app.main)));
    // Nothing of macOS's, of another target's, of Claude's Agent SDK; no link; no sourcemap.
    assert.ok(!files.some((p) => /^dist\/desktop\/.*\.node$/.test(p)), "no macOS addon");
    assert.ok(!files.includes("dist/core/check-core.cjs"));
    assert.ok(!files.some((p) => p.startsWith("dist/") && p.endsWith(".map")), "no sourcemap of the build");
    assert.ok(!files.some((p) => p.includes("claude-agent-sdk")), "never Claude's Agent SDK");
    assert.deepEqual(foreignBinaries(dir, os, arch), []);
    for (const p of files) assert.equal(lstatSync(join(dir, p)).isSymbolicLink(), false, p);
    validatePayload(dir);
    const onnx = files.filter((p) => p.startsWith("node_modules/onnxruntime-node/bin/napi-v6/") && p.endsWith(".node"));
    assert.ok(onnx.length > 0 && onnx.every((p) => p.startsWith(`node_modules/onnxruntime-node/bin/napi-v6/${os}/${arch}/`)), onnx.join(", "));
    const pty = files.filter((p) => p.startsWith("node_modules/node-pty/prebuilds/"));
    assert.ok(pty.every((p) => p === `node_modules/node-pty/prebuilds/${os}-${arch}` || p.startsWith(`node_modules/node-pty/prebuilds/${os}-${arch}/`)), pty.join(", "));
    if (os === "win32") assert.ok(pty.includes("node_modules/node-pty/prebuilds/win32-x64/conpty.node"));
    // The history command was built for this machine: only in its own target's payload.
    assert.equal(manifest.historyCommand, host);
    // What a cross staging lacks is named; on the target itself nothing is.
    if (host) assert.deepEqual(manifest.natives.missing, []);
    else assert.ok(manifest.natives.missing.some((m) => m.startsWith("esbuild:")), manifest.natives.missing.join("; "));
    // The manifest: the target, the Electron to wrap it with, each file's hash.
    assert.equal(manifest.target, `${os}-${arch}`);
    assert.match(manifest.electron, /^\d+\.\d+\.\d+/);
    assert.deepEqual(Object.keys(manifest.files).sort(), files.filter((p) => p !== "desktop-manifest.json" && lstatSync(join(dir, p)).isFile()));
    for (const [path, sha256] of Object.entries(manifest.files).slice(0, 50)) assert.equal(createHash("sha256").update(readFileSync(join(dir, path))).digest("hex"), sha256, path);
    // The stage it was assembled in is gone.
    assert.deepEqual(readdirSync(out).filter((name) => name.startsWith(".stage-")), []);
  });
}

test("the standalone dev launch: Electron on the repository, a data folder of its own, never on macOS", async () => {
  const { devDesktopPlan } = await import("./dev-desktop.mjs");
  const plan = devDesktopPlan({
    platform: "linux",
    electron: "/repo/node_modules/electron/dist/electron",
    data: "/tmp/cadrega-desktop-dev-x",
    env: { PATH: "/usr/bin", CADREGA_SHELL_SOCKET: "/s.sock", CADREGA_COMPUTER: "/c.json", CADREGA_DATA_DIR: "/person/data", ELECTRON_RUN_AS_NODE: "1", CADREGA_DEMO: "1" },
    nativeFrame: true,
    extra: ["--enable-logging"],
  });
  assert.equal(plan.command, "/repo/node_modules/electron/dist/electron");
  assert.deepEqual(plan.args, [".", "--enable-logging"]);
  assert.deepEqual(plan.env, { PATH: "/usr/bin", CADREGA_DEMO: "1", CADREGA_DATA_DIR: "/tmp/cadrega-desktop-dev-x", CADREGA_DOWNLOADS_DIR: join("/tmp/cadrega-desktop-dev-x", "downloads"), CADREGA_WINDOW_FRAME: "native" });
  assert.throws(() => devDesktopPlan({ platform: "darwin", electron: "x", data: "y" }), /native shell/);
});
