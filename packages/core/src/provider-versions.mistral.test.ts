/**
 * Mistral Vibe's version, read from its Python package on disk without running Python, its latest
 * from PyPI, and the commands that install, sign in and update it (provider-versions.ts).
 */
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bindProviderBinaries } from "../../providers/src/provider-binary";
import { findMistralBinary } from "../../providers/src/mistral-protocol";
import { ProviderBinaries, discover } from "./provider-binaries";
import {
  MAX_ANSWER_BYTES,
  MISTRAL_INSTALL_COMMAND,
  MISTRAL_LOGIN_COMMAND,
  PYPI_MAX_BYTES,
  ProviderVersionService,
  SOURCES,
  mistralVersion,
  pypiVersion,
} from "./provider-versions";

const dirs: string[] = [];
const temp = async () => {
  const dir = await mkdtemp(join(tmpdir(), "mistral-versions-"));
  dirs.push(dir);
  return dir;
};
beforeEach(() => bindProviderBinaries(() => undefined));
afterEach(async () => {
  bindProviderBinaries(() => undefined);
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const sources = () => SOURCES.filter((s) => s.provider === "mistral");
async function file(path: string, text = "", mode = 0o644) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, { mode });
  return path;
}
/** A Python that leaves a mark when something runs it: nothing may. */
const python = (path: string, mark: string) => file(path, `#!/bin/sh\ntouch ${JSON.stringify(mark)}\nexit 99\n`, 0o755);
const metadata = (version: string, readme = "") =>
  `Metadata-Version: 2.4\nName: mistral-vibe\nVersion: ${version}\nSummary: Minimal CLI coding agent by Mistral\nRequires-Python: >=3.12\n\n${readme}`;

/** Mistral's installer's layout: `uv tool install mistral-vibe`, its entry points linked from ~/.local/bin. */
async function uvTool(home: string, version = "3.2.4", readme = "") {
  const venv = join(home, ".local/share/uv/tools/mistral-vibe");
  const mark = join(home, "python-ran");
  await python(join(venv, "bin/python"), mark);
  const script = await file(join(venv, "bin/vibe-acp"), `#!${join(venv, "bin/python")}\n# -*- coding: utf-8 -*-\nimport sys\nfrom vibe.acp.entrypoint import main\n`, 0o755);
  await file(join(venv, "lib/python3.14/site-packages", `mistral_vibe-${version}.dist-info`, "METADATA"), metadata(version, readme));
  await file(join(venv, "lib/python3.14/site-packages", "requests-2.32.0.dist-info", "METADATA"), metadata("2.32.0").replace("mistral-vibe", "requests"));
  await mkdir(join(home, ".local/bin"), { recursive: true });
  const link = join(home, ".local/bin/vibe-acp");
  await symlink(script, link);
  return { venv, script, link, mark };
}

describe("Mistral Vibe's installed version", () => {
  it("is read from the uv tool's dist-info beside vibe-acp, nothing run", async () => {
    const home = await temp();
    // A long description after the headers changes nothing: only the headers are read.
    const { link, mark } = await uvTool(home, "3.2.4", "# Mistral Vibe\n" + "x".repeat(200_000));
    const env = { HOME: home, PATH: "" };
    expect(await sources()[0]!.installed(env)).toBe("3.2.4");
    const service = new ProviderVersionService({ dataDir: home, env, sources: sources() });
    expect((await service.read()).versions[0]).toMatchObject({
      provider: "mistral",
      label: "Mistral Vibe",
      via: "cli",
      installed: "3.2.4",
      binaryPath: link,
      runtimeAvailable: true,
      installMethod: "standalone",
      loginCommand: MISTRAL_LOGIN_COMMAND,
      installCommand: null,
      updateCommand: "uv tool upgrade mistral-vibe",
      // No uv found: the command is said, not run.
      canUpdate: false,
    });
    await expect(access(mark)).rejects.toThrow();
  });

  it("follows the #! interpreter's environment, Homebrew's Cellar, and the folder's name", async () => {
    const root = await temp();
    // A script elsewhere whose interpreter is a venv's.
    const venv = join(root, "venv");
    await python(join(venv, "bin/python"), join(root, "ran"));
    await file(join(venv, "lib/python3.13/site-packages/mistral_vibe-3.1.0.dist-info/METADATA"), metadata("3.1.0"));
    const script = await file(join(root, "scripts/bin/vibe-acp"), `#!${join(venv, "bin/python")}\n`, 0o755);
    expect(await mistralVersion({ path: script, real: script }, {})).toBe("3.1.0");
    // Homebrew: the Cellar's folder names the version when no metadata is found.
    const cellar = await file(join(root, "Cellar/mistral-vibe/3.0.2/bin/vibe-acp"), "#!/bin/bash\nexec true\n", 0o755);
    expect(await mistralVersion({ path: cellar, real: cellar }, {})).toBe("3.0.2");
    // Metadata without a Version header: the dist-info folder's name.
    const bare = join(root, "bare");
    await file(join(bare, "lib/python3.14/site-packages/mistral_vibe-2.9.1.dist-info/METADATA"), "Metadata-Version: 2.4\nName: mistral-vibe\n");
    const bareScript = await file(join(bare, "bin/vibe-acp"), "#!/usr/bin/env python3\n", 0o755);
    expect(await mistralVersion({ path: bareScript, real: bareScript }, {})).toBe("2.9.1");
    // `#!/usr/bin/env python3` with nothing beside it: unknown, yet present.
    const lone = await file(join(root, "lone/bin/vibe-acp"), "#!/usr/bin/env python3\n", 0o755);
    expect(await mistralVersion({ path: lone, real: lone }, {})).toBeNull();
    const service = new ProviderVersionService({ dataDir: root, env: { HOME: join(root, "nobody"), PATH: dirname(lone) }, sources: sources() });
    expect((await service.read()).versions[0]).toMatchObject({ installed: null, runtimeAvailable: true, binaryPath: lone, loginCommand: MISTRAL_LOGIN_COMMAND });
    await expect(access(join(root, "ran"))).rejects.toThrow();
  });

  it("is updated with the tool that installed it, by fixed argv", async () => {
    const home = await temp();
    const { link } = await uvTool(home, "3.2.3");
    const uv = await file(join(home, ".local/bin/uv"), "#!/bin/sh\nexit 0\n", 0o755);
    const env = { HOME: home, PATH: "" };
    const runner = vi.fn(async () => {
      // uv replaces the tool's environment with the new release.
      await rm(join(home, ".local/share/uv/tools/mistral-vibe/lib/python3.14/site-packages/mistral_vibe-3.2.3.dist-info"), { recursive: true });
      await file(join(home, ".local/share/uv/tools/mistral-vibe/lib/python3.14/site-packages/mistral_vibe-3.2.4.dist-info/METADATA"), metadata("3.2.4"));
    });
    const fetch = vi.fn(async () => new Response(JSON.stringify({ info: { version: "3.2.4" } }))) as unknown as typeof globalThis.fetch;
    const service = new ProviderVersionService({ dataDir: home, env, sources: sources(), runner, fetch });
    await service.check();
    expect((await service.read()).versions[0]).toMatchObject({ installed: "3.2.3", latest: "3.2.4", newer: true, binaryPath: link, canUpdate: true, updateCommand: "uv tool upgrade mistral-vibe" });
    expect((await service.update("mistral")).versions[0]).toMatchObject({ installed: "3.2.4", newer: false, updatePhase: "done" });
    expect(runner).toHaveBeenCalledWith(uv, ["tool", "upgrade", "mistral-vibe"], env, expect.any(AbortSignal));

    // pipx and Homebrew: their own upgrade, run only when found.
    const other = await temp();
    const pipx = join(other, ".local/pipx/venvs/mistral-vibe");
    await file(join(pipx, "lib/python3.12/site-packages/mistral_vibe-3.2.0.dist-info/METADATA"), metadata("3.2.0"));
    const pipxScript = await file(join(pipx, "bin/vibe-acp"), `#!${join(pipx, "bin/python")}\n`, 0o755);
    await mkdir(join(other, ".local/bin"), { recursive: true });
    await symlink(pipxScript, join(other, ".local/bin/vibe-acp"));
    const viaPipx = new ProviderVersionService({ dataDir: other, env: { HOME: other, PATH: "" }, sources: sources(), runner });
    expect((await viaPipx.read()).versions[0]).toMatchObject({ installed: "3.2.0", updateCommand: "pipx upgrade mistral-vibe", canUpdate: false });
    const brewRoot = await temp();
    const brewBin = join(brewRoot, "homebrew/bin");
    const cellar = await file(join(brewRoot, "homebrew/Cellar/mistral-vibe/3.1.5/bin/vibe-acp"), "#!/bin/bash\n", 0o755);
    await mkdir(brewBin, { recursive: true });
    await symlink(cellar, join(brewBin, "vibe-acp"));
    const brew = await file(join(brewBin, "brew"), "#!/bin/sh\n", 0o755);
    const viaBrew = new ProviderVersionService({ dataDir: brewRoot, env: { HOME: join(brewRoot, "nobody"), PATH: brewBin }, sources: sources(), runner });
    expect((await viaBrew.read()).versions[0]).toMatchObject({ installed: "3.1.5", installMethod: "brew", updateCommand: "brew upgrade mistral-vibe", canUpdate: true });
    runner.mockClear();
    await viaBrew.update("mistral");
    expect(runner).toHaveBeenCalledWith(brew, ["upgrade", "mistral-vibe"], expect.anything(), expect.any(AbortSignal));
  });

  it("is installed by Mistral's installer, which the person runs", async () => {
    const home = await temp();
    const service = new ProviderVersionService({ dataDir: home, env: { HOME: home, PATH: "" }, sources: sources(), runner: vi.fn() });
    expect((await service.read()).versions[0]).toMatchObject({
      installed: null,
      runtimeAvailable: false,
      binaryPath: null,
      installCommand: MISTRAL_INSTALL_COMMAND,
      canInstall: false,
      loginCommand: MISTRAL_LOGIN_COMMAND,
      updateCommand: null,
      canUpdate: false,
    });
    await expect(service.update("mistral", "install")).rejects.toThrow();
  });
});

describe("Mistral Vibe's latest version", () => {
  it("is PyPI's info.version, asked with a plain GET and read within its own bound", async () => {
    expect(pypiVersion(JSON.stringify({ info: { name: "mistral-vibe", version: "3.2.4" }, releases: {} }))).toBe("3.2.4");
    expect(pypiVersion("{}")).toBeUndefined();
    expect(pypiVersion("null")).toBeUndefined();
    expect(sources()[0]!.latest).toMatchObject({ url: "https://pypi.org/pypi/mistral-vibe/json", max: PYPI_MAX_BYTES });
    // PyPI lists every release's files: more than the other channels' bound, well within Vibe's.
    const releases = Object.fromEntries(Array.from({ length: 140 }, (_, i) => [`3.${i}.0`, [{ filename: "x".repeat(2_000) }]]));
    const body = JSON.stringify({ info: { version: "3.2.4" }, last_serial: 1, releases });
    expect(body.length).toBeGreaterThan(MAX_ANSWER_BYTES);
    const asked: RequestInit[] = [];
    const fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      asked.push(init ?? {});
      return new Response(body);
    }) as unknown as typeof globalThis.fetch;
    const dataDir = await temp();
    const service = new ProviderVersionService({ dataDir, env: { HOME: dataDir, PATH: "" }, fetch, sources: sources() });
    await service.check();
    expect(service.snapshot().versions[0]).toMatchObject({ latest: "3.2.4" });
    expect(service.snapshot().versions[0]?.error).toBeUndefined();
    expect(fetch).toHaveBeenCalledWith("https://pypi.org/pypi/mistral-vibe/json", expect.anything());
    expect(asked[0]).toMatchObject({ method: "GET", credentials: "omit" });
    expect(Object.keys((asked[0]!.headers as Record<string, string>) ?? {})).toEqual(["accept"]);
    // Past its bound the answer is refused, never read whole.
    const huge = vi.fn(async () => new Response("x".repeat(PYPI_MAX_BYTES + 1))) as unknown as typeof globalThis.fetch;
    const bounded = new ProviderVersionService({ dataDir: await temp(), env: { PATH: "" }, fetch: huge, sources: sources() });
    await bounded.check();
    expect(bounded.snapshot().versions[0]).toMatchObject({ latest: null, error: "answer too large" });
  });
});

describe("vibe-acp, found as the adapter finds it", () => {
  it("prefers ~/.local/bin to PATH, ignores an empty CADREGA_MISTRAL_BINARY, and keeps a Settings choice", async () => {
    const home = await temp();
    const { link } = await uvTool(home);
    const elsewhere = await file(join(home, "elsewhere/vibe-acp"), "#!/bin/sh\n", 0o755);
    const env = { HOME: home, PATH: dirname(elsewhere), CADREGA_MISTRAL_BINARY: "" };
    const found = await discover("mistral", env);
    expect(found.binary?.path).toBe(await findMistralBinary(env, "darwin", []));
    expect(found.binary?.path).toBe(link);
    expect(found.alternatives.map((b) => b.path)).toContain(elsewhere);
    expect((await discover("mistral", { ...env, CADREGA_MISTRAL_BINARY: elsewhere })).binary?.path).toBe(elsewhere);

    // The Settings choice: saved privately, read by the adapter at its next start.
    const binaries = new ProviderBinaries(home);
    bindProviderBinaries((provider) => binaries.get(provider));
    await binaries.set("mistral", elsewhere);
    expect(JSON.parse(await readFile(join(home, "provider-binaries.json"), "utf8"))).toEqual({ mistral: elsewhere });
    expect(await findMistralBinary({ HOME: home, PATH: "" })).toBe(elsewhere);
    expect((await discover("mistral", { HOME: home, PATH: "" }, binaries.configured("mistral"))).binary?.path).toBe(elsewhere);
    // Only a vibe-acp: another command under that name's place is refused.
    await expect(binaries.set("mistral", await file(join(home, "elsewhere/vibe"), "#!/bin/sh\n", 0o755))).rejects.toThrow();
    const joined = [dirname(elsewhere), join(home, ".local/bin")].join(delimiter);
    expect((await discover("mistral", { HOME: home, PATH: joined })).binary?.path).toBe(link);
  });
});
