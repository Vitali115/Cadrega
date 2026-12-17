import type { Client } from "@cadrega/client";
import {
  REALTIME_VOICES,
  type DictationEngine,
  type DictationEngines,
  type ModelCatalog,
  type RealtimeEngine,
  type VersionedProvider,
  type VoiceEngineStatus,
  type VoiceSettings,
} from "@cadrega/contracts";
import { DEFAULT_VOICES } from "../voice/looks";
import { voiceSettings } from "../voice/settings";

/**
 * What the welcome knows of voice and dictation, from the same three places Settings › Voce reads:
 * the saved settings (`voice.settings.get`), who can speak (`voice.engines`; Codex's own voice is
 * the catalog's, a ChatGPT sign-in with voice) and who can transcribe (`dictation.engines`). Nothing
 * here is assumed from a provider's name: an engine is «ready» only when the core says it works on
 * this computer now. No DOM: the tests read it in Node.
 */

export const REALTIME: readonly RealtimeEngine[] = ["codex", "grok", "gemini"];
export const DICTATION: readonly DictationEngine[] = ["codex", "claude", "grok", "meta", "gemini"];
export const VOICE_ENGINE_NAMES: Record<RealtimeEngine, string> = { codex: "Codex", grok: "Grok", gemini: "Gemini" };
/** The provider each engine works with: the one whose sign-in turns it on. */
export const ENGINE_PROVIDER: Record<DictationEngine, VersionedProvider> = { codex: "codex", claude: "claude", grok: "grok", meta: "meta", gemini: "antigravity" };
/** The providers whose sign-in can bring a voice to talk with, and a dictation. */
export const VOICE_PROVIDERS: readonly VersionedProvider[] = ["codex", "grok"];
export const DICTATION_PROVIDERS: readonly VersionedProvider[] = ["codex", "claude", "grok", "meta", "antigravity"];

const title = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);

export interface VoiceChoice {
  engine: RealtimeEngine;
  /** The voice's id, and the name it is said by. */
  id: string;
  name: string;
}
export interface AudioFacts {
  /** The engines that can speak here now, each with the voices it offers. */
  voices: Array<{ engine: RealtimeEngine; voices: Array<{ id: string; name: string }> }>;
  /** Who speaks: the engine chosen in Settings when it works here, else the first that does; none when nobody can. */
  voice: VoiceChoice | null;
  /** Why the chosen engine cannot speak, in the core's own words, when it says them. */
  voiceWhy?: string;
  /** Whether the core has said who can speak (`voice.engines` read): until then nothing is concluded of the others. */
  voicesRead: boolean;
  /** The engines that can transcribe here now. */
  dictations: DictationEngine[];
  /** Who transcribes: the one chosen when it works, else the first that does. */
  dictation: DictationEngine | null;
  dictationWhy?: string;
  language: VoiceSettings["dictation"]["language"];
}

const voiceOf = (settings: VoiceSettings, engine: RealtimeEngine) => (engine === "codex" ? settings.voice : settings.realtime.voices[engine] || DEFAULT_VOICES[engine]);

export function audioFacts(settings: VoiceSettings, catalog: Pick<ModelCatalog, "voice" | "voiceAccounts">, realtime: VoiceEngineStatus[] | null, dictation: DictationEngines | null): AudioFacts {
  const codexVoice = !!catalog.voice || Object.values(catalog.voiceAccounts ?? {}).some(Boolean);
  const status = (engine: RealtimeEngine) => realtime?.find((e) => e.engine === engine);
  const voices = REALTIME.flatMap((engine): AudioFacts["voices"] => {
    if (engine === "codex") return codexVoice ? [{ engine, voices: REALTIME_VOICES.map((id) => ({ id, name: title(id) })) }] : [];
    const known = status(engine);
    if (!known?.available) return [];
    const listed = (known.voices ?? []).map((v) => ({ id: v.id, name: v.label || title(v.id) }));
    // An engine that works and lists no voice speaks with its own.
    return [{ engine, voices: listed.length ? listed : [{ id: voiceOf(settings, engine), name: title(voiceOf(settings, engine)) }] }];
  });
  const speaks = voices.find((v) => v.engine === settings.realtime.engine) ?? voices[0];
  let voice: VoiceChoice | null = null;
  if (speaks) {
    const wanted = voiceOf(settings, speaks.engine);
    const found = speaks.voices.find((v) => v.id === wanted) ?? speaks.voices[0]!;
    voice = { engine: speaks.engine, id: found.id, name: found.name };
  }
  const dictations = DICTATION.filter((engine) => dictation?.engines.find((e) => e.engine === engine)?.available);
  const transcribes = dictations.includes(settings.dictation.engine) ? settings.dictation.engine : (dictations[0] ?? null);
  return {
    voices,
    voice,
    voiceWhy: voice ? undefined : status(settings.realtime.engine)?.reason,
    voicesRead: realtime !== null,
    dictations,
    dictation: transcribes,
    dictationWhy: transcribes ? undefined : dictation?.engines.find((e) => e.engine === settings.dictation.engine)?.reason,
    language: settings.dictation.language,
  };
}

/** The engine and its voice, chosen together as Settings › Voce saves them: one write, so a call never starts on half of it. */
export function saveVoice(client: Client, engine: RealtimeEngine, id: string) {
  const store = voiceSettings(client),
    settings = store.state.get();
  return store.save(
    engine === "codex"
      ? { voice: id as VoiceSettings["voice"], realtime: { ...settings.realtime, engine } }
      : { realtime: { ...settings.realtime, engine, voices: { ...settings.realtime.voices, [engine]: id } } },
  );
}
export function saveDictation(client: Client, patch: Partial<Pick<VoiceSettings["dictation"], "engine" | "language">>) {
  const store = voiceSettings(client);
  return store.save({ dictation: { ...store.state.get().dictation, ...patch } });
}

/**
 * What the welcome shows is what works: where Settings still name an engine that cannot work on
 * this computer while another can, the one shown is written down, so the first call and the first
 * dictation start on it. Nothing is written where the chosen engine works, or nobody does.
 */
export async function adoptAudio(client: Client, facts: AudioFacts) {
  const settings = voiceSettings(client).state.get();
  // Before the core has said who can speak, an engine not listed is not one that cannot.
  if (facts.voicesRead && facts.voice && facts.voice.engine !== settings.realtime.engine) await saveVoice(client, facts.voice.engine, facts.voice.id);
  if (facts.dictation && facts.dictation !== voiceSettings(client).state.get().dictation.engine) await saveDictation(client, { engine: facts.dictation });
}
