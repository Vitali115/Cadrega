// Mistral Vibe's sub-agents are Mistral's pixel cats (AgentAvatar.tsx `MistralCatCreature`): as
// tall as Claude's and OpenCode's creatures, their pixels as big, four pixels wider for a cat's
// body and tail; a coat a theme (Mistral's own first: white, black, its stripes' yellow to red),
// the collar in Mistral's five stripes and its bell, gold, bronze on a golden coat.
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
// The started chats' mark touches the page on import (ModelPicker); it is not what is checked.
vi.mock("../orchestraChats", () => ({ ChatMark: () => null }));
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { AgentAvatar, MISTRAL_BELL, MISTRAL_BELL_APART, MISTRAL_BELL_DEEP, MISTRAL_CATS, MISTRAL_DARK, MISTRAL_LIGHT, MISTRAL_STRIPES, mistralBell, mistralCatWidth } from "../AgentAvatar";
import { MIN_CONTRAST, apart, contrast, shades } from "../agentShades";
import { presetById } from "../providers";

const render = (props: Record<string, unknown>, provider = "mistral") => renderToStaticMarkup(createElement(AgentAvatar, { provider, ...props } as never));
/** AgentAvatar's choice: cat `h % 12`, coat `floor(h / 12) % 12`. */
const hashOf = (id: string) => {
  let h = 0;
  for (const char of id) h = (h * 31 + char.charCodeAt(0)) >>> 0;
  return h;
};
/** An id whose hash picks this cat (and this coat, when given). */
const idFor = (cat: number, coat?: number) => {
  for (let i = 0; i < 100_000; i++) {
    const id = `mistral-agent-${i}`,
      h = hashOf(id);
    if (h % 12 === cat && (coat === undefined || Math.floor(h / 12) % 12 === coat)) return id;
  }
  throw new Error(`no id draws cat ${cat}`);
};
const tonesOf = (id: string) => {
  const p = presetById(id)!;
  return { dark: shades(p.mark, "dark"), light: shades(p.light.mark, "light") };
};
/** A cat's two frames: its rows, then its rows with the step's replaced. */
const framesOf = (c: (typeof MISTRAL_CATS)[number]) => [c.rows, c.rows.map((row, y) => c.step[y] ?? row)];
/** The runs of one character as AgentAvatar's single path draws them, two units a pixel. */
const runs = (rows: string[], ink: string) => {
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
};
/** The paths of a mark in order, with the fill each wears. */
const pathsOf = (html: string) =>
  [...html.matchAll(/<path (?:style="fill:(var\(--agent-(?:fill|bell)\))"|fill="(#[0-9A-F]{6})") d="([^"]+)"><\/path>/g)].map((m) => ({ fill: m[1] ?? m[2]!, d: m[3]! }));
/** The coat and the bell a mark carries for each theme, from its variables. */
const varsOf = (html: string) => Object.fromEntries([...html.matchAll(/--agent-(fill|bell)-(dark|light):(#[0-9A-Fa-f]{6})/g)].map((m) => [`${m[1]}-${m[2]}`, m[3]!]));
/** A hole with something of the cat on its four sides: an eye or the nose. */
const enclosedHoles = (rows: string[]) => {
  let n = 0;
  for (let y = 1; y < rows.length - 1; y++)
    for (let x = 1; x < 15; x++)
      if (rows[y]![x] === "." && rows[y]![x - 1] !== "." && rows[y]![x + 1] !== "." && rows[y - 1]![x] !== "." && rows[y + 1]![x] !== ".") n++;
  return n;
};
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);

describe("Mistral's sub-agents", () => {
  it("are one of Mistral's cats, still and working", () => {
    const still = render({ id: "agent-1" });
    expect(still).toMatch(/^<svg class="agent-mark is-pixel is-mistral is-tinted" width="26" height="19" viewBox="0 0 32 24"/);
    expect(still).toContain("fill:var(--agent-fill)");
    expect(still).not.toContain("agent-step");
    const live = render({ id: "agent-1", live: true });
    expect(live).toMatch(/^<span class="agent-mark is-pixel is-mistral is-live is-tinted agent-layers" style="width:26px;height:19px;--agent-fill-dark:#[0-9A-F]{6};--agent-fill-light:#[0-9A-F]{6};--agent-bell-dark:#[0-9A-F]{6};--agent-bell-light:#[0-9A-F]{6}"/);
    expect(still).toContain("fill:var(--agent-bell)");
    expect(live).toContain('<svg class="agent-step-a" width="26" height="19" viewBox="0 0 32 24"');
    expect(live).toContain('<svg class="agent-step-b" width="26" height="19" viewBox="0 0 32 24"');
    // Working, its first layer is the cat at rest, path for path.
    expect(pathsOf(live).slice(0, pathsOf(still).length)).toEqual(pathsOf(still));
  });

  it("is as tall as Claude's and OpenCode's creatures, four pixels wider, at every size", () => {
    for (const size of [15, 16, 18, 19]) {
      const width = Math.ceil((size * 4) / 3);
      expect(mistralCatWidth(size)).toBe(width);
      expect(render({ id: "agent-1", size })).toContain(`width="${width}" height="${size}" viewBox="0 0 32 24"`);
      const live = render({ id: "agent-1", size, live: true });
      expect(live).toContain(`style="width:${width}px;height:${size}px;`);
      expect(live.match(new RegExp(`width="${width}" height="${size}" viewBox="0 0 32 24"`, "g"))).toHaveLength(2);
      // The same height as Claude's and OpenCode's: a cat's pixel is as big as theirs.
      for (const other of ["claude", "opencode"]) expect(render({ id: "agent-1", size }, other)).toContain(`width="${size}" height="${size}" viewBox="0 0 24 24"`);
    }
    expect(mistralCatWidth(18)).toBe(24);
  });

  it("keeps its cat and its coat for ever: the same id draws the same mark", () => {
    for (const id of ["agent-1", "a-1", "toolu_01Mistral", "mistral:task-7", "sub-agent-explore"]) {
      expect(render({ id })).toBe(render({ id }));
      expect(render({ id, live: true })).toBe(render({ id, live: true }));
      const h = hashOf(id),
        cat = MISTRAL_CATS[h % 12]!,
        coat = Math.floor(h / 12) % 12;
      const html = render({ id });
      expect(html).toContain(`--agent-fill-dark:${MISTRAL_DARK[coat]};--agent-fill-light:${MISTRAL_LIGHT[coat]}`);
      expect(varsOf(html)).toEqual({ "fill-dark": MISTRAL_DARK[coat], "fill-light": MISTRAL_LIGHT[coat], "bell-dark": mistralBell(MISTRAL_DARK[coat]!), "bell-light": mistralBell(MISTRAL_LIGHT[coat]!) });
      expect(pathsOf(html)[0]).toEqual({ fill: "var(--agent-fill)", d: runs(cat.rows, "#") });
    }
  });

  it("is never Claude's creature, OpenCode's monolith or a generic shape", () => {
    for (let i = 0; i < 40; i++) {
      const id = `agent-${i}`;
      for (const live of [false, true]) {
        const ours = render({ id, live });
        for (const other of ["claude", "opencode", "codex", "grok"]) expect(ours).not.toBe(render({ id, live }, other));
        expect(ours).not.toMatch(/is-opencode|is-shape|agent-dot|linearGradient/);
      }
    }
    // Every cat is drawn: twelve ids, twelve different marks.
    const marks = new Set(MISTRAL_CATS.map((_, cat) => pathsOf(render({ id: idFor(cat, 0) }))[0]!.d));
    expect(marks.size).toBe(12);
  });

  it("draws twelve different cats, each with its ears, eyes, nose, collar and bell in both frames", () => {
    expect(MISTRAL_CATS).toHaveLength(12);
    expect(new Set(MISTRAL_CATS.map((c) => c.rows.join("/"))).size).toBe(12);
    MISTRAL_CATS.forEach((c, i) => {
      const frames = framesOf(c);
      for (const frame of frames) {
        expect(frame, `cat ${i}`).toHaveLength(12);
        for (const row of frame) expect(row, `cat ${i}`).toMatch(/^[.#12345b]{16}$/);
        // Its collar: Mistral's five stripes side by side, yellow to red.
        expect(frame.filter((row) => row.includes("12345")), `cat ${i}`).toHaveLength(1);
        for (const stripe of "12345") expect(frame.join("").split(stripe), `cat ${i}`).toHaveLength(2);
        // Its bell, one gold pixel.
        expect(frame.join("").split("b"), `cat ${i}`).toHaveLength(2);
        // Its pointed ears: two tips with nothing above them, then their bases either side of a notch.
        expect(
          frame.some((row, y) => {
            const tips = /#\.{3,4}#/.exec(row);
            if (!tips) return false;
            const left = tips.index,
              right = left + tips[0].length - 1;
            return frame[y - 1]?.[left] !== "#" && frame[y - 1]?.[right] !== "#" && frame[y + 1]?.indexOf("##.##") === left;
          }),
          `cat ${i}`,
        ).toBe(true);
        // Its nose at least, in both frames; both eyes open in at least one.
        expect(enclosedHoles(frame), `cat ${i}`).toBeGreaterThanOrEqual(1);
      }
      expect(Math.max(...frames.map(enclosedHoles)), `cat ${i}`).toBeGreaterThanOrEqual(2);
      // A tail, a paw, an ear or a blink moves: every row its second frame names changes.
      expect(Object.keys(c.step).length, `cat ${i}`).toBeGreaterThan(0);
      for (const [y, row] of Object.entries(c.step)) expect(row, `cat ${i}`).not.toBe(c.rows[Number(y)]);
    });
    // Mistral's own sitting cat is the first, as its art draws it: ears, face, collar, bell.
    expect(MISTRAL_CATS[0]!.rows.slice(0, 7)).toEqual(["....#...#.......", "....##.##.......", "....#####.......", "....#.#.#.......", "...###.###......", "....12345.......", "....##b###....#."]);
  });

  it("draws each cat's coat, collar stripes and bell as their own paths, in that order", () => {
    MISTRAL_CATS.forEach((c, cat) => {
      const [rest, step] = framesOf(c);
      const expected = (rows: string[]) => [
        { fill: "var(--agent-fill)", d: runs(rows, "#") },
        ...MISTRAL_STRIPES.map((fill, i) => ({ fill, d: runs(rows, String(i + 1)) })),
        { fill: "var(--agent-bell)", d: runs(rows, "b") },
      ];
      const id = idFor(cat);
      expect(pathsOf(render({ id }))).toEqual(expected(rest!));
      expect(pathsOf(render({ id, live: true }))).toEqual([...expected(rest!), ...expected(step!)]);
    });
    expect(MISTRAL_STRIPES).toEqual(["#FFD800", "#FFAF00", "#FF8205", "#FA500F", "#E10500"]);
    expect(MISTRAL_BELL).toBe("#FFC800");
    expect(MISTRAL_BELL_DEEP).toBe("#A86E00");
  });

  it("wears a coat a theme, Mistral's own first: the official white and black cats, then its colours", () => {
    expect(MISTRAL_DARK[0]).toBe("#F5F4EF");
    expect(MISTRAL_LIGHT[0]).toBe("#151524");
    // The other official cat as it reads on the page: charcoal by night, silver by day.
    expect([MISTRAL_DARK[1], MISTRAL_LIGHT[1]]).toEqual(["#666676", "#80808E"]);
    // Then Mistral's stripes as coats, yellow, amber, orange, vermilion and red.
    expect(MISTRAL_DARK.slice(2, 7)).toEqual(["#FFD800", "#FFAF00", "#FF8205", "#FA500F", "#E5243B"]);
    expect(MISTRAL_LIGHT.slice(2, 7)).toEqual(["#9A8600", "#C46A00", "#A34400", "#D63A0E", "#A8102E"]);
    expect(MISTRAL_DARK).toHaveLength(12);
    expect(MISTRAL_LIGHT).toHaveLength(12);
    expect(new Set(MISTRAL_DARK).size).toBe(12);
    expect(new Set(MISTRAL_LIGHT).size).toBe(12);
    for (const fill of MISTRAL_DARK) for (const ground of ["#050505", "#0d0d0d", "#141414"]) expect(contrast(fill, ground), fill).toBeGreaterThanOrEqual(MIN_CONTRAST);
    for (const fill of MISTRAL_LIGHT) for (const ground of ["#ffffff", "#f5f5f5"]) expect(contrast(fill, ground), fill).toBeGreaterThanOrEqual(MIN_CONTRAST);
    // Vivid, not the greys and creams of before: the stripes' coats as saturated as the stripes.
    const chroma = (fill: string) => Math.max(...hex(fill)) - Math.min(...hex(fill));
    for (const fill of [...MISTRAL_DARK.slice(2), ...MISTRAL_LIGHT.slice(2)]) expect(chroma(fill), fill).toBeGreaterThan(0.3);
    for (const palette of [MISTRAL_DARK, MISTRAL_LIGHT])
      palette.forEach((fill, i) => {
        // No two of a theme alike: OKLab 0.08 apart at least (the cream and silver of before were 0.024).
        for (const other of palette.slice(i + 1)) expect(apart(fill, other), `${fill} ${other}`).toBeGreaterThanOrEqual(0.08);
        // Four of the collar's five stripes stand out on every coat; the fifth at most continues it.
        expect(MISTRAL_STRIPES.filter((stripe) => apart(fill, stripe) >= 0.08).length, fill).toBeGreaterThanOrEqual(4);
        // And the bell: gold, or bronze where gold would not show.
        expect(apart(fill, mistralBell(fill)), fill).toBeGreaterThanOrEqual(MISTRAL_BELL_APART);
      });
    // Each cat in its coat, the first of each theme on agent-1's neighbours too.
    for (let coat = 0; coat < 12; coat++)
      expect(render({ id: idFor(3, coat) })).toContain(`--agent-fill-dark:${MISTRAL_DARK[coat]};--agent-fill-light:${MISTRAL_LIGHT[coat]}`);
  });

  it("rings a gold bell wherever gold shows, a bronze one on a golden coat", () => {
    // Mistral's yellow and amber cats by night, and no other coat of either theme.
    expect([...MISTRAL_DARK, ...MISTRAL_LIGHT].filter((fill) => mistralBell(fill) === MISTRAL_BELL_DEEP)).toEqual(["#FFD800", "#FFAF00"]);
    expect(apart("#FFD800", MISTRAL_BELL)).toBeLessThan(0.05);
    expect(apart(MISTRAL_BELL_DEEP, MISTRAL_BELL)).toBeGreaterThanOrEqual(2 * MISTRAL_BELL_APART);
    // The theme picks the bell with the coat: the yellow cat's is bronze by night, gold by day.
    const yellow = render({ id: idFor(0, 2) });
    expect(varsOf(yellow)).toEqual({ "fill-dark": "#FFD800", "fill-light": "#9A8600", "bell-dark": "#A86E00", "bell-light": "#FFC800" });
    const white = render({ id: idFor(0, 0), live: true });
    expect(varsOf(white)).toEqual({ "fill-dark": "#F5F4EF", "fill-light": "#151524", "bell-dark": "#FFC800", "bell-light": "#FFC800" });
    const css = readFileSync(new URL("../agent-avatar.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.agent-mark\.is-tinted \{[^}]*--agent-bell: var\(--agent-bell-dark\);/);
    expect(css).toMatch(/body\.synara-light \.agent-mark\.is-tinted \{[^}]*--agent-bell: var\(--agent-bell-light\);/);
  });

  it("takes its account's shades on its coat alone with the switch on: the collar stays Mistral's, the bell follows the coat", () => {
    for (const preset of ["aqua", "amber", "mistral"]) {
      const tones = tonesOf(preset);
      for (const live of [false, true])
        for (const coat of [2, 5]) {
          const id = idFor(0, coat);
          const html = render({ id, live, tones });
          const dark = tones.dark[coat]!.fill,
            light = tones.light[coat]!.fill;
          // The coat is the account's shade (never its own), the bell the one that shows on it.
          expect(varsOf(html)).toEqual({ "fill-dark": dark, "fill-light": light, "bell-dark": mistralBell(dark), "bell-light": mistralBell(light) });
          expect([dark.toUpperCase(), light.toUpperCase()]).not.toEqual([MISTRAL_DARK[coat], MISTRAL_LIGHT[coat]]);
          // The same paths as without the switch: only the coat's and the bell's variables change.
          expect(pathsOf(html)).toEqual(pathsOf(render({ id, live })));
          for (const stripe of MISTRAL_STRIPES) expect(html).toContain(`fill="${stripe}"`);
        }
    }
    // A golden shade deepens it, as Mistral's own yellow does: some of Amber's and Mistral's twelve by night.
    for (const preset of ["amber", "mistral"]) {
      expect(tonesOf(preset).dark.some((s) => mistralBell(s.fill) === MISTRAL_BELL_DEEP), preset).toBe(true);
      expect(tonesOf(preset).light.every((s) => mistralBell(s.fill) === MISTRAL_BELL), preset).toBe(true);
    }
  });

  it("draws whole pixels where a pixel lands on whole device pixels, as Claude's creatures", () => {
    expect(render({ id: "agent-1", size: 18 })).toContain('shape-rendering="crispEdges"');
    expect(render({ id: "agent-1", size: 18, live: true }).match(/shape-rendering="crispEdges"/g)).toHaveLength(2);
    expect(render({ id: "agent-1", size: 16 })).not.toContain("shape-rendering");
    expect(render({ id: "agent-1", size: 19 })).not.toContain("shape-rendering");
  });

  it("steps while it works, two layers of 400 ms, never under Claude's light filter", () => {
    const css = readFileSync(new URL("../agent-avatar.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.agent-mark\.is-live \.agent-step-a \{\s*animation: agent-step-a 0\.8s steps\(1, end\) infinite/);
    expect(css).toMatch(/\.agent-mark\.is-live \.agent-step-b \{\s*animation: agent-step-b 0\.8s steps\(1, end\) infinite/);
    // Always tinted through the theme's variables: Claude's light filter never reaches the cats.
    expect(css).toMatch(/body\.synara-light \.agent-mark\.is-pixel\.is-tinted \{\s*filter: none;/);
    expect(render({ id: "agent-1" })).toContain("is-tinted");
    expect(render({ id: "agent-1", live: true })).toContain("is-tinted");
  });
});
