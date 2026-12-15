import { lstatSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { computersDir } from "./app-files";
import { holdComputerWindow, holdInWindowProfile, IN_WINDOW_PROFILE } from "./computer-locks";
import { saveComputer } from "./computer-file";

/**
 * R2 of the door's reading of P1a: «Apri» (the mirror window) and another Computer's helper inside
 * this Mac's single window used the same folder as Electron's userData, and the second to come quit
 * on Electron's single-instance lock, restarted in a loop. The single window's helper has a profile
 * of its own, `<window folder>/in-window`; the window folder is held as before, and the profile must
 * be the very folder its shell made (apps/shell/src/computer_hold.rs `in_window_profile`).
 */
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
const pin = Buffer.alloc(32, 7).toString("base64url");
const id = (path: string) => {
  const stats = lstatSync(path, { bigint: true });
  return `${stats.dev}:${stats.ino}`;
};
async function paired() {
  const data = await mkdtemp(join(tmpdir(), "in-window-"));
  dirs.push(data);
  const file = await saveComputer(computersDir(data), { name: "Mac mini", pin, identity: data, remote: { host: "127.0.0.1", port: 1 } }, { data });
  const window = join(data, "computers", pin);
  const profile = join(window, IN_WINDOW_PROFILE);
  await mkdir(profile, { recursive: true });
  return { data, file, window, profile };
}

it("holds the window folder and takes a profile of its own inside it, never the mirror window's folder", async () => {
  const { file, window, profile } = await paired();
  expect(holdInWindowProfile(profile, file, id(window), id(profile))).toBeGreaterThan(2);
  // The mirror window holds the same window folder at the same time, as its own userData: both live.
  expect(holdComputerWindow(window, file, id(window))).toBeGreaterThan(2);
});

it("refuses a profile that is not `in-window` of that window, or not the folder its shell made", async () => {
  const { data, file, window, profile } = await paired();
  // The window folder itself as the profile: the mirror window's userData.
  expect(() => holdInWindowProfile(window, file, id(window), id(window))).toThrow(/is not <data>\/computers\/<key>\/in-window/);
  // Another folder put in its place after the shell made it.
  const made = id(profile);
  await rm(profile, { recursive: true });
  await mkdir(join(data, "elsewhere"));
  await symlink(join(data, "elsewhere"), profile);
  expect(() => holdInWindowProfile(profile, file, id(window), made)).toThrow(/is not the one its shell made/);
  // No identity said.
  await rm(profile);
  await mkdir(profile);
  expect(() => holdInWindowProfile(profile, file, id(window), "")).toThrow(/none said/);
});
