import { describe, expect, it, vi } from "vitest";
import { BROWSER_DOWNLOAD_MAX, BROWSER_REMOTE_GRACE_MS, type BrowserHolder, type BrowserPageState } from "../../packages/contracts/src/browser-remote";
import { PageHold } from "../../packages/browser/src/hold";
import { RemoteBrowser, RemoteDownloads, RemoteRefused, type RemoteHost, type RemotePage } from "./browser-remote";

/**
 * Delivery 3, this Computer's browser from a window elsewhere, the helper's side: the switch, the
 * hold with its generation, every target checked where the page lives (stale: refused with which),
 * «open a server» on localhost only and already held, a download only for its page's holder, the
 * grace of a window gone, the states pushed only when they change.
 */
const A = { computer: "A".repeat(43), window: "w1" };
const B = { computer: "B".repeat(43), window: "w1" };

function page(id: string, conversationId = "c1"): RemotePage & { size: { width: number; height: number; scale: number } } {
  const size = { width: 1280, height: 800, scale: 2 };
  return { id, conversationId, life: 1, document: 1, hold: new PageHold(), url: "https://example.com/", title: "Esempio", loading: false, canBack: false, canForward: false, size, viewport: () => size };
}

function fixture() {
  let on = true;
  const pages = new Map<string, ReturnType<typeof page>>([["p1", page("p1")], ["p2", page("p2", "c2")]]);
  const calls: string[] = [];
  const pushed: BrowserPageState[] = [];
  const ended: (unknown | undefined)[] = [];
  const timers: { run: () => void; ms: number; cleared?: boolean }[] = [];
  const downloads = new Map([["d1", { pageId: "p1", name: "report.pdf", size: 1000, path: "/tmp/report.pdf", mime: "application/pdf", done: true, holder: A }]]);
  const host: RemoteHost = {
    pages: (c) => [...pages.values()].filter((p) => !c || p.conversationId === c),
    page: (id) => pages.get(id),
    open: async (c, url) => {
      calls.push(`open ${c} ${url}`);
      const made = page("p3", c);
      made.url = url;
      pages.set("p3", made);
      return made;
    },
    navigate: async (id, url) => void calls.push(`navigate ${id} ${url}`),
    back: (id) => void calls.push(`back ${id}`),
    forward: (id) => void calls.push(`forward ${id}`),
    reload: (id) => void calls.push(`reload ${id}`),
    close: (id) => {
      calls.push(`close ${id}`);
      pages.delete(id);
    },
    paste: async (id, text) => void calls.push(`paste ${id} ${text}`),
    interrupt: (id) => void calls.push(`interrupt ${id}`),
    download: (id) => downloads.get(id),
  };
  const remote = new RemoteBrowser(host, {
    enabled: () => on,
    push: (s) => pushed.push(s),
    endStreams: (who) => ended.push(who),
    setTimeout: (run, ms) => {
      const timer = { run, ms };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => ((timer as { cleared?: boolean }).cleared = true),
  });
  const target = (id = "p1") => {
    const p = pages.get(id)!;
    return { pageId: id, pageLife: p.life, document: p.document, geometry: remote.geometry(p), controlGeneration: p.hold.controlGeneration };
  };
  return { remote, pages, calls, pushed, ended, timers, downloads, target, set: (v: boolean) => (on = v) };
}
const refusal = (work: Promise<unknown> | (() => unknown)) =>
  (typeof work === "function" ? Promise.resolve().then(work) : work).then(
    () => "done",
    (e) => (e instanceof RemoteRefused ? e.refused : `other: ${e}`),
  );

describe("the switch «Browser da altri Computer»", () => {
  it("off: every command refused, no state pushed; turned off: every hold from elsewhere drops and every picture ends at once", async () => {
    const t = fixture();
    await t.remote.handle({ op: "take", ...A, pageId: "p1", pageLife: 1, controlGeneration: 0 });
    t.set(false);
    t.remote.switched(false);
    expect(t.pages.get("p1")!.hold.holder).toEqual({ kind: "agent" });
    expect(t.ended).toEqual([undefined]);
    expect(await refusal(t.remote.handle({ op: "state", conversationId: "c1" }))).toBe("off");
    expect(await refusal(t.remote.handle({ op: "take", ...A, pageId: "p1", pageLife: 1, controlGeneration: 2 }))).toBe("off");
    const before = t.pushed.length;
    t.remote.publish();
    expect(t.pushed).toHaveLength(before);
  });
});

describe("taking and giving back", () => {
  it("take at the generation seen: granted, the agent's command stops; another window refused; release only its own", async () => {
    const t = fixture();
    const { state } = (await t.remote.handle({ op: "take", ...A, pageId: "p1", pageLife: 1, controlGeneration: 0 })) as { state: BrowserPageState };
    expect(state).toMatchObject({ pageId: "p1", holder: { kind: "remote", ...A }, controlGeneration: 1 });
    expect(t.calls).toEqual(["interrupt p1"]);
    expect(await refusal(t.remote.handle({ op: "take", ...B, pageId: "p1", pageLife: 1, controlGeneration: 1 }))).toBe("held");
    expect(await refusal(t.remote.handle({ op: "take", ...B, pageId: "p2", pageLife: 1, controlGeneration: 9 }))).toBe("control");
    expect(await refusal(t.remote.handle({ op: "take", ...A, pageId: "p1", pageLife: 2, controlGeneration: 1 }))).toBe("life");
    expect(await refusal(t.remote.handle({ op: "take", ...A, pageId: "gone", pageLife: 1, controlGeneration: 1 }))).toBe("gone");
    expect(await refusal(t.remote.handle({ op: "release", ...B, pageId: "p1", pageLife: 1, controlGeneration: 1 }))).toBe("notHolder");
    const released = (await t.remote.handle({ op: "release", ...A, pageId: "p1", pageLife: 1, controlGeneration: 1 })) as { state: BrowserPageState };
    expect(released.state).toMatchObject({ holder: { kind: "agent" }, controlGeneration: 2 });
  });
});

describe("every command on a page names what the window saw, checked here", () => {
  it("stale life, document, geometry or control: refused with which, nothing done", async () => {
    const t = fixture();
    await t.remote.handle({ op: "take", ...A, pageId: "p1", pageLife: 1, controlGeneration: 0 });
    const aimed = t.target();
    const p = t.pages.get("p1")!;
    p.document++;
    expect(await refusal(t.remote.handle({ op: "navigate", ...A, target: aimed, url: "https://x.it/" }))).toBe("document");
    const doc = t.target();
    p.size.width = 1000;
    expect(await refusal(t.remote.handle({ op: "back", ...A, target: doc }))).toBe("geometry");
    expect(await refusal(t.remote.handle({ op: "reload", ...A, target: { ...t.target(), controlGeneration: 0 } }))).toBe("control");
    expect(await refusal(t.remote.handle({ op: "close", ...A, target: { ...t.target(), pageLife: 7 } }))).toBe("life");
    expect(await refusal(t.remote.handle({ op: "paste", ...B, target: t.target(), text: "x" }))).toBe("held");
    expect(t.calls).toEqual(["interrupt p1"]);
    await t.remote.handle({ op: "navigate", ...A, target: t.target(), url: "https://x.it/" });
    await t.remote.handle({ op: "paste", ...A, target: t.target(), text: "ciao" });
    await t.remote.handle({ op: "close", ...A, target: t.target() });
    expect(t.calls).toEqual(["interrupt p1", "navigate p1 https://x.it/", "paste p1 ciao", "close p1"]);
  });

  it("a command needing the hold, from a window that does not hold the page: refused, nothing done", async () => {
    const t = fixture();
    expect(await refusal(t.remote.handle({ op: "navigate", ...A, target: t.target(), url: "https://x.it/" }))).toBe("notHolder");
    t.pages.get("p1")!.hold.input("pointer");
    expect(await refusal(t.remote.handle({ op: "reload", ...A, target: t.target() }))).toBe("held");
    expect(t.calls).toEqual([]);
  });
});

describe("«open a server of this chat»", () => {
  it("opens http://localhost:<port>/ and nothing else, in that chat, already held by the asker", async () => {
    const t = fixture();
    const { state } = (await t.remote.handle({ op: "open", ...A, conversationId: "c1", port: 5173, requestId: "r1" })) as { state: BrowserPageState };
    expect(t.calls).toEqual(["open c1 http://localhost:5173/"]);
    expect(state).toMatchObject({ pageId: "p3", conversationId: "c1", url: "http://localhost:5173/", holder: { kind: "remote", ...A } });
    expect(await refusal(t.remote.handle({ op: "open", ...A, conversationId: "c1", port: 0, requestId: "r2" }))).toBe("url");
    expect(await refusal(t.remote.handle({ op: "open", ...A, conversationId: "c1", port: 1.5, requestId: "r3" }))).toBe("url");
  });
});

describe("a download", () => {
  it("only for the window that holds its page, once done, within the bound", async () => {
    const t = fixture();
    expect(await refusal(t.remote.handle({ op: "download", ...A, downloadId: "d1" }))).toBe("download");
    await t.remote.handle({ op: "take", ...A, pageId: "p1", pageLife: 1, controlGeneration: 0 });
    expect(await t.remote.handle({ op: "download", ...A, downloadId: "d1" })).toEqual({ download: { name: "report.pdf", size: 1000, path: "/tmp/report.pdf", mime: "application/pdf" } });
    expect(await refusal(t.remote.handle({ op: "download", ...B, downloadId: "d1" }))).toBe("download");
    t.downloads.set("d1", { ...t.downloads.get("d1")!, size: BROWSER_DOWNLOAD_MAX + 1 });
    expect(await refusal(t.remote.handle({ op: "download", ...A, downloadId: "d1" }))).toBe("download");
  });

  it("the record of downloads keeps one only while the hold it was made under lasts", () => {
    const made = new RemoteDownloads();
    let holder: BrowserHolder | undefined = { kind: "remote", ...A };
    made.record("d1", "p1", holder);
    made.record("d2", "p1", { kind: "agent" });
    expect(made.get("d1")).toEqual({ pageId: "p1", holder: A });
    expect(made.get("d2")).toBeUndefined();
    made.prune(() => holder);
    expect(made.get("d1")).toBeDefined();
    // The hold ended (given back, or taken by another window): forgotten, and it stays forgotten.
    holder = { kind: "remote", ...B };
    made.prune(() => holder);
    expect(made.get("d1")).toBeUndefined();
    holder = { kind: "remote", ...A };
    made.prune(() => holder);
    expect(made.get("d1")).toBeUndefined();
    made.record("d3", "p1", holder);
    made.prune(() => undefined);
    expect(made.get("d3")).toBeUndefined();
  });

  it("made under one window's hold, never another's: the page held later by another window, of this Computer or another, does not reach it", async () => {
    const t = fixture();
    await t.remote.handle({ op: "take", ...B, pageId: "p1", pageLife: 1, controlGeneration: 0 });
    // d1 was made while A held p1; B holds p1 now.
    expect(await refusal(t.remote.handle({ op: "download", ...B, downloadId: "d1" }))).toBe("download");
    expect(await refusal(t.remote.handle({ op: "download", ...A, downloadId: "d1" }))).toBe("download");
  });
});

describe("a window gone", () => {
  it("gives back its holds after the grace, unless it came back; another window's holds stay", async () => {
    const t = fixture();
    await t.remote.handle({ op: "take", ...A, pageId: "p1", pageLife: 1, controlGeneration: 0 });
    await t.remote.handle({ op: "take", ...B, pageId: "p2", pageLife: 1, controlGeneration: 0 });
    await t.remote.handle({ op: "gone", ...A });
    expect(t.timers.map((x) => x.ms)).toEqual([BROWSER_REMOTE_GRACE_MS]);
    await t.remote.handle({ op: "back.window", ...A });
    expect(t.timers[0]!.cleared).toBe(true);
    await t.remote.handle({ op: "gone", ...A });
    t.timers[1]!.run();
    expect(t.pages.get("p1")!.hold.holder).toEqual({ kind: "agent" });
    expect(t.pages.get("p2")!.hold.holder).toEqual({ kind: "remote", ...B });
    expect(t.ended).toEqual([A]);
  });
});

describe("the states pushed", () => {
  it("each page once, again only when it changed; a page gone once more, closed", async () => {
    const t = fixture();
    t.remote.publish();
    expect(t.pushed.map((s) => s.pageId)).toEqual(["p1", "p2"]);
    t.remote.publish();
    expect(t.pushed).toHaveLength(2);
    await t.remote.handle({ op: "take", ...A, pageId: "p1", pageLife: 1, controlGeneration: 0 });
    expect(t.pushed.at(-1)).toMatchObject({ pageId: "p1", holder: { kind: "remote", ...A } });
    t.pages.delete("p2");
    t.remote.publish();
    expect(t.pushed.at(-1)).toMatchObject({ pageId: "p2", closed: true });
    t.remote.publish();
    expect(t.pushed.filter((s) => s.closed)).toHaveLength(1);
  });

  it("an agent waiting for the page is said to the holder", async () => {
    const t = fixture();
    await t.remote.handle({ op: "take", ...A, pageId: "p1", pageLife: 1, controlGeneration: 0 });
    const hold = t.pages.get("p1")!.hold;
    await hold.whenFree(new AbortController().signal).catch(() => {});
    expect(t.remote.state(t.pages.get("p1")!).agentWaiting).toBe(true);
  });
});

describe("the geometry", () => {
  it("a new one when this Computer's CSS viewport changes size or scale; the same otherwise", () => {
    const t = fixture();
    const p = t.pages.get("p1")!;
    const first = t.remote.geometry(p);
    expect(t.remote.geometry(p)).toBe(first);
    p.size.height = 700;
    expect(t.remote.geometry(p)).toBe(first + 1);
    p.size.scale = 1;
    expect(t.remote.geometry(p)).toBe(first + 2);
  });
});

it("the words of each refusal are this Computer's, plain", () => {
  expect(new RemoteRefused("off", "x").refused).toBe("off");
  vi.fn();
});
