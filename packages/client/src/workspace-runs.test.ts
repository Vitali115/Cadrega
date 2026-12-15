import { afterEach, expect, it, vi } from "vitest";
import {
  NEW_CHAT,
  WorkspaceStore,
} from "../../../apps/renderer/src/workspaceState";
import {
  WORKSPACE_MAX_TABS,
  workspaceStateSchema,
  type WorkspaceState,
} from "@cadrega/contracts";
import type { BrowserState, BrowserTab } from "../../contracts/src/browser";
import { fakeCore } from "./testing/core";

const A = "0a0a0a0a-0000-4000-8000-00000000000a",
  B = "0b0b0b0b-0000-4000-8000-00000000000b",
  C = "0c0c0c0c-0000-4000-8000-00000000000c";

afterEach(() => vi.useRealTimers());
/** A store over a core that read `saved` from workspace.json, and what the
 * core has written there once the store's changes reach it. */
function harness(saved: WorkspaceState | null = null) {
  vi.useFakeTimers();
  const core = fakeCore({ workspace: saved });
  const store = new WorkspaceStore(core.page());
  const written = async () => {
    await vi.advanceTimersByTimeAsync(1000);
    return workspaceStateSchema.parse(core.files.workspace.value);
  };
  return { store, written };
}
const shown = (store: WorkspaceStore) =>
  store.state.get().tabs.map((t) => t.title);
const browser = (tabs: Partial<BrowserTab>[]): BrowserState => ({
  available: true,
  passwordStorage: true,
  active: {},
  tabs: tabs.map(
    (t) => ({ url: "https://x.test", title: t.id, ...t }) as BrowserTab,
  ),
});

it("gives each chat its own tabs and panel, and the new chat its own", () => {
  const { store } = harness();
  store.focus(A);
  store.openTool("canvas");
  store.openTool("terminal");
  store.focus(B);
  expect(store.state.get()).toMatchObject({ open: false, tabs: [] });
  store.openTool("review");
  store.hideTabs();
  store.focus(A);
  expect(shown(store)).toEqual(["Canvas", "Terminale"]);
  expect(store.state.get()).toMatchObject({ open: true, view: "side" });
  expect(store.state.get().active).toBe(store.state.get().tabs[1]!.id);
  // B keeps its tab behind the counter, as it was left.
  store.focus(B);
  expect(store.state.get()).toMatchObject({ open: false });
  expect(shown(store)).toEqual(["Revisione"]);
  // The new chat's page has none until it opens some.
  store.focus(NEW_CHAT);
  expect(store.state.get().tabs).toEqual([]);
  vi.clearAllTimers();
});

it("keeps the new chat's tabs on its page and hands them to the chat its first message starts", () => {
  const { store } = harness();
  store.focus(NEW_CHAT);
  store.openTool("files");
  store.setView("full");
  store.focus(A);
  expect(store.state.get().tabs).toEqual([]);
  // Back on the new chat: its tabs were waiting.
  store.focus(NEW_CHAT);
  expect(shown(store)).toEqual(["Apri file"]);
  store.adoptDraft(C);
  store.focus(C);
  expect(shown(store)).toEqual(["Apri file"]);
  expect(store.state.get()).toMatchObject({ open: true, view: "full" });
  expect(store.state.get().tabs[0]!.owner).toBe(C);
  // The next new chat starts empty.
  store.focus(NEW_CHAT);
  expect(store.state.get()).toMatchObject({ open: false, tabs: [] });
  vi.clearAllTimers();
});

it("puts the draft's tabs before those an agent opened for the new chat already", () => {
  const { store } = harness();
  store.focus(NEW_CHAT);
  store.openTool("canvas");
  // The first run opened a canvas before the app switched to its chat.
  store.showCanvas("11111111-1111-4111-8111-111111111111", undefined, C);
  expect(shown(store)).toEqual(["Canvas"]);
  store.adoptDraft(C);
  store.focus(C);
  expect(
    store.state.get().tabs.map((t) => t.canvas?.artifactId ?? null),
  ).toEqual([null, "11111111-1111-4111-8111-111111111111"]);
  vi.clearAllTimers();
});

it("shows a pinned tab in every chat's panel, and only in its own once unpinned", () => {
  const { store } = harness();
  store.focus(A);
  store.openTool("terminal");
  store.openTool("canvas");
  const canvas = store.state.get().active!;
  store.select(store.state.get().tabs[0]!.id);
  store.setPinned(canvas, true);
  // Pinned tabs lead the strip.
  expect(shown(store)).toEqual(["Canvas", "Terminale"]);
  store.focus(B);
  expect(shown(store)).toEqual(["Canvas"]);
  // B was never open, and the tab in front in A was not the pinned one.
  expect(store.state.get().open).toBe(false);
  store.showTabs();
  expect(store.state.get()).toMatchObject({ open: true, active: canvas });
  expect(store.state.get().tabs[0]!.owner).toBe(A);
  store.openTool("review");
  expect(shown(store)).toEqual(["Canvas", "Revisione"]);
  // Unpinned from B: back in A's panel only; B keeps its own.
  store.setPinned(canvas, false);
  expect(shown(store)).toEqual(["Revisione"]);
  store.focus(A);
  expect(shown(store)).toEqual(["Canvas", "Terminale"]);
  store.focus(C);
  expect(store.state.get().tabs).toEqual([]);
  vi.clearAllTimers();
});

it("keeps a pinned tab in front when another chat comes in front", () => {
  const { store } = harness();
  store.focus(A);
  store.openTool("canvas");
  const canvas = store.state.get().active!;
  store.setPinned(canvas, true);
  store.setView("full");
  store.focus(B);
  expect(store.state.get()).toMatchObject({
    open: true,
    view: "full",
    active: canvas,
  });
  store.focus(NEW_CHAT);
  expect(store.state.get()).toMatchObject({ open: true, active: canvas });
  // Unpinned where it is not its chat's: the panel there has nothing left.
  store.setPinned(canvas, false);
  expect(store.state.get()).toMatchObject({ open: false, tabs: [] });
  vi.clearAllTimers();
});

it("closes a pinned tab everywhere and keeps pinned and own tabs in their groups", () => {
  const { store } = harness();
  store.focus(A);
  store.openTool("canvas");
  const pinned = store.state.get().active!;
  store.setPinned(pinned, true);
  store.focus(B);
  store.openTool("terminal");
  const own = store.state.get().active!;
  store.move(own, pinned);
  expect(store.state.get().tabs.map((t) => t.id)).toEqual([pinned, own]);
  store.close(pinned);
  store.focus(A);
  expect(store.state.get()).toMatchObject({ open: false, tabs: [] });
  vi.clearAllTimers();
});

it("keeps a pinned preview file: the next file would replace it", () => {
  const { store } = harness();
  store.focus(A);
  const id = store.openFile("src/a.ts", { cwd: "/repo" });
  expect(store.state.get().tabs[0]!.file?.preview).toBe(true);
  store.setPinned(id, true);
  expect(store.state.get().tabs[0]!.file).toEqual({
    cwd: "/repo",
    path: "src/a.ts",
  });
  // Another file opens a preview of A's own, beside it.
  store.openFile("src/b.ts", { cwd: "/repo" });
  expect(shown(store)).toEqual(["a.ts", "b.ts"]);
  vi.clearAllTimers();
});

it("opens a tool of the chat in front, not another chat's pinned one", () => {
  const { store } = harness();
  store.focus(A);
  store.openTool("terminal");
  store.setPinned(store.state.get().active!, true);
  store.focus(B);
  store.showTool("terminal");
  const tabs = store.state.get().tabs;
  expect(tabs.map((t) => [t.type, t.owner])).toEqual([
    ["terminal", A],
    ["terminal", B],
  ]);
  expect(store.state.get().active).toBe(tabs[1]!.id);
  vi.clearAllTimers();
});

it("opens an agent's canvas in its own chat's panel, whichever chat is in front", () => {
  const { store } = harness();
  store.focus(A);
  store.openTool("terminal");
  store.showCanvas("22222222-2222-4222-8222-222222222222", "page-1", B);
  expect(shown(store)).toEqual(["Terminale"]);
  store.focus(B);
  expect(store.state.get()).toMatchObject({ open: true });
  expect(
    store.state.get().tabs.find((t) => t.id === store.state.get().active)
      ?.canvas,
  ).toEqual({
    artifactId: "22222222-2222-4222-8222-222222222222",
    page: "page-1",
  });
  vi.clearAllTimers();
});

it("gives a side chat's canvas and pages to the chat whose tab holds it", () => {
  const { store } = harness();
  store.focus(A);
  store.openChat(C, "Chat laterale");
  store.showCanvas("33333333-3333-4333-8333-333333333333", undefined, C);
  expect(shown(store)).toEqual(["Chat laterale", "Canvas"]);
  store.syncBrowser(browser([{ id: "side", conversationId: C }]));
  store.syncBrowser(
    browser([
      { id: "side", conversationId: C },
      { id: "later", conversationId: C },
    ]),
  );
  expect(shown(store)).toEqual(["Chat laterale", "Canvas", "side", "later"]);
  vi.clearAllTimers();
});

it("puts an agent's page in its chat's panel and a popup of a pinned page beside it", () => {
  const { store } = harness();
  store.focus(A);
  store.openTool("canvas");
  // What was open before a reload finds its place without opening panels.
  store.syncBrowser(browser([{ id: "old", conversationId: B }]));
  store.hideTabs();
  store.focus(B);
  expect(store.state.get()).toMatchObject({ open: false });
  expect(shown(store)).toEqual(["old"]);
  store.focus(A);
  // An agent of B opens a page while A is in front: it waits in B's panel.
  store.syncBrowser(
    browser([
      { id: "old", conversationId: B },
      { id: "new", conversationId: B },
    ]),
  );
  expect(shown(store)).toEqual(["Canvas"]);
  expect(store.state.get().open).toBe(false);
  store.focus(B);
  expect(store.state.get()).toMatchObject({ open: true, active: "new" });
  // Pinned, its popup comes forward in whichever chat shows it.
  store.setPinned("new", true);
  store.focus(A);
  store.show("new", "side");
  store.syncBrowser(
    browser([
      { id: "old", conversationId: B },
      { id: "new", conversationId: B },
      { id: "popup", conversationId: B, openerId: "new" },
    ]),
  );
  expect(store.state.get().active).toBe("popup");
  expect(shown(store)).toEqual(["new", "popup", "Canvas"]);
  vi.clearAllTimers();
});

it("moves a page's tab to the chat it is given to", () => {
  const { store } = harness();
  store.focus(A);
  store.syncBrowser(browser([{ id: "page", conversationId: A }]));
  store.setPinned("page", true);
  store.focus(B);
  // "Usa in questa conversazione" from B.
  store.syncBrowser(browser([{ id: "page", conversationId: B }]));
  store.setPinned("page", false);
  expect(shown(store)).toEqual(["page"]);
  store.focus(A);
  expect(store.state.get().tabs).toEqual([]);
  vi.clearAllTimers();
});

it("saves every chat's panel and reads it back the same", async () => {
  const { store, written } = harness();
  store.focus(A);
  store.openTool("canvas");
  store.setPinned(store.state.get().active!, true);
  store.openTool("terminal");
  store.focus(NEW_CHAT);
  store.openTool("review");
  store.setView("full");
  const saved = await written();
  expect(saved.layouts?.[NEW_CHAT]).toMatchObject({ open: true, view: "full" });
  expect(saved).toMatchObject({ open: true, view: "full" });
  const again = harness(saved).store;
  await again.load();
  expect(shown(again)).toEqual(["Canvas", "Revisione"]);
  expect(again.state.get()).toMatchObject({ open: true, view: "full" });
  again.focus(A);
  expect(shown(again)).toEqual(["Canvas", "Terminale"]);
  vi.clearAllTimers();
});

it("reads a save from before each chat had its tabs: the pages' chats get theirs", async () => {
  const home = "0e0e0e0e-0000-4000-8000-00000000000e",
    id = (n: number) => `1111111${n}-1111-4111-8111-111111111111`;
  const { store } = harness(
    workspaceStateSchema.parse({
      browserHome: home,
      open: true,
      view: "side",
      active: id(3),
      tabs: [
        { id: id(1), type: "canvas", title: "Sidebar e Bot a sinistra" },
        {
          id: id(2),
          type: "browser",
          title: "Docs",
          browser: { conversationId: A, tabId: id(9) },
        },
        {
          id: id(3),
          type: "browser",
          title: "Home",
          browser: { conversationId: home },
        },
      ],
    }),
  );
  await store.load();
  expect(shown(store)).toEqual(["Sidebar e Bot a sinistra", "Nuova scheda"]);
  expect(store.state.get()).toMatchObject({ open: true, active: id(3) });
  store.focus(A);
  expect(shown(store)).toEqual(["Nuova scheda"]);
  expect(store.state.get().tabs[0]!.browser).toEqual({ conversationId: A });
  vi.clearAllTimers();
});

it("forgets a deleted chat's tabs", () => {
  const { store } = harness();
  store.focus(A);
  store.openTool("canvas");
  store.focus(B);
  store.forget([A]);
  store.focus(A);
  expect(store.state.get().tabs).toEqual([]);
  vi.clearAllTimers();
});

it("retires saved Ambiente tabs without losing other chats, pins or panel geometry", async () => {
  const id = () => crypto.randomUUID();
  const retired = id(), terminal = id(), canvas = id();
  const saved = workspaceStateSchema.parse({
    width: 620,
    swapped: true,
    layouts: {
      [A]: { open: true, view: "full", active: retired },
      [B]: { open: true, view: "side", active: canvas },
    },
    tabs: [
      { id: retired, type: "environment", owner: A, pinned: true },
      { id: terminal, type: "terminal", title: "Terminale", owner: A },
      { id: canvas, type: "canvas", title: "Canvas", owner: B, pinned: true },
    ],
  });
  const { store } = harness(saved);
  await store.load();
  store.focus(A);
  expect(store.state.get()).toMatchObject({
    width: 620, swapped: true, open: true, view: "full", active: terminal,
  });
  expect(store.state.get().tabs.map((tab) => tab.id)).toEqual([canvas, terminal]);
  store.focus(B);
  expect(store.state.get().active).toBe(canvas);
  expect(store.state.get().tabs).toEqual([saved.tabs[1]]);
  vi.clearAllTimers();
});

it("closes a saved panel whose only tab was Ambiente and still rejects invalid live tabs", async () => {
  const retired = crypto.randomUUID();
  const saved = workspaceStateSchema.parse({
    open: true, active: retired,
    tabs: [{ id: retired, type: "environment" }],
  });
  const { store } = harness(saved);
  await store.load();
  expect(store.state.get()).toMatchObject({ open: false, active: null, tabs: [] });
  // A kind this build does not know (a newer build's) is skipped, not a reason to reject the
  // whole file (17 November, the Widget panel's review); anything else malformed still is.
  expect(workspaceStateSchema.parse({ tabs: [{ id: retired, type: "unknown" }] }).tabs).toEqual([]);
  expect(workspaceStateSchema.safeParse({ tabs: [null] }).success).toBe(false);
  expect(workspaceStateSchema.safeParse({ tabs: [{ id: retired }] }).success).toBe(false);
  vi.clearAllTimers();
});

it("drops the tabs of the chats unused longest past the cap, never the pinned ones", async () => {
  const { store, written } = harness();
  vi.setSystemTime(1000);
  store.focus(A);
  store.openTool("canvas");
  store.setPinned(store.state.get().active!, true);
  for (let i = 0; i < WORKSPACE_MAX_TABS / 2; i++) store.openTool("terminal");
  vi.setSystemTime(2000);
  store.focus(B);
  for (let i = 0; i < WORKSPACE_MAX_TABS / 2 + 10; i++)
    store.openTool("review");
  const saved = await written();
  expect(saved.tabs.length).toBeLessThanOrEqual(WORKSPACE_MAX_TABS);
  expect(saved.tabs.filter((t) => t.owner === A).map((t) => t.type)).toEqual([
    "canvas",
  ]);
  expect(saved.tabs.filter((t) => t.owner === B)).toHaveLength(
    WORKSPACE_MAX_TABS / 2 + 10,
  );
  vi.clearAllTimers();
});
