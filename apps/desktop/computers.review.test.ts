import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { copyFile, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

/**
 * GPT-6.2 Astra's reading of step A at 9831d712 (review-tests/helper.review.test.ts and
 * lifecycle.review.test.ts), the proofs about Settings › Computer's helper that still hold after
 * the step was cut down. Adapted only where the helper's options changed: no supervisor, no
 * `app` (restart, quit), the core asked through `core`; «Dimentica»'s files take a name. A6 runs
 * the real «Dimentica» (powers.ts) against a window's profile lock held by another process, where
 * her stub could not see the lock; since her third reading (rule 4) that lock is the profile's use
 * lock (connect/.locks/profiles/<key>.lock), which the window's shell holds SHARED (flock, as
 * apps/shell/src/computer_hold.rs takes it), no longer `shell.lock`. A12 stands in for the core
 * instead of leaving it out.
 * The proofs of what the cut removed (A1, A4, A4b, A11, A14, A18, A19, A20, A21) stay in
 * review-tests/ for the step that brings a Mac reachable with Cadrega closed.
 */
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const offer = vi.hoisted(() => vi.fn());
vi.mock("../../packages/connect/src/pairing", async (load) => ({ ...(await load<typeof import("../../packages/connect/src/pairing")>()), offerPairing: offer }));

const { computers } = await import("./computers");
const { removeComputerFiles } = await import("./powers");
const { actor } = await import("./computer");
const { saveComputer } = await import("../../packages/connect/src/computer-file");
const { computersDir, connectSettingsWriter, contacts, identityDir } = await import("../../packages/connect/src/app-files");
const { accessSay, canOpen } = await import("../../apps/renderer/src/settings/computersWords");
const { buildOf, releaseOf } = await import("../../packages/core/src/resident");
const { readableVersion } = await import("../../packages/connect/src/probe");
const { withRoom, roomAt } = await import("../../packages/connect/src/room");
const { useLockFile } = await import("../../packages/connect/src/computer-locks");
import type { ComputersOptions, CoreConnect } from "./computers";
import type { HostState } from "../../packages/core/src/connect-host";

const dirs: string[] = [];
const after: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of after.splice(0).reverse()) await step();
  offer.mockReset();
  await Promise.all(dirs.splice(0).map((p) => rm(p, { recursive: true, force: true })));
});
const pin = Buffer.alloc(32, 1).toString("base64url");
function core(state?: HostState): CoreConnect {
  return { reconcile: async () => state ?? { state: "off", bridge: null }, state: () => state, onState: () => () => {} };
}
async function fixture(state?: HostState) {
  const data = await mkdtemp(join(tmpdir(), "computer-review-"));
  dirs.push(data);
  const coreBundle = join(data, "fixture.mjs");
  await writeFile(coreBundle, "// fixture");
  const options: ComputersOptions = {
    data,
    coreBundle,
    shell: "dummy",
    core: core(state),
    send: () => {},
    powers: { openWindow: async () => { throw Error("No window in this test"); }, removeFiles: async () => {}, finishForgetting: async () => {} },
  };
  return { options };
}
async function pairFixture(data: string) {
  return saveComputer(computersDir(data), { name: "Studio", pin, identity: join(data, "fake-identity"), remote: { host: "127.0.0.1", port: 1 } });
}
function standIn() {
  return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, kill: vi.fn() });
}

it("A5 a second open while the first launch is pending shares its child", async () => {
  const { options } = await fixture();
  await pairFixture(options.data);
  const child = standIn();
  let release!: () => void;
  const wait = new Promise<void>((r) => { release = r; });
  const launch = vi.fn(async () => { await wait; return child as any; });
  options.powers.openWindow = launch;
  const svc = computers(options);
  const attempts = [svc.open(pin), svc.open(pin)];
  try { await vi.waitFor(() => expect(launch).toHaveBeenCalled(), { interval: 5 }); await new Promise((r) => setTimeout(r, 20)); }
  finally { release(); await Promise.all(attempts); }
  expect(launch).toHaveBeenCalledTimes(1);
});

it("A6 a reopened helper cannot forget an active detached window's profile (its lock held by another process)", async () => {
  const { options } = await fixture();
  await pairFixture(options.data);
  // A window on that Computer, opened by a helper that is gone: its shell holds its profile's lock, shared.
  const profile = join(options.data, "computers", pin);
  await mkdir(profile, { recursive: true });
  const lock = useLockFile(options.data, pin);
  const holder = spawn(
    process.execPath,
    ["-e", 'const fs = require("fs"); fs.mkdirSync(require("path").dirname(process.argv[1]), { recursive: true }); fs.openSync(process.argv[1], fs.constants.O_RDONLY | fs.constants.O_CREAT | 0x10 | fs.constants.O_NONBLOCK, 0o600); console.log("held"); setInterval(() => {}, 1e9);', lock],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  after.push(() => holder.kill("SIGKILL"));
  await new Promise((r) => holder.stdout!.once("data", r));
  options.powers.removeFiles = (id, name) => removeComputerFiles(actor(), options.data, id, name);
  const next = computers(options);
  await expect(next.forget(pin)).rejects.toThrow(/ancora aperta/);
  expect(existsSync(profile)).toBe(true);
  expect(existsSync(join(computersDir(options.data), `${pin}.json`))).toBe(true);
  // Closed, it goes.
  holder.kill("SIGKILL");
  await new Promise((r) => holder.once("exit", r));
  await next.forget(pin);
  expect(existsSync(profile)).toBe(false);
});

it("A7 an unreadable pairing is never described as access confirmed", async () => {
  const { options } = await fixture();
  const dir = computersDir(options.data);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, pin + ".json"), "{}", { mode: 0o600 });
  const view = await computers(options).view();
  expect(view.computers).toHaveLength(1);
  expect(accessSay(view.computers[0]!.status)).not.toBe("ti fa entrare");
});

it("A10 identical core bundles with different modification times can be opened", async () => {
  const { options } = await fixture();
  await pairFixture(options.data);
  const another = join(options.data, "copy.mjs");
  await copyFile(options.coreBundle, another);
  await utimes(another, 86400, 86400);
  expect(buildOf(another)).toBe(buildOf(options.coreBundle));
  // Adapted: the contact now keeps the build whole beside its readable label (A10's correction).
  await contacts(options.data).record(pin, { at: Date.now(), road: "direct", version: readableVersion({ release: releaseOf(another), build: buildOf(another) }), build: buildOf(another) });
  const [tile] = (await computers(options).view()).computers;
  expect(canOpen(tile!)).toBe(true);
});

it("A12 an offer does not use the old bridge after a new address has been saved", async () => {
  const { options } = await fixture({ state: "reachable", bridge: "ws://127.0.0.1:8082" });
  const data = options.data;
  const old = "ws://127.0.0.1:8081", wanted = "ws://127.0.0.1:8082";
  await withRoom(identityDir(data), (token) => roomAt(token, old));
  await connectSettingsWriter(data).patch({ reachable: true, bridge: wanted, name: "Studio" });
  offer.mockRejectedValue(Error("no network in this test"));
  const service = computers(options);
  try { await service.offer().catch(() => {}); expect(offer.mock.calls.map(([o]) => o.room.relay)).not.toContain(old); }
  finally { service.close(); }
});
