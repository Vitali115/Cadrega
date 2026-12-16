import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Gallery } from "./Gallery";
import { GalleryGrid } from "./GalleryGrid";
import { GalleryToolbar, type GalleryToolbarProps } from "./GalleryToolbar";
import { arrange } from "./layout";
import type { GalleryItem } from "./types";

const items: GalleryItem[] = Array.from({ length: 50 }, (_, i) => ({ id: `p${i}`, title: `Foto ${i + 1}`, width: i % 2 ? 1600 : 900, height: 1000, createdAt: Date.UTC(2026, 0, 1 + i) }));
const thumb = (item: GalleryItem) => <img src={`/${item.id}.png`} alt="" />;
const noop = () => {};

const grid = (over: Partial<Parameters<typeof GalleryGrid<GalleryItem>>[0]> = {}) =>
  renderToStaticMarkup(
    <GalleryGrid
      label="Media"
      items={items}
      arrangement={arrange(1324, 7, "fit", false, items.length)}
      viewport={900}
      thumb={thumb}
      aspect={(i) => (i.width && i.height ? i.width / i.height : undefined)}
      selected={3}
      onSelect={noop}
      onOpen={noop}
      onStep={noop}
      onSize={noop}
      count={(n) => `${n} foto`}
      {...over}
    />,
  );

describe("the grid's markup", () => {
  it("is a listbox of options named by their titles, one in the tab order, the selected one ringed", () => {
    const html = grid();
    expect(html).toContain('role="listbox" aria-label="Media"');
    const options = html.match(/role="option"/g) ?? [];
    // 900 px of viewport and as much below: every row of 50 items at 7 columns is mounted.
    expect(options.length).toBe(50);
    expect(html).toContain('aria-selected="true" aria-label="Foto 4"');
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
    expect(html.match(/tabindex="0"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-label="Foto 4" tabindex="0"/);
    expect(html.match(/class="gl-ring"/g)).toHaveLength(1);
    expect(html).toContain("50 foto");
    expect(html).toContain('class="gl-tile opens ');
  });
  it("mounts only the rows near the viewport of a long list", () => {
    const many = Array.from({ length: 10_000 }, (_, i) => ({ id: `n${i}`, title: `N ${i}` }));
    const html = renderToStaticMarkup(
      <GalleryGrid label="Media" items={many} arrangement={arrange(1324, 16, "fit", false, many.length)} viewport={900} thumb={() => null} aspect={() => undefined} selected={-1} onSelect={noop} onStep={noop} onSize={noop} />,
    );
    const options = (html.match(/role="option"/g) ?? []).length;
    expect(options).toBeGreaterThan(16 * 10);
    expect(options).toBeLessThan(16 * 30);
    // Without a detail tiles open nothing: no pointer.
    expect(html).not.toContain("gl-tile opens");
  });
  it("crops in square, and draws no ring while an item flies", () => {
    const html = grid({ arrangement: arrange(1324, 7, "square", false, items.length), ring: false });
    expect(html).toContain("gl-sizer is-square");
    expect(html).not.toContain("gl-ring");
  });
  it("says the next page is coming instead of the count", () => {
    const html = grid({ paging: { done: false, more: noop, loading: "Carico…" } });
    expect(html).toContain("Carico…");
    expect(html).not.toContain("50 foto");
  });
  it("shows the empty state when there is nothing, and nothing at all before the first read", () => {
    const empty = <div className="gl-empty">Niente</div>;
    expect(grid({ items: [], empty, arrangement: arrange(1324, 7, "fit", false, 0) })).toContain("Niente");
    expect(grid({ items: [], empty, arrangement: null })).not.toContain("Niente");
  });
  it("puts captions under the cells when asked", () => {
    const html = grid({ arrangement: arrange(1324, 7, "fit", true, items.length), caption: (i) => ({ primary: i.title, secondary: "ieri" }) });
    expect(html).toContain('class="gl-caption-primary">Foto 1<');
    expect(html).toContain('class="gl-caption-secondary">ieri<');
  });
});

const toolbar = (over: Partial<GalleryToolbarProps> = {}) =>
  renderToStaticMarkup(
    <GalleryToolbar
      mode="grid"
      title="Media"
      dates="21 ago 2023 – 19 nov 2026"
      width={1324}
      canSmaller
      canLarger={false}
      onStep={noop}
      segments={{ label: "Mostra", value: "all", onChange: noop, options: [{ value: "all", label: "Tutte", count: 12 }, { value: "mine", label: "Mie" }, { value: "agent", label: "Agente" }] }}
      search={{ value: "", onChange: noop, placeholder: "Cerca" }}
      filter={{ label: "Filtra", items: [], active: true }}
      proportions="fit"
      onProportions={noop}
      captions={false}
      onCaptions={noop}
      hasInfo
      actions={[
        { id: "dl", label: "Scarica", icon: "download", onSelect: noop, primary: true },
        { id: "copy", label: "Copia percorso", icon: "copy", onSelect: noop },
      ]}
      hasItem={false}
      infoOpen={false}
      onInfo={noop}
      heading={{ title: "19 novembre 2026 alle ore 03:00:42", subtitle: "8 di 16" }}
      zoom={{ scale: 1.28, max: 4, onZoom: noop }}
      onBack={noop}
      {...over}
    />,
  );

describe("the toolbar's markup", () => {
  it("holds the segments and their one-capsule menu together, for the row to fold by its own measure, and only the menu for a crowded album", () => {
    const options = ["Tutti", "Canvas", "Pagine", "Widget"].map((label) => ({ value: label, label }));
    const segments = { label: "Tipo", value: "Widget", options, onChange: noop };
    const grid = (menuBelow?: number) => toolbar({ width: 860, segments: { ...segments, ...(menuBelow === undefined ? {} : { menuBelow }) } }).split("gl-bar-detail")[0]!;
    // Nothing folded before the row is measured; «− | +» is always in it.
    expect(grid()).toContain('data-fold=""');
    expect(grid()).toContain("gl-zoom");
    expect(grid().match(/role="radio"/g)).toHaveLength(4);
    expect(grid()).toMatch(/class="gl-capsule gl-segment-picker" aria-haspopup="menu" aria-expanded="false" aria-label="Tipo · Widget"/);
    // One stop in the tab order: the chosen segment.
    expect(grid().match(/role="radio" aria-checked="[a-z]+" tabindex="0"/g)).toEqual(['role="radio" aria-checked="true" tabindex="0"']);
    expect(grid(Infinity)).toContain('data-fold="segments"');
    expect(grid(Infinity)).not.toContain('role="radio"');
    expect(grid(Infinity)).toContain("gl-segment-picker");
  });
  it("shows counts only when something is there, and lets an empty kind step back", () => {
    const row = (counts: (number | undefined)[]) => {
      const options = ["Tutti", "Canvas", "Pagine"].map((label, i) => ({ value: label, label, ...(counts[i] === undefined ? {} : { count: counts[i] }) }));
      return toolbar({ segments: { label: "Tipo", value: "Tutti", options, onChange: noop } }).split("gl-bar-detail")[0]!;
    };
    const full = row([7, 7, 0]);
    expect([...full.matchAll(/gl-segment-count">(\d+)</g)].map((m) => m[1])).toEqual(["7", "7", "0"]);
    expect(full).toMatch(/class="gl-segment is-empty"><span class="gl-segment-label">Pagine/);
    expect(full).not.toMatch(/class="gl-segment is-empty"><span class="gl-segment-label">Canvas/);
    // An empty collection: no zero says anything.
    const empty = row([0, 0, 0]);
    expect(empty).not.toContain("gl-segment-count");
    expect(empty.match(/gl-segment is-empty/g)).toHaveLength(3);
    // Counts still being read are not zeros.
    expect(row([undefined, 0, 0])).not.toContain("gl-segment-count");
  });
  it("grid: title and dates, zoom with its last level dim, segments, view, item and search capsules", () => {
    const html = toolbar();
    const grid = html.slice(html.indexOf("gl-bar-grid"), html.indexOf("gl-bar-detail"));
    expect(grid).toContain('class="gl-title">Media<');
    expect(grid).toContain("21 ago 2023 – 19 nov 2026");
    expect(grid).toMatch(/aria-label="Riquadri più piccoli" data-tip="Rimpicciolisci">/);
    expect(grid).toMatch(/aria-label="Riquadri più grandi" data-tip="Ingrandisci" disabled=""/);
    expect(grid).toContain('role="radiogroup" aria-label="Mostra"');
    expect(grid).toMatch(/role="radio" aria-checked="true"[^>]*><span class="gl-segment-label">Tutte/);
    expect(grid).toMatch(/gl-segment-label">Tutte<\/span><span class="gl-segment-count">12</);
    expect(grid).toContain('aria-label="Riempi i riquadri"');
    expect(grid).toMatch(/is-marked[^"]*" aria-label="Filtra"/);
    expect(grid).toMatch(/aria-label="Altro" data-tip="Altro" aria-haspopup="menu" aria-expanded="false"/);
    // Nothing selected: info and the primary action dim; only primary actions are buttons.
    expect(grid).toMatch(/aria-label="Informazioni" data-tip="Informazioni" disabled=""/);
    expect(grid).toMatch(/aria-label="Scarica" data-tip="Scarica" disabled=""/);
    expect(grid).not.toContain("Copia percorso");
    expect(grid).toContain('placeholder="Cerca"');
    // The detail's row is there to cross-fade, out of reach.
    expect(html).toMatch(/gl-bar-detail[^"]*" inert=""/);
  });
  it("grid: lit with a selection", () => {
    const html = toolbar({ hasItem: true });
    expect(html).not.toMatch(/aria-label="Informazioni" data-tip="Informazioni" disabled=""/);
    expect(html).not.toMatch(/aria-label="Scarica" data-tip="Scarica" disabled=""/);
  });
  it("detail: back, zoom slider with its percentage, the heading, the item capsule", () => {
    const html = toolbar({ mode: "detail", hasItem: true });
    const detail = html.slice(html.indexOf("gl-bar-detail"));
    expect(html).toMatch(/gl-bar-grid[^"]*" inert=""/);
    expect(html).not.toMatch(/gl-bar-detail[^"]*" inert/);
    expect(detail).toContain('aria-label="Indietro"');
    expect(detail).toMatch(/role="slider" tabindex="0" aria-label="Zoom" aria-valuemin="100" aria-valuemax="400" aria-valuenow="128"/);
    expect(detail).toContain("128%");
    expect(detail).toContain("gl-slider is-lit");
    expect(detail).toContain('class="gl-heading-title">19 novembre 2026 alle ore 03:00:42<');
    expect(detail).toContain('class="gl-heading-subtitle">8 di 16<');
    expect(detail).toContain('aria-label="Informazioni"');
    expect(detail).toContain('aria-label="Scarica"');
    expect(detail).not.toContain("Modifica");
  });
  it("detail: no slider for content that does not zoom", () => {
    expect(toolbar({ mode: "detail", zoom: undefined })).not.toContain('role="slider"');
  });
});

describe("the gallery", () => {
  it("is a region named for its pane, with its toolbar before it is measured", () => {
    const html = renderToStaticMarkup(
      <Gallery label="Media" title="Media" items={items} thumb={thumb} empty={{ icon: "image", title: "Nessuna immagine", text: "" }} detail={{ render: thumb, zoom: true }} />,
    );
    expect(html).toMatch(/aria-label="Media" role="region"/);
    expect(html).toContain('class="gl-title">Media<');
    expect(html).toContain("gl-scroller");
  });
});

describe("the detail's own actions", () => {
  it("follow the item's own in the open item's capsule, and only in the detail", () => {
    const map = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) });
    try {
      const actions = () => [{ id: "dl", label: "Scarica", icon: "download", primary: true, onSelect: noop }];
      const detail = { render: thumb, actions: () => [{ id: "reload", label: "Ricarica", icon: "refresh", primary: true, onSelect: noop }] };
      const gallery = () =>
        renderToStaticMarkup(<Gallery label="Media" title="Media" keep="k" items={items} thumb={thumb} actions={actions} empty={{ icon: "image", title: "", text: "" }} detail={detail} />);
      const grid = gallery();
      expect(grid).toContain('aria-label="Scarica"');
      expect(grid).not.toContain('aria-label="Ricarica"');
      map.set("cadrega.view.k", JSON.stringify({ open: "p2" }));
      const open = gallery();
      const capsule = open.slice(open.indexOf("gl-bar-detail"));
      expect(capsule).toContain('aria-label="Scarica"');
      expect(capsule).toContain('aria-label="Ricarica"');
      expect(capsule.indexOf('aria-label="Scarica"')).toBeLessThan(capsule.indexOf('aria-label="Ricarica"'));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
