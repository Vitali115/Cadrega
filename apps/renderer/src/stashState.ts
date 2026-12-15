import { t } from "./i18n";
import { Cell, Client } from "@cadrega/client";
import {
  MAX_STASH_CHARS,
  MAX_STASH_ENTRIES,
  type Stash,
  type StashEntry,
} from "@cadrega/contracts";

/**
 * The document has to fit one command. Archived entries give way, oldest first;
 * null when the live entries alone are too large.
 */
export function fitStash(stash: Stash): Stash | null {
  const archived = stash.archived.slice(0, MAX_STASH_ENTRIES);
  let size = JSON.stringify({ ...stash, archived }).length;
  while (size > MAX_STASH_CHARS && archived.length)
    size -= JSON.stringify(archived.pop()).length + (archived.length ? 1 : 0);
  return size > MAX_STASH_CHARS ? null : { ...stash, archived };
}

/**
 * Parked drafts, newest first, one list for every chat: a prompt stashed in one
 * conversation restores into any other. Every change is an explicit keystroke or
 * click, so it is written at once, never debounced.
 */
export class StashStore {
  readonly entries = new Cell<StashEntry[]>([]);
  /** Archived entries stay on disk; nothing lists them yet. */
  private archived: Stash["archived"] = [];
  private loaded = false;
  private revision = 0;
  private loading?: Promise<void>;
  private writing: Promise<unknown> = Promise.resolve();
  constructor(private client: Client) {}
  /** Nothing is written before this settles: a stash made while the saved one is
   * still on its way would otherwise replace the file with a single entry. */
  private ready() {
    if (this.loaded) return Promise.resolve();
    return (this.loading ??= this.client
      .request<Stash | null>({ method: "stash.get" })
      .then((saved) => {
        if (saved) {
          this.entries.set(saved.entries);
          this.archived = saved.archived;
          this.revision = saved.revision ?? 0;
        }
        this.loaded = true;
      })
      .finally(() => {
        this.loading = undefined;
      }));
  }
  /** Idempotent; a failure is reported and the next call tries again. */
  async load() {
    try {
      await this.ready();
    } catch (error) {
      this.client.error.set(String(error));
    }
  }
  /** The list as it is on disk now. The chat over a native page is drawn by a
   * second view of the app with a store of its own, and every write sends the
   * whole list: whichever view takes the chat over reads it again first. */
  async reload() {
    try {
      await this.writing;
      await this.loading;
      this.loaded = false;
      await this.ready();
    } catch (error) {
      this.client.error.set(String(error));
    }
  }
  /** Parks a draft on top. Resolves once it is on disk; a failed write takes it
   * back out, so the caller can keep the composer as it was. */
  async add(entry: StashEntry) {
    await this.ready();
    if (entry.text.length > 100_000)
      throw new Error(
        t("composer.stashState.textOver100000CharactersCannotBe"),
      );
    const entries = this.entries.get();
    if (entries.length >= MAX_STASH_ENTRIES)
      throw new Error(
        t("composer.stashState.youAlreadyHaveSavedPromptsRestoreOr", { MAX_STASH_ENTRIES }),
      );
    const fitted = fitStash({
      version: 1,
      entries: [entry, ...entries],
      archived: this.archived,
    });
    if (!fitted)
      throw new Error(
        t("composer.stashState.theStashIsFullRestoreOrArchive"),
      );
    this.archived = fitted.archived;
    this.entries.set(fitted.entries);
    try {
      await this.save();
    } catch (error) {
      this.entries.set(this.entries.get().filter((e) => e.id !== entry.id));
      throw error;
    }
  }
  /** Pops an entry for a composer to take back; null once it is gone. */
  take(id: string): StashEntry | null {
    const entries = this.entries.get(),
      entry = entries.find((e) => e.id === id);
    if (!entry) return null;
    this.entries.set(entries.filter((e) => e !== entry));
    this.persist();
    return entry;
  }
  archive(id: string) {
    const entries = this.entries.get(),
      entry = entries.find((e) => e.id === id);
    if (!entry) return;
    const archived = [
        { ...entry, archivedAt: Date.now() },
        ...this.archived.filter((e) => e.id !== id),
      ],
      remaining = entries.filter((e) => e !== entry);
    this.entries.set(remaining);
    this.archived =
      fitStash({ version: 1, entries: remaining, archived })?.archived ??
      archived;
    this.persist();
  }
  /** Moves an entry to `index` in the list without it, as the drag measures it. */
  move(id: string, index: number) {
    const entries = this.entries.get(),
      from = entries.findIndex((e) => e.id === id);
    if (from < 0 || !Number.isFinite(index)) return;
    const next = entries.filter((_, i) => i !== from),
      to = Math.max(0, Math.min(Math.trunc(index), next.length));
    if (to === from) return;
    next.splice(to, 0, entries[from]!);
    this.entries.set(next);
    this.persist();
  }
  private persist() {
    void this.save().catch((error) => this.client.error.set(String(error)));
  }
  /** One write at a time, each sending the state it finds when its turn comes:
   * the last write always carries the latest list. */
  private save(): Promise<void> {
    if (!this.loaded) return Promise.reject(new Error(t("composer.stashState.stashNotLoaded")));
    const write = this.writing.then(() =>
      this.client.request({
        method: "stash.save",
        expectedRevision: this.revision,
        stash: {
          version: 1,
          entries: this.entries.get(),
          archived: this.archived,
        },
      }),
    );
    const settled = write.then((result) => {
      if (result && typeof result === "object" && "revision" in result && typeof result.revision === "number")
        this.revision = result.revision;
    }, (error: unknown) => {
      // A new add reloads the shared state. The failed add rejects so its
      // composer keeps the draft; never retry a stale whole-document write.
      if (error && typeof error === "object" && "code" in error && error.code === "stash_conflict") this.loaded = false;
      throw error;
    });
    this.writing = settled.catch(() => {});
    return settled;
  }
}
const stores = new WeakMap<Client, StashStore>();
export function stashStore(client: Client) {
  let store = stores.get(client);
  if (!store) stores.set(client, (store = new StashStore(client)));
  return store;
}
