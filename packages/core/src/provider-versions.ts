import { personEnvironment } from "../../shared/src/person-environment";
import { access, readFile, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { z } from "zod";
import { compareVersions, type ProviderVersion, type ProviderVersions, type ProviderVersionsPush, type VersionedProvider } from "@cadrega/contracts";
import { jsonFile } from "./json-file";
import { ANTIGRAVITY_CLI_MANIFEST_BASE, antigravityCliTarget } from "../../providers/src/antigravity-installation";
import { findOpencodeBinary, opencodeVersion } from "../../providers/src/opencode-runtime";

/**
 * Whether a provider's command has a newer version (docs/notch.md, «Aggiornamenti»).
 *
 * The installed version is READ from the install on disk; no provider command is run (not even
 * `--version`: some update themselves on any launch). The latest is asked of each provider's own
 * public channel with a plain GET that carries nothing of the person's (no cookie, no token, no
 * account, no machine name): the answer is a version number. At most once a day, and when
 * Settings › Providers opens (then at most once every ten minutes). Nothing is updated here:
 * «Aggiorna» is not built (docs/notch.md says what it would take).
 */

export const CHECK_EVERY_MS = 24 * 60 * 60_000;
/** Settings › Providers opening asks again, but not more often than this. */
export const ASK_AGAIN_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 8000;
/** The most of an answer read: the channels answer in a few KB (npm's 3.5 KB is the largest). */
export const MAX_ANSWER_BYTES = 64 * 1024;

/**
 * A version, whole: up to four numeric parts and the usual suffix (`0.169.1`, `2.1.327`,
 * `1.4.23-R8977.1`), at most 64 characters. Anything else is unknown (null): a malformed
 * answer, a cache from elsewhere, a package file with something else in it.
 */
export function validVersion(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 64) return null;
  const v = value.trim().replace(/^v/i, "");
  return /^\d{1,6}(?:\.\d{1,6}){1,3}(?:-[0-9A-Za-z.]{1,40})?$/.test(v) ? v : null;
}

/** The answer's body, read with a bound while it arrives: past it the read stops and fails. */
export async function readBounded(response: Response, max = MAX_ANSWER_BYTES): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new Error("answer too large");
    }
    parts.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(parts));
}

interface Source {
  provider: VersionedProvider;
  label: string;
  via: ProviderVersion["via"];
  /** The channel: a URL and how to read the version from its answer. */
  latest: { url: string; read: (body: string) => string | undefined };
  installed: (env: NodeJS.ProcessEnv) => Promise<string | null>;
}

const json = (field: string) => (body: string) => {
  const value = (JSON.parse(body) as Record<string, unknown>)[field];
  return typeof value === "string" ? value : undefined;
};
const text = (body: string) => body.trim().split(/\s/)[0] || undefined;

/** A command on the PATH the core runs with (the login shell's), or in ~/.local/bin; its real file. */
async function command(env: NodeJS.ProcessEnv, name: string, override?: string) {
  const candidates = override ? [override] : [...(env.PATH ?? "").split(delimiter).filter(Boolean), join(homedir(), ".local", "bin")].map((d) => join(d, name));
  for (const path of candidates) {
    try {
      await access(path, constants.X_OK);
      return { path, real: await realpath(path) };
    } catch {
      /* the next one */
    }
  }
  return null;
}

/** The nearest package.json-like file up from a folder whose `version` names it (`name` matching). */
async function packageVersion(from: string, files: string[], name?: RegExp, levels = 5) {
  let dir = from;
  for (let i = 0; i < levels; i++) {
    for (const file of files) {
      try {
        const pkg = JSON.parse(await readFile(join(dir, file), "utf8")) as { name?: string; version?: string };
        if (typeof pkg.version === "string" && (!name || !pkg.name || name.test(pkg.name))) return pkg.version;
      } catch {
        /* not here */
      }
    }
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** The version in a path's segments: `releases/0.169.1-aarch64-apple-darwin`, `grok-1.0.88`. */
export function versionInPath(path: string, prefix: string) {
  const match = new RegExp(`${prefix}(\\d+\\.\\d+\\.\\d+(?:-[A-Za-z0-9.]+)?)`).exec(path);
  return match ? match[1]!.replace(/-(aarch64|x86_64|arm64)[\w-]*$/, "") : null;
}

export const SOURCES: Source[] = [
  {
    provider: "codex",
    label: "Codex",
    via: "cli",
    // The installer's own channel is releases.openai.com (58 KB); npm says the same in 3.5 KB.
    latest: { url: "https://registry.npmjs.org/@openai/codex/latest", read: json("version") },
    async installed(env) {
      const bin = await command(env, "codex", env.CADREGA_CODEX_BINARY);
      if (!bin) return null;
      // The standalone install: …/releases/<version>-<target>/bin/codex, its codex-package.json beside.
      return (await packageVersion(dirname(bin.real), ["codex-package.json", "package.json"], /codex/)) ?? versionInPath(bin.real, "releases/");
    },
  },
  {
    provider: "claude",
    label: "Claude Code",
    // Cadrega's Claude chats run the CLI inside its own SDK: it updates with Cadrega.
    via: "cadrega",
    latest: { url: "https://downloads.claude.ai/claude-code-releases/latest", read: text },
    async installed() {
      const require = createRequire(import.meta.url);
      try {
        const entry = require.resolve("@anthropic-ai/claude-agent-sdk");
        let dir = dirname(entry);
        for (let i = 0; i < 4; i++) {
          try {
            const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { name?: string; claudeCodeVersion?: string };
            if (pkg.name === "@anthropic-ai/claude-agent-sdk") return pkg.claudeCodeVersion ?? null;
          } catch {
            /* up */
          }
          dir = dirname(dir);
        }
      } catch {
        /* not bundled */
      }
      return null;
    },
  },
  {
    provider: "grok",
    label: "Grok",
    via: "cli",
    latest: { url: "https://x.ai/cli/stable", read: text },
    async installed(env) {
      const bin = await command(env, "grok", env.CADREGA_GROK_BINARY);
      if (!bin) return null;
      // ~/.grok/bin/grok → grok-<version>, or an npm install's package.json.
      return versionInPath(basename(bin.real), "grok-") ?? (await packageVersion(dirname(bin.real), ["package.json"], /grok/));
    },
  },
  {
    provider: "meta",
    label: "Muse",
    // Muse's launcher updates itself on any launch, at most once an hour.
    via: "self",
    latest: { url: "https://api.meta.ai/muse-code/channels/muse-stable", read: json("version") },
    async installed(env) {
      const bin = await command(env, "muse", env.CADREGA_META_BINARY);
      if (!bin) return null;
      try {
        return (await readFile(join(dirname(bin.path), ".muse-version"), "utf8")).trim() || null;
      } catch {
        return versionInPath(basename(bin.real), "muse-bin-");
      }
    },
  },
  {
    provider: "antigravity",
    label: "Antigravity",
    via: "cli",
    // The CLI's own release channel for this platform, the one Settings installs from.
    latest: { url: `${ANTIGRAVITY_CLI_MANIFEST_BASE}/${antigravityCliTarget()?.key ?? "darwin_arm64"}.json`, read: json("version") },
    // Cadrega's own install: its status says it (antigravity.ts), given by the server.
    installed: async () => null,
  },
  {
    provider: "opencode",
    label: "OpenCode",
    // `opencode upgrade`, or the person's package manager; Cadrega's own servers never update it.
    via: "cli",
    latest: { url: "https://registry.npmjs.org/opencode-ai/latest", read: json("version") },
    async installed(env) {
      const binary = await findOpencodeBinary(env);
      if (!binary) return null;
      const real = await realpath(binary).catch(() => binary);
      // A package manager's folder says it (Homebrew's Cellar/opencode/<version>, npm's package.json).
      const onDisk = versionInPath(real, "opencode/") ?? (await packageVersion(dirname(real), ["package.json"], /opencode/));
      if (onDisk) return onDisk;
      // The installer's single file (~/.opencode/bin) keeps it nowhere else: its own `--version`, asked
      // with updates off (OPENCODE_DISABLE_AUTOUPDATE), once per file (opencode-runtime.ts).
      return (await opencodeVersion(binary, env)) ?? null;
    },
  },
];

const savedSchema = z.object({
  checkedAt: z.number().nullable(),
  latest: z.record(z.string(), z.string()),
  errors: z.record(z.string(), z.string()).default({}),
});
type Saved = z.infer<typeof savedSchema>;

export interface ProviderVersionOptions {
  dataDir: string;
  env?: NodeJS.ProcessEnv;
  /** The fetch to ask the channels with (tests give their own). */
  fetch?: typeof fetch;
  now?: () => number;
  /** Antigravity's installed version, from its own service. */
  antigravityVersion?: () => Promise<string | undefined>;
  /** No asking at all (CADREGA_PROVIDER_VERSIONS=0, tests, a demo). */
  offline?: boolean;
  sources?: Source[];
}

/** The core's version checker: read, cached in the data dir, told to every window by push. */
export class ProviderVersionService {
  readonly listeners = new Set<(push: ProviderVersionsPush) => void>();
  private file;
  private saved: Saved = { checkedAt: null, latest: {}, errors: {} };
  private loaded: Promise<void> | null = null;
  private checking: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The first look, a minute after start: kept so that closing stops it (review N7). */
  private first: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /** The check under way, stopped by `close`. */
  private abort: AbortController | null = null;
  private installed: Partial<Record<VersionedProvider, string | null>> = {};
  private readonly now: () => number;
  private readonly sources: Source[];

  constructor(private options: ProviderVersionOptions) {
    this.file = jsonFile(options.dataDir, "provider-versions", savedSchema);
    this.now = options.now ?? (() => Date.now());
    this.sources = options.sources ?? SOURCES;
  }

  /** Starts the daily look: once a check is a day old, and a first one a minute after start if due. */
  start() {
    if (this.timer || this.options.offline) return;
    const due = async () => {
      await this.load();
      if (this.saved.checkedAt === null || this.now() - this.saved.checkedAt >= CHECK_EVERY_MS) await this.check();
    };
    this.first = setTimeout(() => {
      this.first = null;
      void due().catch(() => {});
    }, 60_000);
    this.first.unref?.();
    this.timer = setInterval(() => void due().catch(() => {}), 60 * 60_000);
    this.timer.unref?.();
  }

  /** Ends when the check under way, if any, has ended (after a `close`, with nothing more written). */
  settled(): Promise<void> {
    return this.checking ?? Promise.resolve();
  }

  /** Nothing more is asked: the first look and the daily one stop, a check under way is stopped. */
  close() {
    this.closed = true;
    if (this.first) clearTimeout(this.first);
    this.first = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.abort?.abort();
  }

  /** The versions as last read; `ask`: Settings › Providers opened, look again unless it was a moment ago. */
  async read(ask = false): Promise<ProviderVersions> {
    await this.load();
    await this.readInstalled();
    if (ask && !this.options.offline && !this.closed && (this.saved.checkedAt === null || this.now() - this.saved.checkedAt >= ASK_AGAIN_MS)) void this.check();
    return this.snapshot();
  }

  /** Asks every channel once (one check at a time), saves, and tells the windows. */
  check(): Promise<void> {
    if (this.options.offline || this.closed) return Promise.resolve();
    this.checking ??= this.run().finally(() => {
      this.checking = null;
      this.tell();
    });
    this.tell();
    return this.checking;
  }

  private async run() {
    // Made before the first wait, so that a `close()` while the cache is read stops it (review R1).
    const abort = (this.abort = new AbortController());
    await this.load();
    if (abort.signal.aborted || this.closed) return;
    const fetcher = this.options.fetch ?? fetch;
    const latest: Record<string, string> = { ...this.saved.latest };
    const errors: Record<string, string> = {};
    await Promise.all(
      this.sources.map(async (s) => {
        try {
          if (abort.signal.aborted) throw new Error("closed");
          const response = await fetcher(s.latest.url, {
            method: "GET",
            credentials: "omit",
            redirect: "follow",
            headers: { accept: "application/json, text/plain" },
            signal: AbortSignal.any([abort.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
          });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          // Read with a bound; a version only as a whole short version string, else unknown.
          let read: string | undefined;
          try {
            read = s.latest.read(await readBounded(response));
          } catch (error) {
            if (error instanceof Error && error.message === "answer too large") throw error;
            read = undefined;
          }
          const version = validVersion(read);
          if (!version) throw new Error("no version in the answer");
          latest[s.provider] = version;
        } catch (error) {
          errors[s.provider] = error instanceof Error ? error.message.slice(0, 120) : "failed";
        }
      }),
    );
    if (this.closed) return;
    this.abort = null;
    this.saved = { checkedAt: this.now(), latest, errors };
    await this.readInstalled();
    // Closed while the installed versions were read: nothing is written any more.
    if (this.closed) return;
    await this.file.save(this.saved).catch(() => {});
  }

  private async readInstalled() {
    const env = this.options.env ?? personEnvironment();
    await Promise.all(
      this.sources.map(async (s) => {
        try {
          const read = s.provider === "antigravity" && this.options.antigravityVersion ? await this.options.antigravityVersion() : await s.installed(env);
          this.installed[s.provider] = validVersion(read);
        } catch {
          this.installed[s.provider] = null;
        }
      }),
    );
  }

  private load() {
    this.loaded ??= this.file
      .get()
      .then((saved) => {
        // Only versions read as versions: a cache written elsewhere cannot put anything else in the windows.
        if (saved)
          this.saved = {
            ...saved,
            latest: Object.fromEntries(Object.entries(saved.latest).flatMap(([k, v]) => (validVersion(v) ? [[k, validVersion(v)!]] : []))),
          };
      })
      .catch(() => {});
    return this.loaded;
  }

  snapshot(): ProviderVersions {
    return {
      checkedAt: this.saved.checkedAt,
      checking: !!this.checking,
      versions: this.sources.map((s) => {
        const installed = this.installed[s.provider] ?? null;
        const latest = this.saved.latest[s.provider] ?? null;
        return {
          provider: s.provider,
          label: s.label,
          installed,
          latest,
          via: s.via,
          newer: !!installed && !!latest && compareVersions(latest, installed) > 0,
          ...(this.saved.errors[s.provider] ? { error: this.saved.errors[s.provider] } : {}),
        };
      }),
    };
  }

  private tell() {
    if (this.closed) return;
    const push: ProviderVersionsPush = { type: "provider.versions", versions: this.snapshot() };
    for (const l of this.listeners) l(push);
  }
}
