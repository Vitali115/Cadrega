import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatMedia } from "@cadrega/contracts";
import { Cell } from "@cadrega/client";
import type { ComputerMediaSource } from "../media/computerMediaSource";

/**
 * The body of the Media view of another Computer's chat (docs/media-studio.md): the Media tab's grid
 * and filters, its tiles from the thumbnails, and no desktop command of this Mac's Media.
 */
const images: ChatMedia[] = [
  { id: "a1", name: "uno.png", type: "image/png", size: 10, itemId: "i1", origin: "user", createdAt: 1 } as ChatMedia,
  { id: "a2", name: "due.png", type: "image/png", size: 10, itemId: "i2", origin: "agent", action: "generated", createdAt: 2 } as ChatMedia,
];
vi.mock("../media/chatMedia", async (original) => ({
  ...(await original<typeof import("../media/chatMedia")>()),
  useChatMedia: () => images,
}));

describe("the body of another Computer's Media view", () => {
  it("draws the grid and its filters from its one client, each image a still picture of its thumbnail, no ⋯, nothing to open", async () => {
    const { MediaTab, ComputerMediaGrid } = await import("../media/MediaTab");
    const client = { transport: { attachmentURL: (id: string) => `/attachments/${id}?token=t` }, pushes: new Set() } as never;
    const source = {
      chat: "c1",
      view: new Cell({ state: "online", list: [...images].reverse() }),
      source: (id: string) => `/attachments/${id}/thumb?token=t`,
      loaded() {},
      read() {},
      dispose() {},
    } as unknown as ComputerMediaSource;
    const theirs = renderToStaticMarkup(createElement(ComputerMediaGrid, { source }));
    // The three filters, in the order the window scenes' look keys them by (check-p4-media-page.ts: all, mine, agent).
    const filters = [...theirs.matchAll(/class="media-filter"[^>]*>([^<]+)</g)].map((m) => m[1]!.trim());
    expect(filters).toEqual(["Tutti", "Miei", "Agente"]);
    // A tile is a still picture: no button, nothing that promises to open it.
    expect(theirs).toContain('<div class="media-shot is-still" role="img" aria-label="uno.png">');
    expect(theirs).not.toContain('aria-label="Apri');
    expect(theirs).not.toContain('class="media-shot"');
    expect(theirs).not.toContain("media-dots");
    // The tiles read the thumbnails, a read the helper's door admits, never the whole files.
    expect(theirs).toContain('src="/attachments/a1/thumb?token=t"');
    expect(theirs).not.toContain('src="/attachments/a1?token=t"');
    // This Mac's own tab is the gallery (docs/galleria.md, «Media»), not this grid.
    const ours = renderToStaticMarkup(createElement(MediaTab, { client, conversationId: "c1" }));
    expect(ours).toContain('class="gl-root');
    expect(ours).not.toContain("media-filter");
    expect(theirs).not.toContain("gl-root");
  });
});
