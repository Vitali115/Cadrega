import { build } from "esbuild";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const OUT = "apps/shell/assets/faces";
/** The still's box: the files are vectors, and an image is rasterized at the size it is shown. */
const SIZE = 96;
/** The sizes a face may move at: a sidebar row's and the rail's (36), a pinned tile's (60), a
 *  Bot's hover card's (18), the pill over its chat (24) and its chip in the Panoramica's bar (22). */
const LIVE_SIZES = [18, 22, 24, 36, 60];

const entry = `
  export { BOT_SHAPES } from "./packages/contracts/src/bots";
  export { EYES, FACES, SHELL_EYES, SHELL_INK, restSvg, shellTone, voltoOf } from "./apps/renderer/src/bots/cubo";
  export { faceTone } from "./apps/renderer/src/bots/cubo/motore/color";
  export { faceCanvas } from "./apps/renderer/src/surfaces/faceCanvas";
  export { engineMismatch } from "./apps/renderer/src/surfaces/faceEngine";
  export { COLOR_BY_ID, ORIGINAL_HUE } from "./apps/renderer/src/bots/palette";
`;
const work = await mkdtemp(join(tmpdir(), "cadrega-faces-"));
try {
  await build({
    stdin: { contents: entry, resolveDir: resolve("."), loader: "ts" },
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: join(work, "faces.mjs"),
    logLevel: "error",
  });
  const { BOT_SHAPES, EYES, FACES, SHELL_EYES, SHELL_INK, restSvg, shellTone, voltoOf, faceTone, faceCanvas, engineMismatch, COLOR_BY_ID, ORIGINAL_HUE } = await import(join(work, "faces.mjs"));
  // The rests are the faces' last frames only with the engine this head needs: none written else.
  const mismatch = engineMismatch(BOT_SHAPES);
  if (mismatch) throw new Error(mismatch);

  /** Each tone the files use, by its placeholder, with a light it stands for (one tone per placeholder). */
  const shades = new Map();
  const tono = (shade) => {
    const placeholder = shellTone(shade);
    if (placeholder !== SHELL_INK && !shades.has(placeholder)) shades.set(placeholder, shade);
    return placeholder;
  };

  await rm(OUT, { recursive: true, force: true });
  await mkdir(join(OUT, "rest"), { recursive: true });
  for (const { volto, shape } of FACES) {
    // The still, its faces in their tones (`faces/<volto>.svg`), and the rest at each size a face
    // moves at, on its frames' canvas, with the faces page's ids (FacesSurface.tsx); the eyes as
    // placeholders too, cut on the dark theme and painted on the light one.
    const eyes = SHELL_EYES;
    await writeFile(join(OUT, `${volto}.svg`), restSvg({ shape, size: SIZE, ink: SHELL_INK, eyes, tono, id: `s${volto}` }));
    for (const size of LIVE_SIZES) await writeFile(join(OUT, "rest", `${volto}-${size}.svg`), restSvg({ shape, size, ink: SHELL_INK, eyes, tono, live: true, id: "f" }));
  }

  const colors = Object.fromEntries(Object.entries(COLOR_BY_ID).map(([id, c]) => [id, { light: c.ink.light, dark: c.ink.dark }]));
  const original = Object.fromEntries(BOT_SHAPES.map((shape) => [shape, colors[ORIGINAL_HUE[shape] ?? "blue"]]));
  const faces = Object.fromEntries(BOT_SHAPES.map((shape) => [shape, voltoOf(shape)]));
  // Every ink a face may wear, and its tone for each placeholder, in order.
  const tones = [...shades.keys()].sort();
  const inks = [...new Set(Object.values(colors).flatMap((c) => [c.light, c.dark]))].sort();
  const toned = Object.fromEntries(inks.map((ink) => [ink, tones.map((placeholder) => faceTone(ink, shades.get(placeholder)))]));
  // Each size a face may move at, and the canvas its frames and its rest are drawn on.
  const canvases = Object.fromEntries(LIVE_SIZES.map((size) => [size, faceCanvas(size)]));
  // The eyes' placeholders and what each theme puts there; black's light ink is dark, its eyes pale.
  const eyes = { ...SHELL_EYES, light: { ...EYES.light }, dark: { ...EYES.dark }, pale: { [colors.black.light]: EYES.pale } };
  await writeFile(
    join(OUT, "faces.json"),
    `${JSON.stringify({ size: SIZE, ink: SHELL_INK, rest: canvases, faces, colors, original, tones, shades: toned, eyes }, null, 1)}\n`,
  );
  console.log(`${FACES.length} faces for ${BOT_SHAPES.length} bodies, at rest at ${LIVE_SIZES.join(", ")}, ${tones.length} tones → ${OUT}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
