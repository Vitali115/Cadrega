import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GalleryInfoPanel, infoWhen } from "./GalleryInfoPanel";

describe("the info panel", () => {
  it("says the name and the kind alone when that is all there is", () => {
    const html = renderToStaticMarkup(<GalleryInfoPanel info={{ name: "Grafico.png", kind: "Widget" }} />);
    expect(html).toBe(
      '<div class="gl-info"><div class="gl-info-head"><div class="gl-info-name">Grafico.png</div></div>' +
        '<div class="gl-info-card"><div class="gl-info-kind">Widget</div></div></div>',
    );
    for (const absent of ["gl-info-when", "gl-info-detail", "gl-info-facts", "gl-info-badge", "gl-info-rows", "<input", "<textarea"])
      expect(html).not.toContain(absent);
  });

  it("says the date and time in Italian under the name", () => {
    const when = new Date(2026, 10, 19, 3, 0, 42).getTime();
    expect(infoWhen(when)).toBe("19 novembre 2026 · 03:00");
    const html = renderToStaticMarkup(<GalleryInfoPanel info={{ name: "a.png", kind: "Screenshot", when }} />);
    expect(html).toContain('<div class="gl-info-name">a.png</div><div class="gl-info-when">19 novembre 2026 · 03:00</div>');
  });

  it("draws the card: kind, detail, facts spread and the badge at their end", () => {
    const html = renderToStaticMarkup(
      <GalleryInfoPanel
        info={{
          name: "Screenshot 2026-11-19 alle 03.00.36.png",
          kind: "Screenshot",
          detail: <em>Da questo Mac</em>,
          facts: ["5 MP", "2980 × 1682", "330 KB"],
          badge: "PNG",
        }}
      />,
    );
    expect(html).toContain(
      '<div class="gl-info-card"><div class="gl-info-kind">Screenshot</div><div class="gl-info-detail"><em>Da questo Mac</em></div>' +
        '<div class="gl-info-facts"><span class="gl-info-fact">5 MP</span><span class="gl-info-fact">2980 × 1682</span>' +
        '<span class="gl-info-fact">330 KB</span><span class="gl-info-badge">PNG</span></div></div>',
    );
  });

  it("shows a badge with no facts, and facts with no badge", () => {
    expect(renderToStaticMarkup(<GalleryInfoPanel info={{ name: "n", kind: "k", badge: "SVG" }} />)).toContain(
      '<div class="gl-info-facts"><span class="gl-info-badge">SVG</span></div>',
    );
    const html = renderToStaticMarkup(<GalleryInfoPanel info={{ name: "n", kind: "k", facts: ["12 KB"] }} />);
    expect(html).toContain('<div class="gl-info-facts"><span class="gl-info-fact">12 KB</span></div>');
    expect(html).not.toContain("gl-info-badge");
  });

  it("lists the rows, each a label and its value", () => {
    const html = renderToStaticMarkup(
      <GalleryInfoPanel
        info={{
          name: "n",
          kind: "k",
          rows: [
            { label: "Chat", value: "Widget artefatti" },
            { label: "Modello", value: <b>Opus 5.5</b> },
          ],
        }}
      />,
    );
    expect(html).toContain(
      '<dl class="gl-info-rows"><div class="gl-info-row"><dt>Chat</dt><dd>Widget artefatti</dd></div>' +
        '<div class="gl-info-row"><dt>Modello</dt><dd><b>Opus 5.5</b></dd></div></dl>',
    );
    expect(renderToStaticMarkup(<GalleryInfoPanel info={{ name: "n", kind: "k", rows: [] }} />)).not.toContain("gl-info-rows");
  });
});
