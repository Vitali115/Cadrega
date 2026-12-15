import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  antigravityDictationAuth,
  antigravityTokenFile,
  CHATGPT_TRANSCRIBE_URL,
  claudeCredentialsService,
  claudeDictationAuth,
  grokDictationAuth,
  museAccount,
  readVoiceAuth,
  type LoginReaders,
} from "./voice-auth";

const status = (result: object) => {
  const calls: unknown[][] = [];
  return {
    calls,
    request: async <T>(...args: unknown[]) => {
      calls.push(args);
      return result as T;
    },
  };
};

it("reads the ChatGPT token Codex holds, with the constant URL Codex omits", async () => {
  const rpc = status({
    authMethod: "chatgpt",
    authToken: "jwt",
    transcriptionUrl: null,
    requiresOpenaiAuth: true,
  });
  await expect(readVoiceAuth(rpc)).resolves.toEqual({
    token: "jwt",
    transcriptionUrl: CHATGPT_TRANSCRIBE_URL,
  });
  expect(rpc.calls).toEqual([
    ["getAuthStatus", { includeToken: true, refreshToken: false }],
  ]);
  await readVoiceAuth(rpc, true);
  expect(rpc.calls[1]).toEqual([
    "getAuthStatus",
    { includeToken: true, refreshToken: true },
  ]);
});

it("tolerates a reported URL, but only on chatgpt.com", async () => {
  const url = "https://chatgpt.com/backend-api/v2/transcribe";
  expect(
    await readVoiceAuth(
      status({
        authMethod: "chatgptAuthTokens",
        authToken: "t",
        transcriptionUrl: url,
      }),
    ),
  ).toEqual({ token: "t", transcriptionUrl: url });
  for (const elsewhere of [
    "https://example.com/transcribe",
    "http://chatgpt.com/backend-api/transcribe",
    "not a url",
  ])
    expect(
      await readVoiceAuth(
        status({
          authMethod: "chatgpt",
          authToken: "t",
          transcriptionUrl: elsewhere,
        }),
      ),
    ).toEqual({ token: "t", transcriptionUrl: CHATGPT_TRANSCRIBE_URL });
});

it("offers no session for an API key or a signed-out Codex", async () => {
  expect(
    await readVoiceAuth(status({ authMethod: "apikey", authToken: "sk-x" })),
  ).toBeNull();
  expect(
    await readVoiceAuth(status({ authMethod: null, authToken: null })),
  ).toBeNull();
  expect(await readVoiceAuth(status({ authMethod: "chatgpt" }))).toBeNull();
});

/* ------------------------------------------------------------- dictation */

const readers = (keychain: Record<string, string>, files: Record<string, string> = {}): LoginReaders & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    keychain: async (service) => (asked.push(service), keychain[service] ?? null),
    file: async (path) => files[path] ?? null,
  };
};

it("names a Claude configuration folder's Keychain item as Claude Code does", () => {
  expect(claudeCredentialsService()).toBe("Claude Code-credentials");
  const dir = "/Users/x/.cadrega/claude-accounts/abc/7ad8849d";
  expect(claudeCredentialsService(dir)).toBe(`Claude Code-credentials-${createHash("sha256").update(dir).digest("hex").slice(0, 8)}`);
});

it("reads a profile's Claude.ai token, and calls an emptied sign-in signed out", async () => {
  const dir = "/profiles/a",
    service = claudeCredentialsService(dir);
  await expect(
    claudeDictationAuth(dir, {}, readers({ [service]: JSON.stringify({ claudeAiOauth: { accessToken: "tok", expiresAt: 42 } }) })),
  ).resolves.toEqual({ token: "tok", expiresAt: 42 });
  await expect(claudeDictationAuth(undefined, {}, readers({ "Claude Code-credentials": JSON.stringify({ claudeAiOauth: { accessToken: "" } }) }))).resolves.toBeNull();
  // CLAUDE_CONFIG_DIR picks the system profile's folder, as it does for the CLI.
  const r = readers({});
  await claudeDictationAuth(undefined, { CLAUDE_CONFIG_DIR: dir }, r);
  expect(r.asked[0]).toBe(service);
  // Without a Keychain, the folder's own file.
  await expect(
    claudeDictationAuth(dir, {}, readers({}, { [`${dir}/.credentials.json`]: JSON.stringify({ claudeAiOauth: { accessToken: "file" } }) })),
  ).resolves.toEqual({ token: "file" });
});

it("reads the Grok login as the CLI keeps it, an XAI_API_KEY first", async () => {
  const exp = Math.floor(Date.now() / 1000) + 3600,
    jwt = `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;
  const home = "/g";
  const auth = JSON.stringify({ "https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828": { key: jwt, auth_mode: "oidc" } });
  await expect(grokDictationAuth({ GROK_HOME: home }, readers({}, { "/g/auth.json": auth }))).resolves.toEqual({ token: jwt, expiresAt: exp * 1000, kind: "login" });
  await expect(grokDictationAuth({ GROK_HOME: home, XAI_API_KEY: "xai-key" }, readers({}, { "/g/auth.json": auth }))).resolves.toEqual({ token: "xai-key", kind: "apiKey" });
  await expect(
    grokDictationAuth({ GROK_HOME: home }, readers({}, { "/g/auth.json": JSON.stringify({ "https://accounts.x.ai/sign-in": { key: "k", auth_mode: "api_key" } }) })),
  ).resolves.toBeNull();
  await expect(grokDictationAuth({ GROK_HOME: home }, readers({}))).resolves.toBeNull();
});

it("tells from Muse Code's file whether it is signed in and subscribed", async () => {
  const env = { XDG_CONFIG_HOME: "/c" };
  await expect(museAccount(env, readers({}, { "/c/muse/auth.json": JSON.stringify({ providers: { meta: { subs_active: false } } }) }))).resolves.toEqual({
    signedIn: true,
    subscription: false,
  });
  await expect(museAccount(env, readers({}, { "/c/muse/auth.json": JSON.stringify({ providers: {} }) }))).resolves.toEqual({ signedIn: false });
  await expect(museAccount(env, readers({}))).resolves.toEqual({ signedIn: false });
});

it("uses agy acp's own access token while it has a minute left, never refreshing or reading the retired file", async () => {
  const read: string[] = [];
  const stored = (expiry: string | undefined, access: unknown = "fake-cli-access") =>
    ({
      keychain: async () => null,
      file: async (path: string) => {
        read.push(path);
        return JSON.stringify({
          token: { access_token: access, token_type: "Bearer", refresh_token: "fake-cli-refresh", ...(expiry ? { expiry } : {}) },
          auth_method: "consumer",
        });
      },
    }) satisfies LoginReaders;
  const network = async () => {
    throw new Error("the CLI's client is its own: Cadrega never asks Google for a token");
  };
  const fresh = new Date(Date.now() + 30 * 60_000).toISOString();
  expect(antigravityTokenFile("/profile")).toBe("/profile/antigravity-acp/antigravity-oauth-token");
  expect(await antigravityDictationAuth("/profile", stored(fresh), network)).toEqual({
    token: "fake-cli-access",
    expiresAt: Date.parse(fresh),
  });
  expect(read).toEqual(["/profile/antigravity-acp/antigravity-oauth-token"]);
  // Expired, about to expire, undated or empty: no sign-in until the CLI renews it.
  for (const [expiry, access] of [
    [new Date(Date.now() - 1000).toISOString(), "fake-cli-access"],
    [new Date(Date.now() + 30_000).toISOString(), "fake-cli-access"],
    [undefined, "fake-cli-access"],
    ["not a date", "fake-cli-access"],
    [fresh, ""],
    [fresh, 42],
  ] as const)
    expect(await antigravityDictationAuth("/profile", stored(expiry, access), network)).toBeNull();
});
