import { z } from "zod";
import { DEVICES_SERVER_NAME, DEVICES_TOOL_NAMES } from "@cadrega/contracts";
import { serveMcpAuthority, type McpTool } from "../mcp-authority";
import type { DeviceService } from "./DeviceService";

export { DEVICES_SERVER_NAME, DEVICES_TOOL_NAMES };
export type DevicesToolName = (typeof DEVICES_TOOL_NAMES)[number];

/**
 * Concise turn instruction injected ONLY when both `devices.enabled` and
 * `devices.agentAccess` are enabled. Detailed CLI driving instructions are
 * returned lazily from `device_open` (zero prompt bloat for unused chats).
 */
export const DEVICES_INSTRUCTION =
  "You can use this Mac's iOS Simulators and USB-connected iPhones through the cadrega_devices MCP tools: device_list shows them, device_open boots a simulator and returns a bound agent-device command with how to drive it, device_screenshot saves a PNG you can read, device_close releases your session (shutdown: true also shuts the simulator down), and device_deploy_usb installs an .app or .ipa on a USB iPhone and can launch it. Use them for simulator and iPhone UI work; xcrun simctl stays available for what they do not cover.";

const TOOLS: Record<DevicesToolName, McpTool> = {
  device_list: {
    description:
      "List available iOS Simulators, USB-connected physical iPhones, and local device toolchain status.",
    input: z.object({}),
    annotations: { readOnlyHint: true },
  },
  device_open: {
    description:
      "Boot (if needed) and open an iOS Simulator, start agent-device, and return a launcher bound to this chat's session plus short instructions for driving the simulator with it.",
    input: z.object({
      deviceId: z
        .string()
        .min(1)
        .max(128)
        .optional()
        .describe("Optional simulator UDID. Omit to select the open, booted, or first available iOS Simulator."),
      name: z
        .string()
        .min(1)
        .max(128)
        .optional()
        .describe("Optional simulator name filter (e.g. 'iPhone 16 Pro') when deviceId is omitted."),
    }),
  },
  device_screenshot: {
    description:
      "Capture a PNG screenshot of the open (or specified) iOS Simulator and return its saved file path.",
    input: z.object({
      deviceId: z
        .string()
        .min(1)
        .max(128)
        .optional()
        .describe("Optional simulator UDID. Defaults to the currently open simulator."),
    }),
    annotations: { readOnlyHint: true },
  },
  device_close: {
    description:
      "Close the agent-device session for the open (or specified) iOS Simulator, and optionally shut it down.",
    input: z.object({
      deviceId: z
        .string()
        .min(1)
        .max(128)
        .optional()
        .describe("Optional simulator UDID. Defaults to the currently open simulator."),
      shutdown: z
        .boolean()
        .optional()
        .describe("When true, also shuts down the iOS Simulator."),
    }),
  },
  device_deploy_usb: {
    description:
      "Install (and optionally launch) an .app or .ipa bundle onto a USB-connected physical iPhone via xcrun devicectl.",
    input: z.object({
      udid: z
        .string()
        .min(1)
        .max(128)
        .describe("Physical iPhone UDID from device_list."),
      appPath: z
        .string()
        .min(1)
        .max(4096)
        .describe("Absolute path to the built .app or .ipa bundle."),
      bundleId: z
        .string()
        .min(1)
        .max(512)
        .optional()
        .describe("Optional app bundle identifier (e.g. com.example.app) to launch after install."),
      launch: z
        .boolean()
        .optional()
        .describe("Launch the app after installing when bundleId is provided (defaults to true)."),
    }),
  },
};

export interface DevicesOwner {
  readonly conversationId: string;
  readonly cwd: string;
}

export async function runDeviceMcpTool(
  service: DeviceService,
  owner: DevicesOwner,
  name: string,
  rawArgs: unknown,
): Promise<unknown> {
  if (!service.agentMcpEnabled()) {
    throw new Error(
      "Gli strumenti cadrega_devices sono spenti: attiva la scheda Dispositivo e l'accesso agenti in Impostazioni › Dispositivo.",
    );
  }
  if (!Object.hasOwn(TOOLS, name)) {
    throw new Error(`Unknown device tool: ${name}`);
  }
  const tool = TOOLS[name as DevicesToolName];
  const args = tool.input.parse(rawArgs ?? {});

  switch (name as DevicesToolName) {
    case "device_list":
      return service.list();

    case "device_open": {
      const parsed = args as { deviceId?: string; name?: string };
      return service.openForAgent({
        conversationId: owner.conversationId,
        ...(parsed.deviceId ? { deviceId: parsed.deviceId } : {}),
        ...(parsed.name ? { name: parsed.name } : {}),
      });
    }

    case "device_screenshot": {
      const parsed = args as { deviceId?: string };
      return service.screenshot(parsed.deviceId);
    }

    case "device_close": {
      const parsed = args as { deviceId?: string; shutdown?: boolean };
      return service.close({
        conversationId: owner.conversationId,
        ...(parsed.deviceId ? { deviceId: parsed.deviceId } : {}),
        ...(parsed.shutdown !== undefined ? { shutdown: parsed.shutdown } : {}),
      });
    }

    case "device_deploy_usb": {
      const parsed = args as {
        udid: string;
        appPath: string;
        bundleId?: string;
        launch?: boolean;
      };
      return service.deployUsb(parsed);
    }
  }
}

/**
 * Loopback MCP authority for `cadrega_devices`, matching `bots-mcp.ts` / `pull-requests/mcp.ts`.
 */
export async function serveDevicesMcp(service: DeviceService) {
  const authority = await serveMcpAuthority<DevicesOwner>({
    name: DEVICES_SERVER_NAME,
    tools: TOOLS,
    requestTimeoutMs: 5 * 60 * 1000,
  });
  authority.bind((owner, name, args) => runDeviceMcpTool(service, owner, name, args));
  return authority;
}

export type DevicesMcp = Awaited<ReturnType<typeof serveDevicesMcp>>;
