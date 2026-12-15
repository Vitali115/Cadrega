import type { DictationAuth } from "../../../providers/src/voice-auth";
import type { Clip } from "./audio";
import { DictationError, cancelled } from "./errors";

/**
 * xAI's public speech-to-text (https://docs.x.ai/developers/model-capabilities/audio/speech-to-text),
 * with the Grok CLI's own login: the Grok CLI's `/voice` sends the same bearer
 * to the same host (its voice/auth.rs). One upload per clip; the streaming
 * route exists too, but a finished clip gains nothing from it.
 */
export const GROK_STT_URL = "https://api.x.ai/v1/stt";

export interface GrokOptions {
  clip: Clip;
  language: string;
  auth: () => Promise<(DictationAuth & { kind: "login" | "apiKey" }) | null>;
  /** Asks the Grok CLI to renew its login (it writes its own file); then `auth` reads it again. */
  refresh: () => Promise<void>;
  signal?: AbortSignal;
}

export async function transcribeGrok(options: GrokOptions): Promise<string> {
  const deadline = AbortSignal.timeout(Math.round(30_000 + options.clip.seconds * 500));
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const post = async (token: string) => {
    const form = new FormData();
    if (options.language !== "auto") form.append("language", options.language);
    // The file goes last, as the API asks.
    form.append("file", new Blob([new Uint8Array(options.clip.wav)], { type: "audio/wav" }), "voice.wav");
    return fetch(GROK_STT_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      redirect: "error",
      signal,
    }).catch(() => {
      throw cancelled(signal, "grok") ?? new DictationError("Non riesco a raggiungere xAI.", "grok", "network");
    });
  };
  const signIn = async (renew: boolean) => {
    if (renew) await options.refresh().catch(() => {});
    const auth = await options.auth();
    if (!auth) throw new DictationError("Grok non ha un accesso: esegui «grok login» o accedi a Grok in Impostazioni › Provider.", "grok", "signedOut");
    return auth;
  };
  let auth = await signIn(false);
  if (auth.expiresAt !== undefined && auth.expiresAt <= Date.now() + 30_000) auth = await signIn(true);
  if (auth.expiresAt !== undefined && auth.expiresAt <= Date.now())
    throw new DictationError("L'accesso a Grok è scaduto e la CLI di Grok non l'ha rinnovato: esegui «grok login».", "grok", "expired");
  let response = await post(auth.token);
  if (response.status === 401 && auth.kind === "login") {
    await response.body?.cancel();
    response = await post((await signIn(true)).token);
  }
  // The page gets our own sentence and the status, never the provider's words:
  // they can carry a token, whole or encoded.
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403)
      throw new DictationError(`Grok ha rifiutato l'accesso (${response.status}).`, "grok", "rejected");
    if (response.status === 429) throw new DictationError("xAI: troppe richieste o credito esaurito, riprova tra poco.", "grok", "rejected");
    throw new DictationError(`La trascrizione di Grok non è riuscita (${response.status}).`, "grok", "failed");
  }
  const data = (await response.json().catch(() => null)) as { text?: unknown } | null;
  if (typeof data?.text !== "string") throw new DictationError("Risposta non leggibile da Grok.", "grok", "failed");
  return data.text.trim();
}
