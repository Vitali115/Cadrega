import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { startNodeRelay } from "../../../services/relay/src/node";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { connectDir, connectSettingsWriter, DEFAULT_RELAY_URL } from "../../connect/src/app-files";
import { connectRelay, parseCli } from "./cli";

it("skips Electron preparation on Linux before resolving its optional binary", async () => {
  const { prepareElectronApp } = await import(resolve("scripts/electron-app.mjs"));
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    expect(prepareElectronApp()).toEqual({ skipped: "not macOS" });
  } finally { Object.defineProperty(process, "platform", platform); }
});

it("parses start and pairing arguments and refuses unsafe binds and ambiguous options", () => {
  expect(parseCli(["start", "--port", "0", "--host", "127.0.0.1", "--name", "Studio", "--connect"])).toMatchObject({ name: "Studio", port: "0", connect: true });
  expect(parseCli(["pair-accept", "--data", ".", "code"])).toMatchObject({ command: "pair-accept", token: "code", data: process.cwd() });
  for (const args of [["start", "--name", " --move-room "], ["start", "--host", "0.0.0.0"], ["start", "--port", "65536"], ["status", "--connect"], ["pair-accept"], ["start", "--data"], ["start", "--port", "2", "--port", "3"]])
    expect(() => parseCli(args)).toThrow();
});

/**
 * Which relay `start --connect`, `pair` and `pair-accept` use (cli.ts `connectRelay`): values and
 * files only. Nothing here starts a core or opens a socket, so naming Cadrega's own relay dials nothing.
 */
it("the relay is CADREGA_RELAY_URL, else the bridge saved in Connect settings, else Cadrega's own", async () => {
  const root = await mkdtemp(join(tmpdir(), "core-cli-relay-"));
  try {
    // A new data folder, no variable: Cadrega's own relay, and the folder is still not made.
    const fresh = join(root, "fresh");
    expect(await connectRelay(fresh, {})).toBe("wss://relay.cadrega.app");
    expect(await connectRelay(fresh, {})).toBe(DEFAULT_RELAY_URL);
    expect(existsSync(fresh)).toBe(false);
    // The variable comes first, over the default…
    expect(await connectRelay(fresh, { CADREGA_RELAY_URL: "wss://env-relay.example/" })).toBe("wss://env-relay.example");
    expect(await connectRelay(fresh, { CADREGA_RELAY_URL: "ws://127.0.0.1:8787" })).toBe("ws://127.0.0.1:8787");
    expect(await readdir(root)).toEqual([]);

    // …a bridge saved comes before the default…
    const saved = join(root, "saved");
    await connectSettingsWriter(saved).patch({ bridge: "wss://my-relay.workers.dev" });
    expect(await connectRelay(saved, {})).toBe("wss://my-relay.workers.dev");
    // …and the variable before the bridge saved.
    expect(await connectRelay(saved, { CADREGA_RELAY_URL: "wss://env-relay.example" })).toBe("wss://env-relay.example");

    // An older settings file that never named a bridge: the default.
    const older = join(root, "older");
    await mkdir(connectDir(older), { recursive: true });
    await writeFile(join(connectDir(older), "settings.json"), JSON.stringify({ name: "Studio" }));
    expect(await connectRelay(older, {})).toBe(DEFAULT_RELAY_URL);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("a bridge cleared in Connect settings is not replaced by Cadrega's own: the command stops and says what to set", async () => {
  const root = await mkdtemp(join(tmpdir(), "core-cli-relay-"));
  try {
    const data = join(root, "data");
    await connectSettingsWriter(data).patch({ bridge: null });
    await expect(connectRelay(data, {})).rejects.toThrow(/the bridge was cleared in Connect settings\. Set CADREGA_RELAY_URL .*wss:\/\/relay\.cadrega\.app/);
    // The variable still decides, when given.
    expect(await connectRelay(data, { CADREGA_RELAY_URL: "wss://env-relay.example" })).toBe("wss://env-relay.example");
    expect(await connectRelay(data, { CADREGA_RELAY_URL: DEFAULT_RELAY_URL })).toBe(DEFAULT_RELAY_URL);
    // A variable set to nothing names no relay, and is never read as «use the default».
    await expect(connectRelay(join(root, "fresh"), { CADREGA_RELAY_URL: "" })).rejects.toThrow(/CADREGA_RELAY_URL is empty/);
    // What is no relay's address is refused by the one rule (room.ts `relayOrigin`).
    await expect(connectRelay(data, { CADREGA_RELAY_URL: "https://relay.example" })).rejects.toThrow(/ws:\/\/ or wss:\/\//);
    await expect(connectRelay(data, { CADREGA_RELAY_URL: "ws://relay.example" })).rejects.toThrow(/wss:\/\//);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("the help says Connect is off unless asked for, and names the relay's order", async () => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (line: string) => void lines.push(line);
  try {
    const { runCli } = await import("./cli");
    await runCli(["--help"]);
  } finally {
    console.log = log;
  }
  const help = lines.join("\n");
  expect(help).toContain("Connect is off unless asked for");
  expect(help).toContain("CADREGA_RELAY_URL, else the bridge saved in Connect settings, else");
  expect(help).toContain("wss://relay.cadrega.app");
});

it("boots the standalone bundle with Node, proves the resident record and shuts down on SIGTERM", async () => {
  // Build into a private directory below the repo so external packages resolve normally.
  const root = await mkdtemp(resolve(".core-cli-test-"));
  const data = join(root, "data");
  const bin = join(root, "packages/core/bin");
  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  const env = { CADREGA_RELAY_URL: relay.url, HOME: root, TMPDIR: root, PATH: "/usr/bin:/bin", CADREGA_DEMO: "1", CADREGA_USAGE: "0", CADREGA_PULL_REQUESTS: "0", CADREGA_IMPORT: "0" };
  try {
    const script = resolve("scripts/build-core.mjs");
    const { buildCore } = await import(script);
    await buildCore(join(root, "dist"));
    await mkdir(bin, { recursive: true });
    const cli = join(bin, "cadrega-core.mjs");
    await copyFile("packages/core/bin/cadrega-core.mjs", cli);
    const run = (...args: string[]) => promisify(execFile)(process.execPath, [cli, ...args], { env, cwd: root, timeout: 10000 });
    expect((await run("--help")).stdout).toContain("pair-accept");
    const child = spawn(process.execPath, [cli, "start", "--data", data, "--name", "Test server", "--connect"], { env, cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (d) => output += d);
    child.stderr.on("data", (d) => output += d);
    const exited = once(child, "exit");
    try {
      await expect.poll(() => { if (child.exitCode !== null) throw new Error(output); return output; }, { timeout: 10000 }).toContain("Cadrega core: resident");
      expect((await run("status", "--data", data)).stdout).toMatch(/Running .*127\.0\.0\.1/);
      await expect.poll(() => output, { timeout: 5000 }).toMatch(/Connect fingerprint: [a-zA-Z0-9_-]{43}/);
      const peers: Array<{ child: ReturnType<typeof spawn>; exited: Promise<unknown[]> }> = [];
      const tool = (entry: string, ...args: string[]) => {
        const p = spawn(process.execPath, [entry, ...args], { cwd: root, env: { ...env, TMPDIR: "." }, stdio: "pipe" });
        let stdout = "", stderr = "";
        p.stdout.on("data", (d) => stdout += d);
        p.stderr.on("data", (d) => stderr += d);
        const exited = once(p, "exit");
        peers.push({ child: p, exited });
        const line = async (prefix: string) => {
          const find = () => stdout.split("\n").find((l) => l.startsWith(prefix));
          await expect.poll(() => p.exitCode === null ? find() : find() ?? stderr, { timeout: 5000 }).toMatch(new RegExp("^" + prefix));
          return find()!.slice(prefix.length);
        };
        return { line, exited, confirm: () => p.stdin.end("yes\n"), stop: () => p.stdin.end() };
      };
      try {
        const host = tool(cli, "pair", "--data", data);
        const guest = tool(cli, "pair-accept", await host.line("code "), "--data", join(root, "guest"));
        const [a, b] = await Promise.all([host.line("words "), guest.line("words ")]);
        expect(a).toBe(b);
        host.confirm();
        guest.confirm();
        expect(await Promise.all([host.exited, guest.exited])).toEqual([[0, null], [0, null]]);
        expect(await guest.line("paired ")).toContain("Test server");
        const client = tool(join(root, "dist/connect/connect.mjs"), "client", "--computer", await guest.line("file "), "--until-stdin-ends");
        const ready = JSON.parse(await client.line("cadrega-core-ready "));
        expect(ready.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
        const response = await fetch(ready.url + "/rpc", {
          method: "POST",
          headers: { origin: ready.url, authorization: `Bearer ${ready.token}`, "content-type": "application/json" },
          body: JSON.stringify({ method: "folders.roots" }),
          signal: AbortSignal.timeout(3000),
        });
        expect(response.status).toBe(200);
        expect(await response.json()).toMatchObject({ result: { roots: expect.any(Array), addedOn: expect.stringContaining("Test server") } });
        client.stop();
        expect(await client.exited).toEqual([0, null]);
      } finally {
        for (const { child, exited } of peers) {
          if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
          await exited;
        }
      }
      child.kill("SIGTERM");
      expect(await exited).toEqual([0, null]);
      await expect(readFile(join(data, "core.json"))).rejects.toMatchObject({ code: "ENOENT" });
      await expect(run("status", "--data", data)).rejects.toThrow(/not running/);
    } finally {
      if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
      await exited;
    }
  } finally { await relay.close(); await rm(root, { recursive: true, force: true }); }
}, 30000);
