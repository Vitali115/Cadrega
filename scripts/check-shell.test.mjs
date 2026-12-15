import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { electronEntrypointFinding, directShellStarts, localShellStarts, repositoryShellStarts } from "./check-shell-guard.mjs";
import { launchShell, launchShellSync, shieldedEnvironment } from "./check-shell.mjs";

const shield = { CADREGA_SHELL_SHIELD: "1" };

test("the native launcher requires the shield, including when quiet is requested", () => {
  for (const launch of [launchShell, launchShellSync]) {
    assert.throws(() => launch("/not-a-binary", [], { env: { CADREGA_SHELL_QUIET: "0.02" } }), /requires CADREGA_SHELL_SHIELD=1/);
    assert.throws(() => launch("/not-a-binary", [], { env: { CADREGA_SHELL_SHIELD: "0" } }), /requires CADREGA_SHELL_SHIELD=1/);
  }
  const env = { ...shield, CADREGA_SHELL_QUIET: "0.02", CADREGA_DATA_DIR: "/tmp/scene" };
  assert.deepEqual(shieldedEnvironment(env), env);
  assert.notEqual(shieldedEnvironment(env), env);
});

test("activation overrides, code injection and more than 2% opacity are refused", () => {
  for (const key of ["CADREGA_SHELL_ACTIVATE", "CADREGA_BENCH_VISIBLE", "DYLD_INSERT_LIBRARIES"]) {
    assert.throws(() => shieldedEnvironment({ ...shield, [key]: "" }), new RegExp(key));
  }
  for (const value of ["", "1", "-1", "Infinity", "NaN"]) {
    assert.throws(() => shieldedEnvironment({ ...shield, CADREGA_SHELL_QUIET: value }), /opacity/);
  }
});

test("no older executable, non-native script or window-capable bundle can be spawned", () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "native-shield-refusals-"));
  try {
    const bare = join(dir, "cadrega-shell");
    writeFileSync(bare, "#!/bin/sh\n# cadrega-shield-policy-v2\nexit 0\n", { mode: 0o755 });
    assert.throws(() => launchShell(bare, [], { env: shield }), /native shield missing/);
    writeFileSync(bare, Buffer.from("cffaedfe0000", "hex"), { mode: 0o755 });
    assert.throws(() => launchShell(bare, [], { env: shield }), /native shield missing/);
    const contents = join(dir, "fixture.app", "Contents", "MacOS");
    mkdirSync(contents, { recursive: true });
    const bundled = join(contents, "Cadrega");
    writeFileSync(bundled, "");
    assert.throws(() => launchShell(bundled, ["--computer", "anything"], { env: shield }), /cannot open a window/);
    assert.throws(() => launchShell(bundled, ["--bundle-check"], { env: shield }), /outside the checkout/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a checked binary copied out of its build checkout is refused", () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "native-shield-outside-"));
  try {
    const bare = join(dir, "cadrega-shell");
    writeFileSync(bare, Buffer.concat([
      Buffer.from("cffaedfe", "hex"),
      Buffer.from("cadrega-shield-policy-v2 cadrega-shield-root=0000000000000000;"),
    ]), { mode: 0o755 });
    assert.throws(() => launchShell(bare, [], { env: shield }), /own checkout/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the native opt-in leaves the default app Regular and its windows eligible for focus", () => {
  const file = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const platform = file("../vendor/gpui/src/platform/mac/platform.rs");
  const window = file("../vendor/gpui/src/platform/mac/window.rs");
  const shield = file("../apps/shell/src/shield.rs");
  assert.match(platform, /static PREVENT_ACTIVATION: AtomicBool = AtomicBool::new\(false\)/);
  assert.match(platform, /if allowed \{\s*NSApplicationActivationPolicyRegular/);
  assert.match(platform, /if activation_allowed\(\) && !LAUNCH_IN_BACKGROUND\.load\(Ordering::Relaxed\) \{\s*app\.setActivationPolicy_\(activation_policy\(true\)\)/);
  assert.match(window, /fn can_become_key_or_main[^\n]+\{\s*super::activation_allowed\(\).to_objc\(\)/);
  assert.match(window, /if super::activation_allowed\(\) \{\s*native_window\.setCollectionBehavior_\(\s*NSWindowCollectionBehavior::NSWindowCollectionBehaviorCanJoinAllSpaces/);
  assert.match(shield, /!packaged &&/);
});

test("tracked repository executable check entry points match their approved process starts", () => {
  assert.deepEqual(repositoryShellStarts(), []);
});

test("local and ignored process starts are reported separately", (t) => {
  try {
    const findings = localShellStarts();
    t.diagnostic(findings.length ? ["Local process-start inventory", ...findings].join("\n") : "No local process starts.");
  } catch (error) {
    t.diagnostic(`Local inventory could not finish: ${error.message}`);
  }
});

test("an unapproved .command check is reported even when its executable is computed", () => {
  const dir = mkdtempSync(new URL("./guard-fixture-", import.meta.url).pathname);
  try {
    writeFileSync(join(dir, "start.command"), "#!/bin/zsh\nname=cadrega\nexec \"${name}-shell\"\n");
    const name = dir.split("/").at(-1) + "/start.command";
    assert.ok(localShellStarts().some((finding) => finding.includes(name)));
    assert.ok(!repositoryShellStarts().some((finding) => finding.includes(name)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects the review alias and a dynamic createRequire launch in test files", () => {
  const cases = [
    `import { spawn as launch } from "node:child_process";
     launch("./target/release/cadrega-shell", ["--kit"]);`,
    `const { createRequire: make } = await import("node:module");
     const req = make(import.meta.url);
     const { execFile: start } = req("child_process");
     const bin = "./target/release/cadrega-shell";
     start(bin, ["--kit"]);`,
    `const cp = await import("child_process");
     const launch = cp["spawn"];
     launch("cadrega-shell");`,
    `import { spawn as launch } from "node:child_process";
     launch("/bin/sh", ["-c", '/usr/bin/open -a "/Applications/Cadrega 3.app"']);`,
  ];
  for (const [i, source] of cases.entries()) assert.equal(directShellStarts(source, `cases/case-${i}.test.mjs`).length, 1, source);
  assert.deepEqual(directShellStarts(`
    import { launchShell as run } from "./check-shell.mjs";
    run("cadrega-shell", [], { env: { CADREGA_SHELL_SHIELD: "1" } });
  `), []);
});


test("an Electron main entry needs the shared admission before its first window operation", () => {
  const name = "scripts/entry.mjs";
  const binding = 'import { app as desktop, BrowserWindow as Image } from "electron";';
  const operation = 'desktop.whenReady().then(() => new Image());';
  const admission = 'import { requireElectronEntry } from "./electron-entry.cjs"; requireElectronEntry();';
  assert.equal(electronEntrypointFinding(binding + operation, name), true);
  assert.equal(electronEntrypointFinding(binding + operation + admission, name), true);
  assert.equal(electronEntrypointFinding(binding + 'requireElectronEntry();' + operation, name), true);
  assert.equal(electronEntrypointFinding(binding + admission + operation, name), false);
});
