import { secretStorageAvailable } from "./secret-storage";
import { safeStorage } from "electron";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/** Values never cross the renderer or the agent bridge. One credential per origin/profile. */
export class BrowserVault {
  private writing: Promise<unknown> = Promise.resolve();
  constructor(private directory: string) {}
  get available() { return secretStorageAvailable(); }
  private key(profile: string, origin: string) {
    return `${profile}\n${origin}`;
  }
  private async read(): Promise<Record<string, string>> {
    try {
      return JSON.parse(
        await readFile(join(this.directory, "passwords.json"), "utf8"),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }
  async get(
    profile: string,
    origin: string,
  ): Promise<{ username: string; password: string } | null> {
    if (!this.available)
      throw new Error("OS password encryption is unavailable");
    await this.writing;
    const value = (await this.read())[this.key(profile, origin)];
    return value
      ? JSON.parse(safeStorage.decryptString(Buffer.from(value, "base64")))
      : null;
  }
  set(
    profile: string,
    origin: string,
    value: { username: string; password: string } | null,
  ) {
    if (!this.available)
      throw new Error("OS password encryption is unavailable");
    const operation = this.writing
      .catch(() => {})
      .then(async () => {
        const data = await this.read();
        const key = this.key(profile, origin);
        if (value)
          data[key] = safeStorage
            .encryptString(JSON.stringify(value))
            .toString("base64");
        else delete data[key];
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const temporary = join(this.directory, `${randomUUID()}.tmp`);
        await writeFile(temporary, JSON.stringify(data), { mode: 0o600 });
        await rename(temporary, join(this.directory, "passwords.json"));
      });
    this.writing = operation;
    return operation;
  }
  /**
   * Passwords saved under each chat's own profile, now under one: the profiles
   * oldest first, so where two saved the same site the newest stays.
   */
  merge(target: string, sources: string[]) {
    const operation = this.writing
      .catch(() => {})
      .then(async () => {
        const data = await this.read();
        let moved = 0;
        for (const source of sources)
          for (const key of Object.keys(data)) {
            if (!key.startsWith(`${source}\n`)) continue;
            data[this.key(target, key.slice(source.length + 1))] = data[key]!;
            delete data[key];
            moved++;
          }
        if (!moved) return 0;
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const temporary = join(this.directory, `${randomUUID()}.tmp`);
        await writeFile(temporary, JSON.stringify(data), { mode: 0o600 });
        await rename(temporary, join(this.directory, "passwords.json"));
        return moved;
      });
    this.writing = operation;
    return operation;
  }
}
