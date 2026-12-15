// The sidebar's scene: the native shell on a fixture of the guideline's hard cases
// (sidebar-scene-data.mjs; .test-data/sidebar-rami/r9-sidebar is the guideline), through the
// check launcher (check-shell.mjs: a shielded window, a data folder of its own, no core, no
// helper, nothing of the person's). Pictures, the rows' measures, films, the pixels a moment
// changes, and the frames drawn at rest. Run it under the scene turn, one at a time:
//
//   cargo build --release -p cadrega-shell
//   node scripts/shell/sidebar-scene.mjs <what> out=<new folder> [look…] [options…]
//
// what
//   shot       a picture (`name.png`, with `name.json`: where the shell drew everything)
//   measure    a picture and the rows' measures against the guideline (`name-misure.txt`)
//   corners    the active row's and a hovered row's corners: their radii as drawn and a lens on
//              each (`name-attiva.png`, `name-hover.png`); hover=<chat> (default: the first row
//              below the active one)
//   film       frames with their time while something happens (`name-film/<ms>.png`, at most 3 s,
//              60 a second): do=<action>[,<action>…] (below); each frame's changed pixels printed
//   diff       two pictures `gap` ms apart (default 2000) and where they differ in the sidebar
//   rest       the frames the window draws in `seconds` of rest (default 10), then a hover's to
//              prove it draws (CADREGA_SIDEBAR_TIMES, sidebar/timing.rs)
//   scroll     a long list scrolled by two fingers down and back: what each frame cost
//              (CADREGA_SIDEBAR_TIMES: the sidebar built, its layout and paint, the frame, rows built)
//              with the rows out of sight as spacers, then every row drawn (CADREGA_SIDEBAR_ALL), and
//              the list halfway pictured both ways, the sidebar's pixels compared
//   prima      the «before» set of the sidebar implementation (every look, corners, rest)
// look
//   view=projects|activity|later  mode=dark|light  style=flat|fume  glass=0|1  width=narrow|wide|min|<px> (min: the sidebar's least, layout.rs SIDEBAR_MIN)
//   data=banco|activity|riposo|orologio (default: banco for Projects, activity for Activity and «Per dopo»)
//   later=1 (the data set's saved chats, sidebar-scene-data.mjs `SAVED`; always in view=later)
//   active=<chat id>  open=<family ids>  closed=<family ids|group keys>  meta=1 (Activity's second
//   line)  scale=2|1 (1: drawn at one pixel a point, CADREGA_ZOOM)  reduce=1 (Reduce Motion,
//   CADREGA_REDUCE_MOTION)  hover=<chat id>  lens=<chat id> (a lens on that row, ×8)
//   all=0|1 (every group whole, «Visualizza tutto»; default in Projects)  height=<points>
//   pinned=<ids> (Pinned)  bots=sidebar|rail (the owner's Bots, sidebar-scene-data.mjs `botSet`, in that place)  percomputer=1 («Per computer»)  debug=1 (the shell's own log)  clock=run (the fixture's clock runs: Activity's phrases live)  place=<dx>,<dy> (the window moved there first: in sight on a free screen)
//   steps=<input steps> (the input script's own, before the picture)  name=<file name>  bin=<shell>  env=<NAME>=<value> (one more variable for the window)
// actions (film)
//   press:<placed key>   a press where the shell drew it (`group:status:running`, `sb-activity`,
//                        `tip:family:b-uguali`, `chat:r-2`)
//   wait:<ms>            a pause between two actions (a reversal mid-way: press:x,wait:110,press:x)
//   key:<chord>          a key as the input script says it (`key:alt-left`, ⌥←: the Bots to the rail)
//   swipe:<n>:<ms>       ⌃⌘→ n times, ms apart (the moveset's next chat; ⌃⌘← with a negative n)
//   hover:<placed key>   the pointer onto it
//   open:<ms>:<id>|<id>… each chat's row pressed, ms apart (a swipe between chats, by the rows)
//   walk:next|previous   the chat after or before, as ⌃⌘→ ⌃⌘← and the fingers take it (a paired
//                        Computer's chat cannot come in front in a fixture: no broker leases it)
//   view:projects|activity|later  the sidebar's view, as the switch and two fingers sideways take it
//   turn:start|end|fail:<id>  a fixture's chat starts, ends or fails a turn, as a core would say
//                        it (a state born, the row changing group)
//   drag:x0:y0:x1:y1     pressed at one point, moved in 24 steps of 16 ms, let go at the other
import { createCheckData, launchShell, launchShellSync } from "../check-shell.mjs";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { NOW, UNSEEDABLE, botSet, catalogue } from "./sidebar-scene-data.mjs";
import { corner, crop, difference, measure, pixel, readPng, report, writePng } from "./sidebar-scene-lib.mjs";
import { savedOf } from "./sidebar-scene-data.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const [what, ...rest] = process.argv.slice(2);
const options = Object.fromEntries(rest.map((a) => [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)]));
const WIDTHS = { narrow: 260, wide: 400, min: 240 };
/** The window, in points (CADREGA_SHELL_SIZE): the checks' usual size. */
const WINDOW = [1450, 950];
/** A zoom level at which GPUI's scale is the display's halved: one pixel a point on a Retina
 * display (zoom.rs `factor`: 1.2 to the level). */
const HALF = Math.log(0.5) / Math.log(1.2);
/** How long the fixture's window takes to be drawn and settled before anything is asked of it. */
const SETTLE = 1800;
const certified = JSON.parse(readFileSync(join(root, "apps/shell/src/kit/data/certified-styles.json"), "utf8"));

/** A look's options, with their defaults. */
function lookOf(o) {
  const view = ["activity", "later"].includes(o.view) ? o.view : "projects";
  return {
    view,
    mode: o.mode === "light" ? "light" : "dark",
    style: ["fume", "squircle"].includes(o.style) ? o.style : "flat",
    glass: o.glass === "1",
    width: WIDTHS[o.width] ?? (Number(o.width) || WIDTHS.wide),
    data: o.data ?? (view === "projects" ? "banco" : "activity"),
    active: o.active,
    open: (o.open ?? "").split(",").filter(Boolean),
    closed: (o.closed ?? "").split(",").filter(Boolean),
    meta: o.meta === "1",
    later: o.later === "1" || view === "later",
    scale: o.scale === "1" ? 1 : 2,
    reduce: o.reduce === "1",
    hover: o.hover,
    lens: o.lens,
    all: o.all ? o.all === "1" : view === "projects",
    clock: o.clock === "run",
    pinned: (o.pinned ?? "").split(",").filter(Boolean),
    byComputer: o.percomputer === "1",
    bots: ["sidebar", "rail"].includes(o.bots) ? o.bots : null,
    height: Number(o.height) || WINDOW[1],
  };
}

const nameOf = (l) => options.name ?? [l.view, l.later && l.view !== "later" ? "salvate" : null, l.mode, l.style, l.glass ? "vetro" : null, l.width === WIDTHS.narrow ? "stretta" : l.width === WIDTHS.min ? "minima" : l.width === WIDTHS.wide ? null : `w${l.width}`, l.scale === 1 ? "1x" : null, l.hover ? "hover" : null].filter(Boolean).join("-");

/** A style by name: Flat, Fumé, or `squircle` (a custom copy of Flat whose corners are
 * superellipses, to see every rounded thing of the sidebar take the style's corners). */
function styleOf(name) {
  if (name !== "squircle") return certified.find((s) => s.id === name);
  const flat = certified.find((s) => s.id === "flat");
  return { ...flat, id: "custom-squircle", name: "Squircle", kind: "custom", copiedFrom: "flat", shapes: { ...flat.shapes, corners: "squircle" } };
}

/** «Per dopo» in a fixture: the data set's saved chats (`later`), and the third view shown over
 * Activity's grouping (`view.later`, the flag beside `groupBy`). */
function withSaved(l, f) {
  if (!l.later) return f;
  const view = l.view === "later" ? { ...f.sidebar.view, groupBy: "status", later: true } : f.sidebar.view;
  return { ...f, sidebar: { ...f.sidebar, view, later: savedOf(l.data) } };
}

/** The fixture the window is drawn from (apps/shell/src/fixture.rs). */
function fixture(l) {
  const bots = l.bots ? botSet() : { conversations: [], pinned: [], remote: {} };
  const c = catalogue(l.data, { remote: bots.remote });
  const families = [...new Set([...c.openFamilies.filter((id) => !l.closed.includes(id)), ...l.open])];
  const glass = { enabled: l.glass, intensity: 40 };
  return {
    now: NOW,
    bootstrap: { ...c.bootstrap, conversations: [...bots.conversations, ...c.bootstrap.conversations] },
    broker: c.broker,
    selected: l.active ?? c.selected ?? "",
    showAll: l.all,
    clockRuns: l.clock,
    appearance: { theme: l.mode, sidebar: glass },
    style: styleOf(l.style),
    sidebar: {
      view: { groupBy: l.view === "activity" ? "status" : "project", sortBy: "updated", direction: "desc", filter: "all", metadata: l.meta, emptyGroups: false, byComputer: l.byComputer },
      pinned: [...l.pinned, ...bots.pinned],
      ...(l.bots ? { bots: l.bots } : {}),
      width: l.width,
      openFamilies: families,
      collapsedGroups: l.closed.filter((k) => k.startsWith("status:")),
      collapsed: l.closed.filter((k) => k.startsWith("/")),
    },
  };
}

function environment(l, extra = {}) {
  const size = [WINDOW[0], l.height].map((v) => (l.scale === 1 ? v / 2 : v));
  return {
    CADREGA_SHELL_SHIELD: "1",
    CADREGA_DATA_DIR: createCheckData(),
    CADREGA_SHELL_SIZE: `${size[0]}x${size[1]}`,
    CADREGA_SIDEBAR_GEOMETRY: "1",
    ...(l.scale === 1 ? { CADREGA_ZOOM: String(HALF) } : {}),
    ...(l.reduce ? { CADREGA_REDUCE_MOTION: "1" } : {}),
    ...(options.debug === "1" ? { CADREGA_SHELL_DEBUG: "1" } : {}),
    // env=<NAME>=<value>: one more variable for the window, for a measure that compares two roads.
    ...(options.env ? Object.fromEntries([[options.env.split("=")[0], options.env.split("=").slice(1).join("=")]]) : {}),
    TMPDIR: process.env.TMPDIR,
    ...extra,
  };
}

const out = resolve(options.out ?? "");
const bin = resolve(options.bin ?? join(root, "target/release/cadrega-shell"));

/** Where the window goes first (`place=dx,dy`: moved by that many points, as the input script's
 * `place` does; display-area.py says which screen has its centre free, so the window is in sight
 * and draws on the display's beat), then says whether it is in sight. */
const PLACE = options.place ? [`place ${options.place.split(",").join(" ")}`, "wait 400"] : [];

/** Whether the window said it was in sight at each `say` of a run's log. */
function sights(log) {
  return Object.fromEntries([...log.matchAll(/^say ([\w-]+): .*?in sight (true|false)/gm)].map((m) => [m[1], m[2] === "true"]));
}

/** One window: the fixture, the input script, a last picture at `seconds`; what it said. */
function run(l, name, steps, seconds, extra) {
  steps = [...PLACE, ...steps];
  const scene = join(out, `${name}.scene.json`);
  writeFileSync(scene, JSON.stringify(withSaved(l, fixture(l))));
  const shot = join(out, `${name}.shot.png`);
  const r = launchShellSync(bin, ["--fixture", scene, "--input", steps.join("; "), "--shot", shot, String(seconds)], { env: environment(l, extra), encoding: "utf8", timeout: (seconds + 30) * 1000 });
  writeFileSync(join(out, `${name}.log`), r.stderr ?? "");
  if (r.status !== 0) throw new Error(`${name}: the window ended with ${r.status}: ${(r.stderr ?? "").slice(-600)}`);
  return r.stderr ?? "";
}

/** The picture step for a look: over glass, with the window's material (the sidebar is glass). */
const picture = (l, path) => `${l.glass ? "picture-material" : "picture"} ${path}`;

/** How far one page scrolls the list (logical pixels): what stays in sight of the page before. */
const PAGE = 640;

/** A picture and where everything was drawn, page by page down the list (`pages`: the list
 * scrolled by two fingers between them; `name.png`, then `name-2.png`…); `before`: steps first. */
function shot(l, name = nameOf(l), before = [], pages = Number(options.pages ?? 1)) {
  const extra = options.steps ? options.steps.split(";").map((x) => x.trim()) : [];
  if (l.hover) return hovered(l, name, [...before, ...extra]);
  const files = Array.from({ length: pages }, (_, k) => [join(out, `${name}${k ? `-${k + 1}` : ""}.png`), join(out, `${name}${k ? `-${k + 1}` : ""}.json`)]);
  const steps = [`wait ${SETTLE}`, ...before, ...extra];
  files.forEach(([png, geo], k) => {
    if (k) steps.push(...Array.from({ length: PAGE / 160 }, () => [`wheel ${l.width / 2 + 60} 500 0 -160`, "wait 40"]).flat(), "wait 1500");
    steps.push(picture(l, png), `geometry ${geo}`);
  });
  run(l, name, [...steps, "wait 300"], SETTLE / 1000 + 4 + pages * 1.5);
  return taken(l, name, files);
}

function taken(l, name, files) {
  const shots = files.map(([png, geo]) => ({ png, geometry: JSON.parse(readFileSync(geo, "utf8")), image: readPng(readFileSync(png)) }));
  const { geometry, image } = shots[0];
  if (l.lens) lens(image, geometry, `chat:${l.lens}`, join(out, `${name}-lente.png`));
  console.log(`${name}: ${shots.map((x) => x.png).join(" ")} (${image.width}×${image.height}, scale ${geometry.scale})`);
  return { ...shots[0], shots };
}

/** Whether a row is drawn lit: its ground against the list's in the point above it. */
function lit(image, geometry, key) {
  const box = geometry.placed[key];
  if (!box) return false;
  const s = geometry.scale;
  const [a, b] = [pixel(image, (box[0] + 2) * s, (box[1] + box[3] / 2) * s), pixel(image, (box[0] + box[2] / 2) * s, box[1] * s - 1)];
  return Math.abs(a[0] + a[1] + a[2] - b[0] - b[1] - b[2]) >= 9;
}

/** A row under the pointer. Tried up to three times in the same window, the pointer away and
 * back between them: a script's hover in a covered check window sometimes leaves the row unlit
 * (GPUI's hover style not applied though the row's hover listener ran, its card coming), a
 * whole window at a time: the first picture where the row is lit is kept, a window where it
 * never is opened once more, and a scene that never sees it lit says so. The
 * picture is taken before the row's hover card comes (cards.rs: 350 ms), which would cover it. */
function hovered(l, name, before) {
  const tries = [1, 2, 3].map((k) => [join(out, `${name}.try${k}.png`), join(out, `${name}.try${k}.json`)]);
  const steps = [`wait ${SETTLE}`, ...before];
  for (const [png, geo] of tries) steps.push("move 900 600", "wait 200", `hover chat:${l.hover}`, "wait 100", picture(l, png), `geometry ${geo}`);
  let good = null;
  // A window where it never lights is opened once more.
  for (let window = 0; window < 2 && !good; window++) {
    run(l, name, [...steps, "wait 300"], SETTLE / 1000 + 6);
    good = tries.find(([png, geo]) => lit(readPng(readFileSync(png)), JSON.parse(readFileSync(geo, "utf8")), `chat:${l.hover}`)) ?? null;
  }
  if (!good) console.log(`${name}: the row ${l.hover} was never drawn lit under the pointer (two windows, three tries each)`);
  const [png, geo] = good ?? tries[0];
  writeFileSync(join(out, `${name}.png`), readFileSync(png));
  writeFileSync(join(out, `${name}.json`), readFileSync(geo));
  return taken(l, name, [[join(out, `${name}.png`), join(out, `${name}.json`)]]);
}

/** A row's two top corners, ×8, side by side in one picture. */
function lens(image, geometry, key, path) {
  const box = geometry.placed[key];
  if (!box) throw new Error(`${key} was not drawn`);
  const s = geometry.scale;
  const side = 14;
  const left = crop(image, [(box[0] - 4) * s, (box[1] - 4) * s, side * s, side * s], 8);
  const right = crop(image, [(box[0] + box[2] - side + 4) * s, (box[1] - 4) * s, side * s, side * s], 8);
  const both = { width: left.width * 2 + 16, height: left.height, data: Buffer.alloc((left.width * 2 + 16) * left.height * 4, 255) };
  for (let y = 0; y < left.height; y++) {
    left.data.copy(both.data, y * both.width * 4, y * left.width * 4, (y + 1) * left.width * 4);
    right.data.copy(both.data, (y * both.width + left.width + 16) * 4, y * right.width * 4, (y + 1) * right.width * 4);
  }
  writeFileSync(path, writePng(both));
  return path;
}

/** The radius of a row's surface at its top-left and top-right corners, as drawn. */
function radii(image, geometry, key) {
  const box = geometry.placed[key];
  const s = geometry.scale;
  const px = box.map((v) => v * s);
  // The ground: the list's own, in the 1 point between this row and the one above it.
  const ground = pixel(image, px[0] + px[2] / 2, px[1] - 1);
  const fill = pixel(image, px[0] + 4, px[1] + px[3] / 2);
  const fillRight = pixel(image, px[0] + px[2] - 4, px[1] + px[3] / 2);
  const left = corner(image, px, { ground, fill, side: "left" });
  const right = corner(image, px, { ground, fill: fillRight, side: "right" });
  const pt = (r) => (r == null ? null : Number((r / s).toFixed(2)));
  return { key, fill, ground, left: { ...left, points: pt(left.radius) }, right: { ...right, points: pt(right.radius) } };
}

function measured(l) {
  const name = `${nameOf(l)}-misure`;
  const { shots } = shot(l, name, [], Number(options.pages ?? 3));
  // Each row from the first page that shows it whole.
  const rows = new Map();
  for (const { geometry, image } of shots) {
    const height = geometry.viewport[1];
    const list = geometry.placed["sb-rows"];
    const seen = { ...geometry, placed: Object.fromEntries(Object.entries(geometry.placed).filter(([k, b]) => !/^(chat|group):/.test(k) || (b[1] >= 0 && b[1] + b[3] <= height))) };
    for (const r of measure(seen, image)) if (!rows.has(r.id)) rows.set(r.id, { ...r, y: r.y - list[1] });
  }
  const all = [...rows.values()].sort((a, b) => a.y - b.y);
  const text = report(all);
  writeFileSync(join(out, `${name}.txt`), text + "\n");
  writeFileSync(join(out, `${name}.rows.json`), JSON.stringify(all, null, 1));
  console.log(text);
}

/** The active row against a hovered one: corners and lenses. */
function corners(l) {
  const name = `${nameOf({ ...l, hover: undefined })}-angoli`;
  const c = catalogue(l.data);
  const active = l.active ?? c.selected;
  let hover = l.hover;
  if (!hover) {
    // The first row drawn below the active one: a picture first, to know where rows are.
    const { geometry } = shot({ ...l, hover: undefined }, `${name}-prima`);
    const a = geometry.placed[`chat:${active}`];
    const below = Object.entries(geometry.placed).filter(([k, b]) => /^chat:[^#]+$/.test(k) && b[1] > a[1] + 30 && Math.abs(b[2] - a[2]) < 0.5).sort((x, y) => x[1][1] - y[1][1])[0];
    hover = below[0].slice(5);
  }
  const { geometry, image } = shot({ ...l, hover }, name);
  const report = { active: radii(image, geometry, `chat:${active}`), hover: radii(image, geometry, `chat:${hover}`) };
  lens(image, geometry, `chat:${active}`, join(out, `${name}-attiva.png`));
  lens(image, geometry, `chat:${hover}`, join(out, `${name}-hover.png`));
  writeFileSync(join(out, `${name}.txt`), JSON.stringify(report, null, 1) + "\n");
  for (const [k, v] of Object.entries(report)) console.log(`${name} ${k} ${v.key}: fill ${v.fill} on ${v.ground} · radius left ${v.left.points} pt (fit error ${v.left.error}), right ${v.right.points} pt · insets ${v.left.insets.slice(0, 10).join(" ")}`);
  return report;
}

/** The input steps of a film's actions. */
function actions(list) {
  return list.flatMap((a) => {
    const [verb, x, y] = a.split(":");
    const arg = a.slice(verb.length + 1);
    if (verb === "press") return [`press ${arg}`];
    if (verb === "hover") return [`hover ${arg}`];
    if (verb === "wait") return [`wait ${Number(x)}`];
    if (verb === "key") return [`key ${arg}`];
    if (verb === "walk") return [`walk ${x}`];
    if (verb === "view") return [`view ${x}`];
    // A fixture's chat starts, ends or fails a turn (turn:end:<id>): a state born, a group change.
    if (verb === "turn") return [`turn ${x} ${arg.slice(x.length + 1)}`];
    // A press, a move and a release from one point to another (window points): a real drag.
    if (verb === "drag") return [`drag ${arg.split(":").map(Number).join(" ")}`];
    if (verb === "open") return arg.slice(x.length + 1).split("|").flatMap((id) => [`press-now chat:${id}`, `wait ${Number(x)}`]);
    if (verb === "swipe") return Array.from({ length: Math.abs(Number(x)) }, () => [`key ctrl-cmd-${Number(x) < 0 ? "left" : "right"}`, `wait ${Number(y)}`]).flat();
    throw new Error(`no action ${a}`);
  });
}

function film(l) {
  const name = `${nameOf(l)}-film-${(options.do ?? "").replace(/[^a-z0-9]+/gi, "-").slice(0, 40)}`;
  const dir = join(out, name);
  const ms = Math.min(3000, Number(options.ms ?? 1500));
  const geo = join(out, `${name}.json`);
  const dump = join(out, `${name}.motion`);
  writeFileSync(dump, "");
  const log = run(l, name, [`wait ${SETTLE}`, `geometry ${geo}`, "say film-start", `film ${dir} ${ms}`, "wait 60", ...actions((options.do ?? "").split(",").filter(Boolean)), `wait ${ms + 600}`, "say film-end"], SETTLE / 1000 + ms / 1000 + 6, { CADREGA_MOTION_DUMP: dump });
  const seen = sights(log);
  const inSight = seen["film-start"] === true && seen["film-end"] === true;
  // What moved, frame by frame, as the shell computed it (motion.rs `dump`: a group's fold).
  const moved = readFileSync(dump, "utf8").trim();
  if (moved) console.log(`${name}: motion (what seconds value)\n${moved.split("\n").slice(0, 60).join("\n")}`);
  const geometry = JSON.parse(readFileSync(geo, "utf8"));
  const frames = readdirSync(dir).filter((f) => f.endsWith(".png")).sort();
  const s = geometry.scale;
  const list = geometry.placed["sb-rows"];
  const area = [0, 0, (list[0] + list[2] + 12) * s, WINDOW[1] * s];
  let previous = null;
  const lines = [];
  for (const f of frames) {
    const image = readPng(readFileSync(join(dir, f)));
    const d = previous ? difference(previous, image, { area: area.map((v, i) => (i === 3 ? Math.min(v, image.height) : v)) }) : null;
    const box = d?.boxes.length ? `y ${Math.min(...d.boxes.map((b) => b.y0))}–${Math.max(...d.boxes.map((b) => b.y1))}` : "";
    lines.push(`${f.replace(".png", "").padStart(9)} ms  ${d ? `${String(d.count).padStart(7)} px changed ${box}` : "first"}`);
    previous = image;
  }
  // A window out of sight draws no frame of its own: its film says nothing (and is not reported).
  const head = inSight ? `${name}: ${frames.length} frames in ${dir}, the window in sight` : `${name}: the window was NOT in sight: its film does not count (place=… on a free screen)`;
  writeFileSync(join(out, `${name}.txt`), [head, ...(inSight ? lines : [])].join("\n") + "\n");
  console.log(inSight ? `${head}\n${lines.join("\n")}` : head);
}

function diff(l) {
  const name = `${nameOf(l)}-diff`;
  const gap = Number(options.gap ?? 2000);
  const [a, b, geo] = [join(out, `${name}-a.png`), join(out, `${name}-b.png`), join(out, `${name}.json`)];
  run(l, name, [`wait ${SETTLE}`, `geometry ${geo}`, picture(l, a), `wait ${gap}`, picture(l, b)], SETTLE / 1000 + gap / 1000 + 4);
  const geometry = JSON.parse(readFileSync(geo, "utf8"));
  const s = geometry.scale;
  const list = geometry.placed["sb-rows"];
  const [ia, ib] = [readPng(readFileSync(a)), readPng(readFileSync(b))];
  const d = difference(ia, ib, { area: [0, 0, Math.min(ia.width, (list[0] + list[2] + 12) * s), ia.height] });
  const rows = Object.entries(geometry.placed).filter(([k]) => /^(chat|group):[^#]+$/.test(k));
  const where = d.boxes.map((bx) => {
    const y = (bx.y0 + bx.y1) / 2 / s;
    const row = rows.find(([, r]) => y >= r[1] && y <= r[1] + r[3]);
    return `${row ? row[0] : "?"} x ${(bx.x0 / s).toFixed(1)}–${(bx.x1 / s).toFixed(1)} y ${(bx.y0 / s).toFixed(1)}–${(bx.y1 / s).toFixed(1)}`;
  });
  const text = `${name}: ${gap} ms apart, ${d.count} pixels changed in the sidebar\n${where.join("\n")}`;
  writeFileSync(join(out, `${name}.txt`), text + "\n");
  console.log(text);
}

/** Frames drawn at rest, then while a hover changes something (proof that the window draws). */
async function resting(l, seconds = Number(options.seconds ?? 10)) {
  const name = `${nameOf(l)}-riposo`;
  const times = join(out, `${name}.frames`);
  writeFileSync(times, "");
  const scene = join(out, `${name}.scene.json`);
  writeFileSync(scene, JSON.stringify(withSaved(l, fixture(l))));
  const c = catalogue(l.data);
  // In «Per dopo» a row it lists.
  const listed = l.view === "later" ? savedOf(l.data).map((x) => x.id) : null;
  const probe = c.bootstrap.conversations.find((x) => x.id !== (l.active ?? c.selected) && !x.orchestra && (!listed || listed.includes(x.id)))?.id;
  const steps = [...PLACE, `wait ${SETTLE + 1200}`, "say rest-start", `wait ${seconds * 1000}`, "say rest-end", `hover chat:${probe}`, "wait 500", "move 900 600", "wait 500", "say proof-end"];
  const child = launchShell(bin, ["--fixture", scene, "--input", steps.join("; "), "--shot", join(out, `${name}.png`), String((SETTLE + 1200) / 1000 + seconds + 2.5)], {
    env: environment(l, { CADREGA_SIDEBAR_TIMES: times }), stdio: ["ignore", "ignore", "pipe"],
  });
  const marks = {};
  const count = () => (existsSync(times) ? readFileSync(times, "utf8").split("\n").filter(Boolean).length : 0);
  createInterface({ input: child.stderr }).on("line", (line) => {
    const m = /^say ([\w-]+): .*in sight (true|false)/.exec(line);
    if (m) marks[m[1]] = { frames: count(), sight: m[2] === "true", at: performance.now() };
  });
  await new Promise((done) => child.once("exit", done));
  const [a, b, p] = [marks["rest-start"], marks["rest-end"], marks["proof-end"]];
  if (!a || !b || !p) throw new Error(`${name}: the window did not say its moments (${Object.keys(marks)})`);
  const secs = (b.at - a.at) / 1000;
  const result = { name, seconds: Number(secs.toFixed(2)), restFrames: b.frames - a.frames, perSecond: Number(((b.frames - a.frames) / secs).toFixed(2)), proofFrames: p.frames - b.frames, inSight: a.sight && b.sight };
  writeFileSync(join(out, `${name}.txt`), JSON.stringify(result) + "\n");
  console.log(result.inSight ? `${name}: ${result.restFrames} frames in ${result.seconds} s at rest (${result.perSecond}/s), ${result.proofFrames} for a hover after, the window in sight` : `${name}: the window was NOT in sight: the count does not stand`);
  return result;
}

/** A long list scrolled, with the rows out of sight as spacers and with every row drawn. */
function scrolled(l) {
  const results = {};
  for (const [mode, extra] of [["spaziate", {}], ["tutte", { CADREGA_SIDEBAR_ALL: "1" }]]) {
    const name = `${nameOf(l)}-scorre-${mode}`;
    const times = join(out, `${name}.frames`);
    writeFileSync(times, "");
    const wheel = (dy) => Array.from({ length: 20 }, () => [`wheel ${l.width / 2 + 60} 500 0 ${dy}`, "wait 30"]).flat();
    const half = join(out, `${name}-metà.png`);
    run(l, name, [`wait ${SETTLE}`, "say scroll-start", ...wheel(-160), "wait 400", picture(l, half), ...wheel(160), "say scroll-end", "wait 300"], SETTLE / 1000 + 8, { ...extra, CADREGA_SIDEBAR_TIMES: times });
    const lines = readFileSync(times, "utf8").trim().split("\n").filter(Boolean).map((x) => x.split(" ").map(Number));
    const moving = lines.filter(([t]) => t > SETTLE / 1000 - 0.2);
    const stat = (k) => {
      const v = moving.map((r) => r[k]).sort((a, b) => a - b);
      return { mean: v.reduce((a, b) => a + b, 0) / Math.max(1, v.length) / 1000, median: (v[Math.floor(v.length / 2)] ?? 0) / 1000, p95: (v[Math.floor(0.95 * v.length)] ?? 0) / 1000 };
    };
    results[mode] = { frames: moving.length, built: stat(1), laid: stat(2), frame: stat(3), rows: moving.reduce((a, r) => a + r[4], 0) / Math.max(1, moving.length), half };
    const r = results[mode];
    const say = (x) => `${x.median.toFixed(2)} ms (mean ${x.mean.toFixed(2)}, p95 ${x.p95.toFixed(2)})`;
    console.log(`${name}: ${r.frames} frames · sidebar built ${say(r.built)} · its layout and paint ${say(r.laid)} · frame ${say(r.frame)} · rows ${r.rows.toFixed(0)}`);
  }
  const [a, b] = [readPng(readFileSync(results.spaziate.half)), readPng(readFileSync(results.tutte.half))];
  const geo = 2 * (l.width + 20);
  const d = difference(a, b, { area: [0, 0, Math.min(a.width, geo * (a.width / 2900)), a.height] });
  console.log(`halfway, spacers against every row drawn: ${d.count} pixels of the sidebar differ`);
}

/** The «before» of the sidebar implementation: both views in every look, a row hovered and one
 * active, the corners of the active row against a hovered one in Flat and Fumé, and rest. */
async function prima() {
  const looks = [];
  for (const view of ["projects", "activity"])
    for (const mode of ["dark", "light"])
      for (const [style, glass] of [["flat", false], ["fume", false], ["flat", true]]) looks.push({ view, mode, style, glass: glass ? "1" : "0" });
  for (const o of looks) {
    const l = lookOf({ ...options, ...o });
    shot({ ...l, hover: l.view === "activity" ? "d-1" : "b-solo-pr" });
  }
  for (const view of ["projects", "activity"]) {
    for (const style of ["flat", "fume"]) corners(lookOf({ ...options, view, style, mode: "dark", glass: "0" }));
    measured(lookOf({ ...options, view, mode: "dark", style: "flat", glass: "0" }));
    measured(lookOf({ ...options, view, mode: "dark", style: "flat", glass: "0", width: "narrow" }));
  }
  shot(lookOf({ ...options, view: "projects", scale: "1", name: "projects-dark-flat-1x" }));
  for (const view of ["projects", "activity"]) {
    await resting(lookOf({ ...options, view, data: "riposo" }));
    await resting(lookOf({ ...options, view }));
  }
}

if (!what || !options.out) throw new Error("node scripts/shell/sidebar-scene.mjs <shot|measure|corners|film|diff|rest|scroll|prima> out=<folder> [look…]");
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "non-seminabile.txt"), UNSEEDABLE.join("\n") + "\n");
const look = lookOf(options);
switch (what) {
  case "shot": shot(look); break;
  case "measure": measured(look); break;
  case "corners": corners(look); break;
  case "film": film(look); break;
  case "diff": diff(look); break;
  case "rest": await resting(look); break;
  case "scroll": scrolled(look); break;
  case "prima": await prima(); break;
  default: throw new Error(`no ${what}`);
}
