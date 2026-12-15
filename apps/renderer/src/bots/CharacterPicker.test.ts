import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BOT_COLORS, BOT_PICKER_SHAPES, BOT_SHAPES, defaultBotLook, type BotColor, type BotShape } from "@cadrega/contracts";
import { CharacterPicker } from "./CharacterPicker";
import { BotMark } from "./BotMark";
import { FACES, avatarLook, voltoOf } from "./cubo";

const picker = (shape: BotShape, color: BotColor) => renderToStaticMarkup(createElement(CharacterPicker, { shape, color, onShape() {}, onColor() {} }));

describe("Avatar choices", () => {
  it("offers the Bot Cubo's three faces, each saved as a body the schema knows", () => {
    expect(FACES.map((f) => f.volto)).toEqual(["pillole", "rettangoli", "terminale"]);
    for (const f of FACES) {
      expect(BOT_PICKER_SHAPES as readonly BotShape[]).toContain(f.shape);
      expect(voltoOf(f.shape)).toBe(f.volto);
    }
    const html = picker("hex", "violet");
    expect((html.match(/class="cp-shape"/g) ?? []).length).toBe(3);
    for (const label of ["pillole", "rettangoli", "terminale"]) expect(html).toContain(`aria-label="Volto del personaggio ${label}"`);
  });

  it("gives every stored body, of now or before, a face, and shows that face picked", () => {
    const faces = new Set(BOT_SHAPES.map(voltoOf));
    expect([...faces].sort()).toEqual(["pillole", "rettangoli", "terminale"]);
    expect([voltoOf("claude-code"), voltoOf("codex"), voltoOf("blob"), voltoOf("hex")]).toEqual(["rettangoli", "terminale", "pillole", "rettangoli"]);
    const pressed = (shape: BotShape) => [...picker(shape, "blue").matchAll(/aria-label="Volto del personaggio ([^"]+)" aria-pressed="true"/g)].map((m) => m[1]);
    expect(pressed("codex")).toEqual(["terminale"]);
    expect(pressed("cloud")).toEqual(["pillole"]);
    expect(pressed("claude-code")).toEqual(["rettangoli"]);
  });

  it.each(BOT_SHAPES)("draws %s through the app's avatar component in every colour", (shape) => {
    for (const color of BOT_COLORS) {
      const html = renderToStaticMarkup(createElement(BotMark, { look: { shape, color }, size: 48 }));
      expect(html).toContain(`data-shape="${shape}"`);
      expect(html).toContain(`data-volto="${voltoOf(shape)}"`);
      // the faces' tones are the colour's, in both themes; the eyes are cut out of the body
      const [, light, dark] = /^light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\)$/.exec(avatarLook(shape, color).ink)!;
      expect(html).toMatch(/fill="light-dark\(#[0-9a-f]{6}, #[0-9a-f]{6}\)"/);
      expect(light).not.toBe(dark);
      expect(html).toContain('mask="url(#');
    }
  });

  it("offers the palette to the characters, with their official look first, and keeps the pumpkin fixed", () => {
    const swatches = (shape: BotShape, color: BotColor) => [...picker(shape, color).matchAll(/aria-label="Colore del personaggio ([^"]+)"/g)].map((m) => m[1]);
    expect(swatches("codex", "original")).toEqual(["originale", "nero", "marrone", "rosso", "arancione", "giallo", "verde", "ciano", "blu", "viola", "magenta", "grigio"]);
    expect(swatches("claude-code", "violet")[0]).toBe("originale");
    expect(swatches("spark", "original")[0]).toBe("originale");
    expect(swatches("hex", "violet")).not.toContain("originale");
    expect(swatches("hex", "violet")).toHaveLength(11);
    expect(swatches("pumpkin", "orange")).toEqual([]);
  });

  it("retains the original hashed characters", () => {
    for (const id of ["bot-1", "Cadrega PM", "a", "22f3c1b1-f9cb-4f7c-aa35-00c584493488"]) {
      const look = defaultBotLook(id);
      expect(BOT_PICKER_SHAPES as readonly BotShape[]).toContain(look.shape);
      expect(defaultBotLook(id)).toEqual(look);
    }
  });
});
