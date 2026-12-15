import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cell } from "@cadrega/client";
import { SIDEBAR_REFUSAL_WORDS, type Conversation } from "@cadrega/contracts";
import type { CxItem } from "./CxMenu";
import { LATER_PASSED, laterItems, noteRequest, remindRequest } from "./laterMenu";
import { sidebarStore } from "./sidebarState";

/** A row of a menu, as the menus' items are. */
type Item = { label: string; shortcut?: string; onSelect?: () => void; submenu?: CxItem[] };
const chat = (id: string, patch: Partial<Conversation> = {}) => ({ id, title: id, cwd: "/tmp/p", provider: "codex", model: "m", state: "idle", runId: null, updatedAt: 0, ...patch }) as Conversation;
/** A page's client whose core applies the sidebar's ops; what it was sent, and what the page said. */
function page() {
  const sent: unknown[] = [];
  let revision = 1;
  const client = {
    transport: { clientId: "page" },
    request: async (r: { method: string; ops?: unknown[] }) => {
      if (r.method === "sidebar.apply") sent.push(...(r.ops ?? []));
      return r.method === "sidebar.get" ? null : { revision: ++revision };
    },
    pushes: new Set(),
    error: new Cell<string | null>(null),
  } as never as { error: Cell<string | null> };
  return { client: client as never, error: client.error, sent };
}
const labels = (items: CxItem[]) => items.map((i) => ("label" in i ? i.label : "|"));
const find = (items: CxItem[], label: string) => items.find((i) => "label" in i && i.label === label) as Item;

describe("«Per dopo» in a chat's menus", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("a chat not saved offers «Per dopo» and «Ricordamelo ›»; a saved one «Togli da Per dopo» and «Nota…»", () => {
    const p = page();
    const items = laterItems(p.client, chat("a"));
    expect(labels(items)).toEqual(["Per dopo", "Ricordamelo"]);
    find(items, "Per dopo").onSelect!();
    expect(labels(laterItems(p.client, chat("a")))).toEqual(["Togli da Per dopo", "Ricordamelo", "Nota…"]);
    find(laterItems(p.client, chat("a")), "Nota…").onSelect!();
    expect(noteRequest.get()).toBe("a");
    const remind = find(laterItems(p.client, chat("a")), "Ricordamelo").submenu!;
    expect(labels(remind).slice(-2)).toEqual(["|", "Scegli…"]);
    find(remind, "Scegli…").onSelect!();
    expect(remindRequest.get()).toBe("a");
  });

  it("a preset whose time passed while the menu stayed open says so, and saves nothing", () => {
    vi.setSystemTime(new Date(2026, 11, 1, 17, 59, 30));
    const p = page();
    const presets = find(laterItems(p.client, chat("b")), "Ricordamelo").submenu!;
    const evening = find(presets, "Stasera");
    expect(evening.shortcut).toBe("18:00");
    vi.setSystemTime(new Date(2026, 11, 1, 18, 0, 30));
    evening.onSelect!();
    expect(p.error.get()).toBe(LATER_PASSED);
    expect(sidebarStore(p.client).state.get().later).toEqual([]);
    // A span counts from the moment it is picked: «Fra 1 ora» still saves.
    find(presets, "Fra 1 ora").onSelect!();
    expect(sidebarStore(p.client).state.get().later.map((l) => [l.id, l.until])).toEqual([["b", new Date(2026, 11, 1, 19, 0, 30).getTime()]]);
  });

  it("nothing for a chat that cannot be saved: a Bot, a group, an archived chat, a started chat not shown", () => {
    const p = page();
    expect(laterItems(p.client, chat("bot", { bot: { name: "B" } as never }))).toEqual([]);
    expect(laterItems(p.client, chat("group", { group: { members: [] } as never }))).toEqual([]);
    expect(laterItems(p.client, chat("started", { orchestra: { parent: "x", root: "x", depth: 1, key: "k", context: "fresh" } as never }))).toEqual([]);
    sidebarStore(p.client).archive(["old"]);
    expect(laterItems(p.client, chat("old"))).toEqual([]);
    // A started chat the person chose to show is a chat like any other.
    expect(labels(laterItems(p.client, chat("shown", { orchestra: { parent: "x", root: "x", depth: 1, key: "k", context: "fresh", shown: true } as never })))).toEqual(["Per dopo", "Ricordamelo"]);
  });

  it("a save the core refuses is said in the core's words, and the page goes back to what the core holds", async () => {
    vi.useRealTimers();
    const words = "I Bot, i gruppi e le chat avviate da un agente e non mostrate nella sidebar non si salvano per dopo.";
    const error = new Cell<string | null>(null);
    const client = {
      transport: { clientId: "page" },
      request: async (r: { method: string }) => {
        if (r.method === "sidebar.apply") throw new Error(words);
        return null;
      },
      pushes: new Set(),
      error,
    } as never;
    find(laterItems(client, chat("c")), "Per dopo").onSelect!();
    await vi.waitFor(() => expect(error.get()).toBe(words));
    expect(sidebarStore(client).state.get().later).toEqual([]);
  });

  it("a save the page's own arrangement refuses is said in the core's words and not sent: 500 already saved, an archived chat", async () => {
    vi.useRealTimers();
    const p = page();
    const store = sidebarStore(p.client);
    for (let i = 0; i < 500; i++) store.setLater(`s${i}`, true);
    await vi.waitFor(() => expect(p.sent.length).toBe(500));
    find(laterItems(p.client, chat("one-more")), "Per dopo").onSelect!();
    expect(p.error.get()).toBe(SIDEBAR_REFUSAL_WORDS.later_full);
    expect(store.state.get().later.some((l) => l.id === "one-more")).toBe(false);
    // A form asks not to have it said for it: it says it beside its fields (LaterDialog.tsx).
    p.error.set(null);
    store.archive(["gone"]);
    expect(store.remind("gone", Date.now() + 3_600_000, false)).toBe("later_archived");
    expect(p.error.get()).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    const saves = p.sent.filter((o) => {
      const op = o as { type: string; id: string };
      return (op.type === "chat.later" || op.type === "chat.remind") && (op.id === "one-more" || op.id === "gone");
    });
    expect(saves).toEqual([]);
    // A pin past 500, before the same silence, is said too.
    for (let i = 0; i < 500; i++) store.togglePin(`p${i}`);
    store.togglePin("p-one-more");
    expect(p.error.get()).toBe(SIDEBAR_REFUSAL_WORDS.pins_full);
  });
});
