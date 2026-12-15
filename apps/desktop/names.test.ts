import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

/**
 * The one rule for a computer's name (packages/contracts/src/computers.ts; GPT-6.2 Astra's eighth
 * reading, finding 5), as Settings › Computer's helper writes and reads it.
 */
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const { computers } = await import("./computers");
const { identityDir } = await import("../../packages/connect/src/app-files");
const { loadIdentity } = await import("../../packages/connect/src/identity");
const { TRUST_FILE, trustDevice } = await import("../../packages/connect/src/trust");

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

it("a visitor added on this Mac never appears with a second line or a direction mark; its rename takes the same rule", async () => {
  const data = await mkdtemp(join(tmpdir(), "names-"));
  dirs.push(data);
  const coreBundle = join(data, "core.mjs");
  await writeFile(coreBundle, "// this Mac's build");
  const service = computers({ data, coreBundle, send: () => {}, core: { onState: () => () => {}, state: () => undefined } } as never);
  try {
    await loadIdentity(identityDir(data));
    const pin = Buffer.alloc(32, 5).toString("base64url");
    // `trust --add` writes with this writer: her case, refused, nothing written.
    await expect(trustDevice(identityDir(data), pin, "Sala\nNord‬")).rejects.toThrow(/name/);
    expect((await service.view()).visitors).toEqual([]);
    // A name written before the rule (by hand, by an earlier build): shown on one line.
    const { DatabaseSync } = await import("node:sqlite");
    await trustDevice(identityDir(data), pin, "Sala");
    const db = new DatabaseSync(join(identityDir(data), TRUST_FILE));
    db.prepare("UPDATE devices SET name = ? WHERE fingerprint = ?").run("Sala\nNord‬", pin);
    db.close();
    const visitors = (await service.view()).visitors;
    expect(visitors.map((v) => v.name)).toEqual(["Sala Nord"]);
    expect(visitors.every((v) => !/[\p{Cc}\p{Cf}]/u.test(v.name))).toBe(true);
    await expect(service.renameVisitor(pin, "Sala⁦Sud")).rejects.toThrow(/Il nome deve essere un nome da 1 a 64 caratteri/);
    await expect(service.setName("Studio\nDue")).rejects.toThrow(/Il nome di questo Mac deve essere un nome da 1 a 64 caratteri/);
  } finally {
    service.close();
  }
});
