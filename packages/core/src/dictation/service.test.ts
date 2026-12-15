import { mkdtemp, rm, writeFile, mkdir, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { voiceSettingsSchema, type ModelCatalog, type VoiceSettings } from "@cadrega/contracts";
import type { ClaudeLaunch } from "../../../providers/src/claude-instance";
import { resetGoogleSession, type LoginReaders } from "../../../providers/src/voice-auth";
import { wavOf } from "./audio";
import { DictationService, type DictationDependencies } from "./service";

vi.mock("../voice", () => ({ transcribe: vi.fn(async () => "testo di ChatGPT") }));
const { transcribe: codexTranscribe } = await import("../voice");

const clip = () => wavOf(Buffer.alloc(24_000 * 2), 24_000);
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cadrega-dictation-service-"));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.mocked(codexTranscribe).mockClear();
  resetGoogleSession();
  await rm(dir, { recursive: true, force: true });
});

function service(options: { settings?: Partial<VoiceSettings["dictation"]>; keychain?: Record<string, string>; files?: Record<string, string>; catalog?: Partial<ModelCatalog>; launches?: Record<string, ClaudeLaunch>; env?: NodeJS.ProcessEnv } = {}) {
  const readers: LoginReaders = {
    keychain: async (service) => options.keychain?.[service] ?? null,
    file: async (path) => options.files?.[path] ?? null,
  };
  const settings = voiceSettingsSchema.parse({ dictation: { engine: "codex", language: "auto", cleanup: { enabled: false, level: "medium" }, ...options.settings } });
  const leases: string[] = [];
  const launches: Record<string, ClaudeLaunch> = options.launches ?? { "claude:default": { instanceId: "claude:default", key: "claude:default" } };
  const deps: DictationDependencies = {
    settings: async () => settings,
    codex: {
      acquire: (id) => (leases.push(id), { launch: { instanceId: id, key: id } as never, release: () => {} }),
      verifyHome: async () => {},
      homes: () => [
        { instanceId: "codex:default", name: "Codex", enabled: true },
        { instanceId: "codex:B", name: "Lavoro", enabled: true },
      ],
    },
    claude: {
      acquire: (id) => ({ launch: launches[id]!, release: () => {} }),
      verifyHome: async () => {},
      homes: () => Object.keys(launches).map((id) => ({ instanceId: id, name: id === "claude:default" ? "Claude" : "Secondo", enabled: true, home: launches[id]!.home ?? "/h" })),
      resolve: (id) => launches[id]!,
      renew: async () => {},
    },
    catalog: async () => ({ models: [], errors: {}, voice: true, voiceAccounts: { "codex:default": true, "codex:B": false }, ...options.catalog }),
    antigravityProfile: join(dir, "antigravity"),
    defaultCwd: dir,
    env: { PATH: "/nonexistent", HOME: dir, XDG_CONFIG_HOME: join(dir, "config"), GROK_HOME: join(dir, "grok"), CADREGA_META_BINARY: join(dir, "muse"), ...options.env },
    cleaners: [],
    readers,
  };
  return { dictation: new DictationService(deps), leases };
}

it("goes to the engine Settings name, and to the composer's Codex account for ChatGPT", async () => {
  const { dictation, leases } = service();
  await expect(dictation.transcribe(clip(), { cwd: dir, accountId: "codex:B" })).resolves.toEqual({ text: "testo di ChatGPT", engine: "codex" });
  expect(leases).toEqual(["codex:B"]);
  const named = service({ settings: { account: "codex:default" } });
  await named.dictation.transcribe(clip(), { accountId: "codex:B" });
  expect(named.leases).toEqual(["codex:default"]);
});

it("never stands another engine in for the one that failed; a retry with ChatGPT is asked for", async () => {
  const { dictation } = service({ settings: { engine: "grok" } });
  const failure = await dictation.transcribe(clip(), {}).catch((e) => e);
  expect(failure).toMatchObject({ engine: "grok", failure: "signedOut" });
  expect(codexTranscribe).not.toHaveBeenCalled();
  // The capsule's «Riprova con ChatGPT»: the engine forced for this clip.
  await expect(dictation.transcribe(clip(), { engine: "codex" })).resolves.toMatchObject({ engine: "codex" });
});

it("refuses a Claude profile on an API key: Claude Code's dictation needs the Claude.ai login", async () => {
  const { dictation } = service({
    settings: { engine: "claude", account: "claude:k" },
    launches: { "claude:default": { instanceId: "claude:default", key: "d" }, "claude:k": { instanceId: "claude:k", key: "k", home: "/k", kind: "apiKey", apiKey: "sk" } },
  });
  await expect(dictation.transcribe(clip(), {})).rejects.toMatchObject({ engine: "claude", failure: "unavailable" });
});

it("refuses a broken clip before any engine or login is touched", async () => {
  const { dictation, leases } = service();
  await expect(dictation.transcribe(Buffer.from("nope"), {})).rejects.toThrow("non è un file WAV");
  expect(leases).toEqual([]);
});

it("tells who can transcribe here from files and the Keychain alone, with the reasons and notes", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await mkdir(join(dir, "antigravity", "antigravity-acp"), { recursive: true });
  await writeFile(join(dir, "antigravity", "antigravity-acp", "antigravity-oauth-token"), "{}");
  await writeFile(join(dir, "muse"), "#!/bin/sh\n");
  await chmod(join(dir, "muse"), 0o755);
  const { dictation } = service({
    launches: {
      "claude:default": { instanceId: "claude:default", key: "d" },
      "claude:a": { instanceId: "claude:a", key: "a", home: "/profiles/a", kind: "account" },
      "claude:k": { instanceId: "claude:k", key: "k", home: "/profiles/k", kind: "apiKey", apiKey: "sk" },
    },
    keychain: {
      // The system's own sign-in is signed out: its token is empty.
      "Claude Code-credentials": JSON.stringify({ claudeAiOauth: { accessToken: "", refreshToken: "" } }),
      [`Claude Code-credentials-${(await import("node:crypto")).createHash("sha256").update("/profiles/a").digest("hex").slice(0, 8)}`]: JSON.stringify({
        claudeAiOauth: { accessToken: "tok", expiresAt: 1 },
      }),
    },
    files: {
      [join(dir, "grok", "auth.json")]: JSON.stringify({ "https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828": { key: "a.b.c", auth_mode: "oidc" } }),
      [join(dir, "config", "muse", "auth.json")]: JSON.stringify({ providers: { meta: { subs_active: false } } }),
      [join(dir, "antigravity", "antigravity-acp", "antigravity-oauth-token")]: "{}",
    },
  });
  const { engines } = await dictation.engines();
  const by = Object.fromEntries(engines.map((e) => [e.engine, e]));
  expect(by.codex).toMatchObject({ available: true });
  expect(by.codex!.accounts).toBeUndefined();
  // One usable Claude profile: the expired one counts, Claude Code renews it.
  expect(by.claude).toMatchObject({ available: true });
  expect(by.claude!.note).toMatch(/an internal protocol of Claude Code, not a public API/);
  expect(by.grok).toMatchObject({ available: true });
  expect(by.grok!.note).toMatch(/it is not documented whether that is part of SuperGrok/);
  expect(by.meta).toMatchObject({ available: true });
  expect(by.gemini).toMatchObject({ available: true });
  expect(by.gemini!.note).toBe(
    "Uses Antigravity's sign-in and an internal endpoint of Google's tools, which may change; it draws on the same weekly quota as Gemini chats.",
  );
  expect(fetch).not.toHaveBeenCalled();
});

it("says in words the person can act on why each engine cannot work", async () => {
  const { dictation } = service({ catalog: { voice: false, voiceAccounts: {} } });
  const { engines, cleanup, defaultCleanup } = await dictation.engines();
  const by = Object.fromEntries(engines.map((e) => [e.engine, e]));
  expect(by.codex!.reason).toMatch(/Codex signed in with ChatGPT/);
  expect(by.claude!.reason).toMatch(/an API key is not enough/);
  expect(by.grok!.reason).toMatch(/grok login/);
  expect(by.meta!.reason).toMatch(/Muse Code is not installed/);
  expect(by.gemini!.reason).toMatch(/sign in under Settings › Providers › Antigravity/);
  expect(engines.every((e) => !e.available)).toBe(true);
  expect(cleanup).toEqual([]);
  expect(defaultCleanup).toBeUndefined();
});

it("keeps the cleanup off by default, and old voice.json files read as ChatGPT without cleanup", () => {
  const before = voiceSettingsSchema.parse({ voice: "sol", language: "it" });
  expect(before.dictation).toEqual({ engine: "codex", language: "auto", cleanup: { enabled: false, level: "medium", afterSend: "review" } });
  // A voice.json written before the choice existed reads as «Review first».
  const chosen = voiceSettingsSchema.parse({ dictation: { engine: "grok", cleanup: { enabled: true, level: "strong", provider: "claude" } } });
  expect(chosen.dictation).toEqual({ engine: "grok", language: "auto", cleanup: { enabled: true, level: "strong", provider: "claude", afterSend: "review" } });
  expect(voiceSettingsSchema.parse({ dictation: { cleanup: { enabled: true, level: "light", afterSend: "send" } } }).dictation.cleanup.afterSend).toBe("send");
  expect(() => voiceSettingsSchema.parse({ dictation: { cleanup: { afterSend: "later" } } })).toThrow();
  expect(() => voiceSettingsSchema.parse({ dictation: { engine: "siri" } })).toThrow();
});

it("cleans as Settings say, readying the named cleaner with the level's instructions", async () => {
  const prepare = vi.fn(),
    clean = vi.fn(async () => ({ output: "Apri package.json", model: "m" }));
  const settings = voiceSettingsSchema.parse({ dictation: { engine: "codex", cleanup: { enabled: true, level: "light", provider: "claude", model: "haiku" } } });
  const dictation = new DictationService({
    ...({} as DictationDependencies),
    settings: async () => settings,
    cleaners: [{ provider: "claude", status: async () => ({ engine: "claude", available: true }), clean, prepare }],
  });
  await dictation.prepare();
  expect(prepare).toHaveBeenCalledWith({ system: (await import("./prompts")).cleanupInstructions("light"), model: "haiku" });
  await expect(dictation.clean("ehm apri package.json")).resolves.toMatchObject({ text: "Apri package.json", cleaned: true, provider: "claude", level: "light" });
});

it("says an engine's unexpected failure in Italian, with the engine named", async () => {
  vi.mocked(codexTranscribe).mockRejectedValueOnce(new TypeError("fetch failed"));
  const { dictation } = service();
  const failure = await dictation.transcribe(clip(), {}).catch((e) => e);
  expect(failure).toMatchObject({ engine: "codex", failure: "failed" });
  expect(failure.message).toBe("ChatGPT non ha trascritto.");
});
