import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { constants as fsConstants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { basename, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { visualThemeTag, withVisualBootstrap } from "./canvas-show";
import { canvasEntry, canvasFiles, ensureCanvasDirectory } from "./canvas-files";
import { existingPreview, isPreviewFile, previewName } from "./canvas-previews";
import { attachmentDisposition, downloadName, zipChunks, type ZipEntry } from "./zip";
import {
  CANVAS_COVER_BOARDS,
  CANVAS_ID,
  MAX_CANVAS_ASSET_BYTES,
  canvasArtifactSchema,
  canvasAssetType,
  normalizeCanvasConfig,
  type CanvasArtifact,
  type CanvasArtifactDetail,
  type CanvasArtifactSummary,
  type CanvasAsset,
  type CanvasConfig,
  type CanvasCoverBoard,
  type CanvasPush,
  type CanvasUi,
  VISUAL_POLICY,
} from "@cadrega/contracts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** The most one canvas's zip holds: each source is at most MAX_CANVAS_ASSET_BYTES, the whole this. */
export const MAX_CANVAS_EXPORT_BYTES = 512 * 1024 * 1024;
/** An export refused before its first byte, with the words its answer says (413). */
export class CanvasExportRefused extends Error {}
/** How many boards with a source a cover looks for a file of, at most, per canvas listed. */
const COVER_PROBES = 32;
/** What a canvas nobody has filled in yet contains: one page, one white board. */
export function emptyCanvasConfig(title = "Untitled"): CanvasConfig {
  return normalizeCanvasConfig({
    v: 3,
    title,
    launch: { view: "canvas", page: "page-1" },
    pages: [{ id: "page-1", name: "Page 1" }],
    boards: {
      "Artboard-1.dc.html": {
        title: "Artboard 1",
        x: 0,
        y: 0,
        w: 800,
        h: 600,
        page: "page-1",
        blank: true,
      },
    },
    notes: {},
    shapes: {},
    order: ["Artboard-1.dc.html"],
  });
}

/** Width and height from the header bytes of a PNG, JPEG, GIF or WebP. */
export function imageSize(data: Buffer): { w: number; h: number } | null {
  if (data.length >= 24 && data.toString("ascii", 1, 4) === "PNG")
    return { w: data.readUInt32BE(16), h: data.readUInt32BE(20) };
  if (data.length >= 10 && data.toString("ascii", 0, 3) === "GIF")
    return { w: data.readUInt16LE(6), h: data.readUInt16LE(8) };
  if (
    data.length >= 30 &&
    data.toString("ascii", 0, 4) === "RIFF" &&
    data.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = data.toString("ascii", 12, 16);
    if (chunk === "VP8 ")
      return {
        w: data.readUInt16LE(26) & 0x3fff,
        h: data.readUInt16LE(28) & 0x3fff,
      };
    if (chunk === "VP8L") {
      const bits = data.readUInt32LE(21);
      return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X")
      return {
        w: (data.readUIntLE(24, 3) & 0xffffff) + 1,
        h: (data.readUIntLE(27, 3) & 0xffffff) + 1,
      };
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) return null;
      const marker = data[offset + 1]!;
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const length = data.readUInt16BE(offset + 2);
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      )
        return {
          h: data.readUInt16BE(offset + 5),
          w: data.readUInt16BE(offset + 7),
        };
      offset += 2 + length;
    }
  }
  return null;
}

/**
 * Every artifact is its own folder under the data directory, never inside a
 * project: `canvas.json` plus `assets/<boardId>` sources. Creating,
 * duplicating and deleting an artifact is creating, copying and removing that
 * folder, so nothing else has to know about it.
 */
export class CanvasStore {
  readonly listeners = new Set<(push: CanvasPush) => void>();
  /** Reading an asset needs this, not the API token: an HTML board runs
   * sandboxed and could disclose the URL it was loaded from. */
  readonly assetKey = randomBytes(24).toString("hex");
  private locks = new Map<string, Promise<unknown>>();
  constructor(readonly root: string) {}

  private dir(id: string) {
    if (!UUID.test(id)) throw new Error("Invalid canvas ID");
    return join(this.root, id);
  }
  private assetName(id: string) {
    if (!CANVAS_ID.test(id) || id.includes(".."))
      throw new Error("Invalid board ID");
    if (!canvasAssetType(id))
      throw new Error(
        "A board source needs an .html, .png, .jpg, .webp, .gif or .svg id",
      );
    return id;
  }
  /** One writer per artifact: agent tools and the UI never interleave a read-modify-write. */
  private locked<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    this.locks.set(id, next);
    void next
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        if (this.locks.get(id) === next) this.locks.delete(id);
      });
    return next;
  }
  /** A push that is not an artifact write (a board preview was made). */
  announce(push: CanvasPush) {
    this.notify(push);
  }
  private notify(push: CanvasPush) {
    for (const listener of this.listeners) {
      try {
        listener(push);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }
  private async read(id: string): Promise<CanvasArtifact | null> {
    try {
      const file = join(this.dir(id), "canvas.json");
      if (!(await canvasEntry(this.root, file))?.isFile()) return null;
      const parsed = canvasArtifactSchema.parse(JSON.parse(await readFile(file, "utf8")));
      return parsed.id === id ? parsed : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  private async write(artifact: CanvasArtifact) {
    const directory = this.dir(artifact.id);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await ensureCanvasDirectory(this.root, directory);
    await ensureCanvasDirectory(this.root, join(directory, "assets"));
    const temporary = join(
      directory,
      `canvas-${randomBytes(6).toString("hex")}.tmp`,
    );
    await writeFile(temporary, JSON.stringify(artifact, null, 2), {
      mode: 0o600,
    });
    await rename(temporary, join(directory, "canvas.json"));
  }
  private summary(a: CanvasArtifact, cover: CanvasCoverBoard[] = []): CanvasArtifactSummary {
    return {
      id: a.id,
      title: a.config.title,
      pages: a.config.pages.length,
      boards: Object.keys(a.config.boards).length,
      notes: Object.keys(a.config.notes).length,
      pinned: a.pinned,
      origin: a.origin,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      revision: a.revision,
      ...(a.project ? { project: a.project } : {}),
      ...(a.conversationId ? { conversationId: a.conversationId } : {}),
      cover,
    };
  }
  /** A board's source as its preview's name needs it (CanvasPreviews), or null when it has none on disk. */
  private async coverSource(a: CanvasArtifact, board: string) {
    let path: string | null;
    try {
      path = this.sourcePath(a, board);
    } catch {
      return null;
    }
    const info = path ? await canvasEntry(this.root, path) : null;
    if (!info?.isFile()) return null;
    const hash = a.assetFiles[board];
    return { updatedAt: Math.round(info.mtimeMs), ...(hash ? { sha256: hash } : {}) };
  }
  /**
   * Artefatti v3: the boards a gallery card shows (`CanvasArtifactSummary.cover`): by page order
   * then board order, those with a source first, blank or source-less ones after. Each board's
   * preview is a file already on disk (current, else its last): nothing is rendered here, and a
   * canvas without a previews folder has boards without one.
   */
  private async cover(a: CanvasArtifact): Promise<CanvasCoverBoard[]> {
    const pageAt = new Map(a.config.pages.map((p, i) => [p.id, i]));
    const orderAt = new Map(a.config.order.map((id, i) => [id, i]));
    const last = Number.MAX_SAFE_INTEGER;
    const boards = Object.entries(a.config.boards)
      .filter(([, b]) => pageAt.has(b.page))
      .sort(
        ([x, bx], [y, by]) =>
          pageAt.get(bx.page)! - pageAt.get(by.page)! || (orderAt.get(x) ?? last) - (orderAt.get(y) ?? last),
      );
    const filled: Array<{ id: string; current: string }> = [];
    const spare: string[] = [];
    let probes = 0;
    for (const [id, board] of boards) {
      if (filled.length >= CANVAS_COVER_BOARDS) break;
      if (!board.blank && probes < COVER_PROBES) {
        probes++;
        const source = await this.coverSource(a, id);
        if (source) {
          filled.push({ id, current: previewName(id, source, board.w, board.h) });
          continue;
        }
      }
      if (spare.length < CANVAS_COVER_BOARDS) spare.push(id);
    }
    const chosen = [...filled, ...spare.map((id) => ({ id, current: null }))].slice(0, CANVAS_COVER_BOARDS);
    if (!chosen.length) return [];
    const files = (await canvasFiles(this.root, join(this.dir(a.id), "previews"))).filter(isPreviewFile);
    return chosen.map(({ id, current }) => {
      const board = a.config.boards[id]!;
      const preview = files.length ? existingPreview(files, id, current) : undefined;
      return {
        id,
        page: board.page,
        ...(board.title ? { title: board.title } : {}),
        w: board.w,
        h: board.h,
        ...(preview ? { preview } : {}),
      };
    });
  }
  private sourcePath(a: CanvasArtifact, board: string) {
    this.assetName(board);
    const hash = a.assetFiles[board];
    return hash === null
      ? null
      : hash
        ? join(this.dir(a.id), "sources", hash, board)
        : join(this.dir(a.id), "assets", board);
  }
  private async sourceDetails(
    a: CanvasArtifact,
  ): Promise<Record<string, CanvasAsset>> {
    const names = new Set([
      ...(await canvasFiles(this.root, join(this.dir(a.id), "assets"))),
      ...Object.keys(a.assetFiles),
    ]);
    const result: Record<string, CanvasAsset> = {};
    await Promise.all(
      [...names].map(async (name) => {
        const type = canvasAssetType(name);
        if (!type || !CANVAS_ID.test(name) || name.includes("..")) return;
        const path = this.sourcePath(a, name);
        if (!path) return;
        const info = await canvasEntry(this.root, path);
        if (!info?.isFile()) return;
        result[name] = {
          ...type,
          bytes: info.size,
          path: resolve(path),
          updatedAt: Math.round(info.mtimeMs),
          ...(a.assetFiles[name] ? { sha256: a.assetFiles[name]! } : {}),
        };
      }),
    );
    return result;
  }
  async assets(id: string): Promise<Record<string, CanvasAsset>> {
    const a = await this.read(id);
    return a ? this.sourceDetails(a) : {};
  }
  private async detail(a: CanvasArtifact): Promise<CanvasArtifactDetail> {
    return {
      ...a,
      path: resolve(this.dir(a.id)),
      assets: await this.sourceDetails(a),
    };
  }
  version(a: CanvasArtifact) {
    return `${a.revision}:${a.assetRevision}`;
  }
  async readSource(path: string) {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_CANVAS_ASSET_BYTES)
      throw new Error("A source must be a file of at most 20 MB");
    const data = await readFile(path);
    if (data.length > MAX_CANVAS_ASSET_BYTES)
      throw new Error("A source is limited to 20 MB");
    return data;
  }
  private async stage(a: CanvasArtifact, sources: Map<string, Buffer | null>) {
    for (const [board, data] of sources) {
      this.assetName(board);
      if (data === null) {
        a.assetFiles[board] = null;
        continue;
      }
      if (data.length > MAX_CANVAS_ASSET_BYTES)
        throw new Error("A board source is limited to 20 MB");
      const hash = createHash("sha256").update(data).digest("hex");
      const directory = join(this.dir(a.id), "sources", hash);
      await ensureCanvasDirectory(this.root, join(this.dir(a.id), "sources"));
      await ensureCanvasDirectory(this.root, directory);
      const path = join(directory, board),
        tmp = path + "." + randomBytes(6).toString("hex") + ".tmp";
      await writeFile(tmp, data, { mode: 0o600 });
      await rename(tmp, path);
      a.assetFiles[board] = hash;
    }
    if (sources.size) a.assetRevision++;
  }
  /** Sources become visible with the document's single atomic rename. Failed
   * staging can leave unreferenced immutable files, never a partially published page. */
  transaction<T>(
    id: string,
    options: { baseVersion?: string; requestId?: string; hash: string },
    change: (
      draft: CanvasArtifactDetail,
      sources: Map<string, Buffer | null>,
    ) => Promise<T>,
  ): Promise<{
    revision: number;
    version: string;
    results: T;
    replayed?: boolean;
  }> {
    return this.locked(id, async () => {
      const current = await this.read(id);
      if (!current) throw new Error("Canvas not found");
      const receipt = options.requestId && current.receipts[options.requestId];
      if (receipt) {
        if (receipt.hash !== options.hash)
          throw new Error(
            "IDEMPOTENCY_CONFLICT: requestId already used for different content",
          );
        return {
          ...(receipt.result as {
            revision: number;
            version: string;
            results: T;
          }),
          replayed: true,
        };
      }
      if (options.baseVersion && options.baseVersion !== this.version(current))
        throw new Error(
          `VERSION_CONFLICT: expected ${options.baseVersion}, current ${this.version(current)}`,
        );
      const draft = await this.detail(structuredClone(current));
      const sources = new Map<string, Buffer | null>();
      const results = await change(draft, sources);
      draft.config = normalizeCanvasConfig(draft.config);
      await this.stage(draft, sources);
      draft.revision++;
      draft.updatedAt = Date.now();
      const result = {
        revision: draft.revision,
        version: this.version(draft),
        results,
      };
      if (options.requestId) {
        draft.receipts[options.requestId] = { hash: options.hash, result };
        const keys = Object.keys(draft.receipts);
        for (const key of keys.slice(0, Math.max(0, keys.length - 64)))
          delete draft.receipts[key];
      }
      await this.write(canvasArtifactSchema.parse(draft));
      this.notify({
        type: "canvas",
        kind: "updated",
        artifactId: id,
        revision: draft.revision,
        origin: "agent",
      });
      return result;
    });
  }

  /** Every artifact, pinned first then newest change; `cover: false` leaves each `cover` empty (an agent's list). */
  async list(options: { cover?: boolean } = {}): Promise<CanvasArtifactSummary[]> {
    if (!(await canvasEntry(this.root, this.root))) return [];
    const entries = await readdir(this.root).catch(() => [] as string[]);
    const artifacts: CanvasArtifact[] = [];
    for (const entry of entries) {
      if (!UUID.test(entry)) continue;
      const artifact = await this.read(entry).catch(() => null);
      if (artifact) artifacts.push(artifact);
    }
    artifacts.sort(
      (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt,
    );
    if (options.cover === false) return artifacts.map((a) => this.summary(a));
    // A few canvases at a time: a few stats and one folder read each, never a render.
    const out: CanvasArtifactSummary[] = [];
    for (let at = 0; at < artifacts.length; at += 16)
      out.push(
        ...(await Promise.all(
          artifacts
            .slice(at, at + 16)
            .map(async (a) => this.summary(a, await this.cover(a).catch(() => []))),
        )),
      );
    return out;
  }
  async get(id: string): Promise<CanvasArtifactDetail | null> {
    const artifact = await this.read(id);
    return artifact ? this.detail(artifact) : null;
  }
  async create(
    input: {
      title?: string;
      config?: unknown;
      origin?: CanvasArtifact["origin"];
      /** Artefatti v3: the project (its folder) and the chat it is made for. */
      project?: string;
      conversationId?: string;
    } = {},
    origin: "ui" | "agent" = "ui",
  ): Promise<CanvasArtifactDetail> {
    const config = input.config
      ? normalizeCanvasConfig(input.config)
      : emptyCanvasConfig(input.title);
    if (input.title) config.title = input.title;
    const now = Date.now();
    const artifact = canvasArtifactSchema.parse({
      id: randomUUID(),
      config,
      ui: { pageId: config.launch?.page ?? config.pages[0]!.id, views: {} },
      pinned: false,
      origin:
        input.origin ??
        (origin === "agent" ? "agent" : input.config ? "imported" : "created"),
      createdAt: now,
      updatedAt: now,
      revision: 1,
      ...(input.project ? { project: input.project } : {}),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    });
    await this.write(artifact);
    this.notify({
      type: "canvas",
      kind: "created",
      artifactId: artifact.id,
      revision: 1,
      origin,
    });
    return this.detail(artifact);
  }
  /** Save a UI snapshot with a revision check. Camera-only changes do not
   * invalidate agent edits or visual evidence for the unchanged design. */
  save(
    id: string,
    input: {
      config: unknown;
      ui?: CanvasUi;
      pinned?: boolean;
      baseRevision?: number;
    },
    origin: "ui" | "agent" = "ui",
  ): Promise<{ revision: number }> {
    return this.locked(id, async () => {
      const current = await this.read(id);
      if (!current) throw new Error("Canvas not found");
      if (
        input.baseRevision !== undefined &&
        input.baseRevision !== current.revision
      )
        throw new Error(
          `Canvas changed elsewhere (revision ${current.revision})`,
        );
      // A save's `pinned` changes the pin only when it is not the echo of what the saves last
      // carried: an editor that loaded the canvas before a pin made elsewhere keeps it.
      const echoed = current.savedPinned ?? current.pinned;
      const next: CanvasArtifact = {
        ...current,
        config: normalizeCanvasConfig(input.config),
        ui: input.ui ?? current.ui,
        pinned: input.pinned === undefined || input.pinned === echoed ? current.pinned : input.pinned,
        ...(input.pinned !== undefined ? { savedPinned: input.pinned } : {}),
      };
      const documentChanged =
        !isDeepStrictEqual(next.config, current.config) ||
        next.pinned !== current.pinned;
      if (!documentChanged && isDeepStrictEqual(next.ui, current.ui) && next.savedPinned === current.savedPinned)
        return { revision: current.revision };
      if (documentChanged) {
        next.updatedAt = Date.now();
        next.revision++;
      }
      await this.write(next);
      this.notify({
        type: "canvas",
        kind: "updated",
        artifactId: id,
        revision: next.revision,
        origin,
      });
      return { revision: next.revision };
    });
  }
  /**
   * Artefatti v3: pins or unpins a canvas from outside its editor (`artifacts.pin`), under the
   * artifact's lock. A pin is not a change of what the canvas holds: its revision (what a save
   * compares) and its time stay, so an editor open on it with unsaved changes saves them without a
   * conflict; and the `pinned` its saves keep echoing is remembered (`savedPinned`), so they do not
   * undo the pin. The lists learn of it by the usual push, with the same revision.
   */
  pin(id: string, pinned: boolean, origin: "ui" | "agent" = "ui"): Promise<{ pinned: boolean; revision: number }> {
    return this.locked(id, async () => {
      const current = await this.read(id);
      if (!current) throw new Error("Canvas not found");
      if (current.pinned === pinned) return { pinned, revision: current.revision };
      const next: CanvasArtifact = { ...current, pinned, savedPinned: current.savedPinned ?? current.pinned };
      await this.write(next);
      this.notify({ type: "canvas", kind: "updated", artifactId: id, revision: next.revision, origin });
      return { pinned, revision: next.revision };
    });
  }
  /** Artefatti v3: a canvas's cover boards (`CanvasArtifactSummary.cover`), or null for none such. */
  async coverBoards(id: string): Promise<CanvasCoverBoard[] | null> {
    const artifact = await this.read(id);
    return artifact ? this.cover(artifact) : null;
  }
  /** The cover of an artifact already read (a thumb's one read of the canvas). */
  coverOf(artifact: CanvasArtifact): Promise<CanvasCoverBoard[]> {
    return this.cover(artifact);
  }
  /** The artifact's folder (`canvas.json` inside) when it exists, by a validated id. */
  async folder(id: string): Promise<string | null> {
    if (!UUID.test(id)) return null;
    const info = await canvasEntry(this.root, join(this.dir(id), "canvas.json"));
    return info?.isFile() ? resolve(this.dir(id)) : null;
  }
  /** Read, change, validate, write: how every agent tool edits an artifact. */
  mutate(
    id: string,
    change: (
      config: CanvasConfig,
      artifact: CanvasArtifact,
    ) => void | Promise<void>,
    origin: "ui" | "agent" = "agent",
  ): Promise<CanvasArtifactDetail> {
    return this.locked(id, async () => {
      const current = await this.read(id);
      if (!current) throw new Error("Canvas not found");
      const draft = structuredClone(current);
      await change(draft.config, draft);
      const next: CanvasArtifact = {
        ...draft,
        config: normalizeCanvasConfig(draft.config),
        updatedAt: Date.now(),
        revision: current.revision + 1,
      };
      await this.write(next);
      this.notify({
        type: "canvas",
        kind: "updated",
        artifactId: id,
        revision: next.revision,
        origin,
      });
      return this.detail(next);
    });
  }
  async duplicate(
    id: string,
    title?: string,
    origin: "ui" | "agent" = "ui",
  ): Promise<CanvasArtifactDetail> {
    const source = await this.read(id);
    if (!source) throw new Error("Canvas not found");
    const now = Date.now();
    // Its project and its chat (Artefatti v3) come along with the rest.
    const copy = canvasArtifactSchema.parse({
      ...structuredClone(source),
      id: randomUUID(),
      config: {
        ...source.config,
        title: title ?? `${source.config.title} (copia)`,
      },
      pinned: false,
      savedPinned: undefined,
      origin: "duplicated",
      assetFiles: {},
      assetRevision: 0,
      receipts: {},
      createdAt: now,
      updatedAt: now,
      revision: 1,
    });
    await this.write(copy);
    for (const [name, asset] of Object.entries(
      await this.sourceDetails(source),
    ))
      await copyFile(asset.path, join(this.dir(copy.id), "assets", name));
    this.notify({
      type: "canvas",
      kind: "created",
      artifactId: copy.id,
      revision: 1,
      origin,
    });
    return this.detail(copy);
  }
  delete(id: string, origin: "ui" | "agent" = "ui"): Promise<void> {
    return this.locked(id, async () => {
      if (!(await this.read(id))) throw new Error("Canvas not found");
      await rm(this.dir(id), { recursive: true, force: true });
      this.notify({
        type: "canvas",
        kind: "deleted",
        artifactId: id,
        revision: 0,
        origin,
      });
    });
  }

  assetPath(id: string, board: string) {
    return join(this.dir(id), "assets", this.assetName(board));
  }
  async putAsset(
    id: string,
    board: string,
    data: Buffer,
    origin: "ui" | "agent" = "ui",
  ) {
    return this.locked(id, async () => {
      const a = await this.read(id);
      if (!a) throw new Error("Canvas not found");
      await this.stage(a, new Map([[board, data]]));
      a.updatedAt = Date.now();
      await this.write(a);
      this.notify({
        type: "canvas",
        kind: "updated",
        artifactId: id,
        revision: 0,
        origin,
      });
      return {
        kind: canvasAssetType(board)!.kind,
        bytes: data.length,
        path: this.sourcePath(a, board)!,
      };
    });
  }

  /** A file an agent produced elsewhere, copied into the artifact's folder. */
  async importAsset(
    id: string,
    board: string,
    sourcePath: string,
    origin: "ui" | "agent" = "agent",
  ) {
    const source = resolve(sourcePath);
    const info = await stat(source).catch(() => null);
    if (!info?.isFile()) throw new Error(`No file at ${sourcePath}`);
    if (info.size > MAX_CANVAS_ASSET_BYTES)
      throw new Error("A board source is limited to 20 MB");
    return this.putAsset(id, board, await readFile(source), origin);
  }
  async copyAsset(id: string, from: string, to: string) {
    const a = await this.read(id);
    const source = a && this.sourcePath(a, from);
    if (!source || !(await canvasEntry(this.root, source))?.isFile())
      return false;
    await this.putAsset(id, to, await readFile(source));
    return true;
  }
  async deleteAsset(id: string, board: string, origin: "ui" | "agent" = "ui") {
    return this.locked(id, async () => {
      const a = await this.read(id);
      if (!a) throw new Error("Canvas not found");
      await this.stage(a, new Map([[board, null]]));
      await this.write(a);
      this.notify({
        type: "canvas",
        kind: "updated",
        artifactId: id,
        revision: 0,
        origin,
      });
    });
  }
  async readAsset(id: string, board: string) {
    const a = await this.read(id);
    const path = a && this.sourcePath(a, board);
    if (!path || !(await canvasEntry(this.root, path))?.isFile()) throw new Error("Board source not found");
    return readFile(path);
  }
  /** Streams one source with headers that keep an HTML board in its sandbox. */
  async serveAsset(
    id: string,
    board: string,
    res: ServerResponse,
    hash?: string,
    /** Shown in the chat: the page reports its long tasks to the timeline. */
    bridge = false,
  ) {
    const type = canvasAssetType(basename(board));
    const a = await this.read(id);
    if (hash && !/^[a-f0-9]{64}$/.test(hash))
      throw new Error("Invalid source hash");
    this.assetName(board);
    const path =
      a &&
      (hash
        ? join(this.dir(id), "sources", hash, board)
        : this.sourcePath(a, board));
    const info = path ? await canvasEntry(this.root, path) : null;
    if (!type || !info?.isFile()) {
      res
        .writeHead(404, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: "Not found" }));
      return;
    }
    // Every HTML board gets the person's theme first in its head; in the chat
    // the gate's script too.
    const body =
      type.kind === "html"
        ? Buffer.from(
            withVisualBootstrap(
              await readFile(path!, "utf8"),
              bridge ? undefined : visualThemeTag(),
            ),
          )
        : undefined;
    res.writeHead(200, {
      "Content-Type":
        type.kind === "html" ? `${type.type}; charset=utf-8` : type.type,
      "Content-Length": body?.length ?? info.size,
      // A source read by its hash never changes: a page shown in the chat comes
      // back from the cache each time it turns live again.
      "Cache-Control": hash ? "private, max-age=31536000, immutable" : "no-store",
      "X-Content-Type-Options": "nosniff",
      // The board runs alone, as a widget in the chat does: inline scripts and
      // styles, embedded media, and the CDNs as its only network.
      "Content-Security-Policy":
        type.kind === "html"
          ? VISUAL_POLICY
          : "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    });
    if (body) res.end(body);
    else createReadStream(path!).pipe(res);
  }
  /**
   * Artefatti v3: the artifact as a zip to download: `canvas.json` as a folder of its own reads it
   * (each board's current source under `assets/`, no pointer of this Mac: no source hashes, no
   * receipts, no project or chat), then those sources. Never the previews or the posters.
   */
  async export(id: string): Promise<{ filename: string; entries: AsyncGenerator<ZipEntry> } | null> {
    const a = UUID.test(id) ? await this.read(id).catch(() => null) : null;
    if (!a) return null;
    const sources = await this.sourceDetails(a);
    const { project: _project, conversationId: _chat, savedPinned: _echo, ...kept } = a;
    const document = Buffer.from(JSON.stringify({ ...kept, assetFiles: {}, assetRevision: 0, receipts: {} }, null, 2));
    // Only regular files of the artifact's own folder, reached through no link (the note tells an
    // agent where that folder is): what is not, is left out. The sizes are known before the first byte.
    const root = await realpath(this.dir(a.id));
    const files: { name: string; path: string; bytes: number; updatedAt: number }[] = [];
    let total = document.length;
    for (const name of Object.keys(sources).sort()) {
      const path = sources[name]!.path;
      const info = await lstat(path).catch(() => null);
      const real = info?.isFile() ? await realpath(path).catch(() => null) : null;
      if (!info || !real || real !== join(root, relative(resolve(this.dir(a.id)), path)) || !real.startsWith(root + sep)) continue;
      if (info.size > MAX_CANVAS_ASSET_BYTES)
        throw new CanvasExportRefused(`La sorgente ${name} supera i 20 MB che un canvas tiene: il canvas non si esporta.`);
      total += info.size;
      if (total > MAX_CANVAS_EXPORT_BYTES)
        throw new CanvasExportRefused(`Il canvas supera i ${MAX_CANVAS_EXPORT_BYTES / 1024 / 1024} MB che un'esportazione tiene.`);
      files.push({ name, path, bytes: info.size, updatedAt: sources[name]!.updatedAt });
    }
    async function* entries(): AsyncGenerator<ZipEntry> {
      yield { name: "canvas.json", data: document, modified: new Date(a!.updatedAt) };
      for (const file of files) {
        // Opened without following a link, and read only if it is still the file it was.
        const handle = await open(file.path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW).catch(() => null);
        if (!handle) continue;
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size > MAX_CANVAS_ASSET_BYTES || info.size !== file.bytes) continue;
          yield { name: `assets/${file.name}`, data: await handle.readFile(), modified: new Date(file.updatedAt) };
        } finally {
          await handle.close();
        }
      }
    }
    return { filename: downloadName(a.config.title, "zip", "Canvas"), entries: entries() };
  }
  /** GET /canvas/<id>/export.zip: the export, streamed; a canvas that is not there is a 404. */
  async serveExport(id: string, res: ServerResponse) {
    // Everything that can fail before the first byte fails here, as an answer: never halfway.
    let exported: Awaited<ReturnType<CanvasStore["export"]>>;
    let disposition: string;
    try {
      exported = await this.export(id);
      disposition = exported ? attachmentDisposition(exported.filename) : "";
    } catch (error) {
      const refused = error instanceof CanvasExportRefused;
      res
        .writeHead(refused ? 413 : 500, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: refused ? error.message : "The canvas could not be exported" }));
      return;
    }
    if (!exported) {
      res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "Not found" }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/zip",
      "Content-Disposition": disposition,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    try {
      for await (const chunk of zipChunks(exported.entries)) {
        if (res.destroyed) return;
        if (!res.write(chunk))
          await new Promise<void>((go) => {
            res.once("drain", go);
            res.once("close", go);
          });
      }
      res.end();
    } catch {
      res.destroy();
    }
  }
  /** An agent asks the app to show an artifact; the renderer opens or fronts
   * its tab in the panel of the agent's chat. */
  requestOpen(artifactId: string, page?: string, conversationId?: string) {
    this.notify({
      type: "canvas",
      kind: "open",
      artifactId,
      ...(page ? { page } : {}),
      ...(conversationId ? { conversationId } : {}),
    });
  }
}
