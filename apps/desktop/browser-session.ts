import { secretStorageAvailable } from "./secret-storage";
import { safeStorage, session as sessions, type Cookie } from "electron";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { SHARED_PARTITION, cookieDetails, isLegacyPartition } from "./browser-profile";

/**
 * Session cookies (no expiry) are how many sites keep a person signed in,
 * and Chromium drops them when the app quits: every restart signed the
 * person out of those sites. At a clean quit they are kept, encrypted by the
 * operating system's keychain, and set again once at the next start; the
 * file is consumed whether or not that succeeds, so a crash never replays an
 * older set. Persistent cookies stay in Chromium's own store, flushed first.
 */
export class SessionCookies {
  constructor(private file: string) {}
  async save(partitions: string[]) {
    if (!secretStorageAvailable()) {
      await rm(this.file, { force: true });
      return;
    }
    const kept: Record<string, Cookie[]> = {};
    for (const partition of partitions) {
      const store = sessions.fromPartition(partition).cookies;
      const cookies = (await store.get({}).catch(() => [] as Cookie[])).filter((c) => c.session);
      if (cookies.length) kept[partition] = cookies;
      await store.flushStore().catch(() => {});
    }
    if (!Object.keys(kept).length || !secretStorageAvailable()) return;
    const sealed = safeStorage.encryptString(JSON.stringify(kept));
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, sealed, { mode: 0o600 });
    await rename(temporary, this.file);
  }
  /** The partitions given cookies back, to keep them again at the next quit. */
  readonly partitions = new Set<string>();
  async restore() {
    let sealed: Buffer;
    try {
      sealed = await readFile(this.file);
    } catch {
      return 0;
    }
    await rm(this.file, { force: true });
    if (!secretStorageAvailable()) return 0;
    let kept: Record<string, Cookie[]>;
    try {
      kept = JSON.parse(safeStorage.decryptString(sealed));
    } catch {
      return 0;
    }
    let restored = 0;
    for (const [saved, cookies] of Object.entries(kept)) {
      // A chat's own profile from before the shared one comes back there.
      const partition = isLegacyPartition(saved) ? SHARED_PARTITION : saved;
      if (partition !== SHARED_PARTITION) continue;
      this.partitions.add(partition);
      const store = sessions.fromPartition(partition).cookies;
      for (const c of cookies) {
        const details = cookieDetails({ ...c, session: true });
        if (details) await store.set(details).then(() => restored++, () => {});
      }
    }
    return restored;
  }
}
