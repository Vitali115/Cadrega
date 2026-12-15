// Validate the signed archive, then run its headless door and checked checkout scenarios.
// Usage: node scripts/shell/bundle-check.mjs <archive.zip> [--dist <build>] [--os <version>]
//        [--sdk <path>] [--keep] [--pictures <folder>]
import { checkFailure, createBundleCheckRoot, createCheckData, createCheckHome, launchShellSync, launchShell } from "../check-shell.mjs";
import { CheckProcesses } from "../check-processes.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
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
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { bundleNotices, distManifest, linkProblems, loadCommands, loadProblems, plainPath, removeInside, sameBytes, socketProblems, unrunnable } from "./bundle-lib.mjs";
import { armedHelper, computerRefusal, packagedComputerLaunch, packagedHeadlessProcesses, psEnvironmentValue } from "./bundle-process-evidence.mjs";
import { checkQuitWithEdits } from "./quit-check.mjs";
import { hold, removeHeld, stillHeld } from "../../packages/shared/src/held.ts";

if (process.versions.electron) {
  console.error("The bundle check requires the checkout's Node, outside Electron.");
  process.exit(79);
}

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
};
const flags = new Set(["--dist", "--os", "--sdk", "--pictures"]);
const archive = resolve(args.find((a, i) => !a.startsWith("--") && !flags.has(args[i - 1])) ?? "");
const installed = option("--dist") ? realpathSync(resolve(option("--dist"))) : null;
const targetOs = option("--os") ?? "26.1";
const sdk = option("--sdk") ?? ["/Library/Developer/CommandLineTools/SDKs/MacOSX15.4.sdk", "/Library/Developer/CommandLineTools/SDKs/MacOSX15.sdk"].find(existsSync);
const keep = args.includes("--keep");
if (!archive.endsWith(".zip") || !existsSync(archive)) throw new Error(`no archive: ${archive}`);

const HOME = homedir();
const REPOSITORY = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const run = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "cadrega-bundle-")));
const unpacked = createBundleCheckRoot();
const unpackedHeld = hold(unpacked);
if (!keep) process.on("exit", () => removeHeld(unpackedHeld, "the bundle extraction this launcher created"));
// This check's own folder, held by its identity: what is in it goes at the end only if its path
// still leads to it (packages/shared/src/held.ts, Sol's ninth reading).
const runHeld = hold(run);
const pictures = resolve(option("--pictures") ?? join(run, "pictures"));
mkdirSync(pictures, { recursive: true });
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${typeof detail === "string" ? detail : JSON.stringify(detail)})` : ""}`);
};
const note = (text) => console.log(`     ${text}`);
const section = (title) => console.log(`\n== ${title}`);
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => String(v).split(".").map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};
const plist = (file) => JSON.parse(execFileSync("plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }));

function isMachO(path) {
  const head = Buffer.alloc(8);
  const fd = openSync(path, "r");
  const read = readSync(fd, head, 0, 8, 0);
  closeSync(fd);
  if (read < 8) return false;
  const magic = head.readUInt32BE(0);
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return true;
  return magic === 0xcafebabe && head.readUInt32BE(4) < 45;
}
/** Every file under a folder (links left out), relative to it. */
function files(folder) {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(path);
      else out.push(relative(folder, path));
    }
  };
  walk(folder);
  return out;
}
/** A path otool and nm read as it is: a name ending in ")" is "archive(member)" to them. */
function plain(file) {
  mkdirSync(join(run, "links"), { recursive: true });
  return plainPath(file, join(run, "links"));
}
/**
 * A Mach-O's code and data, signature apart: the bytes of every section, of the symbol and
 * string tables and of the linker's other tables (fixups, exports, functions' starts…), in
 * the order of the load commands; never LC_CODE_SIGNATURE, which codesign rewrites with the
 * size of __LINKEDIT. A universal file is read slice by slice.
 */
function unsigned(file) {
  const hash = createHash("sha256");
  const slices = [];
  const archs = spawnSync("lipo", ["-archs", plain(file)], { encoding: "utf8" }).stdout.trim().split(/\s+/).filter(Boolean);
  if (archs.length > 1)
    for (const arch of archs) {
      const slice = join(run, "slices", `${createHash("sha1").update(file + arch).digest("hex")}`);
      mkdirSync(dirname(slice), { recursive: true });
      execFileSync("lipo", ["-thin", arch, plain(file), "-output", slice]);
      slices.push(slice);
    }
  else slices.push(file);
  for (const slice of slices) {
    const bytes = readFileSync(slice);
    const commands = execFileSync("otool", ["-l", plain(slice)], { encoding: "utf8", maxBuffer: 1 << 26 }).split(/\nLoad command \d+\n/).slice(1);
    for (const command of commands) {
      const field = (name) => Number(command.match(new RegExp(`^\\s*${name} (\\S+)`, "m"))?.[1] ?? NaN);
      const kind = command.match(/^\s*cmd (\S+)/m)?.[1];
      if (kind === "LC_CODE_SIGNATURE") continue;
      if (kind === "LC_SEGMENT_64") {
        for (const section of command.split(/\nSection\n/).slice(1)) {
          const offset = Number(section.match(/^\s*offset (\d+)/m)?.[1] ?? 0);
          const size = Number(section.match(/^\s*size (0x[0-9a-f]+)/m)?.[1] ?? 0);
          if (offset && size) hash.update(bytes.subarray(offset, offset + size));
        }
      } else if (kind === "LC_SYMTAB") {
        hash.update(bytes.subarray(field("symoff"), field("symoff") + field("nsyms") * 16));
        hash.update(bytes.subarray(field("stroff"), field("stroff") + field("strsize")));
      } else if (Number.isFinite(field("dataoff")) && Number.isFinite(field("datasize"))) {
        hash.update(bytes.subarray(field("dataoff"), field("dataoff") + field("datasize")));
      }
      // Every load command but the signature's and those sizes codesign changes.
      hash.update(command.replace(/^\s*(filesize|vmsize|cmdsize) .*$/gm, "").trim());
    }
    if (slice !== file) removeInside(slice, run);
  }
  return hash.digest("hex");
}

// 1. The archive ----------------------------------------------------------------------------
section("1. The archive");
const archiveSha = createHash("sha256");
{
  const fd = openSync(archive, "r");
  const chunk = Buffer.alloc(1 << 22);
  for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0; ) archiveSha.update(chunk.subarray(0, n));
  closeSync(fd);
}
note(`${archive}: ${statSync(archive).size} bytes, sha256 ${archiveSha.digest("hex")}`);
execFileSync("ditto", ["-x", "-k", archive, unpacked]);
const bundles = readdirSync(unpacked).filter((n) => n.endsWith(".app"));
check("the archive holds one app", bundles.length === 1, bundles.join(", "));
const APP = join(unpacked, bundles[0]);
for (const file of bundleNotices) {
  const resource = join(APP, "Contents/Resources", file);
  check(file + " matches the repository", lstatSync(resource, { throwIfNoEntry: false })?.isFile() && sameBytes(join(REPOSITORY, file), resource));
}
const INFO = plist(join(APP, "Contents/Info.plist"));
const SHELL = join(APP, "Contents/MacOS", INFO.CFBundleExecutable);
const HELPERS = readdirSync(join(APP, "Contents/Helpers")).filter((n) => n.endsWith(".app"));
check("the app holds one helper", HELPERS.length === 1, HELPERS.join(", "));
const HELPER_APP = join(APP, "Contents/Helpers", HELPERS[0]);
const ELECTRON = join(HELPER_APP, "Contents/MacOS", basename(HELPERS[0], ".app"));
const ROOT = join(HELPER_APP, "Contents/Resources/app");
const repoElectron = realpathSync(createRequire(import.meta.url)("electron"));
const repoElectronApp = dirname(dirname(dirname(repoElectron)));
note(`unpacked in ${APP}`);
const quarantined = spawnSync("sh", ["-c", `xattr -r "$1" 2>/dev/null | grep -c com.apple.quarantine`, "sh", APP], { encoding: "utf8" }).stdout.trim();
check("nothing in it is quarantined (a copy over SSH or by ditto)", quarantined === "0", `${quarantined} files`);
const verified = spawnSync("codesign", ["--verify", "--deep", "--strict", "--verbose=2", APP], { encoding: "utf8" });
check("codesign --verify --deep --strict", verified.status === 0, verified.stderr.trim().split("\n").slice(-1)[0]);
const machos = files(APP).map((f) => join(APP, f)).filter(isMachO);
const team = spawnSync("codesign", ["-dvv", APP], { encoding: "utf8" }).stderr.match(/^TeamIdentifier=(\w+)$/m)?.[1];
const signatures = { ours: 0, kept: [], wrong: [] };
for (const file of machos) {
  const info = spawnSync("codesign", ["-dvv", file], { encoding: "utf8" }).stderr;
  const by = info.match(/^TeamIdentifier=(\w+)$/m)?.[1];
  const good = /flags=\S*runtime/.test(info) && /^Timestamp=/m.test(info);
  if (by === team && good) signatures.ours++;
  else if (by && good) signatures.kept.push(`${relative(ROOT, file)} (${by})`);
  else signatures.wrong.push(`${relative(APP, file)}: ${by ?? "unsigned"}${good ? "" : ", no runtime or timestamp"}`);
}
check(`every Mach-O (${machos.length}) has a Developer ID, the hardened runtime and a timestamp`, signatures.wrong.length === 0 && team, signatures.wrong.join("; "));
note(`${signatures.ours} signed by ${team}; kept by their makers: ${signatures.kept.join(", ") || "none"}`);
const stuck = unrunnable(APP);
check("every program in it can be run (each Mach-O executable has its execute bits)", stuck.length === 0, stuck.join(", "));
const entitlements = (file) => spawnSync("codesign", ["-d", "--entitlements", "-", "--xml", file], { encoding: "utf8" }).stdout;
check("the shell claims the microphone and the camera", /device\.audio-input/.test(entitlements(SHELL)) && /device\.camera/.test(entitlements(SHELL)));
const helperEntitlements = entitlements(ELECTRON);
check("the helper may compile (V8) and load others' native modules", /allow-jit/.test(helperEntitlements) && /disable-library-validation/.test(helperEntitlements));
check("the identifier is app.cadrega.desktop", INFO.CFBundleIdentifier === "app.cadrega.desktop", INFO.CFBundleIdentifier);
note(`named «${INFO.CFBundleDisplayName}», version ${INFO.CFBundleShortVersionString} (${INFO.CFBundleVersion}), ${INFO.CadregaVersion}`);
note(`LSEnvironment ${JSON.stringify(INFO.LSEnvironment ?? {})}`);
const version = JSON.parse(readFileSync(join(ROOT, "versione.json"), "utf8"));
note(`versione.json: ${JSON.stringify(version)}`);

// 2. What it leans on -------------------------------------------------------------------------
section("2. What it leans on");
// A path of this Mac's in a file the app reads or runs could be one it reaches for. In compiled
// Rust, the paths of the dependencies' sources (~/.cargo/registry, ~/.rustup) are only where a
// panic says it happened: said, not failed.
const naming = spawnSync("sh", ["-c", `LC_ALL=C grep -rlF -e "$1" "$2"`, "sh", HOME, APP], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
const leaks = [];
for (const file of naming) {
  if (!isMachO(file)) {
    leaks.push(relative(APP, file));
    continue;
  }
  const named = [...new Set(spawnSync("sh", ["-c", `LC_ALL=C strings -a "$1" | grep -F "$2"`, "sh", file, HOME], { encoding: "utf8" }).stdout.split("\n").filter(Boolean))];
  const reached = named.filter((line) => !/\/\.(cargo\/registry|cargo\/git|rustup)\//.test(line));
  if (reached.length) leaks.push(`${relative(APP, file)}: ${reached[0].slice(0, 120)}`);
  else note(`${relative(APP, file)}: ${named.length} panic locations name this Mac's ~/.cargo or ~/.rustup (the builder's user name; nothing is read there)`);
}
check("no file the app reads or runs names this Mac's home or repository", leaks.length === 0, leaks.slice(0, 8).join("; "));
const links = linkProblems(APP);
check("every link in it is relative and stays inside it", links.length === 0, links.slice(0, 8).map((l) => `${relative(APP, l.path)} (${l.kind} → ${l.target})`).join("; "));
// Every library every Mach-O asks for, resolved inside the unpacked bundle (@loader_path,
// @executable_path, @rpath from the file's LC_RPATH and its app's executable's) or the system's.
const commandsOf = new Map();
const commands = (file) => {
  if (!commandsOf.has(file)) commandsOf.set(file, loadCommands(execFileSync("otool", ["-l", plain(file)], { encoding: "utf8", maxBuffer: 1 << 26 })));
  return commandsOf.get(file);
};
const unresolved = machos.flatMap((file) => loadProblems(file, APP, commands));
const loaded = machos.reduce((n, file) => n + commands(file).loads.length, 0);
check(`every library its code asks for is the system's or found inside it (${loaded} loads of ${machos.length} Mach-O)`, unresolved.length === 0, unresolved.slice(0, 8).join("; "));
const linked = Object.fromEntries(machos.map((file) => [file, commands(file).loads.map((l) => l.name)]));
const declared = INFO.LSMinimumSystemVersion;
const helperDeclared = plist(join(HELPER_APP, "Contents/Info.plist")).LSMinimumSystemVersion;
let asked = "0";
let askedBy = "";
const minimums = new Map();
for (const file of machos) {
  const shown = spawnSync("vtool", ["-show-build", plain(file)], { encoding: "utf8" }).stdout;
  for (const [, minos] of shown.matchAll(/minos (\d+(?:\.\d+)*)/g)) {
    minimums.set(relative(APP, file), minos);
    if (newer(minos, asked)) [asked, askedBy] = [minos, relative(APP, file)];
  }
}
note(`the newest macOS asked by its code: ${asked} (${askedBy}); shell ${minimums.get(relative(APP, SHELL))}, helper ${minimums.get(relative(APP, ELECTRON))}`);
check(`both Info.plists declare it (LSMinimumSystemVersion ${declared}, helper ${helperDeclared})`, declared === helperDeclared && !newer(asked, declared));
check(`it opens on macOS ${targetOs}`, !newer(declared, targetOs), `declares ${declared}`);
if (!sdk) check("an older SDK to read the imports against", false, "none found: pass --sdk");
else {
  const exported = new Set();
  const seen = new Set();
  const read = (dir) => {
    const real = realpathSync(dir);
    if (seen.has(real)) return;
    seen.add(real);
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      let info;
      try {
        info = statSync(path);
      } catch {
        continue;
      }
      if (info.isDirectory()) read(path);
      else if (name.endsWith(".tbd")) {
        const text = readFileSync(path, "utf8");
        if (text.trimStart().startsWith("{")) {
          const j = JSON.parse(text);
          for (const block of [...(j.exported_symbols ?? []), ...(j.reexported_symbols ?? [])])
            for (const part of [block.text, block.data].filter(Boolean)) {
              for (const s of [...(part.global ?? []), ...(part.weak ?? []), ...(part.thread_local ?? [])]) exported.add(s);
              for (const c of part.objc_class ?? []) exported.add(`_OBJC_CLASS_$_${c}`).add(`_OBJC_METACLASS_$_${c}`);
              for (const c of part.objc_eh_type ?? []) exported.add(`_OBJC_EHTYPE_$_${c}`);
              for (const c of part.objc_ivar ?? []) exported.add(`_OBJC_IVAR_$_${c}`);
            }
        } else
          for (const m of text.matchAll(/(symbols|objc-classes|objc-eh-types|objc-ivars|weak-symbols|thread-local-symbols):\s*\[([^\]]*)\]/g))
            for (let s of m[2].split(",")) {
              s = s.trim().replace(/^'|'$/g, "");
              if (!s) continue;
              if (m[1] === "objc-classes") exported.add(`_OBJC_CLASS_$_${s}`).add(`_OBJC_METACLASS_$_${s}`);
              else if (m[1] === "objc-eh-types") exported.add(`_OBJC_EHTYPE_$_${s}`);
              else if (m[1] === "objc-ivars") exported.add(`_OBJC_IVAR_$_${s}`);
              else exported.add(s);
            }
      }
    }
  };
  read(join(sdk, "System/Library/Frameworks"));
  read(join(sdk, "usr/lib"));
  const short = (library) => basename(library).replace(/\.framework\/.*$/, "").split(".")[0];
  const strong = [];
  let weak = 0;
  let imports = 0;
  for (const file of machos) {
    const own = new Set(linked[file].filter((l) => l.startsWith("@")).map(short));
    const out = execFileSync("nm", ["-m", plain(file)], { encoding: "utf8", maxBuffer: 1 << 28 });
    for (const [, isWeak, symbol, from] of out.matchAll(/\(undefined\) (weak )?external (\S+)(?: \(from ([^)]+)\))?/g)) {
      if (!from || from === "dynamically looked up" || own.has(from.split(".")[0])) continue;
      imports++;
      if (exported.has(symbol)) continue;
      if (isWeak) weak++;
      else strong.push(`${relative(APP, file)}: ${symbol} (${from})`);
    }
  }
  check(`every system symbol imported strongly is in ${basename(sdk)} (${imports} imports)`, strong.length === 0, strong.slice(0, 12).join("; "));
  note(`${weak} newer symbols imported weakly (absent on an older macOS, they read as nothing)`);
}

// 3. The same build -----------------------------------------------------------------------------
section("3. The same build");
const core = join(ROOT, "dist/core/core.mjs");
note(`core.mjs in the bundle: sha256 ${sha256(core)}`);
// What the bundle carries of dist is what its build wrote, by the manifest it carries: the set
// exactly, and every file that is not code to sign byte for byte (code was verified when it was
// copied, before its signature; with --dist it is compared with the version's below).
const carried = JSON.parse(readFileSync(join(ROOT, "build-manifest.json"), "utf8"));
const held = files(join(ROOT, "dist"));
const listed = Object.keys(carried.files).sort();
check(`its dist holds exactly what its manifest names (${listed.length} files)`, JSON.stringify(held) === JSON.stringify(listed), held.filter((f) => !carried.files[f]).concat(listed.filter((f) => !held.includes(f))).slice(0, 8).join(", "));
const unlike = listed.filter((f) => existsSync(join(ROOT, "dist", f)) && !isMachO(join(ROOT, "dist", f)) && sha256(join(ROOT, "dist", f)) !== carried.files[f]);
check("every file of its dist but code is its build's, byte for byte", unlike.length === 0, unlike.slice(0, 8).join(", "));
if (!installed) note("no --dist: the bundle is compared with nothing installed");
else {
  note(`the installed version ${basename(installed)}: core.mjs sha256 ${sha256(join(installed, "dist/core/core.mjs"))}`);
  check("core.mjs is the installed version's, byte for byte", sha256(core) === sha256(join(installed, "dist/core/core.mjs")));
  check("the bundle's app is that version's", version.dist?.versione === basename(installed) && version.dist?.commit === JSON.parse(readFileSync(join(installed, "versione.json"), "utf8")).commit, version.dist?.versione);
  const compare = (ours, theirs, label, only) => {
    const differ = [];
    let same = 0;
    let signed = 0;
    for (const file of only ?? files(ours)) {
      const a = join(ours, file);
      const b = join(theirs, file);
      if (!existsSync(b)) differ.push(`${file} (not in the version)`);
      else if (isMachO(a)) (unsigned(a) === unsigned(b) ? (same++, signed++) : differ.push(`${file} (Mach-O)`));
      else if (sha256(a) === sha256(b)) same++;
      else differ.push(file);
    }
    check(`${label}: every file is the version's (${same}, of which ${signed} Mach-O without signatures)`, differ.length === 0, differ.slice(0, 10).join("; "));
    return differ;
  };
  // The manifest the bundle carries is the one the version's own build wrote.
  const theirs = distManifest(join(installed, "dist"));
  check(`the bundle's manifest is the version's build's (${Object.keys(theirs.files).length} files)`, JSON.stringify(carried.files) === JSON.stringify(theirs.files));
  compare(join(ROOT, "dist"), join(installed, "dist"), "dist", listed);
  if (theirs.left.length) note(`left out, made by no build of that commit: ${theirs.left.join(", ")}`);
  compare(join(ROOT, "node_modules/.pnpm"), realpathSync(join(installed, "node_modules/.pnpm")), "node_modules");
  // Electron: the version's own, as it was prepared there.
  const theirElectron = realpathSync(join(installed, "node_modules/electron/dist/Electron.app"));
  const helperName = basename(HELPER_APP, ".app");
  const pairs = [
    ["Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework", "Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework"],
    [`Contents/MacOS/${helperName}`, "Contents/MacOS/Electron"],
    ...["", " (GPU)", " (Plugin)", " (Renderer)"].map((suffix) => [`Contents/Frameworks/${helperName}${suffix}.app/Contents/MacOS/${helperName}${suffix}`, `Contents/Frameworks/Electron Helper${suffix}.app/Contents/MacOS/Electron Helper${suffix}`]),
  ];
  const electronDiffer = pairs.filter(([ours, them]) => !existsSync(join(theirElectron, them)) || unsigned(join(HELPER_APP, ours)) !== unsigned(join(theirElectron, them))).map(([ours]) => ours);
  check(`Electron is the version's (the framework and ${pairs.length - 1} executables, without signatures)`, electronDiffer.length === 0, electronDiffer.join("; "));
  if (String(version.shell).startsWith(basename(installed))) check("the shell is the version's (without signatures)", unsigned(SHELL) === unsigned(join(installed, "cadrega-shell")));
  else note(`the shell is built from ${version.commit.slice(0, 8)} (${version.shell}), not the version's`);
}

// 4. Connect's place ------------------------------------------------------------------------------
section("4. Connect's place");
const connect = join(ROOT, "dist/connect/connect.mjs");
check("dist/connect/connect.mjs is in the bundle", existsSync(connect));
if (existsSync(connect)) {
  let ws;
  try { ws = createRequire(connect).resolve("ws"); } catch (error) { note(error.message); }
  check("ws resolves from Connect inside the bundle", !!ws && ws.startsWith(ROOT + sep), ws);
  const parsed = spawnSync(process.execPath, ["--check", connect], { encoding: "utf8" });
  check("Connect parses with the check's Node", parsed.status === 0, parsed.stderr.trim().slice(0, 200));
  const broker = spawnSync(process.execPath, [connect, "broker", "--check"], { encoding: "utf8" });
  check("The packaged Connect broker answers its check", broker.status === 0 && broker.stdout === "cadrega-broker ok\n", broker.stderr);
}
note("The packaged headless door exercises its Electron-as-Node core. The older stand-in child, hardened-runtime and PTY experiment is deferred.");
note("Not verified: parsing the Connect entry under the packaged Electron-as-Node binary. The syntax check uses this check's Node.");
const launchShape = packagedComputerLaunch(readFileSync(join(ROOT, "dist/desktop/main.cjs"), "utf8"));
check('the packaged helper has one launch of [CADREGA_SHELL_EXE, "--computer", <key>]',
  launchShape.spawns === 1 && launchShape.sites === 1 && launchShape.fromEnv, launchShape);

section("5. Checked checkout and packaged headless scenarios");
async function rpc(where, command) {
  const r = await fetch(where.url + "/rpc", {
    method: "POST",
    headers: { Authorization: `Bearer ${where.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || body.error) throw new Error(`${command.method}: ${JSON.stringify(body.error ?? r.status)}`);
  return body.result;
}
async function until(read, what, ms = 60_000) {
  const end = Date.now() + ms;
  for (;;) {
    checkFailure.throwIfAborted();
    const value = await read().catch(() => undefined);
    if (value) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await delay(200);
  }
}
const groups = new CheckProcesses();
const scenarioExecutables = new Set();
function launchScenario(executable, args, options) {
  const child = launchShell(executable, args, options);
  groups.record(child);
  scenarioExecutables.add(child.executable);
  return child;
}

/** Command lines only for descendants returned by the check supervisors. */
function ours() {
  const pids = groups.pids();
  if (!pids.length) return [];
  return spawnSync("/bin/ps", ["-p", pids.join(","), "-ww", "-o", "pid=,ppid=,comm="], { encoding: "utf8" })
    .stdout.split("\n")
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
}
function tree(root) {
  const rows = ours();
  const under = new Set([root]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const row of rows) if (under.has(row.ppid) && !under.has(row.pid)) grew = !!under.add(row.pid);
  }
  return rows.filter((row) => under.has(row.pid));
}
const SYSTEM = /^\/(bin|sbin|usr\/(bin|sbin|libexec|lib)|System|Library\/Apple)\//;
// Where this Mac's toolchains, repositories, sign-ins and Cadregas' data are: the app must
// open nothing there. Elsewhere in the real home only macOS's own (AppKit goes by the user's
// home, not $HOME): said, not failed.
const FORBIDDEN = [
  REPOSITORY,
  "/opt/homebrew",
  "/usr/local",
  ...["Documents", ".nvm", ".cargo", ".rustup", ".local", ".codex", ".claude", ".claude.json", ".grok", ".cadrega", ".npm", "Library/pnpm", "Library/Application Support"].map((p) => join(HOME, p)),
];
/** What the app's processes run, have open and talk to: the evidence that it leans on nothing here. */
function evidence(label, root, repository = false) {
  const processes = tree(root);
  const strange = processes.filter((p) => !p.command.startsWith(APP + "/") && !SYSTEM.test(p.command) && !(repository && p.command.startsWith(REPOSITORY + sep)) && !p.command.startsWith(run) && !scenarioExecutables.has(p.command));
  check(`${label}: every process is from the checked build or the system (${processes.length})`, strange.length === 0, strange.map((p) => p.command).join("; "));
  const pids = processes.map((p) => p.pid).join(",");
  const open = spawnSync("lsof", ["-n", "-P", "-p", pids, "-F", "pn"], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout.split("\n").filter((l) => l.startsWith("n/")).map((l) => l.slice(1));
  const there = [...new Set(open.filter((path) => FORBIDDEN.some((place) => path === place || path.startsWith(place + "/")) && !path.startsWith(run) && !path.startsWith(APP + sep) && !(repository && path.startsWith(REPOSITORY + sep)) && !scenarioExecutables.has(path)))];
  check(`${label}: no file open in this Mac's external toolchains, worktrees, sign-ins or data (${open.length} open)`, there.length === 0, there.slice(0, 10).join("; "));
  const home = [...new Set(open.filter((path) => path.startsWith(HOME + "/") && !there.includes(path)))];
  if (home.length) note(`open in the real home, macOS's own: ${home.slice(0, 8).join("; ")}`);
  // A listener's or bound socket's own address must be loopback (a wildcard is not), and both
  // ends of a connection; an lsof that does not answer is no pass (socketProblems).
  const net = socketProblems(spawnSync("lsof", ["-n", "-P", "-a", "-i", "-p", pids, "-F", "n"], { encoding: "utf8" }));
  check(`${label}: it talks and listens on loopback only (${net.sockets.length} sockets)`, net.known && net.away.length === 0, net.away.join("; "));
  return processes;
}

/**
 * Verify an ad-hoc signature on a copy of the archived binary without launching it.
 * Window scenarios use the checked Cargo output built in this checkout.
 */
const repositoryShell = join(REPOSITORY, "target/release/cadrega-shell");
const checkoutTemp = join(REPOSITORY, "target");
mkdirSync(checkoutTemp, { recursive: true });
const shellCopy = join(mkdtempSync(join(checkoutTemp, "bundle-shell-")), basename(SHELL));
// Gone on every way out of this script: its end, a failure, an exception, a signal.
let copyHeld;
const dropCopy = () => copyHeld && removeHeld(copyHeld, "the folder of the shell's copy this check made");
process.on("exit", dropCopy);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(130));
copyHeld = hold(dirname(shellCopy));
copyFileSync(SHELL, shellCopy);
chmodSync(shellCopy, 0o755);
spawnSync("codesign", ["--remove-signature", shellCopy]);
const resigned = spawnSync("codesign", ["--force", "--sign", "-", shellCopy], { encoding: "utf8" });
const copySignature = spawnSync("codesign", ["--verify", "--strict", shellCopy], { encoding: "utf8" });
check("the extracted copy can be signed ad hoc", resigned.status === 0 && copySignature.status === 0, resigned.stderr + copySignature.stderr);
note("Window scenarios use the checkout's own shielded build output; the extracted executable is checked headlessly in its bundle.");
/** What the repository's run of the bundle's pieces is given: its helper, its app, named folders, the window shielded. */
const pieces = (data) => ({
  CADREGA_DATA_DIR: data,
  CADREGA_SHELL_CHECK: "1",
  CADREGA_SHELL_SHIELD: "1",
  CADREGA_SHELL_SIZE: "1450x950",
});
const baseEnv = (home, tmp) => ({
  HOME: home,
  USER: userInfo().username,
  LOGNAME: userInfo().username,
  SHELL: "/bin/zsh",
  TMPDIR: tmp + "/",
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  LANG: process.env.LANG ?? "en_US.UTF-8",
  // What macOS gives the app when it opens it.
  ...(INFO.LSEnvironment ?? {}),
  // The isolated check exercises the demo provider even for a public archive.
  CADREGA_DEMO: "1",
});
const isOurs = (p) => p.command.startsWith(APP + "/") || p.command.startsWith(repoElectronApp + "/") || scenarioExecutables.has(p.command);
const argsOf = (pid) => spawnSync("/bin/ps", ["-ww", "-p", String(pid), "-o", "args="], { encoding: "utf8" }).stdout.trim();
const environmentOf = (pid) => spawnSync("/bin/ps", ["eww", "-p", String(pid), "-o", "command="], { encoding: "utf8" }).stdout.trim();

async function openApp(label, seeded) {
  const home = createCheckHome(run);
  const tmp = realpathSync(tmpdir());
  const others = seeded ? ["Library/Application Support/cadrega", "Library/Application Support/cadrega-2", "Library/Application Support/cadrega-2-reset-backups", "Library/Application Support/Cadrega 3", "Library/Logs/Cadrega", "Documents/Cadrega", "Documents/Cadrega 3"] : [];
  for (const folder of others) mkdirSync(join(home, folder), { recursive: true });
  const before = new Map(others.map((f) => [f, statSync(join(home, f)).mtimeMs]));
  // Exercise a login startup file in a launcher-owned HOME. No app loads this file.
  const personMark = `person-only-${label}-${process.pid}`;
  writeFileSync(join(home, ".zprofile"), `export BUNDLE_CHECK_PERSON_MARK=${personMark}\n`);
  const login = spawnSync("/bin/zsh", ["-lc", 'print -r -- "$BUNDLE_CHECK_PERSON_MARK"'], {
    env: { HOME: home, ZDOTDIR: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }, encoding: "utf8",
  });
  check(`${label}: only the synthetic login fixture supplies the marker`, login.status === 0 && login.stdout.trim() === personMark);
  const checkDir = join(run, `check-${label}`);
  mkdirSync(checkDir);
  const coreFile = join(checkDir, "core");
  const go = (n) => join(checkDir, `go-${n}`);
  const pictureName = (n) => `${label}-${n}.png`;
  const picture = (n) => join(checkDir, pictureName(n));
  const port = 9400 + Math.floor(Math.random() * 400);
  const input = [`wait 3000`, `await ${go(1)}`, `wait 1500`, `picture ${picture("chat")}`, `await ${go(2)}`, `key cmd-,`, `wait 3000`, `picture ${picture("settings")}`, `await ${go(3)}`, `key cmd-q`].join("; ");
  const data = createCheckData(run);
  const env = { ...baseEnv(home, tmp), ZDOTDIR: home, ...pieces(data), CADREGA_SHELL_CORE_FILE: coreFile };
  const shell = launchScenario(repositoryShell, ["--input", input, "--", "--use-mock-keychain", `--remote-debugging-port=${port}`], { env: { CADREGA_SHELL_SHIELD: "1", ...env }, cwd: "/", stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  shell.stdout.on("data", (d) => (output = (output + d).slice(-60_000)));
  shell.stderr.on("data", (d) => (output = (output + d).slice(-60_000)));
  const exited = new Promise((done) => shell.once("exit", (code, signal) => done({ code, signal })));
  const seen = new Set();
  let coreToken = "";
  const remember = () => tree(shell.pid).forEach((p) => seen.add(p.pid));
  try {
    const where = await until(async () => {
      const [url, token] = readFileSync(coreFile, "utf8").trim().split("\n");
      return url && token ? { url, token } : undefined;
    }, "the app's core", 90_000);
    check(`${label}: the core is up`, true, where.url);
    coreToken = where.token;
    remember();
    const coreProcess = tree(shell.pid).find((p) => argsOf(p.pid).includes("dist/core/core.mjs"));
    const coreEnv = coreProcess ? environmentOf(coreProcess.pid) : "";
    const coreHome = join(dirname(dirname(shell.executable)), "home");
    check(`${label}: the checked core uses a private HOME and receives no startup-file marker`,
      psEnvironmentValue(coreEnv, "HOME") === coreHome && !coreEnv.includes(home) && !coreEnv.includes(personMark));
    const chat = await rpc(where, { method: "conversation.create", provider: "demo", projectless: true, nameHint: "Prova del pacchetto", title: "Prova del pacchetto", permissions: { demo: "ask" } });
    const chats = join(coreHome, "Documents", "Cadrega 3");
    check(`${label}: the demo chat uses the checkout core's private chats folder`,
      chat.cwd?.startsWith(chats + sep) && existsSync(chat.cwd), chat.cwd);
    await rpc(where, { method: "run.start", conversationId: chat.id, text: "Ciao dal pacchetto" });
    const page = await until(async () => {
      const p = await rpc(where, { method: "timeline.page", conversationId: chat.id, limit: 60 });
      const answered = (p.items ?? []).filter((i) => i.kind !== "user" && i.text && !/Ciao dal pacchetto/.test(i.text));
      return answered.length && !(p.items ?? []).some((i) => i.status === "running") ? p : undefined;
    }, "the demo's answer", 60_000);
    const answer = page.items.filter((i) => i.kind !== "user" && i.text && !/Ciao dal pacchetto/.test(i.text)).at(-1);
    check(`${label}: a chat on the demo provider gets its answer`, !!answer, `${answer?.kind}: ${String(answer?.text ?? "").slice(0, 60)}`);
    note(`the chat's folder: ${chat.cwd ?? "?"}`);
    await rpc(where, { method: "workspace.apply", ops: [{ type: "focus", owner: chat.id, at: Date.now() }], clientId: "bundle-check", seq: Date.now() * 1000 }).catch((e) => note(`focus: ${e.message}`));
    remember();
    writeFileSync(go(1), "");
    await until(async () => existsSync(picture("chat")) && statSync(picture("chat")).size > 1000, "the chat's picture", 30_000);
    const during = evidence(`${label}, with the chat`, shell.pid, true);
    note(`processes: ${[...new Set(during.map((p) => relative(APP, p.command).replace(/^\.\.\/.*/, p.command)))].join(" | ")}`);
    writeFileSync(go(2), "");
    await until(async () => existsSync(picture("settings")) && statSync(picture("settings")).size > 1000, "Settings' picture", 30_000);
    const listener = spawnSync("lsof", ["-n", "-P", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" }).stdout.trim().split("\n").map(Number);
    const mine = listener.some((pid) => tree(shell.pid).some((p) => p.pid === pid));
    const pages = mine ? await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json()).catch(() => []) : [];
    let settings = false;
    if (mine)
      for (const target of pages.filter((t) => t.type === "page")) {
        const value = await evaluateValue(target.webSocketDebuggerUrl, `!!document.querySelector('.st[role="dialog"] .st-modal, [role="dialog"][aria-label="Settings"]')`).catch(() => false);
        if (value) settings = true;
      }
    check(`${label}: Settings opened (⌘,)`, settings, mine ? `${pages.length} pages` : "the DevTools port is not this app's");
    if (label === "empty") await apri(mine ? pages : [], shell, data, output);
    remember();
    evidence(`${label}, with Settings`, shell.pid, true);
    writeFileSync(go(3), "");
    const end = await Promise.race([exited, delay(30_000).then(() => null)]);
    check(`${label}: ⌘Q quits the app`, end && end.code === 0, end ? JSON.stringify(end) : "still running after 30 s");
  } catch (error) {
    check(`${label}: the run`, false, error.message);
  } finally {
    let left = [];
    for (let i = 0; i < 60; i++) {
      left = ours().filter((p) => seen.has(p.pid) || isOurs(p));
      if (!left.length) break;
      await delay(250);
    }
    check(`${label}: no process left`, left.length === 0, left.map((p) => `${p.pid} ${p.command}`).join("; "));
    if (shell.exitCode === null) shell.stop();
  }
  const made = spawnSync("sh", ["-c", `cd "$1" && find . -maxdepth 4 -not -path '*/Cache*' | sort | head -60`, "sh", home], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(run, `home-${label}.txt`), made + "\n");
  check(`${label}: its data where the run named it`, existsSync(join(data, "cadrega.sqlite")));
  for (const n of ["chat", "settings"]) if (existsSync(picture(n))) copyFileSync(picture(n), join(pictures, pictureName(n)));
  check(`${label}: what it printed holds no token of its core`, coreToken.length === 64 && !output.includes(coreToken), coreToken ? "" : "no token read");
  for (const folder of others) {
    const inside = readdirSync(join(home, folder));
    check(`${label}: ${folder} untouched`, inside.length === 0 && statSync(join(home, folder)).mtimeMs === before.get(folder), inside.join(", "));
  }
  // What had content of the person (its pages' stills) was in its own folder under its data folder's
  // run/shell/, which went with it; and its core's working folder under run/core/ with its core.
  const contents = ["run/shell", "run/core"].map((space) => [space, existsSync(join(data, space)) ? readdirSync(join(data, space)) : []]);
  check(`${label}: its own content folders in the data folder (run/shell, run/core) went with it`, contents.every(([, left]) => left.length === 0) && existsSync(join(data, "run/shell")), contents.map(([space, left]) => `${space}: ${existsSync(join(data, space)) ? left.join(",") || "empty" : "never made"}`).join("; "));
  note(`what it made in its home: ${join(run, `home-${label}.txt`)}`);
  return { output };
}

/**
 * Drive the checkout renderer's Computers IPC. The checked helper opens the verified
 * image. A pairing whose window folder is a link is refused at the Computer door.
 */
async function apri(pages, shell, data, output) {
  const label = "«Apri» through the checked helper";
  const helper = armedHelper(output, shell.pid, tree(shell.pid));
  const exe = helper && psEnvironmentValue(environmentOf(helper.pid), "CADREGA_SHELL_EXE");
  check(`${label}: the checked helper has the running shell's verified image`, !!exe && exe === shell.executable,
    helper ? `PID ${helper.pid}, shell image ${exe ?? "missing from the environment"}` : "no live acknowledged helper");
  // A stand-in pairing, its window's folder a link: the door refuses at once.
  const key = createHash("sha256").update(`apri-${process.pid}`).digest("base64url");
  mkdirSync(join(data, "connect/computers"), { recursive: true, mode: 0o700 });
  writeFileSync(join(data, "connect/computers", `${key}.json`), JSON.stringify({ name: "bundle-check", pin: key, identity: "../identity", remote: "127.0.0.1:9" }) + "\n", { mode: 0o600 });
  const elsewhere = join(run, "apri-elsewhere");
  mkdirSync(elsewhere, { recursive: true });
  mkdirSync(join(data, "computers"), { recursive: true, mode: 0o700 });
  symlinkSync(elsewhere, join(data, "computers", key));
  let target;
  for (const page of pages.filter((t) => t.type === "page"))
    if ((await evaluateValue(page.webSocketDebuggerUrl, `typeof window.cadregaDesktop?.computers?.open === "function"`).catch(() => false)) === true) {
      target = page;
      break;
    }
  if (!target) return check(`${label}: the page that has the Computers' door`, false, `${pages.length} pages`);
  const before = new Set(ours().map((p) => p.pid));
  const opened = await evaluateValue(target.webSocketDebuggerUrl, `window.cadregaDesktop.computers.open(${JSON.stringify(key)}).then(() => "started", (e) => "refused: " + e.message)`);
  const tile = await until(async () => {
    const view = await evaluateValue(target.webSocketDebuggerUrl, `window.cadregaDesktop.computers.view()`);
    return view?.computers?.find((c) => c.id === key && c.notOpened);
  }, "the tile's outcome", 20_000).catch(() => undefined);
  const said = tile?.notOpened?.said ?? "";
  check(`${label}: the page's checked launch reached the Computer door and refused the linked folder`, opened === "started" && [2, 3].includes(tile?.notOpened?.code) && /this window does not open/.test(said) && !/nothing opens|whole command line/.test(said), `${opened}; ${tile ? `${tile.notOpened.code}: ${said}` : "no outcome on the tile"}`);
  check(`${label}: nothing written where the link leads, no window left`, readdirSync(elsewhere).length === 0 && !ours().some((p) => !before.has(p.pid) && (p.command === SHELL || scenarioExecutables.has(p.command))));
}


async function evaluateValue(url, expression) {
  const socket = new WebSocket(url);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = fail;
  });
  const answer = new Promise((done) => (socket.onmessage = (m) => done(JSON.parse(m.data))));
  socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
  const result = await Promise.race([answer, delay(15_000).then(() => ({}))]);
  socket.close();
  return result.result?.result?.value;
}
const systemTemp = realpathSync(execFileSync("getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim());
/** The run folders (installation.rs `run_folder`) in the per-user temporary folder: each run's goes with it. */
const runFolders = () => readdirSync(systemTemp).filter((n) => /^cadrega-run-[0-9a-f]{16}$/.test(n)).sort();
const runFoldersBefore = runFolders();
const realUserHome = userInfo().homedir;
const preferences = join(realUserHome, "Library/Preferences/app.cadrega.desktop.plist");
const preferenceTime = () => lstatSync(preferences, { throwIfNoEntry: false })?.mtimeMs;
const preferencesBefore = preferenceTime();
function realHome() {
  const directories = new Set();
  for (const place of ["Library/Application Support", "Library/Logs", "Documents"]) {
    const folder = join(realUserHome, place);
    for (const entry of existsSync(folder) ? readdirSync(folder, { withFileTypes: true }) : []) {
      if (entry.isDirectory() && /cadrega/i.test(entry.name)) directories.add(join(place, entry.name));
    }
  }
  return directories;
}
const homeBefore = realHome();
/** A pid no process has now: one that just ended. */
const deadPid = () => spawnSync("/bin/sh", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
/**
 * The bundle's check, asked as the one argument it is (`--bundle-check`), started as a running
 * Cadrega would start it: with a developer layout's environment (its installation, its folders,
 * its identity: throwaway places and markers named so) and someone's start options for Node
 * (NODE_OPTIONS requiring a file that leaves a mark, NODE_PATH, NODE_EXTRA_CA_CERTS). The bundle
 * must make its own folder (0700, under the system's temporary folder of this user), run in it
 * (its data, its helper's profile, its children's home), say on its standard output where it is
 * and that it is ready, answer a chat on the demo provider, take its own helper and core, leave the
 * developer's places and the HOME it was given untouched, let nothing of theirs reach its processes,
 * start its own processes without the start options (no mark), hand the core the person's
 * environment as one value, go when its input ends, and leave no folder behind; a folder a crashed
 * check left is swept. Asked with any other word, a check does not start.
 */
async function openCheck() {
  const label = "check";
  const home = createCheckHome(run);
  const tmp = join(run, `t-${label}`);
  const developer = join(run, "developer");
  mkdirSync(tmp);
  const marker = `developer-${process.pid}-${Date.now()}`;
  const places = { CADREGA_ROOT: join(developer, "repository"), CADREGA_DATA_DIR: createCheckData(run), CADREGA_BOTS_DIR: join(developer, "bots"), CADREGA_CHATS_DIR: join(developer, "chats") };
  for (const place of Object.values(places)) mkdirSync(place, { recursive: true });
  const listing = (place) => JSON.stringify(readdirSync(place).sort());
  const before = Object.fromEntries(Object.values(places).map((place) => [place, listing(place)]));
  const markFile = join(run, "bootstrap-marks.log");
  const markScript = join(run, "bootstrap-mark.cjs");
  writeFileSync(markScript, `require("node:fs").appendFileSync(${JSON.stringify(markFile)}, process.pid + " " + process.execPath + "\\n");\n`);
  const bootstrap = { NODE_OPTIONS: `--require ${markScript}`, NODE_PATH: join(developer, "node_path"), NODE_EXTRA_CA_CERTS: join(developer, "ca.pem") };
  const inherited = {
    ...places,
    CADREGA_ELECTRON: join(developer, "repository/Electron"),
    CADREGA_WORKSPACE: places.CADREGA_ROOT,
    CADREGA_DESKTOP_LINK: join(developer, "cadrega-core-1.sock"),
    CADREGA_PROCESS_OWNER: `0123456789abcdef0123456789abcdef:${marker}`,
    CADREGA_HISTORY_URL: `http://127.0.0.1:9/${marker}`,
    CADREGA_HISTORY_TOKEN: marker,
    CADREGA_ORCHESTRA_TOKEN: marker,
    CADREGA_SHELL_CORE_FILE: join(developer, "core"),
    // The providers' places outside: a check's children must have none of them.
    CODEX_HOME: join(developer, "codex-home"),
    CLAUDE_CONFIG_DIR: join(developer, "claude-config"),
    GROK_HOME: join(developer, "grok-home"),
    HTTPS_PROXY: `http://127.0.0.1:9/${marker}`,
    // A window's folder identity and Computer, given from outside: never counted.
    CADREGA_WINDOW_FOLDER_ID: `1:${process.pid}`,
    CADREGA_COMPUTER: join(developer, "pairing.json"),
  };
  // The fixtures in the shared per-user temporary folder: named for this invocation, made
  // exclusively (a name already there fails: nothing is ever adopted), and only what was made here
  // is removed after (Sol's seventh reading).
  const acquired = [];
  const invocation = `${process.pid.toString(16)}${Date.now().toString(16)}`.padStart(16, "0").slice(-16);
  // What was acquired, removed, exactly that (Sol's eighth reading): on a failure while acquiring,
  // before the run's own clean-up scope, and at its end.
  const unwind = () => {
    for (const held of acquired.splice(0).reverse()) removeHeld(held, "a fixture this check made");
  };
  // A folder named as a check names one, of a process that is gone: never a check's to remove.
  const stale = join(systemTemp, `cadrega-bundle-check-${deadPid()}-${invocation}`);
  // Someone's pictures, named as an instance's leftovers were named: a check removes nothing of them.
  const lookalikes = ["cadrega-shot-", "cadrega-stills-"].map((prefix) => join(systemTemp, `${prefix}${parseInt(invocation.slice(-7), 16)}`));
  try {
    mkdirSync(stale, { mode: 0o700 });
    acquired.push(hold(stale));
    mkdirSync(join(stale, "home"), { mode: 0o700 });
    writeFileSync(join(stale, "home", "someone's"), "leave this alone", { flag: "wx" });
    for (const folder of lookalikes) {
      mkdirSync(folder, { mode: 0o700 });
      acquired.push(hold(folder));
      writeFileSync(join(folder, "unrelated-photo"), "leave this alone", { flag: "wx" });
    }
  } catch (error) {
    unwind();
    throw error;
  }
  const checks = () => readdirSync(systemTemp).filter((n) => n.startsWith("cadrega-bundle-check-")).sort().join(",");
  const env = { ...baseEnv(home, tmp), ...inherited, ...bootstrap };
  let beforeRefused, refused, afterRefused, shell;
  try {
    beforeRefused = checks();
    // Asked with another word, a check does not start, and makes nothing.
    refused = launchShellSync(SHELL, ["--bundle-check", "--headless"], { env: { CADREGA_SHELL_SHIELD: "1", ...baseEnv(home, tmp) }, cwd: "/", encoding: "utf8", input: "", timeout: 30_000 });
    afterRefused = checks();
    shell = launchScenario(SHELL, ["--bundle-check"], {
      env: { ...env, CADREGA_SHELL_SHIELD: "1", CADREGA_SHELL_HELPER_SHIELD: "1", CADREGA_SHELL_QUIET: "0.02" }, cwd: "/", stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    unwind();
    throw error;
  }
  check(`${label}: asked with any other word, it does not start, and makes no folder`, refused.status === 2 && /arguments a bundle does not take: --headless/.test(refused.stderr) && afterRefused === beforeRefused, `status ${refused.status}: ${refused.stderr.trim().slice(0, 160)}`);
  let output = "";
  shell.stdout.on("data", (d) => (output += d));
  shell.stderr.on("data", (d) => (output += d));
  const exited = new Promise((done) => shell.once("exit", (code, signal) => done({ code, signal })));
  const seen = new Set();
  let folder = "";
  try {
    folder = (await until(async () => output.match(/^bundle-check: folder (.+)$/m)?.[1], "its folder", 30_000)).trim();
    const made = lstatSync(folder);
    check(`${label}: it makes its own folder, 0700, under the system's temporary folder of this user`, made.isDirectory() && (made.mode & 0o777) === 0o700 && dirname(folder) === systemTemp && /^cadrega-bundle-check-\d+-[0-9a-f]{16}$/.test(basename(folder)), `${folder} ${(made.mode & 0o777).toString(8)}`);
    check(`${label}: a folder that is not its own is left as it is`, existsSync(join(stale, "home", "someone's")));
    const ready = await until(async () => output.match(/^shell: ready (\S+) ([0-9a-f]{64}) pid \d+$/m), "its ready line", 90_000);
    const where = { url: ready[1], token: ready[2] };
    check(`${label}: it says it is ready on its standard output, with its core's address`, true, where.url);
    const chat = await rpc(where, { method: "conversation.create", provider: "demo", projectless: true, nameHint: "Prova del pacchetto", title: "Prova del pacchetto", permissions: { demo: "ask" } });
    await rpc(where, { method: "run.start", conversationId: chat.id, text: "Ciao dal pacchetto" });
    const page = await until(async () => {
      const p = await rpc(where, { method: "timeline.page", conversationId: chat.id, limit: 60 });
      const answered = (p.items ?? []).filter((i) => i.kind !== "user" && i.text && !/Ciao dal pacchetto/.test(i.text));
      return answered.length && !(p.items ?? []).some((i) => i.status === "running") ? p : undefined;
    }, "the demo's answer", 60_000);
    check(`${label}: a chat on the demo provider gets its answer`, page.items.some((i) => i.kind !== "user" && i.text && !/Ciao dal pacchetto/.test(i.text)));
    evidence(label, shell.pid);
    const processes = ours();
    processes.forEach((p) => seen.add(p.pid));
    const data = join(folder, "home/Library/Application Support/app.cadrega.desktop");
    const environments = new Map(processes.filter((p) => p.pid !== shell.pid).map((p) => [p.pid, environmentOf(p.pid)]));
    const childEnvironment = (pid) => environments.get(pid) ?? "";
    const roles = packagedHeadlessProcesses(processes.map((p) => ({ ...p, args: argsOf(p.pid),
      runAsNode: p.pid === shell.pid ? undefined : psEnvironmentValue(childEnvironment(p.pid), "ELECTRON_RUN_AS_NODE") === "1" })),
    { shellPid: shell.pid, shell: SHELL, electron: ELECTRON, coreEntry: join(ROOT, "dist/core/core.mjs"), data });
    const { core } = roles;
    check(`${label}: its core is the bundle's`, !!core, core ? `PID ${core.pid}` : "missing packaged Node core");
    check(`${label}: the packaged process group has only its shell, Node core and Node lock keeper`, roles.onlyHeadless);
    for (const row of roles.evidence) note(`${label}: process ${JSON.stringify(row)}`);
    const layout = JSON.parse(/^bundle-check: layout (.+)$/m.exec(output)?.[1] ?? "{}");
    check(`${label}: the packaged shell strips the shield and data overrides and chooses its own data and run folders`,
      layout.stripped === true && layout.data === data && typeof layout.run === "string" && dirname(layout.run) === systemTemp && basename(layout.run).startsWith("cadrega-run-"));
    check(`${label}: the packaged Computer door refuses an unpaired key inside the check's data`,
      /^bundle-check: door 2 .+/m.test(output) && !existsSync(join(data, "computers")));
    check(`${label}: the packaged duplicate finds the held lock and reaches its existing instance`,
      /^bundle-check: duplicate reaches the existing instance without changing its lock$/m.test(output));
    const leaked = processes.filter((p) => p.pid !== shell.pid).filter((p) => Object.values(inherited).some((value) => childEnvironment(p.pid).includes(value)));
    check(`${label}: none of the developer's variables reaches its processes`, leaked.length === 0, leaked.map((p) => p.command).join("; "));
    const started = processes.filter((p) => p.pid !== shell.pid && / (NODE_[A-Z_]+|DYLD_[A-Z_]+|SSL_CERT_FILE|OPENSSL_CONF)=/.test(childEnvironment(p.pid)));
    check(`${label}: no process of its own starts with a start option of Node's (NODE_*, DYLD_*…)`, started.length === 0, started.map((p) => p.command).join("; "));
    // Its own environment is the check's list (installation.rs CHECK_ENVIRONMENT), the bundle's two
    // marks, and what the shell sets for each child; no person's environment at all.
    const allowed = new Set(["HOME", "TMPDIR", "PATH", "USER", "LOGNAME", "LANG", "ELECTRON_RUN_AS_NODE"]);
    const namesOf = (pid) => [...childEnvironment(pid).matchAll(/(?:^|\s)([A-Za-z_][A-Za-z0-9_]*)=/g)].map((m) => m[1]).filter((n) => !n.startsWith("_"));
    const strange = [core].filter(Boolean).flatMap((p) => namesOf(p.pid).filter((n) => !allowed.has(n) && !n.startsWith("CADREGA_")));
    check(`${label}: its core starts from the check's own list (HOME, TMPDIR, PATH, USER, LOGNAME, LANG, and Cadrega's own)`, strange.length === 0, [...new Set(strange)].join(" "));
    const homes = [core].filter(Boolean).filter((p) => /(?:^|\s)(CODEX_HOME|CLAUDE_CONFIG_DIR|GROK_HOME)=/.test(childEnvironment(p.pid)));
    check(`${label}: no provider's place outside it (CODEX_HOME, CLAUDE_CONFIG_DIR, GROK_HOME)`, homes.length === 0);
    // Its children (ps shows the shell's own environment as it was started, before init took them out).
    const window = processes.filter((p) => p.pid !== shell.pid && /(?:^|\s)(CADREGA_WINDOW_FOLDER_ID|CADREGA_COMPUTER)=/.test(childEnvironment(p.pid)));
    check(`${label}: a window's folder identity or Computer given from outside reaches none of its processes`, window.length === 0, window.map((p) => p.command).join("; "));
    check(`${label}: no person's environment is handed to its core`, core && !/CADREGA_PERSON_ENVIRONMENT/.test(childEnvironment(core.pid)));
    check(`${label}: the versions check is off by the check's rule`, core && /(?:^|\s)CADREGA_PROVIDER_VERSIONS=0(?:\s|$)/.test(childEnvironment(core.pid)));
    check(`${label}: its data and chats' folders are in its folder, named as any start names them`, existsSync(join(data, "cadrega.sqlite")) && existsSync(join(folder, "home/Documents/Cadrega Chat")));
    const touched = Object.values(places).filter((place) => listing(place) !== before[place]);
    check(`${label}: the developer's folders are untouched`, touched.length === 0, touched.join(", "));
    shell.stdin.end();
    const end = await Promise.race([exited, delay(30_000).then(() => null)]);
    check(`${label}: it goes when its input ends`, end && end.code === 0, end ? JSON.stringify(end) : "still running after 30 s");
    check(`${label}: its folder goes with it`, !existsSync(folder), folder);
    check(`${label}: no process of its own ran someone's --require (no mark left)`, !existsSync(markFile), existsSync(markFile) ? readFileSync(markFile, "utf8").trim().slice(0, 200) : "");
    const homeMade = spawnSync("find", [home, "-mindepth", "1"], { encoding: "utf8" }).stdout.trim();
    check(`${label}: the HOME it was given is untouched (no data, no log)`, homeMade === "", homeMade.split("\n").slice(0, 5).join("; "));
  } catch (error) {
    check(`${label}: the run`, false, `${error.message}; ${output.slice(-300)}`);
  } finally {
    if (shell.exitCode === null) shell.stdin.end();
    let left = [];
    for (let i = 0; i < 60; i++) {
      left = ours().filter((p) => seen.has(p.pid) || isOurs(p));
      if (!left.length) break;
      await delay(250);
    }
    check(`${label}: no process left`, left.length === 0, left.map((p) => `${p.pid} ${p.command}`).join("; "));
    if (shell.exitCode === null) shell.stop();
    check(`${label}: someone's pictures in the shared temporary folder, named as an instance's, are left as they are`, lookalikes.every((folder) => existsSync(join(folder, "unrelated-photo"))));
    unwind();
  }
}

/**
 * A window on another Computer, by its one door (`--computer <key>`, docs/connect.md), started as
 * the page's «Apri» starts it (powers.ts: Node's spawn, stdio ignore/ignore/pipe). From the built
 * bundle: a key that is none, a key with no pairing, a link in place of a pairing each end with the
 * reason on that pipe and start nothing. The shielded checkout window uses the mock
 * Keychain and runs beside the checkout's own app on a launcher profile. It has its
 * own folder, helper and lock, and stays up after it closes the caller's stderr pipe.
 * A second launch for the same Computer ends with 0 and the first window stays up.
 */
async function computerWindows() {
  const label = "computer";
  const home = createCheckHome(run);
  const tmp = realpathSync(tmpdir());
  const data = createCheckData(run);
  const computers = join(data, "connect/computers");
  mkdirSync(computers, { recursive: true, mode: 0o700 });
  const key = createHash("sha256").update(`bundle-check-${process.pid}`).digest("base64url");
  // A stand-in pairing, as Connect writes one: this Mac's identity made by the bundle's own
  // connect.mjs, and a road on loopback where nothing answers (nothing leaves this Mac).
  const identity = spawnSync(process.execPath, [join(REPOSITORY, "dist/connect/connect.mjs"), "identity", "--dir", join(data, "connect/identity"), "--name", "bundle-check"], {
    env: { HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" }, encoding: "utf8",
  });
  if (identity.status !== 0) note(`connect.mjs identity: ${identity.stderr.trim().slice(0, 160)}`);
  const pairing = join(computers, `${key}.json`);
  writeFileSync(pairing, JSON.stringify({ name: "bundle-check", pin: key, identity: "../identity", remote: "127.0.0.1:9" }) + "\n", { mode: 0o600 });
  const linked = createHash("sha256").update(`linked-${process.pid}`).digest("base64url");
  symlinkSync(pairing, join(computers, `${linked}.json`));
  const env = baseEnv(home, tmp);
  const open = (args, extra = {}) => {
    const child = launchScenario(repositoryShell, args, { env: { ...env, ...pieces(data), ...extra }, cwd: "/", stdio: ["ignore", "ignore", "pipe"] });
    const started = Date.now();
    let said = "", end, exit;
    child.stderr.on("data", (d) => (said += d));
    child.stderr.once("end", () => { end = { after: Date.now() - started, said }; });
    child.once("exit", (code) => { exit = { code }; });
    return {
      child,
      event: (name, ms = 30_000) => until(async () => name === "end" ? end : exit && end && { ...exit, said },
        `the window's ${name}`, ms),
    };
  };
  // Every shape that names Connect but is not one of the two accepted ends at Connect's gate
  // (core.rs `connect_request`), the one judge of a key; a key with no pairing at the door.
  const unpaired = createHash("sha256").update("unpaired").digest("base64url");
  const shapes = [
    ["--computer"],
    ["--computer", "not-a-key"],
    ["--computer", key, "--computer", key],
    ["--chat", "x", "--computer", key],
    [`--computer=${key}`],
    [`--window-log=${key}`],
    ["--window-log", key, "extra"],
    ["--window-log", join(data, "computers", key), pairing],
    ["--bundle-check", "--computer", key],
    ["--computer", unpaired],
  ];
  const wrong = [];
  for (const shape of shapes) {
    const o = open(shape);
    const exit = await o.event("exit").catch(() => null);
    if (!exit || !computerRefusal(shape, exit.code, exit.said)) wrong.push(`${shape.join(" ").slice(0, 60)} → ${exit ? `${exit.code}: ${exit.said.trim()}` : "no exit"}`);
  }
  check(`${label}: from the shielded repository copy, every malformed line naming Connect and a key with no pairing end with 2 and their reason on the page's pipe (${shapes.length})`, wrong.length === 0, wrong.join("; "));
  check(`${label}: those started nothing (no window's folder, no log)`, !existsSync(join(data, "computers")) && !existsSync(join(home, "Library/Logs")));
  // A link at each level under the bundle's data folder: refused, nothing written where it leads.
  const levels = ["data", "connect", "connect/computers", "pairing", "window"];
  const linkedWrong = [];
  for (const level of levels) {
    const h = join(run, `home-link-${level.replace("/", "-")}`);
    const d = level === "data" ? join(h, "linked-data") : createCheckData(run);
    const real = join(run, `real-${level.replace("/", "-")}`);
    // The real place a link leads to, holding a valid pairing for the key.
    mkdirSync(join(real, "connect/computers"), { recursive: true, mode: 0o700 });
    writeFileSync(join(real, "connect/computers", `${key}.json`), readFileSync(pairing), { mode: 0o600 });
    mkdirSync(dirname(d), { recursive: true });
    if (level === "data") symlinkSync(real, d);
    else {
      mkdirSync(d, { recursive: true });
      if (level === "connect") symlinkSync(join(real, "connect"), join(d, "connect"));
      else {
        mkdirSync(join(d, "connect"), { mode: 0o700 });
        if (level === "connect/computers") symlinkSync(join(real, "connect/computers"), join(d, "connect/computers"));
        else {
          mkdirSync(join(d, "connect/computers"), { mode: 0o700 });
          if (level === "pairing") symlinkSync(join(real, "connect/computers", `${key}.json`), join(d, "connect/computers", `${key}.json`));
          else {
            writeFileSync(join(d, "connect/computers", `${key}.json`), readFileSync(pairing), { mode: 0o600 });
            mkdirSync(join(real, "window"), { recursive: true });
            mkdirSync(join(d, "computers"), { mode: 0o700 });
            symlinkSync(join(real, "window"), join(d, "computers", key));
          }
        }
      }
    }
    const before = spawnSync("find", [real], { encoding: "utf8" }).stdout;
    let exit;
    try {
      const o = open(["--computer", key], { HOME: h, CADREGA_DATA_DIR: d });
      exit = await o.event("exit").catch(() => null);
    } catch (error) {
      if (level !== "data" || error.code !== 79) throw error;
      exit = { code: 79, said: error.message };
    }
    const after = spawnSync("find", [real], { encoding: "utf8" }).stdout;
    if (!(exit && [2, 3, 79].includes(exit.code) && before === after)) linkedWrong.push(`${level} → ${exit ? `${exit.code}: ${exit.said.trim().slice(0, 80)}` : "no exit"}${before === after ? "" : " (written where it leads)"}`);
  }
  check(`${label}: from the shielded repository copy, a link at each level under its data folder (${levels.join(", ")}) is refused, nothing written where it leads`, linkedWrong.length === 0, linkedWrong.join("; "));
  // The checkout's own app on that data, then the paired window beside it.
  const repository = { ...pieces(data) };
  const first = launchScenario(repositoryShell, ["--headless", "--", "--use-mock-keychain"], { env: { CADREGA_SHELL_SHIELD: "1", ...env, ...repository }, cwd: "/", stdio: ["pipe", "pipe", "pipe"] });
  let firstSaid = "";
  first.stdout.on("data", (d) => (firstSaid += d));
  const seen = new Set();
  const folder = join(data, "computers", key);
  const windowLog = join(folder, "window.log");
  let opened;
  let window = null;
  try {
    await until(async () => /shell: ready/.test(firstSaid), "this Mac's own app", 90_000);
    tree(first.pid).forEach((p) => seen.add(p.pid));
    const firstLock = readdirSync(data).filter((n) => /lock|sock/.test(n)).sort().join(",");
    const quit = join(run, "computer-quit");
    opened = open(["--computer", key, "--input", `await ${quit}; key cmd-q`, "--", "--use-mock-keychain"], repository);
    window = opened.child.pid;
    const end = await opened.event("end", 60_000).catch(() => null);
    check(`${label}: the window lets go of the page's pipe once it is up`, end && end.after < 60_000, end ? `after ${end.after} ms` : "the pipe never ended");
    check(`${label}: the window stays up after closing the caller's stderr pipe`,
      end && opened.child.exitCode === null && opened.child.signalCode === null);
    check(`${label}: the window has its own folder, under this Mac's data`, existsSync(folder) && statSync(folder).isDirectory());
    // Closing the caller's pipe starts log routing, before the helper has acknowledged.
    const helper = await until(async () => armedHelper(readFileSync(windowLog, "utf8"), window, tree(window)),
      "the paired helper's shield acknowledgement", 30_000).catch(() => undefined);
    tree(window).forEach((p) => seen.add(p.pid));
    const helperEnv = helper ? environmentOf(helper.pid) : "";
    const identity = statSync(folder, { bigint: true });
    const expected = { CADREGA_COMPUTER: pairing, CADREGA_DATA_DIR: folder, CADREGA_WINDOW_FOLDER_ID: `${identity.dev}:${identity.ino}` };
    const mismatched = Object.entries(expected).filter(([name, value]) => psEnvironmentValue(helperEnv, name) !== value).map(([name]) => name);
    check(`${label}: its helper is told which Computer it is on and its folder's identity, by its own shell`, !!helper && !mismatched.length,
      helper ? `PID ${helper.pid}${mismatched.length ? `, missing or different: ${mismatched.join(", ")}` : ""}` : "no live acknowledged paired helper");
    check(`${label}: this Mac's own app is untouched (alive, its lock as it was)`, first.exitCode === null && readdirSync(data).filter((n) => /lock|sock/.test(n)).sort().join(",") === firstLock);
    // The window's own log, kept by its logger (its own executable, `--window-log`), the owner's alone.
    check(`${label}: the window keeps its own log, 0600, by its logger`, existsSync(windowLog) && (statSync(windowLog).mode & 0o777) === 0o600, existsSync(windowLog) ? (statSync(windowLog).mode & 0o777).toString(8) : "no window.log");
    // A packaged logger derives its private location. It cannot reach the checkout profile.
    const loggerMarker = `packaged-logger-${process.pid}-${Date.now()}`;
    const logger = launchShellSync(SHELL, ["--window-log", key], { env: { CADREGA_SHELL_SHIELD: "1", ...env }, encoding: "utf8", input: loggerMarker + "\n", timeout: 30_000 });
    check(`${label}: the packaged logger cannot write in the checkout profile`, logger.status !== 0 && !readFileSync(windowLog, "utf8").includes(loggerMarker));
    const loggerHome = createCheckHome(run);
    const loggerData = join(loggerHome, "Library/Application Support/app.cadrega.desktop");
    const loggerPairings = join(loggerData, "connect/computers");
    mkdirSync(loggerPairings, { recursive: true, mode: 0o700 });
    copyFileSync(pairing, join(loggerPairings, `${key}.json`));
    const logged = launchShellSync(SHELL, ["--window-log", key], {
      packagedLoggerHome: loggerHome, env: { CADREGA_SHELL_SHIELD: "1", ...env },
      encoding: "utf8", input: `bundle-check line token=${loggerMarker}\n`, timeout: 30_000 });
    const keptLog = join(loggerData, "computers", key, "window.log");
    const kept = existsSync(keptLog) ? readFileSync(keptLog, "utf8") : "";
    check(`${label}: the packaged logger takes its key, answers, and writes redacted`,
      logged.status === 0 && /^cadrega window-log ready$/m.test(logged.stdout) &&
      kept.includes("bundle-check line token=[REDACTED]") && !kept.includes(loggerMarker),
      `status ${logged.status}; ${logged.stdout.trim()} ${logged.stderr.trim()}`);
    // A second checkout launch of the same Computer.
    const second = open(["--computer", key]);
    const exit = await second.event("exit").catch(() => null);
    check(`${label}: from the shielded repository copy, a second «Apri» of the same Computer ends at once with 0`, exit && exit.code === 0, exit ? `${exit.code}: ${exit.said.trim().slice(0, 160)}` : "no exit");
    await delay(1000);
    check(`${label}: the window is still up, and the second launch started nothing`, opened.child.exitCode === null && opened.child.signalCode === null && second.child.exitCode === 0);
  } catch (error) {
    check(`${label}: the run`, false, error.message);
  } finally {
    // The window quits as a person quits it (⌘Q); this Mac's own app when its input ends.
    writeFileSync(join(run, "computer-quit"), "");
    if (opened) {
      const exit = await opened.event("exit", 15_000).catch(() => undefined);
      const status = exit ? `exit code ${exit.code}` : "still running after 15 s";
      let recent = "";
      if (exit?.code !== 0) {
        try { recent = readFileSync(windowLog, "utf8").trimEnd().split("\n").slice(-12).join("\n"); }
        catch { /* The process may have exited before creating its log. */ }
      }
      check(`${label}: the window quits with ⌘Q`, exit?.code === 0, recent ? status + "\n" + recent : status);
      if (!exit) opened.child.stop();
    }
    first.stdin.end();
    let left = [];
    for (let i = 0; i < 80; i++) {
      left = ours().filter((p) => seen.has(p.pid) || isOurs(p));
      if (!left.length) break;
      await delay(250);
    }
    check(`${label}: no process left`, left.length === 0, left.map((p) => `${p.pid} ${p.command}`).join("; "));
  }
}

async function runScenario(work) {
  try {
    checkFailure.throwIfAborted();
    await work();
    checkFailure.throwIfAborted();
    if (!await groups.waitEmpty(3000)) throw new Error("a supervisor remained after the bundle scenario");
  } finally {
    if (!await groups.waitEmpty(0)) await groups.stop();
  }
}

note("The packaged executable runs only via its headless doors. Checkout scenes use launcher-owned profiles. Screen Sharing and the Electron-as-Node stand-in remain deferred.");
note("Not verified: GUI behavior of the archived dist. Window scenes use the checkout's dist.");
note("Not verified: the app's login environment descriptor handoff, locale/proxy/trust log, and Finder's opened_by_macos trigger. Standalone zsh reads the synthetic startup fixture.");
note("Not verified: a checkout CADREGA_CHATS_DIR override. The check asserts where the default checkout folder and the packaged layout put their chats.");
if (results.some((result) => !result.ok)) throw new Error("archive validation failed before the runtime check");
try {
  const saved = await checkQuitWithEdits("signal", false, run);
  check("a signal with only savable edits ends before the decision deadline", saved < 15_000, saved + " ms");
  const elapsed = await checkQuitWithEdits("signal", true, run);
  check("a headless signal saves a pending edit and logs the competing file", true, elapsed + " ms");
} catch (error) {
  checkFailure.throwIfAborted();
  check("a headless signal saves a pending edit and logs the competing file", false, String(error));
}
await runScenario(() => openApp("empty", false));
section("5b. The same on a home with other Cadregas' folders");
await runScenario(() => openApp("others", true));
section("5c. The bundle's check, asked as one argument, with a developer layout's environment");
await runScenario(openCheck);
section("6. A window on another Computer, by its one door");
note("Malformed Computer requests, linked doors, and duplicate window launches use the shielded repository copy. The packaged executable runs solely via --bundle-check or --window-log.");
await runScenario(computerWindows);
const runFoldersLeft = runFolders().filter((name) => !runFoldersBefore.includes(name));
check("every run's own temporary folder went with it (none added in the per-user temporary folder)", !runFoldersLeft.length, runFoldersLeft.join(", "));
const realHomeAdded = [...realHome()].filter((path) => !homeBefore.has(path));
check("no Cadrega folder made in the real home (Application Support, Logs, Documents)", !realHomeAdded.length, realHomeAdded.join("; "));
note(`macOS's app preferences in the real home: ${preferencesBefore === preferenceTime() ? "unchanged" : "changed during the check"}`);

// The end ------------------------------------------------------------------------------------------
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks hold${failed.length ? `; FAILED: ${failed.map((f) => f.name).join(" | ")}` : ""}`);
console.log(`pictures in ${pictures}`);
if (!keep && stillHeld(runHeld)) {
  for (const entry of readdirSync(run)) if (join(run, entry) !== pictures) removeInside(join(run, entry), run);
  // Its own folder too, when the pictures were kept elsewhere (rmdir: only an empty one goes).
  if (!pictures.startsWith(run + sep)) rmdirSync(run);
} else if (!keep) console.log(`${run} is no longer the folder this check made: nothing there is removed`);
else console.log(`kept: ${run}`);
process.exit(failed.length ? 1 : 0);
