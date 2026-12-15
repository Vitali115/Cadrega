import assert from "node:assert/strict";
import { once } from "node:events";
import { createConnection } from "node:net";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveDeveloperTools } from "./check-prompts.mjs";
import { createCheckData, createCheckPromptChannel, launchCheckNode } from "./check-shell.mjs";

test("the prompt compiler and SDK must resolve inside an approved system toolchain", () => {
  const xcode = "/Applications/Xcode-beta.app/Contents/Developer";
  const compiler = join(xcode, "Toolchains/XcodeDefault.xctoolchain/usr/bin/clang");
  const sdk = join(xcode, "Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk");
  const canonical = (path) => path;
  assert.deepEqual(resolveDeveloperTools(xcode, canonical), { compiler, sdk });
  const clt = "/Library/Developer/CommandLineTools";
  assert.deepEqual(resolveDeveloperTools(clt, canonical), {
    compiler: join(clt, "usr/bin/clang"), sdk: join(clt, "SDKs/MacOSX.sdk"),
  });
  assert.throws(() => resolveDeveloperTools("/tmp/Xcode.app/Contents/Developer", canonical), /requires a system/);
  for (const outside of [compiler, sdk]) {
    assert.throws(() => resolveDeveloperTools(xcode, (path) => path === outside ? xcode + "-other/redirected" : path),
      /must resolve inside/);
  }
});

test("check prompt answers match labels and roles, are consumed once, and leave evidence", async (t) => {
  const temporary = realpathSync(tmpdir());
  const data = createCheckData(temporary);
  const otherCheck = createCheckData(temporary);
  const foreign = mkdtempSync(join(temporary, "foreign-prompt-"));
  t.after(() => {
    for (const folder of [data, otherCheck, foreign]) rmSync(folder, { recursive: true, force: true });
  });
  const prompt = { source: "shell", level: "warning", title: "Quit", detail: "save.txt", buttons: [
    { label: "Cancel", default: true, focus: false, cancel: true },
    { label: "Discard", default: false, focus: true, cancel: false },
  ] };
  assert.throws(() => createCheckPromptChannel(foreign, [{ prompt, response: 0 }]), { code: 79 });
  const developerDir = process.env.DEVELOPER_DIR;
  let channel;
  try {
    process.env.DEVELOPER_DIR = foreign;
    channel = await createCheckPromptChannel(data, [{ prompt, response: 1 }]);
  } finally {
    if (developerDir === undefined) delete process.env.DEVELOPER_DIR;
    else process.env.DEVELOPER_DIR = developerDir;
  }
  function unsupervisedAsk(request) {
    return new Promise((resolve, reject) => {
      let reply = "";
      const socket = createConnection(join(data, ".prompt.sock"));
      socket.setTimeout(2000, () => socket.destroy(new Error("prompt request timed out")));
      socket.once("error", (error) => { if (error.code !== "ECONNRESET") reject(error); });
      socket.once("connect", () => socket.write(JSON.stringify(request) + "\n"));
      socket.setEncoding("utf8").on("data", (chunk) => { reply += chunk; }).once("close", () => resolve(reply));
    });
  }
  async function ask(request, profile = data) {
    const child = launchCheckNode("supervisor-fixture", ["prompt", join(data, ".prompt.sock"), JSON.stringify(request)], {
      env: { ...process.env, CADREGA_DATA_DIR: profile },
      timeout: 4000,
    });
    let reply = "", error = "";
    child.stdout.on("data", (chunk) => { reply += chunk; });
    child.stderr.on("data", (chunk) => { error += chunk; });
    assert.deepEqual(await once(child, "close"), [0, null], error);
    return reply;
  }
  try {
    assert.equal(await unsupervisedAsk(prompt), "", "a same-user client outside the group must be refused");
    assert.equal(await ask(prompt, otherCheck), "", "an anchor for another profile must be refused");
    const wrong = structuredClone(prompt);
    wrong.buttons[1].focus = false;
    assert.equal(await ask(wrong), "");
    assert.equal(await ask(prompt), "1\n");
    assert.equal(await ask(prompt), "");
    const evidence = readFileSync(join(data, "prompt-evidence.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(evidence.filter((record) => record.result === "unauthorized peer").length, 2);
    assert.equal(evidence.filter((record) => record.prompt).length, 3);
    assert.equal(evidence.filter((record) => record.response === 1).length, 1);
  } finally {
    await channel.close();
  }
});
