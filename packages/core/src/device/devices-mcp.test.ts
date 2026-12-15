import { constants } from "node:fs";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DeviceInfo,
  DevicePush,
  DeviceSettings,
  DeviceToolchainStatus,
  DeviceUsbDeployRequest,
  DeviceUsbDeployResult,
} from "@cadrega/contracts";
import { buildAgentSessionId } from "./AgentDeviceShim";
import type {
  AgentDeviceEndpoint,
  CommandResult,
  CommandRunner,
  DeviceHost,
  DeviceHostAgentReady,
  DeviceHostListResult,
  DeviceHostReady,
  DeviceHubEndpoint,
} from "./DeviceHost";
import {
  DeviceService,
  type AgentDeviceOpenResult,
  type DeviceScreenshotResult,
  type DeviceSettingsStore,
} from "./DeviceService";
import { DeviceToolchain } from "./DeviceToolchain";
import {
  DEVICES_TOOL_NAMES,
  runDeviceMcpTool,
  serveDevicesMcp,
  type DevicesMcp,
  type DevicesOwner,
  type DevicesToolName,
} from "./devices-mcp";

const SIM = "8A2B4C6D-1E3F-4A5B-9C7D-0E1F2A3B4C5D";
const PHONE = "00008140-001A2B3C4D5E801C";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 7, 7, 7]);

const SIM_INFO: DeviceInfo = {
  id: SIM,
  udid: SIM,
  name: "iPhone 16 Pro",
  platform: "ios",
  kind: "simulator",
  state: "booted",
  osVersion: "iOS 18.2",
  model: "iPhone 16 Pro",
};
const PHONE_INFO: DeviceInfo = {
  id: PHONE,
  udid: PHONE,
  name: "Test iPhone",
  platform: "ios",
  kind: "physical",
  state: "connected",
  osVersion: "iOS 18.2",
  model: "iPhone 15",
  connectionType: "usb",
  paired: true,
};
const TOOLCHAIN_STATUS: DeviceToolchainStatus = {
  platformSupported: true,
  xcodeAvailable: true,
  hubInstalled: true,
  hubVersion: "1.0.0",
  hubRunning: true,
  agentDeviceInstalled: true,
};

const ok = (stdout = ""): CommandResult => ({ stdout, stderr: "", code: 0 });
const owner = (conversationId: string): DevicesOwner => ({ conversationId, cwd: "/tmp" });
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

/** Valid arguments for every tool, so a refusal is the gate's and not the schema's. */
const VALID_ARGS: Record<DevicesToolName, unknown> = {
  device_list: {},
  device_open: {},
  device_screenshot: { deviceId: SIM },
  device_close: {},
  device_deploy_usb: { udid: PHONE, appPath: "/abs/My.ipa" },
};

const dirs: string[] = [];
const services: DeviceService[] = [];
const mcps: DevicesMcp[] = [];
afterEach(async () => {
  for (const mcp of mcps.splice(0)) await mcp.close();
  for (const service of services.splice(0)) await service.dispose();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

function memoryStore(initial: DeviceSettings | null) {
  let saved = initial;
  return {
    get: vi.fn(async () => saved),
    save: vi.fn(async (settings: DeviceSettings) => {
      saved = settings;
    }),
  } satisfies DeviceSettingsStore;
}

async function setup(initial: DeviceSettings | null = null) {
  const dataDir = await mkdtemp(join(tmpdir(), "dsp-"));
  dirs.push(dataDir);

  const run = vi.fn<CommandRunner>(async (_command, args) => {
    const index = args.indexOf("--type=png");
    if (index >= 0) await writeFile(args[index + 1]!, PNG);
    return ok();
  });

  const hub: DeviceHubEndpoint = { origin: "http://127.0.0.1:1", port: 1 };
  const agentDevice: AgentDeviceEndpoint = {
    baseUrl: "http://127.0.0.1:2",
    token: "t",
    entryPath: "/x/agent-device.mjs",
    stateDir: join(dataDir, "agent-device-state"),
  };
  const host = {
    id: "stub",
    label: "Stub host",
    run,
    status: vi.fn(async (): Promise<DeviceToolchainStatus> => TOOLCHAIN_STATUS),
    listDevices: vi.fn(async (): Promise<DeviceHostListResult> => ({ devices: [SIM_INFO, PHONE_INFO], warnings: [] })),
    ensureHubReady: vi.fn(async (): Promise<DeviceHostReady> => ({ hub, nodePath: process.execPath })),
    currentHub: vi.fn((): DeviceHubEndpoint | null => hub),
    stopHub: vi.fn(async () => undefined),
    ensureAgentReady: vi.fn(async (): Promise<DeviceHostAgentReady> => ({ hub, nodePath: process.execPath, agentDevice })),
    currentAgent: vi.fn((): AgentDeviceEndpoint | null => agentDevice),
    stopAgent: vi.fn(async () => undefined),
    releaseAgentSession: vi.fn(async (_session: string) => undefined),
    bootSimulator: vi.fn(async (_udid: string) => undefined),
    attachSimulator: vi.fn(async (_udid: string) => undefined),
    shutdownSimulator: vi.fn(async (_udid: string) => undefined),
    deployUsb: vi.fn(
      async (request: DeviceUsbDeployRequest): Promise<DeviceUsbDeployResult> => ({
        udid: request.udid,
        installed: true,
        launched: Boolean(request.bundleId && request.launch !== false),
        ...(request.bundleId ? { bundleId: request.bundleId } : {}),
      }),
    ),
    stopAll: vi.fn(async () => undefined),
  } satisfies DeviceHost;

  const store = memoryStore(initial);
  const toolchain = new DeviceToolchain({ dataDir, platform: "darwin", run });
  const service = new DeviceService({ dataDir, settingsStore: store, toolchain, host });
  services.push(service);
  await service.init();
  return { dataDir, run, host, store, service };
}

const ON: DeviceSettings = { enabled: true, agentAccess: true };

const openFor = (service: DeviceService, conversationId: string, args: unknown = {}) =>
  runDeviceMcpTool(service, owner(conversationId), "device_open", args) as Promise<AgentDeviceOpenResult>;

// ---------------------------------------------------------------------------------------------

describe("the gate", () => {
  it("with the default settings every tool is refused, naming Dispositivo, and nothing is touched", async () => {
    const { service, host, run } = await setup();
    expect(service.getSettings()).toEqual({ enabled: false, agentAccess: false });
    expect(service.agentMcpEnabled()).toBe(false);
    for (const name of DEVICES_TOOL_NAMES) {
      await expect(runDeviceMcpTool(service, owner("c1"), name, VALID_ARGS[name]), name).rejects.toThrow(/Dispositivo/);
    }
    expect(host.listDevices).not.toHaveBeenCalled();
    expect(host.ensureAgentReady).not.toHaveBeenCalled();
    expect(host.deployUsb).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("enabled without agent access still refuses every tool; agentMcpEnabled mirrors both flags", async () => {
    const { service, host } = await setup();
    await service.setSettings({ enabled: true });
    expect(service.agentMcpEnabled()).toBe(false);
    for (const name of DEVICES_TOOL_NAMES) {
      await expect(runDeviceMcpTool(service, owner("c1"), name, VALID_ARGS[name]), name).rejects.toThrow(/Dispositivo/);
    }
    expect(host.listDevices).not.toHaveBeenCalled();

    await service.setSettings({ agentAccess: true });
    expect(service.agentMcpEnabled()).toBe(true);
    await service.setSettings({ enabled: false });
    expect(service.getSettings()).toEqual({ enabled: false, agentAccess: true });
    expect(service.agentMcpEnabled()).toBe(false);
    await expect(runDeviceMcpTool(service, owner("c1"), "device_list", {})).rejects.toThrow(/Dispositivo/);

    const agentOnly = await setup({ enabled: false, agentAccess: true });
    expect(agentOnly.service.agentMcpEnabled()).toBe(false);
  });

  it("reads saved settings at init", async () => {
    const { service, store } = await setup(ON);
    expect(store.get).toHaveBeenCalledTimes(1);
    expect(service.agentMcpEnabled()).toBe(true);
  });

  it("refuses an unknown tool name, including Object.prototype's names", async () => {
    const { service } = await setup(ON);
    for (const name of ["device_nope", "constructor", "__proto__", "toString", "hasOwnProperty", "valueOf", ""]) {
      await expect(runDeviceMcpTool(service, owner("c1"), name, {}), JSON.stringify(name)).rejects.toThrow(/Unknown device tool/);
    }
  });
});

describe("the tools, with Dispositivo and agent access on", () => {
  it("device_list returns the devices and the toolchain", async () => {
    const { service } = await setup(ON);
    expect(await runDeviceMcpTool(service, owner("c1"), "device_list", {})).toEqual({
      devices: [SIM_INFO, PHONE_INFO],
      toolchain: TOOLCHAIN_STATUS,
    });
    expect(await runDeviceMcpTool(service, owner("c1"), "device_list", undefined)).toMatchObject({ devices: [SIM_INFO, PHONE_INFO] });
  });

  it("device_open gives the agent the device, its session, an executable launcher and instructions, never a stream or ticket", async () => {
    const { service, host, dataDir } = await setup(ON);
    const opened = await openFor(service, "c1");

    expect(Object.keys(opened).sort()).toEqual(["device", "instructions", "launcherPath", "session"]);
    expect(opened.device).toEqual(SIM_INFO);
    expect(opened.session).toBe(buildAgentSessionId("c1", SIM));
    expect(opened.session).toMatch(/^cadrega-[0-9a-f]{20}$/);
    expect(opened.launcherPath).toBe(join(dataDir, "device-tools", "agent-device", "targets", opened.session, "agent-device"));
    await expect(access(opened.launcherPath, constants.X_OK)).resolves.toBeUndefined();
    expect((await stat(opened.launcherPath)).mode & 0o111).not.toBe(0);
    expect(await readFile(opened.launcherPath, "utf8")).toMatch(/^#!\/bin\/sh\n/);
    expect(opened.instructions).toContain(opened.launcherPath);
    expect(opened.instructions).toContain(SIM);

    // The panel's stream was minted, but none of it reaches the agent.
    const status = await service.status();
    expect(status.openDeviceId).toBe(SIM);
    expect(status.stream?.ticket).toBeTruthy();
    const serialized = JSON.stringify(opened);
    expect(serialized).not.toContain(status.stream!.ticket);
    expect(serialized).not.toMatch(/ticket|\/api\/device\/proxy/i);

    // A booted simulator is attached to, not booted again; agent-device is readied, not the panel's hub alone.
    expect(host.ensureAgentReady).toHaveBeenCalledTimes(1);
    expect(host.attachSimulator).toHaveBeenCalledWith(SIM);
    expect(host.bootSimulator).not.toHaveBeenCalled();
    expect(host.ensureHubReady).not.toHaveBeenCalled();
  });

  it("the session is stable per conversation and device, and differs between conversations", async () => {
    const { service } = await setup(ON);
    const first = await openFor(service, "c1");
    const again = await openFor(service, "c1", { deviceId: SIM });
    const other = await openFor(service, "c2", { name: "iphone 16" });
    expect(again.session).toBe(first.session);
    expect(again.launcherPath).toBe(first.launcherPath);
    expect(other.session).toBe(buildAgentSessionId("c2", SIM));
    expect(other.session).not.toBe(first.session);
    expect(await exists(first.launcherPath)).toBe(true);
    expect(await exists(other.launcherPath)).toBe(true);
  });

  it("device_open refuses a physical iPhone, an unknown name and a bad id", async () => {
    const { service } = await setup(ON);
    await expect(openFor(service, "c1", { deviceId: PHONE })).rejects.toThrow(/Simulatore iOS non trovato/);
    await expect(openFor(service, "c1", { name: "Pixel" })).rejects.toThrow(/Nessun simulatore iOS corrisponde a «Pixel»/);
    await expect(openFor(service, "c1", { deviceId: "-x; rm -rf /" })).rejects.toThrow(/UDID non valido/);
    await expect(openFor(service, "c1", { deviceId: 42 })).rejects.toThrow();
  });

  it("device_screenshot keeps a PNG under <dataDir>/device-tools/screenshots", async () => {
    const { service, run, dataDir } = await setup(ON);
    await expect(runDeviceMcpTool(service, owner("c1"), "device_screenshot", {})).rejects.toThrow(/Nessun simulatore aperto/);

    await openFor(service, "c1");
    const shot = (await runDeviceMcpTool(service, owner("c1"), "device_screenshot", {})) as DeviceScreenshotResult;
    const dir = join(dataDir, "device-tools", "screenshots");
    expect(shot.deviceId).toBe(SIM);
    expect(shot.path.startsWith(`${dir}/`)).toBe(true);
    expect(shot.sizeBytes).toBe(PNG.length);
    expect((await readFile(shot.path)).equals(PNG)).toBe(true);
    expect(run).toHaveBeenLastCalledWith("xcrun", ["simctl", "io", SIM, "screenshot", "--type=png", shot.path], expect.any(Object));

    const named = (await runDeviceMcpTool(service, owner("c1"), "device_screenshot", { deviceId: SIM })) as DeviceScreenshotResult;
    expect(named.path).not.toBe(shot.path);
    expect(await exists(shot.path)).toBe(true);
  });

  it("device_close from an agent releases only its conversation's session and leaves the panel's stream, unless shutdown", async () => {
    const { service, host } = await setup(ON);
    const a = await openFor(service, "c1");
    const b = await openFor(service, "c2");
    const streamBefore = (await service.status()).stream!;

    expect(await runDeviceMcpTool(service, owner("c1"), "device_close", {})).toEqual({ closed: true, deviceId: SIM });
    expect(host.releaseAgentSession).toHaveBeenCalledTimes(1);
    expect(host.releaseAgentSession).toHaveBeenCalledWith(a.session);
    expect(await exists(a.launcherPath)).toBe(false);
    expect(await exists(b.launcherPath)).toBe(true);
    expect(host.shutdownSimulator).not.toHaveBeenCalled();
    const status = await service.status();
    expect(status.openDeviceId).toBe(SIM);
    expect(status.stream).toEqual(streamBefore);
    expect(service.proxy.isValidTicket(streamBefore.ticket)).toBe(true);

    // Closing again finds nothing more of c1's.
    await runDeviceMcpTool(service, owner("c1"), "device_close", { deviceId: SIM });
    expect(host.releaseAgentSession).toHaveBeenCalledTimes(1);

    // c2 shuts the simulator down: its own session, the stream and its tickets go with it.
    await runDeviceMcpTool(service, owner("c2"), "device_close", { shutdown: true });
    expect(host.releaseAgentSession).toHaveBeenCalledTimes(2);
    expect(host.releaseAgentSession).toHaveBeenLastCalledWith(b.session);
    expect(host.shutdownSimulator).toHaveBeenCalledWith(SIM);
    expect(await exists(b.launcherPath)).toBe(false);
    const after = await service.status();
    expect(after.stream).toBeNull();
    expect(after.openDeviceId).toBeNull();
    expect(service.proxy.isValidTicket(streamBefore.ticket)).toBe(false);
  });

  it("device_deploy_usb hands the host the parsed arguments only", async () => {
    const { service, host } = await setup(ON);
    const result = await runDeviceMcpTool(service, owner("c1"), "device_deploy_usb", {
      udid: PHONE,
      appPath: "/abs/My.ipa",
      bundleId: "com.example.app",
      launch: false,
      extra: "dropped",
    });
    expect(host.deployUsb).toHaveBeenCalledTimes(1);
    expect(host.deployUsb.mock.calls[0]![0]).toStrictEqual({
      udid: PHONE,
      appPath: "/abs/My.ipa",
      bundleId: "com.example.app",
      launch: false,
    });
    expect(result).toEqual({ udid: PHONE, installed: true, launched: false, bundleId: "com.example.app" });

    await expect(runDeviceMcpTool(service, owner("c1"), "device_deploy_usb", { udid: 5, appPath: "/abs/My.ipa" })).rejects.toThrow();
    await expect(runDeviceMcpTool(service, owner("c1"), "device_deploy_usb", { appPath: "/abs/My.ipa" })).rejects.toThrow();
    await expect(runDeviceMcpTool(service, owner("c1"), "device_deploy_usb", { udid: PHONE, appPath: "" })).rejects.toThrow();
    expect(host.deployUsb).toHaveBeenCalledTimes(1);
  });
});

describe("settings changes", () => {
  it("turning agent access off releases every agent session and stops agent-device, keeping the panel's stream", async () => {
    const { service, host, store } = await setup(ON);
    const a = await openFor(service, "c1");
    const b = await openFor(service, "c2");

    await service.setSettings({ agentAccess: false });
    expect(store.save).toHaveBeenLastCalledWith({ enabled: true, agentAccess: false });
    expect(service.agentMcpEnabled()).toBe(false);
    expect(host.releaseAgentSession.mock.calls.map(([session]) => session).sort()).toEqual([a.session, b.session].sort());
    expect(host.stopAgent).toHaveBeenCalledTimes(1);
    expect(host.stopAll).not.toHaveBeenCalled();
    expect(await exists(a.launcherPath)).toBe(false);
    expect(await exists(b.launcherPath)).toBe(false);

    const status = await service.status();
    expect(status.stream).not.toBeNull();
    expect(service.mintTicket().stream?.deviceId).toBe(SIM);
    await expect(openFor(service, "c1")).rejects.toThrow(/Dispositivo/);
  });

  it("turning Dispositivo off stops everything, revokes the stream and makes mintTicket throw", async () => {
    const { service, host } = await setup(ON);
    const a = await openFor(service, "c1");
    const minted = service.mintTicket();
    expect(minted.stream?.deviceId).toBe(SIM);
    const pushes: DevicePush[] = [];
    service.listeners.add((push) => pushes.push(push));

    await service.setSettings({ enabled: false });
    expect(host.stopAll).toHaveBeenCalledTimes(1);
    expect(host.releaseAgentSession).toHaveBeenCalledWith(a.session);
    expect(await exists(a.launcherPath)).toBe(false);
    expect(service.proxy.isValidTicket(minted.ticket)).toBe(false);
    expect(() => service.mintTicket()).toThrow(/spenta/);
    expect(() => service.mintTicket(SIM)).toThrow(/spenta/);
    const status = await service.status();
    expect(status.stream).toBeNull();
    expect(status.openDeviceId).toBeNull();
    expect(pushes.at(-1)).toEqual({ type: "device", settings: { enabled: false, agentAccess: true }, openDeviceId: null });
  });

  it("mintTicket needs an open simulator or a valid id", async () => {
    const { service } = await setup({ enabled: true, agentAccess: false });
    expect(() => service.mintTicket()).toThrow(/Nessun simulatore aperto: aprine uno prima/);
    expect(() => service.mintTicket("-x")).toThrow(/UDID non valido/);
    const minted = service.mintTicket(SIM);
    expect(service.proxy.isValidTicket(minted.ticket)).toBe(true);
    // A ticket minted for a simulator that is not open does not make it the open one.
    expect((await service.status()).openDeviceId).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------

interface RpcReply {
  readonly status: number;
  readonly body?: {
    readonly result?: {
      readonly tools?: Array<{ name: string }>;
      readonly isError?: boolean;
      readonly content?: Array<{ type: string; text: string }>;
    };
    readonly error?: unknown;
  };
}

async function rpc(url: string, token: string, body: unknown): Promise<RpcReply> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (response.status !== 200) {
    await response.body?.cancel();
    return { status: response.status };
  }
  return { status: 200, body: (await response.json()) as RpcReply["body"] };
}

describe("through the real MCP authority", () => {
  it("lists the five tools, refuses while disabled, and runs a call as the token's conversation", async () => {
    const { service, host } = await setup();
    const mcp = await serveDevicesMcp(service);
    mcps.push(mcp);
    const { access: grant, revoke } = mcp.issue({ conversationId: "c1", cwd: "/tmp" });

    const listed = await rpc(grant.url, grant.token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(listed.status).toBe(200);
    expect(listed.body?.result?.tools?.map((tool) => tool.name).sort()).toEqual([...DEVICES_TOOL_NAMES].sort());

    const disabled = await rpc(grant.url, grant.token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "device_list", arguments: {} },
    });
    expect(disabled.status).toBe(200);
    expect(disabled.body?.result?.isError).toBe(true);
    expect(disabled.body?.result?.content?.[0]?.text).toMatch(/Dispositivo/);
    expect(host.listDevices).not.toHaveBeenCalled();

    await service.setSettings(ON);
    const enabled = await rpc(grant.url, grant.token, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "device_list", arguments: {} },
    });
    expect(enabled.body?.result?.isError).toBeFalsy();
    expect(JSON.parse(enabled.body!.result!.content![0]!.text).devices).toEqual([SIM_INFO, PHONE_INFO]);

    // Who calls is the token's owner, never an argument.
    const opened = await rpc(grant.url, grant.token, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "device_open", arguments: {} },
    });
    expect(opened.body?.result?.isError).toBeFalsy();
    expect(JSON.parse(opened.body!.result!.content![0]!.text).session).toBe(buildAgentSessionId("c1", SIM));

    expect((await rpc(grant.url, "0".repeat(64), { jsonrpc: "2.0", id: 5, method: "tools/list" })).status).toBe(403);
    revoke();
    expect((await rpc(grant.url, grant.token, { jsonrpc: "2.0", id: 6, method: "tools/list" })).status).toBe(403);
  });
});
