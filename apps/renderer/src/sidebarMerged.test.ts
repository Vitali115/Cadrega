import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { sidebarStateOf, type CatalogRow, type Conversation } from "@cadrega/contracts";
import { unifiedSnapshotSchema, type UnifiedComputerSnapshot, type UnifiedSnapshot } from "../../../packages/contracts/src/unified-window";
import {
  computerReach,
  folderKey,
  hereKey,
  keyText,
  localId,
  localOp,
  MERGED_OFF,
  mergedBots,
  mergedSidebar,
  pairedKey,
  passesFilter,
  recentsKey,
  remoteBots,
  remoteChats,
  sameKey,
  viewWords,
} from "./mergedSidebar";
import { ComputerHead, computerMenu, MergedComputers, mergedActions, remoteRowMenu } from "./SidebarMerged";
import { sidebarViewMenu } from "./SidebarViewMenu";
import type { SidebarStore } from "./sidebarState";

// A page as macOS's (no `unified`, no `embeddedComputer`): the sidebar's modules read a window as they load.
vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { cadregaDesktop: { platform: "darwin" }, matchMedia: media, addEventListener() {}, removeEventListener() {} };
});

/**
 * The host sidebar of the standalone one window over every paired Computer (mergedSidebar.ts,
 * SidebarMerged.tsx), after the native shell's merged.rs: structural keys, namespaced folders,
 * both views, the paired Computers' Bots, and this machine's arrangement changed from local rows
 * only. Every fixture is read by the contract's own schema first, as the main process sends it.
 */

const A = "A".repeat(43);
const B = "B".repeat(43);
const T0 = 1_800_000_000_000;

const row = (id: string, extra: Partial<CatalogRow> = {}): CatalogRow => ({
  id,
  title: `Chat ${id}`,
  cwd: "/w/foo",
  provider: "claude",
  state: "idle",
  updatedAt: T0,
  waiting: false,
  ...extra,
});
const computer = (pin: string, name: string, rows: CatalogRow[], extra: Partial<UnifiedComputerSnapshot> = {}): UnifiedComputerSnapshot => ({
  pin,
  name,
  reach: { state: "reachable", road: "direct" },
  access: { state: "ok" },
  version: { state: "same" },
  readable: true,
  live: true,
  rows,
  total: rows.length,
  waitingIds: [],
  asked: {},
  viewState: "closed",
  ...extra,
});
const snapshot = (computers: UnifiedComputerSnapshot[], extra: Partial<UnifiedSnapshot> = {}): UnifiedSnapshot => {
  const snap: UnifiedSnapshot = { enabled: true, active: { kind: "here" }, computers, overlayHidden: false, ...extra };
  // As the main process sends it: a fixture the contract would refuse is no fixture.
  unifiedSnapshotSchema.parse(snap);
  return snap;
};
const VIEW = { groupBy: "project", filter: "all", sortBy: "updated", direction: "desc" } as const;

describe("structural identity: a chat is a chat of ONE Computer", () => {
  it("a local «c1» and a remote «c1» never collide, nor two Computers' «c1»", () => {
    const here = hereKey("c1"),
      onA = pairedKey(A, "c1"),
      onB = pairedKey(B, "c1");
    expect(new Set([keyText(here), keyText(onA), keyText(onB)]).size).toBe(3);
    expect(sameKey(here, onA)).toBe(false);
    expect(sameKey(onA, onB)).toBe(false);
    expect(sameKey(onA, pairedKey(A, "c1"))).toBe(true);
    // A raw id that looks like a pin's key is still this machine's own.
    expect(keyText(hereKey(`${A}:c1`))).not.toBe(keyText(onA));
  });
  it("a paired Computer's folder is its own group, never a local folder with the same path", () => {
    expect(folderKey("here", "/w/foo")).toBe("/w/foo");
    expect(folderKey({ pin: A }, "/w/foo")).toBe(`${A}/project//w/foo`);
    expect(folderKey({ pin: A }, "/w/foo")).not.toBe(folderKey("here", "/w/foo"));
    expect(folderKey({ pin: A }, "/w/foo")).not.toBe(folderKey({ pin: B }, "/w/foo"));
    const snap = snapshot([computer(A, "Studio", [row("c1", { cwd: "/w/foo" })]), computer(B, "Casa", [row("c1", { cwd: "/w/foo" })])]);
    const merged = mergedSidebar(snap, VIEW);
    expect(merged.groups.map((g) => g.key)).toEqual([`${A}/project//w/foo`, `${B}/project//w/foo`]);
    expect(merged.groups.map((g) => [g.label, g.computer])).toEqual([
      ["foo", "Studio"],
      ["foo", "Casa"],
    ]);
    // Rows keyed by their Computer: the same raw id twice, two rows.
    expect(merged.groups.flatMap((g) => g.rows.map((r) => r.text))).toEqual([`${A}:c1`, `${B}:c1`]);
  });
  it("a remote chat without a project goes to its Computer's Recents, never this machine's", () => {
    const rows = remoteChats(computer(A, "Studio", [row("r", { projectless: true, cwd: "/tmp/x" })]));
    expect(rows[0]!.folder).toBe(recentsKey(A));
    expect(mergedSidebar(snapshot([computer(A, "Studio", [row("r", { projectless: true })])]), VIEW).groups[0]).toMatchObject({ key: recentsKey(A), label: "Recents" });
  });
  it("a cut cwd groups by its whole folder (`projectCwd`)", () => {
    const rows = remoteChats(computer(A, "Studio", [row("x", { cwd: "/w/f…", projectCwd: "/w/full/path" })]));
    expect(rows[0]!.folder).toBe(folderKey({ pin: A }, "/w/full/path"));
  });
});

describe("this machine's arrangement changes from local rows only", () => {
  it("`localId` and `localOp` give nothing for another Computer's row", () => {
    const pin = vi.fn((id: string) => id);
    expect(localId(hereKey("c1"))).toBe("c1");
    expect(localId(pairedKey(A, "c1"))).toBeNull();
    expect(localOp(hereKey("c1"), pin)).toBe("c1");
    expect(localOp(pairedKey(A, "c1"), pin)).toBeUndefined();
    expect(pin).toHaveBeenCalledTimes(1);
    expect(pin).toHaveBeenCalledWith("c1");
  });
  it("a remote row's menu offers the window's actions only: no pin, archive, rename nor «Per dopo»", () => {
    const calls: unknown[] = [];
    const actions = { select: (t: unknown) => calls.push(["select", t]), openInNewWindow: (p: string) => calls.push(["window", p]), closeView: (p: string) => calls.push(["close", p]) };
    const items = remoteRowMenu({ pin: A, id: "c1", computer: "Studio", readable: true }, true, actions);
    const labels = items.map((i) => ("label" in i ? i.label : i.kind));
    expect(labels).toEqual(["Apri qui", "Apri in nuova finestra", "separator", "Chiudi vista di Studio"]);
    for (const word of ["Fissa", "Archivia", "Rinomina", "Per dopo", "Elimina"]) expect(labels.join("|")).not.toContain(word);
    for (const item of items) if ("onSelect" in item && item.onSelect) item.onSelect();
    expect(calls).toEqual([
      ["select", { kind: "computer", pin: A, chatId: "c1", action: "chat" }],
      ["window", A],
      ["close", A],
    ]);
    // Not running: nothing to close. Unreadable: nothing to open.
    expect(remoteRowMenu({ pin: A, id: "c1", computer: "Studio", readable: false }, false, actions).map((i) => ("disabled" in i ? i.disabled : null))).toEqual([true, true]);
  });
  it("a Computer's menu: its new chat and new Bot in this window, its own window, its view closed", () => {
    const targets: unknown[] = [];
    const actions = mergedActions(undefined, (t) => targets.push(t));
    const items = computerMenu({ pin: A, name: "Studio", readable: true, running: true }, actions);
    expect(items.map((i) => ("label" in i ? i.label : i.kind))).toEqual(["Apri Studio qui", "Nuova chat su Studio", "Nuovo Bot su Studio", "separator", "Apri in nuova finestra", "Chiudi vista"]);
    for (const item of items.slice(0, 3)) if ("onSelect" in item) item.onSelect?.();
    expect(targets).toEqual([
      { kind: "computer", pin: A },
      { kind: "computer", pin: A, action: "new-chat" },
      { kind: "computer", pin: A, action: "new-bot" },
    ]);
  });
});

describe("the unified list: every Computer together, each row saying its Computer", () => {
  it("keeps an independent job in the sidebar and its planned sibling in Orchestra", () => {
    const origin = { askingName: "Studio", askingTitle: "Direttore", askingPin: B, askingChatId: "parent", delegationId: "delegation1" };
    const jobs = snapshot([computer(A, "Mini", [
      row("independent", { jobOrigin: origin }),
      row("planned", { jobOrigin: { ...origin, delegationId: "delegation2" }, jobInOrchestra: true }),
    ])]);
    expect(mergedSidebar(jobs, VIEW).groups.flatMap(g => g.rows.map(r => r.id))).toEqual(["independent"]);
  });

  const snap = () =>
    snapshot([
      computer(A, "Studio", [
        row("a1", { cwd: "/w/app", updatedAt: T0 + 3 }),
        row("a2", { cwd: "/w/app", updatedAt: T0 + 5, runId: "r1" }),
        row("a3", { cwd: "/w/lib", updatedAt: T0 + 1, waiting: true }),
        row("gone", { archived: true }),
        row("hid", { hidden: true }),
        row("kid", { orchestra: { parent: "a1", root: "a1", depth: 1 } }),
        row("shown-kid", { orchestra: { parent: "a1", root: "a1", depth: 1, shown: true } }),
        row("bot", { bot: { name: "Ada", label: "Ricerca" } }),
      ]),
      computer(B, "Casa", [row("b1", { cwd: "/w/app", updatedAt: T0 + 4, outcome: 3, seen: 1 })], { waitingIds: ["b1"] }),
    ]);
  it("by project: each Computer's folders, its Bots apart, what is archived, hidden or gathered left out", () => {
    const merged = mergedSidebar(snap(), VIEW);
    expect(merged).toMatchObject({ on: true, byComputer: false, computers: [] });
    expect(merged.groups.map((g) => [g.key, g.rows.map((r) => r.id)])).toEqual([
      // Without its Computer's order of projects, the folders by their latest chat, across Computers.
      [`${A}/project//w/app`, ["a2", "a1"]],
      [`${B}/project//w/app`, ["b1"]],
      [`${A}/project//w/lib`, ["a3"]],
      [`${A}/project//w/foo`, ["shown-kid"]],
    ]);
  });
  it("by status: Richiede input, In corso, Recenti, across Computers", () => {
    const merged = mergedSidebar(snap(), { ...VIEW, groupBy: "status" });
    expect(merged.groups.map((g) => [g.label, g.rows.map((r) => r.text)])).toEqual([
      ["Richiede input", [`${B}:b1`, `${A}:a3`]],
      ["In corso", [`${A}:a2`]],
      ["Recenti", [`${A}:a1`, `${A}:shown-kid`]],
    ]);
  });
  it("waiting comes from the row, from `waitingIds` and from `asked`; running and unread from the row", () => {
    const rows = remoteChats(
      computer(A, "Studio", [row("w1", { waiting: true }), row("w2"), row("w3"), row("run", { runId: "r" }), row("rest", { runId: "r", silent: true }), row("new", { outcome: 2, seen: 1 }), row("old")], {
        waitingIds: ["w2"],
        asked: { w3: { since: T0, permission: true } },
      }),
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.tone]))).toEqual({ w1: "waiting", w2: "waiting", w3: "waiting", run: "running", rest: "resting", new: "unread", old: "idle" });
    expect(rows.find((r) => r.id === "w3")!.asked).toEqual({ since: T0, permission: true });
  });
  it("the filter reads remote rows too (no pull request comes from afar)", () => {
    const merged = (filter: (typeof VIEW)["filter"] | "attention" | "running" | "pull-request") => mergedSidebar(snap(), { ...VIEW, filter } as never).groups.flatMap((g) => g.rows.map((r) => r.id));
    expect(merged("attention")).toEqual(["b1", "a3"]);
    expect(merged("running")).toEqual(["a2"]);
    expect(merged("pull-request")).toEqual([]);
    expect(passesFilter(remoteChats(computer(A, "S", [row("x")]))[0]!, "inactive")).toBe(true);
  });
  it("highlights the row the embedded page says it shows, on the Computer shown only", () => {
    const shown = snapshot([computer(A, "Studio", [row("c1"), row("c2")], { viewState: "ready", selection: { chatId: "c2", title: "Chat c2" } }), computer(B, "Casa", [row("c2")])], {
      active: { kind: "computer", pin: A },
    });
    const merged = mergedSidebar(shown, VIEW);
    expect(merged.active).toBe(`${A}:c2`);
    expect(merged.groups.flatMap((g) => g.rows.filter((r) => r.active).map((r) => r.text))).toEqual([`${A}:c2`]);
    // This machine's pages shown: no remote row is.
    expect(mergedSidebar(snapshot([computer(A, "Studio", [row("c2")], { selection: { chatId: "c2" } })]), VIEW).active).toBeNull();
  });
  it("a Computer that cannot be shown keeps its rows, muted (`readable: false`)", () => {
    const merged = mergedSidebar(snapshot([computer(A, "Studio", [row("c1")], { readable: false, reach: { state: "unreachable" } })]), VIEW);
    expect(merged.groups[0]!.rows[0]).toMatchObject({ readable: false });
  });
  it("the remote rows render read-only: their Computer named, no data-chat for the local moveset, muted ones disabled", () => {
    const merged = mergedSidebar(snapshot([computer(A, "Studio", [row("c1")]), computer(B, "Casa", [row("c9")], { readable: false })]), VIEW);
    const html = renderToStaticMarkup(createElement(MergedComputers, { merged, actions: mergedActions(undefined, () => {}) }));
    expect(html).toContain(`data-remote-chat="${A}:c1"`);
    expect(html).toContain("Studio");
    expect(html).toContain("Casa");
    expect(html).not.toContain("data-chat=");
    expect(html).not.toContain("draggable");
    expect(html).toMatch(/is-muted[^>]*data-remote-chat="B{43}:c9"/);
    expect(html).toContain('aria-disabled="true"');
  });
});

describe("«Per computer»: one group per Computer, with its reachability and its reason", () => {
  const snap = () =>
    snapshot([
      computer(A, "Studio", [row("a1", { cwd: "/w/app" }), row("a2", { cwd: "/w/app", waiting: true })], { viewState: "ready" }),
      computer(B, "Casa", [row("b1")], { readable: false, reach: { state: "unreachable" } }),
      computer("C".repeat(43), "Soffitta", [], { readable: false, version: { state: "other", olderSide: "there" } }),
      computer("D".repeat(43), "Ufficio", [], { readable: false, access: { state: "removed" } }),
      computer("E".repeat(43), "Officina", [], { reach: { state: "connecting" }, live: false }),
    ]);
  it("each Computer in the snapshot's order, its groups namespaced under its pin", () => {
    const merged = mergedSidebar(snap(), { ...VIEW, byComputer: true });
    expect(merged).toMatchObject({ on: true, byComputer: true, groups: [] });
    expect(merged.computers.map((c) => [c.name, c.reach.dot, c.reach.label, c.count, c.waiting, c.running])).toEqual([
      ["Studio", "ok", "stessa rete", 2, 1, true],
      ["Casa", "off", "non raggiungibile", 1, 0, false],
      ["Soffitta", "off", "un altro protocollo", 0, 0, false],
      ["Ufficio", "off", "ti ha rimosso", 0, 0, false],
      ["Officina", "connecting", "si collega…", 0, 0, false],
    ]);
    expect(merged.computers[0]!.groups.map((g) => g.key)).toEqual([`${A}/project//w/app`]);
    // Within a Computer's section its name is said once, by its head.
    expect(merged.computers[0]!.groups[0]!.computer).toBeUndefined();
  });
  it("says why a Computer cannot be shown: unreachable, another wire, removed", () => {
    const [, casa, soffitta, ufficio] = mergedSidebar(snap(), { ...VIEW, byComputer: true }).computers;
    expect(casa!.reach.reason).toBe("Casa ora non è raggiungibile.");
    expect(soffitta!.reach.reason).toBe("Si apre quando le due versioni coincidono. Aggiorna Cadrega su Soffitta.");
    expect(ufficio!.reach.reason).toBe("Ufficio ti ha rimosso: serve un nuovo abbinamento.");
    expect(computerReach({ name: "X", reach: { state: "reachable" }, access: { state: "ok" }, version: { state: "other", olderSide: "here" }, readable: false }).reason).toBe(
      "Si apre quando le due versioni coincidono. Aggiorna Cadrega su questo computer.",
    );
  });
  it("its view's words while chosen: connecting, ended with its reason", () => {
    expect(viewWords({ name: "Studio", viewState: "starting" })).toBe("Mi collego a Studio…");
    expect(viewWords({ name: "Studio", viewState: "error", viewError: "Il client si è chiuso" })).toBe("Il client si è chiuso");
    expect(viewWords({ name: "Studio", viewState: "error" })).toBe("La vista di Studio si è chiusa.");
  });
  it("renders each head with its dot, its actions while its view runs, and the reason when it cannot open", () => {
    const merged = mergedSidebar(snap(), { ...VIEW, byComputer: true });
    const html = renderToStaticMarkup(createElement(MergedComputers, { merged, actions: mergedActions(undefined, () => {}) }));
    expect(html).toContain(`data-computer="${A}"`);
    expect(html).toContain("dot-ok");
    expect(html).toContain("dot-connecting");
    expect(html).toContain('aria-label="Chiudi vista"');
    expect(html).toContain("Casa ora non è raggiungibile.");
    expect(html).toContain("Si legge…");
    expect(renderToStaticMarkup(createElement(ComputerHead, { computer: { here: true, name: "Questo computer" } }))).toContain("Questo computer");
  });
});

describe("the paired Computers' Bots, beside this machine's", () => {
  const snap = () =>
    snapshot([
      computer(
        A,
        "Studio",
        [
          row("ada", { bot: { name: "Ada", label: "Ricerca", shape: "hex", color: "blue" }, runId: "r", updatedAt: T0 + 2 }),
          row("bea", { bot: { name: "Bea", label: "Posta" }, waiting: true, preview: { text: "Ti  serve\nqualcosa?", at: T0 }, updatedAt: T0 + 1 }),
          row("pin", { bot: { name: "Pino", label: "" }, pinned: true, updatedAt: T0 }),
          row("grp", { group: { members: ["ada", "bea"], createdBy: "me", budget: 3 }, title: "Squadra" }),
          row("old", { bot: { name: "Via", label: "" }, archived: true }),
          row("chat"),
        ],
        { pulses: { ada: { doing: "writing", at: T0 } }, asked: { bea: { permission: false } }, readable: false },
      ),
      computer(B, "Casa", [row("ada", { bot: { name: "Ada", label: "Casa" } })]),
    ]);
  it("each Bot with its face, its pulse, what waits, its Computer, and no chat among them", () => {
    const bots = remoteBots(snap().computers[0]!);
    expect(bots.map((b) => b.id)).toEqual(["pin", "ada", "bea", "grp"]);
    const [, ada, bea, grp] = bots;
    expect(ada).toMatchObject({ name: "Ada", shape: "hex", color: "blue", running: true, pulse: { doing: "writing" }, computer: "Studio", readable: false });
    expect(bea).toMatchObject({ waiting: true, asked: { permission: false }, line: "Ti serve qualcosa?", state: "approval" });
    expect(grp).toMatchObject({ group: true, name: "Squadra" });
  });
  it("`mergedBots` keeps this machine's Bots as they are and adds every Computer's, keyed by Computer", () => {
    const local = [{ id: "ada", bot: { name: "Ada" } }] as unknown as Conversation[];
    const { local: kept, remote } = mergedBots(local, snap());
    expect(kept).toBe(local);
    expect(remote.map((b) => b.text)).toEqual([`${A}:pin`, `${A}:ada`, `${A}:bea`, `${A}:grp`, `${B}:ada`]);
    expect(new Set([`here:ada`, ...remote.map((b) => b.text)]).size).toBe(remote.length + 1);
  });
  it("highlights the Bot the embedded page shows", () => {
    const shown = snapshot([computer(A, "Studio", [row("ada", { bot: { name: "Ada", label: "" } })], { selection: { chatId: "ada", isBot: true } })], { active: { kind: "computer", pin: A } });
    expect(mergedBots([], shown).remote[0]!.active).toBe(true);
  });
});

describe("zero activation without the one window (macOS, the web build, a window on one Computer)", () => {
  it("no snapshot, a snapshot disabled, or no pairing: the sidebar is as it always was", () => {
    expect(mergedSidebar(null, VIEW)).toBe(MERGED_OFF);
    expect(mergedSidebar(undefined, { ...VIEW, byComputer: true })).toBe(MERGED_OFF);
    expect(mergedSidebar({ enabled: false, active: { kind: "here" }, computers: [computer(A, "S", [row("c")])], overlayHidden: false }, VIEW)).toBe(MERGED_OFF);
    expect(mergedSidebar(snapshot([]), VIEW)).toBe(MERGED_OFF);
    const local = [] as Conversation[];
    expect(mergedBots(local, null)).toEqual({ local, remote: [] });
    expect(renderToStaticMarkup(createElement(MergedComputers, { merged: MERGED_OFF, actions: mergedActions(undefined, () => {}) }))).toBe("");
  });
  it("«Organizza chat» has no «Per computer» unless the window lists other Computers", () => {
    const state = new Cell(sidebarStateOf({}));
    const setView = vi.fn();
    const store = { state, setView, resetView: vi.fn() } as unknown as SidebarStore;
    const labels = (items: ReturnType<typeof sidebarViewMenu>) => items.map((i) => ("label" in i ? i.label : i.kind));
    const plain = labels(sidebarViewMenu(store, () => {}));
    expect(plain).not.toContain("Per computer");
    expect(plain).toEqual(["Raggruppa per", "Ordina per", "Filtra", "Mostra", "separator", "Ripristina impostazioni predefinite", "Visualizza tutto"]);
    const items = sidebarViewMenu(store, () => {}, false);
    expect(labels(items)).toEqual(["Raggruppa per", "Per computer", ...plain.slice(1)]);
    const toggle = items[1] as { checked: boolean; onSelect: () => void };
    expect(toggle.checked).toBe(false);
    toggle.onSelect();
    expect(setView).toHaveBeenCalledWith({ byComputer: true });
    (sidebarViewMenu(store, () => {}, true)[1] as { onSelect: () => void }).onSelect();
    expect(setView).toHaveBeenLastCalledWith({ byComputer: false });
  });
});
