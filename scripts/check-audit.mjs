// Run only after the conductor approves a live scene. The observer runs first.
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { auditEvidence, cleanAuditAnchors, differedOnceIn, frontmostChange, observerDeliveryLimit, observerSampleLimit, readAuditAnchors, watchAuditSamples, windowAboveShield } from "./check-audit-evidence.mjs";

const root = realpathSync(new URL("../", import.meta.url));
const scenes = new Map([["S1", { script: "scripts/connect/app-check.mjs" }]]);
// S1 with the browser tabs of a Computer (docs/connect.md, «Le schede del browser di un Computer»):
// the same script and the same processes; its numbers go to s1-schede.json here.
scenes.set("S1-schede", { script: "scripts/connect/app-check.mjs", args: ["--schede"] });
for (const [name, mode, nativeWindow] of [
  ["B4-signal", "signal", false],
  ["B4-signal-clean", "signal-clean", false],
  ["B4-clean", "ordinary", true],
  ["B4-conflict", "check", true],
  ["B4-question", "question", true],
  ["B4-shell-question", "shell-question", true],
]) {
  scenes.set(name, { script: "scripts/shell/quit-check.mjs", args: [mode],
    evidence: { pairedWindow: false, nativeWindow } });
}
scenes.set("riposo", { script: "scripts/shell/riposo-check.mjs", args: [],
  evidence: { pairedWindow: false, nativeWindow: true } });
scenes.set("chat-doppia", { script: "scripts/shell/chat-doppia-check.mjs", args: [],
  evidence: { pairedWindow: false, nativeWindow: true } });
// Group 1 of the one window (two installations, a window per step): its own arguments (`--only=`).
scenes.set("passo1", { script: "scripts/connect/passo1-check.mjs",
  evidence: { pairedWindow: false, nativeWindow: true, shells: "several" } });
const [name, output, ownerText, ...args] = process.argv.slice(2);
const owner = Number(ownerText);
const selected = scenes.get(name);
if (!selected || !output || !Number.isSafeInteger(owner) || owner < 2 || (selected.args && args.length)) {
  throw new Error(`Usage: node scripts/check-audit.mjs <${[...scenes.keys()].join("|")}> <new output directory> <expected frontmost PID> [S1 or passo1 arguments]`);
}
const out = resolve(output);
const temporary = realpathSync(tmpdir());
mkdirSync(out, { mode: 0o700 });
const write = (name, value) => writeFileSync(join(out, name), JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
const append = (name, value) => appendFileSync(join(out, name), JSON.stringify(value) + "\n", { mode: 0o600 });
const now = () => new Date().toISOString();
const git = (...args) => execFileSync("/usr/bin/git", args, { cwd: root, encoding: "utf8" }).trim();
const started = now();
write("start.json", { name, started, owner, commit: git("rev-parse", "HEAD"), status: git("status", "--porcelain=v1") });

const observer = join(out, "check-observer");
const info = join(out, "observer-info.plist");
writeFileSync(info, '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>tools.cadrega.check-observer</string><key>LSBackgroundOnly</key><true/></dict></plist>', { mode: 0o600 });
try {
  execFileSync("/usr/bin/xcrun", ["swiftc", "-module-cache-path", join(out, "swift-cache"),
    "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", info,
    fileURLToPath(new URL("./check-observer.swift", import.meta.url)), "-o", observer], { stdio: "inherit" });
} catch (error) {
  write("end.json", { ended: now(), violation: String(error) });
  throw error;
}
const stream = spawn(observer, [], {
  stdio: ["ignore", "pipe", "inherit"],
});
const observerDone = new Promise((done) => stream.once("close", done));
const lines = createInterface({ input: stream.stdout });
const agents = new Set(["SecurityAgent", "UserNotificationCenter", "CoreServicesUIAgent"]);
let scene;
let latest;
let baseline;
const samples = watchAuditSamples();
let lastFront;
let frontChange;
const windowOwners = new Set();
const windowIds = new Set();
let violation;
let finished = false;
const groupIds = new Set();
const stop = (why) => {
  if (violation) return;
  violation = why;
  scene?.kill("SIGTERM");
};
function processRows() {
  const rows = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,pgid="], { encoding: "utf8" });
  return rows.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number))
    .map(([pid, ppid, group]) => ({ pid, ppid, group }));
}
function members() {
  for (const { group } of readAuditAnchors(out)) groupIds.add(group);
  return groupIds.size ? processRows().filter(({ group }) => groupIds.has(group)) : [];
}
lines.on("line", (line) => {
  if (finished) return;
  try {
    const receivedAt = now();
    const event = JSON.parse(line);
    if (event.event === "observer-error") {
      stop(event.reason);
      return;
    }
    if (event.event !== "activation" && event.event !== "sample") throw new Error("unknown observer event");
    if (event.event === "sample") {
      if (!Number.isFinite(Date.parse(event.time))) throw new Error("invalid observer wall time");
      const gap = samples.record(event.sampledAt);
      if (gap === "sample") stop(`observer sample gap exceeded ${observerSampleLimit} ms`);
      if (gap === "delivery") stop(`observer delivery gap exceeded ${observerDeliveryLimit} ms`);
    }
    const group = members();
    const change = frontmostChange(event, owner, group);
    if (event.event === "activation" || event.front !== lastFront)
      append("frontmost.jsonl", { time: event.time, front: event.front, name: event.frontName, event: event.event,
        supervised: change?.supervised ?? false, group: change?.group ?? null });
    lastFront = event.front;
    if (change && !frontChange) {
      frontChange = change;
      const supervision = change.supervised ? `supervised group ${change.group}` : "outside the supervised groups";
      stop(`the frontmost app changed during the audit: ${change.name ?? "unknown"} (PID ${change.pid}, ${supervision})`);
    }
    if (event.event === "activation") return;
    latest = event;
    const pids = new Set(group.map(({ pid }) => pid));
    const windows = event.windows.filter((w) => pids.has(w.pid) || agents.has(w.owner));
    if (!baseline) {
      baseline = event;
      write("baseline.json", event);
      for (const window of event.windows) {
        windowOwners.add(window.pid);
        windowIds.add(window.id);
      }
    } else {
      if (event.shieldLevel !== baseline.shieldLevel) stop("observer changed the shield level");
      for (const window of event.windows) {
        if (!windowOwners.has(window.pid)) {
          windowOwners.add(window.pid);
          const supervised = pids.has(window.pid);
          append("new-window-owners.jsonl", { time: event.time, ...window, supervised });
          if (!supervised) stop(`unexpected new window owner: ${window.owner ?? "unknown"} (PID ${window.pid})`);
        }
        if (!windowIds.has(window.id) && agents.has(window.owner)) stop("a new system prompt window appeared");
        windowIds.add(window.id);
      }
    }
    append("observer.jsonl", { time: event.time, sampledAt: event.sampledAt, receivedAt, shieldLevel: event.shieldLevel, front: event.front, group, windows });
    if (pids.has(event.front)) stop("a supervised process became frontmost");
    const raised = windowAboveShield(windows, pids, event.shieldLevel);
    if (raised) stop(`a supervised window rose above the shield (PID ${raised.pid}, layer ${raised.layer}, shield ${event.shieldLevel})`);
  } catch (error) {
    stop(String(error));
  }
});
stream.once("error", (error) => stop(String(error)));
stream.once("close", () => { if (!finished) stop("the observer stopped early"); });

const interrupt = () => stop("audit interrupted");
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
let outcome;
// The shield's process readings that differed once (check-audit-evidence.mjs `shieldEvidence`):
// reported in the outcome however the run ends, never a failure by themselves.
let differedOnce;
const checkSampling = () => { if (samples.stalled()) stop(`observer delivery stalled for more than ${observerDeliveryLimit} ms`); };
const watchdog = setInterval(checkSampling, 100);
try {
  for (let attempt = 0; !latest && !violation && attempt < 25; attempt++) await wait(100);
  if (!latest || latest.front !== owner) throw new Error("the expected owner app was not frontmost before the scene");
  checkSampling();
  if (violation) throw new Error(violation);
  scene = spawn(process.execPath, [join(root, selected.script), ...(selected.args ?? args)], {
    cwd: root, env: { ...process.env, CADREGA_CHECK_AUDIT_DIR: out }, stdio: "inherit",
  });
  outcome = await new Promise((done, reject) => {
    scene.once("exit", (code, signal) => done({ code, signal }));
    scene.once("error", reject);
  });
  let remaining = members();
  for (let attempt = 0; remaining.length && attempt < 50; attempt++) {
    await wait(100);
    remaining = members();
  }
  if (remaining.length) stop("supervised members remained after scene exit");
  // Require a sample after teardown. An observer that stopped on the last
  // scene tick must still be detected even when the scene exits promptly.
  const atTeardown = now();
  const sampleDeadline = performance.now() + observerDeliveryLimit;
  // A line received after teardown may still have been buffered before it.
  while (!violation && latest?.time < atTeardown && performance.now() < sampleDeadline) await wait(50);
  if (latest?.time < atTeardown) stop("the observer did not emit a fresh sample after teardown");
  checkSampling();
  const sampling = samples.evidence();
  clearInterval(watchdog);
  if (latest?.front !== owner) stop("the expected owner app was not frontmost after the scene");
  if (!groupIds.size) stop("the scene produced no supervisor receipts");
  const anchors = readAuditAnchors(out);
  let result;
  let cleanup;
  try {
    result = auditEvidence(out, remaining.length ? [] : anchors, temporary, selected.evidence);
    differedOnce = result.evidence.differedOnce;
  } finally {
    cleanup = cleanAuditAnchors(anchors, scene.pid, temporary, processRows());
  }
  const { cleaned, leftovers } = cleanup;
  if (leftovers.length) stop("a supervisor directory remained");
  if (readdirSync(out).some((file) => /^anchor-\d+\.error\.log$/.test(file))) stop("a supervisor could not record audit evidence");
  const refused = readdirSync(out).filter((file) => /^anchor-\d+\.end\.json$/.test(file)).find((file) =>
    JSON.parse(readFileSync(join(out, file), "utf8")).code === 79);
  if (refused) stop("shield violation in supervised group " + refused.match(/\d+/)[0]);
  if (result.evidence.failures.length) stop(result.evidence.failures[0]);
  write("end.json", { ended: now(), outcome, violation, remaining, cleaned, leftovers, sampling, ...result,
    front: latest?.front, frontmostChange: frontChange });
  process.exitCode = violation ? 1 : outcome.code ?? 1;
} catch (error) {
  // When the evidence itself could not be computed, the lines are read from the groups' own logs.
  write("end.json", { ended: now(), outcome, violation: violation ?? String(error), front: latest?.front, frontmostChange: frontChange,
    differedOnce: differedOnce ?? differedOnceIn(out) });
  process.exitCode = 1;
} finally {
  finished = true;
  clearInterval(watchdog);
  process.off("SIGINT", interrupt);
  process.off("SIGTERM", interrupt);
  stream.kill("SIGTERM");
  await observerDone;
}
