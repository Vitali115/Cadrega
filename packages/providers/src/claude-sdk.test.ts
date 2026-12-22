/**
 * Claude's Agent SDK is optional (scripts/package-core.mjs never ships it): when it cannot be
 * resolved, the modules that read Claude still load, and Claude reports itself unavailable with a
 * clean, explicit error, never a crash at import time.
 */
import { afterEach, expect, it, vi } from "vitest";

const missing = () =>
  Object.assign(new Error("Cannot find package '@anthropic-ai/claude-agent-sdk' imported from claude-sdk.ts"), {
    code: "ERR_MODULE_NOT_FOUND",
  });

afterEach(() => {
  vi.doUnmock("@anthropic-ai/claude-agent-sdk");
  vi.resetModules();
});

it("turns a missing SDK (ERR_MODULE_NOT_FOUND / MODULE_NOT_FOUND) into ClaudeSdkUnavailableError", async () => {
  const { importClaudeSdk, ClaudeSdkUnavailableError, isModuleNotFound } = await import("./claude-sdk");
  for (const code of ["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]) {
    const failure = Object.assign(new Error("not found"), { code });
    expect(isModuleNotFound(failure)).toBe(true);
    const state = await importClaudeSdk(() => Promise.reject(failure));
    expect(state.available).toBe(false);
    if (state.available) continue;
    expect(state.error).toBeInstanceOf(ClaudeSdkUnavailableError);
    expect((state.error as InstanceType<typeof ClaudeSdkUnavailableError>).code).toBe("CLAUDE_SDK_UNAVAILABLE");
    expect(state.error.message).toContain("@anthropic-ai/claude-agent-sdk");
    expect(state.error.cause).toBe(failure);
  }
  // Any other failure is kept as it is (thrown where Claude is used, not at boot).
  const broken = new SyntaxError("broken SDK");
  const state = await importClaudeSdk(() => Promise.reject(broken));
  expect(state).toEqual({ available: false, error: broken });
  expect(isModuleNotFound(broken)).toBe(false);
  // A loader that wraps the resolution failure (Vitest, a bundler) is still a missing SDK.
  expect(isModuleNotFound(new Error("wrapped", { cause: missing() }))).toBe(true);
  const loaded = await importClaudeSdk(async () => ({ query: () => "q" }));
  expect(loaded.available).toBe(true);
});

it("without the SDK the providers load, Claude is unavailable and the other providers are untouched", async () => {
  vi.resetModules();
  vi.doMock("@anthropic-ai/claude-agent-sdk", () => {
    throw missing();
  });
  const sdk = await import("./claude-sdk");
  expect(await sdk.claudeSdkAvailable()).toBe(false);
  await expect(sdk.claudeSdk()).rejects.toBeInstanceOf(sdk.ClaudeSdkUnavailableError);
  expect(() => sdk.loadedClaudeSdk()).toThrow(sdk.ClaudeSdkUnavailableError);

  // The modules that used to import the SDK statically load without it.
  const { ClaudeSession } = await import("./claude-session");
  const { readClaudeUsage } = await import("./claude-usage");
  const { forkNative } = await import("./fork");
  await import("./catalog");
  await import("./claude-accounts");

  // Claude itself fails cleanly and explicitly.
  await expect(ClaudeSession.open({ cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask" }, "hello")).rejects.toBeInstanceOf(
    sdk.ClaudeSdkUnavailableError,
  );
  expect(() => new ClaudeSession({ cwd: "/tmp", env: {}, instruction: "", permissionMode: "ask" }, "hello")).toThrow(
    sdk.ClaudeSdkUnavailableError,
  );
  await expect(readClaudeUsage({}, 50)).rejects.toBeInstanceOf(sdk.ClaudeSdkUnavailableError);
  await expect(
    forkNative(
      { provider: "claude", sourceSessionId: "s", sourceWorkspace: "/tmp", checkpoint: { kind: "claude-assistant", id: "u" } } as never,
      "/tmp",
    ),
  ).rejects.toBeInstanceOf(sdk.ClaudeSdkUnavailableError);
  // Another provider's path does not touch the SDK.
  await expect(forkNative({ provider: "demo" } as never, "/tmp")).resolves.toMatch(/^[0-9a-f-]{36}$/);
});

it("dictation reports the Claude engine unavailable without the SDK", async () => {
  vi.resetModules();
  vi.doMock("@anthropic-ai/claude-agent-sdk", () => {
    throw missing();
  });
  const { claudeCleaner } = await import("../../core/src/dictation/cleaners");
  const catalog = vi.fn();
  const cleaner = claudeCleaner({ catalog, root: "/tmp", claudeEnv: () => ({}) } as never);
  const status = await cleaner.status();
  expect(status).toMatchObject({ engine: "claude", available: false, models: [] });
  expect(status.reason).toContain("@anthropic-ai/claude-agent-sdk");
  expect(catalog).not.toHaveBeenCalled();
});

it("loads the SDK at its first use, never at import, and only once", async () => {
  vi.resetModules();
  const loads = vi.fn();
  vi.doMock("@anthropic-ai/claude-agent-sdk", () => {
    loads();
    return { query: () => "q" };
  });
  const sdk = await import("./claude-sdk");
  // The modules that read Claude load without touching the SDK: the Core's boot never waits for it.
  await import("./claude-session");
  await import("./claude-usage");
  await import("./fork");
  await import("./catalog");
  await import("./claude-accounts");
  await import("../../core/src/dictation/cleaners");
  expect(loads).not.toHaveBeenCalled();
  // Using it synchronously before anything awaited it is a caller's bug, not a missing SDK.
  expect(() => sdk.loadedClaudeSdk()).toThrow(/not loaded yet/);
  expect(() => sdk.loadedClaudeSdk()).not.toThrow(sdk.ClaudeSdkUnavailableError);

  const [first, second, available] = await Promise.all([sdk.claudeSdk(), sdk.claudeSdk(), sdk.claudeSdkAvailable()]);
  expect(first).toBe(second);
  expect(available).toBe(true);
  expect(sdk.loadedClaudeSdk()).toBe(first);
  expect(loads).toHaveBeenCalledOnce();
});

it("recovers from a missing SDK in the same process via the private npm prefix", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  vi.resetModules();
  vi.doMock("@anthropic-ai/claude-agent-sdk", () => { throw missing(); });
  const sdk = await import("./claude-sdk");
  const prefix = await mkdtemp(join(tmpdir(), "claude-loader-"));
  try {
    sdk.setClaudeSdkInstallDir(prefix);
    expect(await sdk.claudeSdkAvailable()).toBe(false);
    const dir = join(prefix, "node_modules", sdk.CLAUDE_SDK_PACKAGE);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({
      name: sdk.CLAUDE_SDK_PACKAGE, version: "0.3.321", exports: { ".": { import: "./sdk.mjs" } },
    }));
    await writeFile(join(dir, "sdk.mjs"), "export const fixture = 1;");
    expect(sdk.detectUserClaudeSdk()?.version).toBe("0.3.321");
    expect(await sdk.claudeSdk()).toMatchObject({ fixture: 1 });
    sdk.resetClaudeSdkLoader();
    expect(() => sdk.loadedClaudeSdk()).toThrow();
    expect(await sdk.claudeSdkAvailable()).toBe(true);
  } finally {
    sdk.setClaudeSdkInstallDir(null);
    await rm(prefix, { recursive: true, force: true });
  }
});

it("detects global npm Claude SDK installs across platforms and prefers the newer version", async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  vi.resetModules();
  vi.doMock("@anthropic-ai/claude-agent-sdk", () => { throw missing(); });
  const sdk = await import("./claude-sdk");
  expect(
    sdk.globalNpmNodeModules(
      { APPDATA: "C:\\Users\\Ada\\AppData\\Roaming", Path: "C:\\Program Files\\nodejs;C:\\Users\\Ada\\AppData\\Roaming\\npm" },
      "win32",
    ),
  ).toEqual([
    "C:\\Users\\Ada\\AppData\\Roaming\\npm\\node_modules",
    "C:\\Program Files\\nodejs\\node_modules",
  ]);
  expect(
    sdk.globalNpmNodeModules(
      { NPM_CONFIG_PREFIX: "/custom/npm", HOME: "/Users/ada", PATH: "/opt/homebrew/bin:/usr/bin" },
      "darwin",
    ),
  ).toEqual([
    "/custom/npm/lib/node_modules",
    "/Users/ada/.npm-global/lib/node_modules",
    "/opt/homebrew/lib/node_modules",
    "/usr/lib/node_modules",
  ]);

  const root = await mkdtemp(join(tmpdir(), "claude-global-"));
  const managedPrefix = join(root, "managed");
  const globalPrefix = join(root, "global");
  const writePkg = async (base: string, version: string, tag: string) => {
    const dir = join(base, sdk.CLAUDE_SDK_PACKAGE);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({
      name: sdk.CLAUDE_SDK_PACKAGE, version, exports: { ".": { import: "./sdk.mjs" } },
    }));
    await writeFile(join(dir, "sdk.mjs"), `export const source = ${JSON.stringify(tag)};`);
  };
  try {
    const env = { NPM_CONFIG_PREFIX: globalPrefix, PATH: "", HOME: root };
    sdk.setClaudeSdkInstallDir(managedPrefix);
    expect(sdk.detectUserClaudeSdk(env)).toBeNull();
    // Global npm install alone is detected and loadable.
    await writePkg(join(globalPrefix, process.platform === "win32" ? "node_modules" : "lib/node_modules"), "0.3.353", "global-353");
    expect(sdk.detectUserClaudeSdk(env)?.version).toBe("0.3.353");
    expect(await sdk.claudeSdkAvailable(env)).toBe(true);
    // Cadrega's managed prefix wins once it holds a newer (or equal) version.
    await writePkg(join(managedPrefix, "node_modules"), "0.3.354", "managed-354");
    expect(sdk.detectUserClaudeSdk(env)?.version).toBe("0.3.354");
    // A newer manual global upgrade also takes effect.
    await writePkg(join(globalPrefix, process.platform === "win32" ? "node_modules" : "lib/node_modules"), "0.3.355", "global-355");
    expect(sdk.detectUserClaudeSdk(env)?.version).toBe("0.3.355");
  } finally {
    sdk.setClaudeSdkInstallDir(null);
    await rm(root, { recursive: true, force: true });
  }
});
