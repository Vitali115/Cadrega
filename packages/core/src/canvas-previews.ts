import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { join } from "node:path";
import type {
  CanvasArtifactDetail,
  CanvasPreviewState,
  CanvasPush,
} from "@cadrega/contracts";
import { canvasEntry, canvasFiles, ensureCanvasDirectory } from "./canvas-files";
import type { CanvasStore } from "./canvas";

/**
 * Board previews: the real pictures behind the canvas's page gutter and grid view.
 *
 * A board has at most one preview, `<artifact>/previews/<file>.jpg`, named after the
 * board, the source it shows (its sha256, or its mtime for a legacy source) and the
 * size it lays out at. So a preview is current exactly while that source and size are,
 * and many runs of an agent that rewrites a board leave one file, not a history.
 *
 * Previews are made only when something asks for them (the gutter's card, the grid,
 * a warm-up once the canvas is quiet), one at a time, by the desktop's offscreen
 * previewer. A burst of edits collapses into one render of the latest source; a
 * render that comes back already outdated is kept only until the next one lands.
 * Until then the board's last preview is shown, and failing that its rectangle.
 */

/** What the desktop renders: a board's source at its own size. */
export interface CanvasPreviewJob {
  url: string;
  path: string;
  kind: "html" | "image";
  type: string;
  width: number;
  height: number;
}
export type CanvasPreviewRender = (
  job: CanvasPreviewJob,
  signal: AbortSignal,
) => Promise<Buffer>;

const VERSION = "v1";
const FILE = /^([a-f0-9]{16})\.([a-z0-9]{1,24})\.(\d{1,5})x(\d{1,5})\.v1\.jpg$/;
const DEBOUNCE = 400;
const TIMEOUT = 25000;

/** The file of a board's preview for its current source and size. */
export function previewName(
  board: string,
  asset: { sha256?: string; updatedAt: number },
  width: number,
  height: number,
) {
  const id = createHash("sha1").update(board).digest("hex").slice(0, 16);
  const source = asset.sha256
    ? asset.sha256.slice(0, 20)
    : "t" + Math.round(asset.updatedAt).toString(36);
  return `${id}.${source}.${Math.round(width)}x${Math.round(height)}.${VERSION}.jpg`;
}
const boardOf = (file: string) => FILE.exec(file)?.[1];
/** A file of the previews folder that is a board's preview (any board, any version). */
export const isPreviewFile = (file: string) => FILE.test(file);
/**
 * The preview already on disk for a board, without making one: its current file when there is
 * one, else the board's last (any version). `files` are the folder's names (`isPreviewFile`).
 */
export function existingPreview(
  files: readonly string[],
  board: string,
  current: string | null,
): string | undefined {
  if (current && files.includes(current)) return current;
  const id = createHash("sha1").update(board).digest("hex").slice(0, 16);
  return files.find((f) => boardOf(f) === id);
}

interface Job {
  artifactId: string;
  board: string;
  urgent: boolean;
}

export class CanvasPreviews {
  private queue = new Map<string, Job>();
  /** Versions that failed to render in this session: not retried until they change. */
  private failed = new Set<string>();
  private running = false;
  private timer: NodeJS.Timeout | undefined;
  private idle: (() => void)[] = [];
  constructor(
    private readonly store: CanvasStore,
    private readonly render: CanvasPreviewRender | undefined,
    private readonly origin: () => string,
    private readonly notify: (push: CanvasPush) => void,
  ) {}

  /** The board whose preview is being made now (its queue key). */
  private making?: string;
  /** Whether a board's preview is queued or being made now: what a caller may wait for (never one that failed). */
  waiting(artifactId: string, board: string) {
    const key = artifactId + "\u0000" + board;
    return this.queue.has(key) || this.making === key;
  }
  private folder(a: CanvasArtifactDetail) {
    return join(a.path, "previews");
  }
  private current(a: CanvasArtifactDetail, board: string) {
    const b = a.config.boards[board],
      asset = a.assets[board];
    return b && asset ? previewName(board, asset, b.w, b.h) : null;
  }

  /**
   * The boards' previews as they stand: the current one, else the board's last one
   * (not current), else null. What is not current is queued; `urgent` puts it ahead
   * of the warm-up.
   */
  async list(
    id: string,
    boards: string[] | undefined,
    urgent = false,
  ): Promise<Record<string, CanvasPreviewState | null>> {
    const a = await this.store.get(id);
    if (!a) throw new Error("Canvas not found");
    return this.listFor(a, boards, urgent);
  }
  /** `list` on an artifact already read (a thumb shares its one read of the canvas). */
  async listFor(
    a: CanvasArtifactDetail,
    boards: string[] | undefined,
    urgent = false,
  ): Promise<Record<string, CanvasPreviewState | null>> {
    const files = await this.prune(a);
    const result: Record<string, CanvasPreviewState | null> = {};
    for (const board of boards ?? Object.keys(a.config.boards)) {
      const name = this.current(a, board);
      if (!name) {
        result[board] = null;
        continue;
      }
      const have = files.has(name)
        ? name
        : [...files].find((f) => boardOf(f) === boardOf(name));
      result[board] = have ? { file: have, current: have === name } : null;
      if (have !== name && this.render && !this.failed.has(name))
        this.enqueue({ artifactId: a.id, board, urgent });
    }
    return result;
  }

  private enqueue(job: Job) {
    const key = job.artifactId + "\u0000" + job.board;
    const queued = this.queue.get(key);
    // One entry per board: the version rendered is whatever is current when its turn comes.
    this.queue.set(key, { ...job, urgent: job.urgent || !!queued?.urgent });
    this.kick();
  }
  private kick() {
    if (this.running || this.timer || !this.queue.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.drain();
    }, DEBOUNCE);
  }
  private async drain() {
    this.running = true;
    try {
      while (this.queue.size) {
        const [key, job] = [...this.queue].find(([, j]) => j.urgent) ??
          [...this.queue][0]!;
        this.queue.delete(key);
        this.making = key;
        await this.run(job).catch(() => {});
        this.making = undefined;
      }
    } finally {
      this.running = false;
      for (const done of this.idle.splice(0)) done();
      this.kick();
    }
  }
  /** Resolves once nothing is queued or rendering (tests, shutdown). */
  settled() {
    if (!this.running && !this.timer && !this.queue.size)
      return Promise.resolve();
    return new Promise<void>((resolve) => this.idle.push(resolve));
  }

  private async run(job: Job) {
    const a = await this.store.get(job.artifactId);
    const name = a && this.current(a, job.board);
    if (!a || !name || this.failed.has(name) || !this.render) return;
    const folder = this.folder(a);
    if ((await canvasEntry(this.store.root, join(folder, name)))?.isFile()) return;
    const b = a.config.boards[job.board]!,
      asset = a.assets[job.board]!;
    let image: Buffer;
    try {
      image = await this.render(
        {
          url: `${this.origin()}/canvas/${a.id}/assets/${encodeURIComponent(job.board)}?key=${this.store.assetKey}${asset.sha256 ? "&hash=" + asset.sha256 : ""}`,
          path: asset.path,
          kind: asset.kind,
          type: asset.type,
          width: Math.max(1, Math.min(4096, Math.ceil(b.w))),
          height: Math.max(1, Math.min(4096, Math.ceil(b.h))),
        },
        AbortSignal.timeout(TIMEOUT),
      );
    } catch {
      this.failed.add(name);
      return;
    }
    await ensureCanvasDirectory(this.store.root, folder);
    const temporary = join(folder, `.${randomBytes(6).toString("hex")}.tmp`);
    await writeFile(temporary, image, { mode: 0o600 });
    await rename(temporary, join(folder, name));
    const now = await this.store.get(job.artifactId);
    if (!now) return;
    await this.prune(now, name);
    this.notify({
      type: "canvas",
      kind: "preview",
      artifactId: now.id,
      board: job.board,
      file: name,
    });
    // The source moved on while it rendered: this one shows until the next is done.
    if (this.current(now, job.board) !== name) this.enqueue(job);
  }

  /**
   * One file per board, and none for boards that are gone: a board keeps its current
   * preview, or the one just written, or its newest. Returns the files that remain.
   */
  private async prune(a: CanvasArtifactDetail, written?: string) {
    const folder = this.folder(a);
    const files = (await canvasFiles(this.store.root, folder)).filter(isPreviewFile);
    const wanted = new Map<string, string>();
    for (const board of Object.keys(a.config.boards)) {
      const name = this.current(a, board);
      if (name) wanted.set(boardOf(name)!, name);
    }
    const groups = new Map<string, string[]>();
    for (const f of files)
      groups.set(boardOf(f)!, [...(groups.get(boardOf(f)!) ?? []), f]);
    const keep = new Set<string>();
    for (const [id, group] of groups) {
      const name = wanted.get(id);
      if (!name) continue;
      if (group.includes(name)) keep.add(name);
      else if (written && group.includes(written)) keep.add(written);
      else if (group.length === 1) keep.add(group[0]!);
      else {
        const times = await Promise.all(
          group.map(async (f) => (await canvasEntry(this.store.root, join(folder, f)))?.mtimeMs ?? 0),
        );
        keep.add(group[times.indexOf(Math.max(...times))]!);
      }
    }
    await Promise.all(
      files
        .filter((f) => !keep.has(f))
        .map(async (f) => {
          const path = join(folder, f);
          if ((await canvasEntry(this.store.root, path))?.isFile()) await rm(path, { force: true });
        }),
    );
    return keep;
  }

  /** GET /canvas/<id>/previews/<file>: immutable, since the name is the version. */
  async serve(id: string, file: string, res: ServerResponse) {
    const a = FILE.test(file) ? await this.store.get(id).catch(() => null) : null;
    const path = a && join(this.folder(a), file);
    const info = path ? await canvasEntry(this.store.root, path) : null;
    if (!path || !info?.isFile()) {
      res
        .writeHead(404, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: "Not found" }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "image/jpeg",
      "Content-Length": info.size,
      "Cache-Control": "private, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });
    createReadStream(path).pipe(res);
  }
}
