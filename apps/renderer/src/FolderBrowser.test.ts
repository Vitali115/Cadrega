import { describe, expect, it, vi } from "vitest";
// The drawing's modules touch the page on import; the browser's behaviour is the model's alone.
vi.mock("./CxMenu", () => ({ CxMenu: () => null }));
vi.mock("./ui", () => ({ Icon: () => null }));
vi.mock("./surfaces/arming", () => ({ armAnchor: () => ({}), armControl: {}, onArmRefused: () => () => {} }));
import type { FoldersListAnswer, FoldersRootsAnswer } from "@cadrega/contracts";
import { crumbsOf, folderBrowser } from "./FolderBrowser";

/**
 * Delivery 2, «Scegli cartella…» on another Computer (FolderBrowser.tsx), against a fake of that
 * Computer's three commands (packages/contracts/src/folders.ts): the roots it allows, a listing cut,
 * a refusal said in its words, a created folder chosen by the path the core answered, a listing that
 * lands late for a folder already left, «Cadrega projects» not made yet.
 */
type Pending = { body: Record<string, unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void };
function fake() {
  const asked: Pending[] = [];
  const asker = {
    request<T>(body: Record<string, unknown>) {
      return new Promise<T>((resolve, reject) => void asked.push({ body, resolve: resolve as (v: unknown) => void, reject }));
    },
  };
  const chosen: string[] = [];
  const model = folderBrowser(asker, (path) => chosen.push(path));
  const last = (method: string) => [...asked].reverse().find((a) => a.body.method === method)!;
  return { asked, model, chosen, last };
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const ROOTS: FoldersRootsAnswer = {
  roots: [
    { path: "/Users/mini/progetti/cadrega", name: "cadrega", kind: "project" },
    { path: "/Users/mini/Cadrega projects", name: "Cadrega projects", kind: "cadrega", made: false },
    { path: "/Users/mini/Lavoro", name: "Lavoro", kind: "added" },
  ],
  addedOn: "Su Mac mini: Impostazioni › Computer › Cartelle per gli altri computer",
};
const listing = (path: string, root: string, folders: string[], over: Partial<FoldersListAnswer> = {}): FoldersListAnswer => ({
  path,
  root,
  parent: path === root ? null : path.slice(0, path.lastIndexOf("/")),
  folders,
  cut: false,
  ...over,
});

describe("the folder browser of another Computer", () => {
  it("opens on the roots that Computer allows, by their names and kinds, with its words for the foot; nothing else is asked", async () => {
    const t = fake();
    t.model.start();
    expect(t.asked.map((a) => a.body)).toEqual([{ method: "folders.roots" }]);
    t.last("folders.roots").resolve(ROOTS);
    await flush();
    expect(t.model.get()).toMatchObject({ roots: ROOTS, at: null, line: null });
  });

  it("a root opened: its subfolders; a listing cut says so; a folder opened goes down, «su» goes up inside the root", async () => {
    const t = fake();
    t.model.start();
    t.last("folders.roots").resolve(ROOTS);
    await flush();
    t.model.openRoot(ROOTS.roots[2]!);
    expect(t.last("folders.list").body).toEqual({ method: "folders.list", path: "/Users/mini/Lavoro" });
    t.last("folders.list").resolve(listing("/Users/mini/Lavoro", "/Users/mini/Lavoro", ["a", "b"], { cut: true }));
    await flush();
    expect(t.model.get().at).toMatchObject({ path: "/Users/mini/Lavoro", folders: ["a", "b"], cut: true, parent: null });
    t.model.open("/Users/mini/Lavoro/a");
    t.last("folders.list").resolve(listing("/Users/mini/Lavoro/a", "/Users/mini/Lavoro", ["x"]));
    await flush();
    expect(t.model.get().at).toMatchObject({ path: "/Users/mini/Lavoro/a", parent: "/Users/mini/Lavoro" });
    expect(crumbsOf(t.model.get().at!, "Lavoro")).toEqual([
      { label: "Lavoro", path: "/Users/mini/Lavoro" },
      { label: "a", path: "/Users/mini/Lavoro/a" },
    ]);
    t.model.top();
    expect(t.model.get().at).toBeNull();
  });

  it("a refusal is said in that Computer's words, and the browser stays where it was", async () => {
    const t = fake();
    t.model.start();
    t.last("folders.roots").resolve(ROOTS);
    await flush();
    t.model.open("/Users/mini/Lavoro");
    t.last("folders.list").resolve(listing("/Users/mini/Lavoro", "/Users/mini/Lavoro", ["segreta"]));
    await flush();
    t.model.open("/Users/mini/Lavoro/segreta");
    t.last("folders.list").reject(new Error("Error: Da un altro Mac questa cartella non si raggiunge: tiene i dati di Cadrega."));
    await flush();
    expect(t.model.get().line).toBe("Da un altro Mac questa cartella non si raggiunge: tiene i dati di Cadrega.");
    expect(t.model.get().at?.path).toBe("/Users/mini/Lavoro");
    expect(t.chosen).toEqual([]);
  });

  it("a listing that lands for a folder already left changes nothing (another opened, or the top level)", async () => {
    const t = fake();
    t.model.start();
    t.last("folders.roots").resolve(ROOTS);
    await flush();
    t.model.open("/Users/mini/Lavoro/a");
    const late = t.last("folders.list");
    t.model.open("/Users/mini/Lavoro/b");
    t.last("folders.list").resolve(listing("/Users/mini/Lavoro/b", "/Users/mini/Lavoro", ["b1"]));
    await flush();
    late.resolve(listing("/Users/mini/Lavoro/a", "/Users/mini/Lavoro", ["a1"]));
    await flush();
    expect(t.model.get().at?.path).toBe("/Users/mini/Lavoro/b");
    // Left for the top level: a listing that comes then changes nothing, nor does its refusal.
    t.model.open("/Users/mini/Lavoro/c");
    const left = t.last("folders.list");
    t.model.top();
    left.reject(new Error("Fuori dalle cartelle permesse."));
    await flush();
    expect(t.model.get()).toMatchObject({ at: null, line: null });
  });

  it("«Scegli» chooses the folder shown by the path that Computer answered for it", async () => {
    const t = fake();
    t.model.start();
    t.model.open("/Users/mini/Lavoro/./a");
    t.last("folders.list").resolve(listing("/Users/mini/Lavoro/a", "/Users/mini/Lavoro", []));
    await flush();
    t.model.choose();
    expect(t.chosen).toEqual(["/Users/mini/Lavoro/a"]);
  });

  it("«Nuova cartella»: the name asked in place, the folder made where it is shown and chosen by the path answered; a refusal said, the name kept", async () => {
    const t = fake();
    t.model.start();
    t.model.open("/Users/mini/Lavoro");
    t.last("folders.list").resolve(listing("/Users/mini/Lavoro", "/Users/mini/Lavoro", ["esiste"]));
    await flush();
    t.model.ask();
    t.model.name("esiste");
    t.model.create();
    expect(t.last("folders.create").body).toEqual({ method: "folders.create", parent: "/Users/mini/Lavoro", name: "esiste" });
    expect(t.model.get().creating).toEqual({ name: "esiste", busy: true });
    // A second press while it is under way asks nothing more.
    t.model.create();
    expect(t.asked.filter((a) => a.body.method === "folders.create")).toHaveLength(1);
    t.last("folders.create").reject(new Error("C'è già qualcosa con questo nome."));
    await flush();
    expect(t.model.get()).toMatchObject({ creating: { name: "esiste", busy: false }, line: "C'è già qualcosa con questo nome." });
    expect(t.chosen).toEqual([]);
    t.model.name("  nuova  ");
    t.model.create();
    expect(t.last("folders.create").body).toEqual({ method: "folders.create", parent: "/Users/mini/Lavoro", name: "nuova" });
    t.last("folders.create").resolve({ path: "/Users/mini/Lavoro/nuova" });
    await flush();
    expect(t.chosen).toEqual(["/Users/mini/Lavoro/nuova"]);
  });

  it("«Cadrega projects» not made yet: shown empty without a read (a read never makes it), not choosable, a folder can be made in it", async () => {
    const t = fake();
    t.model.start();
    t.last("folders.roots").resolve(ROOTS);
    await flush();
    t.model.openRoot(ROOTS.roots[1]!);
    expect(t.asked.filter((a) => a.body.method === "folders.list")).toEqual([]);
    expect(t.model.get().at).toMatchObject({ path: "/Users/mini/Cadrega projects", folders: [], unmade: true });
    t.model.choose();
    expect(t.chosen).toEqual([]);
    t.model.ask();
    t.model.name("orto");
    t.model.create();
    expect(t.last("folders.create").body).toEqual({ method: "folders.create", parent: "/Users/mini/Cadrega projects", name: "orto" });
  });

  it("closed: an answer that comes after changes nothing and chooses nothing", async () => {
    const t = fake();
    t.model.start();
    t.model.open("/Users/mini/Lavoro");
    t.last("folders.list").resolve(listing("/Users/mini/Lavoro", "/Users/mini/Lavoro", []));
    await flush();
    t.model.ask();
    t.model.name("tardi");
    t.model.create();
    t.model.close();
    t.last("folders.create").resolve({ path: "/Users/mini/Lavoro/tardi" });
    t.last("folders.roots").resolve(ROOTS);
    await flush();
    expect(t.chosen).toEqual([]);
    expect(t.model.get().roots).toBeNull();
  });
});
