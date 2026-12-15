import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeviceInfo, DeviceSettings, DeviceToolchainStatus } from "@cadrega/contracts";
import type {
  AgentDeviceEndpoint,
  CommandRunner,
  DeviceHost,
  DeviceHostAgentReady,
  DeviceHostListResult,
  DeviceHostReady,
  DeviceHubEndpoint,
} from "./DeviceHost";
import { DeviceService, type DeviceSettingsStore } from "./DeviceService";
import { DeviceToolchain } from "./DeviceToolchain";

/**
 * Consent against an open on its way (DeviceService.ts): opening, closing, the settings and
 * dispose take turns, and a revocation asked for while an open is still discovering or booting
 * stops it there. Nothing it would have started runs, nothing is registered, no launcher is left.
 */

const SIM = "8A2B4C6D-1E3F-4A5B-9C7D-0E1F2A3B4C5D";
const SIM_INFO: DeviceInfo = {
  id: SIM,
  udid: SIM,
  name: "iPhone 16 Pro",
  platform: "ios",
  kind: "simulator",
  state: "shutdown",
  osVersion: "iOS 18.2",
  model: "iPhone 16 Pro",
};
const TOOLCHAIN: DeviceToolchainStatus = {
  platformSupported: true,
  xcodeAvailable: true,
  hubInstalled: true,
  hubRunning: false,
  agentDeviceInstalled: true,
};
const ON: DeviceSettings = { enabled: true, agentAccess: true };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const dirs: string[] = [];
const services: DeviceService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose().catch(() => undefined);
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/**
 * A host whose steps the test holds: the device list, the hub's and the daemon's start, the boot.
 * `started` says what it really started and what is still running after the stops.
 */
async function setup(initial: DeviceSettings = ON) {
  const dataDir = await mkdtemp(join(tmpdir(), "dsv-"));
  dirs.push(dataDir);
  const gates = {
    list: null as ReturnType<typeof deferred<void>> | null,
    agent: null as ReturnType<typeof deferred<void>> | null,
    boot: null as ReturnType<typeof deferred<void>> | null,
  };
  const running = { hub: false, daemon: false };
  const hub: DeviceHubEndpoint = { origin: "http://127.0.0.1:1", port: 1 };
  const agentDevice: AgentDeviceEndpoint = {
    baseUrl: "http://127.0.0.1:2",
    token: "t",
    entryPath: "/x/agent-device.mjs",
    stateDir: join(dataDir, "device-tools", "agent-device"),
  };
  const run = vi.fn<CommandRunner>(async () => ({ stdout: "", stderr: "", code: 0 }));
  const host = {
    id: "stub",
    label: "Stub host",
    run,
    status: vi.fn(async (): Promise<DeviceToolchainStatus> => ({ ...TOOLCHAIN, hubRunning: running.hub })),
    listDevices: vi.fn(async (): Promise<DeviceHostListResult> => {
      await gates.list?.promise;
      return { devices: [SIM_INFO], warnings: [] };
    }),
    ensureHubReady: vi.fn(async (): Promise<DeviceHostReady> => {
      running.hub = true;
      return { hub, nodePath: process.execPath };
    }),
    currentHub: vi.fn((): DeviceHubEndpoint | null => (running.hub ? hub : null)),
    stopHub: vi.fn(async () => {
      running.hub = false;
    }),
    ensureAgentReady: vi.fn(async (): Promise<DeviceHostAgentReady> => {
      running.hub = true;
      running.daemon = true;
      await gates.agent?.promise;
      return { hub, nodePath: process.execPath, agentDevice };
    }),
    currentAgent: vi.fn((): AgentDeviceEndpoint | null => (running.daemon ? agentDevice : null)),
    stopAgent: vi.fn(async () => {
      running.daemon = false;
    }),
    releaseAgentSession: vi.fn(async (_session: string) => undefined),
    bootSimulator: vi.fn(async (_udid: string) => {
      await gates.boot?.promise;
    }),
    attachSimulator: vi.fn(async (_udid: string) => undefined),
    shutdownSimulator: vi.fn(async (_udid: string) => undefined),
    deployUsb: vi.fn(async () => {
      throw new Error("not in these tests");
    }),
    stopAll: vi.fn(async () => {
      running.hub = false;
      running.daemon = false;
    }),
  } satisfies DeviceHost;

  let saved: DeviceSettings | null = initial;
  const store: DeviceSettingsStore = {
    get: async () => saved,
    save: async (settings) => {
      saved = settings;
    },
  };
  const toolchain = new DeviceToolchain({ dataDir, platform: "darwin", run });
  const service = new DeviceService({ dataDir, settingsStore: store, toolchain, host });
  services.push(service);
  await service.init();
  const launchers = async () => readdir(join(toolchain.agentDeviceStateDir, "targets")).catch(() => [] as string[]);
  return { service, host, gates, running, launchers, toolchain };
}

/** Lets every pending promise of the service run (no timers involved). */
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};

describe("an agent's open, revoked while it is still on its way", () => {
  it("Dispositivo turned off during the device list: no hub, no daemon, no boot, no session, no launcher", async () => {
    const { service, host, gates, running, launchers } = await setup();
    gates.list = deferred();
    const opening = service.openForAgent({ conversationId: "c1" });
    opening.catch(() => undefined);
    await flush();
    expect(host.listDevices).toHaveBeenCalledTimes(1);

    // The gate shuts at once: no tool is offered any more, and a new open is refused now.
    const turningOff = service.setSettings({ enabled: false });
    expect(service.agentMcpEnabled()).toBe(false);
    await expect(service.openForAgent({ conversationId: "c2" })).rejects.toThrow(/spent[oa]/);
    await expect(service.open(SIM)).rejects.toThrow(/spent[oa]/);

    gates.list.resolve();
    await expect(opening).rejects.toThrow(/scheda Dispositivo è spenta/);
    await expect(turningOff).resolves.toEqual({ enabled: false, agentAccess: true });

    expect(host.ensureAgentReady).not.toHaveBeenCalled();
    expect(host.ensureHubReady).not.toHaveBeenCalled();
    expect(host.bootSimulator).not.toHaveBeenCalled();
    expect(host.attachSimulator).not.toHaveBeenCalled();
    expect(running).toEqual({ hub: false, daemon: false });
    expect(await launchers()).toEqual([]);
    expect((await service.status()).openDeviceId).toBeNull();
    // Nothing is held for that conversation: closing it finds nothing.
    expect(host.releaseAgentSession).not.toHaveBeenCalled();
    expect(service.proxy.isValidTicket("anything")).toBe(false);
  });

  it("agent access turned off during the device list: the same, and the panel's Dispositivo stays on", async () => {
    const { service, host, gates, running, launchers } = await setup();
    gates.list = deferred();
    const opening = service.openForAgent({ conversationId: "c1" });
    opening.catch(() => undefined);
    await flush();
    const turningOff = service.setSettings({ agentAccess: false });
    gates.list.resolve();
    await expect(opening).rejects.toThrow(/accesso agenti al simulatore è spento/);
    await expect(turningOff).resolves.toEqual({ enabled: true, agentAccess: false });
    expect(host.ensureAgentReady).not.toHaveBeenCalled();
    expect(host.bootSimulator).not.toHaveBeenCalled();
    expect(running.daemon).toBe(false);
    expect(await launchers()).toEqual([]);
  });

  it("turned off while the daemon was starting: no boot, no stream, no session, no launcher; the teardown stops what started", async () => {
    const { service, host, gates, running, launchers } = await setup();
    gates.agent = deferred();
    const opening = service.openForAgent({ conversationId: "c1" });
    opening.catch(() => undefined);
    await flush();
    expect(host.ensureAgentReady).toHaveBeenCalledTimes(1);
    expect(running.daemon).toBe(true);

    const turningOff = service.setSettings({ enabled: false });
    gates.agent.resolve();
    await expect(opening).rejects.toThrow(/spent[oa]/);
    await turningOff;

    expect(host.bootSimulator).not.toHaveBeenCalled();
    expect(host.stopAll).toHaveBeenCalledTimes(1);
    // The teardown ran after the open had stopped: nothing it started outlived it.
    expect(host.stopAll.mock.invocationCallOrder[0]!).toBeGreaterThan(host.ensureAgentReady.mock.invocationCallOrder[0]!);
    expect(running).toEqual({ hub: false, daemon: false });
    expect(await launchers()).toEqual([]);
    expect((await service.status()).openDeviceId).toBeNull();
  });

  it("turned off while the simulator was booting: no launcher written, no session, no ticket", async () => {
    const { service, host, gates, running, launchers } = await setup();
    gates.boot = deferred();
    const opening = service.openForAgent({ conversationId: "c1" });
    opening.catch(() => undefined);
    await flush();
    expect(host.bootSimulator).toHaveBeenCalledTimes(1);

    const turningOff = service.setSettings({ agentAccess: false });
    gates.boot.resolve();
    await expect(opening).rejects.toThrow(/accesso agenti al simulatore è spento/);
    await turningOff;
    expect(host.stopAgent).toHaveBeenCalledTimes(1);
    expect(running.daemon).toBe(false);
    expect(await launchers()).toEqual([]);
    expect((await service.status()).openDeviceId).toBeNull();
    // An agent's close afterwards has nothing of c1's to release.
    await service.close({ conversationId: "c1" });
    expect(host.releaseAgentSession).not.toHaveBeenCalled();
  });

  it("not revoked: the open completes, and a later revocation releases its session and launcher", async () => {
    const { service, host, running, launchers } = await setup();
    const opened = await service.openForAgent({ conversationId: "c1" });
    expect(await launchers()).toEqual([opened.session]);
    expect((await service.status()).openDeviceId).toBe(SIM);
    await service.setSettings({ enabled: false });
    expect(host.releaseAgentSession).toHaveBeenCalledWith(opened.session);
    expect(await launchers()).toEqual([]);
    expect(running).toEqual({ hub: false, daemon: false });
  });
});

describe("the panel's open, revoked while it is still on its way", () => {
  it("Dispositivo turned off during the device list: no hub, no boot, no stream or ticket", async () => {
    const { service, host, gates, running } = await setup({ enabled: true, agentAccess: false });
    gates.list = deferred();
    const opening = service.open(SIM);
    opening.catch(() => undefined);
    await flush();
    const turningOff = service.setSettings({ enabled: false });
    gates.list.resolve();
    await expect(opening).rejects.toThrow(/spent[oa]/);
    await turningOff;
    expect(host.ensureHubReady).not.toHaveBeenCalled();
    expect(host.bootSimulator).not.toHaveBeenCalled();
    expect(running.hub).toBe(false);
    const status = await service.status();
    expect(status.openDeviceId).toBeNull();
    expect(status.stream).toBeNull();
  });

  it("turned off while booting: no stream is given, the hub it started is stopped by the teardown after it", async () => {
    const { service, host, gates, running } = await setup({ enabled: true, agentAccess: false });
    gates.boot = deferred();
    const opening = service.open(SIM);
    opening.catch(() => undefined);
    await flush();
    expect(running.hub).toBe(true);
    const turningOff = service.setSettings({ enabled: false });
    gates.boot.resolve();
    await expect(opening).rejects.toThrow(/spent[oa]/);
    await turningOff;
    expect(host.stopAll.mock.invocationCallOrder[0]!).toBeGreaterThan(host.bootSimulator.mock.invocationCallOrder[0]!);
    expect(running.hub).toBe(false);
    expect((await service.status()).stream).toBeNull();
  });

  it("agent access turned off does not stop the panel's open", async () => {
    const { service, gates } = await setup();
    gates.list = deferred();
    const opening = service.open(SIM);
    const turningOff = service.setSettings({ agentAccess: false });
    gates.list.resolve();
    await expect(opening).resolves.toMatchObject({ device: { udid: SIM }, stream: { deviceId: SIM } });
    await turningOff;
  });
});

describe("dispose while an open is on its way", () => {
  it("the open stops, and nothing is left running", async () => {
    const { service, host, gates, running, launchers } = await setup();
    gates.list = deferred();
    const opening = service.openForAgent({ conversationId: "c1" });
    opening.catch(() => undefined);
    await flush();
    const disposing = service.dispose();
    gates.list.resolve();
    await expect(opening).rejects.toThrow(/spent[oa]/);
    await disposing;
    expect(host.ensureAgentReady).not.toHaveBeenCalled();
    expect(running).toEqual({ hub: false, daemon: false });
    expect(await launchers()).toEqual([]);
    expect(service.agentMcpEnabled()).toBe(false);
  });
});
