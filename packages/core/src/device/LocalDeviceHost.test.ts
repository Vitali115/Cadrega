import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentDeviceEndpoint, CommandResult, CommandRunner } from "./DeviceHost";
import { AGENT_DEVICE_SPEC, AGENT_DEVICE_VERSION, DEVICE_TOOL_LOCK, DeviceToolchain, sentinelText } from "./DeviceToolchain";
import { currentPlatform } from "./npmInstaller";
import {
  LocalDeviceHost,
  type ProcessControl,
  extractLaunchedPid,
  formatSimRuntimeName,
  parseDevicectlDevicesJson,
  parseSimctlDevicesJson,
} from "./LocalDeviceHost";

const ok = (stdout = "", stderr = ""): CommandResult => ({ stdout, stderr, code: 0 });
const fail = (code: number, stderr = "", stdout = ""): CommandResult => ({ stdout, stderr, code });

// ---------------------------------------------------------------------------------------------
// `xcrun simctl list devices available --json`, as Xcode 16 prints it (trimmed to what matters).

const SIM_IPAD_BOOTED = "3C1D7E2A-9B4F-4C6D-8E1A-2B3C4D5E6F70";
const SIM_16_PRO = "8A2B4C6D-1E3F-4A5B-9C7D-0E1F2A3B4C5D";
const SIM_16 = "5D6E7F80-91A2-4B3C-8D4E-5F60718293A4";
const SIM_15 = "1F2E3D4C-5B6A-4798-8A9B-0C1D2E3F4A5B";
const SIM_17_PRO = "9E8D7C6B-5A49-4382-9170-6F5E4D3C2B1A";
const SIM_UNAVAILABLE = "2B3C4D5E-6F70-4819-9A2B-3C4D5E6F7081";
const SIM_CREATING = "6F708192-A3B4-4C5D-8E6F-708192A3B4C5";

const simEntry = (udid: string, name: string, state: string, type?: string, extra: Record<string, unknown> = {}) => ({
  lastBootedAt: "2026-11-20T09:12:44Z",
  dataPath: `/Users/someone/Library/Developer/CoreSimulator/Devices/${udid}/data`,
  dataPathSize: 1_234_567,
  logPath: `/Users/someone/Library/Logs/CoreSimulator/${udid}`,
  udid,
  isAvailable: true,
  ...(type ? { deviceTypeIdentifier: `com.apple.CoreSimulator.SimDeviceType.${type}` } : {}),
  state,
  name,
  ...extra,
});

const SIMCTL_FIXTURE = {
  devices: {
    "com.apple.CoreSimulator.SimRuntime.iOS-17-5": [simEntry(SIM_15, "iPhone 15", "Shutdown", "iPhone-15")],
    "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [
      simEntry(SIM_16_PRO, "iPhone 16 Pro", "Shutdown", "iPhone-16-Pro"),
      simEntry(SIM_IPAD_BOOTED, "iPad Air 11-inch (M2)", "Booted", "iPad-Air-11-inch-M2"),
      simEntry(SIM_UNAVAILABLE, "iPhone 16e", "Shutdown", "iPhone-16e", {
        isAvailable: false,
        availabilityError: "runtime profile not found using \"System\" match policy",
      }),
      // No deviceTypeIdentifier: the model falls back to the name.
      simEntry(SIM_16, "iPhone 16", "Shutdown"),
      simEntry(SIM_CREATING, "iPhone SE (3rd generation)", "Creating", "iPhone-SE-3rd-generation"),
    ],
    "com.apple.CoreSimulator.SimRuntime.iOS-26-1": [simEntry(SIM_17_PRO, "iPhone 17 Pro", "Shutdown", "iPhone-17-Pro")],
    "com.apple.CoreSimulator.SimRuntime.watchOS-11-2": [
      simEntry("7A6B5C4D-3E2F-4105-9F8E-7D6C5B4A3928", "Apple Watch Series 10 (46mm)", "Booted", "Apple-Watch-Series-10-46mm"),
    ],
    "com.apple.CoreSimulator.SimRuntime.tvOS-18-2": [
      simEntry("4D3C2B1A-0F9E-48D7-A6C5-B4A392817060", "Apple TV 4K (3rd generation)", "Booted", "Apple-TV-4K-3rd-generation-4K"),
    ],
    "com.apple.CoreSimulator.SimRuntime.xrOS-2-2": [
      simEntry("0A1B2C3D-4E5F-4607-8819-2A3B4C5D6E7F", "Apple Vision Pro", "Shutdown", "Apple-Vision-Pro"),
    ],
    "com.apple.CoreSimulator.SimRuntime.iOS-16-4": [],
  },
};

// ---------------------------------------------------------------------------------------------
// `xcrun devicectl list devices --json-output <file>`, as Xcode 16 writes it (trimmed).

const PHONE_WIRED = "00008140-001A2B3C4D5E801C";
const PHONE_WIFI = "00008110-000E1D2C3B4A501E";
const PHONE_UNPAIRED = "00008120-0012AB34CD56EF78";
const PHONE_TUNNEL = "00008130-00A1B2C3D4E5F601";
const PHONE_OFFLINE = "00008101-000F0E0D0C0B0A09";
const IPAD = "00008103-001122334455667A";

const devicectlEntry = (options: {
  identifier: string;
  udid?: string;
  name: string;
  platform: string;
  deviceType: string;
  marketingName?: string;
  productType?: string;
  osVersionNumber?: string;
  connection: Record<string, unknown>;
}) => ({
  capabilities: [
    { featureIdentifier: "com.apple.coredevice.feature.installapp", name: "Install Application" },
    { featureIdentifier: "com.apple.coredevice.feature.launchapplication", name: "Launch Application" },
  ],
  connectionProperties: {
    authenticationType: "manualPairing",
    isMobileDeviceOnly: false,
    lastConnectionDate: "2026-11-28T18:02:11.123Z",
    potentialHostnames: [`${options.identifier}.coredevice.local`],
    ...options.connection,
  },
  deviceProperties: {
    bootedFromSnapshot: true,
    ddiServicesAvailable: true,
    developerModeStatus: "enabled",
    hasInternalOSBuild: false,
    name: options.name,
    osBuildUpdate: "22C152",
    ...(options.osVersionNumber ? { osVersionNumber: options.osVersionNumber } : {}),
    rootFileSystemIsWritable: false,
  },
  hardwareProperties: {
    cpuType: { name: "arm64e", subType: 2, type: 16777228 },
    deviceType: options.deviceType,
    ecid: 1234567890,
    hardwareModel: "D83AP",
    isProductionFused: true,
    ...(options.marketingName ? { marketingName: options.marketingName } : {}),
    platform: options.platform,
    ...(options.productType ? { productType: options.productType } : {}),
    reality: "physical",
    serialNumber: "XYZ123ABC4",
    ...(options.udid ? { udid: options.udid } : {}),
  },
  identifier: options.identifier,
  tags: [],
  visibilityClass: "default",
});

const DEVICECTL_FIXTURE = {
  info: {
    arguments: ["devicectl", "list", "devices", "--json-output", "/tmp/out.json"],
    commandType: "devicectl.list.devices",
    environment: { TERM: "xterm-256color" },
    jsonVersion: 2,
    outcome: "success",
    version: "397.24",
  },
  result: {
    devices: [
      devicectlEntry({
        identifier: "8F3A2C1E-7B6D-4E5F-9A0B-1C2D3E4F5A6B",
        udid: PHONE_WIRED,
        name: "Test iPhone",
        platform: "iOS",
        deviceType: "iPhone",
        marketingName: "iPhone 16 Pro",
        productType: "iPhone17,1",
        osVersionNumber: "18.2",
        connection: { pairingState: "paired", transportType: "wired", tunnelState: "disconnected", tunnelTransportProtocol: "tcp" },
      }),
      devicectlEntry({
        identifier: "1B2C3D4E-5F60-4718-829A-3B4C5D6E7F80",
        udid: PHONE_WIFI,
        name: "Spare iPhone",
        platform: "iOS",
        deviceType: "iPhone",
        marketingName: "iPhone 13",
        osVersionNumber: "17.6.1",
        connection: { pairingState: "paired", transportType: "localNetwork", tunnelState: "disconnected" },
      }),
      devicectlEntry({
        identifier: "2C3D4E5F-6071-4829-93AB-4C5D6E7F8091",
        udid: PHONE_UNPAIRED,
        name: "New iPhone",
        platform: "iOS",
        deviceType: "iPhone",
        productType: "iPhone15,2",
        osVersionNumber: "18.1",
        connection: { pairingState: "unpaired", transportType: "wired", tunnelState: "unavailable" },
      }),
      devicectlEntry({
        identifier: "3D4E5F60-7182-493A-A4BC-5D6E7F8091A2",
        udid: PHONE_TUNNEL,
        name: "Wireless iPhone",
        platform: "iOS",
        deviceType: "iPhone",
        marketingName: "iPhone 15",
        osVersionNumber: "18.2",
        connection: { pairingState: "paired", transportType: "localNetwork", tunnelState: "connected" },
      }),
      devicectlEntry({
        identifier: PHONE_OFFLINE,
        // No hardware udid: the identifier stands in.
        name: "Old iPhone",
        platform: "iOS",
        deviceType: "iPhone",
        marketingName: "iPhone 12",
        connection: { pairingState: "paired", tunnelState: "unavailable" },
      }),
      devicectlEntry({
        identifier: "5F607182-93A4-4B5C-86DE-7F8091A2B3C4",
        udid: IPAD,
        name: "Test iPad",
        platform: "iOS",
        deviceType: "iPad",
        marketingName: "iPad Pro 11-inch (M4)",
        osVersionNumber: "18.2",
        connection: { pairingState: "paired", transportType: "wired", tunnelState: "connected" },
      }),
      devicectlEntry({
        identifier: "60718293-A4B5-4C6D-97EF-8091A2B3C4D5",
        udid: "00006000-001234567890801E",
        name: "This Mac",
        platform: "macOS",
        deviceType: "mac",
        marketingName: "MacBook Pro",
        osVersionNumber: "15.2",
        connection: { pairingState: "paired", transportType: "wired", tunnelState: "connected" },
      }),
      devicectlEntry({
        identifier: "718293A4-B5C6-4D7E-A8F0-91A2B3C4D5E6",
        udid: "00008301-0A1B2C3D4E5F6071",
        name: "Test Watch",
        platform: "watchOS",
        deviceType: "appleWatch",
        marketingName: "Apple Watch Series 10",
        osVersionNumber: "11.2",
        connection: { pairingState: "paired", transportType: "localNetwork", tunnelState: "connected" },
      }),
    ],
  },
};

// ---------------------------------------------------------------------------------------------

describe("formatSimRuntimeName", () => {
  it("reads iOS runtimes and nothing else", () => {
    expect(formatSimRuntimeName("com.apple.CoreSimulator.SimRuntime.iOS-18-2")).toBe("iOS 18.2");
    expect(formatSimRuntimeName("com.apple.CoreSimulator.SimRuntime.iOS-26-1")).toBe("iOS 26.1");
    expect(formatSimRuntimeName("com.apple.CoreSimulator.SimRuntime.iOS-17-0-1")).toBe("iOS 17.0.1");
    expect(formatSimRuntimeName("iOS 17.5")).toBe("iOS 17.5");
    expect(formatSimRuntimeName("com.apple.CoreSimulator.SimRuntime.watchOS-11-2")).toBeNull();
    expect(formatSimRuntimeName("com.apple.CoreSimulator.SimRuntime.tvOS-18-2")).toBeNull();
    expect(formatSimRuntimeName("com.apple.CoreSimulator.SimRuntime.xrOS-2-2")).toBeNull();
  });
});

describe("parseSimctlDevicesJson", () => {
  it("keeps available iOS simulators only, booted first, then newest OS, then name", () => {
    const devices = parseSimctlDevicesJson(JSON.stringify(SIMCTL_FIXTURE));
    expect(devices.map((d) => [d.name, d.osVersion, d.state])).toEqual([
      ["iPad Air 11-inch (M2)", "iOS 18.2", "booted"],
      ["iPhone 17 Pro", "iOS 26.1", "shutdown"],
      ["iPhone 16", "iOS 18.2", "shutdown"],
      ["iPhone 16 Pro", "iOS 18.2", "shutdown"],
      ["iPhone SE (3rd generation)", "iOS 18.2", "unavailable"],
      ["iPhone 15", "iOS 17.5", "shutdown"],
    ]);
    expect(devices.map((d) => d.udid)).not.toContain(SIM_UNAVAILABLE);
  });

  it("fills a DeviceInfo per simulator, with the model from deviceTypeIdentifier (or the name)", () => {
    const devices = parseSimctlDevicesJson(JSON.stringify(SIMCTL_FIXTURE));
    expect(devices.find((d) => d.udid === SIM_16_PRO)).toEqual({
      id: SIM_16_PRO,
      udid: SIM_16_PRO,
      name: "iPhone 16 Pro",
      platform: "ios",
      kind: "simulator",
      state: "shutdown",
      osVersion: "iOS 18.2",
      model: "iPhone 16 Pro",
    });
    expect(devices.find((d) => d.udid === SIM_IPAD_BOOTED)?.model).toBe("iPad Air 11 inch M2");
    expect(devices.find((d) => d.udid === SIM_16)?.model).toBe("iPhone 16");
    for (const device of devices) {
      expect(device.connectionType).toBeUndefined();
      expect(device.paired).toBeUndefined();
    }
  });

  it("reads Shutting Down and Booting as shutdown", () => {
    const devices = parseSimctlDevicesJson(
      JSON.stringify({
        devices: {
          "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [
            simEntry(SIM_16, "A", "Shutting Down", "iPhone-16"),
            simEntry(SIM_15, "B", "Booting", "iPhone-15"),
          ],
        },
      }),
    );
    expect(devices.map((d) => d.state)).toEqual(["shutdown", "shutdown"]);
  });

  it("returns nothing for an empty or shapeless list, and skips entries without udid or name", () => {
    expect(parseSimctlDevicesJson("{}")).toEqual([]);
    expect(parseSimctlDevicesJson('{"devices":null}')).toEqual([]);
    expect(parseSimctlDevicesJson('{"devices":{"com.apple.CoreSimulator.SimRuntime.iOS-18-2":"x"}}')).toEqual([]);
    expect(
      parseSimctlDevicesJson(
        JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-18-2": [null, { name: "no udid" }, { udid: SIM_16 }] } }),
      ),
    ).toEqual([]);
    expect(() => parseSimctlDevicesJson("not json")).toThrow();
  });
});

describe("parseDevicectlDevicesJson", () => {
  it("keeps iPhones and iPads, skips the Mac and the watch", () => {
    const devices = parseDevicectlDevicesJson(JSON.stringify(DEVICECTL_FIXTURE));
    expect(devices.map((d) => d.udid)).toEqual([PHONE_WIRED, PHONE_WIFI, PHONE_UNPAIRED, PHONE_TUNNEL, PHONE_OFFLINE, IPAD]);
    for (const device of devices) {
      expect(device.kind).toBe("physical");
      expect(device.platform).toBe("ios");
      expect(device.id).toBe(device.udid);
    }
  });

  it("a wired, paired iPhone is connected over USB", () => {
    const devices = parseDevicectlDevicesJson(JSON.stringify(DEVICECTL_FIXTURE));
    expect(devices.find((d) => d.udid === PHONE_WIRED)).toEqual({
      id: PHONE_WIRED,
      udid: PHONE_WIRED,
      name: "Test iPhone",
      platform: "ios",
      kind: "physical",
      state: "connected",
      osVersion: "iOS 18.2",
      model: "iPhone 16 Pro",
      connectionType: "usb",
      paired: true,
    });
  });

  it("a network iPhone without a tunnel, or an unpaired one, is unavailable; a connected tunnel is connected", () => {
    const devices = parseDevicectlDevicesJson(JSON.stringify(DEVICECTL_FIXTURE));
    const byUdid = (udid: string) => devices.find((d) => d.udid === udid)!;
    expect(byUdid(PHONE_WIFI)).toMatchObject({ state: "unavailable", connectionType: "network", paired: true, osVersion: "iOS 17.6.1", model: "iPhone 13" });
    expect(byUdid(PHONE_UNPAIRED)).toMatchObject({ state: "unavailable", connectionType: "usb", paired: false, model: "iPhone15,2" });
    expect(byUdid(PHONE_TUNNEL)).toMatchObject({ state: "connected", connectionType: "network", paired: true });
    expect(byUdid(IPAD)).toMatchObject({ state: "connected", connectionType: "usb", model: "iPad Pro 11-inch (M4)" });
    const offline = byUdid(PHONE_OFFLINE);
    expect(offline).toMatchObject({ state: "unavailable", paired: true, osVersion: "iOS", name: "Old iPhone" });
    expect(offline.connectionType).toBeUndefined();
  });

  it("returns nothing without result.devices", () => {
    expect(parseDevicectlDevicesJson("{}")).toEqual([]);
    expect(parseDevicectlDevicesJson('{"result":{}}')).toEqual([]);
    expect(parseDevicectlDevicesJson('{"result":{"devices":{}}}')).toEqual([]);
    expect(parseDevicectlDevicesJson('{"result":{"devices":[null, 3, {"hardwareProperties":{"platform":"iOS"}}]}}')).toEqual([]);
  });
});

describe("extractLaunchedPid", () => {
  it("reads a pid from the launch output when there is one", () => {
    expect(extractLaunchedPid("Launched application with com.example.app bundle identifier (pid 4242).")).toBe(4242);
    expect(extractLaunchedPid("process id: 77")).toBe(77);
    expect(extractLaunchedPid("PID=9")).toBe(9);
    expect(extractLaunchedPid("Launched application with com.example.app bundle identifier.")).toBeUndefined();
    expect(extractLaunchedPid("pid 0")).toBeUndefined();
    expect(extractLaunchedPid("")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------------------------

let dataDir = "";
beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "dsp-"));
});
afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

function makeHost(run: CommandRunner, platform: NodeJS.Platform = "darwin", fetchFn?: typeof fetch) {
  return new LocalDeviceHost({
    toolchain: new DeviceToolchain({ dataDir, platform, run }),
    run,
    ...(fetchFn ? { fetchFn } : {}),
    disableRestartSupervision: true,
  });
}

/** simctl answers with the fixture; devicectl writes its fixture where `--json-output` says. */
function listingRunner(overrides: { simctl?: CommandResult; devicectl?: CommandResult; writeDevicectl?: boolean } = {}) {
  const written: string[] = [];
  const run = vi.fn<CommandRunner>(async (_command, args) => {
    if (args[0] === "simctl") return overrides.simctl ?? ok(JSON.stringify(SIMCTL_FIXTURE));
    if (args[0] === "devicectl") {
      const out = args[args.indexOf("--json-output") + 1]!;
      if (overrides.writeDevicectl !== false) {
        await writeFile(out, JSON.stringify(DEVICECTL_FIXTURE));
        written.push(out);
      }
      return overrides.devicectl ?? ok();
    }
    return fail(1, "unexpected command");
  });
  return { run, written };
}

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

describe("LocalDeviceHost.listDevices", () => {
  it("lists simulators with simctl and USB devices with devicectl, merged", async () => {
    const { run, written } = listingRunner();
    const host = makeHost(run);
    const listed = await host.listDevices();

    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenCalledWith("xcrun", ["simctl", "list", "devices", "available", "--json"], expect.any(Object));
    expect(run).toHaveBeenCalledWith(
      "xcrun",
      ["devicectl", "list", "devices", "--json-output", expect.any(String)],
      expect.any(Object),
    );
    for (const [command, args] of run.mock.calls) {
      expect(command).toBe("xcrun");
      expect(Array.isArray(args)).toBe(true);
    }

    expect(listed.warnings).toEqual([]);
    expect(listed.devices.map((d) => d.udid)).toEqual([
      ...parseSimctlDevicesJson(JSON.stringify(SIMCTL_FIXTURE)).map((d) => d.udid),
      ...parseDevicectlDevicesJson(JSON.stringify(DEVICECTL_FIXTURE)).map((d) => d.udid),
    ]);
    expect(listed.devices.filter((d) => d.kind === "simulator")).toHaveLength(6);
    expect(listed.devices.filter((d) => d.kind === "physical")).toHaveLength(6);

    // The devicectl output file is a fresh temporary file, removed afterwards.
    expect(written).toHaveLength(1);
    expect(written[0]!.startsWith(tmpdir())).toBe(true);
    expect(await exists(written[0]!)).toBe(false);
  });

  it("still lists simulators when devicectl fails, with a warning naming Xcode 15", async () => {
    const { run } = listingRunner({ devicectl: fail(64, "error: Unknown subcommand 'devicectl'"), writeDevicectl: false });
    const listed = await makeHost(run).listDevices();
    expect(listed.devices.every((d) => d.kind === "simulator")).toBe(true);
    expect(listed.devices).toHaveLength(6);
    expect(listed.warnings).toHaveLength(1);
    expect(listed.warnings[0]).toMatch(/Xcode 15/);
  });

  it("without xcrun at all: no devices, a warning, no throw", async () => {
    const run = vi.fn<CommandRunner>(async () => fail(127, "spawn xcrun ENOENT"));
    const listed = await makeHost(run).listDevices();
    expect(listed.devices).toEqual([]);
    expect(listed.warnings.length).toBeGreaterThanOrEqual(1);
    expect(listed.warnings.join("\n")).toMatch(/Xcode/);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("a simctl failure is a warning with its detail; unparseable simctl JSON is a warning too", async () => {
    const failing = listingRunner({ simctl: fail(1, "CoreSimulatorService connection became invalid") });
    const listedFailing = await makeHost(failing.run).listDevices();
    expect(listedFailing.devices.every((d) => d.kind === "physical")).toBe(true);
    expect(listedFailing.warnings).toEqual([expect.stringMatching(/CoreSimulatorService connection became invalid/)]);

    const garbled = listingRunner({ simctl: ok("{not json") });
    const listedGarbled = await makeHost(garbled.run).listDevices();
    expect(listedGarbled.devices.every((d) => d.kind === "physical")).toBe(true);
    expect(listedGarbled.warnings).toEqual([expect.stringMatching(/L'elenco dei simulatori dato da simctl non si legge/)]);
  });

  it("devicectl exiting 0 without writing its file lists no USB device and says nothing", async () => {
    const { run } = listingRunner({ writeDevicectl: false });
    const listed = await makeHost(run).listDevices();
    expect(listed.devices.every((d) => d.kind === "simulator")).toBe(true);
    expect(listed.warnings).toEqual([]);
  });

  it("off macOS: an empty list and a macOS warning, and nothing is run", async () => {
    const run = vi.fn<CommandRunner>(async () => ok());
    const listed = await makeHost(run, "linux").listDevices();
    expect(listed.devices).toEqual([]);
    expect(listed.warnings).toEqual([expect.stringMatching(/Mac con Xcode/)]);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("LocalDeviceHost.deployUsb", () => {
  const APP = "/Users/someone/Build/Products/Debug-iphoneos/My.app";
  const LIST = ["devicectl", "list", "devices", "--json-output", expect.any(String)];

  /** devicectl as the deploy meets it: its device list (the fixture's), then install and launch. */
  function deployRunner(
    launchOutput = "Launched application with com.example.app bundle identifier (pid 4242).",
    over: { install?: CommandResult; launch?: CommandResult; list?: CommandResult } = {},
  ) {
    return vi.fn<CommandRunner>(async (_command, args) => {
      if (args[1] === "list") {
        if (over.list) return over.list;
        await writeFile(args[args.indexOf("--json-output") + 1]!, JSON.stringify(DEVICECTL_FIXTURE));
        return ok();
      }
      if (args[2] === "install") return over.install ?? ok("App installed:\n• bundleID: com.example.app");
      if (args[2] === "process") return over.launch ?? ok(launchOutput);
      return fail(1, "unexpected");
    });
  }
  /** The commands run after the device list. */
  const after = (run: ReturnType<typeof deployRunner>) => run.mock.calls.filter(([, args]) => args[1] !== "list");

  it("installs then launches with exact devicectl arguments, and reads the pid", async () => {
    const run = deployRunner();
    const result = await makeHost(run).deployUsb({ udid: PHONE_WIRED, appPath: APP, bundleId: "com.example.app" });
    expect(run.mock.calls.map(([command, args]) => [command, args])).toEqual([
      ["xcrun", LIST],
      ["xcrun", ["devicectl", "device", "install", "app", "--device", PHONE_WIRED, APP]],
      ["xcrun", ["devicectl", "device", "process", "launch", "--device", PHONE_WIRED, "com.example.app"]],
    ]);
    expect(result).toMatchObject({ udid: PHONE_WIRED, installed: true, launched: true, bundleId: "com.example.app", pid: 4242 });
    expect(result.output).toContain("App installed");
    expect(result.output).toContain("Launched application");
  });

  it("accepts an .ipa, and trims a trailing slash of an .app", async () => {
    const run = deployRunner();
    await makeHost(run).deployUsb({ udid: PHONE_WIRED, appPath: "/tmp/Export/My.ipa" });
    await makeHost(run).deployUsb({ udid: PHONE_WIRED, appPath: `${APP}/` });
    expect(after(run).map(([, args]) => args.at(-1))).toEqual(["/tmp/Export/My.ipa", APP]);
  });

  it("does not launch with launch:false or without a bundle id", async () => {
    const noLaunch = deployRunner();
    const first = await makeHost(noLaunch).deployUsb({ udid: PHONE_WIRED, appPath: APP, bundleId: "com.example.app", launch: false });
    expect(after(noLaunch)).toHaveLength(1);
    expect(first).toMatchObject({ installed: true, launched: false, bundleId: "com.example.app" });
    expect(first.pid).toBeUndefined();

    const noBundle = deployRunner();
    const second = await makeHost(noBundle).deployUsb({ udid: PHONE_WIRED, appPath: APP, launch: true });
    expect(after(noBundle)).toHaveLength(1);
    expect(second).toMatchObject({ installed: true, launched: false });
    expect(second).not.toHaveProperty("bundleId");
  });

  it("launches without a pid when the output names none", async () => {
    const run = deployRunner("Launched application with com.example.app bundle identifier.");
    const result = await makeHost(run).deployUsb({ udid: PHONE_WIRED, appPath: APP, bundleId: "com.example.app" });
    expect(result.launched).toBe(true);
    expect(result).not.toHaveProperty("pid");
  });

  it("rejects bad paths, UDIDs and bundle ids before running anything", async () => {
    const run = deployRunner();
    const host = makeHost(run);
    const bad: Array<Parameters<LocalDeviceHost["deployUsb"]>[0]> = [
      { udid: PHONE_WIRED, appPath: "relative/My.app" },
      { udid: PHONE_WIRED, appPath: "./My.app" },
      { udid: PHONE_WIRED, appPath: "/tmp/../etc/My.app" },
      { udid: PHONE_WIRED, appPath: "/tmp/Build/../../My.ipa" },
      { udid: PHONE_WIRED, appPath: "/tmp/notes.txt" },
      { udid: PHONE_WIRED, appPath: "/tmp/My.app.zip" },
      { udid: PHONE_WIRED, appPath: "/tmp/My\n.app" },
      { udid: "00008140 001A2B3C4D5E801C", appPath: APP },
      { udid: "00008140-001A2B3C;rm -rf", appPath: APP },
      { udid: "-00008140001A2B3C", appPath: APP },
      { udid: "--device", appPath: APP },
      { udid: "abc", appPath: APP },
      { udid: PHONE_WIRED, appPath: APP, bundleId: "com..x;" },
      { udid: PHONE_WIRED, appPath: APP, bundleId: "-com.x" },
      { udid: PHONE_WIRED, appPath: APP, bundleId: "nodots" },
      { udid: PHONE_WIRED, appPath: APP, bundleId: "com.example.app && id" },
    ];
    for (const request of bad) {
      await expect(host.deployUsb(request), JSON.stringify(request)).rejects.toThrow(/non valido/);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("an install failure is an error with its detail, and nothing is launched", async () => {
    const run = deployRunner(undefined, { install: fail(1, "ERROR: The device is locked. (com.apple.dt.CoreDeviceError error 4000)") });
    await expect(
      makeHost(run).deployUsb({ udid: PHONE_WIRED, appPath: APP, bundleId: "com.example.app" }),
    ).rejects.toThrow(/L'installazione sull'iPhone .* non è riuscita \(codice di uscita 1\).*The device is locked/);
    expect(after(run)).toHaveLength(1);
  });

  it("a launch failure says the app was installed", async () => {
    const run = deployRunner(undefined, { install: ok(), launch: fail(1, "The application could not be launched because the device is locked.") });
    await expect(
      makeHost(run).deployUsb({ udid: PHONE_WIRED, appPath: APP, bundleId: "com.example.app" }),
    ).rejects.toThrow(/App installata su .*l'avvio di com\.example\.app non è riuscito.*device is locked/);
  });

  it("without devicectl (code 127) the error names Xcode 15", async () => {
    const run = vi.fn<CommandRunner>(async () => fail(127, "spawn xcrun ENOENT"));
    await expect(makeHost(run).deployUsb({ udid: PHONE_WIRED, appPath: APP })).rejects.toThrow(/Xcode 15/);
  });

  it("off macOS it throws and runs nothing", async () => {
    const run = deployRunner();
    await expect(makeHost(run, "linux").deployUsb({ udid: PHONE_WIRED, appPath: APP })).rejects.toThrow(/Mac con Xcode/);
    expect(run).not.toHaveBeenCalled();
  });

  it("installs on an iPhone or iPad plugged in by USB, even with its tunnel up", async () => {
    const run = deployRunner();
    await expect(makeHost(run).deployUsb({ udid: IPAD, appPath: APP })).resolves.toMatchObject({ udid: IPAD, installed: true });
    expect(after(run).map(([, args]) => args)).toEqual([["devicectl", "device", "install", "app", "--device", IPAD, APP]]);
  });

  it("refuses an iPhone reachable over the network, even with its tunnel connected: nothing is installed", async () => {
    for (const udid of [PHONE_TUNNEL, PHONE_WIFI]) {
      const run = deployRunner();
      await expect(makeHost(run).deployUsb({ udid, appPath: APP, bundleId: "com.example.app" }), udid).rejects.toThrow(
        /collegato in rete, non via USB.*cavo USB/,
      );
      expect(after(run), udid).toEqual([]);
    }
  });

  it("refuses an iPhone devicectl does not list, one without a link, and one plugged in but not paired", async () => {
    const unknown = deployRunner();
    await expect(makeHost(unknown).deployUsb({ udid: "00008999-0000000000000000", appPath: APP })).rejects.toThrow(
      /non è collegato a questo Mac via USB/,
    );
    expect(after(unknown)).toEqual([]);

    const offline = deployRunner();
    await expect(makeHost(offline).deployUsb({ udid: PHONE_OFFLINE, appPath: APP })).rejects.toThrow(/non via USB/);
    expect(after(offline)).toEqual([]);

    const unpaired = deployRunner();
    await expect(makeHost(unpaired).deployUsb({ udid: PHONE_UNPAIRED, appPath: APP })).rejects.toThrow(/collegato via USB ma non è pronto.*non abbinato/);
    expect(after(unpaired)).toEqual([]);
  });

  it("when the device list cannot be read, nothing is installed and the reason is said", async () => {
    const run = deployRunner(undefined, { list: fail(64, "error: Unknown subcommand") });
    await expect(makeHost(run).deployUsb({ udid: PHONE_WIRED, appPath: APP })).rejects.toThrow(
      /non è collegato a questo Mac via USB.*Xcode 15/,
    );
    expect(after(run)).toEqual([]);
  });
});

describe("LocalDeviceHost.stopAgent: the daemon goes, or its record stays", () => {
  const DAEMON_PID = 41_001;
  const PORT = 47_123;

  /** A daemon on record, agent-device installed, and processes and ports the test drives. */
  async function agentHost(options: {
    stop: CommandResult | "throw";
    /** Which signal ends the daemon: "stop" (the stop command did), a signal, or never. */
    diesOn: "stop" | "SIGTERM" | "SIGKILL" | "never";
    /** Its port still answers while the process lives (or always, or never). */
    answers?: "while-alive" | "always" | "never";
    command?: string;
    pid?: number | null;
    /** The toolchain's Node (default: this process's own). */
    nodePath?: string;
  }) {
    const toolchain = new DeviceToolchain({ dataDir, platform: "darwin", run: vi.fn<CommandRunner>(async () => ok()), ...(options.nodePath ? { nodePath: options.nodePath } : {}) });
    const paths = toolchain.agentDevicePaths();
    await mkdir(dirname(paths.entryPath), { recursive: true });
    await writeFile(paths.entryPath, "// agent-device");
    // Installed by this Cadrega: the sentinel of the shipped lock on this Mac (DeviceToolchain.ts).
    await writeFile(paths.sentinelPath, sentinelText(AGENT_DEVICE_SPEC, DEVICE_TOOL_LOCK[`agent-device@${AGENT_DEVICE_VERSION}`]!, currentPlatform()));
    const daemonFile = join(toolchain.agentDeviceStateDir, "daemon.json");
    const pid = options.pid === undefined ? DAEMON_PID : options.pid;
    await writeFile(daemonFile, JSON.stringify({ httpPort: PORT, token: "secret", ...(pid ? { pid } : {}) }));

    const alive = new Set(pid ? [pid] : []);
    const signals: NodeJS.Signals[] = [];
    const processes: ProcessControl = {
      isAlive: (p) => alive.has(p),
      commandOf: async (p) => (alive.has(p) ? (options.command ?? `${process.execPath} ${dirname(paths.entryPath)}/dist/daemon.js`) : ""),
      kill: (p, signal) => {
        signals.push(signal);
        if (signal === options.diesOn || (options.diesOn === "SIGTERM" && signal === "SIGKILL")) alive.delete(p);
      },
    };
    const run = vi.fn<CommandRunner>(async (_command, args) => {
      if (args.includes("daemon") && args.includes("stop")) {
        if (options.stop === "throw") throw new Error("spawn failed");
        if (options.diesOn === "stop" && pid) alive.delete(pid);
        return options.stop;
      }
      return ok();
    });
    const answers = options.answers ?? "while-alive";
    const fetchFn = vi.fn<typeof fetch>(async () => {
      const up = answers === "always" || (answers === "while-alive" && pid !== null && alive.has(pid));
      if (!up) throw new TypeError("fetch failed: ECONNREFUSED");
      return new Response("ok");
    });
    const host = new LocalDeviceHost({ toolchain, run, fetchFn, processes, daemonStopWaitMs: 30, disableRestartSupervision: true });
    // As ensureAgentReady leaves it.
    const endpoint: AgentDeviceEndpoint = { baseUrl: `http://127.0.0.1:${PORT}`, token: "secret", entryPath: paths.entryPath, stateDir: toolchain.agentDeviceStateDir };
    (host as unknown as { agentDevice: AgentDeviceEndpoint | null }).agentDevice = endpoint;
    return { host, run, signals, alive, daemonFile, fetchFn };
  }

  it("a clean `daemon stop`: no signal, the record and the endpoint forgotten", async () => {
    const { host, signals, daemonFile } = await agentHost({ stop: ok(), diesOn: "stop" });
    await host.stopAgent();
    expect(signals).toEqual([]);
    expect(await exists(daemonFile)).toBe(false);
    expect(host.currentAgent()).toBeNull();
  });

  it("`daemon stop` runs the toolchain's Node with ELECTRON_RUN_AS_NODE only when that Node may be Electron", async () => {
    // vitest runs on a standalone Node: its own Node gets the name set to undefined, which hides one
    // in the person's environment when person.execFile merges this over it.
    const own = await agentHost({ stop: ok(), diesOn: "stop" });
    await own.host.stopAgent();
    const ownEnv = own.run.mock.calls[0]![2]!.env!;
    expect(Object.hasOwn(ownEnv, "ELECTRON_RUN_AS_NODE")).toBe(true);
    expect(ownEnv.ELECTRON_RUN_AS_NODE).toBeUndefined();

    // An override that is not this process's Node may be Electron: it gets the flag.
    const other = await agentHost({ stop: ok(), diesOn: "stop", nodePath: "/Applications/Other.app/Contents/MacOS/Other" });
    await other.host.stopAgent();
    expect(other.run.mock.calls[0]![0]).toBe("/Applications/Other.app/Contents/MacOS/Other");
    expect(other.run.mock.calls[0]![2]!.env!.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("`daemon stop` failing or throwing: the daemon is ended with SIGTERM, then forgotten", async () => {
    for (const stop of [fail(1, "daemon stop: EPERM"), "throw" as const]) {
      const { host, signals, daemonFile } = await agentHost({ stop, diesOn: "SIGTERM" });
      await host.stopAgent();
      expect(signals).toEqual(["SIGTERM"]);
      expect(await exists(daemonFile)).toBe(false);
      expect(host.currentAgent()).toBeNull();
    }
  });

  it("`daemon stop` timing out and SIGTERM ignored: SIGKILL ends it", async () => {
    const { host, signals, daemonFile } = await agentHost({ stop: { stdout: "", stderr: "", code: 124, timedOut: true }, diesOn: "SIGKILL" });
    await host.stopAgent();
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(await exists(daemonFile)).toBe(false);
  });

  it("a daemon that outlives the stop and both signals: an error, and its record and endpoint kept to try again", async () => {
    const { host, signals, daemonFile, alive } = await agentHost({ stop: { stdout: "", stderr: "", code: 124, timedOut: true }, diesOn: "never" });
    await expect(host.stopAgent()).rejects.toThrow(/non si ferma \(pid 41001\).*timed out/);
    expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(await exists(daemonFile)).toBe(true);
    expect(host.currentAgent()).not.toBeNull();

    // It ended later: the next stop finds it gone and forgets it.
    alive.clear();
    await host.stopAgent();
    expect(await exists(daemonFile)).toBe(false);
    expect(host.currentAgent()).toBeNull();
  });

  it("a PID now running something else is never signalled; the record goes only if the port is silent too", async () => {
    const reused = await agentHost({ stop: fail(1, "no daemon"), diesOn: "never", command: "/usr/bin/some-other-tool", answers: "never" });
    await reused.host.stopAgent();
    expect(reused.signals).toEqual([]);
    expect(await exists(reused.daemonFile)).toBe(false);

    await rm(join(dataDir, "device-tools"), { recursive: true, force: true });
    const listening = await agentHost({ stop: fail(1, "no daemon"), diesOn: "never", command: "/usr/bin/some-other-tool", answers: "always" });
    await expect(listening.host.stopAgent()).rejects.toThrow(/non si ferma/);
    expect(listening.signals).toEqual([]);
    expect(await exists(listening.daemonFile)).toBe(true);
  });

  it("a record without a PID: gone only when its port no longer answers", async () => {
    const silent = await agentHost({ stop: fail(1, "x"), diesOn: "never", pid: null, answers: "never" });
    await silent.host.stopAgent();
    expect(await exists(silent.daemonFile)).toBe(false);

    await rm(join(dataDir, "device-tools"), { recursive: true, force: true });
    const answering = await agentHost({ stop: fail(1, "x"), diesOn: "never", pid: null, answers: "always" });
    await expect(answering.host.stopAgent()).rejects.toThrow(/non si ferma: `agent-device daemon stop` exited with code 1/);
    expect(await exists(answering.daemonFile)).toBe(true);
    expect(answering.host.currentAgent()).not.toBeNull();
  });
});

describe("LocalDeviceHost simulators without a running hub", () => {
  it("boot tolerates an already booted simulator and attaches nothing while the hub is stopped", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const run = vi.fn<CommandRunner>(async () =>
      fail(149, "An error was encountered processing the command (domain=com.apple.CoreSimulator.SimError, code=405):\nUnable to boot device in current state: Booted"),
    );
    await makeHost(run, "darwin", fetchFn).bootSimulator(SIM_16_PRO);
    expect(run.mock.calls.map(([command, args]) => [command, args])).toEqual([["xcrun", ["simctl", "boot", SIM_16_PRO]]]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("boot failing for another reason throws with the detail", async () => {
    const run = vi.fn<CommandRunner>(async () => fail(148, "Invalid device: " + SIM_16_PRO));
    await expect(makeHost(run).bootSimulator(SIM_16_PRO)).rejects.toThrow(/Il simulatore .* non si avvia: .*Invalid device/);
  });

  it("shutdown tolerates an already shut down simulator; a bad UDID runs nothing", async () => {
    const fetchFn = vi.fn<typeof fetch>();
    const run = vi.fn<CommandRunner>(async () => fail(149, "Unable to shutdown device in current state: Shutdown"));
    const host = makeHost(run, "darwin", fetchFn);
    await host.shutdownSimulator(SIM_16_PRO);
    expect(run.mock.calls.map(([command, args]) => [command, args])).toEqual([["xcrun", ["simctl", "shutdown", SIM_16_PRO]]]);
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(host.shutdownSimulator("-x; rm -rf /")).rejects.toThrow(/UDID non valido/);
    await expect(host.bootSimulator("abc")).rejects.toThrow(/UDID non valido/);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("status reports Xcode through `xcrun simctl help`, and no hub", async () => {
    const run = vi.fn<CommandRunner>(async () => ok());
    const status = await makeHost(run).status();
    expect(status).toMatchObject({
      platformSupported: true,
      xcodeAvailable: true,
      hubInstalled: false,
      hubRunning: false,
      agentDeviceInstalled: false,
    });
    expect(run).toHaveBeenCalledWith("xcrun", ["simctl", "help"], expect.any(Object));
  });
});
