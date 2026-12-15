import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type Plugin } from "esbuild";
import { expect, it } from "vitest";
import { drivePage, headless } from "../test/headless-chromium";

/**
 * Our Riepilogo stays put (2026-12-02, the owner's video; PR 5 of the tab engine, 2026-12-03).
 *
 * Before, the Riepilogo pinned in the column was drawn twice: by the composer's page, docked over
 * the column's corner (moving and narrowing the column, its own motion), and by the activity page
 * as the full view's popover. Usage, a swipe and the Panoramica cut the composer's copy and played
 * its entrance again. Now it has one home in every pose, the activity page (ActivitySurface.tsx),
 * which the shell places, moves and holds out of sight (apps/shell/src/panel/activity.rs); the
 * composer's page draws no Riepilogo at all.
 *
 * Held here under real React and a real page (the tests' headless Chromium), the page driven by
 * the contexts the shell sends:
 * - the Panoramica, Usage, a switch: the shell holds the card out of sight but keeps telling the
 *   same opening (`visible: false`): the card is not mounted again, and lands back as it was;
 * - another chat (an owner switch) is a new opening: the card is mounted afresh for that chat,
 *   and every height it reports names its own opening, never the one before (no data of the
 *   previous owner can stand for the new one);
 * - the card is as wide as the shell says (a narrow split column), Escape asks it closed for the
 *   opening shown;
 * - the composer's page draws no Riepilogo and no longer moves or narrows the column for one.
 */

const page = `
import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { ActivitySurface } from "./apps/renderer/src/surfaces/ActivitySurface";

const h = React.createElement;
window.__requests = [];
window.__mounts = { card: 0, cards: [] };
let root;
const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
function render() { flushSync(() => root.render(h(ActivitySurface))); }
window.__t = {
  async mount(context) {
    window.__stub.setContext(context);
    let host = document.getElementById("host");
    if (!host) { host = document.createElement("div"); host.id = "host"; document.body.appendChild(host); }
    root = createRoot(host);
    render();
    await frame(); await frame();
    return window.__t.look();
  },
  async tell(context) {
    window.__stub.setContext(context);
    render();
    await frame(); await frame();
    return window.__t.look();
  },
  look() {
    const pop = document.querySelector(".activity-popover");
    return {
      card: document.querySelector("[data-card]")?.getAttribute("data-card") ?? null,
      width: pop ? pop.style.width : null,
      mounts: window.__mounts.card,
      requests: window.__requests.slice(),
    };
  },
  escape() {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return window.__requests.slice();
  },
};
window.__ready = true;
`;

/** The page's world, stubbed: its shell bridge, its client, the card (ActivityPanel's), the rest inert. */
const stubs: Record<string, string> = {
  "./hooks": `
    import { Cell } from "@cadrega/client";
    let context = {};
    const conversations = new Cell([{ id: "chat-a", title: "A" }, { id: "chat-b", title: "B" }]);
    const client = { conversations, error: new Cell(null) };
    window.__stub = { setContext: (c) => { context = c; } };
    export const useSurfaceClient = () => client;
    export const useSurfaceContext = () => context;
    export const useSurfaceLook = () => {};
    export const scopeWorkspace = async () => {};
  `,
  "./bridge": `
    export const SURFACE = { surface: "activity" };
    export const shell = { request: async (r) => { window.__requests.push(r); } };
  `,
  "../ActivityPanel": `
    import React, { useEffect, useRef } from "react";
    export function ActivityCard({ conversation, cardRef }) {
      const mounted = useRef(false);
      useEffect(() => { if (!mounted.current) { mounted.current = true; window.__mounts.card++; window.__mounts.cards.push(conversation.id); } }, []);
      return React.createElement("section", { className: "activity-card", ref: cardRef, "data-card": conversation.id, style: { height: conversation.id === "chat-a" ? "220px" : "180px" } });
    }
  `,
  "../ui": `export const useCell = (cell) => cell.get(); export const useConversation = (source, id) => (id ? source.conversations.get().find((c) => c.id === id) : undefined);`,
  "../inWindow": `export const inOtherWindow = () => false;`,
  "./arming": `export const useArming = () => {};`,
  "./viewerInOverlay": `export const useViewerInOverlay = () => {};`,
  "../widgets/overlay": `export const useWidgetViewerInOverlay = () => {};`,
  "./computerPage": `export const useFollowedLanes = () => {}; export const useWindowLook = () => {};`,
};

function stubbing(): Plugin {
  return {
    name: "activity-page-stubs",
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (!args.importer.endsWith("ActivitySurface.tsx")) return undefined;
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
  const driven = await drivePage(file, { limitMs: 80_000 });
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

type Request = { action: string; height: number | null; opened?: number };
type Look = { card: string | null; width: string | null; mounts: number; requests: Request[] };

it("the composer's page draws no Riepilogo and no longer moves or narrows the column for one", () => {
  const composer = readFileSync(new URL("./ComposerSurface.tsx", import.meta.url), "utf8");
  expect(composer).not.toMatch(/import\s*\{[^}]*\bActivityPanel\b/);
  expect(composer).not.toContain("<ActivityPanel");
  expect(composer).not.toContain("activityShift");
  expect(composer).not.toContain("activityNarrow");
  expect(composer).toContain("over: [],");
  expect(composer).toContain("shift: 0,");
});

it.skipIf(!headless.binary)("a pinned Riepilogo stays put on its own page: held out of sight it keeps its card, another chat is a new opening, every height names its opening", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cadrega-riepilogo-steady-"));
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
    await writeFile(join(dir, "surfaces.css"), readFileSync(new URL("./surfaces.css", import.meta.url)));
    await writeFile(join(dir, "page.html"), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="surfaces.css"><body style="margin:0"><script src="page.js"></script>');
    tab = await devtools(join(dir, "page.html"));
    const { evaluate } = tab;
    const told = (conversation: string, opened: number, visible = true, width?: number) =>
      JSON.stringify({ visible, theme: "dark", summary: { conversation, opened, margin: 40, ...(width ? { width } : {}) } });

    // Pinned on chat A: the card, at Cadrega's width, its height for opening 1.
    const first = (await evaluate(`__t.mount(${told("chat-a", 1)})`)) as Look;
    expect(first.card).toBe("chat-a");
    expect(first.width).toBe("361px");
    expect(await evaluate('getComputedStyle(document.querySelector(".activity-card")).borderTopLeftRadius')).toBe("14px");
    expect(first.mounts).toBe(1);
    expect(first.requests.length).toBeGreaterThan(0);
    expect(first.requests.every((r) => r.opened === 1), "every report names its opening").toBe(true);
    expect(first.requests.at(-1)!.height).toBeGreaterThan(200);

    // The Panoramica, Usage, a switch crossing: held out of sight, the same opening told on.
    for (let i = 0; i < 3; i++) {
      const held = (await evaluate(`__t.tell(${told("chat-a", 1, false)})`)) as Look;
      expect(held.card, "kept drawn while held").toBe("chat-a");
      const back = (await evaluate(`__t.tell(${told("chat-a", 1, true)})`)) as Look;
      expect(back.card).toBe("chat-a");
      expect(back.mounts, "never mounted again: it lands back as it was").toBe(1);
    }

    // Another pinned chat: a new opening, the card mounted afresh for it.
    const switched = (await evaluate(`__t.tell(${told("chat-b", 2)})`)) as Look;
    expect(switched.card).toBe("chat-b");
    expect(switched.mounts).toBe(2);
    const afterSwitch = switched.requests.slice(first.requests.length);
    expect(afterSwitch.length).toBeGreaterThan(0);
    expect(afterSwitch.every((r) => r.opened === 2), "B's heights name B's opening only").toBe(true);
    expect(afterSwitch.at(-1)!.height).toBeLessThan(200);

    // A narrow split column: the card as wide as the shell says.
    const narrow = (await evaluate(`__t.tell(${told("chat-b", 3, true, 280)})`)) as Look;
    expect(narrow.width).toBe("280px");

    // Escape: closed, for the opening shown.
    const asked = (await evaluate("__t.escape()")) as Request[];
    expect(asked.at(-1)).toEqual({ action: "activity", height: null, opened: 3 });

    // Nothing told: nothing drawn.
    const none = (await evaluate(`__t.tell(${JSON.stringify({ visible: false, theme: "dark", summary: null })})`)) as Look;
    expect(none.card).toBe(null);
  } finally {
    await tab?.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
