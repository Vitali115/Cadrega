import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LOCKED_FLAGS, bindAgentDeviceLauncher } from "./AgentDeviceShim";

/**
 * The bound launcher an agent drives its simulator with (AgentDeviceShim.ts), run for real: a
 * stand-in for agent-device prints what it was given, a loopback listener stands for the daemon.
 * The launcher always sends its own simulator, session and config, and refuses any flag that would
 * change them or name another daemon.
 */

const SIM = "8A2B4C6D-1E3F-4A5B-9C7D-0E1F2A3B4C5D";
const OTHER = "0F1E2D3C-4B5A-4978-8695-A4B3C2D1E0F9";
const SESSION = "cadrega-0123456789abcdef0123";

let dir = "";
let daemon: Server;
let launcherPath = "";
let configPath = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "dshim-"));
  daemon = createServer((socket) => socket.end());
  await new Promise<void>((resolve) => daemon.listen(0, "127.0.0.1", () => resolve()));
  const { port } = daemon.address() as AddressInfo;
  const entryPath = join(dir, "fake-agent-device.mjs");
  await writeFile(entryPath, "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
  ({ launcherPath, configPath } = await bindAgentDeviceLauncher({
    stateDir: join(dir, "state"),
    nodePath: process.execPath,
    endpoint: { baseUrl: `http://127.0.0.1:${port}`, token: "secret", entryPath, stateDir: join(dir, "state") },
    session: SESSION,
    deviceId: SIM,
  }));
});

afterAll(async () => {
  await new Promise<void>((resolve) => daemon.close(() => resolve()));
  await rm(dir, { recursive: true, force: true });
});

function launch(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(launcherPath, args, { timeout: 15_000, env: { PATH: process.env.PATH ?? "" } }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as NodeJS.ErrnoException).code === "number" ? Number((error as NodeJS.ErrnoException).code) : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

const BOUND = ["--config", "", "--session", SESSION, "--platform", "ios", "--udid", SIM];
const bound = () => BOUND.map((value, index) => (index === 1 ? configPath : value));

describe("the bound agent-device launcher", () => {
  it("sends its own simulator, session, platform and config with every command", async () => {
    const run = await launch("snapshot", "-i");
    expect(run.stderr).toBe("");
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(["snapshot", "-i", ...bound()]);
  });

  it("keeps what follows `--` as the command's own words", async () => {
    const run = await launch("fill", "@e2", "--", "--udid is just text");
    expect(run.code).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual(["fill", "@e2", ...bound(), "--", "--udid is just text"]);
  });

  it("refuses every flag that would move it to another simulator, session or daemon, in either form", async () => {
    const attempts: string[][] = [
      ["--udid", OTHER, "snapshot"],
      ["snapshot", `--udid=${OTHER}`],
      ["--device", "iPhone 15", "snapshot"],
      ["-d", OTHER, "snapshot"],
      ["--serial", OTHER, "snapshot"],
      ["-s", "other-session", "snapshot"],
      ["snapshot", "--session", "someone-elses"],
      ["snapshot", "--session=someone-elses"],
      ["--platform", "android", "snapshot"],
      ["--config", "/tmp/evil.json", "snapshot"],
      ["--state-dir", "/tmp/elsewhere", "snapshot"],
      ["--daemon-base-url", "http://10.0.0.2:9999", "snapshot"],
      ["--daemon-auth-token=stolen", "snapshot"],
      ["--daemon-transport", "socket", "snapshot"],
      ["--daemon-server-mode", "http", "snapshot"],
      ["--bearer-token", "x", "snapshot"],
    ];
    for (const args of attempts) {
      const run = await launch(...args);
      expect(run.code, args.join(" ")).toBe(1);
      expect(run.stdout, args.join(" ")).toBe("");
      expect(run.stderr, args.join(" ")).toMatch(/bound by Cadrega .* cannot be set/);
    }
    // Every locked flag is refused as an attempt above.
    for (const flag of LOCKED_FLAGS) expect(attempts.some((args) => args.some((arg) => arg === flag || arg.startsWith(`${flag}=`))), flag).toBe(true);
  });

  it("still refuses the management commands, and still answers help", async () => {
    const managed = await launch("daemon", "stop");
    expect(managed.code).toBe(1);
    expect(managed.stderr).toMatch(/Cadrega manages this device connection/);
    const help = await launch("--help");
    expect(help.code).toBe(0);
    expect(JSON.parse(help.stdout)).toEqual(["--help"]);
  });
});
