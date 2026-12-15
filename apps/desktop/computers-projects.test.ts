import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import * as appFiles from "../../packages/connect/src/app-files";
import { connectSettingsWriter, readAdopted } from "../../packages/connect/src/app-files";
import { computers, type ComputersOptions } from "./computers";

/**
 * «Progetti per gli altri computer» through the helper (step 2): the destination checked and saved
 * with its identity, the owners named, a checkout adopted only with a GitHub origin.
 */
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "computers-projects-")));
  roots.push(root);
  const data = join(root, "data");
  await mkdir(data);
  const coreBundle = join(root, "core.mjs");
  await writeFile(coreBundle, "// fixture");
  const options: ComputersOptions = {
    data,
    coreBundle,
    core: { reconcile: async () => ({ state: "off", bridge: null }), state: () => undefined, onState: () => () => {} },
    send: () => {},
    powers: { openWindow: async () => { throw Error("no window"); }, removeFiles: async () => {}, finishForgetting: async () => {} },
  };
  return { root, data, options, svc: computers(options) };
}
const repo = async (path: string, origin: string) => {
  await mkdir(path, { recursive: true });
  execFileSync("git", ["-C", path, "init", "-q"]);
  execFileSync("git", ["-C", path, "remote", "add", "origin", origin]);
};

it("the destination: checked by the rule, saved with the directory it is; the default again with null", async () => {
  const { root, data, svc } = await fixture();
  try {
    expect((await svc.view()).projects).toMatchObject({ chosen: false, cloneOwners: [], adopted: [] });
    expect((await svc.view()).projects!.destination).toMatch(/Progetti$/);
    await expect(svc.setCloneDestination(data)).rejects.toThrow(/dati di Cadrega/);
    const chosen = join(root, "Cloni");
    await mkdir(chosen);
    await svc.setCloneDestination(chosen);
    expect((await svc.view()).projects).toMatchObject({ destination: chosen, chosen: true });
    expect((await connectSettingsWriter(data).read()).projects.destinationId).toEqual({ dev: expect.any(Number), ino: expect.any(Number) });
    await svc.setCloneDestination(null);
    expect((await svc.view()).projects).toMatchObject({ chosen: false });
  } finally {
    svc.close();
  }
});

it("the clone authorisation: named owners only, none by default; a name GitHub would not take is refused", async () => {
  const { data, svc } = await fixture();
  try {
    await expect(svc.setCloneOwners(["good-owner", "bad owner"])).rejects.toThrow(/non è il nome/);
    expect((await connectSettingsWriter(data).read()).projects.cloneOwners).toEqual([]);
    await svc.setCloneOwners(["Owner", "my-org"]);
    expect((await svc.view()).projects!.cloneOwners).toEqual(["Owner", "my-org"]);
    await svc.setCloneOwners([]);
    expect((await svc.view()).projects!.cloneOwners).toEqual([]);
  } finally {
    svc.close();
  }
});

it("adopting: a checkout whose origin is on GitHub, normalised; anything else refused; taken back", async () => {
  const { root, data, svc } = await fixture();
  try {
    const good = join(root, "work", "good"), other = join(root, "work", "other"), plain = join(root, "work", "plain");
    await repo(good, "git@github.com:Owner/Repo.git");
    await repo(other, "https://gitlab.com/owner/repo");
    await mkdir(plain, { recursive: true });
    await svc.adopt(good);
    expect((await svc.view()).projects!.adopted).toEqual([{ path: good, name: "good", repository: "github.com/owner/repo" }]);
    await expect(svc.adopt(other)).rejects.toThrow(/origine su GitHub/);
    await expect(svc.adopt(plain)).rejects.toThrow(/repository Git/);
    await expect(svc.adopt(data)).rejects.toThrow(/dati di Cadrega/);
    await svc.unadopt(good);
    expect(await readAdopted(data)).toEqual([]);
  } finally {
    svc.close();
  }
});

// GPT-6.2 Astra's eighth reading (her D6): each change is applied to ITS fields inside the one
// serialised write; none writes back a field it read before.
it("the destination and the owners changed at once both stay", async () => {
  const { root, data, svc } = await fixture();
  try {
    const dest = join(root, "clones");
    await mkdir(dest);
    await svc.setCloneOwners(["former-owner"]);
    await Promise.all([svc.setCloneOwners([]), svc.setCloneDestination(dest)]);
    expect((await connectSettingsWriter(data).read()).projects).toMatchObject({ cloneOwners: [], destination: dest });
  } finally {
    svc.close();
  }
});

it("a destination saved late never puts back an owner whose removal was saved meanwhile", async () => {
  const { root, data, options, svc: first } = await fixture();
  first.close();
  const dest = join(root, "target");
  await mkdir(dest);
  const original = appFiles.connectSettingsWriter;
  let release!: () => void, reached!: () => void;
  const resume = new Promise<void>((r) => (release = r)),
    paused = new Promise<void>((r) => (reached = r));
  const spy = vi.spyOn(appFiles, "connectSettingsWriter").mockImplementation((dataDir) => {
    const file = original(dataDir);
    return {
      ...file,
      async patch(change) {
        if (change.projects?.destination === dest) {
          reached();
          await resume;
        }
        return file.patch(change);
      },
    };
  });
  const service = computers(options);
  try {
    await service.setCloneOwners(["former-owner"]);
    const save = service.setCloneDestination(dest);
    await paused;
    await service.setCloneOwners([]);
    expect((await original(data).read()).projects.cloneOwners).toEqual([]);
    release();
    await save;
    expect((await original(data).read()).projects).toMatchObject({ destination: dest, cloneOwners: [] });
  } finally {
    release();
    service.close();
    spy.mockRestore();
  }
});

it("one writer per data folder in a process, whoever asks: one queue", () => {
  expect(connectSettingsWriter("/nowhere/a")).toBe(connectSettingsWriter("/nowhere/a/"));
  expect(appFiles.adoptedWriter("/nowhere/a")).toBe(appFiles.adoptedWriter("/nowhere/a"));
  expect(connectSettingsWriter("/nowhere/a")).not.toBe(connectSettingsWriter("/nowhere/b"));
});
