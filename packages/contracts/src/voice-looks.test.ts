import { describe, expect, it } from "vitest";
import { ORB_PALETTES, ORB_TYPES, voiceSettingsSchema } from "./index";

// The orb's look per voice (realtime.looks) came on 15 November 2026: the
// settings files written before it, and the ones a newer version writes, must
// still read.
describe("voice settings and the orb's looks", () => {
  it("reads a settings file from before the looks, choices intact", () => {
    const old = {
      voice: "sol",
      language: "it",
      style: "warm",
      instructions: "Be brief.",
      pill: false,
      dictation: { engine: "grok", language: "it", cleanup: { enabled: true, level: "strong" } },
      realtime: { engine: "grok", voices: { grok: "ara" } },
    };
    const settings = voiceSettingsSchema.parse(old);
    expect(settings.realtime).toEqual({ engine: "grok", voices: { grok: "ara" }, looks: {}, speed: 1, language: "auto" });
    expect(settings).toMatchObject({ voice: "sol", language: "it", style: "warm", instructions: "Be brief.", pill: false });
    // An old file has no `afterSend` (codex/voce-invio): it reads as «Review first».
    expect(settings.dictation.cleanup).toEqual({ enabled: true, level: "strong", afterSend: "review" });
  });

  it("reads a file from before the realtime voices, and an empty one", () => {
    expect(voiceSettingsSchema.parse({ voice: "cove", language: "auto" }).realtime).toEqual({ engine: "codex", voices: {}, looks: {}, speed: 1, language: "auto" });
    expect(voiceSettingsSchema.parse({}).realtime.looks).toEqual({});
  });

  it("keeps a choice, part by part", () => {
    const looks = { codex: { cove: { type: "aurora" } }, grok: { eve: { palette: "pine" }, ara: { type: "opal", palette: "dusk" } } };
    expect(voiceSettingsSchema.parse({ realtime: { engine: "grok", looks } }).realtime.looks).toEqual(looks);
  });

  it("reads a kind or colour it does not know as Automatic, not as a broken file", () => {
    const settings = voiceSettingsSchema.parse({
      voice: "maple",
      realtime: { engine: "codex", looks: { codex: { maple: { type: "nebula", palette: "sky" }, vale: { type: "silk", palette: "plaid" } } } },
    });
    expect(settings.voice).toBe("maple");
    expect(settings.realtime.looks.codex).toEqual({ maple: { type: undefined, palette: "sky" }, vale: { type: "silk", palette: undefined } });
  });

  it("drops looks it cannot read at all, and keeps the rest of the file", () => {
    const settings = voiceSettingsSchema.parse({ voice: "vale", realtime: { engine: "codex", voices: {}, looks: "mist" } });
    expect(settings.voice).toBe("vale");
    expect(settings.realtime.looks).toEqual({});
  });

  it("names at least four kinds, and the first one is Mist", () => {
    expect(ORB_TYPES.length).toBeGreaterThanOrEqual(4);
    expect(ORB_TYPES[0]).toBe("mist");
    expect(new Set(ORB_PALETTES).size).toBe(ORB_PALETTES.length);
  });
});
