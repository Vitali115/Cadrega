import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

/**
 * Settings › Computer's «version» fact (computers.ts `versionOf`): two Macs open a window on each
 * other when their wire versions are equal (packages/contracts/src/wire.ts), whatever their builds.
 */
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const { computers } = await import("./computers");
const { computersDir, contacts } = await import("../../packages/connect/src/app-files");
const { saveComputer } = await import("../../packages/connect/src/computer-file");
const { buildOf } = await import("../../packages/core/src/resident");
const { WIRE_VERSION } = await import("../../packages/contracts/src/wire");

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const pin = Buffer.alloc(32, 3).toString("base64url");

it("the same wire version is «the same version» whatever the builds; another wire, or none said by another build, is another", async () => {
  const data = await mkdtemp(join(tmpdir(), "wire-version-"));
  dirs.push(data);
  const coreBundle = join(data, "core.mjs");
  await writeFile(coreBundle, "// this Mac's build");
  await saveComputer(computersDir(data), { name: "Studio", pin, identity: data, remote: { host: "127.0.0.1", port: 1 } }, { data });
  const service = computers({ data, coreBundle, send: () => {}, core: { onState: () => () => {}, state: () => undefined } } as never);
  const stateWith = async (contact: { build?: string; wire?: number }) => {
    await contacts(data).record(pin, { at: 1, road: "direct", version: "là", ...contact });
    return (await service.view()).computers[0]!.status.version;
  };
  try {
    expect(await stateWith({ build: "0123456789abcdef", wire: WIRE_VERSION })).toMatchObject({ state: "same", there: "là" });
    expect(await stateWith({ build: "0123456789abcdef", wire: WIRE_VERSION + 1 })).toMatchObject({ state: "other" });
    expect(await stateWith({ build: "0123456789abcdef" })).toMatchObject({ state: "other" });
    // A contact kept before the wire's version was said, of this very build: the same.
    expect(await stateWith({ build: buildOf(coreBundle) })).toMatchObject({ state: "same" });
    // This very build with another protocol declared: the declared protocol decides, as the window's
    // own client does (GPT-6.2 Astra's eighth reading, finding 4): another.
    expect(await stateWith({ build: buildOf(coreBundle), wire: WIRE_VERSION + 1 })).toMatchObject({ state: "other" });
    expect((await service.view()).computers[0]!.status.version.here).toMatch(new RegExp(`protocollo ${WIRE_VERSION} \\(`));
  } finally {
    service.close();
  }
});
