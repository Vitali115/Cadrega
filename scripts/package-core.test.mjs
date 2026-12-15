import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, mkdirSync, symlinkSync, unlinkSync, statSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { excludedPackage, keepFile, validatePayload } from "./package-core.mjs";

test("prunes native payloads by platform and architecture", () => {
  for (const [os, arch] of [["linux", "x64"], ["linux", "arm64"], ["darwin", "arm64"]]) {
    assert.ok(keepFile("onnxruntime-node", `bin/napi-v6/${os}/${arch}/runtime`, os, arch));
    assert.ok(keepFile("node-pty", `prebuilds/${os}-${arch}/pty.node`, os, arch));
    assert.ok(!keepFile("onnxruntime-node", "bin/napi-v6/win32/x64/file", os, arch));
    assert.ok(!keepFile("node-pty", "prebuilds/linux-arm/pty.node", os, arch));
  }
});

test("rejects escaping, absolute and dangling links and desktop dependencies", t => {
  const root = mkdtempSync(join(tmpdir(), "validate-core-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const target of [root, "..", "missing"]) {
    symlinkSync(target, join(root, "bad"));
    assert.throws(() => validatePayload(root), /absolute|leaves|dangling/);
    unlinkSync(join(root, "bad"));
  }
  for (const name of ["react", "react-dom", "electron", "three"]) {
    const dir = join(root, "node_modules", name);
    mkdirSync(dir, { recursive: true });
    assert.throws(() => validatePayload(root), /Forbidden/);
    rmSync(dir, { recursive: true });
  }
});

test("never redistributes Claude's Agent SDK (optional, proprietary license)", t => {
  for (const name of ["@anthropic-ai/claude-agent-sdk", "@anthropic-ai/claude-agent-sdk-darwin-arm64", "@anthropic-ai/claude-agent-sdk-linux-x64-musl"])
    assert.ok(excludedPackage(name), name);
  for (const name of ["@anthropic-ai/sdk", "@modelcontextprotocol/sdk", "claude-agent-sdk"]) assert.ok(!excludedPackage(name), name);
  const root = mkdtempSync(join(tmpdir(), "validate-core-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ["claude-agent-sdk", "claude-agent-sdk-linux-x64"]) {
    const dir = join(root, "node_modules", "@anthropic-ai", name);
    mkdirSync(dir, { recursive: true });
    assert.throws(() => validatePayload(root), /Excluded/);
    rmSync(dir, { recursive: true });
  }
  const store = join(root, "node_modules", ".pnpm", "@anthropic-ai+claude-agent-sdk@0.3.321");
  mkdirSync(store, { recursive: true });
  assert.throws(() => validatePayload(root), /Excluded/);
  rmSync(store, { recursive: true });
  const renamed = join(root, "node_modules", "vendor");
  mkdirSync(renamed, { recursive: true });
  writeFileSync(join(renamed, "package.json"), JSON.stringify({ name: "@anthropic-ai/claude-agent-sdk" }));
  assert.throws(() => validatePayload(root), /Excluded/);
  rmSync(renamed, { recursive: true });
  validatePayload(root);
});

test("extracted Core starts, reports status and handles SIGTERM", async t => {
  const archive = resolve(`out/core/cadrega-core-${process.platform}-${process.arch}.tar.gz`);
  const existed = existsSync(archive);
  if (!existed) {
    execFileSync(process.execPath, ["scripts/package-core.mjs"], { stdio: "inherit" });
    t.after(() => rmSync(archive, { force: true }));
  }
  const dir = mkdtempSync(join(tmpdir(), "smoke-core-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, "cadrega-core");
  const bin = join(root, "bin/cadrega-core");
  const data = join(dir, "data");
  const options = { cwd: dir, env: { HOME: dir, TMPDIR: dir, PATH: "/usr/bin:/bin", CADREGA_USAGE: "0", CADREGA_PULL_REQUESTS: "0", CADREGA_IMPORT: "0" } };
  execFileSync("tar", ["-xzf", archive], options);
  validatePayload(root);
  for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]) assert.ok(statSync(join(root, file)).size > 0, file);
  // Nothing of Claude's Agent SDK travels in the tarball: the Core below runs without it.
  const sdkFiles = readdirSync(root, { recursive: true }).map(String).filter(path => path.includes("claude-agent-sdk"));
  assert.deepEqual(sdkFiles, []);
  for (const file of readdirSync(join(root, "dist/core")).filter(name => name.endsWith(".mjs")))
    assert.doesNotMatch(readFileSync(join(root, "dist/core", file), "utf8"), /^\s*(?:(?:import|export)\b[^;]*?from\s*|import\s*)["']@anthropic-ai\/claude-agent-sdk["']/m, file);
  assert.match(execFileSync(bin, ["--help"], options).toString(), /pair-accept/);
  const child = spawn(bin, ["start", "--data", data, "--port", "0"], options);
  const exit = once(child, "exit");
  let output = "";
  child.stdout.on("data", chunk => output += chunk);
  child.stderr.on("data", chunk => output += chunk);
  const timeout = setTimeout(() => child.kill("SIGKILL"), 30000);
  try {
    while (!output.includes("Cadrega core: resident")) {
      assert.ok(child.exitCode === null && !child.signalCode, output);
      await sleep(50);
    }
    assert.match(execFileSync(bin, ["status", "--data", data], options).toString(), /Running .*127\.0\.0\.1/);
    assert.ok(statSync(join(data, "cadrega.sqlite")).size > 0);
    child.kill("SIGTERM");
    assert.deepEqual(await exit, [0, null]);
    assert.ok(!existsSync(join(data, "core.json")));
    assert.doesNotMatch(output, /ERR_MODULE_NOT_FOUND|Cannot find (?:package|module)|claude-agent-sdk/, output);
  } finally {
    clearTimeout(timeout);
    child.kill("SIGKILL");
    await exit;
  }
});
