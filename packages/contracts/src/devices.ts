import { z } from "zod";

export const devicePlatformSchema = z.literal("ios");
export type DevicePlatform = z.infer<typeof devicePlatformSchema>;

export const deviceKindSchema = z.enum(["simulator", "physical"]);
export type DeviceKind = z.infer<typeof deviceKindSchema>;

export const deviceStateSchema = z.enum(["booted", "shutdown", "connected", "unavailable"]);
export type DeviceState = z.infer<typeof deviceStateSchema>;

export const deviceConnectionTypeSchema = z.enum(["usb", "network"]);
export type DeviceConnectionType = z.infer<typeof deviceConnectionTypeSchema>;

export const deviceInfoSchema = z.object({
  id: z.string().min(1),
  udid: z.string().min(1),
  name: z.string().min(1),
  platform: devicePlatformSchema,
  kind: deviceKindSchema,
  state: deviceStateSchema,
  osVersion: z.string(),
  model: z.string(),
  connectionType: deviceConnectionTypeSchema.optional(),
  paired: z.boolean().optional(),
});
export type DeviceInfo = z.infer<typeof deviceInfoSchema>;

export const deviceSettingsSchema = z.object({
  enabled: z.boolean().default(false),
  agentAccess: z.boolean().default(false),
});
export type DeviceSettings = z.infer<typeof deviceSettingsSchema>;

export const deviceSettingsPatchSchema = z.object({
  enabled: z.boolean().optional(),
  agentAccess: z.boolean().optional(),
});
export type DeviceSettingsPatch = z.infer<typeof deviceSettingsPatchSchema>;

export const deviceToolchainStatusSchema = z.object({
  platformSupported: z.boolean(),
  xcodeAvailable: z.boolean(),
  hubInstalled: z.boolean(),
  hubVersion: z.string().optional(),
  hubRunning: z.boolean(),
  agentDeviceInstalled: z.boolean(),
  agentDeviceVersion: z.string().optional(),
  installing: z.boolean().optional(),
  lastError: z.string().optional(),
});
export type DeviceToolchainStatus = z.infer<typeof deviceToolchainStatusSchema>;

export const deviceOrientationSchema = z.enum([
  "portrait",
  "landscapeLeft",
  "landscapeRight",
  "portraitUpsideDown",
]);
export type DeviceOrientation = z.infer<typeof deviceOrientationSchema>;

export const deviceAppearanceModeSchema = z.enum(["light", "dark"]);
export type DeviceAppearanceMode = z.infer<typeof deviceAppearanceModeSchema>;

export const deviceActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("home") }),
  z.object({ type: z.literal("rotate"), orientation: deviceOrientationSchema.optional() }),
  z.object({ type: z.literal("appearance"), mode: deviceAppearanceModeSchema }),
  z.object({ type: z.literal("shake") }),
  z.object({ type: z.literal("screenshot") }),
  z.object({ type: z.literal("openUrl"), url: z.string().min(1).max(4096) }),
  z.object({ type: z.literal("installApp"), appPath: z.string().min(1).max(4096) }),
  z.object({ type: z.literal("launchApp"), bundleId: z.string().min(1).max(512) }),
  z.object({ type: z.literal("boot") }),
  z.object({ type: z.literal("shutdown") }),
]);
export type DeviceAction = z.infer<typeof deviceActionSchema>;

export const deviceActionResultSchema = z.object({
  ok: z.boolean(),
  action: z.string(),
  screenshotPath: z.string().optional(),
  screenshotBase64: z.string().optional(),
  output: z.string().optional(),
});
export type DeviceActionResult = z.infer<typeof deviceActionResultSchema>;

/**
 * Where a viewer on this Mac reads one simulator: paths on the core's own origin, each already
 * carrying `?ticket=` (an `<img>` or a `WebSocket` cannot send a header). A ticket opens
 * connections until `expiresAt`; a stream already open outlives it. Mint a fresh one with
 * `device.ticket` before reconnecting.
 */
export const deviceStreamInfoSchema = z.object({
  deviceId: z.string().min(1),
  /** H.264 in AVCC envelopes over one long HTTP body (WebCodecs). */
  avccPath: z.string().min(1),
  /** multipart/x-mixed-replace JPEG frames, for an `<img>` where WebCodecs is unavailable. */
  mjpegPath: z.string().min(1),
  /** serve-sim's binary input socket (touches, buttons, keys, orientation). */
  inputWsPath: z.string().min(1),
  /** A PNG of the screen, taken with simctl by the core (never by the hub). */
  screenshotPath: z.string().min(1),
  /** The stream's screen size and orientation, as JSON. */
  configPath: z.string().min(1),
  ticket: z.string().min(1),
  expiresAt: z.number().int(),
});
export type DeviceStreamInfo = z.infer<typeof deviceStreamInfoSchema>;

export const deviceUsbDeployRequestSchema = z.object({
  udid: z.string().min(1).max(128),
  appPath: z.string().min(1).max(4096),
  bundleId: z.string().min(1).max(512).optional(),
  launch: z.boolean().optional(),
});
export type DeviceUsbDeployRequest = z.infer<typeof deviceUsbDeployRequestSchema>;

export const deviceUsbDeployResultSchema = z.object({
  udid: z.string().min(1),
  installed: z.boolean(),
  launched: z.boolean(),
  bundleId: z.string().optional(),
  pid: z.number().int().optional(),
  output: z.string().optional(),
});
export type DeviceUsbDeployResult = z.infer<typeof deviceUsbDeployResultSchema>;

export const deviceStatusSchema = z.object({
  settings: deviceSettingsSchema,
  toolchain: deviceToolchainStatusSchema,
  openDeviceId: z.string().nullable(),
  stream: deviceStreamInfoSchema.nullable(),
});
export type DeviceStatus = z.infer<typeof deviceStatusSchema>;

export const deviceListResultSchema = z.object({
  devices: z.array(deviceInfoSchema),
  toolchain: deviceToolchainStatusSchema,
  warnings: z.array(z.string()).optional(),
});
export type DeviceListResult = z.infer<typeof deviceListResultSchema>;

export const deviceOpenResultSchema = z.object({
  device: deviceInfoSchema,
  stream: deviceStreamInfoSchema,
});
export type DeviceOpenResult = z.infer<typeof deviceOpenResultSchema>;

export const deviceCloseResultSchema = z.object({
  closed: z.boolean(),
  deviceId: z.string().optional(),
});
export type DeviceCloseResult = z.infer<typeof deviceCloseResultSchema>;

export const deviceTicketResultSchema = z.object({
  ticket: z.string().min(1),
  expiresAt: z.number().int(),
  stream: deviceStreamInfoSchema.optional(),
});
export type DeviceTicketResult = z.infer<typeof deviceTicketResultSchema>;

/**
 * The settings changed, or another simulator is open (by the panel or by an agent): a window
 * reads `device.status` again for the stream. Never carries a ticket.
 */
export type DevicePush = { type: "device"; settings: DeviceSettings; openDeviceId: string | null };

/** The cadrega_devices MCP server and its tools (core devices-mcp.ts; the providers name them too). */
export const DEVICES_SERVER_NAME = "cadrega_devices";
export const DEVICES_TOOL_NAMES = [
  "device_list",
  "device_open",
  "device_screenshot",
  "device_close",
  "device_deploy_usb",
] as const;

/** Every proxied hub path starts here, on the core's origin. */
export const DEVICE_PROXY_PREFIX = "/api/device/proxy";
/** The query parameter that carries a stream ticket; the core strips it before the hub. */
export const DEVICE_TICKET_PARAM = "ticket";

export const deviceCommands = [
  z.object({ method: z.literal("device.status") }),
  z.object({ method: z.literal("device.settings.get") }),
  z.object({
    method: z.literal("device.settings.set"),
    settings: deviceSettingsPatchSchema,
  }),
  /** Installs expo-device-hub; agent-device too, only while `agentAccess` is on. */
  z.object({ method: z.literal("device.setup") }),
  z.object({ method: z.literal("device.list") }),
  z.object({
    method: z.literal("device.open"),
    deviceId: z.string().min(1).max(128),
  }),
  z.object({
    method: z.literal("device.close"),
    deviceId: z.string().min(1).max(128).optional(),
    shutdown: z.boolean().optional(),
  }),
  z.object({
    method: z.literal("device.action"),
    deviceId: z.string().min(1).max(128),
    action: deviceActionSchema,
  }),
  deviceUsbDeployRequestSchema.extend({
    method: z.literal("device.deployUsb"),
  }),
  z.object({
    method: z.literal("device.ticket"),
    deviceId: z.string().min(1).max(128).optional(),
  }),
] as const;
