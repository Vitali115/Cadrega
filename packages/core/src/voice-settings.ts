import type { VoiceSettings } from "@cadrega/contracts";

/** A voice chat started from the pill, until the person's first words name it. */
export const VOICE_CHAT_TITLE = "Chat vocale";

const LANGUAGES: Record<VoiceSettings["language"], string> = {
  auto: "",
  it: "Italian",
  en: "English",
  es: "Spanish",
  fr: "French",
  de: "German",
  pt: "Portuguese",
};
const STYLES: Record<VoiceSettings["style"], string> = {
  natural: "",
  concise: "Keep spoken answers short: one or two sentences unless asked for more.",
  warm: "Speak warmly and casually, like a friendly colleague.",
  professional: "Speak in a calm, precise, professional tone.",
};

/** The developer instructions a voice session starts with, from Settings → Voice. */
export function voiceInstructions(settings: VoiceSettings): string {
  const parts = [
    settings.language !== "auto" ? `Always speak ${LANGUAGES[settings.language]}.` : "",
    settings.realtime?.speed && settings.realtime.speed !== 1 ? `Speak at ${settings.realtime.speed} times normal speed.` : "",
    STYLES[settings.style],
    settings.instructions.trim(),
  ].filter(Boolean);
  return parts.join("\n");
}
