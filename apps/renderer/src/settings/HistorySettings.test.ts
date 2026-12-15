import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import { factsThatFit, historySettingsStore, HistorySettingsPanel } from "./HistorySettings";
import { ModelSheet, indexSummary } from "./SemanticSettings";
import { bestSquarify, chatsTree, contentsTree, layoutBoxes, nearest, squarify, wrapFit } from "./historyTree";
import { decodeMosaic, layoutMosaic, litCells, reached, runAt, tally } from "./mosaicLayout";
import { downloadModel, showSecrets, turnOffHistory } from "./HistoryConfirm";
import { semanticEngine } from "@cadrega/contracts";
import { ChatMention } from "../ChatMention";
import { SettingsNavContext, type SettingsNav } from "./controls";
import { MODAL_SECTIONS, SEARCH } from "./sections";

// It imports a stylesheet, which only the renderer's build can load.
vi.mock("@numeric-text/react", () => ({ default: ({ value }: { value: string }) => value }));
const clientWith = (request: (command: any) => Promise<unknown>) =>
  new Client({ request, subscribe: () => () => {} } as any);

it("is on until the person turns it off, and says how attaching a chat goes past it", async () => {
  const saved: unknown[] = [];
  const client = clientWith(async (command) => {
    if (command.method === "history.settings.save") saved.push(command.settings);
    return { acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } };
  });
  const store = historySettingsStore(client);
  const html = () => renderToStaticMarkup(createElement(HistorySettingsPanel, { client }));
  expect(store.state.get().acrossChats).toBe(true);
  expect(html()).toContain("Gli agenti possono leggere le altre chat");
  expect(html()).toContain("Un Bot può avere una regola sua");
  await store.update({ acrossChats: false });
  expect(saved).toMatchObject([{ acrossChats: false, maskSecrets: true }]);
  expect(store.state.get().acrossChats).toBe(false);
  // Hiding secrets is on until the person turns it off, on its own.
  expect(html()).toContain("Nascondi i segreti agli agenti");
  await store.update({ maskSecrets: false });
  expect(saved.at(-1)).toMatchObject({ acrossChats: false, maskSecrets: false });
});
it("gives the setting back when it cannot be saved", async () => {
  const client = clientWith(async () => {
    throw new Error("disk full");
  });
  const store = historySettingsStore(client);
  await store.update({ acrossChats: false });
  expect(store.state.get().acrossChats).toBe(true);
  expect(client.error.get()).toContain("disk full");
});
it("shows an attached chat in the message's line: opens it once sent, takes it off a draft", () => {
  const chat = { id: "c1", title: "Preventivo ATLAS" };
  const sent = renderToStaticMarkup(createElement(ChatMention, { chat, onOpen: () => {} }));
  expect(sent).toContain("Apri la chat Preventivo ATLAS");
  expect(sent).toContain('class="chat-mention-title"');
  expect(sent).not.toContain("Togli la chat");
  const draft = renderToStaticMarkup(createElement(ChatMention, { chat, onRemove: () => {} }));
  expect(draft).toContain("Togli la chat Preventivo ATLAS");
  expect(draft).not.toContain("Apri la chat");
  expect(renderToStaticMarkup(createElement(ChatMention, { chat }))).not.toContain("<button");
});
it("shows every model with what it finds and costs, and its views of the chats, from the top", () => {
  const client = clientWith(async () => ({ acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } }));
  const html = renderToStaticMarkup(createElement(HistorySettingsPanel, { client }));
  // The section's name is in its hero, with the two switches everything else depends on.
  expect(html).toContain("<h1>Chat e memoria</h1>");
  expect(html).toContain('data-setting="history-on"');
  expect(html).toContain('data-setting="history-vector"');
  expect(html).toContain("Funziona con");
  expect(html).toContain("Cadrega History 3");
  expect(html).not.toContain("hs-both");
  for (const view of ["Mosaico", "Contenuto", "Chat", "Disco"]) expect(html).toContain(`>${view}</button>`);
  expect(html).toContain("is-banner hs-mhero");
  expect(html).toContain("--st-hero-h:364px");
  expect(html).toContain("in Vector");
  expect(html).toContain("solo parole");
  expect(html).toContain("Vector spento");
  expect(html).toContain('aria-live="polite"');
  expect(html).not.toContain("Ogni quadratino");
  for (const name of ["Bekko a8m", "Granite 97M", "E5 small", "Apple"]) expect(html).toContain(name);
  expect(html).toContain("Consigliato");
  expect(html).toContain("Trova 14 di 18 · 67%");
  expect(html).toContain("165 MB");
  expect(html).toContain('data-maker="Apple"');
  expect(html).toContain('data-maker="IBM"');
  expect(html).toContain('aria-label="Informazioni su Bekko a8m"');
  expect(html).toContain("Confronta i modelli");
  expect(html).not.toContain("Try it");
  expect(html).not.toContain("Visual C++");
  const base = { engine: "bekko-a8m", share: 0.5, indexed: 6000, engines: [] };
  expect(indexSummary({ ...base, phase: "indexing", pace: 120, memory: 340e6 }, 9e6)).toBe("Indexing in the background: 50%, 6,000 messages, 9 MB · 120 a second · 340 MB in use");
  expect(indexSummary({ ...base, phase: "indexing" }, 0)).toBe("Indexing in the background: 50%, 6,000 messages · goes on in a few minutes");
  expect(indexSummary({ ...base, phase: "ready", share: 1 }, 20e6)).toContain("Up to date");
  expect(indexSummary({ ...base, phase: "paused" }, 0)).toContain("Paused at 50%");
  expect(indexSummary({ ...base, phase: "failed", error: "no" }, 0)).toBe("no");
  expect(indexSummary({ ...base, engine: null, phase: "off" }, 0)).toContain("Off.");
});
it("lays out every box inside its parent, and leaves the copies out when asked", () => {
  const entry = (name: string, bytes: number, unique: number, children?: any[]) => ({ name, bytes, records: 1, uniqueBytes: unique, uniqueRecords: 1, ...(children ? { children } : {}) });
  const contents = {
    made: [entry("Tools", 900, 300, [entry("Shell", 700, 200), entry("Web", 200, 100)]), entry("Dialogue", 100, 100, [entry("You", 40, 40), entry("Agents", 60, 60)])],
    perChat: [
      { id: "a", title: "One", provider: "claude", project: "P", copied: false, bytes: 600, records: 2, tools: 500, subagents: 0, dialogue: 100, thinking: 0 },
      { id: "b", title: "Copy", provider: "codex", project: "P", copied: true, bytes: 400, records: 2, tools: 400, subagents: 0, dialogue: 0, thinking: 0 },
    ],
  } as any;
  const all = contentsTree(contents, { measure: "size", copies: true });
  expect(all.value).toBe(1000);
  expect(contentsTree(contents, { measure: "size", copies: false }).value).toBe(400);
  expect(all.children!.find((node) => node.name === "Dialogue")!.children!.every((node) => node.dialogue)).toBe(true);
  expect(all.children!.find((node) => node.name === "Tools")!.dialogue).toBe(false);
  const boxes = layoutBoxes(all, 300, 200);
  for (const box of boxes) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.w).toBeLessThanOrEqual(300.001);
    expect(box.y + box.h).toBeLessThanOrEqual(200.001);
  }
  const area = squarify(all.children!, { x: 0, y: 0, w: 300, h: 200 }).reduce((sum, r) => sum + r.w * r.h, 0);
  expect(area).toBeCloseTo(60000, 3);
  expect(chatsTree(contents, { measure: "size", copies: true }).children![0]!.children!.map((c) => c.name)).toEqual(["One", "Copy"]);
  expect(chatsTree(contents, { measure: "size", copies: false }).children![0]!.children!.map((c) => c.name)).toEqual(["One"]);
  const copy = chatsTree(contents, { measure: "size", copies: true }).children![0]!.children![1]!;
  expect(copy).toMatchObject({ copied: true, tint: "codex" });
});
it("places one tile per chat and lights its cells in the order the index reads them", () => {
  const chats = decodeMosaic([
    { id: "a", title: "A", project: "P", provider: "claude", steps: [5, 5, 10, 1, 1, 8] },
    { id: "b", title: "B", project: "P", provider: "codex", steps: [7, 2] },
    { id: "c", title: "C", project: "Q", provider: "codex", steps: [100] },
  ]);
  expect(chats[0]!.ords).toEqual([5, 10, 20, 21, 22, 30]);
  expect(chats[1]!.ords).toEqual([7, 9]);
  const layout = layoutMosaic(chats, 400, 200, 2);
  expect(layout.tiles.map((tile) => tile.chat?.id)).toEqual(["a", "b", "c"]);
  expect(layout.heads.map((head) => head.count)).toEqual([2, 1]);
  expect(layout.pitch).toBe(6);
  expect(layout.side).toBe(4);
  const a = layout.tiles[0]!.runs[0]!;
  expect(reached(a.chat.ords, 9)).toBe(1);
  expect(litCells(a, 9)).toBe(Math.round(a.to / 6));
  expect(litCells(a, 30)).toBe(a.to);
  // A chat is in Vector once its last message is; those without any stay with History.
  expect(tally(chats, 5, null)).toEqual({ vector: 0, history: 5 });
  expect(tally(chats, 5, 9)).toEqual({ vector: 1, history: 4 });
  expect(tally(chats, 5, 1000)).toEqual({ vector: 3, history: 2 });
});
it("covers the grid exactly with disjoint tiles and gaps, keeping the small chats in contiguous runs at the end", () => {
  const chats = decodeMosaic(
    Array.from({ length: 200 }, (_, i) => ({
      id: `c${i}`,
      title: `Chat ${i}`,
      project: "P",
      provider: "codex",
      steps: [(200 - i) * 1000, ...Array.from({ length: i < 10 ? 300 : 2 }, () => 1)],
    })),
  );
  const layout = layoutMosaic(chats, 794, 252, 1);
  expect(layout.pitch).toBe(3);
  expect(layout.side).toBe(2);
  expect(layout.tiles.length).toBeLessThanOrEqual(56);
  expect(layout.tiles[0]!.cy).toBe(7);
  expect(layout.tiles.at(-1)!.kind).toBe("group");
  const covered = new Set<number>();
  for (const tile of layout.tiles) {
    expect(tile.cw * tile.ch).toBeGreaterThanOrEqual(30);
    expect(tile.x + tile.w).toBeLessThanOrEqual(794);
    expect(tile.y + tile.h).toBeLessThanOrEqual(252);
    for (let x = tile.cx; x <= tile.cx + tile.cw; x++) for (let y = tile.cy; y <= tile.cy + tile.ch; y++) covered.add(y * 1000 + x);
  }
  const area = layout.tiles.reduce((sum, t) => sum + (t.cw + 1) * (t.ch + 1), 0);
  expect(covered.size).toBe(area);
  expect(area).toBe((Math.floor(794 / 3) + 1) * (252 / 3 - 7 + 1));
  const group = layout.tiles.at(-1)!;
  const runs = group.runs;
  expect(runs.map((r) => r.chat.id)).toEqual(
    chats
      .slice(layout.tiles.length - 1)
      .reverse()
      .map((c) => c.id),
  );
  expect(runs[0]!.from).toBe(0);
  expect(runs.at(-1)!.to).toBe(group.cw * group.ch);
  expect(runs.every((run, i) => run.to > run.from && (!i || run.from === runs[i - 1]!.to))).toBe(true);
  expect(runAt(group, 3, group.x, group.y)).toBe(runs[0]!.chat);
  expect(litCells(runs[0]!, 1003)).toBe(runs[0]!.to);
  expect(litCells(runs[1]!, 1003)).toBe(0);
  const inside = layoutMosaic(chats, 794, 252, 2, "P");
  expect(inside.tiles[0]!.cy).toBe(0);
  expect(inside.tiles.length).toBeLessThanOrEqual(120);
});
it("fits names as whole words, finds room for project headings and drops facts by priority", () => {
  const width = (s: string) => s.length * 6;
  expect(wrapFit("Una bella chat", 54, 2, width)).toEqual(["Una bella", "chat"]);
  expect(wrapFit("Ininterrottamente", 50, 2, width)).toBeNull();
  expect(wrapFit("Uno due tre", 20, 2, width)).toBeNull();
  const nodes = [50, 20, 12, 10, 8].map((value, i) => ({ value, need: i === 4 ? 95 : 35 }));
  const boxes = bestSquarify(nodes, { x: 0, y: 0, w: 400, h: 180 }, (b) => (b.w >= b.node.need ? 0 : 1));
  expect(boxes.every((b) => b.w >= b.node.need)).toBe(true);
  expect(
    factsThatFit(
      [
        { width: 70, drop: 2 },
        { width: 56, drop: 0 },
        { width: 55, drop: 1 },
        { width: 30, drop: 3 },
      ],
      125,
      10,
    ),
  ).toEqual([false, true, true, false]);
  expect(
    nearest(
      [
        { x: 0, y: 0, w: 10, h: 10 },
        { x: 20, y: 80, w: 10, h: 10 },
        { x: 50, y: 0, w: 10, h: 10 },
      ],
      0,
      "ArrowRight",
    ),
  ).toBe(2);
});
it("keeps the rest last and shows the actual chat names before opening their pieces", () => {
  const contents = {
    perChat: Array.from({ length: 120 }, (_, i) => ({
      id: `c${i}`,
      title: "Stesso titolo",
      project: "P",
      provider: "codex",
      bytes: 100,
      records: 2,
      tools: 50,
      dialogue: 50,
    })),
  } as any;
  const project = chatsTree(contents, { measure: "size", copies: true }).children![0]!;
  expect(project.children!.at(-1)).toMatchObject({ name: "Altre 64 chat", last: true });
  const boxes = layoutBoxes(project, 794, 252, { leavesInside: true });
  expect(boxes.at(-1)!.node.last).toBe(true);
  expect(boxes.every((b) => !b.holds && b.node === b.top)).toBe(true);
  expect(new Set(boxes.map((b) => b.node.id)).size).toBe(57);
  expect(layoutBoxes(boxes[0]!.node, 794, 252)).toHaveLength(2);
});
it("asks twice before History goes off, and says what will and will not happen", () => {
  const off = turnOffHistory(() => {});
  expect(off.steps).toHaveLength(2);
  expect(off.danger).toBe(true);
  expect(off.keep).toBe("Keep History On");
  const first = renderToStaticMarkup(createElement("div", null, off.steps[0]!.body));
  expect(first).toContain("not even the one it is working in");
  expect(first).toContain("nothing is deleted");
  expect(off.steps[0]!.confirm).toBe("Continue");
  expect(off.steps[1]!.confirm).toBe("Turn Off History");
  // It says what it does not do, too: this is not a lock on the files.
  expect(off.steps[1]!.body).toContain("not your files");
  // Showing secrets asks once; a download says how much and where it stays.
  expect(showSecrets(() => {}).steps).toHaveLength(1);
  const bekko = semanticEngine("bekko-a8m")!;
  const download = renderToStaticMarkup(createElement("div", null, downloadModel(bekko, semanticEngine("apple"), () => {}).steps[0]!.body));
  expect(download).toContain("165 MB");
  expect(download).toContain("None of your chats leave it");
  expect(download).toContain("Apple stays on this computer");
});
it("with History off says so, and turns off what depends on it", () => {
  const client = clientWith(async () => ({ enabled: false, acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } }));
  historySettingsStore(client).state.set({ enabled: false, acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } });
  const html = renderToStaticMarkup(createElement(HistorySettingsPanel, { client }));
  expect(html).toContain("La Cronologia è spenta");
  expect(html).toContain("Accendi la Cronologia");
  expect(html).toContain("Richiede la Cronologia.");
  expect(html).not.toContain("hs-legend");
  // The models are still there to read, none of them chosen or to choose.
  expect(html).toContain('class="hs-picker is-off"');
  expect(html).not.toContain('data-chosen="true"');
});
it("is one panel for the whole section: each tab draws the rows the search sends there, and «Importa chat» takes its place", () => {
  const client = clientWith(async () => ({ acrossChats: true, maskSecrets: true, semantic: { engine: null, paused: false } }));
  const def = MODAL_SECTIONS.find((s) => s.id === "history")!;
  const asked: (string | null)[] = [];
  const at = (activeTab: string, subView: string | null = null) => {
    const nav: SettingsNav = {
      section: "history",
      sectionLabel: def.label,
      tabs: def.tabs,
      activeTab,
      setActiveTab: () => {},
      subView,
      setSubView: (view) => void asked.push(view),
      navigate: () => {},
      openWalletScreen: () => {},
      closeSettings: () => {},
      scroller: () => null,
      claimTabs: () => () => {},
    };
    return renderToStaticMarkup(createElement(SettingsNavContext.Provider, { value: nav }, createElement(HistorySettingsPanel, { client })));
  };
  const pages = { memoria: at("memoria"), titoli: at("titoli"), archivio: at("archivio") };
  // The hero and the tabs stay as the tab changes; a tab's rows are only on it.
  for (const html of Object.values(pages)) {
    expect(html).toContain("<h1>Chat e memoria</h1>");
    for (const tab of ["Memoria", "Titoli e trascrizione", "Archivio"]) expect(html).toContain(tab);
  }
  const rows = SEARCH.filter((entry) => entry.at.section === "history" && !entry.at.subView);
  expect(rows.map((entry) => entry.id).sort()).toEqual(["across-chats", "across-chats", "archived-chats", "auto-titles", "history-on", "history-vector", "mask-secrets", "title-writer", "transcript-view"]);
  for (const entry of rows) {
    // The two switches are in the hero, in sight on every tab.
    const everywhere = entry.id === "history-on" || entry.id === "history-vector";
    for (const [tab, html] of Object.entries(pages)) expect(html.includes(`data-setting="${entry.id}"`), `${entry.id} on ${tab}`).toBe(everywhere || tab === entry.at.tab);
  }
  expect(pages.titoli).toContain("Titoli automatici");
  expect(pages.titoli).toContain("Vista della trascrizione");
  for (const view of ["Compatta", "Ragionamento", "Dettagliata"]) expect(pages.titoli).toContain(view);
  expect(pages.archivio).toContain("Importa chat");
  expect(pages.archivio).toContain("Nessuna chat archiviata.");
  // The view: no hero and no tabs, «‹ Chat e memoria / Importa chat» over what is loading.
  const view = at("archivio", "import");
  expect(view).not.toContain("st-mhero");
  expect(view).not.toContain('role="tablist"');
  expect(view).toContain('class="st-sub-back"');
  expect(view).toContain("Chat e memoria");
  expect(view).toContain('<h2 class="st-sub-title">Importa chat</h2>');
});
it("says in a model's sheet what it is, how it did and what it needs", () => {
  const props = { status: null, paused: false, onClose: () => {}, onChoose: () => {}, onAsk: () => {}, onBenchmark: async () => {}, onRebuild: () => {}, onForget: () => {} };
  const bekko = renderToStaticMarkup(createElement(ModelSheet, { ...props, engine: semanticEngine("bekko-a8m")!, inUse: false }));
  expect(bekko).toContain("The fastest to read your chats");
  expect(bekko).toContain("14 of 18");
  expect(bekko).toContain("67%");
  expect(bekko).toContain("The work of one author");
  expect(bekko).toContain("Apple Silicon only");
  expect(bekko).toContain("Visual C++");
  expect(bekko).toContain("Not tried yet");
  expect(bekko).toContain("≈ 7 min on an M1");
  expect(bekko).toContain("Download");
  const apple = renderToStaticMarkup(createElement(ModelSheet, { ...props, engine: semanticEngine("apple")!, inUse: true }));
  expect(apple).toContain("Not on Windows or Linux");
  expect(apple).toContain("Read Again");
  expect(apple).toContain("Measure on My Chats");
  expect(apple).not.toContain("Visual C++");
});
