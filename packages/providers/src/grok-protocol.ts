import { binaryOverride } from "./provider-binary";
import { TURN_SERVER, type ModelDescriptor, type PermissionMode } from "@cadrega/contracts";
import { JsonRpcProcess } from "./json-rpc";
import { grokFailure, ProviderFailure, type Credential } from "./failure";
import type { ProviderContext } from "./types";
import { ORCHESTRA_SERVER } from "./orchestra-tools";
import { COMPUTERS_SERVER } from "./computers-tools";
import { attachmentText } from "./input";
import { inlineImages, isImage, skippedImagesText } from "./images";

export const record = (v: unknown): Record<string, any> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, any>)
    : {};
export const string = (v: unknown): string | undefined =>
  typeof v === "string" && v ? v : undefined;
export const number = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
export const array = (v: unknown): any[] => (Array.isArray(v) ? v : []);

export function grokProcess(
  cwd: string,
  env: NodeJS.ProcessEnv,
  mode: PermissionMode = "ask",
) {
  return new JsonRpcProcess(
    binaryOverride("grok", env) ?? "grok",
    [
      "--permission-mode",
      mode === "ask"
        ? "default"
        : mode === "fullAccess"
          ? "bypassPermissions"
          : mode,
      "agent",
      "--no-leader",
      "stdio",
    ],
    cwd,
    { ...env, PWD: cwd },
    "acp",
  );
}

export async function initializeGrok(
  rpc: JsonRpcProcess,
  env: NodeJS.ProcessEnv,
) {
  const init = await rpc.request(
    "initialize",
    {
      protocolVersion: 1,
      clientInfo: { name: "cadrega_3", version: "0.1.0" },
      // Grok owns file/terminal execution and its permission gate. Advertising
      // these would delegate execution to the client and bypass that boundary.
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    },
    20000,
  );
  const methods = array(init.authMethods).map((m) => m.id);
  const methodId =
    env.XAI_API_KEY?.trim() && methods.includes("xai.api_key")
      ? "xai.api_key"
      : methods.includes("cached_token")
        ? "cached_token"
        : null;
  if (!methodId)
    throw new Error(
      "Grok: run `grok login` or configure XAI_API_KEY before connecting.",
    );
  const credential = grokCredential(methodId);
  try {
    await rpc.request(
      "authenticate",
      { methodId, _meta: { headless: true } },
      20000,
    );
  } catch (error) {
    // Grok's own answer to the sign-in, classified here where it is whole (failure.ts `grokFailure`).
    const refused = grokFailure(error, credential);
    if (refused) throw new ProviderFailure(refused);
    throw error;
  }
  return { ...init, credential };
}

/** What a Grok session signs in with, by the method it authenticated with: an xAI key or Grok's own login. */
export function grokCredential(methodId: string): Credential {
  return methodId === "xai.api_key" ? "key" : "login";
}

export function grokModels(state: unknown): ModelDescriptor[] {
  const s = record(state);
  return array(s.availableModels).flatMap((m) => {
    if (!string(m.modelId)) return [];
    const meta = record(m._meta);
    const efforts = array(meta.reasoningEfforts)
      .map((e) => (typeof e === "string" ? e : (e.value ?? e.id)))
      .filter((e): e is string => typeof e === "string");
    return [
      {
        provider: "grok" as const,
        model: m.modelId,
        label: string(m.name) ?? m.modelId,
        description: string(m.description) ?? "Grok Build",
        efforts,
        effort: efforts.includes(meta.reasoningEffort)
          ? meta.reasoningEffort
          : (efforts.find((e) =>
              array(meta.reasoningEfforts).some(
                (o) => (o.value ?? o.id) === e && o.default,
              ),
            ) ?? ""),
        fast: false,
        isDefault: m.modelId === s.currentModelId,
      },
    ];
  });
}

export function grokMcp(c: Pick<ProviderContext, "browser" | "canvas" | "bots" | "pullRequests" | "imports" | "devices" | "orchestra" | "computers" | "turn" | "wallet">) {
  return (
    [
      ["cadrega_browser", c.browser],
      ["cadrega_canvas", c.canvas],
      ["cadrega_bots", c.bots],
      ["cadrega_pull_requests", c.pullRequests],
      ["cadrega_import", c.imports],
      ["cadrega_devices", c.devices],
      [ORCHESTRA_SERVER, c.orchestra],
      [COMPUTERS_SERVER, c.computers],
      [TURN_SERVER, c.turn],
      ...(c.wallet?.servers ?? []).map((server) => [server.name, { url: server.url, token: c.wallet!.token }] as const),
    ] as const
  ).flatMap(([name, access]) =>
    access
      ? [
          {
            type: "http",
            name,
            url: access.url,
            headers: [
              { name: "Authorization", value: `Bearer ${access.token}` },
            ],
          },
        ]
      : [],
  );
}

export async function grokPrompt(
  c: Pick<ProviderContext, "text" | "attachments"> & { instruction?: string },
  images: boolean,
) {
  const inline = images
    ? await inlineImages(c.attachments ?? [])
    : { images: [], skipped: (c.attachments ?? []).filter(isImage) };
  const words = { type: "text", text: c.text + attachmentText(c) + skippedImagesText(inline.skipped) };
  const system = c.instruction
    ? [{ type: "text", text: `Cadrega runtime instructions for this turn (replace previous Cadrega instructions):\n${c.instruction}` }]
    : [];
  const prompt: Record<string, unknown>[] = [
    ...(c.text === "/compact" ? [words, ...system] : [...system, words]),
    ...inline.images.map(({ type, data }) => ({
      type: "image",
      mimeType: type,
      data: data.toString("base64"),
    })),
  ];
  return prompt;
}

/** Grok's extension result envelope is independent of JSON-RPC's result. */
export function grokResult(raw: unknown) {
  const value = record(raw);
  if (value.error) throw new Error(`Grok: ${jsonError(value.error)}`);
  return record(value.result ?? value);
}
const jsonError = (value: unknown) =>
  typeof value === "string" ? value : JSON.stringify(value);

/** Stable native ID from the spawn tool's documented result, never arbitrary prose. */
export function grokChildId(update: any): string | undefined {
  const output = record(update.rawOutput);
  return (
    string(output.subagent_id) ??
    string(output.subagentId) ??
    string(update.subagent_id) ??
    string(update.subagentId) ??
    (typeof output.text === "string"
      ? output.text.match(/^subagent_id:\s*([a-zA-Z0-9-]+)$/m)?.[1]
      : undefined)
  );
}
