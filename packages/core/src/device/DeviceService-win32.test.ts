// Dispositivo on Windows (the core's start builds it there too, server.ts): nothing of the iOS
// tools is asked, every state says "unavailable", no agent is offered its tools whatever the saved
// settings say, and nothing throws at the start or at the end.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const own = vi.hoisted(() => vi.fn());
vi.mock("../../../shared/src/processes", async (importOriginal) => ({ ...(await importOriginal<object>()), own }));

import type { DeviceSettings } from "@cadrega/contracts";
import type { CommandRunner } from "./DeviceHost";
import { DeviceService, type DeviceSettingsStore } from "./DeviceService";
import { DeviceToolchain } from "./DeviceToolchain";
import { processCommand } from "./LocalDeviceHost";

const folders: string[] = [];
const services: DeviceService[] = [];
afterEach(async () => {
  for (const service of services.splice(0)) await service.dispose().catch(() => undefined);
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
  own.mockReset();
});

async function windows(saved: DeviceSettings | null) {
  const dataDir = await mkdtemp(join(tmpdir(), "cadrega-device-win32-"));
  folders.push(dataDir);
  const run = vi.fn<CommandRunner>(async () => ({ stdout: "", stderr: "", code: 127 }));
  const store: DeviceSettingsStore = { get: async () => saved, save: async () => undefined };
  const toolchain = new DeviceToolchain({ dataDir, platform: "win32", run });
  const service = new DeviceService({ dataDir, settingsStore: store, toolchain });
  services.push(service);
  return { service, run, toolchain };
}

describe("Dispositivo on Windows", () => {
  it("starts, says unavailable and asks no iOS tool", async () => {
    const { service, run } = await windows({ enabled: true, agentAccess: true });
    await expect(service.init()).resolves.toEqual({ enabled: true, agentAccess: true });
    const status = await service.status();
    expect(status.toolchain).toMatchObject({ platformSupported: false, xcodeAvailable: false, hubRunning: false, hubInstalled: false, agentDeviceInstalled: false });
    expect(status.openDeviceId).toBeNull();
    const listed = await service.list();
    expect(listed.devices).toEqual([]);
    expect((listed.warnings ?? []).join(" ")).toMatch(/Mac/);
    expect(run).not.toHaveBeenCalled();
  });

  it("never offers an agent its device tools, even with both switches saved on", async () => {
    const { service } = await windows({ enabled: true, agentAccess: true });
    await service.init();
    expect(service.agentMcpEnabled()).toBe(false);
  });

  it("refuses to install or open a simulator with words, not a crash", async () => {
    const { service, run } = await windows({ enabled: true, agentAccess: true });
    await service.init();
    await expect(service.setup()).rejects.toThrow(/Mac con Xcode/);
    await expect(service.openForAgent({ conversationId: "c1" })).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });

  it("ends without asking ps for anything", async () => {
    const { service } = await windows({ enabled: true, agentAccess: true });
    await service.init();
    await expect(service.dispose()).resolves.toBeUndefined();
    expect(own).not.toHaveBeenCalled();
  });
});

describe("processCommand", () => {
  it("reads nothing on Windows: no /bin/ps there", async () => {
    await expect(processCommand(process.pid, "win32")).resolves.toBe("");
    expect(own).not.toHaveBeenCalled();
  });
});

describe("agentMcpEnabled off Windows", () => {
  it("follows the settings, as always", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "cadrega-device-posix-"));
    folders.push(dataDir);
    for (const platform of ["darwin", "linux"] as const) {
      const store: DeviceSettingsStore = { get: async () => ({ enabled: true, agentAccess: true }), save: async () => undefined };
      const toolchain = new DeviceToolchain({ dataDir, platform, run: vi.fn<CommandRunner>() });
      const service = new DeviceService({ dataDir, settingsStore: store, toolchain });
      services.push(service);
      await service.init();
      expect(service.agentMcpEnabled()).toBe(true);
    }
  });
});
