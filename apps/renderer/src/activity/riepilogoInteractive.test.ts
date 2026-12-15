import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type Plugin } from "esbuild";
import { expect, it } from "vitest";
import { drivePage, headless } from "../test/headless-chromium";

/**
 * The Riepilogo «Raffinata» on the web, pressed for real (the tests' headless Chromium, real React,
 * activity-panel.css loaded): «Obiettivo»'s «i» and a milestone's chevron, Orchestra's stop with the
 * exact subject its row was drawn with, a section moved by the keyboard and by the pointer (kept in
 * localStorage, the band's corners by its place, the drop line white on the dark card and #262626
 * on the light one, the click that ends a drag folding nothing), and the branch menu's calls.
 */

const page = `
import React, { useRef } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { WorkBlock } from "./apps/renderer/src/activity/sections";
import { StartedRows } from "./apps/renderer/src/activity/StartedRows";
import { SectionBlock, SectionTitle } from "./apps/renderer/src/activity/Section";
import { BranchMenu } from "./apps/renderer/src/activity/BranchRow";
import { useSectionDrag } from "./apps/renderer/src/activity/drag";
import { layoutCell, moveBy, setLayout, useRiepilogoLayout, visibleSections, STORAGE_KEY } from "./apps/renderer/src/activity/prefs";

const h = React.createElement;
window.__requests = [];
window.__said = [];
window.__events = [];
// What the page's own Escape (ActivitySurface.tsx) would see: whether the menu took it.
document.addEventListener("keydown", (e) => { if (e.key === "Escape") window.__events.push("Escape:" + e.defaultPrevented); });
const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const work = {
  head: "1 di 2", goal: "Portare il Riepilogo sul web", decisions: ["Niente push"], finished: false,
  milestones: [
    { id: "m1", title: "Leggere il nativo", note: null, mark: "completed", done: true, badge: null },
    { id: "m2", title: "Scrivere i test", note: "Vitest e Chromium", mark: "running", done: false, badge: null },
  ],
};
const rows = [
  { id: "kid", title: "Revisione", provider: "codex", word: "Al lavoro", depth: 0, amber: false, red: false, working: true, done: false, stop: { kind: "queued", parent: "c", since: 1765190000123 } },
  { id: "done", title: "Docs", provider: "opencode", word: "Finita", depth: 0, amber: false, red: false, working: false, done: true, stop: null },
];
const client = { request: async (r) => { window.__requests.push(JSON.stringify(r)); return { stopped: [r.conversationId], cancelled: true, stop: "requested" }; }, error: { set: (e) => window.__said.push(String(e)) } };
const PRESENT = ["work", "orchestra", "servers", "processes"];
const folded = { value: new Set() };

function Body({ k, onFold }) {
  if (k === "work") return h(WorkBlock, { work, folded: folded.value.has("work"), onToggleFold: () => onFold("work") });
  if (k === "orchestra") return h("div", { className: "activity-group" }, h("div", { className: "activity-rule" }), h(SectionTitle, { label: "Orchestra" }), h(StartedRows, { client, rows, presetOf: () => undefined, onOpen: () => {} }));
  return h("div", { className: "activity-group", "data-group": k }, h("div", { className: "activity-rule" }), h(SectionTitle, { label: k, folded: folded.value.has(k), onToggle: () => onFold(k) }), h("div", { className: "activity-row" }, h("span", { className: "activity-row-body" }, h("span", { className: "activity-label" }, k + " row"))));
}

function Card() {
  const prefs = useRiepilogoLayout();
  const card = useRef(null);
  const [, redraw] = React.useState(0);
  const shown = visibleSections(prefs).filter((s) => PRESENT.includes(s));
  const { drag, begin } = useSectionDrag(card, shown, prefs, setLayout);
  const onFold = (k) => { folded.value.has(k) ? folded.value.delete(k) : folded.value.add(k); redraw((n) => n + 1); };
  return h("aside", { className: "activity-card", ref: card, style: { width: "361px" }, "data-dragging": drag ? "" : undefined },
    h("div", { className: "activity-group", "data-group": "project" }, h("div", { className: "activity-head" }, h("span", { className: "activity-head-label" }, "progetto"))),
    shown.map((k, i) => h(SectionBlock, { key: k, section: k, index: i, count: shown.length, above: false, drag, onGripPointerDown: begin, onMove: (s, d) => setLayout(moveBy(layoutCell().get(), s, shown, d)) },
      h("div", { className: "act-block-body", onPointerDown: (e) => { if (e.target.closest(".act-title-main") && !e.target.closest(".act-title-right")) begin(k, e); } }, h(Body, { k, onFold })))));
}

let root;
window.__t = {
  async mountCard() {
    localStorage.clear();
    const host = document.getElementById("host") || Object.assign(document.createElement("div"), { id: "host" });
    document.body.appendChild(host);
    root = createRoot(host);
    flushSync(() => root.render(h(Card)));
    await frame(); await frame();
    return window.__t.order();
  },
  order() { return [...document.querySelectorAll("[data-section-block]")].map((b) => b.getAttribute("data-section-block")); },
  kept() { return localStorage.getItem(STORAGE_KEY); },
  async click(selector) { const el = document.querySelector(selector); if (!el) throw new Error("no " + selector); el.click(); await frame(); await frame(); },
  has(selector) { return !!document.querySelector(selector); },
  text(selector) { return document.querySelector(selector)?.textContent ?? null; },
  attr(selector, name) { return document.querySelector(selector)?.getAttribute(name) ?? null; },
  async style(selector, prop) { await wait(220); const el = document.querySelector(selector); return el ? getComputedStyle(el)[prop] : null; },
  async key(selector, key) {
    const el = document.querySelector(selector); el.focus();
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    await frame(); await frame(); await frame();
    return document.activeElement === el || document.activeElement?.getAttribute("data-grip") === el.getAttribute("data-grip");
  },
  middle(selector) { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; },
  async press(selector, y) {
    const el = document.querySelector(selector);
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, clientY: y, clientX: 40, pointerId: 1 }));
    await frame();
  },
  async moveTo(y) { window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, cancelable: true, clientY: y, clientX: 40, pointerId: 1 })); await frame(); await frame(); },
  async release(selector) {
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientY: 0, pointerId: 1 }));
    // The click the browser sends after the press, on the title pressed.
    document.querySelector(selector)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await frame(); await frame();
  },
  dragged() {
    const b = document.querySelector(".act-block[data-dragging]");
    if (!b) return null;
    const cs = getComputedStyle(b);
    return { section: b.getAttribute("data-section-block"), band: b.getAttribute("data-band"), radius: [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius] };
  },
  drop() { const d = document.querySelector(".act-drop"); return d ? { at: d.getAttribute("data-drop"), block: d.closest("[data-section-block]").getAttribute("data-section-block"), color: getComputedStyle(d).backgroundColor } : null; },
  light(on) { document.body.classList.toggle("synara-light", on); },
  async mountMenu(fail) {
    window.__requests = []; window.__events = [];
    const menuClient = { request: async (r) => {
      window.__requests.push(JSON.stringify(r));
      if (r.method === "git.branches") return { current: "main", branches: ["main", "dev"] };
      if (r.method === "git.checkout" && fail) throw new Error("Error: error: Your local changes would be overwritten by checkout");
      if (r.method === "git.summary") return { branch: r.cwd === "/repo" ? "feat/x" : "?", additions: 1240, deletions: 580, files: 3 };
      return null;
    } };
    const host = document.getElementById("menu") || Object.assign(document.createElement("div"), { id: "menu", className: "activity-card" });
    document.body.appendChild(host);
    const menuRoot = createRoot(host);
    flushSync(() => menuRoot.render(h(BranchMenu, { client: menuClient, cwd: "/repo", onClose: () => window.__events.push("closed"), onSwitched: (s) => window.__events.push("switched:" + JSON.stringify(s)) })));
    for (let i = 0; i < 10 && !document.querySelector(".act-branch-entry"); i++) await frame();
    return [...document.querySelectorAll(".act-branch-entry")].map((e) => e.textContent);
  },
  async type(text) {
    const input = document.querySelector(".act-branch-input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await frame(); await frame();
    return [...document.querySelectorAll(".act-branch-entry")].map((e) => e.textContent);
  },
  async menuKey(key) {
    const input = document.querySelector(".act-branch-input");
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    for (let i = 0; i < 6; i++) await frame();
    return { requests: window.__requests.slice(), events: window.__events.slice(), alert: document.querySelector("[role=alert]")?.textContent ?? null };
  },
};
window.__ready = true;
`;

/** Their neighbours stubbed: what is pressed is the Riepilogo's own parts. */
const stubs: Record<string, string> = {
  "../environment": `export const heavyWords = () => ""; export const usageLabel = () => "";`,
  "../PlanMark": `import React from "react"; export function PlanMark({ state, className }) { return React.createElement("span", { className: "plan-mark " + (className || ""), "data-mark": state }); }`,
  "../ServersSection": `export const serverWords = () => "";`,
  "../AgentAvatar": `export const AgentAvatar = () => null;`,
  "../runRest": `export const restClass = (r) => (r ? " run-rest" : "");`,
  "../ModelPicker": `import React from "react"; export function ProviderMark({ provider }) { return React.createElement("span", { className: "provider-mark " + provider }); }`,
  "../providers": `export const cardPreset = () => undefined; export const NATIVE_PRESETS = {}; export const presetById = () => undefined; export const providerEntries = () => [];`,
  "../appearance": `export const appearanceStore = () => ({ state: { get: () => ({ providers: { colors: {}, order: [], hidden: [] } }), subscribe: () => () => {} } });`,
  "../models": `export const modelStore = () => ({ catalog: { get: () => ({ models: [], errors: {} }), subscribe: () => () => {} } });`,
  "../ui": `export const useCell = (cell) => cell.get();`,
  "../surfaces/arming": `export const armAnchor = () => ({}); export const armControl = {};`,
};

function stubbing(): Plugin {
  return {
    name: "riepilogo-stubs",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (!args.importer.includes("/apps/renderer/src/activity/")) return undefined;
        if (args.path in stubs) return { path: args.path, namespace: "stub" };
        if (args.path.endsWith(".css")) return { path: args.path, namespace: "stub-css" };
        return undefined;
      });
      b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({ contents: stubs[args.path], loader: "jsx", resolveDir: process.cwd() }));
      b.onLoad({ filter: /.*/, namespace: "stub-css" }, () => ({ contents: "", loader: "js" }));
    },
  };
}

async function devtools(file: string) {
  const driven = await drivePage(file, { limitMs: 90_000 });
  try {
    const evaluate = async (expression: string) => {
      const r = await driven.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
      return r.result.value;
    };
    for (let i = 0; i < 200 && !(await evaluate("window.__ready === true")); i++) await new Promise((r) => setTimeout(r, 25));
    return { evaluate, close: () => driven.close() };
  } catch (error) {
    await driven.close();
    throw error;
  }
}

it.skipIf(!headless.binary)("the Riepilogo's parts, pressed for real: Obiettivo, Orchestra's stop, the sections moved and kept, the branch menu", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-riepilogo-raffinata-"));
  let tab: Awaited<ReturnType<typeof devtools>> | undefined;
  try {
    const bundle = await build({
      stdin: { contents: page, resolveDir: process.cwd(), loader: "tsx" },
      bundle: true,
      platform: "browser",
      format: "iife",
      write: false,
      outdir: dir,
      plugins: [stubbing()],
      loader: { ".css": "empty", ".svg": "text", ".png": "dataurl" },
      define: { "process.env.NODE_ENV": '"production"' },
      alias: { "@cadrega/contracts": "./packages/contracts/src/index.ts", "@cadrega/client": "./packages/client/src/index.ts" },
      logLevel: "silent",
    });
    await writeFile(join(dir, "page.js"), bundle.outputFiles.find((f) => f.path.endsWith(".js"))!.text);
    await writeFile(join(dir, "activity-panel.css"), readFileSync(new URL("../activity-panel.css", import.meta.url)));
    await writeFile(join(dir, "page.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="activity-panel.css"><body style="margin:0;background:#111;--font:sans-serif"><script src="page.js"></script>');
    tab = await devtools(join(dir, "page.html"));
    const { evaluate } = tab;
    const t = (call: string) => evaluate(`__t.${call}`);

    // The card in its own order.
    expect(await t("mountCard()")).toEqual(["work", "orchestra", "servers", "processes"]);

    // «Obiettivo»: calm at rest; its «i» opens the goal and the decisions, and closes them again.
    expect(await t('has("[data-work-goal]")')).toBe(false);
    await t('click("[data-work-info]")');
    expect(await t('text("[data-work-goal]")')).toBe("Portare il Riepilogo sul web");
    expect(await t('text("[data-work-decisions]")')).toContain("Niente push");
    expect(await t('attr("[data-work-info]", "aria-pressed")')).toBe("true");
    await t('click("[data-work-info]")');
    expect(await t('has("[data-work-goal]")')).toBe(false);
    expect(await t('has("[data-work-decisions]")')).toBe(false);
    // A milestone's chevron opens its note under its line, and closes it.
    await t('click("[data-milestone=m2] .act-line-body")');
    expect(await t('text("[data-milestone-note]")')).toBe("Vitest e Chromium");
    expect(await t('attr("[data-milestone=m2] .act-line-body", "aria-expanded")')).toBe("true");
    await t('click("[data-milestone=m2] .act-line-body")');
    expect(await t('has("[data-milestone-note]")')).toBe(false);

    // Orchestra: no stop in sight at rest, one with the keyboard on the row; pressed, the subject as drawn.
    expect(await t('style("[data-row-stop]", "opacity")')).toBe("0");
    await evaluate('document.querySelector("[data-row-stop]").focus()');
    expect(await t('style("[data-row-stop]", "opacity")')).toBe("1");
    expect(await t('has("[data-row-id=done] [data-row-stop]")')).toBe(false);
    await t('click("[data-row-stop]")');
    expect(await evaluate("window.__requests")).toEqual(['{"method":"orchestra.stop","conversationId":"kid","subject":{"kind":"queued","parent":"c","since":1765190000123}}']);

    // The keyboard: «Server» up one, kept for every chat.
    expect(await t('key("[data-grip=servers]", "ArrowUp")')).toBe(true);
    expect(await t("order()")).toEqual(["work", "servers", "orchestra", "processes"]);
    expect(JSON.parse((await t("kept()")) as string).order.slice(0, 6)).toEqual(["work", "plan", "servers", "orchestra", "agents", "pullRequests"]);
    await t('key("[data-grip=work]", "ArrowUp")');
    expect(await t("order()"), "nothing past the top").toEqual(["work", "servers", "orchestra", "processes"]);

    // The pointer: «Processi» pressed on its title and dragged to the top.
    const work = (await t('middle("[data-section-block=work]")')) as { y: number };
    const processes = (await t('middle("[data-section-block=processes] .act-title-main")')) as { y: number };
    await t(`press("[data-section-block=processes] .act-title-main", ${processes.y})`);
    await t(`moveTo(${processes.y + 2})`);
    expect(await t("dragged()"), "under the threshold it is still a press").toBeNull();
    await t(`moveTo(${work.y - 30})`);
    const last = (await t("dragged()")) as { section: string; band: string; radius: string[] };
    expect(last.section).toBe("processes");
    expect(last.band).toBe("bottom");
    expect(last.radius).toEqual(["0px", "0px", "6.5px", "6.5px"]);
    const dark = (await t("drop()")) as { at: string; block: string; color: string };
    expect(dark).toEqual({ at: "top", block: "work", color: "rgb(255, 255, 255)" });
    await t("light(true)");
    expect(((await t("drop()")) as { color: string }).color).toBe("rgb(38, 38, 38)");
    await t("light(false)");
    await t('release("[data-section-block=processes] .act-title-main")');
    expect(await t("order()")).toEqual(["processes", "work", "servers", "orchestra"]);
    expect(await t('attr("[data-section-block=processes] .act-title", "data-folded")'), "the click that ends a drag folds nothing").toBeNull();
    expect(JSON.parse((await t("kept()")) as string).order[0]).toBe("processes");

    // A middle block lifted: square band; the first: its top corners only.
    const orchestra = (await t('middle("[data-section-block=servers] .act-title-main")')) as { y: number };
    await t(`press("[data-grip=servers]", ${orchestra.y})`);
    await t(`moveTo(${orchestra.y + 8})`);
    expect(await t("dragged()")).toMatchObject({ section: "servers", band: "middle", radius: ["0px", "0px", "0px", "0px"] });
    await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))');
    await t("order()");
    expect(await t("dragged()"), "Escape leaves it where it was").toBeNull();
    expect(await t("order()")).toEqual(["processes", "work", "servers", "orchestra"]);
    const top = (await t('middle("[data-section-block=processes] .act-title-main")')) as { y: number };
    await t(`press("[data-grip=processes]", ${top.y})`);
    await t(`moveTo(${top.y + 8})`);
    expect(await t("dragged()")).toMatchObject({ section: "processes", band: "top", radius: ["6.5px", "6.5px", "0px", "0px"] });
    await evaluate('window.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1 }))');

    // The branch menu: its branches read, a new name offered, Enter creates it and reads the row again.
    expect(await t("mountMenu(false)")).toEqual(["main", "dev"]);
    expect(await t('type("feat/x")')).toEqual(["Crea branch «feat/x»"]);
    const created = (await t('menuKey("Enter")')) as { requests: string[]; events: string[] };
    expect(created.requests).toEqual([
      '{"method":"git.branches","cwd":"/repo"}',
      '{"method":"git.checkout","cwd":"/repo","branch":"feat/x","create":true}',
      '{"method":"git.summary","cwd":"/repo"}',
    ]);
    expect(created.events).toEqual(['switched:{"branch":"feat/x","additions":1240,"deletions":580,"files":3}', "closed"]);
    // Refused: said inside, the menu stays; Escape closes the menu and leaves the card.
    await t("mountMenu(true)");
    await t('type("dev")');
    const refused = (await t('menuKey("Enter")')) as { alert: string; events: string[] };
    expect(refused.alert).toBe("Your local changes would be overwritten by checkout");
    expect(refused.events).toEqual([]);
    const escaped = (await t('menuKey("Escape")')) as { events: string[] };
    // The menu takes the key: the page's own Escape (which closes the card) never hears it.
    expect(escaped.events).toEqual(["closed"]);
  } finally {
    await tab?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
