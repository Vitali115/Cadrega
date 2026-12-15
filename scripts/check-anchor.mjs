// Every signal is sent here, from inside the private session the launcher created.
// No command accepts a PID. Even if the session leader dies, it cannot send to a reused group.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, closeSync, existsSync, fstatSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { createHash } from "node:crypto";
import { Socket } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { StringDecoder } from "node:string_decoder";
import { checkTarget, markAnchor, cleanAnchor } from "./check-target.mjs";
import { isShieldRefusal, profileRefusalLines } from "./check-audit-evidence.mjs";

const [, , mode, receipt, timeoutText, kind, target, ...args] = process.argv;
const timeout = Number(timeoutText);
const async = mode === "pipe";
const forwarded = [4, 5, 6];
const continued = new Set(["SIGTERM", "SIGINT", "SIGHUP"]);
const direct = new Set([...continued, "SIGKILL"]);
const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
if (kind === "node") childEnv.ELECTRON_RUN_AS_NODE = "1";
delete childEnv.NODE_OPTIONS;
if (kind === "shell" && childEnv.CADREGA_ANCHOR_NODE_OPTIONS) childEnv.NODE_OPTIONS = childEnv.CADREGA_ANCHOR_NODE_OPTIONS;
delete childEnv.CADREGA_ANCHOR_NODE_OPTIONS;
let status = 1;
let ending = false;
let grace;
let timer;
let child;
let executionImage;
let imageFolderIdentity;
let orphaned = false;
let privateDirectory;

const group = spawnSync("/bin/ps", ["-o", "pgid=,tty=", "-p", String(process.pid)], { encoding: "utf8" });
const [groupId, terminal] = group.stdout.trim().split(/\s+/);
if (group.status !== 0 || Number(groupId) !== process.pid || !["??", "?"].includes(terminal)) {
  const error = "the check supervisor requires its own process group without a terminal";
  if (async) writeFileSync(receipt, JSON.stringify({ error }));
  else console.error(error);
  process.exit(1);
}

privateDirectory = realpathSync(dirname(receipt));
const launcher = process.ppid;
markAnchor(privateDirectory, process.pid, launcher);

function removeOwnImage() {
  if (executionImage?.startsWith(privateDirectory + "/shield-image-")) {
    const folder = dirname(executionImage);
    const info = lstatSync(folder, { throwIfNoEntry: false });
    if (info?.isDirectory() && realpathSync(folder) === folder && info.dev === imageFolderIdentity?.dev &&
        info.ino === imageFolderIdentity.ino) {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}

const auditDir = childEnv.CADREGA_CHECK_AUDIT_DIR;
const auditReceipt = { group: process.pid, launcher, directory: privateDirectory, started: new Date().toISOString() };
function auditPath(name) {
  return join(auditDir, `anchor-${process.pid}${name}`);
}
function auditEnd(code, signal) {
  if (!auditDir) return;
  writeFileSync(auditPath(".end.json"), JSON.stringify({ ended: new Date().toISOString(), code, signal }), { mode: 0o600 });
}

function auditSafely(record) {
  try {
    record();
  } catch (error) {
    console.error(`cannot record audit evidence: ${error.message}`);
    try { appendFileSync(auditPath(".error.log"), String(error) + "\n", { mode: 0o600 }); } catch {}
  }
}

function recordAuditAnchor() {
  if (!auditDir) return;
  const next = auditPath(".json.tmp");
  writeFileSync(next, JSON.stringify(auditReceipt), { mode: 0o600 });
  renameSync(next, auditPath(".json"));
}
auditSafely(recordAuditAnchor);

function remaining() {
  const ps = spawnSync("/bin/ps", ["-axo", "pid=,pgid=,stat="], { encoding: "utf8" });
  if (ps.status !== 0) return true;
  return ps.stdout.split("\n").some((line) => {
    const [pid, group, state] = line.trim().split(/\s+/);
    return Number(group) === process.pid && Number(pid) !== process.pid && Number(pid) !== ps.pid && !state?.startsWith("Z");
  });
}

function finish(force = false) {
  if (force) {
    // SIGTERM from the supervisor is the first pass. SIGKILL never escapes this session.
    removeOwnImage();
    if (orphaned && process.ppid !== launcher) cleanAnchor(privateDirectory, (pid) => pid === process.pid);
    if (!orphaned) {
      try { writeFileSync(receipt + ".forced", ""); }
      catch (error) { console.error("cannot record forced supervisor exit:", error.message); }
    }
    process.kill(0, "SIGKILL");
    return;
  }
  if (ending) return;
  ending = true;
  clearTimeout(timer);
  // As a member of the group the anchor receives this too. It handles it until cleanup ends.
  process.kill(0, "SIGTERM");
  const deadline = Date.now() + 3000;
  grace = setInterval(() => {
    if (!remaining()) {
      clearInterval(grace);
      removeOwnImage();
      if (orphaned && process.ppid !== launcher) cleanAnchor(privateDirectory, (pid) => pid === process.pid);
      process.exit(status);
    }
    if (Date.now() >= deadline) {
      finish(true);
    }
  }, 40);
}

for (const signal of continued) process.on(signal, () => {
  if (!ending) finish();
});
const control = async ? new Socket({ fd: 3, readable: true, writable: false }) : undefined;
if (control) {
  control.on("error", () => finish());
  const lines = createInterface({ input: control });
  lines.on("close", () => { orphaned = true; finish(); });
  lines.on("line", (line) => {
    if (line === "group SIGTERM") finish();
    else if (line === "group SIGKILL") finish(true);
    else if (line.startsWith("child ")) {
      const signal = line.slice(6);
      // Only the direct child of this anchor. libuv reaps it on this same event loop.
      if (direct.has(signal) && child?.exitCode === null && child.signalCode === null) child.kill(signal);
    }
  });
}

const refusalLines = new Set();
const decoder = new StringDecoder("utf8");
const stderrDestination = async ? forwarded[2] : 2;
let pendingLine = "";
let stderrTail = Buffer.alloc(0);
let readStderrFile;
let profile;
function captureStderr(bytes) {
  stderrTail = Buffer.concat([stderrTail, bytes]).subarray(-16384);
  const lines = (pendingLine + decoder.write(bytes)).split("\n");
  pendingLine = lines.pop().slice(-16384);
  for (const line of lines) if (isShieldRefusal(line)) refusalLines.add(line);
  if (auditDir) auditSafely(() => appendFileSync(auditPath(".stderr.log"), bytes, { mode: 0o600 }));
  try { writeSync(stderrDestination, bytes); } catch {}
}
function retainRefusal() {
  readStderrFile?.();
  const last = pendingLine + decoder.end();
  if (isShieldRefusal(last)) refusalLines.add(last);
  const temporary = dirname(privateDirectory);
  let collectionError;
  if (profile) {
    try {
      for (const line of profileRefusalLines(profile, temporary)) refusalLines.add(line);
    } catch (error) { collectionError = error.message; }
  }
  const lines = [...refusalLines];
  const detail = lines.length ? lines.join("\n") : "No shield refusal line arrived on the captured streams.";
  let path;
  try {
    path = auditDir ? auditPath(".violation.log") :
      join(mkdtempSync(join(temporary, "check-violation-")), "shield.log");
    writeFileSync(path, detail + "\n" +
      (collectionError ? `Profile log read failed: ${collectionError}\n` : "") +
      "Last stderr bytes:\n" + stderrTail.toString("utf8"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    collectionError = [collectionError, error.message].filter(Boolean).join("; ");
    path = undefined;
  }
  writeFileSync(receipt + ".violation", JSON.stringify({ detail, path, collectionError }), { mode: 0o600 });
}

try {
  const [executable, commandLine, executionEnv] = checkTarget(kind, target, args, childEnv, receipt);
  if (kind !== "node") profile = executionEnv.CADREGA_CHECK_DATA;
  if (auditDir) {
    const image = executionEnv.CADREGA_CHECK_IMAGE ? JSON.parse(executionEnv.CADREGA_CHECK_IMAGE) : undefined;
    if (kind === "shell" && image) auditReceipt.data = executionEnv.CADREGA_CHECK_DATA;
    auditReceipt.executable = executable;
    auditReceipt.sha256 = image?.sha256 ?? createHash("sha256").update(readFileSync(executable)).digest("hex");
    recordAuditAnchor();
  }
  imageFolderIdentity = executable.startsWith(privateDirectory + "/shield-image-") ? lstatSync(dirname(executable)) : undefined;
  const stdio = async ? [...forwarded] : ["inherit", "inherit", "inherit"];
  // A paired shell reroutes a pipe to its window logger, while it honors a
  // supplied log file. Capture both shapes without changing that distinction.
  if (fstatSync(stderrDestination).isFile()) {
    const fd = openSync(receipt + ".stderr", "wx+", 0o600);
    stdio[2] = fd;
    const buffer = Buffer.alloc(16384);
    let offset = 0;
    readStderrFile = () => {
      for (let size; (size = readSync(fd, buffer, 0, buffer.length, offset)); offset += size) {
        captureStderr(buffer.subarray(0, size));
      }
    };
    setInterval(readStderrFile, 50).unref();
  } else {
    stdio[2] = "pipe";
  }
  executionImage = executable;
  child = spawn(executable, commandLine, { stdio, env: executionEnv });
  child.stderr?.on("data", captureStderr);
  if (async) child.stderr?.once("close", () => closeSync(stderrDestination));
} catch (error) {
  if (async) writeFileSync(receipt, JSON.stringify({ error: error.message }));
  else console.error(error.message);
  process.exit(error.code === 79 ? 79 : 1);
}
child.on("error", (error) => {
  if (async) writeFileSync(receipt, JSON.stringify({ error: error.message }));
  else console.error(error.message);
  finish();
});
child.on("spawn", () => {
  // Drop the extra copies of the child's streams so EOF reaches the launcher.
  // Keep the supervisor's own standard descriptors occupied for libuv.
  if (async) {
    for (const fd of forwarded) {
      if (fd === forwarded[2]) continue;
      closeSync(fd);
    }
    writeFileSync(receipt, JSON.stringify({ pid: child.pid, executable: executionImage }));
  }
  if (timeout > 0) timer = setTimeout(() => {
    finish();
  }, timeout);
});
child.on("exit", (code, signal) => {
  status = code ?? 1;
  const report = () => {
    readStderrFile?.();
    writeFileSync(receipt + ".status", JSON.stringify({ code, signal }));
    auditSafely(() => auditEnd(code, signal));
    finish(code === 79);
  };
  if (code !== 79) return report();
  // A child can exit before libuv delivers its final stderr. A descendant
  // can also hold the pipe open. Give the buffered lines a bounded drain.
  ending = true;
  clearTimeout(timer);
  clearInterval(grace);
  const refused = () => {
    child.stderr?.off("close", refused);
    clearTimeout(drain);
    try { retainRefusal(); }
    catch (error) { console.error(`could not retain the shield refusal: ${error.message}`); }
    finally { report(); }
  };
  const drain = setTimeout(refused, 150);
  // Paired children release the launch pipe early. Leave their separate
  // logger the same bounded flush window before collecting its file.
  const hasPairedLog = profile && existsSync(join(JSON.parse(profile).path, "computers"));
  if (!hasPairedLog) {
    if (!child.stderr || child.stderr.closed) refused();
    else child.stderr.once("close", refused);
  }
});
