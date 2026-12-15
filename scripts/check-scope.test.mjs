import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { chmodSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createCheckData, launchShell } from "./check-shell.mjs";
import { checkDataIdentity, checkedShell, checkTarget, cleanAnchor, markAnchor, privateCheckEnvironment, reapAnchors, shieldedEnvironment } from "./check-target.mjs";

const require = createRequire(import.meta.url);

function scratch(test) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "shield-scope-"));
  test.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("the helper's native predicate refuses wrong level, key, main or input", () => {
  const { acceptsWindow, shieldLevel } = require("../dist/desktop/check-shield.node");
  assert.equal(acceptsWindow(0, true, false, false), false);
  assert.equal(acceptsWindow(0, true, true, false), false);
  const permitted = shieldLevel();
  assert.equal(acceptsWindow(permitted, true, false, false), true);
  assert.equal(acceptsWindow(permitted, true, true, false), false);
  assert.equal(acceptsWindow(permitted, true, false, true), false);
  assert.equal(acceptsWindow(permitted, false, false, false), false);
});

test("a complete synthetic installed bundle is refused with 79", (t) => {
  const root = scratch(t);
  const contents = join(root, "Library", "Application Support", "Cadrega", "Cadrega.app", "Contents");
  const helper = join(contents, "Helpers", "Helper.app", "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(helper, "MacOS"), { recursive: true });
  for (const path of [join(contents, "Info.plist"), join(helper, "Info.plist"), join(helper, "MacOS", "Helper")]) writeFileSync(path, "");
  const shell = join(contents, "MacOS", "Cadrega");
  writeFileSync(shell, Buffer.from("cadrega-shield-policy-v2"));
  for (const door of ["--bundle-check", "--window-log"]) {
    assert.throws(() => checkedShell(shell, [door]), { code: 79 });
  }
});

test("the launcher refuses a supplied live-profile imitation before starting a process", (t) => {
  const root = scratch(t);
  const installed = join(root, "Library", "Application Support", "Cadrega");
  mkdirSync(installed, { recursive: true, mode: 0o700 });
  const data = createCheckData(root);
  assert.notEqual(data, installed);
  assert.throws(() => shieldedEnvironment({ CADREGA_SHELL_SHIELD: "1", CADREGA_LOGIN_SHELL: "1" }), { code: 79 });
  // Test the public launcher's data gate without passing a shell that could start.
  assert.throws(() => launchShell(join(root, "no-shell"), [], {
    env: { CADREGA_SHELL_SHIELD: "1", CADREGA_DATA_DIR: installed },
  }), { code: 79 });
});

test("cleanup removes only marked directories whose process group is absent", (t) => {
  const root = scratch(t);
  const live = mkdtempSync(join(root, "check-anchor-"));
  const dead = mkdtempSync(join(root, "check-anchor-"));
  const readingOutcome = mkdtempSync(join(root, "check-anchor-"));
  const unmarked = mkdtempSync(join(root, "check-anchor-"));
  markAnchor(readingOutcome, 2147483646, process.pid);
  markAnchor(live, process.pid);
  markAnchor(dead, 2147483647);
  assert.equal(cleanAnchor(live, () => false), false);
  reapAnchors(root);
  assert.equal(existsSync(live), true);
  assert.equal(existsSync(dead), false);
  assert.equal(existsSync(unmarked), true);
  assert.equal(existsSync(readingOutcome), true);
});

test("the core bootstrap refuses a credential subprocess before executing it", (t) => {
  const root = scratch(t);
  const tool = join(root, "pretend-security");
  const witness = join(root, "would-have-run");
  writeFileSync(tool, `#!/bin/sh\nprintf ran > "${witness}"\nexit 57\n`, { mode: 0o700 });
  const preload = fileURLToPath(new URL("../dist/core/check-core.cjs", import.meta.url));
  const program = `require("node:child_process").execFileSync(${JSON.stringify(tool)})`;
  const result = spawnSync(process.execPath, ["--require", preload, "-e", program], {
    encoding: "utf8",
    env: { PATH: "/usr/bin:/bin", HOME: root, CADREGA_CHECK_CORE: "1",
      CADREGA_DATA_DIR: root, CADREGA_CHECK_DATA: checkDataIdentity(root) },
  });
  assert.equal(result.status, 79, result.stderr);
  assert.match(result.stderr, /process start refused \(execFileSync\) "pretend-security"\n\s+at .*\[eval\]/);
  assert.equal(existsSync(witness), false);
});

test("a refused start in a core worker fails the whole process with 79", (t) => {
  const root = scratch(t);
  const preload = fileURLToPath(new URL("../dist/core/check-core.cjs", import.meta.url));
  const program = 'new (require("node:worker_threads").Worker)(\'require("node:child_process").spawn("unknown-check-tool")\', { eval: true });';
  const result = spawnSync(process.execPath, ["--require", preload, "-e", program], {
    encoding: "utf8", timeout: 5000,
    env: { PATH: "/usr/bin:/bin", HOME: root, CADREGA_CHECK_CORE: "1",
      CADREGA_DATA_DIR: root, CADREGA_CHECK_DATA: checkDataIdentity(root) },
  });
  assert.equal(result.status, 79, result.stderr);
  assert.match(result.stderr, /process start refused \(spawn\) "unknown-check-tool"/);
  assert.match(result.stderr, /a core worker reported a shield violation/);
});

test("a check Connect host reporting 79 ends its core", (t) => {
  const root = scratch(t);
  const preload = join(root, "core", "check-core.cjs");
  const host = join(root, "connect", "connect.mjs");
  for (const name of ["core", "connect"]) mkdirSync(join(root, name), { mode: 0o700 });
  copyFileSync(new URL("../dist/core/check-core.cjs", import.meta.url), preload);
  writeFileSync(host, "process.exit(79);");
  const args = [host, "host", "--data", root, "--identity", join(root, "connect", "identity"),
    "--listen", "127.0.0.1:0", "--relay", "ws://127.0.0.1:12345", "--move-room", "--core-from-stdin"];
  const program = "require('node:child_process').spawn(process.execPath, " + JSON.stringify(args) + ");";
  const result = spawnSync(process.execPath, ["--require", preload, "-e", program], {
    encoding: "utf8", timeout: 5000,
    env: { PATH: "/usr/bin:/bin", HOME: root, CADREGA_CHECK_CORE: "1",
      CADREGA_DATA_DIR: root, CADREGA_CHECK_DATA: checkDataIdentity(root) },
  });
  assert.equal(result.status, 79, result.stderr);
  assert.match(result.stderr, /loopback Connect host reported a shield violation/);
});

/**
 * Delivery 4, the road between two cores: a check core's Connect link, admitted as the host is
 * (check-core.cjs `allowedLink`). The built bootstrap beside a stand-in bundle that says how it was
 * started; the check's data folder is the scratch folder.
 */
function linkWorld(t, body, temporary) {
  const root = scratch(t);
  // The check core's own temporary folder (its TMPDIR): the scratch folder unless a test names another.
  const tmp = temporary ?? root;
  const preload = join(root, "core", "check-core.cjs");
  const bundle = join(root, "connect", "connect.mjs");
  for (const name of ["core", "connect"]) mkdirSync(join(root, name), { mode: 0o700 });
  copyFileSync(new URL("../dist/core/check-core.cjs", import.meta.url), preload);
  writeFileSync(bundle, body ?? `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(root, "witness.json"))}, JSON.stringify({ argv: process.argv.slice(2), execArgv: process.execArgv, env: Object.keys(process.env).sort(), check: process.env.CADREGA_CHECK_CORE }));`);
  // F8: a folder made by mkdtemp for that start, in the check core's own temporary folder (its TMPDIR
  // here is the scratch folder) or in /tmp: `cadrega-link-` and six random letters or digits.
  const socket = join(root, "cadrega-link-AbC123", "link.sock");
  const short = join("/tmp", "cadrega-link-Zz9x0Q", "link.sock");
  const start = (args, options = {}) => spawnSync(process.execPath, ["--require", preload, "-e",
    `require("node:child_process").spawn(process.execPath, ${JSON.stringify(args)}, ${JSON.stringify(options)}).once("exit", (code) => process.exit(code ?? 0));`], {
    encoding: "utf8", timeout: 5000,
    env: { PATH: "/usr/bin:/bin", HOME: root, TMPDIR: tmp, CADREGA_CHECK_CORE: "1", CADREGA_DATA_DIR: root, CADREGA_CHECK_DATA: checkDataIdentity(root) },
  });
  const link = (socketPath = socket) => [bundle, "link", "--data", root, "--socket", socketPath, "--until-stdin-ends"];
  return { root, preload, bundle, socket, short, start, link };
}

test("a check core starts its Connect link as it starts the host: the same bundle, `link`, its own data, its socket, its life line, under the bootstrap", (t) => {
  const w = linkWorld(t);
  for (const socket of [w.socket, w.short]) {
    rmSync(join(w.root, "witness.json"), { force: true });
    const result = w.start(w.link(socket), { stdio: ["pipe", "pipe", "pipe"] });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /process allowed \(spawn\) "[^"]+" \[loopback Connect link\]/);
    const seen = JSON.parse(readFileSync(join(w.root, "witness.json"), "utf8"));
    assert.deepEqual(seen.argv, ["link", "--data", w.root, "--socket", socket, "--until-stdin-ends"]);
    // Under the check bootstrap, with the host's environment and nothing else of the core's.
    assert.deepEqual(seen.execArgv, ["--require", w.preload]);
    assert.equal(seen.check, "1");
    // (macOS adds its own __CF_USER_TEXT_ENCODING to every process.)
    assert.deepEqual(seen.env.filter((name) => !name.startsWith("__CF_")), ["CADREGA_CHECK_CORE", "CADREGA_CHECK_DATA", "CADREGA_DATA_DIR", "ELECTRON_RUN_AS_NODE", "HOME", "PATH", "TMPDIR"]);
  }
});

test("M's note 1: a check core whose temporary folder others may write in has its link's socket admitted in /tmp alone", (t) => {
  const open = mkdtempSync(join(realpathSync(tmpdir()), "shield-open-"));
  t.after(() => rmSync(open, { recursive: true, force: true }));
  chmodSync(open, 0o777);
  const w = linkWorld(t, undefined, open);
  const there = w.start(w.link(join(open, "cadrega-link-AbC123", "link.sock")));
  assert.equal(there.status, 79, there.stderr);
  assert.match(there.stderr, /process start refused \(spawn\)/);
  assert.equal(existsSync(join(w.root, "witness.json")), false);
  const tmp = w.start(w.link(w.short), { stdio: ["pipe", "pipe", "pipe"] });
  assert.equal(tmp.status, 0, tmp.stderr);
});

test("every other command line of a check core's link is refused with 79 before it starts", (t) => {
  const w = linkWorld(t);
  const made = join(w.root, "cadrega-link-AbC123");
  const refused = [
    ["an argument more", [...w.link(), "--verbose"], {}],
    ["no life line", w.link().map((a) => (a === "--until-stdin-ends" ? "--foreground" : a)), {}],
    ["another data folder", w.link().map((a) => (a === w.root ? join(w.root, "other") : a)), {}],
    ["another bundle", w.link().map((a) => (a === w.bundle ? join(w.root, "connect", "other.mjs") : a)), {}],
    ["a socket elsewhere in the data", w.link(join(w.root, "elsewhere.sock")), {}],
    ["a socket climbing out of its folder", w.link(`${made}/../link.sock`), {}],
    ["a socket of another name", w.link(join(made, "link.sock.x")), {}],
    ["the old computable place (F8: no longer admitted)", w.link(join("/tmp", `cadrega-link-${process.getuid()}-000000000000`, "link-0123abcd.sock")), {}],
    // M's note 2: THIS data folder's two old places, and mkdtemp's suffix one short and one long.
    ["this data folder's old run-folder place", w.link(join(w.root, "run", "core", "0123456789abcdef", "link", "link-0123abcd.sock")), {}],
    ["this data folder's old computable place", w.link(join("/tmp", `cadrega-link-${process.getuid()}-${createHash("sha256").update(w.root).digest("hex").slice(0, 12)}`, "link-0123abcd.sock")), {}],
    ["a five-character suffix", w.link(join(w.root, "cadrega-link-AbC12", "link.sock")), {}],
    ["a seven-character suffix", w.link(join(w.root, "cadrega-link-AbC1234", "link.sock")), {}],
    ["through a shell", w.link(), { shell: true }],
    ["detached", w.link(), { detached: true }],
  ];
  for (const [what, args, options] of refused) {
    const result = w.start(args, options);
    assert.equal(result.status, 79, `${what}: ${result.stderr}`);
    assert.match(result.stderr, /process start refused \(spawn\)/, what);
    assert.equal(existsSync(join(w.root, "witness.json")), false, what);
  }
});

test("a check Connect link reporting 79 ends its core", (t) => {
  const w = linkWorld(t, "process.exit(79);");
  const result = w.start(w.link());
  assert.equal(result.status, 79, result.stderr);
  assert.match(result.stderr, /loopback Connect link reported a shield violation/);
});

test("the built link under a check core dials loopback alone and reads only the check's own identity: a pairing naming another road, or another identity folder, ends it with 79, and its core", (t) => {
  const root = scratch(t);
  const bundle = fileURLToPath(new URL("../dist/connect/connect.mjs", import.meta.url));
  const preload = fileURLToPath(new URL("../dist/core/check-core.cjs", import.meta.url));
  const computers = join(root, "connect", "computers");
  mkdirSync(computers, { recursive: true, mode: 0o700 });
  // F8: the socket's folder as mkdtemp makes it, in the check core's temporary folder (TMPDIR: root).
  const run = join(root, "cadrega-link-Bu1lt0");
  const other = join(root, "cadrega-link-Bu1lt1");
  mkdirSync(run, { recursive: true, mode: 0o700 });
  mkdirSync(other, { mode: 0o700 });
  // A stand-in for a person's real Connect key, in a folder the check does not own.
  const real = join(root, "real-identity");
  mkdirSync(real, { mode: 0o700 });
  writeFileSync(join(real, "identity.json"), "{}", { mode: 0o600 });
  const cases = [
    { pin: `${"C".repeat(42)}A`, remote: "10.0.0.7:7000", identity: join(root, "connect", "identity"), socket: join(run, "link.sock"), said: /a check link dials only loopback/ },
    // The reviewer's case: a hand-made LOOPBACK pairing naming another identity folder.
    { pin: `${"E".repeat(42)}A`, remote: "127.0.0.1:1", identity: real, socket: join(other, "link.sock"), said: /a check link reads only the check's own identity/ },
  ];
  // The core's side, as peer-link.ts: start the link, read its ready line, say hello, ask one call.
  const core = join(root, "core.cjs");
  for (const { pin, remote, identity, socket, said } of cases) {
    writeFileSync(join(computers, `${pin}.json`), JSON.stringify({ name: "Lontano", pin, identity, remote }), { mode: 0o600 });
    writeFileSync(core, `
      const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, ${JSON.stringify([bundle, "link", "--data", root, "--socket", socket, "--until-stdin-ends"])}, { stdio: ["pipe", "pipe", "inherit"] });
      require("node:readline").createInterface({ input: child.stdout }).on("line", (line) => {
        if (!line.startsWith("connect-link ")) return;
        const { token } = JSON.parse(line.slice("connect-link ".length));
        const s = require("node:net").connect(${JSON.stringify(socket)}, () => {
          s.write(JSON.stringify({ type: "hello", token }) + "\\n");
          s.write(JSON.stringify({ type: "call", id: "far", pin: ${JSON.stringify(pin)}, verb: "peer.catalog", body: {} }) + "\\n");
        });
        s.on("error", () => {});
      });
      setTimeout(() => process.exit(3), 8000);
    `);
    const result = spawnSync(process.execPath, ["--require", preload, core], {
      encoding: "utf8", timeout: 10_000,
      env: { PATH: "/usr/bin:/bin", HOME: root, TMPDIR: root, CADREGA_CHECK_CORE: "1", CADREGA_DATA_DIR: root, CADREGA_CHECK_DATA: checkDataIdentity(root) },
    });
    assert.equal(result.status, 79, result.stderr);
    assert.match(result.stderr, /process allowed \(spawn\) "[^"]+" \[loopback Connect link\]/);
    assert.match(result.stderr, new RegExp(`shield violation link pid \\d+: ${said.source}`));
    assert.match(result.stderr, /loopback Connect link reported a shield violation/);
    assert.doesNotMatch(result.stderr, /10\.0\.0\.7|real-identity/);
  }
});

async function withS1Core(t, configure, drive, { shielded = true } = {}) {
  const root = scratch(t);
  const data = createCheckData(root);
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  configure(data);
  const env = privateCheckEnvironment({
    CADREGA_SHELL_SHIELD: "1", CADREGA_DATA_DIR: data, CADREGA_CHECK_DATA: checkDataIdentity(data),
    CADREGA_WORKSPACE: workspace, TMPDIR: root,
  }, join(root, "start"));
  // Core::start adds the desktop link and runs Electron as Node. Use plain Node here.
  const preload = fileURLToPath(new URL("../dist/core/check-core.cjs", import.meta.url));
  const core = fileURLToPath(new URL("../dist/core/core.mjs", import.meta.url));
  if (!shielded) {
    delete env.CADREGA_CHECK_CORE;
    delete env.CADREGA_CHECK_DATA;
    delete env.CADREGA_SHELL_SHIELD;
  }
  // The native shell always pipes core stdin and stdout. The owner's shell
  // inherits stderr from the launcher, where it goes to its append log.
  const logPath = join(root, "avvio.log");
  const log = shielded ? undefined : openSync(logPath, "a", 0o600);
  let child;
  try {
    child = spawn(process.execPath, shielded ? ["--require", preload, core] : [core], {
      cwd: env.HOME,
      env: { ...env, CADREGA_DESKTOP_BROWSER: "1", CADREGA_DESKTOP_LINK: join(root, "desktop.sock"), ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", log ?? "pipe"],
    });
  } finally {
    if (log !== undefined) closeSync(log);
  }
  const deadline = setTimeout(() => child.kill("SIGKILL"), 15_000);
  let stderr = "";
  const lines = createInterface({ input: child.stdout });
  child.stderr?.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const diagnostics = () => shielded ? stderr : readFileSync(logPath, "utf8");
  const stopped = once(child, "close");
  const ready = new Promise((resolve) => {
    lines.on("line", (line) => {
      if (line.startsWith("cadrega-core-ready ")) resolve(JSON.parse(line.slice("cadrega-core-ready ".length)));
    });
  });
  try {
    const start = await Promise.race([ready, stopped.then(() => null)]);
    assert.ok(start, diagnostics());
    const rpc = async (body) => {
      const response = await fetch(start.url + "/rpc", {
        method: "POST", headers: { Authorization: "Bearer " + start.token, "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(3000),
      });
      const reply = await response.json();
      assert.ok(!reply.error, reply.error);
      return reply.result;
    };
    await drive({ rpc, workspace, stderr: diagnostics, data });
  } finally {
    child.stdin.end();
    try {
      const result = await stopped;
      assert.deepEqual(result, [0, null], diagnostics());
    }
    finally { clearTimeout(deadline); lines.close(); }
  }
  assert.doesNotMatch(diagnostics(), /shield violation core|uv__close|lock keeper went/);
  return [...stderr.matchAll(/process allowed \(([^)]+)\) "([^"]+)" \[([^\]]+)\]/g)]
    .map(([, method, program, reason]) => [method, program, reason]);
}

const keeper = ["spawn", basename(process.execPath), "data lock keeper"];
const macProcessStart = process.platform === "darwin" ? [["execFileSync", "ps", "process start time"]] : [];

test("S1's fresh desktop core starts and runs its demo without provider or Git subprocesses", { timeout: 20_000 }, async (t) => {
  const attempts = await withS1Core(t, () => {}, async ({ rpc, workspace }) => {
    assert.deepEqual(await rpc({ method: "accounts.list", refresh: true }), []);
    const catalog = await rpc({ method: "models.list" });
    assert.deepEqual(catalog.models.map(({ provider }) => provider), ["demo"]);
    const chat = await rpc({ method: "conversation.create", cwd: workspace, provider: "demo" });
    assert.equal(await rpc({ method: "git.summary", cwd: workspace }), null);
    await rpc({ method: "run.start", conversationId: chat.id, text: "S1 fixture" });
    for (let attempt = 0; attempt < 100; attempt++) {
      const { conversations } = await rpc({ method: "bootstrap" });
      const saved = conversations.find(({ id }) => id === chat.id);
      if (!saved.runId) {
        assert.equal(saved.state, "completed");
        return;
      }
      await delay(50);
    }
    assert.fail("the demo turn did not finish");
  });
  assert.deepEqual(attempts, [keeper, ...macProcessStart]);
});

test("S1's desktop core starts its configured Connect host on a loopback relay", { timeout: 20_000 }, async (t) => {
  const relay = createServer();
  relay.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 503 Test relay\r\nConnection: close\r\n\r\n"));
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  t.after(() => new Promise((done) => relay.close(done)));
  const attempts = await withS1Core(t, (data) => {
    mkdirSync(join(data, "connect"), { mode: 0o700 });
    writeFileSync(join(data, "connect", "settings.json"), JSON.stringify({
      reachable: true, bridge: "ws://127.0.0.1:" + relay.address().port, name: "Studio",
    }));
  }, async ({ stderr }) => {
    for (let attempt = 0; attempt < 100 && !stderr().includes("loopback Connect host"); attempt++) await delay(20);
    assert.match(stderr(), /loopback Connect host/);
  });
  assert.deepEqual(attempts, [keeper, ...macProcessStart, ["spawn", basename(process.execPath), "loopback Connect host"]]);
});

test("the single-window broker starts behind the check bootstrap and ends with its stdin", { timeout: 20_000 }, async (t) => {
  // apps/shell/src/broker/mod.rs `broker_command`: a shielded shell gives its broker the core's
  // bootstrap. Plain Node stands in for Electron as Node, as for the core above.
  const root = scratch(t);
  const data = createCheckData(root);
  const child = spawn(process.execPath, [fileURLToPath(new URL("../dist/core/check-core.cjs", import.meta.url)),
    fileURLToPath(new URL("../dist/connect/connect.mjs", import.meta.url)), "broker", "--data", data,
    "--socket", join(root, "broker.sock"), "--until-stdin-ends"].flatMap((arg, i) => i === 0 ? ["--require", arg] : [arg]), {
    env: { PATH: "/usr/bin:/bin", HOME: root, TMPDIR: root, ELECTRON_RUN_AS_NODE: "1", CADREGA_CHECK_CORE: "1",
      CADREGA_DATA_DIR: data, CADREGA_CHECK_DATA: checkDataIdentity(data) },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const stopped = once(child, "close");
  const deadline = setTimeout(() => child.kill("SIGKILL"), 15_000);
  try {
    const ready = await new Promise((resolve) => {
      createInterface({ input: child.stdout }).on("line", (line) => { if (line.startsWith("cadrega-broker-ready ")) resolve(line); });
      stopped.then(() => resolve(null));
    });
    assert.ok(ready, stderr);
  } finally {
    child.stdin.end();
    assert.deepEqual(await stopped, [0, null], stderr);
    clearTimeout(deadline);
  }
  assert.doesNotMatch(stderr, /shield violation/);
});

test("the non-shielded built core stops its Connect host with owner-style descriptor wiring", { timeout: 20_000 }, async (t) => {
  const relay = createServer();
  let contacted = false;
  relay.on("upgrade", (_req, socket) => {
    contacted = true;
    socket.end("HTTP/1.1 503 Test relay\r\nConnection: close\r\n\r\n");
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  t.after(() => new Promise((done) => relay.close(done)));
  await withS1Core(t, (data) => {
    mkdirSync(join(data, "connect"), { mode: 0o700 });
    // The direct road off: this real host never listens on this Mac's network (docs/connect.md, «La strada diretta»).
    writeFileSync(join(data, "connect", "settings.json"), JSON.stringify({
      reachable: true, bridge: "ws://127.0.0.1:" + relay.address().port, name: "Studio", direct: false,
    }));
  }, async ({ data, stderr }) => {
    for (let attempt = 0; attempt < 100 && !contacted; attempt++) await delay(20);
    const hostLog = join(data, "connect", "host.log");
    assert.ok(contacted, stderr() + (existsSync(hostLog) ? readFileSync(hostLog, "utf8") : "no host log"));
  }, { shielded: false });
});

for (const scene of ["app", "passo1"]) test(`${scene === "app" ? "S1" : "passo 1"}'s supervised relay is restricted to its scratch directory and loopback`, (t) => {
  const outer = realpathSync(tmpdir());
  const root = mkdtempSync(join(outer, `cadrega-${scene}-check-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = process.cwd();
  const home = join(root, "wrangler-home");
  const cwd = join(home, "worker");
  mkdirSync(cwd, { recursive: true });
  const argv = ["dev", "--local", "--ip", "127.0.0.1", "--port", "32000", "--inspector-ip", "127.0.0.1",
    "--inspector-port", "32100", "--persist-to", join(root, "relay-state"), "--show-interactive-dev-session=false", "--live-reload=false"];
  process.chdir(cwd);
  try {
    const [exe, command, env] = checkTarget("node", "connect-relay", argv, { CLOUDFLARE_API_TOKEN: "fake", TMPDIR: outer });
    assert.equal(exe, process.execPath);
    assert.match(command[0], /services\/relay\/node_modules\/wrangler\/bin\/wrangler\.js$/);
    assert.equal(env.HOME, home);
    assert.equal(env.ELECTRON_RUN_AS_NODE, "1");
    assert.equal(env.CLOUDFLARE_API_TOKEN, undefined);
    const remote = [...argv];
    remote[3] = "0.0.0.0";
    assert.throws(() => checkTarget("node", "connect-relay", remote, {}), { code: 79 });
    const someoneElsesData = [...argv];
    someoneElsesData[11] = join(outer, "relay-state");
    assert.throws(() => checkTarget("node", "connect-relay", someoneElsesData, {}), { code: 79 });
  } finally {
    process.chdir(before);
  }
});

test("a relay in a scratch directory no scene names is refused", (t) => {
  const outer = realpathSync(tmpdir());
  const root = mkdtempSync(join(outer, "cadrega-other-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = process.cwd();
  const cwd = join(root, "wrangler-home", "worker");
  mkdirSync(cwd, { recursive: true });
  const argv = ["dev", "--local", "--ip", "127.0.0.1", "--port", "32000", "--inspector-ip", "127.0.0.1",
    "--inspector-port", "32100", "--persist-to", join(root, "relay-state"), "--show-interactive-dev-session=false", "--live-reload=false"];
  process.chdir(cwd);
  try {
    assert.throws(() => checkTarget("node", "connect-relay", argv, { TMPDIR: outer }), { code: 79 });
  } finally {
    process.chdir(before);
  }
});
