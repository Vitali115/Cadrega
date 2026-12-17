import { codexBinary } from "./provider-binary";
import { own } from "../../shared/src/processes";
import { personEnvironment } from "../../shared/src/person-environment";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { antigravityTokenPath } from "./antigravity-runtime";
import { codexArgs, codexEnvironment, verifyCodexIdentity, type CodexLaunch } from "./codex-instance";
import { JsonRpcProcess } from "./json-rpc";

/** Codex 0.153 reports no transcription URL, so this is the one in use. */
export const CHATGPT_TRANSCRIBE_URL =
  "https://chatgpt.com/backend-api/transcribe";
export interface VoiceAuth {
  token: string;
  transcriptionUrl: string;
}


/**
 * The ChatGPT session of an initialized app-server, or null when Codex is signed
 * in some other way. A reported URL is used only on the constant's origin: the
 * token is a bearer credential and must not go anywhere else.
 */
export async function readVoiceAuth(
  rpc: Pick<JsonRpcProcess, "request">,
  refresh = false,
): Promise<VoiceAuth | null> {
  const status: {
    authMethod?: string | null;
    authToken?: string | null;
    transcriptionUrl?: string | null;
  } = await rpc.request("getAuthStatus", {
    includeToken: true,
    refreshToken: refresh,
  });
  const reported = status.transcriptionUrl
    ? URL.parse(status.transcriptionUrl)
    : null;
  const value =
    (status.authMethod === "chatgpt" ||
      status.authMethod === "chatgptAuthTokens") &&
    status.authToken
      ? {
          token: status.authToken,
          transcriptionUrl:
            reported?.origin === new URL(CHATGPT_TRANSCRIBE_URL).origin
              ? reported.href
              : CHATGPT_TRANSCRIBE_URL,
        }
      : null;
  return value;
}

/** For the core only: the token authorizes one upload and never reaches a client. */
export async function codexVoiceAuth(
  cwd: string,
  refresh = false,
  launch?: CodexLaunch,
  signal?: AbortSignal,
): Promise<VoiceAuth | null> {
  signal?.throwIfAborted();
  const rpc = new JsonRpcProcess(
    codexBinary(),
    ["app-server", ...codexArgs(launch)],
    cwd,
    codexEnvironment(launch),
  );
  // A cancel ends the app-server now, not when its answer would have come.
  let stop: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    stop = () => {
      void rpc.dispose();
      reject(signal?.reason ?? new Error("Annullata."));
    };
    signal?.addEventListener("abort", stop, { once: true });
  });
  cancelled.catch(() => {});
  try {
    const work = (async () => {
      await rpc.request("initialize", {
        clientInfo: { name: "cadrega_3_voice", version: "0.1.0" },
      });
      rpc.send({ method: "initialized" });
      await verifyCodexIdentity(rpc, launch);
      return await readVoiceAuth(rpc, refresh);
    })();
    work.catch(() => {});
    return await Promise.race([work, cancelled]);
  } finally {
    signal?.removeEventListener("abort", stop);
    await rpc.dispose();
  }
}

/* ------------------------------------------------------------------ dictation
 * The logins the other dictation engines use, read as each provider's own CLI
 * stores them. Cadrega never writes, refreshes or copies them: an expired token
 * is renewed by asking that CLI to do something that needs it, then read again.
 * The tokens live in memory for one request and go only to their own host.
 */

/** A bearer credential and, when the provider says, when it stops working (ms). */
export interface DictationAuth {
  token: string;
  expiresAt?: number;
}

/** What `security` and the file system give the readers below; tests replace them. */
export interface LoginReaders {
  keychain(service: string, account?: string): Promise<string | null>;
  file(path: string): Promise<string | null>;
}
/**
 * Whether the macOS Keychain is asked at all: on macOS only (`/usr/bin/security`), and never in a
 * check's core. Elsewhere (Windows, Linux) the keychain reads as empty, nothing is started, and the
 * readers go on to the file each CLI keeps there (Claude Code's `.credentials.json`).
 */
export function keychainReadable(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  return env.CADREGA_CHECK_CORE !== "1" && platform === "darwin";
}
export const loginReaders: LoginReaders = {
  keychain: (service, account) =>
    new Promise((resolve) => {
      if (!keychainReadable()) return resolve(null);
      const args = ["find-generic-password", ...(account ? ["-a", account] : []), "-s", service, "-w"];
      own("system keychain").execFile("/usr/bin/security", args, { timeout: 8_000, maxBuffer: 64 * 1024 }, (error, stdout) =>
        resolve(error ? null : stdout.trim() || null),
      );
    }),
  file: (path) => process.env.CADREGA_CHECK_CORE === "1" ? Promise.resolve(null) : readFile(path, "utf8").catch(() => null),
};

/**
 * Where Claude Code keeps a configuration folder's Claude.ai sign-in: on macOS,
 * a Keychain item named after the folder (`Claude Code-credentials` for the
 * system's own, `Claude Code-credentials-<first 8 hex of sha256(folder)>` for
 * one chosen with CLAUDE_CONFIG_DIR, as Cadrega's managed profiles are; checked
 * against the items on this Mac on 15 November 2026); elsewhere a
 * `.credentials.json` in the folder.
 */
export function claudeCredentialsService(configDir?: string) {
  return configDir
    ? `Claude Code-credentials-${createHash("sha256").update(configDir.normalize("NFC")).digest("hex").slice(0, 8)}`
    : "Claude Code-credentials";
}

/**
 * The Claude.ai OAuth access token of one Claude configuration folder (none:
 * the system's, or the one CLAUDE_CONFIG_DIR names in `env`), or null when it
 * has none (signed out, or a profile that runs on an API key: Claude Code's
 * dictation needs the Claude.ai login, a key does not open it).
 */
export async function claudeDictationAuth(
  configDir: string | undefined,
  env: NodeJS.ProcessEnv = personEnvironment(),
  readers: LoginReaders = loginReaders,
): Promise<DictationAuth | null> {
  const dir = configDir ?? (env.CLAUDE_CONFIG_DIR?.trim() || undefined);
  const service = claudeCredentialsService(dir);
  const raw =
    (await readers.keychain(service, userInfo().username)) ??
    (await readers.keychain(service)) ??
    (await readers.file(join(dir ?? join(homedir(), ".claude"), ".credentials.json")));
  if (!raw) return null;
  try {
    const oauth = (JSON.parse(raw) as { claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown } }).claudeAiOauth;
    const token = typeof oauth?.accessToken === "string" ? oauth.accessToken.trim() : "";
    if (!token) return null;
    return typeof oauth?.expiresAt === "number" ? { token, expiresAt: oauth.expiresAt } : { token };
  } catch {
    return null;
  }
}

export const GROK_LOGIN_KEYS = ["https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828", "https://accounts.x.ai/sign-in"];

/** The Grok CLI's home, as the adapter and the usage reader find it. */
export const grokHome = (env: NodeJS.ProcessEnv = personEnvironment()) => env.GROK_HOME?.trim() || join(homedir(), ".grok");

function jwtExpiry(token: string): number | undefined {
  try {
    const exp = (JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The Grok CLI's xAI sign-in (`grok login`), read again for every request: the
 * CLI renews it, and a snapshot would 401 within hours. An `XAI_API_KEY` the
 * person set comes first, as the CLI itself does. `kind` tells the two apart,
 * since a key is billed to that key and the login to the person's xAI account.
 */
export async function grokDictationAuth(
  env: NodeJS.ProcessEnv = personEnvironment(),
  readers: LoginReaders = loginReaders,
): Promise<(DictationAuth & { kind: "login" | "apiKey" }) | null> {
  const key = env.XAI_API_KEY?.trim();
  if (key) return { token: key, kind: "apiKey" };
  const raw = env.GROK_AUTH?.trim() || (await readers.file(join(grokHome(env), "auth.json")));
  if (!raw) return null;
  try {
    const credentials = JSON.parse(raw) as Record<string, { key?: string; auth_mode?: string; oidc_issuer?: string }>;
    const credential =
      GROK_LOGIN_KEYS.map((k) => credentials[k]).find(Boolean) ??
      Object.values(credentials).find((c) => c?.oidc_issuer === "https://auth.x.ai");
    const token = credential?.auth_mode === "api_key" ? undefined : credential?.key?.trim();
    if (!token) return null;
    const expiresAt = jwtExpiry(token);
    return expiresAt === undefined ? { token, kind: "login" } : { token, expiresAt, kind: "login" };
  } catch {
    return null;
  }
}

/** Where Muse Code keeps its sign-in: `providers.meta` in its auth.json. */
export const museAuthFile = (env: NodeJS.ProcessEnv = personEnvironment()) =>
  join(env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"), "muse", "auth.json");

/**
 * Whether Muse Code is signed in to Meta, and whether that account has a
 * subscription (`subs_active`), from its file alone: the CLI holds the token.
 */
export async function museAccount(
  env: NodeJS.ProcessEnv = personEnvironment(),
  readers: LoginReaders = loginReaders,
): Promise<{ signedIn: boolean; subscription?: boolean }> {
  const raw = await readers.file(museAuthFile(env));
  if (!raw) return { signedIn: false };
  try {
    const meta = (JSON.parse(raw) as { providers?: { meta?: { subs_active?: unknown } } }).providers?.meta;
    if (!meta) return { signedIn: false };
    return typeof meta.subs_active === "boolean" ? { signedIn: true, subscription: meta.subs_active } : { signedIn: true };
  } catch {
    return { signedIn: false };
  }
}
export const museSignedIn = async (env: NodeJS.ProcessEnv = personEnvironment(), readers: LoginReaders = loginReaders) =>
  (await museAccount(env, readers)).signedIn;

/**
 * Cadrega's own Antigravity sign-in: the file `agy acp` keeps in the account's
 * profile with file storage forced (antigravity-runtime.ts `antigravityTokenPath`),
 * `{ token: { access_token, token_type, refresh_token, expiry }, auth_method }`.
 * Its OAuth client lives inside the CLI, not in the file, so Cadrega never
 * refreshes it: the access token is used while it has more than a minute left,
 * and the CLI renews it (and rewrites the file) whenever it runs for this
 * account; an expired one reads as no sign-in until then. The file is never written.
 *
 * A file that names its own installed-app client (`client_id` and
 * `refresh_token`, as the retired runtime's `acp_token.json` did) is still
 * exchanged with Google as before, in memory only: kept until it expires (one
 * per hour, not one per clip), never logged or saved. Google did not rotate the
 * refresh token when asked (15 November 2026); if it ever answers with a new one,
 * that one is not used nor kept, Gemini stops for this session, and the person
 * is told to let Antigravity renew its own login: never left half-rotated.
 */
export const antigravityTokenFile = (profileDir: string) => antigravityTokenPath(profileDir);

interface GoogleLogin {
  client_id?: string;
  client_secret?: string;
  refresh_token?: string;
  token_uri?: string;
  project_id?: string;
  /** `agy acp`'s own form: an oauth2.Token under `token`. */
  token?: { access_token?: unknown; expiry?: unknown };
}

/** The CLI's access token while it still has a minute; nothing is asked of Google here. */
function cliAccess(login: GoogleLogin): { token: string; expiresAt: number } | null {
  const access = login.token?.access_token;
  const expiry = login.token?.expiry;
  if (typeof access !== "string" || !access.trim() || typeof expiry !== "string") return null;
  const expiresAt = Date.parse(expiry);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now() + 60_000) return null;
  return { token: access.trim(), expiresAt };
}
const googleTokens = new Map<string, { token: string; expiresAt: number; project?: string }>();
/** The exchange in flight for each login, shared by every clip that needs it, with who still waits. */
const googleFlights = new Map<string, { result: Promise<{ token: string; expiresAt: number } | null>; controller: AbortController; waiting: number }>();
let googleRotated = false;

/** Google answered with a new refresh token: Antigravity must renew its own login. */
export class AntigravityLoginRotated extends Error {
  constructor() {
    super("L'accesso di Antigravity va rinnovato da Antigravity stesso: apri una volta una chat con Gemini, poi riprova la dettatura.");
  }
}
/** Whether Gemini stopped for this session because Google rotated the login. */
export const antigravityLoginRotated = () => googleRotated;

export async function antigravityDictationAuth(
  profileDir: string,
  readers: LoginReaders = loginReaders,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<(DictationAuth & { project?: string }) | null> {
  if (googleRotated) throw new AntigravityLoginRotated();
  signal?.throwIfAborted();
  const raw = await readers.file(antigravityTokenFile(profileDir));
  // Checked again after the read: another clip may have seen a rotation meanwhile,
  // and the old refresh token must not be sent after that; nor anything once cancelled.
  if (googleRotated) throw new AntigravityLoginRotated();
  signal?.throwIfAborted();
  if (!raw) return null;
  let login: GoogleLogin;
  try {
    login = JSON.parse(raw) as GoogleLogin;
  } catch {
    return null;
  }
  if (!login || typeof login !== "object") return null;
  if (login.token !== undefined) return cliAccess(login);
  if (!login.refresh_token || !login.client_id) return null;
  const key = createHash("sha256").update(login.refresh_token).digest("hex");
  const project = login.project_id ? { project: login.project_id } : {};
  const cached = googleTokens.get(key);
  if (cached && cached.expiresAt > Date.now() + 60_000) return { ...cached, ...project };
  // One exchange at a time for a login: clips that need a token together share it.
  let flight = googleFlights.get(key);
  if (!flight) {
    const controller = new AbortController();
    const result = exchange(login as Required<Pick<GoogleLogin, "client_id" | "refresh_token">> & GoogleLogin, fetcher, controller.signal);
    flight = { result, controller, waiting: 0 };
    const own = flight;
    googleFlights.set(key, own);
    result.then(
      (value) => {
        if (googleFlights.get(key) === own) googleFlights.delete(key);
        if (value && !googleRotated) googleTokens.set(key, value);
      },
      () => googleFlights.get(key) === own && googleFlights.delete(key),
    );
  }
  const shared = flight;
  shared.waiting++;
  // A cancel stops this caller at once; the request itself stops when nobody waits for it.
  let left = false,
    leave: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    leave = () => {
      if (left) return;
      left = true;
      if (--shared.waiting === 0) shared.controller.abort();
      reject(signal?.reason ?? new Error("Annullata."));
    };
    signal?.addEventListener("abort", leave, { once: true });
    if (signal?.aborted) leave();
  });
  cancelled.catch(() => {});
  try {
    const value = await Promise.race([shared.result, cancelled]);
    // A rotation seen by any exchange refuses every token, this one included.
    if (googleRotated) throw new AntigravityLoginRotated();
    return value && { ...value, ...project };
  } finally {
    signal?.removeEventListener("abort", leave);
    if (!left) {
      left = true;
      shared.waiting--;
    }
  }
}

/** The one request to Google for an access token; nothing of it is written anywhere. */
async function exchange(
  login: { client_id: string; refresh_token: string; client_secret?: string; token_uri?: string },
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<{ token: string; expiresAt: number } | null> {
  // Google's token endpoint over TLS only: a file that names another host, or
  // plain HTTP, is not followed, the refresh token and the secret would travel with it.
  const named = login.token_uri ? URL.parse(login.token_uri) : null;
  const uri = named?.protocol === "https:" && named.host === "oauth2.googleapis.com" ? named.href : "https://oauth2.googleapis.com/token";
  const response = await fetcher(uri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: login.client_id,
      client_secret: login.client_secret ?? "",
      refresh_token: login.refresh_token,
    }).toString(),
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  const data = (await response.json().catch(() => null)) as { access_token?: string; expires_in?: number; refresh_token?: string } | null;
  if (data?.refresh_token && data.refresh_token !== login.refresh_token) {
    // Neither the new token nor the access token that came with it is used.
    googleRotated = true;
    googleTokens.clear();
    throw new AntigravityLoginRotated();
  }
  if (signal.aborted) throw signal.reason ?? new Error("Annullata.");
  if (!response.ok || !data?.access_token) return null;
  return { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
}

/** Forgets the access tokens asked of Google (a refused one is asked again). */
export function forgetGoogleTokens() {
  googleTokens.clear();
}
/** Tests only: back to a session where Google never rotated anything. */
export function resetGoogleSession() {
  googleTokens.clear();
  googleFlights.clear();
  googleRotated = false;
}
