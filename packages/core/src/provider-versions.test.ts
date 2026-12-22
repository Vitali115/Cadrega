import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { remoteVersions, refuseFromAfar } from "./remote-commands";
import { commandSchema, compareVersions } from "@cadrega/contracts";
import { ASK_AGAIN_MS, MAX_ANSWER_BYTES, ProviderVersionService, SOURCES, readBounded, validVersion, versionInPath } from "./provider-versions";

const dirs: string[] = [];
const temp = async () => {
  const dir = await mkdtemp(join(tmpdir(), "provider-versions-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

describe("versions", () => {
  it("compare on their numbers", () => {
    expect(compareVersions("0.170.0", "0.169.1")).toBe(1);
    expect(compareVersions("0.169.1", "0.169.1")).toBe(0);
    expect(compareVersions("2.1.327", "2.1.321")).toBe(1);
    expect(compareVersions("1.4.23-R8977.1", "1.4.23-R8977.1")).toBe(0);
    expect(compareVersions("1.4.24-R9000.1", "1.4.23-R8977.1")).toBe(1);
    expect(compareVersions("v1.0.88", "1.0.89")).toBe(-1);
  });

  it("are read from install paths", () => {
    expect(versionInPath("/u/.codex/packages/standalone/releases/0.169.1-aarch64-apple-darwin/bin/codex", "releases/")).toBe("0.169.1");
    expect(versionInPath("grok-1.0.88", "grok-")).toBe("1.0.88");
    expect(versionInPath("muse-bin-1.4.23-R8977.1", "muse-bin-")).toBe("1.4.23-R8977.1");
  });

  it("Codex's and Grok's installed versions come from the disk, nothing run", async () => {
    const root = await temp();
    const release = join(root, "releases", "0.169.1-aarch64-apple-darwin");
    await mkdir(join(release, "bin"), { recursive: true });
    await writeFile(join(release, "bin", "codex"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
    await writeFile(join(release, "codex-package.json"), JSON.stringify({ name: "codex", version: "0.169.1" }));
    await mkdir(join(root, "bin"));
    await symlink(join(release, "bin", "codex"), join(root, "bin", "codex"));
    await writeFile(join(root, "grok-1.0.88"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
    await symlink(join(root, "grok-1.0.88"), join(root, "bin", "grok"));
    const env = { PATH: join(root, "bin") };
    expect(await SOURCES.find((s) => s.provider === "codex")!.installed(env)).toBe("0.169.1");
    expect(await SOURCES.find((s) => s.provider === "grok")!.installed(env)).toBe("1.0.88");
  });
});

describe("the checker", () => {
  const source = (provider: "codex" | "grok", installed: string | null) => ({
    provider,
    label: provider,
    via: "cli" as const,
    latest: { url: `https://example.invalid/${provider}`, read: (body: string) => body.trim() },
    installed: async () => installed,
  });

  it("asks each channel with a plain GET, says what is newer, saves, and tells the windows", async () => {
    const dataDir = await temp();
    const asked: { url: string; init: RequestInit }[] = [];
    const fake = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(url), init: init ?? {} });
      return new Response(String(url).endsWith("codex") ? "0.170.0" : "1.0.88");
    }) as unknown as typeof fetch;
    const service = new ProviderVersionService({ dataDir, fetch: fake, sources: [source("codex", "0.169.1"), source("grok", "1.0.88")] });
    const pushes: unknown[] = [];
    service.listeners.add((p) => pushes.push(p));
    await service.check();
    const v = service.snapshot().versions;
    expect(v.find((x) => x.provider === "codex")).toMatchObject({ installed: "0.169.1", latest: "0.170.0", newer: true });
    expect(v.find((x) => x.provider === "grok")).toMatchObject({ newer: false });
    expect(asked.every((a) => a.init.method === "GET" && a.init.credentials === "omit" && !("cookie" in ((a.init.headers as Record<string, string>) ?? {})))).toBe(true);
    expect(pushes.length).toBeGreaterThan(0);
    // Saved: a new checker reads it back without asking.
    const again = new ProviderVersionService({ dataDir, fetch: vi.fn() as unknown as typeof fetch, sources: [source("codex", "0.169.1")] });
    expect((await again.read()).versions[0]).toMatchObject({ latest: "0.170.0", newer: true });
  });

  it("Settings opening asks again only past ten minutes; offline never asks", async () => {
    let t = 0;
    const fake = vi.fn(async () => new Response("0.170.0")) as unknown as typeof fetch;
    const service = new ProviderVersionService({ dataDir: await temp(), fetch: fake, now: () => t, sources: [source("codex", "0.169.1")] });
    await service.check();
    expect(fake).toHaveBeenCalledTimes(1);
    t = ASK_AGAIN_MS - 1;
    await service.read(true);
    expect(fake).toHaveBeenCalledTimes(1);
    t = ASK_AGAIN_MS + 1;
    await service.read(true);
    await vi.waitFor(() => expect(fake).toHaveBeenCalledTimes(2));
    // The check that opening started is still writing its cache: it ends before the folder goes.
    service.close();
    await service.settled();
    const off = vi.fn() as unknown as typeof fetch;
    const offline = new ProviderVersionService({ dataDir: await temp(), fetch: off, offline: true, sources: [source("codex", "0.169.1")] });
    await offline.read(true);
    await offline.check();
    expect(off).not.toHaveBeenCalled();
  });

  it("force starts a fresh check during the throttle, including without check", async () => {
    const fake = vi.fn(async () => new Response("1.2.3"));
    const service = new ProviderVersionService({ dataDir: await temp(), fetch: fake, sources: [source("codex", "1.0.0")] });
    await service.check();
    await service.read(true);
    expect(fake).toHaveBeenCalledTimes(1);
    expect((await service.read(false, true)).checking).toBe(true);
    await service.settled();
    expect(fake).toHaveBeenCalledTimes(2);
  });

  it("closed while the installed versions are read: the check saves nothing", async () => {
    const dataDir = await temp();
    let reads = 0;
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    // The first read is the check's own (after its channels answered): it is held until the close.
    const slow = { ...source("codex", "0.169.1"), installed: async () => (++reads === 1 ? held.then(() => "0.169.1") : "0.169.1") };
    const fake = vi.fn(async () => new Response("0.170.0")) as unknown as typeof fetch;
    const service = new ProviderVersionService({ dataDir, fetch: fake, sources: [slow] });
    const pending = service.check();
    await vi.waitFor(() => expect(reads).toBe(1));
    service.close();
    release();
    await pending;
    await service.settled();
    const again = new ProviderVersionService({ dataDir, fetch: fake, offline: true, sources: [source("codex", "0.169.1")] });
    await again.read();
    expect(again.snapshot().checkedAt).toBeNull();
  });

  it("a channel that fails says why, and keeps the last good answer", async () => {
    let fail = false;
    const fake = vi.fn(async () => (fail ? new Response("nope", { status: 503 }) : new Response("0.170.0"))) as unknown as typeof fetch;
    const service = new ProviderVersionService({ dataDir: await temp(), fetch: fake, sources: [source("codex", "0.169.1")] });
    await service.check();
    fail = true;
    await service.check();
    expect(service.snapshot().versions[0]).toMatchObject({ latest: "0.170.0", error: "HTTP 503" });
  });
});

describe("version answers", () => {
  it("only a whole short version is a version", () => {
    for (const v of ["0.169.1", "2.1.327", "1.4.23-R8977.1", "v1.0.88"]) expect(validVersion(v)).toBe(v.replace(/^v/, ""));
    for (const v of ["9.9.9<script>", "1", "latest", "1.2.3 extra", "1.2.3.4.5", "x".repeat(70), 3, null]) expect(validVersion(v)).toBeNull();
  });

  it("a body past the bound fails while it is read", async () => {
    await expect(readBounded(new Response("x".repeat(MAX_ANSWER_BYTES + 1)))).rejects.toThrow("answer too large");
    expect(await readBounded(new Response('{"version":"0.170.0"}'))).toContain("0.170.0");
  });
});

async function program(path: string, text = "") {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { mode: 0o755 });
  return path;
}

const sourcesFor = (provider: string) => SOURCES.filter(s => s.provider === provider);

describe("local CLI discovery and selection", () => {
  it("deduplicates symlinks, reads package and release versions, finds other Node installs and switches live", async () => {
    const dataDir = await temp();
    const env = { HOME: dataDir, PATH: ["first", "second", "third"].map(dir => join(dataDir, dir)).join(delimiter) };
    const first = await program(join(dataDir, "first/codex"));
    await writeFile(join(dataDir, "first/codex-package.json"), JSON.stringify({ version: "0.171.0" }));
    await mkdir(join(dataDir, "second"));
    await symlink(first, join(dataDir, "second/codex"));
    const third = await program(join(dataDir, "third/codex"));
    const npm = await program(join(dataDir, ".nvm/versions/node/v24.0.0/lib/node_modules/@openai/codex/bin/codex.js"));
    await writeFile(join(dirname(npm), "../package.json"), JSON.stringify({ name: "@openai/codex", version: "0.175.0" }));
    const newer = join(dataDir, ".nvm/versions/node/v24.0.0/bin/codex");
    await mkdir(dirname(newer));
    await symlink(npm, newer);
    const onInstalledChanged = vi.fn();
    const service = new ProviderVersionService({ dataDir, env, onInstalledChanged, sources: sourcesFor("codex") });
    const [active] = (await service.read()).versions;
    expect(active).toMatchObject({ binaryPath: first, installed: "0.171.0" });
    expect(active?.alternateBinaries).toEqual(expect.arrayContaining([
      { path: third, source: "path", version: null, newer: false },
      { path: newer, source: "npm", version: "0.175.0", newer: true },
    ]));
    expect(active?.alternateBinaries?.some(b => b.path.includes("/second/"))).toBe(false);
    const state = await service.setBinary("codex", newer);
    expect(state.versions[0]).toMatchObject({ binaryPath: newer, installed: "0.175.0", customBinaryPath: newer, canUpdate: false });
    expect(JSON.stringify(remoteVersions(state))).not.toContain(dataDir);
    expect((await service.setBinary("codex", null)).versions[0]).toMatchObject({ binaryPath: first, customBinaryPath: null });
    expect(onInstalledChanged).toHaveBeenCalledTimes(2);
  });

  it("reads OpenCode's single-file trailer and treats unreadable versions as present", async () => {
    const dataDir = await temp();
    const path = await program(join(dataDir, ".opencode/bin/opencode"), "abc\0--user-agent=opencode/1.19.6 --use-system-ca");
    const env = { PATH: "", HOME: dataDir };
    const service = new ProviderVersionService({ dataDir, env, sources: sourcesFor("opencode") });
    expect((await service.read()).versions[0]).toMatchObject({ binaryPath: path, installed: "1.19.6", canUpdate: true });
    await writeFile(path, "unrecognized");
    expect((await service.read()).versions[0]).toMatchObject({ binaryPath: path, installed: null, canInstall: false, installCommand: null });
  });

  it("does not mistake the desktop app version for a CLI or offer an executable updater", async () => {
    const dataDir = await temp();
    const dir = join(dataDir, "Applications/Codex.app/Contents/Resources");
    await program(join(dir, "codex"));
    const file = join(dir, "../Info.plist");
    await writeFile(file, "<key>CFBundleShortVersionString</key><string>26.116.1</string>");
    const service = new ProviderVersionService({ dataDir, env: { PATH: dir }, sources: sourcesFor("codex") });
    expect((await service.read()).versions[0]).toMatchObject({ installed: null, installMethod: "app", canUpdate: false, canInstall: false });
    await writeFile(file, "<key>CodexCLIVersion</key><string>0.178.1</string>");
    expect((await service.read()).versions[0]?.installed).toBe("0.178.1");
    await expect(service.update("codex")).rejects.toThrow();
  });
});

describe("explicit install and upgrade", () => {
  it.each([
    ["brew", "Cellar/codex/0.170.0/bin", "codex", "brew upgrade codex"],
    ["brew", "homebrew/bin", "opencode", "brew upgrade opencode"],
    ["npm", "node_modules/@openai/codex/bin", "codex", "npm install -g @openai/codex@latest"],
    ["pnpm", ".pnpm/node_modules/bin", "codex", "pnpm add -g @openai/codex@latest"],
    ["bun", ".bun/install/global/node_modules/bin", "opencode", "bun add -g opencode-ai@latest"],
    ["standalone", ".local/bin", "codex", "codex update"],
    ["standalone", ".opencode/bin", "opencode", "opencode upgrade"],
  ] as const)("uses %s for %s with fixed argv", async (method, location, provider, command) => {
    const dataDir = await temp();
    const dir = join(dataDir, location);
    const env = { PATH: dir, HOME: dataDir };
    const cli = await program(join(dir, provider));
    const service = new ProviderVersionService({ dataDir, env, sources: sourcesFor(provider), runner: vi.fn().mockResolvedValue(undefined) });
    if (method !== "standalone") {
      expect((await service.read()).versions[0]).toMatchObject({ updateCommand: command, canUpdate: false });
      await expect(service.update(provider)).rejects.toThrow();
    }
    const file = method === "standalone" ? cli : await program(join(dir, method));
    const runner = vi.fn().mockResolvedValue(undefined);
    const execute = new ProviderVersionService({ dataDir, env, sources: sourcesFor(provider), runner });
    expect((await execute.read()).versions[0]).toMatchObject({ installMethod: method, updateCommand: command, canUpdate: true });
    expect((await execute.update(provider)).versions[0]).toMatchObject({ updating: false, updatePhase: "done" });
    expect(runner).toHaveBeenCalledWith(file, command.split(" ").slice(1), env, expect.any(AbortSignal));
  });

  it.each(["codex", "opencode"] as const)("offers npm then brew for absent %s and refreshes the install", async provider => {
    const dataDir = await temp();
    const env = { PATH: dataDir, HOME: dataDir };
    const pkg = provider === "codex" ? "@openai/codex@latest" : "opencode-ai@latest";
    const runner = vi.fn(async () => {
      await program(join(dataDir, provider));
      await writeFile(join(dataDir, "package.json"), JSON.stringify({ name: provider, version: "1.3.4" }));
    });
    const onInstalledChanged = vi.fn();
    const service = new ProviderVersionService({ dataDir, env, runner, onInstalledChanged, sources: sourcesFor(provider) });
    expect((await service.read()).versions[0]).toMatchObject({ canInstall: false, installCommand: "npm install -g " + pkg });
    await program(join(dataDir, "brew"));
    expect((await service.read()).versions[0]).toMatchObject({ canInstall: true, installCommand: "brew install " + provider });
    const npm = await program(join(dataDir, "npm"));
    expect((await service.read()).versions[0]).toMatchObject({ canInstall: true, installCommand: "npm install -g " + pkg });
    const phases: unknown[] = [];
    service.listeners.add(p => phases.push(p.versions.versions[0]?.updatePhase));
    const running = service.update(provider, "install");
    await expect(service.update(provider, "install")).rejects.toThrow(/progress/);
    await expect(service.setBinary(provider, null)).rejects.toThrow(/progress/);
    expect((await running).versions[0]).toMatchObject({ installed: "1.3.4", canInstall: false, updatePhase: "done" });
    expect(phases).toEqual(["checking", "downloading", "installing", "verifying", "refreshing", "done"]);
    expect(runner).toHaveBeenCalledWith(npm, ["install", "-g", pkg], env, expect.any(AbortSignal));
    expect(onInstalledChanged).toHaveBeenCalledOnce();
    await expect(service.update(provider, "install")).rejects.toThrow();
  });

  it("never leaks stderr or credentials, unlocks for retry and re-reads after success", async () => {
    const dataDir = await temp();
    const dir = join(dataDir, ".local/bin");
    await program(join(dir, "codex"));
    const file = join(dir, "codex-package.json");
    await writeFile(file, '{"version":"0.170.1"}');
    const onInstalledChanged = vi.fn();
    const runner = vi.fn().mockRejectedValueOnce({ stderr: "\x1b[31mEACCES https://secret:password@example.org" })
      .mockImplementationOnce(() => writeFile(file, '{"version":"0.177.1"}'));
    const service = new ProviderVersionService({ dataDir, env: { PATH: dir }, sources: sourcesFor("codex"), runner, onInstalledChanged });
    const error = (await service.update("codex")).versions[0];
    expect(error).toMatchObject({ updating: false, updatePhase: "error", updateError: "CLI update failed (EACCES)" });
    expect(onInstalledChanged).not.toHaveBeenCalled();
    const result = (await service.update("codex")).versions[0];
    expect(result).toMatchObject({ installed: "0.177.1", updatePhase: "done" });
    expect(result?.updateError).toBeUndefined();
    expect(onInstalledChanged).toHaveBeenCalledOnce();
  });

  it("does not claim success when brew exits successfully without installing or updating the active CLI", async () => {
    const dataDir = await temp();
    const dir = join(dataDir, "homebrew/bin");
    const brew = await program(join(dir, "brew"));
    const runner = vi.fn().mockResolvedValue(undefined);
    const service = new ProviderVersionService({
      dataDir, env: { PATH: dir }, sources: sourcesFor("codex"), runner,
      fetch: async () => new Response('{"version":"0.177.1"}'),
    });
    const install = await service.update("codex", "install");
    expect(runner).toHaveBeenCalledWith(brew, ["install", "codex"], expect.anything(), expect.anything());
    expect(install.versions[0]).toMatchObject({ updatePhase: "error", canInstall: true });
    await program(join(dir, "codex"));
    await writeFile(join(dir, "codex-package.json"), '{"version":"0.170.0"}');
    await service.check();
    expect((await service.update("codex")).versions[0]).toMatchObject({ updatePhase: "error", newer: true });
  });

  it("does not use a different nvm installation's npm to update the selected copy", async () => {
    const dataDir = await temp();
    const root = join(dataDir, ".nvm/versions/node");
    const env = { PATH: join(root, "v24/bin") };
    await program(join(env.PATH, "npm"));
    const cli = await program(join(root, "v22/lib/node_modules/@openai/codex/bin/codex.js"));
    await symlink(cli, join(env.PATH, "codex"));
    const runner = vi.fn();
    const service = new ProviderVersionService({ dataDir, env, runner, sources: sourcesFor("codex") });
    expect((await service.read()).versions[0]).toMatchObject({ installMethod: "npm", canUpdate: false });
    await expect(service.update("codex")).rejects.toThrow();
    expect(runner).not.toHaveBeenCalled();
  });

  it("routes Antigravity through the existing guarded installer only", async () => {
    const runner = vi.fn();
    const installAntigravity = vi.fn().mockResolvedValue(undefined);
    const service = new ProviderVersionService({ dataDir: await temp(), env: {}, runner, installAntigravity,
      antigravityVersion: async () => installAntigravity.mock.calls.length ? "1.5.0" : undefined, sources: sourcesFor("antigravity") });
    expect((await service.read()).versions[0]?.canInstall).toBe(true);
    expect((await service.update("antigravity", "install")).versions[0]).toMatchObject({ installed: "1.5.0", canUpdate: true });
    expect(installAntigravity).toHaveBeenCalledOnce();
    expect(runner).not.toHaveBeenCalled();
  });
});

it("limits actions and providers and denies remote access to setup RPCs", () => {
  for (const method of ["provider.cli.update", "provider.cli.binary.set", "onboarding.status", "onboarding.complete", "antigravity.completeLogin"]) {
    expect(() => refuseFromAfar(method, "remote")).toThrow();
    expect(() => refuseFromAfar(method, "local")).not.toThrow();
  }
  expect(commandSchema.safeParse({ method: "provider.cli.update", provider: "codex", action: "other" }).success).toBe(false);
  expect(commandSchema.safeParse({ method: "provider.cli.binary.set", provider: "claude", path: null }).success).toBe(false);
  expect(commandSchema.safeParse({ method: "provider.cli.binary.set", provider: "meta", path: "x".repeat(1025) }).success).toBe(false);
});

it("redirects even a Homebrew upgrade to isolated npm, and finds npm outside the GUI path", async () => {
  const dataDir = await temp();
  const home = join(dataDir, "home");
  const bin = join(dataDir, "homebrew/bin");
  await program(join(bin, "codex"));
  await program(join(bin, "brew"));
  const nodeBin = join(home, ".nvm/versions/node/v24.0.0/bin");
  const npm = await program(join(nodeBin, "npm"));
  await program(join(nodeBin, "node"));
  const local = join(home, ".local/bin/codex");
  const runner = vi.fn(async () => { await program(local); });
  const service = new ProviderVersionService({ dataDir, isolatedHome: home, env: { PATH: bin, HOME: home }, runner, sources: sourcesFor("codex") });
  expect((await service.read()).versions[0]).toMatchObject({ runtimeAvailable: true, installMethod: "brew", updateCommand: "npm install -g @openai/codex@latest" });
  expect((await service.update("codex")).versions[0]).toMatchObject({ binaryPath: local, updatePhase: "done" });
  expect(runner).toHaveBeenCalledWith(npm, ["install", "-g", "@openai/codex@latest"], expect.objectContaining({
    HOME: home, NPM_CONFIG_PREFIX: join(home, ".local"), NPM_CONFIG_CACHE: join(home, ".npm"),
    PATH: [nodeBin, join(home, ".local/bin"), bin].join(delimiter),
  }), expect.any(AbortSignal));
});

it("reports login commands for the three external sign-ins, even for versionless executables", async () => {
  const dataDir = await temp();
  for (const name of ["grok", "muse", "opencode"]) await program(join(dataDir, name));
  const service = new ProviderVersionService({ dataDir, env: { PATH: dataDir, HOME: dataDir }, sources: SOURCES.filter(s => ["grok","meta","opencode"].includes(s.provider)) });
  const state = await service.read();
  expect(state.versions.map(v => v.loginCommand)).toEqual(["grok login", "muse login", "opencode auth login"]);
  expect(state.versions.every(v => v.runtimeAvailable && !v.installed)).toBe(true);
  expect(JSON.stringify(remoteVersions(state))).not.toContain(dataDir);
});

it("keeps a packaged Claude SDK under the data directory and immediately refreshes its version", async () => {
  const sdk = await import("../../providers/src/claude-sdk");
  const dataDir = await temp();
  const prefix = join(dataDir, "runtime", "claude-sdk");
  const dir = join(prefix, "node_modules", sdk.CLAUDE_SDK_PACKAGE);
  const npm = await program(join(dataDir, "npm"));
  const bundled = vi.spyOn(sdk, "detectBundledClaudeSdk").mockReturnValue(null);
  sdk.setClaudeSdkInstallDir(prefix);
  try {
    let version = "0.3.321";
    const runner = vi.fn(async () => {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: sdk.CLAUDE_SDK_PACKAGE, version, main: "sdk.mjs" }));
      await writeFile(join(dir, "sdk.mjs"), "export const query = () => {};");
    });
    const onInstalledChanged = vi.fn();
    const env = { PATH: dataDir, HOME: dataDir };
    const service = new ProviderVersionService({ dataDir, env, runner, onInstalledChanged,
      sources: sourcesFor("claude"), fetch: async () => new Response('{"version":"0.3.322"}') });
    await service.check();
    expect(service.snapshot().versions[0]).toMatchObject({ via: "cli", runtimeAvailable: false, installed: null, canInstall: true });
    expect((await service.update("claude", "install")).versions[0]).toMatchObject({
      via: "cli", installMethod: "npm", installed: version, runtimeAvailable: true, binaryPath: dir, canUpdate: true, updatePhase: "done",
    });
    expect(runner).toHaveBeenCalledWith(npm, ["install", "--prefix", prefix, "--no-audit", "--no-fund", sdk.CLAUDE_SDK_PACKAGE + "@latest"], env, expect.any(AbortSignal));
    version = "0.3.322";
    expect((await service.update("claude")).versions[0]).toMatchObject({ installed: version, canUpdate: false, updatePhase: "done" });
    expect(onInstalledChanged).toHaveBeenCalledTimes(2);
    bundled.mockReturnValue({ dir, entry: join(dir, "sdk.mjs"), version });
    expect((await service.read()).versions[0]).toMatchObject({ via: "cadrega", installMethod: "cadrega", runtimeAvailable: true, canInstall: false, canUpdate: false });
  } finally {
    bundled.mockRestore();
    sdk.setClaudeSdkInstallDir(null);
  }
});

it("surfaces CADREGA_WINDOWS_SHIM reason without leaking paths and recovers when Claude SDK is installed globally in Terminal", async () => {
  const sdk = await import("../../providers/src/claude-sdk");
  const { WindowsShimError } = await import("../../providers/src/windows-shim");
  const dataDir = await temp();
  const prefix = join(dataDir, "runtime", "claude-sdk");
  const globalPrefix = join(dataDir, "npm-global");
  const globalDir = join(globalPrefix, process.platform === "win32" ? "node_modules" : "lib/node_modules", sdk.CLAUDE_SDK_PACKAGE);
  await program(join(dataDir, "npm"));
  const bundled = vi.spyOn(sdk, "detectBundledClaudeSdk").mockReturnValue(null);
  sdk.setClaudeSdkInstallDir(prefix);
  try {
    const runner = vi.fn().mockRejectedValueOnce(
      new WindowsShimError("unrecognized-shim", "C:\\Users\\secret\\npm.cmd", "is not a shim"),
    );
    const env = { PATH: dataDir, HOME: dataDir, NPM_CONFIG_PREFIX: globalPrefix };
    const service = new ProviderVersionService({
      dataDir, env, runner, sources: sourcesFor("claude"),
      fetch: async () => new Response('{"version":"0.3.354"}'),
    });
    await service.check();
    const failed = (await service.update("claude", "install")).versions[0]!;
    expect(failed.updatePhase).toBe("error");
    expect(failed.updateError).toBe("CLI update failed (CADREGA_WINDOWS_SHIM: unrecognized-shim)");
    expect(failed.updateError).not.toContain("secret");
    // Now the user runs `npm install -g @anthropic-ai/claude-agent-sdk` in Terminal and rechecks.
    await mkdir(globalDir, { recursive: true });
    await writeFile(join(globalDir, "package.json"), JSON.stringify({ name: sdk.CLAUDE_SDK_PACKAGE, version: "0.3.354", main: "sdk.mjs" }));
    await writeFile(join(globalDir, "sdk.mjs"), "export const query = () => {};");
    const recovered = (await service.read()).versions[0]!;
    expect(recovered).toMatchObject({ runtimeAvailable: true, installed: "0.3.354", binaryPath: globalDir, updatePhase: "idle" });
    expect(recovered.updateError).toBeUndefined();
  } finally {
    bundled.mockRestore();
    sdk.setClaudeSdkInstallDir(null);
  }
});
