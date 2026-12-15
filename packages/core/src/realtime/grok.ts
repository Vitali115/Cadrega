import { personEnvironment } from "../../../shared/src/person-environment";
import { grokDictationAuth } from "../../../providers/src/voice-auth";

/**
 * xAI's realtime voice with the Grok CLI's own login (`grok login`, ~/.grok/auth.json).
 * The login is a long-lived bearer: it is read here, for each request, and sent only to
 * api.x.ai. What leaves the core is the short-lived client secret the service mints from
 * it, which opens one socket (probed 25 October and 15 November 2026: .test-data/voice-realtime).
 */
export const XAI_API = "https://api.x.ai/v1";
export const XAI_REALTIME_URL = "wss://api.x.ai/v1/realtime?model=grok-voice-latest";
/** What the session speaks both ways: 16-bit mono PCM at 24 kHz, the service's default. */
export const XAI_SAMPLE_RATE = 24_000;
/**
 * The secret only has to open the socket: a minute covers a slow microphone prompt.
 * A session outlives its secret (checked by scripts/smoke-voice-real.mjs).
 */
const SECRET_SECONDS = 60;
/** The voice a call starts with when Settings › Voice names none (the one probed in Italian). */
export const XAI_DEFAULT_VOICE = "eve";

export class GrokLoginError extends Error {}

/**
 * The saved Grok sign-in, through the one reader voice uses (the dictation's too:
 * providers/voice-auth.ts `grokDictationAuth`): an XAI_API_KEY first, else the Grok
 * CLI's auth.json read again for every request (the CLI renews it), an api_key entry
 * there ignored, nothing written or logged. On top, what a call needs: a login about to
 * expire is refused here, with what to do.
 */
export async function grokLogin(env: NodeJS.ProcessEnv = personEnvironment()): Promise<string> {
  const auth = await grokDictationAuth(env);
  if (!auth) throw new GrokLoginError("Sign in to Grok in Settings › Providers (or run «grok login» in Terminal).");
  if (auth.expiresAt !== undefined && auth.expiresAt <= Date.now() + 30_000)
    throw new GrokLoginError("The Grok sign-in has expired: it renews with the next turn of a Grok chat, or run «grok login».");
  return auth.token;
}

/** Our own sentence and the status: the provider's words never reach the page (they can carry a token). */
async function failure(response: Response, what: string) {
  await response.body?.cancel().catch(() => {});
  if (response.status === 401 || response.status === 403)
    return new GrokLoginError(`xAI refused the Grok sign-in for ${what} (${response.status}): sign in to Grok again.`);
  if (response.status === 429) return new Error(`xAI: too many requests for ${what}, try again shortly.`);
  return new Error(`xAI answered ${response.status} for ${what}.`);
}

/** A secret that opens one realtime socket for a short while. */
export async function mintGrokSecret(env: NodeJS.ProcessEnv = personEnvironment(), fetcher: typeof fetch = fetch) {
  const token = await grokLogin(env);
  const response = await fetcher(`${XAI_API}/realtime/client_secrets`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ expires_after: { seconds: SECRET_SECONDS } }),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {
    throw new Error("xAI cannot be reached.");
  });
  if (!response.ok) throw await failure(response, "the voice");
  const body = (await response.json().catch(() => null)) as { value?: unknown; expires_at?: unknown; client_secret?: { value?: unknown } } | null;
  const value = body?.value ?? body?.client_secret?.value;
  if (typeof value !== "string" || !value) throw new Error("xAI did not give the voice session's key.");
  const expires = typeof body?.expires_at === "number" ? body.expires_at * (body.expires_at < 1e12 ? 1000 : 1) : Date.now() + SECRET_SECONDS * 1000;
  return { value, expiresAt: expires };
}

export interface GrokVoice {
  id: string;
  label: string;
}
const GENDER: Record<string, string> = { female: "female", male: "male" };

/** The voices the service lists (GET /v1/tts/voices); it offers no samples of them. */
export async function listGrokVoices(env: NodeJS.ProcessEnv = personEnvironment(), fetcher: typeof fetch = fetch): Promise<GrokVoice[]> {
  const token = await grokLogin(env);
  const response = await fetcher(`${XAI_API}/tts/voices`, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw await failure(response, "the voice list");
  const body = (await response.json().catch(() => null)) as { voices?: Array<{ voice_id?: unknown; name?: unknown; gender?: unknown }> } | null;
  return (body?.voices ?? [])
    .filter((v): v is { voice_id: string; name?: unknown; gender?: unknown } => typeof v.voice_id === "string" && /^[\w.-]{1,80}$/.test(v.voice_id))
    .map((v) => {
      const name = typeof v.name === "string" && v.name.trim() ? v.name.trim().slice(0, 40) : v.voice_id;
      const gender = typeof v.gender === "string" ? GENDER[v.gender] : undefined;
      return { id: v.voice_id, label: gender ? `${name} · ${gender}` : name };
    });
}
