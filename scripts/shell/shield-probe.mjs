// A shell and its helper, with a demo core and isolated home, data and workspace.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { once } from "node:events";
import { CheckProcesses } from "../check-processes.mjs";
import { launchLoggedShell } from "../check-shell.mjs";

async function heard(log, pattern, ms) {
  const end = Date.now() + ms;
  do {
    if (readFileSync(log, "utf8").split("\n").some((line) => pattern.test(line))) return true;
    await wait(50);
  } while (Date.now() < end);
  return false;
}

function verify(dir) {
  const log = readFileSync(join(dir, "shell.log"), "utf8");
  const pid = /^shield pid (\d+): observing workspace activation and local key\/main/m.exec(log)?.[1];
  assert(pid, "no lifetime observer");
  assert.match(log, new RegExp(`^shield pid ${pid}: before launch, .*actual 2, .*active false`, "m"));
  for (const stage of ["launched", "window opened", "terminating"]) {
    assert.match(log, new RegExp(`^shield pid ${pid}: ${stage}, Prohibited, active false, key-window false, main false`, "m"));
  }
  const helperPids = [...log.matchAll(/^helper: started \(pid (\d+), start \d+\)/gm)].map((m) => m[1]);
  assert.equal(helperPids.length, 1, "expected one Electron helper for the whole probe");
  const helper = helperPids[0];
  for (const stage of ["armed", "ready", "window created", "terminating"]) {
    assert.match(log, new RegExp(`^helper shield pid ${helper}: ${stage}[^\n]*, Prohibited, active false, key-window false, main false`, "m"));
  }
  assert.match(log, /^picture .*own-window-material\.png: taken$/m);
  assert.match(log, /^material .*own-window-material\.png: on$/m);
  assert.match(log, /^say probe: .*window active false/m);
  assert.doesNotMatch(log, /shield violation|window active true|active true|key-window true|main true/);
  const count = [...readFileSync(join(dir, "frames.log"), "utf8").matchAll(/^frame /gm)].length;
  const size = statSync(join(dir, "own-window-material.png")).size;
  assert(count > 0 && size > 10_000, "probe has no own-window frame");
  console.log(`verified shell PID ${pid} and helper PID ${helper}: ${count} drawn frames, ${size} bytes with material, no active/key/main event`);
}

async function probe() {
  const binary = fileURLToPath(new URL("../../target/release/cadrega-shell", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "cg-shield-"));
  const log = join(dir, "shell.log");
  const frames = join(dir, "frames.log");
  const path = join(dir, "own-window-material.png");
  const home = join(dir, "home");
  const data = join(dir, "data");
  mkdirSync(home);
  mkdirSync(data);
  const root = fileURLToPath(new URL("../..", import.meta.url));
  const owned = new CheckProcesses();
  const child = launchLoggedShell(binary, ["--input", `wait 14000; picture-material ${path}; say probe`, "--", "--use-mock-keychain"], {
    HOME: home,
    PATH: "/usr/bin:/bin",
    CADREGA_ROOT: root,
    CADREGA_DATA_DIR: data,
    CADREGA_WORKSPACE: home,
    CADREGA_BOTS_DIR: join(home, "bots"),
    CADREGA_CHATS_DIR: join(home, "chats"),
    CADREGA_ACCOUNTS_DIR: join(home, "accounts"),
    CADREGA_CLAUDE_ACCOUNTS_DIR: join(home, "claude"),
    CADREGA_ANTIGRAVITY_DIR: join(home, "antigravity"),
    CADREGA_USAGE: "0",
    CADREGA_PULL_REQUESTS: "0",
    CADREGA_IMPORT: "0",
    CADREGA_PROVIDER_VERSIONS: "0",
    CADREGA_LOGIN_SHELL: "0",
    CADREGA_SHELL_QUIET: "0.02",
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_FRAME_LOG: frames,
    CADREGA_SHELL_DEBUG: "1",
    CADREGA_DEMO: "1",
  }, log);
  owned.record(child);
  const exited = once(child, "exit");
  console.log(`probe PID ${child.pid}, started ${new Date().toISOString()}, evidence ${dir}`);
  try {
    await Promise.race([exited.then(([code, signal]) => { throw new Error(`probe exited ${code ?? signal} before capture`); }), (async () => {
      const taken = await heard(log, /^picture .*own-window-material\.png: taken$/, 32_000);
      assert(taken, "Prohibited probe did not capture its own window");
      assert(await heard(log, /^material .*own-window-material\.png: on$/, 1000), "capture did not have the system material");
      assert(await heard(log, /^say probe: .*window active false/, 1500), "GPUI did not report an inactive window");
      assert((statSync(path).size > 10_000) && /^frame /m.test(readFileSync(frames, "utf8")), "probe did not draw");
    })()]);
  } finally {
    try {
      if (owned.pids().includes(child.pid)) owned.handle(child.pid).kill("SIGTERM");
      assert(await owned.waitEmpty(16_000), "probe failed to exit cleanly");
      assert.deepEqual(await exited, [0, null]);
      assert(await heard(log, /^shield pid \d+: terminating, Prohibited, active false, key-window false, main false/, 500), "no final AppKit observation");
    } finally {
      assert(await owned.stop(), "probe left a process behind");
      console.log(`probe ended ${new Date().toISOString()}, ${owned.pids().length} owned pids left\n${readFileSync(log, "utf8")}`);
    }
  }
  verify(dir);
}

const evidence = process.argv.slice(2);
if (evidence[0] === "--evidence" && evidence.length === 2) verify(evidence[1]);
else {
  assert.equal(evidence.length, 0, "usage: shield-probe.mjs [--evidence <dir>]");
  await probe();
}
