import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { auditSnapshot, requiredFiles } from "./export-oss-snapshot.mjs";

const script = fileURLToPath(new URL("./export-oss-snapshot.mjs", import.meta.url));
function fixture(t) {
  const temp = mkdtempSync(join(tmpdir(), "oss-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const src = join(temp, "src");
  const out = join(temp, "public");
  const put = (name, value) => {
    const file = join(src, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  };
  for (const name of requiredFiles) put(name, "fixture\n");
  const env = { ...process.env, PUBLIC_AUTHOR: "Release Test", PUBLIC_EMAIL: "release@example.invalid", APPROVED_SHA: "HEAD" };
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" }).trimEnd();
  const cli = (...args) => spawnSync(process.execPath, [script, "--out", out, ...args], { cwd: src, env, encoding: "utf8" });
  return { src, out, temp, put, env, git, cli };
}

test("requires explicit identity and an empty destination outside the source, including aliases", t => {
  const { src, temp, out, env, git, cli } = fixture(t);
  git(src, "init", "-q");
  for (const [option, key] of [["author", "PUBLIC_AUTHOR"], ["email", "PUBLIC_EMAIL"]]) {
    const saved = env[key];
    delete env[key];
    const result = cli();
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp("Missing --" + option));
    env[key] = saved;
  }
  symlinkSync(src, join(temp, "alias"));
  for (const dir of [src, join(src, "nested"), join(temp, "alias", "nested")]) {
    assert.match(cli("--out", dir).stderr, /outside the source/);
  }
  mkdirSync(out);
  writeFileSync(join(out, "keep"), "original");
  assert.match(cli().stderr, /absent or empty/);
});

test("audit rejects forbidden paths, identifiers, manifests, keys, personal paths and broken links", t => {
  const { src, put } = fixture(t);
  const marker = "-----BEGIN " + "RSA PRIVATE KEY-----";
  for (const [name, content, error] of [
    ["EVBOT/file", "sample", /Forbidden path/], ["sample", ["com", "designev", ""].join("."), /Private identifier/],
    ["vendor/sample/Cargo.toml", "UNLICENSED", /Unlicensed manifest/], ["sample", marker, /Private key marker/],
    ["packages/shared/src/secrets.test.ts", marker, /Private key marker/],
    ["scripts/build.sh", ["/home", "private-account"].join("/"), /Personal home/],
    ["scripts/shell/avvisi.mjs", ["/Users", "private-account"].join("/"), /Personal home/],
    ["README.md", "[license](missing.md)", /Broken link/], ["README.md", "[ref]: missing.md", /Broken link/],
    ["README.md", "[section](SECURITY.md#missing)", /Broken anchor/], ["LICENSE", "  ", /Empty required/],
  ]) {
    put(name, content);
    assert.throws(() => auditSnapshot(src), error);
    if (requiredFiles.includes(name)) put(name, "fixture\n");
    else if (name.startsWith("EVBOT/")) rmSync(join(src, "EVBOT"), { recursive: true });
    else rmSync(join(src, name));
  }
  rmSync(join(src, "LICENSE"));
  assert.throws(() => auditSnapshot(src), /Missing required file: LICENSE/);
});

test("audit rejects private VM tooling and personal worktree paths anywhere in the snapshot", t => {
  const { src, put } = fixture(t);
  const worktree = ["Documents", "Cadrega-3", ".cadrega-worktrees", "sample"];
  for (const name of ["scripts/ops/vm-bootstrap.sh", "scripts/ops/vm-create.test.mjs", "docs/vm-setup.md"]) {
    put(name, "sample");
    assert.throws(() => auditSnapshot(src), /Forbidden path/);
    rmSync(join(src, name));
  }
  put("docs/cross-platform.md", "~/" + worktree.join("/"));
  assert.throws(() => auditSnapshot(src), /Personal worktree path/);
  put("docs/cross-platform.md", "scripts/ops/linux-smoke.sh /path/to/checkout");
  put("src/sample.ts", worktree.join("\\"));
  assert.throws(() => auditSnapshot(src), /Personal worktree path/);
  put("src/sample.ts", "sample");
  put("scripts/ops/linux-smoke.sh", "sample");
  assert.doesNotThrow(() => auditSnapshot(src));
});

test("exports an isolated, reproducible tagged root from the approved committed tree", t => {
  const { src, out, temp, put, git, cli } = fixture(t);
  put(".gitattributes", "/design export-ignore\n");
  put("design/private", "ignored\n");
  git(src, "init", "-q");
  git(src, "add", "-A");
  git(src, "commit", "-qm", "private parent");
  put("README.md", "public\n");
  git(src, "commit", "-qam", "approved");
  mkdirSync(out);
  const first = cli();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(git(out, "rev-list", "--count", "HEAD"), "1");
  assert.equal(git(out, "log", "-1", "--format=%P"), "");
  assert.equal(git(out, "remote"), "");
  assert.equal(git(out, "status", "--short"), "");
  assert.equal(git(out, "branch", "--show-current"), "main");
  assert.equal(git(out, "cat-file", "-t", "v3.5.0"), "tag");
  assert.equal(git(out, "rev-parse", "v3.5.0^{}"), git(out, "rev-parse", "HEAD"));
  git(out, "fsck", "--full", "--strict");
  assert.ok(!existsSync(join(out, "design")));
  put("README.md", "dirty\n");
  const other = join(temp, "second");
  assert.match(cli("--out", other).stderr, /Dirty tracked files/);
  const second = cli("--out", other, "--allow-dirty");
  assert.equal(second.status, 0, second.stderr);
  assert.equal(git(other, "rev-parse", "v3.5.0"), git(out, "rev-parse", "v3.5.0"));
  const old = join(temp, "old");
  const prior = cli("--ref", "HEAD^", "--out", old, "--branch", "release", "--no-tag");
  assert.equal(prior.status, 0, prior.stderr);
  assert.equal(git(old, "branch", "--show-current"), "release");
  assert.equal(git(old, "tag"), "");
});
