import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import MarkdownContent from "../MarkdownContent";

/**
 * bot-remoto (REVISION 3, Sol's reading): a Markdown link to a local file, on a page of another
 * Computer inside this window, is that Computer's path: this Mac's opener (`files.openLocal`) would
 * refuse it or open another file. Its words stay, no link; this Mac's pages keep the link as before;
 * web links stay links everywhere.
 */
afterEach(() => vi.unstubAllGlobals());
const text = "Vedi [il rapporto](/Users/mini/Cadrega/Bots/ada/rapporto.md#L3) e [il sito](https://example.com).";

it("keeps a local file's words but no link on another Computer's page", () => {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Mac mini" } });
  const html = renderToStaticMarkup(createElement(MarkdownContent, { text }));
  expect(html).toContain('<span class="md-local-elsewhere" title="Si apre su Mac mini" data-local-link-elsewhere="">il rapporto</span>');
  expect(html).not.toContain('href="/Users/mini');
  expect(html).toContain('href="https://example.com"');
});

it("keeps the link on this Mac's pages", () => {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: false } });
  const html = renderToStaticMarkup(createElement(MarkdownContent, { text }));
  expect(html).toContain('href="/Users/mini/Cadrega/Bots/ada/rapporto.md#L3"');
  expect(html).not.toContain("data-local-link-elsewhere");
});
