import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Advanced, Group, ModalHero, Page, PageHead, Row, useSettingsToast } from "./controls";

/**
 * The modal's shell as the sections of Settings' Round 2 build on it (controls.tsx, settings.css):
 * the two heads a section opens with (a hero, in two columns or as a banner; a plain page head),
 * a row that belongs to the one over it, a fold that is one line of a card, the glass of what lies
 * over a scene, and the tabs' bar, which has a ground only once it is stuck.
 */

const html = (node: ReactNode) => renderToStaticMarkup(node);
const css = readFileSync(new URL("./settings.css", import.meta.url), "utf8");
/** The declarations of the first rule whose selector list is exactly `selector` (not the tail of a longer list). */
const rule = (selector: string) => {
  const at = css.search(new RegExp(`(?<!,)\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{`));
  expect(at, selector).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("a page's head", () => {
  it("is the name, one line and the page's state, where the tabs look for the name", () => {
    const head = html(createElement(PageHead, { title: "Bot", description: "Una riga.", actions: createElement("span", null, "3 Bot") }));
    expect(head).toBe('<header class="st-page-head" data-st-title=""><div class="st-page-copy"><h1>Bot</h1><p>Una riga.</p></div><div class="st-page-actions"><span>3 Bot</span></div></header>');
    // Neither a line nor a side when none is given.
    expect(html(createElement(PageHead, { title: "Voce" }))).toBe('<header class="st-page-head" data-st-title=""><div class="st-page-copy"><h1>Voce</h1></div></header>');
  });

  it("is what `Page` opens with", () => {
    const page = html(createElement(Page, { title: "Wallet", description: "Una riga.", children: createElement("i") }));
    expect(page).toBe(`<div class="st-page">${html(createElement(PageHead, { title: "Wallet", description: "Una riga." }))}<i></i></div>`);
  });

  it("stands nearer the tabs drawn right under it", () => {
    expect(rule(".st-page-head")).toContain("padding: 2px 2px 22px");
    expect(rule(".st-page-head:has(+ .st-tabs-mark)")).toContain("padding-bottom: 10px");
  });
});

describe("a hero", () => {
  const stage = createElement("i", { className: "scene" });

  it("is two columns as it always was: the words, then the scene, then its pills", () => {
    const hero = html(createElement(ModalHero, { id: "wallet-cards", title: "Connect e App", description: "Una riga.", height: 244, className: "cn-hero", controls: "c", pills: "p", stage }));
    expect(hero).toBe(
      '<header class="st-mhero cn-hero" data-setting="wallet-cards" data-st-title="" style="--st-hero-h:244px">' +
        '<div class="st-mhero-copy"><h1>Connect e App</h1><p>Una riga.</p><div class="st-mhero-controls">c</div></div>' +
        '<div class="st-mhero-stage"><i class="scene"></i></div>' +
        '<div class="st-mhero-pills">p</div>' +
        "</header>",
    );
    // No scene: one column. The whole card to the scene: as before.
    expect(html(createElement(ModalHero, { title: "Computer" }))).toBe('<header class="st-mhero is-plain" data-st-title=""><div class="st-mhero-copy"><h1>Computer</h1></div></header>');
    expect(html(createElement(ModalHero, { title: "Orchestra", fullBleed: true, stage }))).toContain('class="st-mhero is-full-bleed"');
  });

  it("is a banner when asked: the scene first, the words, the tools at the top right, the dock along the bottom", () => {
    const hero = html(createElement(ModalHero, { banner: true, height: 344, className: "oc-hero", title: "Orchestra", description: "legenda", tools: "t", dock: "d", stage }));
    expect(hero).toBe(
      '<header class="st-mhero is-banner oc-hero" data-st-title="" style="--st-hero-h:344px">' +
        '<div class="st-mhero-stage"><i class="scene"></i></div>' +
        '<div class="st-mhero-copy"><h1>Orchestra</h1><p>legenda</p></div>' +
        '<div class="st-mhero-tools">t</div>' +
        '<div class="st-mhero-dock">d</div>' +
        "</header>",
    );
    // A dock as wide as what it holds; a banner that says no height is 320 px tall, not the two columns' 228.
    const bare = html(createElement(ModalHero, { banner: true, title: "Aspetto", dock: "d", dockFit: true, stage }));
    expect(bare).toContain('<div class="st-mhero-dock is-fit">d</div>');
    expect(bare).toContain('style="--st-hero-h:320px"');
    expect(html(createElement(ModalHero, { title: "Notifiche", stage }))).not.toContain("--st-hero-h");
    // The banner's exact height, the scene under everything, the glass of its tools and its dock.
    expect(rule(".st-mhero.is-banner")).toMatch(/display: block;\s+height: var\(--st-hero-h, 320px\);\s+min-height: 0;/);
    expect(rule(".st-mhero.is-banner .st-mhero-stage")).toMatch(/position: absolute;\s+inset: 0;/);
    expect(rule(".st-mhero-tools")).toMatch(/right: 14px;\s+top: 14px;/);
    expect(rule(".st-glass,\n.st-mhero-dock")).toContain("backdrop-filter: blur(18px) saturate(1.25)");
    expect(rule(".st-mhero-dock")).toMatch(/left: 12px;\s+right: 12px;\s+bottom: 12px;/);
    expect(rule(".st-mhero-dock.is-fit")).toContain("width: max-content");
    // The two columns' narrow layout leaves a banner alone.
    expect(css).toContain(".st-mhero:not(.is-full-bleed):not(.is-banner) .st-mhero-stage");
  });
});

describe("the rows of a card", () => {
  it("indent a row that belongs to the one over it", () => {
    expect(html(createElement(Row, { id: "bot-light-level", title: "Intensità", sub: true }))).toContain('class="st-row is-sub" data-setting="bot-light-level"');
    expect(html(createElement(Row, { title: "Intensità" }))).toContain('class="st-row"');
    expect(rule(".st-row.is-sub")).toContain("padding-left: 38px");
  });

  it("hold a fold as one of their lines", () => {
    const fold = html(createElement(Group, { title: "Luce", children: createElement(Advanced, { variant: "row", id: "bot-light-look", className: "st-bt-adv", title: "Com'è fatta", hint: "30 px", disabled: true, children: createElement(Row, { title: "Sfocatura", sub: true }) }) }));
    expect(fold).toContain('<div class="st-card"><section class="st-advanced is-row is-disabled st-bt-adv" data-setting="bot-light-look">');
    expect(fold).toContain('<span class="st-advanced-hint">30 px</span>');
    // A fold of its own, between groups, is as it was.
    expect(html(createElement(Advanced, { title: "Avanzate", children: "x" }))).toContain('<section class="st-advanced">');
    expect(rule(".st-advanced.is-row > .st-advanced-toggle")).toMatch(/min-height: 52px;\s+padding: 0 18px 0 38px !important;\s+border: 0 !important;/);
    expect(rule(".st-advanced.is-row")).toContain("margin-top: 0");
  });
});

describe("the tabs' bar", () => {
  it("has no ground at rest, and the sheet's once it is stuck", () => {
    const rest = rule(".st-tabs");
    expect(rest).toContain("background: transparent");
    expect(rest).toMatch(/-webkit-backdrop-filter: none;\s+backdrop-filter: none;/);
    const stuck = rule(".st-tabs.is-stuck");
    expect(stuck).toContain("background: color-mix(in srgb, var(--m-sheet-solid) 92%, transparent)");
    expect(stuck).toContain("backdrop-filter: blur(14px)");
    expect(stuck).toContain("box-shadow: 0 1px 0 var(--st-line)");
  });
});

describe("a word that something was done", () => {
  it("does nothing outside the modal", () => {
    let say: (text: string) => void = () => {
      throw new Error("not read");
    };
    const Probe = () => {
      say = useSettingsToast();
      return null;
    };
    html(createElement(Probe));
    expect(() => say("Renty è tornato nella sidebar")).not.toThrow();
    expect(rule(".st-toast")).toContain("opacity: 0");
    expect(rule(".st-toast.is-on")).toContain("opacity: 1");
  });
});
