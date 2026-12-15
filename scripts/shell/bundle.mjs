// Cadrega.app: the native shell is the app, and Electron is nested in it as its helper,
// signed from the inside out (docs/native-shell.md).
//
//   node scripts/shell/bundle.mjs [--demo] [--no-build] [--dist <version>] [--zip] [--check [--os 26.1]] [--name "Cadrega 3"]
//
// Builds the shell (cargo, release) and the app (pnpm build), assembles out/Cadrega 3.app,
// signs it ad hoc by default (set CADREGA_SIGN_IDENTITY for distribution), and
// checks it with codesign and Gatekeeper. Notarizing needs the person's Apple account: the
// commands are printed at the end.
//
// `--dist <version>` takes the app (dist and node_modules) from a version the developer's
// layout installed (a folder with versione.json, dist, node_modules) instead of
// building it here: the same bytes that Mac runs, so a Cadrega on another Mac is the same
// build (a build made in another folder is not: its renderer's chunk names carry the
// folder). Refused when anything dist is built from changed between that version's commit
// and HEAD, when anything that goes into the bundle is changed and not committed, or when
// the version's Electron is not as electron-app.mjs prepares it (it is that Electron that
// goes in, never this repository's). The shell comes from that version too when nothing of
// the shell changed since its commit; else it is built here, from HEAD. Of dist, the bundle
// carries what the build made (`distManifest`: the manifest the build wrote, its digests
// checked, else the build's declaration in scripts/build.mjs at that commit, read only when
// wholly recognised), never what a date suggests, and writes the manifest it used beside
// versione.json for the check. Without `--dist`, the build runs first and the manifest is the
// one it wrote (bundle-lib.mjs `sourcesFor`): a clean checkout, or one with an old dist, works. `--name` must be one plain
// name; nothing is removed but inside its own folder (bundle-lib.mjs `removeInside`). `--zip` also makes
// out/Cadrega-3-<version>.zip, as the Finder and AirDrop keep it. `--check` (with --zip) runs
// scripts/shell/bundle-check.mjs on that archive, and fails as it fails: the one command for
// a version installed later is
//
//   node scripts/shell/bundle.mjs --dist "/path/to/installed/version" --check
//
// The version is the commit the shell is built from and its own time in UTC (a shallow or
// grafted history is refused: its count of commits would differ),
// `<yyyymmdd>-<hhmmss>-<commit>`, in the zip's name,
// in Resources/app/versione.json, and in the Info.plists, where
// the About panel shows it: CFBundleShortVersionString `<package version>+<commit>`,
// CFBundleVersion the number of commits that lead to it (the same on any Mac and in any
// time zone, higher for a later commit on the main line).
//
//   Cadrega 3.app/Contents/               (the name: NAME)
//     MacOS/Cadrega 3                    the shell (apps/shell)
//     Resources/icon.icns, Assets.car, LICENSE, NOTICE, THIRD_PARTY_NOTICES.md
//     Helpers/Cadrega 3 Helper.app/      Electron, packaged, with no Dock icon (LSUIElement)
//       Contents/MacOS/Cadrega 3 Helper
//       Contents/Frameworks/             Electron's framework and its own helpers
//       Contents/Resources/app/          package.json, dist, the dependencies
import { execFileSync, spawnSync } from "node:child_process";
import { buildSync } from "esbuild";
import { externalPackages } from "../package-desktop.mjs";
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { constants } from "node:fs";
import { electronApp, prepareElectronApp, readFuses } from "../electron-app.mjs";
import { bundleEnvironment, commitVersion, copyBundleNotices, copyVerified, linkProblems, notarize, notaryProfile, pruneDependencies, pruneLocales, removeInside, shellRustflags, sourcesFor, uncommitted, unrunnable, validName } from "./bundle-lib.mjs";
import { hold, publishExclusive, removeHeld, stillHeld } from "../../packages/shared/src/held.ts";

if (import.meta.main) process.chdir(fileURLToPath(new URL("../..", import.meta.url)));

const argument = (name) => {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
};
/**
 * The app's name, in this one place (`--name` names another): the bundle's folder, its
 * executable, the Finder's, the Dock's, the menu bar's and the About panel's, its helper's
 * (`<name> Helper.app`, which the shell finds whatever it is called, and Electron's own
 * `<name> Helper (Renderer).app`…), the Keychain's prompts, and the archive's. Never the
 * identifier: the data folder, what macOS remembers of the app (its permissions) and a later
 * update go by ID, so a rename leaves them as they are.
 */
const NAME = validName(argument("--name") ?? "Cadrega 3");
/** `--notarize <profile>`: the last step's Keychain profile, refused before any work if it is not a plain name. */
const notarizing = process.argv.includes("--notarize") ? notaryProfile(argument("--notarize")) : undefined;
const ID = "app.cadrega.desktop";
const OUT = resolve("out");
const APP = join(OUT, `${NAME}.app`);
// Apple's place for a helper app is Contents/Helpers (Frameworks is for frameworks and
// libraries); Electron keeps its own helpers in its own Contents/Frameworks, where it looks.
const HELPER = join(APP, "Contents/Helpers", `${NAME} Helper.app`);
const ICONS = resolve("apps/desktop/resources/mac");
const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

/**
 * The Electron a version runs (its node_modules), as electron-app.mjs prepared it there:
 * cookie encryption on, its stamp saying so for this Electron. Read only: never prepared
 * again here (that would write into the version's folder). Refused when not prepared.
 */
function preparedElectron(folder) {
  const app = realpathSync(join(folder, "node_modules/electron/dist/Electron.app"));
  const stamp = join(app, "Contents/Resources/cadrega-app.json");
  if (!existsSync(stamp)) throw new Error(`${app}: not prepared by electron-app.mjs (no stamp)`);
  const prepared = JSON.parse(readFileSync(stamp, "utf8"));
  const version = readPlist(join(app, "Contents/Info.plist")).CFBundleVersion;
  if (prepared.version !== version || prepared.cookieEncryption !== true || readFuses(app).values[1] !== "1")
    throw new Error(`${app}: its stamp or its cookie encryption fuse is not what electron-app.mjs leaves`);
  return app;
}

/** The commit the shell is built from, and the names and numbers the bundle goes by (commitVersion). */
function version(from) {
  // The shell's commit: the installed version's when the shell is its, else HEAD.
  const commit = from.shell ? from.installed.commit : git("rev-parse", "HEAD");
  const changes = from.shell ? 0 : uncommitted(git("status", "--porcelain=v1", "--untracked-files=no"), false).length;
  return {
    ...commitVersion(git, commit, pkg.version, changes),
    shell: from.shell ? `${from.installed.versione}/cadrega-shell` : "target/release/cadrega-shell",
    branch: git("branch", "--show-current"),
    changes,
  };
}

/**
 * What the privacy prompts say. macOS holds the shell responsible for the helper it starts
 * and for everything the helper starts, agents' programs included, so these are asked in
 * the shell's name and with its strings. They are the ones Electron's Info.plist declares,
 * so nothing that may ask today goes without.
 */
const USAGE = {
  NSMicrophoneUsageDescription: `${NAME} listens while you dictate or talk in a voice chat. Programs your agents run may ask for the microphone too.`,
  NSCameraUsageDescription: `Programs your agents run in ${NAME} may ask for the camera.`,
  NSAudioCaptureUsageDescription: `Programs your agents run in ${NAME} may ask to record the sound of other apps.`,
  NSBluetoothAlwaysUsageDescription: `Programs your agents run in ${NAME} may ask for Bluetooth.`,
  NSBluetoothPeripheralUsageDescription: `Programs your agents run in ${NAME} may ask for Bluetooth.`,
  // The direct road of Connect (docs/connect.md, «La strada diretta»): a window's client, which the
  // shell starts, opens TCP to a paired Computer's private address. In ONE language, Italian, the one
  // the person reads Cadrega in, with no `it.lproj`: that folder would declare the whole shell
  // localized in Italian, and AppKit could then put its own menu items (Services, Dictation, Full
  // Screen) in Italian beside the shell's English ones (not verified on a Mac). No way known here
  // localizes this one string alone.
  NSLocalNetworkUsageDescription: `${NAME} usa la rete locale per collegarsi direttamente ai tuoi Computer abbinati.`,
};

// Under the hardened runtime a device is refused, before any prompt, to a process whose
// responsible app does not claim it: the shell for all of Cadrega.
const DEVICES = {
  "com.apple.security.device.audio-input": true,
  "com.apple.security.device.camera": true,
};
const JIT = { "com.apple.security.cs.allow-jit": true };
/** Entitlements per executable, only where they are used (never on libraries). */
const ENTITLEMENTS = {
  // GPUI draws with Metal and loads only the system's code: the devices are all it claims.
  shell: DEVICES,
  // Electron's main process, and as Node (ELECTRON_RUN_AS_NODE) the core, its workers, the
  // history and environment commands, and the Wallet's MCP servers when the person has no
  // Node: V8 compiles, and those servers may load native modules built on their machine,
  // which library validation would refuse. It asks macOS for the microphone.
  helper: { ...JIT, "com.apple.security.cs.disable-library-validation": true, ...DEVICES },
  // Chromium's utility processes: network, storage, and the audio and video capture.
  utility: { ...JIT, ...DEVICES },
  // Renderers and the GPU process compile (V8, shaders) and load only signed code.
  renderer: JIT,
  gpu: JIT,
  // Plugins, as @electron/osx-sign signs them.
  plugin: { ...JIT, "com.apple.security.cs.allow-unsigned-executable-memory": true, "com.apple.security.cs.disable-library-validation": true },
};

function run(command, args, env = {}) {
  execFileSync(command, args, { stdio: "inherit", env: { ...process.env, ...env } });
}

const readPlist = (file) => JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }));
function writePlist(file, value) {
  writeFileSync(file, JSON.stringify(value));
  execFileSync("plutil", ["-convert", "xml1", file]);
}

/** Clones (APFS): no space taken, and signing never writes the files they came from. */
function clone(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  execFileSync("cp", ["-cR", from, to]);
}

/** The entries of a node_modules folder, scoped packages included. */
function packages(folder) {
  if (!existsSync(folder)) return [];
  return readdirSync(folder).flatMap((name) =>
    name.startsWith("@") ? readdirSync(join(folder, name)).map((inner) => join(folder, name, inner)) : name.startsWith(".") ? [] : [join(folder, name)],
  );
}

function build({ app, shell }) {
  if (shell) {
    run("cargo", ["build", "--release", "-p", "cadrega-shell"], {
      PATH: `${join(homedir(), ".cargo/bin")}:${process.env.PATH}`,
      RUSTFLAGS: shellRustflags(process.cwd(), process.env, homedir()),
    });
  }
  // remote.node is how the shell shows a surface: a bundle without it would show nothing.
  if (app) run("pnpm", ["build"], { CADREGA_REQUIRE_NATIVE: "1" });
}

/** The shell: the app macOS launches, shows in the Dock, and asks the prompts in the name of. */
function assembleShell(minimum, stamp, from) {
  const contents = join(APP, "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(contents, "Resources"), { recursive: true });
  const executable = join(contents, "MacOS", NAME);
  copyFileSync(from.shell ?? "target/release/cadrega-shell", executable);
  if (!from.shell) {
    // Extract debug symbols outside the bundle (for crash symbolication), then strip local/debug
    // symbols and object paths from the shipped binary before signing.
    run("dsymutil", [executable, "-o", join(OUT, `${NAME}.app.dSYM`)]);
    run("strip", ["-x", executable]);
  }
  for (const file of ["icon.icns", "Assets.car"]) copyFileSync(join(ICONS, file), join(contents, "Resources", file));
  copyBundleNotices(process.cwd(), APP);
  writeFileSync(join(contents, "PkgInfo"), "APPL????");
  writePlist(join(contents, "Info.plist"), {
    CFBundleDevelopmentRegion: "en",
    CFBundleDisplayName: NAME,
    CFBundleExecutable: NAME,
    CFBundleIconFile: "icon.icns",
    CFBundleIconName: "Icon",
    CFBundleIdentifier: ID,
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: NAME,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: stamp.marketing,
    CFBundleVersion: stamp.build,
    CadregaCommit: stamp.commit,
    CadregaVersion: stamp.name,
    LSApplicationCategoryType: "public.app-category.developer-tools",
    LSEnvironment: bundleEnvironment(process.argv.slice(2), process.env),
    // The helper's floor: the shell needs less.
    LSMinimumSystemVersion: minimum,
    NSHighResolutionCapable: true,
    NSSupportsAutomaticGraphicsSwitching: true,
    ...USAGE,
  });
}

/**
 * The helper: Electron as electron-app.mjs prepares it (cookie encryption, the icon),
 * renamed as a packaged Electron app is. It goes by NAME where macOS names it (the
 * Keychain's prompt), and Electron finds its own helpers by that name: "Cadrega 3 Helper
 * (Renderer).app" and so on. Its executable ends in " Helper", which Electron takes for one
 * of those unless the Info.plist says ElectronMainProcess.
 */
function assembleHelper(stamp, from) {
  // A version's own Electron, as prepared there; else this repository's, prepared now.
  const electron = from.electron ?? electronApp();
  if (!from.electron) prepareElectronApp(electron);
  clone(electron, HELPER);
  const contents = join(HELPER, "Contents");
  renameSync(join(contents, "MacOS/Electron"), join(contents, `MacOS/${NAME} Helper`));
  // Electron's sample app, superfluous localizations and the stamp of electron-app.mjs: the helper runs its own app.
  removeInside(join(contents, "Resources/default_app.asar"), HELPER);
  removeInside(join(contents, "Resources/cadrega-app.json"), HELPER);
  pruneLocales(HELPER);
  const info = readPlist(join(contents, "Info.plist"));
  delete info.ElectronAsarIntegrity;
  writePlist(join(contents, "Info.plist"), {
    ...info,
    CFBundleDisplayName: NAME,
    CFBundleExecutable: `${NAME} Helper`,
    CFBundleIdentifier: `${ID}.helper`,
    CFBundleName: NAME,
    CFBundleShortVersionString: stamp.marketing,
    CFBundleVersion: stamp.build,
    ElectronMainProcess: true,
    LSUIElement: true,
    ...USAGE,
  });
  const roles = new Map([[APP, "shell"], [HELPER, "helper"]]);
  for (const [suffix, role] of [["", "utility"], [" (GPU)", "gpu"], [" (Plugin)", "plugin"], [" (Renderer)", "renderer"]]) {
    const from = join(contents, `Frameworks/Electron Helper${suffix}.app`);
    const name = `${NAME} Helper${suffix}`;
    const to = join(contents, `Frameworks/${name}.app`);
    renameSync(from, to);
    renameSync(join(to, `Contents/MacOS/Electron Helper${suffix}`), join(to, `Contents/MacOS/${name}`));
    const plist = join(to, "Contents/Info.plist");
    writePlist(plist, {
      ...readPlist(plist),
      CFBundleExecutable: name,
      CFBundleIdentifier: `${ID}.helper.${role}`,
      CFBundleName: name,
      CFBundleShortVersionString: stamp.marketing,
      CFBundleVersion: stamp.build,
    });
    roles.set(to, role);
  }
  return { roles, minimum: info.LSMinimumSystemVersion };
}

/** What the helper runs: what Electron is given in the repository, minus what only builds. */
function assembleApp(from, stamp) {
  const target = join(HELPER, "Contents/Resources/app");
  mkdirSync(target, { recursive: true });
  const { name, version, type, main } = pkg;
  writeFileSync(join(target, "package.json"), JSON.stringify({ name, version, private: true, type, main }, null, 2) + "\n");
  // What the build made, file by file (APFS clones), verified where it lands, before anything is signed.
  copyVerified(from.manifest, from.dist, join(target, "dist"));
  writeFileSync(join(target, "build-manifest.json"), JSON.stringify({ from: from.manifest.from, files: from.manifest.files, left: from.manifest.left }, null, 2) + "\n");
  const left = from.manifest.left;
  // As installa.sh writes it in a version's folder, the app's root in both layouts; and
  // where its dist came from.
  const made = new Date().toLocaleString("sv-SE").replace("T", " ");
  const dist = from.installed
    ? { versione: from.installed.versione, commit: from.installed.commit, installata: from.installed.installata, manifesto: from.manifest.from, "lasciati fuori": left }
    : { commit: stamp.commit, costruita: made, manifesto: from.manifest.from, "lasciati fuori": left };
  writeFileSync(
    join(target, "versione.json"),
    JSON.stringify({ versione: stamp.name, commit: stamp.commit, ramo: stamp.branch, "modifiche non salvate": stamp.changes, pacchetto: made, shell: stamp.shell, dist }, null, 2) + "\n",
  );
  const roots = runtimeDependencies(join(target, "dist"), from.manifest.files);
  return copyDependencies(from.modules, join(target, "node_modules"), roots);
}

// Vite ships these packages in the renderer. The workspace worker's preparedInput
// from @pierre/trees is also bundled (scripts/build-core.mjs). New dependencies stay
// by default, including anything reached only through a computed require.
const rendererPackages = new Set([
  "@numeric-text/react", "@pierre/diffs", "@pierre/trees", "@tanstack/react-virtual",
  "@xterm/addon-fit", "@xterm/xterm", "emojibase-data", "react", "react-dom",
  "react-markdown", "remark-gfm", "three", "vgpu",
]);

/**
 * Check the actual, verified Node entry points and workers, even for --dist.
 * Keep a renderer package if this build also imports it from Node. All imports
 * stay external during inspection. Nothing is executed or written. As on the
 * thin desktop, externalPackages also accounts for node-pty's createRequire.
 */
export function runtimeDependencies(dist, files, dependencies = pkg.dependencies) {
  const entryPoints = Object.keys(files)
    .filter((name) => /^(core|connect|desktop)\/.*\.[cm]?js$/.test(name))
    .map((name) => join(dist, name));
  if (!entryPoints.length) throw new Error("No Node entry points in the build manifest");
  const { metafile } = buildSync({
    entryPoints, outdir: dist, platform: "node", format: "esm", bundle: true,
    external: ["*"], treeShaking: false, metafile: true, write: false,
  });
  const required = new Set(externalPackages([metafile]));
  return Object.keys(dependencies).filter((name) => !rendererPackages.has(name) || required.has(name));
}

/** The removed packages' own license texts still accompany Vite's output. */
function collectNotices(folder, notices) {
  for (const file of readdirSync(folder, { withFileTypes: true })) {
    if (!file.isFile() || !/^(?:licen[cs]e|notice|copying|copyright)(?:[.-].*)?$/i.test(file.name)) continue;
    const { name, version } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
    notices.push(`=== ${name} ${version} / ${file.name} ===\n\n${readFileSync(join(folder, file.name), "utf8")}`);
  }
}

/**
 * The app's dependencies (the core is bundled with its packages left out) as pnpm laid them
 * out: each package in .pnpm/<id>/node_modules with links to its own dependencies beside
 * it, a link at the top for each of the app's, and pnpm's hidden hoisting for what a package
 * uses without declaring. Filter only roots, never an edge of a retained package:
 * even a renderer dependency shared with a Node package must follow that package.
 */
export function copyDependencies(modules, target, roots, dependencies = pkg.dependencies) {
  const store = realpathSync(join(modules, ".pnpm"));
  const ids = new Set();
  const visit = (link, notices) => {
    let real;
    try {
      real = realpathSync(link);
    } catch {
      return; // an optional dependency for another system, not installed
    }
    const id = relative(store, real).split(sep)[0];
    if (id === ".." || !existsSync(join(store, id))) throw new Error(`${link} is not in node_modules/.pnpm`);
    if (ids.has(id)) return;
    ids.add(id);
    if (notices) collectNotices(real, notices);
    for (const entry of packages(join(store, id, "node_modules"))) if (lstatSync(entry).isSymbolicLink()) visit(entry, notices);
  };
  const link = (from, to) => {
    mkdirSync(dirname(from), { recursive: true });
    symlinkSync(relative(dirname(from), to), from);
  };
  for (const name of roots) {
    visit(join(modules, name));
    link(join(target, name), join(target, ".pnpm", relative(store, realpathSync(join(modules, name)))));
  }
  for (const id of ids) clone(join(store, id), join(target, ".pnpm", id));
  for (const entry of packages(join(store, "node_modules"))) {
    const real = realpathSync(entry);
    if (ids.has(relative(store, real).split(sep)[0])) link(join(target, ".pnpm/node_modules", relative(join(store, "node_modules"), entry)), join(target, ".pnpm", relative(store, real)));
  }
  pruneDependencies(target);
  const copied = ids.size;
  // A second pass visits only the rest, including transitive dependencies such as Shiki.
  const notices = [];
  for (const name of Object.keys(dependencies)) if (!roots.includes(name)) visit(join(modules, name), notices);
  if (notices.length) writeFileSync(join(dirname(target), "renderer-licenses.txt"), notices.sort().join("\n\n"));
  return copied;
}

/**
 * The oldest macOS the bundle says it opens on: the newest any of its code asks for
 * (LC_BUILD_VERSION minos, `vtool -show-build`), and never older than Electron's own. Both
 * Info.plists say it: macOS refuses to open the app on an older one, rather than failing
 * later in a module loaded on demand.
 */
function minimumSystem(electron) {
  const newer = (a, b) => {
    const [x, y] = [a, b].map((v) => v.split(".").map(Number));
    for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
    return false;
  };
  let minimum = electron;
  let by = "Electron";
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(path);
      else if (isMachO(path)) {
        const shown = spawnSync("vtool", ["-show-build", path], { encoding: "utf8" }).stdout;
        for (const [, asked] of shown.matchAll(/minos (\d+(?:\.\d+)*)/g))
          if (newer(asked, minimum)) [minimum, by] = [asked, relative(APP, path)];
      }
    }
  };
  walk(APP);
  for (const plist of [join(APP, "Contents/Info.plist"), join(HELPER, "Contents/Info.plist")]) writePlist(plist, { ...readPlist(plist), LSMinimumSystemVersion: minimum });
  return { minimum, by };
}

/**
 * Every link stays in the bundle, by a relative path (linkProblems): an absolute one would
 * point into this Mac's folders, and at nothing once the bundle is copied; one leaving the
 * bundle codesign refuses. Dangling ones (a package's optional dependency for another
 * system, not installed) go.
 */
function checkLinks(folder) {
  for (const problem of linkProblems(folder)) {
    if (problem.kind !== "dangling") throw new Error(`${problem.path}: a link ${problem.kind === "absolute" ? "by an absolute path" : "out of the bundle"} (${problem.target})`);
    removeInside(problem.path, folder);
  }
  const left = linkProblems(folder);
  if (left.length) throw new Error(`links left that the bundle cannot keep: ${left.map((p) => p.path).join(", ")}`);
}

function isMachO(path) {
  const head = Buffer.alloc(8);
  const fd = openSync(path, "r");
  const read = readSync(fd, head, 0, 8, 0);
  closeSync(fd);
  if (read < 8) return false;
  const magic = head.readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return true;
  // Universal binaries share their magic with Java's classes, whose next word is a
  // version (45 and up), not a number of architectures.
  return magic === 0xcafebabe && head.readUInt32BE(4) < 45;
}

/**
 * The code in the bundle, deepest first, so that what contains code is signed after it:
 * every bundle (.app, .framework), and every Mach-O file that is not a bundle's own
 * executable (signing the bundle signs that one).
 */
function codeIn(folder) {
  const items = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        walk(path);
        if (/\.(app|framework)$/.test(entry.name)) items.push(path);
      } else if (isMachO(path) && !/\.app\/Contents\/MacOS\/[^/]+$|\/([^/]+)\.framework\/Versions\/[^/]+\/\1$/.test(path)) items.push(path);
    }
  };
  walk(folder);
  items.push(folder);
  const depth = (path) => path.split(sep).length;
  return items.sort((a, b) => depth(b) - depth(a));
}

function sign(roles) {
  const identity = process.env.CADREGA_SIGN_IDENTITY || "-";
  const team = identity.match(/\(([A-Z0-9]{10})\)$/)?.[1];
  // The hardened runtime and a secure timestamp are what notarization asks; ad hoc code has
  // no team, so library validation would refuse Electron's framework to its own helpers.
  const distribution = identity !== "-";
  let timestamp = distribution;
  const entitlements = mkdtempSync(join(tmpdir(), "cadrega-entitlements-"));
  const entitlementsHeld = hold(entitlements);
  for (const [role, value] of Object.entries(ENTITLEMENTS)) writePlist(join(entitlements, `${role}.plist`), value);
  // Finder information and resource forks are not allowed in signed code.
  execFileSync("xattr", ["-cr", APP]);
  const signed = { ours: 0, kept: [] };
  for (const path of codeIn(APP)) {
    // Code its maker signed for distribution keeps that signature and the entitlements it
    // was signed with (Anthropic's claude): the notary accepts any Developer ID.
    if (!roles.has(path)) {
      const info = spawnSync("codesign", ["-dvv", path], { encoding: "utf8" }).stderr;
      const vendor = info.match(/^TeamIdentifier=(\w+)$/m)?.[1];
      if (vendor && vendor !== team && /flags=\S*runtime/.test(info) && /^Timestamp=/m.test(info)) {
        signed.kept.push(`${basename(dirname(path))}/${basename(path)} (${vendor})`);
        continue;
      }
    }
    for (;;) {
      const args = ["--force", "--sign", identity];
      if (distribution) args.push("--options", "runtime", timestamp ? "--timestamp" : "--timestamp=none");
      if (roles.has(path)) args.push("--entitlements", join(entitlements, `${roles.get(path)}.plist`));
      const result = spawnSync("codesign", [...args, path], { encoding: "utf8" });
      if (result.status === 0) break;
      if (!timestamp || !/timestamp/i.test(result.stderr)) throw new Error(`codesign ${path}\n${result.stderr}`);
      console.warn("bundle: no timestamp service (offline?): signed without secure timestamps, which the notary requires");
      timestamp = false;
    }
    signed.ours++;
  }
  removeHeld(entitlementsHeld, "the entitlements folder this run made");
  return { identity, team, timestamp, ...signed };
}

function verify() {
  run("codesign", ["--verify", "--deep", "--strict", "--verbose", APP]);
  // Gatekeeper's judgement: "rejected (Unnotarized Developer ID)" until the notary has seen it.
  const gatekeeper = spawnSync("spctl", ["-a", "-t", "exec", "-vv", APP], { encoding: "utf8" });
  return (gatekeeper.stdout + gatekeeper.stderr).trim();
}

/** The release archive's name: given only once every check has held (Sol's eighth reading). */
const released = (stamp) => join(OUT, `${NAME.replaceAll(" ", "-")}-${stamp.name}.zip`);

/**
 * What this script made in out/, each by its identity (and an archive by its SHA-256 too), in
 * out/.bundle-made.json (Sol's ninth reading): how it knows the app or an archive at a name is its
 * own. It replaces only that; anything else at the name is refused with the reason, never removed.
 */
const MADE = join(OUT, ".bundle-made.json");
const LEDGER = "scripts/shell/bundle.mjs";
const identityShape = (entry) => !!entry && typeof entry.dev === "string" && typeof entry.ino === "string" && /^\d+$/.test(entry.dev) && /^\d+$/.test(entry.ino);
/**
 * The ledger as this script wrote it, or none when there is no file; a file that is not this
 * script's ledger (another tool's, damaged) is REFUSED with the reason, never read as empty
 * (Sol's tenth reading).
 */
const made = () => {
  let text;
  try {
    text = readFileSync(MADE, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { "made by": LEDGER, app: null, archives: {} };
    throw error;
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    record = undefined;
  }
  const valid = record && record["made by"] === LEDGER && (record.app === null || identityShape(record.app)) && record.archives && typeof record.archives === "object" && Object.values(record.archives).every((a) => identityShape(a) && /^[0-9a-f]{64}$/.test(a.sha256 ?? ""));
  if (!valid) throw new Error(`${relative(process.cwd(), MADE)} is not this script's ledger: it is left as it is, and nothing in out/ is replaced; move it away to bundle`);
  return record;
};
/** The ledger changed: created exclusively when there is none (a name taken fails), else replaced only after it validated. */
const remember = (change) => {
  const before = made();
  const next = { ...before, ...change(before), "made by": LEDGER };
  const temporary = `${MADE}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, JSON.stringify(next, null, 2) + "\n", { flag: "wx" });
  if (present(MADE)) renameSync(temporary, MADE);
  else publishExclusive(hold(temporary), MADE);
};
const recorded = (held) => ({ dev: String(held.dev), ino: String(held.ino) });
const asHeld = (path, entry) => (entry ? { path, dev: BigInt(entry.dev), ino: BigInt(entry.ino) } : undefined);
const present = (path) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};
const sha256Of = (file) => execFileSync("shasum", ["-a", "256", file], { encoding: "utf8" }).split(" ")[0];

/** An app this script made last at out/Cadrega 3.app goes (by its recorded identity); anything else there is refused. Then this run's, made exclusively and recorded. */
function makeApp() {
  if (present(APP)) {
    const earlier = asHeld(APP, made().app);
    if (!earlier || !removeHeld(earlier, "the app this script made last"))
      throw new Error(`${relative(process.cwd(), APP)} is not the app this script made last (${relative(process.cwd(), MADE)}): it is left as it is; move it away to bundle`);
  }
  mkdirSync(APP);
  appHeld = hold(APP);
  remember(() => ({ app: recorded(appHeld) }));
}
/** The app this run made, held from its making to its notarization. */
let appHeld;

/**
 * The app as it is handed out: zipped as the Finder and AirDrop keep it, links and all, in a staging
 * folder made exclusively for this run inside out/ (a random name) and held, as
 * `<name>.unchecked.zip`; checked there; published only after (`publish`).
 */
function zip(stamp) {
  const stage = mkdtempSync(join(OUT, ".staging-"));
  const staged = hold(stage);
  const file = join(stage, `${NAME.replaceAll(" ", "-")}-${stamp.name}.unchecked.zip`);
  run("ditto", ["-c", "-k", "--keepParent", APP, file]);
  const archive = hold(file);
  const sha = sha256Of(file);
  const bytes = Number(execFileSync("stat", ["-f", "%z", file], { encoding: "utf8" }).trim());
  return { file, sha, bytes, staged, archive };
}

/**
 * The staged archive published at `name` in out/ (the release name once every check has held; the
 * `.unchecked.zip` name without the check). An earlier archive there goes only if it is a regular
 * file that is the very archive this script published (its identity and SHA-256 recorded in
 * out/.bundle-made.json); anything else at the name is refused with the reason and never removed,
 * and the staged archive stays where it is. Then the staging folder, empty, goes.
 */
function publish(zipped, name) {
  const target = join(OUT, name);
  // The bytes published are the bytes checked (Sol's tenth reading): the staging folder, the
  // archive in it and its digest, verified again right before.
  if (!stillHeld(zipped.staged) || !stillHeld(zipped.archive) || sha256Of(zipped.file) !== zipped.sha)
    throw new Error(`${relative(process.cwd(), zipped.file)} is no longer the checked archive in this run's staging folder: nothing is published`);
  if (present(target)) {
    const entry = made().archives[name];
    const earlier = asHeld(target, entry);
    const ours = earlier && lstatSync(target).isFile() && stillHeld(earlier) && sha256Of(target) === entry.sha256;
    if (!ours || !removeHeld(earlier, "an archive this script published"))
      throw new Error(`${relative(process.cwd(), target)} is not an archive this script published (${relative(process.cwd(), MADE)}): it is left as it is; the checked archive stays at ${relative(process.cwd(), zipped.file)}`);
  }
  // Put at its name by a primitive that fails if the name is taken, then what is there verified.
  const published = publishExclusive(zipped.archive, target);
  if (sha256Of(target) !== zipped.sha) throw new Error(`${relative(process.cwd(), target)} does not hold the bytes that were checked`);
  remember((earlier) => ({ archives: { ...earlier.archives, [name]: { ...recorded(published), sha256: zipped.sha } } }));
  removeHeld(zipped.staged, "this run's staging folder");
  return { ...zipped, file: target, held: published };
}

if (import.meta.main) {
  if (process.platform !== "darwin") throw new Error(`${NAME}.app is built on macOS`);
  // What goes in, from one version; the build (when it runs) before anything of dist is read.
  const from = sourcesFor({ root: process.cwd(), dist: argument("--dist"), noBuild: process.argv.includes("--no-build"), git, build, preparedElectron });
  const stamp = version(from);
  mkdirSync(OUT, { recursive: true });
  // An earlier run's staging, interrupted: its own, left as it is, and said.
  for (const entry of readdirSync(OUT)) if (entry.startsWith(".staging-")) console.warn(`bundle: ${relative(process.cwd(), join(OUT, entry))} is an earlier run's staging, left as it is`);
  makeApp();
  const { roles, minimum } = assembleHelper(stamp, from);
  assembleShell(minimum, stamp, from);
  const dependencies = assembleApp(from, stamp);
  checkLinks(APP);
  // Every program in the bundle can be run (a package manager may have taken its execute bits:
  // node-pty's spawn-helper), set here, in the bundle's copy, before it is signed: the app never
  // changes its own files.
  const madeRunnable = unrunnable(APP);
  for (const file of madeRunnable) chmodSync(join(APP, file), statSync(join(APP, file)).mode | 0o111);
  const system = minimumSystem(minimum);
  const signed = sign(roles);
  const gatekeeper = verify();
  const size = execFileSync("du", ["-sh", APP], { encoding: "utf8" }).split("\t")[0];
  const shown = relative(process.cwd(), APP);
  const by = signed.identity === "-" ? "ad hoc" : `${signed.identity}${signed.timestamp ? "" : ", without secure timestamps"}`;
  const checking = process.argv.includes("--check") || notarizing !== undefined;
  const zipped = process.argv.includes("--zip") || checking ? zip(stamp) : null;
  const archive = zipped ? relative(process.cwd(), zipped.file) : `out/${NAME.replaceAll(" ", "-")}-${stamp.name}.zip`;
  console.log(`
${shown} (${size}), version ${stamp.name} (${stamp.marketing}, build ${stamp.build}), signed by ${by}
  app from ${from.installed ? `the installed version ${from.installed.versione}` : "this repository's dist"}: ${Object.keys(from.manifest.files).length} files of dist by ${from.manifest.from}; ${dependencies} packages; shell from ${stamp.shell}; Electron ${from.electron ? "of that version" : "of this repository"}${from.manifest.left.length ? `
  left out of dist, made by no build of that commit: ${from.manifest.left.join(", ")}` : ""}
  opens on macOS ${system.minimum} and later (asked by ${system.by})
  ${signed.ours} pieces of code signed inside out; kept their makers' signatures: ${signed.kept.join(", ") || "none"}${madeRunnable.length ? `
  made runnable (their execute bits were missing): ${madeRunnable.map((f) => relative(APP, join(APP, f)).split("/node_modules/").at(-1)).join(", ")}` : ""}
  Gatekeeper: ${gatekeeper.replace(/\n/g, "; ")}${zipped ? `
  ${archive}: ${zipped.bytes} bytes, sha256 ${zipped.sha}` : ""}

Notarizing uses the team's Apple account, through a notarytool Keychain profile stored once
(xcrun notarytool store-credentials <profile> --apple-id <Apple ID> --team-id ${signed.team ?? "<team>"}).
Then the same command with --notarize <profile> does the rest after the checks: submits, waits,
staples the app, makes the archive again from it and verifies the unpacked copy.`);

  if (checking) {
    const args = [fileURLToPath(new URL("./bundle-check.mjs", import.meta.url)), zipped.file];
    if (from.installed) args.push("--dist", argument("--dist"));
    if (argument("--os")) args.push("--os", argument("--os"));
    if (argument("--pictures")) args.push("--pictures", argument("--pictures"));
    if (process.argv.includes("--keep")) args.push("--keep");
    const checked = spawnSync(process.execPath, args, { stdio: "inherit" });
    if (checked.status !== 0) {
      removeHeld(zipped.staged, "this run's staging folder");
      console.error(`\nbundle: the check of ${relative(process.cwd(), zipped.file)} failed: that archive is removed with its staging folder, and none is left`);
      process.exit(1);
    }
  }
  // Every check held (or none was asked, and the archive keeps its `.unchecked.zip` name): now, and only
  // now, it is published.
  if (zipped) {
    try {
      Object.assign(zipped, publish(zipped, checking ? basename(released(stamp)) : basename(zipped.file)));
    } catch (error) {
      console.error(`\nbundle: ${error.message}`);
      process.exit(1);
    }
    console.log(`\nbundle: ${checking ? "every check held" : "not checked"}: ${relative(process.cwd(), zipped.file)}: ${zipped.bytes} bytes, sha256 ${zipped.sha}`);
  }

  // The last, optional step: only after every check has held (docs/shell.md, "The app bundle").
  if (notarizing !== undefined) {
    const unpack = mkdtempSync(join(tmpdir(), "cadrega-notarized-"));
    const unpackHeld = hold(unpack);
    const run = (command, args) => spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 26 });
    console.log(`\nbundle: submitting ${relative(process.cwd(), zipped.file)} to Apple's notary service under the profile ${notarizing}, and waiting`);
    try {
      // The app held since it was made: stapled and archived again only while it is that very app;
      // the final archive recorded, so the next build of this version knows it as its own.
      const done = notarize({ zip: zipped.file, app: APP, profile: notarizing, run, unpack, held: zipped.held, appHeld, published: (final) => remember((earlier) => ({ archives: { ...earlier.archives, [basename(zipped.file)]: { ...recorded(final), sha256: sha256Of(final.path) } } })) });
      console.log(`
  Notarized (${done.id}), stapled, archived again from the stapled app, and the unpacked copy accepted:
    ${done.gatekeeper.replace(/\n/g, "; ")}
    ${relative(process.cwd(), done.zip)}: ${done.bytes} bytes, sha256 ${done.sha256}`);
    } catch (error) {
      console.error(`\nbundle: notarizing failed: ${error.message}`);
      process.exitCode = 1;
    } finally {
      removeHeld(unpackHeld, "the folder this run unpacked into");
    }
  }
}
