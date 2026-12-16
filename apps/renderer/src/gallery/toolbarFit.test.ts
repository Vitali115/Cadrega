import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { drivePage, headless } from "../test/headless-chromium";

/**
 * The toolbar's geometry, measured in a real browser at every pane width from 320 to 1200 px, for
 * the three panels that use it (Artefatti, Media, a canvas's album) under the app's own stylesheets
 * in their order (the gallery's, then design.css, whose `button { text-align: left }` the segments
 * used to inherit). What must hold at every width:
 * - a round button is a circle of 36: never the 32 × 36 oval the compact rule used to make;
 * - every capsule, the segmented track and the search field are 36 high, «− | +» is 72 × 36 with a
 *   groove of 1 × 18;
 * - nothing is cut: the row's last control ends inside the row. It folds whole pieces instead, in
 *   one order, and a wider pane never folds more than a narrower one;
 * - the segmented cursor is exactly its chosen segment, whose words sit centred with 13 px of air
 *   on each side; Media's «Tutti / Miei / Agente» folds into one capsule with a menu as Artefatti's does.
 * And in each style and mode (Flat and Fumé, dark and light) the cursor is drawn apart from its track.
 */
const page = (css: string) => `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { certifiedStyle, styleSheet } from "@cadrega/contracts";
import { Gallery } from "./apps/renderer/src/gallery/Gallery";

const style = document.createElement("style");
style.textContent = ${JSON.stringify(css)};
document.head.append(style);
// Two frames: the resize is observed in the first, and React has answered by the second.
const after = (ms = 0) => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ms))));
const noop = () => {};
const items = Array.from({ length: 12 }, (_, i) => ({ id: "i" + i, title: "Elemento " + (i + 1), width: 400, height: 300, createdAt: Date.UTC(2026, 0, 1 + i) }));
const act = (id, label, icon, primary) => ({ id, label, icon, primary, onSelect: noop });
const common = { thumb: (it) => <span>{it.id}</span>, empty: { icon: "artifacts", title: "Niente", text: "" }, info: (it) => ({ name: it.title, kind: "Canvas" }) };
const filter = { label: "Ambito: tutte le chat", items: [{ label: "Tutte le chat", checked: true, onSelect: noop }], active: true };
const PANELS = {
  artefatti: {
    wrap: "ar-view",
    props: (value, onChange) => ({
      ...common, label: "Artefatti", title: "Artefatti", items,
      segments: { label: "Tipo", value, onChange, options: [{ value: "all", label: "Tutti", count: 12 }, { value: "canvas", label: "Canvas", count: 4 }, { value: "page", label: "Pagine", count: 5 }, { value: "widget", label: "Widget", count: 3 }] },
      search: { value: "", onChange: noop, placeholder: "Cerca tra gli artefatti" },
      filter,
      actions: () => [act("pin", "Fissa", "pin", true), act("trash", "Elimina", "trash", false)],
    }),
  },
  vuoto: {
    wrap: "ar-view",
    props: (value, onChange) => ({
      ...common, label: "Artefatti", title: "Artefatti", items: [],
      segments: { label: "Tipo", value, onChange, options: [{ value: "all", label: "Tutti", count: 0 }, { value: "canvas", label: "Canvas", count: 0 }, { value: "page", label: "Pagine", count: 0 }, { value: "widget", label: "Widget", count: 0 }] },
      search: { value: "", onChange: noop, placeholder: "Cerca tra gli artefatti" },
      filter,
    }),
  },
  media: {
    wrap: "media-view is-gallery",
    props: (value, onChange) => ({
      ...common, label: "Media", title: "Media", items,
      segments: { label: "Filtra i media", value, onChange, options: [{ value: "all", label: "Tutti", count: 12 }, { value: "mine", label: "Miei", count: 5 }, { value: "agent", label: "Agente", count: 7 }] },
      filter,
      actions: () => [act("download", "Scarica", "download", true), act("attach", "Allega", "plus", true), act("pin", "Fissa", "pin", true), act("copy", "Copia", "copy", false)],
      detail: { zoom: true, render: (it) => <span>{it.id}</span> },
    }),
  },
  album: {
    wrap: "ar-view",
    props: (value, onChange) => ({
      ...common, label: "Album", title: "Design System 3.5, proposta unificata", subtitle: "5 pagine · 12 tavole", items,
      segments: { label: "Pagine", menuBelow: Infinity, value, onChange, options: [{ value: "all", label: "Tutte le pagine", count: 12 }, { value: "p1", label: "Esplorazione iniziale delle barre", count: 4 }, { value: "p2", label: "Modali", count: 8 }] },
      onBack: { label: "Tutti gli artefatti", onSelect: noop },
      primaryAction: { label: "Apri nel canvas", icon: "codexWriting", onSelect: noop },
      actions: () => [act("pin", "Fissa", "pin", true)],
    }),
  },
};

const seen = { panels: {}, looks: {} };
const shown = (el) => el.getClientRects().length > 0;
const size = (el) => { const r = el.getBoundingClientRect(); return [r.width, r.height]; };
const off = (a, b) => Math.abs(a - b) > 0.05;

function measure(host) {
  const row = host.querySelector(".gl-bar-grid");
  const rowBox = row.getBoundingClientRect();
  const rowStyle = getComputedStyle(row);
  const pieces = [...row.children].flatMap((c) => (c.classList.contains("gl-controls") ? [...c.children] : [c])).filter(shown);
  const circles = [...row.querySelectorAll(".gl-icon-button")].filter(shown).map(size);
  const high = [...row.querySelectorAll(".gl-capsule, .gl-segmented, .gl-search")].filter(shown).map(size);
  // A capsule with one button showing is a circle.
  const alone = [...row.querySelectorAll(".gl-capsule")].filter(shown).filter((c) => c.querySelector(".gl-icon-button") && [...c.children].filter(shown).length === 1).map(size);
  const zoom = row.querySelector(".gl-zoom");
  const groove = zoom.querySelector(".gl-hairline");
  const segmented = row.querySelector(".gl-segmented");
  const picker = row.querySelector(".gl-segment-picker");
  const out = {
    fold: row.dataset.fold,
    circles: circles.length,
    ovals: circles.filter(([w, h]) => off(w, h) || off(w, 36)).length,
    low: high.filter(([, h]) => off(h, 36)).length,
    aloneOvals: alone.filter(([w, h]) => off(w, 36) || off(h, 36)).length,
    cut: Math.max(0, Math.max(...pieces.map((p) => p.getBoundingClientRect().right)) - (rowBox.right - parseFloat(rowStyle.paddingRight))),
    before: Math.max(0, rowBox.left + parseFloat(rowStyle.paddingLeft) - Math.min(...pieces.map((p) => p.getBoundingClientRect().left))),
    zoom: shown(zoom) ? [...size(zoom), ...size(groove)] : null,
    segmented: !!segmented && shown(segmented),
    picker: !!picker && shown(picker),
  };
  if (out.segmented) {
    const chosen = segmented.querySelector('[aria-checked="true"]');
    const pill = segmented.querySelector(".gl-segmented-pill");
    const a = chosen.getBoundingClientRect(), b = pill.getBoundingClientRect();
    out.cursorOff = Math.max(Math.abs(a.left - b.left), Math.abs(a.width - b.width), Math.abs(b.height - 28), Math.abs(b.top - segmented.getBoundingClientRect().top - 4));
    // Each segment's words (and count), centred with the same air on both sides.
    out.air = [...segmented.querySelectorAll(".gl-segment")].map((s) => {
      const kids = [...s.children].filter(shown), box = s.getBoundingClientRect();
      return [kids[0].getBoundingClientRect().left - box.left, box.right - kids.at(-1).getBoundingClientRect().right];
    });
    out.align = getComputedStyle(chosen).textAlign;
    out.counts = [...segmented.querySelectorAll(".gl-segment-count")].filter(shown).length;
    out.dim = [...segmented.querySelectorAll(".gl-segment")].map((s) => getComputedStyle(s).color);
  }
  return out;
}

(async () => {
  try {
    // The four panels side by side in time: each in a host of its own, all resized together.
    const live = Object.entries(PANELS).map(([name, panel]) => {
      const host = document.createElement("div");
      host.style.cssText = "position:relative;width:1200px;height:420px";
      document.body.append(host);
      const root = createRoot(host);
      const state = { name, host, root, value: "all", rows: [] };
      state.show = () => flushSync(() => root.render(<div className={panel.wrap} style={{ position: "absolute", inset: 0 }}><Gallery {...panel.props(state.value, (next) => { state.value = next; state.show(); })} /></div>));
      state.show();
      return state;
    });
    const resize = async (width) => {
      for (const { host } of live) host.style.width = width + "px";
      await after();
    };
    for (let width = 1200; width >= 320; width -= 8) {
      await resize(width);
      for (const panel of live) panel.rows.push({ width, ...measure(panel.host) });
    }
    // Back to wide (the row unfolds), then the choice moves: the cursor follows it.
    await resize(1200);
    for (const panel of live) panel.wide = measure(panel.host);
    for (const panel of live) if (panel.wide.segmented) panel.host.querySelectorAll(".gl-segment")[2].click();
    await after(400);
    for (const panel of live) {
      seen.panels[panel.name] = { rows: panel.rows, wide: panel.wide, moved: panel.wide.segmented ? { ...measure(panel.host), value: panel.value } : null };
      if (panel.name !== "media") panel.root.unmount();
    }
    // The four looks: Flat sets nothing (the stylesheets' own values), Fumé puts its sheet on the page.
    const media = live.find((panel) => panel.name === "media");
    const fume = document.createElement("style");
    fume.textContent = styleSheet(certifiedStyle("fume"));
    for (const look of ["flat-dark", "flat-light", "fume-dark", "fume-light"]) {
      if (look.startsWith("fume")) document.head.append(fume);
      else fume.remove();
      document.body.classList.toggle("synara-light", look.endsWith("light"));
      await after();
      const track = getComputedStyle(media.host.querySelector(".gl-segmented"));
      const pill = getComputedStyle(media.host.querySelector(".gl-segmented-pill"));
      seen.looks[look] = { track: [track.backgroundColor, track.backgroundImage, track.boxShadow], pill: [pill.backgroundColor, pill.backgroundImage, pill.boxShadow] };
    }
    media.root.unmount();
  } catch (error) {
    seen.error = String(error?.stack || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

interface Row {
  width: number;
  fold: string;
  circles: number;
  ovals: number;
  low: number;
  aloneOvals: number;
  cut: number;
  before: number;
  zoom: number[] | null;
  segmented: boolean;
  picker: boolean;
  cursorOff?: number;
  air?: [number, number][];
  align?: string;
  counts?: number;
  dim?: string[];
}
interface Seen {
  error?: string;
  panels: Record<string, { rows: Row[]; wide: Row; moved: (Row & { value: string }) | null }>;
  looks: Record<string, { track: string[]; pill: string[] }>;
}

const check = it.skipIf(!headless.binary);

check("the toolbar keeps every circle round and every control 36 high from 320 to 1200 px, and folds instead of squeezing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-gallery-fit-"));
  let browser: Awaited<ReturnType<typeof drivePage>> | undefined;
  try {
    // The app's order: the modules' sheets (styles/prelude.ts), then design.css.
    const sheets = ["cx.css", "gallery/gallery-detail.css", "gallery/gallery.css", "media/media.css", "artifacts/artifacts.css", "design.css"];
    const css = (await Promise.all(sheets.map((f) => readFile(join("apps/renderer/src", f), "utf8")))).join("\n");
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
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value as string;
    };
    await expect.poll(() => evaluate(`document.getElementById("result")?.textContent ?? ""`), { timeout: 90_000, interval: 200 }).not.toBe("");
    const seen = JSON.parse(Buffer.from(await evaluate(`document.getElementById("result").textContent`), "base64").toString("utf8")) as Seen;
    expect(seen.error).toBeUndefined();

    const order = ["search", "title", "counts", "actions", "segments", "view", "info", "zoom"];
    const depth = (row: Row) => row.fold.split(" ").filter((name) => name && !(name === "segments" && !row.fold.includes("actions"))).length;
    for (const [name, { rows, wide, moved }] of Object.entries(seen.panels)) {
      expect(rows.length, name).toBe(111);
      for (const row of rows) {
        const at = `${name} at ${row.width}px (${row.fold || "nothing folded"})`;
        expect(row.circles, at).toBeGreaterThan(0);
        expect(row.ovals, `${at}: a round button off 36 × 36`).toBe(0);
        expect(row.aloneOvals, `${at}: a capsule with one button is not a circle`).toBe(0);
        expect(row.low, `${at}: a control not 36 high`).toBe(0);
        expect(row.cut, `${at}: the row's end is cut`).toBeLessThanOrEqual(0.5);
        expect(row.before, `${at}: the row starts before its edge`).toBeLessThanOrEqual(0.5);
        if (row.zoom) expect(row.zoom, at).toEqual([72, 36, 1, 18]);
        // One form of the segments at a time.
        expect(row.segmented && row.picker, at).toBe(false);
        expect(row.segmented || row.picker, at).toBe(true);
        // What has folded is a prefix of the one order (but for the menu a panel asks for whatever the room).
        const folded = row.fold.split(" ").filter(Boolean);
        expect(folded, at).toEqual(order.filter((o) => folded.includes(o)));
        if (row.segmented) {
          expect(row.cursorOff, `${at}: the cursor is not its segment`).toBeLessThanOrEqual(0.5);
          expect(row.align, at).toBe("center");
          for (const [left, right] of row.air!) {
            expect(left, `${at}: air before the words`).toBeCloseTo(13, 0);
            expect(right, `${at}: air after the words`).toBeCloseTo(13, 0);
          }
        }
      }
      // A wider pane never folds more than a narrower one (rows run from wide to narrow).
      for (let i = 1; i < rows.length; i++) expect(depth(rows[i]!), `${name} at ${rows[i]!.width}px`).toBeGreaterThanOrEqual(depth(rows[i - 1]!));
      // At 320 px something has folded, and nothing was squeezed to get there.
      expect(rows.at(-1)!.fold, name).toContain("segments");
      expect(rows.at(-1)!.picker, name).toBe(true);
      if (name !== "album") {
        expect(wide.fold, name).toBe("");
        expect(wide.segmented, name).toBe(true);
        // The choice moves: the cursor is on the new segment, with its measure.
        expect(moved!.value, name).not.toBe("all");
        expect(moved!.cursorOff, name).toBeLessThanOrEqual(0.5);
      } else {
        // A crowded album asks for the menu at every width.
        expect(rows.every((row) => row.picker && row.fold.includes("segments")), name).toBe(true);
      }
    }
    // Counts: shown with content, gone from an empty collection, where every kind steps back but the chosen one.
    expect(seen.panels.artefatti!.wide.counts).toBe(4);
    expect(seen.panels.media!.wide.counts).toBe(3);
    const empty = seen.panels.vuoto!.wide;
    expect(empty.counts).toBe(0);
    expect(new Set(empty.dim!.slice(1)).size).toBe(1);
    expect(empty.dim![0]).not.toBe(empty.dim![1]);
    // Media folds its filter into a capsule with a menu when the pane is narrow, as Artefatti does.
    expect(seen.panels.media!.rows.some((row) => row.segmented)).toBe(true);
    expect(seen.panels.media!.rows.filter((row) => row.picker).length).toBeGreaterThan(10);

    // The cursor stands apart from its track in every style and mode.
    for (const [look, { track, pill }] of Object.entries(seen.looks)) expect(pill.slice(0, 2), look).not.toEqual(track.slice(0, 2));
    // Flat dark, where raised and well are one grey: the frame's ground in an engraved hairline, the cursor raised.
    expect(seen.looks["flat-dark"]!.track[0]).toBe("rgb(22, 22, 22)");
    expect(seen.looks["flat-dark"]!.track[2]).toContain("rgb(48, 48, 48)");
    expect(seen.looks["flat-dark"]!.pill[0]).toBe("rgb(41, 41, 41)");
    expect(seen.looks["flat-light"]!.track[0]).toBe("rgb(233, 233, 233)");
    expect(seen.looks["flat-light"]!.pill[0]).toBe("rgb(255, 255, 255)");
    expect(seen.looks["fume-dark"]!.track[1]).toContain("gradient");
    expect(seen.looks["fume-dark"]!.pill[1]).toContain("gradient");
    // The measures themselves, for whoever wants to read them: CADREGA_FIT_REPORT names a file to write.
    if (process.env.CADREGA_FIT_REPORT) {
      const sum = (rows: Row[], of: (row: Row) => number) => rows.reduce((n, row) => n + of(row), 0);
      const report = Object.fromEntries(
        Object.entries(seen.panels).map(([name, { rows }]) => [
          name,
          {
            widths: rows.length,
            circles: sum(rows, (r) => r.circles),
            ovals: sum(rows, (r) => r.ovals + r.aloneOvals),
            notHigh36: sum(rows, (r) => r.low),
            cutPx: Math.max(...rows.map((r) => r.cut)),
            folds: [...new Set(rows.map((r) => r.fold))].map((fold) => {
              const at = rows.filter((r) => r.fold === fold).map((r) => r.width);
              return `${Math.min(...at)}–${Math.max(...at)} px: ${fold || "nothing folded"}`;
            }),
          },
        ]),
      );
      await writeFile(process.env.CADREGA_FIT_REPORT, JSON.stringify({ panels: report, looks: seen.looks }, null, 1));
    }
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
