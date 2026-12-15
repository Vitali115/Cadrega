import assert from "node:assert/strict";
import test from "node:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkDataIdentity, markAnchor } from "./check-target.mjs";
import { auditEvidence, cleanAuditAnchors, differedOnceIn, frontmostChange, profileRefusalLines, readAuditAnchors, shieldEvidence, watchAuditSamples, windowAboveShield } from "./check-audit-evidence.mjs";

const image = "shield pid 101: verified cadrega-shield-image-v3 [checkout]";
const mock = "helper shield pid 201: command line contains --use-mock-keychain";
const arm = "shield pid 101: shield.armed helper pid 201";
const window = "shield pid 101: window opened, Prohibited, active false, key-window false, main false";

test("audit requires each shell's verified image and mock-keychain helper acknowledgement before its window", () => {
  const nativeSetup = "shield pid 201: neutralized: publish the Services submenu";
  assert.deepEqual(shieldEvidence([[image, mock, nativeSetup, arm, window].join("\n")], 1), {
    failures: [], shells: ["101"], helpers: ["201"], differedOnce: [],
  });
  assert.match(shieldEvidence([[image, mock, window, arm].join("\n")], 1).failures[0], /opened before/);
  assert.match(shieldEvidence([[image, arm, window].join("\n")], 1).failures[0], /mock Keychain/);
  assert.match(shieldEvidence([[image, mock, arm, window].join("\n")]).failures[0], /3 shell images/);
});

test("a process reading that differed once is counted and reported, not a failure; one refused is", () => {
  const helper = "helper shield pid 201: process reading differed once: policy=0 process-policy=0 fresh-policy=-1 stage=activation policy sample";
  const shell = "2026-11-21T10:01:24.13Z shield pid 101: process reading differed once: policy=2 process-policy=-1 fresh-policy=-1 stage=window opened";
  const evidence = shieldEvidence([[image, mock, arm, helper, shell, window].join("\n")], 1);
  assert.deepEqual(evidence, { failures: [], shells: ["101"], helpers: ["201"], differedOnce: [helper, shell] });
  // Before the shell's own proof, its line is no proof of a shell: still one shell, still counted.
  assert.deepEqual(shieldEvidence([[shell, image, mock, arm, window].join("\n")], 1).shells, ["101"]);
  // Differing again at the next sample is a refusal, and that is a failure.
  const refused = "helper shield violation pid 201: application unavailable, active, or policy differs from Prohibited [stage=activation policy sample app=1 windows=1 active=0 policy=0 process-policy=0 fresh-policy=-1; before: stage=activation policy sample policy=0 process-policy=0 fresh-policy=-1]";
  assert.deepEqual(shieldEvidence([[image, mock, arm, helper, window, refused].join("\n")], 1).failures, ["a shield log reported a violation"]);
  // The outcome carries them however the run ends (check-audit.mjs).
  const audit = readFileSync(new URL("./check-audit.mjs", import.meta.url), "utf8");
  assert.match(audit, /differedOnce = result\.evidence\.differedOnce;/);
  assert.match(audit, /frontmostChange: frontChange,\n    differedOnce: differedOnce \?\? differedOnceIn\(out\) \}\);/);
});

test("when the evidence cannot be computed, the outcome still reads the differed lines from the groups' logs", (t) => {
  const out = temporary(t);
  const line = "helper shield pid 201: process reading differed once: policy=0 process-policy=0 fresh-policy=-1 stage=activation policy sample";
  writeFileSync(join(out, "anchor-11.stderr.log"), [image, line, window].join("\n") + "\n");
  writeFileSync(join(out, "anchor-12.stderr.log"), "nothing of the kind\n");
  // One that cannot be read is skipped; another file's lines are not taken.
  mkdirSync(join(out, "anchor-13.stderr.log"));
  writeFileSync(join(out, "anchor-14.json"), line + "\n");
  assert.deepEqual(differedOnceIn(out), [line]);
  // A folder that is not there: none, and no throw.
  assert.deepEqual(differedOnceIn(join(out, "absent")), []);
});

function temporary(t) {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "audit-evidence-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("retains the original refusing line from paired and host profile logs", (t) => {
  const root = temporary(t);
  const data = join(root, "data");
  const connect = join(data, "connect");
  const paired = join(data, "computers", "x".repeat(43));
  mkdirSync(data, { mode: 0o700 });
  mkdirSync(connect, { mode: 0o700 });
  mkdirSync(paired, { recursive: true, mode: 0o700 });
  const hostLine = "shield violation core pid 501: host rule";
  const pairedLine = "2000-01-01T00:00:01Z helper shield violation pid 502: window rule";
  writeFileSync(join(connect, "host.log"), hostLine + "\n", { mode: 0o600 });
  writeFileSync(join(paired, "window.log.1"), pairedLine + "\n", { mode: 0o600 });
  writeFileSync(join(paired, "window.log"), "ordinary noise\n", { mode: 0o600 });
  assert.deepEqual([...profileRefusalLines(checkDataIdentity(data), root)], [hostLine, pairedLine]);
  // A native refusal whose stderr, a full pipe, did not take its line leaves it in the profile
  // (apps/native/shield-backstop.h): it is retained with the others, the first.
  const keptLine = "helper shield violation pid 503: AppKit reported a key window";
  writeFileSync(join(data, "shield-refusals.log"), keptLine + "\nnot a refusal\n", { mode: 0o600 });
  assert.deepEqual([...profileRefusalLines(checkDataIdentity(data), root)], [keptLine, hostLine, pairedLine]);
  // As any private log: one others could have written is not evidence, and says so. The lines
  // of the other logs are retained all the same: the caller has them before it is told.
  chmodSync(join(data, "shield-refusals.log"), 0o644);
  const retained = [];
  assert.throws(() => { for (const line of profileRefusalLines(checkDataIdentity(data), root)) retained.push(line); },
    /shield-refusals\.log: invalid private check log/);
  assert.deepEqual(retained, [hostLine, pairedLine]);
  // And the other way round: the host's log not private, the kept line and the paired one retained.
  chmodSync(join(data, "shield-refusals.log"), 0o600);
  chmodSync(join(connect, "host.log"), 0o644);
  retained.length = 0;
  assert.throws(() => { for (const line of profileRefusalLines(checkDataIdentity(data), root)) retained.push(line); },
    /connect\/host\.log: invalid private check log/);
  assert.deepEqual(retained, [keptLine, pairedLine]);
});

test("S1 run seven passes with the preserved paired window evidence", (t) => {
  // Keep only the verified-image, mock-Keychain, acknowledgement and
  // window-open records (synthetic PIDs, fingerprint and timestamps). The paired records keep a timestamp prefix.
  const fixture = (name) => readFileSync(new URL(`./fixtures/check-audit-s1/${name}.txt`, import.meta.url));
  const root = temporary(t);
  const out = join(root, "audit");
  const data = join(root, "portatile");
  const key = "x".repeat(43);
  const folder = join(data, "computers", key);
  mkdirSync(out, { mode: 0o700 });
  mkdirSync(data, { mode: 0o700 });
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(out, "anchor-90000.stderr.log"), fixture("studio"));
  writeFileSync(join(out, "anchor-91000.stderr.log"), fixture("portatile"));
  writeFileSync(join(out, "anchor-91000.json"), JSON.stringify({ group: 91000, data: checkDataIdentity(data) }));
  // Also exercise rotation before finalization. No anchor end receipt exists.
  const [first, ...rest] = fixture("paired").toString("utf8").trimEnd().split("\n");
  writeFileSync(join(folder, "window.log.1"), first + "\n", { mode: 0o600 });
  writeFileSync(join(folder, "window.log"), rest.join("\n") + "\n", { mode: 0o600 });
  const { paired, evidence } = auditEvidence(out, readAuditAnchors(out), root);
  assert.deepEqual(paired, [`anchor-91000-paired-${key}.log`]);
  assert.deepEqual(readFileSync(join(out, paired[0])), fixture("paired"));
  assert.deepEqual(evidence, {
    failures: [], shells: ["90002", "91003", "92001"], helpers: ["90052", "8001", "11001", "91053", "92005"], differedOnce: [],
  });
});

test("quit audits require one shielded shell and use the scene's native-window expectation", (t) => {
  const out = temporary(t);
  const stderr = join(out, "anchor-101.stderr.log");
  const anchors = [{ group: 101, data: "the completed fixture already removed its profile" }];
  const signal = { pairedWindow: false, nativeWindow: false };
  const ordinary = { pairedWindow: false, nativeWindow: true };
  const armed = [image, mock, arm].join("\n") + "\n";
  writeFileSync(stderr, armed);
  assert.deepEqual(auditEvidence(out, anchors, out, signal), {
    paired: [], evidence: { failures: [], shells: ["101"], helpers: ["201"], differedOnce: [] },
  });
  assert.deepEqual(auditEvidence(out, anchors, out, ordinary).evidence.failures, ["shell 101 lacks image, helper or window evidence"]);
  writeFileSync(stderr, armed + window);
  assert.deepEqual(auditEvidence(out, anchors, out, ordinary).evidence.failures, []);
  assert.match(auditEvidence(out, anchors, out, signal).evidence.failures[0], /opened a native window/);
  writeFileSync(stderr, armed + armed.replaceAll("pid 101", "pid 102"));
  assert.match(auditEvidence(out, anchors, out, signal).evidence.failures[0], /more than one shell/);
  writeFileSync(stderr, [image, arm].join("\n"));
  assert.match(auditEvidence(out, anchors, out, signal).evidence.failures[0], /lacks mock Keychain/);
});

test("a scene declared with several shells needs each one's whole evidence, and the quit scenes still one", (t) => {
  const out = temporary(t);
  const anchors = [{ group: 101, data: "removed" }, { group: 102, data: "removed" }];
  const several = { pairedWindow: false, nativeWindow: true, shells: "several" };
  const one = (pid, helper, opened = true) => [image, mock, arm, ...(opened ? [window] : [])].join("\n")
    .replaceAll("pid 101", `pid ${pid}`).replaceAll("pid 201", `pid ${helper}`) + "\n";
  writeFileSync(join(out, "anchor-101.stderr.log"), one(101, 201));
  writeFileSync(join(out, "anchor-102.stderr.log"), one(102, 202));
  assert.deepEqual(auditEvidence(out, anchors, out, several).evidence.failures, []);
  assert.match(auditEvidence(out, anchors, out, { pairedWindow: false, nativeWindow: true }).evidence.failures[0], /more than one shell/);
  writeFileSync(join(out, "anchor-102.stderr.log"), one(102, 202, false));
  assert.deepEqual(auditEvidence(out, anchors, out, several).evidence.failures, ["shell 102 lacks image, helper or window evidence"]);
});

test("audit refuses aliased logs and detects a timestamped paired violation", (t) => {
  const root = temporary(t);
  const out = join(root, "audit");
  const data = join(root, "data");
  const folder = join(data, "computers", "x".repeat(43));
  mkdirSync(out);
  mkdirSync(data, { mode: 0o700 });
  mkdirSync(folder, { recursive: true });
  const outside = join(root, "other.log");
  writeFileSync(outside, "outside");
  symlinkSync(outside, join(folder, "window.log"));
  const result = auditEvidence(out, [{ group: 7, data: checkDataIdentity(data) }], root);
  assert.deepEqual(result.paired, []);
  assert.match(result.evidence.failures[0], /could not collect paired logs/);
  assert.ok(shieldEvidence(["2000-01-01T00:00:01Z helper shield violation pid 92005: activation"], 0)
    .failures.includes("a shield log reported a violation"));
});

test("audit cleans only the completed supervisors marked for its own launcher", (t) => {
  const root = temporary(t);
  const record = (group, recordedLauncher) => {
    const directory = mkdtempSync(join(root, "check-anchor-"));
    markAnchor(directory, group, recordedLauncher);
    return { directory, group, launcher: 51 };
  };
  const owned = record(71, 51), occupied = record(72, 51), foreign = record(73, 52);
  // This group number is still occupied by a child. Keep its directory even if the anchor is gone.
  assert.deepEqual(cleanAuditAnchors([owned, occupied, foreign], 51, root, [{ pid: 101, group: 72 }]), {
    cleaned: [owned.directory], leftovers: [occupied.directory, foreign.directory],
  });
  assert.equal(existsSync(owned.directory), false);
  assert.equal(existsSync(occupied.directory), true);
  assert.equal(existsSync(foreign.directory), true);
});

test("a frontmost change reports the app, PID and observed group membership", () => {
  const event = { time: "2026-11-20T13:47:00Z", front: 22, frontName: "Fixture Browser" };
  const result = { time: event.time, name: event.frontName, pid: 22, supervised: false, group: null };
  assert.equal(frontmostChange(event, 22, []), undefined);
  assert.deepEqual(frontmostChange(event, 21, []), result);
  assert.deepEqual(frontmostChange(event, 21, [{ pid: 22, group: 99 }]), { ...result, supervised: true, group: 99 });
});

test("the window audit checks the shield level regardless of alpha", () => {
  const shield = -2147483624;
  const owned = new Set([10]);
  const harmless = [{ pid: 9, layer: 0, alpha: 1 }, { pid: 10, layer: shield, alpha: 1 }];
  assert.equal(windowAboveShield(harmless, owned, shield), undefined);
  for (const layer of [shield + 1, 0]) {
    const raised = { pid: 10, layer, alpha: 0 };
    assert.equal(windowAboveShield([...harmless, raised], owned, shield), raised);
  }
  assert.throws(() => windowAboveShield([], owned, undefined), /did not report the shield level/);
});

test("delivery jitter on a loaded audit does not count as missing samples", () => {
  let receivedAt = 0;
  const watch = watchAuditSamples(() => receivedAt);
  assert.equal(watch.record(1000), undefined);
  receivedAt = 780;
  assert.equal(watch.stalled(), false);
  for (const at of [1150, 1300, 1450, 1600, 1750]) {
    assert.equal(watch.record(at), undefined);
  }
  assert.deepEqual(watch.evidence(), { largestSampleGap: 150, largestDeliveryGap: 780 });
});

test("the audit stops when no sample is delivered within the watchdog bound", () => {
  let receivedAt = 0;
  const watch = watchAuditSamples(() => receivedAt);
  watch.record(1000);
  receivedAt = 1501;
  assert.equal(watch.stalled(), true);
  assert.equal(watch.record(1150), "delivery");
  assert.equal(watch.evidence().largestDeliveryGap, 1501);
});

test("a buffered batch cannot hide a gap at the observer", () => {
  const watch = watchAuditSamples(() => 0);
  assert.equal(watch.record(1000), undefined);
  assert.equal(watch.record(1150), undefined);
  assert.equal(watch.record(1751), "sample");
  assert.throws(() => watch.record(1750), /invalid observer sample time/);
});
