import {
  DEVICE_PROXY_PREFIX,
  type Command,
  type DeviceAction,
  type DeviceActionResult,
  type DeviceCloseResult,
  type DeviceListResult,
  type DeviceOpenResult,
  type DeviceSettings,
  type DeviceSettingsPatch,
  type DeviceStatus,
  type DeviceTicketResult,
  type DeviceToolchainStatus,
  type DeviceUsbDeployRequest,
  type DeviceUsbDeployResult,
} from "@cadrega/contracts";

/** What the device.* calls need of a client: its `request` (Client's, or a test's). */
export interface DeviceRequester {
  request<T>(command: Command): Promise<T>;
}

/**
 * Dispositivo's commands, typed (contracts/devices.ts). They reach this Mac's core only: from a
 * window on another Computer the core refuses them, and each call rejects with its message.
 */
export function deviceRpc(client: DeviceRequester) {
  return {
    status: () => client.request<DeviceStatus>({ method: "device.status" }),
    settings: () => client.request<DeviceSettings>({ method: "device.settings.get" }),
    setSettings: (settings: DeviceSettingsPatch) =>
      client.request<DeviceSettings>({ method: "device.settings.set", settings }),
    /** Installs expo-device-hub (and agent-device while agent access is on): minutes, the first time. */
    setup: () => client.request<DeviceToolchainStatus>({ method: "device.setup" }),
    list: () => client.request<DeviceListResult>({ method: "device.list" }),
    open: (deviceId: string) => client.request<DeviceOpenResult>({ method: "device.open", deviceId }),
    close: (options: { deviceId?: string; shutdown?: boolean } = {}) =>
      client.request<DeviceCloseResult>({
        method: "device.close",
        ...(options.deviceId ? { deviceId: options.deviceId } : {}),
        ...(options.shutdown !== undefined ? { shutdown: options.shutdown } : {}),
      }),
    action: (deviceId: string, action: DeviceAction) =>
      client.request<DeviceActionResult>({ method: "device.action", deviceId, action }),
    deployUsb: (request: DeviceUsbDeployRequest) =>
      client.request<DeviceUsbDeployResult>({ method: "device.deployUsb", ...request }),
    /** A fresh ticket and the stream's paths with it (5 minutes), the open simulator's by default. */
    ticket: (deviceId?: string) =>
      client.request<DeviceTicketResult>({ method: "device.ticket", ...(deviceId ? { deviceId } : {}) }),
  };
}
export type DeviceRpc = ReturnType<typeof deviceRpc>;

/** The core's origin: a window's pages are served by it (the transport's paths are relative). */
export function coreOrigin(): string {
  const origin = (globalThis as { location?: { origin?: string } }).location?.origin;
  if (!origin || origin === "null") throw new Error("This page has no core origin");
  return origin;
}

/**
 * A stream path of `DeviceStreamInfo` on the core's origin. Only a path under the proxy's prefix:
 * a ticket is never sent to another host, whatever the path says (`//elsewhere`, a full URL), nor
 * to another route of the core once the URL is resolved (`/api/device/proxy/../../rpc`).
 */
export function deviceHttpUrl(path: string, origin: string = coreOrigin()): string {
  if (!path.startsWith(`${DEVICE_PROXY_PREFIX}/`)) throw new Error("Not a Dispositivo stream path");
  const base = new URL(origin);
  const url = new URL(path, base);
  if (url.origin !== base.origin || !url.pathname.startsWith(`${DEVICE_PROXY_PREFIX}/`)) throw new Error("Not a Dispositivo stream path");
  return url.href;
}

/** The input socket's path as a ws:// (wss:// on https) address on the same origin. */
export function deviceWsUrl(path: string, origin: string = coreOrigin()): string {
  const url = new URL(deviceHttpUrl(path, origin));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}
