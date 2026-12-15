// What bundle.mjs and bundle-check.mjs decide, each in one place, apart from the processes
// they run (docs/shell.md, "The app bundle"). Every piece here takes what it reads as
// arguments where it can, so scripts/shell/bundle.test.mjs proves it on fixtures.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { hold, publishExclusive, removeHeld, stillHeld } from "../../packages/shared/src/held.ts";

export const bundleNotices = ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"];

export function copyBundleNotices(root, app) {
  for (const file of bundleNotices) {
    const source = join(root, file);
    const info = lstatSync(source);
    if (!info.isFile() || !info.size) throw new Error(file + " must be a non-empty file");
    copyFileSync(source, join(app, "Contents/Resources", file));
  }
}

export function bundleEnvironment(args, env) {
  return {
    CADREGA_NATIVE_TIMELINE: "1",
    CADREGA_NATIVE_COMPOSER: env.CADREGA_NATIVE_COMPOSER === "1" ? "1" : "0",
    ...(args.includes("--demo") ? { CADREGA_DEMO: "1" } : {}),
  };
}

/**
 * The app's name: one path component of plain characters (letters, digits, spaces, `.`,
 * `-`, `_`), not starting with a dot, at most 64 of them. Anything else is refused before
 * a path is made of it: a name holding `/` or `..` would take the bundle's folder, and the
 * removal of the previous one, outside `out`.
 */
export function validName(name) {
  if (typeof name !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(name) || name.includes("..") || name !== name.trim())
    throw new Error(`--name ${JSON.stringify(name)}: one plain name is asked (letters, digits, spaces, . - _)`);
  return name;
}

/**
 * The one way the two scripts remove anything recursively: only something that lies inside
 * `within` (its parent resolved, links followed, and never `within` itself), the thing itself
 * never followed when it is a link. Anything else is refused before a byte is removed.
 */
export function removeInside(target, within) {
  const root = realpathSync(resolve(within));
  const parent = realpathSync(dirname(resolve(target)));
  const path = join(parent, basename(resolve(target)));
  if (path === root || !(parent === root || parent.startsWith(root + sep)) || basename(path) === "..")
    throw new Error(`refused to remove ${target}: not inside ${within}`);
  if (!existsSync(path) && !isLink(path)) return;
  rmSync(path, { recursive: true, force: true });
}

/**
 * Localizations kept inside Electron's macOS helper bundle (bundle.mjs `assembleHelper`):
 * English, Base (if present) and Italian. Every other `.lproj` folder is removed from the
 * helper's copy before signing (~47 MB saved). Nothing is removed outside `folder`.
 */
export const keptLocales = new Set(["en.lproj", "Base.lproj", "it.lproj"]);

export function pruneLocales(folder, keep = keptLocales) {
  const removed = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (entry.name.endsWith(".lproj")) {
        if (!keep.has(entry.name)) {
          removeInside(path, folder);
          removed.push(relative(folder, path));
        }
      } else {
        walk(path);
      }
    }
  };
  walk(folder);
  return removed;
}

/**
 * RUSTFLAGS for a release `cadrega-shell` build (bundle.mjs `build`): remaps the builder's
 * home, Cargo/Rustup directories and repository root so no local user path lands in the
 * released binary. Broadest prefix first so rustc's last-match-wins keeps specific prefixes
 * (`/cargo`, `/rustup`, `/cadrega`) ahead of the `/home` fallback.
 */
export function shellRustflags(root, env = process.env, home = env.HOME) {
  const flags = [];
  if (env.RUSTFLAGS?.trim()) flags.push(env.RUSTFLAGS.trim());
  const add = (from, to) => {
    if (!from) return;
    const flag = `--remap-path-prefix=${from}=${to}`;
    if (!flags.includes(flag)) flags.push(flag);
  };
  const resolvedRoot = existsSync(root) ? realpathSync(root) : resolve(root);
  const resolvedHome = home && existsSync(home) ? realpathSync(home) : home;
  const cargoHome = env.CARGO_HOME || (home ? join(home, ".cargo") : undefined);
  const rustupHome = env.RUSTUP_HOME || (home ? join(home, ".rustup") : undefined);
  add(home, "/home");
  if (resolvedHome && resolvedHome !== home) add(resolvedHome, "/home");
  add(cargoHome, "/cargo");
  add(rustupHome, "/rustup");
  add(resolve(root), "/cadrega");
  if (resolvedRoot !== resolve(root)) add(resolvedRoot, "/cadrega");
  return flags.join(" ");
}

const noticeFile = /^(?:licen[cs]e|notice|copying|copyright|third[_-]?party[_-]?notices?)(?:[.-].*)?$/i;

/**
 * What of the app's dependencies never runs on this Mac (bundle.mjs `copyDependencies`, on its
 * own copy): native payloads for other systems (half the dependencies' weight: onnxruntime's
 * Linux and Windows builds, node-pty's prebuilds), pnpm's .bin shims, which name this machine's
 * paths and are never run from the app, node-pty's Windows sources (`deps/winpty`,
 * `third_party/conpty`: its loader, lib/utils.js `loadNativeModule`, reads only `build/` and
 * `prebuilds/<platform>-<arch>`), duplicate `esbuild/bin/esbuild` when `@esbuild/darwin-<arch>`
 * holds the same binary (esbuild's Node API loads `@esbuild/<os>-<arch>/bin/esbuild`), TypeScript
 * declarations (`.d.ts`/`.d.mts`/`.d.cts`), sourcemaps (`.map`), non-license `.md` docs, and
 * `zod/src` (TypeScript sources only). And a library shipped twice under its two names, byte for
 * byte (onnxruntime's `libonnxruntime.1.31.1.dylib` and `libonnxruntime.1.dylib`, the one its
 * binding loads): the longer name becomes a relative link to the shorter, which stays the file
 * that is signed and loaded (a link inside the bundle is what codesign and `linkProblems` accept).
 * Nothing is removed outside `folder` (`removeInside`). Says what it removed and what it linked.
 */
export function pruneDependencies(folder, arch = process.arch) {
  const host = arch === "arm64" ? "arm64" : "x64";
  const other = new RegExp(`^(linux|win32|freebsd|openbsd|android|sunos|aix)\\b|^darwin-(?!${host}\\b|universal\\b)`);
  const removed = [];
  const linked = [];
  const remove = (path) => {
    removeInside(path, folder);
    removed.push(relative(folder, path));
  };
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        const payload = /^(prebuilds|napi-v\d+)$/.test(basename(dir)) && other.test(entry.name);
        const windowsSources = basename(dir) === "node-pty" && basename(dirname(dir)) === "node_modules" && (entry.name === "deps" || entry.name === "third_party");
        const zodSources = basename(dir) === "zod" && basename(dirname(dir)) === "node_modules" && entry.name === "src";
        if (payload || windowsSources || zodSources || entry.name === ".bin") {
          remove(path);
          continue;
        }
        if (basename(dir) === "esbuild" && basename(dirname(dir)) === "node_modules" && entry.name === "bin") {
          const duplicate = join(path, "esbuild");
          const platform = join(dirname(dir), "@esbuild", `darwin-${host}`, "bin/esbuild");
          if (lstatSync(duplicate, { throwIfNoEntry: false })?.isFile() && statSync(platform, { throwIfNoEntry: false })?.isFile() && sameBytes(duplicate, platform)) {
            const items = readdirSync(path);
            remove(items.length === 1 && items[0] === "esbuild" ? path : duplicate);
            continue;
          }
        }
        walk(path);
      } else if (
        /\.(dll|exe|pdb)$/i.test(entry.name) ||
        (entry.name.endsWith(".node") && other.test(entry.name)) ||
        /\.d\.[cm]?ts$/i.test(entry.name) ||
        entry.name.endsWith(".map") ||
        (/\.md$/i.test(entry.name) && !noticeFile.test(entry.name))
      ) {
        remove(path);
      }
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const versioned = entry.isFile() && entry.name.match(/^(lib[^/]+?)\.(\d+)(?:\.\d+)+\.dylib$/);
      if (!versioned) continue;
      const short = `${versioned[1]}.${versioned[2]}.dylib`;
      const path = join(dir, entry.name);
      const kept = join(dir, short);
      if (!lstatSync(kept, { throwIfNoEntry: false })?.isFile() || !sameBytes(path, kept)) continue;
      removeInside(path, folder);
      symlinkSync(short, path);
      linked.push(`${relative(folder, path)} → ${short}`);
    }
  };
  walk(folder);
  return { removed, linked };
}

/** Whether two files hold the same bytes (their sizes first, then a megabyte at a time). */
export function sameBytes(a, b) {
  const size = statSync(a).size;
  if (size !== statSync(b).size) return false;
  let x;
  let y;
  try {
    x = openSync(a, "r");
    y = openSync(b, "r");
    const [left, right] = [Buffer.alloc(1 << 20), Buffer.alloc(1 << 20)];
    for (let at = 0; at < size; ) {
      const n = readSync(x, left, 0, left.length, at);
      if (n <= 0 || readSync(y, right, 0, n, at) !== n || !left.subarray(0, n).equals(right.subarray(0, n))) return false;
      at += n;
    }
    return true;
  } finally {
    // The first is closed even when the second could not be opened.
    if (x !== undefined) closeSync(x);
    if (y !== undefined) closeSync(y);
  }
}

const isLink = (path) => {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
};

/** Every file under a folder (links left out), relative to it, sorted. */
export function filesIn(folder) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(path);
      else out.push(relative(folder, path));
    }
  };
  if (existsSync(folder)) walk(folder);
  return out.sort();
}

/**
 * The manifest of a dist: what its build made, written by the build (dist/build-manifest.json,
 * scripts/build-manifest.mjs), by path and SHA-256. Without one the dist is refused: a version
 * is bundled only when its own build said what it made. Every path must be a real file inside
 * dist (no `..`, no link at any of its components): what the bundle copies is what the build
 * wrote there. The digests are checked once, where the files land (`copyVerified`). What dist
 * holds besides is left out, by name.
 */
export function distManifest(dist) {
  const written = join(dist, "build-manifest.json");
  if (!existsSync(written)) throw new Error(`${dist}: its build wrote no manifest (build-manifest.json): build it with a scripts/build.mjs that writes one, and install that`);
  const manifest = JSON.parse(readFileSync(written, "utf8"));
  const entries = Object.entries(manifest?.files ?? {});
  if (!entries.length) throw new Error(`${written}: no files`);
  const root = realpathSync(dist);
  for (const [file, digest] of entries) {
    if (!/^[0-9a-f]{64}$/.test(String(digest)) || isAbsolute(file) || file.split("/").some((part) => part === ".." || part === "." || part === "") || file === "build-manifest.json")
      throw new Error(`${written}: ${file} is not a file of dist with a SHA-256`);
    const path = join(root, file);
    let real;
    try {
      real = realpathSync(path);
    } catch {
      throw new Error(`${dist}: ${file}, which its manifest names, is not there`);
    }
    if (real !== path || !lstatSync(path).isFile()) throw new Error(`${dist}: ${file} is not a file of dist itself (a link leads out at one of its parts)`);
  }
  const listed = new Set(entries.map(([f]) => f));
  // Source maps stay in dist/ for local development and never enter the macOS .app bundle.
  const bundled = entries.filter(([f]) => !f.endsWith(".map"));
  if (!bundled.length) throw new Error(`${written}: no runtime files after excluding sourcemaps`);
  return {
    from: "dist/build-manifest.json (written by the build)",
    files: Object.fromEntries(bundled.sort(([a], [b]) => (a < b ? -1 : 1))),
    left: filesIn(dist).filter((f) => !listed.has(f) && f !== "build-manifest.json"),
  };
}

/**
 * The manifest's files copied (APFS clones) from a dist into the bundle's, and verified THERE,
 * where they will be signed: each copied file's SHA-256 must be the manifest's, or nothing goes
 * on. One verification, at the destination, after the copy and before the first signature.
 */
export function copyVerified(manifest, from, to) {
  for (const [file, digest] of Object.entries(manifest.files)) {
    const target = join(to, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(from, file), target, constants.COPYFILE_FICLONE);
    if (sha256(target) !== digest) throw new Error(`${file}: the bytes copied into the bundle are not the ones its build wrote (its digest is not the manifest's)`);
  }
  return Object.keys(manifest.files).length;
}

/**
 * A Mach-O file's type (2 an executable, 6 a library, 8 a loadable bundle…), the first
 * architecture's for a universal one; null for any other file.
 */
export function machOType(path) {
  const fd = openSync(path, "r");
  try {
    const typeAt = (offset) => {
      const head = Buffer.alloc(16);
      if (readSync(fd, head, 0, 16, offset) < 16) return null;
      const magic = head.readUInt32BE(0);
      if (magic === 0xcffaedfe || magic === 0xcefaedfe) return head.readUInt32LE(12);
      if (magic === 0xfeedfacf || magic === 0xfeedface) return head.readUInt32BE(12);
      return undefined;
    };
    const plain = typeAt(0);
    if (plain !== undefined) return plain;
    const fat = Buffer.alloc(24);
    if (readSync(fd, fat, 0, 24, 0) < 24) return null;
    // A universal binary (its next word a count of architectures, not a Java class's version):
    // the first architecture's header, at the offset its entry gives.
    if (fat.readUInt32BE(0) !== 0xcafebabe || fat.readUInt32BE(4) === 0 || fat.readUInt32BE(4) >= 45) return null;
    return typeAt(fat.readUInt32BE(16)) ?? null;
  } finally {
    closeSync(fd);
  }
}

/**
 * The programs in a folder that cannot be run: every Mach-O executable without its execute
 * bits (a package manager may strip them: pnpm leaves node-pty's spawn-helper 0644, and a
 * terminal then fails to start). Paths relative to the folder.
 */
export function unrunnable(folder) {
  return filesIn(folder).filter((file) => machOType(join(folder, file)) === 2 && (statSync(join(folder, file)).mode & 0o111) !== 0o111);
}

export const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

/**
 * The links in a folder that make a bundle depend on where it lies: an absolute one (it
 * points into this Mac's folders, and at nothing once the bundle is copied), one whose
 * target leaves the folder, and one whose target is not there.
 */
export function linkProblems(root) {
  const problems = [];
  const top = realpathSync(root);
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(path);
        const to = resolve(dir, target);
        if (isAbsolute(target)) problems.push({ path, kind: "absolute", target });
        else if (!(to === top || to.startsWith(top + sep))) problems.push({ path, kind: "leaves", target });
        else if (!existsSync(to)) problems.push({ path, kind: "dangling", target });
      } else if (entry.isDirectory()) walk(path);
    }
  };
  walk(top);
  return problems;
}

/** A path otool and nm read as it is: a name ending in ")" is "archive(member)" to them. */
export function plainPath(file, scratch) {
  if (!file.includes("(")) return file;
  const link = join(scratch, createHash("sha1").update(file).digest("hex"));
  if (!existsSync(link)) execFileSync("ln", ["-s", file, link]);
  return link;
}

/**
 * A Mach-O's load commands that name libraries and search paths (every architecture):
 * `otool -l` read for LC_LOAD_DYLIB, LC_LOAD_WEAK_DYLIB, LC_REEXPORT_DYLIB, LC_LOAD_UPWARD_DYLIB
 * and LC_RPATH.
 */
export function loadCommands(otoolL) {
  const loads = [];
  const rpaths = [];
  for (const command of otoolL.split(/\nLoad command \d+\n/).slice(1)) {
    const kind = command.match(/^\s*cmd (\S+)/m)?.[1];
    if (kind === "LC_RPATH") rpaths.push(command.match(/^\s*path (.*) \(offset \d+\)$/m)?.[1]);
    else if (/^LC_(LOAD|LOAD_WEAK|REEXPORT|LOAD_UPWARD)_DYLIB$/.test(kind ?? "")) loads.push({ name: command.match(/^\s*name (.*) \(offset \d+\)$/m)?.[1], weak: kind === "LC_LOAD_WEAK_DYLIB" });
  }
  return { loads: loads.filter((l) => l.name), rpaths: [...new Set(rpaths.filter(Boolean))] };
}

/**
 * What a Mach-O asks for that the extracted bundle cannot give: every library it loads must
 * be the system's (/System/Library, /usr/lib) or a file that exists inside the bundle once
 * `@loader_path`, `@executable_path` (the executable of the app the file lies in) and
 * `@rpath` (its own LC_RPATH and that executable's) are resolved. A weak library may be
 * missing. `commands(file)` gives a file's `loadCommands`.
 */
export function loadProblems(file, bundle, commands, exists = existsSync) {
  const problems = [];
  const { loads, rpaths } = commands(file);
  // The app the file lies in (the nearest X.app), and its executables.
  let app = dirname(file);
  while (app.startsWith(bundle) && !app.endsWith(".app")) app = dirname(app);
  const executables = app.endsWith(".app") && exists(join(app, "Contents/MacOS")) ? readdirSync(join(app, "Contents/MacOS")).map((n) => join(app, "Contents/MacOS", n)) : [];
  // `@loader_path` and `@executable_path`, alone (as onnxruntime's LC_RPATH is) or followed by a path.
  const expand = (path, loader) => {
    const anchor = path.match(/^@(loader_path|executable_path)(?:\/(.*))?$/);
    if (!anchor) return [path];
    const rest = anchor[2] ?? "";
    return anchor[1] === "loader_path" ? [join(loader, rest)] : executables.map((e) => join(dirname(e), rest));
  };
  const searched = [
    ...rpaths.flatMap((r) => expand(r, dirname(file))),
    ...executables.flatMap((e) => (e === file ? [] : commands(e).rpaths.flatMap((r) => expand(r, dirname(e))))),
  ];
  const inside = (path) => resolve(path).startsWith(bundle + sep) && exists(resolve(path));
  for (const { name, weak } of loads) {
    if (/^\/(System\/Library|usr\/lib)\//.test(name)) continue;
    let candidates;
    if (name.startsWith("@rpath/")) candidates = searched.map((dir) => join(dir, name.slice(7)));
    else if (/^@(loader_path|executable_path)\//.test(name)) candidates = expand(name, dirname(file));
    else candidates = [];
    if (!candidates.some(inside) && !weak) problems.push(`${relative(bundle, file)} → ${name}${candidates.length ? " (not in the bundle)" : " (outside the system and the bundle)"}`);
  }
  return problems;
}

/**
 * The sockets `lsof -F n` names, and those that are not loopback only: a listener's or a
 * bound socket's address must be a loopback one (127.0.0.0/8, ::1), so a wildcard (`*`) fails;
 * a connection's two ends both. `status` is lsof's: 0, or 1 when some process had nothing to
 * list; any other, or an error said, makes the answer unknown, which is no pass.
 */
export function socketProblems({ status, stdout, stderr }) {
  if (![0, 1].includes(status) || /lsof: (?!WARNING: can't stat\(\) )/.test(stderr ?? "")) return { known: false, sockets: [], away: [`lsof did not answer (status ${status}): ${String(stderr).trim().slice(0, 160)}`] };
  const sockets = String(stdout).split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1));
  const loopback = (end) => /^(127\.\d+\.\d+\.\d+|\[::1\]|::1):(\d+|\*)$/.test(end);
  const away = sockets.filter((name) => !name.split("->").every(loopback));
  return { known: true, sockets, away };
}

/**
 * The version a commit gives, the same on any Mac and in any time zone: CFBundleVersion is
 * the number of commits that lead to it (a later commit on the main line has a higher one),
 * the readable name the commit's own time in UTC and its hash. A history that counts fewer
 * commits than there are (a shallow clone, grafts, replaced commits) is refused, with why:
 * the number would differ from the same commit's elsewhere. `git(...args)` runs git.
 */
export function commitVersion(git, commit, packageVersion, changes = 0) {
  if (git("rev-parse", "--is-shallow-repository") === "true") throw new Error("the repository is a shallow clone: it counts fewer commits than there are, so the build number would differ from the same commit's elsewhere (git fetch --unshallow)");
  const grafts = git("rev-parse", "--git-path", "info/grafts");
  if (existsSync(resolve(git("rev-parse", "--show-toplevel"), grafts)) || existsSync(grafts)) throw new Error("the repository has grafts: its history is not the commits' own, so the build number would differ");
  if (git("for-each-ref", "--count=1", "refs/replace/")) throw new Error("the repository replaces commits (refs/replace): its history is not the commits' own, so the build number would differ");
  const short = commit.slice(0, 8);
  const date = new Date(Number(git("show", "-s", "--format=%ct", commit)) * 1000);
  const utc = date.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return {
    commit,
    short,
    name: `${utc}-${short}${changes ? "-modificato" : ""}`,
    marketing: `${packageVersion}+${short}`,
    build: String(Number(git("rev-list", "--count", commit))),
    utc: date.toISOString(),
  };
}

/**
 * What in the working tree is changed and not committed, of what goes into the bundle: any
 * tracked file but the docs (the bundled notices count as inputs), and untracked files where the shell is built from
 * when it is built here. `status` is `git status --porcelain=v1 --untracked-files=all`.
 */
export function uncommitted(status, shellBuiltHere) {
  return status
    .split("\n")
    .filter(Boolean)
    .map((line) => ({ code: line.slice(0, 2), file: line.slice(3).replace(/^.* -> /, "") }))
    .filter(({ code, file }) => {
      if (bundleNotices.includes(file)) return true;
      if (code === "??") return shellBuiltHere && /^(apps\/shell|crates|vendor)\//.test(file);
      return !/^docs\//.test(file) && !file.endsWith(".md");
    })
    .map(({ file }) => file);
}

/** Runs a command and gives its result without throwing (status, stdout, stderr). */
export const quietly = (command, args, options = {}) => spawnSync(command, args, { encoding: "utf8", maxBuffer: 1 << 28, ...options });

/**
 * What the bundle is made of, from one version, and in the order it can be known: without
 * `dist`, the build runs first (unless `noBuild`) and the manifest is that build's; with it
 * (a version the developer's layout installed), that version's dist, node_modules and
 * Electron, its shell too when nothing the shell is built from changed since its commit
 * (else the shell is built here first), refused when what dist is built from changed since
 * its commit, when its build wrote no manifest, when
 * anything that goes in is changed and not committed, when it was installed with changes or
 * has another package.json. `git(...args)` runs git in `root`; `build({ app, shell })` builds;
 * `preparedElectron(folder)` gives a version's Electron as it was prepared there.
 */
export function sourcesFor({ root, dist, noBuild = false, git, build, preparedElectron }) {
  if (!dist) {
    if (!noBuild) build({ app: true, shell: true });
    const folder = join(root, "dist");
    if (!existsSync(folder)) throw new Error(`${folder}: nothing built (run without --no-build)`);
    const manifest = distManifest(folder);
    return { dist: folder, modules: join(root, "node_modules"), shell: null, installed: null, manifest, electron: null };
  }
  // Its real folder (versioni/corrente is a link): the store's links are read from there.
  const folder = realpathSync(resolve(dist));
  const installed = JSON.parse(readFileSync(join(folder, "versione.json"), "utf8"));
  if (installed["modifiche non salvate"] !== 0) throw new Error(`${folder} was installed with changes not committed`);
  if (readFileSync(join(folder, "package.json"), "utf8") !== readFileSync(join(root, "package.json"), "utf8")) throw new Error(`${folder}/package.json is not this repository's`);
  // These check scripts are run from the checkout. None is an input to dist or node_modules.
  const checkFiles = new Set([
    "scripts/check-anchor.mjs",
    "scripts/check-audit.mjs",
    "scripts/check-audit-evidence.mjs",
    "scripts/check-audit-evidence.test.mjs",
    "scripts/check-observer.swift",
    "scripts/check-processes.test.mjs",
    "scripts/check-shell.mjs",
    "scripts/check-shell-allowlist.json",
    "scripts/check-supervisor-fixture.mjs",
    "scripts/check-target.mjs",
  ]);
  const changed = git("diff", "--name-only", installed.commit, "HEAD").split("\n").filter(Boolean);
  const inputs = changed.filter((file) => bundleNotices.includes(file) || (!checkFiles.has(file) && !/^(apps\/shell\/|docs\/|scripts\/shell\/)|\.md$/.test(file)));
  if (inputs.length) throw new Error(`what dist is built from changed since ${installed.commit.slice(0, 8)}:\n  ${inputs.join("\n  ")}`);
  // Its shell too, when nothing it is built from changed since: the whole build is then that version's.
  const shellChanged = changed.filter((file) => /^(apps\/shell\/|crates\/|vendor\/|Cargo\.(toml|lock)$|\.cargo\/|rust-toolchain)/.test(file));
  const shell = shellChanged.length === 0 && existsSync(join(folder, "cadrega-shell")) ? join(folder, "cadrega-shell") : null;
  // Nothing changed and not committed of what goes into the bundle: the bundle is of commits only.
  const dirty = uncommitted(git("status", "--porcelain=v1", "--untracked-files=all"), !shell);
  if (dirty.length) throw new Error(`changed and not committed, of what goes into the bundle:\n  ${dirty.join("\n  ")}`);
  if (!noBuild && !shell) build({ app: false, shell: true });
  const manifest = distManifest(join(folder, "dist"));
  return { dist: join(folder, "dist"), modules: join(folder, "node_modules"), shell, installed: { versione: basename(folder), ...installed }, manifest, electron: preparedElectron(folder) };
}

/** A notarytool Keychain profile's name, as `--notarize` takes it: one plain word, or a refusal. */
export function notaryProfile(name) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name ?? "")) throw new Error(`--notarize ${JSON.stringify(name ?? null)}: the name of a notarytool Keychain profile is asked`);
  return name;
}

/** notarytool's answer: the whole JSON document it printed (compact or over several lines), or nothing. */
export function notaryAnswer(stdout) {
  const text = String(stdout ?? "").trim();
  try {
    return JSON.parse(text);
  } catch {
    // Lines it printed before the document (its progress), then the document whole.
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end < start) return {};
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      return {};
    }
  }
}

/**
 * The last, optional step (`--notarize <keychain profile>`), after every check has held: the
 * archive submitted to Apple's notary service under the profile, waited for; anything but
 * Accepted fails, with the submission's log; the ticket stapled to the APP, a new archive made
 * from the stapled app BESIDE the checked one, unpacked into a folder of its own where `stapler
 * validate` and `spctl -a -t exec -vv` must pass; the new archive's identity and digest are taken
 * before it is unpacked and checked again before the checked archive is touched; only then does it
 * take the checked archive's place. Until then, and when anything fails, the checked archive stays
 * as it was.
 * `run(command, args)` runs a program and gives { status, stdout, stderr }; `unpack` is a fresh
 * folder. Returns the final archive's path, size and SHA-256.
 */
export function notarize({ zip, app, profile, run, unpack, held, appHeld, published }) {
  notaryProfile(profile);
  // The archive to replace at the end: the one given, as it is now, unless the caller held it earlier.
  const given = held ?? hold(zip);
  const must = (what, result) => {
    if (result.status !== 0) throw new Error(`${what} failed (status ${result.status}): ${String(result.stderr || result.stdout).trim().slice(0, 600)}`);
    return result;
  };
  const submitted = run("xcrun", ["notarytool", "submit", zip, "--keychain-profile", profile, "--wait", "--output-format", "json"]);
  const answer = notaryAnswer(submitted.stdout);
  if (answer.status !== "Accepted") {
    const log = answer.id ? run("xcrun", ["notarytool", "log", answer.id, "--keychain-profile", profile]) : { stdout: "" };
    throw new Error(`the notary answered ${answer.status ?? `nothing readable (status ${submitted.status})`}${answer.id ? ` for ${answer.id}` : ""}: ${String(answer.message ?? submitted.stderr ?? "").trim()}\n${String(log.stdout).trim().slice(0, 4000)}`);
  }
  // The notary's wait is Apple's, not ours: the app is checked after it, before it is stapled and
  // before it is archived again; a different app at its path is refused (Sol's tenth reading).
  const sameApp = (when) => {
    if (appHeld && !stillHeld(appHeld)) throw new Error(`${app} is no longer the app this run built and checked: it is not ${when}`);
  };
  sameApp("stapled");
  must("xcrun stapler staple", run("xcrun", ["stapler", "staple", app]));
  // The new archive in a room made exclusively beside it (a random name), held; nothing at a name it
  // did not make is ever removed (Sol's ninth reading).
  const room = mkdtempSync(join(dirname(zip), ".notarize-"));
  const roomHeld = hold(room);
  const next = join(room, basename(zip));
  try {
    sameApp("archived again");
    must("ditto (the archive again, from the stapled app)", run("ditto", ["-c", "-k", "--keepParent", app, next]));
    // The archive's identity and digest, taken BEFORE it is unpacked for verification (Sol's eleventh
    // reading): what is published at the end must be these very bytes, the ones unpacked and checked.
    const made = hold(next);
    const digest = sha256(next);
    const unchanged = (when) => {
      if (!stillHeld(made) || sha256(next) !== digest) throw new Error(`${next} is no longer the archive that was unpacked and verified: it is not ${when}`);
    };
    must("ditto (the new archive unpacked)", run("ditto", ["-x", "-k", next, unpack]));
    const unpacked = join(unpack, basename(app));
    must("xcrun stapler validate", run("xcrun", ["stapler", "validate", unpacked]));
    const gatekeeper = run("spctl", ["-a", "-t", "exec", "-vv", unpacked]);
    const said = `${gatekeeper.stdout}${gatekeeper.stderr}`;
    if (gatekeeper.status !== 0 || !/accepted/.test(said) || !/Notarized Developer ID/.test(said)) throw new Error(`spctl does not accept the unpacked final archive as notarized: ${said.trim()}`);
    // Verified. Before anything at the release name is touched, the new archive is checked to be still
    // the one unpacked and verified (its identity and its digest); only then is the checked archive
    // displaced, if that is still the archive this run published (removed by the rule), and the new
    // one put at its name by a primitive that fails if the name is taken meanwhile; then recorded.
    unchanged("put in the checked archive's place");
    if (!removeHeld(given, "the archive this run published")) throw new Error(`${zip} is no longer the archive this run published: the notarized one is not put in its place`);
    const final = publishExclusive(made, zip);
    const finalDigest = sha256(zip);
    if (finalDigest !== digest) throw new Error(`${zip} does not hold the bytes that were verified: it is not recorded`);
    published?.(final);
    return { id: answer.id, zip, bytes: statSync(zip).size, sha256: finalDigest, gatekeeper: said.trim() };
  } finally {
    removeHeld(roomHeld, "the room this run made for the notarized archive");
  }
}
