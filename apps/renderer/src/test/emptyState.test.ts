import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { EmptyGlyph, IllustratedEmpty, type EmptyGlyphKind } from "../EmptyState";
import { Gallery } from "../gallery/Gallery";

// The opener menu and the editor do not participate in an empty File tab.
vi.mock("../ChatMenu", () => ({ loadOpeners: vi.fn() }));
vi.mock("../MarkdownContent", () => ({ default: () => null }));
vi.mock("../code/CodePool", () => ({ primeFile: vi.fn() }));
vi.mock("../code/FileSurface", () => ({ clearEditState: vi.fn() }));

// Without a browser there is no measured grid. Render its empty slot directly.
vi.mock("../gallery/GalleryGrid", () => ({ GalleryGrid: ({ empty }: { empty: ReactNode }) => empty }));

const draw = (kind: EmptyGlyphKind, size?: number) => renderToStaticMarkup(createElement(EmptyGlyph, { kind, size }));

it.each(["bot", "projects", "activity", "later"] as const)("keeps the %s drawing identical to the shell", (kind) => {
  const native = readFileSync(new URL(`../../../shell/assets/inline/${kind}-empty.svg`, import.meta.url), "utf8");
  const drawing = (svg: string) => svg.slice(svg.indexOf(">") + 1, svg.indexOf("</svg>")).replace(/><\/(path|rect|circle)>/g, "/>");
  expect(drawing(draw(kind))).toBe(drawing(native));
});

it.each([
  ["agents", 'transform="translate(82 58)"', "2.1 4.5"],
  ["widgets", 'fill="var(--es-pointer)"', "15 7 14 7 15 7 12 7 12 7"],
  ["files", 'd="m60 25-5 5 5 5m15-10 5 5-5 5m-6-12-3.5 14"', "14 7 12 7 14 7"],
  ["artifacts", 'd="m47 34 14 8v16l-14 8-14-8V42Z"', "15 7 13 7 14 7 16 7 11 7"],
  ["media", 'cx="54" cy="42" r="4.6"', "16 7 15 7 13 7 13 7 10 7"],
] as const)("draws %s with the approved frame and theme paints", (kind, detail, dashes) => {
  const html = renderToStaticMarkup(createElement(IllustratedEmpty, { kind, title: "Title", text: "Text" }));
  expect(html).toContain('viewBox="0 0 116 90"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain(detail);
  expect(html).toContain(`stroke-dasharray="${dashes}"`);
  expect(html).not.toContain("<button");
  for (const [, paint] of html.matchAll(/(?:stroke|fill)="([^"]+)"/g)) {
    expect(paint).toMatch(/^(?:none|var\(--es-[a-z]+\))$/);
  }
});

it.each([
  ["artifacts", "artifacts"], ["codexCanvas", "artifacts"], ["image", "media"], ["codexWidget", "widgets"], ["search", null],
] as const)("maps the gallery's %s icon and preserves the filtered wording", (icon, kind) => {
  for (const narrowed of [false, true]) {
    const html = renderToStaticMarkup(createElement(Gallery, {
      label: "Gallery", title: "Gallery", items: [], thumb: () => null, narrowed,
      empty: { icon, title: "Nothing yet", filtered: "Nothing here", text: "Details" },
    }));
    expect(html).toContain(narrowed ? "<strong>Nothing here</strong>" : "<strong>Nothing yet</strong>");
    expect(html).toContain("<span>Details</span>");
    if (kind) {
      expect(html).toContain(`data-kind="${kind}"`);
      expect(html.includes('opacity="0.68"')).toBe(narrowed);
    } else {
      expect(html).toContain('data-icon="search"');
    }
  }
});

it("offers the file filter from the empty file tab", async () => {
  const { FilesTab } = await import("../code/FilesTab");
  const html = renderToStaticMarkup(createElement(FilesTab, {
    client: { transport: {}, pushes: new Set() } as never,
    cwd: "/project",
    tab: { id: "files", type: "files", title: "File" },
  }));
  expect(html).toContain('data-kind="files"');
  expect(html).toContain('<button type="button" aria-label="Cerca file"><svg');
  expect(html).toContain("<strong>Apri file</strong>");
});
