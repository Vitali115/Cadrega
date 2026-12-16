import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { drivePage, headless } from "../test/headless-chromium";
import { handwriting } from "./PagesEmpty";
import { PAGE_FOLDS } from "./PagesToolbar";

/**
 * Pagina in the app's one geometry, measured in a real browser at every pane width from 320 to
 * 1200 px, under the app's own stylesheets in their order (the modules' sheets as styles/prelude.ts
 * has them, then design.css, the light theme and shapes.css). What must hold at every width:
 * - the home's bar is one band of 52 whose controls are 36: the gallery's segmented filter, the
 *   view's circle, the search (its capsule, or the circle that opens it) and «Nuova pagina», a
 *   circle in the pearl. A round button is a circle of 36 on both axes; nothing is cut and nothing
 *   scrolls sideways: the row folds whole pieces instead (PAGE_FOLDS), a wider pane never folding
 *   more than a narrower one;
 * - the segmented cursor is exactly its chosen segment, 28 high at 4 from the track's edge, its
 *   words centred with 13 px of air on each side;
 * - an open page's head is a band of 52 too: an icon alone is a circle of 32, a tag a capsule of 32;
 * - the empty home's arrow ends under «Nuova pagina», inside the pane, clear of the drawing and of
 *   the words, and is not there in the Cestino or in a low pane.
 * And in each style and mode (Flat and Fumé, dark and light): the bar has the gallery's own scale
 * and materials, the cursor stands apart from its track, the drawing is one ink over the ground.
 */
const page = (css: string) => `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { certifiedStyle, styleSheet } from "@cadrega/contracts";
import { PagesToolbar } from "./apps/renderer/src/spazio/PagesToolbar";
import { PagesEmpty } from "./apps/renderer/src/spazio/PagesEmpty";
import { SpazioCard } from "./apps/renderer/src/spazio/SpazioCard";
import { SpMenu } from "./apps/renderer/src/spazio/SpMenu";
import { SpIcon } from "./apps/renderer/src/spazio/SpazioUI";

const style = document.createElement("style");
style.textContent = ${JSON.stringify(css)} + " html,body{height:auto!important;overflow:visible!important;position:static!important}";
document.head.append(style);
// Two frames: the resize is observed in the first, and React has answered by the second.
const after = (ms = 0) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ms))));
const noop = () => {};
const shown = (el) => !!el && el.getClientRects().length > 0;
const size = (el) => { const r = el.getBoundingClientRect(); return [r.width, r.height]; };
const off = (a, b) => Math.abs(a - b) > 0.05;
const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const FILTERS = {
  // Vitali's screenshot: a chat with no project and no tags.
  few: [{ id: "all", label: "Tutte" }, { id: "trash", label: "Cestino" }],
  many: [
    { id: "chat", label: "Questa chat" }, { id: "project", label: "Progetto" }, { id: "all", label: "Tutte" },
    { id: "tag:design", label: "#design" }, { id: "tag:release-3.5", label: "#release-3.5" }, { id: "tag:ricerca", label: "#ricerca" },
    { id: "trash", label: "Cestino" },
  ],
};
const EMPTY = {
  all: ["Ancora nessuna pagina", "Scrivi, pianifica e raccogli le tue idee con un agente"],
  trash: ["Il cestino è vuoto", "Le pagine eliminate restano qui finché non le elimini definitivamente"],
};
const pageOf = (i) => ({
  id: "pg_" + i, title: ["Piano di rilascio 3.5", "Note di design", "", "Ricerca Orchestra", "Collaudo"][i % 5], createdAt: 1, updatedAt: Date.UTC(2026, 11, 1 + i),
  updatedBy: { kind: "user" }, pinned: i === 0, color: [undefined, "blue", "green", undefined, "orange"][i % 5], revision: 1, blocks: 3,
  preview: i % 5 === 2 ? [] : [{ type: "h2", text: "Obiettivi" }, { type: "text", text: "Chiudere la 3.5 con il Design System unificato." }, { type: "todo", text: "Pagina", checked: true }],
});

/** The home as PageTab.tsx lays it out: the bar, then the pages or the empty home. */
function Home({ filters, start = "all", content = "empty", onShown }) {
  const [filter, setFilter] = React.useState(start);
  const [layout, setLayout] = React.useState(content === "list" ? "list" : "grid");
  const [query, setQuery] = React.useState("");
  React.useEffect(() => { onShown?.(filter); }, [filter]);
  const inviting = !query && !filter.startsWith("tag:") && filter !== "trash";
  const words = EMPTY[filter === "trash" ? "trash" : "all"];
  const pages = Array.from({ length: 7 }, (_, i) => pageOf(i));
  return (
    <div className="spz-page is-tab" style={{ position: "absolute", inset: 0 }}>
      <div className="spz-home">
        <PagesToolbar filters={filters} filter={filter} onFilter={setFilter} layout={layout} onLayout={setLayout} query={query} onQuery={setQuery} onCreate={noop} />
        {content === "empty" ? (
          <PagesEmpty title={words[0]} text={words[1]} onCreate={inviting ? noop : undefined} />
        ) : layout === "grid" ? (
          <div className="spz-cards" role="list">{pages.map((p) => <SpazioCard key={p.id} page={p} menuOpen={false} onOpen={noop} onMenu={noop} />)}</div>
        ) : (
          <div className="spz-list" role="table">
            <div className="spz-list-head" role="row"><span>Nome</span><span>Ultima attività</span></div>
            {pages.map((p) => (
              <div key={p.id} className="spz-row" role="row" tabIndex={0}>
                <span className="spz-row-name"><span className="spz-tile"><SpIcon name="page" size={17} /></span><button type="button" className="spz-row-open">{p.title || "Senza titolo"}</button></span>
                <span className="spz-row-muted">2 giorni fa</span>
                <button type="button" className="spz-row-more is-open" aria-haspopup="menu"><SpIcon name="more" size={17} /></button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** An open page's head, its markup PageView.tsx's and PageTags.tsx's (the test below holds the class names to the sources). */
function Head({ menu, menuX = 9999 }) {
  return (
    <div className="spz-page is-tab" style={{ position: "absolute", inset: 0 }}>
      <div className="spz-pageview">
        <div className="spz-ptoolbar">
          <button type="button" className="spz-icon-btn"><SpIcon name="back" size={17} /></button>
          <div className="spz-meta">
            <button type="button" className="spz-tag"><SpIcon name="page" size={16} className="spz-tag-icon" /><span className="spz-tag-label">Cadrega-3</span></button>
            <button type="button" className="spz-tag is-color spz-tint-blue"><span className="spz-color-dot" /></button>
            {["design", "release-3.5", "ricerca", "un-tag-dal-nome-molto-lungo"].map((tag) => (
              <button key={tag} type="button" className="spz-tag is-tag"><span className="spz-tag-label">#{tag}</span></button>
            ))}
            <button type="button" className="spz-tag is-add"><SpIcon name="plus" size={16} /></button>
          </div>
          <span className="spz-ptoolbar-space" />
          <button type="button" className="spz-icon-btn is-on" aria-pressed="true"><SpIcon name="clock" size={18} /></button>
          <button type="button" className="spz-icon-btn" aria-haspopup="menu" aria-expanded={!!menu}><SpIcon name="more" size={18} /></button>
        </div>
        <div className="spz-docscroll"><article className="spz-doc"><h1 className="spz-doc-title">Piano di rilascio 3.5</h1><div className="spz-edit">Chiudere la 3.5 con il Design System unificato.</div></article></div>
        {menu && (
          <SpMenu
            at={{ x: menuX, y: 48 }}
            width={260}
            onClose={noop}
            items={[
              { label: "Fissa", icon: "pin", onSelect: noop },
              { label: "Copia link", icon: "link", onSelect: noop },
              { kind: "sep" },
              { kind: "heading", label: "Vista" },
              { label: "Mostra gli autori", icon: "authors", checked: true, onSelect: noop },
              { kind: "sep" },
              { label: "Elimina", icon: "trash", danger: true, onSelect: noop },
            ]}
          />
        )}
      </div>
    </div>
  );
}

function measureBar(host) {
  const home = host.querySelector(".spz-home"), bar = host.querySelector(".spz-bar");
  const box = bar.getBoundingClientRect(), barStyle = getComputedStyle(bar);
  const pieces = [...bar.children].flatMap((c) => (c.classList.contains("spz-bar-tools") ? [...c.children] : [c])).filter(shown);
  const round = [...bar.querySelectorAll(".gl-icon-button, .spz-new")].filter(shown);
  const high = [...bar.querySelectorAll(".gl-capsule, .gl-segmented, .gl-search")].filter(shown).map(size);
  // A capsule with one button showing is a circle.
  const alone = [...bar.querySelectorAll(".gl-capsule")].filter(shown).filter((c) => c.querySelector(".gl-icon-button") && [...c.children].filter(shown).length === 1).map(size);
  const segmented = bar.querySelector(".gl-segmented"), picker = bar.querySelector(".gl-segment-picker"), make = bar.querySelector(".spz-new");
  const out = {
    fold: bar.dataset.fold,
    band: box.height,
    circles: round.length,
    ovals: round.map(size).filter(([w, h]) => off(w, h) || off(w, 36)).length,
    unround: round.filter((el) => getComputedStyle(el).borderRadius !== "50%").length,
    low: high.filter(([, h]) => off(h, 36)).length,
    aloneOvals: alone.filter(([w, h]) => off(w, 36) || off(h, 36)).length,
    cut: Math.max(0, Math.max(...pieces.map((p) => p.getBoundingClientRect().right)) - (box.right - parseFloat(barStyle.paddingRight))),
    before: Math.max(0, box.left + parseFloat(barStyle.paddingLeft) - Math.min(...pieces.map((p) => p.getBoundingClientRect().left))),
    sideways: home.scrollWidth - home.clientWidth,
    segmented: shown(segmented),
    picker: shown(picker),
    search: shown(bar.querySelector(".gl-search")) ? "field" : shown(bar.querySelector(".gl-search-round")) ? "round" : "none",
    // «Nuova pagina» keeps the row's end.
    last: pieces.at(-1) === make,
  };
  if (out.segmented) {
    const chosen = segmented.querySelector('[aria-checked="true"]');
    const pill = segmented.querySelector(".gl-segmented-pill");
    const a = chosen.getBoundingClientRect(), b = pill.getBoundingClientRect();
    out.cursorOff = Math.max(Math.abs(a.left - b.left), Math.abs(a.width - b.width), Math.abs(b.height - 28), Math.abs(b.top - segmented.getBoundingClientRect().top - 4));
    out.air = [...segmented.querySelectorAll(".gl-segment")].map((s) => {
      const kids = [...s.children].filter(shown), sb = s.getBoundingClientRect();
      return [kids[0].getBoundingClientRect().left - sb.left, sb.right - kids.at(-1).getBoundingClientRect().right];
    });
    out.align = getComputedStyle(chosen).textAlign;
  }
  const hint = host.querySelector(".spz-hint");
  if (shown(hint)) {
    const homeBox = home.getBoundingClientRect();
    const parts = [...hint.children].map((el) => el.getBoundingClientRect());
    const curl = hint.querySelector(".spz-hint-curl").getBoundingClientRect();
    const target = make.getBoundingClientRect();
    out.hint = {
      // Any stroke of it over the drawing, the title or the text.
      clash: [".spz-blank-art", ".spz-blank-title", ".spz-blank-text"].map((sel) => host.querySelector(sel)).filter(shown).some((el) => parts.some((part) => meets(part, el.getBoundingClientRect()))),
      out: Math.max(0, homeBox.left - Math.min(...parts.map((r) => r.left)), Math.max(...parts.map((r) => r.right)) - homeBox.right),
      // The arrow's head (at 65 of the curl's 75) against the button's centre, and how far under it.
      tipOff: Math.abs(curl.left + (curl.width * 65) / 75 - (target.left + target.width / 2)),
      under: curl.top - target.bottom,
    };
  }
  return out;
}

function measureHead(host) {
  const bar = host.querySelector(".spz-ptoolbar"), box = bar.getBoundingClientRect(), barStyle = getComputedStyle(bar);
  const circles = [...bar.querySelectorAll(".spz-icon-btn, .spz-tag.is-add, .spz-tag.is-color")].filter(shown);
  const pills = [...bar.querySelectorAll(".spz-tag:not(.is-add):not(.is-color)")].filter(shown);
  const meta = bar.querySelector(".spz-meta").getBoundingClientRect();
  const ends = bar.querySelectorAll(".spz-icon-btn");
  return {
    band: box.height,
    circles: circles.length,
    ovals: circles.map(size).filter(([w, h]) => off(w, h) || off(w, 32)).length,
    unround: circles.filter((el) => getComputedStyle(el).borderRadius !== "50%").length,
    pills: pills.length,
    lowPills: pills.filter((el) => off(size(el)[1], 32) || getComputedStyle(el).borderRadius !== "16px").length,
    cut: Math.max(0, ends[ends.length - 1].getBoundingClientRect().right - (box.right - parseFloat(barStyle.paddingRight))),
    // A circle cut by the tags' own edge.
    clipped: [...bar.querySelectorAll(".spz-tag.is-add, .spz-tag.is-color")].filter(shown).filter((el) => el.getBoundingClientRect().right > meta.right + 0.5).length,
    // The two ends' centres, from the pane's edges.
    ends: [ends[0].getBoundingClientRect().left + 16 - box.left, box.right - (ends[ends.length - 1].getBoundingClientRect().right - 16)],
    sideways: bar.scrollWidth - bar.clientWidth,
  };
}

const paint = (el, ...props) => { const s = getComputedStyle(el); return props.map((p) => s[p]); };
const GL = ["--gl-accent", "--gl-text", "--gl-muted", "--gl-faint", "--gl-ground", "--gl-ctl", "--gl-pad", "--gl-gap", "--gl-raised", "--gl-raised-shadow", "--gl-raised-edge", "--gl-well", "--gl-well-shadow", "--gl-veil", "--gl-groove"];
const vars = (el) => { const s = getComputedStyle(el); return GL.map((name) => s.getPropertyValue(name).trim()); };

// What React could not render: it empties the root, so the run says it instead of a missing node.
const broken = [];
const rootOf = (host) => createRoot(host, { onUncaughtError: (error) => broken.push(String(error?.stack || error)) });
const seen = { bars: {}, looks: {} };
// Where the run is, for an error to say.
let step = "start";
const stage = (height) => {
  const host = document.createElement("div");
  host.style.cssText = "position:relative;width:1200px;height:" + height + "px";
  document.body.append(host);
  return host;
};

// One scene at the page's top left, for a picture of it (the test asks with CADREGA_SPAZIO_SHOTS).
let sceneRoot, sceneHost, fume;
window.__scene = async ({ look, width, height, kind }) => {
  fume ??= Object.assign(document.createElement("style"), { textContent: styleSheet(certifiedStyle("fume")) });
  if (look.startsWith("fume")) document.head.append(fume); else fume.remove();
  document.body.classList.toggle("synara-light", look.endsWith("light"));
  document.body.style.background = "var(--bg)";
  for (const el of [...document.body.children]) if (el !== sceneHost && el.tagName === "DIV" && el.style.position === "relative") el.remove();
  sceneRoot?.unmount();
  sceneHost?.remove();
  sceneHost = stage(height);
  sceneHost.style.width = width + "px";
  document.body.prepend(sceneHost);
  sceneRoot = createRoot(sceneHost);
  const scenes = {
    empty: <Home filters={FILTERS.many} start="chat" />,
    few: <Home filters={FILTERS.few} />,
    trash: <Home filters={FILTERS.many} start="trash" />,
    grid: <Home filters={FILTERS.many} content="grid" />,
    list: <Home filters={FILTERS.many} content="list" />,
    head: <Head menu menuX={width - 272} />,
  };
  flushSync(() => sceneRoot.render(scenes[kind]));
  await after(60);
  return true;
};

(async () => {
  try {
    // The two homes and the head side by side in time: each in a host of its own, all resized together.
    const live = Object.entries(FILTERS).map(([name, filters]) => {
      const host = stage(620);
      const state = { name, host, root: rootOf(host), rows: [], filter: "all" };
      flushSync(() => state.root.render(<Home filters={filters} onShown={(f) => (state.filter = f)} />));
      return state;
    });
    const headHost = stage(300), headRoot = rootOf(headHost), heads = [];
    flushSync(() => headRoot.render(<Head />));
    const resize = async (width) => {
      for (const host of [...live.map((l) => l.host), headHost]) host.style.width = width + "px";
      await after();
    };
    for (let width = 1200; width >= 320; width -= 8) {
      step = "the sweep at " + width;
      await resize(width);
      for (const home of live) home.rows.push({ width, ...measureBar(home.host) });
      heads.push({ width, ...measureHead(headHost) });
    }
    seen.heads = heads;
    // A low pane: the arrow is gone before it could meet the drawing.
    step = "a low pane";
    await resize(420);
    for (const home of live) home.host.style.height = "440px";
    await after();
    seen.low = { hint: !!measureBar(live[0].host).hint, art: size(live[0].host.querySelector(".spz-blank-art")) };
    for (const home of live) home.host.style.height = "400px";
    await after();
    seen.lower = { art: size(live[0].host.querySelector(".spz-blank-art")), sideways: live[0].host.querySelector(".spz-home").scrollWidth - 420 };
    for (const home of live) home.host.style.height = "620px";
    // Back to wide (the row unfolds), then the choice moves: the cursor follows it.
    step = "the choice moving";
    await resize(1200);
    for (const home of live) {
      step = "wide again: " + home.name;
      home.wide = measureBar(home.host);
    }
    step = "the choice moving";
    const many = live.find((l) => l.name === "many");
    many.host.querySelectorAll(".gl-segment")[4].click();
    await after(400);
    many.moved = { ...measureBar(many.host), filter: many.filter, blank: many.host.querySelector(".spz-blank").className, make: !!many.host.querySelector(".spz-blank-make") };
    // The Cestino: the empty home steps back, with no arrow and nothing to press.
    many.host.querySelectorAll(".gl-segment")[6].click();
    await after(400);
    const art = many.host.querySelector(".spz-blank-art");
    many.trash = { filter: many.filter, hint: !!many.host.querySelector(".spz-hint"), make: !!many.host.querySelector(".spz-blank-make"), opacity: getComputedStyle(art).opacity };
    many.host.querySelectorAll(".gl-segment")[0].click();
    await after(400);
    // The search folded: its round button opens the field over the row, 36 high, inside the bar.
    step = "the search opening";
    await resize(420);
    const round = many.host.querySelector(".gl-search-round .gl-icon-button");
    round.click();
    await after(60);
    const field = many.host.querySelector(".gl-search"), barBox = many.host.querySelector(".spz-bar").getBoundingClientRect(), fieldBox = field.getBoundingClientRect();
    seen.search = { open: shown(field), size: size(field), inside: fieldBox.left >= barBox.left && fieldBox.right <= barBox.right, radius: getComputedStyle(field).borderRadius, focused: document.activeElement === field.querySelector("input") };
    document.activeElement?.blur?.();
    await resize(1200);
    for (const home of live) seen.bars[home.name] = { rows: home.rows, wide: home.wide, moved: home.moved, trash: home.trash };

    // The pages themselves and a page's menu: sheets at R 12, tiles at R 8, «⋯» a circle of 28.
    step = "the pages and the menu";
    const body = stage(620), bodyRoot = rootOf(body);
    flushSync(() => bodyRoot.render(<Home filters={FILTERS.many} content="grid" />));
    await after(60);
    const card = body.querySelector(".spz-card");
    seen.card = { radius: getComputedStyle(card).borderRadius, sheet: getComputedStyle(card.querySelector(".spz-sheet")).borderRadius, more: [...size(card.querySelector(".spz-card-more")), getComputedStyle(card.querySelector(".spz-card-more")).borderRadius] };
    flushSync(() => bodyRoot.render(<Home key="list" filters={FILTERS.many} content="list" />));
    await after(60);
    const row = body.querySelector(".spz-row");
    seen.row = { size: size(row)[1], radius: getComputedStyle(row).borderRadius, more: [...size(row.querySelector(".spz-row-more")), getComputedStyle(row.querySelector(".spz-row-more")).borderRadius] };
    flushSync(() => bodyRoot.render(<Head key="head" menu />));
    await after(60);
    const menu = document.querySelector(".cx-menu.spz-pmenu");
    seen.menu = { radius: getComputedStyle(menu).borderRadius, item: getComputedStyle(menu.querySelector(".cx-item")).borderRadius, inside: menu.getBoundingClientRect().right <= innerWidth };
    bodyRoot.unmount();
    body.remove();

    // The four looks: Flat sets nothing (the stylesheets' own values), Fumé puts its sheet on the page.
    // Beside the bar a .gl-root, whose scale and materials the bar must have.
    const probe = document.createElement("div");
    probe.className = "gl-root";
    probe.style.cssText = "position:static;height:0";
    many.host.querySelector(".spz-page").append(probe);
    const sheet = document.createElement("style");
    sheet.textContent = styleSheet(certifiedStyle("fume"));
    for (const look of ["flat-dark", "flat-light", "fume-dark", "fume-light"]) {
      step = look;
      if (look.startsWith("fume")) document.head.append(sheet);
      else sheet.remove();
      document.body.classList.toggle("synara-light", look.endsWith("light"));
      // Past the colours' own transitions (a colour read on its way is neither mode's).
      await after(300);
      const bar = many.host.querySelector(".spz-bar"), blank = many.host.querySelector(".spz-blank");
      const inks = [...blank.querySelectorAll(".spz-blank-art [fill], .spz-blank-art [stroke]")].flatMap((el) => paint(el, "fill", "stroke")).filter((c) => c !== "none");
      seen.looks[look] = {
        bar: vars(bar),
        gallery: vars(probe),
        track: paint(bar.querySelector(".gl-segmented"), "backgroundColor", "backgroundImage", "boxShadow"),
        pill: paint(bar.querySelector(".gl-segmented-pill"), "backgroundColor", "backgroundImage", "boxShadow"),
        pearl: paint(bar.querySelector(".spz-new"), "backgroundColor", "backgroundImage", "color"),
        ground: getComputedStyle(blank).getPropertyValue("--es-page").trim(),
        inks: [...new Set(inks)],
        title: paint(blank.querySelector(".spz-blank-title"), "color")[0],
        hand: paint(blank.querySelector(".spz-hint"), "color")[0],
      };
    }
    sheet.remove();
    document.body.classList.remove("synara-light");
    for (const home of live) home.root.unmount();
    headRoot.unmount();
  } catch (error) {
    seen.error = step + ": " + String(error?.stack || error);
  }
  if (broken.length) seen.error = step + ": " + broken.join(" | ") + (seen.error ? " | " + seen.error : "");
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

interface BarRow {
  width: number;
  fold: string;
  band: number;
  circles: number;
  ovals: number;
  unround: number;
  low: number;
  aloneOvals: number;
  cut: number;
  before: number;
  sideways: number;
  segmented: boolean;
  picker: boolean;
  search: "field" | "round" | "none";
  last: boolean;
  cursorOff?: number;
  air?: [number, number][];
  align?: string;
  hint?: { clash: boolean; out: number; tipOff: number; under: number };
}
interface HeadRow {
  width: number;
  band: number;
  circles: number;
  ovals: number;
  unround: number;
  pills: number;
  lowPills: number;
  cut: number;
  clipped: number;
  ends: [number, number];
  sideways: number;
}
interface Look {
  bar: string[];
  gallery: string[];
  track: string[];
  pill: string[];
  pearl: string[];
  ground: string;
  inks: string[];
  title: string;
  hand: string;
}
interface Seen {
  error?: string;
  bars: Record<string, { rows: BarRow[]; wide: BarRow; moved?: BarRow & { filter: string; blank: string; make: boolean }; trash?: { filter: string; hint: boolean; make: boolean; opacity: string } }>;
  heads: HeadRow[];
  low: { hint: boolean; art: number[] };
  lower: { art: number[]; sideways: number };
  search: { open: boolean; size: number[]; inside: boolean; radius: string; focused: boolean };
  card: { radius: string; sheet: string; more: (number | string)[] };
  row: { size: number; radius: string; more: (number | string)[] };
  menu: { radius: string; item: string; inside: boolean };
  looks: Record<string, Look>;
}

const SRC = "apps/renderer/src";
const source = (file: string) => readFile(join(SRC, file), "utf8");
/** A computed colour's channels on 0–255: `rgb(…)`, or `color(srgb …)` as a color-mix computes. */
const grey = (colour: string) => {
  const scale = colour.startsWith("color(") ? 255 : 1;
  const [r = 0, g = 0, b = 0] = (colour.match(/[\d.]+/g) ?? []).map((n) => Math.round(Number(n) * scale));
  return { neutral: r === g && g === b, light: (r + g + b) / 3 };
};

it("the home is the bar and the empty home, with nothing of the old two rows", async () => {
  const tab = await source("spazio/PageTab.tsx");
  expect(tab).toContain("<PagesToolbar");
  expect(tab).toContain("<PagesEmpty");
  for (const gone of ["EmptyGlyph", "spz-tablist", "spz-tab-tools", "spz-new-button", "spz-search", "spz-circle", "spz-home-inner"]) {
    expect(tab, gone).not.toContain(gone);
    expect(await source("spazio/spazio.css"), gone).not.toContain(gone);
  }
  // The bar is made of the gallery's own pieces, never a copy of them.
  const bar = await source("spazio/PagesToolbar.tsx");
  expect(bar).toMatch(/import \{ Capsule, IconButton, SearchField, Segmented \} from "\.\.\/gallery\/controls"/);
  expect(PAGE_FOLDS).toEqual(["search", "segments"]);
  const css = await source("spazio/spazio.css");
  for (const fold of PAGE_FOLDS) expect(css, fold).toContain(`.spz-bar[data-fold~="${fold}"]`);
  // The arrow only where a page can be made: not in the Cestino, under a tag or a search.
  expect(tab).toMatch(/const inviting = !query && \(shown === "chat" \|\| shown === "project" \|\| shown === "all"\)/);
  // No stylesheet of its own: Spazio keeps its two.
  expect((await readdir(join(SRC, "spazio"))).filter((f) => f.endsWith(".css")).sort()).toEqual(["page.css", "spazio.css"]);
});

it("the empty home's drawing has no colour of its own, and its hand writes «Nuova pagina» in every language", async () => {
  const empty = await source("spazio/PagesEmpty.tsx");
  // Every fill and stroke of the drawing is one of the ink's strengths.
  const art = empty.slice(empty.indexOf("const art ="), empty.indexOf("export function PagesEmpty"));
  const paints = [...art.matchAll(/\b(?:fill|stroke)="([^"]+)"/g)].map((m) => m[1]!);
  expect(paints.length).toBeGreaterThan(15);
  for (const value of paints) expect(value === "none" || /^var\(--es-[a-z-]+\)$/.test(value), value).toBe(true);
  expect(art).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  // …and each strength is the page's ink mixed into the page's ground, as the other panels' drawings.
  const css = await source("spazio/spazio.css");
  const blank = css.slice(css.indexOf(".spz-blank {"), css.indexOf(".spz-blank-art {"));
  expect(blank).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  for (const name of new Set(paints.filter((p) => p !== "none").map((p) => p.slice(4, -1))))
    expect(blank, name).toMatch(new RegExp(`${name}: color-mix\\(in srgb, var\\(--es-ink\\) var\\(--es-k-[a-z-]+\\), var\\(--es-page\\)\\)|${name}: var\\(--s-page-solid, var\\(--bg\\)\\)`));
  expect(blank).toContain("--es-ink: var(--text);");
  // The strengths shared with Subagenti and Widget are design.css's own, in both modes.
  const design = await source("design.css");
  const shared = (text: string, from: string) => Object.fromEntries([...text.slice(text.indexOf(from)).split("}")[0]!.matchAll(/(--es-k-[a-z-]+): (\d+)%/g)].map((m) => [m[1], m[2]]));
  for (const [ours, theirs] of [
    [shared(css, ".spz-blank {"), shared(design, ".illustrated-empty {")],
    [shared(css, "body.synara-light .spz-blank {"), shared(design, "body.synara-light .illustrated-empty {")],
  ] as const) {
    const both = Object.keys(theirs).filter((name) => name in ours);
    expect(both.length).toBeGreaterThanOrEqual(6);
    for (const name of both) expect(ours[name], name).toBe(theirs[name]);
  }
  for (const locale of ["it", "en"]) {
    const words = JSON.parse(await readFile(`packages/i18n/locales/${locale}/workspace.json`, "utf8"))["spazio.action.newPage"] as string;
    const drawn = handwriting(words);
    expect(drawn, `${locale}: ${words}`).not.toBeNull();
    expect(drawn!.strokes.length).toBe(words.replace(/\s/g, "").length);
  }
  // A letter the hand lacks: the hint falls back to a script face instead of a hole in the word.
  expect(handwriting("Pagina ø")).toBeNull();
});

it("an open page's head is drawn with the classes the browser measures", async () => {
  const view = await source("spazio/PageView.tsx");
  expect(view).toContain('<div className="spz-ptoolbar">');
  expect(view.match(/className=\{?[`"]spz-icon-btn/g)?.length).toBe(3);
  expect(view).toContain("aria-expanded={!!pageMenu}");
  const tags = await source("spazio/PageTags.tsx");
  for (const name of ['className="spz-meta"', "`spz-tag ${", "`spz-tag is-color ", "`spz-tag is-tag ", "`spz-tag is-add "]) expect(tags, name).toContain(name);
  // A page's menus are the app's own sheet.
  expect(await source("spazio/SpMenu.tsx")).toContain("className={`cx-menu spz-pmenu ${className}`}");
});

const check = it.skipIf(!headless.binary);

check("Pagina keeps every circle round and every control on the scale from 320 to 1200 px, and folds instead of squeezing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-spazio-fit-"));
  let browser: Awaited<ReturnType<typeof drivePage>> | undefined;
  try {
    // The app's order: the modules' sheets (styles/prelude.ts), then design.css, the light theme and the shapes.
    const sheets = ["cx.css", "gallery/gallery.css", "spazio/page.css", "spazio/spazio.css", "design.css", "theme-light.generated.css", "theme.css", "styles/shapes.css"];
    const css = (await Promise.all(sheets.map(source))).join("\n");
    const bundle = await build({
      stdin: { contents: page(css), resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      jsx: "automatic",
      loader: { ".css": "empty", ".svg": "text", ".png": "empty", ".woff2": "empty", ".html": "text", ".wgsl": "text", ".json": "json" },
      alias: {
        react: join(process.cwd(), "node_modules/react"),
        "react-dom": join(process.cwd(), "node_modules/react-dom"),
        "@cadrega/contracts": join(process.cwd(), "packages/contracts/src/index.ts"),
        "@cadrega/client": join(process.cwd(), "packages/client/src/index.ts"),
        "@cadrega/i18n": join(process.cwd(), "packages/i18n/src/index.ts"),
      },
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    await writeFile(join(dir, "page.js"), bundle.outputFiles[0]!.text);
    const html = join(dir, "page.html");
    await writeFile(html, `<!doctype html><html><meta charset="utf-8"><body><pre id="result"></pre><script src="page.js"></script></body></html>`);
    browser = await drivePage(html);
    const driven = browser;
    const evaluate = async (expression: string) => {
      const result = await driven.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
      return result.result.value as string;
    };
    await expect.poll(() => evaluate(`document.getElementById("result")?.textContent ?? ""`), { timeout: 90_000, interval: 200 }).not.toBe("");
    const seen = JSON.parse(Buffer.from(await evaluate(`document.getElementById("result").textContent`), "base64").toString("utf8")) as Seen;
    // The measures themselves, for whoever wants to read them: CADREGA_SPAZIO_REPORT names a file to write.
    if (process.env.CADREGA_SPAZIO_REPORT) await writeFile(process.env.CADREGA_SPAZIO_REPORT, JSON.stringify(seen, null, 1));
    expect(seen.error).toBeUndefined();

    // ---- The home's bar.
    const depth = (row: BarRow) => row.fold.split(" ").filter(Boolean).length;
    for (const [name, { rows, wide }] of Object.entries(seen.bars)) {
      expect(rows.length, name).toBe(111);
      for (const row of rows) {
        const at = `${name} at ${row.width}px (${row.fold || "nothing folded"})`;
        expect(row.band, `${at}: the band`).toBe(52);
        // The view, the search's round button when folded, «Nuova pagina».
        expect(row.circles, at).toBe(row.search === "round" ? 3 : 2);
        expect(row.ovals, `${at}: a round button off 36 × 36`).toBe(0);
        expect(row.unround, `${at}: a round button whose radius is not half of it`).toBe(0);
        expect(row.aloneOvals, `${at}: a capsule with one button is not a circle`).toBe(0);
        expect(row.low, `${at}: a control not 36 high`).toBe(0);
        expect(row.cut, `${at}: the row's end is cut`).toBeLessThanOrEqual(0.5);
        expect(row.before, `${at}: the row starts before its edge`).toBeLessThanOrEqual(0.5);
        expect(row.sideways, `${at}: the pane scrolls sideways`).toBeLessThanOrEqual(0);
        expect(row.last, `${at}: «Nuova pagina» is not the row's end`).toBe(true);
        // One form of the filter and one of the search at a time.
        expect(row.segmented && row.picker, at).toBe(false);
        expect(row.segmented || row.picker, at).toBe(true);
        expect(row.search, at).not.toBe("none");
        // What has folded is a prefix of the one order.
        expect(row.fold.split(" ").filter(Boolean), at).toEqual(PAGE_FOLDS.slice(0, depth(row)));
        expect(row.search === "round", at).toBe(row.fold.includes("search"));
        expect(row.picker, at).toBe(row.fold.includes("segments"));
        if (row.segmented) {
          expect(row.cursorOff, `${at}: the cursor is not its segment`).toBeLessThanOrEqual(0.5);
          expect(row.align, at).toBe("center");
          for (const [left, right] of row.air!) {
            expect(left, `${at}: air before the words`).toBeCloseTo(13, 0);
            expect(right, `${at}: air after the words`).toBeCloseTo(13, 0);
          }
        }
        // The arrow: under «Nuova pagina», inside the pane, clear of the drawing and of the words.
        expect(row.hint, `${at}: no arrow`).toBeDefined();
        expect(row.hint!.clash, `${at}: the arrow meets the drawing or the words`).toBe(false);
        expect(row.hint!.out, `${at}: the arrow leaves the pane`).toBeLessThanOrEqual(0.5);
        expect(row.hint!.tipOff, `${at}: the arrow's head is not under «Nuova pagina»`).toBeLessThanOrEqual(3);
        expect(row.hint!.under, `${at}: the arrow's head is not under the button`).toBeGreaterThan(2);
        expect(row.hint!.under, at).toBeLessThan(16);
      }
      // A wider pane never folds more than a narrower one (rows run from wide to narrow).
      for (let i = 1; i < rows.length; i++) expect(depth(rows[i]!), `${name} at ${rows[i]!.width}px`).toBeGreaterThanOrEqual(depth(rows[i - 1]!));
      // Wide, the whole row: the filter as segments, the search as its field.
      expect(wide.fold, name).toBe("");
      expect(wide.segmented, name).toBe(true);
      expect(wide.search, name).toBe("field");
      // At 960 px too, and at 420 px the search is its circle.
      expect(rows.find((r) => r.width === 960)!.segmented, name).toBe(true);
      expect(rows.find((r) => r.width === 424)!.search, name).toBe("round");
    }
    // «Tutte · Cestino» never needs the menu; seven filters fold into the one capsule when narrow.
    expect(seen.bars.few!.rows.every((row) => row.segmented)).toBe(true);
    expect(seen.bars.many!.rows.at(-1)!.picker).toBe(true);
    expect(seen.bars.many!.rows.find((r) => r.width === 424)!.picker).toBe(true);
    expect(seen.bars.many!.rows.filter((row) => row.segmented).length).toBeGreaterThan(30);
    // The choice moves: the cursor is on the new segment, with its measure. Under a tag the home steps back.
    const { moved, trash } = seen.bars.many!;
    expect(moved!.filter).toBe("tag:release-3.5");
    expect(moved!.cursorOff).toBeLessThanOrEqual(0.5);
    expect(moved!.hint).toBeUndefined();
    expect(moved!.blank).toContain("is-aside");
    expect(moved!.make).toBe(false);
    expect(trash).toEqual({ filter: "trash", hint: false, make: false, opacity: "0.68" });
    // A low pane: no arrow, then a smaller drawing; never a sideways scroll.
    expect(seen.low.hint).toBe(false);
    expect(seen.low.art).toEqual([110, 85]);
    expect(seen.lower.art).toEqual([76, 59]);
    expect(seen.lower.sideways).toBeLessThanOrEqual(0);
    // The search's circle opens its capsule over the row: 36 high at R 18, inside the bar, ready to type in.
    expect(seen.search.open).toBe(true);
    expect(seen.search.size[1]).toBe(36);
    expect(seen.search.size[0]).toBeCloseTo(420 - 24, 0);
    expect(seen.search.inside).toBe(true);
    expect(seen.search.radius).toBe("18px");
    expect(seen.search.focused).toBe(true);

    // ---- An open page's head.
    expect(seen.heads.length).toBe(111);
    for (const row of seen.heads) {
      const at = `the head at ${row.width}px`;
      expect(row.band, at).toBe(52);
      // The arrow back, Cronologia, «⋯»; the colour and «+».
      expect(row.circles, at).toBe(5);
      expect(row.ovals, `${at}: an icon alone off 32 × 32`).toBe(0);
      expect(row.unround, `${at}: an icon alone that is not a circle`).toBe(0);
      expect(row.pills, at).toBeGreaterThanOrEqual(1);
      expect(row.lowPills, `${at}: a tag that is not a capsule of 32`).toBe(0);
      expect(row.cut, `${at}: the head's end is cut`).toBeLessThanOrEqual(0.5);
      expect(row.clipped, `${at}: a circle cut by the tags' edge`).toBe(0);
      expect(row.sideways, at).toBeLessThanOrEqual(0);
      // The ends' centres are where the home's circles have theirs: 12 + 18 from the pane's edges.
      expect(row.ends[0], at).toBeCloseTo(30, 0);
      expect(row.ends[1], at).toBeCloseTo(30, 0);
    }
    // The tags leave a narrow head whole; wide, the four are there beside the project.
    expect(seen.heads[0]!.pills).toBe(5);
    expect(seen.heads.at(-1)!.pills).toBe(1);

    // ---- Sheets at R 12, tiles at R 8, «⋯» a circle of 28.
    expect(seen.card).toEqual({ radius: "12px", sheet: "8px", more: [28, 28, "50%"] });
    expect(seen.row).toEqual({ size: 36, radius: "8px", more: [28, 28, "50%"] });
    expect(seen.menu).toEqual({ radius: "12px", item: "8px", inside: true });

    // ---- The four looks.
    for (const [look, { bar, gallery, track, pill, pearl, ground, inks, title, hand }] of Object.entries(seen.looks)) {
      // The bar has the gallery's scale and materials, value for value.
      expect(bar, look).toEqual(gallery);
      expect(bar.every(Boolean), look).toBe(true);
      // The cursor stands apart from its track.
      expect(pill.slice(0, 2), look).not.toEqual(track.slice(0, 2));
      // The drawing: several strengths of one neutral ink, none of them a colour.
      expect(inks.length, look).toBeGreaterThanOrEqual(10);
      for (const colour of [...inks, title, hand]) expect(grey(colour).neutral, `${look}: ${colour}`).toBe(true);
      const dark = !look.endsWith("light");
      const page = grey(ground.startsWith("#") ? `rgb(${[1, 3, 5].map((i) => parseInt(ground.slice(i, i + 2), 16)).join(",")})` : ground).light;
      // Read against its ground: the title, the hand and the strongest strokes stand well clear of it.
      for (const colour of [title, hand]) expect(Math.abs(grey(colour).light - page), `${look}: ${colour} on ${ground}`).toBeGreaterThan(90);
      expect(dark ? page < 60 : page > 200, `${look}: ${ground}`).toBe(true);
      // «Nuova pagina» is the pearl: light on a dark page, dark on a light one.
      const ink = grey(pearl[2]!).light;
      expect(dark ? ink < 80 : ink > 200, `${look}: the pearl's ink ${pearl[2]}`).toBe(true);
    }
    // Flat dark, where raised and well are one grey: the frame's ground in an engraved hairline, the cursor raised.
    expect(seen.looks["flat-dark"]!.track[0]).toBe("rgb(22, 22, 22)");
    expect(seen.looks["flat-dark"]!.track[2]).toContain("rgb(48, 48, 48)");
    expect(seen.looks["flat-dark"]!.pill[0]).toBe("rgb(41, 41, 41)");
    expect(seen.looks["flat-dark"]!.pearl[0]).toBe("rgb(231, 231, 231)");
    expect(seen.looks["flat-dark"]!.pearl[2]).toBe("rgb(38, 38, 38)");
    expect(seen.looks["flat-light"]!.track[0]).toBe("rgb(233, 233, 233)");
    expect(seen.looks["flat-light"]!.pill[0]).toBe("rgb(255, 255, 255)");
    expect(seen.looks["flat-light"]!.pearl[0]).toBe("rgb(24, 24, 24)");
    expect(seen.looks["fume-dark"]!.track[1]).toContain("gradient");
    expect(seen.looks["fume-dark"]!.pill[1]).toContain("gradient");
    expect(seen.looks["fume-dark"]!.pearl[1]).toContain("gradient");
    expect(seen.looks["fume-light"]!.pearl[1]).toContain("gradient");
    // The drawing follows the mode: no strength is the same in dark and in light.
    expect(seen.looks["flat-dark"]!.inks.filter((c) => seen.looks["flat-light"]!.inks.includes(c))).toEqual([]);

    // Pictures of it, for whoever wants to look: CADREGA_SPAZIO_SHOTS names a folder to write them in.
    if (process.env.CADREGA_SPAZIO_SHOTS) {
      const out = process.env.CADREGA_SPAZIO_SHOTS;
      await mkdir(out, { recursive: true });
      await driven.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 2, mobile: false });
      for (const look of ["flat-dark", "flat-light", "fume-dark", "fume-light"])
        for (const width of [420, 960])
          for (const kind of ["empty", "few", "trash", "grid", "list", "head"]) {
            const height = kind === "head" ? 360 : 620;
            await evaluate(`window.__scene(${JSON.stringify({ look, width, height, kind })})`);
            const { data } = await driven.send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: 1 } });
            await writeFile(join(out, `${kind}-${look}-${width}.png`), Buffer.from(data, "base64"));
          }
    }
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 180_000);
