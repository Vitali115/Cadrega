// A sub-agent's mark in its account's shades wears the centre agentShades.ts gives it (`DOT`):
// the theme picks the dark or the light one, as for the gradient.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
// The started chats' mark touches the page on import (ModelPicker); it is not what is checked.
vi.mock("./orchestraChats", () => ({ ChatMark: () => null }));
import { renderToStaticMarkup } from "react-dom/server";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { AgentAvatar, OPENCODE_CREATURES, OPENCODE_DARK, OPENCODE_INNER, OPENCODE_LIGHT } from "./AgentAvatar";
import { DOT, MIN_CONTRAST, contrast, dotInk, shades } from "./agentShades";
import { presetById } from "./providers";

const tonesOf = (id: string) => {
  const p = presetById(id)!;
  return { dark: shades(p.mark, "dark"), light: shades(p.light.mark, "light") };
};

describe("a tinted shape's centre", () => {
  it("carries the shade's centre for each theme, and wears it still and working", () => {
    const tones = tonesOf("graphite");
    for (const live of [false, true]) {
      const html = renderToStaticMarkup(createElement(AgentAvatar, { id: "agent-7", provider: "codex", live, tones }));
      expect(html).toContain(`--agent-ink-dark:${DOT.dark}`);
      expect(html).toMatch(/--agent-ink-light:#(141414|fff)/);
      if (!live) expect(html).toContain("fill:var(--agent-ink)");
    }
    // Every shade of Graphite in the dark theme is too light for white.
    expect(tones.dark.map(dotInk).every((ink) => ink === DOT.dark)).toBe(true);
  });

  it("stays white and as it was without the switch", () => {
    const html = renderToStaticMarkup(createElement(AgentAvatar, { id: "agent-7", provider: "codex" }));
    expect(html).toContain('fill="#fff"');
    expect(html).not.toContain("--agent-ink");
  });
});

// ── OpenCode's creatures (Wave 9) ────────────────────────────────────────────
// Held to the creature sheet (w9-opencode-creatures.json, `fixtures` and `paths`), the same data the
// native shell's avatar.rs is held to: the rows and the paths as SHA-256 of their JSON, the fixtures'
// ids, creatures and colours as the sheet lists them, and its two reference SVGs byte for byte.

const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** AgentAvatar's choice: creature `h % 12`, colour `floor(h / 12) % 12`. */
const hashOf = (id: string) => {
  let h = 0;
  for (const char of id) h = (h * 31 + char.charCodeAt(0)) >>> 0;
  return h;
};
const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(AgentAvatar, { provider: "opencode", ...props } as never));
/** The paths of a mark in order, the block's with its opacity. */
const pathsOf = (html: string) => [...html.matchAll(/<path(?: fill-opacity="([\d.]+)")? d="([^"]+)"(?:\/>|><\/path>)/g)].map((m) => ({ d: m[2]!, opacity: m[1] }));
/** The sheet's template for one frame, as avatar.rs writes it. */
const sheetSvg = (size: number, fill: string, frame: string, block: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24"${size % 6 === 0 ? ' shape-rendering="crispEdges"' : ""}><g fill="${fill}"><path d="${frame}"/><path fill-opacity="0.38" d="${block}"/></g></svg>`;

const KEYS = ["mono", "cubo", "visore", "torre", "doppia", "antenna", "granchio", "sentinella", "arco", "pilone", "kapsula", "scintilla"];
const FIXTURES: [id: string, hash: number, creature: string, colour: number, dark: string, light: string][] = [
  ["agent-1", 3233979241, "cubo", 2, "#A99C90", "#6B5E52"],
  ["a-1", 94661, "antenna", 4, "#C9C3C2", "#3E3838"],
  ["ab", 3105, "pilone", 6, "#EEE6DB", "#2B241D"],
  ["toolu_01OpenCode", 2488835098, "kapsula", 0, "#F1ECEC", "#211E1E"],
  ["sub-agent-explore", 3211496190, "granchio", 10, "#CBBFB2", "#4A3F34"],
  ["opencode:task-7", 1572175762, "kapsula", 2, "#A99C90", "#6B5E52"],
];
const SVG_DARK_16_REST =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24"><g fill="#A99C90"><path d="M2 4h20v2h-20ZM2 6h2v2h-2ZM20 6h2v2h-2ZM2 8h2v2h-2ZM20 8h2v2h-2ZM2 10h2v2h-2ZM20 10h2v2h-2ZM2 12h2v2h-2ZM20 12h2v2h-2ZM2 14h20v2h-20ZM2 16h20v2h-20ZM2 18h20v2h-20ZM2 20h4v2h-4ZM18 20h4v2h-4Z"/><path fill-opacity="0.38" d="M4 6h16v2h-16ZM4 8h2v2h-2ZM8 8h8v2h-8ZM18 8h2v2h-2ZM4 10h2v2h-2ZM8 10h8v2h-8ZM18 10h2v2h-2ZM4 12h16v2h-16Z"/></g></svg>';
const SVG_LIGHT_18_STEP =
  '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" shape-rendering="crispEdges"><g fill="#6B5E52"><path d="M2 2h20v2h-20ZM2 4h2v2h-2ZM20 4h2v2h-2ZM2 6h2v2h-2ZM20 6h2v2h-2ZM2 8h2v2h-2ZM20 8h2v2h-2ZM2 10h2v2h-2ZM20 10h2v2h-2ZM2 12h20v2h-20ZM2 14h20v2h-20ZM2 16h20v2h-20ZM4 18h4v2h-4ZM16 18h4v2h-4Z"/><path fill-opacity="0.38" d="M4 4h16v2h-16ZM4 6h2v2h-2ZM8 6h8v2h-8ZM18 6h2v2h-2ZM4 8h2v2h-2ZM8 8h8v2h-8ZM18 8h2v2h-2ZM4 10h16v2h-16Z"/></g></svg>';

describe("OpenCode's sub-agents", () => {
  it("are the sheet's twelve creatures and its two palettes", () => {
    expect(OPENCODE_CREATURES).toHaveLength(12);
    expect(sha(OPENCODE_CREATURES.map((c) => [c.rows, c.step]))).toBe("2bd43c68bece3768c32027e86b21196356f0fd4092d3e0b989627246eaf1bd70");
    expect(OPENCODE_DARK).toEqual(["#F1ECEC", "#BAC4CE", "#A99C90", "#E3E5EA", "#C9C3C2", "#93A0AC", "#EEE6DB", "#B9BBC3", "#A39C9C", "#DCE5EE", "#CBBFB2", "#9B9DA6"]);
    expect(OPENCODE_LIGHT).toEqual(["#211E1E", "#38434E", "#6B5E52", "#1D1F25", "#3E3838", "#56636F", "#2B241D", "#3A3C45", "#625A5A", "#1B2630", "#4A3F34", "#5A5D67"]);
    expect(OPENCODE_INNER).toBe(0.38);
    for (const c of OPENCODE_CREATURES) {
      const step = c.rows.map((row, y) => c.step[y] ?? row);
      for (const frame of [c.rows, step]) {
        expect(frame).toHaveLength(12);
        for (const row of frame) expect(row).toMatch(/^[.#=]{12}$/);
        // Both tones in both frames: the frame and its recessed block.
        expect(frame.join("")).toContain("#");
        expect(frame.join("")).toContain("=");
      }
      // Its second frame changes every row it names.
      for (const [y, row] of Object.entries(c.step)) expect(row).not.toBe(c.rows[Number(y)]);
    }
    // Mono is the logo: a frame two cells thick, the window above, the block below.
    expect(OPENCODE_CREATURES[0]!.rows.slice(0, 10).map((r) => r.slice(2, 10))).toEqual([
      "########", "########", "##.##.##", "##.##.##", "##====##", "##====##", "##====##", "##====##", "########", "########",
    ]);
  });

  it("draws every creature's frames as the sheet's paths", () => {
    const found = new Map<number, string[]>();
    for (let i = 0; found.size < 12 && i < 2000; i++) {
      const id = `oc-${i}`,
        creature = hashOf(id) % 12;
      if (found.has(creature)) continue;
      const rest = pathsOf(render({ id })),
        live = pathsOf(render({ id, live: true }));
      expect(rest.map((p) => p.opacity)).toEqual([undefined, "0.38"]);
      expect(live.slice(0, 2)).toEqual(rest);
      found.set(creature, [rest[0]!.d, rest[1]!.d, live[2]!.d, live[3]!.d]);
    }
    expect(sha([...found].sort((a, b) => a[0] - b[0]).map(([, paths]) => paths))).toBe("f69c5b824b4e4fd5447192791e6085d2c060dc04e9b4a44507db9a8540c942df");
  });

  it("gives the sheet's ids their creature and colour, in each theme's graphite", () => {
    for (const [id, h, key, colour, dark, light] of FIXTURES) {
      expect(hashOf(id)).toBe(h);
      expect(KEYS[h % 12]).toBe(key);
      expect(Math.floor(h / 12) % 12).toBe(colour);
      const html = render({ id });
      expect(html).toContain(`--agent-fill-dark:${dark};--agent-fill-light:${light}`);
      expect(html).toContain('class="agent-mark is-pixel is-opencode is-tinted"');
      expect(html).toContain("fill:var(--agent-fill)");
    }
  });

  it("writes the sheet's reference SVGs byte for byte: agent-1 still at 16 px (dark), stepping at 18 px (light)", () => {
    const [, , , colour] = FIXTURES[0]!;
    const rest = pathsOf(render({ id: "agent-1", size: 16 })),
      step = pathsOf(render({ id: "agent-1", size: 18, live: true })).slice(2);
    expect(sheetSvg(16, OPENCODE_DARK[colour]!, rest[0]!.d, rest[1]!.d)).toBe(SVG_DARK_16_REST);
    expect(sheetSvg(18, OPENCODE_LIGHT[colour]!, step[0]!.d, step[1]!.d)).toBe(SVG_LIGHT_18_STEP);
    // Whole pixels where a pixel lands on whole device pixels, as Claude's creatures.
    expect(render({ id: "agent-1", size: 18 })).toContain('shape-rendering="crispEdges"');
    expect(render({ id: "agent-1", size: 16 })).not.toContain("shape-rendering");
  });

  it("steps while it works, two layers of 400 ms, and stands still at rest", () => {
    const live = render({ id: "agent-1", live: true });
    expect(live).toContain('class="agent-mark is-pixel is-opencode is-live is-tinted agent-layers"');
    expect(live).toContain('class="agent-step-a"');
    expect(live).toContain('class="agent-step-b"');
    expect(render({ id: "agent-1" })).not.toContain("agent-step-b");
    const css = readFileSync(new URL("./agent-avatar.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.agent-mark\.is-live \.agent-step-a \{\s*animation: agent-step-a 0\.8s steps\(1, end\) infinite/);
    // Always tinted through the theme's variables, so Claude's light filter never reaches them.
    expect(css).toMatch(/body\.synara-light \.agent-mark\.is-pixel\.is-tinted \{\s*filter: none;/);
  });

  it("takes its account's shades with the switch on, the block at the same 0.38", () => {
    const tones = tonesOf("aqua");
    for (const live of [false, true]) {
      const html = render({ id: "agent-1", live, tones });
      expect(html).toContain(`--agent-fill-dark:${tones.dark[2]!.fill};--agent-fill-light:${tones.light[2]!.fill}`);
      expect(html).not.toContain("#A99C90");
      expect(pathsOf(html).filter((p) => p.opacity === "0.38")).toHaveLength(live ? 2 : 1);
    }
  });

  it("keeps every shade at 3:1 or more on its theme's grounds", () => {
    for (const fill of OPENCODE_DARK) for (const ground of ["#050505", "#0d0d0d", "#141414"]) expect(contrast(fill, ground)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    for (const fill of OPENCODE_LIGHT) for (const ground of ["#ffffff", "#f5f5f5"]) expect(contrast(fill, ground)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    // Two neighbours never alike: twelve different shades a theme.
    expect(new Set(OPENCODE_DARK).size).toBe(12);
    expect(new Set(OPENCODE_LIGHT).size).toBe(12);
  });

  it("leaves Claude's creatures as they were, byte for byte", () => {
    // The markup of 48 Claude sub-agents, still and working, at three sizes, in their own colours and in
    // Violet's shades, before OpenCode's creatures came (03bb6f0fb). A change to Claude's art changes it.
    let all = "";
    for (let i = 0; i < 48; i++)
      for (const live of [false, true])
        for (const size of [16, 18, 19]) {
          all += renderToStaticMarkup(createElement(AgentAvatar, { id: `agent-${i}`, provider: "claude", live, size }));
          all += renderToStaticMarkup(createElement(AgentAvatar, { id: `agent-${i}`, provider: "claude", live, size, tones: tonesOf("violet") }));
        }
    expect(createHash("sha256").update(all).digest("hex")).toBe("1f7515e025ef2356e53f1ba516a5e8c130f1dc2196cd844275785faec65a04ba");
  });
});
