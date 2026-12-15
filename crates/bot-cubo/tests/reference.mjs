// Refresh the committed vectors with Node 24 (no npm installation).
// node --experimental-transform-types crates/bot-cubo/tests/reference.mjs
import { registerHooks } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@cadrega/i18n") {
      return next(new URL("../../../packages/i18n/src/index.ts", import.meta.url).href, context);
    }
    return next(
      specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)
        ? specifier + ".ts"
        : specifier,
      context,
    );
  },
  load(url, context, next) {
    if (url.endsWith(".json")) {
      return { format: "json", source: readFileSync(new URL(url)), shortCircuit: true };
    }
    return next(url, context);
  },
});
const root = "../../../apps/renderer/src/bots/cubo/";
const { personaDi } = await import(root + "motoreBot.ts");
const { STATI_BOT } = await import(root + "animazioni/tipi.ts");
const { variantiDi } = await import(root + "animazioni/registro.ts");
const { occhiPer, VOLTI } = await import(root + "volti.ts");
const { CuboPlayer, eyesIn, seedOf, BODY, gazeFromPointer } = await import(
  root + "index.ts"
);
const { faceTone } = await import(root + "motore/color.ts");

const times = [
  0,
  0.08,
  0.23,
  0.49,
  0.78,
  1.08,
  1.58,
  2.7,
  4.1,
  6.53,
  10.17,
  44.1,
  65.3,
  ...Array.from({ length: 240 }, (_, i) => (i * 371 + 53) / 1000),
];
const rows = [];
// Hash the numeric channels independently so a difference can be located. The
// fixed-point representation has seven decimal places (projection emits three).
function hash(values, h = 2166136261) {
  for (const x of values.flat(Infinity)) {
    if (!Number.isFinite(x)) throw new Error("Non-numeric channel");
    h = Math.imul(h ^ Math.floor(x * 1e7 + 0.50001), 16777619) >>> 0;
  }
  return h;
}
function channels(p, face) {
  const shape = VOLTI[face];
  const eye = (e) => [e.pts, e.w];
  const signs = [0, 1].map((i) => {
    const rects = p.segni ? p.segni[i].rettangoli : shape.rettangoli?.[i];
    const lines = p.segni ? p.segni[i].tratti : shape.segni?.[i];
    if (rects?.length)
      return [2, ...rects.map((r) => [r.x, r.y, r.hw, r.hh, r.rx])];
    if (lines || p.segni) return [1, ...(lines ?? []).map(eye)];
    return [0];
  });
  return [
    [
      p.yaw,
      p.pitch,
      p.roll,
      p.turnX,
      p.turnY,
      p.x,
      p.y,
      p.sx,
      p.sy,
      p.scale,
      p.hx,
      p.hy,
      p.hz,
      p.rk,
      p.gu,
      p.gv,
      p.lids,
      p.eyeAlpha,
    ],
    [eye(p.eyes.l), eye(p.eyes.r)],
    signs,
    p.decor.map((d) => [
      Number(d.kind === "block"),
      d.x,
      d.y,
      d.size,
      d.sx ?? 1,
      d.sy ?? 1,
      d.rot,
      d.alpha,
      Number(!!d.light),
    ]),
  ];
}
for (const face of Object.keys(VOLTI)) {
  const config = {
    body: BODY,
    eyes: occhiPer(
      { gap: 0.3, width: 0.26 * 1.16, height: 0.6 * 1.16, v: 0.07 },
      VOLTI[face],
    ),
    volto: face,
  };
  const personas = [11, 1703, 9919].map((seed) =>
    personaDi({ ...config, seed }),
  );
  for (const [s, state] of STATI_BOT.entries())
    for (const [v, variant] of variantiDi(state).entries()) {
      const hashes = [2166136261, 2166136261, 2166136261, 2166136261];
      for (const persona of personas)
        for (const t of times) {
          channels(variant.pose(t, t + 0.271, persona), face).forEach(
            (xs, i) => (hashes[i] = hash(xs, hashes[i])),
          );
        }
      rows.push([face, s, v, ...hashes].join(" "));
    }
}
writeFileSync(new URL("poses.txt", import.meta.url), rows.join("\n") + "\n");
const frames = [];
for (const [shape, face] of [
  ["blob", "pillole"],
  ["tablet", "rettangoli"],
  ["wedge", "terminale"],
]) {
  const options = {
    shape,
    size: 36,
    ink: "#397ba9",
    eyes: eyesIn("blue", false),
    seed: seedOf("bot-🌒"),
    id: "f",
    state: "idle",
    playing: false,
    maxFrameRate: 30,
  };
  const player = new CuboPlayer(options);
  const update = (state, playing) =>
    player.update({ ...options, state, playing });
  for (let i = 0; i < 225; i++) {
    if (i === 1) update("running", true);
    if (i === 7)
      player.gaze(
        gazeFromPointer(
          { left: 0, top: 0, width: 36, height: 36 },
          { x: 108, y: -72 },
          0.5,
        ),
      );
    if (i === 11) update("reading", true);
    if (i === 15) update("thinking", true);
    if (i === 32) player.gaze(null);
    if (i === 38) update("done", true);
    if (i === 110) update("idle", true);
    if (i === 152) update("idle", false);
    if (i === 185) player.gaze([0.75, -0.5]);
    if (i === 193) player.gaze([-0.25, 0.125]);
    if (i === 200) player.gaze(null);
    player.advance(1 / 30);
    if (
      [
        0, 2, 9, 13, 16, 24, 33, 40, 52, 108, 148, 154, 161, 184, 187, 194, 201,
        207, 215, 224,
      ].includes(i)
    ) {
      frames.push(
        [
          face,
          i,
          ...channels(player.frame().pose, face).map((xs) => hash(xs)),
        ].join(" "),
      );
    }
  }
}
writeFileSync(
  new URL("transitions.txt", import.meta.url),
  frames.join("\n") + "\n",
);
const colors = [];
for (const [ink, pale] of [
  ["#397ba9", false],
  ["#233039", true],
  ["#e6bf60", false],
])
  for (const dark of [false, true]) {
    const { paint } = eyesIn(pale ? "black" : "blue", dark);
    for (const shade of [-1, -0.28, -0.015, 0, 0.17, 0.97])
      colors.push(
        [
          ink.slice(1),
          +pale,
          +dark,
          shade,
          faceTone(ink, shade).slice(1),
          paint,
        ].join(" "),
      );
  }
writeFileSync(new URL("colors.txt", import.meta.url), colors.join("\n") + "\n");

// Full reference drawings exercise projection, clipping, eye paint, masks and decorations.
for (const [shape, state, time, ink, hue, dark] of [
  ["blob", "streaming", 0.78, "#75acd2", "blue", true],
  ["tablet", "progress", 1.68, "#397ba9", "blue", false],
  ["wedge", "coding", 0.78, "#233039", "black", false],
  ["tablet", "done", 0.84, "#75acd2", "blue", true],
]) {
  const player = new CuboPlayer({
    shape,
    state,
    seed: 12,
    size: 36,
    ink,
    eyes: eyesIn(hue, dark),
    playing: true,
    maxFrameRate: 30,
    id: "f",
  });
  player.advance(time);
  writeFileSync(new URL(state + ".svg", import.meta.url), player.svg());
}
