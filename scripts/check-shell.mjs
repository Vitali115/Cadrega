// The launch boundary for native shell checks. A shell from before the native shield cannot
// be run even with the right environment. Read its marker without executing it.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CheckProcesses, supervise, supervisorOutcome } from "./check-processes.mjs";
import { checkedShell, shieldedEnvironment, checkShellEnvironment, checkedPairedImage, checkDataIdentity, ShieldRefusal, reapAnchors } from "./check-target.mjs";

import { serveCheckPrompts } from "./check-prompts.mjs";

export { shieldedEnvironment };
export const shieldViolation = 79;
const anchor = fileURLToPath(new URL("./check-anchor.mjs", import.meta.url));
const owned = new CheckProcesses();
let failure;
const violation = new AbortController();
export const checkFailure = violation.signal;

export async function untilCheckFailure(work) {
  checkFailure.throwIfAborted();
  let ended;
  const incident = new Promise((_, reject) => {
    ended = () => reject(checkFailure.reason);
    checkFailure.addEventListener("abort", ended, { once: true });
  });
  try {
    return await Promise.race([incident, work()]);
  } finally {
    checkFailure.removeEventListener("abort", ended);
  }
}
const provisioned = new Map();
const provisionedHomes = new Map();

function checkedTemporaryParent(parent) {
  const base = realpathSync(parent);
  const temporary = realpathSync(tmpdir());
  if (base !== temporary && !base.startsWith(temporary + "/")) {
    throw new ShieldRefusal("check folders must be provisioned under the launcher temporary directory");
  }
  return base;
}

export function createCheckHome(parent = tmpdir()) {
  const home = mkdtempSync(join(checkedTemporaryParent(parent), "check-home-"));
  provisionedHomes.set(home, checkDataIdentity(home));
  return home;
}

export function createBundleCheckRoot() {
  const checkout = realpathSync(new URL("../", import.meta.url));
  const out = join(checkout, "out");
  mkdirSync(out, { recursive: true });
  if (realpathSync(out) !== out) throw new ShieldRefusal("bundle check requires this checkout's own out directory");
  return mkdtempSync(join(out, "bundle-check-"));
}

// A scene can seed this initially empty directory before launching the shell.
export function createCheckData(parent = tmpdir()) {
  const data = mkdtempSync(join(checkedTemporaryParent(parent), "check-data-"));
  provisioned.set(data, checkDataIdentity(data));
  return data;
}

/** Provision a single-use answer plan and evidence in the launcher's check profile. */
export function createCheckPromptChannel(data, answers) {
  if (failure || !provisioned.has(data) || provisioned.get(data) !== checkDataIdentity(data)) {
    throw new ShieldRefusal("prompt channel requires data provisioned by this check launcher");
  }
  const evidence = openSync(join(data, "prompt-evidence.jsonl"), "wx", 0o600);
  const identity = provisioned.get(data);
  return serveCheckPrompts(data, answers, (group) => !failure && owned.ownsPromptGroup(group, identity), (event) => {
    appendFileSync(evidence, JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n");
  }).then((channel) => ({
    async close() {
      try { await channel.close(); }
      finally { closeSync(evidence); }
    },
  }), (error) => {
    closeSync(evidence);
    throw error;
  });
}

function authoriseData(env) {
  const checked = { ...env };
  delete checked.CADREGA_CHECK_DATA;
  const data = checked.CADREGA_DATA_DIR;
  if (data) {
    const proof = provisioned.get(data);
    if (!proof || proof !== checkDataIdentity(data)) throw new ShieldRefusal("shield refuses a data folder this launcher did not create");
    checked.CADREGA_CHECK_DATA = proof;
  }
  return checked;
}

function failCheck(error) {
  if (failure) return;
  failure = error;
  console.error(failure.message);
  owned.signalGroups("SIGKILL");
  process.exitCode = 1;
  process.once("exit", () => { process.exitCode = 1; });
  violation.abort(failure);
}

function incident(pid, receipt) {
  let evidence;
  try { evidence = JSON.parse(readFileSync(receipt + ".violation", "utf8")); } catch {}
  const details = [evidence?.detail ?? "The supervisor did not record the refusal.",
    evidence?.path && `Shield evidence kept in ${evidence.path}`, evidence?.collectionError].filter(Boolean);
  failCheck(new ShieldRefusal([`shield violation from owned shell PID ${pid}`, ...details].join("\n")));
}

function newAnchorDirectory() {
  const parent = realpathSync(tmpdir());
  reapAnchors(parent);
  return mkdtempSync(join(parent, "check-anchor-"));
}

export function launchShell(binary, args, { env, sync = false, packagedLoggerHome, ...options } = {}) {
  if (failure) throw failure;
  shieldedEnvironment(env);
  const dataEnv = authoriseData(env);
  delete dataEnv.CADREGA_CHECK_LOGGER_HOME;
  if (packagedLoggerHome !== undefined) {
    const proof = provisionedHomes.get(packagedLoggerHome);
    if (!proof || proof !== checkDataIdentity(packagedLoggerHome)) throw new ShieldRefusal("packaged logger requires a home this launcher created");
    dataEnv.CADREGA_CHECK_LOGGER_HOME = proof;
  }
  const path = checkedShell(binary, args);
  const checked = checkShellEnvironment(path, dataEnv);
  if (sync) {
    const { timeout = 0, ...rest } = options;
    const dir = newAnchorDirectory();
    const receipt = join(dir, "start");
    try {
      const child = spawnSync(process.execPath, [anchor, "sync", receipt, String(timeout), "shell", path, ...args], {
        ...rest, env: { ...checked, NODE_OPTIONS: "", CADREGA_ANCHOR_NODE_OPTIONS: checked.NODE_OPTIONS ?? "", ELECTRON_RUN_AS_NODE: "1" }, detached: true, shell: false,
      });
      const outcome = supervisedOutcome(receipt, child.pid, child.status, child.signal);
      child.status = outcome.code;
      child.signal = outcome.signal;
      if (failure) throw failure;
      return child;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return launchInSession("shell", path, args, { ...options, env: checked }, checked.CADREGA_CHECK_DATA);
}

function readOutcome(receipt) {
  try {
    return JSON.parse(readFileSync(receipt + ".status", "utf8"));
  } catch {
    return undefined;
  }
}

function supervisedOutcome(receipt, pid, code, signal) {
  const reported = readOutcome(receipt);
  const forced = signal === "SIGKILL" && existsSync(receipt + ".forced");
  const { outcome, unexpected } = supervisorOutcome(reported, code, signal, forced);
  if (unexpected) failCheck(new Error(`check supervisor for child PID ${pid} ended unexpectedly (${signal ?? code})`));
  else if (outcome.code === shieldViolation) incident(pid, receipt);
  return outcome;
}

function launchInSession(kind, target, args, { env = process.env, stdio = ["pipe", "pipe", "pipe"], timeout = 0, ...options } = {}, promptIdentity) {
  if (failure) throw failure;
  const dir = newAnchorDirectory();
  const receipt = join(dir, "start");
  const streams = typeof stdio === "string" ? Array(3).fill(stdio) : stdio;
  if (streams.length !== 3 || streams.includes("ipc") || options.signal) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error("the check supervisor requires three streams and explicit cancellation");
  }
  // Slots 0–2 belong to the supervisor, 3 is its control pipe, and 4–6
  // carry the program's streams. All forwarding slots must be occupied.
  let lead, nullFd;
  try {
    if (streams.includes("ignore")) nullFd = openSync("/dev/null", "r+");
    const forward = Array.from(streams, (stream, index) =>
      stream === "ignore" ? nullFd : stream === "inherit" ? index : stream ?? "pipe");
    lead = spawn(process.execPath, [anchor, "pipe", receipt, String(timeout), kind, target, ...args], {
      ...options, env: { ...env, NODE_OPTIONS: "", CADREGA_ANCHOR_NODE_OPTIONS: kind === "shell" ? env.NODE_OPTIONS ?? "" : "", ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["ignore", "ignore", "inherit", "pipe", ...forward], detached: true, shell: false,
    });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  } finally {
    if (nullFd !== undefined) closeSync(nullFd);
  }
  const [, , , pipe, stdin, stdout, stderr] = lead.stdio;
  lead.on("error", () => {});
  pipe?.on("error", () => {});
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const deadline = performance.now() + 5000;
  let start;
  try {
    if (!lead.pid) throw new Error("the check supervisor did not start");
    do {
      try {
        start = JSON.parse(readFileSync(receipt, "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
      }
      if (start) break;
      Atomics.wait(pause, 0, 0, 10);
    } while (performance.now() < deadline);
    if (!start?.pid) throw new Error(start?.error ?? "the check supervisor did not start its child");
  } catch (error) {
    pipe?.end("group SIGKILL\n");
    lead.once("exit", () => rmSync(dir, { recursive: true, force: true }));
    if (!lead.pid) rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  const child = Object.assign(new EventEmitter(), {
    pid: start.pid, executable: start.executable, stdin, stdout, stderr,
    exitCode: null, signalCode: null,
    kill: (signal = "SIGTERM") => run.childSignal(signal),
    stop: () => run.groupSignal("SIGTERM"),
    unref: () => lead.unref(),
  });
  function send(scope, signal) {
    if (!["SIGTERM", "SIGINT", "SIGHUP", "SIGKILL"].includes(signal))
      throw new Error(`the check supervisor cannot send ${signal}`);
    if (run.done || pipe.destroyed) return false;
    pipe.write(`${scope} ${signal}\n`);
    return true;
  }
  const run = {
    pid: child.pid, group: lead.pid, done: false, promptIdentity,
    childSignal: (signal = "SIGKILL") => send("child", signal),
    groupSignal: (signal) => send("group", signal),
  };
  supervise(child, run);
  owned.record(child);
  lead.once("exit", (code, signal) => {
    run.done = true;
    const outcome = supervisedOutcome(receipt, child.pid, code, signal);
    rmSync(dir, { recursive: true, force: true });
    child.exitCode = outcome.code;
    child.signalCode = outcome.signal ?? null;
    child.emit("exit", child.exitCode, child.signalCode);
  });
  lead.once("close", () => child.emit("close", child.exitCode, child.signalCode));
  return child;
}

export function launchCheckNode(check, args, options) {
  // Let the headless supervisor fixture exercise the same peer admission as a shell.
  const promptIdentity = check === "supervisor-fixture" && args[0] === "prompt" ?
    authoriseData(options?.env ?? {}).CADREGA_CHECK_DATA : undefined;
  return launchInSession("node", check, args, options, promptIdentity);
}

export function launchBenchElectron(port, options) {
  return launchInSession("electron", "benchmark", [String(port)], options);
}

export function launchShellSync(binary, args, options) {
  return launchShell(binary, args, { ...options, sync: true });
}

export function launchLoggedShell(binary, args, env, log) {
  const fd = openSync(log, "a");
  try {
    return launchShell(binary, args, { env, stdio: ["ignore", fd, fd] });
  } finally {
    closeSync(fd);
  }
}

// Only usable by a running shielded helper. The child stays in the existing anchor's group.
export function launchPairedShell(key, env) {
  if (failure) throw failure;
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error("invalid paired Computer key");
  const executable = checkedPairedImage(env);
  return spawn(executable, ["--computer", key, "--", "--use-mock-keychain"], { stdio: ["ignore", "ignore", "pipe"], env, detached: false });
}
