import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { checkDataIdentity, cleanAnchor } from "./check-target.mjs";

export function readAuditAnchors(out) {
  return readdirSync(out).flatMap((file) => {
    const group = file.match(/^anchor-(\d+)\.json$/);
    if (!group) return [];
    const anchor = JSON.parse(readFileSync(join(out, file), "utf8"));
    if (anchor.group !== Number(group[1])) throw new Error("invalid audit supervisor receipt");
    return [anchor];
  });
}

function privateLog(folder, name) {
  const file = join(folder, name);
  if (!lstatSync(file, { throwIfNoEntry: false })) return;
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid() ||
        (info.mode & 0o777) !== 0o600 || info.size > (1 << 20)) {
      throw new Error("invalid private check log");
    }
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

function checkedProfile(data, temporary) {
  const { path } = JSON.parse(data);
  if (!path.startsWith(temporary + "/") || checkDataIdentity(path) !== data)
    throw new Error("check data folder changed or is outside the check temporary directory");
  return path;
}

function* pairedLogs(path) {
  const computers = join(path, "computers");
  const directory = lstatSync(computers, { throwIfNoEntry: false });
  if (!directory) return;
  if (!directory.isDirectory() || realpathSync(computers) !== computers)
    throw new Error("invalid paired window directory");
  for (const entry of readdirSync(computers, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9_-]{43}$/.test(entry.name)) continue;
    const folder = join(computers, entry.name);
    if (realpathSync(folder) !== folder) throw new Error("aliased paired window directory");
    const parts = [privateLog(folder, "window.log.1"), privateLog(folder, "window.log")].filter(Boolean);
    if (parts.length) yield [entry.name, Buffer.concat(parts)];
  }
}

function shieldLine(record) {
  // The paired shell's window logger prefixes each line with UTC.
  return record.replace(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z /, "");
}

export function isShieldRefusal(record) {
  return /^(?:shield|helper shield) violation\b/.test(shieldLine(record));
}

export function* profileRefusalLines(data, temporary) {
  const path = checkedProfile(data, temporary);
  // Each log by itself: one that is not a private log (its mode, a second link, too large) is
  // said at the end, and does not keep the refusal lines of the others from being retained.
  const invalid = [];
  function* linesOf(name, read) {
    try {
      const log = read();
      if (log) yield* log.toString("utf8").split("\n").filter(isShieldRefusal);
    } catch (error) {
      invalid.push(`${name}: ${error.message}`);
    }
  }
  // What a native refusal left here because its stderr, a full pipe, did not take the line
  // (apps/native/shield-backstop.h `shield_keep_refusal`): read as the other private logs are.
  yield* linesOf("shield-refusals.log", () => privateLog(path, "shield-refusals.log"));
  const connect = join(path, "connect");
  if (lstatSync(connect, { throwIfNoEntry: false })?.isDirectory() && realpathSync(connect) === connect) {
    yield* linesOf("connect/host.log", () => privateLog(connect, "host.log"));
  }
  let paired = [];
  try {
    paired = [...pairedLogs(path)];
  } catch (error) {
    invalid.push(`computers: ${error.message}`);
  }
  for (const [key, log] of paired) yield* linesOf(`computers/${key}`, () => log);
  if (invalid.length) throw new Error(invalid.join("; "));
}

// `shells: "several"`: a scene that starts more than one shell of its own (passo 1: two
// installations, a window per step); each still needs its whole evidence. Every other scene
// without a paired window (the quit scenes, chat-doppia) starts exactly one.
export function auditEvidence(out, anchors, temporary, { pairedWindow = true, nativeWindow = true, shells = "one" } = {}) {
  const failures = [];
  const paired = [];
  for (const { group, data } of pairedWindow ? anchors : []) {
    if (!data) continue;
    try {
      for (const [key, log] of pairedLogs(checkedProfile(data, temporary))) {
        const file = `anchor-${group}-paired-${key}.log`;
        writeFileSync(join(out, file), log, { flag: "wx", mode: 0o600 });
        paired.push(file);
      }
    } catch (error) {
      failures.push(`could not collect paired logs for group ${group}: ${error.message}`);
    }
  }
  const logs = readdirSync(out).filter((file) => /^anchor-\d+\.stderr\.log$/.test(file));
  const read = (file) => readFileSync(join(out, file), "utf8");
  const pairedText = paired.map(read);
  const evidence = shieldEvidence([...logs.map(read), ...pairedText], pairedWindow ? 3 : 1, nativeWindow);
  if (pairedWindow) {
    if (!paired.length) failures.push("S1 produced no paired window log");
    else if (shieldEvidence(pairedText, 1).failures.length && !evidence.failures.length)
      failures.push("S1 paired window log lacks its own complete shield evidence");
  } else if (shells !== "several" && evidence.shells.length > 1) failures.push("the quit scene started more than one shell");
  evidence.failures.unshift(...failures);
  return { paired, evidence };
}

export function cleanAuditAnchors(anchors, launcher, temporary, processes) {
  const occupied = new Set(processes.flatMap(({ pid, group }) => [pid, group]));
  const cleaned = [];
  const leftovers = [];
  for (const { group, directory, launcher: recordedLauncher } of anchors) {
    if (!lstatSync(directory, { throwIfNoEntry: false })) continue;
    if (recordedLauncher === launcher && dirname(directory) === temporary &&
        /^check-anchor-[A-Za-z0-9]{6}$/.test(basename(directory)) &&
        cleanAnchor(directory, (pid, parent) =>
          pid === group && parent === launcher && !occupied.has(pid) && !occupied.has(parent))) {
      cleaned.push(directory);
    } else {
      leftovers.push(directory);
    }
  }
  return { cleaned, leftovers };
}

export function frontmostChange(event, expected, members) {
  if (event.front === expected) return;
  const process = members.find(({ pid }) => pid === event.front);
  return { time: event.time, pid: event.front, name: event.frontName ?? null,
    supervised: !!process, group: process?.group ?? null };
}

export function windowAboveShield(windows, pids, shieldLevel) {
  if (!Number.isSafeInteger(shieldLevel)) throw new Error("observer did not report the shield level");
  return windows.find((window) => pids.has(window.pid) && window.layer > shieldLevel);
}

export const observerSampleLimit = 600;
export const observerDeliveryLimit = 1500;

export function watchAuditSamples(now = () => performance.now()) {
  let sampledAt;
  let receivedAt;
  let largestSampleGap = 0;
  let largestDeliveryGap = 0;
  function deliveryAge() { return receivedAt === undefined ? 0 : now() - receivedAt; }
  return {
    record(at) {
      const received = now();
      if (!Number.isFinite(at) || at < 0 || (sampledAt !== undefined && at <= sampledAt))
        throw new Error("invalid observer sample time");
      const gap = sampledAt === undefined ? 0 : at - sampledAt;
      largestSampleGap = Math.max(largestSampleGap, gap);
      if (receivedAt !== undefined) largestDeliveryGap = Math.max(largestDeliveryGap, received - receivedAt);
      const late = receivedAt !== undefined && received - receivedAt > observerDeliveryLimit;
      sampledAt = at;
      receivedAt = received;
      if (gap > observerSampleLimit) return "sample";
      if (late) return "delivery";
    },
    stalled() {
      return deliveryAge() > observerDeliveryLimit;
    },
    evidence() {
      return { largestSampleGap, largestDeliveryGap: Math.max(largestDeliveryGap, deliveryAge()) };
    },
  };
}

// A shield's reading of its process by LaunchServices that differed once and was not refused
// (apps/desktop/native/shield-application.h, apps/shell/src/shield.rs `judge_process`): counted and
// reported, never a failure by itself; differing again at the next sample is a refusal.
export function isDifferedOnce(record) {
  return /^(?:helper )?shield pid \d+: process reading differed once: /.test(shieldLine(record));
}

// The `differed once` lines of the supervised groups' own logs, for an outcome whose evidence could
// not be computed (check-audit.mjs): never throws; a log that cannot be read is skipped. The paired
// windows' logs are collected inside the evidence, so their lines are not among these.
export function differedOnceIn(out) {
  try {
    return readdirSync(out)
      .filter((file) => /^anchor-\d+\.stderr\.log$/.test(file))
      .flatMap((file) => {
        try {
          return readFileSync(join(out, file), "utf8").split("\n").filter(isDifferedOnce);
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

export function shieldEvidence(logs, minimumShells = 3, nativeWindow = true) {
  const shells = new Map();
  const helpers = new Set();
  const failures = [];
  const differedOnce = [];
  let violated = false;
  for (const log of logs) {
    for (const record of log.split("\n")) {
      const line = shieldLine(record);
      if (isShieldRefusal(line)) violated = true;
      if (isDifferedOnce(line)) {
        differedOnce.push(record);
        continue;
      }
      const helper = line.match(/^helper shield pid (\d+): command line contains --use-mock-keychain$/);
      if (helper) helpers.add(helper[1]);
      const shell = line.match(/^shield pid (\d+): (.*)$/);
      if (!shell) continue;
      const [, pid, detail] = shell;
      // The shared AppKit backstop can log neutralization from either process.
      if (detail.startsWith("neutralized: ")) continue;
      const proof = shells.get(pid) ?? { image: false, acks: new Set(), opened: false };
      shells.set(pid, proof);
      if (detail.startsWith("verified cadrega-shield-image-v3 ")) proof.image = true;
      const ack = detail.match(/^shield\.armed helper pid (\d+)$/);
      if (ack) proof.acks.add(ack[1]);
      if (detail.startsWith("window opened,")) {
        proof.opened = true;
        if (!proof.image || !proof.acks.size) failures.push(`shell ${pid} opened before image verification or helper acknowledgement`);
      }
    }
  }
  if (shells.size < minimumShells) failures.push(`wanted at least ${minimumShells} shell images, found ${shells.size}`);
  for (const [pid, proof] of shells) {
    if (!proof.image || !proof.acks.size || (nativeWindow && !proof.opened))
      failures.push(`shell ${pid} lacks image, helper${nativeWindow ? " or window" : ""} evidence`);
    if (!nativeWindow && proof.opened)
      failures.push(`headless quit shell ${pid} opened a native window`);
    for (const helper of proof.acks)
      if (!helpers.has(helper)) failures.push(`helper ${helper} lacks mock Keychain evidence`);
  }
  if (violated) failures.push("a shield log reported a violation");
  return { failures, shells: [...shells.keys()], helpers: [...helpers], differedOnce };
}
