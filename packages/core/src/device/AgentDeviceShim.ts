/**
 * Generates per-session bound `agent-device` CLI launchers and daemon config files.
 *
 * Security & ergonomics invariants (inherited from t3code):
 * - Runs with Cadrega's current Node (`ELECTRON_RUN_AS_NODE=1` when it is Electron, never under a
 *   standalone Node), never `npx`.
 * - Strips external `AGENT_DEVICE_*` env vars so ambient environment cannot hijack routing.
 * - Blocks management commands (`connect`, `disconnect`, `auth`, `daemon`, `device`) so an
 *   agent cannot replace Cadrega's managed daemon connection.
 * - Refuses every flag that would move the launcher off what it is bound to (its simulator, its
 *   session, its config, the daemon it talks to): `LOCKED_FLAGS`, given as `--flag value` or
 *   `--flag=value`. The bound values are always the ones sent.
 * - Pre-checks loopback TCP reachability to produce clear sandbox diagnostics.
 * - Concise CLI instructions are returned ONLY from `device_open` (zero always-on prompt bloat).
 */
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DeviceInfo } from "@cadrega/contracts";
import { nodePathIsElectron } from "../../../shared/src/processes";
import type { AgentDeviceEndpoint } from "./DeviceHost";

const HOSTS_DIR = "hosts";
const TARGETS_DIR = "targets";

const STALE_RUNTIME_MSG =
  "This agent-device command is out of date because Cadrega updated its runtime. Call device_open again for a fresh one.";

const VALUE_FLAGS: readonly string[] = [
  "--activity",
  "--all",
  "--app",
  "--artifact",
  "--artifacts-dir",
  "-b",
  "--baseline",
  "--bearer-token",
  "--bundle-url",
  "--button",
  "--config",
  "--count",
  "--crop-on",
  "-d",
  "--daemon-auth-token",
  "--daemon-base-url",
  "--daemon-server-mode",
  "--daemon-transport",
  "--delay-ms",
  "--depth",
  "--device",
  "--device-orientation",
  "--duration-ms",
  "--fps",
  "--from",
  "--geo-location",
  "--header",
  "--hold-ms",
  "--host",
  "--in-app",
  "--include",
  "--interval-ms",
  "--kind",
  "--language",
  "--launch-args",
  "--launch-url",
  "--level",
  "--locale",
  "--max-steps",
  "--metro-host",
  "--metro-port",
  "--out",
  "--pattern",
  "--pause-ms",
  "--platform",
  "--port",
  "--project-root",
  "--quality",
  "-s",
  "--scale",
  "--scope",
  "--serial",
  "--session",
  "--state-dir",
  "--steps",
  "--surface",
  "--target",
  "--target-app",
  "--timeout",
  "--timezone",
  "--udid",
  "--until",
  "--wait",
];

/**
 * What the launcher binds and an agent may not set: the target (simulator, device, session), the
 * config naming the daemon, and every way of naming another daemon or its credentials.
 * `-d` and `-s` are taken as the short forms of a device and a serial (as adb's `-s`): refused too.
 */
export const LOCKED_FLAGS: readonly string[] = [
  "--session",
  "-s",
  "--udid",
  "--device",
  "-d",
  "--serial",
  "--platform",
  "--config",
  "--state-dir",
  "--daemon-base-url",
  "--daemon-auth-token",
  "--daemon-transport",
  "--daemon-server-mode",
  "--bearer-token",
];

function quoteShell(value: string): string {
  return "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

export function buildAgentSessionId(conversationId: string, deviceId: string): string {
  const hash = createHash("sha256")
    .update(JSON.stringify([conversationId, deviceId]))
    .digest("hex")
    .slice(0, 20);
  return `cadrega-${hash}`;
}

export async function writeAgentDeviceConfig(
  stateDir: string,
  endpoint: AgentDeviceEndpoint,
): Promise<string> {
  const configPath = join(stateDir, HOSTS_DIR, "local.json");
  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });
  const content = JSON.stringify({
    daemonBaseUrl: endpoint.baseUrl,
    daemonAuthToken: endpoint.token,
    stateDir: endpoint.stateDir,
  });

  const existing = await readFile(configPath, "utf8").catch(() => "");
  if (existing === content) return configPath;

  const tempPath = join(dirname(configPath), `.endpoint-${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(tempPath, content, { mode: 0o600, encoding: "utf8" });
    await chmod(tempPath, 0o600);
    await rename(tempPath, configPath);
  } finally {
    await rm(tempPath, { force: true }).catch(() => undefined);
  }
  return configPath;
}

function launcherModuleSource(
  nodePath: string,
  entryPath: string,
  boundArgs: readonly string[],
): string {
  return `import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";

const entry = ${JSON.stringify(entryPath)};
const bound = ${JSON.stringify(boundArgs)};
const refused = new Map([
  ["cdp", ["--platform", "--udid", "--config", "--session"]],
  ["connection", ["--platform", "--udid"]],
]);
const managed = ["connect", "disconnect", "auth", "daemon", "device"];
const locked = new Set(${JSON.stringify(LOCKED_FLAGS)});
const args = process.argv.slice(2);
const end = args.indexOf("--");
const options = end < 0 ? [...args] : args.slice(0, end);
const valued = new Set(${JSON.stringify(VALUE_FLAGS)});

let name = "";
for (let index = 0; index < args.length; index++) {
  const arg = args[index];
  if (arg === "--") { name = args[index + 1] ?? ""; break; }
  if (!arg.startsWith("-")) { name = arg; break; }
  if (!arg.includes("=") && valued.has(arg)) index++;
}

const informational =
  args.length === 0 ||
  ["help", "--help", "-h", "--version", "version"].includes(args[0]) ||
  options.includes("--help") ||
  options.includes("-h");

if (!informational && managed.includes(name)) {
  console.error("Cadrega manages this device connection, so \`" + name + "\` is not available through this launcher.");
  process.exit(1);
}

// Bound to one simulator, one session, one daemon: none of them can be changed from here.
if (!informational) {
  const override = options.find((arg) => locked.has(arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg));
  if (override) {
    const flag = override.includes("=") ? override.slice(0, override.indexOf("=")) : override;
    console.error("This launcher is bound by Cadrega to its simulator, session and daemon, so \`" + flag + "\` cannot be set. Call device_open for another simulator.");
    process.exit(1);
  }
}

const skip = refused.get(name) ?? [];
if (!informational) {
  for (let index = 0; index + 1 < bound.length; index += 2) {
    if (!skip.includes(bound[index])) options.push(bound[index], bound[index + 1]);
  }
}

const command = end < 0 ? options : [...options, ...args.slice(end)];

if (!existsSync(entry)) {
  console.error(${JSON.stringify(STALE_RUNTIME_MSG)});
  process.exit(1);
}

const valueOf = (flag) => {
  const inline = options.find((arg) => arg.startsWith(flag + "="));
  if (inline) return inline.slice(flag.length + 1);
  const index = options.indexOf(flag);
  return index >= 0 ? options[index + 1] : undefined;
};

const endpoint = () => {
  try {
    const rawUrl =
      valueOf("--daemon-base-url") ??
      JSON.parse(readFileSync(valueOf("--config"), "utf8")).daemonBaseUrl;
    const url = new URL(rawUrl);
    return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && url.port
      ? url
      : undefined;
  } catch {
    return undefined;
  }
};

const local = informational || refused.has(name) ? undefined : endpoint();
if (local) {
  const failure = await new Promise((resolve) => {
    const socket = connect({
      host: local.hostname.replace(/^\\[|\\]$/g, ""),
      port: Number(local.port),
    });
    socket.setTimeout(3000, () => { socket.destroy(); resolve("ETIMEDOUT"); });
    socket.once("connect", () => { socket.destroy(); resolve(undefined); });
    socket.once("error", (error) => resolve(error.code ?? "ERROR"));
  });
  if (failure === "EPERM" || failure === "EACCES") {
    console.error("This shell cannot reach Cadrega's agent-device daemon at " + local.host + " (" + failure + "): localhost is blocked by a network sandbox.");
    process.exit(1);
  }
  if (failure) {
    console.error("Cadrega's agent-device daemon at " + local.host + " is not reachable (" + failure + "). Call device_open again to reconnect.");
    process.exit(1);
  }
}

// The launcher runs on the very Node it starts: ELECTRON_RUN_AS_NODE only when that is Electron.
const env = { ...process.env };
if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
else delete env.ELECTRON_RUN_AS_NODE;
delete env.AGENT_DEVICE_DAEMON_BASE_URL;
delete env.AGENT_DEVICE_DAEMON_AUTH_TOKEN;
delete env.AGENT_DEVICE_CONFIG;

const child = spawn(${JSON.stringify(nodePath)}, [entry, ...command], {
  stdio: "inherit",
  env,
});
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code) => {
  process.exitCode = code ?? 1;
});
`;
}

/**
 * The wrapper's line for its runtime: Cadrega's own Node (`process.execPath`) is known, Electron or
 * a standalone Node (processes.ts `NODE_IS_ELECTRON`); another path keeps ELECTRON_RUN_AS_NODE,
 * which a Node ignores and an Electron needs.
 */
function runtimeLine(nodePath: string): string {
  return nodePathIsElectron(nodePath) ? "export ELECTRON_RUN_AS_NODE=1" : "unset ELECTRON_RUN_AS_NODE";
}

export interface BoundLauncherInput {
  readonly stateDir: string;
  readonly nodePath: string;
  readonly endpoint: AgentDeviceEndpoint;
  readonly session: string;
  readonly deviceId: string;
}

/**
 * Writes a bound shell wrapper & JS launcher for one `agent-device` session
 * with `--config`, `--session`, `--platform ios`, and `--udid` baked in.
 */
export async function bindAgentDeviceLauncher(input: BoundLauncherInput): Promise<{
  readonly launcherPath: string;
  readonly configPath: string;
}> {
  const configPath = await writeAgentDeviceConfig(input.stateDir, input.endpoint);
  const targetDir = join(input.stateDir, TARGETS_DIR, input.session);
  await mkdir(targetDir, { recursive: true, mode: 0o700 });

  const boundArgs = [
    "--config",
    configPath,
    "--session",
    input.session,
    "--platform",
    "ios",
    "--udid",
    input.deviceId,
  ];

  const mjsPath = join(targetDir, "agent-device-launcher.mjs");
  await writeFile(
    mjsPath,
    launcherModuleSource(input.nodePath, input.endpoint.entryPath, boundArgs),
    { mode: 0o700, encoding: "utf8" },
  );

  const scriptPath = join(targetDir, "agent-device");
  const script = `#!/bin/sh
[ -x ${quoteShell(input.nodePath)} ] || { echo ${quoteShell(STALE_RUNTIME_MSG)} >&2; exit 1; }
${runtimeLine(input.nodePath)}
exec ${quoteShell(input.nodePath)} ${quoteShell(mjsPath)} "$@"
`;
  await writeFile(scriptPath, script, { mode: 0o755, encoding: "utf8" });
  await chmod(scriptPath, 0o755);

  return { launcherPath: scriptPath, configPath };
}

export async function removeAgentDeviceLauncher(
  stateDir: string,
  session: string,
): Promise<void> {
  await rm(join(stateDir, TARGETS_DIR, session), { recursive: true, force: true }).catch(
    () => undefined,
  );
}

export async function pruneAgentDeviceLaunchers(
  stateDir: string,
  liveSessions: ReadonlySet<string>,
): Promise<void> {
  const dir = join(stateDir, TARGETS_DIR);
  const entries = await readdir(dir).catch(() => []);
  await Promise.all(
    entries
      .filter((entry) => !liveSessions.has(entry))
      .map((entry) => rm(join(dir, entry), { recursive: true, force: true }).catch(() => undefined)),
  );
}

/**
 * Concise, self-contained CLI usage instructions returned ONLY by `device_open`.
 */
export function buildAgentOpenInstructions(device: DeviceInfo, launcherPath: string): string {
  const cmd = quoteShell(launcherPath);
  return [
    `Opened iOS Simulator "${device.name}" (${device.osVersion}, UDID ${device.udid}).`,
    `Drive the simulator UI with the bound agent-device launcher (no --udid/--session/--config flags needed):`,
    `- Inspect UI tree: ${cmd} snapshot -i`,
    `- Open an app or URL: ${cmd} open <bundleId|url>`,
    `- Tap / type / scroll: ${cmd} press @e1 | ${cmd} fill @e2 "text" | ${cmd} scroll down`,
    `- Visual verification: call the device_screenshot MCP tool.`,
    `- When finished: call device_close to release this agent-device session.`,
  ].join("\n");
}
