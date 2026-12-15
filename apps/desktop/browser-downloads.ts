import { actor } from "./computer";
import { app, type DownloadItem } from "electron";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type {
  BrowserDownload,
  BrowserDownloadAction,
} from "../../packages/contracts/src/browser";
import { downloadEnded, downloadPresent, openPath, revealPath, startDownload } from "./powers";

const recordSchema = z.object({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  filename: z.string().max(300),
  path: z.string().max(4096),
  url: z.string().max(8192),
  state: z.enum(["progressing", "completed", "cancelled", "interrupted"]),
  received: z.number(),
  total: z.number(),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  /** A completed download that could not be put in Downloads: why. `path` is then where it is kept. */
  failed: z.string().max(2000).optional(),
});
type Record = z.infer<typeof recordSchema>;
/** One browser's downloads, shared by every chat. */
const MAX = 1000;

/**
 * The files a person downloads from a conversation's browser, one list per
 * browser profile, kept beside its history. Files go to the system's Downloads
 * folder under a name that does not overwrite anything; the list survives a
 * restart, an item still transferring at that moment is recorded as interrupted.
 */
export class BrowserDownloads {
  private items = new Map<string, DownloadItem>();
  private lists = new Map<string, Record[]>();
  private loaded = new Set<string>();
  private loading = new Map<string, Promise<void>>();
  private writing = Promise.resolve();
  private pendingWrites = 0;
  get pending() { return this.pendingWrites > 0; }
  async flush() {
    while (this.pending) {
      await Promise.all(this.loading.values());
      await this.writing;
    }
  }
  onChange?: () => void;
  constructor(private directory: string) {}

  /** The list's listener told of a change: what it throws is said and goes no further (Sol's
   *  confirmation of the eleventh reading: a failing notification never stops a record's end or save). */
  private notify() {
    try {
      this.onChange?.();
    } catch (error) {
      console.error("Cadrega: the downloads' listener failed", error);
    }
  }

  /** A "will-download" of one of the browser sessions: the file starts here. The
   * save path must be set before the handler returns, or Electron asks for one. */
  start(item: DownloadItem, profile: string, conversationId: string) {
    // A download lands in this Mac's files: powers.ts gives it its path, or cancels it for a
    // window on another Computer before any path is given.
    const filename = item.getFilename().slice(0, 300) || "download";
    const path = startDownload(actor(), item, filename);
    if (!path) return;
    const id = randomUUID();
    const record: Record = {
      id,
      conversationId,
      filename,
      path,
      url: item.getURL().slice(0, 8192),
      state: "progressing",
      received: 0,
      total: item.getTotalBytes(),
      startedAt: Date.now(),
    };
    this.items.set(id, item);
    // The record brought up to date; the listener is told by the caller (at the end, only after the
    // final record is queued to be saved).
    const update = (state: string) => {
      record.received = item.getReceivedBytes();
      record.total = item.getTotalBytes();
      record.state =
        state === "completed"
          ? "completed"
          : state === "cancelled"
            ? "cancelled"
            : state === "interrupted"
              ? "interrupted"
              : "progressing";
    };
    item.on("updated", (_event, state) => {
      update(state);
      this.notify();
    });
    item.once("done", (_event, state) => {
      // Nothing escapes Electron's handler (Sol's eleventh reading): whatever fails, the record ends
      // and says it.
      try {
        update(state);
        // Where it landed (powers.ts, which never throws): the reserved name, or a new one when a
        // file was put there meanwhile; or, when it could not be put in Downloads, where it is kept
        // and why. The list says which.
        const landed = downloadEnded(actor(), path, state === "completed");
        if (landed) record.path = landed.path;
        if (landed?.failed) record.failed = landed.failed;
      } catch (error) {
        console.error("Cadrega: a download's end could not be recorded", error);
        record.failed ??= `it could not be recorded (${(error as Error).message})`;
      }
      record.endedAt = Date.now();
      this.items.delete(id);
      // Saved first, then told, once (Sol's final confirmation): a failing listener cannot keep the
      // record from being saved, and no listener hears of the end before it is queued.
      void this.save(profile).catch(() => {});
      this.notify();
    });
    this.pendingWrites++;
    void this.load(profile).then(() => {
      const list = this.lists.get(profile)!;
      list.unshift(record);
      if (list.length > MAX) list.length = MAX;
      this.save(profile);
      this.notify();
    }).catch(error => console.error("Browser downloads could not be loaded", error)).finally(() => this.pendingWrites--);
    return id;
  }

  /** Delivery 3: one download's record, wherever its list is (a window elsewhere fetches it by id). */
  record(id: string) {
    for (const list of this.lists.values()) {
      const found = list.find((r) => r.id === id);
      if (found) return { filename: found.filename, path: found.path, total: found.total, received: found.received, state: found.state };
    }
    return undefined;
  }
  async list(profiles: string[]): Promise<BrowserDownload[]> {
    await Promise.all(profiles.map((profile) => this.load(profile)));
    const records = profiles
      .flatMap((profile) => this.lists.get(profile) ?? [])
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, MAX);
    return Promise.all(
      records.map(async ({ path, ...record }) => ({
        ...record,
        present: record.state === "completed" && (await downloadPresent(actor(), path)),
        // A download that could not be put in Downloads is shown with where it is kept.
        ...(record.failed ? { kept: path } : {}),
      })),
    );
  }

  async act(action: BrowserDownloadAction) {
    // Opening or showing a download or its folder acts on this Mac's files: powers.ts asks.
    if (action.action === "folder") return openPath(actor(), app.getPath("downloads"));
    const found = this.find(action.id);
    if (!found) throw new Error("Download not found");
    const [profile, record] = found;
    if (action.action === "cancel") this.items.get(record.id)?.cancel();
    else if (action.action === "remove") {
      this.items.get(record.id)?.cancel();
      const list = this.lists.get(profile)!;
      list.splice(list.indexOf(record), 1);
      await this.save(profile);
    } else if (action.action === "show") revealPath(actor(), record.path);
    else await openPath(actor(), record.path);
    this.notify();
  }

  private find(id: string): [string, Record] | undefined {
    for (const [profile, list] of this.lists)
      for (const record of list) if (record.id === id) return [profile, record];
    return undefined;
  }
  /** Each chat's own list in one, the latest first. */
  async merge(target: string, sources: string[]) {
    await Promise.all([target, ...sources].map((profile) => this.load(profile).catch(() => {})));
    const seen = new Set<string>();
    const merged = [target, ...sources]
      .flatMap((profile) => this.lists.get(profile) ?? [])
      .sort((a, b) => b.startedAt - a.startedAt)
      .filter((r) => !seen.has(r.id) && seen.add(r.id))
      .slice(0, MAX);
    this.lists.set(target, merged);
    for (const source of sources) this.lists.delete(source);
    if (merged.length) await this.save(target);
  }
  private load(profile: string): Promise<void> {
    if (this.loaded.has(profile)) return Promise.resolve();
    const pending = this.loading.get(profile);
    if (pending) return pending;
    const operation = this.read(profile).finally(() => this.loading.delete(profile));
    this.loading.set(profile, operation);
    return operation;
  }
  private async read(profile: string) {
    let records: Record[] = [];
    try {
      records = z
        .array(recordSchema)
        .max(MAX)
        .parse(
          JSON.parse(
            await readFile(join(this.directory, profile + ".json"), "utf8"),
          ),
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    // Whatever was still transferring when the app closed did not finish.
    for (const record of records)
      if (record.state === "progressing") record.state = "interrupted";
    this.lists.set(profile, records);
    this.loaded.add(profile);
  }
  private save(profile: string) {
    if (!this.loaded.has(profile)) return Promise.resolve();
    const list = [...(this.lists.get(profile) ?? [])];
    this.pendingWrites++;
    const operation = this.writing
      .then(async () => {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const path = join(this.directory, profile + ".json");
        await writeFile(path + ".tmp", JSON.stringify(list), { mode: 0o600 });
        await rename(path + ".tmp", path);
      });
    this.writing = operation.catch((error) =>
        console.error("Browser downloads could not be saved", error),
      ).finally(() => { this.pendingWrites--; });
    return operation;
  }
}
