// The first reading of P5's shell and page (its reviewer's probes, brought into the branch): what
// another Computer's page says and keeps when its link, its store or a reply goes wrong.
import { afterEach, expect, it, vi } from "vitest";
import { Outbox } from "../../../../packages/core/src/outbox";
import { MessageQueue } from "../queue";
vi.mock("electron", () => ({ app: { commandLine: { hasSwitch: () => false } }, safeStorage: {} }));
afterEach(() => vi.unstubAllGlobals());

// 4: the send went (the real Outbox dispatched it, its row gone) and its reply was lost (502): the
// page may not say the message is in that Computer's queue. Only the condition: «se è ancora».
it("a send that went, its reply lost, does not promise a row in that Computer's queue", async () => {
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, computer: "Studio" } });
  const stored = new Map<string, any>();
  let sent = 0;
  const actual = new Outbox({ outbox: async (id?: string) => (id ? [stored.get(id)].filter(Boolean) : [...stored.values()]) } as never, {
    emit: (e: any) => {
      if (e.type === "outbox.updated") stored.set(e.message.id, e.message);
    },
    flush: async () => {},
    requireConversation() {},
    attachments: async () => [],
    chats: () => [],
    dispatch: async () => {
      ++sent;
      return { runId: "synthetic", delivery: "new_turn" };
    },
  } as never);
  let error = "";
  const page = new MessageQueue({
    error: { set: (s: string) => (error = s) },
    mergeQueued() {},
    request: async (cmd: any) => {
      const row = await actual.command(cmd);
      if (cmd.method === "queue.send") throw Object.assign(new Error("reply lost"), { status: 502 });
      return row;
    },
  } as never);
  const row = await page.add("chat-a", { text: "ciao", attachments: [], selection: { provider: "codex", model: "", effort: "", fast: false } } as never);
  await page.send(row, "next_turn");
  expect(sent).toBe(1);
  expect(actual.list()).toEqual([]);
  expect(error).toBe("Non si sa se è partito. Se è ancora nella sua coda, mandalo da lì.");
  expect(error).not.toContain("Il messaggio è nella sua coda");
});

// 1: after saves that went, the next one fails (the store's sealing, or the helper not answering):
// the field keeps the latest text and says at once that this draft is not saved on this Mac, until
// a save of it goes; the other draft untouched; reopened, the store gives the last saved text. Stage
// 3, the arbiter: a failure IN the store makes it unavailable until the helper starts again (it holds
// attempts too, and fails closed), so there the line stays until then; an IPC that did not answer
// leaves the store as it is, and the next save that goes ends the line.
it.each(["store", "ipc"])("a draft whose save fails after the store opened says so in its field until a save goes (%s)", async (failure) => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { draftsStore } = await import("../../../desktop/drafts-store");
  const folder = mkdtempSync(join(tmpdir(), "p5-page-draft-"));
  try {
    let fail = false;
    const saving: Promise<unknown>[] = [];
    const sealer = {
      available: async () => true,
      seal: async (t: string) => {
        if (fail) throw new Error("test write refused");
        return Buffer.from(t);
      },
      open: async (b: Buffer) => b.toString(),
    };
    const store = draftsStore(folder, sealer, () => {});
    const bridge = {
      load: store.load,
      save: (id: string, d: unknown, cleared: number) => {
        // The preload's refusal before: no answer at all.
        const result = fail && failure === "ipc" ? Promise.resolve(undefined) : store.save(id, d, cleared);
        saving.push(result);
        return result;
      },
    };
    vi.resetModules();
    vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, drafts: bridge } });
    const page = await import("./memory");
    await page.loadKeptDrafts();
    let told = 0;
    page.onKeptDraftsNotice(() => (told += 1));
    for (const [id, txt] of [["a", "prima"], ["b", "altra"]]) page.keptDrafts.save(id, { text: txt, files: [] });
    await Promise.all(saving);
    expect(page.keptDraftsNotice("Studio")).toBeNull();
    expect(page.keptDraftUnsaved("a") || page.keptDraftUnsaved("b")).toBe(false);
    fail = true;
    page.keptDrafts.save("a", { text: "ultima frase offline", files: [] });
    await Promise.all(saving);
    await Promise.resolve();
    expect(page.keptDrafts.onShow("a")).toMatchObject({ text: "ultima frase offline" });
    expect(page.keptDraftUnsaved("a"), "said while the text is still in the field").toBe(true);
    expect(page.keptDraftUnsaved("b"), "the other draft was saved").toBe(false);
    expect(told, "the page is told at once").toBeGreaterThan(0);
    expect(page.UNSAVED_DRAFT_LINE).toBe("Questa bozza non è salvata su questo Mac: dura finché la pagina resta aperta.");
    expect(await draftsStore(folder, sealer, () => {}).load()).toMatchObject({ drafts: { a: { text: "prima" }, b: { text: "altra" } } });
    // Nothing tried again by itself: still not saved until the next change's save goes.
    await new Promise((r) => setTimeout(r, 20));
    expect(page.keptDraftUnsaved("a")).toBe(true);
    fail = false;
    page.keptDrafts.save("a", { text: "ultima frase offline, poi salvata", files: [] });
    await Promise.all(saving);
    await Promise.resolve();
    if (failure === "ipc") {
      expect(page.keptDraftUnsaved("a"), "a save that goes ends it").toBe(false);
      expect(await draftsStore(folder, sealer, () => {}).load()).toMatchObject({ drafts: { a: { text: "ultima frase offline, poi salvata" } } });
    } else {
      expect(page.keptDraftUnsaved("a"), "the store failed closed: nothing goes until the helper starts again").toBe(true);
      expect(await draftsStore(folder, sealer, () => {}).load(), "a new start: the last version written").toMatchObject({ drafts: { a: { text: "prima" } } });
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

// 2: a healthy socket drops: three seconds later the client says the link is down, and the cells
// the field's link line reads must say it too (the last bootstrap's success alone did not).
it("the field's link line sees a healthy socket that drops", async () => {
  const { Client, httpTransport } = await import("@cadrega/client");
  const { readFileSync } = await import("node:fs");
  let socket!: { onopen?: () => void; onclose?: () => void; close: () => void };
  class FakeSocket {
    constructor() {
      socket = this as never;
    }
    close() {}
  }
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("location", { hash: "", host: "fixture.invalid", protocol: "http:" });
  vi.stubGlobal("sessionStorage", { getItem: () => "" });
  vi.stubGlobal("fetch", async () => Response.json({ result: { conversations: [], approvals: [], outbox: [] } }));
  vi.useFakeTimers();
  const client = new Client(httpTransport());
  try {
    socket.onopen!();
    await client.refresh();
    expect(client.connected.get() && client.linked.get()).toBe(true);
    socket.onclose!();
    await vi.advanceTimersByTimeAsync(3000);
    expect(client.linked.get(), "the socket is down").toBe(false);
    const component = readFileSync("apps/renderer/src/surfaces/ComposerSurface.tsx", "utf8");
    const cells = /useLinked\(client\.(\w+), client\.(\w+)\)/.exec(component)!.slice(1);
    expect(cells).toEqual(["connected", "linked"]);
    // The line is up only when every cell it reads is.
    expect(cells.every((cell) => (client as any)[cell].get()), "what the link line reads").toBe(false);
  } finally {
    client.dispose();
    vi.useRealTimers();
  }
});

// The second reading of the line «questa bozza non è salvata»: only a save answered saved ends it.
// After a failed save of A, a version too long to keep on disk is not saved either: the line stays
// (and the one-time notice on the length is said besides); the store still has the version before.
it("a too long version after a failed save of the same draft leaves its line on", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { draftsStore } = await import("../../../desktop/drafts-store");
  const dir = mkdtempSync(join(tmpdir(), "p5-page-large-"));
  let fail = false;
  const sealer = {
    available: async () => true,
    seal: async (t: string) => {
      if (fail) throw Error("seal failed");
      return Buffer.from(t);
    },
    open: async (b: Buffer) => b.toString(),
  };
  try {
    const open = async (folder: string) => {
      let last!: Promise<unknown>;
      const store = draftsStore(folder, sealer, () => {});
      vi.resetModules();
      vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, drafts: { load: store.load, save: (id: string, d: unknown, cleared: number) => (last = store.save(id, d, cleared)) } } });
      const page = await import("./memory");
      await page.loadKeptDrafts();
      const write = async (text: string) => {
        page.keptDrafts.save("a", { text, files: [] });
        await last;
        await Promise.resolve();
      };
      return { page, write };
    };
    const first = await open(dir);
    await first.write("prima");
    fail = true;
    await first.write("seconda");
    expect(first.page.keptDraftUnsaved("a")).toBe(true);
    // The store failed closed (stage 3): a too long version is not written either, and the line stays.
    await first.write("漢".repeat(90000));
    expect(await draftsStore(dir, sealer, () => {}).load()).toMatchObject({ drafts: { a: { text: "prima" } } });
    expect(first.page.keptDraftUnsaved("a"), "no save went: the line stays").toBe(true);
    // Too long on its own, with no failure before: not kept on disk either, said, and the line lights.
    fail = false;
    const again = await open(mkdtempSync(join(tmpdir(), "p5-page-large-")));
    await again.write("dopo");
    expect(again.page.keptDraftUnsaved("a"), "saved: the line goes").toBe(false);
    await again.write("漢".repeat(90000));
    expect(again.page.keptDraftsNotice("Studio")).toContain("troppo lunga");
    expect(again.page.keptDraftUnsaved("a")).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The declared limit (docs/connect.md, P5): the page closes while its last save is under way, and
// that save then fails. Nobody can say it: before the close nothing was wrong yet, after it no
// field is there; at the next opening the last saved version comes back.
it("declared limit: a save still under way when the page closes, failing after, is said by nobody", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { draftsStore } = await import("../../../desktop/drafts-store");
  const dir = mkdtempSync(join(tmpdir(), "p5-page-pending-"));
  let rejectSeal!: () => void, started!: () => void;
  const sealing = new Promise<void>((r) => (started = r));
  let slow = false;
  const sealer = {
    available: async () => true,
    seal: async (t: string) => {
      if (slow) {
        started();
        await new Promise<void>((_, r) => (rejectSeal = () => r(Error("seal unavailable"))));
      }
      return Buffer.from(t);
    },
    open: async (b: Buffer) => b.toString(),
  };
  try {
    let last!: Promise<unknown>;
    const store = draftsStore(dir, sealer, () => {});
    vi.resetModules();
    vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, drafts: { load: store.load, save: (id: string, d: unknown, cleared: number) => (last = store.save(id, d, cleared)) } } });
    const page = await import("./memory");
    await page.loadKeptDrafts();
    page.keptDrafts.save("a", { text: "prima", files: [] });
    await last;
    const warned: boolean[] = [];
    page.onKeptDraftsNotice(() => warned.push(page.keptDraftUnsaved("a")));
    slow = true;
    page.keptDrafts.save("a", { text: "ultima riga", files: [] });
    await sealing;
    expect(page.keptDrafts.onShow("a")).toMatchObject({ text: "ultima riga" });
    const beforeClosing = page.keptDraftUnsaved("a") || warned.includes(true);
    // The page closes (ComposerSurface's cleanup): no field can show a later answer.
    page.onKeptDraftsNotice(undefined);
    rejectSeal();
    await last;
    expect(beforeClosing, "nothing to say before the close: the save was still under way").toBe(false);
    expect(await draftsStore(dir, sealer, () => {}).load(), "reopened: the last saved version").toMatchObject({ drafts: { a: { text: "prima" } } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
