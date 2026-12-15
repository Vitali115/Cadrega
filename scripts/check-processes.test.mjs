import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { closeSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CheckProcesses, supervisorOutcome } from "./check-processes.mjs";
import { launchCheckNode } from "./check-shell.mjs";

test("an unreaped supervised child can be ended and its reparented child is cleaned up", { timeout: 10_000 }, async () => {
  const check = new CheckProcesses();
  const child = launchCheckNode("supervisor-fixture", ["grandchild"]);
  check.record(child);
  try {
    const [data] = await once(child.stdout, "data");
    const grandchild = Number(data.toString().trim());
    assert.ok(grandchild > 1);
    assert.notEqual(child.pid, grandchild);
    assert.ok(check.pids().includes(grandchild));
    assert.throws(() => check.handle(process.pid), /no direct child handle/);
    assert.throws(() => check.handle(grandchild), /no direct child handle/);
    const exited = once(child, "exit");
    check.handle(child.pid).kill();
    assert.deepEqual(await exited, [null, "SIGKILL"]);
    assert.ok(await check.waitEmpty(500));
    assert.deepEqual(check.pids(), []);
  } finally {
    await check.stop();
  }
});

test("a saved child handle can never be used after the supervisor exits", { timeout: 10_000 }, async () => {
  const check = new CheckProcesses();
  const child = launchCheckNode("supervisor-fixture", ["stdin"]);
  check.record(child);
  const handle = check.handle(child.pid);
  const exited = once(child, "exit");
  child.stdin.end();
  await exited;
  assert.equal(handle.kill(), false);
  assert.throws(() => check.handle(child.pid), /no direct child handle/);
});

test("a shield violation ends all owned sessions and retains the refusal from ignored stderr", { timeout: 10_000 }, (t) => {
  const root = mkdtempSync(join(tmpdir(), "shield-refusal-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { launchCheckNode } from ${JSON.stringify(new URL("./check-shell.mjs", import.meta.url).href)};
    const innocent = launchCheckNode("supervisor-fixture", ["wait"]);
    innocent.on("exit", (code, signal) => console.log("other group:", code, signal));
    launchCheckNode("supervisor-fixture", ["exit", "79"], { stdio: "ignore" });
  `], { encoding: "utf8", timeout: 8000, env: { ...process.env, TMPDIR: root, CADREGA_CHECK_AUDIT_DIR: "" } });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /shield violation from owned shell PID/);
  const refusal = /helper shield violation pid \d+: refused a fixture shortcut/;
  assert.match(result.stderr, refusal);
  const filename = result.stderr.match(/Shield evidence kept in (.+)/)[1];
  assert.ok(filename.startsWith(root + "/"));
  assert.equal(statSync(filename).mode & 0o777, 0o600);
  assert.match(readFileSync(filename, "utf8"), refusal);
  assert.equal(readdirSync(root).some(name => name.startsWith("check-anchor-")), false);
  assert.match(result.stdout, /other group: null SIGKILL/);
});

test("a shield violation interrupts a pending scene before its retry", { timeout: 10_000 }, (t) => {
  const audit = mkdtempSync(join(tmpdir(), "audit-refusal-test-"));
  t.after(() => rmSync(audit, { recursive: true, force: true }));
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { checkFailure, launchCheckNode, untilCheckFailure } from ${JSON.stringify(new URL("./check-shell.mjs", import.meta.url).href)};
    try {
      await untilCheckFailure(async () => {
        launchCheckNode("supervisor-fixture", ["exit", "79"]);
        await new Promise(() => {});
        console.log("retried the scene");
      });
    } catch (error) {
      console.log("stopped", error.code, checkFailure.aborted);
    }
  `], { encoding: "utf8", timeout: 8000, env: { ...process.env, CADREGA_CHECK_AUDIT_DIR: audit } });
  assert.equal(result.status, 1, result.stderr);
  const evidence = readdirSync(audit).find(name => name.endsWith(".violation.log"));
  assert.match(readFileSync(join(audit, evidence), "utf8"), /refused a fixture shortcut/);
  assert.match(result.stdout, /stopped 79 true/);
  assert.doesNotMatch(result.stdout, /retried the scene/);
});


test("a child's success cannot hide a supervisor abort", () => {
  const success = { code: 0, signal: null };
  assert.deepEqual(supervisorOutcome(success, null, "SIGABRT", false), {
    outcome: { code: null, signal: "SIGABRT" }, unexpected: true,
  });
  assert.equal(supervisorOutcome(success, null, "SIGKILL", false).unexpected, true);
  assert.deepEqual(supervisorOutcome(success, null, "SIGKILL", true), { outcome: success, unexpected: false });
});

test("the async supervisor itself exits normally after the child has reported success", { timeout: 10_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "audit-supervisor-exit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const receipt = join(mkdtempSync(join(root, "check-anchor-")), "start");
  const audit = join(root, "audit");
  mkdirSync(audit, { mode: 0o700 });
  const anchor = fileURLToPath(new URL("./check-anchor.mjs", import.meta.url));
  const supervisor = spawn(process.execPath, [
    anchor, "pipe", receipt, "3000", "node", "supervisor-fixture", "exit", "0",
  ], { detached: true, timeout: 8000, env: { ...process.env, CADREGA_CHECK_AUDIT_DIR: audit },
    stdio: ["ignore", "ignore", "pipe", "pipe", 0, "pipe", "pipe"] });
  let diagnostics = "", output = "";
  supervisor.stderr.setEncoding("utf8").on("data", (chunk) => { diagnostics += chunk; });
  supervisor.stdio[5].setEncoding("utf8").on("data", (chunk) => { output += chunk; });
  assert.deepEqual(await once(supervisor, "close"), [0, null], diagnostics);
  assert.equal(output.trim(), "from the child");
  assert.deepEqual(JSON.parse(readFileSync(receipt + ".status", "utf8")), { code: 0, signal: null });
});

test("the synchronous supervisor preserves normal and violation exit status", { timeout: 10_000 }, () => {
  const anchor = fileURLToPath(new URL("./check-anchor.mjs", import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), "check-anchor-test-"));
  try {
    const run = (code, stderr = "pipe") => {
      const receipt = join(mkdtempSync(join(dir, "check-anchor-")), "start");
      return { receipt, result: spawnSync(process.execPath, [
        anchor, "sync", receipt, "3000", "node", "supervisor-fixture", "exit", String(code),
        ...(stderr === "pipe" ? [] : ["file"]),
      ], { detached: true, encoding: "utf8", stdio: ["ignore", "pipe", stderr],
        env: { ...process.env, TMPDIR: dir, CADREGA_CHECK_AUDIT_DIR: "" } }) };
    };
    const { result: normal } = run(2);
    assert.equal(normal.signal, null);
    assert.equal(normal.status, 2, normal.stderr);
    assert.equal(normal.stdout.trim(), "from the child");
    const { receipt, result: violation } = run(79);
    assert.equal(violation.signal, "SIGKILL");
    assert.deepEqual(JSON.parse(readFileSync(receipt + ".status", "utf8")), { code: 79, signal: null });
    const { path, detail } = JSON.parse(readFileSync(receipt + ".violation", "utf8"));
    assert.ok(path.startsWith(dir + "/"));
    assert.match(detail, /refused a fixture shortcut/);
    assert.match(readFileSync(path, "utf8"), /refused a fixture shortcut/);

    const destination = join(dir, "supplied.log");
    const fd = openSync(destination, "a");
    try {
      const withFile = run(79, fd);
      assert.equal(withFile.result.signal, "SIGKILL");
      const proof = JSON.parse(readFileSync(withFile.receipt + ".violation", "utf8"));
      assert.match(proof.detail, /refused a fixture shortcut/);
      assert.match(readFileSync(destination, "utf8"), /refused a fixture shortcut/);
    } finally {
      closeSync(fd);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Connect scripts do not query process environments", () => {
  const dir = new URL("./connect/", import.meta.url);
  for (const entry of readdirSync(dir, { recursive: true })) {
    if (!/\.[cm]?js$/.test(entry) || entry.endsWith(".test.mjs")) continue;
    const source = readFileSync(new URL(entry, dir), "utf8");
    const calls = source.matchAll(/["'](?:\/bin\/)?ps["']\s*,\s*\[([^\]]*)\]/g);
    for (const [, args] of calls) {
      assert.doesNotMatch(args, /["']-?[a-zA-Z]*[Ee][a-zA-Z]*["']/, entry);
      assert.doesNotMatch(args, /["'][^"']*\b(?:env|environ|environment)\s*=/, entry);
    }
    assert.doesNotMatch(source, /\bps\s+[^\n"'`]*\s+-[a-zA-Z]*[Ee][a-zA-Z]*\b|\/proc\/[^\n]*\/environ\b/, entry);
  }
});
