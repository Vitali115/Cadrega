import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { Attachment, StashEntry } from "@cadrega/contracts";
import { setLocale } from "@cadrega/i18n";
import {
  StashRow,
  StashTile,
  stashPreviewPosition,
  stashSnippet,
} from "../../../apps/renderer/src/StashPanel";

afterEach(() => setLocale("it"));

// Its package imports a stylesheet, which Node cannot load; the count is not under test.
vi.mock("@numeric-text/react", () => ({ default: () => null }));

const now = Date.UTC(2026, 8, 21, 12),
  day = 24 * 60 * 60 * 1000;
const file = (name: string, type: string): Attachment => ({
  id: crypto.randomUUID(),
  name,
  size: 2048,
  type,
});
const row = (entry: Partial<StashEntry>) =>
  renderToStaticMarkup(
    createElement(StashRow, {
      entry: {
        id: crypto.randomUUID(),
        text: "",
        attachments: [],
        savedAt: now - 19 * day,
        conversationId: null,
        ...entry,
      },
      now,
      url: (id) => `/attachments/${id}`,
      onRestore() {},
      onArchive() {},
    }),
  );

it("shows a prompt on one line with its age and no media column", () => {
  setLocale("en");
  const html = row({ text: "Fammi una piccola modifica\n\n  nella sidebar" });
  expect(html).toContain(">Fammi una piccola modifica nella sidebar</span>");
  expect(html).toContain('class="stash-row__age">19d ago</span>');
  expect(html).toContain('data-has-media="false"');
  expect(html).not.toContain("stash-row__media");
  expect(html).toContain('aria-label="Archive"');

  setLocale("it");
  const itHtml = row({ text: "Fammi una piccola modifica\n\n  nella sidebar" });
  expect(itHtml).toContain('class="stash-row__age">19 gg fa</span>');
});

it("keeps an image-only prompt restorable as (no text), with two tiles and +N", () => {
  setLocale("en");
  const shots = [1, 2, 3].map((n) => file(`shot-${n}.png`, "image/png"));
  const html = row({ text: "  \n ", attachments: shots });
  expect(html).toContain('class="stash-row__preview" data-untitled="true">(no text)</span>');
  expect(html).toContain('role="button"');
  expect(html.match(/class="stash-tile"/g)).toHaveLength(2);
  expect(html).toContain(`src="/attachments/${shots[0]!.id}"`);
  expect(html).not.toContain(shots[2]!.id);
  expect(html).toContain('class="stash-row__overflow">+1</span>');

  setLocale("it");
  const itHtml = row({ text: "  \n ", attachments: shots });
  expect(itHtml).toContain('class="stash-row__preview" data-untitled="true">(nessun testo)</span>');
});

it("labels files that are not images by their extension, and waits for images", () => {
  const pdf = renderToStaticMarkup(
    createElement(StashTile, {
      file: file("Spec.PDF", "application/pdf"),
      url: "/x",
    }),
  );
  expect(pdf).toContain('data-tile-state="label"');
  expect(pdf).toContain(">pdf</span>");
  const image = renderToStaticMarkup(
    createElement(StashTile, {
      file: file("a.webp", "image/webp"),
      url: "/a",
      large: true,
    }),
  );
  expect(image).toContain(
    'class="stash-tile stash-tile--large" data-tile-state="loading"',
  );
  expect(image).toContain('loading="lazy"');
  // An SVG is served as a download, never inline: it gets a label, not an <img>.
  const svg = renderToStaticMarkup(
    createElement(StashTile, {
      file: file("logo.svg", "image/svg+xml"),
      url: "/s",
    }),
  );
  expect(svg).toContain(">svg</span>");
});

it("cuts snippets at 90 characters without splitting a surrogate pair", () => {
  expect(stashSnippet("a".repeat(90))).toBe("a".repeat(90));
  expect(stashSnippet("a".repeat(91))).toBe(`${"a".repeat(90)}…`);
  expect(stashSnippet(`${"a".repeat(89)}😀tail`)).toBe(`${"a".repeat(89)}…`);
});

it("places the card left of the row, flips right only with room, and stays above the panel's bottom", () => {
  const viewport = { width: 1728, height: 1117 },
    card = { width: 432, height: 300 };
  // Room on the left: 8px before the row.
  expect(
    stashPreviewPosition(
      { top: 400, left: 1200, right: 1700, floor: 900 },
      card,
      viewport,
    ),
  ).toEqual({ left: 1200 - 8 - 432, top: 400 });
  // No room on the left, room on the right.
  expect(
    stashPreviewPosition(
      { top: 400, left: 100, right: 600, floor: 900 },
      card,
      viewport,
    ),
  ).toEqual({ left: 608, top: 400 });
  // Room on neither side: held to the margin.
  expect(
    stashPreviewPosition(
      { top: 400, left: 100, right: 1500, floor: 900 },
      card,
      viewport,
    ).left,
  ).toBe(8);
  // A low row lifts the card so it ends 8px above the panel's bottom edge.
  expect(
    stashPreviewPosition(
      { top: 800, left: 1200, right: 1700, floor: 900 },
      card,
      viewport,
    ).top,
  ).toBe(900 - 300 - 8);
  // And never above the viewport margin.
  expect(
    stashPreviewPosition(
      { top: 2, left: 1200, right: 1700, floor: 200 },
      card,
      viewport,
    ).top,
  ).toBe(8);
});
