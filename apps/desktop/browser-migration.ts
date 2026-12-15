import { session as sessions } from "electron";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LEGACY_PROFILE, SHARED_PARTITION, SHARED_PROFILE, cookieDetails, legacyPartition } from "./browser-profile";
import type { BrowserDownloads } from "./browser-downloads";
import type { BrowserHistory } from "./browser-history";
import type { BrowserVault } from "./browser-vault";

export type ProfileMigration = {
  at: number;
  partitions: number;
  cookies: number;
  failed: number;
  cleared: number;
  passwords: number;
  /** The old profiles whose cookies all came over: their folders go at the next start. */
  moved: string[];
  /** When those folders were removed. */
  removedAt?: number;
};

/**
 * Once: what each chat's own profile kept comes to the shared one
 * (browser-profile.ts). Sign-in cookies are copied, the newest chat last so
 * the latest sign-in to a site wins, then taken out of the old profile, where
 * they sat in plain SQLite; a profile with a cookie that would not copy keeps
 * them all. Saved passwords, history and downloads join too. At the next
 * start, before anything opens them (Electron keeps a profile open until it
 * quits), the folders of the profiles that came over whole are removed, with
 * their pages' own storage and caches: on 2026-10-27, 77 of them and 7.5 GB.
 */
export async function migrateToSharedProfile(input: {
  userData: string;
  directory: string;
  vault: BrowserVault;
  history: BrowserHistory;
  downloads: BrowserDownloads;
}): Promise<ProfileMigration | null> {
  const marker = join(input.directory, "shared-profile.json");
  if (existsSync(marker)) {
    void removeMoved(marker, input.userData, input.directory);
    return null;
  }
  const root = join(input.userData, "Partitions");
  const names = (await readdir(root).catch(() => [] as string[])).filter(
    (n) => n.startsWith("cadrega-browser-") && LEGACY_PROFILE.test(n.slice("cadrega-browser-".length)),
  );
  // Oldest first: the last written wins.
  const dated = await Promise.all(
    names.map(async (name) => {
      const at = await stat(join(root, name, "Cookies"))
        .catch(() => stat(join(root, name)))
        .then((s) => s.mtimeMs)
        .catch(() => 0);
      return { profile: name.slice("cadrega-browser-".length), at };
    }),
  );
  const profiles = dated.sort((a, b) => a.at - b.at).map((d) => d.profile);
  const result: ProfileMigration = { at: Date.now(), partitions: profiles.length, cookies: 0, failed: 0, cleared: 0, passwords: 0, moved: [] };
  const target = sessions.fromPartition(SHARED_PARTITION).cookies;
  for (const profile of profiles) {
    const old = sessions.fromPartition(legacyPartition(profile));
    const cookies = await old.cookies.get({}).catch(() => []);
    let failed = 0;
    for (const cookie of cookies) {
      const details = cookieDetails(cookie);
      if (!details) continue;
      await target.set(details).then(
        () => result.cookies++,
        () => failed++,
      );
    }
    result.failed += failed;
    if (!failed) {
      if (cookies.length) {
        await old.clearStorageData({ storages: ["cookies"] }).catch(() => {});
        await old.cookies.flushStore().catch(() => {});
        result.cleared++;
      }
      result.moved.push(profile);
    }
  }
  await target.flushStore().catch(() => {});
  result.passwords = await input.vault.merge(SHARED_PROFILE, profiles).catch(() => 0);
  await input.history.merge(SHARED_PROFILE, profiles).catch(() => {});
  await input.downloads.merge(SHARED_PROFILE, profiles).catch(() => {});
  await mkdir(input.directory, { recursive: true, mode: 0o700 });
  await writeFile(marker, JSON.stringify(result), { mode: 0o600 });
  return result;
}

/**
 * The old profiles' folders, and their merged history and downloads lists,
 * once the migration has run in an earlier start: nothing has opened them in
 * this one. In the background: thousands of cache files must not hold the
 * browser back.
 */
async function removeMoved(marker: string, userData: string, directory: string) {
  try {
    const done = JSON.parse(await readFile(marker, "utf8")) as ProfileMigration;
    if (done.removedAt || !Array.isArray(done.moved) || !done.moved.length) return;
    for (const profile of done.moved) {
      if (!LEGACY_PROFILE.test(profile)) continue;
      await rm(join(userData, "Partitions", `cadrega-browser-${profile}`), { recursive: true, force: true });
      await rm(join(directory, "history", `${profile}.json`), { force: true });
      await rm(join(directory, "downloads", `${profile}.json`), { force: true });
    }
    await writeFile(marker, JSON.stringify({ ...done, removedAt: Date.now() }), { mode: 0o600 });
  } catch (error) {
    console.error("Browser: the chats' old profiles could not be removed", error);
  }
}
