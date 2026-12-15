import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  MAX_ARTIFACT_PINS,
  artifactPinSchema,
  artifactReferenceKey,
  type ArtifactPin,
  type ArtifactReference,
  type ArtifactsPush,
} from "@cadrega/contracts";

/**
 * Artefatti v3: the pins of the widgets and the media (artifact-pins.ts in the contracts), which have
 * no document of their own. One JSON file in the data folder, written atomically, each pin once by
 * `artifactReferenceKey`. A file from a newer build is read as far as this build understands it:
 * entries it cannot parse (a kind it does not know), the fields of an entry it reads, and fields
 * beside `pins` are written back as they were, never dropped; only an entry this build changes is
 * written anew. No file is no pins; a file that cannot be read or parsed is never written over:
 * the change is refused with words, and the next one reads it again.
 */
interface PinFile {
  version?: unknown;
  pins?: unknown;
  [field: string]: unknown;
}

export class ArtifactPinStore {
  readonly listeners = new Set<(push: ArtifactsPush) => void>();
  private pins?: Map<string, ArtifactPin>;
  /** Each pin as the file held it, by key, while this build has not changed it: written back as it was. */
  private read = new Map<string, unknown>();
  /** Entries a newer build wrote that this one cannot read, kept as they are. */
  private foreign: unknown[] = [];
  private rest: Record<string, unknown> = {};
  private loading?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(
    readonly file: string,
    private readonly max = MAX_ARTIFACT_PINS,
  ) {}

  /** The file read once; a failure other than «no file» is not kept: the next call reads it again. */
  private load() {
    const loading = (this.loading ??= (async () => {
      let text: string | null;
      try {
        text = await readFile(this.file, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw this.unreadable(error);
        text = null;
      }
      let raw: PinFile = {};
      if (text !== null) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch (error) {
          throw this.unreadable(error);
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || ((parsed as PinFile).pins !== undefined && !Array.isArray((parsed as PinFile).pins)))
          throw this.unreadable(new Error("it is not a list of pins"));
        raw = parsed as PinFile;
      }
      const pins = new Map<string, ArtifactPin>();
      const read = new Map<string, unknown>();
      const foreign: unknown[] = [];
      const { version: _version, pins: entries, ...rest } = raw;
      // The file lists them newest first: read oldest first, so the order of pinning is the map's.
      for (const entry of ((entries as unknown[] | undefined) ?? []).slice().reverse()) {
        const pin = artifactPinSchema.safeParse(entry);
        if (!pin.success || (pin.data.ref.kind !== "widget" && pin.data.ref.kind !== "media")) {
          foreign.unshift(entry);
          continue;
        }
        const key = artifactReferenceKey(pin.data.ref);
        if (pins.has(key)) continue;
        pins.set(key, pin.data);
        read.set(key, entry);
      }
      this.rest = rest;
      this.foreign = foreign;
      this.read = read;
      this.pins = pins;
    })());
    loading.catch(() => {
      if (this.loading === loading) this.loading = undefined;
    });
    return loading;
  }
  private unreadable(error: unknown) {
    const why = error instanceof Error ? error.message : String(error);
    return new Error(`Non riesco a leggere i preferiti in ${this.file} (${why}): il file resta com'è, e nulla è cambiato.`);
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }
  private sorted(pins = this.pins!) {
    // Newest first; in the same millisecond, the one pinned later first.
    return [...pins.values()].reverse().sort((a, b) => b.pinnedAt - a.pinnedAt);
  }
  /** The file with these pins; the store takes them only once it is written. */
  private async write(pins: Map<string, ArtifactPin>, read: Map<string, unknown>) {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    const temporary = join(dirname(this.file), `.artifact-pins-${randomBytes(6).toString("hex")}.tmp`);
    const entries = this.sorted(pins).map((pin) => read.get(artifactReferenceKey(pin.ref)) ?? pin);
    const body = { ...this.rest, version: 1, pins: [...entries, ...this.foreign] };
    await writeFile(temporary, JSON.stringify(body, null, 2), { mode: 0o600 });
    await rename(temporary, this.file);
  }
  private notify() {
    const push: ArtifactsPush = { type: "artifacts", kind: "pins", pins: this.sorted() };
    for (const listener of this.listeners) {
      try {
        listener(push);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }

  /** The pinned widgets and media, newest pin first. */
  async list(): Promise<ArtifactPin[]> {
    await this.load();
    return this.sorted();
  }

  /**
   * Pins or unpins a widget or a media. Pinning one already pinned keeps its moment and takes the
   * reference as given now (a title changed); unpinning one that is not pinned is no change. Past
   * the bound a new pin is refused, with words.
   */
  set(ref: ArtifactReference, pinned: boolean, now = Date.now()): Promise<boolean> {
    return this.serial(async () => {
      if (ref.kind !== "widget" && ref.kind !== "media") throw new Error("Only widgets and media are pinned here");
      await this.load();
      const key = artifactReferenceKey(ref);
      const pins = new Map(this.pins!);
      // The entry as read goes with any change of it: what is written is this build's own.
      const read = new Map(this.read);
      read.delete(key);
      const had = pins.get(key);
      if (!pinned) {
        if (!had) return false;
        pins.delete(key);
      } else {
        if (!had && pins.size >= this.max)
          throw new Error(`Al massimo ${this.max} widget e media fissati: togline uno prima di fissarne un altro.`);
        pins.set(key, { ref, pinnedAt: had?.pinnedAt ?? now });
      }
      await this.write(pins, read);
      this.pins = pins;
      this.read = read;
      this.notify();
      return pinned;
    });
  }
}
