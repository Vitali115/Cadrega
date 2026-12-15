import { afterEach, expect, it, vi } from "vitest";

vi.mock("../renderer/src/appearance", () => ({}));
vi.mock("@numeric-text/react", () => ({}));

afterEach(() => vi.unstubAllGlobals());

it("shows an acknowledged side edit in the child draft of an already open main composer page", async () => {
  const storage = new Map<string, string>();
  const renderer = () => Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
  });
  const mainWindow = renderer(), sideWindow = renderer();
  vi.stubGlobal("window", mainWindow);
  vi.stubGlobal("location", new URL("http://localhost/?surface=composer#same-core-session"));
  vi.stubGlobal("sessionStorage", { getItem: () => null });
  vi.stubGlobal("localStorage", {
    get length() { return storage.size; },
    key: (index: number) => [...storage.keys()][index] ?? null,
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      const oldValue = storage.get(key) ?? null;
      storage.set(key, value);
      const peer = window === (mainWindow as unknown) ? sideWindow : mainWindow;
      queueMicrotask(() => peer.dispatchEvent(Object.assign(new Event("storage"), {
        key, oldValue, newValue: value, storageArea: localStorage,
      })));
    },
    removeItem: (key: string) => storage.delete(key),
  });
  // The main surface existed before the child opened at the side.
  const mainPage = await import("../renderer/src/Composer");
  expect(mainPage.draftText("child")).toBe("");

  vi.resetModules();
  vi.stubGlobal("window", sideWindow);
  vi.stubGlobal("location", new URL("http://localhost/?surface=composer&side=1#same-core-session"));
  const sidePage = await import("../renderer/src/Composer");
  const selection = () => ({ provider: "codex" as const, model: "", effort: "", fast: false });
  const { listenForDraftCommits } = await import("../renderer/src/surfaces/sideDraftInput");
  vi.stubGlobal("document", new EventTarget());
  const remove = listenForDraftCommits((chat, text, mark) => sidePage.commitComposerText(chat, text, selection, mark));
  const acknowledged = !document.dispatchEvent(new CustomEvent("cadrega-draft-commit", {
    detail: JSON.stringify({ chat: "child", text: "queued before promotion" }),
    cancelable: true,
  }));
  expect(acknowledged).toBe(true);
  await Promise.resolve(); // Let the peer get the storage notification.
  remove();
  expect(sidePage.draftText("child")).toBe("queued before promotion");
  expect([...storage.values()].map(entry => JSON.parse(entry).text)).toContain("queued before promotion");

  // Only showing the child on the already open column refreshes its preview cache.
  expect(mainPage.draftText("child")).toBe(""); // No following between shows.
  mainPage.readShownDraft("child");
  expect(mainPage.draftText("child")).toBe("queued before promotion");
});

it("keeps the field’s in-memory draft if its save did not fit in storage", async () => {
  vi.resetModules();
  const slots = new Map<string, string>();
  let full = false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => slots.get(key) ?? null,
    setItem(key: string, value: string) {
      if (full) throw new Error("quota");
      slots.set(key, value);
    },
  });
  const { keptDrafts } = await import("../renderer/src/surfaces/memory");
  const old = { text: "stored", files: [] }, newer = { text: "local", files: [] };
  keptDrafts.save("child", old);
  full = true;
  keptDrafts.save("child", newer);
  expect(keptDrafts.onShow("child", newer)).toBe(newer);
});
