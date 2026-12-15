import { nodeRuntimeEnv, own } from "../../shared/src/processes";
import { ownChildEnvironment } from "../../shared/src/bootstrap-env";
import type { ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { constants, release as osRelease, setPriority } from "node:os";
import { dirname, join } from "node:path";
import {
  SEMANTIC_ENGINES,
  semanticEngine,
  type HistoryBenchmark,
  type HistoryContents,
  type HistoryDisk,
  type HistoryMapState,
  type HistorySearchHit,
  type HistorySearchScope,
  type SemanticEngine,
  type SemanticEngineStatus,
  type SemanticPhase,
  type SemanticSettings,
  type SemanticStatus,
} from "@cadrega/contracts";
import { rankingExpression } from "../../shared/src/search-terms";
import { HistoryLog } from "./log";

/** New messages wait this long after a turn: they arrive in bursts, and nothing is urgent. */
const INDEX_DELAY_MS = 3 * 60_000;
const IDLE_MS = 2 * 60_000;
/** The map of the chats is measured again when someone looks and it is older than this. */
const CONTENTS_FRESH_MS = 60 * 60_000;
/** Shorter than the CLI's own patience, so a slow search gives way to the plain one. */
const SEARCH_TIMEOUT_MS = 25_000;
/** A process that keeps dying says so, rather than being restarted for ever. */
const MAX_CRASHES = 3;
const BENCHMARK_TIMEOUT_MS = 5 * 60_000;
const HF = "https://huggingface.co";
const folderBytes = async (dir: string): Promise<number> => {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  let sum = 0;
  for (const entry of entries) {
    const path = join(dir, entry.name);
    sum += entry.isDirectory() ? await folderBytes(path) : (await stat(path).catch(() => ({ size: 0 }))).size;
  }
  return sum;
};
const glibcTooOld = () => {
  const version = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header?.glibcVersionRuntime;
  if (!version) return false;
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major < 2 || (major === 2 && minor < 28);
};
/** The lowest the system has: efficiency cores and throttled I/O on a Mac, the idle class on Windows. */
function lowerPriority(pid: number) {
  lowerNice(pid);
  void background(pid, true);
}
/** The lowest nice, once: an unprivileged process cannot raise it again (Mac, Linux). */
function lowerNice(pid: number) {
  try {
    setPriority(pid, constants.priority.PRIORITY_LOW);
  } catch {
    /* it may have left already */
  }
}
/**
 * In the background or out of it, both ways: on a Mac efficiency cores and throttled I/O
 * (`taskpolicy -b`, undone by `-B`), on Windows the idle class. Linux has no such switch for an
 * unprivileged process: there the nice above is all, for searches too.
 */
function background(pid: number, on: boolean): Promise<void> {
  if (process.platform === "darwin") return new Promise((done) => own("system scheduler").execFile("/usr/sbin/taskpolicy", [on ? "-b" : "-B", "-p", String(pid)], () => done()));
  if (process.platform === "win32")
    try {
      setPriority(pid, on ? constants.priority.PRIORITY_LOW : constants.priority.PRIORITY_NORMAL);
    } catch {
      /* it may have left already */
    }
  return Promise.resolve();
}
export interface HistorySearchRequest {
  text: string;
  scope: HistorySearchScope;
  limit: number;
  meaning: boolean;
}
/**
 * Everything about search by meaning the core knows: which engine, its download,
 * and the process that does the work (worker.ts). The core only starts and stops
 * that process and passes it messages, so nothing here can slow the chats down.
 */
export class HistorySearch {
  private child?: ChildProcess;
  private next = 0;
  private pending = new Map<number, { resolve(hits: HistorySearchHit[]): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  /** Searches an agent waits for: the process is out of the background while there are any. */
  private searching = 0;
  /** What the process is now, as last set, and whether a change is on its way. */
  private behind?: boolean;
  private moving = false;
  private settings: SemanticSettings = { engine: null, paused: false };
  private live?: { engine: string; indexed: number; share: number; cursor?: number; pace?: number; memory?: number; error?: string };
  private downloads = new Map<string, { received: number; total: number; abort: AbortController }>();
  private downloadErrors = new Map<string, string>();
  private delay?: ReturnType<typeof setTimeout>;
  /** History is off: nothing runs for it. The app's own searches still answer. */
  private off = false;
  private crashes = 0;
  private crashError?: string;
  private closed = false;
  private measuring = new Map<"contents" | "disk", ChildProcess>();
  /** The index run under way: what the log says when it ends. */
  private indexRun?: { engine: string; started: number; from: number; peak: number };
  readonly log: HistoryLog;
  constructor(
    private options: {
      database: string;
      root: string;
      workerPath: string;
      measurePath?: string;
      addonPath?: string;
      save(settings: SemanticSettings): Promise<void>;
      baseUrl?: string;
      engines?: readonly SemanticEngine[];
      idleMs?: number;
      delayMs?: number;
    },
  ) {
    this.log = new HistoryLog(join(options.root, "history.log"));
    void mkdir(options.root, { recursive: true }).catch(() => {});
  }
  private get engines() {
    return this.options.engines ?? SEMANTIC_ENGINES;
  }
  private engine(id: string | null | undefined) {
    return this.options.engines ? this.engines.find((engine) => engine.id === id) : semanticEngine(id);
  }
  private nativeFailed = false;
  private unavailable(engine: SemanticEngine) {
    if (!engine.platforms.includes(process.platform)) return "Not available on this system";
    // Darwin 23 is macOS 14: what Apple's embeddings need, and what the models' runtime was built for.
    if (process.platform === "darwin" && Number(osRelease().split(".")[0]) < 23) return "Needs macOS 14 or later";
    if (engine.kind === "native") {
      if (!this.options.addonPath || !existsSync(this.options.addonPath)) return "Not part of this build";
      return this.nativeFailed ? "Native embeddings unavailable on this system" : undefined;
    }
    if (process.platform === "darwin" && process.arch === "x64") return "Needs Apple Silicon: the runtime has no build for Intel Macs";
    if (process.platform === "linux" && glibcTooOld()) return "Needs glibc 2.28 or later";
    return undefined;
  }
  private installed(engine: SemanticEngine) {
    return engine.kind === "native" ? !this.unavailable(engine) : existsSync(join(this.options.root, engine.id, "model"));
  }
  /** The engine to use now: chosen, and able to run. */
  private active() {
    const engine = this.engine(this.settings.engine);
    return engine && this.installed(engine) && !this.unavailable(engine) ? engine.id : null;
  }
  /** Whether an agent can search by meaning: it is told so only then. */
  get meaningReady() {
    return !!this.active();
  }
  get engineInUse() {
    return this.active();
  }
  /** Whether it has work it may do now. */
  private get free() {
    return !!this.active() && !this.settings.paused && !this.off;
  }
  /** What is saved, read when the core starts: a chosen engine goes on where it was. */
  start(settings: SemanticSettings | undefined, enabled = true) {
    if (settings) this.settings = settings;
    this.off = !enabled;
    this.later();
  }
  /** History turned on or off: the index stops where it is, and goes on from there. */
  setEnabled(enabled: boolean) {
    if (this.off === !enabled) return;
    this.off = !enabled;
    if (this.child?.connected) this.tell();
    else if (this.free) this.spawn();
  }
  configure(settings: SemanticSettings) {
    if (settings.engine !== this.settings.engine) this.log.add({ type: "engine", from: this.settings.engine, to: settings.engine });
    this.settings = settings;
    this.crashes = 0;
    this.crashError = undefined;
    const engine = this.engine(settings.engine);
    if (engine && !this.installed(engine) && !this.unavailable(engine)) void this.install(engine.id);
    if (this.child?.connected) this.tell();
    else if (this.free) this.spawn();
  }
  /** A turn ended: its messages join the index in a while, all together. */
  changed() {
    if (this.free) this.later();
  }
  private later() {
    if (this.delay || this.closed) return;
    this.delay = setTimeout(() => {
      this.delay = undefined;
      if (this.free) this.spawn();
    }, this.options.delayMs ?? INDEX_DELAY_MS);
    this.delay.unref?.();
  }
  private tell() {
    this.child?.send({ type: "configure", engine: this.active(), paused: this.settings.paused || this.off });
  }
  private spawn() {
    if (this.closed) throw new Error("History search is closed");
    if (this.child?.connected) {
      this.tell();
      return this.child;
    }
    const child = own("semantic worker").fork(
      this.options.workerPath,
      [JSON.stringify({ database: this.options.database, root: this.options.root, idleMs: this.options.idleMs ?? IDLE_MS })],
      {
        execPath: process.execPath,
        // Electron as plain Node: no window, no Dock icon, as the core itself runs.
        // One of Cadrega's own: no one's bootstrap options (packages/shared/src/bootstrap-env.ts).
        env: ownChildEnvironment(process.env, { ...nodeRuntimeEnv(), NODE_NO_WARNINGS: "1" }),
        stdio: ["ignore", "ignore", "pipe", "ipc"],
      },
    );
    this.child = child;
    this.behind = undefined;
    if (child.pid) lowerNice(child.pid);
    this.prioritize();
    let stderr = "";
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-2000);
    });
    child.on("message", (message: any) => {
      if (message.type === "native-unavailable") {
        this.nativeFailed = true;
        this.tell();
      } else if (message.type === "progress") {
        const { type: _type, ...progress } = message;
        this.noteProgress(progress);
        this.live = progress;
        this.crashes = 0;
        this.crashError = undefined;
      } else if (message.type === "result") {
        const request = this.pending.get(message.id);
        if (!request) return;
        this.pending.delete(message.id);
        clearTimeout(request.timer);
        if (message.error) request.reject(new Error(message.error));
        else request.resolve(message.hits ?? message.value);
      }
    });
    child.on("error", () => {});
    child.on("exit", (code) => {
      // Stopped on purpose, this.child is already gone; left alone, it may have work to finish.
      const died = this.child === child && code !== 0;
      if (this.child === child) this.child = undefined;
      if (this.live) this.live = { ...this.live, pace: undefined, memory: undefined };
      for (const request of this.pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error(code ? `The search process stopped: ${stderr.trim().slice(-300)}` : "The search process left"));
      }
      this.pending.clear();
      this.indexRun = undefined;
      if (!died) return;
      this.log.add({ type: "process", event: "died", detail: stderr.trim().slice(-200) || `exit ${code ?? "by a signal"}` });
      if (++this.crashes < MAX_CRASHES) this.later();
      else {
        this.crashError = `The indexing process keeps stopping. ${stderr.trim().slice(-200)}`.trim();
        this.log.add({ type: "process", event: "gave up", detail: this.crashError });
      }
    });
    this.tell();
    return child;
  }
  /** A run of the index, from the first progress it reports to the one that says it is done. */
  private noteProgress(progress: { engine: string; indexed: number; share: number; cursor?: number; pace?: number; memory?: number; error?: string }) {
    const run = (this.indexRun ??= { engine: progress.engine, started: Date.now(), from: this.live?.engine === progress.engine ? this.live.indexed : progress.indexed, peak: 0 });
    run.peak = Math.max(run.peak, progress.memory ?? 0);
    if (progress.share < 1) return;
    this.indexRun = undefined;
    const added = progress.indexed - run.from;
    if (added > 0)
      this.log.add({
        type: "index",
        engine: progress.engine,
        messages: progress.indexed,
        added,
        seconds: Math.round((Date.now() - run.started) / 1000),
        ...(this.live?.pace ? { pace: this.live.pace } : {}),
        ...(run.peak ? { memory: run.peak } : {}),
      });
  }
  /**
   * The process indexes in the background, where it is slow to start (its files read at the
   * throttled pace, on efficiency cores) and goes unnoticed; a search an agent waits for takes
   * it out of the background while it runs. One change at a time, in order, the last wanted
   * winning.
   */
  private prioritize() {
    const child = this.child;
    if (!child?.pid || this.moving) return;
    const want = this.searching === 0;
    if (want === this.behind) return;
    this.moving = true;
    void background(child.pid, want).finally(() => {
      this.moving = false;
      if (this.child !== child) return;
      this.behind = want;
      this.prioritize();
    });
  }
  search(request: HistorySearchRequest): Promise<HistorySearchHit[]> {
    this.searching++;
    let child: ChildProcess;
    try {
      child = this.spawn();
    } catch (error) {
      this.searching--;
      throw error;
    }
    this.prioritize();
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      this.searching--;
      this.prioritize();
    };
    return new Promise<HistorySearchHit[]>((resolve, reject) => {
      const id = ++this.next;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        settle();
        reject(new Error("The search took too long"));
      }, SEARCH_TIMEOUT_MS);
      timer.unref?.();
      this.pending.set(id, {
        resolve: (hits) => (settle(), resolve(hits)),
        reject: (error) => (settle(), reject(error)),
        timer,
      });
      child.send({
        type: "search",
        id,
        text: request.text,
        expression: rankingExpression(request.text),
        scope: request.scope,
        limit: request.limit,
        meaning: request.meaning,
      });
    });
  }
  async install(id: string) {
    const engine = this.engine(id);
    if (!engine?.model || this.downloads.has(id) || this.installed(engine)) return;
    const abort = new AbortController();
    const total = engine.model.files.reduce((sum, file) => sum + file.bytes, 0);
    const state = { received: 0, total, abort };
    this.downloads.set(id, state);
    this.downloadErrors.delete(id);
    const partial = join(this.options.root, id, "model.partial");
    const started = Date.now();
    try {
      await rm(partial, { recursive: true, force: true });
      for (const file of engine.model.files) {
        const path = join(partial, file.path);
        await mkdir(dirname(path), { recursive: true });
        const response = await fetch(`${this.options.baseUrl ?? HF}/${engine.model.repo}/resolve/${engine.model.revision}/${file.path}`, { signal: abort.signal });
        if (!response.ok || !response.body) throw new Error(`Download failed: HTTP ${response.status}`);
        const hash = createHash("sha256");
        const out = createWriteStream(path, { mode: 0o600 });
        try {
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            hash.update(chunk);
            state.received += chunk.length;
            if (!out.write(chunk)) await new Promise<void>((resolve) => out.once("drain", () => resolve()));
          }
        } finally {
          await new Promise<void>((resolve) => out.end(() => resolve()));
        }
        // A file that is not the one reviewed is never loaded.
        if (hash.digest("hex") !== file.sha256) throw new Error(`${file.path} does not match the version expected`);
      }
      await rename(partial, join(this.options.root, id, "model"));
      this.log.add({ type: "download", engine: id, bytes: total, seconds: Math.round((Date.now() - started) / 1000) });
      if (this.settings.engine === id) this.configure(this.settings);
    } catch (error) {
      await rm(partial, { recursive: true, force: true }).catch(() => {});
      if (!abort.signal.aborted) {
        const message = error instanceof Error ? error.message : String(error);
        this.downloadErrors.set(id, message);
        this.log.add({ type: "download", engine: id, bytes: state.received, seconds: Math.round((Date.now() - started) / 1000), error: message });
      }
    } finally {
      this.downloads.delete(id);
    }
  }
  cancelInstall(id: string) {
    this.downloads.get(id)?.abort.abort();
  }
  private async stopChild() {
    const child = this.child;
    if (!child?.connected) return;
    this.child = undefined;
    await new Promise<void>((resolve) => {
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      child.once("exit", () => {
        clearTimeout(force);
        resolve();
      });
      child.send({ type: "stop" });
    });
  }
  /** Starts the index over: the model stays. */
  async rebuild() {
    const id = this.settings.engine;
    if (!id) return;
    await this.stopChild();
    this.live = undefined;
    for (const name of ["index.sqlite", "index.sqlite-wal", "index.sqlite-shm", "status.json"])
      await rm(join(this.options.root, id, name), { force: true });
    if (this.free) this.spawn();
  }
  /** Takes an engine's model and index off the disk. */
  async forget(id: string) {
    this.cancelInstall(id);
    if (this.settings.engine === id) {
      this.settings = { ...this.settings, engine: null };
      await this.options.save(this.settings);
    }
    await this.stopChild();
    if (this.live?.engine === id) this.live = undefined;
    await rm(join(this.options.root, id), { recursive: true, force: true });
    // The process was stopped to free the files, whichever engine it was working on.
    if (this.free) this.spawn();
  }
  /** Asks the index the person's own messages, and keeps the answer beside it. */
  async benchmark(): Promise<HistoryBenchmark> {
    const id = this.active();
    if (!id) throw new Error("Choose an engine first");
    const child = this.spawn();
    const value = await new Promise<HistoryBenchmark>((resolve, reject) => {
      const number = ++this.next;
      const timer = setTimeout(() => {
        this.pending.delete(number);
        reject(new Error("The measure took too long"));
      }, BENCHMARK_TIMEOUT_MS);
      timer.unref?.();
      this.pending.set(number, { resolve: resolve as unknown as (hits: HistorySearchHit[]) => void, reject, timer });
      child.send({ type: "benchmark", id: number });
    });
    await writeFile(join(this.options.root, id, "benchmark.json"), JSON.stringify(value), { mode: 0o600 });
    this.log.add({ type: "benchmark", engine: id, asked: value.asked, found: value.found, medianRank: value.medianRank, medianMs: value.medianMs });
    return value;
  }
  /** Measures in a process of its own, and leaves when it has written the answer. */
  measure(what: "contents" | "disk") {
    if (this.closed || !this.options.measurePath || this.measuring.has(what)) return;
    const out = join(this.options.root, `map-${what}.json`);
    const child = own("semantic worker").fork(this.options.measurePath, [JSON.stringify({ database: this.options.database, out, what })], {
      execPath: process.execPath,
      env: ownChildEnvironment(process.env, { ...nodeRuntimeEnv(), NODE_NO_WARNINGS: "1" }),
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    if (child.pid) lowerPriority(child.pid);
    const started = Date.now();
    this.measuring.set(what, child);
    const done = (code: number | null) => {
      this.measuring.delete(what);
      if (code === 0) this.log.add({ type: "measure", what, seconds: Math.round((Date.now() - started) / 1000) });
    };
    child.once("exit", done);
    child.once("error", () => done(1));
  }
  /** What is measured so far. Looking at it is what keeps it fresh. */
  async map(): Promise<HistoryMapState> {
    const read = async <T,>(what: string) => {
      try {
        return JSON.parse(await readFile(join(this.options.root, `map-${what}.json`), "utf8")) as T;
      } catch {
        return null;
      }
    };
    const contents = await read<HistoryContents>("contents");
    if (!contents || Date.now() - contents.at > CONTENTS_FRESH_MS) this.measure("contents");
    return { contents, disk: await read<HistoryDisk>("disk"), measuring: [...this.measuring.keys()] };
  }
  private async saved(id: string) {
    try {
      return JSON.parse(await readFile(join(this.options.root, id, "status.json"), "utf8")) as { indexed: number; share: number; cursor?: number; error?: string };
    } catch {
      return { indexed: 0, share: 0 };
    }
  }
  async status(): Promise<SemanticStatus> {
    const engines: SemanticEngineStatus[] = [];
    for (const engine of this.engines) {
      const dir = join(this.options.root, engine.id);
      const download = this.downloads.get(engine.id);
      const live = this.live?.engine === engine.id ? this.live : undefined;
      const unavailable = this.unavailable(engine);
      const benchmark = await readFile(join(dir, "benchmark.json"), "utf8").then((text) => JSON.parse(text) as HistoryBenchmark, () => undefined);
      engines.push({
        id: engine.id,
        ...(unavailable ? { unavailable } : {}),
        installed: this.installed(engine),
        ...(download ? { download: { received: download.received, total: download.total } } : {}),
        ...(this.downloadErrors.has(engine.id) ? { downloadError: this.downloadErrors.get(engine.id) } : {}),
        modelBytes: await folderBytes(join(dir, "model")),
        indexBytes: (await stat(join(dir, "index.sqlite")).catch(() => ({ size: 0 }))).size + (await stat(join(dir, "index.sqlite-wal")).catch(() => ({ size: 0 }))).size,
        indexed: live?.indexed ?? (await this.saved(engine.id)).indexed,
        ...(benchmark ? { benchmark } : {}),
      });
    }
    const id = this.settings.engine;
    const saved = id ? ((this.live?.engine === id ? this.live : undefined) ?? (await this.saved(id))) : undefined;
    const running = !!this.child?.connected;
    const live = saved as (typeof this.live & {}) | undefined;
    let phase: SemanticPhase = "off";
    if (id) {
      if (this.downloads.has(id)) phase = "downloading";
      else if (saved?.error || this.crashError || this.downloadErrors.has(id)) phase = "failed";
      else if (this.settings.paused) phase = "paused";
      else if (saved && saved.share >= 1) phase = "ready";
      else if (this.active()) phase = "indexing";
      else phase = "failed";
    }
    return {
      engine: id,
      phase,
      indexed: saved?.indexed ?? 0,
      share: saved?.share ?? 0,
      ...(saved?.cursor !== undefined ? { cursor: saved.cursor } : {}),
      ...(running && live?.pace ? { pace: live.pace } : {}),
      ...(running && live?.memory ? { memory: live.memory } : {}),
      ...(id && (saved?.error || this.crashError || this.downloadErrors.has(id)) ? { error: saved?.error ?? this.crashError ?? this.downloadErrors.get(id) } : {}),
      engines,
    };
  }
  async close() {
    this.closed = true;
    if (this.delay) clearTimeout(this.delay);
    for (const download of this.downloads.values()) download.abort.abort();
    for (const child of this.measuring.values()) child.kill();
    await this.stopChild();
  }
}
