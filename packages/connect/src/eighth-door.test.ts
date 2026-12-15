import { closeSync } from "node:fs";
import { copyFile, lstat, mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { computersDir } from "./app-files";
import { holdComputerWindow, LockRefused, sameFolder } from "./computer-locks";
import { saveComputer } from "./computer-file";

/**
 * GPT-6.2 Astra's eighth reading, the window's helper's side (apps/desktop/main.ts holds its folder
 * through `holdComputerWindow`, as the shell does in apps/shell/src/computer_hold.rs): (a) the
 * window's folder and every folder on its way are taken as named, never through a link; (b) the
 * pairing is the one of the folder's key in the folder's data folder, by the door's rule.
 */
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const pin = Buffer.alloc(32, 12).toString("base64url");
async function paired() {
  const data = await mkdtemp(join(tmpdir(), "eighth-door-"));
  dirs.push(data);
  const file = await saveComputer(computersDir(data), { name: "Mac mini", pin, identity: data, remote: { host: "127.0.0.1", port: 1 } }, { data });
  return { data, file, profile: join(data, "computers", pin) };
}

it("(a) a link in place of the window's folder, or of `computers`, is refused and nothing is made through it", async () => {
  for (const place of [`computers/${pin}`, "computers"]) {
    const { data, file, profile } = await paired();
    const elsewhere = join(data, "fixture-directory");
    await mkdir(elsewhere);
    await mkdir(join(data, "computers"), { recursive: true });
    if (place === "computers") await rm(join(data, "computers"), { recursive: true });
    await symlink(elsewhere, join(data, place));
    expect(() => holdComputerWindow(profile, file), place).toThrow(LockRefused);
    expect(() => holdComputerWindow(profile, file), place).toThrow(/is not a folder of this data folder's own/);
    expect(await readdir(elsewhere)).toEqual([]);
  }
});

it("(a) a link in place of `connect/computers`, or of the pairing, is refused", async () => {
  const { data, file, profile } = await paired();
  await rename(file, join(data, "the-pairing"));
  await symlink(join(data, "the-pairing"), file);
  expect(() => holdComputerWindow(profile, file)).toThrow(/cannot be read: a link, or not a file/);
  await rm(file);
  await rename(join(data, "the-pairing"), file);
  await rename(computersDir(data), join(data, "pairings"));
  await symlink(join(data, "pairings"), computersDir(data));
  expect(() => holdComputerWindow(profile, file)).toThrow(/is not a folder of this data folder's own/);
});

it("(b) a pairing other than the folder's own is refused, even a true copy of it; the folder's own is held", async () => {
  const { data, file, profile } = await paired();
  const foreign = join(data, "elsewhere", `${pin}.json`);
  await mkdir(join(data, "elsewhere"));
  await copyFile(file, foreign);
  expect(() => holdComputerWindow(profile, foreign)).toThrow(/is not this window's/);
  // As named, in place: held (the window's folder missing yet, or there and real).
  closeSync(holdComputerWindow(profile, file));
  await mkdir(profile, { recursive: true });
  await writeFile(join(profile, "window-setting"), "kept");
  closeSync(holdComputerWindow(profile, file));
});

it("(D1) the helper holds only the very folder its shell's door holds (device:inode), checked under its hold", async () => {
  const { data, file, profile } = await paired();
  await mkdir(profile, { recursive: true });
  const held = await lstat(profile, { bigint: true });
  const id = `${held.dev}:${held.ino}`;
  expect(sameFolder(profile, id)).toBe(true);
  closeSync(holdComputerWindow(profile, file, id));
  // Another folder put at its name (the same name, the same contents): refused.
  await rename(profile, join(data, "the-held-folder"));
  await mkdir(profile);
  expect(sameFolder(profile, id)).toBe(false);
  expect(() => holdComputerWindow(profile, file, id)).toThrow(/is not the one its shell holds/);
  // A link to the very folder held: refused as a link, never followed.
  await rm(profile, { recursive: true });
  await symlink(join(data, "the-held-folder"), profile);
  expect(sameFolder(profile, id)).toBe(false);
  expect(() => holdComputerWindow(profile, file, id)).toThrow(LockRefused);
  // No identity said by the shell, when one is expected: refused.
  expect(() => holdComputerWindow(profile, file, "")).toThrow();
});
