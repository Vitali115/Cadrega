import { binaryOverride } from "../../../providers/src/provider-binary";
import { person } from "../../../shared/src/processes";
import { access, constants, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  DEFAULT_CLAUDE_ACCOUNT,
  DEFAULT_CODEX_ACCOUNT,
  dictationSettingsSchema,
  type DictationCleanup,
  type DictationEngine,
  type DictationEngines,
  type DictationSettings,
  type ModelCatalog,
  type VoiceEngineStatus,
  type VoiceSettings,
} from "@cadrega/contracts";
import type { ClaudeLaunch } from "../../../providers/src/claude-instance";
import type { CodexLaunch } from "../../../providers/src/codex-instance";
import { metaBinary } from "../../../providers/src/meta-protocol";
import {
  antigravityDictationAuth,
  antigravityLoginRotated,
  antigravityTokenFile,
  claudeDictationAuth,
  forgetGoogleTokens,
  grokDictationAuth,
  grokHome,
  loginReaders,
  museSignedIn,
  type LoginReaders,
} from "../../../providers/src/voice-auth";
import { transcribe as transcribeCodex } from "../voice";
import { readClip } from "./audio";
import { transcribeClaude } from "./claude";
import { cleanDictation, type Cleaner, type UsageSink } from "./cleanup";
import { DictationError, ENGINE_NAMES } from "./errors";
import { cleanupInstructions } from "./prompts";
import { GEMINI_DICTATION_ENABLED, transcribeGemini } from "./gemini";
import { transcribeGrok } from "./grok";
import { transcribeMeta } from "./meta";
import { terminate } from "./meta";

interface Lease<L> {
  launch: L;
  release(): void;
}
/** What the service needs of the core: the settings, the accounts and where the logins are. */
export interface DictationDependencies {
  settings(): Promise<VoiceSettings | null>;
  codex: {
    acquire(id: string): Lease<CodexLaunch>;
    verifyHome(launch: CodexLaunch): Promise<void>;
    homes(): Array<{ instanceId: string; name: string; enabled: boolean }>;
  };
  claude: {
    acquire(id: string): Lease<ClaudeLaunch>;
    verifyHome(launch: ClaudeLaunch): Promise<void>;
    homes(): Array<{ instanceId: string; name: string; enabled: boolean; home: string }>;
    resolve(id: string): ClaudeLaunch;
    /** Has Claude Code renew a profile's sign-in (a usage read does: the CLI refreshes before it asks). */
    renew(id: string): Promise<void>;
  };
  /** The catalog as last read: which Codex accounts have the ChatGPT login. */
  catalog(): Promise<ModelCatalog>;
  /** Cadrega's own Antigravity profile folder. */
  antigravityProfile: string;
  defaultCwd: string;
  env: NodeJS.ProcessEnv;
  cleaners: Cleaner[];
  /** Overrides GEMINI_DICTATION_ENABLED (tests). */
  geminiEnabled?: boolean;
  /** Where each rewrite's usage is counted, when the app can count it. */
  usage?: UsageSink;
  readers?: LoginReaders;
}

export interface TranscribeRequest {
  cwd?: string;
  /** The composer's own Codex account: the codex engine uses it when Settings name none. */
  accountId?: string;
  engine?: DictationEngine;
  signal?: AbortSignal;
}

const settingsOf = (voice: VoiceSettings | null): DictationSettings =>
  dictationSettingsSchema.parse(voice?.dictation ?? {});

/**
 * The saved settings, or why they cannot be read: an engine this version does
 * not know (saved by another, or written by hand) is said, never read as
 * ChatGPT, so no dictation goes to an engine the person did not choose.
 */
async function readSettings(deps: Pick<DictationDependencies, "settings">): Promise<DictationSettings> {
  try {
    return settingsOf(await deps.settings());
  } catch (error) {
    const issues = (error as { issues?: Array<{ path?: PropertyKey[] }> }).issues;
    throw new DictationError(
      issues?.some((issue) => issue.path?.includes("engine"))
        ? "Motore di dettatura sconosciuto nelle impostazioni salvate: scegline uno in Impostazioni › Voice › Dettatura."
        : `Non riesco a leggere le impostazioni della dettatura: ${(error as Error).message}`,
      undefined,
      "unavailable",
    );
  }
}

/**
 * The dictation of every composer: who transcribes a clip (Settings › Voice ›
 * Dettatura, or the engine a retry forces), and who cleans the text. An engine
 * that fails says so and stops there: no engine ever stands in for another
 * without the person choosing it.
 */
export class DictationService {
  private readers: LoginReaders;
  constructor(private deps: DictationDependencies) {
    this.readers = deps.readers ?? loginReaders;
  }

  async transcribe(audio: Buffer, request: TranscribeRequest = {}): Promise<{ text: string; engine: DictationEngine }> {
    const settings = await readSettings(this.deps);
    const engine = request.engine ?? settings.engine;
    // The clip is refused here, before any login is read or any process starts.
    const clip = readClip(audio);
    const account = settings.account && settings.account.startsWith(`${engine}:`) ? settings.account : undefined;
    const language = settings.language;
    const { signal } = request;
    const text = await (async (): Promise<string> => {
      switch (engine) {
        case "codex": {
          const lease = this.deps.codex.acquire(account ?? (request.accountId?.startsWith("codex:") ? request.accountId : DEFAULT_CODEX_ACCOUNT));
          try {
            await this.deps.codex.verifyHome(lease.launch);
            const cwd = request.cwd && isAbsolute(request.cwd) && (await stat(request.cwd).catch(() => null))?.isDirectory() ? request.cwd : this.deps.defaultCwd;
            return await transcribeCodex(clip.wav, cwd, lease.launch, signal);
          } finally {
            lease.release();
          }
        }
        case "claude": {
          // A chosen profile is used even signed out (and said so); without one,
          // the system's when it can dictate, otherwise the one that can.
          const usable = account ? [] : await this.usableClaude();
          const id = account ?? (usable.some((u) => u.id === DEFAULT_CLAUDE_ACCOUNT) ? DEFAULT_CLAUDE_ACCOUNT : (usable[0]?.id ?? DEFAULT_CLAUDE_ACCOUNT));
          const lease = (() => {
            try {
              return this.deps.claude.acquire(id);
            } catch (error) {
              throw new DictationError((error as Error).message, "claude", "unavailable");
            }
          })();
          try {
            await this.deps.claude.verifyHome(lease.launch);
            if (lease.launch.kind === "apiKey")
              throw new DictationError(
                "Questo profilo Claude usa una chiave API: la dettatura di Claude Code richiede l'accesso con un account Claude.ai.",
                "claude",
                "unavailable",
              );
            return await transcribeClaude({
              clip,
              language,
              signal,
              auth: () => claudeDictationAuth(lease.launch.home, this.deps.env, this.readers),
              refresh: () => this.deps.claude.renew(id),
            });
          } finally {
            lease.release();
          }
        }
        case "grok":
          return transcribeGrok({
            clip,
            language,
            signal,
            auth: () => grokDictationAuth(this.deps.env, this.readers),
            refresh: () => this.renewGrok(),
          });
        case "meta": {
          const binary = await metaBinary(this.deps.env).catch(() => {
            throw new DictationError("Muse Code non è installato (manca il comando «muse»).", "meta", "unavailable");
          });
          return transcribeMeta({ clip, binary, env: this.deps.env, signal });
        }
        case "gemini":
          return transcribeGemini({
            clip,
            language,
            signal,
            auth: (until) => antigravityDictationAuth(this.deps.antigravityProfile, this.readers, undefined, until),
            forget: forgetGoogleTokens,
            enabled: this.deps.geminiEnabled ?? GEMINI_DICTATION_ENABLED,
          });
      }
    })().catch((error: unknown) => {
      if (error instanceof DictationError) throw error;
      throw new DictationError(`${ENGINE_NAMES[engine]} non ha trascritto.`, engine, "failed");
    });
    return { text, engine };
  }

  /**
   * The Grok CLI renews its own login when it does something that needs it;
   * listing its models does (one request), and it writes its file itself.
   * Cadrega never refreshes or writes that login.
   */
  private renewGrok() {
    return new Promise<void>((resolve) => {
      const binary = binaryOverride("grok", this.deps.env) ?? join(grokHome(this.deps.env), "bin", "grok");
      const child = person.spawn(binary, ["models"], { env: this.deps.env, cwd: grokHome(this.deps.env), stdio: "ignore" });
      // Past 20 s it is ended as every CLI is: SIGTERM, then SIGKILL.
      const timer = setTimeout(() => terminate(child), 20_000);
      const done = () => (clearTimeout(timer), resolve());
      child.on("error", done);
      child.on("close", done);
    });
  }

  /**
   * Who can transcribe here now, and who can clean; cheap enough to ask each
   * time Settings or the composer open: files and the Keychain answer, no
   * request leaves the machine.
   */
  async engines(): Promise<DictationEngines> {
    const env = this.deps.env;
    const [codex, claude, grok, meta, gemini] = await Promise.all([
      this.codexStatus(),
      this.claudeStatus(),
      (async (): Promise<VoiceEngineStatus> => {
        const auth = await grokDictationAuth(env, this.readers);
        return {
          engine: "grok",
          available: !!auth,
          ...(auth ? {} : { reason: "Grok is not signed in: run «grok login», or sign in to Grok in Settings › Providers." }),
          note:
            auth?.kind === "apiKey"
              ? "Uses the XAI_API_KEY set on this Mac: every transcription is billed to that key."
              : "Uses your Grok sign-in on xAI's public API (api.x.ai), which counts the use to your xAI account: it is not documented whether that is part of SuperGrok or billed apart.",
        };
      })(),
      (async (): Promise<VoiceEngineStatus> => {
        // An explicit path is not checked by metaBinary: the file must be there to run.
        const binary = await metaBinary(env)
          .then((path) => access(path, constants.X_OK).then(() => path))
          .catch(() => null);
        if (!binary) return { engine: "meta", available: false, reason: "Muse Code is not installed (no «muse» command)." };
        if (!(await museSignedIn(env, this.readers)))
          return { engine: "meta", available: false, reason: "Muse Code is not signed in to Meta: run «muse login»." };
        return { engine: "meta", available: true, note: "Transcribes with Muse Code's «muse voice transcribe», on its own sign-in." };
      })(),
      (async (): Promise<VoiceEngineStatus> => {
        const present = await access(antigravityTokenFile(this.deps.antigravityProfile), constants.R_OK).then(
          () => true,
          () => false,
        );
        const enabled = this.deps.geminiEnabled ?? GEMINI_DICTATION_ENABLED,
          rotated = antigravityLoginRotated();
        return {
          engine: "gemini",
          available: present && enabled && !rotated,
          ...(!present
            ? { reason: "Gemini uses Antigravity's Google sign-in: sign in under Settings › Providers › Antigravity." }
            : !enabled
              ? { reason: "Gemini is not enabled for dictation in this version." }
              : rotated
                ? { reason: "Antigravity's sign-in must be renewed by Antigravity itself: open a Gemini chat once, then dictate again." }
                : {}),
          note: "Uses Antigravity's sign-in and an internal endpoint of Google's tools, which may change; it draws on the same weekly quota as Gemini chats.",
        };
      })(),
    ]);
    const cleanup = await Promise.all(this.deps.cleaners.map((c) => c.status().catch((): VoiceEngineStatus => ({ engine: c.provider, available: false, reason: "Cannot check it right now." }))));
    return {
      engines: [codex, claude, grok, meta, gemini],
      cleanup,
      ...(cleanup.find((c) => c.available) ? { defaultCleanup: cleanup.find((c) => c.available)!.engine } : {}),
    };
  }

  private async codexStatus(): Promise<VoiceEngineStatus> {
    const catalog = await this.deps.catalog().catch(() => null);
    const homes = this.deps.codex.homes().filter((h) => h.enabled);
    const signedIn = homes.filter((h) => catalog?.voiceAccounts?.[h.instanceId] ?? (h.instanceId === DEFAULT_CODEX_ACCOUNT && catalog?.voice));
    return {
      engine: "codex",
      available: signedIn.length > 0,
      ...(signedIn.length ? {} : { reason: "Needs Codex signed in with ChatGPT: sign in under Settings › Providers." }),
      ...(signedIn.length > 1 ? { accounts: signedIn.map((h) => ({ id: h.instanceId, name: h.name })) } : {}),
    };
  }

  /** The enabled Claude profiles holding a Claude.ai sign-in (an expired one counts: Claude Code renews it). */
  private async usableClaude() {
    const homes = this.deps.claude.homes().filter((h) => h.enabled);
    const usable: Array<{ id: string; name: string }> = [];
    for (const home of homes) {
      let launch: ClaudeLaunch;
      try {
        launch = this.deps.claude.resolve(home.instanceId);
      } catch {
        continue;
      }
      if (launch.kind === "apiKey") continue;
      // The Keychain says whether the profile holds a Claude.ai sign-in; an
      // expired one still counts, Claude Code renews it on first use.
      if (await claudeDictationAuth(launch.home, this.deps.env, this.readers)) usable.push({ id: home.instanceId, name: home.name });
    }
    return usable;
  }

  private async claudeStatus(): Promise<VoiceEngineStatus> {
    const usable = await this.usableClaude();
    return {
      engine: "claude",
      available: usable.length > 0,
      ...(usable.length
        ? {}
        : { reason: "No Claude profile is signed in with a Claude.ai account (an API key is not enough): sign in under Settings › Providers." }),
      // Listed even when only one can dictate: it is the one used, and Settings can name it.
      ...(usable.length ? { accounts: usable } : {}),
      note: "Uses the service Claude Code dictates with in /voice: an internal protocol of Claude Code, not a public API, which may change with an update.",
    };
  }

  /** The cleanup, as Settings say; the raw text comes back whenever it cannot run. */
  async clean(text: string, signal?: AbortSignal): Promise<DictationCleanup> {
    let settings: DictationSettings;
    try {
      settings = await readSettings(this.deps);
    } catch (error) {
      return { text: text.trim(), raw: text.trim(), cleaned: false, kept: "failed", reason: (error as Error).message };
    }
    return cleanDictation(text, settings.cleanup, this.deps.cleaners, signal, this.deps.usage, undefined, settings.language);
  }

  /** Readies the cleaner a dictation will need (a process to spawn), while the person speaks. */
  async prepare() {
    const settings = await readSettings(this.deps);
    if (!settings.cleanup.enabled) return;
    const cleaner = await pickCleaner(settings.cleanup.provider, this.deps.cleaners);
    await cleaner?.prepare?.({
      system: cleanupInstructions(settings.cleanup.level),
      ...(settings.cleanup.provider === cleaner.provider && settings.cleanup.model ? { model: settings.cleanup.model } : {}),
    });
  }

  close() {
    for (const cleaner of this.deps.cleaners) cleaner.close?.();
  }
}

/** The named cleaner when it can run; otherwise the first (fastest) that can. */
export async function pickCleaner(provider: string | undefined, cleaners: Cleaner[]) {
  if (provider) return cleaners.find((c) => c.provider === provider);
  for (const cleaner of cleaners) if ((await cleaner.status().catch(() => null))?.available) return cleaner;
  return undefined;
}

export { ENGINE_NAMES };
