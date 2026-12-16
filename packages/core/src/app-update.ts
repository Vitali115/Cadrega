import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { chmod, lstat, mkdir, open, readdir, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { compareReleaseVersions, type AppUpdatePush, type AppUpdateStatus } from "@cadrega/contracts";
import manifest from "../../../package.json";
import { jsonFile } from "./json-file";
import { ASK_AGAIN_MS, readBounded, validVersion } from "./provider-versions";

const CHANNEL = "https://api.github.com/repos/Vitali115/Cadrega/releases/latest";
const RELEASES = "https://github.com/Vitali115/Cadrega/releases/";
const DOWNLOADS = RELEASES + "download/";
const MAX_BYTES = 512 * 1024 * 1024;
const SIX_HOURS = 6 * 60 * 60_000;

function trusted(value: unknown, prefix: string): string | null {
  if (typeof value !== "string" || !value.startsWith(prefix)) return null;
  const url = URL.parse(value);
  return url?.href.startsWith(prefix) ? url.href : null;
}

// Do not let a cached record (or a channel override) give an old asset a newer tag.
function releaseFile(url: string, version: string, name: string) {
  const trustedUrl = trusted(url, DOWNLOADS);
  if (!trustedUrl) return false;
  const [tag, file, extra] = trustedUrl.slice(DOWNLOADS.length).split("/");
  return validVersion(tag) === version && file === name && extra === undefined;
}

const savedSchema = z.object({
  checkedAt: z.number().nullable(),
  latestVersion: z.string().nullable().transform(validVersion),
  releaseUrl: z.string().nullable().transform((url) => trusted(url, RELEASES)),
  assetUrl: z.string().nullable().transform((url) => trusted(url, DOWNLOADS)),
  assetName: z.string().nullable().default(null),
  assetSize: z.number().int().positive().nullable().default(null),
  sha256Url: z.string().nullable().default(null).transform((url) => trusted(url, DOWNLOADS)),
  runningAppImage: z.boolean().optional(),
  // A hint only. Never publish a cached path or ready state without rehashing.
  stagedSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  dismissedVersion: z.string().nullable().transform(validVersion),
  error: z.string().optional(),
});
type Saved = z.infer<typeof savedSchema>;

function assetFor(assets: unknown, platform: NodeJS.Platform, arch: string, appImage: boolean) {
  if (!Array.isArray(assets)) return null;
  const matches = (pattern: RegExp) => {
    for (const asset of assets) {
      if (typeof asset?.name !== "string" || !pattern.test(asset.name)) continue;
      const url = trusted(asset.browser_download_url, DOWNLOADS);
      if (url) return {
        name: asset.name as string, url,
        size: Number.isSafeInteger(asset.size) && asset.size > 0 ? asset.size as number : null,
      };
    }
    return null;
  };
  if (platform === "darwin") return matches(/^Cadrega-3-(?!.*win32).*\.zip$/i);
  if (platform === "win32") return matches(/-win32-x64-Setup\.exe$/i) ?? matches(/-win32-x64\.zip$/i);
  if (platform === "linux" && (arch === "arm64" || arch === "x64")) {
    const image = matches(arch === "arm64" ? /-linux-arm64\.AppImage$/i : /-linux-(x64|amd64)\.AppImage$/i);
    if (appImage) return image;
    return matches(arch === "arm64" ? /-linux-arm64\.deb$/i : /-linux-(x64|amd64)\.deb$/i) ?? image;
  }
  return null;
}

function checksumFor(text: string, name: string) {
  let expected: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})[ \t]+(?:\*)?([^\r\n]+)$/i.exec(line);
    if (match?.[2] !== name) continue;
    if (expected) throw new Error("Duplicate SHA256SUMS entry for " + name);
    expected = match[1];
  }
  if (!expected) throw new Error("Missing SHA256SUMS entry for " + name);
  return Buffer.from(expected, "hex");
}

async function stagingDirectory(dataDir: string, version: string) {
  // Reject links before cleaning stale versions or touching any download.
  let dir = dataDir;
  for (const part of ["updates", "staging", version]) {
    dir = join(dir, part);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid update directory");
    await chmod(dir, 0o700);
  }
  return dir;
}

async function cachedBytes(path: string, sha256: string, signal: AbortSignal) {
  const stat = await lstat(path).catch(() => null);
  if (!stat?.isFile() || !stat.size || stat.size > MAX_BYTES || stat.nlink !== 1) return null;
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk);
  return timingSafeEqual(hash.digest(), Buffer.from(sha256, "hex")) ? stat.size : null;
}

type Transfer = Pick<AppUpdateStatus, "phase" | "downloadedBytes" | "totalBytes" | "progress" | "stagedPath" | "stagedVersion" | "stagedSha256" | "error">;

interface Options {
  dataDir: string;
  offline?: boolean;
  fetch?: typeof fetch;
  now?: () => number;
  platform?: NodeJS.Platform;
  arch?: string;
  runningAppImage?: boolean;
}

/** One release check and at most one cancellable transfer shared by all local windows. */
export class AppUpdateService {
  readonly listeners = new Set<(push: AppUpdatePush) => void>();
  private readonly currentVersion = validVersion(process.env.CADREGA_APP_VERSION) ?? validVersion(manifest.version) ?? "3.5.0";
  private readonly channel = process.env.CADREGA_UPDATE_URL || CHANNEL;
  private readonly offline: boolean;
  private readonly runningAppImage: boolean;
  private readonly file;
  private readonly now: () => number;
  private saved: Saved = savedSchema.parse({ checkedAt: null, latestVersion: null, releaseUrl: null, assetUrl: null, dismissedVersion: null });
  private transfer?: Transfer;
  private downloading?: Promise<AppUpdateStatus>;
  private downloadAbort?: AbortController;
  private loaded?: Promise<void>;
  private checking?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private abort?: AbortController;
  private closed = false;

  constructor(private options: Options) {
    this.file = jsonFile(options.dataDir, "app-update", savedSchema);
    this.now = options.now ?? Date.now;
    this.runningAppImage = (options.platform ?? process.platform) === "linux" && (options.runningAppImage ?? !!process.env.APPIMAGE);
    this.offline = !!options.offline || process.env.CADREGA_UPDATE_CHECK === "0" || process.env.CADREGA_DEMO === "1"
      || (!options.fetch && (process.env.NODE_ENV === "test" || !!process.env.VITEST));
  }

  start() {
    if (this.closed || this.timer || this.offline) return;
    const schedule = (delay: number) => {
      if (this.closed) return;
      this.timer = setTimeout(async () => {
        await this.load();
        if (this.age() >= SIX_HOURS) await this.check();
        schedule(SIX_HOURS - this.age());
      }, delay);
      this.timer.unref?.();
    };
    schedule(20_000);
  }

  private age() {
    return this.saved.checkedAt === null ? Infinity : Math.max(0, this.now() - this.saved.checkedAt);
  }

  private load() {
    return this.loaded ??= this.file.get().then((saved) => {
      if (!saved) return;
      this.saved = saved;
      // A Linux profile can switch between the distribution package and an AppImage.
      if (saved.assetName && !!saved.runningAppImage !== this.runningAppImage) {
        this.saved = { ...saved, checkedAt: null, assetUrl: null, assetName: null, assetSize: null, sha256Url: null, stagedSha256: undefined };
      }
    }).catch(() => {});
  }

  async read(check = false, force = false): Promise<AppUpdateStatus> {
    await this.load();
    if (check && (force || this.age() >= ASK_AGAIN_MS)) {
      if (force) await this.check();
      else void this.check();
    }
    return this.snapshot();
  }

  async dismiss(version: string) {
    await this.load();
    if (this.saved.latestVersion === validVersion(version)) {
      await this.cancel();
      this.transfer = undefined;
    }
    this.saved = { ...this.saved, dismissedVersion: validVersion(version) };
    await this.file.save(this.saved).catch(() => {});
    this.tell();
    return this.snapshot();
  }

  check(): Promise<void> {
    if (this.closed || this.offline) return Promise.resolve();
    if (this.checking) return this.checking;
    this.checking = this.run().finally(() => {
      this.checking = undefined;
      this.abort = undefined;
      this.tell();
    });
    this.tell();
    return this.checking;
  }

  private async run() {
    await this.load();
    if (this.closed) return;
    this.abort = new AbortController();
    let result: Partial<Saved> = {};
    try {
      const response = await (this.options.fetch ?? fetch)(this.channel, {
        method: "GET",
        credentials: "omit",
        redirect: "follow",
        headers: { accept: "application/vnd.github+json", "user-agent": "Cadrega/" + this.currentVersion },
        signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(8000)]),
      });
      if (!response.ok) throw new Error("HTTP " + response.status);
      const release = JSON.parse(await readBounded(response, 256 * 1024));
      if (release?.draft !== true && release?.prerelease !== true) {
        const latestVersion = validVersion(release?.tag_name);
        if (!latestVersion) throw new Error("Invalid release version");
        const asset = assetFor(release.assets, this.options.platform ?? process.platform, this.options.arch ?? process.arch, this.runningAppImage);
        const sums = Array.isArray(release.assets) ? release.assets.find((entry: { name?: unknown }) => entry?.name === "SHA256SUMS") : null;
        result = {
          latestVersion,
          runningAppImage: this.runningAppImage,
          releaseUrl: trusted(release.html_url, RELEASES) ?? RELEASES + "tag/v" + latestVersion,
          assetUrl: asset?.url ?? null,
          assetName: asset?.name ?? null,
          assetSize: asset?.size ?? null,
          sha256Url: trusted(sums?.browser_download_url, DOWNLOADS),
        };
      }
    } catch (error) {
      result = { error: error instanceof SyntaxError ? "Invalid release response" : error instanceof Error ? error.message.slice(0, 120) : "Check failed" };
    }
    if (this.closed) return;
    if (result.latestVersion && (result.latestVersion !== this.saved.latestVersion || result.assetUrl !== this.saved.assetUrl ||
        result.assetName !== this.saved.assetName || result.sha256Url !== this.saved.sha256Url || result.assetSize !== this.saved.assetSize)) {
      await this.cancel();
      this.transfer = undefined;
      result.stagedSha256 = undefined;
    }
    // Keep a dismissal made during the request and the last good release on failure.
    this.saved = { ...this.saved, checkedAt: this.now(), error: undefined, ...result };
    await this.file.save(this.saved).catch(() => {});
  }

  download(): Promise<AppUpdateStatus> {
    if (this.closed || this.offline) return Promise.resolve(this.snapshot());
    if (this.downloading) return this.downloading;
    const controller = this.downloadAbort = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(29 * 60_000)]);
    this.downloading = this.stage(signal).catch((error) => {
      this.transfer = controller.signal.aborted ? undefined : {
        phase: "error", error: error instanceof Error ? error.message.slice(0, 160) : "Update download failed",
      };
    }).then(() => {
      this.downloading = undefined;
      this.downloadAbort = undefined;
      this.tell();
      return this.snapshot();
    });
    return this.downloading;
  }

  async cancel() {
    this.downloadAbort?.abort();
    return this.downloading ?? this.snapshot();
  }

  private async get(url: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const response = await (this.options.fetch ?? fetch)(url, { credentials: "omit", redirect: "follow", signal });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("HTTP " + response.status);
    }
    return response;
  }

  private async stream(url: string, path: string, size: number | null, signal: AbortSignal) {
    const response = await this.get(url, signal);
    const length = Number(response.headers.get("content-length"));
    const totalBytes = size ?? (Number.isSafeInteger(length) && length > 0 ? length : null);
    if (!response.body) throw new Error("Empty update response");
    const reader = response.body.getReader();
    const stop = () => { void reader.cancel().catch(() => {}); };
    signal.addEventListener("abort", stop, { once: true });
    const hash = createHash("sha256");
    let downloadedBytes = 0, lastTime = this.now(), lastPercent = 0;
    try {
      if (length > MAX_BYTES || (totalBytes ?? 0) > MAX_BYTES) throw new Error("Update exceeds 512 MiB");
      const file = await open(path, "wx", 0o600);
      try {
        for (;;) {
          signal.throwIfAborted();
          const { value, done } = await reader.read();
          if (done) break;
          downloadedBytes += value.byteLength;
          if (downloadedBytes > MAX_BYTES) throw new Error("Update exceeds 512 MiB");
          if (totalBytes && downloadedBytes > totalBytes) throw new Error("Unexpected update size");
          await file.writeFile(value);
          hash.update(value);
          const progress = totalBytes ? Math.floor(downloadedBytes * 100 / totalBytes) : null;
          this.transfer = { phase: "downloading", downloadedBytes, totalBytes, progress };
          const now = this.now();
          if (now - lastTime >= 150 || (progress !== null && progress - lastPercent >= 2)) {
            lastTime = now;
            lastPercent = progress ?? 0;
            this.tell();
          }
        }
      } finally {
        await file.close();
      }
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
    }
    signal.throwIfAborted();
    if (!downloadedBytes || (totalBytes && downloadedBytes !== totalBytes)) throw new Error("Incomplete update download");
    return { digest: hash.digest(), downloadedBytes };
  }

  private async stage(signal: AbortSignal) {
    await this.load();
    signal.throwIfAborted();
    const { latestVersion, dismissedVersion, assetUrl, assetName, assetSize, sha256Url, stagedSha256 } = this.saved;
    if (!latestVersion || compareReleaseVersions(latestVersion, this.currentVersion) <= 0 || latestVersion === dismissedVersion)
      throw new Error("No newer update available");
    if (!assetUrl || !assetName || !/^[A-Za-z0-9._-]+$/.test(assetName) || assetName.includes("..") || assetName === "." ||
        !releaseFile(assetUrl, latestVersion, assetName))
      throw new Error("Invalid update asset");
    if (!sha256Url || !releaseFile(sha256Url, latestVersion, "SHA256SUMS")) throw new Error("SHA256SUMS required for this update");
    if ((assetSize ?? 0) > MAX_BYTES) throw new Error("Update exceeds 512 MiB");

    const dir = await stagingDirectory(this.options.dataDir, latestVersion);
    const stagedPath = join(dir, assetName);
    const ready = (bytes: number, sha: string): Transfer => ({
      phase: "ready", stagedPath, stagedVersion: latestVersion, stagedSha256: sha,
      downloadedBytes: bytes, totalBytes: bytes, progress: 100,
    });
    if (stagedSha256) {
      this.transfer = { phase: "verifying" };
      this.tell();
      const bytes = await cachedBytes(stagedPath, stagedSha256, signal);
      signal.throwIfAborted();
      if (bytes) {
        this.transfer = ready(bytes, stagedSha256);
        return;
      }
    }
    const root = join(this.options.dataDir, "updates", "staging");
    for (const entry of await readdir(root, { withFileTypes: true })) {
      signal.throwIfAborted();
      if (entry.isDirectory() && entry.name !== latestVersion && validVersion(entry.name))
        await rm(join(root, entry.name), { recursive: true, force: true });
    }
    const part = stagedPath + ".part";
    await rm(part, { force: true });
    this.transfer = { phase: "downloading", downloadedBytes: 0, totalBytes: assetSize, progress: assetSize ? 0 : null };
    this.tell();
    try {
      const { digest, downloadedBytes } = await this.stream(assetUrl, part, assetSize, signal);
      this.transfer = { ...this.transfer, phase: "verifying" };
      this.tell();
      const sums = await this.get(sha256Url, signal);
      const expected = checksumFor(await readBounded(sums, 64 * 1024), assetName);
      if (!timingSafeEqual(digest, expected)) throw new Error("SHA-256 mismatch for " + assetName);
      signal.throwIfAborted();
      await rename(part, stagedPath);
      const sha = digest.toString("hex");
      this.saved = { ...this.saved, stagedSha256: sha };
      await this.file.save(this.saved);
      signal.throwIfAborted();
      this.transfer = ready(downloadedBytes, sha);
    } catch (error) {
      await unlink(part).catch(() => {});
      throw error;
    }
  }

  snapshot(): AppUpdateStatus {
    const { stagedSha256: _hint, runningAppImage: _format, ...release } = this.saved;
    const { latestVersion, dismissedVersion } = release;
    const available = !!latestVersion && compareReleaseVersions(latestVersion, this.currentVersion) > 0 && dismissedVersion !== latestVersion;
    return {
      ...release,
      currentVersion: this.currentVersion,
      checking: !!this.checking,
      available,
      phase: available ? "available" : "idle",
      ...this.transfer,
    };
  }

  private tell() {
    if (this.closed) return;
    const push: AppUpdatePush = { type: "app.update", update: this.snapshot() };
    for (const listener of this.listeners) listener(push);
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    this.abort?.abort();
    this.downloadAbort?.abort();
    return this.downloading;
  }
}
