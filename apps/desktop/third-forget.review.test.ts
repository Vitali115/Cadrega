/**
 * GPT-6.2 Astra's third reading of e2f53adc (review-tests/third-app.review.test.ts): T2, T3, T4,
 * T4b, and what answers them (packages/connect/src/forget.ts, computer-locks.ts, contacts.ts;
 * rules 3 and 4 of the lead, with the shape Astra and the lead chose).
 *
 * - T3 is copied as she wrote it (import paths only): it holds.
 * - T2 as she wrote it publishes the new pairing with `saveComputer(dir, …)` alone, the way the
 *   command line does with a bare `--computers`. Under rule 3 that save now REFUSES while the old
 *   «Dimentica» is open (nothing tells it which window's folder to remove), so her line throws
 *   before her assertion. Kept as she wrote it up to that line, with the refusal asserted
 *   («T2, bare»); and her scenario run whole with the save the helper makes, which names its data
 *   folder and finishes the old «Dimentica» before it publishes («T2»): her assertion, unchanged.
 * - T4 and T4b were written against `profileInUse` and `lsof +D`, which are gone: a profile in use
 *   is now known by a lock its users hold (computer-locks.ts), not by a scan, so there is no scan to
 *   make incomplete. The same property, said with the lock: a window's process that holds the
 *   folder's use lock makes «Dimentica» refuse with nothing changed, however unreadable a sub-folder
 *   of the profile is (T4b: a REAL second process, the helper's own code `holdComputerWindow`,
 *   holding it; her sub-folder with spaces, a file open in it, chmod 0 on it); and a lock that cannot
 *   be opened or read is a refusal, never «free» (T4: her «incomplete answer with a diagnostic»
 *   becomes the lock's file, or its folder, unreadable). Her stand-in for `lsof` is dropped: nothing
 *   runs it.
 * - Added: a check («Controlla») that returns after «Dimentica», with the same Computer paired again
 *   meanwhile, does not write its contact (and a control where it does, with no «Dimentica»); and
 *   «Dimentica» of a window opened here waits for that window's helper, which goes a moment after
 *   its shell, rather than refusing at once.
 */
import { afterEach, beforeAll, afterAll, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rename, rm, stat, open, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EventEmitter } from "node:events";
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const probing = vi.hoisted(() => ({ gate: null as null | Promise<void>, started: 0 }));
vi.mock("../../packages/connect/src/probe", async (load) => ({
  ...(await load<typeof import("../../packages/connect/src/probe")>()),
  probeComputer: async () => {
    probing.started++;
    await probing.gate;
    return { reach: { state: "reachable", road: "direct", lastContact: 4242, checkedAt: 4242 }, access: { state: "ok" }, version: "test", build: "abc" };
  },
}));
import { actor } from "./computer";
import { finishForgetting, removeComputerFiles } from "./powers";
import { computers } from "./computers";
import { saveComputer } from "../../packages/connect/src/computer-file";
import { contacts, computersDir } from "../../packages/connect/src/app-files";
import { useLockFile } from "../../packages/connect/src/computer-locks";
import { lockRig } from "../../packages/connect/src/lock-rig";

let rig: Awaited<ReturnType<typeof lockRig>>;
beforeAll(async () => {
  rig = await lockRig();
}, 60_000);
afterAll(() => rig?.close());
const roots: string[] = [];
const pin = Buffer.alloc(32, 17).toString("base64url");
async function scratch() {
  const root = await mkdtemp(join(tmpdir(), "third-app-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  probing.gate = null;
  probing.started = 0;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function save(root: string, name: string) {
  return saveComputer(computersDir(root), { name, pin, identity: root, remote: { host: "127.0.0.1", port: 1 } });
}
/** The helper's save: it names its data folder (computers.ts, pairing.ts). */
async function saveAsHelper(root: string, name: string) {
  return saveComputer(computersDir(root), { name, pin, identity: root, remote: { host: "127.0.0.1", port: 1 } }, { data: root });
}
async function interrupted(root: string) {
  const active = await save(root, "Prima");
  const mark = join(computersDir(root), ".staging", "forget-" + pin + ".json");
  await rename(active, mark);
  return { active, mark };
}
const present = (path: string) => stat(path).then(() => true, () => false);

it("T2 finishing an old forget cannot delete a replacement pairing's new profile",async()=>{
  const root=await scratch();
  await interrupted(root);
  await saveAsHelper(root,"Nuovo"); // adapted: her `save(root,"Nuovo")`, the bare save, refuses now («T2, bare» below)
  const profile=join(root,"computers",pin);
  await mkdir(profile,{recursive:true});
  const evidence=join(profile,"new-window-setting");
  await writeFile(evidence,"new value");
  await finishForgetting(actor(),root);
  expect(await readFile(evidence,"utf8").catch(()=>undefined)).toBe("new value");
});

it("T2, bare: as she wrote it, the replacement saved with a bare folder of Computers is refused while the old forget is open", async () => {
  const root = await scratch();
  const { active, mark } = await interrupted(root);
  await expect(save(root, "Nuovo")).rejects.toThrow(/«Dimentica» of this Computer was interrupted/);
  expect(await present(active)).toBe(false);
  expect(await present(mark)).toBe(true);
  // So nothing of a replacement exists for the recovery to remove; it finishes the old one.
  await finishForgetting(actor(), root);
  expect(await present(mark)).toBe(false);
});

it("T3 recovery finishes removal of the contact belonging to the old pairing",async()=>{
  const root=await scratch();
  await contacts(root).record(pin,{at:1000,road:"bridge"});
  const {mark}=await interrupted(root);
  await finishForgetting(actor(),root);
  expect(await stat(mark).catch(()=>null)).toBeNull();
  expect((await contacts(root).read())[pin]).toBeUndefined();
});

it("T4 a lock that cannot be read cannot certify that deletion is safe", async () => {
  const root = await scratch();
  const file = await saveAsHelper(root, "Studio");
  const profile = join(root, "computers", pin);
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, "window-setting"), "kept");
  // The lock's file unreadable (her «incomplete answer»): a refusal, and nothing changed.
  await mkdir(join(root, "connect", ".locks", "profiles"), { recursive: true });
  await writeFile(useLockFile(root, pin), "", { mode: 0o000 });
  try {
    await expect(removeComputerFiles(actor(), root, pin, "Studio")).rejects.toThrow(/non si può dimenticare ora/);
    expect(await present(file)).toBe(true);
    expect(await readFile(join(profile, "window-setting"), "utf8")).toBe("kept");
  } finally {
    await chmod(useLockFile(root, pin), 0o600);
  }
  // The lock's folder unreadable: the same.
  await chmod(join(root, "connect", ".locks", "profiles"), 0o000);
  try {
    await expect(removeComputerFiles(actor(), root, pin, "Studio")).rejects.toThrow();
    expect(await present(file)).toBe(true);
    expect(await present(join(profile, "window-setting"))).toBe(true);
  } finally {
    await chmod(join(root, "connect", ".locks", "profiles"), 0o700);
  }
  // Readable again and held by no one: it goes.
  await removeComputerFiles(actor(), root, pin, "Studio");
  expect(await present(file)).toBe(false);
  expect(await present(profile)).toBe(false);
});

it("T4b a helper-owned hold, with an unreadable subfolder in the profile, remains in use on macOS", async () => {
  const root = await scratch();
  const file = await saveAsHelper(root, "Studio");
  const profile = join(root, "computers", pin),
    sub = join(profile, "A profile with spaces");
  await mkdir(sub, { recursive: true });
  const fd = await open(join(sub, "open-file"), "wx");
  // The window's helper, a process of its own, holding its folder as main.ts does.
  const helper = rig.run("hold", profile, file);
  expect(await helper.line()).toBe("held");
  try {
    await expect(removeComputerFiles(actor(), root, pin, "Studio")).rejects.toThrow(/ancora aperta/);
    await chmod(sub, 0);
    await expect(removeComputerFiles(actor(), root, pin, "Studio")).rejects.toThrow(/ancora aperta/);
    expect(await present(file)).toBe(true);
  } finally {
    await chmod(sub, 0o700);
    await fd.close();
  }
  // Gone, the folder goes with everything else.
  helper.child.kill("SIGKILL");
  await helper.exited;
  await removeComputerFiles(actor(), root, pin, "Studio");
  expect(await present(file)).toBe(false);
  expect(await present(profile)).toBe(false);
}, 30_000);

function service(root: string) {
  return computers({
    data: root,
    coreBundle: join(root, "core.mjs"),
    send: () => {},
    core: { onState: () => () => {}, state: () => undefined, reconcile: async () => ({ state: "off", bridge: null }) },
    powers: {
      openWindow: async () => {
        throw new Error("no window in this test");
      },
      removeFiles: (id: string, name: string) => removeComputerFiles(actor(), root, id, name),
      finishForgetting: () => finishForgetting(actor(), root),
    },
  });
}

it("a check that returns after «Dimentica», with the same Computer paired again meanwhile, does not rewrite its contact", async () => {
  const root = await scratch();
  await writeFile(join(root, "core.mjs"), "// fixture");
  await saveAsHelper(root, "Studio");
  const svc = service(root);
  let release!: () => void;
  probing.gate = new Promise<void>((r) => (release = r));
  try {
    const check = svc.check(pin);
    await vi.waitFor(() => expect(probing.started).toBe(1));
    await svc.forget(pin);
    await saveAsHelper(root, "Di nuovo");
    release();
    await check;
    expect((await contacts(root).read())[pin]).toBeUndefined();
    const [tile] = (await svc.view()).computers;
    expect(tile?.name).toBe("Di nuovo");
    expect(tile?.status.access.state).toBe("unknown");
  } finally {
    release();
    svc.close();
  }
});

it("control: the same check, with no «Dimentica» meanwhile, writes its contact", async () => {
  const root = await scratch();
  await writeFile(join(root, "core.mjs"), "// fixture");
  await saveAsHelper(root, "Studio");
  const svc = service(root);
  try {
    await svc.check(pin);
    expect((await contacts(root).read())[pin]).toMatchObject({ at: 4242, road: "direct" });
    expect((await svc.view()).computers[0]?.status.access.state).toBe("ok");
  } finally {
    svc.close();
  }
});

it("«Dimentica» of a window opened here waits for its helper, which goes a moment after its shell", async () => {
  const root = await scratch();
  await writeFile(join(root, "core.mjs"), "// fixture");
  const file = await saveAsHelper(root, "Studio");
  const profile = join(root, "computers", pin);
  // The window's helper, a process of its own holding the folder; it goes 300 ms after its shell.
  const helper = rig.run("hold", profile, file);
  expect(await helper.line()).toBe("held");
  const shell = Object.assign(new EventEmitter(), {
    exitCode: null as number | null,
    signalCode: null,
    kill: vi.fn(() => {
      shell.exitCode = 0;
      setImmediate(() => shell.emit("exit", 0));
      setTimeout(() => helper.child.kill("SIGKILL"), 300);
      return true;
    }),
  });
  const svc = computers({
    data: root,
    coreBundle: join(root, "core.mjs"),
    shell: "the shell's executable",
    send: () => {},
    core: { onState: () => () => {}, state: () => undefined, reconcile: async () => ({ state: "off", bridge: null }) },
    powers: {
      openWindow: async () => shell as never,
      removeFiles: (id: string, name: string, patience?: number) => removeComputerFiles(actor(), root, id, name, patience),
      finishForgetting: () => finishForgetting(actor(), root),
    },
  });
  try {
    await svc.open(pin);
    await svc.forget(pin);
    expect(shell.kill).toHaveBeenCalledWith("SIGTERM");
    expect(await present(file)).toBe(false);
    expect(await present(profile)).toBe(false);
  } finally {
    svc.close();
  }
}, 30_000);
