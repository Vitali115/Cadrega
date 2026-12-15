import { describe, expect, it } from "vitest";
import { botColor, botProfilePatchSchema, botProfileSchema, botShape, defaultBotLook } from "./bots";

describe("bot looks", () => {
  it("reads the Bloub picker's ids as the 3D engine's", () => {
    expect(botProfileSchema.parse({ shape: "hexagone", color: "bleu" })).toMatchObject({ shape: "hex", color: "blue" });
    expect(botProfilePatchSchema.parse({ shape: "goutte", color: "creme" })).toEqual({ shape: "teardrop", color: "black" });
    expect(botShape("triangle")).toBe("wedge");
    expect(botColor("ambre")).toBe("yellow");
  });

  it("keeps new ids and falls back on unknown ones", () => {
    expect(botProfileSchema.parse({ shape: "square", color: "cyan" })).toMatchObject({ shape: "square", color: "cyan" });
    expect(botProfileSchema.parse({})).toMatchObject({ shape: "hex", color: "blue" });
    expect(botShape("nope")).toBe("hex");
    expect(botColor(undefined)).toBe("blue");
    expect(() => botProfileSchema.parse({ shape: "nope" })).toThrow();
  });

  it("keeps the official-look colour id", () => {
    expect(botProfileSchema.parse({ shape: "codex", color: "original" })).toMatchObject({ shape: "codex", color: "original" });
    expect(botProfilePatchSchema.parse({ color: "original" })).toEqual({ color: "original" });
    expect(botColor("original")).toBe("original");
  });

  it.each(["claude-code", "codex", "cylinder"])("accepts and preserves %s in full profiles and shape patches", (shape) => {
    const profile = botProfileSchema.parse({ name: "Avatar", shape });
    expect(profile.shape).toBe(shape);
    expect(botShape(shape)).toBe(shape);
    expect(botProfileSchema.parse(JSON.parse(JSON.stringify(profile))).shape).toBe(shape);
    expect(botProfilePatchSchema.parse({ shape })).toEqual({ shape });
  });
});

describe("defaultBotLook", () => {
  it("matches Grok Bot's hashing and never picks black or the pumpkin", () => {
    for (const id of ["a", "b", "22f3c1b1-f9cb-4f7c-aa35-00c584493488", "Nuovo Bot"]) {
      const look = defaultBotLook(id);
      expect(look.color).not.toBe("black");
      expect(look.color).not.toBe("original");
      expect(look.shape).not.toBe("pumpkin");
      expect(defaultBotLook(id)).toEqual(look);
    }
  });
});
