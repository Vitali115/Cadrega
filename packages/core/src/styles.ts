import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  applyStylePatch,
  CERTIFIED_STYLES,
  certifiedStyle,
  CUSTOM_STYLE_PREFIX,
  FLAT_STYLE_ID,
  FUME_STYLE_ID,
  STYLE_FORMAT,
  styleDocSchema,
  styleVersionSchema,
  type StyleAuthor,
  type StyleDoc,
  type StylePatch,
  type StylePush,
  type StyleSummary,
  type StyleVersion,
  type StyleVersionSummary,
} from "@cadrega/contracts";
import { t } from "@cadrega/i18n";

/** Edits by one hand closer than this are one version: a slider is not a hundred. */
const SAME_EDIT = 60_000;
/** Versions kept of one style, besides the first and the named ones: a looping agent must not grow a file without end. */
const MAX_VERSIONS = 200;
function trimmed(list: StyleVersion[]) {
  let extra = list.length - MAX_VERSIONS;
  return extra <= 0 ? list : list.filter((v, at) => at === 0 || v.named || extra-- <= 0);
}
const sameHand = (a: StyleAuthor, b: StyleAuthor) =>
  a.kind === b.kind && (a.kind !== "agent" || a.conversationId === (b as typeof a).conversationId);
const summary = ({ id, name, description, kind, basedOn, revision, updatedAt, updatedBy }: StyleDoc): StyleSummary => ({
  id,
  name,
  description,
  kind,
  ...(basedOn ? { basedOn } : {}),
  revision,
  updatedAt,
  updatedBy,
});

/**
 * The styles (docs/stili.md). Certified ones live in the code and this store has
 * no way to write them; custom ones are one JSON file each under `root`, with
 * their versions beside them. Which one is in use is its own small file, not part
 * of Appearance, so an agent can change it without racing the renderer's save.
 */
export class StyleStore {
  readonly listeners = new Set<(push: StylePush) => void>();
  private custom = new Map<string, StyleDoc>();
  private histories = new Map<string, StyleVersion[]>();
  private activeId = FUME_STYLE_ID;
  /** The Bots' light, off until the person turns it on. It belongs to no style. */
  private botLight = false;
  /** Names taken on disk by files out of the list: a new style never lands on them. */
  private occupied = new Set<string>();
  private loading?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly historyRoot: string;
  constructor(readonly root: string) {
    this.historyRoot = join(root, "history");
  }

  /** A load that failed is not kept: the next call tries again. */
  private load() {
    return (this.loading ??= this.read().catch((error) => {
      this.loading = undefined;
      throw error;
    }));
  }
  private async read() {
    await mkdir(this.historyRoot, { recursive: true, mode: 0o700 });
    for (const name of await readdir(this.historyRoot)) if (name.endsWith(".json")) this.occupied.add(name.slice(0, -5));
    for (const name of await readdir(this.root)) {
      if (!name.endsWith(".json") || name === "active.json") continue;
      this.occupied.add(name.slice(0, -5));
      try {
        const doc = styleDocSchema.parse(JSON.parse(await readFile(join(this.root, name), "utf8")));
        // A certified id on disk is not a certified style, and a copy of a file is not a second style.
        if (doc.kind === "custom" && doc.id.startsWith(CUSTOM_STYLE_PREFIX) && name === `${doc.id}.json`) this.custom.set(doc.id, doc);
      } catch {
        // A file another tool broke is left where it is, out of the list.
      }
    }
    try {
      const { id, botLight } = JSON.parse(await readFile(join(this.root, "active.json"), "utf8")) as { id?: string; botLight?: boolean };
      this.activeId = id && this.find(id) ? id : FLAT_STYLE_ID;
      this.botLight = botLight === true;
    } catch {
      // Never chosen: Fumé.
    }
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }
  private async atomic(file: string, text: string) {
    const temporary = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(temporary, text, { mode: 0o600 });
    await rename(temporary, file);
  }
  private saveActive() {
    return this.atomic(join(this.root, "active.json"), JSON.stringify({ id: this.activeId, botLight: this.botLight }));
  }
  private notify(push: StylePush) {
    for (const listener of this.listeners) {
      try {
        listener(push);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }
  private find(id: string) {
    return certifiedStyle(id) ?? this.custom.get(id);
  }
  private require(id: string) {
    const doc = this.find(id);
    if (!doc) throw new Error(`Nessuno stile «${id}».`);
    return doc;
  }
  /** The one rule certified styles depend on: nothing gets past here to change one. */
  private editable(id: string) {
    const doc = this.require(id);
    if (doc.kind === "certified")
      throw new Error(t("core.styles.certified", { name: doc.name }));
    return doc;
  }

  async list() {
    await this.load();
    return {
      active: this.activeId,
      botLight: this.botLight,
      styles: [...CERTIFIED_STYLES, ...[...this.custom.values()].sort((a, b) => b.updatedAt - a.updatedAt)].map(summary),
    };
  }
  async get(id: string): Promise<StyleDoc | null> {
    await this.load();
    return this.find(id) ?? null;
  }
  async active(): Promise<StyleDoc> {
    await this.load();
    return this.find(this.activeId) ?? CERTIFIED_STYLES[0]!;
  }

  /** A copy of any style, certified or not: the only way a custom style is born. */
  create(from: string, name: string, by: StyleAuthor) {
    return this.serial(async () => {
      await this.load();
      const source = this.require(from),
        now = Date.now(),
        slug = `${CUSTOM_STYLE_PREFIX}${name.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "stile"}`;
      let id = slug;
      while (this.find(id) || this.occupied.has(id)) id = `${slug}-${randomBytes(2).toString("hex")}`;
      const doc: StyleDoc = styleDocSchema.parse({
        ...source,
        format: STYLE_FORMAT,
        id,
        name,
        kind: "custom",
        basedOn: source.id,
        revision: 1,
        createdAt: now,
        updatedAt: now,
        updatedBy: by,
      });
      await this.save(doc);
      await this.keep(doc, `Copia di «${source.name}»`);
      this.notify({ type: "style", kind: "created", id, revision: 1, by });
      return doc;
    });
  }
  private async save(doc: StyleDoc) {
    await this.atomic(join(this.root, `${doc.id}.json`), JSON.stringify(doc, null, 2));
    this.custom.set(doc.id, doc);
  }

  // ── Versions ─────────────────────────────────────────────────────────────
  private async versions(id: string) {
    let list = this.histories.get(id);
    if (!list) {
      list = [];
      const file = join(this.historyRoot, `${id}.json`);
      let text: string | null = null;
      try {
        text = await readFile(file, "utf8");
      } catch {
        // None yet.
      }
      if (text !== null) {
        let raw: unknown = null;
        try {
          raw = JSON.parse(text);
        } catch {
          // Read below as nothing usable.
        }
        const entries: unknown[] = Array.isArray(raw) ? raw : [];
        for (const entry of entries) {
          const version = styleVersionSchema.safeParse(entry);
          if (version.success && version.data.doc.id === id) list.push(version.data);
        }
        // What another tool broke stays beside the file: the next edit will not write over it.
        if (!Array.isArray(raw) || list.length !== entries.length) await rename(file, `${file}.broken`).catch(() => {});
      }
      this.histories.set(id, list);
    }
    return list;
  }
  private async saveVersions(id: string, list: StyleVersion[]) {
    await this.atomic(join(this.historyRoot, `${id}.json`), JSON.stringify(list));
    this.histories.set(id, list);
  }
  /** A style is a few KB: the first version, the named ones and the last MAX_VERSIONS stay. */
  private async keep(doc: StyleDoc, note: string, explained = false) {
    const list = await this.versions(doc.id),
      last = list.at(-1),
      version: StyleVersion = { revision: doc.revision, at: doc.updatedAt, by: doc.updatedBy, note, doc };
    // The same hand, moments later, nothing named and nothing said about it: it is still the same edit.
    const merge =
      !explained &&
      !!last &&
      !last.named &&
      last.revision !== 1 &&
      sameHand(last.by, doc.updatedBy) &&
      doc.updatedAt - last.at < SAME_EDIT;
    await this.saveVersions(doc.id, trimmed(merge ? [...list.slice(0, -1), { ...version, note: last.note }] : [...list, version]));
  }
  async history(id: string): Promise<StyleVersionSummary[]> {
    await this.load();
    this.require(id);
    return (await this.versions(id)).map(({ doc: _doc, ...v }) => v).reverse();
  }
  /** A name for a version: it will not be merged with the next edit. */
  name(id: string, revision: number, note: string) {
    return this.serial(async () => {
      await this.load();
      this.editable(id);
      const list = await this.versions(id);
      if (!list.some((v) => v.revision === revision)) throw new Error(`Nessuna versione ${revision} di «${id}».`);
      await this.saveVersions(id, list.map((v) => (v.revision === revision ? { ...v, note, named: true } : v)));
    });
  }

  // ── Changes ──────────────────────────────────────────────────────────────
  update(id: string, patch: StylePatch, by: StyleAuthor, note?: string) {
    return this.serial(async () => {
      await this.load();
      const current = this.editable(id);
      const doc = styleDocSchema.parse({
        ...applyStylePatch(current, patch),
        revision: current.revision + 1,
        updatedAt: Date.now(),
        updatedBy: by,
      });
      await this.save(doc);
      await this.keep(doc, note ?? (by.kind === "agent" ? "Modifica dell'agente" : "Modifica"), note !== undefined);
      this.notify({ type: "style", kind: "updated", id, revision: doc.revision, by });
      return doc;
    });
  }
  /** Back to a version: a new one, the same as it was, so the step back is itself undone the same way. */
  revert(id: string, revision: number, by: StyleAuthor) {
    return this.serial(async () => {
      await this.load();
      const current = this.editable(id),
        version = (await this.versions(id)).find((v) => v.revision === revision);
      if (!version) throw new Error(`Nessuna versione ${revision} di «${id}».`);
      const doc = styleDocSchema.parse({
        ...version.doc,
        id,
        kind: "custom",
        revision: current.revision + 1,
        updatedAt: Date.now(),
        updatedBy: by,
      });
      await this.save(doc);
      const list = await this.versions(id);
      await this.saveVersions(
        id,
        trimmed([...list, { revision: doc.revision, at: doc.updatedAt, by, note: `Ripristino della versione ${revision}`, named: true, doc }]),
      );
      this.notify({ type: "style", kind: "updated", id, revision: doc.revision, by });
      return doc;
    });
  }
  activate(id: string, by: StyleAuthor) {
    return this.serial(async () => {
      await this.load();
      this.require(id);
      this.activeId = id;
      await this.saveActive();
      this.notify({ type: "style", kind: "activated", id, by });
    });
  }
  setBotLight(on: boolean, by: StyleAuthor) {
    return this.serial(async () => {
      await this.load();
      this.botLight = on;
      await this.saveActive();
      this.notify({ type: "style", kind: "botLight", id: this.activeId, by });
    });
  }
  /** Only the person deletes (no tool does); a style in use gives way to Flat first. */
  remove(id: string, by: StyleAuthor) {
    return this.serial(async () => {
      await this.load();
      this.editable(id);
      if (this.activeId === id) {
        this.activeId = FLAT_STYLE_ID;
        await this.saveActive();
        this.notify({ type: "style", kind: "activated", id: FLAT_STYLE_ID, by });
      }
      this.custom.delete(id);
      this.histories.delete(id);
      this.occupied.delete(id);
      await rm(join(this.root, `${id}.json`), { force: true });
      await rm(join(this.historyRoot, `${id}.json`), { force: true });
      this.notify({ type: "style", kind: "deleted", id, by });
    });
  }
}
