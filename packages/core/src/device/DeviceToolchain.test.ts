import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_DEVICE_SPEC, DEVICE_TOOL_LOCK, DeviceToolInstallError, DeviceToolchain, HUB_SPEC, SENTINEL_FORMAT, installFailure, lockFingerprint, replaceTree, sentinelText, type DeviceToolLock } from "./DeviceToolchain";
import versions from "./deviceToolVersions.json" with { type: "json" };
import { NpmInstallError, resolveLock } from "./npmInstaller";
import { RegistryClient, RegistryError } from "./npmRegistry";
import { UnsafeTarballError } from "./npmTarball";
import { TestRegistry, packageTarball, sri } from "./npmTestRegistry";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** Every link below `dir` (none may be left by an installation). */
async function linksBelow(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (at: string) => {
    for (const entry of await readdir(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      const info = await lstat(path);
      if (info.isSymbolicLink()) found.push(path);
      else if (info.isDirectory()) await walk(path);
    }
  };
  await walk(dir);
  return found;
}

async function setup(options: { hubEntry?: boolean; installTimeoutMs?: number; lock?: (made: DeviceToolLock) => DeviceToolLock } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "cadrega-device-tools-"));
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
  const registry = await new TestRegistry().start();
  cleanups.push(() => registry.stop());
  registry.publish("ws", "8.23.1");
  registry.publish("expo-device-hub", HUB_SPEC.version, {
    dependencies: { ws: "^8.21.0" },
    bin: { "expo-device-hub": "dist/server/cli.mjs" },
    files: options.hubEntry === false ? { "README.md": "no entry" } : { "dist/server/cli.mjs": "export const hub = true;\n" },
  });
  registry.publish("agent-device", AGENT_DEVICE_SPEC.version, {
    bin: { "agent-device": "bin/agent-device.mjs" },
    files: { "bin/agent-device.mjs": "export const agent = true;\n" },
  });
  // The trees pinned as the shipped lock pins the real ones (scripts/device-tools-lock.mjs).
  const lockClient = new RegistryClient({ registry: registry.url, env: {}, allowInsecureLocalhost: true });
  const platforms = [{ os: "darwin" as const, cpu: "arm64" }];
  const made: DeviceToolLock = {
    [`${HUB_SPEC.name}@${HUB_SPEC.version}`]: await resolveLock({ client: lockClient, name: HUB_SPEC.name, version: HUB_SPEC.version, platforms }),
    [`${AGENT_DEVICE_SPEC.name}@${AGENT_DEVICE_SPEC.version}`]: await resolveLock({ client: lockClient, name: AGENT_DEVICE_SPEC.name, version: AGENT_DEVICE_SPEC.version, platforms }),
  };
  registry.requests.length = 0;
  // No program may run during an installation: npm, pnpm and shells are gone.
  const run = vi.fn(async () => {
    throw new Error("no process may start during an installation");
  });
  const toolchain = new DeviceToolchain({
    dataDir,
    platform: "darwin",
    run,
    registry: registry.url,
    registryAllowInsecureLocalhost: true,
    networkEnv: {},
    targetPlatform: { os: "darwin", cpu: "arm64" },
    installTimeoutMs: options.installTimeoutMs,
    lock: options.lock ? options.lock(made) : made,
  });
  const lock = options.lock ? options.lock(made) : made;
  const another = (overrides: Partial<ConstructorParameters<typeof DeviceToolchain>[0]>) =>
    new DeviceToolchain({ dataDir, platform: "darwin", run, registry: registry.url, registryAllowInsecureLocalhost: true, networkEnv: {}, targetPlatform: { os: "darwin", cpu: "arm64" }, lock, ...overrides });
  return { dataDir, registry, toolchain, run, lock, another };
}

describe("DeviceToolchain installs with Cadrega's own Node", () => {
  it("installs expo-device-hub with its dependencies, writes the sentinel, leaves no staging, starts no process", async () => {
    const { dataDir, registry, toolchain, run } = await setup();
    const paths = await toolchain.ensureDeviceHub();
    expect(paths.entryPath).toBe(join(dataDir, "device-tools", "expo-device-hub", HUB_SPEC.version, "node_modules", "expo-device-hub", "dist", "server", "cli.mjs"));
    expect(await readFile(paths.entryPath, "utf8")).toContain("hub = true");
    expect(await readFile(join(paths.installDir, "node_modules", "ws", "index.js"), "utf8")).toContain("ws@8.23.1");
    const sentinel = JSON.parse(await readFile(paths.sentinelPath, "utf8")) as Record<string, unknown>;
    expect(sentinel).toEqual({
      format: SENTINEL_FORMAT,
      tool: `${HUB_SPEC.name}@${HUB_SPEC.version}`,
      lock: expect.stringMatching(/^sha256-[A-Za-z0-9+/]{43}=$/),
      platform: "darwin-arm64",
    });
    expect(await toolchain.isDeviceHubInstalled()).toBe(true);
    expect(await toolchain.isAgentDeviceInstalled()).toBe(false); // never installed with the hub
    await expect(stat(join(paths.installDir, "node_modules", ".bin"))).rejects.toThrow(/ENOENT/);
    expect((await readdir(join(dataDir, "device-tools", "expo-device-hub"))).filter((n) => n.startsWith(".staging-"))).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    expect(toolchain.lastError).toBeUndefined();

    // Installed: a second call reads nothing from the network.
    const before = registry.requests.length;
    await toolchain.ensureDeviceHub();
    expect(registry.requests.length).toBe(before);
  });

  it("installs agent-device on its own and serializes concurrent installs", async () => {
    const { registry, toolchain } = await setup();
    const [hub, agent] = await Promise.all([toolchain.ensureDeviceHub(), toolchain.ensureAgentDevice()]);
    expect(await readFile(agent.entryPath, "utf8")).toContain("agent = true");
    expect(await readFile(hub.entryPath, "utf8")).toContain("hub = true");
    // The hub's whole tree (metadata and both tarballs) before anything of agent-device's.
    const hubDone = Math.max(...registry.requests.map((r, i) => (/^\/(expo-device-hub|ws)$|^\/tarballs\/(expo-device-hub|ws)-/.test(r) ? i : -1)));
    expect(registry.requests.indexOf("/agent-device")).toBeGreaterThan(hubDone);
    expect(registry.requests.filter((r) => r.startsWith("/tarballs/"))).toHaveLength(3);
    expect(toolchain.installing).toBe(false);
  });

  it("refuses a tarball that does not match its integrity: Italian message, code kept, nothing installed", async () => {
    const { dataDir, registry, toolchain } = await setup();
    // The metadata still says the locked digest; the bytes served are others (a tampered mirror, a
    // corrupted transfer): caught on download, before anything is unpacked.
    const original = await fetch(`${registry.origin}/tarballs/ws-8.23.1.tgz`).then(async (r) => Buffer.from(await r.arrayBuffer()));
    registry.tamper("ws", "8.23.1", packageTarball({ name: "ws", version: "8.23.1" }, { "index.js": "evil" }));
    const error = await toolchain.ensureDeviceHub().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DeviceToolInstallError);
    expect(error).toMatchObject({ code: "integrity", tool: "expo-device-hub" });
    expect((error as Error).message).toMatch(/^Il pacchetto scaricato per expo-device-hub .* non corrisponde all'impronta pubblicata dal registry npm: installazione annullata per sicurezza\./);
    expect((error as Error).message).toMatch(/Integrity check failed/); // the detail stays, for the log
    expect(toolchain.lastError).toBe((error as Error).message);
    expect(await toolchain.isDeviceHubInstalled()).toBe(false);
    expect(await readdir(join(dataDir, "device-tools", "expo-device-hub"))).toEqual([]);

    // Fixed upstream: the next attempt installs and clears the error.
    registry.tamper("ws", "8.23.1", original);
    await toolchain.ensureDeviceHub();
    expect(toolchain.lastError).toBeUndefined();
  });

  it("a registry that is down reads as a connection problem, in Italian", async () => {
    const { registry, toolchain } = await setup();
    await registry.stop();
    cleanups.pop();
    const error = await toolchain.ensureDeviceHub().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "network" });
    expect((error as Error).message).toMatch(/^Non si riesce a scaricare expo-device-hub .*: il registry npm non risponde\. Controlla la connessione \(o il proxy\) e riprova\./);
  });

  it("an install past its deadline says so", async () => {
    const { registry, toolchain } = await setup({ installTimeoutMs: 300 });
    registry.hang("/tarballs/");
    const error = await toolchain.ensureDeviceHub().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "timeout" });
    expect((error as Error).message).toMatch(/^L'installazione di expo-device-hub .* ha superato i \d+ minuti/);
  });

  it("a package without its entry file is not marked installed", async () => {
    const { toolchain } = await setup({ hubEntry: false });
    const error = await toolchain.ensureDeviceHub().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "incomplete" });
    expect((error as Error).message).toMatch(/è stato scaricato, ma manca il suo file d'avvio/);
    expect(await toolchain.isDeviceHubInstalled()).toBe(false);
  });

  it("installs only the locked versions: a newer release of a dependency waits for a new lock", async () => {
    const { registry, toolchain } = await setup();
    registry.publish("ws", "8.24.0"); // newer, satisfies ^8.21.0, the registry's latest now
    const paths = await toolchain.ensureDeviceHub();
    expect(await readFile(join(paths.installDir, "node_modules", "ws", "index.js"), "utf8")).toContain("ws@8.23.1");
    expect(registry.requests).not.toContain("/tarballs/ws-8.24.0.tgz");
  });

  it("refuses a pinned version whose registry digest is no longer the locked one", async () => {
    const { registry, toolchain } = await setup();
    // Same version, other bytes, matching integrity published: a republished (tampered) package.
    registry.publish("ws", "8.23.1", { files: { "index.js": "module.exports = 'evil';\n" } });
    const error = await toolchain.ensureDeviceHub().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "integrity" });
    expect((error as Error).message).toMatch(/the lock pins sha512-/);
    expect(registry.requests.filter((r) => r.startsWith("/tarballs/"))).toEqual([]); // refused before any download
  });

  it("a tool without a lock is never installed unpinned", async () => {
    const { registry, toolchain } = await setup({ lock: (made) => ({ [`${HUB_SPEC.name}@${HUB_SPEC.version}`]: made[`${HUB_SPEC.name}@${HUB_SPEC.version}`]! }) });
    const error = await toolchain.ensureAgentDevice().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "failed", tool: "agent-device" });
    expect((error as Error).message).toMatch(/non ha un elenco di pacchetti verificati/);
    expect(registry.requests).toEqual([]);
  });

  it("leftovers of an install cut short are swept before the next one", async () => {
    const { dataDir, toolchain } = await setup();
    const stale = join(dataDir, "device-tools", "expo-device-hub", ".staging-old");
    await mkdir(join(stale, "node_modules"), { recursive: true });
    await toolchain.ensureDeviceHub();
    await expect(stat(stale)).rejects.toThrow(/ENOENT/);
  });

  it("an install made by an older version (npm, version-only sentinel, .bin links) is replaced whole, atomically", async () => {
    const { dataDir, registry, toolchain, lock } = await setup();
    const paths = toolchain.hubPaths();
    const modules = join(paths.installDir, "node_modules");
    await mkdir(join(modules, "expo-device-hub", "dist", "server"), { recursive: true });
    await mkdir(join(modules, ".bin"), { recursive: true });
    await writeFile(paths.entryPath, "export const legacy = true;\n");
    await symlink("../expo-device-hub/dist/server/cli.mjs", join(modules, ".bin", "expo-device-hub"));
    await writeFile(join(modules, "unlocked-extra.js"), "npm put me here\n");
    await writeFile(paths.sentinelPath, `${HUB_SPEC.version}\n`);
    expect(await toolchain.isDeviceHubInstalled()).toBe(false); // the bare version is no proof of this lock

    await toolchain.ensureDeviceHub();
    expect(registry.requests.filter((r) => r.startsWith("/tarballs/")).sort()).toEqual([`/tarballs/expo-device-hub-${HUB_SPEC.version}.tgz`, "/tarballs/ws-8.23.1.tgz"]);
    expect(await readFile(paths.entryPath, "utf8")).toContain("hub = true");
    expect(await linksBelow(paths.installDir)).toEqual([]);
    await expect(stat(join(modules, ".bin"))).rejects.toThrow(/ENOENT/);
    await expect(stat(join(modules, "unlocked-extra.js"))).rejects.toThrow(/ENOENT/);
    expect(await readFile(paths.sentinelPath, "utf8")).toBe(sentinelText(HUB_SPEC, lock[`${HUB_SPEC.name}@${HUB_SPEC.version}`]!, { os: "darwin", cpu: "arm64" }));
    expect((await readdir(join(dataDir, "device-tools", "expo-device-hub"))).sort()).toEqual([HUB_SPEC.version]); // nothing set aside is left
    expect(await toolchain.isDeviceHubInstalled()).toBe(true);

    // agent-device's older install, the same way.
    const agent = toolchain.agentDevicePaths();
    await mkdir(join(agent.installDir, "node_modules", "agent-device", "bin"), { recursive: true });
    await mkdir(join(agent.installDir, "node_modules", ".bin"), { recursive: true });
    await writeFile(agent.entryPath, "export const legacy = true;\n");
    await symlink("../agent-device/bin/agent-device.mjs", join(agent.installDir, "node_modules", ".bin", "agent-device"));
    await writeFile(agent.sentinelPath, `${AGENT_DEVICE_SPEC.version}\n`);
    expect(await toolchain.isAgentDeviceInstalled()).toBe(false);
    await toolchain.ensureAgentDevice();
    expect(await readFile(agent.entryPath, "utf8")).toContain("agent = true");
    expect(await linksBelow(agent.installDir)).toEqual([]);
    expect(await toolchain.isAgentDeviceInstalled()).toBe(true);
  });

  it("a sentinel of another lock (or another Mac) is not installed: the tree is replaced, not trusted", async () => {
    const { registry, toolchain, lock, another } = await setup();
    const paths = await toolchain.ensureDeviceHub();
    const hubKey = `${HUB_SPEC.name}@${HUB_SPEC.version}`;
    // A Cadrega whose lock for the hub changed (a package more): the installed tree is stale for it.
    const newer: DeviceToolLock = { ...lock, [hubKey]: { ...lock[hubKey]!, "extra@1.0.0": { integrity: sri(Buffer.from("extra")) } } };
    expect(lockFingerprint(newer[hubKey]!)).not.toBe(lockFingerprint(lock[hubKey]!));
    const upgraded = another({ lock: newer });
    expect(await upgraded.isDeviceHubInstalled()).toBe(false);
    registry.requests.length = 0;
    await upgraded.ensureDeviceHub();
    expect(registry.requests.filter((r) => r.startsWith("/tarballs/")).length).toBe(2); // reinstalled through staging
    expect(await readFile(paths.sentinelPath, "utf8")).toBe(sentinelText(HUB_SPEC, newer[hubKey]!, { os: "darwin", cpu: "arm64" }));
    expect(await upgraded.isDeviceHubInstalled()).toBe(true);
    expect(await toolchain.isDeviceHubInstalled()).toBe(false); // and the old lock no longer recognises it
    expect(await linksBelow(paths.installDir)).toEqual([]);
    // Another kind of Mac reads the same tree as not its own.
    expect(await another({ targetPlatform: { os: "darwin", cpu: "x64" } }).isDeviceHubInstalled()).toBe(false);
    // A hand-edited sentinel (the lock's fingerprint changed by one character) is not installed either.
    const text = await readFile(paths.sentinelPath, "utf8");
    await writeFile(paths.sentinelPath, text.replace(/sha256-./, (m) => `sha256-${m.endsWith("A") ? "B" : "A"}`));
    expect(await upgraded.isDeviceHubInstalled()).toBe(false);
  });

  it("a failed reinstall leaves the previous tree where it was, still not counted installed", async () => {
    const { registry, toolchain } = await setup();
    const paths = toolchain.hubPaths();
    await mkdir(join(paths.installDir, "node_modules", "expo-device-hub", "dist", "server"), { recursive: true });
    await writeFile(paths.entryPath, "export const legacy = true;\n");
    await writeFile(paths.sentinelPath, `${HUB_SPEC.version}\n`);
    registry.fail("/tarballs/", 500);
    await expect(toolchain.ensureDeviceHub()).rejects.toMatchObject({ code: "registry" });
    expect(await readFile(paths.entryPath, "utf8")).toContain("legacy");
    expect(await toolchain.isDeviceHubInstalled()).toBe(false);
    expect((await readdir(join(paths.installDir, ".."))).filter((n) => n.startsWith(".staging-"))).toEqual([]);
  });

  it("a mirror that empties the hub's dependencies still gets the locked tree (edges come from the lock)", async () => {
    const { registry, toolchain } = await setup();
    registry.publish("expo-device-hub", HUB_SPEC.version, {
      dependencies: { ws: "^8.21.0" },
      bin: { "expo-device-hub": "dist/server/cli.mjs" },
      files: { "dist/server/cli.mjs": "export const hub = true;\n" },
      metadata: { dependencies: undefined },
    });
    const paths = await toolchain.ensureDeviceHub();
    expect(await readFile(join(paths.installDir, "node_modules", "ws", "index.js"), "utf8")).toContain("ws@8.23.1");
  });
});

describe("replaceTree: the swap of a verified staging over a tree that is not installed", () => {
  /** A tool's folder holding a legacy npm tree at `<version>` (with .bin links) and a staged tree. */
  async function legacyAndStaged() {
    const toolDir = await mkdtemp(join(tmpdir(), "cadrega-replace-"));
    cleanups.push(() => rm(toolDir, { recursive: true, force: true }));
    const installDir = join(toolDir, "1.0.0");
    const modules = join(installDir, "node_modules");
    await mkdir(join(modules, "tool", "bin"), { recursive: true });
    await mkdir(join(modules, ".bin"), { recursive: true });
    await mkdir(join(modules, "dep", "node_modules", ".bin"), { recursive: true });
    await writeFile(join(modules, "tool", "bin", "cli.mjs"), "export const legacy = true;\n");
    await writeFile(join(modules, "dep", "index.js"), "legacy dep\n");
    await symlink("../tool/bin/cli.mjs", join(modules, ".bin", "tool"));
    await symlink("../../index.js", join(modules, "dep", "node_modules", ".bin", "dep"));
    await writeFile(join(installDir, ".install-complete"), "1.0.0\n");
    const stagingDir = join(toolDir, ".staging-new");
    await mkdir(join(stagingDir, "node_modules", "tool", "bin"), { recursive: true });
    await writeFile(join(stagingDir, "node_modules", "tool", "bin", "cli.mjs"), "export const fresh = true;\n");
    return { toolDir, installDir, stagingDir, modules };
  }

  /** A signal whose `n`-th check (1-based) reports a cancellation. */
  function cancelledAtCheck(n: number) {
    let checks = 0;
    return {
      get checks() {
        return checks;
      },
      throwIfAborted() {
        checks += 1;
        if (checks >= n) throw new DOMException("cancelled", "AbortError");
      },
    };
  }

  it("cancelled before the swap: the old tree is untouched (links included) and the staging is not published", async () => {
    const { installDir, stagingDir, modules } = await legacyAndStaged();
    const signal = cancelledAtCheck(1);
    await expect(replaceTree(stagingDir, installDir, signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(await readFile(join(modules, "tool", "bin", "cli.mjs"), "utf8")).toContain("legacy");
    expect((await lstat(join(modules, ".bin", "tool"))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(installDir, ".install-complete"), "utf8")).toBe("1.0.0\n");
    expect(await readFile(join(stagingDir, "node_modules", "tool", "bin", "cli.mjs"), "utf8")).toContain("fresh");
  });

  it("cancelled after the old tree went, right before the rename: nothing is published, no link and nothing set aside is left", async () => {
    const { toolDir, installDir, stagingDir } = await legacyAndStaged();
    const signal = cancelledAtCheck(2);
    await expect(replaceTree(stagingDir, installDir, signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(signal.checks).toBe(2);
    await expect(lstat(installDir)).rejects.toThrow(/ENOENT/);
    expect(await readFile(join(stagingDir, "node_modules", "tool", "bin", "cli.mjs"), "utf8")).toContain("fresh");
    expect(await linksBelow(toolDir)).toEqual([]);
    expect((await readdir(toolDir)).sort()).toEqual([".staging-new"]);
  });

  it("legacy migration: on success no .staging-replaced-* folder and no link is left anywhere in the tool's folder", async () => {
    const { toolDir, installDir, stagingDir } = await legacyAndStaged();
    await replaceTree(stagingDir, installDir, cancelledAtCheck(Infinity));
    expect(await readFile(join(installDir, "node_modules", "tool", "bin", "cli.mjs"), "utf8")).toContain("fresh");
    await expect(lstat(join(installDir, ".install-complete"))).rejects.toThrow(/ENOENT/); // the staged tree's own, nothing kept
    expect(await linksBelow(toolDir)).toEqual([]);
    expect(await readdir(toolDir)).toEqual(["1.0.0"]);
  });

  it("legacy migration: when the publishing rename fails, no link, no backup and no .staging-replaced-* folder is left", async () => {
    const { toolDir, installDir, stagingDir } = await legacyAndStaged();
    await rm(stagingDir, { recursive: true, force: true }); // the rename will fail (ENOENT)
    await expect(replaceTree(stagingDir, installDir, cancelledAtCheck(Infinity))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await linksBelow(toolDir)).toEqual([]);
    expect(await readdir(toolDir)).toEqual([]);
  });

  it("a tree that is already this installation is never removed, even with another staging and a cancellation to come", async () => {
    const { toolDir, installDir, stagingDir, modules } = await legacyAndStaged();
    // A second check of the signal would cancel: it is never reached, nothing is touched.
    const signal = cancelledAtCheck(2);
    const isCurrent = vi.fn(async () => true);
    await replaceTree(stagingDir, installDir, signal, isCurrent);
    expect(isCurrent).toHaveBeenCalledTimes(1);
    expect(signal.checks).toBe(1);
    expect(await readFile(join(modules, "tool", "bin", "cli.mjs"), "utf8")).toContain("legacy");
    expect((await lstat(join(modules, ".bin", "tool"))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(installDir, ".install-complete"), "utf8")).toBe("1.0.0\n");
    // The staging is the caller's to remove; it is not published.
    expect((await readdir(toolDir)).sort()).toEqual([".staging-new", "1.0.0"]);
  });

  it("nothing at installDir: the staging is renamed there, nothing removed, isCurrent asked once", async () => {
    const { toolDir, installDir, stagingDir } = await legacyAndStaged();
    await rm(installDir, { recursive: true, force: true });
    const isCurrent = vi.fn(async () => false);
    await replaceTree(stagingDir, installDir, cancelledAtCheck(Infinity), isCurrent);
    expect(isCurrent).toHaveBeenCalledTimes(1);
    expect(await readFile(join(installDir, "node_modules", "tool", "bin", "cli.mjs"), "utf8")).toContain("fresh");
    expect(await readdir(toolDir)).toEqual(["1.0.0"]);
  });

  it("a link standing at installDir itself is removed as a link, its target left alone", async () => {
    const { toolDir, stagingDir } = await legacyAndStaged();
    const elsewhere = await mkdtemp(join(tmpdir(), "cadrega-elsewhere-"));
    cleanups.push(() => rm(elsewhere, { recursive: true, force: true }));
    await mkdir(join(elsewhere, "node_modules", ".bin"), { recursive: true });
    await writeFile(join(elsewhere, "keep.txt"), "keep\n");
    await symlink("../keep.txt", join(elsewhere, "node_modules", ".bin", "keep"));
    const linked = join(toolDir, "2.0.0");
    await symlink(elsewhere, linked);
    await replaceTree(stagingDir, linked, cancelledAtCheck(Infinity));
    expect((await lstat(linked)).isDirectory()).toBe(true);
    expect(await readFile(join(elsewhere, "keep.txt"), "utf8")).toBe("keep\n");
    expect((await lstat(join(elsewhere, "node_modules", ".bin", "keep"))).isSymbolicLink()).toBe(true);
  });
});

describe("DeviceToolchain: a cancelled install never publishes", () => {
  it("past the deadline after staging: the old tree stays, nothing staged is left, the person reads it took too long", async () => {
    const { registry, toolchain, dataDir } = await setup({ installTimeoutMs: 400 });
    const paths = toolchain.hubPaths();
    await mkdir(join(paths.installDir, "node_modules", "expo-device-hub", "dist", "server"), { recursive: true });
    await mkdir(join(paths.installDir, "node_modules", ".bin"), { recursive: true });
    await writeFile(paths.entryPath, "export const legacy = true;\n");
    await symlink("../expo-device-hub/dist/server/cli.mjs", join(paths.installDir, "node_modules", ".bin", "expo-device-hub"));
    // The last tarball answers only after the deadline: the staging is cut short, never published.
    registry.hang("/tarballs/ws-");
    const error = await toolchain.ensureDeviceHub().catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "timeout" });
    expect(await readFile(paths.entryPath, "utf8")).toContain("legacy");
    expect((await lstat(join(paths.installDir, "node_modules", ".bin", "expo-device-hub"))).isSymbolicLink()).toBe(true);
    expect((await readdir(join(dataDir, "device-tools", "expo-device-hub"))).sort()).toEqual([HUB_SPEC.version]);
  });
});

describe("DeviceToolchain: two toolchains on the same data folder", () => {
  it("the second waits for the first: it neither sweeps the first's staging nor removes its verified tree", async () => {
    const { dataDir, registry, toolchain, another } = await setup();
    const second = another({});
    const toolDir = join(dataDir, "device-tools", "expo-device-hub");
    const release = registry.hold("/tarballs/ws-");
    const first = toolchain.ensureDeviceHub();
    // The first is staging (its last tarball held); the second asks for the same tool meanwhile.
    await vi.waitFor(() => expect(registry.requests).toContain("/tarballs/ws-8.23.1.tgz"));
    const secondDone = second.ensureDeviceHub();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const staging = (await readdir(toolDir)).filter((n) => n.startsWith(".staging-"));
    expect(staging).toHaveLength(1); // the first's, not swept and no second one beside it
    expect(registry.requests.filter((r) => r === "/expo-device-hub")).toHaveLength(1); // the second has not started
    release();
    const [a, b] = await Promise.all([first, secondDone]);
    expect(b).toEqual(a);
    expect(await readFile(a.entryPath, "utf8")).toContain("hub = true");
    expect(await toolchain.isDeviceHubInstalled()).toBe(true);
    expect(registry.requests.filter((r) => r.startsWith("/tarballs/"))).toHaveLength(2); // the second downloaded nothing
    expect(await readdir(toolDir)).toEqual([HUB_SPEC.version]);
  });

  it("a second toolchain past its deadline leaves the first's verified installation intact and installed", async () => {
    const { dataDir, registry, toolchain, another, lock } = await setup();
    const hasty = another({ installTimeoutMs: 50 });
    const release = registry.hold("/tarballs/ws-");
    const first = toolchain.ensureDeviceHub();
    await vi.waitFor(() => expect(registry.requests).toContain("/tarballs/ws-8.23.1.tgz"));
    const second = hasty.ensureDeviceHub();
    // Long past the second's deadline, were it counted from its call: its install has not begun.
    await new Promise((resolve) => setTimeout(resolve, 150));
    release();
    const paths = await first;
    expect(await second).toEqual(paths);
    expect(await readFile(paths.entryPath, "utf8")).toContain("hub = true");
    expect(await toolchain.isDeviceHubInstalled()).toBe(true);
    expect(await readdir(join(dataDir, "device-tools", "expo-device-hub"))).toEqual([HUB_SPEC.version]);

    // A toolchain whose lock differs (the tree is stale for it) and whose own deadline fires while
    // it stages: the first's verified installation stays where it is, still installed.
    const hubKey = `${HUB_SPEC.name}@${HUB_SPEC.version}`;
    const newer: DeviceToolLock = { ...lock, [hubKey]: { ...lock[hubKey]!, "extra@1.0.0": { integrity: sri(Buffer.from("extra")) } } };
    registry.hang("/tarballs/");
    await expect(another({ installTimeoutMs: 50, lock: newer }).ensureDeviceHub()).rejects.toMatchObject({ code: "timeout" });
    expect(await readFile(paths.entryPath, "utf8")).toContain("hub = true");
    expect(await toolchain.isDeviceHubInstalled()).toBe(true);
    expect(await readdir(join(dataDir, "device-tools", "expo-device-hub"))).toEqual([HUB_SPEC.version]);
  });

  it("toolchains on different data folders do not wait for each other", async () => {
    const one = await setup();
    const two = await setup();
    const release = one.registry.hold("/tarballs/ws-");
    const held = one.toolchain.ensureDeviceHub();
    await vi.waitFor(() => expect(one.registry.requests).toContain("/tarballs/ws-8.23.1.tgz"));
    await two.toolchain.ensureDeviceHub(); // not queued behind the held install
    expect(await two.toolchain.isDeviceHubInstalled()).toBe(true);
    release();
    await held;
  });
});

describe("installFailure: one sentence for the person per cause", () => {
  const cases: [unknown, string, RegExp][] = [
    [new RegistryError("http", "x answered HTTP 404", 404), "registry", /ha rifiutato il download .* \(HTTP 404\)/],
    [new RegistryError("http", "proxy 407", 407), "network", /Il proxy chiede di autenticarsi/],
    [new RegistryError("timeout", "slow"), "network", /il registry npm non risponde/],
    [new RegistryError("invalid", "bad json"), "registry", /dati inattesi/],
    [new RegistryError("tls", "certificate refused (SELF_SIGNED_CERT_IN_CHAIN)"), "certificate", /certificato del registry npm non è riconosciuto.*NODE_EXTRA_CA_CERTS/],
    [new NpmInstallError("locked", "ws@^9 is not in the lock"), "registry", /versioni di expo-device-hub .* verificate da Cadrega/],
    [new UnsafeTarballError("Tarball holds a symbolic link"), "unsafe-package", /elementi non ammessi .* annullata per sicurezza/],
    [Object.assign(new Error("no space"), { code: "ENOSPC" }), "failed", /spazio sul disco/],
    [Object.assign(new Error("denied"), { code: "EACCES" }), "failed", /non può scrivere/],
    [new Error("boom"), "failed", /L'installazione di expo-device-hub .* non è riuscita\. \(boom\)$/],
  ];
  it.each(cases)("%s", (error, code, message) => {
    const failure = installFailure(HUB_SPEC, error, 600_000);
    expect(failure.code).toBe(code);
    expect(failure.message).toMatch(message);
  });
});

describe("the shipped lock (deviceToolLock.json)", () => {
  it("pins every tool of deviceToolVersions.json, root included, with sha512 only", () => {
    for (const [name, version] of Object.entries(versions)) {
      const tree = DEVICE_TOOL_LOCK[`${name}@${version}`];
      expect(tree, `${name}@${version}: run node scripts/device-tools-lock.mjs`).toBeDefined();
      expect(tree![`${name}@${version}`]!.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
      for (const [pkg, locked] of Object.entries(tree!)) expect(locked.integrity, pkg).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    }
    expect(Object.keys(DEVICE_TOOL_LOCK).sort()).toEqual(Object.entries(versions).map(([n, v]) => `${n}@${v}`).sort());
  });

  it("holds the native module for both kinds of Mac", () => {
    const hub = Object.keys(DEVICE_TOOL_LOCK[`${HUB_SPEC.name}@${HUB_SPEC.version}`]!);
    expect(hub.some((p) => p.startsWith("@node-datachannel/darwin-arm64@"))).toBe(true);
    expect(hub.some((p) => p.startsWith("@node-datachannel/darwin-x64@"))).toBe(true);
    expect(hub.some((p) => /linux|win32|android/.test(p))).toBe(false);
  });
});

describe("the shipped lock's edges", () => {
  it("every dependency a locked package declares for a Mac is itself locked, at a version that fits", () => {
    for (const [tool, tree] of Object.entries(DEVICE_TOOL_LOCK)) {
      const versionsOf = (name: string) => Object.keys(tree).filter((key) => key.startsWith(`${name}@`) && key.lastIndexOf("@") === name.length).map((key) => key.slice(name.length + 1));
      for (const [pkg, locked] of Object.entries(tree)) {
        for (const [name, range] of Object.entries(locked.dependencies ?? {})) {
          expect(versionsOf(name).length, `${tool}: ${pkg} needs ${name}@${range}`).toBeGreaterThan(0);
        }
      }
    }
    const hub = DEVICE_TOOL_LOCK[`${HUB_SPEC.name}@${HUB_SPEC.version}`]!;
    expect(Object.keys(hub[`${HUB_SPEC.name}@${HUB_SPEC.version}`]!.dependencies ?? {})).toContain("ws");
    expect(hub["@node-datachannel/darwin-arm64@0.33.7"]).toMatchObject({ os: ["darwin"], cpu: ["arm64"] });
  });
});
