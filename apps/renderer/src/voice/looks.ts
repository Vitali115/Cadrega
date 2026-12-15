import {
  ORB_PALETTES,
  ORB_TYPES,
  type OrbLookChoice,
  type OrbPalette,
  type OrbType,
  type RealtimeEngine,
  type VoiceSettings,
} from "@cadrega/contracts";

/**
 * How each voice's orb looks: a kind (a shader of its own, voice/orb.ts) and a
 * palette. Every voice has its own look, and since 3.5 that is the look it
 * shows: Settings › Voce no longer offers another kind or colour. What a person
 * chose before is still kept per engine and voice in `realtime.looks` (the
 * contract keeps the field, and saving the settings writes it back whole), but
 * it no longer acts: a choice nobody can see or take back must not. No DOM
 * here: the tests read it in Node.
 */
export interface OrbLook {
  type: OrbType;
  palette: OrbPalette;
}

export const ORB_TYPE_INFO: Record<OrbType, { label: string; hint: string }> = {
  mist: { label: "Mist", hint: "Watercolour clouds on the wind" },
  silk: { label: "Silk", hint: "Glossy folds that sway" },
  aurora: { label: "Aurora", hint: "Curtains of light over a night sky" },
  halo: { label: "Halo", hint: "A light inside frosted glass" },
  opal: { label: "Opal", hint: "Colours turning around the middle" },
};

/**
 * Three tones each, dark to light, as the shaders take them (sRGB, no
 * linearising). Sky is the first orb's own blue, Lagoon, Rose, Coral and Violet
 * are Codex's palettes of the same family; the rest are ours. Each is tuned to
 * read on the dark page (#141414) and the light one (#ffffff): the deep tone
 * holds the edge on white, the light one never melts into it.
 */
export const ORB_PALETTE_INFO: Record<OrbPalette, { label: string; deep: string; mid: string; light: string }> = {
  sky: { label: "Sky", deep: "#2758e2", mid: "#6895f6", light: "#b6c7fa" },
  ice: { label: "Ice", deep: "#1677c9", mid: "#4fbbe8", light: "#bfe9f8" },
  indigo: { label: "Indigo", deep: "#3a34b8", mid: "#6f72ee", light: "#c3c4fb" },
  violet: { label: "Violet", deep: "#8a45e6", mid: "#c08bff", light: "#e3cdff" },
  dusk: { label: "Dusk", deep: "#4c3fcf", mid: "#c26cd4", light: "#ffc2a8" },
  rose: { label: "Rose", deep: "#e0558f", mid: "#fb9cc6", light: "#fdd0e3" },
  coral: { label: "Coral", deep: "#ec6a52", mid: "#ffab97", light: "#ffd6cd" },
  ember: { label: "Ember", deep: "#bf3a1e", mid: "#f07a3a", light: "#ffc999" },
  amber: { label: "Amber", deep: "#e0861a", mid: "#f9b851", light: "#fde3ad" },
  lagoon: { label: "Lagoon", deep: "#0a9e88", mid: "#3fcdbb", light: "#ade6dc" },
  sage: { label: "Sage", deep: "#4a8762", mid: "#8dc29c", light: "#d4ebd9" },
  pine: { label: "Pine", deep: "#135e57", mid: "#2f9a84", light: "#a6dccb" },
  graphite: { label: "Graphite", deep: "#222327", mid: "#5d5f68", light: "#c8c9d0" },
  pearl: { label: "Pearl", deep: "#7f8aa2", mid: "#c5ccdb", light: "#f1ede5" },
};

/**
 * Each voice's own look, by engine and voice id, chosen for its character: the
 * words Codex and xAI give their voices where they give any (Eve «energetic and
 * upbeat», Ara «warm and friendly», Rex «confident and clear», Sal «smooth and
 * balanced», Leo «authoritative and strong»), and otherwise what the voice is
 * named after: most of Grok's are stars and constellations. Codex's are all
 * Mist, the first orb; Cove, its default, keeps the first orb's blue exactly.
 */
const CURATED: Record<string, Record<string, OrbLook>> = {
  codex: {
    cove: { type: "mist", palette: "sky" }, // Composed and direct
    arbor: { type: "mist", palette: "sage" }, // Easygoing and versatile
    breeze: { type: "mist", palette: "ice" }, // Lively and sincere
    ember: { type: "mist", palette: "ember" }, // Confident and optimistic
    juniper: { type: "mist", palette: "lagoon" }, // Open and upbeat
    maple: { type: "mist", palette: "coral" }, // Cheerful and candid
    sol: { type: "mist", palette: "amber" }, // Relaxed and laid-back
    spruce: { type: "mist", palette: "pine" }, // Calm and reassuring
    vale: { type: "mist", palette: "violet" }, // Bright and insightful
  },
  grok: {
    eve: { type: "silk", palette: "rose" }, // energetic and upbeat, the default
    ara: { type: "halo", palette: "amber" }, // warm and friendly
    rex: { type: "silk", palette: "indigo" }, // confident and clear
    sal: { type: "opal", palette: "pearl" }, // smooth and balanced
    leo: { type: "halo", palette: "ember" }, // authoritative and strong
    altair: { type: "halo", palette: "ice" }, // a bright white star
    atlas: { type: "mist", palette: "indigo" }, // the titan who holds up the sky
    aurora: { type: "aurora", palette: "lagoon" }, // the northern lights
    carina: { type: "opal", palette: "rose" }, // a nebula; cast for support
    castor: { type: "silk", palette: "ice" }, // one of the Twins
    celeste: { type: "silk", palette: "sky" }, // heavenly
    cosmo: { type: "opal", palette: "indigo" }, // the cosmos
    helios: { type: "mist", palette: "amber" }, // the sun: golden clouds
    helix: { type: "opal", palette: "dusk" }, // the Helix Nebula, teal and red
    iris: { type: "opal", palette: "violet" }, // the rainbow
    kepler: { type: "halo", palette: "lagoon" }, // the planet hunter
    liora: { type: "halo", palette: "coral" }, // «my light»
    lumen: { type: "halo", palette: "pearl" }, // light
    luna: { type: "mist", palette: "pearl" }, // the moon
    lux: { type: "silk", palette: "amber" }, // light
    naksh: { type: "aurora", palette: "indigo" }, // the lunar mansions
    orion: { type: "aurora", palette: "dusk" }, // the hunter and his nebula
    perseus: { type: "aurora", palette: "ice" }, // his meteor shower
    rigel: { type: "halo", palette: "sky" }, // a blue supergiant
    sirius: { type: "silk", palette: "pearl" }, // the brightest star, blue-white
    ursa: { type: "aurora", palette: "pine" }, // the bear of the northern sky
    zagan: { type: "opal", palette: "ember" }, // a king of fire
    zenith: { type: "silk", palette: "violet" }, // the sky overhead
  },
  // Gemini Live's voices, by the words Google gives them, for when Gemini can speak here.
  gemini: {
    zephyr: { type: "silk", palette: "ice" }, // Bright
    puck: { type: "silk", palette: "coral" }, // Upbeat
    charon: { type: "mist", palette: "indigo" }, // Informative
    kore: { type: "halo", palette: "indigo" }, // Firm
    fenrir: { type: "opal", palette: "ember" }, // Excitable
    leda: { type: "silk", palette: "rose" }, // Youthful
    orus: { type: "halo", palette: "graphite" }, // Firm
    aoede: { type: "mist", palette: "ice" }, // Breezy
    callirrhoe: { type: "mist", palette: "sage" }, // Easy-going
    autonoe: { type: "halo", palette: "amber" }, // Bright
    enceladus: { type: "aurora", palette: "ice" }, // Breathy
    iapetus: { type: "halo", palette: "sky" }, // Clear
    umbriel: { type: "mist", palette: "lagoon" }, // Easy-going
    algieba: { type: "silk", palette: "amber" }, // Smooth
    despina: { type: "silk", palette: "violet" }, // Smooth
    erinome: { type: "halo", palette: "pearl" }, // Clear
    algenib: { type: "aurora", palette: "graphite" }, // Gravelly
    rasalgethi: { type: "mist", palette: "violet" }, // Informative
    laomedeia: { type: "opal", palette: "coral" }, // Upbeat
    achernar: { type: "mist", palette: "pearl" }, // Soft
    alnilam: { type: "halo", palette: "pine" }, // Firm
    schedar: { type: "mist", palette: "graphite" }, // Even
    gacrux: { type: "aurora", palette: "pine" }, // Mature
    pulcherrima: { type: "opal", palette: "rose" }, // Forward
    achird: { type: "halo", palette: "coral" }, // Friendly
    zubenelgenubi: { type: "silk", palette: "sage" }, // Casual
    vindemiatrix: { type: "opal", palette: "pearl" }, // Gentle
    sadachbia: { type: "opal", palette: "lagoon" }, // Lively
    sadaltager: { type: "aurora", palette: "indigo" }, // Knowledgeable
    sulafat: { type: "halo", palette: "rose" }, // Warm
  },
};

/** The voice each engine speaks with when none is chosen (the core's own defaults). */
export const DEFAULT_VOICES: Record<RealtimeEngine, string> = { codex: "cove", grok: "eve", gemini: "puck" };

/** FNV-1a, 32 bits: the same id gives the same number on every Mac and every start. */
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * A voice's own look. One nobody has chosen a look for (a voice a service adds
 * tomorrow) gets one from its id: stable, and different from voice to voice.
 */
export function ownLook(engine: string, voice: string): OrbLook {
  const curated = CURATED[engine]?.[voice.toLowerCase()];
  if (curated) return curated;
  const h = hash(`${engine}:${voice.toLowerCase()}`);
  // Two independent parts of the hash, so kind and colour do not move together.
  return { type: ORB_TYPES[h % ORB_TYPES.length]!, palette: ORB_PALETTES[(h >>> 8) % ORB_PALETTES.length]! };
}

/** Whether a voice's own look was chosen for it, not derived from its id. */
export function isCurated(engine: string, voice: string) {
  return !!CURATED[engine]?.[voice.toLowerCase()];
}

/** The engine and voice a new voice chat speaks with, as Settings › Voice says. */
export function currentVoice(settings: VoiceSettings): { engine: RealtimeEngine; voice: string } {
  const engine = settings.realtime.engine;
  return {
    engine,
    voice: engine === "codex" ? settings.voice : settings.realtime.voices[engine] || DEFAULT_VOICES[engine],
  };
}

/**
 * What the person chose for a voice, if anything (both parts left out: none).
 * @deprecated No UI since 3.5: the saved choices stay in `realtime.looks` and no longer act (`resolveLook`).
 */
export function chosenLook(settings: VoiceSettings, engine: string, voice: string): OrbLookChoice | undefined {
  const choice = settings.realtime.looks?.[engine]?.[voice];
  return choice && (choice.type || choice.palette) ? choice : undefined;
}

/**
 * The look a voice shows: its own, always. The settings are still asked for (the
 * stage, the pill and a call's card say them), so a look that can be chosen again
 * one day changes this one place; the choices kept in `realtime.looks` are not read.
 */
export function resolveLook(_settings: VoiceSettings, engine: string, voice: string): OrbLook {
  return ownLook(engine, voice);
}

/**
 * The realtime settings with one voice's choice changed: a part set to `null` goes
 * back to Automatic, and a voice with nothing chosen leaves the map.
 * @deprecated No UI since 3.5: nothing writes a choice any more, and a written one does not act (`resolveLook`).
 */
export function withLook(
  settings: VoiceSettings,
  engine: string,
  voice: string,
  patch: { type?: OrbType | null; palette?: OrbPalette | null } | null,
): VoiceSettings["realtime"] {
  const looks = { ...(settings.realtime.looks ?? {}) };
  const voices = { ...(looks[engine] ?? {}) };
  const next: OrbLookChoice = patch === null ? {} : { ...voices[voice] };
  if (patch) {
    if (patch.type !== undefined) next.type = patch.type ?? undefined;
    if (patch.palette !== undefined) next.palette = patch.palette ?? undefined;
  }
  if (!next.type) delete next.type;
  if (!next.palette) delete next.palette;
  if (next.type || next.palette) voices[voice] = next;
  else delete voices[voice];
  if (Object.keys(voices).length) looks[engine] = voices;
  else delete looks[engine];
  return { ...settings.realtime, looks };
}

/** The window event orb.ts sends when the swatches' shared context is given back after a loss. */
export const STILLS_RESTORED = "cadrega:orb-stills-restored";

/** "#rrggbb" as 0–1 numbers, for the shaders' uniforms. */
export function rgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255];
}

/** The still disc drawn without WebGL2, in the palette's tones (Codex's 155° gradient). */
export function flatBackground(palette: OrbPalette) {
  const p = ORB_PALETTE_INFO[palette];
  return `linear-gradient(155deg, ${p.deep}, ${p.mid} 46%, ${p.light})`;
}

/**
 * A made-up conversation for the preview in Settings, on a ten-second loop: a
 * pause, the person speaking (the rim stirs), a pause, the voice answering (the
 * orb swells and quickens), a pause. Numbers only: nothing is played. Writes
 * into `into`, so a frame allocates nothing.
 */
export function previewLevels(seconds: number, into: { mic: number; out: number }) {
  const t = ((seconds % 10) + 10) % 10;
  into.mic = 0;
  into.out = 0;
  if (t >= 1.2 && t < 3.6) {
    // Syllables at about 3 a second, in words of a second or so.
    const words = Math.max(0, Math.sin(Math.PI * ((t - 1.2) / 0.8)));
    into.mic = 0.42 * Math.pow(Math.max(0, Math.sin(2 * Math.PI * 3.1 * t)), 0.6) * Math.pow(words, 0.4) + 0.08 * words;
  } else if (t >= 4.6 && t < 8.6) {
    // Codex's own preview wobble (orb spec §1.4), shaped into phrases that never fall silent long enough to stop.
    const phrase = 0.55 + 0.45 * Math.max(0, Math.sin(2 * Math.PI * 0.7 * (t - 4.6)));
    const fade = Math.min(1, (t - 4.6) / 0.25, (8.6 - t) / 0.35);
    into.out = fade * phrase * (0.58 + 0.17 * Math.sin(3.1 * t * 2 + 0.6) + 0.12 * Math.sin(4.2 * t * 2 + 2.1)) * 0.9;
  }
  return into;
}
