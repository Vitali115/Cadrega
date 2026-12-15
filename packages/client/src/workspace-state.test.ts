import { afterEach, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import type { ExecutionSummary } from "@cadrega/contracts";
import {
  CHAT_TAB,
  NEW_CHAT,
  OPEN_FILE_TITLE,
  WorkspaceStore,
  tabCount,
  panelChatPlace,
} from "../../../apps/renderer/src/workspaceState";
import { workspaceStateSchema } from "@cadrega/contracts";
import type { BrowserState, BrowserTab } from "../../contracts/src/browser";
import { fakeCore } from "./testing/core";

afterEach(() => vi.useRealTimers());
/** A page's store over a core that read `saved` from workspace.json; changes
 * reach the core only when the timers run. */
function store_(saved: unknown = null, extra: Record<string, unknown> = {}) {
  vi.useFakeTimers();
  return new WorkspaceStore(fakeCore({ workspace: saved }).page(extra));
}
it("shows only the other conversation in its full chat tab and keeps the card on tools and a pinned self-chat", () => {
  const parent = "parent";
  const panel = {
    ...store_().state.get(),
    open: true,
    view: "full" as const,
    tabs: [
      { id: "side", owner: parent, title: "", type: "chat" as const, chat: { conversationId: "child" } },
      { id: "pin", owner: "elsewhere", title: "", type: "chat" as const, pinned: true, chat: { conversationId: parent } },
      { id: "agents", owner: parent, title: "", type: "agents" as const },
    ],
  };
  expect(panelChatPlace({ ...panel, active: "side" }, parent, [{ id: "child" }])).toBe("side");
  expect(panelChatPlace({ ...panel, active: "pin" }, parent)).toBe("card");
  expect(panelChatPlace({ ...panel, active: "agents" }, parent)).toBe("card");
  expect(panelChatPlace({ ...panel, active: CHAT_TAB }, parent)).toBe("column");
  expect(panelChatPlace({ ...panel, active: "side", view: "side" }, parent)).toBe("column");
  expect(panelChatPlace({ ...panel, active: "side", open: false }, parent)).toBe("column");
});

it("maps each native page to a peer tab, preserves canvas and closes only the removed page", () => {
  vi.useFakeTimers();
  const store = store_();
  store.focus("chat");
  store.openTool("canvas");
  const canvas = store.state.get().active;
  store.openTool("browser");
  const placeholder = store.state.get().active;
  const pages = [
    {
      id: "one",
      conversationId: "chat",
      url: "https://one.test",
      title: "One",
    },
    {
      id: "two",
      conversationId: "chat",
      url: "https://two.test",
      title: "Two",
    },
  ] as BrowserTab[];
  const state: BrowserState = {
    available: true,
    tabs: pages,
    active: { chat: "two" },
    passwordStorage: true,
  };
  store.syncBrowser(state, "chat");
  expect(store.state.get().tabs.map((t) => t.title)).toEqual([
    "Canvas",
    "One",
    "Two",
  ]);
  expect(store.state.get().tabs[1]?.id).toBe(placeholder);
  store.syncBrowser(state, "chat");
  expect(store.state.get().tabs).toHaveLength(3);
  store.syncBrowser({ ...state, tabs: pages.slice(1) }, "chat");
  expect(store.state.get().tabs.map((t) => t.id)).toEqual([canvas, "two"]);
  store.openTool("browser");
  expect(store.state.get().tabs).toHaveLength(3);
  vi.clearAllTimers();
});

it("opens standalone browser ownership without creating a conversation", () => {
  vi.useFakeTimers();
  const core = fakeCore(),
    store = new WorkspaceStore(core.page());
  store.openTool("browser");
  const id = store.state.get().active!;
  const owner = store.browserOwner(id);
  expect(owner.conversationId).toMatch(/^[0-9a-f-]{36}$/);
  expect(store.browserOwner(id)).toEqual(owner);
  // Nothing but the workspace's own requests: no conversation is created.
  expect(core.requests.filter((r) => !r.method.startsWith("workspace."))).toEqual([]);
  store.close(id);
  store.openTool("browser");
  expect(store.browserOwner(store.state.get().active!)).toEqual(owner);
  vi.clearAllTimers();
});

it("attaches standalone navigation to the active empty tab when several share its profile", () => {
  vi.useFakeTimers();
  const store = store_();
  store.openTool("browser");
  store.browserOwner(store.state.get().active!);
  store.openTool("browser");
  const active = store.state.get().active!,
    owner = store.browserOwner(active);
  store.syncBrowser({
    available: true,
    passwordStorage: true,
    active: {},
    tabs: [
      {
        id: "native",
        conversationId: owner.conversationId,
        url: "https://example.test",
        title: "Example",
      } as BrowserTab,
    ],
  });
  expect(
    store.state.get().tabs.find((t) => t.id === active)?.browser?.tabId,
  ).toBe("native");
  expect(store.state.get().tabs[0]?.browser?.tabId).toBeUndefined();
  vi.clearAllTimers();
});

it("points a canvas tab at an artifact and brings the right tab forward for an agent's open request", () => {
  vi.useFakeTimers();
  const store = store_();
  store.openTool("canvas");
  const first = store.state.get().active!;
  store.setCanvas(first, "11111111-1111-4111-8111-111111111111", "page-1");
  expect(store.state.get().tabs[0]!.canvas).toEqual({
    artifactId: "11111111-1111-4111-8111-111111111111",
    page: "page-1",
  });
  store.openTool("browser");
  // The tab already showing the artifact comes forward, on the requested page.
  store.showCanvas("11111111-1111-4111-8111-111111111111", "page-2");
  expect(store.state.get().active).toBe(first);
  expect(store.state.get().tabs[0]!.canvas?.page).toBe("page-2");
  // Another artifact reuses the latest canvas tab rather than opening a second one.
  store.showCanvas("22222222-2222-4222-8222-222222222222");
  expect(
    store.state.get().tabs.filter((t) => t.type === "canvas"),
  ).toHaveLength(1);
  expect(store.state.get().tabs[0]!.canvas?.artifactId).toBe(
    "22222222-2222-4222-8222-222222222222",
  );
  // With no canvas tab at all, one opens.
  store.close(first);
  store.showCanvas("33333333-3333-4333-8333-333333333333");
  const tabs = store.state.get().tabs;
  expect(tabs.at(-1)).toMatchObject({
    type: "canvas",
    canvas: { artifactId: "33333333-3333-4333-8333-333333333333" },
  });
  expect(store.state.get().open).toBe(true);
});

it("keeps each Subagenti tab on its own execution, named after it, and reuses them", () => {
  vi.useFakeTimers();
  const summary = (id: string, name: string) => ({ id, name, kind: "agent" }) as ExecutionSummary;
  const store = store_(null, {
    executions: new Cell([
      summary("exec-1", "Ricerca"),
      summary("exec-2", "Revisione"),
      summary("exec-3", "Test"),
    ]),
  });
  const shown = () =>
    store.state.get().tabs.map((t) => [t.title, t.agents?.executionId]);
  store.focus("chat-a");
  store.showExecution("exec-1");
  expect(store.state.get().open).toBe(true);
  expect(store.state.get().tabs).toMatchObject([
    { type: "agents", title: "Ricerca", agents: { executionId: "exec-1" } },
  ]);
  const first = store.state.get().active!;
  store.showExecution("exec-2");
  const second = store.state.get().active!;
  expect(shown()).toEqual([["Ricerca", "exec-1"], ["Revisione", "exec-2"]]);
  // Explicitly opening the tool keeps both agents and adds the list.
  store.openTool("agents");
  const list = store.state.get().active!;
  expect(shown()).toEqual([["Ricerca", "exec-1"], ["Revisione", "exec-2"], ["Subagenti", undefined]]);
  store.showExecution("exec-1");
  expect(store.state.get().active).toBe(first);
  store.showExecution("exec-2");
  expect(store.state.get().active).toBe(second);
  // A new execution gets its own destination, including in Panoramica.
  store.showExecution("exec-3");
  expect(shown()).toEqual([
    ["Ricerca", "exec-1"], ["Revisione", "exec-2"], ["Subagenti", undefined], ["Test", "exec-3"],
  ]);
  store.showExecution(null);
  expect(store.state.get().active).toBe(list);
  const saved = workspaceStateSchema.parse(JSON.parse(JSON.stringify(store.state.get())));
  expect(saved.tabs.map((t) => t.agents?.executionId)).toEqual(["exec-1", "exec-2", undefined, "exec-3"]);
  // An explicit patch to an individual tab still affects just that one.
  store.setExecution(second, null);
  expect(shown()).toEqual([
    ["Ricerca", "exec-1"], ["Subagenti", undefined], ["Subagenti", undefined], ["Test", "exec-3"],
  ]);
});

it("returns to the same Subagenti list without replacing its open agent", () => {
  vi.useFakeTimers();
  const store = store_(null, {
    executions: new Cell([{ id: "exec-1", name: "Ricerca", kind: "agent" } as ExecutionSummary]),
  });
  store.focus("chat-a");
  store.showExecution(null);
  expect(store.state.get().tabs).toMatchObject([{ type: "agents", title: "Subagenti" }]);
  const list = store.state.get().active!;
  store.showExecution("exec-1");
  const lane = store.state.get().active!;
  store.showExecution(null);
  expect(store.state.get().active).toBe(list);
  expect(store.state.get().tabs).toHaveLength(2);
  expect(store.state.get().tabs[1]).toMatchObject({ id: lane, title: "Ricerca", agents: { executionId: "exec-1" } });
  expect(store.state.get().tabs[0]).toMatchObject({ title: "Subagenti" });
  expect(store.state.get().tabs[0]!.agents).toBeUndefined();
});

it("treats saved launcher tabs as new tabs and keeps the chat tab only in the full view", async () => {
  const store = store_({
    open: true,
    view: "side",
    swapped: true,
    width: 500,
    active: "chat",
    tabs: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        type: "launcher",
        title: "New Tab",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        type: "canvas",
        title: "Canvas",
      },
    ],
  });
  await store.load();
  const state = store.state.get();
  expect(state.tabs.map((t) => t.type)).toEqual(["browser", "canvas"]);
  expect(state.tabs[0]?.title).toBe("Nuova scheda");
  expect(state.active).toBe("22222222-2222-4222-8222-222222222222");
  expect(state.swapped).toBe(true);
});

it("counts the tabs behind the box, ignoring a single empty new tab", () => {
  vi.useFakeTimers();
  const store = store_();
  expect(tabCount(store.state.get().tabs)).toBeNull();
  store.newTab();
  expect(tabCount(store.state.get().tabs)).toBeNull();
  store.newTab();
  expect(tabCount(store.state.get().tabs)).toBe(2);
  store.close(store.state.get().tabs[0]!.id);
  expect(tabCount(store.state.get().tabs)).toBeNull();
  store.openTool("canvas", store.state.get().active!);
  expect(store.state.get().tabs.map((t) => t.type)).toEqual(["canvas"]);
  expect(tabCount(store.state.get().tabs)).toBe(1);
  vi.clearAllTimers();
});

it("moves between the side view, the full view with the chat tab, and hidden tabs", () => {
  vi.useFakeTimers();
  const store = store_();
  store.setView("full");
  let state = store.state.get();
  expect(state.open && state.view).toBe("full");
  expect(state.tabs).toHaveLength(1);
  const first = state.tabs[0]!.id;
  store.select(CHAT_TAB);
  expect(store.state.get().active).toBe(CHAT_TAB);
  store.toggle();
  state = store.state.get();
  expect(state.view).toBe("side");
  expect(state.active).toBe(first);
  store.select(CHAT_TAB);
  expect(store.state.get().active).toBe(first);
  store.toggle();
  expect(store.state.get().open).toBe(false);
  store.toggle();
  expect(store.state.get().open).toBe(true);
  store.toggleView();
  expect(store.state.get().view).toBe("full");
  store.hideTabs();
  state = store.state.get();
  expect(state.open).toBe(false);
  expect(state.view).toBe("side");
  store.close(first);
  state = store.state.get();
  expect(state.tabs).toHaveLength(0);
  expect(state.active).toBeNull();
  vi.clearAllTimers();
});
it("gives the chat the window again when the last page closes from the browser", () => {
  vi.useFakeTimers();
  const store = store_();
  store.focus("chat");
  store.openTool("browser");
  const page = {
    id: "p",
    conversationId: "chat",
    url: "https://one.test",
    title: "One",
  } as BrowserTab;
  store.syncBrowser(
    { available: true, tabs: [page], active: { chat: "p" }, passwordStorage: true },
    "chat",
  );
  expect(store.state.get()).toMatchObject({ open: true, tabs: [expect.anything()] });
  store.syncBrowser(
    { available: true, tabs: [], active: {}, passwordStorage: true },
    "chat",
  );
  expect(store.state.get()).toMatchObject({ open: false, tabs: [], active: null });
  expect(tabCount(store.state.get().tabs)).toBeNull();
});
it("opens a saved state without tabs as the chat alone", async () => {
  const store = store_({
      open: true,
      view: "full",
      swapped: false,
      width: 500,
      active: CHAT_TAB,
      tabs: [],
  });
  await store.load();
  expect(store.state.get()).toMatchObject({ open: false, view: "side", tabs: [] });
});
it("opens a side chat in place of a new tab, once per conversation", () => {
  vi.useFakeTimers();
  const store = store_();
  const blank = store.newTab();
  const conversationId = "0b8f7c2e-4a56-4d0e-9a1b-2f3c4d5e6f70";
  store.openChat(conversationId, "Chat laterale", blank);
  expect(store.state.get().tabs).toEqual([
    { id: blank, owner: NEW_CHAT, type: "chat", title: "Chat laterale", chat: { conversationId } },
  ]);
  store.openTool("review");
  store.openChat(conversationId, "Chat laterale");
  expect(store.state.get().tabs).toHaveLength(2);
  expect(store.state.get().active).toBe(blank);
  expect(tabCount(store.state.get().tabs)).toBe(2);
});

const quiet = () =>
  store_();
const files = (store: WorkspaceStore) =>
  store.state.get().tabs.map((t) => [t.title, t.file?.path ?? null, !!t.file?.preview]);

it("keeps old saves valid and round-trips the File and Revisione fields", () => {
  const id = "0b8f7c2e-4a56-4d0e-9a1b-2f3c4d5e6f70";
  const old = workspaceStateSchema.parse({
    tabs: [{ id, type: "review", title: "Revisione" }, { id, type: "files", title: "File" }],
  });
  expect(old.tabs[0]).toEqual({ id, type: "review", title: "Revisione" });
  const saved = {
    tabs: [
      { id, type: "files", title: "a.ts", file: { path: "src/a.ts", preview: true } },
      {
        id,
        type: "review",
        title: "Revisione",
        review: { scope: "branch", base: "origin/main", path: "src/a.ts" },
      },
      { id, type: "review", title: "Revisione", review: { scope: "turn", runId: "run-1" } },
    ],
  };
  expect(workspaceStateSchema.parse(saved).tabs).toEqual(saved.tabs);
  // Git would read a leading "-" as an option.
  expect(() =>
    workspaceStateSchema.parse({
      tabs: [{ id, type: "review", review: { scope: "branch", base: "--output=x" } }],
    }),
  ).toThrow();
  expect(() =>
    workspaceStateSchema.parse({ tabs: [{ id, type: "review", review: { scope: "all" } }] }),
  ).toThrow();
});

it("opens files as Codex does: «Apri file» becomes the first, then one preview tab after the active", () => {
  vi.useFakeTimers();
  const store = quiet();
  const blank = store.newTab();
  store.openTool("files", blank);
  expect(store.state.get().tabs).toEqual([
    { id: blank, owner: NEW_CHAT, type: "files", title: OPEN_FILE_TITLE },
  ]);
  // The first file takes the «Apri file» tab's place, pinned (plain title).
  expect(store.openFile("src/a.ts", { tabId: blank })).toBe(blank);
  expect(files(store)).toEqual([["a.ts", "src/a.ts", false]]);
  // The next opens in a preview tab after the one in front…
  const preview = store.openFile("src/b.ts");
  expect(files(store)).toEqual([
    ["a.ts", "src/a.ts", false],
    ["b.ts", "src/b.ts", true],
  ]);
  expect(store.state.get().active).toBe(preview);
  // …which the next file replaces, in place.
  store.select(blank);
  expect(store.openFile("docs/c.md")).toBe(preview);
  expect(files(store)).toEqual([
    ["a.ts", "src/a.ts", false],
    ["c.md", "docs/c.md", true],
  ]);
  // An open path comes forward; a double click (preview: false) pins it.
  store.select(blank);
  expect(store.openFile("docs/c.md")).toBe(preview);
  expect(store.state.get().active).toBe(preview);
  expect(files(store)[1]).toEqual(["c.md", "docs/c.md", true]);
  store.openFile("docs/c.md", { preview: false });
  expect(files(store)[1]).toEqual(["c.md", "docs/c.md", false]);
  // With no preview tab left, a new one goes right after the tab in front.
  store.select(blank);
  store.openFile("d.json");
  expect(files(store)).toEqual([
    ["a.ts", "src/a.ts", false],
    ["d.json", "d.json", true],
    ["c.md", "docs/c.md", false],
  ]);
  store.keepTab(store.state.get().active!);
  expect(files(store)[1]).toEqual(["d.json", "d.json", false]);
  // Pinned opens never reuse a preview tab.
  store.openFile("e.ts", { preview: false });
  expect(store.state.get().tabs).toHaveLength(4);
  expect(store.state.get().open).toBe(true);
  vi.clearAllTimers();
});

it("keeps a File tab's folder: the same name in another folder is another file", () => {
  vi.useFakeTimers();
  const store = quiet();
  const a = store.openFile("mid.ts", { cwd: "/repo", preview: false });
  expect(store.state.get().tabs.find((t) => t.id === a)?.file).toEqual({ cwd: "/repo", path: "mid.ts" });
  // Same relative path, another project: not the tab already open.
  const b = store.openFile("mid.ts", { cwd: "/repo2" });
  expect(b).not.toBe(a);
  expect(store.state.get().tabs.find((t) => t.id === b)?.file).toEqual({ cwd: "/repo2", path: "mid.ts", preview: true });
  // Same folder and path: comes forward; pinning keeps the folder.
  expect(store.openFile("mid.ts", { cwd: "/repo2" })).toBe(b);
  store.keepTab(b);
  expect(store.state.get().tabs.find((t) => t.id === b)?.file).toEqual({ cwd: "/repo2", path: "mid.ts" });
  vi.clearAllTimers();
});

it("inserts a preview right after the chat tab of the full view", () => {
  vi.useFakeTimers();
  const store = quiet();
  store.openTool("canvas");
  store.setView("full");
  store.select(CHAT_TAB);
  store.openFile("a.ts");
  expect(store.state.get().tabs.map((t) => t.type)).toEqual(["files", "canvas"]);
  vi.clearAllTimers();
});

it("opens Revisione on a level, reusing the tab, and remembers the level chosen in it", () => {
  vi.useFakeTimers();
  const store = quiet();
  store.hideTabs();
  const id = store.openReview({ scope: "turn", runId: "run-1", path: "src/a.ts" });
  expect(store.state.get()).toMatchObject({ open: true, active: id });
  expect(store.state.get().tabs).toEqual([
    {
      id,
      owner: NEW_CHAT,
      type: "review",
      title: "Revisione",
      review: { scope: "turn", runId: "run-1", path: "src/a.ts" },
    },
  ]);
  store.openTool("canvas");
  expect(store.openReview({ scope: "chat" })).toBe(id);
  expect(store.state.get().active).toBe(id);
  expect(store.state.get().tabs[0]!.review).toEqual({ scope: "chat" });
  store.setReviewScope(id, { scope: "branch", base: "origin/main" });
  store.setReviewScope(id, { scope: "uncommitted" });
  // The base survives a trip to another level…
  expect(store.state.get().tabs[0]!.review).toEqual({ scope: "uncommitted", base: "origin/main" });
  // …and is cleared when given as undefined.
  store.setReviewScope(id, { scope: "branch", base: undefined });
  expect(store.state.get().tabs[0]!.review).toEqual({ scope: "branch" });
  // A new tab given to openReview becomes Revisione.
  const blank = store.newTab();
  expect(store.openReview({ scope: "staged" }, { tabId: blank })).toBe(blank);
  expect(store.state.get().tabs.find((t) => t.id === blank)).toEqual({
    id: blank,
    owner: NEW_CHAT,
    type: "review",
    title: "Revisione",
    review: { scope: "staged" },
  });
  // Not a Revisione tab: nothing to set.
  const canvas = store.state.get().tabs.find((t) => t.type === "canvas")!.id;
  store.setReviewScope(canvas, { scope: "chat" });
  expect(store.state.get().tabs.find((t) => t.id === canvas)!.review).toBeUndefined();
  vi.clearAllTimers();
});

it("keeps a browser tab's address and title across a restart and reattaches its page", async () => {
  const conversationId = "33333333-3333-4333-8333-333333333333";
  const store = store_({
    open: true,
    view: "side",
    active: "44444444-4444-4444-8444-444444444444",
    tabs: [
      {
        id: "44444444-4444-4444-8444-444444444444",
        type: "browser",
        title: "Docs — Example",
        owner: conversationId,
        browser: { tabId: "55555555-5555-4555-8555-555555555555", conversationId, url: "https://example.test/docs" },
      },
    ],
  });
  await store.load();
  store.focus(conversationId);
  const [tab] = store.state.get().tabs;
  expect(tab?.title).toBe("Docs — Example");
  expect(tab?.browser).toEqual({ conversationId, url: "https://example.test/docs" });
  store.syncBrowser({
    available: true,
    active: {},
    passwordStorage: false,
    tabs: [
      {
        id: "66666666-6666-4666-8666-666666666666",
        conversationId,
        url: "https://example.test/docs#intro",
        title: "Docs — Example",
        loading: false,
        canBack: false,
        canForward: false,
        generation: 1,
        document: 1,
        viewport: { mode: "fit" },
        controlled: false,
      },
    ],
  });
  const [attached] = store.state.get().tabs;
  expect(attached?.id).toBe("44444444-4444-4444-8444-444444444444");
  expect(attached?.browser).toEqual({
    tabId: "66666666-6666-4666-8666-666666666666",
    conversationId,
    url: "https://example.test/docs#intro",
  });
});

it("a page opened elsewhere does not take a tab waiting to reopen its own", async () => {
  const conversationId = "33333333-3333-4333-8333-333333333333";
  const waiting = "44444444-4444-4444-8444-444444444444";
  const showing = "77777777-7777-4777-8777-777777777777";
  const page = (id: string, url: string) =>
    ({ id, conversationId, url, title: url, loading: false, canBack: false, canForward: false, generation: 1, document: 1, viewport: { mode: "fit" }, controlled: false }) as BrowserTab;
  const store = store_({
      open: true,
      view: "side",
      active: showing,
      tabs: [
        { id: waiting, type: "browser", title: "Saved", owner: conversationId, browser: { conversationId, url: "https://example.test/saved" } },
        { id: showing, type: "browser", title: "Shown", owner: conversationId, browser: { conversationId } },
      ],
  });
  await store.load();
  store.focus(conversationId);
  const first = page("66666666-6666-4666-8666-666666666666", "https://example.test/one");
  const second = page("88888888-8888-4888-8888-888888888888", "https://example.test/two");
  store.syncBrowser({ available: true, active: {}, passwordStorage: false, tabs: [first, second] });
  const tabs = store.state.get().tabs;
  expect(tabs.find((t) => t.id === waiting)?.browser).toEqual({ conversationId, url: "https://example.test/saved" });
  expect(tabs.find((t) => t.id === showing)?.browser?.tabId).toBe(first.id);
  expect(tabs.some((t) => t.browser?.tabId === second.id && t.id !== waiting && t.id !== showing)).toBe(true);
});

it("a page does not go into an empty tab left in another chat's panel", async () => {
  const conversationId = "33333333-3333-4333-8333-333333333333";
  const elsewhere = "99999999-9999-4999-8999-999999999999";
  const store = store_({
      open: true,
      view: "side",
      tabs: [{ id: elsewhere, type: "browser", title: "Nuova scheda", owner: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", browser: { conversationId } }],
  });
  await store.load();
  store.focus(conversationId);
  const page = { id: "66666666-6666-4666-8666-666666666666", conversationId, url: "https://example.test/one", title: "One", loading: false, canBack: false, canForward: false, generation: 1, document: 1, viewport: { mode: "fit" }, controlled: false } as BrowserTab;
  store.syncBrowser({ available: true, active: {}, passwordStorage: false, tabs: [page] });
  const tabs = store.state.get().tabs;
  expect(tabs.some((t) => t.browser?.tabId === page.id && t.id !== elsewhere)).toBe(true);
});
