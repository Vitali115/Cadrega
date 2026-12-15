import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { FoldersOffer } from "../../../../packages/contracts/src/computers";
import { ComputerSettingsPanel, FOLDERS_SAY, foldersOn } from "./ComputerSettings";
import { computersFake } from "./computersFake";
import { createComputersStore } from "./computersStore";

/**
 * Delivery 2, Settings › Computer «Cartelle per gli altri computer» on this Computer's own page: what
 * a paired Computer can do there and what it never can, «Cadrega projects», the parents added with
 * «Togli», «Aggiungi cartella…» with this Mac's own folder picker (the helper keeps them); none by
 * default. In a window on another Computer: a notice, no control.
 */
const NOW = new Date(2026, 10, 24, 9, 0).getTime();
const decode = (s: string) => s.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const original = (globalThis as { window?: unknown }).window;
afterEach(() => {
  (globalThis as { window?: unknown }).window = original;
});

function withFolders(served = true) {
  const fake = computersFake({ now: NOW });
  const offer: FoldersOffer = { cadrega: { path: "/Users/mini/Cadrega projects", made: false }, added: [] };
  const calls: string[] = [];
  let refuse: string | null = null;
  const view = fake.view.bind(fake);
  fake.view = async () => ({ ...(await view()), folders: { cadrega: offer.cadrega && { ...offer.cadrega }, added: offer.added.map((a) => ({ ...a })) } });
  if (served) {
    fake.addFolderRoot = async (path: string) => {
      calls.push(`add:${path}`);
      // As Electron gives a refusal of the helper to the page.
      if (refuse) throw new Error(`Error invoking remote method 'computers.addFolderRoot': Error: ${refuse}`);
      // The same folder again is trusted anew (present again).
      offer.added = [...offer.added.filter((a) => a.path !== path), { path, name: path.split("/").pop()!, present: true }];
    };
    fake.removeFolderRoot = async (path: string) => {
      calls.push(`remove:${path}`);
      offer.added = offer.added.filter((a) => a.path !== path);
    };
  }
  const store = createComputersStore(fake);
  return { store, calls, offer, refusing: (words: string | null) => (refuse = words) };
}
const page = (store: ReturnType<typeof createComputersStore>) => decode(renderToStaticMarkup(createElement(ComputerSettingsPanel, { store, now: NOW })));

describe("«Cartelle per gli altri computer»", () => {
  it("on this Mac's own page: says what a paired Computer can and never can do, «Cadrega projects», none added by default", async () => {
    const { store } = withFolders();
    await store.load();
    const html = page(store);
    expect(html).toContain(FOLDERS_SAY.title);
    expect(html).toContain(FOLDERS_SAY.can);
    expect(html).toContain(FOLDERS_SAY.never);
    expect(html).toContain("/Users/mini/Cadrega projects");
    expect(html).toContain(FOLDERS_SAY.unmade);
    expect(html).toContain(FOLDERS_SAY.none);
    expect(html).toContain("Aggiungi cartella…");
  });

  it("«Aggiungi cartella…» takes this Mac's own folder picker and the helper keeps it; «Togli» lets it go; the picker closed adds nothing", async () => {
    const { store, calls } = withFolders();
    await store.load();
    let picked: string | null = "/Users/mini/Lavoro";
    (globalThis as { window?: unknown }).window = { cadregaDesktop: { chooseDirectory: async () => picked } };
    await store.addFolderRoot();
    expect(calls).toEqual(["add:/Users/mini/Lavoro"]);
    expect(store.state.get().view?.folders?.added).toEqual([{ path: "/Users/mini/Lavoro", name: "Lavoro", present: true }]);
    const html = page(store);
    expect(html).toContain("Togli");
    expect(html).toContain(">Lavoro<");
    picked = null;
    await store.addFolderRoot();
    expect(calls).toEqual(["add:/Users/mini/Lavoro"]);
    await store.removeFolderRoot("/Users/mini/Lavoro");
    expect(calls).toEqual(["add:/Users/mini/Lavoro", "remove:/Users/mini/Lavoro"]);
    expect(store.state.get().view?.folders?.added).toEqual([]);
  });

  it("an added folder replaced under its name is said as no longer the same, with «Aggiungi di nuovo» beside «Togli», which trusts it anew", async () => {
    const { store, offer, calls } = withFolders();
    offer.added.push({ path: "/Users/mini/Vecchia", name: "Vecchia", present: false }, { path: "/Users/mini/Buona", name: "Buona", present: true });
    await store.load();
    const html = page(store);
    expect(html).toContain(`/Users/mini/Vecchia · ${FOLDERS_SAY.replaced}`);
    expect(html.match(/data-folder-again="([^"]*)"/g)).toEqual(['data-folder-again="/Users/mini/Vecchia"']);
    expect(html).toContain(FOLDERS_SAY.again);
    // No picker: the folder of that name, as it is now.
    (globalThis as { window?: unknown }).window = { cadregaDesktop: { chooseDirectory: async () => { throw new Error("no picker"); } } };
    await store.addFolderRoot("/Users/mini/Vecchia");
    expect(calls).toEqual(["add:/Users/mini/Vecchia"]);
    expect(store.state.get().view?.folders?.added.find((a) => a.path === "/Users/mini/Vecchia")?.present).toBe(true);
    expect(page(store)).not.toContain("data-folder-again");
  });

  it("«Cadrega projects» the core does not say: «non disponibile», never a guessed path", async () => {
    const { store, offer } = withFolders();
    offer.cadrega = null;
    await store.load();
    const html = page(store);
    expect(html).toMatch(/data-folder-offer="cadrega">non disponibile</);
    expect(html).not.toContain("/Users/mini/Cadrega projects");
  });

  it("a refusal of the helper is said in its words as they come, nothing added", async () => {
    const { store, refusing, calls } = withFolders();
    await store.load();
    (globalThis as { window?: unknown }).window = { cadregaDesktop: { chooseDirectory: async () => "/Users/mini/Lavoro/dentro" } };
    refusing("Questa cartella è già dentro «Lavoro», che hai aggiunto.");
    await store.addFolderRoot();
    expect(calls).toEqual(["add:/Users/mini/Lavoro/dentro"]);
    expect(store.state.get().notice).toEqual({ tone: "warn", text: "Questa cartella è già dentro «Lavoro», che hai aggiunto." });
    expect(store.state.get().view?.folders?.added).toEqual([]);
  });

  it("a helper that does not keep them: the control is off and says why; a view without the block: no group", async () => {
    const older = withFolders(false);
    await older.store.load();
    const html = page(older.store);
    expect(html).toContain(FOLDERS_SAY.older);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="Questa versione[^"]*"[^>]*>.*?Aggiungi cartella…/s);
    const plain = createComputersStore(computersFake({ now: NOW }));
    await plain.load();
    expect(page(plain)).not.toContain(FOLDERS_SAY.title);
  });

  it("in a window on another Computer: a notice that says where on that Computer they are chosen, no control", () => {
    (globalThis as { window?: unknown }).window = { cadregaDesktop: { computer: "Mac mini" } };
    const html = decode(renderToStaticMarkup(createElement(ComputerSettingsPanel, { bridge: null, now: NOW })));
    expect(html).toContain(foldersOn("Mac mini"));
    expect(html).not.toContain("Aggiungi cartella…");
    expect(html).not.toContain("Togli");
  });
});
