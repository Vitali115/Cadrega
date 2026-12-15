// Shared by the launcher and the anchor. The anchor repeats the check just before exec.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const checkout = realpathSync(new URL("../", import.meta.url));
export class ShieldRefusal extends Error {
  code = 79;
}

const marker = "cadrega-shield-policy-v2";
export const idleProbeShell = join(checkout, "target", "riposo", "cadrega-shell");
const buildOutputs = new Set([
  join(checkout, "target", "debug", "cadrega-shell"),
  join(checkout, "target", "release", "cadrega-shell"),
  idleProbeShell,
]);
const nodeChecks = new Map([
  ["heavy-pages", "./shell/heavy-pages.mjs"],
  ["load-driver", "./shell/load-run.mjs"],
  ["supervisor-fixture", "./check-supervisor-fixture.mjs"],
  ["connect-relay", "../services/relay/node_modules/wrangler/bin/wrangler.js"],
]);

export function shieldedEnvironment(env) {
  if (env?.CADREGA_SHELL_SHIELD !== "1") throw new Error("shell check requires CADREGA_SHELL_SHIELD=1");
  if (env.CADREGA_CHECK_NETWORK_HOSTS && !env.CADREGA_CHECK_NETWORK_HOSTS.split(",").every((host) =>
    /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(host))) throw new ShieldRefusal("invalid declared check network host");
  if (env.CADREGA_LOGIN_SHELL === "1") throw new ShieldRefusal("shield refuses the login shell");
  for (const key of Object.keys(env)) {
    if (key === "CADREGA_CORE_RESIDENT" && env[key] === "1") {
      throw new Error("shell check refuses a resident core without a check supervisor");
    }
    if (key === "CADREGA_SHELL_ACTIVATE" || key === "CADREGA_BENCH_VISIBLE" || key.startsWith("DYLD_")) {
      throw new Error(`shell check refuses ${key}`);
    }
  }
  for (const key of ["CADREGA_SHELL_QUIET", "CADREGA_BENCH_ALPHA"]) {
    const value = env[key];
    if (value !== undefined && (String(value).trim() === "" || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 0.02)) {
      throw new Error(`shell check requires ${key} opacity between 0 and 0.02`);
    }
  }
  return { ...env };
}

export function checkShellEnvironment(executable, env) {
  const checked = shieldedEnvironment(env);
  if (Object.hasOwn(checked, "NODE_OPTIONS") && !bundleExecutable(executable)) {
    throw new Error("shell check refuses NODE_OPTIONS for a window-capable process");
  }
  return checked;
}

function checkoutId(path) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(path)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16).padStart(16, "0");
}

function hasBundleLayout(executable) {
  const contents = dirname(dirname(executable));
  const helpers = join(contents, "Helpers");
  const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile();
  if (!isFile(join(contents, "Info.plist")) || !statSync(helpers, { throwIfNoEntry: false })?.isDirectory()) return false;
  const apps = readdirSync(helpers, { withFileTypes: true }).filter((entry) => entry.name.endsWith(".app"));
  if (apps.length !== 1) return false;
  const helper = join(helpers, apps[0].name, "Contents");
  return isFile(join(helper, "Info.plist")) && isFile(join(helper, "MacOS", basename(apps[0].name, ".app")));
}

export function bundleExecutable(path) {
  return /\.app\/Contents\/MacOS\/[^/]+$/.test(path);
}

function rejectInstallation(path, directory = dirname(path)) {
  if (/(?:^|\/)Library\/Application Support\/Cadrega[^/]*\/versioni(?:\/|$)/.test(path)) {
    throw new ShieldRefusal("shield refuses every target under an installation root");
  }
  if (rejectReceiptIn(directory)) {
    throw new ShieldRefusal("shield refuses a target with an installation receipt");
  }
}

function rejectReceiptIn(directory) {
  const receipt = "cadrega-install-receipt.json";
  for (let folder = directory; ; folder = dirname(folder)) {
    if (lstatSync(join(folder, receipt), { throwIfNoEntry: false })) return true;
    if (dirname(folder) === folder) return false;
  }
}

function inspectShell(binary, args) {
  const path = resolve(binary);
  rejectInstallation(path);
  const packaged = bundleExecutable(path);
  if (packaged && args[0] !== "--bundle-check" && args[0] !== "--window-log") {
    throw new Error("packaged shell accepts only checks that cannot open a window");
  }
  if (packaged && !(args[0] === "--bundle-check" ?
    args.length === 1 || (args.length === 2 && args[1] === "--headless") :
    args.length === 2 && /^[A-Za-z0-9_-]{43}$/.test(args[1]))) {
    throw new ShieldRefusal("invalid packaged headless check arguments");
  }
  if (packaged && !path.startsWith(join(checkout, "out") + "/")) {
    throw new ShieldRefusal("shield refuses a bundle outside the checkout's own build outputs");
  }
  if (binary.split("/").includes("..") || realpathSync(path) !== path) {
    throw new Error("the shell check requires an unaliased path in its own checkout or actual bundle");
  }
  if (packaged && !hasBundleLayout(path)) throw new Error("shell check requires a complete bundle for a packaged headless command");

  const before = lstatSync(path);
  if (!before.isFile() || (!packaged && before.nlink !== 1)) {
    throw new Error("the shell check requires a regular executable with no hardlink aliases");
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || (!packaged && opened.nlink !== 1)) {
      throw new Error("the shell check requires a regular executable with no hardlink aliases");
    }
    const code = readFileSync(fd);
    const magic = code.length >= 4 ? code.readUInt32BE(0) : 0;
    const machO = [0xcffaedfe, 0xfeedfacf, 0xcafebabe, 0xcafebabf].includes(magic);
    if (!machO || !code.includes(marker)) throw new Error(`native shield missing from ${path}; rebuild cadrega-shell`);
    // A signed archive made with --dist can carry a shell built in another checkout.
    // Its packaged doors must be the headless implementations. Only local build
    // outputs can be staged as shielded, window-capable images.
    if (packaged && (!code.includes("bundle-check: layout ") ||
        !code.includes("bundle-check: duplicate reaches the existing instance without changing its lock"))) {
      throw new ShieldRefusal("packaged shell is missing the headless bundle check");
    }
    if (!packaged && (!buildOutputs.has(path) || !code.includes(`cadrega-shield-root=${checkoutId(checkout)};`))) {
      throw new Error("the shell check requires this launcher's own checkout build output and matching checkout tag");
    }
    const current = lstatSync(path);
    if (current.dev !== opened.dev || current.ino !== opened.ino || current.size !== opened.size ||
        current.ctimeMs !== opened.ctimeMs || (!packaged && current.nlink !== 1) || realpathSync(path) !== path) {
      throw new Error("the checked shell executable changed during validation");
    }
    return { path, code, packaged };
  } finally {
    closeSync(fd);
  }
}

export function checkedShell(binary, args) {
  return inspectShell(binary, args).path;
}

const imageMarker = "cadrega-shield-image-v3";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function readImage(path) {
  rejectInstallation(path);
  const folder = dirname(path);
  const anchor = dirname(folder);
  if (basename(path) !== "cadrega-shell" || realpathSync(path) !== path ||
      !/^shield-image-[A-Za-z0-9]{6}$/.test(basename(folder)) ||
      !/^check-anchor-[A-Za-z0-9]{6}$/.test(basename(anchor))) throw new Error("invalid shield execution image path");
  const uid = BigInt(process.getuid());
  for (const directory of [folder, anchor]) {
    const info = lstatSync(directory, { bigint: true });
    if (!info.isDirectory() || info.uid !== uid || (info.mode & 0o777n) !== 0o700n)
      throw new Error("shield execution image directories must be private");
  }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd, { bigint: true });
    if (!info.isFile() || info.nlink !== 1n || info.uid !== uid || (info.mode & 0o777n) !== 0o500n)
      throw new Error("invalid shield execution image");
    const code = readFileSync(fd);
    const current = lstatSync(path, { bigint: true });
    if (current.dev !== info.dev || current.ino !== info.ino || current.ctimeNs !== info.ctimeNs || current.nlink !== 1n)
      throw new Error("shield execution image changed during validation");
    return { dev: String(info.dev), ino: String(info.ino), code };
  } finally {
    closeSync(fd);
  }
}

export function checkDataIdentity(path) {
  if (!path || realpathSync(path) !== path) throw new ShieldRefusal("shield refuses an aliased data folder");
  rejectInstallation(path, path);
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory() || info.uid !== BigInt(process.getuid()) || (info.mode & 0o777n) !== 0o700n) {
    throw new ShieldRefusal("shield requires a private data folder");
  }
  return JSON.stringify({ path, dev: String(info.dev), ino: String(info.ino) });
}

export function privateCheckEnvironment(env, receipt, packaged = false) {
  const folder = realpathSync(dirname(receipt));
  const home = join(folder, "home");
  mkdirSync(home, { mode: 0o700 });
  if (packaged) return { ...env, HOME: home };
  let data = env.CADREGA_DATA_DIR;
  if (!data) {
    data = join(folder, "data");
    mkdirSync(data, { mode: 0o700 });
  } else if (checkDataIdentity(data) !== env.CADREGA_CHECK_DATA) {
    throw new ShieldRefusal("shield refuses a data folder this launcher did not create");
  }
  const checked = Object.fromEntries(Object.entries(env).filter(([key]) =>
    key.startsWith("CADREGA_") || ["LANG", "LC_ALL", "TMPDIR"].includes(key)));
  for (const key of Object.keys(checked)) {
    if (/ACCOUNTS|PROFILE_DIR|API_KEY|CREDENTIAL|BINARY|(?:CLAUDE|CODEX|ANTIGRAVITY|GROK|META)_|^CADREGA_(?:ELECTRON|CORE_RESIDENT|COMPUTER|WALLET_|VOICE_)/.test(key)) delete checked[key];
  }
  // The core and helper never inherit the person's home, provider paths or login shell.
  return {
    ...checked, HOME: home, CFFIXED_USER_HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", CADREGA_ROOT: checkout,
    CADREGA_DATA_DIR: data, CADREGA_CHECK_DATA: checkDataIdentity(data), CADREGA_LOGIN_SHELL: "0",
    CADREGA_CHECK_CORE: "1", CADREGA_DEMO: "1", CADREGA_IMPORT: "0",
    CADREGA_USAGE: "0", CADREGA_PULL_REQUESTS: "0", CADREGA_PROVIDER_VERSIONS: "0",
  };
}

function stageShell(binary, args, env, receipt) {
  const { path, code, packaged } = inspectShell(binary, args);
  const { CADREGA_CHECK_LOGGER_HOME: proof, ...childEnv } = env;
  const isolated = privateCheckEnvironment(childEnv, receipt, packaged);
  if (proof !== undefined) {
    const { path: home } = JSON.parse(proof);
    if (!packaged || args[0] !== "--window-log" || !home?.startsWith(realpathSync(tmpdir()) + "/") ||
        !/^check-home-[A-Za-z0-9]{6}$/.test(basename(home)) || proof !== checkDataIdentity(home)) {
      throw new ShieldRefusal("only the packaged logger can use a verified check home fixture");
    }
    const data = join(home, "Library/Application Support/app.cadrega.desktop");
    checkDataIdentity(data);
    isolated.HOME = home;
    isolated.CFFIXED_USER_HOME = home;
  }
  if (packaged) return [path, args, isolated];
  if (!code.includes(imageMarker)) throw new Error("native shield image verification missing; rebuild cadrega-shell");
  const folder = mkdtempSync(join(realpathSync(dirname(receipt)), "shield-image-"));
  const image = join(folder, "cadrega-shell");
  writeFileSync(image, code, { flag: "wx", mode: 0o500 });
  const sha256 = digest(code);
  const verified = readImage(image);
  if (sha256 !== digest(verified.code)) throw new Error("shield execution image did not match the verified build output");
  return [image, args, { ...isolated, CADREGA_CHECK_IMAGE: JSON.stringify({ checkout, image, dev: verified.dev, ino: verified.ino, sha256 }) }];
}

export function checkedPairedImage(env) {
  shieldedEnvironment(env);
  const { checkout: root, image, dev, ino, sha256 } = JSON.parse(env.CADREGA_CHECK_IMAGE ?? "null") ?? {};
  if (root !== checkout || typeof image !== "string") throw new Error("missing repository check image");
  checkShellEnvironment(image, env);
  if (checkDataIdentity(env.CADREGA_DATA_DIR) !== env.CADREGA_CHECK_DATA) throw new ShieldRefusal("paired window has no check data proof");
  const verified = readImage(image);
  if (verified.dev !== dev || verified.ino !== ino || digest(verified.code) !== sha256 ||
      !verified.code.includes(imageMarker) || !verified.code.includes(`cadrega-shield-root=${checkoutId(checkout)};`)) {
    throw new Error("paired window image differs from the checked image");
  }
  return image;
}

function relayEnvironment(args, env) {
  const folder = realpathSync(process.cwd());
  const home = dirname(folder);
  const scratch = dirname(home);
  const port = /^\d{1,5}$/;
  const fixed = ["dev", "--local", "--ip", "127.0.0.1", "--port", args[5], "--inspector-ip", "127.0.0.1",
    "--inspector-port", args[9], "--persist-to", args[11], "--show-interactive-dev-session=false", "--live-reload=false"];
  if (args.length !== fixed.length || fixed.some((word, index) => args[index] !== word) ||
      !port.test(args[5]) || !port.test(args[9]) || folder !== join(scratch, "wrangler-home", "worker") ||
      dirname(scratch) !== realpathSync(tmpdir()) || !/^cadrega-(?:app|passo1)-check-[A-Za-z0-9]{6}$/.test(basename(scratch)) ||
      basename(args[11]) !== "relay-state" || realpathSync(dirname(args[11])) !== scratch) {
    throw new ShieldRefusal("the check relay requires S1's or passo 1's temporary folder and fixed loopback arguments");
  }
  return {
    ...Object.fromEntries(Object.entries(env).filter(([key]) =>
      ["CADREGA_CHECK_AUDIT_DIR", "TMPDIR", "LANG", "LC_ALL"].includes(key))),
    HOME: home, CFFIXED_USER_HOME: home, XDG_CONFIG_HOME: home, PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    ELECTRON_RUN_AS_NODE: "1", WRANGLER_LOG_PATH: join(home, "logs"),
    WRANGLER_SEND_METRICS: "false", WRANGLER_SEND_ERROR_REPORTS: "false", DO_NOT_TRACK: "1",
    WRANGLER_HIDE_BANNER: "true", WRANGLER_NO_SKILLS_UPDATE_PROMPTS: "true",
    X_LOCAL_EXPLORER: "false", X_LOCAL_OBSERVABILITY: "false", CI: "1", NO_COLOR: "1",
  };
}

export function checkTarget(kind, target, args, env, receipt) {
  if (kind === "shell") {
    const checked = checkShellEnvironment(target, env);
    delete checked.CADREGA_CHECK_IMAGE;
    return stageShell(target, args, checked, receipt);
  }
  if (kind === "node" && nodeChecks.has(target)) {
    const checked = target === "connect-relay" ? relayEnvironment(args, env) : env;
    return [process.execPath, [fileURLToPath(new URL(nodeChecks.get(target), import.meta.url)), ...args], checked];
  }
  if (kind === "electron" && target === "benchmark" && args.length === 1 && /^\d{1,5}$/.test(args[0])) {
    const electron = createRequire(import.meta.url)("electron");
    return [electron, [
      fileURLToPath(new URL("./shell/bench-electron.cjs", import.meta.url)),
      "--use-mock-keychain",
      `--remote-debugging-port=${args[0]}`,
    ], privateCheckEnvironment(shieldedEnvironment({ ...env, CADREGA_SHELL_SHIELD: "1" }), receipt)];
  }
  throw new Error("unknown supervised check target");
}

const anchorMarker = ".cadrega-check-anchor-v1";

function identity(directory) {
  const info = lstatSync(directory, { bigint: true });
  if (!info.isDirectory() || info.uid !== BigInt(process.getuid()) || (info.mode & 0o777n) !== 0o700n ||
      realpathSync(directory) !== directory) return;
  return { dev: String(info.dev), ino: String(info.ino) };
}

export function markAnchor(directory, pid, launcher = null) {
  const stamp = identity(directory);
  if (!stamp) throw new Error("invalid check anchor directory");
  writeFileSync(join(directory, anchorMarker), JSON.stringify({ directory, pid, launcher, ...stamp }), { flag: "wx", mode: 0o600 });
}

export function cleanAnchor(directory, scope) {
  try {
    const stamp = identity(directory);
    if (!stamp) return false;
    const file = join(directory, anchorMarker);
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o600) return false;
    const proof = JSON.parse(readFileSync(file, "utf8"));
    if (proof.directory !== directory || proof.dev !== stamp.dev || proof.ino !== stamp.ino ||
        !Number.isSafeInteger(proof.pid) || proof.pid < 2 || !scope(proof.pid, proof.launcher)) return false;
    const after = identity(directory);
    if (after?.dev !== stamp.dev || after.ino !== stamp.ino) return false;
    rmSync(directory, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

export function reapAnchors(parent) {
  // Check pid occupancy without signalling anyone or reading command lines.
  const pids = new Set(execFileSync("/bin/ps", ["-axo", "pid=,pgid="], { encoding: "utf8" }).trim().split(/\s+/).map(Number));
  for (const entry of readdirSync(parent, { withFileTypes: true })) {
    if (entry.isDirectory() && /^check-anchor-[A-Za-z0-9]{6}$/.test(basename(entry.name))) {
      cleanAnchor(join(parent, entry.name), (pid, launcher) => !pids.has(pid) && !pids.has(launcher));
    }
  }
}
