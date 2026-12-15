import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import { appearanceSchema } from "@cadrega/contracts";
import { followPairedComputers, walkWords } from "./movesetWords";
import { firstTab, modalSection } from "./sections";

// The page asks the bridge whether it is a surface of the native shell, and the store for the look.
const shell = vi.hoisted(() => ({ surface: { surface: "settings" } as object | null }));
vi.mock("../surfaces/bridge", () => ({
  get SURFACE() {
    return shell.surface;
  },
}));
vi.mock("../surfaces/context", () => ({ surfaceContext: new Cell({ visible: true }) }));
const appearance = new Cell(appearanceSchema.parse({}));
vi.mock("../appearance", () => ({ appearanceStore: () => ({ state: appearance, update: vi.fn() }) }));

const { SettingsNavContext } = await import("./controls");
const { MovesetSettings } = await import("./MovesetSettings");

/** The section as the modal mounts it, on a tab; drawn with none said, the page falls back on its own first. */
function page(tab = "") {
  const def = modalSection("moveset");
  const nav = {
    section: "moveset",
    sectionLabel: def.label,
    tabs: def.tabs,
    activeTab: tab,
    setActiveTab: () => {},
    subView: null,
    setSubView: () => {},
    navigate: () => {},
    openWalletScreen: () => {},
    closeSettings: () => {},
    scroller: () => null,
    claimTabs: () => () => {},
  };
  return renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav }, createElement(MovesetSettings, { client: {} as Client })));
}
const rows = (markup: string) => [...markup.matchAll(/data-setting="([^"]+)"/g)].map(([, id]) => id);
const groups = (markup: string) => [...markup.matchAll(/<h2>(.*?)<\/h2>/g)].map(([, title]) => title);

// Settings' Round 2, §5: no hero, the page's head and its tabs; Gesti first, with the three gestures.
it("opens on the gestures under a plain head, the three of them each beside its drawing", () => {
  expect(firstTab("moveset")).toBe("gesti");
  const gesti = page(firstTab("moveset"));
  expect(gesti).not.toContain("st-mhero");
  expect(gesti).toContain('<header class="st-page-head" data-st-title=""><div class="st-page-copy"><h1>Gesti e Panoramica</h1><p>I gesti tra le chat, e quanto restano vive nella Panoramica.</p></div></header>');
  // The tabs right under the head, in the modal's order, the first in front.
  expect([...gesti.matchAll(/role="tab" data-tab="([^"]+)" aria-selected="(true|false)"/g)].map(([, id, on]) => `${id}:${on}`)).toEqual(["gesti:true", "panoramica:false"]);
  expect(groups(gesti)).toEqual(["Aprire la Panoramica", "Muoversi tra le chat"]);
  // «Su e giù nella Panoramica» is a gesture: it is here, after the walk, not on the Panoramica's tab.
  expect(rows(gesti)).toEqual(["double-command", "moveset-walk", "panoramica-spaces"]);
  expect(gesti.match(/class="st-row pq-move"/g)).toHaveLength(3);
  expect(gesti.match(/class="pq-ill/g)).toHaveLength(3);
  expect(gesti).toContain("Sempre attivo");
  // Nothing of the Panoramica's quality on this tab.
  expect(gesti).not.toContain("pq-shot");
  // With no tab said the page draws the gestures too.
  expect(rows(page())).toEqual(rows(gesti));
});

it("shows the Panoramica's quality on its second tab: the preview, the five tiles, the sentence, the numbers", () => {
  const panoramica = page("panoramica");
  expect(panoramica).not.toContain("st-mhero");
  expect(groups(panoramica)).toEqual(["Chat al lavoro", "Numeri a mano"]);
  expect(rows(panoramica)).toEqual(["panoramica-quality", "panoramica-live", "panoramica-rate", "panoramica-budget"]);
  // In this order, and none of the three inside a card: the preview is its own well.
  const [shot, presets, says, card] = ['class="pq-shot"', 'class="pq-presets', 'class="pq-says"', 'class="st-card"'].map((part) => panoramica.indexOf(part));
  expect(shot).toBeGreaterThan(0);
  expect(presets).toBeGreaterThan(shot!);
  expect(says).toBeGreaterThan(presets!);
  expect(card).toBeGreaterThan(says!);
  // Max on first run: all six alive, the last tile lit.
  expect(panoramica.match(/class="pq-w is-side" data-alive="true"/g)).toHaveLength(6);
  expect(panoramica).toMatch(/aria-checked="true" aria-label="Max: 16 vive · 30 al secondo"/);
  // What the old hero had is gone: no picker of how many write, no gesture's drawing here.
  expect(panoramica).not.toContain("Scrivono insieme");
  expect(panoramica).not.toContain("pq-ill");
});

it("keeps what is the native shell's out of the web build", () => {
  shell.surface = null;
  try {
    const gesti = page("gesti");
    expect(rows(gesti)).toEqual(["double-command"]);
    expect(groups(gesti)).toEqual(["Aprire la Panoramica"]);
    const panoramica = page("panoramica");
    expect(rows(panoramica)).toEqual([]);
    expect(panoramica).toContain("La qualità della Panoramica si sceglie nell&#x27;app Cadrega per Mac.");
    expect(panoramica).not.toContain("pq-shot");
  } finally {
    shell.surface = { surface: "settings" };
  }
});

// Astra's third reading (review-tests/guscio-third.test.ts): with no other Computer in this window
// the walk is named as on the main line; with one, it says it walks this Mac's chats alone.
it("the active walk keeps the main line's words unless other Computers' chats are in the window", () => {
  expect(walkWords(false)).toEqual({
    active: "Active only",
    description: "Left and right, and ⌃⌘← ⌃⌘→, walk only the active chats: Richiede input, In corso, Completate and the Bots at work, as before.",
  });
  expect(walkWords(true)).toEqual({
    active: "Attive su questo Mac",
    description: "Left and right, and ⌃⌘← ⌃⌘→, walk only this Mac's active chats: Richiede input, In corso, Completate and the Bots at work, as before. Your other Computers' chats are walked only with Sidebar.",
  });
});

// Astra's fourth reading (review-tests/guscio-fourth.test.ts): the page asks the window one value,
// whether it lists paired Computers, and follows its changes; nothing of the Computers' view.
it("the words follow one value of the window, its changes included, and ask nothing of the Computers' view", async () => {
  let push: ((paired: boolean) => void) | undefined;
  const bridge = {
    pairedComputers: vi.fn(async () => true),
    onPairedComputers: vi.fn((listener: (paired: boolean) => void) => ((push = listener), () => (push = undefined))),
  };
  const view = vi.fn();
  const seen: boolean[] = [];
  const stop = followPairedComputers(Object.assign(bridge, { view }), (paired) => seen.push(paired));
  await new Promise((done) => setTimeout(done, 0));
  // The last pairing forgotten with the page open: the main line's words again.
  push?.(false);
  expect(seen).toEqual([true, false]);
  expect(view).not.toHaveBeenCalled();
  stop();
  expect(push).toBeUndefined();
  // A window with no such bridge (a web build): nothing asked, the main line's words.
  const none: boolean[] = [];
  followPairedComputers(undefined, (paired) => none.push(paired))();
  expect(none).toEqual([]);
  // A change heard before the first answer stands: the answer is older.
  let early: ((paired: boolean) => void) | undefined;
  const late: boolean[] = [];
  let answer!: (paired: boolean) => void;
  followPairedComputers({ pairedComputers: () => new Promise<boolean>((done) => (answer = done)), onPairedComputers: (listener) => ((early = listener), () => {}) }, (paired) => late.push(paired));
  early?.(false);
  answer(true);
  await new Promise((done) => setTimeout(done, 0));
  expect(late).toEqual([false]);
});
