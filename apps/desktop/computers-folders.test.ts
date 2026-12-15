import { mkdir, mkdtemp, readFile, realpath, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { connectSettingsWriter, FOLDER_ROOTS_ADDED_MAX } from "../../packages/connect/src/app-files";
import { computers, type ComputersOptions } from "./computers";

/**
 * Delivery 2, «Cartelle per gli altri computer» through this Mac's own helper: a parent folder
 * checked by the one rule (core/folder-rule.ts `admitAddedRoot`) and saved with the directory it is;
 * no two added folders nest; at most 64; «Togli» never touches the folder; this Mac's core told at
 * once; the «Cadrega projects» folder as the core says it. Real temporary folders; no live data.
 */
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture(cadrega: { path: string; made: boolean } | null | "silent" | undefined = undefined) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "computers-folders-")));
  roots.push(root);
  const data = join(root, "data");
  await mkdir(data);
  const coreBundle = join(root, "core.mjs");
  await writeFile(coreBundle, "// fixture");
  const told: boolean[] = [];
  const events: string[] = [];
  const options: ComputersOptions = {
    data,
    coreBundle,
    core: {
      reconcile: async () => ({ state: "off", bridge: null }),
      state: () => undefined,
      onState: () => () => {},
      places: async (changed) => {
        told.push(changed);
        if (cadrega === "silent") throw new Error("Il core di questo Mac non ha risposto");
        return cadrega === undefined ? { path: join(root, "Cadrega Progetti"), made: false } : cadrega;
      },
    },
    send: (event) => void events.push(event.kind),
    powers: { openWindow: async () => { throw Error("no window"); }, removeFiles: async () => {}, finishForgetting: async () => {} },
  };
  const svc = computers(options);
  const saved = async () => (await connectSettingsWriter(data).read()).projects.folderRoots;
  const p = (...parts: string[]) => join(root, ...parts);
  return { root, data, svc, told, events, saved, p };
}
const settle = () => new Promise((r) => setTimeout(r, 20));

it("adds a parent folder checked by the rule, with the directory it is; the view says it present, and the core's «Cadrega projects»", async () => {
  const { svc, saved, p, told, events } = await fixture();
  try {
    expect((await svc.view()).folders).toEqual({ cadrega: { path: p("Cadrega Progetti"), made: false }, added: [] });
    // The clone destination not chosen is the same folder, as the core says it (the shell names the chats' folder only to the core).
    expect((await svc.view()).projects).toMatchObject({ destination: p("Cadrega Progetti"), chosen: false });
    await mkdir(p("Lavoro", "clienti"), { recursive: true });
    await svc.addFolderRoot(p("Lavoro"));
    await settle();
    expect(await saved()).toEqual([{ path: p("Lavoro"), dev: expect.any(Number), ino: expect.any(Number) }]);
    expect((await svc.view()).folders!.added).toEqual([{ path: p("Lavoro"), name: "Lavoro", present: true }]);
    // The core was told at once (`connect.places`), and the page read the view again, before and after its answer.
    expect(told.filter(Boolean)).toHaveLength(1);
    expect(events.filter((e) => e === "view").length).toBeGreaterThanOrEqual(2);
  } finally {
    svc.close();
  }
});

it("refuses with its reason, saving nothing: reserved, a link, hidden, not a folder, missing, the disk's root", async () => {
  const { svc, saved, p, data } = await fixture();
  try {
    await mkdir(p("Vera"));
    await mkdir(p(".nascosta", "dentro"), { recursive: true });
    await symlink(p("Vera"), p("Scorciatoia"));
    await writeFile(p("file.txt"), "x");
    await expect(svc.addFolderRoot(data)).rejects.toThrow(/dati di Cadrega/);
    await expect(svc.addFolderRoot(join(data, "connect"))).rejects.toThrow();
    await expect(svc.addFolderRoot(p("Scorciatoia"))).rejects.toThrow(/collegamento/);
    await expect(svc.addFolderRoot(p(".nascosta"))).rejects.toThrow(/nascosta/);
    await expect(svc.addFolderRoot(p(".nascosta", "dentro"))).rejects.toThrow(/nascosta/);
    await expect(svc.addFolderRoot(p("file.txt"))).rejects.toThrow(/non è una cartella/);
    await expect(svc.addFolderRoot(p("manca"))).rejects.toThrow(/non c'è/);
    await expect(svc.addFolderRoot("/")).rejects.toThrow(/disco intero/);
    expect(await saved()).toEqual([]);
  } finally {
    svc.close();
  }
});

it("no two added folders nest: one inside is refused, one holding takes their place; the same again is saved as it is now", async () => {
  const { svc, saved, p } = await fixture();
  try {
    await mkdir(p("Lavoro", "clienti", "acme"), { recursive: true });
    await mkdir(p("Lavoro", "interni"), { recursive: true });
    await svc.addFolderRoot(p("Lavoro", "clienti"));
    await svc.addFolderRoot(p("Lavoro", "interni"));
    await expect(svc.addFolderRoot(p("Lavoro", "clienti", "acme"))).rejects.toThrow(/già raggiungibile.*«clienti»/);
    await svc.addFolderRoot(p("Lavoro"));
    expect((await saved()).map((r) => r.path)).toEqual([p("Lavoro")]);
    // Replaced under its name: not present; added again, the directory it is now.
    await rmdir(p("Lavoro", "clienti", "acme"));
    await rmdir(p("Lavoro", "clienti"));
    await rmdir(p("Lavoro", "interni"));
    const before = (await saved())[0]!;
    await rmdir(p("Lavoro"));
    await mkdir(p("Lavoro"));
    expect((await svc.view()).folders!.added).toEqual([{ path: p("Lavoro"), name: "Lavoro", present: false }]);
    await svc.addFolderRoot(p("Lavoro"));
    const after = (await saved())[0]!;
    expect(after.ino === before.ino && after.dev === before.dev).toBe(false);
    expect((await svc.view()).folders!.added).toEqual([{ path: p("Lavoro"), name: "Lavoro", present: true }]);
  } finally {
    svc.close();
  }
});

it("at most 64; two at once are both saved; «Togli» takes it off the list and never touches the folder", async () => {
  const { svc, saved, p, told } = await fixture();
  try {
    for (let i = 0; i < FOLDER_ROOTS_ADDED_MAX + 1; i++) await mkdir(p(`c${i}`));
    await Promise.all(Array.from({ length: FOLDER_ROOTS_ADDED_MAX }, (_, i) => svc.addFolderRoot(p(`c${i}`))));
    expect(await saved()).toHaveLength(FOLDER_ROOTS_ADDED_MAX);
    await expect(svc.addFolderRoot(p(`c${FOLDER_ROOTS_ADDED_MAX}`))).rejects.toThrow(/al massimo 64/);
    await writeFile(p("c0", "lavoro.txt"), "resta");
    await svc.removeFolderRoot(p("c0"));
    await svc.removeFolderRoot(p("mai-aggiunta"));
    expect((await saved()).map((r) => r.path)).not.toContain(p("c0"));
    expect(await saved()).toHaveLength(FOLDER_ROOTS_ADDED_MAX - 1);
    expect(await readFile(p("c0", "lavoro.txt"), "utf8")).toBe("resta");
    await settle();
    expect(told.filter(Boolean).length).toBe(FOLDER_ROOTS_ADDED_MAX + 2);
  } finally {
    svc.close();
  }
});

it("the «Cadrega projects» folder is the core's word: none when its layout gives none, or while it does not answer; adding still works", async () => {
  for (const said of [null, "silent"] as const) {
    const { svc, saved, p } = await fixture(said);
    try {
      expect((await svc.view()).folders).toEqual({ cadrega: null, added: [] });
      await mkdir(p("Lavoro"));
      await svc.addFolderRoot(p("Lavoro"));
      expect(await saved()).toHaveLength(1);
    } finally {
      svc.close();
    }
  }
});

it("only this Mac's own window: both commands behind `computer.admin` and the files' rule, a path never cut; the page of a window on another Computer has no bridge", () => {
  const main = readFileSync(join(__dirname, "main.ts"), "utf8");
  expect(main).toMatch(/addFolderRoot: \(path\) => ownFolders\(\(\) => service\.addFolderRoot\(folderPath\(path\)\)\),/);
  expect(main).toMatch(/removeFolderRoot: \(path\) => ownFolders\(\(\) => service\.removeFolderRoot\(folderPath\(path\)\)\),/);
  expect(main).toMatch(/const ownFolders = <T,>\(run: \(\) => Promise<T>\) => \{\n\s+localOnly\(t\("desktop\.localOnly\.folders"\), actor\(\)\);\n\s+return run\(\);/);
  expect(JSON.parse(readFileSync(join(__dirname, "../../packages/i18n/locales/it/desktop.json"), "utf8"))["desktop.localOnly.folders"]).toBe("Le cartelle per gli altri computer");
  expect(main).toMatch(/ipcMain\.handle\(`computers\.\$\{name\}`, async \(event, \.\.\.args: unknown\[\]\) => \{\s*const done = helperWork\.begin\("computers request"\);\s*try \{\s*await allowed\(event\);\s*return await handle\(\.\.\.args\);\s*\} finally \{\s*done\(\);\s*\}\s*\}\);/);
  expect(main).toMatch(/const allowed = async[^\n]*\n[^\n]*\n\s+await need\("computer\.admin", actor\(\)\);/);
  expect(main).toMatch(/value\.length > 4096\) throw new Error/);
  const preload = readFileSync(join(__dirname, "preload.ts"), "utf8");
  expect(preload).toMatch(/computers: COMPUTER \? undefined : \{/);
  expect(preload).toMatch(/addFolderRoot: \(path: string\) => ipcRenderer\.invoke\("computers\.addFolderRoot", path\),/);
});
