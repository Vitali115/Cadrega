import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { drivePage, headless } from "./headless-chromium";

/**
 * The app's one scale, measured in a real browser under the app's own stylesheets in their order
 * (styles/prelude.ts, then design.css and shapes.css), where the gallery's toolbar is not the one
 * that holds it (gallery/toolbarFit.test.ts):
 * - the browser's bar: a band of 52, every control in it 36 (the pills, the address, the round
 *   download and «⋯» alike: they used to be 38 and 36 side by side), the targets inside a pill 28;
 * - «Strumenti»: one sheet at R 12 that folds by its own width (three columns with keycaps, three
 *   without, two, a list), icons in tiles of 28, a keycap of 18 at R 4 for each key;
 * - a confirmation (Confirm.tsx): a sheet at R 16 as high as what it says (under the actions only
 *   its margin), the signal a tile of 28, two capsules of 36, «Annulla» holding the focus;
 * - «Abilitare Accesso completo?»: the same grammar in the permissions' popover, its answer in the
 *   pearl, the amber left to the signal (its markup here mirrors PermissionPicker.tsx's);
 * - «Nuovo Bot»: R 16, a head of 56, a round close of 32, actions of 36 (its markup mirrors
 *   CreateBotDialog.tsx's head and foot).
 */
const page = (css: string) => `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Confirm } from "./apps/renderer/src/Confirm";
import { certifiedStyle, styleSheet } from "@cadrega/contracts";
import { AddressField } from "./apps/renderer/src/BrowserAddress";
import { IllustratedEmpty } from "./apps/renderer/src/EmptyState";
import { ToolSheet } from "./apps/renderer/src/BrowserTools";
import { Icon } from "./apps/renderer/src/ui";
import { PermissionIcon } from "./apps/renderer/src/PermissionIcon";
import { TOOL_CARDS } from "./apps/renderer/src/workspaceState";

const style = document.createElement("style");
style.textContent = ${JSON.stringify(css)} + " html,body{height:auto!important;overflow:visible!important;position:static!important}";
document.head.append(style);
const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0))));
const noop = () => {};
const box = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width * 100) / 100, Math.round(r.height * 100) / 100]; };
const shown = (el) => el.getClientRects().length > 0;
const cards = TOOL_CARDS.map((card) => ({ key: card.type, label: card.label, icon: card.icon, keys: card.keys }));

const Browser = ({ width }) => (
  <div className="browser-view is-new" data-width={width} style={{ width, flex: "none" }}>
    <div className="browser-chrome">
      <div className="browser-navigation">
        <div className="browser-pill browser-nav">
          <button type="button"><Icon name="back" /></button>
          <button type="button"><Icon name="forward" /></button>
          <span className="browser-pill-sep" aria-hidden="true" />
          <button type="button"><Icon name="refresh" /></button>
        </div>
        <AddressField url={width === 330 ? "https://very-long-hostname.example.org/" : ""} visits={[]} autoFocus={width === 250}
          busy={false} onNavigate={noop} onFocus={noop} onForget={noop} onOpenList={noop} />
        <div className="browser-pill browser-tools"><button type="button"><Icon name="download" /></button></div>
        <button type="button" className="browser-more"><Icon name="more" /></button>
      </div>
    </div>
    <div className="browser-native-host">
      <div className="newtab"><div className="newtab-column"><ToolSheet cards={cards} /></div></div>
    </div>
  </div>
);
const Bot = ({ width }) => (
  <div style={{ position: "relative", width, height: 220, containerType: "normal" }}>
    <div className="cb-dialog" data-width={width} style={{ position: "static", width, transform: "none", animation: "none" }}>
      <header className="cb-head">
        <h2>Nuovo Bot</h2>
        <div className="cb-devices"><button type="button" className="cb-device" aria-pressed="true">Questo Mac</button><button type="button" className="cb-device" aria-pressed="false">Mac Studio</button></div>
        <button type="button" className="cb-close"><Icon name="close" /></button>
      </header>
      <footer className="cb-foot"><button type="button" className="cb-pill">Annulla</button><button type="button" className="cb-pill is-primary">Crea Bot</button></footer>
    </div>
  </div>
);
function App({ confirm }) {
  return (
    <div style={{ padding: 16 }}>
      <header className="pane-header"><div className="chat-actions"><button className="icon-button tabs-box" /></div></header>
      <header className="tools-header">
        <div className="tabs">
          <div className="tool-tab active"><span className="tab-close" role="button" /></div>
          <div className="tool-tab is-chat"><button className="icon-button chat-more tab-more" /></div>
          <span className="tab-add-wrap"><button className="icon-button tab-add" /></span>
        </div>
        <div className="tools-controls"><button className="icon-button is-on" /></div>
      </header>
      {[600, 380].map((height) => (
        <React.Fragment key={height}>
          <div style={{ display: "flex", width: 320, height }}>
            <div className="sa-view"><IllustratedEmpty kind="agents" title="Ancora nessun subagente" text="Qui puoi seguire anche le chat di Orchestra e i processi in background." /></div>
          </div>
          <div style={{ position: "relative", width: 320, height }}>
            <div className="gl-empty"><IllustratedEmpty kind="widgets" title="Ancora nessun widget" text="Qui trovi i widget delle tue chat, dei Bot e di Orchestra." /></div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", width: 320, height }}>
            <div className="files-empty"><IllustratedEmpty kind="files" title="Apri file" text="Seleziona un file dall'albero dell'area di lavoro" action={{ label: "Cerca file", onClick: noop }} /></div>
          </div>
          <div style={{ position: "relative", width: 320, height }}>
            <div className="gl-empty"><IllustratedEmpty kind="artifacts" title="Ancora nessun artefatto" text="Qui compaiono i canvas, le pagine e i widget delle tue chat, di quelle avviate da Orchestra e dei Bot." /></div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", width: 320, height }}>
            <div className="media-empty"><IllustratedEmpty kind="media" title="Ancora nessun media" text="Qui compaiono le immagini che alleghi e quelle che l'agente legge, cattura o genera in questa chat." /></div>
          </div>
        </React.Fragment>
      ))}
      {[877, 470, 400, 330, 250].map((width) => <Browser key={width} width={width} />)}
      <div className="menu permission-menu is-confirm" role="dialog" style={{ position: "static", width: 440, animation: "none" }}>
        <div className="permission-warning">
          <span className="permission-warning-signal" aria-hidden="true"><PermissionIcon mode="fullAccess" /></span>
          <strong>Abilitare Accesso completo?</strong>
          <p>Il provider potrà usare Internet e modificare file senza chiedere approvazione.</p>
          <span className="permission-warning-mark" aria-hidden="true"><Icon name="clock" /></span>
          <p className="permission-warning-note">Se il processo non può applicarla ora, sarà usata dal prossimo turno.</p>
          <div className="permission-warning-actions"><button type="button">Annulla</button><button type="button" className="permission-warning-ok">Abilita accesso completo</button></div>
        </div>
      </div>
      <Bot width={666} /><Bot width={400} />
      {confirm && <Confirm icon="trash" danger={confirm === "danger"} title="Eliminare il Bot «Astra»?" body="Le sue chat vanno nel Cestino. I file su disco non vengono toccati." action="Elimina" onCancel={noop} onConfirm={noop} />}
    </div>
  );
}

const seen = { browsers: {}, confirms: {}, bots: {} };
(async () => {
  try {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    flushSync(() => root.render(<App />));
    await frames();
    const fume = document.createElement("style");
    fume.textContent = styleSheet(certifiedStyle("fume"));
    seen.looks = {};
    for (const look of ["flat-dark", "flat-light", "fume-dark", "fume-light"]) {
      if (look.startsWith("fume")) document.head.append(fume);
      document.body.classList.toggle("synara-light", look.endsWith("light"));
      const controls = [...host.querySelectorAll("header .icon-button, header .tab-close")];
      const panels = [...host.querySelectorAll(".illustrated-empty")];
      seen.looks[look] = {
        circles: controls.filter((el) => box(el)[0] > 0 && box(el)[0] === box(el)[1] && getComputedStyle(el).borderRadius === "50%").length,
        drawings: panels.map((p) => box(p.querySelector("svg"))),
        paints: panels.map((p) => getComputedStyle(p.querySelector('[stroke-width="2.6"][stroke-dasharray]')).stroke),
        unpainted: panels.every((p) => getComputedStyle(p).backgroundImage === "none" && getComputedStyle(p, "::before").content === "none"),
        clean: panels.every((p) => !p.querySelector('[fill^="#"], [stroke^="#"]') && p.scrollWidth <= p.clientWidth && p.parentElement.scrollHeight <= p.parentElement.clientHeight),
      };
    }
    fume.remove();
    document.body.classList.remove("synara-light");
    for (const view of document.querySelectorAll(".browser-view")) {
      const q = (s) => view.querySelector(s), all = (s) => [...view.querySelectorAll(s)];
      const sheet = q(".newtab-tools"), cells = all(".newtab-card");
      const edge = sheet.getBoundingClientRect();
      const address = q(".browser-address"), label = q(".browser-address-host");
      const words = label ? getComputedStyle(label) : getComputedStyle(address, "::before");
      seen.browsers[view.dataset.width] = {
        words: [words.textAlign, words.textOverflow, words.whiteSpace, words.overflow],
        inset: (box(address)[0] - parseFloat(words.width)) / 2,
        caret: q("input:focus") ? q("input").offsetLeft + parseFloat(getComputedStyle(q("input")).paddingLeft) : null,
        overflow: q(".browser-navigation").scrollWidth - view.clientWidth,
        bar: box(q(".browser-navigation"))[1],
        pills: all(".browser-pill").map((p) => box(p)[1]),
        inner: all(".browser-pill > button").map(box),
        download: box(q(".browser-tools")),
        more: box(q(".browser-more")),
        address: box(q(".browser-address"))[1],
        sheet: Math.round(edge.width),
        radius: getComputedStyle(sheet).borderTopLeftRadius,
        columns: new Set(cells.map((c) => Math.round(c.getBoundingClientRect().left))).size,
        cell: [...new Set(cells.map((c) => box(c)[1]))],
        outside: cells.filter((c) => c.getBoundingClientRect().right > edge.right + 0.5 || c.getBoundingClientRect().bottom > edge.bottom + 0.5).length,
        tiles: [...new Set(all(".newtab-card-icon").map((t) => box(t).join("x")))],
        keys: all(".newtab-keys").filter(shown).length,
        keycaps: [...new Set(all(".newtab-keys kbd").filter(shown).map((k) => box(k)[1] + "/" + getComputedStyle(k).borderTopLeftRadius))],
        // A cell's words stay inside it.
        spilled: all(".newtab-card-label").filter((l) => l.getBoundingClientRect().right > l.closest(".newtab-card").getBoundingClientRect().right).length,
      };
    }
    const sheetOf = (dialog, actions, signal) => {
      const d = dialog.getBoundingClientRect(), style = getComputedStyle(dialog), buttons = [...actions.querySelectorAll("button")];
      return {
        width: Math.round(d.width),
        radius: style.borderTopLeftRadius,
        signal: box(signal),
        signalInk: getComputedStyle(signal).color,
        buttons: buttons.map((b) => box(b)[1] + "/" + getComputedStyle(b).borderTopLeftRadius),
        ok: [getComputedStyle(buttons[1]).backgroundColor, getComputedStyle(buttons[1]).color],
        // Under the actions: the sheet's own margin (its padding and border), nothing else.
        under: Math.round((d.bottom - actions.getBoundingClientRect().bottom - parseFloat(style.paddingBottom) - parseFloat(style.borderBottomWidth)) * 100) / 100,
        above: Math.round((signal.getBoundingClientRect().top - d.top - parseFloat(style.paddingTop) - parseFloat(style.borderTopWidth)) * 100) / 100,
      };
    };
    const warning = document.querySelector(".permission-menu");
    seen.confirms.permission = sheetOf(warning, warning.querySelector(".permission-warning-actions"), warning.querySelector(".permission-warning-signal"));
    for (const dialog of document.querySelectorAll(".cb-dialog")) {
      const q = (s) => dialog.querySelector(s);
      seen.bots[dialog.dataset.width] = {
        radius: getComputedStyle(dialog).borderTopLeftRadius,
        head: box(q(".cb-head"))[1],
        close: box(q(".cb-close")),
        device: box(q(".cb-device"))[1],
        devices: box(q(".cb-devices"))[1],
        pills: [...dialog.querySelectorAll(".cb-pill")].map((b) => box(b)[1] + "/" + getComputedStyle(b).borderTopLeftRadius),
      };
    }
    for (const tone of ["danger", "neutral"]) {
      flushSync(() => root.render(<App confirm={tone} />));
      await frames();
      const dialog = document.querySelector(".cx-confirm"), actions = dialog.querySelector(".cx-dialog-actions");
      const focus = () => document.activeElement?.textContent ?? "";
      const key = (k, shiftKey = false) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey, bubbles: true, cancelable: true }));
      const walk = [focus()];
      for (const [k, shift] of [["ArrowRight"], ["ArrowRight"], ["Tab"], ["Tab", true], ["ArrowLeft"]]) { key(k, shift); walk.push(focus()); }
      seen.confirms[tone] = { ...sheetOf(dialog, actions, dialog.querySelector(".cx-confirm-signal")), walk, modal: [dialog.getAttribute("role"), dialog.getAttribute("aria-modal")] };
      flushSync(() => root.render(<App />));
    }
    root.unmount();
  } catch (error) {
    seen.error = String(error?.stack || error);
  }
  document.getElementById("result").textContent = btoa(unescape(encodeURIComponent(JSON.stringify(seen))));
})();
`;

interface Sheet {
  width: number;
  radius: string;
  signal: number[];
  signalInk: string;
  buttons: string[];
  ok: string[];
  under: number;
  above: number;
  walk?: string[];
  modal?: (string | null)[];
}
interface Seen {
  error?: string;
  looks: Record<string, { circles: number; drawings: number[][]; paints: string[]; unpainted: boolean; clean: boolean }>;
  browsers: Record<string, { words: string[]; inset: number; caret: number | null; overflow: number; bar: number; pills: number[]; inner: number[][]; download: number[]; more: number[]; address: number; sheet: number; radius: string; columns: number; cell: number[]; outside: number; tiles: string[]; keys: number; keycaps: string[]; spilled: number }>;
  confirms: Record<string, Sheet>;
  bots: Record<string, { radius: string; head: number; close: number[]; device: number; devices: number; pills: string[] }>;
}

it.skipIf(!headless.binary)("the browser's bar, «Strumenti», the confirmations and «Nuovo Bot» hold the one scale", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-geometry-"));
  let browser: Awaited<ReturnType<typeof drivePage>> | undefined;
  try {
    const src = "apps/renderer/src";
    const prelude = [...(await readFile(join(src, "styles/prelude.ts"), "utf8")).matchAll(/^import "\.\.\/([^"]+\.css)";/gm)].map((m) => m[1]!);
    const css = (await Promise.all([...prelude, "design.css", "runtime.css", "theme-light.generated.css", "theme.css", "styles/shapes.css", "code/files-tab.css"].map((f) => readFile(join(src, f), "utf8")))).join("\n");
    for (const [rule] of css.matchAll(/\.illustrated-empty[^{}]*\{[^}]*\}/g)) expect(rule).not.toMatch(/#[a-f\d]{3,8}\b/i);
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
    await expect.poll(() => evaluate(`document.getElementById("result")?.textContent ?? ""`), { timeout: 60_000, interval: 200 }).not.toBe("");
    const seen = JSON.parse(Buffer.from(await evaluate(`document.getElementById("result").textContent`), "base64").toString("utf8")) as Seen;
    expect(seen.error).toBeUndefined();

    for (const [look, l] of Object.entries(seen.looks)) {
      expect(l.circles, look).toBe(5);
      expect(l.drawings, look).toEqual([...Array(5).fill([110, 85]), ...Array(5).fill([76, 59])]);
      expect(l.unpainted, look).toBe(true);
      expect(l.clean, look).toBe(true);
      expect(l.paints, look).not.toContain("none");
      expect(new Set(l.paints).size, look).toBe(1);
    }
    for (const style of ["flat", "fume"]) {
      expect(seen.looks[style + "-light"]!.paints).not.toEqual(seen.looks[style + "-dark"]!.paints);
    }
    // The bar, at every width: one band of 52, every control 36, the targets inside a pill 28.
    for (const [width, b] of Object.entries(seen.browsers)) {
      expect(b.bar, width).toBe(52);
      expect(b.pills, width).toEqual([36, 36]);
      expect(b.inner, width).toEqual([[28, 28], [28, 28], [28, 28], [28, 28]]);
      expect(b.download, `${width}: the download's pill is a circle`).toEqual([36, 36]);
      expect(b.more, `${width}: «⋯» is the same circle`).toEqual([36, 36]);
      expect(b.address, width).toBe(36);
      expect(b.overflow, width).toBe(0);
      expect(b.words, width).toEqual(["start", "ellipsis", "nowrap", "hidden"]);
      if (Number(width) <= 330) expect(b.inset, width).toBeCloseTo(14);
      if (Number(width) === 250) expect(b.caret).toBeLessThan(b.inset);
      if (Number(width) === 877) expect(b.inset).toBeGreaterThan(14);
      // The sheet.
      expect(b.radius, width).toBe("12px");
      expect(b.outside, `${width}: a cell outside the sheet`).toBe(0);
      expect(b.spilled, `${width}: a name outside its cell`).toBe(0);
      expect(b.tiles, width).toEqual(["28x28"]);
      if (b.keys) expect(b.keycaps, width).toEqual(["18/4px"]);
    }
    const fold = (width: number) => { const b = seen.browsers[width]!; return [b.sheet, b.columns, b.cell, b.keys > 0]; };
    expect(fold(877)).toEqual([831, 3, [84], true]);
    expect(fold(470)).toEqual([424, 3, [84], true]);
    expect(fold(400)).toEqual([354, 3, [78], false]);
    expect(fold(330)).toEqual([284, 2, [78], false]);
    expect(fold(250)).toEqual([204, 1, [44], true]);

    // The confirmations: one grammar.
    for (const [name, c] of Object.entries(seen.confirms)) {
      expect(c.width, name).toBe(440);
      expect(c.radius, name).toBe("16px");
      expect(c.signal, name).toEqual([28, 28]);
      expect(c.buttons, name).toEqual(["36/18px", "36/18px"]);
      expect(c.under, `${name}: room under the actions beyond the sheet's margin`).toBe(0);
      expect(c.above, name).toBe(0);
    }
    // «Annulla» holds the focus; the arrows and Tab move between the two capsules and never leave them.
    for (const tone of ["danger", "neutral"]) {
      expect(seen.confirms[tone]!.walk, tone).toEqual(["Annulla", "Elimina", "Annulla", "Elimina", "Annulla", "Elimina"]);
      expect(seen.confirms[tone]!.modal, tone).toEqual(["alertdialog", "true"]);
    }
    // Red only for what cannot be taken back; otherwise the pearl. Amber is the caution's signal, never the answer.
    const amber = "rgb(255, 135, 60)", pearl = ["rgb(231, 231, 231)", "rgb(38, 38, 38)"];
    expect(seen.confirms.danger!.ok).toEqual(["rgb(207, 43, 53)", "rgb(255, 255, 255)"]);
    expect(seen.confirms.neutral!.ok).toEqual(pearl);
    expect(seen.confirms.permission!.ok).toEqual(pearl);
    expect(seen.confirms.permission!.signalInk).toBe(amber);
    expect(seen.confirms.danger!.signalInk).toBe("rgb(255, 100, 99)");

    // «Nuovo Bot · Compatta» on the scale, at its full width and at its narrowest step.
    expect(seen.bots[666]).toEqual({ radius: "16px", head: 56, close: [32, 32], device: 28, devices: 32, pills: ["36/18px", "36/18px"] });
    expect(seen.bots[400]).toEqual({ radius: "16px", head: 56, close: [28, 28], device: 28, devices: 32, pills: ["36/18px", "36/18px"] });
  } finally {
    await browser?.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
