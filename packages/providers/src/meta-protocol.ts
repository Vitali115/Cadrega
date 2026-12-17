import { binaryOverride } from "./provider-binary";
import { personEnvironment } from "../../shared/src/person-environment";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathFolders, programFile, programFiles } from "./program-path";
import { launchArgs, launchEnv, programLaunch, type ProgramLaunch } from "./windows-shim";
import { spawnMspConnection, type SpawnedMspConnection } from "@muse-code/sdk";
import type {
  ModelCatalogEntry,
  TurnInputPart,
} from "@muse-code/sdk/dist/src/msp";
import { TURN_SERVER, type ModelDescriptor, type PermissionMode } from "@cadrega/contracts";
import { inlineImages, skippedImagesText } from "./images";
import { attachmentText } from "./input";
import type { ProviderContext } from "./types";
import { ORCHESTRA_SERVER } from "./orchestra-tools";
import { COMPUTERS_SERVER } from "./computers-tools";

export function metaPermissionMode(mode: PermissionMode = "ask") {
  if (mode !== "ask" && mode !== "fullAccess")
    throw new Error(`Unsupported Meta Code permission mode: ${mode}`);
  return mode === "fullAccess" ? "allowAll" : "onRequest";
}
/**
 * The person's `muse` as a program its callers start themselves (the core's dictation): on Windows
 * only `muse.exe`, which Node starts without a shell. The provider's own start is `metaLaunch`.
 */
export async function metaBinary(env: NodeJS.ProcessEnv) {
  return metaFile(env, [programFile("muse")]);
}

/**
 * How the provider starts `muse`, without a shell: off Windows exactly `metaBinary`'s program. On
 * Windows a folder offers `muse.exe` first, then an npm/pnpm `muse.cmd`, whose Node script is
 * started by node.exe (windows-shim.ts).
 */
export async function metaLaunch(env: NodeJS.ProcessEnv, cwd: string): Promise<ProgramLaunch> {
  const binary = process.platform === "win32" ? await metaFile(env, programFiles("muse", env)) : await metaBinary(env);
  return programLaunch(binary, env, { cwd });
}

async function metaFile(env: NodeJS.ProcessEnv, names: string[]) {
  const override = binaryOverride("meta", env);
  if (override) return override;
  for (const directory of [
    // Windows: PATH in any case (`Path`), muse.exe; for metaLaunch then muse.cmd (program-path.ts).
    ...pathFolders(env).filter(Boolean),
    join(homedir(), ".local", "bin"),
  ]) {
    for (const name of names) {
      const path = join(directory, name);
      try {
        await access(path, constants.X_OK);
        return path;
      } catch {
        /* next installation */
      }
    }
  }
  throw new Error(
    "Meta Code CLI not found. Install muse or set CADREGA_META_BINARY.",
  );
}
/** Bounded control I/O; model turns and human decisions have no arbitrary deadline. */
export async function metaControl<T>(
  work: Promise<T>,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Meta Code ${label} timed out`)),
          20000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
export async function metaHost(
  cwd: string,
  env: NodeJS.ProcessEnv = personEnvironment(),
  mode: PermissionMode = "ask",
  handlers: {
    notify?: (event: MetaEvent) => void;
    request?: (event: MetaEvent) => Promise<Record<string, unknown>>;
    failure?: (error: Error) => void;
  } = {},
): Promise<SpawnedMspConnection> {
  metaPermissionMode(mode);
  const launch = await metaLaunch(env, cwd);
  const handshake = spawnMspConnection({
    command: launch.command,
    args: launchArgs(launch, [
      "serve",
      "--trust-workspace",
      ...(mode === "fullAccess" ? ["--disable-sandbox"] : []),
    ]),
    cwd,
    env: launchEnv(launch, { ...env, PWD: cwd }),
    shutdownTimeoutMs: 1500,
  });
  handshake.onNotification((event) => handlers.notify?.(event as MetaEvent));
  handshake.onProtocolError((error) => handlers.failure?.(error));
  handshake.onServerRequest(async (event) => {
    if (
      event.method !== "approval/request" &&
      event.method !== "userInput/request"
    )
      throw new Error(`Unsupported Meta Code request: ${event.method}`);
    // The RPC reply is a receipt. The decision travels via approval/decide or userInput/answer.
    return handlers.request ? handlers.request(event as MetaEvent) : {};
  });
  try {
    return await metaControl(
      handshake.initialize({
        clientInfo: { name: "cadrega_3", version: "0.1.0" },
        capabilities: {
          requestedCapabilities: ["sessionMcp"],
          userInputDialogs: true,
        },
      }),
      "initialize",
    );
  } catch (error) {
    await handshake.close();
    throw error;
  }
}
export interface MetaEvent {
  method: string;
  params?: Record<string, any>;
}
/** The CLI labels Muse Spark by its slug: "muse-spark-1.3-contributor" reads "Muse Spark 1.3 Contributor". */
const museLabel = (label: string) =>
  /^muse-spark-\d+(?:\.\d+)*(?:-contributor)?$/.test(label)
    ? label
        .split("-")
        .map((word) => word[0]!.toUpperCase() + word.slice(1))
        .join(" ")
    : label;
/** 1.4 advertises per-model variants additively to the SDK 1.3 catalog. */
export function metaModels(
  rows: (ModelCatalogEntry & { variants?: string[] })[],
): ModelDescriptor[] {
  return rows
    .filter((row) => row.providerId === "meta")
    .map((row) => {
      const efforts = row.variants ?? [];
      return {
        provider: "meta",
        model: row.modelId,
        label: museLabel(row.displayLabel),
        description: row.description ?? "Meta Code · Muse Spark",
        efforts,
        effort: efforts.includes("high") ? "high" : (efforts[0] ?? ""),
        fast: false,
        isDefault: row.isDefault,
      };
    });
}
export function metaMcp(
  c: Pick<ProviderContext, "browser" | "canvas" | "bots" | "pullRequests" | "imports" | "devices" | "orchestra" | "computers" | "turn" | "wallet">,
) {
  const servers = {
    browser: "cadrega_browser",
    canvas: "cadrega_canvas",
    bots: "cadrega_bots",
    pullRequests: "cadrega_pull_requests",
    imports: "cadrega_import",
    devices: "cadrega_devices",
    orchestra: ORCHESTRA_SERVER,
    computers: COMPUTERS_SERVER,
    turn: TURN_SERVER,
  } as const;
  return {
    mcpServers: Object.fromEntries([
      ...(Object.keys(servers) as (keyof typeof servers)[]).flatMap((name) => {
        const access = c[name];
        return access
          ? [
              [
                servers[name],
                {
                  transport: "streamableHttp",
                  url: access.url,
                  headers: { Authorization: `Bearer ${access.token}` },
                  mode: "required",
                },
              ] as const,
            ]
          : [];
      }),
      // Someone else's service being down must not stop the session.
      ...(c.wallet?.servers ?? []).map(
        (server) =>
          [
            server.name,
            {
              transport: "streamableHttp",
              url: server.url,
              headers: { Authorization: `Bearer ${c.wallet!.token}` },
              mode: "optional",
            },
          ] as const,
      ),
    ]),
  };
}
export async function metaInput(
  c: Pick<ProviderContext, "text" | "attachments">,
  instruction?: string,
): Promise<TurnInputPart[]> {
  const { images, skipped } = await inlineImages(c.attachments ?? []);
  if (c.text === "/compact" && !c.attachments?.length) return [{ type: "text", text: c.text }];
  return [
    ...images.map(({ type, data }) => ({
      type: "image" as const,
      mediaType: type,
      base64Data: data.toString("base64"),
    })),
    {
      type: "text",
      text:
        (instruction
          ? `[Cadrega instructions for this turn]\n${instruction}\n[End Cadrega instructions]\n\n`
          : "") +
        c.text +
        attachmentText(c) +
        skippedImagesText(skipped),
    },
  ];
}
