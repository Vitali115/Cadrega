import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { BOT_SHAPES } from "@cadrega/contracts";
import { CuboPlayer, FACES, SHELL_EYES, SHELL_INK, eyesIn, restSvg, shellTone, voltoOf } from "../bots/cubo";
import type { PaletteColor } from "../bots/palette";
import { faceCanvas } from "./faceCanvas";
import { engineMismatch } from "./faceEngine";

const root = "apps/shell/assets/faces";
const table = JSON.parse(readFileSync(root + "/faces.json", "utf8")) as {
  size: number;
  ink: string;
  rest: Record<string, number>;
  faces: Record<string, string>;
  colors: Record<string, { light: string; dark: string }>;
  tones: string[];
  shades: Record<string, string[]>;
  eyes: { cut: string; paint: string; light: { cut: string; paint: string }; dark: { cut: string; paint: string }; pale: Record<string, string> };
};
/** A shell file drawn in `ink` on a theme, as kit/faces.rs `inked` draws it. */
const inked = (markup: string, ink: string, light: boolean) => {
  const toned = table.tones.reduce((out, placeholder, i) => out.replaceAll(placeholder, table.shades[ink]![i]!), markup.replaceAll(table.ink, ink));
  const eyes = light ? table.eyes.light : table.eyes.dark;
  return toned.replaceAll(table.eyes.cut, eyes.cut).replaceAll(table.eyes.paint, light ? (table.eyes.pale[ink] ?? eyes.paint) : eyes.paint);
};

it("gives every stored body its face in the shell's table", () => {
  expect(table.ink).toBe(SHELL_INK);
  expect({ cut: table.eyes.cut, paint: table.eyes.paint }).toEqual(SHELL_EYES);
  for (const shape of BOT_SHAPES) expect(table.faces[shape]).toBe(voltoOf(shape));
});

it.each(FACES.map((f) => [f.volto, f.shape] as const))("the shell's %s still and rests are the Bot Cubo's", (volto, shape) => {
  expect(readFileSync(`${root}/${volto}.svg`, "utf8")).toBe(restSvg({ shape, size: table.size, ink: SHELL_INK, eyes: SHELL_EYES, tono: shellTone, id: `s${volto}` }));
  for (const size of [18, 22, 24, 36, 60]) {
    expect(table.rest[size]).toBe(faceCanvas(size));
    const file = readFileSync(`${root}/rest/${volto}-${size}.svg`, "utf8");
    expect(file).toBe(restSvg({ shape, size, ink: SHELL_INK, eyes: SHELL_EYES, tono: shellTone, live: true, id: "f" }));
    // Drawn in a colour by the shell, the rest is the faces page's last frame in that colour, eyes
    // painted on the light theme and cut out on the dark one.
    for (const [hue, { light, dark }] of Object.entries(table.colors))
      for (const [ink, isLight] of [[light, true], [dark, false]] as const)
        expect(inked(file, ink, isLight)).toBe(restSvg({ shape, size, ink, eyes: eyesIn(hue as PaletteColor, !isLight), live: true, id: "f" }));
  }
});

it("every face, back from every state, ends on its rest", () => {
  expect(engineMismatch(BOT_SHAPES)).toBeNull();
});

it("the mounted player releases its frame loop and ends on the shell's rest", () => {
  let pending: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => {
    pending = fn;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    pending = undefined;
  });
  const canvas = { innerHTML: "" } as HTMLElement;
  const ink = table.colors.blue!.dark;
  const options = { shape: "hex" as const, ink, eyes: eyesIn("blue", true), size: 36, state: "idle" as const, playing: false, maxFrameRate: 30, id: "f" };
  const player = new CuboPlayer(options);
  const detach = player.attach(canvas, canvas);
  let ms = 0;
  const step = () => {
    const callback = pending;
    pending = undefined;
    callback?.((ms += 40));
  };
  const settle = () => {
    for (let i = 0; i < 200 && pending; i++) step();
  };
  try {
    const rest = inked(readFileSync(root + "/rest/rettangoli-36.svg", "utf8"), ink, false);
    expect(canvas.innerHTML).toBe(rest);
    expect(pending).toBeUndefined();
    player.gaze([1, 0]);
    step();
    step();
    expect(canvas.innerHTML).not.toBe(rest);
    player.gaze(null);
    settle();
    expect(pending).toBeUndefined();
    expect(canvas.innerHTML).toBe(rest);
    player.update({ ...options, state: "thinking", playing: true });
    step();
    step();
    expect(canvas.innerHTML).not.toBe(rest);
    expect(pending).toBeDefined();
    player.update({ ...options, playing: false });
    settle();
    expect(pending).toBeUndefined();
    expect(canvas.innerHTML).toBe(rest);
  } finally {
    detach();
    vi.unstubAllGlobals();
  }
});
