import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Client } from "@cadrega/client";
import { workspacePanel, type Push } from "@cadrega/contracts";
import { WorkspaceStore } from "../../../apps/renderer/src/workspaceState";
import { SidebarStore } from "../../../apps/renderer/src/sidebarState";
import { fakeCore } from "./testing/core";

const A = "0a0a0a0a-0000-4000-8000-00000000000a";
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
/** Lets every batch on its way reach the core and come back. */
const settle = () => vi.advanceTimersByTimeAsync(100);
const titles = (store: WorkspaceStore) => store.state.get().tabs.map((t) => t.title);
const applies = (core: ReturnType<typeof fakeCore>) =>
  core.requests.filter((r) => r.method === "workspace.apply") as unknown as { ops: { type: string }[]; seq: number }[];
const tell = (page: Client, push: Push) => {
  for (const fn of page.pushes) fn(push);
};

async function twoPages() {
  const core = fakeCore(),
    one = new WorkspaceStore(core.page()),
    two = new WorkspaceStore(core.page());
  await Promise.all([one.load(), two.load()]);
  one.focus(A);
  two.focus(A);
  await settle();
  return { core, one, two };
}

it("two pages editing the same chat's panel at once end with the same tabs as the core", async () => {
  const { core, one, two } = await twoPages();
  // Each page's push reaches the other only after both have changed.
  core.holding = true;
  one.openTool("canvas");
  two.openTool("terminal");
  two.setSwapped(true);
  expect(titles(one)).toEqual(["Canvas"]);
  expect(titles(two)).toEqual(["Terminale"]);
  await settle();
  core.deliver();
  const held = (await core.workspace.get()).doc;
  expect(held.tabs.map((t) => t.title)).toEqual(["Canvas", "Terminale"]);
  for (const page of [one, two]) {
    expect(titles(page)).toEqual(["Canvas", "Terminale"]);
    expect(page.state.get().swapped).toBe(true);
    expect(page.panel(A)).toEqual(workspacePanel(held, A));
  }
  // Both chose the tab each opened; the core kept the last one asked for.
  expect(one.state.get().active).toBe(held.layouts[A]!.active);
});

it("recognises its own push, before or after the answer, and applies nothing twice", async () => {
  const { core, one, two } = await twoPages();
  one.openTool("canvas");
  one.openTool("terminal");
  one.openTool("review");
  await settle();
  const [canvas, terminal, review] = one.state.get().tabs.map((t) => t.id);
  // Its push comes before its answer here: moving twice would be another order.
  one.move(canvas!, review!);
  await settle();
  expect(titles(one)).toEqual(["Terminale", "Revisione", "Canvas"]);
  // And after the answer.
  core.holding = true;
  one.move(terminal!, canvas!);
  await settle();
  expect(titles(one)).toEqual(["Revisione", "Canvas", "Terminale"]);
  core.deliver();
  expect(titles(one)).toEqual(["Revisione", "Canvas", "Terminale"]);
  expect(titles(two)).toEqual(titles(one));
  expect((await core.workspace.get()).doc.tabs.map((t) => t.title)).toEqual(titles(one));
});

it("keeps a tab that did not change the same object when the core's document arrives", async () => {
  const { one, two } = await twoPages();
  one.openTool("canvas");
  await settle();
  const before = one.state.get().tabs[0];
  two.openTool("terminal");
  await settle();
  expect(one.state.get().tabs[0]).toBe(before);
});

it("after a reconnection reads the document afresh and keeps its own changes not yet sent on top", async () => {
  const { core, one, two } = await twoPages();
  core.holding = true;
  two.openTool("terminal");
  await settle();
  // The push never arrives (the connection dropped); one changes something meanwhile.
  core.discard();
  core.holding = false;
  one.openTool("canvas");
  expect(titles(one)).toEqual(["Canvas"]);
  // The transport's reset: the document read afresh, its canvas still on top.
  tell((one as unknown as { client: Client }).client, { type: "reset" });
  await vi.advanceTimersByTimeAsync(0);
  expect(titles(one)).toEqual(["Terminale", "Canvas"]);
  await settle();
  expect(titles(one)).toEqual(["Terminale", "Canvas"]);
  expect(titles(two)).toEqual(["Terminale", "Canvas"]);
});

it("sends a batch again after a timeout under the same number, and the core applies it once", async () => {
  const core = fakeCore(),
    page = core.page(),
    request = page.request;
  let lost = 1;
  page.request = (async (command: { method: string }) => {
    const answer = await request(command as never);
    // The core applied it, but the answer never arrived.
    if (command.method === "workspace.apply" && lost-- > 0)
      throw new DOMException("The operation timed out.", "TimeoutError");
    return answer;
  }) as Client["request"];
  const store = new WorkspaceStore(page);
  await store.load();
  store.openTool("canvas");
  await vi.advanceTimersByTimeAsync(2000);
  const sent = applies(core);
  expect(sent).toHaveLength(2);
  expect(sent[0]!.seq).toBe(sent[1]!.seq);
  expect((await core.workspace.get()).doc.tabs).toHaveLength(1);
  expect(titles(store)).toEqual(["Canvas"]);
  expect(page.error.get()).toBeNull();
});

it("goes back to the core's document when the core refuses a batch", async () => {
  const core = fakeCore(),
    page = core.page(),
    store = new WorkspaceStore(page);
  await store.load();
  store.openTool("canvas");
  await settle();
  // A page id that is no tab id the file accepts: the core refuses the batch.
  store.syncBrowser({
    available: true,
    passwordStorage: true,
    active: {},
    tabs: [{ id: "not-a-tab-id", conversationId: A, url: "https://x.test", title: "X", controlled: false } as never],
  });
  const every = () => store.tabs.get().map((t) => t.title);
  expect(every()).toEqual(["Canvas", "X"]);
  await settle();
  expect(every()).toEqual(["Canvas"]);
  expect(page.error.get()).toMatch(/Invalid|invalid|regex|pattern/);
});

it("follows the divider here while it is dragged and sends one width when it is let go", async () => {
  const { core, one, two } = await twoPages();
  one.openTool("canvas");
  await settle();
  const before = applies(core).length;
  for (const width of [500, 520.4, 610]) one.previewWidth(width);
  await settle();
  expect(one.state.get().width).toBe(610);
  expect(two.state.get().width).toBe(474);
  expect(applies(core)).toHaveLength(before);
  one.setWidth(612);
  await settle();
  expect(applies(core).slice(before).map((r) => r.ops.map((op) => op.type))).toEqual([["width.set"]]);
  expect(two.state.get().width).toBe(612);
  expect(one.state.get().width).toBe(612);
});

it("a page that only follows a chat acts on its panel and sends nothing for following it", async () => {
  const { core, one, two } = await twoPages();
  const before = applies(core).length;
  two.follow("bbbbbbbb-0000-4000-8000-00000000000b");
  await settle();
  expect(applies(core)).toHaveLength(before);
  two.showExecution(null);
  await settle();
  one.focus("bbbbbbbb-0000-4000-8000-00000000000b");
  expect(titles(one)).toEqual(["Subagenti"]);
});

it("two pages arranging the sidebar at once keep both changes", async () => {
  const core = fakeCore({ sidebar: { pinned: ["old"] } }),
    one = new SidebarStore(core.page()),
    two = new SidebarStore(core.page());
  await Promise.all([one.load(), two.load()]);
  expect(one.state.get().pinned).toEqual(["old"]);
  core.holding = true;
  one.togglePin("a");
  two.togglePin("b");
  two.toggleArchived("old");
  one.setWidth(300);
  one.setHidden(true);
  await settle();
  core.deliver();
  for (const page of [one, two])
    expect(page.state.get()).toMatchObject({ pinned: ["b", "a"], archived: ["old"], width: 300, hidden: true });
  expect(core.files.sidebar.value).toMatchObject({ pinned: ["b", "a"], width: 300, hidden: true });
  expect(one.ready.get()).toBe(true);
});
