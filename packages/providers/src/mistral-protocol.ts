// Mistral Vibe's ACP runtime (`vibe-acp`, mistral-vibe 3.2.x), as Cadrega starts and reads it:
// where its command is, the private VIBE_HOME each process runs on, the initialize/auth handshake,
// its catalog (models, efforts, permission modes) and the account it signs in with. Everything
// here was verified live on vibe-acp 3.2.4 (18 Dec 2026) and against its own source.
import { constants } from "node:fs";
import { access, chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, posix, resolve, win32 } from "node:path";
import {
  MAX_FAILURE_MESSAGE,
  TURN_SERVER,
  mistralPermissionMode,
  type ModelDescriptor,
  type PermissionMode,
  type UsageLimits,
  type UsageWindow,
} from "@cadrega/contracts";
import { JsonRpcProcess, RpcRequestError } from "./json-rpc";
import { binaryOverride, programNames } from "./provider-binary";
import { homeOf, pathFolders, programFiles } from "./program-path";
import { accountRefusal, ProviderFailure, type Credential } from "./failure";
import { ORCHESTRA_SERVER } from "./orchestra-tools";
import { COMPUTERS_SERVER } from "./computers-tools";
import { attachmentText } from "./input";
import { inlineImages, isImage, skippedImagesText } from "./images";
import { clampPercent, type LimitsUpdate } from "./usage";
import type { ProviderContext } from "./types";

export const record = (v: unknown): Record<string, any> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {};
export const string = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
export const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
export const array = (v: unknown): any[] => (Array.isArray(v) ? v : []);

/* ------------------------------------------------------------- The command */

/** Mistral's own installer (uv tool), which puts `vibe`, `vibe-acp` and `vibe-app-server` in ~/.local/bin. */
export const MISTRAL_INSTALL = "curl -LsSf https://mistral.ai/vibe/install.sh | bash";
export const MISTRAL_MISSING =
  `Mistral Vibe is not installed: install it with \`${MISTRAL_INSTALL}\`, then sign in with \`vibe-acp --setup\` (or set MISTRAL_API_KEY).`;
export const MISTRAL_SIGNED_OUT =
  "Mistral Vibe is not signed in: run `vibe-acp --setup` in a terminal to sign in to Mistral, or set MISTRAL_API_KEY.";

/** The command the person named cannot be run: said as such, never replaced by another one found elsewhere. */
export class MistralBinaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MistralBinaryError";
  }
}

/** A file this platform can start: a regular file (a link followed), executable on macOS and Linux. */
async function executable(path: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    if (!(await stat(path)).isFile()) return false;
    if (platform !== "win32") await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** `name` in PATH's folders, as the platform would start it. */
async function onPath(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const joinPath = platform === "win32" ? win32.join : posix.join;
  for (const folder of pathFolders(env, platform)) {
    if (!folder) continue;
    for (const file of programFiles(name, env, platform)) {
      const candidate = joinPath(folder, file);
      if (await executable(candidate, platform)) return candidate;
    }
  }
  return undefined;
}

/** A command the person named (environment or Settings): a path, or a bare name looked up on PATH. Never a fallback. */
async function named(value: string, from: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const path = /[\\/]/.test(value) || isAbsolute(value) ? value : await onPath(value, env, platform);
  if (path && (await executable(path, platform))) return path;
  throw new MistralBinaryError(`${from} names no executable vibe-acp (${value}). ${MISTRAL_MISSING}`);
}

/**
 * Where `vibe-acp` is: CADREGA_MISTRAL_BINARY when set (an error if it cannot run, never a silent
 * fallback), then the command chosen in Settings (provider-binary.ts), then where Mistral's installer
 * and the package managers put it (~/.local/bin, /opt/homebrew/bin, /usr/local/bin), then PATH.
 */
/** Where Homebrew and other package managers put commands on macOS and Linux. */
export const MISTRAL_SYSTEM_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin"];
export async function findMistralBinary(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  system: readonly string[] = MISTRAL_SYSTEM_FOLDERS,
): Promise<string> {
  const explicit = env.CADREGA_MISTRAL_BINARY?.trim();
  if (explicit) return named(explicit, "CADREGA_MISTRAL_BINARY", env, platform);
  // The Settings choice alone (an empty CADREGA_MISTRAL_BINARY never hides it).
  const chosen = binaryOverride("mistral", {})?.trim();
  if (chosen) return named(chosen, "The Mistral Vibe command chosen in Settings", env, platform);
  const joinPath = platform === "win32" ? win32.join : posix.join;
  const home = homeOf(env, platform);
  const folders = [...(home ? [joinPath(home, ".local", "bin")] : []), ...(platform === "win32" ? [] : system)];
  for (const folder of folders)
    for (const file of programFiles(programNames.mistral, env, platform)) {
      const candidate = joinPath(folder, file);
      if (await executable(candidate, platform)) return candidate;
    }
  const found = await onPath(programNames.mistral, env, platform);
  if (found) return found;
  throw new MistralBinaryError(MISTRAL_MISSING);
}

/* -------------------------------------------------------------- VIBE_HOME */

/** Cadrega's own Mistral folder: the sessions every Cadrega process of Vibe shares, kept between runs. */
export function mistralDir(env: NodeJS.ProcessEnv): string {
  return resolve(env.CADREGA_MISTRAL_DIR?.trim() || join(homeOf(env) ?? homedir(), ".cadrega", "mistral"));
}
/** The person's own Vibe home, read and never written: VIBE_HOME as they set it, or ~/.vibe. */
export function personVibeHome(env: NodeJS.ProcessEnv): string {
  return resolve(env.VIBE_HOME?.trim() || join(homeOf(env) ?? homedir(), ".vibe"));
}
/** Copied (0600): how the person signs in and the caches that spare a slow first start. Never trusted_folders.toml. */
const COPIED = ["auth_mechanism.json", ".env", "model_catalog_cache.json", "whoami_cache.json"];
/** The person's own Vibe setup, linked so Cadrega's sessions see it: skills, agents, prompts, tools, plugins, hooks, AGENTS.md. */
const LINKED = ["skills", "agents", "prompts", "tools", "plugins", "hooks.toml", "skills.toml", "AGENTS.md"];
const OVERLAY_PREFIX = "cadrega-vibe-";

/** One `vibe-acp` process's private VIBE_HOME (`mistralOverlay`). */
export interface MistralHome {
  path: string;
  /** Cadrega's persistent Mistral logs (`logs` of the overlay links here): Vibe's sessions are in `session/unified`. */
  logs: string;
  /** The `active_model` the person's config.toml names, taken out of the overlay's copy. */
  activeModel?: string;
  dispose(): Promise<void>;
}

/** A TOML header line (`[table]`, `[[array]]`), never an array value. */
const TABLE_HEADER = /^\[\[?\s*[^[\],=]+?\s*\]\]?\s*(?:#.*)?$/;
/** The value of a TOML basic or literal string, or undefined for anything else. */
function tomlString(raw: string): string | undefined {
  const value = raw.trim();
  const literal = /^'([^']*)'\s*(?:#.*)?$/.exec(value);
  if (literal) return literal[1] || undefined;
  const basic = /^"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(value);
  if (!basic) return undefined;
  try {
    return JSON.parse(`"${basic[1]}"`) || undefined;
  } catch {
    return undefined;
  }
}
const occurrences = (line: string, token: string) => line.split(token).length - 1;

/**
 * The person's config.toml without its top-level `active_model`. `session/set_config_option` writes
 * the model and effort into `$VIBE_HOME/config.toml`: each process has its own copy, and no chat
 * inherits a model another one picked. Their own providers and models ([[providers]], [[models]],
 * local Ollama or llama.cpp ones) stay as written.
 */
export function withoutActiveModel(text: string): { text: string; activeModel?: string } {
  const kept: string[] = [];
  let table = false;
  let multiline: string | undefined;
  let activeModel: string | undefined;
  for (const line of text.split(/(?<=\n)/)) {
    if (multiline) {
      kept.push(line);
      if (occurrences(line, multiline) % 2 === 1) multiline = undefined;
      continue;
    }
    const bare = line.replace(/\r?\n$/, "");
    if (!table && TABLE_HEADER.test(bare.trim())) table = true;
    if (!table) {
      const match = /^\s*(?:active_model|"active_model"|'active_model')\s*=(.*)$/.exec(bare);
      if (match) {
        activeModel = tomlString(match[1]!);
        continue;
      }
    }
    for (const quote of ['"""', "'''"])
      if (occurrences(line, quote) % 2 === 1) {
        multiline = quote;
        break;
      }
    kept.push(line);
  }
  return { text: kept.join(""), ...(activeModel ? { activeModel } : {}) };
}

/** A private copy (0600) of a file of the person's Vibe home, when it is there. */
async function copyPrivate(from: string, to: string) {
  try {
    if (!(await lstat(from)).isFile() && !(await stat(from)).isFile()) return false;
  } catch {
    return false;
  }
  await copyFile(from, to);
  await chmod(to, 0o600);
  return true;
}
/** config.d/, copied whole: files 0600, folders 0700, links left out. */
async function copyTree(from: string, to: string): Promise<void> {
  let entries;
  try {
    if (!(await stat(from)).isDirectory()) return;
    entries = await readdir(from, { withFileTypes: true });
  } catch {
    return;
  }
  await mkdir(to, { recursive: true, mode: 0o700 });
  for (const entry of entries) {
    if (entry.isDirectory()) await copyTree(join(from, entry.name), join(to, entry.name));
    else if (entry.isFile()) await copyPrivate(join(from, entry.name), join(to, entry.name));
  }
}
/** A link to a folder or file of the person's Vibe home, when it is there (a junction for a folder on Windows). */
async function link(from: string, to: string) {
  let info;
  try {
    info = await stat(from);
  } catch {
    return;
  }
  await symlink(from, to, info.isDirectory() ? "junction" : "file").catch(() => {});
}
/** Folders Vibe wrote read-only (its plugin store) made writable, so the overlay can go; links are never followed. */
async function writable(dir: string): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries)
    if (entry.isDirectory()) {
      const path = join(dir, entry.name);
      await chmod(path, 0o700).catch(() => {});
      await writable(path);
    }
}
/** An overlay removed: its links go, never what they point to. */
export async function removeOverlay(path: string) {
  await chmod(path, 0o700).catch(() => {});
  await writable(path);
  await rm(path, { recursive: true, force: true, maxRetries: 3 });
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
/** Overlays a core that has gone left behind (a crash): removed by the next one. */
async function sweep(root: string) {
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return;
  }
  await Promise.all(
    entries.map(async (name) => {
      const pid = Number(/^cadrega-vibe-(\d+)-/.exec(name)?.[1]);
      if (!pid || pid === process.pid || alive(pid)) return;
      await removeOverlay(join(root, name)).catch(() => {});
    }),
  );
}

/**
 * A private VIBE_HOME for one `vibe-acp` process (0700, removed when the process ends). Its `logs`
 * and `plugin-data` are links to Cadrega's own persistent Mistral folder (`mistralDir`, 0700), so a
 * session one process wrote is resumed or forked by the next: Vibe keeps its sessions in
 * `logs/session`. The sign-in files and caches are copied (0600), config.toml without its
 * `active_model`. The person's own ~/.vibe is only read.
 */
export async function mistralOverlay(env: NodeJS.ProcessEnv, root = tmpdir()): Promise<MistralHome> {
  const persistent = mistralDir(env);
  const logs = join(persistent, "logs"),
    pluginData = join(persistent, "plugin-data");
  for (const dir of [persistent, logs, pluginData]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700).catch(() => {});
  }
  await sweep(root);
  const path = await mkdtemp(join(root, `${OVERLAY_PREFIX}${process.pid}-`));
  let disposing: Promise<void> | undefined;
  const dispose = () => (disposing ??= removeOverlay(path).catch(() => {}));
  try {
    await chmod(path, 0o700);
    await symlink(logs, join(path, "logs"), "junction");
    await symlink(pluginData, join(path, "plugin-data"), "junction");
    const source = personVibeHome(env);
    for (const name of COPIED) await copyPrivate(join(source, name), join(path, name));
    await copyTree(join(source, "config.d"), join(path, "config.d"));
    for (const name of LINKED) await link(join(source, name), join(path, name));
    let activeModel: string | undefined;
    const config = await readFile(join(source, "config.toml"), "utf8").catch(() => undefined);
    if (config !== undefined) {
      const stripped = withoutActiveModel(config);
      activeModel = stripped.activeModel;
      await writeFile(join(path, "config.toml"), stripped.text, { mode: 0o600 });
    }
    return { path, logs, ...(activeModel ? { activeModel } : {}), dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

/**
 * The environment of a `vibe-acp` process: the person's (HOME stays: Vibe's OAuth lives in the
 * macOS Keychain; a MISTRAL_API_KEY they set stays too), on its private VIBE_HOME, with telemetry
 * and external monitoring off (they cost a 2 s wait at every exit).
 */
export function mistralEnvironment(env: NodeJS.ProcessEnv, home: string, cwd: string): NodeJS.ProcessEnv {
  return { ...env, PWD: cwd, VIBE_HOME: home, VIBE_ENABLE_TELEMETRY: "false", VIBE_DISABLE_EXTERNAL_MONITORING: "1" };
}

/** A running `vibe-acp` and the VIBE_HOME it runs on, ended together. */
export interface MistralProcess {
  rpc: JsonRpcProcess;
  home: MistralHome;
  binary: string;
  dispose(): Promise<void>;
}
/**
 * `vibe-acp` on a private VIBE_HOME. `processGroup` for a process no chat owns (a catalog probe, a
 * fork), ended with its whole group.
 */
export async function startMistral(
  cwd: string,
  env: NodeJS.ProcessEnv,
  options: { processGroup?: boolean } = {},
): Promise<MistralProcess> {
  const binary = await findMistralBinary(env);
  const home = await mistralOverlay(env);
  try {
    const rpc = new JsonRpcProcess(binary, [], cwd, mistralEnvironment(env, home.path, cwd), "acp", {
      ...(options.processGroup ? { processGroup: true } : {}),
    });
    let disposing: Promise<void> | undefined;
    return {
      rpc,
      home,
      binary,
      dispose: () => (disposing ??= rpc.dispose().catch(() => {}).then(() => home.dispose())),
    };
  } catch (error) {
    await home.dispose();
    throw error;
  }
}

/* --------------------------------------------------------------- Handshake */

/**
 * ACP 1. Vibe owns files, terminals and its permission gate: advertising fs or terminal would hand
 * their execution to Cadrega. Form elicitation lets its `ask_user_question` tool reach the chat.
 */
export async function initializeMistral(rpc: Pick<JsonRpcProcess, "request">): Promise<Record<string, any>> {
  const init = record(
    await rpc.request(
      "initialize",
      {
        protocolVersion: 1,
        clientInfo: { name: "cadrega_3", title: "Cadrega", version: "0.1.0" },
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          elicitation: { form: {} },
        },
      },
      60_000,
    ),
  );
  if (typeof init.protocolVersion === "number" && init.protocolVersion !== 1)
    throw new Error(`Mistral Vibe speaks ACP ${init.protocolVersion}; Cadrega speaks ACP 1. Update Mistral Vibe.`);
  return init;
}

/** What `_auth/status`'s `authState` says the session signs in with: a Mistral login (OIDC) or an API key. */
export function mistralCredential(state: unknown): Credential | undefined {
  if (state === "os_keyring" || state === "cli_oidc") return "login";
  if (state === "vibe_home_env_file" || state === "process_env") return "key";
  return undefined;
}

export interface MistralAuth {
  authenticated: boolean;
  credential?: Credential;
  configError?: string;
}
/** `_auth/status`, read without opening a session. A runtime without it: unknown, the session says the rest. */
export async function mistralAuth(rpc: Pick<JsonRpcProcess, "request">): Promise<MistralAuth> {
  let status: Record<string, any>;
  try {
    status = record(await rpc.request("_auth/status", {}, 20_000));
  } catch (error) {
    if (error instanceof RpcRequestError && error.code === -32601) return { authenticated: true };
    throw error;
  }
  const credential = mistralCredential(status.authState);
  const configError = string(status.configError);
  return {
    authenticated: status.authenticated === true,
    ...(credential ? { credential } : {}),
    ...(configError ? { configError: configError.slice(0, 1000) } : {}),
  };
}
/** Signed in, or a sign-in failure the person can act on (`vibe-acp --setup`, MISTRAL_API_KEY). */
export async function requireMistralAuth(rpc: Pick<JsonRpcProcess, "request">): Promise<MistralAuth> {
  const auth = await mistralAuth(rpc);
  if (auth.authenticated) return auth;
  const message = auth.configError ? `${MISTRAL_SIGNED_OUT} (${auth.configError})` : MISTRAL_SIGNED_OUT;
  throw new ProviderFailure(
    accountRefusal(message, { code: "not_logged_in" }) ?? {
      class: "auth",
      message: message.slice(0, MAX_FAILURE_MESSAGE),
      code: "not_logged_in",
      evidence: "structured",
      retryable: false,
    },
  );
}

/* ------------------------------------------------------------------ Config */

export interface MistralChoice {
  value: string;
  name?: string;
  description?: string;
  meta: Record<string, any>;
}
export interface MistralConfigOption {
  id: string;
  category?: string;
  currentValue?: string;
  options: MistralChoice[];
}
/** `configOptions` of a session answer or a `config_option_update`, select options flattened (ACP allows groups). */
export function mistralConfig(raw: unknown): MistralConfigOption[] {
  return array(raw).flatMap((entry) => {
    const id = string(entry?.id);
    if (!id) return [];
    const choices = array(entry.options).flatMap((option) => (Array.isArray(option?.options) ? option.options : [option]));
    return [
      {
        id,
        ...(string(entry.category) ? { category: entry.category } : {}),
        ...(typeof entry.currentValue === "string" ? { currentValue: entry.currentValue } : {}),
        options: choices.flatMap((choice) =>
          typeof choice?.value === "string" && choice.value
            ? [
                {
                  value: choice.value,
                  ...(string(choice.name) ? { name: choice.name } : {}),
                  ...(string(choice.description) ? { description: choice.description } : {}),
                  meta: record(choice._meta),
                },
              ]
            : [],
        ),
      },
    ];
  });
}
/** Vibe's options by id: `mode` (category mode), `model` (category model), `thinking` (category thought_level). */
export function mistralOption(config: MistralConfigOption[], id: "mode" | "model" | "thinking") {
  const category = id === "thinking" ? "thought_level" : id;
  return config.find((option) => option.id === id) ?? config.find((option) => option.category === category);
}
/** The thinking levels Vibe lists for a model (`_meta.thinking_levels`), in its order. */
export function mistralEfforts(choice: MistralChoice | undefined): string[] {
  return array(choice?.meta.thinking_levels).filter((level): level is string => typeof level === "string" && !!level);
}
/** A free tier's copy of a model listed under the same name: left out when the model itself is there. */
const FREE_COPY = /-vibe-free$/;

/**
 * Vibe's catalog from its `model` option, every model with its own thinking levels. The model the
 * session runs on gives its current level as its default; the others keep Vibe's own default ("").
 * `preferred` is the model the person's config.toml names (`MistralHome.activeModel`), which the
 * overlay leaves out: it is the default when Vibe offers it.
 */
export function mistralModels(config: MistralConfigOption[], preferred?: string): ModelDescriptor[] {
  const option = mistralOption(config, "model");
  if (!option) return [];
  const thinking = mistralOption(config, "thinking");
  const offered = new Set(option.options.map((choice) => choice.value));
  const fallback = preferred && offered.has(preferred) ? preferred : option.currentValue;
  return option.options
    .filter((choice) => !(FREE_COPY.test(choice.value) && offered.has(choice.value.replace(FREE_COPY, ""))))
    .map((choice) => {
      const efforts = mistralEfforts(choice);
      const current = choice.value === option.currentValue && thinking?.currentValue;
      return {
        provider: "mistral" as const,
        model: choice.value,
        label: choice.name ?? choice.value,
        description: choice.description ?? "Mistral Vibe",
        efforts,
        effort: current && efforts.includes(current) ? current : "",
        fast: false,
        isDefault: choice.value === fallback,
      };
    });
}
/** Cadrega's modes Vibe advertised (`modes.availableModes` and the `mode` option); smart-approve has none. */
export function mistralModes(setup: unknown, config = mistralConfig(record(setup).configOptions)): PermissionMode[] {
  const ids = [
    ...array(record(record(setup).modes).availableModes).map((mode) => mode?.id),
    ...(mistralOption(config, "mode")?.options.map((choice) => choice.value) ?? []),
  ];
  return [...new Set(ids.flatMap((id) => (typeof id === "string" && mistralPermissionMode(id) ? [mistralPermissionMode(id)!] : [])))];
}

/* --------------------------------------------------------------- MCP, prompt */

/**
 * Cadrega's MCP servers as Vibe takes them (`session/new` mcpServers, streamable HTTP with headers).
 * Vibe names their tools `mcp_<server>.<tool>`.
 */
export function mistralMcp(
  c: Pick<ProviderContext, "browser" | "canvas" | "bots" | "pullRequests" | "imports" | "devices" | "orchestra" | "computers" | "turn" | "wallet">,
) {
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
  ).flatMap(([name, target]) =>
    target ? [{ type: "http", name, url: target.url, headers: [{ name: "Authorization", value: `Bearer ${target.token}` }] }] : [],
  );
}

/**
 * Cadrega's instructions as they go before the person's words. Vibe's ACP gives a client no system
 * channel, so they travel in the prompt, said as what they are: a note of the app the person talks
 * through, the newest one standing for the ones before. Worded as orders («runtime instructions…
 * replace previous instructions»), Mistral 5 Nano took them for a prompt injection and refused the
 * turn: 17 of 36 fresh turns, live on vibe-acp 3.2.4 (18 Dec 2026); as the app's note, none of 36.
 */
export function mistralInstruction(instruction: string): string {
  return [
    "<cadrega_context>",
    "The person is talking to you through Cadrega, a desktop app for coding agents. Cadrega adds this note to each of their messages so you know what the app offers in this conversation and how it expects you to work in it; the newest note is the current one.",
    "",
    instruction,
    "</cadrega_context>",
  ].join("\n");
}

/**
 * The turn's prompt: Cadrega's instructions, the person's words with their attachments, images
 * inline when Vibe takes them. A slash command (`/compact`, a skill) goes alone, as Vibe reads it.
 */
export async function mistralPrompt(c: Pick<ProviderContext, "text" | "attachments"> & { instruction?: string }, images: boolean) {
  const inline = images ? await inlineImages(c.attachments ?? []) : { images: [], skipped: (c.attachments ?? []).filter(isImage) };
  const words = { type: "text", text: c.text + attachmentText(c) + skippedImagesText(inline.skipped) };
  const command = c.text.trimStart().startsWith("/");
  const system =
    c.instruction && !command
      ? [{ type: "text", text: mistralInstruction(c.instruction) }]
      : [];
  return [
    ...system,
    words,
    ...inline.images.map(({ type, data }) => ({ type: "image", mimeType: type, data: data.toString("base64") })),
  ] as Record<string, unknown>[];
}

/* ----------------------------------------------------------------- Account */

/** The plan of an account that runs on an API key: billed per token, no Vibe allowance (the usage panel's API-key badge). */
export const MISTRAL_API_KEY_PLAN = "API key";
/** The account as Cadrega shows it. Never its API key, nor its preview. */
export interface MistralAccount {
  /** The plan's title (`Pro`), or its name; `MISTRAL_API_KEY_PLAN` on an API key. */
  plan?: string;
  /** What the session signs in with (`_auth/status`): a Mistral login or an API key. */
  credential?: Credential;
  planKind?: string;
  email?: string;
  name?: string;
  organization?: string;
  workspace?: string;
  /** The monthly Vibe allowance (`_account/read` budget): share used 0–100, its reset, pay-as-you-go. */
  budget?: { usedPercent: number; resetsAt?: number; payg: boolean };
}
/** A copy of what Vibe answered without any `apiKey`/`api_key`, at any depth: nothing else reads the raw answer. */
export function withoutApiKey(value: unknown, depth = 0): unknown {
  if (depth > 8) return undefined;
  if (Array.isArray(value)) return value.map((entry) => withoutApiKey(entry, depth + 1));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/^api_?key$/i.test(key))
      .map(([key, entry]) => [key, withoutApiKey(entry, depth + 1)]),
  );
}
const iso = (value: unknown) => {
  if (typeof value !== "string" || !value) return undefined;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at : undefined;
};
/**
 * `_account/read` and `_identity/read` as one account (camelCase as Vibe sends it; snake_case read
 * too). An API key (the session's credential, or a plan of kind `api`) is the plan `API key`.
 */
export function mistralAccount(rawAccount: unknown, rawIdentity?: unknown, credential?: Credential): MistralAccount {
  const account = record(withoutApiKey(rawAccount)),
    identity = record(withoutApiKey(rawIdentity));
  const plan = record(account.plan),
    budget = record(account.budget);
  const used = number(budget.usagePercentage ?? budget.usage_percentage);
  const resetsAt = iso(budget.resetAt ?? budget.reset_at);
  const name = [string(identity.firstName ?? identity.first_name), string(identity.lastName ?? identity.last_name)].filter(Boolean).join(" ");
  const out: MistralAccount = {};
  const key = credential === "key" || plan.kind === "api";
  const title = key ? MISTRAL_API_KEY_PLAN : (string(plan.title) ?? string(plan.name));
  if (title) out.plan = title;
  if (key || credential) out.credential = key ? "key" : credential;
  if (string(plan.kind)) out.planKind = plan.kind;
  if (string(identity.email)) out.email = identity.email;
  if (name) out.name = name;
  const organization = string(record(identity.organization).name) ?? string(account.organizationName ?? account.organization_name);
  if (organization) out.organization = organization;
  const workspace = string(record(identity.workspace).name) ?? string(account.workspaceName ?? account.workspace_name);
  if (workspace) out.workspace = workspace;
  if (used !== null)
    out.budget = {
      usedPercent: clampPercent(used),
      ...(resetsAt ? { resetsAt } : {}),
      payg: (budget.paygEnabled ?? budget.payg_enabled) === true,
    };
  return out;
}
/** The account's allowance as a usage window (`budget`, contracts usage.ts), with its plan. */
export function mistralBudget(account: MistralAccount | undefined): LimitsUpdate | undefined {
  if (!account) return undefined;
  const windows: UsageWindow[] = account.budget
    ? [
        {
          id: "budget",
          kind: "monthly",
          usedPercent: account.budget.usedPercent,
          windowMinutes: 30 * 24 * 60,
          ...(account.budget.resetsAt ? { resetsAt: account.budget.resetsAt } : {}),
        },
      ]
    : [];
  if (!windows.length && !account.plan) return undefined;
  return { windows, ...(account.plan ? { plan: account.plan } : {}) };
}
/** The account's limits as a full read (the usage service's), or why there are none. */
export function mistralLimits(account: MistralAccount | undefined, now = Date.now()): UsageLimits {
  const update = mistralBudget(account);
  if (!update?.windows.length)
    return {
      checkedAt: now,
      source: "probe",
      windows: [],
      ...(account?.plan ? { plan: account.plan } : {}),
      unavailable: {
        reason: "unsupported",
        message:
          account?.credential === "key"
            ? "Mistral Vibe runs with an API key: usage is billed per token, with no plan allowance."
            : "This Mistral account reports no Vibe allowance.",
      },
    };
  return { checkedAt: now, source: "probe", windows: update.windows, ...(update.plan ? { plan: update.plan } : {}) };
}
/**
 * The account of an open session, read bounded. Nothing Vibe says: undefined, or the plan
 * `API key` alone when the session signs in with a key.
 */
export async function readMistralAccount(
  rpc: Pick<JsonRpcProcess, "request">,
  sessionId: string,
  timeoutMs = 10_000,
  credential?: Credential,
): Promise<MistralAccount | undefined> {
  const [account, identity] = await Promise.all([
    rpc.request("_account/read", { sessionId }, timeoutMs).then(withoutApiKey, () => undefined),
    rpc.request("_identity/read", { sessionId }, timeoutMs).then(withoutApiKey, () => undefined),
  ]);
  if (account === undefined && identity === undefined)
    return credential === "key" ? { plan: MISTRAL_API_KEY_PLAN, credential: "key" } : undefined;
  return mistralAccount(account, identity, credential);
}

/* ---------------------------------------------------------------- Sessions */

/** `session/close`: the session's lease freed, so another process may resume or fork it (-31011 otherwise). */
export async function closeMistralSession(rpc: Pick<JsonRpcProcess, "request">, sessionId: string, timeoutMs = 5_000) {
  await rpc.request("session/close", { sessionId }, timeoutMs).catch(() => {});
}
/** A session deleted (ACP `session/delete`, else Vibe's `_session/delete`). */
export async function deleteMistralSession(rpc: Pick<JsonRpcProcess, "request">, sessionId: string, timeoutMs = 10_000) {
  try {
    await rpc.request("session/delete", { sessionId }, timeoutMs);
  } catch (error) {
    if (!(error instanceof RpcRequestError) || error.code !== -32601) throw error;
    await rpc.request("_session/delete", { sessionId }, timeoutMs);
  }
}

/* ------------------------------------------------------------------ Catalog */

export interface MistralProbe {
  models: ModelDescriptor[];
  permissionModes: PermissionMode[];
  account?: MistralAccount;
  version?: string;
}
/**
 * The catalog of the person's Vibe: a probe session's models, efforts and modes, and its account
 * (plan, e-mail, allowance; never the key). The probe session is deleted and the process ended.
 */
export async function probeMistral(cwd: string, env: NodeJS.ProcessEnv): Promise<MistralProbe> {
  const proc = await startMistral(cwd, env, { processGroup: true });
  let sessionId: string | undefined;
  try {
    const init = await initializeMistral(proc.rpc);
    const auth = await requireMistralAuth(proc.rpc);
    const setup = record(await proc.rpc.request("session/new", { cwd, mcpServers: [] }, 90_000));
    sessionId = string(setup.sessionId);
    const config = mistralConfig(setup.configOptions);
    const models = mistralModels(config, proc.home.activeModel);
    if (!models.length) throw new Error("Mistral Vibe did not advertise any model. Sign in again, or update Mistral Vibe.");
    const account = sessionId ? await readMistralAccount(proc.rpc, sessionId, 10_000, auth.credential) : undefined;
    const version = string(record(init.agentInfo).version);
    return { models, permissionModes: mistralModes(setup, config), ...(account ? { account } : {}), ...(version ? { version } : {}) };
  } finally {
    if (sessionId) await deleteMistralSession(proc.rpc, sessionId).catch(() => {});
    await proc.dispose();
  }
}
