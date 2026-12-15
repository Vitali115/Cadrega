import { expect, it } from "vitest";
import type { Command, Push, Transport } from "@cadrega/contracts";
import { Client, deviceHttpUrl, deviceRpc, deviceWsUrl } from "./index";

const PATH = "/api/device/proxy/vendor/serve-sim/helper/ws?device=AAAAAAAA-BBBB&ticket=t1";

it("resolves the stream's paths on the core's origin, ws:// or wss:// as the page is served", () => {
  expect(deviceHttpUrl("/api/device/proxy/vendor/serve-sim/helper/X/stream.avcc?ticket=t", "http://127.0.0.1:4321")).toBe(
    "http://127.0.0.1:4321/api/device/proxy/vendor/serve-sim/helper/X/stream.avcc?ticket=t",
  );
  expect(deviceWsUrl(PATH, "http://127.0.0.1:4321")).toBe(`ws://127.0.0.1:4321${PATH}`);
  expect(deviceWsUrl(PATH, "https://cadrega.local")).toBe(`wss://cadrega.local${PATH}`);
});

it("never sends a ticket anywhere but the core's own proxy", () => {
  for (const path of [
    "//elsewhere.example/api/device/proxy/x?ticket=t",
    "https://elsewhere.example/api/device/proxy/x?ticket=t",
    "/rpc?ticket=t",
    "api/device/proxy/x",
  ])
    expect(() => deviceHttpUrl(path, "http://127.0.0.1:4321"), path).toThrow(/stream path/);
});

it("never sends a ticket to another route of the core, once dot segments are resolved", () => {
  for (const path of [
    "/api/device/proxy/../rpc?ticket=t",
    "/api/device/proxy/../../rpc?ticket=t",
    "/api/device/proxy/%2e%2e/%2e%2e/events?ticket=t",
    "/api/device/proxy/./../proxy-other/x?ticket=t",
    "/api/device/proxy/vendor/../../../history?ticket=t",
  ]) {
    expect(() => deviceHttpUrl(path, "http://127.0.0.1:4321"), path).toThrow(/stream path/);
    expect(() => deviceWsUrl(path, "http://127.0.0.1:4321"), path).toThrow(/stream path/);
  }
  // Dots that stay inside the proxy are still the proxy (the core checks the raw path again).
  expect(deviceHttpUrl("/api/device/proxy/vendor/./serve-sim/x?ticket=t", "http://127.0.0.1:4321")).toBe(
    "http://127.0.0.1:4321/api/device/proxy/vendor/serve-sim/x?ticket=t",
  );
});

it("sends each device.* command in the contract's shape", async () => {
  const sent: Command[] = [];
  const rpc = deviceRpc({ request: async <T,>(command: Command) => (sent.push(command), {} as T) });
  await rpc.status();
  await rpc.setSettings({ agentAccess: true });
  await rpc.open("SIM-1");
  await rpc.close();
  await rpc.close({ deviceId: "SIM-1", shutdown: true });
  await rpc.action("SIM-1", { type: "rotate" });
  await rpc.deployUsb({ udid: "U1", appPath: "/a/App.ipa", bundleId: "com.a.b", launch: true });
  await rpc.ticket();
  await rpc.ticket("SIM-1");
  expect(sent).toEqual([
    { method: "device.status" },
    { method: "device.settings.set", settings: { agentAccess: true } },
    { method: "device.open", deviceId: "SIM-1" },
    { method: "device.close" },
    { method: "device.close", deviceId: "SIM-1", shutdown: true },
    { method: "device.action", deviceId: "SIM-1", action: { type: "rotate" } },
    { method: "device.deployUsb", udid: "U1", appPath: "/a/App.ipa", bundleId: "com.a.b", launch: true },
    { method: "device.ticket" },
    { method: "device.ticket", deviceId: "SIM-1" },
  ]);
});

it("keeps the last `device` push in its own cell, a new one each time, and out of the timeline's queue", () => {
  let listener: (p: Push) => void = () => {};
  let scheduled = 0;
  const transport: Transport = {
    request: async <T,>() => ({}) as T,
    subscribe: (l) => {
      listener = l;
      return () => {};
    },
  };
  const client = new Client(transport, () => void scheduled++);
  let seen = 0;
  client.device.subscribe(() => seen++);
  const push: Push = { type: "device", settings: { enabled: true, agentAccess: false }, openDeviceId: "SIM-1" };
  listener(push);
  listener(push);
  expect(client.device.get()).toEqual(push);
  // The same push twice is news twice: an agent opening the same simulator again.
  expect(seen).toBe(2);
  expect(scheduled).toBe(0);
});
