import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
vi.mock("../../../apps/renderer/src/orchestraChats", () => ({ ChatMark: () => null }));
import { ProcessMark } from "../../../apps/renderer/src/AgentAvatar";

// The working marks move wherever an agent works (the pill, the Subagenti tab, the cards): what
// they animate must be the compositor's, transform and opacity, or the page lays itself out at
// every frame (docs/shell.md, «Quanto costa»: 8 % of a core for three dots in the pill).
it("the working marks animate only what the compositor moves", () => {
  const css = readFileSync(resolve(__dirname, "../../../apps/renderer/src/agent-avatar.css"), "utf8");
  const frames = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?)\n\}/g)];
  expect(frames.length).toBeGreaterThan(3);
  for (const [, name, body] of frames) {
    const properties = [...body!.matchAll(/([\w-]+)\s*:/g)].map((m) => m[1]);
    expect([name, properties.filter((p) => p !== "transform" && p !== "opacity")]).toEqual([name, []]);
  }
  // Each one runs on an element of its own (`.agent-layers`), stepped where it breathes.
  expect(css).toMatch(/\.agent-layers\s*>\s*svg/);
  expect(css).toMatch(/agent-dot 1\.6s steps\(/);
});

// From GPT-6 Astra's review of ec034197 (review-tests/resources.test.tsx).
it("the live process icon keeps the tile behind its layers", () => {
  const still = renderToStaticMarkup(createElement(ProcessMark, { kind: "shell", live: false, size: 24 }));
  const live = renderToStaticMarkup(createElement(ProcessMark, { kind: "shell", live: true, size: 24 }));
  expect(still).toMatch(/<rect\b/);
  expect(live).toMatch(/<rect\b/);
  // Once, in the layer that stands still.
  expect(live.match(/<rect\b/g)).toHaveLength(1);
});
