// Wave P3-C: the granular selectors of ui.tsx, counted in real renders (React 19, react-dom's own
// client root, act). There is no DOM library in this repository: the components under test draw
// nothing (`null`), so a root needs only a container React can listen on and a document to ask
// for the focus, given here.
import { act, createElement, Fragment, useEffect, type ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { Cell } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";

const listeners = { addEventListener() {}, removeEventListener() {} };
const fakeDocument = { nodeType: 9, nodeName: "#document", activeElement: null, body: null, documentElement: null, defaultView: null as unknown, ...listeners };
const container = () => ({
  nodeType: 1,
  nodeName: "DIV",
  tagName: "DIV",
  namespaceURI: "http://www.w3.org/1999/xhtml",
  ownerDocument: fakeDocument,
  firstChild: null,
  textContent: "",
  ...listeners,
});

const g = globalThis as Record<string, unknown>;
beforeAll(() => {
  g.IS_REACT_ACT_ENVIRONMENT = true;
  if (!("window" in g)) g.window = globalThis;
  if (!("document" in g)) g.document = fakeDocument;
  if (!("HTMLIFrameElement" in g)) g.HTMLIFrameElement = class {};
  fakeDocument.defaultView = globalThis;
});

const { createRoot } = await import("react-dom/client");
const ui = await import("../ui");
const { useCellSelector, useConversation, useConversationsIn, useConversationTitles, sameItems, sameEntries, shallowEqual, pickConversations, findConversation } = ui;

const chat = (id: string, over: Partial<Conversation> = {}) => ({ id, title: `Chat ${id}`, provider: "claude", cwd: "/p", state: "idle", updatedAt: 1, ...over }) as Conversation;

const roots: { unmount(): void }[] = [];
function mount(element: ReactElement) {
  const root = createRoot(container() as unknown as Element);
  roots.push(root);
  act(() => root.render(element));
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
});

/** A component that records each render and what it read, and draws nothing. */
function probe<P, R>(read: (props: P) => R) {
  const seen: R[] = [];
  const Probe = (props: P) => {
    seen.push(read(props));
    return null;
  };
  return { Probe, seen };
}

/** The client's list as a push changes it: the one record replaced, every other kept. */
const replace = (cell: Cell<Conversation[]>, next: Conversation) => cell.set(cell.get().map((c) => (c.id === next.id ? next : c)));

describe("useConversation", () => {
  it("control: `useCell(client.conversations).find(…)` draws at every change of any chat", () => {
    const client = { conversations: new Cell<Conversation[]>([chat("a"), chat("b")]) };
    const { Probe, seen } = probe(() => ui.useCell(client.conversations).find((c) => c.id === "a"));
    mount(createElement(Probe));
    act(() => replace(client.conversations, chat("b", { title: "B renamed" })));
    act(() => replace(client.conversations, chat("b", { state: "running" })));
    // What the granular hooks below take away: two renders for a chat it does not show.
    expect(seen).toHaveLength(3);
    expect(seen[2]).toBe(seen[0]);
  });

  it("draws again for its own chat, never for another chat of the list", () => {
    const client = { conversations: new Cell<Conversation[]>([chat("a"), chat("b"), chat("c")]) };
    const { Probe, seen } = probe(({ id }: { id: string }) => useConversation(client, id));
    mount(createElement(Probe, { id: "a" }));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.title).toBe("Chat a");

    act(() => replace(client.conversations, chat("b", { title: "B renamed" })));
    act(() => replace(client.conversations, chat("c", { state: "running" })));
    act(() => client.conversations.set([...client.conversations.get(), chat("d")]));
    expect(seen).toHaveLength(1);

    const renamed = chat("a", { title: "A renamed" });
    act(() => replace(client.conversations, renamed));
    expect(seen).toHaveLength(2);
    expect(seen[1]).toBe(renamed);
  });

  it("follows a new id at once, and that chat's changes after it (no stale closure)", () => {
    const client = { conversations: new Cell<Conversation[]>([chat("a"), chat("b")]) };
    const { Probe, seen } = probe(({ id }: { id: string }) => useConversation(client, id)?.title);
    const root = mount(createElement(Probe, { id: "a" }));
    act(() => root.render(createElement(Probe, { id: "b" })));
    expect(seen.at(-1)).toBe("Chat b");
    const count = seen.length;

    // The chat it watched before moves nothing now; the one it watches does.
    act(() => replace(client.conversations, chat("a", { title: "A again" })));
    expect(seen).toHaveLength(count);
    act(() => replace(client.conversations, chat("b", { title: "B again" })));
    expect(seen).toHaveLength(count + 1);
    expect(seen.at(-1)).toBe("B again");
  });

  it("says none for no id or a chat not in the list, and the chat once it comes", () => {
    const client = { conversations: new Cell<Conversation[]>([chat("a")]) };
    const { Probe, seen } = probe(({ id }: { id?: string }) => useConversation(client, id));
    const root = mount(createElement(Probe, {}));
    expect(seen.at(-1)).toBeUndefined();
    act(() => root.render(createElement(Probe, { id: "z" })));
    expect(seen.at(-1)).toBeUndefined();
    const count = seen.length;
    act(() => replace(client.conversations, chat("a", { title: "other" })));
    expect(seen).toHaveLength(count);
    const z = chat("z");
    act(() => client.conversations.set([z, ...client.conversations.get()]));
    expect(seen.at(-1)).toBe(z);
  });

  it("draws once per change even when two components watch the same chat", () => {
    const client = { conversations: new Cell<Conversation[]>([chat("a"), chat("b")]) };
    const one = probe(() => useConversation(client, "a"));
    const two = probe(() => useConversation(client, "b"));
    mount(createElement(Fragment, null, createElement(one.Probe), createElement(two.Probe)));
    act(() => replace(client.conversations, chat("a", { title: "x" })));
    expect(one.seen).toHaveLength(2);
    expect(two.seen).toHaveLength(1);
  });
});

describe("useCellSelector", () => {
  it("with a custom `equal`, an equivalent derived value draws nothing", () => {
    const cell = new Cell({ items: [1, 2, 3], other: 0 });
    let effects = 0;
    const { Probe, seen } = probe(() => {
      // Inline selector and a new array each time: `sameItems` keeps the reference.
      const evens = useCellSelector(cell, (v) => v.items.filter((n) => n % 2 === 0), sameItems);
      useEffect(() => void effects++, [evens]);
      return evens;
    });
    mount(createElement(Probe));
    expect(seen).toHaveLength(1);
    act(() => cell.set({ ...cell.get(), other: 1 }));
    act(() => cell.set({ items: [1, 2, 3, 5], other: 2 }));
    expect(seen).toHaveLength(1);
    expect(effects).toBe(1);
    act(() => cell.set({ items: [2, 4], other: 3 }));
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual([2, 4]);
    expect(effects).toBe(2);
  });

  it("without `equal`, compares by Object.is: a primitive pick draws only when it moves", () => {
    const cell = new Cell({ count: 1, noise: 0 });
    const { Probe, seen } = probe(() => useCellSelector(cell, (v) => v.count));
    mount(createElement(Probe));
    act(() => cell.set({ count: 1, noise: 1 }));
    act(() => cell.set({ count: 1, noise: 2 }));
    expect(seen).toEqual([1]);
    act(() => cell.set({ count: 2, noise: 2 }));
    expect(seen).toEqual([1, 2]);
  });

  it("a parent's render with an inline selector hands the same reference down while equal", () => {
    const cell = new Cell({ a: 1, b: 2 });
    const { Probe, seen } = probe(({ tick: _ }: { tick: number }) => useCellSelector(cell, (v) => ({ a: v.a }), shallowEqual));
    const root = mount(createElement(Probe, { tick: 0 }));
    act(() => root.render(createElement(Probe, { tick: 1 })));
    act(() => root.render(createElement(Probe, { tick: 2 })));
    expect(seen).toHaveLength(3);
    expect(seen[1]).toBe(seen[0]);
    expect(seen[2]).toBe(seen[0]);
  });

  it("never loops when the selector makes a new object at each call", () => {
    const cell = new Cell(0);
    const { Probe, seen } = probe(() => useCellSelector(cell, (v) => ({ v })));
    mount(createElement(Probe));
    act(() => cell.set(1));
    // One render per change of the cell: the snapshot is the same reference while the cell is.
    expect(seen.map((s) => s.v)).toEqual([0, 1]);
  });

  it("reads the new cell when the cell itself is swapped", () => {
    const first = new Cell("one"),
      second = new Cell("two");
    const { Probe, seen } = probe(({ cell }: { cell: Cell<string> }) => useCellSelector(cell, (v) => v.toUpperCase()));
    const root = mount(createElement(Probe, { cell: first }));
    act(() => root.render(createElement(Probe, { cell: second })));
    expect(seen.at(-1)).toBe("TWO");
    const count = seen.length;
    act(() => first.set("ignored"));
    expect(seen).toHaveLength(count);
    act(() => second.set("three"));
    expect(seen.at(-1)).toBe("THREE");
  });
});

describe("useConversationsIn and useConversationTitles", () => {
  it("a subset by ids draws only when one of its chats changes", () => {
    const client = { conversations: new Cell<Conversation[]>([chat("a"), chat("b"), chat("c")]) };
    const { Probe, seen } = probe(() => useConversationsIn(client, ["a", "c", undefined, "a"]));
    mount(createElement(Probe));
    expect(seen[0]?.map((c) => c.id)).toEqual(["a", "c"]);
    act(() => replace(client.conversations, chat("b", { title: "moved" })));
    // A new order of the list (another chat's time) keeps the ids' order: nothing to draw.
    act(() => client.conversations.set([...client.conversations.get()].reverse()));
    expect(seen).toHaveLength(1);
    act(() => replace(client.conversations, chat("c", { title: "C!" })));
    expect(seen).toHaveLength(2);
    expect(seen[1]?.[1]?.title).toBe("C!");
  });

  it("with members, a group's members are watched too", () => {
    const group = chat("g", { group: { members: ["m1", "m2"], createdBy: "m1", budget: 3 } } as Partial<Conversation>);
    const client = { conversations: new Cell<Conversation[]>([group, chat("m1"), chat("m2"), chat("x")]) };
    const { Probe, seen } = probe(() => useConversationsIn(client, ["g"], true));
    mount(createElement(Probe));
    expect(seen[0]?.map((c) => c.id)).toEqual(["g", "m1", "m2"]);
    act(() => replace(client.conversations, chat("x", { title: "elsewhere" })));
    expect(seen).toHaveLength(1);
    act(() => replace(client.conversations, chat("m2", { title: "member renamed" })));
    expect(seen).toHaveLength(2);
  });

  it("titles draw again for a title, not for a chat's state", () => {
    const client = { conversations: new Cell<Conversation[]>([chat("a"), chat("b")]) };
    const { Probe, seen } = probe(() => useConversationTitles(client));
    mount(createElement(Probe));
    act(() => replace(client.conversations, chat("a", { state: "running", updatedAt: 9 })));
    expect(seen).toHaveLength(1);
    act(() => replace(client.conversations, chat("b", { title: "New title" })));
    expect(seen).toHaveLength(2);
    expect(seen[1]?.get("b")).toBe("New title");
  });
});

describe("the pure helpers", () => {
  it("find and pick as `find` would, the first record of an id", () => {
    const first = chat("a", { title: "first" }),
      list = [first, chat("a", { title: "second" }), chat("b")];
    expect(findConversation(list, "a")).toBe(first);
    expect(findConversation(list, "")).toBeUndefined();
    expect(findConversation(list, undefined)).toBeUndefined();
    expect(pickConversations(list, ["b", "a", "zz", null]).map((c) => c.title)).toEqual(["Chat b", "first"]);
  });

  it("equalities", () => {
    expect(sameItems([1, 2], [1, 2])).toBe(true);
    expect(sameItems([1, 2], [2, 1])).toBe(false);
    expect(sameEntries(new Map([["a", 1]]), new Map([["a", 1]]))).toBe(true);
    expect(sameEntries(new Map([["a", 1]]), new Map([["b", 1]]))).toBe(false);
    expect(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "x" })).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 1, b: undefined } as { a: number })).toBe(false);
  });
});
