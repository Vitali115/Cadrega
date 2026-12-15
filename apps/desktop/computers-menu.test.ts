import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { computersDir, connectDir, connectSettingsWriter, identityDir } from "../../packages/connect/src/app-files";
import { TRUST_FILE, trustDevice } from "../../packages/connect/src/trust";
import { readComputer, saveComputer } from "../../packages/connect/src/computer-file";
import { createComputersStore } from "../renderer/src/settings/computersStore";
import { computers, type ComputersOptions } from "./computers";

/**
 * «Apri» and «Lavora in»'s choice of a Computer (one door: `open`) when that Computer's window is
 * open already: it comes forward (the shell started again on the same folder shows the running
 * window and goes: apps/shell/src/instance.rs), and the window kept track of is still the first.
 * F2: right after a pairing is saved here, that Computer is looked at at once.
 */
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const controls = vi.hoisted(() => ({ accept: vi.fn(), probe: vi.fn() }));
vi.mock("../../packages/connect/src/pairing", async (load) => ({ ...(await load<typeof import("../../packages/connect/src/pairing")>()), acceptPairing: controls.accept }));
vi.mock("../../packages/connect/src/probe", async (load) => ({ ...(await load<typeof import("../../packages/connect/src/probe")>()), probeComputer: controls.probe }));

const pin = Buffer.alloc(32, 7).toString("base64url");
const dirs: string[] = [];
afterEach(async () => {
  controls.accept.mockReset();
  controls.probe.mockReset();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function fixture() {
  const data = await mkdtemp(join(tmpdir(), "computers-menu-"));
  dirs.push(data);
  const coreBundle = join(data, "fixture.mjs");
  await writeFile(coreBundle, "// fixture");
  const options: ComputersOptions = {
    data,
    coreBundle,
    shell: "dummy",
    core: { reconcile: async () => ({ state: "off", bridge: null }), state: () => undefined, onState: () => () => {} },
    send: () => {},
    powers: { openWindow: async () => { throw Error("no window"); }, removeFiles: async () => {}, finishForgetting: async () => {} },
  };
  return options;
}
const shellProcess = () => Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null, kill: vi.fn() });

it("a Computer whose window is open comes forward: the shell is started again, the first window stays the one kept", async () => {
  const options = await fixture();
  await saveComputer(computersDir(options.data), { name: "Mac mini", pin, identity: join(options.data, "id"), remote: { host: "127.0.0.1", port: 1 } });
  const first = shellProcess(),
    second = shellProcess();
  const launch = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  options.powers.openWindow = launch;
  const svc = computers(options);
  try {
    await svc.open(pin);
    expect((await svc.view()).computers[0]).toMatchObject({ id: pin, open: true });
    // Today's code returned at once here and nothing came forward; now the second launch asks the first to show.
    await svc.open(pin);
    expect(launch).toHaveBeenCalledTimes(2);
    expect(launch.mock.calls[1]).toEqual(launch.mock.calls[0]);
    // The second launch ends by itself (it only brought the first forward): the window is still open.
    second.exitCode = 0;
    second.emit("exit", 0, null);
    expect((await svc.view()).computers[0].open).toBe(true);
    first.exitCode = 0;
    first.emit("exit", 0, null);
    expect((await svc.view()).computers[0].open).toBe(false);
  } finally {
    svc.close();
  }
});

it("Settings and its menu show old aliases safely, and a rename requires an explicit edit", async () => {
  const options = await fixture();
  const dir = computersDir(options.data);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${pin}.json`);
  const settingsFile = join(connectDir(options.data), "settings.json");
  const old = "A".repeat(65);
  const shown = old.slice(0, 64);
  const pairing = JSON.stringify({ name: old, identity: options.data, pin, remote: "127.0.0.1:1" });
  await writeFile(file, pairing, { mode: 0o600 });
  await writeFile(settingsFile, JSON.stringify({ name: old }), { mode: 0o600 });
  await trustDevice(identityDir(options.data), pin, "Studio");
  const db = new DatabaseSync(join(identityDir(options.data), TRUST_FILE));
  const visitor = "Studio\u202eNord";
  db.prepare("UPDATE devices SET name = ? WHERE fingerprint = ?").run(visitor, pin);
  const launch = vi.fn().mockResolvedValue(shellProcess());
  options.powers.openWindow = launch;
  const svc = computers(options);
  const store = createComputersStore({ ...svc, subscribe: () => () => {} });
  try {
    await store.load();
    expect(store.state.get().view?.thisMac.name).toBe(shown);
    expect(store.state.get().view?.computers[0]).toMatchObject({ id: pin, name: shown, status: { access: { state: "unknown" } } });
    expect(store.state.get().view?.visitors[0]).toMatchObject({ id: pin, name: "Studio Nord" });
    store.startRename("visitor", pin);
    await store.saveRename();
    expect(db.prepare("SELECT name FROM devices WHERE fingerprint = ?").get(pin)?.name).toBe(visitor);
    await store.open(pin);
    expect(launch).toHaveBeenCalledOnce();
    store.startRename("computer", pin);
    expect(store.state.get().rename?.name).toBe(shown);
    await store.saveRename();
    expect(await readFile(file, "utf8")).toBe(pairing);
    await expect(saveComputer(dir, { ...await readComputer(file) })).rejects.toThrow(/name/);
    await expect(saveComputer(dir, await readComputer(file), { from: (current) => current! })).rejects.toThrow(/name/);
    expect(await readFile(file, "utf8")).toBe(pairing);
    const settings = connectSettingsWriter(options.data);
    await expect(settings.patch({ name: old })).rejects.toThrow(/name/);
    await settings.patch({ bridge: null });
    expect(JSON.parse(await readFile(settingsFile, "utf8")).name).toBe(old);
    await store.setName(shown);
    expect(JSON.parse(await readFile(settingsFile, "utf8")).name).toBe(shown);
    store.startRename("computer", pin);
    store.typeRename(shown);
    await store.saveRename();
    expect(JSON.parse(await readFile(file, "utf8")).name).toBe(shown);
  } finally {
    db.close();
    svc.close();
  }
});

it("F2: right after a pairing is saved here, that Computer is looked at at once, without «Controlla»", async () => {
  const options = await fixture();
  await connectSettingsWriter(options.data).patch({ bridge: "ws://127.0.0.1:1", name: "Portatile" });
  let release!: (value: unknown) => void;
  controls.probe.mockImplementation(() => new Promise((resolve) => (release = resolve)));
  controls.accept.mockImplementation(async () => {
    // The pairing saves the Computer, as acceptPairing does at its end.
    await saveComputer(computersDir(options.data), { name: "Mac mini", pin, identity: join(options.data, "id"), remote: { host: "127.0.0.1", port: 1 } });
    return { fingerprint: pin, name: "Mac mini", file: join(computersDir(options.data), `${pin}.json`) };
  });
  const ended: string[] = [];
  options.send = (event) => void (event.kind === "done" && ended.push(event.kind));
  const svc = computers(options);
  try {
    await svc.accept("ABCD123456");
    await vi.waitFor(() => expect(controls.probe).toHaveBeenCalledTimes(1));
    // While it looks: «si collega…», not «non ancora controllato».
    expect((await svc.view()).computers[0].status.reach.state).toBe("connecting");
    release({ reach: { state: "reachable", road: "bridge", lastContact: Date.now(), checkedAt: Date.now() }, access: { state: "ok" }, version: "1", build: "b" });
    await vi.waitFor(async () => expect((await svc.view()).computers[0].status).toMatchObject({ reach: { state: "reachable" }, access: { state: "ok" } }));
    expect(ended).toEqual(["done"]);
  } finally {
    svc.close();
  }
});

it("the shell is told the pairings changed once one is saved here, and once one is forgotten, however each ended", async () => {
  const options = await fixture();
  await connectSettingsWriter(options.data).patch({ bridge: "ws://127.0.0.1:1", name: "Portatile" });
  controls.probe.mockImplementation(() => new Promise(() => {}));
  const file = join(computersDir(options.data), `${pin}.json`);
  const told: boolean[] = [];
  // What the shell would read when told: whether the pairing is there.
  options.pairingsChanged = () => void readFile(file).then(() => told.push(true), () => told.push(false));
  // «Dimentica»'s files, as forget.ts removes the pairing.
  options.powers.removeFiles = async () => rm(file);
  controls.accept.mockImplementationOnce(async () => {
    await saveComputer(computersDir(options.data), { name: "Mac mini", pin, identity: join(options.data, "id"), remote: { host: "127.0.0.1", port: 1 } });
    return { fingerprint: pin, name: "Mac mini", file };
  });
  const svc = computers(options);
  try {
    await svc.accept("ABCD123456");
    await vi.waitFor(() => expect(told).toEqual([true]));
    await svc.forget(pin);
    await vi.waitFor(() => expect(told).toEqual([true, false]));
    // A pairing that failed halfway is told too: the shell reads the files, never this word.
    controls.accept.mockImplementationOnce(async () => {
      throw new Error("the relay went");
    });
    await svc.accept("ABCD123456");
    await vi.waitFor(() => expect(told).toEqual([true, false, false]));
  } finally {
    svc.close();
  }
});
