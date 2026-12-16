import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { drivePage, headless, type DrivenPage } from "./test/headless-chromium";
import { T } from "./sidebarMotion";

/** A card's trip from its lift to its landing (sidebarMotion.ts `moveRows`). */
const T_TRIP = T.lift + T.gap + T.travel;

/**
 * The pages' sidebar under real React, real layout and real time, in a headless Chromium
 * (test/headless-chromium.ts: no window, no network): the guideline's bench in both views
 * (test/sidebarPage.tsx), driven over DevTools. What only a live page shows: the group counts
 * only while closed, Inattivo's marks, the row's end giving way at a narrow width, the deck,
 * the read chats settling together after 350 ms of rest, Activity's one clock (none in
 * Projects, asleep until the next change in sight), and a view switch that turns back from
 * where the lists are drawn.
 */

// Every timer the clock sets is noted, with its wait: the stack names its class.
const entry = `
const st = window.setTimeout.bind(window);
window.clockWaits = [];
window.setTimeout = (fn, ms, ...rest) => {
  if (new Error().stack.includes("ActivityClock")) window.clockWaits.push(ms);
  return st(fn, ms, ...rest);
};
window.fetch = async () => { throw new Error("no network in this test"); };
require("./apps/renderer/src/chrome.css");
require("./apps/renderer/src/test/sidebarPage");
`;

/** The bench's pages (test/sidebarPage.tsx): a view, and chats saved «Per dopo» or none. */
const PAGES = {
  project: "view=project",
  status: "view=status",
  date: "view=date",
  later: "view=later",
  "later-empty": "view=later&later=0",
  "project-empty": "view=project&empty=1",
  "remote-empty": "view=project&empty=1&remote=Mac mini",
  "activity-empty": "view=status&empty=1",
  "activity-filtered": "view=status&empty=1&filter=attention",
  "project-later": "view=project&later=1",
  "status-later": "view=status&later=1",
  line: "view=status&core=line",
  remote: "view=project&later=1&remote=Mac mini",
  "remote-later": "view=later&remote=Mac mini",
  "later-filtered": "view=later&filter=attention",
  "later-empty-filtered": "view=later&later=0&filter=attention",
  "later-over-projects": "view=later&under=project&closed=status:inactive",
} as const;

let dir = "";
beforeAll(async () => {
  if (!headless.binary) return;
  dir = await mkdtemp(join(tmpdir(), "cadrega-sidebar-live-"));
  const out = await build({
    stdin: { contents: entry, resolveDir: process.cwd(), loader: "js" },
    bundle: true,
    platform: "browser",
    format: "iife",
    write: false,
    outdir: dir,
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".woff2": "empty", ".svg": "dataurl", ".png": "empty", ".wgsl": "text" },
    // The chat's menu reaches the canvas and the workers as the app does (Vite's ?raw and ?worker).
    plugins: [
      {
        name: "vite-queries",
        setup(b) {
          b.onResolve({ filter: /\?raw$/ }, (r) => ({ path: join(r.resolveDir, r.path.replace(/\?raw$/, "")), namespace: "raw" }));
          b.onLoad({ filter: /.*/, namespace: "raw" }, async (r) => ({ contents: await readFile(r.path, "utf8"), loader: "text" }));
          b.onResolve({ filter: /\?worker$/ }, () => ({ path: "worker", namespace: "no-worker" }));
          b.onResolve({ filter: /\?url(&|$)/ }, (r) => ({ path: r.path, namespace: "url" }));
          b.onLoad({ filter: /.*/, namespace: "url" }, (r) => ({ contents: `export default ${JSON.stringify(r.path)};`, loader: "js" }));
          b.onLoad({ filter: /.*/, namespace: "no-worker" }, () => ({ contents: "export default class {}", loader: "js" }));
        },
      },
    ],
  });
  for (const f of out.outputFiles) await writeFile(join(dir, f.path.endsWith(".css") ? "page.css" : "page.js"), f.text);
  for (const [name, hash] of Object.entries(PAGES))
    await writeFile(join(dir, `${name}.html`), `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="page.css"><body style="margin:0"><script>location.hash = "${hash}";</script><script src="page.js"></script>`);
}, 60_000);
afterAll(async () => void (dir && (await rm(dir, { recursive: true, force: true }))));

/** One page, its view, a width; `js` evaluates in it. */
async function open(view: keyof typeof PAGES, width = 382) {
  const page: DrivenPage = await drivePage(join(dir, `${view}.html`), { limitMs: 60_000 });
  await page.send("Runtime.enable");
  const js = async <T>(expression: string): Promise<T> => {
    const r = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value as T;
  };
  const readySelector = PAGES[view].includes("empty=1") ? ".sb-empty-state, .sb-empty" : ".sb-chat";
  for (let i = 0; i < 200; i++) {
    const ready = await js<boolean>(`!!(window.sidebarPage && document.querySelector("${readySelector}"))`).catch(() => false);
    if (ready) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  await js(`document.documentElement.style.setProperty("--sidebar-width", "${width}px")`);
  await js(`new Promise((r) => setTimeout(r, 300))`);
  /** «Show more» until every row is there. */
  const showAll = () => js(`(async () => { for (let b; (b = [...document.querySelectorAll(".sb-more-button")].find((x) => x.textContent.startsWith("Show more"))); ) { b.click(); await new Promise((r) => setTimeout(r, 50)); } })()`);
  return { page, js, showAll, wait: (ms: number) => new Promise((r) => setTimeout(r, ms)) };
}
const live = describe.skipIf(!headless.binary);

live("empty sidebar views", () => {
  it.each([
    ["project-empty", "Nessun progetto", "Le cartelle che aggiungi da + compariranno qui.", 1],
    ["remote-empty", "Nessun progetto", "Le cartelle che aggiungi da + compariranno qui.", 0],
    ["activity-empty", "Ancora nessuna chat", "Qui compariranno le tue conversazioni.", 0],
  ] as const)("keeps actions in the header in %s", async (view, title, detail, projects) => {
    const { page, js } = await open(view, 210);
    try {
      expect(await js(`(() => {
        const box = document.querySelector(".sb-empty-state");
        const glyph = box.querySelector(".empty-glyph").getBoundingClientRect();
        const title = box.querySelector("span"), detail = box.querySelector("small");
        const plus = document.querySelector('.sb-view-end [data-icon="plus"]')?.closest("button");
        plus?.click();
        return [title.textContent, detail.textContent, glyph.width, !!box.querySelector("button"),
          glyph.bottom < title.getBoundingClientRect().top, title.getBoundingClientRect().bottom < detail.getBoundingClientRect().top,
          sidebarPage.addProjects, sidebarPage.newChats];
      })()`)).toEqual([title, detail, 42, false, true, true, projects, 0]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("only explains the filter when it leaves out all chats", async () => {
    const { page, js } = await open("activity-filtered");
    try {
      expect(await js(`document.querySelector(".sb-empty").textContent`)).toBe("Nessuna chat corrisponde al filtro.");
      expect(await js(`document.querySelector(".sb-empty-state, .sb-later-empty")`)).toBeNull();
    } finally {
      await page.close();
    }
  }, 60_000);
});

live("Activity in a live page", () => {
  it("shows a group's count only while it is closed, amber for Richiede input", async () => {
    const { page, js, wait } = await open("status");
    try {
      const counts = () => js<Record<string, string>>(`Object.fromEntries([...document.querySelectorAll("[data-group]")].map((g) => [g.dataset.group, getComputedStyle(g.querySelector(".sb-act-head-n")).opacity]))`);
      expect(Object.values(await counts()).every((o) => o === "0")).toBe(true);
      await js(`document.querySelector('[data-group="status:inactive"] .sb-act-head').click(); document.querySelector('[data-group="status:attention"] .sb-act-head').click()`);
      await wait(500);
      const closed = await counts();
      expect(closed["status:inactive"]).toBe("1");
      expect(closed["status:attention"]).toBe("1");
      expect(closed["status:running"]).toBe("0");
      expect(await js(`getComputedStyle(document.querySelector('[data-group="status:attention"] .sb-act-head-n')).color`)).toBe("rgba(252, 211, 77, 0.9)");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("in Inattivo a failed chat keeps its X, a stopped one its square, one that ended well no mark; ages say «ago»", async () => {
    const { page, js } = await open("status");
    try {
      const mark = (id: string) => js<string>(`(() => { const r = document.querySelector('[data-flip="${id}"]'); const m = r.querySelector(".sb-status-lead .sb-run, .sb-status-lead .sb-status-dot"); return (r.closest("[data-group]").dataset.group) + " " + (m ? m.className : "none") + " " + r.querySelector(".sb-act-time-full").textContent; })()`);
      expect(await mark("x-2")).toMatch(/^status:inactive .*is-failed.* 1w ago$/);
      expect(await mark("i-1")).toMatch(/^status:inactive .*is-stopped.* 18h ago$/);
      expect(await mark("i-3")).toBe("status:inactive none 5d ago");
      expect(await mark("d-2")).toMatch(/^status:done .*is-failed.* failed 1h ago$/);
      expect(await mark("a-1")).toMatch(/^status:attention .* waiting for approval · 3m$/);
      expect(await mark("a-2")).toMatch(/2 answers needed · 12m$/);
      // Orchestra is the second line's last sign, amber while it waits for the person, with how many wait.
      const orch = await js<{ order: string[]; n: string; amber: boolean }>(`(() => {
        const two = document.querySelector('[data-flip="a-2"] .sb-act-two');
        const o = two.querySelector('[data-sign="orchestra"]');
        return { order: [...two.querySelectorAll('[data-sign]')].map((e) => e.dataset.sign), n: o.textContent, amber: getComputedStyle(o).color === "rgba(252, 211, 77, 0.9)" };
      })()`);
      expect(orch).toEqual({ order: ["project", "time", "pull-request", "orchestra"], n: "2", amber: true });
    } finally {
      await page.close();
    }
  }, 60_000);

  it("chats ended unread and read by a fast swipe stay in Completate, then leave together 350 ms after the last opening, once; one opened again stays while open", async () => {
    const { page, js, wait } = await open("status");
    try {
      const group = (id: string) => js<string>(`sidebarPage.groupOf("${id}")`);
      // Every frame from the last opening: when each chat's row is first seen in Inattivo, and how
      // many times it changed group.
      const watch = (ids: string[], ms: number) =>
        js<Record<string, { left: number | null; moves: number }>>(`new Promise((r) => {
          const t0 = performance.now(), out = {}, last = {};
          for (const id of ${JSON.stringify(ids)}) { out[id] = { left: null, moves: 0 }; last[id] = sidebarPage.groupOf(id); }
          const look = () => {
            const t = performance.now() - t0;
            for (const id in out) {
              const g = sidebarPage.groupOf(id);
              if (g !== last[id]) { out[id].moves++; last[id] = g; if (g === "status:inactive" && out[id].left === null) out[id].left = t; }
            }
            t < ${ms} ? requestAnimationFrame(look) : r(out);
          };
          look();
        })`);
      // The core reads each chat as it comes in front (`seen = outcome`).
      expect([await group("d-1"), await group("d-3")]).toEqual(["status:done", "status:done"]);
      await js(`sidebarPage.select("d-1")`);
      await wait(100);
      await js(`sidebarPage.select("d-3")`);
      await wait(100);
      const seen = await js<Record<string, { left: number | null; moves: number }>>(`(sidebarPage.select("r-2"), 0)`).then(() => watch(["d-1", "d-3"], 800));
      expect(seen["d-1"]!.moves).toBe(1);
      expect(seen["d-3"]!.moves).toBe(1);
      expect(seen["d-1"]!.left!).toBeGreaterThanOrEqual(330);
      expect(seen["d-1"]!.left!).toBeLessThan(600);
      // Together: in the same frame.
      expect(seen["d-3"]!.left).toBe(seen["d-1"]!.left);
      // Again, both ended unread anew; back to the first within the rest: it stays, while open.
      await js(`sidebarPage.set("d-1", { outcome: 2 }); sidebarPage.set("d-3", { outcome: 2 })`);
      await js(`sidebarPage.select("d-1")`);
      await wait(100);
      await js(`sidebarPage.select("d-3")`);
      await wait(100);
      await js(`sidebarPage.select("d-1")`);
      await wait(800);
      expect([await group("d-1"), await group("d-3")]).toEqual(["status:done", "status:inactive"]);
      // Left at last, it goes after the rest.
      await js(`sidebarPage.select("r-1")`);
      await wait(200);
      expect(await group("d-1")).toBe("status:done");
      await wait(500);
      expect(await group("d-1")).toBe("status:inactive");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("has one clock, asleep until the next change of a time in sight; a running time changes each second", async () => {
    const { page, js, wait } = await open("status");
    try {
      const time = () => js<string>(`document.querySelector('[data-flip="r-1"] .sb-act-time-full').textContent`);
      const before = await time();
      await wait(1100);
      expect(await time()).not.toBe(before);
      const waits = await js<number[]>(`window.clockWaits`);
      expect(waits.length).toBeGreaterThan(0);
      expect(Math.max(...waits.slice(-3))).toBeLessThanOrEqual(1_001);
      // With In corso and Richiede input closed, the soonest change in sight is minutes away.
      await js(`window.clockWaits.length = 0; document.querySelector('[data-group="status:running"] .sb-act-head').click(); document.querySelector('[data-group="status:attention"] .sb-act-head').click()`);
      await wait(800);
      const later = await js<number[]>(`window.clockWaits`);
      expect(later.length).toBeGreaterThan(0);
      expect(later.at(-1)!).toBeGreaterThan(10_000);
    } finally {
      await page.close();
    }
  }, 60_000);
});

live("A chat's row: one «⋯» under the pointer, and its menu", () => {
  /** The chat's menu as it opens: by its «⋯» (a click) or by a right click on the row (the person's, through DevTools). */
  const menuOf = async (t: { page: DrivenPage; js: <T>(e: string) => Promise<T> }, chat: string, how: "button" | "right") => {
    await t.js(`document.querySelector('[role="menu"]') && document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    if (how === "button") await t.js(`document.querySelector('[data-chat="${chat}"]').closest(".sb-chat").querySelector(".cc-row-more").click()`);
    else {
      const at = await t.js<{ x: number; y: number }>(`(() => { const row = document.querySelector('[data-chat="${chat}"]').closest(".sb-chat"); row.scrollIntoView({ block: "center" }); const r = row.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
      for (const type of ["mousePressed", "mouseReleased"]) await t.page.send("Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "right", clickCount: 1 });
    }
    await t.js(`new Promise((r) => setTimeout(r, 80))`);
    return t.js<{ items: string[]; lit: boolean }>(`(() => ({
      items: [...document.querySelectorAll('[role="menu"] > [role="menuitem"], [role="menu"] > [role="separator"]')].map((e) => e.getAttribute("role") === "separator" ? "|" : e.querySelector(".cx-item-label").textContent),
      lit: document.querySelector('[data-chat="${chat}"]').closest(".sb-chat").querySelector(".cc-row-more").classList.contains("is-open"),
    }))()`);
  };

  it("under the pointer a row shows one button, «⋯», with its name; pin and archive are gone", async () => {
    const { page, js, showAll } = await open("project");
    try {
      await showAll();
      for (const chat of ["b-solo", "b-chiusa", "b-fam-1"]) {
        const at = await js<{ x: number; y: number }>(`(() => { const row = document.querySelector('[data-chat="${chat}"]').closest(".sb-chat"); row.scrollIntoView({ block: "center" }); const r = row.getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height - 12 }; })()`);
        await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: at.x, y: at.y });
        await js(`new Promise((r) => setTimeout(r, 60))`);
        const shown = await js<string[]>(`[...document.querySelector('[data-chat="${chat}"]').closest(".sb-chat").querySelectorAll(".fr-actions button")].filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.getAttribute("aria-label"))`);
        expect(shown, chat).toEqual(["Azioni della chat"]);
      }
    } finally {
      await page.close();
    }
  }, 60_000);

  it("«⋯» and the right click open the same menu, with the voices each kind of row has", async () => {
    const t = await open("project");
    try {
      await t.showAll();
      const lone = await menuOf(t, "b-solo", "button");
      expect(lone.items).toEqual(["Fissa", "Per dopo", "Ricordamelo", "Segna come da leggere", "Rinomina", "Rigenera titolo", "Crea fork", "|", "Archivia"]);
      expect(lone.lit).toBe(true);
      expect((await menuOf(t, "b-solo", "right")).items).toEqual(lone.items);
      expect((await menuOf(t, "b-chiusa", "right")).items.at(-1)).toBe("Archivia la famiglia");
      expect((await menuOf(t, "b-fam-1", "button")).items.at(-1)).toBe("Archivia");
      // Fissa from the menu: the pinned row's menu says the other way.
      await t.js(`[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((e) => e.textContent === "Fissa")?.click()`);
      expect((await menuOf(t, "b-fam-1", "button")).items[0]).toBe("Rimuovi dai fissati");
      const pinned = await t.js<string>(`(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); await new Promise((r) => setTimeout(r, 50)); return [...document.querySelectorAll(".sb-pinned [data-chat]")].map((e) => e.dataset.chat).join(); })()`);
      expect(pinned).toBe("b-fam-1");
    } finally {
      await t.page.close();
    }
  }, 60_000);

  it("«Segna come da leggere» / «letta» send conversation.read, and a chat with an ending goes back among Completate", async () => {
    const t = await open("status");
    try {
      const unread = await menuOf(t, "d-1", "button");
      expect(unread.items).toContain("Segna come letta");
      await t.js(`[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((e) => e.textContent === "Segna come letta").click()`);
      await t.js(`new Promise((r) => setTimeout(r, 900))`);
      expect(await t.js(`sidebarPage.reads.at(-1)`)).toEqual({ id: "d-1", through: 1 });
      expect(await t.js(`sidebarPage.groupOf("d-1")`)).toBe("status:inactive");
      const read = await menuOf(t, "d-1", "button");
      expect(read.items).toContain("Segna come da leggere");
      await t.js(`[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((e) => e.textContent === "Segna come da leggere").click()`);
      await t.js(`new Promise((r) => setTimeout(r, 900))`);
      expect(await t.js(`sidebarPage.reads.at(-1)`)).toEqual({ id: "d-1", unread: true });
      expect(await t.js(`sidebarPage.groupOf("d-1")`)).toBe("status:done");
    } finally {
      await t.page.close();
    }
  }, 60_000);

  it("from the keyboard: Tab reaches a row's «⋯» by its name and Enter opens the menu", async () => {
    const { page, js } = await open("project");
    try {
      let label = "";
      for (let i = 0; i < 80 && label !== "Azioni della chat"; i++) {
        for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
        label = await js<string>(`document.activeElement?.getAttribute("aria-label") ?? ""`);
      }
      expect(label).toBe("Azioni della chat");
      await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" });
      await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await js(`new Promise((r) => setTimeout(r, 80))`);
      expect(await js<number>(`document.querySelectorAll('[role="menu"] [role="menuitem"]').length`)).toBeGreaterThan(3);
    } finally {
      await page.close();
    }
  }, 60_000);
});

live("Activity's fixes after the independent reading", () => {
  it("a mark that leaves at the rest waits the lift (160 ms); one born in the next update does not", async () => {
    const { page, js, wait } = await open("status");
    try {
      await js(`sidebarPage.select("d-1")`);
      await wait(120);
      await js(`sidebarPage.select("r-2")`);
      // At the rest d-1 leaves Completate; its square leaves after the lift.
      const leaving = await js<string>(`new Promise((r) => { const t0 = performance.now(); const look = () => { const m = document.querySelector('[data-flip="d-1"] .sb-mark.is-leaving'); if (m) return r(m.style.getPropertyValue("--sb-mark-delay")); if (performance.now() - t0 > 1500) return r("none"); requestAnimationFrame(look); }; look(); })`);
      expect(leaving).toBe("160ms");
      await wait(500);
      await js(`sidebarPage.set("i-3", { runId: "run-i-3", state: "running", turnStartedAt: Date.now(), updatedAt: Date.now() })`);
      const born = await js<string>(`new Promise((r) => { const t0 = performance.now(); const look = () => { const m = document.querySelector('[data-flip="i-3"] .sb-mark.is-born'); if (m) return r(m.style.getPropertyValue("--sb-mark-delay")); if (performance.now() - t0 > 1500) return r("none"); requestAnimationFrame(look); }; look(); })`);
      expect(born).toBe("0ms");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("three chats going down at the rest leave in the same frame and are all down within the trip", async () => {
    const { page, js, wait } = await open("status");
    try {
      await js(`(() => { window.trip = {}; new MutationObserver((ms) => { const t = performance.now(); for (const m of ms) { const id = m.target.dataset && m.target.dataset.flip; if (!id) continue; const on = m.target.classList.contains("is-flying"); window.trip[id] ??= {}; if (on && window.trip[id].on == null) window.trip[id].on = t; if (!on && window.trip[id].on != null && window.trip[id].off == null) window.trip[id].off = t; } }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] }); })()`);
      for (const id of ["d-1", "d-3", "d-2", "r-1"]) {
        await js(`sidebarPage.select("${id}")`);
        await wait(110);
      }
      await wait(1400);
      const trip = await js<Record<string, { on: number; off: number }>>(`window.trip`);
      const legs = ["d-1", "d-3", "d-2"].map((id) => trip[id]!);
      // Together: lifted in the same frame.
      expect(new Set(legs.map((l) => l.on)).size).toBe(1);
      // Down within the guideline's trip (lift 120 · gap 40 · travel 260; the landing fades after),
      // counted from the class: one frame before the animation starts, one for `finished`, and one
      // for the observer (60 Hz).
      for (const l of legs) expect(l.off - l.on).toBeLessThanOrEqual(T_TRIP + 3 * 17);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a group emptied by a change keeps its header while the row lifts, closes it by the landing, and nothing moves after", async () => {
    const { page, js, wait } = await open("status");
    try {
      // Richiede input down to one chat; then the person answers it.
      await js(`sidebarPage.answer("a-3"); sidebarPage.set("a-2", { orchestraAsks: [] })`);
      await wait(1200);
      const frames = await js<{ t: number; head: boolean; h: number; flying: boolean; below: number }[]>(`new Promise((r) => {
        const out = [], t0 = performance.now();
        sidebarPage.answer("a-1");
        const look = () => {
          const g = document.querySelector('[data-group="status:attention"]');
          out.push({ t: performance.now() - t0, head: !!g, h: g ? g.getBoundingClientRect().height : 0, flying: !!document.querySelector('[data-flip="a-1"].is-flying'), below: document.querySelector('[data-flip="d-1"]').getBoundingClientRect().top });
          performance.now() - t0 < 1300 ? requestAnimationFrame(look) : r(out);
        };
        requestAnimationFrame(look);
      })`);
      // A frame after the change the header is still there.
      expect(frames[0]!.head).toBe(true);
      const landed = frames.findIndex((f, i) => i > 0 && frames[i - 1]!.flying && !f.flying);
      expect(landed).toBeGreaterThan(0);
      // By the landing it is gone, and no row under it moves after.
      expect(frames.slice(landed).every((f) => !f.head)).toBe(true);
      const settled = frames[landed]!.below;
      expect(frames.slice(landed).every((f) => Math.abs(f.below - settled) < 0.5)).toBe(true);
      // It went smoothly: no frame drops more than its room in one step.
      for (let i = 1; i < frames.length; i++) if (frames[i]!.head && frames[i - 1]!.head) expect(frames[i - 1]!.h - frames[i]!.h).toBeLessThan(20);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a group going away that a chat enters again turns back from where it is drawn", async () => {
    const { page, js, wait } = await open("status");
    try {
      await js(`sidebarPage.answer("a-3"); sidebarPage.set("a-2", { orchestraAsks: [] })`);
      await wait(1200);
      const frames = await js<number[]>(`new Promise((r) => {
        const out = [], t0 = performance.now();
        sidebarPage.answer("a-1");
        let back = false;
        const look = () => {
          const t = performance.now() - t0;
          // Mid-way through its closing (it starts after the 220 of state and the 120 lift), another chat asks.
          if (!back && t > 450) { back = true; sidebarPage.set("i-3", { state: "approval", runId: "run-i-3", updatedAt: Date.now() }); }
          const g = document.querySelector('[data-group="status:attention"]');
          out.push(g ? g.getBoundingClientRect().height : -1);
          t < 1400 ? requestAnimationFrame(look) : r(out);
        };
        requestAnimationFrame(look);
      })`);
      // Never gone, never a jump: from where it was it opens again, to its header and the new row.
      expect(frames.every((h) => h >= 0)).toBe(true);
      const min = Math.min(...frames);
      expect(min).toBeLessThan(37);
      expect(min).toBeGreaterThan(0);
      for (let i = 1; i < frames.length; i++) expect(Math.abs(frames[i]! - frames[i - 1]!)).toBeLessThan(25);
      expect(frames.at(-1)!).toBeGreaterThan(37 + 50);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("at every width no sign of the second line crosses the right thread or the time, and Orchestra's square is whole", async () => {
    const wrong: Record<number, string[]> = {};
    for (const w of [240, 280, 320, 460]) {
      const { page, js, showAll } = await open("status", w);
      try {
        await showAll();
        await js(`new Promise((r) => setTimeout(r, 300))`);
        wrong[w] = await js<string[]>(`[...document.querySelectorAll(".sb-act-row")].flatMap((r) => {
          const two = r.querySelector(".sb-act-two"), outer = two.getBoundingClientRect(), room = parseFloat(getComputedStyle(two).paddingRight);
          const box = { left: outer.left, right: outer.right - room };
          const signs = [...two.querySelectorAll(":scope > [data-sign]")].filter((e) => getComputedStyle(e).display !== "none").map((e) => ({ name: e.dataset.sign, box: e.getBoundingClientRect() }));
          const id = r.querySelector("[data-chat]").dataset.chat, out = [];
          for (const [i, s] of signs.entries()) {
            if (s.box.right > box.right + 0.5) out.push(id + ": " + s.name + " past the thread by " + (s.box.right - box.right).toFixed(1));
            if (i && signs[i - 1].box.right > s.box.left + 0.5) out.push(id + ": " + s.name + " over " + signs[i - 1].name);
          }
          // The square's own box (its beat turns the ring inside it).
          const square = two.querySelector(".fr-orch");
          if (square) { const q = square.getBoundingClientRect(); if (q.left < box.left - 0.5 || q.right > box.right + 0.5) out.push(id + ": Orchestra's square cut"); }
          // The time is never cut: the form drawn is whole.
          const time = [...two.querySelectorAll(".sb-act-time-full, .sb-act-time-short")].find((e) => getComputedStyle(e).display !== "none" && e.getBoundingClientRect().width > 1);
          const ink = document.createRange();
          if (time) ink.selectNodeContents(time);
          const drawn = time && ink.getBoundingClientRect();
          // Its text inside the line, and not under the next sign.
          if (!time || drawn.right > box.right + 0.5 || drawn.left < box.left - 0.5) out.push(id + ": time cut");
          return out;
        })`);
      } finally {
        await page.close();
      }
    }
    expect(wrong).toEqual({ 240: [], 280: [], 320: [], 460: [] });
  }, 120_000);

  it("the card leaves the old row at once: one frame after the change it has no ground", async () => {
    const { page, js } = await open("status");
    try {
      const ground = await js<string>(`new Promise((r) => { sidebarPage.select("r-2"); requestAnimationFrame(() => r(getComputedStyle(document.querySelector('[data-flip="r-1"]')).backgroundColor)); })`);
      expect(ground).toBe("rgba(0, 0, 0, 0)");
      // The pointer's hover keeps its transition.
      expect(await js<string>(`getComputedStyle(document.querySelector('[data-flip="r-1"]')).transitionProperty`)).toContain("background-color");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("the second line fits again when the time grows (59m 59s → 1h 00m 00s), not each second", async () => {
    const { page, js, wait } = await open("status");
    try {
      const at = (startedAgoS: number) => js(`sidebarPage.set("r-3", { turnStartedAt: Date.now() - ${startedAgoS * 1000} })`);
      const give = () => js<string>(`document.querySelector('[data-flip="r-3"] .sb-act-two').dataset.give`);
      const width = async (w: number) => (await js(`document.documentElement.style.setProperty("--sidebar-width", "${w}px")`), await wait(120));
      // A width where the long time makes the numbers give way and the short one does not (each fitted fresh by the resize).
      let chosen = 0;
      for (let w = 340; w >= 220 && !chosen; w -= 2) {
        await at(3605);
        await width(w + 1);
        await width(w);
        const long = await give();
        await at(3590);
        await width(w + 1);
        await width(w);
        if (long && !(await give())) chosen = w;
      }
      expect(chosen).toBeGreaterThan(0);
      // Now only the clock moves: «59m 59s» becomes «1h 00m 00s» in about a second.
      await at(3598.8);
      await wait(100);
      expect(await give()).toBe("");
      await wait(1600);
      expect(await js<string>(`document.querySelector('[data-flip="r-3"] .sb-act-time-full').textContent`)).toMatch(/^1h 00m 0\ds$/);
      expect(await give()).toContain("pull-request-number");
    } finally {
      await page.close();
    }
  }, 120_000);
});

live("Projects in a live page", () => {
  it("a fork updated seconds ago says «now», as the shell, and stays still", async () => {
    const { page, js } = await open("project");
    try {
      expect(await js<string>(`document.querySelector('[data-chat="b-uguali-3"]').closest(".sb-chat").querySelector(".fr-age").textContent`)).toBe("now");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("Archivia on a folded family's original archives the whole family; open, each card only itself", async () => {
    const { page, js, showAll } = await open("project");
    try {
      await showAll();
      // What one press archives: the chats it adds to the arrangement's archived ones (one op each).
      const archive = (chat: string) => js<{ tip: string; sent: string[] }>(`(async () => {
        const before = new Set(sidebarPage.archived());
        document.querySelector('[data-chat="${chat}"]').closest(".sb-chat").querySelector('.cc-row-more').click();
        await new Promise((r) => requestAnimationFrame(r));
        const item = [...document.querySelectorAll('[role="menu"] [role="menuitem"]')].find((e) => e.textContent.startsWith("Archivia"));
        const tip = item.querySelector(".cx-item-label").textContent;
        item.click();
        await new Promise((r) => setTimeout(r, 50));
        return { tip, sent: sidebarPage.archived().filter((id) => !before.has(id)).sort() };
      })()`);
      const folded = await archive("b-chiusa");
      expect(folded.tip).toBe("Archivia la famiglia");
      expect(folded.sent).toEqual(["b-chiusa", "b-chiusa-1", "b-chiusa-2", "b-chiusa-3"]);
      const open = await archive("b-fam");
      expect(open.tip).toBe("Archivia");
      expect(open.sent).toEqual(["b-fam"]);
      // The chat in front among those archived: a new chat in its place, as for a chat alone.
      expect(await js<number>(`sidebarPage.newChats`)).toBe(0);
      await js(`sidebarPage.select("b-grande-4")`);
      await js(`new Promise((r) => setTimeout(r, 100))`);
      const front = await archive("b-grande");
      expect(front.sent).toContain("b-grande-4");
      expect(await js<number>(`sidebarPage.newChats`)).toBe(1);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a switch to a third view during a switch: the new list comes in from its side, the copy leaves from where the live list was", async () => {
    const { page, js, wait } = await open("date");
    try {
      await js(`[...document.querySelectorAll('.sb-view-switch button')][0].click()`);
      await wait(90);
      const at = await js<{ liveX: number; travel: number }>(`(() => {
        const x = (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
        const at = { liveX: x(document.querySelector('.sb-projects')), travel: document.querySelector('.sb-scroll').clientWidth };
        [...document.querySelectorAll('.sb-view-switch button')][1].click();
        return at;
      })()`);
      const from = await js<{ live: string; ghosts: string[] }>(`({
        live: document.querySelector('.sb-projects').getAnimations()[0].effect.getKeyframes()[0].transform,
        ghosts: [...document.querySelectorAll('.sb-view-ghost')].map((g) => g.getAnimations()[0]?.effect.getKeyframes()[0].transform ?? "none"),
      })`);
      const x = (t: string) => Number(/translate3d\((-?[\d.]+)px/.exec(t)![1]);
      // Projects → Activity goes rightwards: Activity comes in from the right, a list's width away.
      expect(x(from.live)).toBe(at.travel);
      // The new copy (Projects) leaves from where it was drawn; the Data copy goes on leaving.
      expect(from.ghosts.some((t) => Math.abs(x(t) - at.liveX) < 1)).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("has no clock and no time at all", async () => {
    const { page, js, wait } = await open("project");
    try {
      await wait(1200);
      expect(await js<number>(`document.querySelectorAll(".sb-act-time").length`)).toBe(0);
      expect(await js<number[]>(`window.clockWaits`)).toEqual([]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("keeps all forks in a closed deck, including live ones, with up to three edges and the total", async () => {
    const { page, js, showAll } = await open("project");
    try {
      await showAll();
      const deck = (id: string) =>
        js<{ out: string[]; edges: number; plus: string; rest: boolean }>(`(() => {
          const d = document.querySelector('[data-family="${id}"]');
          return {
            out: [...d.querySelectorAll('.sb-slot[data-out] [data-chat]')].map((b) => b.dataset.chat),
            edges: d.querySelectorAll('.sb-deck-edge[data-on]').length,
            plus: d.querySelector('.sb-card.is-top .fr-count-n').textContent,
            rest: !!d.querySelector('.sb-card.is-top .fr-tail[data-rest]'),
          };
        })()`);
      expect(await deck("b-attiva")).toEqual({ out: [], edges: 3, plus: "+5", rest: true });
      expect(await deck("b-grande")).toEqual({ out: [], edges: 3, plus: "+12", rest: true });
      expect(await deck("b-uno")).toEqual({ out: [], edges: 1, plus: "+1", rest: true });
      // Orchestra: after the pull request, the last sign before the tail; its number the chats not ended.
      const end = await js<string[]>(`[...document.querySelector('[data-family="b-fam"] .sb-card.is-top .fr').children].filter((e) => getComputedStyle(e).display !== "none" && e.getBoundingClientRect().width > 0).map((e) => e.className + ":" + e.textContent)`);
      expect(end).toEqual(["sb-pr fr-pr:#8", "fr-orch:1"]);
      expect(await js<string>(`document.querySelector('[data-chat="b-solo-pr"]').closest(".sb-chat").querySelector(".fr-orch").textContent`)).toBe("108");
      const open = await deck("b-fam");
      expect(open.out.length).toBe(6);
      expect(open.edges).toBe(0);
      expect(open.rest).toBe(false);
      // The original's card overhangs 4 on each side; a fork keeps the list's width.
      const widths = await js<number[]>(`(() => { const d = document.querySelector('[data-family="b-fam"]'); return [d.querySelector('.sb-card.is-top'), d.querySelector('.sb-card.is-fork'), d].map((e) => e.getBoundingClientRect().width); })()`);
      expect(widths[0]! - widths[2]!).toBe(8);
      expect(widths[1]).toBe(widths[2]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("gives way at a narrow width: the pull request's number first, never the tail", async () => {
    const { page, js, showAll } = await open("project", 230);
    try {
      await showAll();
      await js(`new Promise((r) => setTimeout(r, 300))`);
      const end = await js<{ give: string; tail: boolean }>(`(() => { const r = document.querySelector('[data-chat="b-fam-3"]').closest(".sb-chat"); return { give: r.querySelector(".fr").dataset.give, tail: getComputedStyle(r.querySelector(".fr-tail")).display !== "none" }; })()`);
      expect(end.give).toContain("pull-request-number");
      expect(end.tail).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a view switch during a switch turns back from where both lists are drawn", async () => {
    const { page, js, wait } = await open("project");
    try {
      await js(`[...document.querySelectorAll('.sb-view-switch button')][1].click()`);
      await wait(90);
      // Where both are drawn, and the switch back, in one moment of the page.
      const { ghostX, liveX } = await js<{ ghostX: number; liveX: number }>(`(() => {
        const x = (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
        const at = { ghostX: x(document.querySelector('.sb-view-ghost')), liveX: x(document.querySelector('.sb-projects')) };
        [...document.querySelectorAll('.sb-view-switch button')][0].click();
        return at;
      })()`);
      expect(Math.abs(ghostX)).toBeGreaterThan(5);
      const from = await js<{ live: string; ghost: string }>(`({
        live: document.querySelector('.sb-projects').getAnimations()[0].effect.getKeyframes()[0].transform,
        ghost: document.querySelector('.sb-view-ghost').getAnimations()[0].effect.getKeyframes()[0].transform,
      })`);
      const x = (t: string) => Number(/translate3d\((-?[\d.]+)px/.exec(t)![1]);
      // The live list starts where the leaving copy was drawn, the new copy where the live list was.
      expect(Math.abs(x(from.live) - ghostX)).toBeLessThan(1);
      expect(Math.abs(x(from.ghost) - liveX)).toBeLessThan(1);
    } finally {
      await page.close();
    }
  }, 60_000);
});

live("«Per dopo»: the switch, the third view, the bookmark, the menus", () => {
  const click = (label: string) => `[...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find((e) => e.querySelector(".cx-item-label")?.textContent === ${JSON.stringify(label)}).click()`;
  const items = `[...document.querySelectorAll('[role="menu"]')].map((m) => [...m.querySelectorAll(':scope > [role^="menuitem"], :scope > [role="separator"]')].map((e) => e.getAttribute("role") === "separator" ? "|" : e.querySelector(".cx-item-label").textContent + (e.querySelector(".cx-item-shortcut") ? " · " + e.querySelector(".cx-item-shortcut").textContent : "")))`;
  const view = `(() => { const v = sidebarPage.arrangement().view; return v.later ? "later" : v.groupBy; })()`;
  /**
   * One two-finger gesture sideways over the list, its six wheel events in one task (DevTools'
   * own events, one by one, can arrive more than a gesture's pause apart on a loaded Mac), at a
   * point inside the list and the window: the bench's scroller is as tall as its content.
   */
  const gesture = (dx: number) => `(() => {
    const r = document.querySelector(".sb-scroll").getBoundingClientRect();
    const target = document.elementFromPoint(r.left + r.width / 2, Math.min(r.bottom, innerHeight) - 8);
    for (let i = 0; i < 6; i++) target.dispatchEvent(new WheelEvent("wheel", { deltaX: ${dx}, deltaY: 0, bubbles: true, cancelable: true }));
  })()`;

  it("the switch's third button: the bookmark, how many are saved, the amber dot while a reminder has come; its name «Per dopo»", async () => {
    const { page, js } = await open("later");
    try {
      const b = await js<{ buttons: number; name: string; pressed: string; n: string; dot: boolean; dotColor: string; said: string }>(`(() => {
        const all = document.querySelectorAll(".sb-view-switch button"), b = all[2];
        const dot = b.querySelector(".sb-view-later-dot");
        return { buttons: all.length, name: b.getAttribute("aria-label"), pressed: b.getAttribute("aria-pressed"), n: b.querySelector(".sb-view-later-n")?.textContent ?? "", dot: !!dot, dotColor: dot ? getComputedStyle(dot).backgroundColor : "", said: document.getElementById(b.getAttribute("aria-describedby")).textContent };
      })()`);
      expect(b).toEqual({ buttons: 3, name: "Per dopo", pressed: "true", n: "8", dot: true, dotColor: "rgba(252, 211, 77, 0.9)", said: "8 chat salvate, 2 promemoria arrivati" });
    } finally {
      await page.close();
    }
    const empty = await open("project");
    try {
      expect(await empty.js(`(() => { const b = document.querySelectorAll(".sb-view-switch button")[2]; return [b.querySelector(".sb-view-later-n"), b.querySelector(".sb-view-later-dot"), document.getElementById(b.getAttribute("aria-describedby")).textContent]; })()`)).toEqual([null, null, "Nessuna chat salvata"]);
    } finally {
      await empty.page.close();
    }
  }, 60_000);

  it.each(["project-later", "status-later", "later"] as const)("keeps the tabs and tools separate from 210 to 460 px in %s", async (name) => {
    const { page, js } = await open(name);
    try {
      const results = await js<Record<string, string>>(`(async () => {
        const header = document.querySelector(".sb-view-header");
        const tabs = [...header.querySelectorAll(".sb-view-switch button")];
        const tools = [...header.querySelectorAll(".sb-view-end button")];
        const fits = {};
        for (let width = 210; width <= 460; width++) {
          document.documentElement.style.setProperty("--sidebar-width", width + "px");
          await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
          const visible = tools.filter(b => b.offsetWidth);
          const controls = tabs.concat(visible);
          const rects = controls.map(b => b.getBoundingClientRect());
          const bounds = header.getBoundingClientRect();
          if (tabs.length !== 3 || new Set(rects.slice(0, 3).map(r => r.top)).size !== 1 ||
              controls.some((b, i) => b.scrollWidth > b.clientWidth || rects[i].left < bounds.left ||
                rects[i].right > bounds.right || (i > 0 && rects[i].left <= rects[i - 1].right))) {
            throw new Error(JSON.stringify({ width, fit: header.dataset.fit, rects }));
          }
          fits[header.dataset.fit] = visible.map(b => b.querySelector("svg").dataset.icon).join(",");
        }
        return fits;
      })()`);
      const essential = name === "project-later" ? "plus,search" : "search";
      expect(results.wide).toBe("filter," + essential);
      expect(results.full).toBe(essential);
      expect(results.compact ?? results.narrow ?? results.tight ?? results.minimum).toBe(essential);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a horizontal swipe consumes vertical drift, a vertical scroll keeps its axis", async () => {
    const { page, js, wait } = await open("project");
    try {
      const wheel = (moves: [number, number][]) => js<boolean[]>(`(() => {
        const el = document.querySelector(".sb-scroll");
        return ${JSON.stringify(moves)}.map(([deltaX, deltaY]) => el.dispatchEvent(
          new WheelEvent("wheel", { deltaX, deltaY, bubbles: true, cancelable: true })));
      })()`);
      expect(await wheel([[6, 1], [10, 2], [-3, 0], [0, 40]])).toEqual([false, false, false, false]);
      await wait(400);
      expect(await js<string>(view)).toBe("status");
      expect(await wheel([[2, 20], [40, 4]])).toEqual([true, true]);
      await wait(400);
      expect(await js<string>(view)).toBe("status");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("the swipe walks the three stops in the switch's order, one a gesture, none past the ends", async () => {
    const { page, js, wait } = await open("project");
    try {
      const swipe = async (dx: number) => {
        await js(gesture(dx));
        await wait(400);
        return js<string>(view);
      };
      expect(await swipe(20)).toBe("status");
      expect(await swipe(20)).toBe("later");
      expect(await swipe(20)).toBe("later");
      expect(await swipe(-20)).toBe("status");
      expect(await swipe(-20)).toBe("project");
      expect(await swipe(-20)).toBe("project");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("Activity ⇄ «Per dopo» slides as Projects ⇄ Activity, and turns back from where both lists are drawn", async () => {
    const { page, js, wait } = await open("status-later");
    try {
      const travel = await js<number>(`document.querySelector('.sb-scroll').clientWidth`);
      await js(`document.querySelectorAll('.sb-view-switch button')[2].click()`);
      const first = await js<string>(`document.querySelector('.sb-projects').getAnimations()[0].effect.getKeyframes()[0].transform`);
      const x = (t: string) => Number(/translate3d\((-?[\d.]+)px/.exec(t)![1]);
      // Rightwards: «Per dopo» comes in from the right, a list's width away.
      expect(x(first)).toBe(travel);
      // Mid-way: once the leaving copy has moved (a fixed wait can land before the first frame on a loaded Mac).
      await js(`new Promise((done) => { const t0 = performance.now(); const look = () => { const g = document.querySelector(".sb-view-ghost"); if ((g && Math.abs(new DOMMatrixReadOnly(getComputedStyle(g).transform).m41) > 20) || performance.now() - t0 > 2000) done(); else requestAnimationFrame(look); }; look(); })`);
      const { ghostX, liveX } = await js<{ ghostX: number; liveX: number }>(`(() => {
        const x = (el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41;
        const at = { ghostX: x(document.querySelector('.sb-view-ghost')), liveX: x(document.querySelector('.sb-projects')) };
        document.querySelectorAll('.sb-view-switch button')[1].click();
        return at;
      })()`);
      expect(Math.abs(ghostX)).toBeGreaterThan(5);
      const from = await js<{ live: string; ghost: string }>(`({
        live: document.querySelector('.sb-projects').getAnimations()[0].effect.getKeyframes()[0].transform,
        ghost: document.querySelector('.sb-view-ghost').getAnimations()[0].effect.getKeyframes()[0].transform,
      })`);
      expect(Math.abs(x(from.live) - ghostX)).toBeLessThan(1);
      expect(Math.abs(x(from.ghost) - liveX)).toBeLessThan(1);
      await wait(400);
      expect(await js<string>(view)).toBe("status");
      expect(await js<number>(`document.querySelectorAll('.sb-view-ghost').length`)).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("lists only the saved chats, in «Ora», «Per dopo», «In arrivo», each in its order, with the note in the project's place and the time's words", async () => {
    const { page, js, wait } = await open("later");
    try {
      const rows = await js<Record<string, string[]>>(`Object.fromEntries([...document.querySelectorAll("[data-group]")].map((g) => [g.dataset.group + " " + g.querySelector(".sb-act-head-label").textContent, [...g.querySelectorAll("[data-flip]")].map((r) => r.dataset.flip + " | " + r.querySelector(".sb-act-project").textContent + " | " + r.querySelector(".sb-act-time-full").textContent + (r.querySelector(".sb-act-time.is-amber") ? " (amber)" : ""))]))`);
      expect(Object.keys(rows)).toEqual(["later:due Ora", "later:saved Per dopo", "later:coming In arrivo"]);
      expect(rows["later:due Ora"]).toEqual(["i-2 | Cadrega-3 | now (amber)", "d-1 | Riprendere dall'animazione di Cadrega 2 | 12m ago (amber)"]);
      expect(rows["later:saved Per dopo"]).toEqual(["r-2 | Cadrega-3 | saved 40m", "x-1 | sito-vetrina | saved 3h", "i-3 | Spese da rivedere con calma | saved 5d"]);
      expect(rows["later:coming In arrivo"]!.map((r) => r.split(" | ")[0])).toEqual(["x-2", "i-4", "i-5"]);
      expect(rows["later:coming In arrivo"]![1]).toMatch(/^i-4 \| Il titolo lungo va accorciato bene \| tomorrow 9:00$/);
      // No bookmark on its own rows: the view is the bookmark. Activity's row: 56.
      expect(await js<number>(`document.querySelectorAll(".sb-projects .fr-later").length`)).toBe(0);
      expect(await js<number[]>(`[...new Set([...document.querySelectorAll(".sb-projects .sb-act-row")].map((r) => Math.round(r.getBoundingClientRect().height)))]`)).toEqual([56]);
      // Closed, «Ora» says how many, in amber; open, nothing.
      await js(`document.querySelector('[data-group="later:due"] .sb-act-head').click(); document.querySelector('[data-group="later:saved"] .sb-act-head').click()`);
      await wait(500);
      const counts = await js<string[][]>(`["later:due", "later:saved"].map((g) => { const n = document.querySelector('[data-group="' + g + '"] .sb-act-head-n'); return [n.textContent, getComputedStyle(n).opacity, getComputedStyle(n).color]; })`);
      expect(counts[0]).toEqual(["2", "1", "rgba(252, 211, 77, 0.9)"]);
      expect(counts[1]!.slice(0, 2)).toEqual(["3", "1"]);
      expect(counts[1]![2]).not.toBe("rgba(252, 211, 77, 0.9)");
      // No «Show more»: the list is whole.
      expect(await js<number>(`document.querySelectorAll(".sb-projects .sb-more-button").length`)).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("with nothing saved it says so in one quiet line, and how, smaller", async () => {
    const { page, js } = await open("later-empty");
    try {
      expect(await js(`(() => {
        const p = document.querySelector(".sb-projects .sb-later-empty");
        const title = p.querySelector("span"), detail = p.querySelector("small");
        return [title.textContent, detail.textContent, parseFloat(getComputedStyle(title).fontSize) > parseFloat(getComputedStyle(detail).fontSize),
          p.querySelector(".empty-glyph").getBoundingClientRect().width, !!p.querySelector("button")];
      })()`)).toEqual(["Niente per dopo", "Dal menu ⋯ di una chat", true, 42, false]);
      expect(await js<number>(`document.querySelectorAll(".sb-empty").length`)).toBe(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a saved chat wears the bookmark as the first sign in Projects, Pinned and Activity, amber once its reminder has come", async () => {
    const t = await open("project-later");
    try {
      await t.showAll();
      const sign = (id: string) => t.js<{ first: string; due: boolean; color: string } | null>(`(() => { const row = document.querySelector('[data-chat="${id}"]').closest(".sb-chat"), fr = row.querySelector(":scope > .fr"), s = fr.querySelector(".fr-later"); return s ? { first: [...fr.querySelectorAll("[data-sign]")][0].dataset.sign, due: s.hasAttribute("data-due"), color: getComputedStyle(s).color } : null; })()`);
      expect(await sign("b-solo-pr")).toEqual({ first: "later", due: true, color: "rgba(252, 211, 77, 0.9)" });
      expect(await sign("b-solo")).toMatchObject({ first: "later", due: false });
      expect(await sign("b-fam-1")).toMatchObject({ first: "later", due: false });
      expect(await t.js<boolean>(`!!document.querySelector('.sb-pinned [data-chat="b-uno"]').closest(".sb-chat").querySelector(".fr-later")`)).toBe(true);
      expect(await sign("b-solo-lunga")).toBeNull();
    } finally {
      await t.page.close();
    }
    const a = await open("status-later");
    try {
      await a.showAll();
      expect(await a.js(`[...document.querySelector('[data-flip="d-1"] .sb-act-two').querySelectorAll("[data-sign]")].map((e) => e.dataset.sign + (e.hasAttribute("data-due") ? ":due" : ""))`)).toEqual(["project", "time", "later:due"]);
      expect(await a.js(`[...document.querySelector('[data-flip="i-4"] .sb-act-two').querySelectorAll("[data-sign]")].map((e) => e.dataset.sign)`)).toEqual(["project", "time", "later", "pull-request"]);
    } finally {
      await a.page.close();
    }
  }, 60_000);

  it("the bookmark is the first to give way when the title would be cut", async () => {
    const { page, js, showAll } = await open("project-later", 240);
    try {
      await showAll();
      const give = await js<string>(`document.querySelector('[data-chat="b-solo-pr"]').closest(".sb-chat").querySelector(":scope > .fr").dataset.give`);
      expect(give.split(" ")[0]).toBe("later");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("the menu: «Per dopo» right after «Fissa», «Ricordamelo ›» with the presets and «Scegli…»; on a saved chat «Togli da Per dopo» and «Nota…»", async () => {
    const t = await open("project-later");
    try {
      await t.showAll();
      await t.js(`document.querySelector('[data-chat="b-solo-lunga"]').closest(".sb-chat").querySelector(".cc-row-more").click()`);
      await t.wait(80);
      const [unsaved] = await t.js<string[][]>(items);
      expect(unsaved!.slice(0, 3)).toEqual(["Fissa", "Per dopo", "Ricordamelo"]);
      await t.js(click("Ricordamelo"));
      await t.wait(80);
      const sub = (await t.js<string[][]>(items))[1]!;
      expect(sub.at(-1)).toBe("Scegli…");
      expect(sub.at(-2)).toBe("|");
      // The presets as the shared logic gives them now, each with its time on the right.
      expect(sub.slice(0, -2).length).toBeGreaterThanOrEqual(3);
      for (const row of sub.slice(0, -2)) expect(row).toMatch(/^(Fra 1 ora|Fra 3 ore|Stamattina|Oggi pomeriggio|Stasera|Domani|Lunedì|Lunedì prossimo) · (\p{L}{3} )?\d{1,2}:\d{2}$/u);
      await t.js(click(sub[0]!.split(" · ")[0]!));
      await t.wait(80);
      expect(await t.js(`sidebarPage.applied.at(-1).type`)).toBe("chat.remind");
      expect(await t.js(`sidebarPage.arrangement().later.find((l) => l.id === "b-solo-lunga").until > Date.now()`)).toBe(true);
      await t.js(`document.querySelector('[data-chat="b-solo-lunga"]').closest(".sb-chat").querySelector(".cc-row-more").click()`);
      await t.wait(80);
      const [saved] = await t.js<string[][]>(items);
      expect(saved!.slice(0, 4)).toEqual(["Fissa", "Togli da Per dopo", "Ricordamelo", "Nota…"]);
      await t.js(click("Togli da Per dopo"));
      await t.wait(80);
      expect(await t.js(`sidebarPage.applied.at(-1)`)).toMatchObject({ type: "chat.later", id: "b-solo-lunga", later: false });
    } finally {
      await t.page.close();
    }
  }, 60_000);

  it("«Scegli…»: the app's dialog; a day that does not exist is said beside its field, which keeps the focus; Invio saves the time and the note; Esc closes", async () => {
    const t = await open("project-later");
    try {
      await t.showAll();
      await t.js(`document.querySelector('[data-chat="b-solo-lunga"]').closest(".sb-chat").querySelector(".cc-row-more").click()`);
      await t.wait(80);
      await t.js(click("Ricordamelo"));
      await t.wait(80);
      await t.js(click("Scegli…"));
      await t.wait(120);
      const form = await t.js<{ label: string; modal: string; focus: string; fields: string[] }>(`(() => { const d = document.querySelector('.cx-dialog[role="dialog"]'); return { label: d.getAttribute("aria-label"), modal: d.getAttribute("aria-modal"), focus: document.activeElement.placeholder, fields: [...d.querySelectorAll("label.cx-field > span")].map((s) => s.textContent) }; })()`);
      expect(form).toEqual({ label: "Ricordamelo", modal: "true", focus: "gg/mm", fields: ["Giorno", "Ora", "Nota"] });
      const type = async (text: string) => {
        await t.page.send("Input.insertText", { text });
      };
      const press = async (key: string, code: number) => {
        await t.page.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" ? { text: "\r" } : {}) });
        await t.page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
      };
      await t.js(`document.activeElement.select()`);
      await type("31/02");
      await press("Enter", 13);
      await t.wait(80);
      const wrong = await t.js<{ error: string; invalid: string | null; described: boolean; focus: string; open: boolean }>(`(() => { const day = document.querySelector('.cx-dialog input[placeholder="gg/mm"]'); const e = document.querySelector(".cx-field-error"); return { error: e?.textContent ?? "", invalid: day.getAttribute("aria-invalid"), described: day.getAttribute("aria-describedby") === e?.id && e.getAttribute("role") === "alert", focus: document.activeElement.placeholder, open: !!document.querySelector(".cx-dialog") }; })()`);
      expect(wrong).toEqual({ error: "Questo giorno non esiste", invalid: "true", described: true, focus: "gg/mm", open: true });
      expect(await t.js(`sidebarPage.applied.filter((o) => o.type === "chat.remind").length`)).toBe(0);
      // A day a few days on, its time, and a note.
      const day = await t.js<string>(`(() => { const d = new Date(Date.now() + 3 * 86400000); return String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0"); })()`);
      await t.js(`document.activeElement.select()`);
      await type(day);
      await t.js(`document.querySelector('.cx-dialog input[placeholder="hh:mm"]').focus(); document.activeElement.select()`);
      await type("18:30");
      await t.js(`document.querySelector('.cx-dialog input[placeholder="Perché la riprendi"]').focus()`);
      await type("Da rifare con calma");
      await press("Enter", 13);
      await t.wait(120);
      expect(await t.js<boolean>(`!!document.querySelector(".cx-dialog")`)).toBe(false);
      const saved = await t.js<{ until: number; note: string; hour: number; minute: number }>(`(() => { const l = sidebarPage.arrangement().later.find((l) => l.id === "b-solo-lunga"); const d = new Date(l.until); return { until: l.until, note: l.note, hour: d.getHours(), minute: d.getMinutes() }; })()`);
      expect(saved).toMatchObject({ note: "Da rifare con calma", hour: 18, minute: 30 });
      // «Nota…» opens with the note, Esc closes and changes nothing.
      await t.js(`document.querySelector('[data-chat="b-solo-lunga"]').closest(".sb-chat").querySelector(".cc-row-more").click()`);
      await t.wait(80);
      await t.js(click("Nota…"));
      await t.wait(120);
      expect(await t.js(`[document.querySelector('.cx-dialog').getAttribute("aria-label"), document.activeElement.value]`)).toEqual(["Nota", "Da rifare con calma"]);
      await press("Escape", 27);
      await t.wait(80);
      expect(await t.js<boolean>(`!!document.querySelector(".cx-dialog")`)).toBe(false);
      expect(await t.js(`sidebarPage.arrangement().later.find((l) => l.id === "b-solo-lunga").note`)).toBe("Da rifare con calma");
    } finally {
      await t.page.close();
    }
  }, 60_000);

  it("a reminder taken while its chat is in front keeps the row, without amber, until the person moves on and rests 350 ms", async () => {
    const { page, js, wait } = await open("later");
    try {
      await js(`sidebarPage.select("d-1")`);
      await wait(100);
      await js(`sidebarPage.take("d-1")`);
      await wait(100);
      expect(await js(`[sidebarPage.groupOf("d-1"), !!document.querySelector('[data-flip="d-1"] .sb-act-time.is-amber'), sidebarPage.arrangement().later.some((l) => l.id === "d-1")]`)).toEqual(["later:due", false, false]);
      await js(`sidebarPage.select("x-1")`);
      await wait(200);
      expect(await js(`sidebarPage.groupOf("d-1")`)).toBe("later:due");
      await wait(400);
      expect(await js(`sidebarPage.groupOf("d-1")`)).toBeNull();
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a core of the line before «Per dopo» (no `later` in its document, read and pushed): the sidebar draws, the switch counts none", async () => {
    const { page, js, wait } = await open("line");
    try {
      expect(await js<string>(`JSON.stringify([sidebarPage.arrangement().later, "later" in sidebarPage.arrangement().view])`)).toBe(`[[],false]`);
      expect(await js<number>(`document.querySelectorAll(".sb-act-row").length`)).toBeGreaterThan(5);
      expect(await js(`(() => { const b = document.querySelectorAll(".sb-view-switch button")[2]; return [b.querySelector(".sb-view-later-n"), b.querySelector(".sb-view-later-dot")]; })()`)).toEqual([null, null]);
      await js(`sidebarPage.push({ pinned: ["i-1"] })`);
      await wait(150);
      expect(await js<string>(`JSON.stringify([sidebarPage.arrangement().later, sidebarPage.arrangement().pinned])`)).toBe(`[[],["i-1"]]`);
      expect(await js<number>(`document.querySelectorAll('.sb-pinned [data-chat="i-1"]').length`)).toBe(1);
      // The third view still opens, empty.
      await js(`document.querySelectorAll(".sb-view-switch button")[2].click()`);
      await wait(400);
      expect(await js<string>(`document.querySelector(".sb-later-empty span").textContent`)).toBe("Niente per dopo");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a window on another Computer: two stops, no bookmark, no count, and its menus offer no «Per dopo»", async () => {
    const t = await open("remote");
    try {
      await t.showAll();
      expect(await t.js<number>(`document.querySelectorAll(".sb-view-switch button").length`)).toBe(2);
      expect(await t.js<number>(`document.querySelectorAll(".fr-later").length`)).toBe(0);
      await t.js(`document.querySelector('[data-chat="b-solo"]').closest(".sb-chat").querySelector(".cc-row-more").click()`);
      await t.wait(80);
      const [menu] = await t.js<string[][]>(items);
      expect(menu).not.toContain("Per dopo");
      expect(menu).not.toContain("Togli da Per dopo");
      expect(menu).not.toContain("Ricordamelo");
      await t.js(`document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
      // The swipe stops at Activity.
      const swipe = async (dx: number) => {
        await t.js(gesture(dx));
        await t.wait(400);
        return t.js<string>(view);
      };
      expect(await swipe(20)).toBe("status");
      expect(await swipe(20)).toBe("status");
    } finally {
      await t.page.close();
    }
  }, 60_000);

  it("empty: nothing saved says «Niente per dopo», filter or no filter; saved chats the filter leaves out, the filter's sentence", async () => {
    for (const [name, words] of [
      ["later-empty", ["Niente per dopo", "Dal menu ⋯ di una chat"]],
      ["later-empty-filtered", ["Niente per dopo", "Dal menu ⋯ di una chat"]],
      ["later-filtered", ["Nessuna chat corrisponde al filtro."]],
    ] as const) {
      const { page, js } = await open(name);
      try {
        expect(await js<string[]>(`[...document.querySelectorAll(".sb-projects .sb-later-empty > :is(span, small), .sb-projects > .sb-empty")].map((e) => e.textContent)`), name).toEqual(words);
        expect(await js<number>(`document.querySelectorAll(".sb-empty, .sb-later-empty").length`), name).toBe(1);
      } finally {
        await page.close();
      }
    }
  }, 120_000);

  it("a window on another Computer whose core shows «Per dopo»: the grouping under it, and nothing done there changes that core's view.later", async () => {
    const { page, js, wait } = await open("remote-later");
    try {
      expect(await js<string>(`JSON.stringify([sidebarPage.arrangement().view.later, document.querySelectorAll(".sb-view-switch button").length, document.querySelector('.sb-view-switch button[aria-pressed="true"]').textContent, !!document.querySelector('[data-group^="status:"]')])`)).toBe(`[true,2,"Activity",true]`);
      // To Projects by the switch, then back by the swipe: each op keeps the flag as it is.
      await js(`document.querySelectorAll(".sb-view-switch button")[0].click()`);
      await wait(400);
      await js(gesture(20));
      await wait(400);
      const ops = await js<{ type: string; view: { later?: boolean } }[]>(`sidebarPage.applied.filter((o) => o.type === "view.set")`);
      expect(ops.length).toBe(2);
      expect(ops.every((o) => o.view.later === true)).toBe(true);
      expect(await js<string>(`JSON.stringify([sidebarPage.arrangement().view.later, sidebarPage.arrangement().view.groupBy])`)).toBe(`[true,"status"]`);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("the third button reads «Per dopo» with «8 chat salvate, 2 promemoria arrivati»; the third view's rows are not each read «Per dopo»", async () => {
    const { page, js } = await open("later");
    try {
      const said = await js<{ name: string; description: string; inRows: number }>(`(() => {
        const b = document.querySelectorAll(".sb-view-switch button")[2];
        return { name: b.getAttribute("aria-label"), description: document.getElementById(b.getAttribute("aria-describedby")).textContent, inRows: [...document.querySelectorAll(".sb-projects [aria-label], .sb-projects [title]")].filter((e) => /Per dopo/.test(e.getAttribute("aria-label") ?? e.getAttribute("title") ?? "")).length };
      })()`);
      expect(said).toEqual({ name: "Per dopo", description: "8 chat salvate, 2 promemoria arrivati", inRows: 0 });
    } finally {
      await page.close();
    }
  }, 60_000);

  it("«Scegli…» on a chat archived meanwhile: refused in the core's words, beside the fields, and the form stays as written", async () => {
    const t = await open("project-later");
    try {
      await t.showAll();
      await t.js(`document.querySelector('[data-chat="b-solo-lunga"]').closest(".sb-chat").querySelector(".cc-row-more").click()`);
      await t.wait(80);
      await t.js(click("Ricordamelo"));
      await t.wait(80);
      await t.js(click("Scegli…"));
      await t.wait(150);
      // Archived from another window while the form is open.
      await t.js(`sidebarPage.push({ archived: [...sidebarPage.arrangement().archived, "b-solo-lunga"] })`);
      await t.wait(100);
      await t.js(`(() => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set; const note = document.querySelector('.cx-dialog input[placeholder="Perché la riprendi"]'); set.call(note, "Da rifare"); note.dispatchEvent(new Event("input", { bubbles: true })); note.form.requestSubmit(); })()`);
      await t.wait(150);
      expect(
        await t.js(`[!!document.querySelector(".cx-dialog"), document.querySelector(".cx-field-error")?.textContent, document.querySelector('.cx-dialog input[placeholder="Perché la riprendi"]')?.value, sidebarPage.applied.filter((o) => o.type === "chat.remind" || o.type === "chat.later.note").length]`),
      ).toEqual([true, "Questa chat è archiviata: ripristinala prima di salvarla per dopo.", "Da rifare", 0]);
    } finally {
      await t.page.close();
    }
  }, 60_000);

  it("folds a single Later group without changing the grouping underneath", async () => {
    const { page, js, wait } = await open("later-over-projects");
    try {
      expect(await js(`[...document.querySelectorAll(".sb-view-end svg")].map(e => e.dataset.icon)`)).toEqual(["filter", "search"]);
      const state = `[sidebarPage.arrangement().collapsed, sidebarPage.arrangement().collapsedGroups.slice().sort()]`;
      const toggle = `document.querySelector('[data-group="later:due"] .sb-act-head').click()`;
      await js(toggle);
      await wait(150);
      expect(await js(state)).toEqual([[], ["later:due", "status:inactive"]]);
      await js(toggle);
      await wait(150);
      expect(await js(state)).toEqual([[], ["status:inactive"]]);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a window on another Computer: «Organizza chat» checks the grouping it shows, and «Ripristina impostazioni predefinite» keeps that Computer's «Per dopo»", async () => {
    const { page, js, wait } = await open("remote-later");
    try {
      await js(`document.querySelector('.sb-view-end [aria-label="Organizza chat"]').click()`);
      await wait(100);
      const group = await js<string[]>(`(() => { const row = [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find((e) => e.querySelector(".cx-item-label")?.textContent === "Raggruppa per"); return [row.querySelector(".cx-item-shortcut")?.textContent ?? ""]; })()`);
      expect(group).toEqual(["Stato"]);
      await js(click("Ripristina impostazioni predefinite"));
      await wait(150);
      expect(await js(`JSON.stringify([sidebarPage.arrangement().view.later, sidebarPage.arrangement().view.groupBy, sidebarPage.applied.some((o) => o.type === "view.reset"), sidebarPage.applied.filter((o) => o.type === "view.set").every((o) => o.view.later === true)])`)).toBe(
        JSON.stringify([true, "project", false, true]),
      );
    } finally {
      await page.close();
    }
  }, 60_000);

  it("lines pasted into a note become one line, joined by a space", async () => {
    const t = await open("project-later");
    try {
      await t.showAll();
      await t.js(`document.querySelector('[data-chat="b-uno"]').closest(".sb-chat").querySelector(".cc-row-more").click()`);
      await t.wait(80);
      await t.js(click("Nota…"));
      await t.wait(150);
      await t.js(`(() => { const field = document.querySelector('.cx-dialog input'); field.select(); const data = new DataTransfer(); data.setData("text/plain", "riga uno\\r\\n  riga due\\nriga tre"); field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); })()`);
      await t.wait(80);
      expect(await t.js(`document.querySelector('.cx-dialog input').value`)).toBe("riga uno riga due riga tre");
    } finally {
      await t.page.close();
    }
  }, 60_000);
});
