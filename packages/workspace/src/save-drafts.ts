import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { hold, sameAs, stillHeld, withHeldDirectory, type Held } from "../../shared/src/held";

const folderName = "unconfirmed-file-saves";
const draftName = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json(?:\.tmp)?$/;
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

export class SaveDrafts {
  readonly directory: string;
  private root?: Held;
  private folder?: Held;
  private files = new Map<string, Held>();
  constructor(private data: string) { this.directory = join(data, folderName); }

  private async within<T>(create: boolean, use: (entries: string) => Promise<T>) {
    return withHeldDirectory(this.root ??= hold(this.data), async root => {
      const path = join(root, folderName);
      if (create && !this.folder) await mkdir(path, { mode: 0o700 }).catch(error => {
        if (error.code !== "EEXIST") throw error;
      });
      const folder = this.folder ??= hold(this.directory);
      if (!stillHeld({ ...folder, path })) throw new Error(`Cartella di recupero sostituita: ${this.directory}`);
      return withHeldDirectory(folder, use, "private");
    });
  }

  private name(id: string) {
    const name = id + ".json";
    if (draftName.exec(name)?.[1] !== id) throw new Error("Invalid draft id");
    return name;
  }

  async stage(target: string, text: string) {
    const id = randomUUID(), name = this.name(id);
    return this.within(true, async entries => {
      const file = await open(join(entries, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try {
        const ours = hold(join(this.directory, name));
        if (!sameAs(file.fd, ours)) throw new Error(`Copia di recupero sostituita: ${ours.path}`);
        await file.writeFile(JSON.stringify({ target, text }));
        await file.sync();
        this.files.set(id, ours);
        return id;
      } finally { await file.close(); }
    });
  }

  /** Both names can contain the only copy after an older core was interrupted.
   * The scan never changes them. The desktop reads and reports each candidate. */
  previous() {
    return this.within(true, async entries => [...new Set((await readdir(entries)).flatMap(name => {
      const match = draftName.exec(name);
      return match ? [match[1]!] : [];
    }))]);
  }

  async read(id: string) {
    const name = this.name(id);
    return this.within(false, async entries => {
      const existing: string[] = [];
      for (const candidate of [name, name + ".tmp"]) {
        const stat = await lstat(join(entries, candidate)).catch(error => { if (!missing(error)) throw error; });
        if (stat) existing.push(candidate);
      }
      if (!existing.length) return;
      if (existing.length > 1) throw new Error(`Due copie da verificare: ${existing.map(n => join(this.directory, n)).join(", ")}`);
      const candidate = existing[0]!, path = join(this.directory, candidate);
      const file = await open(join(entries, candidate), constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW).catch(error => {
        throw new Error(`Impossibile aprire la copia di recupero ${path}: ${String(error)}`, { cause: error });
      });
      try {
        const seen = await file.stat(), held = hold(path);
        if (!seen.isFile() || seen.nlink !== 1 || !sameAs(file.fd, held)) throw new Error(`Copia di recupero non valida: ${path}`);
        let draft;
        try { draft = JSON.parse(await file.readFile("utf8")); }
        catch { throw new Error(`Copia di recupero conservata, JSON illeggibile: ${path}`); }
        if (typeof draft?.target !== "string" || typeof draft?.text !== "string")
          throw new Error(`Copia di recupero conservata, percorso o testo mancante: ${path}`);
        this.files.set(id, held);
        return { target: draft.target as string, text: draft.text as string, file: path };
      } finally { await file.close(); }
    });
  }

  async discard(id: string) {
    const held = this.files.get(id);
    if (!held) throw new Error(`Copia di recupero non riconosciuta: ${this.name(id)}`);
    await this.within(false, async entries => {
      const path = join(entries, basename(held.path));
      if (!stillHeld({ ...held, path })) throw new Error(`Copia di recupero sostituita: ${held.path}`);
      await unlink(path);
      this.files.delete(id);
    });
  }
}
