import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { GalleryProps } from "../gallery/types";
import type { MediaItem } from "../media/MediaTab";

/**
 * This Mac's own Media tab (docs/galleria.md, «Media»; docs/media-studio.md): the gallery over the
 * chat's images. What must hold whatever the gallery's look: Tutti / Miei / Agente with their
 * counts; under Agente the kinds of the filter button; each tile, and the detail, the image's own
 * file through this Mac's client, never the thumbnail of another Computer's view; the actions of an
 * image in their order, each doing what it did in the ⋯ of the old grid. The other Computer's view
 * keeps its own grid (computerMedia.test.ts).
 */
const images = [
  { id: "l1", name: "uno.png", type: "image/png", size: 330_000, width: 2980, height: 1682, itemId: "i1", origin: "user", action: "attached", seen: true, createdAt: Date.UTC(2026, 10, 19, 9, 30) },
  { id: "l2", name: "due.jpg", type: "image/jpeg", size: 1_234_567, itemId: "i2", origin: "agent", action: "generated", createdAt: Date.UTC(2026, 10, 18) },
  { id: "l3", name: "tre.webp", type: "image/webp", size: 10, width: 400, height: 300, itemId: "i3", origin: "agent", action: "read" },
];
let listed: unknown[] = images;
const acted = vi.hoisted(() => [] as string[]);
const seen = vi.hoisted(() => ({ props: null as unknown }));
vi.mock("../media/chatMedia", async (original) => ({
  ...(await original<typeof import("../media/chatMedia")>()),
  useChatMedia: () => listed,
  showInChat: (_client: unknown, m: { id: string }) => acted.push(`showInChat ${m.id}`),
}));
vi.mock("../media/mediaActions", () => ({
  mediaActions: {
    download: (_client: unknown, m: { id: string }) => acted.push(`download ${m.id}`),
    copyPath: (_client: unknown, m: { id: string }) => acted.push(`copyPath ${m.id}`),
  },
}));
// The real gallery, drawn; the props the tab gave it, kept to be read.
vi.mock("../gallery/Gallery", async (original) => {
  const real = await original<typeof import("../gallery/Gallery")>();
  return { Gallery: (props: object) => ((seen.props = props), createElement(real.Gallery, props as never)) };
});
vi.mock("../media/viewer", () => ({ openImage: () => { throw new Error("the tab opens its own detail, never the window's viewer"); } }));

const store = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) },
});

// `pushes`: the tab's pins follow the core's (Artefatti v3, artifacts/pins.ts).
const client = { transport: { attachmentURL: (id: string) => `/attachments/${id}?token=t` }, pushes: new Set() } as never;
const draw = async (viewKey?: string) => {
  const { MediaTab } = await import("../media/MediaTab");
  const html = renderToStaticMarkup(createElement(MediaTab, { client, conversationId: "c1", viewKey }));
  return { html, props: seen.props as GalleryProps<MediaItem> };
};
const ids = (props: GalleryProps<MediaItem>) => props.items?.map((i) => i.id);

beforeEach(() => {
  listed = images;
  acted.length = 0;
  store.clear();
});

describe("this Mac's own Media tab", () => {
  it("is the gallery inside .media-view, with Tutti / Miei / Agente and their counts", async () => {
    const { html, props } = await draw();
    expect(html.startsWith('<div class="media-view is-gallery"><div class="gl-root')).toBe(true);
    expect(html).toContain('role="radiogroup" aria-label="Filtra i media"');
    const segments = [...html.matchAll(/<span class="gl-segment-label">([^<]+)<\/span><span class="gl-segment-count">(\d+)</g)].map((m) => `${m[1]} ${m[2]}`);
    expect(segments).toEqual(["Tutti 3", "Miei 1", "Agente 2"]);
    expect(props.title).toBe("Media");
    expect(ids(props)).toEqual(["l1", "l2", "l3"]);
    expect(props.items?.[0]).toMatchObject({ title: "uno.png", width: 2980, height: 1682, createdAt: images[0]!.createdAt });
    // No grid of the old tab, no ⋯ of its own.
    expect(html).not.toContain("media-filter");
    expect(html).not.toContain("media-dots");
  });

  it("draws each tile and the detail from the image's own file, never the thumbnail", async () => {
    const { props } = await draw();
    const tile = renderToStaticMarkup(props.thumb(props.items![1]!, { size: 180 }) as ReactElement);
    expect(tile).toBe('<img src="/attachments/l2?token=t" data-media-id="l2" alt="" loading="lazy" decoding="async" draggable="false"/>');
    expect(props.detail?.zoom).toBe(true);
    const detail = renderToStaticMarkup(props.detail!.render(props.items![1]!, { settled: true }) as ReactElement);
    expect(detail).toContain('<img src="/attachments/l2?token=t" alt="due.jpg" draggable="false"/>');
    expect(tile + detail).not.toContain("/thumb");
  });

  // Artefatti v3, round two: the media's list is the artifacts' one (artifactActions.ts): pinned and
  // attached like any artifact, then Scarica and Copia percorso, then Mostra nella chat.
  it("offers Fissa, Allega alla chat, Scarica, Copia percorso, Mostra nella chat, in this order, acting with this Mac's client", async () => {
    const { props } = await draw();
    const actions = props.actions!(props.items![1]!);
    expect(actions.map((a) => [a.label, a.icon, !!a.primary])).toEqual([
      ["Fissa", "pin", false],
      ["Allega alla chat", "link", false],
      ["Scarica", "download", true],
      ["Copia percorso", "copy", false],
      ["Mostra nella chat", "chatBubble", true],
    ]);
    for (const a of actions) if (a.id === "download" || a.id === "path" || a.id === "chat") a.onSelect();
    expect(acted).toEqual(["download l2", "copyPath l2", "showInChat l2"]);
    // «Apri» and «Informazioni» are the gallery's own, given a detail and an info.
    expect(props.info).toBeTypeOf("function");
  });

  it("captions an image with its name, then whose it is or what the agent did, and the time", async () => {
    const { props } = await draw();
    expect(props.caption!(props.items![0]!).primary).toBe("uno.png");
    expect(props.caption!(props.items![0]!).secondary).toMatch(/^Tua · \d\d:\d\d$/);
    expect(props.caption!(props.items![2]!).secondary).toBe("Letta");
  });

  it("filters by segment, and under Agente by the kinds of the filter button, kept by tab as before", async () => {
    let { props } = await draw("t1:c1");
    const kinds = () => props.filter!.items.map((i) => ("trailing" in i ? [i.label, i.trailing, !!i.checked, !!i.disabled] : []));
    expect(kinds()).toEqual([
      ["Lette", 1, false, false],
      ["Screenshot", 0, false, true],
      ["Generate", 1, false, false],
    ]);
    expect(props.filter!.active).toBe(false);
    props.segments!.onChange("mine");
    ({ props } = await draw("t1:c1"));
    expect(ids(props)).toEqual(["l1"]);
    expect(JSON.parse(store.get("cadrega.view.media:t1:c1")!)).toMatchObject({ filter: "mine" });
    // On another segment no kind is checked; choosing one moves to Agente with that kind alone.
    (props.filter!.items[2] as { onSelect: () => void }).onSelect();
    ({ props } = await draw("t1:c1"));
    expect(props.segments!.value).toBe("agent");
    expect(ids(props)).toEqual(["l2"]);
    expect(props.filter!.active).toBe(true);
    expect(JSON.parse(store.get("cadrega.view.media:t1:c1")!)).toMatchObject({ filter: "agent", kinds: ["generated"] });
    // Under Agente the kinds add up, and none checked shows every image of the agent.
    (props.filter!.items[0] as { onSelect: () => void }).onSelect();
    ({ props } = await draw("t1:c1"));
    expect(ids(props)).toEqual(["l2", "l3"]);
    (props.filter!.items[0] as { onSelect: () => void }).onSelect();
    ({ props } = await draw("t1:c1"));
    (props.filter!.items[2] as { onSelect: () => void }).onSelect();
    ({ props } = await draw("t1:c1"));
    expect(ids(props)).toEqual(["l2", "l3"]);
    expect(props.filter!.active).toBe(false);
    // Back on Tutti the kinds kept do not apply, and the button shows none.
    props.segments!.onChange("all");
    ({ props } = await draw("t1:c1"));
    expect(ids(props)).toEqual(["l1", "l2", "l3"]);
  });

  it("says what an image is in the info panel, from what the list knows", async () => {
    const { props } = await draw();
    const [one, two, three] = props.items!;
    expect(props.info!(one!)).toMatchObject({ name: "uno.png", kind: "Allegata da te", detail: "Letta anche dall'agente", when: images[0]!.createdAt, facts: ["5 MP", "2980 × 1682", "330 KB"], badge: "PNG", rows: [{ label: "Origine", value: "Tu" }] });
    expect(props.info!(two!)).toMatchObject({ kind: "Generata dall'agente", facts: ["1,2 MB"], badge: "JPEG", rows: [{ label: "Origine", value: "Agente" }] });
    expect(props.info!(three!)).toMatchObject({ kind: "Letta dall'agente", facts: ["0,1 MP", "400 × 300", "10 byte"], badge: "WEBP" });
  });

  it("counts its images, and says why there are none", async () => {
    let { props, html } = await draw();
    expect(props.count!(1)).toBe("1 immagine");
    expect(props.count!(12_000)).toBe("12.000 immagini");
    expect(props.empty).toMatchObject({ icon: "image", title: "Ancora nessun media", filtered: "Nessun media con questo filtro" });
    expect(props.narrowed).toBe(true);
    listed = [];
    ({ props, html } = await draw());
    expect(props.items).toEqual([]);
    expect(props.narrowed).toBe(false);
    listed = null as never;
    ({ props, html } = await draw());
    expect(props.items).toBeNull();
    expect(html).toContain("gl-root");
  });
});

describe("the facts of an image", () => {
  it("says megapixels, sizes and formats as the Finder does, in Italian", async () => {
    const { megapixels, fileSize, formatBadge } = await import("../media/mediaFacts");
    expect(megapixels(2980, 1682)).toBe("5 MP");
    expect(megapixels(1000, 500)).toBe("0,5 MP");
    expect(megapixels(1600, 1000)).toBe("2 MP");
    expect(megapixels(undefined, 100)).toBeUndefined();
    expect(fileSize(0)).toBeUndefined();
    expect(fileSize(999)).toBe("999 byte");
    expect(fileSize(330_400)).toBe("330 KB");
    expect(fileSize(1_234_567)).toBe("1,2 MB");
    expect(fileSize(25_000_000)).toBe("25 MB");
    expect(formatBadge("image/png")).toBe("PNG");
    expect(formatBadge("image/gif")).toBe("GIF");
    expect(formatBadge("application/pdf")).toBeUndefined();
  });
});

it("waits for the other Computer's list before drawing its empty media panel", async () => {
  const { ComputerMediaGrid } = await import("../media/MediaTab");
  const { computerMediaSource } = await import("../media/computerMediaSource");
  const source = computerMediaSource("chat", { list: vi.fn(), thumb: vi.fn() });
  const render = () => renderToStaticMarkup(createElement(ComputerMediaGrid, { source }));
  expect(render()).not.toContain("illustrated-empty");
  source.view.set({ state: "online", list: [] });
  const html = render();
  expect(html).toContain('data-kind="media"');
  expect(html).toContain("<strong>Ancora nessun media</strong>");
  expect(html).not.toContain('opacity="0.68"');
  source.dispose();
});
