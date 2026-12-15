import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CODE_ALPHABET, normalizeTypedCode } from "../../contracts/src/computers";
import { startNodeRelay } from "../../../services/relay/src/node";
import { removeInside } from "./inside";
import { acceptPairing, offerPairing } from "./pairing";
import { roomAt, withRoom } from "./room";
import { readTrust } from "./trust";

/**
 * GPT-6.2 Astra's reading of step A at 9831d712 (review-tests/), the proofs of Connect's own code
 * that hold after the cut. A9 and G2 as she wrote them (paths only). A13 adapted: her proof ran the
 * body of `removeComputerFiles` with `rm` replaced; the removal now goes through one function
 * (inside.ts `removeInside`), so the same fixture (a parent that is a link out of the data folder)
 * is put to that function, for real. A16 (two writers of the settings lose a change) is the limit
 * she showed; the answer is one writer by structure, held below.
 */
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

it("A9 a sheet cancelled at the name event before the trust transaction leaves the list alone", async () => {
  const root = await mkdtemp(join(tmpdir(), "pair-review-"));
  const relay = await startNodeRelay({ listen: "127.0.0.1:0" });
  try {
    const hosting = join(root, "host"), visiting = join(root, "window");
    const room = await withRoom(hosting, (lock) => roomAt(lock, relay.url));
    const cancel = new AbortController();
    let accept: Promise<unknown> | undefined;
    let nameSeen = false;
    await offerPairing({ identityDir: hosting, name: "Studio", room, ttl: 2500, cancel: cancel.signal,
      confirm: async () => true,
      on: { theirName: () => { nameSeen = true; cancel.abort(); } },
      // As she wrote it: her `ttl` is not an option of acceptPairing (its deadline is PAIRING_TTL), so tsc is told.
      onCode: (code) => { accept = acceptPairing({ identityDir: visiting, computers: join(root, "computers"), relay: relay.url,
        // @ts-expect-error
        name: "Portatile", code, ttl: 2500, confirm: async () => true }).catch(() => undefined); },
    }).catch(() => undefined);
    await accept;
    expect(nameSeen).toBe(true);
    expect((await readTrust(hosting)).map((device) => device.name)).toEqual([]);
  } finally { await relay.close(); await rm(root, { recursive: true, force: true }); }
});

it("A13 a removal never leaves the data folder, even when a parent on the way is a link out of it", async () => {
  const root = await mkdtemp(join(tmpdir(), "app-lifecycle-"));
  dirs.push(root);
  const data = join(root, "data"), other = join(root, "other");
  const pin = Buffer.alloc(32).toString("base64url");
  await mkdir(join(data, "connect", "computers"), { recursive: true });
  await mkdir(join(other, pin), { recursive: true });
  await writeFile(join(other, pin, "keep.txt"), "outside the data folder");
  await symlink(other, join(data, "computers"));
  await expect(removeInside(data, "computers", pin)).rejects.toThrow(/not a folder of the data folder's own/);
  expect(await readdir(join(other, pin))).toEqual(["keep.txt"]);
  // The last part a link: the link goes, never what it points to.
  await mkdir(join(data, "connect", "computers", "real"), { recursive: true });
  await symlink(join(other, pin), join(data, "connect", "computers", "link"));
  await removeInside(data, "connect", "computers", "link");
  expect(await readdir(join(other, pin))).toEqual(["keep.txt"]);
  // Nothing but one level at a time.
  for (const bad of ["..", ".", "a/b", ""]) await expect(removeInside(data, "connect", bad)).rejects.toThrow();
  // A real folder inside goes.
  await removeInside(data, "connect", "computers", "real");
  expect(await readdir(join(data, "connect", "computers"))).toEqual([]);
});

it("G2 all 32 generated symbols keep their value and common transcription variants agree", () => {
  const canonical = [...CODE_ALPHABET].map((c) => normalizeTypedCode(c.repeat(10)));
  expect(canonical).toEqual([...CODE_ALPHABET].map((c) => c.repeat(10)));
  expect(new Set(canonical).size).toBe(32);
  expect(normalizeTypedCode("Oo1Ii-1Ll00")).toBe("0011111100");
});

/** Every product source of the repository (no test, no review test, no build). */
function sources(dir: string, root: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === "node_modules" || name === "dist" || name.startsWith(".")) return [];
    if (statSync(path).isDirectory()) return sources(path, root);
    return /\.(m|c)?tsx?$/.test(name) && !/\.test\.|\.d\.ts$/.test(name) ? [relative(root, path)] : [];
  });
}

it("A16 the settings of Connect have one writer by structure: only the window's helper takes the writer", () => {
  const root = join(__dirname, "../../..");
  const takers = ["apps", "packages", "services", "scripts"].flatMap((top) => sources(join(root, top), root)).filter((file) => {
    const text = readFileSync(join(root, file), "utf8");
    return /\bconnectSettingsWriter\b/.test(text) && file !== "packages/connect/src/app-files.ts";
  });
  expect(takers).toEqual(["apps/desktop/computers.ts"]);
  // And the core only reads them.
  expect(readFileSync(join(root, "packages/core/src/connect-host.ts"), "utf8")).toMatch(/readConnectSettings\(/);
});
