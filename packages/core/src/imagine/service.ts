import { randomUUID } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import type { ImagineGeneration, ImagineLibrary, ImagineOutput, ImaginePush, ImagineSettings, ImagineTag } from "@cadrega/contracts";
import { atomicWrite } from "../../../shared/src/io";
import type { AttachmentStore } from "../attachments";
import { fakeImage } from "./fake";
import { AuthRejected, GPT_IMAGE_MODEL, codexImages } from "./codex";
import { EDIT_MODEL, GenerationError, IMAGE_MODELS, VIDEO_MODEL, grokImages, referenceURL, startGrokVideo, waitGrokVideo } from "./grok";

/** A generation as kept on disk: the video's request id lets a restart go on waiting. */
type Stored = ImagineGeneration & { requestId?: string };
interface File {
  version: 1;
  generations: Stored[];
  /** Measured milliseconds per model, for the progress the page draws. */
  eta: Record<string, number>;
  /** Likes and tags, by output (attachment) id. */
  library?: ImagineLibrary;
}
/** Imagine answers up to ten per request; smaller batches arrive sooner, side by side. */
const BATCH = 4;
const MAX_KEPT = 5000;

export class ImagineService {
  readonly listeners = new Set<(push: ImaginePush) => void>();
  private generations = new Map<string, Stored>();
  private eta: Record<string, number> = {};
  private liked = new Set<string>();
  private tags = new Map<string, ImagineTag>();
  private jobs = new Map<string, AbortController>();
  private saving?: NodeJS.Timeout;
  private written: Promise<void> = Promise.resolve();
  private closed = false;
  private closing = false;
  constructor(
    private options: {
      file: string;
      attachments: AttachmentStore;
      env?: NodeJS.ProcessEnv;
      /** Pictures made locally instead of by Grok (CADREGA_IMAGINE_FAKE=1). */
      fake?: boolean;
      /** The ChatGPT token of a Codex account, for GPT Image; null when it is not signed in with ChatGPT. */
      codexAuth?: (instanceId: string) => Promise<{ token: string } | null>;
    },
  ) {}
  /** Reading a token starts a Codex app-server: kept until a minute before it expires. */
  private codexTokens = new Map<string, { token: string; until: number }>();
  private async codexToken(instanceId: string) {
    const kept = this.codexTokens.get(instanceId);
    if (kept && kept.until > Date.now()) return kept.token;
    const auth = await this.options.codexAuth?.(instanceId);
    if (!auth) throw new GenerationError("GPT Image ha bisogno di un account Codex con l'accesso ChatGPT.");
    let exp = Date.now() + 10 * 60_000;
    try {
      const claims = JSON.parse(Buffer.from(auth.token.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: number };
      // Ten minutes at most: a Codex account signed in again is picked up soon.
      if (typeof claims.exp === "number") exp = Math.min(claims.exp * 1000, Date.now() + 10 * 60_000);
    } catch {}
    this.codexTokens.set(instanceId, { token: auth.token, until: exp - 60_000 });
    return auth.token;
  }

  async load() {
    let text: string | undefined;
    try {
      text = await readFile(this.options.file, "utf8");
      const file = JSON.parse(text) as File;
      this.eta = file.eta ?? {};
      for (const id of file.library?.liked ?? []) this.liked.add(id);
      for (const t of file.library?.tags ?? []) this.tags.set(t.id, t);
      for (const g of file.generations ?? []) this.generations.set(g.id, g);
    } catch {
      // An archive that does not read is set aside, never overwritten by an empty one.
      if (text !== undefined) await rename(this.options.file, `${this.options.file}.unreadable-${Date.now()}`).catch(() => {});
    }
    for (const g of this.generations.values()) {
      if (g.status !== "running") continue;
      if (g.requestId && !this.options.fake) {
        const controller = new AbortController();
        this.jobs.set(g.id, controller);
        this.run(g, () => this.video(g, controller.signal, g.requestId));
      }
      else
        this.finish(g, g.outputs.length
          ? { status: "done", error: "Interrotta: Cadrega si è chiusa prima delle ultime immagini." }
          : { status: "failed", error: "Interrotta: Cadrega si è chiusa durante la generazione." });
    }
  }

  list(limit = 200, before?: number): ImagineGeneration[] {
    return [...this.generations.values()]
      .filter((g) => before === undefined || g.createdAt < before)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map(publicView);
  }
  get(id: string): ImagineGeneration {
    const g = this.generations.get(id);
    if (!g) throw new Error("Generazione non trovata");
    return publicView(g);
  }

  generate(input: { prompt: string; settings: ImagineSettings; sources: string[]; parentId?: string; parentOutputId?: string }): ImagineGeneration {
    const prompt = input.prompt.trim();
    if (!prompt && !input.sources.length) throw new Error("Scrivi cosa immaginare.");
    const video = input.settings.mode === "video";
    const gpt = input.settings.model.provider === "codex";
    if (video && gpt) throw new Error("GPT Image non fa video: scegli Grok Imagine.");
    const editing = !video && input.sources.length > 0;
    // grok.com: one image from images; Automatico is 8 in Velocità, 4 in Qualità.
    const automatic = gpt ? 4 : input.settings.speed === "speed" ? 8 : 4;
    const expected = video || editing ? 1 : input.settings.count === "auto" ? automatic : input.settings.count;
    const model = gpt ? GPT_IMAGE_MODEL : video ? VIDEO_MODEL : editing ? EDIT_MODEL : IMAGE_MODELS[input.settings.speed];
    const key = etaKey(model, input.sources.length > 0, input.settings);
    const g: Stored = {
      id: randomUUID(),
      prompt,
      settings: input.settings,
      model,
      provider: gpt ? "codex" : "grok",
      sources: input.sources,
      ...(input.parentId ? { parentId: input.parentId } : {}),
      ...(input.parentOutputId ? { parentOutputId: input.parentOutputId } : {}),
      status: "running",
      expected,
      outputs: [],
      createdAt: Date.now(),
      etaMs: this.eta[key] ?? (gpt ? (input.settings.speed === "speed" ? 22_000 : 40_000) + (editing ? 20_000 : 0) : defaultEta(input.settings, input.sources.length > 0)),
    };
    this.generations.set(g.id, g);
    this.trim();
    this.announce(g);
    const controller = new AbortController();
    this.jobs.set(g.id, controller);
    this.run(g, () => (video ? this.video(g, controller.signal) : this.images(g, controller.signal)), key);
    return publicView(g);
  }

  cancel(id: string) {
    const g = this.generations.get(id);
    if (!g || g.status !== "running") return { cancelled: false };
    this.jobs.get(id)?.abort(new GenerationError("Annullata"));
    this.finish(g, { status: "cancelled" });
    return { cancelled: true };
  }
  delete(id: string) {
    const g = this.generations.get(id);
    if (!g) return { deleted: false };
    // Marked before the abort: the job's handlers check it and push nothing more.
    if (g.status === "running") g.status = "cancelled";
    this.jobs.get(id)?.abort(new GenerationError("Eliminata"));
    this.jobs.delete(id);
    this.generations.delete(id);
    this.save();
    for (const listener of this.listeners) listener({ type: "imagine", generation: publicView(g), deleted: true });
    const gone = g.outputs.map((o) => o.id);
    if (gone.some((o) => this.liked.has(o) || [...this.tags.values()].some((t) => t.outputIds.includes(o)))) {
      for (const o of gone) this.liked.delete(o);
      for (const t of this.tags.values()) t.outputIds = t.outputIds.filter((o) => !gone.includes(o));
      this.libraryChanged();
    }
    this.release([...gone, ...g.sources]);
    return { deleted: true };
  }
  /** Files no generation refers to any more, as output or as the image an edit
   * started from, leave the disk: a library grows by megabytes a picture. */
  private release(ids: string[]) {
    const used = new Set<string>();
    for (const g of this.generations.values()) {
      for (const o of g.outputs) used.add(o.id);
      for (const s of g.sources) used.add(s);
    }
    for (const id of new Set(ids)) if (!used.has(id)) void this.options.attachments.remove(id).catch(() => {});
  }
  library(): ImagineLibrary {
    return { liked: [...this.liked], tags: [...this.tags.values()].sort((a, b) => a.createdAt - b.createdAt).map((t) => ({ ...t, outputIds: [...t.outputIds] })) };
  }
  like(outputIds: string[], liked: boolean) {
    for (const id of outputIds) liked ? this.liked.add(id) : this.liked.delete(id);
    return this.libraryChanged();
  }
  createTag(name: string, outputIds: string[]) {
    const tag: ImagineTag = { id: randomUUID(), name: name.trim(), outputIds: [...new Set(outputIds)], createdAt: Date.now() };
    this.tags.set(tag.id, tag);
    this.libraryChanged();
    return tag;
  }
  renameTag(tagId: string, name: string) {
    const tag = this.requireTag(tagId);
    tag.name = name.trim();
    return this.libraryChanged();
  }
  deleteTag(tagId: string) {
    this.requireTag(tagId);
    this.tags.delete(tagId);
    return this.libraryChanged();
  }
  assignTag(tagId: string, outputIds: string[], remove: boolean) {
    const tag = this.requireTag(tagId);
    const ids = new Set(tag.outputIds);
    for (const id of outputIds) remove ? ids.delete(id) : ids.add(id);
    tag.outputIds = [...ids];
    return this.libraryChanged();
  }
  /** Out of the library, and off the disk once no generation refers to their files. */
  deleteOutputs(outputIds: string[]) {
    const gone = new Set(outputIds);
    for (const g of [...this.generations.values()]) {
      if (!g.outputs.some((o) => gone.has(o.id))) continue;
      g.outputs = g.outputs.filter((o) => !gone.has(o.id));
      if (!g.outputs.length && g.status !== "running") this.delete(g.id);
      else this.announce(g);
    }
    for (const id of gone) this.liked.delete(id);
    for (const t of this.tags.values()) t.outputIds = t.outputIds.filter((id) => !gone.has(id));
    this.libraryChanged();
    this.release([...gone]);
    return { deleted: gone.size };
  }
  private requireTag(id: string) {
    const tag = this.tags.get(id);
    if (!tag) throw new Error("Tag non trovato");
    return tag;
  }
  private libraryChanged() {
    this.save();
    const library = this.library();
    for (const listener of this.listeners) listener({ type: "imagine.library", library });
    return library;
  }
  async close() {
    // Stopped, not ended: what runs stays "running" on disk, and a video keeps its
    // request id, so the next start goes on waiting for what Grok already makes.
    this.closing = true;
    for (const job of this.jobs.values()) job.abort(new GenerationError("Cadrega si sta chiudendo"));
    await new Promise((resolve) => setImmediate(resolve));
    this.closed = true;
    clearTimeout(this.saving);
    await this.flush();
  }

  private run(g: Stored, job: () => Promise<void>, key?: string) {
    const started = Date.now();
    void job().then(
      () => {
        if (g.status !== "running" || this.closing) return;
        if (key) this.eta[key] = Math.round(this.eta[key] ? this.eta[key]! * 0.6 + (Date.now() - started) * 0.4 : Date.now() - started);
        this.finish(g, { status: g.outputs.length ? "done" : "failed", ...(g.outputs.length ? {} : { error: "Nessun risultato." }) });
      },
      (error: unknown) => {
        if (g.status !== "running" || this.closing) return;
        // Outputs already arrived stay: a batch failing does not undo the others.
        this.finish(g, g.outputs.length ? { status: "done", error: message(error) } : { status: "failed", error: message(error) });
      },
    );
  }

  private async references(ids: string[], limit?: number) {
    if (!ids.length) return [];
    const files = await this.options.attachments.resolve(ids);
    return Promise.all(files.map((f) => referenceURL(f.path, f.type, limit)));
  }

  private async images(g: Stored, signal: AbortSignal) {
    const gpt = g.provider === "codex";
    const references = this.options.fake ? [] : await this.references(g.sources, gpt ? 8 * 1024 * 1024 : undefined);
    const token = gpt && !this.options.fake ? await this.codexToken(g.settings.model.providerInstanceId ?? "codex:default") : "";
    // GPT Image answers one image whatever `n` says (n 2 gave 1 on 2026-10-28):
    // one request each, side by side.
    const batch = gpt ? 1 : BATCH;
    const sizes: number[] = [];
    for (let left = g.expected; left > 0; left -= batch) sizes.push(Math.min(batch, left));
    let made = 0;
    // A batch that brings fewer, or fails while others land, takes its places
    // away at once: the page shows only what is still coming.
    const shortBy = (missing: number) => {
      if (missing <= 0 || g.status !== "running") return;
      g.expected = Math.max(g.outputs.length, g.expected - missing);
      this.announce(g);
    };
    const results = await Promise.allSettled(
      sizes.map(async (n, index) => {
        const { images, costUsd } = this.options.fake
          ? { images: await fakeBatch(g, n, index, signal), costUsd: undefined }
          : gpt
            ? await codexImages({ token, prompt: g.prompt, settings: g.settings, n, references, signal }).catch((error: unknown) => {
                if (error instanceof AuthRejected) this.codexTokens.delete(g.settings.model.providerInstanceId ?? "codex:default");
                throw error;
              })
            : await grokImages({ prompt: g.prompt, settings: g.settings, n, references, signal, env: this.options.env });
        if (costUsd !== undefined) g.costUsd = Math.round(((g.costUsd ?? 0) + costUsd) * 1e6) / 1e6;
        let kept = 0;
        for (const bytes of images.slice(0, n)) {
          if (signal.aborted || g.status !== "running") return;
          const image = await this.options.attachments.bytes(bytes, `imagine-${g.id.slice(0, 8)}-${++made}.jpg`);
          if (!image) continue;
          // Written while the generation was deleted or Cadrega closed: nothing refers to it.
          if (!this.live(g)) {
            void this.options.attachments.remove(image.id).catch(() => {});
            return;
          }
          kept++;
          g.outputs.push({ id: image.id, name: image.name, type: image.type, size: image.size, width: image.width, height: image.height });
          // Grids show the thumbnail: it is made now, while the tile is still blurred.
          void this.options.attachments.thumbnail(image.id).catch(() => null);
          this.announce(g);
        }
        shortBy(n - kept);
      }),
    );
    const failed = results.flatMap((r, index) => (r.status === "rejected" ? [{ error: r.reason as unknown, n: sizes[index]! }] : []));
    if (failed.length === results.length) throw failed[0]!.error;
    for (const f of failed) shortBy(f.n);
    if (failed.length) g.error = message(failed[0]!.error);
  }

  private async video(g: Stored, signal: AbortSignal, requestId?: string) {
    if (this.options.fake) {
      const [image] = await fakeBatch(g, 1, 0, signal, 2.5);
      const kept = await this.options.attachments.bytes(image!, `imagine-${g.id.slice(0, 8)}.png`);
      if (kept) g.outputs.push({ id: kept.id, name: kept.name, type: kept.type, size: kept.size, width: kept.width, height: kept.height });
      return;
    }
    if (!requestId) {
      const references = await this.references(g.sources);
      requestId = await startGrokVideo({ prompt: g.prompt, settings: g.settings, references, signal, env: this.options.env });
      g.requestId = requestId;
      this.save();
    }
    const data = await waitGrokVideo(requestId, signal, this.options.env);
    const kept = await this.options.attachments.video(data, `imagine-${g.id.slice(0, 8)}.mp4`);
    if (!kept) throw new GenerationError("Grok ha restituito un file che non è un video MP4.");
    if (!this.live(g)) {
      void this.options.attachments.remove(kept.id).catch(() => {});
      return;
    }
    const output: ImagineOutput = { id: kept.id, name: kept.name, type: kept.type, size: kept.size };
    if (kept.width) output.width = kept.width;
    if (kept.height) output.height = kept.height;
    if (kept.duration) output.duration = kept.duration;
    g.outputs.push(output);
    delete g.requestId;
  }

  private live(g: Stored) {
    return g.status === "running" && !this.closing && this.generations.get(g.id) === g;
  }
  private finish(g: Stored, change: Partial<Stored>) {
    Object.assign(g, change, { finishedAt: Date.now() });
    delete g.requestId;
    this.jobs.delete(g.id);
    this.announce(g);
  }
  private announce(g: Stored) {
    this.save();
    for (const listener of this.listeners) listener({ type: "imagine", generation: publicView(g) });
  }
  private trim() {
    if (this.generations.size <= MAX_KEPT) return;
    const oldest = [...this.generations.values()].sort((a, b) => a.createdAt - b.createdAt);
    // The oldest leave as a deletion does: windows told, files released.
    for (const g of oldest.slice(0, this.generations.size - MAX_KEPT)) if (g.status !== "running") this.delete(g.id);
  }
  private save() {
    if (this.closed) return;
    clearTimeout(this.saving);
    // 4.6 MB at the 5000 kept, written in 8 ms (measured 2026-10-28): coalesced.
    this.saving = setTimeout(() => void this.flush(), 500);
  }
  private flush() {
    const file: File = { version: 1, generations: [...this.generations.values()], eta: this.eta, library: this.library() };
    this.written = this.written.then(() => atomicWrite(this.options.file, JSON.stringify(file))).catch(() => {});
    return this.written;
  }
}

function publicView(g: Stored): ImagineGeneration {
  const { requestId: _requestId, ...rest } = g;
  return { ...rest, outputs: [...rest.outputs], sources: [...rest.sources] };
}
function message(error: unknown) {
  if (error instanceof GenerationError) return error.message;
  if (error instanceof Error && error.name === "TimeoutError") return "Grok non ha risposto in tempo.";
  return error instanceof Error ? error.message : String(error);
}
function etaKey(model: string, edit: boolean, s: ImagineSettings) {
  return s.mode === "video" ? `${model}:${s.resolution}:${s.duration}` : `${model}${edit ? ":edit" : ""}`;
}
/** First guesses, before anything was measured on this Mac (RESULTS.md, 2026-10-28). */
function defaultEta(s: ImagineSettings, edit: boolean) {
  if (s.mode === "video") return 20_000 + s.duration * 3000 + (s.resolution === "480p" ? 0 : 15_000);
  return (s.speed === "speed" ? 4500 : 9000) + (edit ? 2500 : 0);
}
async function fakeBatch(g: Stored, n: number, batch: number, signal: AbortSignal, scale = 1) {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, (g.etaMs * scale) * (0.7 + batch * 0.15));
    signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
  const s = g.settings;
  const aspect = s.mode === "video" ? s.videoAspect : g.sources.length ? (s.editAspect === "auto" ? "2:3" : s.editAspect) : s.imageAspect;
  return Array.from({ length: n }, (_, i) => fakeImage(g.prompt, batch * BATCH + i, aspect));
}
