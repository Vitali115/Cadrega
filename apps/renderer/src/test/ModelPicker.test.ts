import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drivePage, headless, type DrivenPage } from "./headless-chromium";

/** A real portal in the second, narrow, visible slot of a composer page.
 * Build the same ProviderEntries the composer supplies, including accounts
 * whose models are still in the catalogue after they were hidden or disabled. */
const fixture = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import "./apps/renderer/src/fonts/inter.css";
import "./apps/renderer/src/design.css";
import "./apps/renderer/src/model-picker.css";
import "./apps/renderer/src/styles/shapes.css";
import { ModelPicker } from "./apps/renderer/src/ModelPicker";
import { ImageModelMenu } from "./apps/renderer/src/imagine/ImagineControls";
import { providerEntries } from "./apps/renderer/src/providers";
import { CADREGA_THEMES, certifiedStyle, styleSheet } from "@cadrega/contracts";
import { applyChromeThemes } from "./apps/renderer/src/chromeTheme";
const $ = window.$ = s => document.querySelector(s);
window.all = s => [...document.querySelectorAll(s)];
window.style = s => getComputedStyle($(s));
window.box = s => $(s).getBoundingClientRect();
window.hit = () => document.getElementById(document.activeElement.getAttribute("aria-activedescendant"));
window.look = (light, glass, surface, oled) => {
  document.body.classList.toggle("synara-light", light);
  document.body.classList.toggle("glass-menus", glass);
  document.body.classList.toggle("surface-composer", surface);
  $("#theme").textContent = styleSheet(certifiedStyle("fume"));
  if (oled) applyChromeThemes({ ...CADREGA_THEMES, dark: { ...CADREGA_THEMES.dark, surface: "#000000" } });
};
const anchor = $("#trigger");
const root = createRoot(document.getElementById("host"));
const errors = window.errors = [];
window.addEventListener("error", (e) => errors.push(e.message));
window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason)));
const catalog = { accounts: [], models: [], errors: {} };
const usage = { accounts: [] };
const prefs = { hidden: ["codex:4"], colors: { "codex:1": "aqua", "codex:2": "pink", "antigravity:1": "amber" }, order: [] };
function add(provider, id, name, titles, efforts, more = {}) {
  const account = provider + ":" + id;
  catalog.accounts.push({ provider, id: account, name, enabled: id !== 5, ...more });
  titles.forEach((label, index) => catalog.models.push({
    provider, providerInstanceId: account, label, model: label.toLowerCase().replaceAll(" ", "-"),
    efforts, effort: efforts[2] || efforts[0] || "", isDefault: index === 0, secondary: index > 2, fast: false,
    fastTier: provider === "codex" ? "fast" : undefined,
  }));
}
const scale = ["low","medium","high","xhigh","max","ultra"];
add("claude","default","Claudio",["Opus 5.5","Sonnet 5.5","Haiku 4.5"],scale.slice(0,5));
catalog.models.push({ ...catalog.models[0], label:"Opus 5.5 (1M context)", model:"opus-1m", isDefault:false });
add("claude", 1, "Claude 5", ["Opus 5.5"],scale.slice(0,5));
catalog.models.at(-1).fastTier = "fast";
usage.accounts.push({instanceId:"claude:1",limits:{windows:[{kind:"weekly",usedPercent:72}]}});
for (const level of ["Low", "High"]) catalog.models.push({
  ...catalog.models[0], label:"Sibling (" + level + ")", model:"sibling-" + level, efforts:[], effort:"", isDefault:false,
});
for (let i=0; i<20; i++) {
  add("codex",i,i === 10 ? "Studio" : i === 4 ? "Nascosto" : i === 5 ? "Disabilitato" : "Codex " + (i+1),
    ["GPT-6 Astra","GPT-6 Sol","GPT-6 Luna","Legacy","Veloce"],scale);
  if (i !== 2) usage.accounts.push({ instanceId:"codex:"+i, limits:{ windows:[
    {kind:"weekly", usedPercent:9}, {kind:"session", usedPercent:i === 0 ? 100 : 17}
  ]}});
}
// An account of Cadrega's own whose session ended: the one kind with no models that still has a row («Ricollega»).
add("codex","offline","Disconnesso",[],[],{ managed:true, state:"signedOut" });
add("antigravity","default","Gemini",["Gemini 3.1 Pro","Gemini 3 Flash","Gemini 4 Neon"],scale.slice(0,3));
add("antigravity",1,"Gemini Studio",["Gemini 3.1 Pro"],scale.slice(0,3));
add("grok","default","Grok",["Grok 4.20"],[]);
add("meta","default","Muse Code",["Muse Spark"],["medium"]);
// A command that lists nothing and was never set up: no row at all.
add("opencode","default","OpenCode",[],[]);
add("opencode","work","Zen",["Claude Sonnet","Claude Sonnet"],scale.slice(0,2));
Object.assign(catalog.models.at(-2), { model:"anthropic/claude-sonnet", aliases:["Burano"] });
catalog.models.at(-1).model = "openrouter/claude-sonnet";
const entries = providerEntries(catalog, prefs);
const first = catalog.models.find(m => m.providerInstanceId === "codex:1");
const changes = window.changes = [];
window.showImages = () => flushSync(() => root.render(<ImageModelMenu anchor={anchor} selection={first}
  models={catalog.models.filter(m => m.providerInstanceId === "codex:1").slice(0,2)}
  onChange={next => changes.push(next)} onClose={() => {}} onProviders={() => changes.push("providers")} />));
function Page() {
  const [selection,set] = useState(first);
  const [open,setOpen] = useState(true);
  const [shown,show] = useState(true);
  const choose = next => { changes.push(next); set(next); };
  return <>{shown && <ModelPicker open={open} anchor={anchor} models={catalog.models} entries={entries}
    selection={selection} usage={usage} accountColors={prefs.colors} loaded onChange={choose} onClose={() => setOpen(false)}
    onExited={() => show(false)} onCatalog={section => changes.push(section)} />}</>;
}
flushSync(() => root.render(<Page/>));
window.ready = true;
`;

describe.skipIf(!headless.binary)("Vetro · Lista in Chromium", () => {
  let dir: string, page: DrivenPage;
  async function run(expression: string) {
    const { result, exceptionDetails } = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  const click = (selector: string) => run(`$('${selector}').click()`);
  const type = (text: string) => page.send("Input.insertText", { text });
  const mouse = (type: string, x: number, y: number) => page.send("Input.dispatchMouseEvent", { type, x, y, button:"left", clickCount:1 });
  const key = async (key: string, modifiers = 0) => {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key, modifiers, text: key.length === 1 ? key : undefined });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, modifiers });
  };
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cadrega-lista-"));
    await build({
      stdin: { contents: fixture, resolveDir: process.cwd(), loader: "tsx" },
      outfile: join(dir, "page.js"),
      bundle: true, jsx: "automatic", platform: "browser",
      loader: { ".woff2": "dataurl" },
      define: { "process.env.NODE_ENV": '"production"' },
    });
    // Let the theme engine read and rewrite this sheet even on a file: page.
    const css = await readFile(join(dir, "page.css"), "utf8");
    await writeFile(join(dir, "page.html"), `<!doctype html><meta charset="utf-8"><style>${css}</style>
      <style id="theme"></style>
      <style>*{box-sizing:border-box}body{margin:0;background:#131315;color:#eee;font:16px/1.5 system-ui}
      body.synara-light{background:#fcfcfc;color:#151518}
      #pane{position:absolute;top:640px;left:40px;width:392px;height:640px;overflow:hidden}
      .chat-composer{position:absolute;inset:auto 10px 10px;height:50px}</style>
      <body class="surface-composer glass-menus"><div id="pane" data-menu-bounds="front">
      ${"I modelli disponibili dipendono dal tuo account. Scegli una conversazione per vedere le modifiche. ".repeat(120)}
      <div class="chat-composer"><button id="trigger">Model</button></div></div>
      <div id="host"></div><script src="page.js"></script>`);
  });
  afterAll(async () => { if (dir) await rm(dir, { recursive: true, force: true }); });
  beforeEach(async () => {
    page = await drivePage(join(dir, "page.html"));
    await page.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1200, height: 1280, deviceScaleFactor: 1, mobile: false });
    await expect.poll(() => run("!!window.ready")).toBe(true);
    await expect.poll(() => run('box(".model-picker-layer").top')).toBe(640);
  }, 20_000);
  afterEach(async () => {
    try { expect(await run("window.errors")).toEqual([]); }
    finally { await page?.close(); }
  });

  it("replaces the heading with the focused search, keeps Speed and returns focus on Escape", async () => {
    expect(await run('[document.activeElement.className,$(".mp-degree").textContent,all(".mp-scale i").length]'))
      .toEqual(["mp-heading", "Alto", 6]);
    expect(await run('!!$(".mp-mark .is-tinted")')).toBe(true);
    expect(await run('getComputedStyle($(".model-picker"),"::before").opacity')).toBe("1");
    await key("ArrowRight");
    await click(".mp-fast");
    expect(await run("changes.at(-1)")).toMatchObject({ effort: "xhigh", fast: true });
    expect(await run('style(".mp-energy").animationName')).toBe("none");
    await click(".mp-heading");
    expect(await run('!!$(".mp-tray,.mp-groups,.mp-islands,.mp-accounts,.mp-lookup,.mp-models,.mp-degree")')).toBe(false);
    expect(await run(`[$(".mp-heading-row [role=combobox]") === document.activeElement, document.activeElement.placeholder,
      document.activeElement.getAttribute("aria-controls") === $("[role=listbox]").id,!!$(".mp-mark [data-icon=search]"),
      getComputedStyle($(".mp-field"),"::after").height]`)).toEqual([true, "Cerca modello", true, true, "1px"]);
    expect(await run(`[".mp-catalog",".mp-viewport",".mp-hit"].every(s=>style(s).backgroundColor==="rgba(0, 0, 0, 0)" &&
      style(s).backgroundImage==="none" && style(s).boxShadow==="none" && style(s).borderWidth==="0px")`)).toBe(true);
    expect(await run('[box(".mp-hit").height,box(".mp-viewport").height,style(".mp-viewport").overflowY]')).toEqual([43,249,"auto"]);
    expect(await run(`[hit().dataset.model,hit().getAttribute("aria-current"),hit().querySelector(".mp-meta .mp-name").textContent,
      hit().querySelector(".mp-quota").textContent,
      !!hit().querySelector("[data-icon=check]"),!!hit().querySelector("[data-icon=right]")]`))
      .toEqual(["gpt-6-astra","true","Codex 2","83%",true,true]);
    expect(await run("hit().dataset.tip")).toContain("Settimana: resta 91%");
    expect(await run(`!!$('[data-model="sonnet-5.5"] [data-accounts]')`)).toBe(false);
    await type("sol");
    await click(".mp-fast");
    expect(await run('[document.activeElement.value,changes.at(-1).fast]')).toEqual(["sol",false]);
    await click(".mp-clear");
    expect(await run('[document.activeElement.value,!!$(".mp-toggle [data-icon=close]")]')).toEqual(["",true]);
    await key("Escape");
    expect(await run('[!!$(".mp-catalog"), document.activeElement.className]')).toEqual([false,"mp-heading"]);
    await key("Escape");
    await expect.poll(() => run('!!$(".model-picker-layer")')).toBe(false);
    expect(await run("document.activeElement.id")).toBe("trigger");
  });

  it("keeps the close button in place and leaves effort unchanged even for a filtered account", async () => {
    for (const entry of [".mp-heading", ".mp-mark"]) {
      await click(entry);
      const position = '([box(".mp-toggle").x, box(".mp-toggle").y])';
      const [x, y] = await run(position);
      expect(await run('$(".mp-toggle").getAttribute("aria-label")')).toBe("Chiudi ricerca");
      if (entry === ".mp-mark") {
        await type("nessuna corrispondenza");
        expect(await run('[$(".mp-field input").placeholder,all(".mp-hit").length,!!$(".mp-clear")]'))
          .toEqual(["Cerca account",0,true]);
        expect(await run(position)).toEqual([x,y]);
      }
      await mouse("mousePressed", x + 16, y + 18);
      await mouse("mouseReleased", x + 16, y + 18);
      expect(await run('[!!$(".mp-catalog"),document.activeElement.className,$(".mp-degree").textContent,changes.length]'))
        .toEqual([false,"mp-heading","Alto",0]);
    }
    await click(".mp-heading");
    expect(await run('[document.activeElement.placeholder,document.activeElement.value,hit().dataset.account]'))
      .toEqual(["Cerca modello","","codex:1"]);
  });

  it("types directly from effort, combines terms per account and ranks exact, accented, compact and fuzzy names", async () => {
    await key("s");
    expect(await run('[document.activeElement.value, changes.length]')).toEqual(["s",0]);
    await click(".mp-clear");
    for (const [q, id, model] of [
      ["codex 3 sol","codex:2","gpt-6-sol"],
      ["claudio opus","claude:default","opus-5.5"],
      ["Cláude 5 opus","claude:1","opus-5.5"],
      ["gemini 4","antigravity:default","gemini-4-neon"],
      ["gpt6 astra","codex:1","gpt-6-astra"],
      ["std legcy","codex:10","legacy"],
      ["burano","opencode:work","anthropic/claude-sonnet"],
    ]) {
      await type(q);
      expect(await run("[hit()?.dataset.account,hit()?.dataset.model]"),q).toEqual([id,model]);
      await click(".mp-clear");
    }
    for (const q of ["Nascosto","Disabilitato","studio neon","c3x sol"]) {
      await type(q);
      expect(await run('[all(".mp-hit").length,hit(),!!$(".mp-empty")]'),q).toEqual([0,null,true]);
      await click(".mp-clear");
    }
    await type("codex 3 sol");
    expect(await run('all(".mp-hit").length')).toBe(1);
    expect(await run('!!$(".mp-quota")')).toBe(false);
    await key("Enter");
    expect(await run("changes.at(-1)")).toMatchObject({ providerInstanceId: "codex:2", model: "gpt-6-sol" });
    await click(".mp-heading");
    expect(await run('all(".mp-hit").slice(0,2).map(e=>[e.dataset.model,e.dataset.account])'))
      .toEqual([["gpt-6-sol","codex:2"],["gpt-6-astra","codex:2"]]);
    expect(await run('all(".mp-caption small").map(e=>e.textContent)')).toEqual([" · anthropic"," · openrouter"]);
  });

  it("drills into the chosen model from the badge, account or arrows and restores the previous search", async () => {
    await click(".mp-mark");
    expect(await run(`[document.activeElement.placeholder, $(".mp-back").textContent, hit().dataset.account,
      all(".mp-hit").length,!!$(".mp-hit .provider-mark"),!!$(".mp-hit [data-accounts]")]`))
      .toEqual(["Cerca account","GPT-6 Astra","codex:1",18,true,false]);
    expect(await run(`$('[data-account="codex:0"] .mp-quota').textContent`)).toBe("0%");
    await key("ArrowLeft");
    expect(await run("document.activeElement.placeholder")).toBe("Cerca modello");
    await key("ArrowRight");
    await type("Studio");
    expect(await run("[hit().dataset.account,all('.mp-hit').length]")).toEqual(["codex:10",1]);
    await key("Escape");
    await type("codex 3 sol");
    await key("ArrowRight"); // ordinary caret, nonempty query
    expect(await run('!!$(".mp-back")')).toBe(false);
    await key("ArrowRight", 1);
    expect(await run('[$(".mp-back").textContent,hit().dataset.account]')).toEqual(["GPT-6 Sol","codex:2"]);
    await type("codex 2");
    await key("ArrowLeft", 1);
    expect(await run("[document.activeElement.value,hit().dataset.model]")).toEqual(["codex 3 sol","gpt-6-sol"]);
    await click(".mp-clear");
    await click('[data-model="gpt-6-sol"] .mp-meta .mp-name');
    await click(".mp-back");
    expect(await run("hit().dataset.model")).toBe("gpt-6-sol");
    const { x, y } = await run(`box('[data-model="gpt-6-sol"] [data-icon="right"]').toJSON()`);
    await mouse("mousePressed", x + 6, y + 6);
    await mouse("mouseReleased", x + 6, y + 6);
    expect(await run("changes.length")).toBe(0);
    await type("studio");
    await key("Enter");
    expect(await run("changes")).toMatchObject([{providerInstanceId:"codex:10", model:"gpt-6-sol"}]);
  });

  it("keeps the active descendant visible through wrap, page steps and native scroll fades", async () => {
    await key("ArrowDown");
    expect(await run('!!$(".mp-viewport.below:not(.above)")')).toBe(true);
    await key("ArrowUp");
    expect(await run('hit()===all(".mp-hit").at(-1) && !!$(".mp-viewport.above")')).toBe(true);
    await key("ArrowDown");
    expect(await run('hit()===$(".mp-hit") && $(".mp-viewport").scrollTop===0')).toBe(true);
    await key("PageDown");
    await key("PageDown");
    expect(await run('hit()===all(".mp-hit")[8] && hit().getBoundingClientRect().bottom<=box(".mp-viewport").bottom-31')).toBe(true);
    await key("PageUp");
    expect(await run('hit()===all(".mp-hit")[4]')).toBe(true);
    await key("ArrowUp");
    expect(await run('hit()===all(".mp-hit")[3] && hit().querySelector(".mp-pointer").textContent==="↵"')).toBe(true);
    await run('$(".mp-viewport").scrollTop=10000');
    await expect.poll(() => run('!!$(".mp-viewport.above:not(.below)")')).toBe(true);
    await expect.poll(() => run('hit().getBoundingClientRect().top>=box(".mp-viewport").top')).toBe(true);
    await type("sol");
    expect(await run('!!$(".mp-viewport:is(.above,.below)")')).toBe(false);
  });

  it("does not scroll the hovered row out from under the pointer", async () => {
    await click(".mp-heading");
    const { x, y } = await run('box(".mp-viewport").toJSON()');
    await mouse("mouseMoved", x + 70, y + 100);
    await mouse("mouseMoved", x + 72, y + 228);
    await expect.poll(() => run('hit()===all(".mp-hit")[5]')).toBe(true);
    expect(await run('[style(".mp-hit[aria-selected=true] .mp-caption").fontWeight,$(".mp-viewport").scrollTop]'))
      .toEqual(["500",0]);
    await key("ArrowDown");
    expect(await run('hit()===all(".mp-hit")[6] && $(".mp-viewport").scrollTop>0')).toBe(true);
  });

  it("keeps the context, sibling levels, compatible effort and Speed across model and account changes", async () => {
    await key("ArrowRight");
    await click(".mp-fast");
    await click(".mp-heading");
    await type("claudio opus");
    expect(await run('all(".mp-hit").length')).toBe(1);
    await key("Enter");
    expect(await run('all(".mp-context button").map(e=>e.textContent)')).toEqual(["Standard","1M"]);
    await run('$(".mp-context button").focus()');
    await key("ArrowRight");
    expect(await run("changes.at(-1).model")).toBe("opus-1m");
    await click(".mp-heading");
    await type("gpt6 sol");
    await key("Enter");
    expect(await run("changes.at(-1)")).toMatchObject({ providerInstanceId:"codex:1", effort:"xhigh", fast:true });
    await expect.poll(() => run('JSON.parse(sessionStorage.getItem("cadrega-model-picker:v1"))?.memory["claude:default"]?.model'))
      .toBe("opus-1m");
    await click(".mp-heading");
    await type("opus");
    expect(await run('hit().dataset.model')).toBe("opus-1m");
    await key("Enter");
    await click('[data-variant="opus-5.5"]');
    await click(".mp-heading");
    await type("opus 1m");
    await key("Enter");
    expect(await run("changes.at(-1).model")).toBe("opus-1m");
    await click(".mp-heading");
    await type("sibling low");
    await key("Enter");
    expect(await run('[$(".mp-range").max,$(".mp-range").value]')).toEqual(["1","0"]);
    await key("ArrowRight");
    expect(await run("changes.at(-1).model")).toBe("sibling-High");
    expect(await run('$(".mp-slider").dataset.max')).toBe("true");
  });

  it("honours native marks, explicit tints and fixed or empty effort scales", async () => {
    await click(".mp-heading");
    await click('[data-model="gemini-3.1-pro"] .mp-caption');
    expect(await run('!!$(".mp-mark mask")')).toBe(true);
    expect(await run('style(".mp-energy").backgroundImage')).toContain("rgb(39, 187, 134)");
    await click(".mp-mark");
    await click('[data-account="antigravity:1"]');
    expect(await run('!!$(".mp-mark mask")')).toBe(false);
    expect(await run('style(".mp-energy").backgroundImage')).toContain("rgb(226, 165, 67)");
    for (const model of ["grok-4.20","muse-spark"]) {
      await click(".mp-heading");
      await click(`[data-model="${model}"]`);
      expect(await run('!!$(".mp-slider,.mp-fast")')).toBe(false);
    }
  });

  it("offers secondary models, sign-in and settings, respecting a hosted Computer", async () => {
    await click(".mp-toggle");
    expect(await run('!!$("[data-model=legacy]")')).toBe(false);
    await click('[data-action="others"]');
    expect(await run('all(".mp-hit").map(e=>e.dataset.model)')).toEqual(["legacy","veloce"]);
    await key("Escape");
    await click('[data-action="others"]');
    await click('[data-model="legacy"]');
    expect(await run("changes.at(-1).model")).toBe("legacy");
    await click(".mp-heading");
    await click('[data-action="defaults"]');
    await click('[data-action="providers"]');
    // No «Accedi» for a provider that is not set up; «Ricollega» for the account whose session ended.
    expect(await run('!!$(\'[data-account="opencode:default"]\')')).toBe(false);
    expect(await run('all(".mp-hit").filter(e=>!e.dataset.model).map(e=>[e.dataset.account,e.querySelector(".mp-meta").textContent.trim()])')).toEqual([["codex:offline","Ricollega"]]);
    expect(await run('document.querySelector(".model-picker").textContent.includes("Accedi")')).toBe(false);
    await click('[data-account="codex:offline"]');
    expect(await run("changes.slice(1)")).toEqual(["models","providers","providers"]);
    await run("window.cadregaDesktop={inWindow:true,computer:'Studio'}");
    await key("Escape");
    await click(".mp-heading");
    expect(await run('$("[aria-disabled=true]").textContent')).toContain("Si collega su Studio");
    expect(await run('!!$(".mp-settings button:not([data-action=others])")')).toBe(false);
    await type("Disconnesso");
    await key("Enter");
    await click(".mp-hit");
    expect(await run("changes.length")).toBe(4);
  });

  it("only commits a completed drag and keeps the drag preview local", async () => {
    const { x, y } = await run('({x:box(".mp-channel").right, y:box(".mp-channel").top+18})');
    await mouse("mousePressed", x, y);
    expect(await run('[$(".mp-range").value, changes.length]')).toEqual(["5",0]);
    await run('window.dispatchEvent(new Event("blur"))');
    await mouse("mouseReleased", x, y);
    expect(await run('[$(".mp-range").value, changes.length]')).toEqual(["2",0]);
    await run('$("#pane").style.height="390px"');
    await click(".mp-heading");
    await expect.poll(() => run('box(".model-picker-layer").height')).toBe(390);
    const dragY = await run('box(".mp-channel").top+16');
    await mouse("mousePressed", x, dragY);
    expect(await run('[!!$(".mp-catalog"), box(".mp-channel").top+16, document.activeElement.className]'))
      .toEqual([false,dragY,"mp-range"]);
    await mouse("mouseReleased", x, dragY);
    expect(await run('changes.map(c=>c.effort)')).toEqual(["ultra"]);
  });

  it("preserves the separate image menu and its shared provider rows", async () => {
    await run("showImages()");
    expect(await run(`[!!$(".model-picker-layer"),all(".ig-model-menu .mp-row").length,
      $(".mp-row[aria-checked=true] .row-label").textContent,style(".mp-row").display]`)).toEqual([false,3,"GPT-6 Astra","flex"]);
    await click(".mp-row[aria-checked=false]");
    await click(".mp-row[role=menuitem]");
    expect(await run("changes")).toMatchObject([{providerInstanceId:"codex:1",model:"gpt-6-sol",effort:"",fast:false},"providers"]);
  });

  it("keeps the compact list in a short pane under a top anchor", async () => {
    await run('$("#pane").style.cssText="height:280px;width:318px"; $(".chat-composer").style.inset="8px 10px auto"');
    await click(".mp-heading");
    await expect.poll(() => run('$(".model-picker-layer").dataset.placement')).toBe("below");
    expect(await run(`box(".mp-catalog").top>=box(".mp-heading-row").bottom &&
      box(".mp-catalog").bottom<=box("#pane").bottom && box(".mp-heading-row").left>=box("#pane").left &&
      box(".mp-heading-row").right<=box("#pane").right && $(".mp-viewport").scrollWidth<=$(".mp-viewport").clientWidth`)).toBe(true);
    await key("ArrowRight");
    expect(await run('box(".mp-viewport").height>=43 && box(".mp-viewport").bottom<=box("#pane").bottom')).toBe(true);
  });

  it("keeps contrast local to the list in Fumé, dark, light, glass, opaque, surface and OLED modes", async () => {
    await run('$("#pane").style.cssText="top:0;left:0;width:1120px"');
    await expect.poll(() => run('box(".model-picker-layer").width')).toBe(1120);
    await click(".mp-heading");
    await type("claude 5 opus");
    await key("Enter");
    await key("ArrowRight");
    await click(".mp-heading");
    expect(await run('[box(".mp-catalog").width,style(".mp-hit").fontSize]')).toEqual([385,"17px"]);
    for (const [light, glass, surface, oled] of [
      [false,true,false,false],[true,true,false,false],[false,false,false,false],[true,false,false,false],
      [false,true,true,false],[false,true,false,true],
    ]) {
      await run(`look(${light},${glass},${surface},${oled})`);
      if (oled) {
        await run('document.body.style.background="#000"');
        await expect.poll(() => run('style(".model-picker").getPropertyValue("--mp-paper").trim()')).not.toBe("#0e0e11");
      }
      expect(await run(`(() => {
        const wash = getComputedStyle($(".model-picker"),"::before");
        const paper = getComputedStyle($(".mp-catalog"),"::before");
        return [wash.opacity, wash.maskImage.startsWith("linear-gradient"), wash.backdropFilter, paper.backdropFilter,
          paper.borderRadius, paper.pointerEvents, paper.getPropertyValue("--mp-core").trim()];
      })()`)).toEqual(["1",true,"none",glass ? "blur(22px)" : "none","13px","none",
        !glass || surface ? "100%" : light ? "84%" : "76%"]);
      // Sample actual text contrast away from the picker, just outside the
      // list and under the gap between the model and account columns.
      const { data } = await page.send("Page.captureScreenshot", {
        format:"png", clip:{x:0,y:210,width:600,height:140,scale:1},
      });
      const [edge, near, middle] = await run(`(async () => {
        const image = new Image();
        image.src = "data:image/png;base64,${data}";
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(image, 0, 0);
        return [10,308,540].map(x => {
          const greens = ctx.getImageData(x, 0, 40, 140).data.filter((_, i) => i % 4 === 1);
          return Math.max(...greens) - Math.min(...greens);
        });
      })()`);
      expect(edge).toBeGreaterThan(110);
      expect(near).toBeGreaterThan(75);
      expect(middle).toBeLessThan(14);
    }
    await type("opus 1m");
    await expect.poll(() => run('getComputedStyle($(".mp-catalog"),"::before").height')).toBe("43px");
  });
});
