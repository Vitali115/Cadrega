import { AntigravityLoginRotated, type DictationAuth } from "../../../providers/src/voice-auth";
import type { Clip } from "./audio";
import { DictationError, cancelled } from "./errors";

/**
 * Gemini, with Cadrega's own Antigravity (Google) login, through the endpoint
 * the Antigravity runtime itself calls: Code Assist's `v1internal`, an INTERNAL
 * Google API (found in the runtime 1.4.4's own source, probed 15 November
 * 2026). Gemini models take audio as input, so a clip goes inline with an
 * instruction to write down what was said. It draws on the same weekly
 * Antigravity quota as the person's Gemini turns (about 0.02% a clip, measured).
 */
const CODE_ASSIST = "https://cloudcode-pa.googleapis.com";
const CODE_ASSIST_DAILY = "https://daily-cloudcode-pa.googleapis.com";
const USER_AGENT = "antigravity/acp/1.4.4 (aidev_client; os_type=darwin; arch=arm64; host_path=cadrega-3/0.1.0; proxy_client=antigravity/sdk)";
/**
 * Flash at its low thinking level: Flash Lite was faster but wrote «pacchi e
 * sone» for package.json and «PNN» for pnpm in the probe; this one wrote both
 * right, in 4–7 s for 5–8 s of speech.
 */
export const GEMINI_DICTATION_MODEL = "gemini-3.8-flash-low";

/**
 * On since the conductor's word (15 November 2026): asking Google for a
 * short-lived access token with Antigravity's saved login, in memory only, as
 * the ACP runtime does at every start (voice-auth.ts says on which conditions).
 */
export const GEMINI_DICTATION_ENABLED = true;
export const GEMINI_HELD_BACK = "Gemini non è attivo per la dettatura in questa versione.";

/**
 * Why Gemini stopped, as our own sentence: the provider's value is never shown
 * (an unknown one reads «Risposta non valida da Gemini»).
 */
const FINISHED = new Map([
  ["MAX_TOKENS", "Gemini ha interrotto la trascrizione a metà."],
  ["SAFETY", "Gemini ha rifiutato di trascrivere questo audio."],
  ["RECITATION", "Gemini ha rifiutato di trascrivere questo audio."],
  ["BLOCKLIST", "Gemini ha rifiutato di trascrivere questo audio."],
  ["PROHIBITED_CONTENT", "Gemini ha rifiutato di trascrivere questo audio."],
  ["SPII", "Gemini ha rifiutato di trascrivere questo audio."],
  ["LANGUAGE", "Gemini non ha riconosciuto la lingua dell'audio."],
]);

const LANGUAGES: Record<string, string> = { it: "italiano", en: "inglese", es: "spagnolo", fr: "francese", de: "tedesco", pt: "portoghese" };

const instruction = (language: string) =>
  `Trascrivi parola per parola quello che si dice in questo audio${LANGUAGES[language] ? `, in ${LANGUAGES[language]}` : ", nella lingua in cui è detto"}. Chi parla detta a un agente di programmazione: scrivi nomi di file, percorsi, comandi, opzioni e parole tecniche inglesi come si scrivono (package.json, pnpm test --filter core, pull request). Non correggere, non riassumere, non tradurre, non rispondere. Restituisci solo il testo detto, senza virgolette né commenti; se non si dice niente, restituisci una riga vuota.`;

/** Where the login's project and endpoint are, asked once an hour. */
const places = new Map<string, { endpoint: string; project: string; at: number }>();

export interface GeminiOptions {
  clip: Clip;
  language: string;
  /** The access token; the signal stops the request to Google for it when the person cancels. */
  auth: (signal?: AbortSignal) => Promise<(DictationAuth & { project?: string }) | null>;
  /** Forgets the access token in memory, so the next `auth` asks Google again. */
  forget: () => void;
  signal?: AbortSignal;
  fetcher?: typeof fetch;
}

async function place(token: string, project: string | undefined, fetcher: typeof fetch, signal: AbortSignal) {
  const known = places.get(project ?? "");
  if (known && Date.now() - known.at < 3_600_000) return known;
  const response = await fetcher(`${CODE_ASSIST}/v1internal:loadCodeAssist`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": USER_AGENT },
    body: JSON.stringify({ metadata: { ideType: "ANTIGRAVITY" } }),
    redirect: "error",
    signal,
  });
  const data = (await response.json().catch(() => null)) as {
    cloudaicompanionProject?: string | { id?: string };
    paidTier?: { usesGcpTos?: boolean };
  } | null;
  if (!response.ok) return { status: response.status } as const;
  const found = typeof data?.cloudaicompanionProject === "string" ? data.cloudaicompanionProject : data?.cloudaicompanionProject?.id;
  // As the runtime chooses: a Google Cloud plan on the main host, a personal login on the daily one.
  const value = { endpoint: data?.paidTier?.usesGcpTos ? CODE_ASSIST : CODE_ASSIST_DAILY, project: found ?? project ?? "", at: Date.now() };
  if (!value.project) return { status: 0 } as const;
  places.set(project ?? "", value);
  return value;
}

export async function transcribeGemini(options: GeminiOptions & { enabled?: boolean }): Promise<string> {
  if (!(options.enabled ?? GEMINI_DICTATION_ENABLED)) throw new DictationError(GEMINI_HELD_BACK, "gemini", "unavailable");
  const fetcher = options.fetcher ?? fetch;
  const deadline = AbortSignal.timeout(Math.round(30_000 + options.clip.seconds * 1000));
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const fail = (error: unknown): never => {
    if (error instanceof DictationError) throw error;
    if (error instanceof AntigravityLoginRotated) throw new DictationError(error.message, "gemini", "expired");
    throw cancelled(signal, "gemini") ?? new DictationError("Non riesco a raggiungere Google.", "gemini", "network");
  };
  for (let attempt = 0; ; attempt++) {
    const auth = await options.auth(signal).catch(fail);
    if (!auth)
      throw new DictationError("Gemini non ha un accesso: accedi ad Antigravity con Google in Impostazioni › Provider.", "gemini", "signedOut");
    const where = await place(auth.token, auth.project, fetcher, signal).catch(fail);
    if (!("endpoint" in where)) {
      if (attempt === 0 && (where.status === 401 || where.status === 403)) {
        options.forget();
        continue;
      }
      throw new DictationError(`Google non ha riconosciuto l'accesso di Antigravity (${where.status || "nessun progetto"}).`, "gemini", "rejected");
    }
    const response = await fetcher(`${where.endpoint}/v1internal:generateContent`, {
      method: "POST",
      headers: { Authorization: `Bearer ${auth.token}`, "Content-Type": "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify({
        project: where.project,
        model: GEMINI_DICTATION_MODEL,
        request: {
          contents: [
            {
              role: "user",
              parts: [{ text: instruction(options.language) }, { inlineData: { mimeType: "audio/wav", data: options.clip.wav.toString("base64") } }],
            },
          ],
          // Its thinking counts against this: 415 thinking tokens for 8 s of speech in the probe,
          // and a budget sized for the words alone cut a transcript in half (15 November 2026).
          generationConfig: { temperature: 0, maxOutputTokens: Math.round(4096 + options.clip.seconds * 40) },
        },
      }),
      redirect: "error",
      signal,
    }).catch(fail);
    if ((response.status === 401 || response.status === 403) && attempt === 0) {
      await response.body?.cancel();
      options.forget();
      continue;
    }
    // The page gets our own sentence and the status, never the provider's words:
    // a token can come back in them, even escaped in its JSON.
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429)
        throw new DictationError("Gemini: la quota settimanale di Antigravity è esaurita o ci sono troppe richieste.", "gemini", "rejected");
      throw new DictationError(`La trascrizione di Gemini non è riuscita (${response.status}).`, "gemini", response.status === 401 || response.status === 403 ? "rejected" : "failed");
    }
    const data = (await response.json().catch(() => null)) as {
      response?: { candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> };
    } | null;
    const candidate = data?.response?.candidates?.[0],
      parts = candidate?.content?.parts;
    if (!parts) throw new DictationError("Risposta non leggibile da Gemini.", "gemini", "failed");
    // Half a transcript is not one: what was said must arrive whole or not at all.
    if (candidate?.finishReason && candidate.finishReason !== "STOP")
      throw new DictationError(FINISHED.get(candidate.finishReason) ?? "Risposta non valida da Gemini.", "gemini", "failed");
    return parts
      .filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("")
      .trim();
  }
}
