import { personEnvironment } from "../../shared/src/person-environment";
import { access, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { constants } from "node:fs";
import type {
  ModelDescriptor,
  PermissionMode,
  PermissionOption,
  Question,
  Answers,
} from "@cadrega/contracts";
import { answerValues, TURN_SERVER } from "@cadrega/contracts";
import { EFFORT_ORDER } from "../../shared/src/efforts";
import { JsonRpcProcess, RpcRequestError } from "./json-rpc";
import {
  ANTIGRAVITY_TOKEN_FILENAME,
  resolveAntigravityRuntime,
} from "./antigravity-runtime";
import { inlineImages, skippedImagesText, isImage } from "./images";
import { attachmentText } from "./input";
import type { ProviderContext } from "./types";
import { ORCHESTRA_SERVER } from "./orchestra-tools";
import { COMPUTERS_SERVER } from "./computers-tools";

export const antigravityRecord = (value: unknown): Record<string, any> =>
  value && typeof value === "object" && !Array.isArray(value) ? value : {};
const rows = (value: unknown): Record<string, any>[] =>
  Array.isArray(value) ? value.map(antigravityRecord) : [];
const nonempty = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;
const launches = new WeakMap<
  JsonRpcProcess,
  { env: NodeJS.ProcessEnv; profile?: string }
>();
const SIGN_IN = "Sign in to Antigravity from Settings before continuing.";
const AUTH_LINE = "Open the following link to authenticate the ACP server: ";

/** The profile a launch runs on: the agy CLI's `--gemini-dir`, else the GEMINI_HOME it is given. */
function launchProfile(launch: { args: string[]; env: NodeJS.ProcessEnv }) {
  for (const [index, arg] of launch.args.entries()) {
    if (arg === "--gemini-dir") return nonempty(launch.args[index + 1]);
    if (arg.startsWith("--gemini-dir=")) return nonempty(arg.slice(13));
  }
  return nonempty(launch.env.GEMINI_HOME);
}

/** An owned official ACP process, never the globally shared `agy` print runtime. */
export async function antigravityProcess(
  cwd: string,
  env: NodeJS.ProcessEnv = personEnvironment(),
) {
  const launch = await resolveAntigravityRuntime(env);
  let rpc: JsonRpcProcess;
  try {
    rpc = new JsonRpcProcess(
      launch.binary,
      launch.args,
      cwd,
      { ...launch.env, PWD: cwd },
      "acp",
      {
        processGroup: true,
        diagnosticLine: (line) => {
          if (!line.startsWith(AUTH_LINE)) return false;
          // An expired cache can ask for interactive OAuth. Only explicit Settings
          // login may handle the callback URL; ordinary turns stop here.
          throw new Error(SIGN_IN);
        },
      },
    );
  } catch (error) {
    await launch.release();
    throw error;
  }
  launches.set(rpc, { env: launch.env, profile: launchProfile(launch) });
  const dispose = rpc.dispose.bind(rpc);
  let release: Promise<void> | undefined;
  rpc.dispose = async () => {
    try {
      await dispose();
    } finally {
      await (release ??= launch.release());
    }
  };
  return rpc;
}

/** No prompt, authentication, model request or session is created by initialization. */
export async function initializeAntigravity(rpc: JsonRpcProcess) {
  return rpc.request(
    "initialize",
    {
      protocolVersion: 2,
      clientInfo: { name: "cadrega_3", version: "0.1.0" },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    },
    30_000,
  );
}

export async function authenticateAntigravity(
  rpc: JsonRpcProcess,
  initialized: unknown,
) {
  const launch = launches.get(rpc);
  const env = launch?.env ?? personEnvironment();
  const method = env.CADREGA_ANTIGRAVITY_AUTH_METHOD ?? "oauth-personal";
  const methods = rows(antigravityRecord(initialized).authMethods);
  if (!methods.some((entry) => entry.id === method))
    throw new Error(
      `Antigravity does not support the configured authentication method: ${method}`,
    );
  if (method === "oauth-personal" || method === "oauth-business") {
    const profile = launch?.profile ?? nonempty(env.GEMINI_HOME);
    if (!profile)
      throw new Error(
        "Antigravity needs its isolated Cadrega profile. Open Settings to configure it.",
      );
    try {
      await access(
        join(profile, "antigravity-acp", ANTIGRAVITY_TOKEN_FILENAME),
        constants.R_OK,
      );
    } catch {
      throw new Error(SIGN_IN);
    }
  }
  try {
    await rpc.request("authenticate", { methodId: method }, 30_000);
  } catch (error) {
    // Antigravity's own answer keeps its code and data, so what it needs is read from them
    // (antigravity.ts `antigravityFailure`); a local failure (a timeout, a closed process) needs nothing.
    if (error instanceof RpcRequestError) throw new RpcRequestError(error.code, SIGN_IN, error.data);
    throw new Error(SIGN_IN);
  }
}

export interface AntigravityConfigOption {
  id: string;
  category?: string;
  type: string;
  currentValue?: unknown;
  options?: unknown;
}
export function antigravityOptions(option: unknown) {
  return rows(antigravityRecord(option).options).flatMap((entry) =>
    typeof entry.value === "string"
      ? [entry]
      : rows(entry.options).filter((child) => typeof child.value === "string"),
  );
}
export function antigravityConfig(setup: unknown): AntigravityConfigOption[] {
  return rows(antigravityRecord(setup).configOptions).filter(
    (option) =>
      typeof option.id === "string" && typeof option.type === "string",
  ) as AntigravityConfigOption[];
}
export function antigravityModelOption(config: AntigravityConfigOption[]) {
  return config.find(
    (option) =>
      option.type === "select" &&
      (option.category === "model" || option.id === "model"),
  );
}
export function antigravityEffortOption(config: AntigravityConfigOption[]) {
  return config.find(
    (option) =>
      option.type === "select" &&
      (option.category === "thought_level" ||
        ["reasoning_effort", "effort", "thinking_level"].includes(option.id)),
  );
}
export function antigravityModels(setup: unknown): ModelDescriptor[] {
  const value = antigravityRecord(setup),
    config = antigravityConfig(value);
  const model = antigravityModelOption(config),
    effort = antigravityEffortOption(config);
  const levels = effort
    ? antigravityOptions(effort).map((entry) => entry.value as string)
    : [];
  const current =
    model?.currentValue ?? antigravityRecord(value.models).currentModelId;
  const listed: Record<string, any>[] = model
    ? antigravityOptions(model)
    : rows(antigravityRecord(value.models).availableModels).flatMap((entry) =>
        typeof entry.modelId === "string"
          ? [{ ...entry, value: entry.modelId }]
          : [],
      );
  const own = model && levels.length ? antigravityOwnLevels(value, listed, levels, current) : undefined;
  const seen = new Set<string>();
  return listed.flatMap((entry) => {
    const id = nonempty(entry.value);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const efforts = own?.get(id) ?? levels;
    return [
      {
        provider: "antigravity" as const,
        model: id,
        label: nonempty(entry.name) ?? nonempty(entry.label) ?? id,
        description: nonempty(entry.description) ?? "Google Antigravity",
        efforts,
        effort:
          typeof effort?.currentValue === "string" &&
          efforts.includes(effort.currentValue)
            ? effort.currentValue
            : "",
        fast: false,
        isDefault: id === current,
      },
    ];
  });
}
/**
 * Each model's own thinking levels. The level option a session shows describes its current model
 * only (Gemini 3.8 Flash: low, medium, high), while `models.availableModels` names every model at
 * every level it has (`gemini-4-neon-xhigh`). A model named there keeps the levels it is named
 * with, and one named there only by its bare id has none. A word after a model's id is a level
 * when the option shows it or Cadrega knows it by name (EFFORT_ORDER): `flash-lite` beside `flash`
 * is another model, never a level. Levels read from the least to the most (the pickers take the
 * last for the highest); a word only the option knows stays where the option has it. Nothing is
 * taken from that list unless it gives the session's current model exactly the levels its option
 * shows; then every model has the option's, as before.
 */
function antigravityOwnLevels(
  setup: Record<string, any>,
  listed: Record<string, any>[],
  levels: string[],
  current: unknown,
) {
  const models = new Set(listed.flatMap((entry) => nonempty(entry.value) ?? []));
  const named = rows(antigravityRecord(setup.models).availableModels).flatMap((entry) => nonempty(entry.modelId) ?? []);
  const rank = (level: string) => EFFORT_ORDER.indexOf(level);
  const ordered = (found: Set<string>) => {
    const all = [...levels.filter((level) => found.has(level)), ...[...found].filter((level) => !levels.includes(level)).sort((a, b) => rank(a) - rank(b))];
    return all.every((level) => rank(level) !== -1) ? all.sort((a, b) => rank(a) - rank(b)) : all;
  };
  const own = new Map<string, string[]>();
  for (const id of models) {
    const found = new Set<string>();
    for (const name of named) {
      const level = name.startsWith(`${id}-`) ? name.slice(id.length + 1) : "";
      if (level && !models.has(name) && (levels.includes(level) || rank(level) !== -1)) found.add(level);
    }
    if (found.size || named.includes(id)) own.set(id, ordered(found));
  }
  const mine = typeof current === "string" ? own.get(current) : undefined;
  const shown = ordered(new Set(levels));
  return mine && mine.length === shown.length && mine.every((level, index) => level === shown[index]) ? own : undefined;
}
/**
 * Each Cadrega mode's native modes, the first one advertised wins. The agy CLI (1.5.x) offers
 * default, accept-edits, auto and plan; the registry runtime offered default, auto_edit and yolo.
 * The CLI has no yolo: full access stays in `default` and Cadrega allows each request itself
 * (antigravity.ts `permission`), as T3 Code does (`antigravityCliSessionMode`), so a change of
 * mode needs no restart.
 */
const MODES: Partial<Record<PermissionMode, string[]>> = {
  ask: ["default"],
  acceptEdits: ["accept-edits", "auto_edit"],
  fullAccess: ["yolo", "default"],
};
/** The native mode for a Cadrega mode, among those the session advertises. */
export function antigravityMode(mode: PermissionMode, native: string[]) {
  const choices = MODES[mode];
  if (!choices)
    throw new Error(`Antigravity does not support permission mode: ${mode}`);
  return choices.find((choice) => native.includes(choice));
}
export function antigravityNativeModes(setup: unknown) {
  const value = antigravityRecord(setup),
    config = antigravityConfig(value);
  const option = config.find(
    (entry) =>
      entry.type === "select" &&
      (entry.category === "mode" || entry.id === "mode"),
  );
  return option
    ? antigravityOptions(option).map((entry) => entry.value as string)
    : rows(antigravityRecord(value.modes).availableModes).flatMap((entry) =>
        typeof entry.id === "string" ? [entry.id] : [],
      );
}
export function antigravityPermissionModes(setup: unknown): PermissionMode[] {
  const native = antigravityNativeModes(setup);
  return (["ask", "acceptEdits", "fullAccess"] as const).filter(
    (mode) => antigravityMode(mode, native) !== undefined,
  );
}

/** The Go agy CLI (`agy acp`) names itself so; the registry's Python runtime says `antigravity-acp`. */
const AGY_CLI = "Antigravity ACP Server";
/** The first agy CLI release that takes a prompt sent while another runs into that turn. */
const STEERING_RELEASE = [1, 5, 0] as const;
export function antigravityIsCli(initialized: unknown) {
  return (
    antigravityRecord(antigravityRecord(initialized).agentInfo).name === AGY_CLI
  );
}
/** `major.minor.patch` and nothing before it; a suffix after it (`-rc.1`) does not count. */
export function antigravityVersionAtLeast(
  version: unknown,
  minimum: readonly [number, number, number],
) {
  const match =
    typeof version === "string"
      ? /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
      : null;
  if (!match) return false;
  for (let index = 0; index < 3; index++) {
    const difference = Number(match[index + 1]) - minimum[index]!;
    if (difference) return difference > 0;
  }
  return true;
}
/**
 * Whether a prompt sent during a turn joins it. The agy CLI takes it at the model's next step and
 * answers the earlier prompt at once (end_turn); the registry runtime (1.5.0, 1.5.2) answers it
 * only after the turn and writes a false "Agent connection was lost" into the chat (probed
 * 2026-12-07). No capability says so, hence the runtime's name and release.
 */
export function antigravitySteers(initialized: unknown) {
  return (
    antigravityIsCli(initialized) &&
    antigravityVersionAtLeast(
      antigravityRecord(antigravityRecord(initialized).agentInfo).version,
      STEERING_RELEASE,
    )
  );
}
/**
 * HTTP MCP servers. The registry runtime declares them; agy CLI 1.5.x declares no
 * mcpCapabilities at all, yet connects to HTTP servers given in session/new (probed on 1.5.25).
 */
export function antigravityHttpMcp(initialized: unknown) {
  const http = antigravityRecord(
    antigravityRecord(antigravityRecord(initialized).agentCapabilities)
      .mcpCapabilities,
  ).http;
  return http === true || (http === undefined && antigravityIsCli(initialized));
}

export function antigravityMcp(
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
export async function antigravityPrompt(
  c: Pick<ProviderContext, "text" | "attachments" | "instruction">,
  supportsImages: boolean,
) {
  const inline = supportsImages
    ? await inlineImages(c.attachments ?? [])
    : { images: [], skipped: (c.attachments ?? []).filter(isImage) };
  const words = { type: "text", text: c.text + attachmentText(c) + skippedImagesText(inline.skipped) };
  const system = c.instruction ? [{ type: "text", text: `Cadrega instructions for this turn:\n${c.instruction}` }] : [];
  // ACP slash commands must start the first text block, including on a resumed turn.
  const slash = /^\/(?:plan|goal|compact)(?:\s|$)/.test(c.text);
  return [
    ...(slash ? [words, ...system] : [...system, words]),
    ...inline.images.map(({ type, data }) => ({
      type: "image",
      mimeType: type,
      data: data.toString("base64"),
    })),
  ];
}

/** Antigravity's fixed-choice questions use ACP permission requests too. */
export function antigravityQuestion(params: unknown): Question | undefined {
  const p = antigravityRecord(params),
    call = antigravityRecord(p.toolCall);
  const id = nonempty(call.toolCallId);
  if (!id?.startsWith("interaction_")) return;
  const offered = rows(p.options);
  if (!offered.length || offered.some((entry) => !nonempty(entry.optionId)))
    return;
  const labels = offered.map(
    (entry) => nonempty(entry.name) ?? (entry.optionId as string),
  );
  if (new Set(offered.map((entry) => entry.optionId)).size !== offered.length)
    return;
  // Colliding display names use their native IDs so answers remain unambiguous.
  const options = labels.map((label, index) =>
    labels.filter((other) => other === label).length === 1
      ? label
      : `${label} (${offered[index]!.optionId})`,
  );
  return {
    id,
    question: nonempty(call.title) ?? "Choose an option.",
    options,
    multiSelect: false,
    required: true,
    allowCustomAnswer: false,
  };
}
export function antigravityAnswer(params: unknown, answers: Answers = {}) {
  const question = antigravityQuestion(params);
  if (!question) return;
  const values = answerValues(answers[question.id]);
  if (values.length !== 1) return;
  const index = question.options.indexOf(values[0]!);
  const options = rows(antigravityRecord(params).options);
  const match =
    index >= 0
      ? options[index]
      : options.find((entry) => entry.optionId === values[0]);
  return match
    ? { outcome: { outcome: "selected", optionId: match.optionId } }
    : undefined;
}
export function antigravityApprovalOptions(
  params: unknown,
): PermissionOption[] {
  if (antigravityQuestion(params)) return [];
  return rows(antigravityRecord(params).options).flatMap((entry) => {
    const id = nonempty(entry.optionId);
    if (!id || !["allow_once", "reject_once"].includes(entry.kind)) return [];
    const warning = antigravityRecord(
      antigravityRecord(entry._meta)["agy.security.warning"],
    );
    const description = nonempty(warning.message) ?? nonempty(warning.title);
    return [
      {
        id,
        label: nonempty(entry.name) ?? id,
        allow: entry.kind.startsWith("allow"),
        // ACP's persistent choices do not advertise their storage scope.
        // Grant or reject only this request; never promise a session-only rule.
        scope: "once" as const,
        ...(description ? { description: description.slice(0, 512) } : {}),
      },
    ];
  });
}

/** Remove an owned empty probe only when its native metadata proves the cwd. */
export async function removeAntigravityProbeSession(
  profile: string,
  sessionId: string,
  cwd: string,
): Promise<void> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      sessionId,
    )
  )
    return;
  const base = join(profile, "antigravity-acp", "conversations", sessionId);
  try {
    const metadata = antigravityRecord(
      JSON.parse(await readFile(`${base}.meta`, "utf8")),
    );
    if (
      typeof metadata.cwd !== "string" ||
      resolve(metadata.cwd) !== resolve(cwd)
    )
      return;
    for (const suffix of [".db", ".db-wal", ".db-shm", ".db-journal", ".meta"])
      await rm(`${base}${suffix}`, { force: true });
    await rm(join(profile, "antigravity-acp", "brain", sessionId), {
      recursive: true,
      force: true,
    });
  } catch {
    // Missing or unreadable metadata cannot establish ownership. Cleanup is
    // best effort and must not replace a native failure with a cleanup error.
  }
}

/** Catalog probe creates only its own empty native session and removes it by proven cwd. */
export async function probeAntigravity(
  cwd: string,
  env: NodeJS.ProcessEnv = personEnvironment(),
  signal?: AbortSignal,
): Promise<{ models: ModelDescriptor[]; permissionModes: PermissionMode[] }> {
  const directory = await mkdtemp(
    join(tmpdir(), "cadrega-antigravity-catalog-"),
  );
  let rpc: JsonRpcProcess | undefined, sessionId: string | undefined;
  const abort = () => { void rpc?.dispose().catch(() => {}); };
  try {
    signal?.throwIfAborted();
    // The isolated cwd prevents a workspace's instructions/hooks from becoming
    // active merely because the model picker was opened.
    rpc = await antigravityProcess(directory, env);
    signal?.throwIfAborted();
    signal?.addEventListener("abort", abort, { once: true });
    const initialized = await initializeAntigravity(rpc);
    await authenticateAntigravity(rpc, initialized);
    const setup = await rpc.request(
      "session/new",
      { cwd: directory, mcpServers: [] },
      30_000,
    );
    sessionId = nonempty(setup.sessionId);
    const models = antigravityModels(setup);
    if (!models.length)
      throw new Error(
        "Antigravity did not advertise any available models. Check account access in Settings.",
      );
    return { models, permissionModes: antigravityPermissionModes(setup) };
  } finally {
    signal?.removeEventListener("abort", abort);
    const profile = rpc ? launches.get(rpc)?.profile : undefined;
    try {
      await rpc?.dispose();
    } finally {
      if (profile && sessionId)
        await removeAntigravityProbeSession(
          profile,
          sessionId,
          directory,
        );
      await rm(directory, { recursive: true, force: true });
    }
    void cwd;
  }
}
