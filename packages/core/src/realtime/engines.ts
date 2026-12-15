import { personEnvironment } from "../../../shared/src/person-environment";
import type { FrontDriver } from "./front";
import {
  XAI_DEFAULT_VOICE,
  XAI_REALTIME_URL,
  XAI_SAMPLE_RATE,
  grokLogin,
  listGrokVoices,
  mintGrokSecret,
  GrokLoginError,
  type GrokVoice,
} from "./grok";

/**
 * Said once beside Grok in Settings › Voice. xAI prices its voice API by the minute
 * and says nothing of a SuperGrok login; the session's own `usage` is all zeros
 * (measured 15 November 2026), so Cadrega cannot show what a call costs.
 */
const GROK_NOTE =
  "xAI's realtime voice, on your Grok sign-in: the audio goes from this Mac to xAI and back, talking directly with your chats and Bots. xAI prices its voice by the minute and does not say whether your subscription includes it; the session reports no usage.";

/** The voices xAI listed on 25 October 2026, for when the list cannot be read now. */
const descriptions: Record<string, string> = {
  altair: "Elegante e raffinata", ara: "Calda e amichevole", atlas: "Ferma e rassicurante",
  aurora: "Serena e stabile", carina: "Morbida ed empatica", castor: "Rilassata e autentica",
  celeste: "Premurosa e sicura", cosmo: "Vivace e curiosa", eve: "Energica e allegra",
  helios: "Briosa e versatile", helix: "Nitida e dinamica", iris: "Luminosa e spontanea",
  kepler: "Spiritosa e inventiva", leo: "Forte e sicura", liora: "Calma e centrata",
  lumen: "Calda ed eloquente", luna: "Gentile e paziente", lux: "Pacata e saggia",
  naksh: "Posata e riflessiva", orion: "Intensa e avvolgente", perseus: "Decisa e diretta",
  rex: "Autorevole e incisiva", rigel: "Chiara e misurata", sal: "Informale e cordiale",
  sirius: "Arguta e giocosa", ursa: "Amichevole e calda", zagan: "Profonda e drammatica",
  zenith: "Acuta e concentrata",
};
export const CODEX_VOICES = [
  ["juniper", "Vivace e aperta"], ["maple", "Calorosa e sincera"], ["spruce", "Pacata e diretta"],
  ["ember", "Sicura e ottimista"], ["vale", "Curiosa e brillante"], ["breeze", "Disinvolta e animata"],
  ["arbor", "Naturale e versatile"], ["sol", "Rilassata e attenta"], ["cove", "Composta e schietta"],
].map(([id, description]) => ({ id: id!, label: id![0]!.toUpperCase() + id!.slice(1), description }));
export const KNOWN_GROK_VOICES = (
  [
    ["eve", "Eve", "f"], ["ara", "Ara", "f"], ["aurora", "Aurora", "f"], ["carina", "Carina", "f"], ["celeste", "Celeste", "f"],
    ["iris", "Iris", "f"], ["liora", "Liora", "f"], ["luna", "Luna", "f"], ["ursa", "Ursa", "f"], ["altair", "Altair", "m"],
    ["atlas", "Atlas", "m"], ["castor", "Castor", "m"], ["cosmo", "Cosmo", "m"], ["helios", "Helios", "m"], ["helix", "Helix", "m"],
    ["kepler", "Kepler", "m"], ["leo", "Leo", "m"], ["lumen", "Lumen", "m"], ["lux", "Lux", "m"], ["naksh", "Naksh", "m"],
    ["orion", "Orion", "m"], ["perseus", "Perseus", "m"], ["rex", "Rex", "m"], ["rigel", "Rigel", "m"], ["sal", "Sal", "m"],
    ["sirius", "Sirius", "m"], ["zagan", "Zagan", "m"], ["zenith", "Zenith", "m"],
  ] as const
).map(([id, name, g]) => ({ id, label: `${name} · ${g === "f" ? "female" : "male"}`, description: descriptions[id], gender: g }));

/** xAI's realtime voice (grok-voice), opened by the renderer with a secret minted here. */
export function grokDriver(env: NodeJS.ProcessEnv = personEnvironment(), fetcher: typeof fetch = fetch): FrontDriver {
  let voices: GrokVoice[] | undefined;
  return {
    defaultVoice: XAI_DEFAULT_VOICE,
    sampleRate: XAI_SAMPLE_RATE,
    async status() {
      // A missing or expired login is the reason, in words the person can act on.
      await grokLogin(env);
      // A login xAI refuses (401/403) is «not available», with why; the built-in voices
      // stand in only when the list cannot be read for another reason.
      voices ??= await listGrokVoices(env, fetcher)
        .then((list) => (list.length ? list : undefined))
        .catch((error: Error) => {
          if (error instanceof GrokLoginError) throw error;
          return undefined;
        });
      return { available: true, voices: voices?.map(v => ({ ...KNOWN_GROK_VOICES.find(k => k.id === v.id.toLowerCase()), ...v })) ?? KNOWN_GROK_VOICES, note: GROK_NOTE };
    },
    async connect() {
      const secret = await mintGrokSecret(env, fetcher);
      return { url: XAI_REALTIME_URL, protocols: [`xai-client-secret.${secret.value}`], expiresAt: secret.expiresAt };
    },
    audio(language) {
      const format = { type: "audio/pcm", rate: XAI_SAMPLE_RATE };
      return {
        // The service's own turn detection (500 ms of silence, probed), with barge-in.
        turn_detection: { type: "server_vad" },
        audio: {
          input: { format, ...(language ? { transcription: { language_hint: language } } : {}) },
          output: { format },
        },
      };
    },
  };
}

/**
 * Gemini with the Antigravity login (15 November 2026, .test-data/voice-realtime-probe):
 * `agy` has a live voice of its own (gRPC StreamVoice on aicode.googleapis.com), but it is
 * bound to Antigravity's conversations and its tool calls go to Antigravity's own language
 * server, so it cannot stand in front of another agent. One try with an access token asked
 * for in memory from Cadrega's own Antigravity login (gemini-live-once.mjs): Google's public
 * Live API closed the socket, «Request had insufficient authentication scopes» (the login
 * has cloud-platform, userinfo.email and aicode, not the Gemini API's); aicode's Live-shaped
 * BidiGenerateContent answered PERMISSION_DENIED on its project, and has no voice settings
 * anyway (it serves dictation).
 */
export const GEMINI_UNAVAILABLE =
  "Gemini cannot be the voice yet: with Antigravity's sign-in Google refuses the live voice session (insufficient permissions), and Antigravity's own live voice works only inside Antigravity, on its own conversations.";

/**
 * Providers with a dictation but no voice that speaks back (checked 15 November 2026):
 * Claude Code's only voice endpoint is its speech-to-text stream; Muse Code's are all
 * speech-to-text. They are listed so Settings › Voice says why, not left out.
 */
export const NO_SPOKEN_VOICE: Record<string, string> = {
  claude: "Claude Code only dictates: its sign-in has no voice that speaks back.",
  meta: "Muse Code only transcribes: its sign-in has no voice that speaks back.",
};
