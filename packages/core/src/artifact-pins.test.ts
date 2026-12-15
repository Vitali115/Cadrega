import { afterEach, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ArtifactReference, ArtifactsPush, Push } from "@cadrega/contracts";
import { Engine } from "./engine";
import { ArtifactPinStore } from "./artifact-pins";
import { CanvasStore } from "./canvas";
import { SpazioStore } from "./spazio";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { Adapter } from "../../providers/src/types";

/** Artefatti v3: pins for every kind (artifact-pins.ts). */
const widget: ArtifactReference = { kind: "widget", conversationId: "chat-1", itemId: "item-1", title: "Grafico", sha256: "a".repeat(64) };
const media: ArtifactReference = { kind: "media", id: "0b7c2f3e-1d4a-4c5b-8e6f-7a8b9c0d1e2f", name: "foto.png", mimeType: "image/png" };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});
async function folder() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-artifact-pins-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

it("keeps widget and media pins in a file of its own, newest first, across a restart", async () => {
  const root = await folder();
  const file = join(root, "artifact-pins.json");
  const store = new ArtifactPinStore(file);
  const pushes: ArtifactsPush[] = [];
  store.listeners.add((push) => pushes.push(push));
  expect(await store.list()).toEqual([]);
  expect(await store.set(widget, true, 1000)).toBe(true);
  expect(await store.set(media, true, 2000)).toBe(true);
  // Pinned again with a new title: its moment stays, its reference is the new one.
  await store.set({ ...widget, title: "Grafico 2" }, true, 3000);
  expect((await store.list()).map((p) => [p.ref.kind, p.pinnedAt])).toEqual([["media", 2000], ["widget", 1000]]);
  expect(pushes).toHaveLength(3);
  expect(pushes.at(-1)).toEqual({ type: "artifacts", kind: "pins", pins: await store.list() });
  // Another store on the same file (a restart) reads them back.
  const again = new ArtifactPinStore(file);
  expect(await again.list()).toEqual([
    { ref: media, pinnedAt: 2000 },
    { ref: { ...widget, title: "Grafico 2" }, pinnedAt: 1000 },
  ]);
  // Unpinning one that is pinned is a change; one that is not is none, and announces nothing.
  expect(await again.set(media, false)).toBe(false);
  expect(await again.set(media, false)).toBe(false);
  expect((await again.list()).map((p) => p.ref.kind)).toEqual(["widget"]);
  // Only widgets and media live here.
  await expect(store.set({ kind: "page", id: "p", title: "x" }, true)).rejects.toThrow(/Only widgets and media/);
});

it("reads a file from a newer build without losing what it does not understand, and refuses past its bound", async () => {
  const root = await folder();
  const file = join(root, "artifact-pins.json");
  const future = { kind: "hologram", id: "h1", title: "Futuro" };
  await writeFile(file, JSON.stringify({ version: 7, colour: "blue", pins: [{ ref: future, pinnedAt: 5 }, { ref: widget, pinnedAt: 4 }, "rotto"] }));
  const store = new ArtifactPinStore(file, 2);
  expect(await store.list()).toEqual([{ ref: widget, pinnedAt: 4 }]);
  await store.set(media, true, 9);
  const written = JSON.parse(await readFile(file, "utf8"));
  expect(written.colour).toBe("blue");
  expect(written.pins).toEqual([{ ref: media, pinnedAt: 9 }, { ref: widget, pinnedAt: 4 }, { ref: future, pinnedAt: 5 }, "rotto"]);
  // The bound counts this build's pins: a third is refused with words, re-pinning one is not.
  await expect(store.set({ ...media, id: "1b7c2f3e-1d4a-4c5b-8e6f-7a8b9c0d1e2f" }, true)).rejects.toThrow(/Al massimo 2/);
  await store.set(media, true, 10);
});

it("never writes over a file it cannot read or parse: the change is refused with words, the next one reads again", async () => {
  const root = await folder();
  const file = join(root, "artifact-pins.json");
  // Not readable as a file (a transient EACCES or EMFILE says the same): no pin is lost.
  await mkdir(file);
  const store = new ArtifactPinStore(file);
  await expect(store.set(widget, true, 1)).rejects.toThrow(/Non riesco a leggere i preferiti/);
  await expect(store.list()).rejects.toThrow(/il file resta com'è/);
  expect((await stat(file)).isDirectory()).toBe(true);
  // Readable again: read anew, not the empty answer of the failure.
  await rm(file, { recursive: true });
  const saved = JSON.stringify({ version: 1, pins: [{ ref: media, pinnedAt: 7 }] });
  await writeFile(file, saved);
  expect(await store.list()).toEqual([{ ref: media, pinnedAt: 7 }]);
  // A file that does not parse is kept as it is.
  await writeFile(file, "{not json");
  const broken = new ArtifactPinStore(file);
  await expect(broken.set(widget, true, 2)).rejects.toThrow(/Non riesco a leggere i preferiti/);
  await expect(broken.set(media, false)).rejects.toThrow(/Non riesco a leggere i preferiti/);
  expect(await readFile(file, "utf8")).toBe("{not json");
  for (const odd of ["[]", "null", '{"pins": {"a": 1}}']) {
    await writeFile(file, odd);
    await expect(new ArtifactPinStore(file).set(widget, true)).rejects.toThrow(/Non riesco a leggere i preferiti/);
    expect(await readFile(file, "utf8")).toBe(odd);
  }
  // No file at all is no pins.
  await rm(file);
  const fresh = new ArtifactPinStore(file);
  expect(await fresh.list()).toEqual([]);
  await fresh.set(widget, true, 1);
  expect(JSON.parse(await readFile(file, "utf8")).pins).toEqual([{ ref: widget, pinnedAt: 1 }]);
});

it("writes back an entry it reads with the fields a newer build gave it, until it changes it", async () => {
  const root = await folder();
  const file = join(root, "artifact-pins.json");
  const later = { ref: { ...widget, palette: "notte" }, pinnedAt: 4, folder: "Lavoro" };
  await writeFile(file, JSON.stringify({ version: 2, pins: [later] }));
  const store = new ArtifactPinStore(file);
  expect(await store.list()).toEqual([{ ref: widget, pinnedAt: 4 }]);
  await store.set(media, true, 9);
  expect(JSON.parse(await readFile(file, "utf8")).pins).toEqual([{ ref: media, pinnedAt: 9 }, later]);
  // Pinned again here (a new title): written as this build's own.
  await store.set({ ...widget, title: "Nuovo" }, true, 10);
  expect(JSON.parse(await readFile(file, "utf8")).pins).toEqual([{ ref: media, pinnedAt: 9 }, { ref: { ...widget, title: "Nuovo" }, pinnedAt: 4 }]);
});

async function engine() {
  const root = await folder();
  const db = new Database(join(root, "test.sqlite"));
  const storage = new Proxy({}, {
    get: (_, method: keyof Database) => async (...args: any[]) => (db[method] as any).apply(db, args),
  }) as AsyncPersistence;
  const canvas = new CanvasStore(join(root, "artifacts"));
  const spazio = new SpazioStore(join(root, "spazio", "pages"));
  const artifactPins = new ArtifactPinStore(join(root, "artifact-pins.json"));
  const adapter: Adapter = async () => {};
  const e = new Engine(storage, { codex: adapter }, {
    defaultCwd: root,
    maxRuns: 2,
    canvas,
    spazio,
    artifactPins,
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  await e.init();
  cleanup.unshift(async () => {
    await e.close();
    db.close();
  });
  const pushes: Push[] = [];
  e.listeners.add((push) => pushes.push(push));
  return { engine: e, canvas, spazio, artifactPins, pushes, root };
}
const pin = (e: Engine, ref: ArtifactReference, pinned: boolean, actor: "local" | "remote" = "local") =>
  e.request({ method: "artifacts.pin", ref, pinned }, undefined, undefined, undefined, "user", actor);

it("pins every kind through one command: a canvas and a page in their own document, a widget and a media in the core's", async () => {
  const s = await engine();
  const made = await s.canvas.create({ title: "Home" });
  const page = await s.spazio.create({ title: "Brief", blocks: [{ text: "ciao" }] }, { kind: "user" });
  expect(await pin(s.engine, { kind: "canvas", id: made.id, title: "Home" }, true)).toEqual({ pinned: true });
  expect((await s.canvas.get(made.id))!.pinned).toBe(true);
  expect(s.pushes.some((p) => p.type === "canvas" && p.kind === "updated" && p.artifactId === made.id)).toBe(true);
  expect(await pin(s.engine, { kind: "page", id: page.id, title: "Brief" }, true)).toEqual({ pinned: true });
  expect((await s.spazio.get(page.id))!.pinned).toBe(true);
  expect(await pin(s.engine, widget, true)).toEqual({ pinned: true });
  expect(await pin(s.engine, media, true)).toEqual({ pinned: true });
  const listed = (await s.engine.request({ method: "artifacts.pins" })) as { pins: { ref: ArtifactReference }[] };
  // Only the widgets and the media: a canvas and a page say it in their own lists.
  expect(listed.pins.map((p) => p.ref.kind)).toEqual(["media", "widget"]);
  const pinPushes = s.pushes.filter((p): p is ArtifactsPush => p.type === "artifacts");
  expect(pinPushes).toHaveLength(2);
  expect(pinPushes.at(-1)!.pins.map((p) => p.ref.kind)).toEqual(["media", "widget"]);
  // And off again, each the same way.
  await pin(s.engine, { kind: "canvas", id: made.id, title: "Home" }, false);
  await pin(s.engine, { kind: "page", id: page.id, title: "Brief" }, false);
  await pin(s.engine, widget, false);
  expect((await s.canvas.get(made.id))!.pinned).toBe(false);
  expect((await s.spazio.get(page.id))!.pinned).toBeFalsy();
  expect(((await s.engine.request({ method: "artifacts.pins" })) as { pins: unknown[] }).pins).toHaveLength(1);
  // Unchanged twice is no new revision of the canvas.
  const revision = (await s.canvas.get(made.id))!.revision;
  await pin(s.engine, { kind: "canvas", id: made.id, title: "Home" }, false);
  expect((await s.canvas.get(made.id))!.revision).toBe(revision);
});

it("refuses a board by itself, a canvas or a page that is not there, and every pin command from another Computer", async () => {
  const s = await engine();
  const made = await s.canvas.create({ title: "Home" });
  await expect(pin(s.engine, { kind: "canvas", id: made.id, title: "Home", pageId: "page-1", boardId: "Artboard-1.dc.html" }, true)).rejects.toThrow(/Una tavola non si fissa da sola/);
  await expect(pin(s.engine, { kind: "canvas", id: "7c9e6679-7425-40de-944b-e07fc1f90ae7", title: "Via" }, true)).rejects.toThrow(/non esiste più/);
  await expect(pin(s.engine, { kind: "page", id: "missing", title: "Via" }, true)).rejects.toThrow(/non esiste più/);
  await expect(pin(s.engine, widget, true, "remote")).rejects.toThrow(/Da un altro Mac/);
  await expect(s.engine.request({ method: "artifacts.pins" }, undefined, undefined, undefined, "user", "remote")).rejects.toThrow(/Da un altro Mac/);
  await expect(s.engine.request({ method: "artifacts.thumb", ref: widget }, undefined, undefined, undefined, "user", "remote")).rejects.toThrow(/Da un altro Mac/);
  expect(await s.artifactPins.list()).toEqual([]);
  expect((await s.canvas.get(made.id))!.pinned).toBe(false);
});

it("a pinned widget or media whose file is gone stays listed, and unpins", async () => {
  const s = await engine();
  // Neither the widget's page nor the attachment exists in this core: pinning names them, never reads them.
  await pin(s.engine, widget, true);
  await pin(s.engine, media, true);
  expect(((await s.engine.request({ method: "artifacts.pins" })) as { pins: unknown[] }).pins).toHaveLength(2);
  await pin(s.engine, media, false);
  expect(((await s.engine.request({ method: "artifacts.pins" })) as { pins: { ref: ArtifactReference }[] }).pins.map((p) => p.ref)).toEqual([widget]);
});
