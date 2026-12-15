import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComputerSettingsPanel, ProjectsGroup, projectsShown, unavailableOn } from "./ComputerSettings";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { machineMenuItems } from "../ContextBar";
import { accessSay, tileFacts, versionSay } from "./computersWords";
import { computersFake, fakeComputers } from "./computersFake";
import { clearComputersOverride, setComputersOverride } from "./computersScene";
import { createComputersStore } from "./computersStore";
import { computerRow, machineLabel, openComputer, remoteComputer, remoteNote, showMachineChip, whereRows } from "./workWhere";
import { unifiedStore } from "../unifiedWindow";
import type { UnifiedBridge, UnifiedSnapshot, UnifiedTarget } from "../../../../packages/contracts/src/unified-window";

/**
 * «Lavora in» (the context bar's machine chip): its rows from the contract's states, the action
 * through «Apri»'s door, the chip in a window on another Computer, and the words while a look runs.
 */
const NOW = new Date(2026, 10, 19, 10, 0).getTime();
const byId = (id: string) => fakeComputers(NOW).find((c) => c.id === id)!;
afterEach(() => clearComputersOverride());

describe("a Computer's row: its state in the menu's words, the reason when it cannot open", () => {
  it("maps every state Settings › Computer draws", () => {
    const rows = Object.fromEntries(fakeComputers(NOW).map((c) => [c.id, computerRow(c)]));
    expect(rows.studio).toMatchObject({ label: "Studio", detail: "finestra aperta", disabled: false, tip: "Porta in primo piano la finestra di Studio" });
    expect(rows.casa).toMatchObject({ detail: "stessa rete", disabled: false, tip: "Apre Casa in una finestra sua: questa chat resta qui" });
    expect(rows.officina).toMatchObject({ detail: "si collega…", disabled: false });
    expect(rows.magazzino).toMatchObject({ detail: "non ancora controllato", disabled: false });
    // Listed with the reason, never hidden.
    expect(rows.nuvola).toMatchObject({ detail: "non raggiungibile", disabled: true, tip: "Nuvola ora non è raggiungibile." });
    expect(rows.cantina).toMatchObject({ detail: "non raggiungibile", disabled: true });
    expect(rows.soffitta).toMatchObject({ detail: "un altro protocollo", disabled: true, tip: "Si apre quando le due versioni coincidono." });
    expect(rows.ufficio).toMatchObject({ detail: "ti ha rimosso", disabled: true, tip: "Ufficio ti ha rimosso: serve un nuovo abbinamento." });
  });
  it("this Mac first, checked, then each paired Computer as Settings lists them", () => {
    const fake = computersFake({ now: NOW, scene: { computers: ["casa", "nuvola"] } });
    const rows = whereRows(fake.state, null);
    expect(rows.map((r) => [r.label, r.detail, r.checked, r.disabled])).toEqual([
      ["Portatile", "questo Mac", true, false],
      ["Casa", "stessa rete", false, false],
      ["Nuvola", "non raggiungibile", false, true],
    ]);
  });
  it("in a window on another Computer: that Computer alone, named, and no door to others nor to Settings", () => {
    expect(whereRows(null, "Mac mini")).toEqual([expect.objectContaining({ label: "Mac mini", detail: "questa finestra", checked: true })]);
    const items = machineMenuItems({ view: null, remote: "Mac mini", onOpen: () => {}, onSettings: () => {}, close: () => {} });
    const labels = items.map((i) => ("label" in i ? i.label : i.kind));
    expect(labels).toEqual(["Lavora in", "Mac mini", "separator", "Nuovo worktree locale", "Cloud", "separator", "Utilizzo residuo"]);
  });
});

describe("the menu", () => {
  it("lists the Computers above the three entries still to come, and ends with Settings › Computer", () => {
    const fake = computersFake({ now: NOW, scene: { computers: ["casa", "nuvola"] } });
    const items = machineMenuItems({ view: fake.state, remote: null, onOpen: () => {}, onSettings: () => {}, close: () => {} });
    const labels = items.map((i) => ("label" in i ? `${i.label}${"disabled" in i && i.disabled ? " (spento)" : ""}` : i.kind));
    expect(labels).toEqual(["Lavora in", "Portatile", "Casa", "Nuvola (spento)", "separator", "Nuovo worktree locale (spento)", "Cloud (spento)", "separator", "Utilizzo residuo (spento)", "separator", "Computer abbinati…"]);
  });
  it("choosing a Computer goes through «Apri»'s door: the store's open, the helper's computers.open", async () => {
    const fake = computersFake({ now: NOW, scene: { computers: ["casa", "nuvola"] } });
    const store = createComputersStore(fake);
    await store.load();
    const items = machineMenuItems({ view: store.state.get().view, remote: null, onOpen: (id) => void store.open(id), close: () => {} });
    const casa = items.find((i) => "label" in i && i.label === "Casa") as { onSelect: () => void };
    casa.onSelect();
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.calls).toEqual(["open:casa"]);
    // The bar's menu calls exactly that, through the one door (`openComputer`): the store
    // Settings › Computer reads, its «Apri».
    const bar = readFileSync(fileURLToPath(new URL("../ContextBar.tsx", import.meta.url)), "utf8");
    expect(bar).toMatch(/openComputer\(\(computer\) => store\.open\(computer\), id, intent\)/);
    expect(bar).toMatch(/computersStore\(helper\)/);
  });
  it("the door takes a Computer and, later, an intent; it passes nothing of the intent yet", async () => {
    const opened: unknown[][] = [];
    await openComputer(async (...args) => void opened.push(args), "casa", { repository: "/Users/x/progetto", branch: "main" });
    expect(opened).toEqual([["casa"]]);
  });
});

describe("the chip", () => {
  it("says «Locale» on this Mac and the Computer's name in a window on one, never «Locale» there", () => {
    expect(remoteComputer()).toBeNull();
    expect(machineLabel(remoteComputer())).toBe("Locale");
    setComputersOverride(null, { remote: "Mac mini" });
    expect(remoteComputer()).toBe("Mac mini");
    expect(machineLabel(remoteComputer())).toBe("Mac mini");
  });
  it("is drawn at the start of a chat, with no project, when there is somewhere else to work", () => {
    const none = computersFake({ now: NOW, scene: { computers: false } }).state;
    const two = computersFake({ now: NOW, scene: { computers: ["casa", "nuvola"] } }).state;
    expect(showMachineChip(false, none, null)).toBe(false);
    expect(showMachineChip(true, none, null)).toBe(true);
    expect(showMachineChip(false, two, null)).toBe(true);
    expect(showMachineChip(false, null, "Mac mini")).toBe(true);
  });
});

describe("F2: right after a pairing, a look runs and its words are not a failure", () => {
  it("while the look runs: «si collega…», no «non ancora confermato» line, the version «si controlla…»", () => {
    // A Computer just paired here: nothing known of its access nor its protocol yet.
    const fresh = { ...byId("magazzino"), status: { ...byId("magazzino").status, access: { state: "unknown" as const } } };
    const looking = { ...fresh, status: { ...fresh.status, reach: { state: "connecting" as const } } };
    expect(tileFacts(looking, NOW)).toEqual([{ key: "reach", label: "Raggiungibile", text: "si collega…" }]);
    expect(accessSay(looking.status)).toBe("si controlla…");
    expect(versionSay(looking.status)).toMatch(/^si controlla… · qui /);
    // Not looking: said as before.
    expect(accessSay(fresh.status)).toBe("non ancora confermato");
  });
});

describe("F4(a): a window on another Computer says where it is and what can be done there", () => {
  it("with no project there, and with some", () => {
    expect(remoteNote("Mac mini", 0)).toBe(
      "Questa finestra lavora su Mac mini, che non ha ancora progetti. Puoi iniziare una chat senza progetto («Lavora senza progetto»); i progetti si aggiungono su Mac mini, nella sua finestra di Cadrega.",
    );
    expect(remoteNote("Mac mini", 2)).toBe("Questa finestra lavora su Mac mini: le chat girano là, nei suoi progetti. I progetti si aggiungono su Mac mini, nella sua finestra di Cadrega.");
  });
});

describe("N3: Settings › Computer in a window on another Computer", () => {
  it("says where pairings are managed, and draws nothing that acts (no helper there; computer.admin refuses anyway)", () => {
    setComputersOverride(null, { remote: "Mac mini" });
    const html = renderToStaticMarkup(createElement(ComputerSettingsPanel, {}));
    expect(html).toContain(unavailableOn("Mac mini").replace(/'/g, "&#x27;"));
    expect(html).not.toMatch(/<button|<input|role="switch"/);
  });
});

describe("«Progetti per gli altri computer» (step 2): on this Mac's page only", () => {
  it("hidden in this install: this Mac's own page draws none of it (it comes back with steps 3 and 4)", async () => {
    expect(projectsShown()).toBe(false);
    const store = createComputersStore(computersFake({ now: NOW }));
    await store.load();
    expect(store.state.get().view!.projects).toBeDefined();
    const html = renderToStaticMarkup(createElement(ComputerSettingsPanel, { store, now: NOW }));
    expect(html).toContain("Chi può entrare");
    for (const words of ["Progetti per gli altri computer", "Cartella dei cloni", "clonare qui da GitHub", "Adotta"]) expect(html, words).not.toContain(words);
  });
  it("the group itself draws the destination, the clone authorisation and adoption", async () => {
    const store = createComputersStore(computersFake({ now: NOW }));
    await store.load();
    const html = renderToStaticMarkup(createElement(ProjectsGroup, { offer: store.state.get().view!.projects!, store, busy: false }));
    for (const words of ["Progetti per gli altri computer", "Cartella dei cloni", "Gli altri computer possono clonare qui da GitHub", "Adotta un progetto per gli altri computer", "Adotta…", "(predefinita)"]) expect(html, words).toContain(words);
  });
  it("draws none of it in a window on another Computer", () => {
    setComputersOverride(null, { remote: "Mac mini" });
    const html = renderToStaticMarkup(createElement(ComputerSettingsPanel, {}));
    for (const words of ["Cartella dei cloni", "clonare qui da GitHub", "Adotta"]) expect(html, words).not.toContain(words);
  });
});

describe("Wave 10: «Lavora in» in the standalone one window (Windows and Linux)", () => {
  const saved = (globalThis as { window?: unknown }).window;
  afterEach(() => {
    (globalThis as { window?: unknown }).window = saved;
  });
  /** The one window's host page, its snapshot listing `casa` (readable) and `nuvola` (not). */
  const oneWindow = (enabled = true) => {
    const selected: UnifiedTarget[] = [];
    const snap = {
      enabled,
      active: { kind: "here" },
      overlayHidden: false,
      computers: [
        { pin: "casa", name: "Casa", readable: true },
        { pin: "nuvola", name: "Nuvola", readable: false },
      ],
    } as unknown as UnifiedSnapshot;
    const bridge = {
      snapshot: async () => snap,
      subscribe: () => () => {},
      select: async (target: UnifiedTarget) => (selected.push(target), snap),
      setBounds() {},
      setOverlay() {},
      closeView: async () => {},
      openInNewWindow: async () => {},
      refresh: async () => {},
    } as UnifiedBridge;
    (globalThis as { window?: unknown }).window = { cadregaDesktop: { unified: bridge } };
    unifiedStore()!.set(snap);
    return selected;
  };
  it("a paired Computer it lists is shown in this same window (`unified.select`), never a second one", async () => {
    const selected = oneWindow();
    const opened: unknown[][] = [];
    await openComputer(async (...args) => void opened.push(args), "casa", { repository: "/Users/x/progetto", branch: "main" });
    expect(selected).toEqual([{ kind: "computer", pin: "casa" }]);
    expect(opened).toEqual([]);
  });
  it("one it cannot show, or a window that is not the one window, goes by «Apri»'s door as before", async () => {
    const selected = oneWindow();
    const opened: unknown[][] = [];
    await openComputer(async (...args) => void opened.push(args), "nuvola");
    expect(opened).toEqual([["nuvola"]]);
    oneWindow(false);
    await openComputer(async (...args) => void opened.push(args), "casa");
    expect(opened).toEqual([["nuvola"], ["casa"]]);
    expect(selected).toEqual([]);
  });
  it("the rows say so: «Mostra … in questa finestra»; the same rows, words and door without it", () => {
    oneWindow();
    const fake = computersFake({ now: NOW, scene: { computers: ["casa", "nuvola"] } });
    const rows = whereRows(fake.state, null);
    expect(rows.find((r) => r.label === "Casa")!.tip).toBe("Mostra Casa in questa finestra: questa chat resta qui");
    // A Computer that cannot be opened keeps its reason.
    expect(rows.find((r) => r.label === "Nuvola")).toMatchObject({ disabled: true, tip: "Nuvola ora non è raggiungibile." });
    (globalThis as { window?: unknown }).window = saved;
    expect(whereRows(fake.state, null).find((r) => r.label === "Casa")!.tip).toBe("Apre Casa in una finestra sua: questa chat resta qui");
    expect(computerRow(byId("casa"))).toEqual(computerRow(byId("casa"), false));
  });
});
