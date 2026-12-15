import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { BrowserPageState } from "../../packages/contracts/src/browser-remote";
import { emptyWorkspace, type WorkspaceDoc } from "../../packages/contracts/src/workspace-state";
import { BrowserObservation, doorOf, frameText, type BrowserDoor } from "./browser-observe";

/**
 * Delivery 3, the observation of another Computer's browser in this Mac's helper for it
 * (browser-observe.ts): fed by that Computer's door alone, answered with `owner`, `watch` and its own
 * `revision` always, a trusted `controlling`, and the native bar's commands sent on as drawn.
 */
const M = "11111111-1111-4111-8111-111111111111",
  P = "22222222-2222-4222-8222-222222222222",
  OTHER = "33333333-3333-4333-8333-333333333333";
const PAGE1 = "44444444-4444-4444-8444-444444444444",
  PAGE2 = "55555555-5555-4555-8555-555555555555",
  PAGE3 = "66666666-6666-4666-8666-666666666666";
const ME = { computer: "K".repeat(43), window: "w-here" };

function doc(): WorkspaceDoc {
  const base = emptyWorkspace();
  return {
    ...base,
    tabs: [
      { id: "row-pinned", type: "browser", title: "Fissata", owner: P, pinned: true, browser: { tabId: PAGE3, conversationId: P, url: "https://pinned.example/" } },
      { id: "row-1", type: "browser", title: "Contatore", owner: M, browser: { tabId: PAGE1, conversationId: M, url: "http://localhost:5173/" } },
      { id: "row-media", type: "media", title: "Media", owner: M },
      { id: "row-2", type: "browser", title: "Salvata", owner: M, browser: { tabId: PAGE2, conversationId: M, url: "https://saved.example/" } },
      { id: "row-other", type: "browser", title: "Altra chat", owner: OTHER, browser: { tabId: PAGE2, conversationId: OTHER } },
    ] as WorkspaceDoc["tabs"],
  };
}
const state = (pageId: string, chat: string, over: Partial<BrowserPageState> = {}): BrowserPageState => ({
  pageId,
  pageLife: 1,
  conversationId: chat,
  url: "http://localhost:5173/",
  title: "Contatore",
  document: 2,
  geometry: 1,
  viewport: { width: 1280, height: 800, scale: 1 },
  controlGeneration: 3,
  holder: { kind: "agent" },
  held: null,
  takenOver: false,
  agentWaiting: false,
  back: false,
  forward: false,
  loading: false,
  ...over,
});

/** That Computer's door, played: what it answers, what it was asked, its events. */
function fakeDoor(over: { access?: Awaited<ReturnType<BrowserDoor["request"]>> } = {}) {
  const asked: Record<string, unknown>[] = [];
  const order: string[] = [];
  let on: Parameters<BrowserDoor["events"]>[0] | undefined;
  let stopped = 0;
  const answers: Record<string, (c: Record<string, unknown>) => Awaited<ReturnType<BrowserDoor["request"]>>> = {
    "workspace.get": () => ({ ok: true, result: { workspace: doc(), revision: 7 } }),
    "browser.access": () => over.access ?? { ok: true, result: { allowed: true, setOn: "Impostazioni › Computer" } },
    "browser.state": (c) => ({ ok: true, result: { states: c.conversationId === M ? [state(PAGE1, M)] : c.conversationId === P ? [state(PAGE3, P)] : [], you: ME } }),
  };
  const door: BrowserDoor = {
    async request(command) {
      asked.push(command);
      order.push(`request ${command.method}`);
      const answer = answers[command.method as string];
      return answer ? answer(command) : { ok: false, status: 403 };
    },
    events(handlers) {
      order.push("events");
      on = handlers;
      return () => void stopped++;
    },
  };
  return { door, asked, order, answers, push: (p: Record<string, unknown>) => on!.push(p), open: () => on!.open(), close: () => on!.close?.(), stopped: () => stopped };
}
const settle = () => new Promise((r) => setTimeout(r, 0));
function observed(over?: Parameters<typeof fakeDoor>[0]) {
  const said: Record<string, any>[] = [];
  const door = fakeDoor(over);
  const clip = { text: "", written: [] as string[], read: async () => clip.text, write: async (t: string) => void clip.written.push(t) };
  const time = { now: 10_000 };
  const observation = new BrowserObservation(door.door, (m) => void said.push(m), clip, () => time.now);
  return { ...door, observation, said, clip, time, of: (type: string) => said.filter((m) => m.type === type) };
}

describe("the observation of another Computer's browser, in this Mac's helper", () => {
  it("subscribes to the events before reading, then says the chat's tabs in its panel's order", async () => {
    const o = observed();
    o.observation.observe(M, 1);
    await settle();
    expect(o.order[0]).toBe("events");
    const [tabs] = o.of("browser.tabs");
    expect(tabs).toMatchObject({ owner: M, watch: 1, access: "on" });
    expect(tabs.rows).toEqual([
      { id: "row-pinned", tabOwner: P, pageChat: P, pageId: PAGE3, pinned: true, title: "Fissata", url: "https://pinned.example/" },
      { id: "row-1", tabOwner: M, pageChat: M, pageId: PAGE1, pinned: false, title: "Contatore", url: "http://localhost:5173/" },
      // A row with no live page: only its saved address (watching never reopens the site).
      { id: "row-2", tabOwner: M, pageChat: M, pageId: null, pinned: false, title: "Salvata", url: "https://saved.example/" },
    ]);
    // The states of the chats the rows show, the pinned row's chat too.
    expect(o.asked.filter((c) => c.method === "browser.state").map((c) => c.conversationId).sort()).toEqual([M, P].sort());
  });

  it("says each live tab's state, with the row's id; `controlling` only from who that Computer says this window is", async () => {
    const o = observed();
    o.answers["browser.state"] = (c) => ({
      ok: true,
      result: { states: c.conversationId === M ? [state(PAGE1, M, { holder: { kind: "remote", ...ME } })] : [state(PAGE3, P, { holder: { kind: "remote", computer: ME.computer, window: "another" } })], you: ME },
    });
    o.observation.observe(M, 1);
    await settle();
    const states = o.of("browser.state");
    expect(states.map((s) => [s.id, s.pageId, s.controlling])).toEqual([
      ["row-pinned", PAGE3, false],
      ["row-1", PAGE1, true],
    ]);
    // Without that Computer's word on who this window is, this window holds nothing.
    const blind = observed();
    blind.answers["browser.state"] = () => ({ ok: true, result: { states: [state(PAGE1, M, { holder: { kind: "remote", ...ME } })] } });
    blind.observation.observe(M, 1);
    await settle();
    expect(blind.of("browser.state").every((s) => s.controlling === false)).toBe(true);
  });

  it("numbers everything it says inside an observation with its own growing count, never the document's revision", async () => {
    const o = observed();
    o.observation.observe(M, 1);
    await settle();
    o.push({ type: "workspace", workspace: doc(), revision: 3 }); // an older revision: not taken
    o.push({ type: "workspace", workspace: { ...doc(), tabs: doc().tabs.slice(0, 2) }, revision: 8 });
    const seqs = o.said.map((m) => m.revision);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(o.of("browser.tabs").at(-1)!.rows.map((r: { id: string }) => r.id)).toEqual(["row-pinned", "row-1"]);
    // A new observation counts from the start again.
    o.observation.observe(M, 2);
    await settle();
    expect(o.said.at(-1)!.watch).toBe(2);
    expect(o.of("browser.tabs").at(-1)!.revision).toBe(1);
  });

  it("follows the pushes: a page's state (its row's id), a page that closed, the switch turned off, a reconnection", async () => {
    const o = observed();
    o.observation.observe(M, 1);
    await settle();
    o.said.length = 0;
    o.push({ type: "browserState", state: state(PAGE1, M, { loading: true }) });
    expect(o.said.map((m) => [m.type, m.id, m.loading])).toEqual([["browser.state", "row-1", true]]);
    // Another chat's page: not this observation's.
    o.push({ type: "browserState", state: state(PAGE2, OTHER) });
    expect(o.said).toHaveLength(1);
    // Closed: the row keeps only its saved address.
    o.push({ type: "browserState", state: state(PAGE1, M, { closed: true }) });
    expect(o.of("browser.tabs").at(-1)!.rows.find((r: { id: string }) => r.id === "row-1").pageId).toBeNull();
    // The switch off: read again, the tabs listed, no state.
    o.answers["browser.access"] = () => ({ ok: true, result: { allowed: false, setOn: "Impostazioni › Computer" } });
    o.said.length = 0;
    o.push({ type: "browserAccess", access: { allowed: false, setOn: "Impostazioni › Computer" } });
    await settle();
    expect(o.of("browser.tabs").at(-1)).toMatchObject({ access: "off" });
    expect(o.of("browser.state")).toEqual([]);
    // A reconnection reads everything again.
    const before = o.asked.length;
    o.open();
    await settle();
    expect(o.asked.slice(before).map((c) => c.method)).toContain("workspace.get");
  });

  it("an older Computer (its door has no such read): titles and addresses listed, `old`", async () => {
    const o = observed({ access: { ok: false, status: 403 } });
    o.observation.observe(M, 1);
    await settle();
    expect(o.of("browser.tabs")[0]).toMatchObject({ access: "old" });
    expect(o.of("browser.tabs")[0].rows.every((r: { pageId: unknown }) => r.pageId === null)).toBe(true);
  });

  it("unmounted (owner null): its events stopped, nothing more said; an older read's answer after A→B→A is dropped", async () => {
    const o = observed();
    o.observation.observe(M, 1);
    o.observation.observe(OTHER, 2);
    o.observation.observe(M, 3);
    await settle();
    expect(o.said.filter((m) => m.watch !== 3)).toEqual([]);
    o.observation.observe(null, 4);
    expect(o.stopped()).toBe(1);
    o.said.length = 0;
    o.push({ type: "browserState", state: state(PAGE1, M) });
    expect(o.said).toEqual([]);
  });
});

describe("the native bar's commands, sent on as drawn", () => {
  const target = { exposure: 2, pageId: PAGE1, pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };

  it("take: the generation it saw, for the row's page chat; the answer's state said, with the trusted hold", async () => {
    const o = observed();
    o.observation.observe(M, 1);
    await settle();
    o.answers["browser.take"] = () => ({ ok: true, result: { state: state(PAGE1, M, { holder: { kind: "remote", ...ME }, controlGeneration: 4 }), you: ME } });
    o.said.length = 0;
    await o.observation.control({ type: "browser.control", owner: M, watch: 1, id: "row-1", op: "take", target });
    expect(o.asked.at(-1)).toEqual({ method: "browser.take", conversationId: M, pageId: PAGE1, pageLife: 1, controlGeneration: 3 });
    expect(o.said).toEqual([expect.objectContaining({ type: "browser.state", id: "row-1", controlling: true, controlGeneration: 4 })]);
  });

  it("navigate, back, reload, close: the target as drawn without this window's exposure", async () => {
    const o = observed();
    o.observation.observe(M, 1);
    await settle();
    for (const op of ["back", "reload", "close"] as const) o.answers[`browser.${op}`] = () => ({ ok: true, result: op === "close" ? { done: true } : { state: state(PAGE1, M) } });
    o.answers["browser.navigate"] = () => ({ ok: true, result: { state: state(PAGE1, M) } });
    await o.observation.control({ type: "browser.control", owner: M, watch: 1, id: "row-1", op: "navigate", target, url: "https://example.com/" });
    const { exposure: _e, ...wire } = target;
    expect(o.asked.at(-1)).toEqual({ method: "browser.navigate", conversationId: M, target: wire, url: "https://example.com/" });
    for (const op of ["back", "reload", "close"] as const) {
      await o.observation.control({ type: "browser.control", owner: M, watch: 1, id: "row-1", op, target });
      expect(o.asked.at(-1)).toEqual({ method: `browser.${op}`, conversationId: M, target: wire });
    }
  });

  it("a command's answer that comes after the push of what the command did does not put the page back (a road with a round trip)", async () => {
    const o = observed();
    o.observation.observe(M, 1);
    await settle();
    // «Ricarica»: that Computer answers the page as it was (document 2), then reloads and pushes document 3;
    // on the relay the push overtakes the answer.
    let answer!: (a: Awaited<ReturnType<BrowserDoor["request"]>>) => void;
    o.answers["browser.reload"] = () => new Promise((r) => (answer = r)) as never;
    o.said.length = 0;
    const asked = o.observation.control({ type: "browser.control", owner: M, watch: 1, id: "row-1", op: "reload", target });
    await settle();
    o.push({ type: "browserState", state: state(PAGE1, M, { document: 3 }) });
    answer({ ok: true, result: { state: state(PAGE1, M, { document: 2 }), you: ME } });
    await asked;
    const states = o.said.filter((m) => m.type === "browser.state").map((m) => (m as { document: number }).document);
    expect(states).toEqual([3]);
    expect(o.observation.page("row-1")).toMatchObject({ document: 3 });
    // A push made earlier than the state held (an older generation, document or geometry) is not taken either.
    o.push({ type: "browserState", state: state(PAGE1, M, { document: 3, controlGeneration: 2 }) });
    o.push({ type: "browserState", state: state(PAGE1, M, { document: 2 }) });
    expect(o.observation.page("row-1")).toMatchObject({ document: 3, controlGeneration: 3 });
    // A new life of the page starts its counts again and is taken; a closed page always is.
    o.push({ type: "browserState", state: state(PAGE1, M, { pageLife: 2, document: 1, geometry: 1, controlGeneration: 1 }) });
    expect(o.observation.page("row-1")).toMatchObject({ pageLife: 2, document: 1 });
  });

  it("a refusal said in that Computer's words; a row not listed, gone; a command drawn for another observation, nothing", async () => {
    const o = observed();
    o.observation.observe(M, 1);
    await settle();
    o.answers["browser.take"] = () => ({ ok: false, status: 403, code: "held" });
    o.said.length = 0;
    await o.observation.control({ type: "browser.control", owner: M, watch: 1, id: "row-1", op: "take", target });
    await o.observation.control({ type: "browser.control", owner: M, watch: 1, id: "row-x", op: "take", target });
    expect(o.said).toEqual([
      { type: "browser.refused", owner: M, watch: 1, id: "row-1", op: "take", reason: "held" },
      { type: "browser.refused", owner: M, watch: 1, id: "row-x", op: "take", reason: "gone" },
    ]);
    const asked = o.asked.length;
    await o.observation.control({ type: "browser.control", owner: M, watch: 9, id: "row-1", op: "take", target });
    expect(o.asked).toHaveLength(asked);
  });
});

describe("that Computer's door as this helper reaches it", () => {
  it("POST /rpc with its token; a refusal reads its browser code; no answer is `unavailable`", async () => {
    const seen: Array<[string, RequestInit]> = [];
    const answering = (status: number, body: unknown) =>
      (async (url: string, init: RequestInit) => (seen.push([url, init]), new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch;
    expect(await doorOf("http://127.0.0.1:4100", "tok", answering(200, { result: { allowed: true, setOn: "x" } })).request({ method: "browser.access" })).toEqual({
      ok: true,
      result: { allowed: true, setOn: "x" },
    });
    expect(seen[0]![0]).toBe("http://127.0.0.1:4100/rpc");
    expect((seen[0]![1].headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(await doorOf("http://h", "t", answering(403, { error: "x", browser: { code: "held" } })).request({ method: "browser.take" })).toEqual({ ok: false, status: 403, code: "held" });
    expect(await doorOf("http://h", "t", answering(403, { error: "not admitted" })).request({ method: "browser.access" })).toEqual({ ok: false, status: 403 });
    const failing = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await doorOf("http://h", "t", failing).request({ method: "browser.access" })).toEqual({ ok: false, status: 0, code: "unavailable" });
  });

  it("its events: the door's socket with its token; open on each connection, pushes parsed, a drop retried until stopped", async () => {
    const sockets: Array<{ url: string; ws: any }> = [];
    const make = (url: string) => {
      const ws: any = { close: () => ws.onclose?.() };
      sockets.push({ url, ws });
      return ws as WebSocket;
    };
    const opened: number[] = [];
    const pushes: unknown[] = [];
    const stop = doorOf("http://127.0.0.1:4100", "t o", fetch, make).events({ push: (p) => void pushes.push(p), open: () => void opened.push(1) });
    expect(sockets[0]!.url).toBe("ws://127.0.0.1:4100/events?token=t%20o&conversationId=");
    sockets[0]!.ws.onopen();
    sockets[0]!.ws.onmessage({ data: JSON.stringify({ type: "reset" }) });
    sockets[0]!.ws.onmessage({ data: "not json" });
    expect([opened.length, pushes]).toEqual([1, [{ type: "reset" }]]);
    sockets[0]!.ws.onclose();
    await new Promise((r) => setTimeout(r, 300));
    expect(sockets).toHaveLength(2);
    stop();
    await new Promise((r) => setTimeout(r, 600));
    expect(sockets).toHaveLength(2);
  });
});

describe("what the viewer's stream needs of the observation (browser-viewer.ts)", () => {
  const mine = (o: ReturnType<typeof observed>) =>
    (o.answers["browser.state"] = (c) => ({ ok: true, result: { states: c.conversationId === M ? [state(PAGE1, M, { holder: { kind: "remote", ...ME } })] : [], you: ME } }));

  it("a row's live page now, with the trusted `controlling`; none for a saved row, an unknown one, or the switch off", async () => {
    const o = observed();
    mine(o);
    o.observation.observe(M, 1);
    await settle();
    expect(o.observation.page("row-1")).toEqual({ conversationId: M, pageId: PAGE1, pageLife: 1, document: 2, geometry: 1, controlGeneration: 3, controlling: true });
    expect(o.observation.page("row-2")).toBeNull();
    expect(o.observation.page("nope")).toBeNull();
    o.push({ type: "browserAccess", access: { allowed: false, setOn: "x" } });
    expect(o.observation.page("row-1")).toBeNull();
  });

  it("the commands' session: up on the events' opening, down on their drop (the pages dropped, the viewers told)", async () => {
    const o = observed();
    let told = 0;
    o.observation.onChange(() => told++);
    o.observation.observe(M, 1);
    expect(o.observation.commandsUp()).toBe(false);
    o.open();
    await settle();
    expect(o.observation.commandsUp()).toBe(true);
    expect(o.observation.page("row-1")).not.toBeNull();
    const before = told;
    o.close();
    expect(o.observation.commandsUp()).toBe(false);
    expect(o.observation.page("row-1")).toBeNull();
    expect(told).toBeGreaterThan(before);
    // Unmounted: nothing up.
    o.observation.observe(null, 2);
    expect(o.observation.commandsUp()).toBe(false);
  });

  it("a copy made on a page held from here reaches this Mac's clipboard only right after this window's own gesture there, once (LB-3)", async () => {
    const o = observed();
    mine(o);
    o.answers["browser.clipboard"] = () => ({ ok: true, result: { text: "copiato" } });
    o.observation.observe(M, 1);
    await settle();
    const copied = (holder: Record<string, unknown> = { kind: "remote", ...ME }) => o.push({ type: "browserCopied", conversationId: M, pageId: PAGE1, holder });
    const asked = () => o.asked.filter((c) => c.method === "browser.clipboard");
    // No gesture of this window: that Computer cannot write this Mac's clipboard; nothing is even read.
    copied();
    await settle();
    expect(asked()).toEqual([]);
    // Held by another window: nothing, gesture or not.
    o.observation.gestured(PAGE1);
    copied({ kind: "remote", computer: ME.computer, window: "another" });
    await settle();
    expect(asked()).toEqual([]);
    // Right after this window's press there: read and written, once.
    copied();
    await settle();
    expect(asked()).toEqual([{ method: "browser.clipboard", conversationId: M, pageId: PAGE1 }]);
    expect(o.clip.written).toEqual(["copiato"]);
    copied();
    await settle();
    expect(asked()).toHaveLength(1);
    // A gesture too long ago, or on another page: nothing.
    o.observation.gestured(PAGE1);
    o.time.now += 1600;
    copied();
    o.observation.gestured(PAGE3);
    copied();
    await settle();
    expect(asked()).toHaveLength(1);
    expect(o.clip.written).toEqual(["copiato"]);
    // The scenes' measure: copies accepted, the last one's UTF-16 length, its delay; never the text; refused ones not counted.
    expect(o.observation.copies(PAGE1)).toEqual({ count: 1, units: 7, afterMs: 0 });
    expect(JSON.stringify(o.observation.copies(PAGE1))).not.toContain("copiato");
    o.observation.gestured(PAGE1);
    o.time.now += 400;
    copied();
    await settle();
    expect(o.observation.copies(PAGE1)).toEqual({ count: 2, units: 7, afterMs: 400 });
    expect(o.observation.copies(PAGE3)).toBeNull();
  });

  it("a download of a page held from here is offered by name; another holder's is not", async () => {
    const o = observed();
    mine(o);
    const offers: unknown[] = [];
    o.observation.onDownload((offer) => offers.push(offer));
    o.observation.observe(M, 1);
    await settle();
    const push = { type: "browserDownload", conversationId: M, downloadId: "d1", pageId: PAGE1, name: "report.pdf", size: 10, done: true };
    o.push({ ...push, holder: { kind: "agent" } });
    o.push({ ...push, holder: { kind: "remote", ...ME } });
    expect(offers).toEqual([{ conversationId: M, pageId: PAGE1, downloadId: "d1", name: "report.pdf", size: 10, done: true }]);
  });

  it("«Incolla»: this Mac's clipboard text to the page, with the target as aimed; nothing for an empty clipboard or one over the bound", async () => {
    const o = observed();
    o.answers["browser.paste"] = () => ({ ok: true, result: { done: true } });
    const target = { pageId: PAGE1, pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 };
    expect(await o.observation.paste(M, target)).toBe("empty");
    o.clip.text = "x".repeat(512 * 1024 + 1);
    expect(await o.observation.paste(M, target)).toBe("large");
    o.clip.text = "ciao";
    expect(await o.observation.paste(M, target)).toBeNull();
    expect(o.asked.filter((c) => c.method === "browser.paste")).toEqual([{ method: "browser.paste", conversationId: M, target, text: "ciao" }]);
    o.answers["browser.paste"] = () => ({ ok: false, status: 403, code: "notHolder" });
    expect(await o.observation.paste(M, target)).toBe("notHolder");
  });
});

describe("the first tab of a chat, whatever comes first (Astra's t3-visione: an empty chat, then the agent opens a page)", () => {
  const NEW = "77777777-7777-4777-8777-777777777777";
  const empty = () => ({ ok: true as const, result: { workspace: { ...emptyWorkspace(), tabs: [] }, revision: 1 } });
  const withRow = (revision: number, pageId = NEW) => ({
    type: "workspace",
    revision,
    workspace: { ...emptyWorkspace(), tabs: [{ id: "row-new", type: "browser", title: "Nuova", owner: M, browser: { tabId: pageId, conversationId: M, url: "http://localhost:5173/" } }] },
  });

  it("an empty chat is read all the same: who this window is and the switch are known before its first tab", async () => {
    const o = observed();
    o.answers["workspace.get"] = empty;
    o.answers["browser.state"] = () => ({ ok: true, result: { states: [], you: ME } });
    o.observation.observe(M, 1);
    await settle();
    expect(o.asked.filter((c) => c.method === "browser.state")).toEqual([{ method: "browser.state", conversationId: M }]);
    expect(o.of("browser.tabs").at(-1)).toMatchObject({ access: "on", rows: [] });
    // The first tab comes held by this window: `controlling` from the `you` read on the empty list.
    o.push({ type: "browserState", state: state(NEW, M, { holder: { kind: "remote", ...ME } }) });
    o.push(withRow(2));
    await settle();
    expect(o.of("browser.state").at(-1)).toMatchObject({ id: "row-new", pageId: NEW, controlling: true });
  });

  it("the state first, then the row: the state kept, the row live at once with its state said for it", async () => {
    const o = observed();
    o.answers["workspace.get"] = empty;
    o.answers["browser.state"] = () => ({ ok: true, result: { states: [], you: ME } });
    o.observation.observe(M, 1);
    await settle();
    o.push({ type: "browserState", state: state(NEW, M, { holder: { kind: "agent" } }) });
    const asked = o.asked.length;
    o.push(withRow(2));
    await settle();
    expect(o.of("browser.tabs").at(-1)!.rows).toEqual([{ id: "row-new", tabOwner: M, pageChat: M, pageId: NEW, pinned: false, title: "Nuova", url: "http://localhost:5173/" }]);
    expect(o.of("browser.state").at(-1)).toMatchObject({ id: "row-new", pageId: NEW, holder: { kind: "agent" }, controlling: false });
    // Nothing read again: the state was there.
    expect(o.asked.slice(asked).filter((c) => c.method === "browser.state")).toEqual([]);
    expect(o.observation.page("row-new")).toMatchObject({ pageId: NEW });
  });

  it("the row first, its state's push gone by: its chat's states are read, the row made live and its state said", async () => {
    const o = observed();
    o.answers["workspace.get"] = empty;
    let pages: BrowserPageState[] = [];
    o.answers["browser.state"] = () => ({ ok: true, result: { states: pages, you: ME } });
    o.observation.observe(M, 1);
    await settle();
    pages = [state(NEW, M, { holder: { kind: "agent" } })];
    o.push(withRow(2));
    await settle();
    expect(o.asked.filter((c) => c.method === "browser.state")).toHaveLength(2);
    expect(o.of("browser.tabs").at(-1)!.rows[0]).toMatchObject({ id: "row-new", pageId: NEW });
    expect(o.of("browser.state").at(-1)).toMatchObject({ id: "row-new", pageId: NEW, holder: { kind: "agent" } });
  });

  it("a row with only its saved address is read once, not at every push; its page opening later comes by its push", async () => {
    const o = observed();
    o.answers["workspace.get"] = empty;
    o.answers["browser.state"] = () => ({ ok: true, result: { states: [], you: ME } });
    o.observation.observe(M, 1);
    await settle();
    o.push(withRow(2));
    await settle();
    o.push(withRow(3));
    o.push(withRow(4));
    await settle();
    expect(o.asked.filter((c) => c.method === "browser.state")).toHaveLength(2);
    expect(o.of("browser.tabs").at(-1)!.rows[0]).toMatchObject({ pageId: null });
    o.push({ type: "browserState", state: state(NEW, M) });
    expect(o.of("browser.tabs").at(-1)!.rows[0]).toMatchObject({ pageId: NEW });
    expect(o.of("browser.state").at(-1)).toMatchObject({ id: "row-new", pageId: NEW });
  });
});

describe("a copy's trail on this window's side (counts only, never a text)", () => {
  const mine = (o: ReturnType<typeof observed>) =>
    (o.answers["browser.state"] = (c) => ({ ok: true, result: { states: c.conversationId === M ? [state(PAGE1, M, { holder: { kind: "remote", ...ME } })] : [], you: ME } }));

  it("counts each stage, and why a push was dropped: not holding, page unknown, no gesture, too late, no text", async () => {
    const o = observed();
    mine(o);
    let text: unknown = "abcd";
    o.answers["browser.clipboard"] = () => ({ ok: true, result: { text } });
    o.observation.observe(M, 1);
    await settle();
    const copied = (pageId = PAGE1, holder: Record<string, unknown> = { kind: "remote", ...ME }) => o.push({ type: "browserCopied", conversationId: M, pageId, holder });
    copied(PAGE1, { kind: "remote" }); // the bare holder another window sees
    copied("nowhere");
    copied(); // no gesture
    o.observation.gestured(PAGE1);
    o.time.now += 2000;
    copied(); // too late
    o.observation.gestured(PAGE1);
    text = null;
    copied(); // read, no text
    await settle();
    o.observation.gestured(PAGE1);
    text = "abcd";
    copied(); // accepted
    await settle();
    expect(o.observation.copyTrail(PAGE1)).toEqual({
      gestures: 3,
      pushes: 5,
      dropped: { notHolding: 1, pageUnknown: 0, noGesture: 1, late: 1, noText: 1, lostHold: 0 },
      reads: 2,
      texts: 1,
      accepted: 1,
      pasteRefusedCheck: 0,
    });
    expect(o.observation.copyTrail("nowhere")).toMatchObject({ pushes: 1, dropped: { pageUnknown: 1 } });
    expect(JSON.stringify(o.observation.copyTrail(PAGE1))).not.toContain("abcd");
  });

  it("an accepted copy is counted whether or not this Mac's clipboard is written (its consent refused)", async () => {
    const o = observed();
    mine(o);
    o.answers["browser.clipboard"] = () => ({ ok: true, result: { text: "abcd" } });
    o.clip.write = async () => {
      throw new Error("Su questo Mac non è stato concesso");
    };
    o.observation.observe(M, 1);
    await settle();
    o.observation.gestured(PAGE1);
    o.push({ type: "browserCopied", conversationId: M, pageId: PAGE1, holder: { kind: "remote", ...ME } });
    await settle();
    expect(o.observation.copies(PAGE1)).toEqual({ count: 1, units: 4, afterMs: 0 });
    expect(o.observation.copyTrail(PAGE1)).toMatchObject({ accepted: 1 });
  });

  it("a push in a binary frame is read as its text", () => {
    const json = JSON.stringify({ type: "browserCopied" });
    const bytes = new TextEncoder().encode(json);
    expect(frameText(json)).toBe(json);
    expect(frameText(bytes.buffer.slice(0))).toBe(json);
    expect(frameText(bytes)).toBe(json);
    expect(frameText(Buffer.from(json))).toBe(json);
  });
});

describe("a shielded check window: this Mac's clipboard never touched for that Computer", () => {
  it("a copy is accepted and counted, never written; «Incolla» refused without reading; outside a check nothing changes", async () => {
    for (const mode of ["check", "system"] as const) {
      const said: Record<string, any>[] = [];
      const door = fakeDoor();
      door.answers["browser.state"] = (c) => ({ ok: true, result: { states: c.conversationId === M ? [state(PAGE1, M, { holder: { kind: "remote", ...ME } })] : [], you: ME } });
      door.answers["browser.clipboard"] = () => ({ ok: true, result: { text: "abcd" } });
      door.answers["browser.paste"] = () => ({ ok: true, result: { done: true } });
      const touched: string[] = [];
      const clip = { read: async () => (touched.push("read"), "ciao"), write: async (t: string) => void touched.push(`write ${t.length}`) };
      const observation = new BrowserObservation(door.door, (m) => void said.push(m), mode === "check" ? undefined : clip, () => 0, mode);
      observation.observe(M, 1);
      await settle();
      observation.gestured(PAGE1);
      door.push({ type: "browserCopied", conversationId: M, pageId: PAGE1, holder: { kind: "remote", ...ME } });
      await settle();
      expect(observation.copies(PAGE1), mode).toEqual({ count: 1, units: 4, afterMs: 0 });
      const pasted = await observation.paste(M, { pageId: PAGE1, pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 });
      expect(observation.clipboardMode()).toBe(mode);
      if (mode === "check") {
        expect(touched).toEqual([]);
        expect(pasted).toBe("check");
        expect(door.asked.filter((c) => c.method === "browser.paste")).toEqual([]);
        expect(observation.copyTrail(PAGE1)).toMatchObject({ accepted: 1, pasteRefusedCheck: 1 });
      } else {
        expect(touched).toEqual(["write 4", "read"]);
        expect(pasted).toBeNull();
        expect(observation.copyTrail(PAGE1)).toMatchObject({ accepted: 1, pasteRefusedCheck: 0 });
      }
    }
  });

  it("is decided once, where the helper makes its observation, by the check readers' own predicate", () => {
    const source = readFileSync(new URL("./shell-host.ts", import.meta.url), "utf8");
    const made = source.split("this.browserObservation = isShielded()")[1]!.split(";")[0]!;
    expect(made).toContain('undefined, undefined, "check")');
    expect(source.match(/new BrowserObservation\(/g)).toHaveLength(2);
  });
});

describe("the waiting words' «Ricarica»", () => {
  it("reloads the row's page there with its target, only while this window holds it", async () => {
    const o = observed();
    o.answers["browser.state"] = (c) => ({ ok: true, result: { states: c.conversationId === M ? [state(PAGE1, M, { holder: { kind: "remote", ...ME } })] : [], you: ME } });
    o.answers["browser.reload"] = () => ({ ok: true, result: { state: state(PAGE1, M), you: ME } });
    o.observation.observe(M, 1);
    await settle();
    expect(await o.observation.reload("row-1")).toBeNull();
    expect(o.asked.filter((c) => c.method === "browser.reload")).toEqual([
      { method: "browser.reload", conversationId: M, target: { pageId: PAGE1, pageLife: 1, document: 2, geometry: 1, controlGeneration: 3 } },
    ]);
    // Not held from here: nothing asked.
    const w = observed();
    w.observation.observe(M, 1);
    await settle();
    expect(await w.observation.reload("row-1")).toBeNull();
    expect(w.asked.filter((c) => c.method === "browser.reload")).toEqual([]);
  });
});
