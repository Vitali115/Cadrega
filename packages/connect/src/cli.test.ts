import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { readRoadLine } from "./meter";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { CORE_READY_PREFIX, coreReadySchema } from "../../contracts/src/shell";
import { WIRE_VERSION } from "../../contracts/src/wire";
import { connectDir } from "./app-files";
import { startClient } from "./client";
import { call, dialTcp, fakeCore, PROBE, remember } from "./fake-core";
import { startHost } from "./host";
import { loadIdentity, readIdentity } from "./identity";
import { TRUST_FILE, trustDevice } from "./trust";
import { BROKER_READY_PREFIX, brokerReadySchema, fromBrokerSchema, parseLine, type FromBroker } from "./control-protocol";

/**
 * The command line as the shell runs it: a bundled connect.mjs in a process of its own. The
 * runtime is Node, or another binary run as Node (CONNECT_TEST_RUNTIME=<Electron's binary>):
 * then its BoringSSL meets this process's OpenSSL, client to host and host to client.
 */
const runtime = process.env.CONNECT_TEST_RUNTIME || process.execPath;
let bundleDir: string;
let script: string;
beforeAll(async () => {
  bundleDir = await mkdtemp(join(tmpdir(), "connect-cli-"));
  script = join(bundleDir, "connect.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL("./main.ts", import.meta.url))],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: script,
    logLevel: "silent",
    // The `ws` package, bundled here (the product's build leaves it to node_modules), asks for Node's own modules with require.
    banner: { js: 'import { createRequire as __nodeRequire } from "node:module"; const require = __nodeRequire(import.meta.url);' },
  });
});
afterAll(() => rm(bundleDir, { recursive: true, force: true }));

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "connect-cli-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

interface Run {
  child: ChildProcessWithoutNullStreams;
  stdout: () => string;
  stderr: () => string;
  exited: Promise<number | null>;
  /** The next line on stdout. */
  line: () => Promise<string>;
  /** The next line on stderr. */
  errorLine: () => Promise<string>;
}

function run(args: string[], pairing?: number): Run {
  const child = spawn(runtime, [script, ...args], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    stdio: ["pipe", "pipe", "pipe", ...(pairing === undefined ? [] : [pairing])],
    // The custom fourth descriptor selects the generic overload. Stdio 0–2 are always pipes.
  }) as ChildProcessWithoutNullStreams;
  let out = "", err = "";
  child.stdout.on("data", (d: Buffer) => (out += d));
  child.stderr.on("data", (d: Buffer) => (err += d));
  const exited = once(child, "exit").then(([code]) => code as number | null);
  const outLines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const errLines = createInterface({ input: child.stderr })[Symbol.asyncIterator]();
  cleanup.push(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  return {
    child,
    stdout: () => out,
    stderr: () => err,
    exited,
    line: () => outLines.next().then((r) => String(r.value)),
    errorLine: () => errLines.next().then((r) => String(r.value)),
  };
}

/** A fake core, a host in this process, and a Computer's file for a client the host trusts. */
async function computer(fields: Record<string, unknown> = {}, visitorName?: string, coreOptions?: Parameters<typeof fakeCore>[1]) {
  const dir = await scratch();
  const dataDir = join(dir, "data");
  await mkdir(dataDir);
  await loadIdentity(join(dir, "host"), "Studio");
  const client = await loadIdentity(join(dir, "client"), "Laptop");
  await trustDevice(join(dir, "host"), client.fingerprint, "Laptop");
  if (visitorName !== undefined) {
    await mkdir(connectDir(dataDir), { mode: 0o700 });
    await writeFile(join(connectDir(dataDir), "settings.json"), JSON.stringify({ name: fields.name }), { mode: 0o600 });
    const db = new DatabaseSync(join(dir, "host", TRUST_FILE));
    db.prepare("UPDATE devices SET name = ? WHERE fingerprint = ?").run(visitorName, client.fingerprint);
    db.close();
  }
  const core = await fakeCore(dataDir, coreOptions);
  cleanup.push(() => core.close());
  const log: string[] = [];
  const host = await startHost({ dataDir, listen: "127.0.0.1:0", identityDir: join(dir, "host"), log: (line) => log.push(line) });
  cleanup.push(() => host.close());
  // Named after the key it pins, 0600, as the one writer saves it (computer-file.ts, `saveComputer`).
  const file = join(dir, `${host.fingerprint}.json`);
  // `identity` relative: resolved against the file's folder.
  await writeFile(file, JSON.stringify({ name: "Casa (prova)", remote: `127.0.0.1:${host.address.port}`, pin: host.fingerprint, identity: "client", ...fields }), { mode: 0o600 });
  return { dir, dataDir, core, host, file, log };
}

describe("connect.mjs", () => {
  it("client: one ready line, as a core prints it; a link that names the Computer; gone when stdin ends", async () => {
    const { file, core } = await computer();
    const client = run(["client", "--computer", file, "--until-stdin-ends"]);
    const line = await client.line();
    expect(line.startsWith(CORE_READY_PREFIX)).toBe(true);
    const ready = coreReadySchema.parse(JSON.parse(line.slice(CORE_READY_PREFIX.length)));
    expect(ready.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    // A secret of its own for its pages, never a token of the core's (GPT-6.2 Astra's R1).
    expect(ready.token).toMatch(/^[0-9a-f]{64}$/);
    expect(ready.token).not.toBe(core.file.token);
    remember({ origin: ready.url, ready });
    const answer = await call(ready.url, "/rpc", { method: "POST", headers: { origin: ready.url }, body: "{}" });
    // Host made the core's; Origin does not cross (mux.ts FORWARDED_HEADERS: the client checked it here).
    expect(JSON.parse(answer.body)).toMatchObject({ host: new URL(core.url).host, body: "{}" });
    expect(JSON.parse(answer.body).origin).toBeUndefined();
    // The helper's side of the link: its token first, then the greeting.
    const helper = connect(ready.link.path);
    helper.write(JSON.stringify({ type: "link.hello", token: ready.link.token }) + "\n");
    const [greeting] = await once(createInterface({ input: helper }), "line");
    expect(JSON.parse(greeting)).toEqual({ type: "ready", url: ready.url, token: ready.token, computer: { name: "Casa (prova)" } });
    helper.destroy();
    client.child.stdin.end();
    expect(await client.exited).toBe(0);
    // One ready line on stdout, nothing else; the road's state lines (meter.ts) on stderr, with its other lines.
    expect(client.stdout()).toBe(line + "\n");
    const roads = client.stderr().split("\n").filter((said) => said.startsWith("connect-road "));
    expect(roads.length).toBeGreaterThanOrEqual(1);
    for (const said of roads) expect(readRoadLine(said)).toMatchObject({ role: "chat" });
    expect(readRoadLine(roads[0]!)!.road).toBe("direct");
    expect(existsSync(ready.link.path)).toBe(false);
  });

  it("client in helper mode: its road's state lines under its own role, on stderr; stdout its ready line and the door's lines only", async () => {
    const { file } = await computer();
    const client = run(["client", "--computer", file, "--secret-from-stdin", "--helper"]);
    client.child.stdin.write("cd".repeat(32) + "\n");
    const line = await client.line();
    expect(line.startsWith(CORE_READY_PREFIX)).toBe(true);
    expect(coreReadySchema.parse(JSON.parse(line.slice(CORE_READY_PREFIX.length))).token).toBe("cd".repeat(32));
    client.child.stdin.end();
    expect(await client.exited).toBe(0);
    for (const said of client.stdout().trim().split("\n")) expect(said.startsWith(CORE_READY_PREFIX) || said.startsWith("connect-door ")).toBe(true);
    const roads = client.stderr().split("\n").filter((said) => said.startsWith("connect-road "));
    expect(roads.length).toBeGreaterThanOrEqual(1);
    for (const said of roads) expect(readRoadLine(said)).toMatchObject({ role: "helper" });
  });

  it("client --window-id: the Computer's core is told that window on what the door forwards; an id of other characters, or none, is a usage error", async () => {
    const { file, core } = await computer();
    // The shell's own id for its window (a UUID there): the same at every start of this Computer's helper.
    const id = "7F3A9C1E-22B4-4D0A-9E51-0C6B1F2A3D44";
    const client = run(["client", "--computer", file, "--until-stdin-ends", "--window-id", id]);
    const line = await client.line();
    expect(line.startsWith(CORE_READY_PREFIX)).toBe(true);
    const ready = coreReadySchema.parse(JSON.parse(line.slice(CORE_READY_PREFIX.length)));
    remember({ origin: ready.url, ready });
    const answer = await call(ready.url, "/rpc", { method: "POST", headers: { origin: ready.url }, body: "{}" });
    expect(answer.status).toBe(200);
    expect(core.seen.find((s) => s.path === "/rpc")?.window).toBe(id);
    client.child.stdin.end();
    expect(await client.exited).toBe(0);
    for (const bad of [["--window-id", "una finestra"], ["--window-id", "--helper"], ["--window-id"], ["--window-id", "x".repeat(201)]]) {
      const refused = run(["client", "--computer", file, "--until-stdin-ends", ...bad]);
      expect(await refused.exited).not.toBe(0);
      expect(refused.stderr()).toMatch(/--window-id: 1 to 200 characters/);
      expect(refused.stdout()).toBe("");
    }
  });

  it("client: stdin EOF stops the paired client before the Computer answers", async () => {
    const host = createServer();
    cleanup.push(() => new Promise<void>((done) => host.close(() => done())));
    await new Promise<void>((done) => host.listen(0, "127.0.0.1", done));
    const accepted = once(host, "connection");

    const { file } = await computer({ remote: `127.0.0.1:${(host.address() as AddressInfo).port}` });
    const client = run(["client", "--computer", file, "--until-stdin-ends"]);
    const [socket] = await accepted;
    cleanup.push(() => socket.destroy());

    // The shell sends this line and closes the pipe when dropping its child.
    client.child.stdin.end("close-in 14900\n");
    expect(await client.exited).toBe(0);
    expect(client.stdout()).toBe("");
  }, 5000);

  it("client: uses the inherited pairing after its name has been replaced and resolves identity from that name", async () => {
    const { file } = await computer();
    const held = await open(file, "r");
    try {
      await rename(file, file + ".old");
      await writeFile(file, "not a pairing", { mode: 0o600 });
      const client = run(["client", "--computer", file, "--computer-fd", "3", "--until-stdin-ends"], held.fd);
      expect(await client.line()).toMatch(/^cadrega-core-ready /);
      client.child.stdin.end();
      expect(await client.exited).toBe(0);
    } finally {
      await held.close();
    }
  });

  it("client: checks the inherited pairing's mode even when the named file is private", async () => {
    const { file } = await computer();
    await rename(file, file + ".old");
    await writeFile(file, await readFile(file + ".old"), { mode: 0o600 });
    await chmod(file + ".old", 0o644);
    const held = await open(file + ".old", "r");
    try {
      const client = run(["client", "--computer", file, "--computer-fd", "3"], held.fd);
      expect(await client.exited).toBe(2);
      expect(client.stdout()).toBe("");
      expect(client.stderr()).toMatch(/permissions 0600/);
    } finally {
      await held.close();
    }
  });

  it("client: exits with code 3 and one line when the other computer's core is another one", async () => {
    const { file, core } = await computer();
    const client = run(["client", "--computer", file, "--until-stdin-ends"]);
    const ready = JSON.parse((await client.line()).slice(CORE_READY_PREFIX.length));
    remember({ origin: ready.url, ready });
    await core.restart();
    expect((await call(ready.url, PROBE)).status).toBe(503);
    await call(ready.url, PROBE).catch(() => undefined);
    expect(await client.exited).toBe(3);
    // One line says why; besides it only the client's two progress notes, each in its exact form.
    const notes = [/^connect: Casa \(prova\) by the direct road$/, /^connect: the session with Casa \(prova\) was lost \([^)]*\)$/];
    // The road's state lines (meter.ts) are its own, not words: left aside.
    const lines = client.stderr().trim().split("\n").filter((said) => !said.startsWith("connect-road "));
    const said = lines.filter((line) => !notes.some((note) => note.test(line)));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/restarted/);
    expect(lines.length - said.length).toBeLessThanOrEqual(3);
  });

  it("client: refuses a Computer's file that is not as it should be, with one line and code 2", async () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ remote: "no port here" }, /host:port/],
      [{ pin: "" }, /pin/],
    ];
    for (const [fields, reason] of cases) {
      const { file } = await computer(fields);
      const client = run(["client", "--computer", file, "--until-stdin-ends"]);
      expect(await client.exited).toBe(2);
      expect(client.stdout()).toBe("");
      expect(client.stderr().trim().split("\n")).toHaveLength(1);
      expect(client.stderr()).toMatch(reason);
    }
    const missing = run(["client", "--computer", "/nonexistent/computer.json"]);
    expect(await missing.exited).toBe(2);
    expect(missing.stderr().trim().split("\n")).toHaveLength(1);
    // A file under another name than its key's: never read as that Computer.
    const { file, dir } = await computer();
    const renamed = join(dir, "casa.json");
    await writeFile(renamed, await readFile(file), { mode: 0o600 });
    const misnamed = run(["client", "--computer", renamed, "--until-stdin-ends"]);
    expect(await misnamed.exited).toBe(2);
    expect(misnamed.stderr().trim().split("\n")).toHaveLength(1);
    expect(misnamed.stderr()).toMatch(/named after the key it pins/);
  });

  it("client: refuses a Computer's file or an identity others could have changed, with one line and code 2", async () => {
    const { file, dir } = await computer();
    await chmod(file, 0o666);
    const open = run(["client", "--computer", file, "--until-stdin-ends"]);
    expect(await open.exited).toBe(2);
    expect(open.stdout()).toBe("");
    expect(open.stderr().trim().split("\n")).toHaveLength(1);
    expect(open.stderr()).toMatch(/permissions/);
    await chmod(file, 0o600);
    await chmod(join(dir, "client"), 0o755);
    const shared = run(["client", "--computer", file, "--until-stdin-ends"]);
    expect(await shared.exited).toBe(2);
    expect(shared.stderr().trim().split("\n")).toHaveLength(1);
    expect(shared.stderr()).toMatch(/permissions/);
  });

  it.each([
    ["A".repeat(65), "A".repeat(64), "B".repeat(65), "B".repeat(64)],
    ["Mac\ud800mini", "Mac mini", "Studio\u202eNord", "Studio Nord"],
  ])("old pairing and trust names still open a session and are safe in the greeting and logs (%s)", async (name, shown, visitor, visitorShown) => {
    const { file, host, log } = await computer({ name }, visitor);
    expect(host.name).toBe(shown);
    const client = run(["client", "--computer", file, "--until-stdin-ends"]);
    const line = await client.line();
    expect(line.startsWith(CORE_READY_PREFIX)).toBe(true);
    const ready = coreReadySchema.parse(JSON.parse(line.slice(CORE_READY_PREFIX.length)));
    const helper = connect(ready.link.path);
    helper.write(JSON.stringify({ type: "link.hello", token: ready.link.token }) + "\n");
    const [greeting] = await once(createInterface({ input: helper }), "line");
    helper.destroy();
    expect(JSON.parse(greeting).computer).toEqual({ name: shown });
    remember({ origin: ready.url, ready });
    expect((await call(ready.url, PROBE)).status).toBe(200);
    expect(log).toContain(`connect: ${visitorShown} connected`);
    client.child.stdin.end();
    expect(await client.exited).toBe(0);
    expect(client.stderr().split("\n")).toContain(`connect: ${shown} by the direct road`);
  });

  it("host: lets a trusted client in, and listens on nothing but loopback", async () => {
    const dir = await scratch();
    const dataDir = join(dir, "data");
    await mkdir(dataDir);
    const core = await fakeCore(dataDir);
    cleanup.push(() => core.close());
    const clientIdentity = await loadIdentity(join(dir, "client"), "Laptop");
    await loadIdentity(join(dir, "host"), "Studio");
    await trustDevice(join(dir, "host"), clientIdentity.fingerprint, "Laptop");
    const host = run(["host", "--data", dataDir, "--identity", join(dir, "host"), "--listen", "127.0.0.1:0"]);
    const said = await host.errorLine();
    const [, port, key] = /on 127\.0\.0\.1:(\d+), key (\S+)$/.exec(said) ?? [];
    expect(key).toBe((await readIdentity(join(dir, "host"))).fingerprint);
    const client = remember(await startClient({ carrier: () => dialTcp(Number(port)), hostFingerprint: key!, identityDir: join(dir, "client"), linkPath: join(dir, "l.sock") }));
    cleanup.push(() => client.close());
    expect((await call(client.origin, PROBE)).status).toBe(200);
    host.child.kill("SIGTERM");
    expect(await host.exited).toBe(0);
    const open = run(["host", "--data", dataDir, "--identity", join(dir, "host"), "--listen", "0.0.0.0:0"]);
    expect(await open.exited).toBe(1);
    expect(open.stderr()).toMatch(/only on 127\.0\.0\.1/);
  });

  it("identity and trust", async () => {
    const dir = await scratch();
    const first = run(["identity", "--dir", join(dir, "id"), "--name", "Studio"]);
    expect(await first.exited).toBe(0);
    const fingerprint = first.stdout().trim();
    const again = run(["identity", "--dir", join(dir, "id")]);
    expect(await again.exited).toBe(0);
    expect(again.stdout().trim()).toBe(fingerprint);
    const add = run(["trust", "--dir", join(dir, "id"), "--add", fingerprint, "--name", "Itself"]);
    expect(await add.exited).toBe(0);
    expect(JSON.parse(add.stdout()).map((d: { name: string }) => d.name)).toEqual(["Itself"]);
    const remove = run(["trust", "--dir", join(dir, "id"), "--remove", fingerprint]);
    expect(await remove.exited).toBe(0);
    expect(JSON.parse(remove.stdout())).toEqual([]);
    const bad = run(["trust", "--dir", join(dir, "id"), "--add", "not-a-key", "--name", "x"]);
    expect(await bad.exited).toBe(1);
    // The one rule for names (GPT-6.2 Astra's eighth reading): a second line or a direction mark is refused, the list as it was.
    for (const name of ["Sala\nNord", "Sala\u202eNord"]) {
      const refused = run(["trust", "--dir", join(dir, "id"), "--add", fingerprint, "--name", name]);
      expect(await refused.exited).toBe(1);
      expect(refused.stderr()).toMatch(/--name needs to be a name of 1 to 64 characters/);
    }
    const listed = run(["trust", "--dir", join(dir, "id")]);
    expect(await listed.exited).toBe(0);
    expect(JSON.parse(listed.stdout())).toEqual([]);
    const badIdentity = run(["identity", "--dir", join(dir, "id2"), "--name", "Sala\u2066Nord"]);
    expect(await badIdentity.exited).toBe(1);
  });
});

// GPT-6.2 Astra's second reading of e7a126d9 (review-tests/second-pipe.py, a control that was
// green): the host told its core on stdin ends, and ends well, when the one process that writes
// that pipe is killed, while its relay says nothing. Ported from her Python to this file's bundle;
// the record carries the remote credential where hers carried a token (R1).
describe("the host told its core on its stdin", () => {
  it("ends by itself, code 0, once the sole writer of its stdin is killed, its relay silent", async () => {
    const dir = await scratch();
    const data = join(dir, "data");
    await mkdir(data);
    const { createServer } = await import("node:net");
    const { realpath } = await import("node:fs/promises");
    // A relay on loopback that accepts and never answers.
    const held = new Set<import("node:net").Socket>();
    const relay = createServer((socket) => (held.add(socket), socket.on("error", () => {})));
    await new Promise<void>((done) => relay.listen(0, "127.0.0.1", done));
    cleanup.push(() => new Promise<void>((done) => (held.forEach((s) => s.destroy()), relay.close(() => done()))));
    const record = { url: "http://127.0.0.1:1", remote: "f".repeat(64), pid: process.pid, build: "fixture", startedAt: 1, dataDir: await realpath(data) };
    // The writer: says the record, then holds its end of the pipe until it is killed.
    const writer = spawn(process.execPath, ["-e", `process.stdout.write(${JSON.stringify(JSON.stringify(record) + "\n")}); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "ignore"] });
    cleanup.push(() => void writer.kill("SIGKILL"));
    const port = (relay.address() as { port: number }).port;
    const host = spawn(runtime, [script, "host", "--identity", join(data, "identity"), "--data", data, "--listen", "127.0.0.1:0", "--relay", `ws://127.0.0.1:${port}`, "--move-room", "--core-from-stdin"], {
      stdio: [writer.stdout, "ignore", "pipe"],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", HOME: dir },
    });
    // This process keeps no end of the writer's pipe: the host's stdin ends with the writer.
    writer.stdout.destroy();
    cleanup.push(() => {
      if (host.exitCode === null && host.signalCode === null) host.kill("SIGKILL");
    });
    const exited = once(host, "exit");
    let said = "";
    await new Promise<void>((done, fail) => {
      const timer = setTimeout(() => fail(new Error(`the host did not open: ${said.slice(0, 800)}`)), 6000);
      host.stderr.on("data", (d: Buffer) => {
        said += d;
        if (said.includes("connect: host")) clearTimeout(timer), done();
      });
    });
    const start = Date.now();
    writer.kill("SIGKILL");
    const [code] = await Promise.race([exited, new Promise<never>((_, fail) => setTimeout(() => fail(new Error("the host is still running 8 s after its writer was killed")), 8000))]);
    expect(code).toBe(0);
    expect(Date.now() - start).toBeLessThan(8000);
  }, 20000);
});

describe("connect.mjs broker", () => {
  it("--check answers that it runs, and does nothing else", async () => {
    const r = run(["broker", "--check"]);
    expect(await r.exited).toBe(0);
    expect(r.stdout()).toBe("cadrega-broker ok\n");
  });

  it("one ready line with its control token, which nothing else ever says; the shell attaches; gone when stdin ends", async () => {
    const c = await computer();
    const data = await scratch();
    await mkdir(join(data, "connect", "computers"), { recursive: true, mode: 0o700 });
    await writeFile(join(data, "connect", "computers", `${c.host.fingerprint}.json`), JSON.stringify({ name: "Casa", remote: `127.0.0.1:${c.host.address.port}`, pin: c.host.fingerprint, identity: join(c.dir, "client") }), { mode: 0o600 });
    const socket = join(await scratch(), "b.sock");
    const broker = run(["broker", "--data", data, "--socket", socket, "--until-stdin-ends"]);
    const line = await broker.line();
    expect(line.startsWith(BROKER_READY_PREFIX)).toBe(true);
    const ready = brokerReadySchema.parse(JSON.parse(line.slice(BROKER_READY_PREFIX.length)));
    const shell = connect(socket);
    await once(shell, "connect");
    let said = "";
    shell.on("data", (d: Buffer) => (said += d));
    shell.write(JSON.stringify({ type: "hello", token: ready.control.token }) + "\n" + JSON.stringify({ type: "directory.watch" }) + "\n");
    const deadline = Date.now() + 8000;
    while (!said.split("\n").some((l) => parseLine(fromBrokerSchema, l)?.type === "computers") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    for (const l of said.split("\n").filter(Boolean)) expect(parseLine(fromBrokerSchema, l), l).not.toBeNull();
    shell.destroy();
    broker.child.stdin.end();
    expect(await broker.exited).toBe(0);
    expect(broker.stdout().split("\n").filter(Boolean)).toEqual([line]);
    expect(broker.stderr()).not.toContain(ready.control.token);
  }, 20000);

  it.each(["stdin", "SIGTERM", "SIGINT", "SIGKILL"] as const)("releases the real broker's listeners on %s", async (how) => {
    const c = await computer({}, undefined, {
      record: { wire: WIRE_VERSION },
      events: (url, res) => {
        if (url.searchParams.get("catalog") !== "1") return false;
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write('data: {"type":"catalog","rows":[],"pulses":{},"total":0}\n\n');
        return true;
      },
    });
    const data = await scratch();
    const computers = join(data, "connect", "computers");
    await mkdir(computers, { recursive: true, mode: 0o700 });
    await writeFile(join(computers, `${c.host.fingerprint}.json`), JSON.stringify({
      name: "Studio", remote: `127.0.0.1:${c.host.address.port}`, pin: c.host.fingerprint, identity: join(c.dir, "client"),
    }), { mode: 0o600 });
    const socket = join(await scratch(), "b.sock");
    const broker = run(["broker", "--data", data, "--socket", socket, "--until-stdin-ends"]);
    try {
      const line = await broker.line();
      expect(line).toMatch(/^cadrega-broker-ready /);
      const ready = brokerReadySchema.parse(JSON.parse(line.slice(BROKER_READY_PREFIX.length)));
      const shell = connect(socket);
      try {
        const closed = new Promise<void>((resolve) => shell.once("close", resolve));
        await once(shell, "connect");
        const lines = createInterface({ input: shell });
        const iterator = lines[Symbol.asyncIterator]();
        async function waitFor<T extends FromBroker>(test: (frame: FromBroker) => frame is T): Promise<T> {
          for (;;) {
            const next = await iterator.next();
            if (next.done) throw new Error("The broker closed before sending the expected frame");
            const frame = parseLine(fromBrokerSchema, next.value);
            if (frame && test(frame)) return frame;
          }
        }
        const say = (frame: object) => shell.write(JSON.stringify(frame) + "\n");
        say({ type: "hello", token: ready.control.token });
        say({ type: "directory.watch" });
        const catalog = await waitFor((f): f is Extract<FromBroker, { type: "catalog" }> => f.type === "catalog" && f.live);
        say({ type: "lease.open", id: "open", computer: catalog.computer, incarnation: catalog.incarnation, generation: catalog.generation, scope: "reader" });
        const lease = await waitFor((f): f is Extract<FromBroker, { type: "lease" }> => f.type === "lease");
        const request = () => call(lease.url, "/rpc", {
          method: "POST", headers: { authorization: `Bearer ${lease.token}` }, body: '{"method":"canvas.access"}',
        });
        expect((await request()).status).toBe(200);

        if (how === "stdin") broker.child.stdin.end();
        else broker.child.kill(how);
        const code = await broker.exited;
        if (how === "SIGKILL") expect(broker.child.signalCode).toBe("SIGKILL");
        else expect(code).toBe(0);
        await closed;
        await expect(request()).rejects.toMatchObject({ code: "ECONNREFUSED" });
        if (how !== "SIGKILL") expect(existsSync(socket)).toBe(false);
      } finally {
        shell.destroy();
      }
    } finally {
      if (broker.child.exitCode === null && broker.child.signalCode === null) broker.child.kill("SIGKILL");
      await broker.exited;
    }
  });

  it("ends by itself when no pairing is there; refuses a socket name already taken", async () => {
    const data = await scratch();
    const socket = join(await scratch(), "b.sock");
    const alone = run(["broker", "--data", data, "--socket", socket, "--until-stdin-ends"]);
    expect(await alone.exited).toBe(0);
    await writeFile(socket, "taken");
    const taken = run(["broker", "--data", data, "--socket", socket, "--until-stdin-ends"]);
    expect(await taken.exited).not.toBe(0);
    expect(await readFile(socket, "utf8")).toBe("taken");
  }, 20000);
});
