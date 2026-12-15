import { useId, type CSSProperties } from "react";
import type { ExecutionSummary, Provider } from "@cadrega/contracts";
import {
  executionNature,
  type ExecutionNature,
} from "../../../packages/client/src/work-log";
import { ChatMark } from "./orchestraChats";
import { useCell } from "./ui";
import { agentTint } from "./agentTint";
import { dotInk, type Shade } from "./agentShades";
import "./agent-avatar.css";

/** An agent's shades when the switch is on: its account's, in both themes (the CSS picks one). */
type Tones = { dark: Shade[]; light: Shade[] } | undefined;

/**
 * The agents' marks. A Claude subagent is one of Claude Code's pixel
 * creatures, an OpenCode one a creature of OpenCode's monolith; any other
 * agent a shape of the generic family. Shape and colour
 * are drawn apart from the execution's id, so an agent keeps its mark for ever
 * and a chat rarely shows the same one twice. While an agent works its mark
 * moves: the creature steps, the shape's centre breathes.
 */
const hash = (id: string) => {
  let h = 0;
  for (const char of id) h = (h * 31 + char.charCodeAt(0)) >>> 0;
  return h;
};

// ── Claude Code: creatures on a 12 × 12 grid, two units a pixel ───────────────
// "#" is a pixel, "." a hole: eyes show the ground behind. `step` replaces some
// rows in the second frame of the walk.
type Creature = { rows: string[]; step: Record<number, string> };
const CREATURES: Creature[] = [
  // Clawd, Claude Code's own
  {
    rows: [
      "............",
      "............",
      "..########..",
      "..########..",
      "..#.####.#..",
      "..#.####.#..",
      "############",
      "############",
      "..########..",
      "..#.#..#.#..",
      "..#.#..#.#..",
      "............",
    ],
    step: { 9: ".#.#....#.#.", 10: ".#.#....#.#." },
  },
  // antenna
  {
    rows: [
      ".....##.....",
      "......#.....",
      "...######...",
      "...#.##.#...",
      "...######...",
      ".##########.",
      ".##########.",
      "...######...",
      "...######...",
      "...#....#...",
      "...#....#...",
      "............",
    ],
    step: { 0: "......##....", 9: "..#......#..", 10: "..#......#.." },
  },
  // spark
  {
    rows: [
      ".....##.....",
      ".....##.....",
      ".##..##..##.",
      ".###.##.###.",
      "..########..",
      "#####..#####",
      "#####..#####",
      "..########..",
      ".###.##.###.",
      ".##..##..##.",
      ".....##.....",
      ".....##.....",
    ],
    step: {
      0: "............",
      2: "..#..##..#..",
      9: "..#..##..#..",
      11: "............",
    },
  },
  // ghost
  {
    rows: [
      "............",
      "....####....",
      "..########..",
      ".##########.",
      ".##.####.##.",
      ".##.####.##.",
      ".##########.",
      ".##########.",
      ".##########.",
      ".##########.",
      ".#.#.#.#.#..",
      "............",
    ],
    step: { 10: "..#.#.#.#.#." },
  },
  // waving
  {
    rows: [
      "............",
      "##........##",
      "##........##",
      ".##########.",
      "..#.####.#..",
      "..#.####.#..",
      "..########..",
      "..########..",
      "..########..",
      "..#.#..#.#..",
      "..#.#..#.#..",
      "............",
    ],
    step: {
      1: "............",
      2: "............",
      3: "..########..",
      6: "############",
    },
  },
  // crab
  {
    rows: [
      "............",
      "##........##",
      "##........##",
      ".#..####..#.",
      ".##########.",
      "..#.####.#..",
      "..#.####.#..",
      "..########..",
      "..########..",
      ".#.#....#.#.",
      "#..#....#..#",
      "............",
    ],
    step: { 1: ".##......##.", 2: ".##......##." },
  },
  // octopus
  {
    rows: [
      "............",
      "....####....",
      "..########..",
      ".##########.",
      ".##.####.##.",
      ".##.####.##.",
      ".##########.",
      "..########..",
      ".#.#.##.#.#.",
      "#..#.##.#..#",
      "#...#..#...#",
      "............",
    ],
    step: { 9: ".#.#.##.#.#.", 10: ".#..#..#..#." },
  },
  // robot
  {
    rows: [
      ".....##.....",
      ".....##.....",
      ".##########.",
      ".##########.",
      ".##..##..##.",
      ".##..##..##.",
      ".##########.",
      ".###....###.",
      ".##########.",
      "...##..##...",
      "...##..##...",
      "............",
    ],
    step: { 0: "............", 7: ".##########." },
  },
  // cat
  {
    rows: [
      "............",
      ".#........#.",
      ".##......##.",
      ".###....###.",
      ".##########.",
      ".##.####.##.",
      ".##.####.##.",
      ".##########.",
      ".####..####.",
      "..########..",
      "...#....#...",
      "............",
    ],
    step: { 5: ".##########.", 10: "..#......#.." },
  },
  // mushroom
  {
    rows: [
      "............",
      "....####....",
      "..########..",
      ".##.####.##.",
      "############",
      "############",
      "....####....",
      "...#.##.#...",
      "...######...",
      "...######...",
      "...#....#...",
      "............",
    ],
    step: { 10: "..#......#.." },
  },
  // invader
  {
    rows: [
      "............",
      "............",
      ".....##.....",
      "....####....",
      "...######...",
      "..##.##.##..",
      "..########..",
      "....#..#....",
      "...#.##.#...",
      "..#.#..#.#..",
      "............",
      "............",
    ],
    step: { 7: "...#.##.#...", 8: "..#......#..", 9: "...#....#..." },
  },
  // chick
  {
    rows: [
      "............",
      ".....##.....",
      "....####....",
      "..########..",
      ".##..##..##.",
      ".##..##..##.",
      ".##########.",
      ".##########.",
      "..########..",
      "...##..##...",
      "............",
      "............",
    ],
    step: { 4: ".##########.", 9: "..##....##.." },
  },
];
/** Claude's warm palette: terracotta, peach, coral, kraft, clay, sand and kin. */
const CLAUDE_COLOURS = [
  "#D97757",
  "#EBA47E",
  "#E0886B",
  "#C9AE88",
  "#B95E3D",
  "#E3C9A0",
  "#C76B4A",
  "#E8A091",
  "#D4A35C",
  "#A8714F",
  "#F0A58A",
  "#D8C6AE",
];
/**
 * A creature as one path: runs of pixels side by side in a single shape, so no
 * seam shows between rows at sizes that are not whole pixels. `ink` is the
 * character it draws: Claude's creatures draw "#" alone, OpenCode's draw "#"
 * and "=" as two paths.
 */
function pixels(rows: string[], ink = "#") {
  let d = "";
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      if (row[x] !== ink) {
        x++;
        continue;
      }
      const start = x;
      while (row[x] === ink) x++;
      d += `M${start * 2} ${y * 2}h${(x - start) * 2}v2h-${(x - start) * 2}Z`;
    }
  });
  return d;
}
const PIXELS = CREATURES.map((c) => ({
  rest: pixels(c.rows),
  step: pixels(c.rows.map((row, y) => c.step[y] ?? row)),
}));
function PixelCreature({
  id,
  size,
  live,
  tones,
}: {
  id: string;
  size: number;
  live: boolean;
  tones: Tones;
}) {
  const h = hash(id);
  const art = PIXELS[h % PIXELS.length]!;
  const index = Math.floor(h / PIXELS.length) % CLAUDE_COLOURS.length;
  const colour = CLAUDE_COLOURS[index];
  // In its account's colour: the same creature, a shade of the account for each theme.
  const tint = tones
    ? ({ "--agent-fill-dark": tones.dark[index]!.fill, "--agent-fill-light": tones.light[index]!.fill } as CSSProperties)
    : undefined;
  const tinted = tones ? " is-tinted" : "";
  const paint = tones ? { style: { fill: "var(--agent-fill)" } } : { fill: colour };
  // Whole pixels only where a pixel lands on whole device pixels.
  const crisp = size % 6 === 0 ? "crispEdges" : undefined;
  const frame = (d: string, className?: string) => (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" shapeRendering={crisp} aria-hidden="true">
      <path {...paint} d={d} />
    </svg>
  );
  if (!live)
    return (
      <svg className={`agent-mark is-pixel${tinted}`} width={size} height={size} viewBox="0 0 24 24" shapeRendering={crisp} style={tint} aria-hidden="true">
        <g {...paint}>
          <path className="agent-step-a" d={art.rest} />
        </g>
      </svg>
    );
  // Working, its two frames are two layers whose opacity steps: the compositor's, not the page's
  // (an SVG's own parts animated made the page lay itself out at every frame: «Quanto costa»).
  // The account's shades ride on the box, and its frames take them.
  return (
    <span className={`agent-mark is-pixel is-live${tinted} agent-layers`} style={{ width: size, height: size, ...tint }} aria-hidden="true">
      {frame(art.rest, "agent-step-a")}
      {frame(art.step, "agent-step-b")}
    </span>
  );
}

// ── OpenCode: the monolith's creatures, the same grid in two tones ───────────
// Its logo is a thick frame with an empty window above and a recessed block
// below; on this grid the logo is Mono, rows 0 to 9. "#" is the frame, "=" the
// recessed block, drawn in the frame's colour at OPENCODE_INNER, "." a hole.
// Every creature has a block in both frames and stands on row 10, but Kapsula
// (it floats) and Scintilla (its rays). AgentAvatar.tint.test.ts holds them to
// the creature sheet's fixtures, as the native shell's avatar.rs is held.
export const OPENCODE_CREATURES: Creature[] = [
  // Mono, the monolith walking: its window two eyes, its core in the belly; its feet go wide to narrow
  {
    rows: [
      "..########..",
      "..########..",
      "..##.##.##..",
      "..##.##.##..",
      "..##====##..",
      "..##====##..",
      "..##====##..",
      "..##====##..",
      "..########..",
      "..########..",
      "..##....##..",
      "............",
    ],
    step: { 10: "...##..##..." },
  },
  // Cubo, a square terminal whose screen is its face; it hops a cell, feet tucked
  {
    rows: [
      "............",
      "............",
      ".##########.",
      ".#========#.",
      ".#=.====.=#.",
      ".#=.====.=#.",
      ".#========#.",
      ".##########.",
      ".##########.",
      ".##########.",
      ".##......##.",
      "............",
    ],
    step: {
      1: ".##########.",
      2: ".#========#.",
      3: ".#=.====.=#.",
      5: ".#========#.",
      6: ".##########.",
      9: "..##....##..",
      10: "............",
    },
  },
  // Visore, a helmet behind its visor; its eyes scan two cells
  {
    rows: [
      "............",
      "...######...",
      "..########..",
      ".##########.",
      ".#=.==.===#.",
      ".#=.==.===#.",
      ".##########.",
      "..########..",
      "...######...",
      "...#....#...",
      "..##....##..",
      "............",
    ],
    step: { 4: ".#===.==.=#.", 5: ".#===.==.=#." },
  },
  // Torre, a narrow tower with a lift in its shaft; the lift goes down two cells
  {
    rows: [
      "...##..##...",
      "...######...",
      "...#.##.#...",
      "...######...",
      "...##..##...",
      "...##==##...",
      "...##==##...",
      "...##..##...",
      "...##..##...",
      "...######...",
      "...##..##...",
      "............",
    ],
    step: { 5: "...##..##...", 6: "...##..##...", 7: "...##==##...", 8: "...##==##..." },
  },
  // Doppia, two twin monoliths face to face; they hop in turn
  {
    rows: [
      "............",
      "............",
      ".####.......",
      ".##.#..####.",
      ".####..#.##.",
      ".#==#..####.",
      ".#==#..#==#.",
      ".#==#..#==#.",
      ".####..#==#.",
      ".#..#..####.",
      ".......#..#.",
      "............",
    ],
    step: {
      2: ".......####.",
      3: ".####..#.##.",
      4: ".##.#..####.",
      5: ".####..#==#.",
      8: ".#==#..####.",
      9: ".####..#..#.",
      10: ".#..#.......",
    },
  },
  // Antenna, a radio with a square beacon; the beacon lights and bends, a foot lifts
  {
    rows: [
      "....####....",
      "....#==#....",
      ".....##.....",
      ".##########.",
      ".##.####.##.",
      ".##.####.##.",
      ".##########.",
      ".###====###.",
      ".##########.",
      "..##....##..",
      "..##....##..",
      "............",
    ],
    step: { 0: ".....####...", 1: ".....####...", 9: "...##..##..." },
  },
  // Granchio, a square crab with pincers; its claws close, its legs step
  {
    rows: [
      "##........##",
      "#.#......#.#",
      "###......###",
      ".#..####..#.",
      ".##########.",
      "..#.####.#..",
      "..#.####.#..",
      "..##====##..",
      "..########..",
      ".#.#....#.#.",
      "#..#....#..#",
      "............",
    ],
    step: { 0: ".##......##.", 9: "..#.#..#.#..", 10: ".#..#..#..#." },
  },
  // Sentinella, a tall guard with one eye in its slit; the lid closes
  {
    rows: [
      "....####....",
      "...######...",
      "...#=..=#...",
      "...######...",
      ".##########.",
      ".#.######.#.",
      ".#.##==##.#.",
      ".#.##==##.#.",
      "...######...",
      "...##..##...",
      "...##..##...",
      "............",
    ],
    step: { 2: "...#====#..." },
  },
  // Arco, an arch with its keystone, pillars for legs; it lifts the other pillar
  {
    rows: [
      "............",
      "...######...",
      "..###==###..",
      ".####==####.",
      ".##.####.##.",
      ".##.####.##.",
      ".##########.",
      ".###....###.",
      ".##......##.",
      ".##......##.",
      ".##.........",
      "............",
    ],
    step: { 10: ".........##." },
  },
  // Pilone, a stepped totem with two cores; its head springs up
  {
    rows: [
      "............",
      "...######...",
      "...#.##.#...",
      "...######...",
      "..########..",
      "..##====##..",
      "..########..",
      ".##########.",
      ".###====###.",
      ".##########.",
      ".##......##.",
      "............",
    ],
    step: { 0: "...######...", 1: "...#.##.#...", 2: "...######...", 3: ".....##....." },
  },
  // Kapsula, a floating capsule with porthole and thrusters; it rises a cell, its flames grow
  {
    rows: [
      "............",
      "............",
      "..########..",
      ".##########.",
      "##=.====.=##",
      "##========##",
      ".##########.",
      "..########..",
      "...==..==...",
      "....=..=....",
      "............",
      "............",
    ],
    step: {
      1: "..########..",
      2: ".##########.",
      3: "##=.====.=##",
      4: "##========##",
      5: ".##########.",
      6: "..########..",
      7: "...==..==...",
      10: "....=..=....",
    },
  },
  // Scintilla, a core with eyes and four rays; the rays turn from straight to diagonal
  {
    rows: [
      ".....##.....",
      ".....##.....",
      "............",
      "...######...",
      "...#.##.#...",
      "##.##==##.##",
      "##.##==##.##",
      "...######...",
      "............",
      ".....##.....",
      ".....##.....",
      "............",
    ],
    step: {
      0: "............",
      1: ".##......##.",
      2: ".##......##.",
      5: "...##==##...",
      6: "...##==##...",
      8: ".##......##.",
      9: ".##......##.",
      10: "............",
    },
  },
];
/**
 * OpenCode's graphite, one shade a theme: four temperatures (OpenCode's neutral,
 * warm stone, cool titanium, zinc) at three lightnesses, set so two neighbours
 * never look alike; the first is the frame of OpenCode's own mark. Each keeps
 * 3:1 on its theme's page, so Claude's light filter stays off them.
 */
export const OPENCODE_DARK = ["#F1ECEC", "#BAC4CE", "#A99C90", "#E3E5EA", "#C9C3C2", "#93A0AC", "#EEE6DB", "#B9BBC3", "#A39C9C", "#DCE5EE", "#CBBFB2", "#9B9DA6"];
export const OPENCODE_LIGHT = ["#211E1E", "#38434E", "#6B5E52", "#1D1F25", "#3E3838", "#56636F", "#2B241D", "#3A3C45", "#625A5A", "#1B2630", "#4A3F34", "#5A5D67"];
/** The recessed block: the frame's colour toward the ground, as the logo draws it. */
export const OPENCODE_INNER = 0.38;
/** Each creature's frames, its frame's path and its block's. */
const OPENCODE_PIXELS = OPENCODE_CREATURES.map((c) => {
  const step = c.rows.map((row, y) => c.step[y] ?? row);
  return { rest: [pixels(c.rows), pixels(c.rows, "=")], step: [pixels(step), pixels(step, "=")] };
});
function OpenCodeCreature({
  id,
  size,
  live,
  tones,
}: {
  id: string;
  size: number;
  live: boolean;
  tones: Tones;
}) {
  const h = hash(id);
  const art = OPENCODE_PIXELS[h % OPENCODE_PIXELS.length]!;
  const index = Math.floor(h / OPENCODE_PIXELS.length) % OPENCODE_DARK.length;
  // Always through the theme's variables: its graphite, or its account's shades with the
  // switch on, one for each theme, and the CSS picks one (`.is-tinted`, no light filter).
  const tint = {
    "--agent-fill-dark": tones ? tones.dark[index]!.fill : OPENCODE_DARK[index],
    "--agent-fill-light": tones ? tones.light[index]!.fill : OPENCODE_LIGHT[index],
  } as CSSProperties;
  const crisp = size % 6 === 0 ? "crispEdges" : undefined;
  const body = ([frame, block]: string[], className?: string) => (
    <g className={className} style={{ fill: "var(--agent-fill)" }}>
      <path d={frame} />
      <path fillOpacity={OPENCODE_INNER} d={block} />
    </g>
  );
  if (!live)
    return (
      <svg className="agent-mark is-pixel is-opencode is-tinted" width={size} height={size} viewBox="0 0 24 24" shapeRendering={crisp} style={tint} aria-hidden="true">
        {body(art.rest)}
      </svg>
    );
  // Working, its two frames are two layers whose opacity steps, as Claude's creatures do.
  const frame = (d: string[], className: string) => (
    <svg className={className} width={size} height={size} viewBox="0 0 24 24" shapeRendering={crisp} aria-hidden="true">
      {body(d)}
    </svg>
  );
  return (
    <span className="agent-mark is-pixel is-opencode is-live is-tinted agent-layers" style={{ width: size, height: size, ...tint }} aria-hidden="true">
      {frame(art.rest, "agent-step-a")}
      {frame(art.step, "agent-step-b")}
    </span>
  );
}

// ── Generic: one family, one weight, a white centre ──────────────────────────
type Shape = { body: string; dot?: [number, number] };
const petal = (a: number) =>
  `<ellipse cx="12" cy="6.3" rx="2.9" ry="5.4" transform="rotate(${a} 12 12)"/>`;
const around = (n: number, r: number, size: number, start = -90) =>
  Array.from({ length: n }, (_, i) => {
    const a = ((start + (360 / n) * i) * Math.PI) / 180;
    return `<circle cx="${(12 + r * Math.cos(a)).toFixed(2)}" cy="${(12 + r * Math.sin(a)).toFixed(2)}" r="${size}"/>`;
  }).join("");
const polygon = (n: number, r: number, start = -90) =>
  Array.from({ length: n }, (_, i) => {
    const a = ((start + (360 / n) * i) * Math.PI) / 180;
    return `${(12 + r * Math.cos(a)).toFixed(2)},${(12 + r * Math.sin(a)).toFixed(2)}`;
  }).join(" ");
const SHAPES: Shape[] = [
  { body: [0, 60, 120, 180, 240, 300].map(petal).join("") },
  {
    body: '<rect x="5" y="5" width="14" height="14" rx="2.6" transform="rotate(45 12 12)"/>',
  },
  { body: around(4, 5.4, 4.4) },
  {
    body: '<path fill-rule="evenodd" d="M12 2.6a9.4 9.4 0 1 1 0 18.8 9.4 9.4 0 0 1 0-18.8Zm0 4.6a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6Z"/>',
  },
  { body: '<path d="M12 2.4 20.4 7.2v9.6L12 21.6 3.6 16.8V7.2Z"/>' },
  {
    body: '<path d="M12 2.6l2.7 5.9 6.4.7-4.8 4.3 1.3 6.3L12 16.6l-5.6 3.2 1.3-6.3-4.8-4.3 6.4-.7Z" stroke-linejoin="round"/>',
    dot: [12, 12.4],
  },
  { body: around(8, 6.8, 2.7) + '<circle cx="12" cy="12" r="5"/>' },
  {
    body: `<polygon points="12,3.2 20.6,18.2 3.4,18.2" stroke-width="2.6" stroke-linejoin="round"/>`,
    dot: [12, 13.2],
  },
  { body: around(3, 5, 4.7) },
  {
    body: '<rect x="2.4" y="7.4" width="19.2" height="9.2" rx="4.6" transform="rotate(-45 12 12)"/>',
  },
  {
    body: '<path d="M12 2.4c2.4 3 7.6 8.2 7.6 12.4a7.6 7.6 0 0 1-15.2 0c0-4.2 5.2-9.4 7.6-12.4Z"/>',
    dot: [12, 14.6],
  },
  { body: `<polygon points="${polygon(8, 9.8, -112.5)}"/>` },
];
/** Twelve pairs, light to deep, each readable on both grounds. */
const GENERIC_COLOURS: [string, string][] = [
  ["#E07BAA", "#B4507F"],
  ["#9077D0", "#6A51AE"],
  ["#FF8E8B", "#D85252"],
  ["#62D3C4", "#2F9C8F"],
  ["#F2B950", "#CF891F"],
  ["#86CF7E", "#4C9F5A"],
  ["#6BB8F2", "#2F7FCB"],
  ["#FFA266", "#E0672B"],
  ["#C2DE6A", "#8AAE2F"],
  ["#8C97F2", "#5160CF"],
  ["#F58DAA", "#C94E76"],
  ["#63D6EA", "#2799B8"],
];
function GenericMark({
  id,
  size,
  live,
  tones,
}: {
  id: string;
  size: number;
  live: boolean;
  tones: Tones;
}) {
  const h = hash(id);
  const shape = SHAPES[h % SHAPES.length]!;
  const colour = Math.floor(h / SHAPES.length) % GENERIC_COLOURS.length;
  const [from, to] = GENERIC_COLOURS[colour]!;
  // Named by its colour too: two React roots can repeat a useId, and then the
  // gradient they share is the same one.
  const gradient = `agent-shape-${colour}${tones ? "-t" : ""}-${useId().replace(/[^\w-]/g, "")}`;
  const [cx, cy] = shape.dot ?? [12, 12];
  const tint = tones
    ? ({
        "--agent-from-dark": tones.dark[colour]!.from,
        "--agent-to-dark": tones.dark[colour]!.to,
        "--agent-from-light": tones.light[colour]!.from,
        "--agent-to-light": tones.light[colour]!.to,
        "--agent-ink-dark": dotInk(tones.dark[colour]!),
        "--agent-ink-light": dotInk(tones.light[colour]!),
      } as CSSProperties)
    : undefined;
  const tinted = tones ? " is-tinted" : "";
  const body = (
    <svg
      className={live ? undefined : `agent-mark is-shape${tinted}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      style={live ? undefined : tint}
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id={gradient}
          x1="3"
          y1="3"
          x2="21"
          y2="21"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor={tones ? undefined : from} style={tones ? { stopColor: "var(--agent-from)" } : undefined} />
          <stop offset="1" stopColor={tones ? undefined : to} style={tones ? { stopColor: "var(--agent-to)" } : undefined} />
        </linearGradient>
      </defs>
      <g
        fill={`url(#${gradient})`}
        stroke={`url(#${gradient})`}
        strokeWidth="0"
        dangerouslySetInnerHTML={{ __html: shape.body }}
      />
      {!live && <circle className="agent-dot" cx={cx} cy={cy} r="2.3" fill={tones ? undefined : "#fff"} style={tones ? { fill: "var(--agent-ink)" } : undefined} fillOpacity=".9" />}
    </svg>
  );
  if (!live) return body;
  // Working, its white centre breathes as an element of its own over the shape: the
  // compositor's transform and opacity, not the page's layout at every frame.
  const k = size / 24;
  return (
    <span className={`agent-mark is-shape is-live${tinted} agent-layers`} style={{ width: size, height: size, ...tint }} aria-hidden="true">
      {body}
      <span
        className="agent-dot"
        style={{ left: (cx - 2.3) * k, top: (cy - 2.3) * k, width: 4.6 * k, height: 4.6 * k }}
      />
    </span>
  );
}

export function AgentAvatar({
  id,
  provider,
  conversationId,
  size = 19,
  live = false,
  tones: given,
}: {
  id: string;
  /** The provider that runs the agent: Claude's and OpenCode's are creatures, the rest shapes. */
  provider?: Provider | string;
  /** The chat it works for: with the switch on, its account's colour tints the mark. */
  conversationId?: string;
  size?: number;
  live?: boolean;
  /** Shades given outright (Settings' preview of an account's sub-agents), whatever the switch. */
  tones?: Tones;
}) {
  const tinted = useCell(agentTint)?.shadesFor(conversationId, provider);
  const tones = given ?? tinted;
  return provider === "claude" ? (
    <PixelCreature id={id} size={size} live={live} tones={tones} />
  ) : provider === "opencode" ? (
    <OpenCodeCreature id={id} size={size} live={live} tones={tones} />
  ) : (
    <GenericMark id={id} size={size} live={live} tones={tones} />
  );
}

// ── Background work: a grey tile, the same for every provider ────────────────
const PROCESS_GLYPHS: Record<Exclude<ExecutionNature, "agent">, string> = {
  shell:
    '<path d="m7.4 8.6 3.2 3.2-3.2 3.2"/><path class="process-mark-cursor" d="M12.9 15.6h3.9"/>',
  monitor:
    '<path stroke-width="1.7" d="M5.6 12c1.3-2.5 3.6-4 6.4-4s5.1 1.5 6.4 4c-1.3 2.5-3.6 4-6.4 4s-5.1-1.5-6.4-4Z"/><circle class="process-mark-cursor" cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  // Cadrega 2's MCP glyph (CadregaMcpActivityGlyph), at the tile's glyph size.
  mcp: '<path class="process-mark-pulse" fill="currentColor" stroke="none" transform="translate(12 12) scale(.6) translate(-12 -12)" d="M8.75 17.25C8.75 16.1454 7.85457 15.25 6.75 15.25C5.64543 15.25 4.75 16.1454 4.75 17.25C4.75 18.3546 5.64543 19.25 6.75 19.25C7.85457 19.25 8.75 18.3546 8.75 17.25ZM19.25 17.25C19.25 16.1454 18.3546 15.25 17.25 15.25C16.1454 15.25 15.25 16.1454 15.25 17.25C15.25 18.3546 16.1454 19.25 17.25 19.25C18.3546 19.25 19.25 18.3546 19.25 17.25ZM8.75 6.75C8.75 5.64543 7.85457 4.75 6.75 4.75C5.64543 4.75 4.75 5.64543 4.75 6.75C4.75 7.85457 5.64543 8.75 6.75 8.75C7.85457 8.75 8.75 7.85457 8.75 6.75ZM19.25 6.75C19.25 5.64543 18.3546 4.75 17.25 4.75C16.1454 4.75 15.25 5.64543 15.25 6.75C15.25 7.85457 16.1454 8.75 17.25 8.75C18.3546 8.75 19.25 7.85457 19.25 6.75ZM21.25 17.25C21.25 19.4591 19.4591 21.25 17.25 21.25C15.0409 21.25 13.25 19.4591 13.25 17.25C13.25 15.0409 15.0409 13.25 17.25 13.25C19.4591 13.25 21.25 15.0409 21.25 17.25ZM10.75 6.75C10.75 8.95914 8.95914 10.75 6.75 10.75C4.54086 10.75 2.75 8.95914 2.75 6.75C2.75 4.54086 4.54086 2.75 6.75 2.75C8.95914 2.75 10.75 4.54086 10.75 6.75ZM21.25 6.75C21.25 8.95914 19.4591 10.75 17.25 10.75C16.508 10.75 15.8134 10.5474 15.2178 10.1953L10.1953 15.2178C10.5474 15.8134 10.75 16.508 10.75 17.25C10.75 19.4591 8.95914 21.25 6.75 21.25C4.54086 21.25 2.75 19.4591 2.75 17.25C2.75 15.0409 4.54086 13.25 6.75 13.25C7.49157 13.25 8.18587 13.452 8.78125 13.8037L13.8037 8.78125C13.452 8.18587 13.25 7.49157 13.25 6.75C13.25 4.54086 15.0409 2.75 17.25 2.75C19.4591 2.75 21.25 4.54086 21.25 6.75Z"/>',
  workflow:
    '<g stroke-width="1.6"><circle cx="7.4" cy="8" r="1.7"/><circle cx="16.6" cy="8" r="1.7"/><circle class="process-mark-cursor" cx="12" cy="16.4" r="1.7"/><path d="M9.1 8h5.8M8.3 9.5l2.8 5.3M15.7 9.5l-2.8 5.3"/></g>',
};
/**
 * Background work started by a tool, not an agent: a grey tile with a prompt,
 * an eye for a monitor, a plug for an MCP task, three nodes for a workflow.
 * While it runs its last stroke blinks like a cursor.
 */
export function ProcessMark({
  kind = "shell",
  live = false,
  size = 19,
}: {
  kind?: Exclude<ExecutionNature, "agent">;
  live?: boolean;
  size?: number;
}) {
  const glyph = (layer?: string) => (
    <svg
      className={layer ?? `process-mark${live ? " is-live" : ""}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      {/* The tile stays in the layer that stands still. */}
      {(!layer || layer === "process-still") && (
        <rect
          x="1.5"
          y="1.5"
          width="21"
          height="21"
          rx="6"
          fill="currentColor"
          fillOpacity=".1"
          stroke="currentColor"
          strokeOpacity=".16"
        />
      )}
      <g
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        dangerouslySetInnerHTML={{ __html: PROCESS_GLYPHS[kind] }}
      />
    </svg>
  );
  const moving = /process-mark-(cursor|pulse)/.exec(PROCESS_GLYPHS[kind])?.[1];
  if (!live || !moving) return glyph();
  // Working, the part that blinks or breathes is a layer of its own over the tile (the rest of
  // the glyph hidden in it, the part hidden in the tile): the compositor's opacity.
  return (
    <span className="process-mark is-live agent-layers" style={{ width: size, height: size }} aria-hidden="true">
      {glyph("process-still")}
      {glyph(`process-layer is-${moving}`)}
    </span>
  );
}
/** An execution's mark: its agent's, or the tile of its kind of background work. */
export function ExecutionMark({
  execution,
  size = 19,
}: {
  execution: ExecutionSummary;
  size?: number;
}) {
  // A whole chat its agent started: the provider's mark.
  if (execution.chat) return <ChatMark provider={execution.chat.provider ?? execution.provider} size={size} />;
  const nature = executionNature(execution);
  const live = execution.status === "running" || execution.status === "waiting";
  if (nature === "agent")
    return (
      <AgentAvatar
        id={execution.id}
        provider={execution.provider}
        conversationId={execution.conversationId}
        size={size}
        live={live}
      />
    );
  return <ProcessMark kind={nature} live={live} size={size} />;
}
