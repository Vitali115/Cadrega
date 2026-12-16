import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { EmptyGlyph, type EmptyGlyphKind } from "../EmptyState";
import { Gallery } from "../gallery/Gallery";

// Without a browser there is no measured grid. Render its empty slot directly.
vi.mock("../gallery/GalleryGrid", () => ({ GalleryGrid: ({ empty }: { empty: ReactNode }) => empty }));

const draw = (kind: EmptyGlyphKind, size?: number) => renderToStaticMarkup(createElement(EmptyGlyph, { kind, size }));

it.each(["bot", "projects", "activity", "later"] as const)("keeps the %s drawing identical to the shell", (kind) => {
  const native = readFileSync(new URL(`../../../shell/assets/inline/${kind}-empty.svg`, import.meta.url), "utf8");
  const drawing = (svg: string) => svg.slice(svg.indexOf(">") + 1, svg.indexOf("</svg>")).replace(/><\/(path|rect|circle)>/g, "/>");
  expect(drawing(draw(kind))).toBe(drawing(native));
});

it.each([
  ["artifacts", "artifacts"], ["codexCanvas", "artifacts"], ["image", "media"], ["codexWidget", "widgets"], ["search", null],
] as const)("maps the gallery's %s icon without changing its callers", (icon, kind) => {
  const html = renderToStaticMarkup(createElement(Gallery, {
    label: "Gallery", title: "Gallery", items: [], thumb: () => null, empty: { icon, title: "", text: "" },
  }));
  expect(html).toContain(kind ? draw(kind, 46) : 'data-icon="search"');
});
