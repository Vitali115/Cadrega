import { appendFile, chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Event, PermissionMode, Session } from "@cadrega/contracts";
import type { ProviderContext } from "./types";

const mock = vi.hoisted(() => ({
  rpc: null as any,
  rpcs: [] as any[],
  handlers: {} as Record<string, (params: any, rpc: any) => any>,
  resolvePrompt: null as null | ((value: unknown) => void),
  rejectPrompt: null as null | ((error: unknown) => void),
}));
// The real error class stays: Vibe's border reads it (failure.ts `mistralFailure`).
vi.mock("./json-rpc", async (importOriginal) => {
  const real = await importOriginal<typeof import("./json-rpc")>();
  const MODELS = [
    { value: "mistral-large-4-0", name: "Mistral Large 4", description: "mistral-large-4", _meta: { thinking_levels: ["low", "medium", "high"] } },
    { value: "mistral-5-0-nano", name: "Mistral 5 Nano (Preview)", _meta: { thinking_levels: ["low", "high", "max"] } },
    { value: "zai-glm-5-3-flash", name: "GLM 5.3 Flash (Mistral Hosted)", _meta: { thinking_levels: ["low", "high", "max"] } },
    { value: "zai-glm-5-3-flash-vibe-free", name: "GLM 5.3 Flash (Mistral Hosted)", _meta: { thinking_levels: ["low", "high", "max"] } },
  ];
  const levels = (model: string) => MODELS.find((m) => m.value === model)!._meta.thinking_levels;
  const config = (state: { model: string; thinking: string; mode: string }) => [
    { id: "mode", name: "Session Mode", category: "mode", type: "select", currentValue: state.mode, options: ["ask", "accept-edits", "auto-approve"].map((value) => ({ value, name: value })) },
    { id: "model", name: "Model", category: "model", type: "select", currentValue: state.model, options: MODELS },
    { id: "thinking", name: "Thinking", category: "thought_level", type: "select", currentValue: state.thinking, options: levels(state.model).map((value) => ({ value, name: value })) },
  ];
  const defaults: Record<string, (params: any, rpc: any) => any> = {
    initialize: () => ({
      protocolVersion: 1,
      agentInfo: { name: "@mistralai/mistral-vibe", version: "3.2.4" },
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: true, sse: false },
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        sessionCapabilities: { list: {}, delete: {}, fork: {}, resume: {}, close: {} },
      },
    }),
    "_auth/status": () => ({ authenticated: true, authState: "os_keyring", signOutAvailable: true }),
    "session/new": (_params, rpc) => ({
      sessionId: "native",
      modes: { currentModeId: rpc.state.mode, availableModes: ["ask", "accept-edits", "auto-approve"].map((id) => ({ id, name: id })) },
      configOptions: config(rpc.state),
      _meta: { workspace_trust: { status: "untrusted", details: null } },
    }),
    "session/resume": (_params, rpc) => ({ configOptions: config(rpc.state) }),
    "session/set_config_option": (params, rpc) => {
      if (params.configId === "model") {
        rpc.state.model = params.value;
        rpc.state.thinking = levels(params.value).includes("high") ? "high" : levels(params.value)[0];
      } else if (params.configId === "thinking") {
        if (!levels(rpc.state.model).includes(params.value)) throw new real.RpcRequestError(-32602, "Unsupported thinking level");
        rpc.state.thinking = params.value;
      } else if (params.configId === "mode") rpc.state.mode = params.value;
      return { configOptions: config(rpc.state) };
    },
    "session/prompt": () =>
      new Promise((resolve, reject) => {
        mock.resolvePrompt = resolve;
        mock.rejectPrompt = reject;
      }),
    "_account/read": () => ({
      status: "ready",
      plan: { kind: "chat", name: "INDIVIDUAL", title: "Pro" },
      apiKey: { preview: "sk-SECRET-preview" },
      budget: { usagePercentage: 12.5, resetAt: "2027-01-17T00:00:00+00:00", paygEnabled: false },
      organizationName: "Org",
    }),
    "_identity/read": () => ({ id: "u1", email: "person@test.invalid", firstName: "Ada", lastName: "Byron", workspace: { id: "w", name: "Home" }, organization: { id: "o", name: "Org" } }),
  };
  return {
    ...real,
    JsonRpcProcess: class {
      onMessage: (m: any) => void = () => {};
      onExit: (e: Error) => void = () => {};
      requests: { method: string; params: any; timeout?: number }[] = [];
      sent: any[] = [];
      disposed = false;
      state = { model: "mistral-large-4-0", thinking: "high", mode: "accept-edits" };
      constructor(
        public binary: string,
        public args: string[],
        public cwd: string,
        public env: any,
        public protocol: string,
        public options: any,
      ) {
        mock.rpc = this;
        mock.rpcs.push(this);
      }
      send(message: any) {
        this.sent.push(message);
      }
      async dispose() {
        this.disposed = true;
      }
      async request(method: string, params: any, timeout?: number) {
        this.requests.push({ method, params, timeout });
        const handler = mock.handlers[method] ?? defaults[method];
        return handler ? handler(params, this) : {};
      }
    },
  };
});

import { RpcRequestError } from "./json-rpc";
import { ProviderFailure, mistralFailure, MISTRAL_SESSION_ELSEWHERE } from "./failure";
import { ProviderInterrupted } from "./types";
import {
  findMistralBinary,
  MISTRAL_MISSING,
  mistralAccount,
  mistralBudget,
  mistralConfig,
  mistralInstruction,
  mistralLimits,
  mistralModels,
  mistralModes,
  mistralOverlay,
  mistralPrompt,
  probeMistral,
  withoutActiveModel,
  withoutApiKey,
} from "./mistral-protocol";
import { mistral, mistralAnswers, mistralPermissionOptions, mistralQuestions, mistralSessionLost } from "./mistral";
import { append, assistant, delta, effect, envelope, reasoning, succeeded, turnId, user, writeStore } from "./fixtures/mistral-store";

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
async function until(check: () => boolean, label: string) {
  // Ticks, and two seconds at least: a crowded tmpdir makes the overlay's sweep outlast 400 ticks.
  const start = Date.now();
  for (let i = 0; i < 400 || Date.now() - start < 2_000; i++) {
    if (check()) return;
    await tick();
  }
  throw new Error(`Timed out waiting for ${label}`);
}
let root: string;
let env: Record<string, string>;
let vibeHome: string;
let binary: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "cadrega-mistral-test-"));
  vibeHome = join(root, "home", ".vibe");
  await mkdir(join(vibeHome, "config.d"), { recursive: true });
  await mkdir(join(vibeHome, "skills", "mine"), { recursive: true });
  await writeFile(join(vibeHome, "config.toml"), 'active_model = "mistral-5-0-nano"\ntheme = "auto"\n\n[[models]]\nalias = "local"\nname = "llama"\n');
  await writeFile(join(vibeHome, "auth_mechanism.json"), '{"version":1,"mechanism":"oidc"}');
  await writeFile(join(vibeHome, ".env"), "MISTRAL_API_KEY=from-env-file\n");
  await writeFile(join(vibeHome, "whoami_cache.json"), "{}");
  await writeFile(join(vibeHome, "trusted_folders.toml"), 'trusted = ["/"]\n');
  await writeFile(join(vibeHome, "config.d", "extra.toml"), "x = 1\n");
  binary = join(root, "bin", "vibe-acp");
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(binary, "#!/bin/sh\n", { mode: 0o755 });
  env = { HOME: join(root, "home"), PATH: "/nonexistent", VIBE_HOME: vibeHome, CADREGA_MISTRAL_DIR: join(root, "cadrega-mistral"), CADREGA_MISTRAL_BINARY: binary };
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});
const events: Event[] = [];
function context(extra: Partial<ProviderContext> = {}): ProviderContext {
  return {
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider: "mistral",
    cwd: root,
    model: "",
    text: "hello",
    instruction: "Cadrega instructions",
    permissionMode: "ask",
    session: null,
    env,
    signal: new AbortController().signal,
    emit: (event) => events.push(event),
    approve: async () => ({ allow: true }),
    ...extra,
  };
}
const update = (u: Record<string, unknown>, sessionId = "native") => mock.rpc.onMessage({ method: "session/update", params: { sessionId, update: u } });
const requested = (method: string) => mock.rpc.requests.filter((r: any) => r.method === method);
const prompted = () => until(() => !!mock.resolvePrompt && requested("session/prompt").length > 0, "the prompt");
beforeEach(() => {
  events.length = 0;
  mock.handlers = {};
  mock.rpc = null;
  mock.rpcs = [];
  mock.resolvePrompt = null;
  mock.rejectPrompt = null;
});

/* ----------------------------------------------------------- The command */

it("finds vibe-acp by CADREGA_MISTRAL_BINARY, never falling back when it cannot run, then ~/.local/bin, then PATH", async () => {
  const home = join(root, "lookup-home");
  const local = join(home, ".local", "bin", "vibe-acp");
  await mkdir(join(home, ".local", "bin"), { recursive: true });
  await writeFile(local, "#!/bin/sh\n", { mode: 0o755 });
  const onPath = join(root, "path-bin");
  await mkdir(onPath, { recursive: true });
  await writeFile(join(onPath, "vibe-acp"), "#!/bin/sh\n", { mode: 0o755 });
  const none: string[] = [];
  await expect(findMistralBinary({ HOME: home, CADREGA_MISTRAL_BINARY: join(root, "missing", "vibe-acp") }, "darwin", none)).rejects.toThrow(
    /CADREGA_MISTRAL_BINARY names no executable vibe-acp/,
  );
  await expect(findMistralBinary({ HOME: home, CADREGA_MISTRAL_BINARY: binary }, "darwin", none)).resolves.toBe(binary);
  await expect(findMistralBinary({ HOME: home, PATH: onPath }, "darwin", none)).resolves.toBe(local);
  await expect(findMistralBinary({ HOME: join(root, "nobody"), PATH: onPath }, "darwin", none)).resolves.toBe(join(onPath, "vibe-acp"));
  // A file that is not executable is no command.
  await chmod(join(onPath, "vibe-acp"), 0o644);
  await expect(findMistralBinary({ HOME: join(root, "nobody"), PATH: onPath }, "darwin", none)).rejects.toThrow(MISTRAL_MISSING);
  expect(MISTRAL_MISSING).toContain("curl -LsSf https://mistral.ai/vibe/install.sh | bash");
  expect(MISTRAL_MISSING).toContain("vibe-acp --setup");
});

/* --------------------------------------------------------------- VIBE_HOME */

it("strips only the top-level active_model of config.toml, keeping the person's providers and models", () => {
  const text = [
    "# my config",
    'active_model = "mistral-5-0-nano" # picked in the CLI',
    'theme = "auto"',
    'notes = """',
    'active_model = "inside a string"',
    '"""',
    "[[providers]]",
    'name = "ollama"',
    "[[models]]",
    'active_model = "kept: not top-level"',
    'alias = "llama"',
    "",
  ].join("\n");
  const stripped = withoutActiveModel(text);
  expect(stripped.activeModel).toBe("mistral-5-0-nano");
  expect(stripped.text).not.toContain("picked in the CLI");
  expect(stripped.text).toContain('active_model = "inside a string"');
  expect(stripped.text).toContain('active_model = "kept: not top-level"');
  expect(stripped.text).toContain("[[providers]]");
  expect(withoutActiveModel("theme = 'x'\n")).toEqual({ text: "theme = 'x'\n" });
  expect(withoutActiveModel("active_model = 'literal'\n").activeModel).toBe("literal");
});

it("gives each process a private VIBE_HOME: sign-in copied 0600, sessions shared, the person's ~/.vibe untouched", async () => {
  const before = await readFile(join(vibeHome, "config.toml"), "utf8");
  const overlays = join(root, "overlays");
  await mkdir(overlays, { recursive: true });
  // An overlay a crashed core left (pid 999999 never runs on macOS or Linux): swept.
  await mkdir(join(overlays, "cadrega-vibe-999999-stale"), { recursive: true });
  const home = await mistralOverlay(env, overlays);
  expect(existsSync(join(overlays, "cadrega-vibe-999999-stale"))).toBe(false);
  expect(home.activeModel).toBe("mistral-5-0-nano");
  const files = await readdir(home.path);
  expect(files).toEqual(expect.arrayContaining(["auth_mechanism.json", ".env", "whoami_cache.json", "config.toml", "config.d", "logs", "plugin-data", "skills"]));
  expect(files).not.toContain("trusted_folders.toml");
  expect(files).not.toContain("model_catalog_cache.json");
  if (process.platform !== "win32") {
    expect((await stat(home.path)).mode & 0o777).toBe(0o700);
    expect((await stat(join(home.path, "auth_mechanism.json"))).mode & 0o777).toBe(0o600);
    expect((await stat(join(home.path, "config.d", "extra.toml"))).mode & 0o777).toBe(0o600);
    expect((await stat(join(env.CADREGA_MISTRAL_DIR!, "logs"))).mode & 0o777).toBe(0o700);
    expect((await stat(join(env.CADREGA_MISTRAL_DIR!, "plugin-data"))).mode & 0o777).toBe(0o700);
  }
  expect((await lstat(join(home.path, "logs"))).isSymbolicLink()).toBe(true);
  expect(await readlink(join(home.path, "logs"))).toBe(join(env.CADREGA_MISTRAL_DIR!, "logs"));
  expect(await readlink(join(home.path, "plugin-data"))).toBe(join(env.CADREGA_MISTRAL_DIR!, "plugin-data"));
  expect(await readFile(join(home.path, "config.toml"), "utf8")).not.toContain("active_model");
  expect(await readFile(join(home.path, "config.toml"), "utf8")).toContain("[[models]]");
  // Vibe writes its plugin store read-only: the overlay still goes, and nothing it links to.
  await mkdir(join(home.path, "plugin-staging", "pkg"), { recursive: true });
  await writeFile(join(home.path, "plugin-staging", "pkg", "file"), "x");
  await chmod(join(home.path, "plugin-staging", "pkg"), 0o500);
  await writeFile(join(env.CADREGA_MISTRAL_DIR!, "logs", "kept.log"), "session");
  await home.dispose();
  expect(existsSync(home.path)).toBe(false);
  expect(await readFile(join(env.CADREGA_MISTRAL_DIR!, "logs", "kept.log"), "utf8")).toBe("session");
  expect(existsSync(join(vibeHome, "skills", "mine"))).toBe(true);
  expect(await readFile(join(vibeHome, "config.toml"), "utf8")).toBe(before);
});

/* ------------------------------------------------------- Catalog, account */

it("reads the catalog: thinking levels per model, the free copy left out, the person's model as default, modes", () => {
  const config = mistralConfig([
    { id: "mode", category: "mode", currentValue: "accept-edits", options: [{ value: "ask" }, { value: "accept-edits" }, { value: "auto-approve" }, { value: "smart-approve" }] },
    {
      id: "model",
      category: "model",
      currentValue: "mistral-large-4-0",
      options: [
        { value: "mistral-large-4-0", name: "Mistral Large 4", description: "mistral-large-4", _meta: { thinking_levels: ["low", "medium", "high"] } },
        { value: "mistral-5-0-nano", name: "Mistral 5 Nano (Preview)", _meta: { thinking_levels: ["low", "high", "max"] } },
        { value: "zai-glm-5-3-flash", name: "GLM 5.3 Flash", _meta: { thinking_levels: ["low", "high", "max"] } },
        { value: "zai-glm-5-3-flash-vibe-free", name: "GLM 5.3 Flash", _meta: { thinking_levels: ["low", "high", "max"] } },
        { value: "local-llama", name: "Llama (Ollama)", _meta: { thinking_levels: [] } },
      ],
    },
    { id: "thinking", category: "thought_level", currentValue: "medium", options: [{ value: "low" }, { value: "medium" }, { value: "high" }] },
  ]);
  const models = mistralModels(config, "mistral-5-0-nano");
  expect(models.map((m) => m.model)).toEqual(["mistral-large-4-0", "mistral-5-0-nano", "zai-glm-5-3-flash", "local-llama"]);
  expect(models[0]).toMatchObject({ provider: "mistral", label: "Mistral Large 4", description: "mistral-large-4", efforts: ["low", "medium", "high"], effort: "medium", fast: false, isDefault: false });
  expect(models[1]).toMatchObject({ efforts: ["low", "high", "max"], effort: "", isDefault: true });
  expect(models[3]).toMatchObject({ efforts: [], description: "Mistral Vibe" });
  expect(mistralModels(config, "not-offered").find((m) => m.isDefault)?.model).toBe("mistral-large-4-0");
  expect(mistralModes({ modes: { availableModes: [{ id: "ask" }] } }, config)).toEqual(["ask", "acceptEdits", "fullAccess"]);
});

it("never keeps the API key of the account, and reads plan, e-mail and the allowance as the budget window", () => {
  const raw = {
    status: "ready",
    plan: { kind: "chat", name: "INDIVIDUAL", title: "Pro" },
    apiKey: { preview: "sk-SECRET" },
    nested: { api_key: "SECRET2", keep: 1 },
    budget: { usagePercentage: 42.4, resetAt: "2027-01-17T00:00:00+00:00", paygEnabled: true },
  };
  expect(JSON.stringify(withoutApiKey(raw))).not.toContain("SECRET");
  const account = mistralAccount(raw, { email: "person@test.invalid", firstName: "Ada", lastName: "Byron", organization: { name: "Org" } });
  expect(JSON.stringify(account)).not.toContain("SECRET");
  expect(account).toEqual({
    plan: "Pro",
    planKind: "chat",
    email: "person@test.invalid",
    name: "Ada Byron",
    organization: "Org",
    budget: { usedPercent: 42.4, resetsAt: Date.parse("2027-01-17T00:00:00Z"), payg: true },
  });
  expect(mistralBudget(account)).toEqual({
    plan: "Pro",
    windows: [{ id: "budget", kind: "monthly", usedPercent: 42.4, windowMinutes: 43200, resetsAt: Date.parse("2027-01-17T00:00:00Z") }],
  });
  expect(mistralLimits({ plan: "Free" }, 5)).toMatchObject({ checkedAt: 5, windows: [], plan: "Free", unavailable: { reason: "unsupported" } });
});

it("names an account that runs on an API key with the plan «API key», whether Vibe says it or only the sign-in does", async () => {
  // The renderer reads /^api[\s_-]?key$/i as its API-key badge («Chiave API · Mistral», «A consumo»).
  expect(mistralAccount({ status: "ready", plan: { kind: "api", name: "SCALE" } })).toMatchObject({ plan: "API key", credential: "key" });
  expect(mistralAccount({ status: "ready", plan: { kind: "chat", title: "Pro" } }, undefined, "key")).toMatchObject({ plan: "API key", credential: "key" });
  expect(mistralAccount({ plan: { kind: "chat", title: "Pro" } }, undefined, "login")).toMatchObject({ plan: "Pro", credential: "login" });
  expect(mistralLimits({ plan: "API key", credential: "key" }, 7)).toEqual({
    checkedAt: 7,
    source: "probe",
    windows: [],
    plan: "API key",
    unavailable: { reason: "unsupported", message: "Mistral Vibe runs with an API key: usage is billed per token, with no plan allowance." },
  });
  expect(mistralBudget({ plan: "API key", credential: "key" })).toEqual({ windows: [], plan: "API key" });
  // A key Vibe cannot read an account for: the sign-in alone says it.
  mock.handlers["_auth/status"] = () => ({ authenticated: true, authState: "process_env" });
  mock.handlers["_account/read"] = () => {
    throw new RpcRequestError(-32602, "No account for an API key");
  };
  mock.handlers["_identity/read"] = () => {
    throw new RpcRequestError(-32602, "No identity for an API key");
  };
  const probe = await probeMistral(root, env);
  expect(probe.account).toEqual({ plan: "API key", credential: "key" });
  const usage = vi.fn();
  const run = mistral(context({ usage }));
  await prompted();
  mock.resolvePrompt!({ stopReason: "end_turn" });
  await run;
  expect(usage).toHaveBeenCalledWith({ windows: [], plan: "API key" });
});

it("probes the catalog in a session it deletes, with the account but never its key, and ends the process", async () => {
  const probe = await probeMistral(root, env);
  expect(probe.models.map((m) => m.model)).toEqual(["mistral-large-4-0", "mistral-5-0-nano", "zai-glm-5-3-flash"]);
  // The person's own model (config.toml) is the default, though the overlay leaves it out.
  expect(probe.models.find((m) => m.isDefault)?.model).toBe("mistral-5-0-nano");
  expect(probe.permissionModes).toEqual(["ask", "acceptEdits", "fullAccess"]);
  expect(probe.account).toMatchObject({ plan: "Pro", email: "person@test.invalid", budget: { usedPercent: 12.5 } });
  expect(JSON.stringify(probe)).not.toContain("SECRET");
  expect(probe.version).toBe("3.2.4");
  expect(mock.rpc.requests.map((r: any) => r.method)).toEqual(["initialize", "_auth/status", "session/new", "_account/read", "_identity/read", "session/delete"]);
  expect(requested("session/delete")[0].params).toEqual({ sessionId: "native" });
  expect(requested("initialize")[0].params).toEqual({
    protocolVersion: 1,
    clientInfo: { name: "cadrega_3", title: "Cadrega", version: "0.1.0" },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} } },
  });
  expect(mock.rpc.options).toEqual({ processGroup: true });
  expect(mock.rpc.disposed).toBe(true);
  expect(existsSync(mock.rpc.env.VIBE_HOME)).toBe(false);
});

it("says a signed-out Vibe as a sign-in the person can do, without breaking the catalog's other providers", async () => {
  mock.handlers["_auth/status"] = () => ({ authenticated: false, authState: "signed_out", configError: null });
  const error = await probeMistral(root, env).catch((e) => e);
  expect(error).toBeInstanceOf(ProviderFailure);
  expect(error.failure).toMatchObject({ class: "auth", need: "signin", code: "not_logged_in" });
  expect(error.message).toContain("vibe-acp --setup");
  expect(mock.rpc.disposed).toBe(true);
});

/* --------------------------------------------------------------- Failures */

it("classifies Vibe's refusals by code and data: sign-in, allowance with its reset, throttling, context, -31011", () => {
  const at = Date.parse("2027-01-10T00:00:00Z");
  expect(mistralFailure(new RpcRequestError(-32000, "Sign in to Mistral to continue."), "login")).toMatchObject({ class: "auth", need: "signin" });
  expect(mistralFailure(new RpcRequestError(-32000, "Missing API key for mistral provider."), "key")).toMatchObject({ class: "auth", need: "key" });
  expect(
    mistralFailure(new RpcRequestError(-31001, "You're out of Vibe allowance.", { reason: "usage_limit", resetAt: "2027-01-17T00:00:00+00:00" }), "login", at),
  ).toEqual({
    class: "usage_limit",
    code: "usage_limit",
    message: "You're out of Vibe allowance.",
    resetAt: Date.parse("2027-01-17T00:00:00Z"),
    windows: ["budget"],
    evidence: "structured",
    retryable: false,
  });
  expect(mistralFailure(new RpcRequestError(-31001, "Rate limit exceeded.", { provider: "mistral" }))).toMatchObject({ class: "rate_limit", retryable: true });
  expect(mistralFailure(new RpcRequestError(-31004, "Context too long"))).toMatchObject({ class: "context_limit" });
  expect(mistralFailure(new RpcRequestError(-31011, "This session is open in another Vibe window."))).toMatchObject({
    class: "provider",
    code: "session_open_elsewhere",
    message: MISTRAL_SESSION_ELSEWHERE,
    retryable: false,
  });
  expect(mistralFailure(new RpcRequestError(-32602, "Cannot find user entry"))).toMatchObject({ class: "provider", code: "invalid_params" });
  expect(mistralFailure(new Error("local"))).toBeUndefined();
  expect(mistralSessionLost(new RpcRequestError(-32602, "Session not found: gone", { session_id: "gone" }), "session/resume")).toEqual({
    reason: "not_found",
    method: "session/resume",
    said: "Session not found: gone",
  });
  expect(mistralSessionLost(new RpcRequestError(-31011, "open elsewhere"), "session/resume")).toBeUndefined();
  expect(mistralSessionLost(new RpcRequestError(-32602, "Session not found: x"), "session/prompt")).toBeUndefined();
});

/* ------------------------------------------------- Permissions, questions */

it("maps all eight Vibe permission answers to Cadrega's options, scoped as Vibe grants them", () => {
  const raw = [
    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
    { optionId: "allow_always", name: "Allow for remainder of this session", kind: "allow_always" },
    { optionId: "allow_session_exact", name: "Allow /w/a.ts for this session", kind: "allow_always" },
    { optionId: "allow_session_directory_recursive", name: "Allow /w/** for this session", kind: "allow_always" },
    { optionId: "allow_always_permanent", name: "Always allow", kind: "allow_always" },
    { optionId: "allow_permanent_exact", name: "Always allow /w/a.ts", kind: "allow_always" },
    { optionId: "allow_permanent_directory_recursive", name: "Always allow /w/**", kind: "allow_always" },
    { optionId: "reject_once", name: "Deny", kind: "reject_once" },
  ];
  const { options, native } = mistralPermissionOptions(raw);
  expect(options.map((o) => [o.id, o.allow, o.scope])).toEqual([
    ["deny", false, "once"],
    ["once", true, "once"],
    ["session", true, "session"],
    ["session:exact", true, "session"],
    ["session:directory", true, "session"],
    ["always", true, "persistent"],
    ["always:exact", true, "persistent"],
    ["always:directory", true, "persistent"],
  ]);
  expect(options.find((o) => o.id === "session:directory")?.label).toBe("Allow /w/** for this session");
  expect(native.get("deny")).toBe("reject_once");
  expect(native.get("always:directory")).toBe("allow_permanent_directory_recursive");
  expect(native.size).toBe(8);
});

it("reads Vibe's question form as Cadrega's questions, and answers every field it requires", () => {
  const schema = {
    properties: {
      q0: { type: "string", title: "Database", description: "Which database?\n\nWe need persistence.", oneOf: [{ const: "Postgres", title: "Postgres (Recommended)" }, { const: "SQLite", title: "SQLite" }] },
      q1: { type: "array", title: "Targets", description: "Which targets?", items: { anyOf: [{ const: "macOS", title: "macOS" }, { const: "Linux", title: "Linux" }] } },
    },
    required: ["q0", "q1"],
  };
  const questions = mistralQuestions(schema);
  expect(questions).toEqual([
    { id: "q0", question: "Which database?\n\nWe need persistence.", options: ["Postgres", "SQLite"], descriptions: { Postgres: "Consigliata" }, multiSelect: false, required: true },
    { id: "q1", question: "Which targets?", options: ["macOS", "Linux"], multiSelect: true, required: true },
  ]);
  expect(mistralAnswers(questions, { q0: "Postgres", q1: ["macOS", "Linux"] })).toEqual({ q0: "Postgres", q1: ["macOS", "Linux"] });
  expect(mistralAnswers(questions, { q0: "My own" })).toEqual({ q0: "My own", q1: ["(no answer)"] });
  expect(mistralAnswers(questions, {})).toBeUndefined();
});

/* ------------------------------------------------------------------ Turns */

it("starts a session on its own VIBE_HOME, sets model, thinking and mode explicitly, streams, checkpoints and closes it", async () => {
  const usage = vi.fn();
  const run = mistral(
    context({
      model: "mistral-5-0-nano",
      effort: "max",
      permissionMode: "ask",
      canvas: { url: "http://127.0.0.1:9/canvas", token: "canvas-token" },
      turn: { url: "http://127.0.0.1:9/turn", token: "turn-token" },
      wallet: { token: "wallet-token", servers: [{ name: "wallet_vercel", label: "Vercel", url: "http://127.0.0.1:9/wallet/vercel" }] },
      usage,
    }),
  );
  await prompted();
  const rpc = mock.rpc;
  expect(rpc.binary).toBe(binary);
  expect(rpc.args).toEqual([]);
  expect(rpc.protocol).toBe("acp");
  expect(rpc.env).toMatchObject({ HOME: env.HOME, VIBE_ENABLE_TELEMETRY: "false", VIBE_DISABLE_EXTERNAL_MONITORING: "1", PWD: root });
  const overlay: string = rpc.env.VIBE_HOME;
  expect(overlay).not.toBe(vibeHome);
  expect(await readFile(join(overlay, "config.toml"), "utf8")).not.toContain("active_model");
  expect(rpc.requests.map((r: any) => r.method)).toEqual([
    "initialize",
    "_auth/status",
    "session/new",
    "session/set_config_option",
    "session/set_config_option",
    "session/set_config_option",
    "session/prompt",
  ]);
  const setup = requested("session/new")[0].params;
  expect(setup.cwd).toBe(root);
  expect(setup.mcpServers.map((s: any) => s.name)).toEqual(["cadrega_canvas", "cadrega_turn", "wallet_vercel"]);
  expect(setup.mcpServers[0]).toEqual({
    type: "http",
    name: "cadrega_canvas",
    url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/canvas$/),
    headers: [{ name: "Authorization", value: expect.stringMatching(/^Bearer /) }],
  });
  // The bridge holds the core's tokens: the native process never sees them. The Wallet's own token goes as is.
  expect(JSON.stringify(setup.mcpServers)).not.toContain("canvas-token");
  expect(JSON.stringify(setup.mcpServers)).not.toContain("turn-token");
  expect(setup.mcpServers[2]).toMatchObject({ url: "http://127.0.0.1:9/wallet/vercel", headers: [{ name: "Authorization", value: "Bearer wallet-token" }] });
  expect(requested("session/set_config_option").map((r: any) => [r.params.configId, r.params.value])).toEqual([
    ["model", "mistral-5-0-nano"],
    ["thinking", "max"],
    ["mode", "ask"],
  ]);
  const prompt = requested("session/prompt")[0];
  expect(prompt.timeout).toBe(0);
  expect(prompt.params.prompt[0]).toEqual({ type: "text", text: mistralInstruction("Cadrega instructions") });
  expect(prompt.params.prompt[1]).toEqual({ type: "text", text: "hello" });
  update({ sessionUpdate: "usage_update", used: 2000, size: 400000, _meta: { totalTokens: 2000 } });
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." }, messageId: "assistant-abc" });
  mock.resolvePrompt!({ stopReason: "end_turn", usage: { totalTokens: 2100, inputTokens: 2000, outputTokens: 100 } });
  await run;
  const natives = events.filter((e): e is Extract<Event, { type: "turn.native" }> => e.type === "turn.native");
  expect(natives.at(-1)?.checkpoint).toEqual({ kind: "mistral-assistant", id: "assistant-abc" });
  expect(events.find((e) => e.type === "session")).toMatchObject({ provider: "mistral", nativeId: "native", model: "mistral-5-0-nano" });
  expect(events.some((e) => e.type === "context.updated" && e.observation.method === "mistral-context-usage" && e.observation.capacity === 400000)).toBe(true);
  expect(usage).toHaveBeenCalledWith({ plan: "Pro", windows: [expect.objectContaining({ id: "budget", usedPercent: 12.5 })] });
  expect(JSON.stringify(usage.mock.calls)).not.toContain("SECRET");
  // Closed before the process ends: the next process resumes it without -31011.
  const methods = rpc.requests.map((r: any) => r.method);
  expect(methods.at(-1)).toBe("session/close");
  expect(requested("session/close")[0].params).toEqual({ sessionId: "native" });
  expect(rpc.disposed).toBe(true);
  expect(existsSync(overlay)).toBe(false);
});

it("resumes a session without replay, and a session Vibe no longer has goes on, with the core's word, in a new one", async () => {
  let resumed = 0;
  mock.handlers["session/resume"] = (params) => {
    resumed++;
    if (params.sessionId === "gone") throw new RpcRequestError(-32602, "Session not found: gone", { session_id: "gone" });
    return { configOptions: [] };
  };
  const lost = vi.fn(() => ({ instruction: "Fresh instructions" }));
  const run = mistral(context({ session: { nativeId: "gone" } as Session, sessionLost: lost }));
  await prompted();
  expect(resumed).toBe(1);
  expect(lost).toHaveBeenCalledWith({ reason: "not_found", method: "session/resume", said: "Session not found: gone" });
  expect(requested("session/new")).toHaveLength(1);
  expect(requested("session/prompt")[0].params.prompt[0].text).toContain("Fresh instructions");
  // A new or resumed session opens on accept-edits: the chat's mode is set all the same.
  expect(requested("session/set_config_option").map((r: any) => [r.params.configId, r.params.value])).toEqual([
    ["model", "mistral-5-0-nano"],
    ["mode", "ask"],
  ]);
  mock.resolvePrompt!({ stopReason: "end_turn" });
  await run;
});

it("says a session another process holds (-31011) plainly, without asking to replace it", async () => {
  mock.handlers["session/resume"] = () => {
    throw new RpcRequestError(-31011, "This session is open in another Vibe window. Close it there, then try again.", { session_id: "held" });
  };
  const lost = vi.fn();
  const error = await mistral(context({ session: { nativeId: "held" } as Session, sessionLost: lost })).catch((e) => e);
  expect(error).toBeInstanceOf(ProviderFailure);
  expect(error.failure).toMatchObject({ class: "provider", code: "session_open_elsewhere" });
  expect(lost).not.toHaveBeenCalled();
  expect(mock.rpc.disposed).toBe(true);
});

it("asks the person for Vibe's permissions with its scoped answers, and answers its questions from the chat", async () => {
  const approvals: any[] = [];
  const run = mistral(
    context({
      approve: async (request) => {
        approvals.push(request);
        if (request.questions) return { allow: true, answers: { q0: "Postgres" } };
        return { allow: true, optionId: "session:directory" };
      },
    }),
  );
  await prompted();
  update({
    sessionUpdate: "tool_call",
    toolCallId: "call-1",
    title: "Write /w/a.ts",
    kind: "edit",
    status: "pending",
    rawInput: { file_path: "/w/a.ts", content: "x" },
    _meta: { tool_name: "write_file", effect_kind: "file_write" },
  });
  mock.rpc.onMessage({
    id: 41,
    method: "session/request_permission",
    params: {
      sessionId: "native",
      toolCall: { toolCallId: "call-1" },
      options: [
        { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
        { optionId: "allow_session_directory_recursive", name: "Allow /w/** for this session", kind: "allow_always" },
        { optionId: "reject_once", name: "Deny", kind: "reject_once" },
      ],
    },
  });
  mock.rpc.onMessage({
    id: 42,
    method: "elicitation/create",
    params: {
      message: "User input required",
      mode: "form",
      sessionId: "native",
      toolCallId: "call-q",
      requestedSchema: { properties: { q0: { type: "string", description: "Which database?", oneOf: [{ const: "Postgres", title: "Postgres" }] } }, required: ["q0"] },
    },
  });
  mock.rpc.onMessage({ id: 43, method: "fs/read_text_file", params: { sessionId: "native", path: "/etc/hosts" } });
  await until(() => mock.rpc.sent.filter((m: any) => m.id !== undefined).length >= 3, "the answers");
  expect(approvals[0]).toMatchObject({
    title: "Mistral Vibe: Write /w/a.ts",
    native: { sessionId: "native", threadId: "native", itemId: "call-1" },
  });
  expect(approvals[0].detail).toContain("/w/a.ts");
  expect(approvals[1].questions).toEqual([expect.objectContaining({ id: "q0", question: "Which database?", options: ["Postgres"] })]);
  const answer = (id: number) => mock.rpc.sent.find((m: any) => m.id === id);
  expect(answer(41)).toEqual({ id: 41, result: { outcome: { outcome: "selected", optionId: "allow_session_directory_recursive" } } });
  expect(answer(42)).toEqual({ id: 42, result: { action: "accept", content: { q0: "Postgres" } } });
  // Cadrega never runs Vibe's files or terminals.
  expect(answer(43).error.code).toBe(-32601);
  mock.resolvePrompt!({ stopReason: "end_turn" });
  await run;
});

it("denies with Vibe's own reject, allows once without asking in full access, and switches the mode alive", async () => {
  let setMode: ((mode: PermissionMode) => Promise<boolean>) | undefined;
  const run = mistral(
    context({
      approve: async () => ({ allow: false }),
      registerPermissionControl: (set) => {
        setMode = set;
        return () => {};
      },
    }),
  );
  await prompted();
  const options = [
    { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
    { optionId: "reject_once", name: "Deny", kind: "reject_once" },
  ];
  mock.rpc.onMessage({ id: 51, method: "session/request_permission", params: { sessionId: "native", toolCall: { toolCallId: "c" }, options } });
  await until(() => mock.rpc.sent.some((m: any) => m.id === 51), "the denial");
  expect(mock.rpc.sent.find((m: any) => m.id === 51).result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
  expect(await setMode!("fullAccess")).toBe(true);
  expect(requested("session/set_config_option").at(-1).params).toEqual({ sessionId: "native", configId: "mode", value: "auto-approve" });
  mock.rpc.onMessage({ id: 52, method: "session/request_permission", params: { sessionId: "native", toolCall: { toolCallId: "d" }, options } });
  await until(() => mock.rpc.sent.some((m: any) => m.id === 52), "the full-access answer");
  expect(mock.rpc.sent.find((m: any) => m.id === 52).result).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
  mock.resolvePrompt!({ stopReason: "end_turn" });
  await run;
});

it("cancels the native turn on Stop, waits for Vibe's answer, and closes the session", async () => {
  const controller = new AbortController();
  const run = mistral(context({ signal: controller.signal }));
  await prompted();
  controller.abort();
  expect(mock.rpc.sent).toContainEqual({ method: "session/cancel", params: { sessionId: "native" } });
  mock.resolvePrompt!({ stopReason: "cancelled" });
  await expect(run).rejects.toBeInstanceOf(ProviderInterrupted);
  expect(requested("session/close")).toHaveLength(1);
  expect(mock.rpc.disposed).toBe(true);
});

it("fails a turn Vibe refuses for its allowance with the reset it gave, keeping the boundary it reached", async () => {
  const resetAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
  const run = mistral(context());
  await prompted();
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Partial" }, messageId: "assistant-partial" });
  mock.rejectPrompt!(new RpcRequestError(-31001, "You're out of Vibe allowance.", { reason: "usage_limit", resetAt }));
  const error = await run.catch((e) => e);
  expect(error).toBeInstanceOf(ProviderFailure);
  expect(error.failure).toMatchObject({ class: "usage_limit", resetAt: Date.parse(resetAt), windows: ["budget"] });
  expect(error.checkpoint).toEqual({ kind: "mistral-assistant", id: "assistant-partial" });
});

it("refuses a thinking level the model does not offer before any prompt", async () => {
  const error = await mistral(context({ model: "mistral-large-4-0", effort: "max" })).catch((e) => e);
  expect(error.message).toContain("does not offer thinking level max");
  expect(requested("session/prompt")).toHaveLength(0);
  expect(mock.rpc.disposed).toBe(true);
});

it("sends Cadrega's instructions as the app's note, never as orders that replace the model's own", async () => {
  // Live on vibe-acp 3.2.4 (18 Dec 2026): «Cadrega runtime instructions for this turn (replace
  // previous Cadrega instructions)» was refused as a prompt injection by Mistral 5 Nano in 17 of
  // 36 fresh turns; this wording in none of 36, and its newest note still stands for the older.
  const note = mistralInstruction("Use the cadrega_browser MCP tool for the integrated browser.");
  expect(note.startsWith("<cadrega_context>\n")).toBe(true);
  expect(note.endsWith("\nUse the cadrega_browser MCP tool for the integrated browser.\n</cadrega_context>")).toBe(true);
  expect(note).toContain("the newest note is the current one");
  expect(note).not.toMatch(/runtime instructions|replace previous|system prompt|ignore/i);
  // Before the person's words, in a block of its own; the words stay exactly theirs.
  const prompt = await mistralPrompt({ text: "hello", instruction: "Be brief." }, false);
  expect(prompt).toEqual([
    { type: "text", text: mistralInstruction("Be brief.") },
    { type: "text", text: "hello" },
  ]);
  // A slash command goes alone, as Vibe reads it; no instruction, no note.
  expect(await mistralPrompt({ text: "/compact keep the plan", instruction: "Be brief." }, false)).toEqual([{ type: "text", text: "/compact keep the plan" }]);
  expect(await mistralPrompt({ text: "hello", instruction: "" }, false)).toEqual([{ type: "text", text: "hello" }]);
});

/* -------------------------------------------------------------- Subagents */

const starts = () => events.flatMap((e) => (e.type === "item.start" ? [e.item] : []));
const patched = (itemId: string) =>
  events.flatMap((e) => (e.type === "item.update" && e.itemId === itemId ? [e.patch] : [])).reduce((all: Record<string, any>, patch) => ({ ...all, ...patch, activity: { ...all.activity, ...patch.activity } }), {});
const activityOf = (itemId: string) => ({ ...starts().find((i) => i.id === itemId)?.activity, ...patched(itemId).activity }) as Record<string, any>;
const partText = (itemId: string, id = "body") =>
  events.reduce((value, e) => (e.type === "item.part" && e.itemId === itemId && e.part.id === id ? (e.operation === "replace" ? e.text : value + e.text) : value), "");
const laneOf = (rowId: string) => starts().filter((i) => i.parentItemId === rowId);
/** Where the overlay links Vibe's sessions: Cadrega's Mistral folder. */
const unified = () => join(env.CADREGA_MISTRAL_DIR!, "logs", "session", "unified");

it("reads a spawned agent's child session while the turn waits for it, and seals its row with its real end", async () => {
  const child = "child-6babeb9f713949bb067262cf";
  const task = "Say ciao in one word.";
  const { journal } = await writeStore(unified(), child, { sequence: 1, tail: [user(child, 1, task)], latestTurn: { id: turnId(child, 1), status: "in_progress" }, status: { type: "running" } });
  const run = mistral(context());
  await prompted();
  const meta = { tool_name: "agents.spawn", effect_kind: "subagent", agent: "generic", task };
  update({ sessionUpdate: "tool_call", toolCallId: "effect-a3cc5f63", title: "Starting ciao-1", kind: "think", status: "in_progress", rawInput: { agent: "generic", task }, _meta: meta });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "effect-a3cc5f63",
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: "Started ciao-1" } }],
    _meta: { ...meta, child_session_id: child },
  });
  // The parent waits (`self.wait`) while the child thinks, runs a command and answers.
  await appendFile(
    journal,
    `${JSON.stringify(
      delta([
        append(reasoning(child, 1, "r1", "One word: Ciao.")),
        append(effect(child, 1, "b1", "file_system.bash", { command: "echo ciao" }, succeeded({ command: "echo ciao", returncode: 0, stdout: "ciao\n", stderr: "" }))),
        append(assistant(child, 1, "a1", "Ciao")),
        envelope(child, 1, "completed"),
      ]),
    )}\n`,
  );
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ciao-1 said Ciao." }, messageId: "assistant-parent" });
  mock.resolvePrompt!({ stopReason: "end_turn" });
  await run;
  const row = starts().find((i) => i.activity?.kind === "agent")!;
  expect(row.title).toBe("ciao-1");
  expect(partText(row.id, "prompt")).toBe(task);
  expect(laneOf(row.id).map((i) => [i.kind, i.title])).toEqual([
    ["reasoning", "Reasoning"],
    ["tool", "file_system.bash"],
    ["assistant", "Mistral Vibe"],
  ]);
  expect(laneOf(row.id).every((i) => i.agent?.id === activityOf(row.id).agentId && i.agent?.activationId === row.id)).toBe(true);
  expect(activityOf(row.id)).toMatchObject({ kind: "agent", taskId: child, agentStatus: "completed", resolution: "provider" });
  expect(partText(row.id, "summary")).toBe("Ciao");
  expect(starts().some((i) => i.activity?.collaboration?.operation === "finished" && i.title === "ciao-1")).toBe(true);
});

it("names a message to an agent of an earlier turn by Vibe's registry, keeps its execution, and shows only the turn it started", async () => {
  const child = "child-bee3b93acbdefd6d9d013ffb";
  await writeStore(unified(), "resumed-parent", { runtime: { subagents: { children: { "ciao-2": { agent_name: "ciao-2", child_session_id: child } } } } });
  const { journal } = await writeStore(unified(), child, {
    sequence: 65,
    chunks: [[user(child, 1, "Greet.", Date.now() - 600_000), assistant(child, 1, "old", "Ciao")]],
    latestTurn: { id: turnId(child, 1), status: "completed" },
  });
  const run = mistral(
    context({
      session: { nativeId: "resumed-parent" } as Session,
      model: "mistral-large-4-0",
      agents: [{ agentId: "execution-ciao-2", name: "Starting ciao-2", taskId: child, toolUseIds: ["effect-old"], kind: "agent" }],
    }),
  );
  await prompted();
  const ownMessage = (u: Record<string, unknown>) => mock.rpc.onMessage({ method: "session/update", params: { sessionId: "resumed-parent", update: u } });
  const meta = { tool_name: "agents.send_message", effect_kind: "tool" };
  const rawInput = { agent_path: "/root/ciao-2", message: "Write ciao-2.txt." };
  ownMessage({ sessionUpdate: "tool_call", toolCallId: "effect-93291ad5", title: "agents.send_message", kind: "other", status: "in_progress", rawInput, _meta: meta });
  ownMessage({ sessionUpdate: "tool_call_update", toolCallId: "effect-93291ad5", status: "completed", rawOutput: { content: [], structured_content: { type: "success" }, type: "success" }, _meta: meta });
  await appendFile(
    journal,
    `${JSON.stringify(delta([append(user(child, 2, "Write ciao-2.txt.")), append(assistant(child, 2, "new", "Written.")), envelope(child, 2, "completed")]))}\n`,
  );
  mock.resolvePrompt!({ stopReason: "end_turn" });
  await run;
  const row = starts().find((i) => i.activity?.kind === "agent")!;
  expect(row.title).toBe("ciao-2");
  expect(activityOf(row.id)).toMatchObject({ agentId: "execution-ciao-2", taskId: child, tool: "agents.send_message", agentStatus: "completed", resolution: "provider" });
  expect(partText(row.id, "prompt")).toBe("Write ciao-2.txt.");
  expect(laneOf(row.id).map((i) => partText(i.id))).toEqual(["Written."]);
});
