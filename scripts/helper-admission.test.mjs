import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const addon = fileURLToPath(new URL("../dist/desktop/check-shield.node", import.meta.url));

for (const admitted of ["installed", "bundle"]) test(`the ${admitted} handshake leaves application messages on the admitted socket`, { timeout: 8000 }, async (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "lane-"));
  const address = join(dir, "s");
  const server = createServer((socket) => socket.end(`cadrega-shell:${admitted}\ncore message\n`));
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((ok, error) => { server.once("error", error); server.listen(address, ok); });
  const log = join(dir, "avvio.log");
  const fd = openSync(log, "a", 0o600);
  const child = spawn(process.execPath, ["-e", `
    const { connectShell } = require(${JSON.stringify(addon)});
    const { Socket } = require("node:net");
    const { lane, fd } = connectShell(process.argv[1]);
    if (fd <= 2) throw new Error("admission reused a standard descriptor");
    console.log(lane);
    const socket = new Socket({ fd, readable: true, writable: true });
    socket.pipe(process.stdout);
  `, address], { stdio: ["ignore", fd, fd] });
  closeSync(fd);
  const [code, signal] = await new Promise((ok, error) => {
    child.once("error", error);
    child.once("close", (code, signal) => ok([code, signal]));
  });
  const output = readFileSync(log, "utf8");
  assert.deepEqual([code, signal], [0, null], output);
  assert.equal(output, `${admitted}\ncore message\n`);
});

test("an installed header from anyone except the child's parent is refused", { timeout: 8000 }, async (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "lane-"));
  const address = join(dir, "s");
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.end("cadrega-shell:installed\n");
  });
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((ok, error) => { server.once("error", error); server.listen(address, ok); });
  const probe = `require(${JSON.stringify(addon)}).connectShell(${JSON.stringify(address)})`;
  for (const [shield, expected] of [["", 78], ["1", 79]]) {
    const child = spawn(process.execPath, ["-e", `
      const result = require("node:child_process").spawnSync(process.execPath, ["-e", ${JSON.stringify(probe)}]);
      process.stderr.write(result.stderr ?? "");
      process.exit(result.status ?? 1);
    `], { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, CADREGA_SHELL_HELPER_SHIELD: shield } });
    let stderr = "";
    child.stderr.on("data", (data) => { stderr += data; });
    const outcome = await new Promise((ok, error) => { child.once("error", error); child.once("close", ok); });
    assert.equal(outcome, expected, stderr);
    assert.match(stderr, /peer is not the helper's parent/);
  }
});

test("an owner helper losing its admission connection can be retried", { timeout: 8000 }, async (t) => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "lane-"));
  const address = join(dir, "s");
  const server = createServer((socket) => socket.end());
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  await new Promise((ok, error) => { server.once("error", error); server.listen(address, ok); });
  const probe = `require(${JSON.stringify(addon)}).connectShell(${JSON.stringify(address)})`;
  const child = spawn(process.execPath, ["-e", probe], {
    stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, CADREGA_SHELL_HELPER_SHIELD: "" },
  });
  let stderr = "";
  child.stderr.on("data", (data) => { stderr += data; });
  const outcome = await new Promise((ok, error) => { child.once("error", error); child.once("close", ok); });
  assert.equal(outcome, 75, stderr);
  assert.match(stderr, /connection closed or timed out/);
});
