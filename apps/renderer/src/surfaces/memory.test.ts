import { afterEach, expect, it, vi } from "vitest";

/** A page of a run whose core's token is `token`, over one origin's storage. */
async function page(token: string, storage: Map<string, string>) {
  vi.resetModules();
  vi.stubGlobal("location", { hash: `#${token}` });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  vi.stubGlobal("localStorage", {
    get length() {
      return storage.size;
    },
    key: (i: number) => [...storage.keys()][i] ?? null,
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  });
  return (await import("./memory")).keptDrafts;
}
afterEach(() => vi.unstubAllGlobals());

it("keeps drafts for the run, lets those of runs before go, and keeps no token", async () => {
  const storage = new Map<string, string>();
  const first = await page("secret-one", storage);
  first.save("chat-1", { text: "a pasted secret" });
  expect((await page("secret-one", storage)).all()).toEqual([["chat-1", { text: "a pasted secret" }]]);
  expect([...storage.keys()].join()).not.toContain("secret-one");
  // The next run reads none of them, and they are gone from the disk.
  expect((await page("secret-two", storage)).all()).toEqual([]);
  expect(storage.size).toBe(0);
});

/**
 * R1 of the door's reading of P1a: another Computer's page inside this Mac's window has a new door
 * secret at every start of its client. Its drafts are kept under the key its shell gives it for the
 * app's life (apps/shell/src/computer_helpers.rs `Kept::drafts`), so the reply typed survives a
 * restart of that client; the key never appears in storage, and a new app run (a new key) lets them go.
 */
it("keeps another Computer's drafts under its stable key across new secrets, and lets them go with a new key", async () => {
  const storage = new Map<string, string>();
  const key = "d".repeat(64);
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, draftsKey: key } });
  (await page("door-secret-one", storage)).save("mini-chat", { text: "la risposta" });
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, draftsKey: key } });
  expect((await page("door-secret-two", storage)).all(), "the same key, a new secret: still there").toEqual([["mini-chat", { text: "la risposta" }]]);
  expect([...storage.keys()].join()).not.toContain(key);
  expect([...storage.keys()].join()).not.toContain("door-secret");
  vi.stubGlobal("window", { cadregaDesktop: { inWindow: true, draftsKey: "e".repeat(64) } });
  expect((await page("door-secret-three", storage)).all(), "a new app run").toEqual([]);
  expect(storage.size).toBe(0);
});

/**
 * P5, «la rete cade»: another Computer's page inside this Mac's window keeps its chats' drafts on
 * this Mac's sealed store (apps/desktop/drafts-store.ts), never in Local Storage; read once before
 * it mounts; not in time, never applied later and nothing written over the drafts kept; said once.
 */
async function otherPage(load: () => Promise<unknown>) {
  vi.resetModules();
  const storage = new Map<string, string>();
  const saved: Array<[string, unknown]> = [];
  vi.stubGlobal("location", { hash: "#token" });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  vi.stubGlobal("localStorage", { get length() { return storage.size; }, key: () => null, getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
  vi.stubGlobal("window", { cadregaDesktop: { drafts: { load, save: async (chat: string, draft: unknown) => void saved.push([chat, draft]) } } });
  const memory = await import("./memory");
  return { memory, storage, saved };
}

it("another Computer's page: drafts from this Mac's sealed store, saved there, never in Local Storage", async () => {
  const { memory, storage, saved } = await otherPage(async () => ({ state: "open", drafts: { "chat-1": { text: "da finire", files: [] } }, setAside: 0 }));
  await memory.loadKeptDrafts();
  // Version 4.3: the page's copy carries the clear number of the content it shows (one fact); the store
  // never receives it as content.
  expect(memory.keptDrafts.onShow("chat-1")).toEqual({ text: "da finire", files: [], clear: 0 });
  memory.keptDrafts.save("chat-1", { text: "da finire domani", files: [], clear: 0 });
  memory.keptDrafts.save("chat-2", { text: "", files: [] });
  expect(saved).toEqual([["chat-1", { text: "da finire domani", files: [] }], ["chat-2", null]]);
  expect(storage.size, "nothing in Local Storage").toBe(0);
  expect(memory.keptDraftsNotice("Studio")).toBeNull();
});

// Version 5 (the page never gives up): a read not answered in time mounts the page with every field
// locked; past a few seconds one line says this Mac's store has not answered; the read is applied when
// it answers, and only then are the fields unlocked and saves sent.
it("another Computer's page: drafts not in time are applied when the store answers, the fields locked until then, and the wait said once", async () => {
  vi.useFakeTimers();
  try {
    let answer!: (loaded: unknown) => void;
    const { memory, saved } = await otherPage(() => new Promise((resolve) => (answer = resolve)));
    const loading = memory.loadKeptDrafts(500);
    await vi.advanceTimersByTimeAsync(600);
    await loading;
    expect(memory.readLocked("chat-1"), "locked while the read is out").toBe(true);
    expect(memory.keptDrafts.onShow("chat-1")).toBeUndefined();
    expect(memory.keptDraftsNotice("Studio"), "nothing said yet").toBeNull();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(memory.keptDraftsNotice("Studio")).toBe("Su questo Mac il salvataggio per «Studio» non ha ancora risposto: il campo resta fermo finché non risponde.");
    expect(memory.keptDraftsNotice("Studio"), "said once").toBeNull();
    answer({ state: "open", drafts: { "chat-1": { text: "da finire", files: [] } }, clears: { "chat-1": 2 }, n: 1, setAside: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(memory.readLocked("chat-1"), "unlocked once applied").toBe(false);
    expect(memory.keptDrafts.onShow("chat-1")).toEqual({ text: "da finire", files: [], clear: 2 });
    memory.keptDrafts.save("chat-1", { text: "da finire domani", files: [], clear: 2 });
    expect(saved).toEqual([["chat-1", { text: "da finire domani", files: [] }]]);
  } finally {
    vi.useRealTimers();
  }
});


it("another Computer's page: drafts set aside, or no secure store, said once", async () => {
  const aside = await otherPage(async () => ({ state: "open", drafts: {}, setAside: 2 }));
  await aside.memory.loadKeptDrafts();
  expect(aside.memory.keptDraftsNotice("Studio")).toBe("2 bozze per «Studio» non si sono potute aprire: sono messe da parte.");
  const none = await otherPage(async () => ({ state: "unavailable" }));
  await none.memory.loadKeptDrafts();
  none.memory.keptDrafts.save("chat-1", { text: "x", files: [] });
  expect(none.saved).toEqual([]);
  expect(none.memory.keptDraftsNotice("Studio")).toContain("non c'è un posto sicuro");
});

it("another Computer's page: a save at the limit, or a draft too long, is said once", async () => {
  vi.resetModules();
  const answers = [{ setAside: 1 }, { tooLong: true }];
  vi.stubGlobal("location", { hash: "#token" });
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal("window", { cadregaDesktop: { drafts: { load: async () => ({ state: "open", drafts: {}, setAside: 0 }), save: async () => answers.shift() } } });
  const memory = await import("./memory");
  await memory.loadKeptDrafts();
  const heard: string[] = [];
  memory.onKeptDraftsNotice(() => {
    const said = memory.keptDraftsNotice("Studio");
    if (said) heard.push(said);
  });
  memory.keptDrafts.save("chat-1", { text: "a", files: [] });
  memory.keptDrafts.save("chat-2", { text: "b", files: [] });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(heard).toEqual([
    "Su questo Mac si tengono al più 200 bozze per «Studio»: la più vecchia è messa da parte.",
    "Questa bozza è troppo lunga per essere salvata su questo Mac: dura finché la pagina resta aperta.",
  ]);
});

it("the two primary pages can leave and return to same-named resident drafts independently", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {});
  const here = await page("synthetic", storage);
  here.save("same", { text: "bozza del Portatile", files: [] });

  const { memory, saved } = await otherPage(async () => ({ state: "open", drafts: {}, setAside: 0 }));
  await memory.loadKeptDrafts();
  memory.keptDrafts.save("same", { text: "bozza di Studio", files: [] });
  memory.keptDrafts.save("second", { text: "altra chat di Studio", files: [] });
  expect(memory.keptDrafts.onShow("same")).toMatchObject({ text: "bozza di Studio" });
  expect(saved.map(([id]) => id)).toEqual(["same", "second"]);

  vi.stubGlobal("window", {});
  const returned = await page("synthetic", storage);
  expect(returned.onShow("same")).toMatchObject({ text: "bozza del Portatile" });
  expect(returned.onShow("second")).toBeUndefined();
});
