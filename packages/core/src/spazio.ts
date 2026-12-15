import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { downloadName } from "./zip";
import {
  blocksToMarkdown,
  spazioBlockInputSchema,
  spazioPageSchema,
  type SpazioAuthor,
  type SpazioBlock,
  type SpazioBlockInput,
  type SpazioOp,
  type SpazioPage,
  type SpazioPageSummary,
  type SpazioPush,
  type SpazioVersion,
  type SpazioVersionSummary,
} from "@cadrega/contracts";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const newBlockId = () => randomBytes(6).toString("base64url");
/** Cronologia: writing that resumes after this long keeps the page as it was. */
const PAUSE = 10 * 60_000;
/** A long session without pauses keeps one version every so often. */
const SESSION = 30 * 60_000;
/** Two hands writing at once keep at most one version this often, not one per turn. */
const HANDOVER = 2 * 60_000;
/** Versions kept per page; the oldest go first. */
const MAX_VERSIONS = 50;
const sameHand = (a: SpazioAuthor, b: SpazioAuthor) =>
  a.kind === b.kind && (a.kind === "user" || (a as { conversationId?: string }).conversationId === (b as { conversationId?: string }).conversationId);

/**
 * Spazio's pages (docs/spazio.md), one JSON file each under `root`. Every write
 * goes through one queue, and edits apply block by block: the person and any
 * number of agents can write the same page without overwriting each other.
 */
export class SpazioStore {
  readonly listeners = new Set<(push: SpazioPush) => void>();
  private pages = new Map<string, SpazioPage>();
  private loading?: Promise<void>;
  private queue: Promise<unknown> = Promise.resolve();
  private histories = new Map<string, SpazioVersion[]>();
  /** Each page's Cronologia, one JSON file each beside the pages' folder. */
  readonly historyRoot: string;
  constructor(readonly root: string) {
    this.historyRoot = join(dirname(root), "history");
  }

  private load() {
    return (this.loading ??= (async () => {
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      for (const name of await readdir(this.root)) {
        if (!name.endsWith(".json")) continue;
        try {
          const page = spazioPageSchema.parse(JSON.parse(await readFile(join(this.root, name), "utf8")));
          this.pages.set(page.id, page);
        } catch {
          // A file another tool broke is left where it is, out of the list.
        }
      }
    })());
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }
  private async write(page: SpazioPage) {
    const file = join(this.root, `${page.id}.json`);
    const temporary = join(this.root, `.${page.id}-${randomBytes(4).toString("hex")}.tmp`);
    await writeFile(temporary, JSON.stringify(page, null, 2), { mode: 0o600 });
    await rename(temporary, file);
    this.pages.set(page.id, page);
  }
  private notify(push: SpazioPush) {
    for (const listener of this.listeners) {
      try {
        listener(push);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }
  private require(id: string) {
    const page = this.pages.get(id);
    if (!page) throw new Error(`No page ${id}`);
    return page;
  }

  async list(trash = false): Promise<SpazioPageSummary[]> {
    await this.load();
    return [...this.pages.values()]
      .filter((p) => !!p.trashedAt === trash)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(summary);
  }
  async get(id: string): Promise<SpazioPage | null> {
    await this.load();
    return this.pages.get(id) ?? null;
  }
  /** The page as Markdown, with its page links titled. */
  async markdown(id: string) {
    const page = (await this.get(id)) ?? this.require(id);
    return blocksToMarkdown(page.blocks, (pid) => this.pages.get(pid)?.title);
  }

  /** Artefatti v3: the page's own file, by a validated id, when it exists (what an agent may read without the tools). */
  async file(id: string): Promise<string | null> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
    await this.load();
    return this.pages.has(id) ? resolve(join(this.root, `${id}.json`)) : null;
  }
  /** Artefatti v3: the page as a Markdown file to download: its title as the heading, then its blocks. Null for no such page. */
  async exportMarkdown(id: string): Promise<{ filename: string; markdown: string } | null> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return null;
    const page = await this.get(id);
    if (!page) return null;
    const body = await this.markdown(id);
    const title = page.title.trim();
    return {
      filename: downloadName(title, "md", "Pagina senza titolo"),
      markdown: `${title ? `# ${title.replace(/\s+/g, " ")}\n\n` : ""}${body}${body.endsWith("\n") ? "" : "\n"}`,
    };
  }
  create(input: { title?: string; blocks?: SpazioBlockInput[]; parentId?: string; project?: string; conversationId?: string; icon?: string }, by: SpazioAuthor) {
    return this.serial(async () => {
      await this.load();
      if (input.parentId) this.require(input.parentId);
      const now = Date.now();
      const page: SpazioPage = {
        id: randomUUID(),
        title: input.title ?? "",
        ...(input.icon ? { icon: input.icon } : {}),
        blocks: [],
        createdAt: now,
        updatedAt: now,
        createdBy: by,
        updatedBy: by,
        ...(input.parentId ? { parentId: input.parentId } : {}),
        ...(input.project ? { project: input.project } : {}),
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        revision: 1,
      };
      page.blocks = (input.blocks ?? []).map((b) => this.block(b, by, now, page.blocks));
      await this.write(page);
      this.notify({ type: "spazio", kind: "created", pageId: page.id, revision: page.revision, by });
      // A Sottopagina also appears in its parent, as a block.
      if (input.parentId) await this.applyOps(input.parentId, [{ op: "insert", after: "end", blocks: [{ type: "subpage", text: page.title, pageId: page.id }] }], by);
      return page;
    });
  }

  /** `rewrite`: the whole page is being replaced (page_write): what it was is kept. */
  edit(id: string, ops: SpazioOp[], by: SpazioAuthor, options: { rewrite?: boolean } = {}) {
    return this.serial(async () => {
      await this.load();
      return this.applyOps(id, ops, by, options.rewrite ? "rewrite" : undefined);
    });
  }
  private async applyOps(id: string, ops: SpazioOp[], by: SpazioAuthor, keep?: SpazioVersion["reason"]) {
    const current = this.require(id);
    await this.keep(current, by, keep ?? (ops.filter((o) => o.op === "delete").length >= 3 ? "rewrite" : undefined));
    const now = Date.now();
    const page: SpazioPage = { ...current, blocks: current.blocks.slice() };
    const at = (blockId: string) => {
      const index = page.blocks.findIndex((b) => b.id === blockId);
      if (index < 0) throw new Error(`No block ${blockId} in page ${id}`);
      return index;
    };
    const inserted: string[] = [];
    for (const op of ops) {
      switch (op.op) {
        case "insert": {
          const place = op.after === undefined ? 0 : op.after === "end" ? page.blocks.length : at(op.after) + 1;
          const fresh = op.blocks.map((b) => this.block(b, by, now, page.blocks));
          page.blocks.splice(place, 0, ...fresh);
          inserted.push(...fresh.map((b) => b.id));
          break;
        }
        case "update": {
          const index = at(op.id);
          const { op: _, id: __, ...fields } = op;
          const next: SpazioBlock = { ...page.blocks[index]!, by, updatedAt: now };
          for (const [key, value] of Object.entries(fields)) if (value !== undefined) (next as Record<string, unknown>)[key] = value;
          if (next.generationId === "") delete next.generationId;
          // A block that changes kind drops what only the old kind had.
          if (next.type !== "todo") delete next.checked;
          if (next.type !== "code") delete next.language;
          if (next.type !== "subpage" && next.type !== "link") delete next.pageId;
          if (next.type !== "table") delete next.rows;
          if (next.type !== "image") {
            delete next.images;
            delete next.width;
            delete next.generationId;
            delete next.prompt;
          }
          if (next.type !== "file") delete next.file;
          page.blocks[index] = next;
          break;
        }
        case "delete":
          page.blocks.splice(at(op.id), 1);
          break;
        case "move": {
          const [block] = page.blocks.splice(at(op.id), 1);
          page.blocks.splice(op.after === "start" ? 0 : at(op.after) + 1, 0, block!);
          break;
        }
        case "title":
          page.title = op.title;
          break;
        case "tags": {
          // Trimmed, once each whatever the case, in the order given.
          const seen = new Set<string>();
          const tags = op.tags.map((t) => t.trim().replace(/^#/, "")).filter((t) => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
          if (tags.length) page.tags = tags;
          else delete page.tags;
          break;
        }
        case "color":
          if (op.color) page.color = op.color;
          else delete page.color;
          break;
        case "project":
          if (op.project) page.project = op.project;
          else delete page.project;
          break;
        case "icon":
          if (op.icon) page.icon = op.icon;
          else delete page.icon;
          break;
      }
    }
    page.revision = current.revision + 1;
    page.updatedAt = now;
    page.updatedBy = by;
    spazioPageSchema.parse(page);
    await this.write(page);
    this.notify({ type: "spazio", kind: "updated", pageId: id, revision: page.revision, by });
    // A renamed page renames the Sottopagina blocks that show it.
    if (ops.some((o) => o.op === "title")) await this.retitle(page, by);
    return { page, inserted };
  }
  // ── Cronologia ──────────────────────────────────────────────────────────
  private async versions(id: string): Promise<SpazioVersion[]> {
    let list = this.histories.get(id);
    if (!list) {
      try {
        list = JSON.parse(await readFile(join(this.historyRoot, `${id}.json`), "utf8")) as SpazioVersion[];
        if (!Array.isArray(list)) list = [];
      } catch {
        list = [];
      }
      this.histories.set(id, list);
    }
    return list;
  }
  private async saveVersions(id: string, list: SpazioVersion[]) {
    await mkdir(this.historyRoot, { recursive: true, mode: 0o700 });
    const file = join(this.historyRoot, `${id}.json`);
    const temporary = join(this.historyRoot, `.${id}-${randomBytes(4).toString("hex")}.tmp`);
    await writeFile(temporary, JSON.stringify(list), { mode: 0o600 });
    await rename(temporary, file);
    this.histories.set(id, list);
  }
  /**
   * Keeps the page as it is now, before a change, when that means something
   * (SpazioVersion): another hand starts writing, the writing resumes after a
   * pause or has gone on for long, the page is rewritten or reverted. Typing
   * alone never keeps one.
   */
  private async keep(current: SpazioPage, by: SpazioAuthor, forced?: SpazioVersion["reason"]) {
    if (!current.blocks.length && !current.title) return;
    const list = await this.versions(current.id);
    const last = list.at(-1);
    if (last?.revision === current.revision) return;
    const now = Date.now();
    const since = now - (last?.keptAt ?? last?.at ?? current.createdAt);
    const reason: SpazioVersion["reason"] | undefined =
      forced ??
      (now - current.updatedAt >= PAUSE || since >= SESSION
        ? "pause"
        : !sameHand(current.updatedBy, by) && since >= HANDOVER
          ? "author"
          : undefined);
    if (!reason) return;
    const version: SpazioVersion = { revision: current.revision, at: current.updatedAt, keptAt: now, by: current.updatedBy, title: current.title, blocks: current.blocks, reason };
    await this.saveVersions(current.id, [...list, version].slice(-MAX_VERSIONS));
  }
  /** The Cronologia, newest first, without the blocks. */
  async history(id: string): Promise<SpazioVersionSummary[]> {
    await this.load();
    this.require(id);
    return (await this.versions(id))
      .map(({ blocks, ...v }) => ({ ...v, blocks: blocks.length }))
      .reverse();
  }
  async version(id: string, revision: number): Promise<SpazioVersion | null> {
    await this.load();
    return (await this.versions(id)).find((v) => v.revision === revision) ?? null;
  }
  /** The page as it was: what it is now becomes a version first, so going back is undone the same way. */
  revert(id: string, revision: number, by: SpazioAuthor) {
    return this.serial(async () => {
      await this.load();
      const current = this.require(id);
      const version = (await this.versions(id)).find((v) => v.revision === revision);
      if (!version) throw new Error(`No version ${revision} of page ${id}`);
      await this.keep(current, by, "revert");
      const now = Date.now();
      const page: SpazioPage = { ...current, title: version.title, blocks: version.blocks, revision: current.revision + 1, updatedAt: now, updatedBy: by };
      spazioPageSchema.parse(page);
      await this.write(page);
      this.notify({ type: "spazio", kind: "updated", pageId: id, revision: page.revision, by });
      return page;
    });
  }

  private async retitle(page: SpazioPage, by: SpazioAuthor) {
    for (const other of this.pages.values()) {
      if (other.id === page.id) continue;
      const blocks = other.blocks.filter((b) => b.type === "subpage" && b.pageId === page.id && b.text !== page.title);
      if (!blocks.length) continue;
      await this.applyOps(other.id, blocks.map((b) => ({ op: "update" as const, id: b.id, text: page.title })), by);
    }
  }
  private block(input: SpazioBlockInput, by: SpazioAuthor, now: number, taken: SpazioBlock[]): SpazioBlock {
    const parsed = spazioBlockInputSchema.parse(input);
    let id = parsed.id && ID.test(parsed.id) && !taken.some((b) => b.id === parsed.id) ? parsed.id : newBlockId();
    while (taken.some((b) => b.id === id)) id = newBlockId();
    return { ...parsed, id, by, updatedAt: now };
  }

  pin(id: string, pinned: boolean, by: SpazioAuthor) {
    return this.serial(async () => {
      await this.load();
      const { pinned: _, ...current } = this.require(id);
      const page: SpazioPage = { ...current, ...(pinned ? { pinned: true } : {}), revision: current.revision + 1 };
      await this.write(page);
      this.notify({ type: "spazio", kind: "updated", pageId: id, revision: page.revision, by });
      return page;
    });
  }
  /** Into the Cestino, with every page inside it. */
  trash(id: string, by: SpazioAuthor) {
    return this.serial(async () => {
      await this.load();
      const now = Date.now();
      for (const page of this.family(id)) {
        const next = { ...page, trashedAt: now, revision: page.revision + 1 };
        await this.write(next);
        this.notify({ type: "spazio", kind: "trashed", pageId: page.id, revision: next.revision, by });
      }
      return { trashed: true };
    });
  }
  restore(id: string, by: SpazioAuthor) {
    return this.serial(async () => {
      await this.load();
      for (const page of this.family(id)) {
        const next = { ...page, revision: page.revision + 1 };
        delete next.trashedAt;
        await this.write(next);
        this.notify({ type: "spazio", kind: "restored", pageId: page.id, revision: next.revision, by });
      }
      return { restored: true };
    });
  }
  /** Gone for good, with the pages inside it: only what is in the Cestino. */
  remove(id: string, by: SpazioAuthor) {
    return this.serial(async () => {
      await this.load();
      if (!this.require(id).trashedAt) throw new Error("Only a page in the Cestino can be deleted for good");
      for (const page of this.family(id)) {
        await rm(join(this.root, `${page.id}.json`), { force: true });
        await rm(join(this.historyRoot, `${page.id}.json`), { force: true });
        this.histories.delete(page.id);
        this.pages.delete(page.id);
        this.notify({ type: "spazio", kind: "deleted", pageId: page.id, revision: page.revision, by });
      }
      return { deleted: true };
    });
  }
  /** Shows a page in the app, as a tab of the chat asking (page_open). */
  async open(id: string, conversationId?: string) {
    await this.load();
    this.require(id);
    this.notify({ type: "spazio", kind: "open", pageId: id, ...(conversationId ? { conversationId } : {}) });
  }
  private family(id: string): SpazioPage[] {
    const root = this.require(id);
    const out = [root];
    for (let i = 0; i < out.length; i++) for (const p of this.pages.values()) if (p.parentId === out[i]!.id && !out.includes(p)) out.push(p);
    return out;
  }
}

export function summary(p: SpazioPage): SpazioPageSummary {
  return {
    id: p.id,
    title: p.title,
    ...(p.icon ? { icon: p.icon } : {}),
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    updatedBy: p.updatedBy,
    ...(p.pinned ? { pinned: true } : {}),
    ...(p.trashedAt ? { trashedAt: p.trashedAt } : {}),
    ...(p.parentId ? { parentId: p.parentId } : {}),
    ...(p.project ? { project: p.project } : {}),
    ...(p.tags?.length ? { tags: p.tags } : {}),
    ...(p.color ? { color: p.color } : {}),
    ...(p.conversationId ? { conversationId: p.conversationId } : {}),
    revision: p.revision,
    blocks: p.blocks.length,
    preview: preview(p.blocks),
  };
}

/** What a card shows of a page: its first blocks with words in them, about a sheet's worth. */
function preview(blocks: SpazioBlock[]) {
  const out: SpazioPageSummary["preview"] = [];
  let room = 420;
  for (const b of blocks) {
    if (room <= 0 || out.length >= 8) break;
    const text = (b.type === "table" ? (b.rows ?? []).map((r) => r.join(" · ")).join(" — ") : b.text).replace(/\s+/g, " ").trim();
    if (!text && b.type !== "divider") continue;
    out.push({ type: b.type, text: text.slice(0, room), ...(b.type === "todo" ? { checked: !!b.checked } : {}) });
    room -= text.length + 40;
  }
  return out;
}
