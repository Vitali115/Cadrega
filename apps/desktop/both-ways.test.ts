import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

/**
 * A Mac paired BOTH ways with another (the pilot of 19 November: the MacBook and the Mac mini each
 * open the other): the other's key K is in this Mac's trust list («Chi può entrare») AND names a
 * pairing file here («Altri computer»). The two are kept apart: «Dimentica» takes the computer (its
 * pairing, its window's folder, its contact) and leaves who may come in; «Rimuovi» takes who may come
 * in and leaves the computer.
 */
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const { computers } = await import("./computers");
const { finishForgetting, removeComputerFiles } = await import("./powers");
const { actor } = await import("./computer");
const { computersDir, contacts, identityDir, windowDir } = await import("../../packages/connect/src/app-files");
const { saveComputer } = await import("../../packages/connect/src/computer-file");
const { loadIdentity } = await import("../../packages/connect/src/identity");
const { readTrust, trustDevice } = await import("../../packages/connect/src/trust");

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** This Mac, with the other one K both in its trust list (as «MacBook») and paired here (as «Mac mini»). */
async function both() {
  const data = await mkdtemp(join(tmpdir(), "both-ways-"));
  dirs.push(data);
  await mkdir(join(data, "connect"), { recursive: true, mode: 0o700 });
  await loadIdentity(identityDir(data));
  const other = (await loadIdentity(join(data, "the-other-mac"))).fingerprint;
  await trustDevice(identityDir(data), other, "MacBook");
  const file = await saveComputer(computersDir(data), { name: "Mac mini", pin: other, identity: identityDir(data), remote: { host: "127.0.0.1", port: 1 } }, { data });
  await mkdir(windowDir(data, other), { recursive: true });
  await writeFile(join(windowDir(data, other), "window-setting"), "kept");
  await contacts(data).record(other, { at: 1, road: "bridge" });
  const coreBundle = join(data, "core.mjs");
  await writeFile(coreBundle, "// fixture");
  const service = computers({
    data,
    coreBundle,
    send: () => {},
    core: { onState: () => () => {}, state: () => undefined, reconcile: async () => ({ state: "off", bridge: null }) },
    powers: {
      openWindow: async () => {
        throw new Error("no window in this test");
      },
      removeFiles: (id: string, name: string, patience?: number) => removeComputerFiles(actor(), data, id, name, patience),
      finishForgetting: () => finishForgetting(actor(), data),
    },
  } as never);
  return { data, other, file, service };
}

it("the page shows it twice, by its own name in each list: a tile in «Altri computer» and a row in «Chi può entrare»", async () => {
  const { other, service } = await both();
  try {
    const view = await service.view();
    expect(view.computers.map((c) => [c.id, c.name])).toEqual([[other, "Mac mini"]]);
    expect(view.visitors.map((v) => [v.id, v.name])).toEqual([[other, "MacBook"]]);
  } finally {
    service.close();
  }
});

it("«Dimentica» takes the computer and leaves who may come in", async () => {
  const { data, other, file, service } = await both();
  try {
    await service.forget(other);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(windowDir(data, other))).toBe(false);
    expect((await contacts(data).read())[other]).toBeUndefined();
    expect((await readTrust(identityDir(data))).map((d) => [d.fingerprint, d.name])).toEqual([[other, "MacBook"]]);
    const view = await service.view();
    expect(view.computers).toEqual([]);
    expect(view.visitors.map((v) => v.id)).toEqual([other]);
  } finally {
    service.close();
  }
});

it("«Rimuovi» takes who may come in and leaves the computer: its pairing, its window's folder, its contact", async () => {
  const { data, other, file, service } = await both();
  try {
    await service.removeVisitor(other);
    expect(await readTrust(identityDir(data))).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(existsSync(join(windowDir(data, other), "window-setting"))).toBe(true);
    expect((await contacts(data).read())[other]).toMatchObject({ at: 1, road: "bridge" });
    const view = await service.view();
    expect(view.visitors).toEqual([]);
    expect(view.computers.map((c) => [c.id, c.name])).toEqual([[other, "Mac mini"]]);
  } finally {
    service.close();
  }
});
