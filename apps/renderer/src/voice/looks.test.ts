import { describe, expect, it } from "vitest";
import { ORB_PALETTES, ORB_TYPES, REALTIME_VOICES, voiceSettingsSchema, type VoiceSettings } from "@cadrega/contracts";
import {
  ORB_PALETTE_INFO,
  ORB_TYPE_INFO,
  chosenLook,
  currentVoice,
  isCurated,
  ownLook,
  previewLevels,
  resolveLook,
  withLook,
} from "./looks";

/** The 28 voices xAI listed on 15 November 2026 (GET /v1/tts/voices). */
const GROK = "altair ara atlas aurora carina castor celeste cosmo eve helios helix iris kepler leo liora lumen luna lux naksh orion perseus rex rigel sal sirius ursa zagan zenith".split(" ");

const parse = (input: unknown) => voiceSettingsSchema.parse(input);
/** What saving a choice does: the realtime settings with it, read back as the store does. */
const choose = (settings: VoiceSettings, engine: string, voice: string, patch: Parameters<typeof withLook>[3]) =>
  parse({ ...settings, realtime: withLook(settings, engine, voice, patch) });

describe("each voice's own look (Automatic)", () => {
  it("is the first orb, as it was, for Codex's default voice", () => {
    const settings = parse({});
    expect(currentVoice(settings)).toEqual({ engine: "codex", voice: "cove" });
    expect(resolveLook(settings, "codex", "cove")).toEqual({ type: "mist", palette: "sky" });
    expect(ORB_PALETTE_INFO.sky).toMatchObject({ deep: "#2758e2", mid: "#6895f6", light: "#b6c7fa" });
  });

  it("is Mist for every Codex voice, each in a colour of its own", () => {
    const looks = REALTIME_VOICES.map((v) => ownLook("codex", v));
    expect(REALTIME_VOICES.every((v) => isCurated("codex", v))).toBe(true);
    expect(looks.every((l) => l.type === "mist")).toBe(true);
    expect(new Set(looks.map((l) => l.palette)).size).toBe(REALTIME_VOICES.length);
  });

  it("was chosen for every Grok voice, no two alike, across every kind", () => {
    expect(GROK.every((v) => isCurated("grok", v))).toBe(true);
    const looks = GROK.map((v) => ownLook("grok", v));
    expect(new Set(looks.map((l) => `${l.type}:${l.palette}`)).size).toBe(GROK.length);
    expect(new Set(looks.map((l) => l.type))).toEqual(new Set(ORB_TYPES));
    // The id as the service may spell it.
    expect(ownLook("grok", "Eve")).toEqual(ownLook("grok", "eve"));
  });

  it("follows the engine's voice, and its default when none is chosen", () => {
    expect(currentVoice(parse({ realtime: { engine: "grok" } }))).toEqual({ engine: "grok", voice: "eve" });
    const ara = parse({ voice: "sol", realtime: { engine: "grok", voices: { grok: "ara" } } });
    expect(currentVoice(ara)).toEqual({ engine: "grok", voice: "ara" });
    expect(resolveLook(ara, "grok", "ara")).toEqual({ type: "halo", palette: "amber" });
    expect(currentVoice(parse({ voice: "sol" }))).toEqual({ engine: "codex", voice: "sol" });
  });

  it("names every kind and colour in English", () => {
    for (const t of ORB_TYPES) expect(ORB_TYPE_INFO[t].label).toMatch(/^[A-Z][a-z]+$/);
    for (const p of ORB_PALETTES) expect(ORB_PALETTE_INFO[p].deep).toMatch(/^#[0-9a-f]{6}$/);
    expect(ORB_TYPE_INFO.mist.label).toBe("Mist");
  });
});

describe("a voice nobody chose a look for", () => {
  it("gets a stable look from its id", () => {
    const a = ownLook("grok", "nova-2027"),
      b = ownLook("grok", "nova-2027");
    expect(a).toEqual(b);
    expect(ORB_TYPES).toContain(a.type);
    expect(ORB_PALETTES).toContain(a.palette);
    expect(isCurated("grok", "nova-2027")).toBe(false);
  });

  it("never the same look for every voice", () => {
    const ids = Array.from({ length: 60 }, (_, i) => `voice-${i}`);
    const looks = ids.map((id) => ownLook("grok", id));
    expect(new Set(looks.map((l) => `${l.type}:${l.palette}`)).size).toBeGreaterThan(30);
    expect(new Set(looks.map((l) => l.type)).size).toBe(ORB_TYPES.length);
    expect(new Set(looks.map((l) => l.palette)).size).toBeGreaterThan(10);
  });

  it("differs between engines for the same id", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `x${i}`);
    expect(ids.some((id) => JSON.stringify(ownLook("gemini", id)) !== JSON.stringify(ownLook("grok", id)))).toBe(true);
  });
});

/**
 * Until 3.5 a person could choose another kind or colour for a voice in Settings › Voice. The page
 * has no such choice any more: what was saved stays in `realtime.looks` (the contract keeps the
 * field, `withLook` and `chosenLook` still read and write it), and no longer acts: a voice shows
 * its own look, whatever was chosen for it.
 */
describe("a look chosen before 3.5", () => {
  const base = parse({ voice: "vale", realtime: { engine: "grok", voices: { grok: "rex" } } });

  it("is kept, and the voice shows its own look all the same", () => {
    const s = choose(base, "grok", "rex", { type: "aurora" });
    expect(s.realtime.looks).toEqual({ grok: { rex: { type: "aurora" } } });
    expect(chosenLook(s, "grok", "rex")).toEqual({ type: "aurora" });
    expect(resolveLook(s, "grok", "rex")).toEqual(ownLook("grok", "rex"));
    const c = choose(base, "codex", "vale", { palette: "ember" });
    expect(chosenLook(c, "codex", "vale")).toEqual({ palette: "ember" });
    expect(resolveLook(c, "codex", "vale")).toEqual({ type: "mist", palette: "violet" });
    expect(resolveLook(c, "codex", "cove")).toEqual({ type: "mist", palette: "sky" });
    const both = choose(base, "grok", "rex", { type: "opal", palette: "pine" });
    expect(resolveLook(both, "grok", "rex")).toEqual(ownLook("grok", "rex"));
  });

  it("acts for no voice: every voice of every engine shows its own", () => {
    let s = base;
    for (const v of REALTIME_VOICES) s = choose(s, "codex", v, { type: "opal", palette: "graphite" });
    for (const v of GROK) s = choose(s, "grok", v, { type: "mist", palette: "graphite" });
    for (const v of REALTIME_VOICES) expect(resolveLook(s, "codex", v), v).toEqual(ownLook("codex", v));
    for (const v of GROK) expect(resolveLook(s, "grok", v), v).toEqual(ownLook("grok", v));
    expect(resolveLook(s, "grok", "nova-2027")).toEqual(ownLook("grok", "nova-2027"));
  });

  it("can still be taken back part by part, and all at once", () => {
    let s = choose(base, "grok", "rex", { type: "opal", palette: "pine" });
    expect(chosenLook(s, "grok", "rex")).toEqual({ type: "opal", palette: "pine" });
    s = choose(s, "grok", "rex", { type: null });
    expect(chosenLook(s, "grok", "rex")).toEqual({ palette: "pine" });
    s = choose(s, "grok", "rex", { palette: null });
    expect(chosenLook(s, "grok", "rex")).toBeUndefined();
    expect(s.realtime.looks).toEqual({});
    s = choose(choose(s, "grok", "rex", { type: "halo", palette: "rose" }), "grok", "rex", null);
    expect(s.realtime.looks).toEqual({});
    expect(resolveLook(s, "grok", "rex")).toEqual(ownLook("grok", "rex"));
  });

  it("keeps the rest of the realtime settings", () => {
    const s = choose(base, "grok", "eve", { type: "mist" });
    expect(s.realtime.engine).toBe("grok");
    expect(s.realtime.voices).toEqual({ grok: "rex" });
  });

  it("of a kind this version does not know is read as far as it is known, and does not act either", () => {
    const s = parse({ realtime: { engine: "codex", looks: { codex: { cove: { type: "nebula", palette: "rose" } } } } });
    expect(chosenLook(s, "codex", "cove")).toEqual({ palette: "rose" });
    expect(resolveLook(s, "codex", "cove")).toEqual({ type: "mist", palette: "sky" });
  });
});

describe("the preview's made-up conversation", () => {
  it("has the person speak, then the voice, then quiet; never past 1", () => {
    const l = { mic: 0, out: 0 };
    let mic = 0,
      out = 0,
      both = 0;
    for (let t = 0; t < 10; t += 0.01) {
      previewLevels(t, l);
      expect(l.mic).toBeGreaterThanOrEqual(0);
      expect(l.out).toBeLessThanOrEqual(1);
      if (l.mic > 0.2) mic++;
      if (l.out >= 0.08) out++;
      if (l.mic > 0 && l.out > 0) both++;
    }
    expect(mic).toBeGreaterThan(30);
    expect(out).toBeGreaterThan(300);
    expect(both).toBe(0);
    expect(previewLevels(0.5, l)).toEqual({ mic: 0, out: 0 });
    expect(previewLevels(12.5, l).out).toBeCloseTo(previewLevels(2.5, { mic: 0, out: 0 }).out);
  });
});
