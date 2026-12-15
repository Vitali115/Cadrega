import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { closeSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { computersDir, contacts } from "./app-files";
import { holdComputerWindow, takeUseLock, useLockFile, WindowOpen, withPublicationLock } from "./computer-locks";
import { readComputer, saveComputer } from "./computer-file";
import { finishOpenForgets, forgetComputer, forgetMark } from "./forget";
import { lockRig } from "./lock-rig";
import { readCatalog, writeCatalog } from "./catalogs";
import { incarnationText, pairingSeen, underPairing } from "./contacts";

/**
 * The locks of a paired Computer between processes (computer-locks.ts, forget.ts; GPT-6.2 Astra's
 * third reading, rules 3 and 4): the publication lock shared by the helper and the command line,
 * the use lock held by a window's processes, and «Dimentica»'s order under both.
 */
let rig: Awaited<ReturnType<typeof lockRig>>;
beforeAll(async () => {
  rig = await lockRig();
}, 60_000);
afterAll(() => rig?.close());
const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});
async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "forget-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const pin = Buffer.alloc(32, 9).toString("base64url");
const computer = (data: string, name: string) => ({ name, pin, identity: data, remote: { host: "127.0.0.1", port: 1 } });
const present = (path: string) => stat(path).then(() => true, () => false);

async function pairedWindow(data: string) {
  const file = await saveComputer(computersDir(data), computer(data, "Prima"), { data });
  const mark = forgetMark(computersDir(data), pin);
  const profile = join(data, "computers", pin);
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, "old-window-setting"), "old");
  await contacts(data).record(pin, { at: 1000, road: "bridge" });
  return { file, mark, profile };
}

/** A «Dimentica» interrupted after its first step: the old pairing in its mark, its window's folder and its contact still there. */
async function interrupted(data: string) {
  const window = await pairedWindow(data);
  await rename(window.file, window.mark);
  return window;
}

for (const second of ["the command line, with a bare folder", "another helper, with its data folder"] as const)
  it(`two processes publish the same Computer at once with a «Dimentica» open: one finishes it whole first, ${second} waits, then publishes`, async () => {
    const data = await scratch();
    const { file, mark, profile } = await interrupted(data);
    // The helper's save, held inside the lock once it has finished the open «Dimentica».
    const first = rig.run("save", computersDir(data), data, pin, "Uno", "wait");
    expect(await first.line()).toBe("inside");
    expect(await present(mark)).toBe(false);
    expect(await present(profile)).toBe(false);
    expect((await contacts(data).read())[pin]).toBeUndefined();
    expect(await present(file)).toBe(false);
    // The second process, started now: it waits for the lock (it neither reads the mark the first
    // is finishing nor publishes beside it).
    const other = rig.run("save", computersDir(data), second.startsWith("another") ? data : "", pin, "Due");
    const early = await Promise.race([other.exited.then(() => "exited"), new Promise((r) => setTimeout(() => r("waiting"), 400))]);
    expect(early).toBe("waiting");
    expect(await present(file)).toBe(false);
    first.child.stdin.write("go\n");
    expect(await first.exited).toBe(0);
    expect(await other.exited).toBe(0);
    expect((await other.line()).startsWith("saved ")).toBe(true);
    // Published one after the other: the second's is the one there.
    expect((await readComputer(file)).name).toBe("Due");
    expect(await present(mark)).toBe(false);
  }, 30_000);

it("a save with a bare folder of Computers refuses over an open «Dimentica» and leaves it as it is", async () => {
  const data = await scratch();
  const { file, mark, profile } = await interrupted(data);
  await expect(saveComputer(computersDir(data), computer(data, "Nuovo"))).rejects.toThrow(/«Dimentica» of this Computer was interrupted/);
  expect(await present(file)).toBe(false);
  expect(await present(mark)).toBe(true);
  expect(await readFile(join(profile, "old-window-setting"), "utf8")).toBe("old");
  expect((await contacts(data).read())[pin]).toBeDefined();
  // Given the data folder, the same save finishes it, then publishes.
  await saveComputer(computersDir(data), computer(data, "Nuovo"), { data });
  expect(await present(mark)).toBe(false);
  expect(await present(profile)).toBe(false);
  expect((await contacts(data).read())[pin]).toBeUndefined();
  expect((await readComputer(file)).name).toBe("Nuovo");
});

it("a save names its data folder exactly: another folder of Computers is refused", async () => {
  const data = await scratch(), elsewhere = await scratch();
  await expect(saveComputer(computersDir(elsewhere), computer(data, "Nuovo"), { data })).rejects.toThrow(/is not the folder of Computers of/);
  expect(await readdir(computersDir(elsewhere))).toEqual([".staging"]);
});

it("the command line's pair-accept with a bare --computers pairs nothing over an open «Dimentica», before any network", async () => {
  const data = await scratch();
  const { mark } = await interrupted(data);
  const bundle = join(await scratch(), "connect.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL("./main.ts", import.meta.url))],
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    outfile: bundle,
    logLevel: "silent",
    banner: { js: 'import { createRequire as __nodeRequire } from "node:module"; const require = __nodeRequire(import.meta.url);' },
  });
  // A relay address nothing listens on: the refusal comes before it would be dialled.
  const child = spawn(process.execPath, [bundle, "pair-accept", "--identity", join(data, "connect", "identity"), "--relay", "ws://127.0.0.1:9", "--code", "4K7Q29MXA3", "--computers", computersDir(data)], { stdio: ["ignore", "pipe", "pipe"] });
  let err = "";
  child.stderr.on("data", (d: Buffer) => (err += d));
  const [code] = await once(child, "exit");
  expect(code).toBe(1);
  expect(err).toMatch(/«Dimentica» was interrupted/);
  expect(err).toContain(`forget-${pin}.json`);
  expect(err).not.toMatch(/relay|ECONNREFUSED/i);
  expect(await present(mark)).toBe(true);
  expect(await readdir(computersDir(data))).toEqual([".staging"]);
  // Nothing made for an identity either: it stopped first.
  expect(await present(join(data, "connect", "identity"))).toBe(false);
}, 60_000);

it("«Dimentica» in order: refused with nothing changed while a window holds the folder; whole once it has gone", async () => {
  const data = await scratch();
  const file = await saveComputer(computersDir(data), computer(data, "Studio"), { data });
  const profile = join(data, "computers", pin);
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, "window-setting"), "kept");
  await contacts(data).record(pin, { at: 1, road: "direct" });
  const window = rig.run("hold", profile, file);
  expect(await window.line()).toBe("held");
  await expect(forgetComputer(data, pin, "Studio")).rejects.toThrow(/Una finestra su «Studio» è ancora aperta/);
  expect(await present(file)).toBe(true);
  expect(await present(forgetMark(computersDir(data), pin))).toBe(false);
  expect(await readFile(join(profile, "window-setting"), "utf8")).toBe("kept");
  expect((await contacts(data).read())[pin]).toBeDefined();
  window.child.kill("SIGKILL");
  await window.exited;
  await forgetComputer(data, pin, "Studio");
  expect(await present(file)).toBe(false);
  expect(await present(profile)).toBe(false);
  expect((await contacts(data).read())[pin]).toBeUndefined();
  expect(await present(forgetMark(computersDir(data), pin))).toBe(false);
  // The lock files stay: a lock removed and made again would be another file.
  expect(await present(useLockFile(data, pin))).toBe(true);
}, 30_000);

it("the recovery leaves a mark a window still holds, and finishes it (folder, contact, mark) once it has gone", async () => {
  const data = await scratch();
  const { file, mark, profile } = await pairedWindow(data);
  const held = holdComputerWindow(profile, file);
  try {
    await rename(file, mark);
    await finishOpenForgets(data);
    expect(await present(mark)).toBe(true);
    expect(await present(profile)).toBe(true);
  } finally {
    closeSync(held);
  }
  await finishOpenForgets(data);
  expect(await present(mark)).toBe(false);
  expect(await present(profile)).toBe(false);
  expect((await contacts(data).read())[pin]).toBeUndefined();
});

it("a mark beside a pairing written without the lock is older than it: only the mark goes, never that pairing's folder or contact", async () => {
  const data = await scratch();
  const { mark, profile } = await interrupted(data);
  const raw = join(computersDir(data), `${pin}.json`);
  await writeFile(raw, JSON.stringify(computer(data, "Scritto senza lock")), { mode: 0o600 });
  await finishOpenForgets(data);
  expect(await present(mark)).toBe(false);
  expect(await readFile(join(profile, "old-window-setting"), "utf8")).toBe("old");
  expect((await contacts(data).read())[pin]).toBeDefined();
  expect(await present(raw)).toBe(true);
});

it("the use lock: shared holders coexist and keep «Dimentica» out; a lock that cannot be opened is a refusal, never «free»", async () => {
  const data = await scratch();
  const file = await saveComputer(computersDir(data), computer(data, "Studio"), { data });
  const profile = join(data, "computers", pin);
  const shell = holdComputerWindow(profile, file), helper = holdComputerWindow(profile, file);
  await expect(takeUseLock(data, pin)).rejects.toBeInstanceOf(WindowOpen);
  closeSync(shell);
  // The helper outliving its shell still holds it.
  await expect(takeUseLock(data, pin)).rejects.toBeInstanceOf(WindowOpen);
  closeSync(helper);
  const forgetting = await takeUseLock(data, pin);
  // While «Dimentica» holds it, a window does not start.
  expect(() => holdComputerWindow(profile, file)).toThrow(/being forgotten/);
  await forgetting.release();
  // Unreadable: refused, and not as a window open.
  await chmod(useLockFile(data, pin), 0o000);
  cleanup.push(() => chmod(useLockFile(data, pin), 0o600).catch(() => {}));
  const refusal = await takeUseLock(data, pin).then(() => undefined, (error: unknown) => error);
  expect(refusal).toBeInstanceOf(Error);
  expect(refusal).not.toBeInstanceOf(WindowOpen);
  await expect(forgetComputer(data, pin, "Studio")).rejects.toThrow(/il lock della sua finestra non si prende/);
  expect(await present(file)).toBe(true);
});

it("a window's helper does not start on a pairing gone, another key's, or a «Dimentica» open", async () => {
  const data = await scratch();
  const file = await saveComputer(computersDir(data), computer(data, "Studio"), { data });
  const profile = join(data, "computers", pin);
  await mkdir(join(data, "connect", "computers", ".staging"), { recursive: true });
  await writeFile(forgetMark(computersDir(data), pin), "{}");
  expect(() => holdComputerWindow(profile, file)).toThrow(/«Dimentica» of this Computer is open/);
  await rm(forgetMark(computersDir(data), pin));
  // A pairing other than the folder's own (the door's rule: GPT-6.2 Astra's eighth reading) is refused before it is read.
  expect(() => holdComputerWindow(profile, join(computersDir(data), "missing.json"))).toThrow(/is not this window's/);
  const other = Buffer.alloc(32, 1).toString("base64url");
  expect(() => holdComputerWindow(join(data, "computers", other), file)).toThrow(/is not this window's/);
  expect(() => holdComputerWindow(join(data, "elsewhere", pin), file)).toThrow(/is not a Computer's/);
  // Each refusal let go of what it took: «Dimentica» can take it.
  await (await takeUseLock(data, pin)).release();
});

it("the publication lock is one per key: another key's save does not wait", async () => {
  const data = await scratch();
  await mkdir(computersDir(data), { recursive: true });
  let release!: () => void;
  const held = withPublicationLock(computersDir(data), pin, () => new Promise<void>((r) => (release = r)));
  await new Promise((r) => setTimeout(r, 50));
  const other = Buffer.alloc(32, 2).toString("base64url");
  await saveComputer(computersDir(data), { ...computer(data, "Altro"), pin: other }, { data });
  const same = saveComputer(computersDir(data), computer(data, "Stesso"), { data });
  const early = await Promise.race([same.then(() => "saved"), new Promise((r) => setTimeout(() => r("waiting"), 200))]);
  expect(early).toBe("waiting");
  release();
  await held;
  await same;
  expect((await readComputer(join(computersDir(data), `${pin}.json`))).name).toBe("Stesso");
});

/** `pin`'s catalog saved as the broker saves it (catalogs.ts), and a leftover of a save cut short beside it. */
async function savedCatalog(data: string) {
  const seen = await pairingSeen(data, pin);
  const incarnation = seen ? incarnationText(seen) : "1:1:1";
  if (seen) await underPairing(data, pin, seen, (hold) => writeCatalog(hold, data, pin, { incarnation, seenAt: 1, total: 1, rows: [] }));
  const leftover = join(data, "connect", "catalogs", ".staging", `${pin}-0123456789abcdef.json`);
  const other = join(data, "connect", "catalogs", ".staging", `${Buffer.alloc(32, 7).toString("base64url")}-0123456789abcdef.json`);
  await mkdir(dirname(leftover), { recursive: true, mode: 0o700 });
  await writeFile(leftover, "{}", { mode: 0o600 });
  await writeFile(other, "{}", { mode: 0o600 });
  return { leftover, other };
}

it("«Dimentica» takes the saved catalog after the contact and before the mark: refused, nothing goes; whole, it goes with what its saves left, another Computer's never", async () => {
  const data = await scratch();
  const file = await saveComputer(computersDir(data), computer(data, "Studio"), { data });
  const profile = join(data, "computers", pin);
  await mkdir(profile, { recursive: true });
  const { leftover, other } = await savedCatalog(data);
  expect(await readCatalog(data, pin)).toBeDefined();
  const window = rig.run("hold", profile, file);
  expect(await window.line()).toBe("held");
  await expect(forgetComputer(data, pin, "Studio")).rejects.toThrow(/ancora aperta/);
  expect(await readCatalog(data, pin)).toBeDefined();
  expect(await present(leftover)).toBe(true);
  window.child.kill("SIGKILL");
  await window.exited;
  await forgetComputer(data, pin, "Studio");
  expect(await readCatalog(data, pin)).toBeUndefined();
  expect(await present(leftover)).toBe(false);
  expect(await present(other)).toBe(true);
  expect(await present(forgetMark(computersDir(data), pin))).toBe(false);
}, 30_000);

it("«Dimentica» takes every road state file of the Computer, one per process, and the one name of before; another Computer's never", async () => {
  const data = await scratch();
  await saveComputer(computersDir(data), computer(data, "Studio"), { data });
  const roads = join(data, "connect", "roads");
  await mkdir(roads, { recursive: true, mode: 0o700 });
  const other = Buffer.alloc(32, 7).toString("base64url");
  const names = [`${pin}.chat.101.json`, `${pin}.chat.202.json`, `${pin}.screen.303.json`, `${pin}.chat.json`, `${other}.chat.101.json`, `${pin}.chat.notes.json`];
  for (const name of names) await writeFile(join(roads, name), "{}", { mode: 0o600 });
  await forgetComputer(data, pin, "Studio");
  expect((await readdir(roads)).sort()).toEqual([`${other}.chat.101.json`, `${pin}.chat.notes.json`].sort());
});

it("a save that comes after «Dimentica» writes nothing: the pairing it was decided on is gone", async () => {
  const data = await scratch();
  await saveComputer(computersDir(data), computer(data, "Studio"), { data });
  const seen = (await pairingSeen(data, pin))!;
  await forgetComputer(data, pin, "Studio");
  const kept = await underPairing(data, pin, seen, (hold) => writeCatalog(hold, data, pin, { incarnation: incarnationText(seen), seenAt: 1, total: 0, rows: [] }));
  expect(kept.done).toBe(false);
  expect(await readCatalog(data, pin)).toBeUndefined();
  // Paired again meanwhile: another incarnation, still nothing for the old one.
  await saveComputer(computersDir(data), computer(data, "Studio"), { data });
  expect((await underPairing(data, pin, seen, async () => true)).done).toBe(false);
});

it("the recovery of an interrupted «Dimentica» takes the saved catalog too", async () => {
  const data = await scratch();
  const { mark } = await interrupted(data);
  const { leftover } = await savedCatalog(data);
  await mkdir(join(data, "connect", "catalogs"), { recursive: true, mode: 0o700 });
  await writeFile(join(data, "connect", "catalogs", `${pin}.json`), "{}", { mode: 0o600 });
  await finishOpenForgets(data);
  expect(await present(mark)).toBe(false);
  expect(await present(join(data, "connect", "catalogs", `${pin}.json`))).toBe(false);
  expect(await present(leftover)).toBe(false);
});

it.runIf(process.platform === "linux")("interoperates with an independent util-linux flock after the one-shot helper exits", async () => {
  const data = await scratch();
  const file = useLockFile(data, pin);
  const held = await takeUseLock(data, pin);
  const tryShared = () => spawnSync("/usr/bin/flock", ["-s", "-n", "-E", "42", file, "/bin/true"]).status;
  try {
    expect(tryShared()).toBe(42);
  } finally {
    await held.release();
  }
  expect(tryShared()).toBe(0);
});
