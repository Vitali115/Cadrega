import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindProviderBinaries, binaryOverride, codexBinary } from "../../providers/src/provider-binary";
import { findOpencodeBinary } from "../../providers/src/opencode-runtime";
import { metaBinary } from "../../providers/src/meta-protocol";
import { ProviderBinaries } from "./provider-binaries";

let root: string;
let binaries: ProviderBinaries;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "provider-binaries-"));
  binaries = new ProviderBinaries(root);
  bindProviderBinaries(provider => binaries.get(provider));
  vi.stubEnv("CADREGA_CODEX_BINARY", undefined);
});
afterEach(async () => {
  bindProviderBinaries(() => undefined);
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("persists simultaneous selections privately and resolves them at launch, with the environment first", async () => {
  const paths = { codex: join(root, "codex"), meta: join(root, "muse"), grok: join(root, "grok"), opencode: join(root, "opencode") };
  await Promise.all((Object.keys(paths) as Array<keyof typeof paths>).map(async provider => {
    await writeFile(paths[provider], "", { mode: 0o755 });
    await binaries.set(provider, paths[provider]);
  }));
  const file = join(root, "provider-binaries.json");
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual(paths);
  if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  binaries = new ProviderBinaries(root);
  await binaries.load();
  expect(codexBinary({})).toBe(paths.codex);
  expect(await metaBinary({})).toBe(paths.meta);
  expect(await findOpencodeBinary({})).toBe(paths.opencode);
  expect(binaryOverride("grok", {})).toBe(paths.grok);
  vi.stubEnv("CADREGA_CODEX_BINARY", "/env/codex");
  expect(codexBinary({})).toBe("/env/codex");
  await binaries.set("codex", null);
  vi.stubEnv("CADREGA_CODEX_BINARY", undefined);
  expect(codexBinary({})).toBe("codex");
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ meta: paths.meta, grok: paths.grok, opencode: paths.opencode });
});

it("rejects relative, traversing, missing, non-executable, directory and foreign executable choices", async () => {
  await mkdir(join(root, "bin"));
  await mkdir(join(root, "bin", "codex"));
  await writeFile(join(root, "codex"), "", { mode: 0o755 });
  await writeFile(join(root, "codex.exe"), "", { mode: 0o644 });
  for (const path of ["codex", root + "/bin/../codex", join(root, "missing", "codex"), join(root, "codex.exe"), join(root, "bin", "codex"), "/bin/sh"]) {
    await expect(binaries.set("codex", path)).rejects.toThrow();
  }
  await expect(binaries.set("meta", join(root, "codex"))).rejects.toThrow();
  expect(binaries.get("codex")).toBeUndefined();
});

it("validates symlinks, including after reload and target replacement", async () => {
  const launcher = join(root, "codex");
  const script = join(root, "codex.js");
  await writeFile(script, "", { mode: 0o755 });
  await symlink(script, launcher);
  await binaries.set("codex", launcher);
  expect(binaries.get("codex")).toBe(launcher);
  await rm(launcher);
  await symlink("/bin/sh", launcher);
  await expect(binaries.set("codex", launcher)).rejects.toThrow();
  expect(() => codexBinary({})).toThrow();
  await binaries.load();
  expect(binaries.get("codex")).toBeUndefined();
});

it("ignores an invalid saved path or malformed document", async () => {
  for (const record of [{ codex: "/bin/sh" }, { codex: true }, { bogus: "/bin/sh" }]) {
    await writeFile(join(root, "provider-binaries.json"), JSON.stringify(record));
    await binaries.load();
    expect(binaries.get("codex")).toBeUndefined();
  }
});
