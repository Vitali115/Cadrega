import { z } from "zod";
import { compareReleaseVersions, type AppUpdatePush, type AppUpdateStatus } from "@cadrega/contracts";
import manifest from "../../../package.json";
import { jsonFile } from "./json-file";
import { ASK_AGAIN_MS, readBounded, validVersion } from "./provider-versions";

const CHANNEL = "https://api.github.com/repos/Vitali115/Cadrega/releases/latest";
const RELEASES = "https://github.com/Vitali115/Cadrega/releases/";
const DOWNLOADS = RELEASES + "download/";
const SIX_HOURS = 6 * 60 * 60_000;

function trusted(value: unknown, prefix: string): string | null {
  if (typeof value !== "string" || !value.startsWith(prefix)) return null;
  const url = URL.parse(value);
  return url?.href.startsWith(prefix) ? url.href : null;
}

const savedSchema = z.object({
  checkedAt: z.number().nullable(),
  latestVersion: z.string().nullable().transform(validVersion),
  releaseUrl: z.string().nullable().transform((url) => trusted(url, RELEASES)),
  assetUrl: z.string().nullable().transform((url) => trusted(url, DOWNLOADS)),
  dismissedVersion: z.string().nullable().transform(validVersion),
  error: z.string().optional(),
});
type Saved = z.infer<typeof savedSchema>;

function assetFor(assets: unknown, platform: NodeJS.Platform, arch: string): string | null {
  if (!Array.isArray(assets)) return null;
  const matches = (pattern: RegExp) => {
    for (const asset of assets) {
      if (typeof asset?.name !== "string" || !pattern.test(asset.name)) continue;
      const url = trusted(asset.browser_download_url, DOWNLOADS);
      if (url) return url;
    }
    return null;
  };
  if (platform === "darwin") return matches(/^Cadrega-3-(?!.*win32).*\.zip$/i);
  if (platform === "win32") return matches(/-win32-x64-Setup\.exe$/i) ?? matches(/-win32-x64\.zip$/i);
  if (platform === "linux" && arch === "arm64") return matches(/-linux-arm64\.deb$/i) ?? matches(/-linux-arm64\.AppImage$/i);
  if (platform === "linux" && arch === "x64") return matches(/-linux-amd64\.deb$/i) ?? matches(/-linux-(x64|amd64)\.AppImage$/i);
  return null;
}

interface Options {
  dataDir: string;
  offline?: boolean;
  fetch?: typeof fetch;
  now?: () => number;
  platform?: NodeJS.Platform;
  arch?: string;
}

/** One public release check per core. The windows only offer a link to the release. */
export class AppUpdateService {
  readonly listeners = new Set<(push: AppUpdatePush) => void>();
  private readonly currentVersion = validVersion(process.env.CADREGA_APP_VERSION) ?? validVersion(manifest.version) ?? "3.5.0";
  private readonly channel = process.env.CADREGA_UPDATE_URL || CHANNEL;
  private readonly offline: boolean;
  private readonly file;
  private readonly now: () => number;
  private saved: Saved = { checkedAt: null, latestVersion: null, releaseUrl: null, assetUrl: null, dismissedVersion: null };
  private loaded?: Promise<void>;
  private checking?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private abort?: AbortController;
  private closed = false;

  constructor(private options: Options) {
    this.file = jsonFile(options.dataDir, "app-update", savedSchema);
    this.now = options.now ?? Date.now;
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
      if (saved) this.saved = saved;
    }).catch(() => {});
  }

  async read(check = false): Promise<AppUpdateStatus> {
    await this.load();
    if (check && this.age() >= ASK_AGAIN_MS) void this.check();
    return this.snapshot();
  }

  async dismiss(version: string) {
    await this.load();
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
        result = {
          latestVersion,
          releaseUrl: trusted(release.html_url, RELEASES) ?? RELEASES + "tag/v" + latestVersion,
          assetUrl: assetFor(release.assets, this.options.platform ?? process.platform, this.options.arch ?? process.arch),
        };
      }
    } catch (error) {
      result = { error: error instanceof SyntaxError ? "Invalid release response" : error instanceof Error ? error.message.slice(0, 120) : "Check failed" };
    }
    if (this.closed) return;
    // Keep a dismissal made during the request and the last good release on failure.
    this.saved = { ...this.saved, checkedAt: this.now(), error: undefined, ...result };
    await this.file.save(this.saved).catch(() => {});
  }

  snapshot(): AppUpdateStatus {
    const { latestVersion, dismissedVersion } = this.saved;
    return {
      ...this.saved,
      currentVersion: this.currentVersion,
      checking: !!this.checking,
      available: !!latestVersion && compareReleaseVersions(latestVersion, this.currentVersion) > 0 && dismissedVersion !== latestVersion,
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
  }
}
