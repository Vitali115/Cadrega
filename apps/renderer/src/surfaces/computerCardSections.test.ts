import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * The Riepilogo card's Media and widget sections on a page of another Computer inside this window
 * (the conductor's decision of delivery 1): they keep saying what there is, and nothing in them
 * opens anything: no «Visualizza tutto», no «+N», tiles inert; neither a workspace store of that
 * Computer nor this window's viewer is reached, whatever calls their handlers.
 */
const page = vi.hoisted(() => ({ other: true, stores: 0, viewers: 0, widgets: 0 }));
vi.mock("../inWindow", () => ({ inOtherWindow: () => page.other }));
vi.mock("../workspaceState", () => ({ workspaceStore: () => (page.stores++, { showTool() {} }) }));
vi.mock("../media/viewer", () => ({ openImage: () => void page.viewers++ }));
vi.mock("../media/chatMedia", () => ({
  useChatMedia: () => Array.from({ length: 9 }, (_, i) => ({ id: `a${i}`, name: `img${i}.png`, type: "image/png", size: 1, itemId: `i${i}`, origin: "user" })),
}));
vi.mock("../widgets/openWidget", () => ({ openWidget: () => void page.widgets++ }));
vi.mock("../widgets/widgetData", () => ({
  useWidgetFreshness: () => 0,
  useWidgetPages: () => ({ entries: Array.from({ length: 9 }, (_, i) => ({ itemId: `w${i}`, visual: { title: `Widget ${i}`, width: 300 } })), next: undefined, done: true }),
  useAssetKey: () => "k",
  useStills: () => ({ posters: {} }),
  stillURL: () => undefined,
}));
vi.mock("../widgets/StillPicture", () => ({ StillPicture: () => null }));
vi.mock("../ui", () => ({ Icon: () => null }));

const { MediaSection } = await import("../media/MediaSection");
const { WidgetSection } = await import("../widgets/WidgetSection");
const client = { transport: { attachmentURL: (id: string) => `/attachments/${id}?token=t` } } as never;

beforeEach(() => {
  page.other = true;
  page.stores = page.viewers = page.widgets = 0;
});

describe("the Riepilogo card's Media and widgets on a page of another Computer", () => {
  it("say what there is, open nothing: no «Visualizza tutto», no «+N», every tile inert", () => {
    for (const section of [MediaSection, WidgetSection]) {
      const html = renderToStaticMarkup(createElement(section, { client, conversationId: "m1" }));
      expect(html).not.toContain("Visualizza tutto");
      expect(html).not.toContain("activity-strip-more");
      expect(html).not.toMatch(/aria-label="Apri /);
      const tiles = html.match(/<button type="button"[^>]*(data-strip-id|aria-label="(img|Widget) )/g) ?? [];
      expect(tiles.length).toBeGreaterThan(0);
      for (const tile of html.match(/<button type="button"(?! class="activity-head)[^>]*>/g) ?? []) expect(tile).toContain("disabled");
    }
    expect([page.stores, page.viewers, page.widgets]).toEqual([0, 0, 0]);
  });

  it("this Mac's: «Visualizza tutto», «+N» and tiles that open, as before", () => {
    page.other = false;
    for (const section of [MediaSection, WidgetSection]) {
      const html = renderToStaticMarkup(createElement(section, { client, conversationId: "l1" }));
      expect(html).toContain("Visualizza tutto");
      expect(html).toContain("activity-strip-more");
      expect(html).toMatch(/aria-label="Apri /);
    }
  });

  it("their handlers reach nothing there, whatever calls them", () => {
    const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    expect(source("../media/MediaSection.tsx")).toMatch(/const showAll = \(\) => \{\n\s+if \(other\) return;/);
    expect(source("../media/MediaSection.tsx")).toMatch(/const open = \(m: ChatMedia, from: HTMLElement\) =>\n\s+!other &&/);
    expect(source("../widgets/WidgetSection.tsx")).toContain("const showAll = () => !other && workspaceStore(client)");
    expect(source("../widgets/WidgetSection.tsx")).toContain("const open = (entry: WidgetEntry) => !other && openWidget(");
  });
});
