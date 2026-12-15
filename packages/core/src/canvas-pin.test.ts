import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanvasPush } from "@cadrega/contracts";
import { CanvasStore } from "./canvas";

/**
 * Artefatti v3: a pin made outside the canvas's editor (`artifacts.pin` → `CanvasStore.pin`) while
 * the editor is open with unsaved changes. The editor saves its whole artifact with the
 * `baseRevision` and the `pinned` it loaded (canvasApp.js `flush`), at every edit and camera move.
 */
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function store() {
  const root = await mkdtemp(join(tmpdir(), "cadrega-canvas-pin-"));
  roots.push(root);
  const s = new CanvasStore(root);
  const pushes: CanvasPush[] = [];
  s.listeners.add((push) => pushes.push(push));
  return { store: s, pushes };
}

it("an editor that loaded revision N saves its edits after a pin made meanwhile, and the pin stays", async () => {
  const { store: s, pushes } = await store();
  const made = await s.create({ title: "Aperto" });
  // The editor loads it: revision N, not pinned.
  const loaded = (await s.get(made.id))!;
  const N = loaded.revision;
  // Pinned from the gallery while the editor has unsaved changes.
  pushes.length = 0;
  await s.pin(made.id, true);
  // The lists learn of it at once, by the push they already handle (same revision: no content changed).
  expect(pushes).toEqual([{ type: "canvas", kind: "updated", artifactId: made.id, revision: N, origin: "ui" }]);
  // The editor's save: its edit, its old baseRevision, the `pinned` it loaded.
  const edited = { ...loaded.config, title: "Aperto, modificato" };
  const saved = await s.save(made.id, { config: edited, ui: loaded.ui, pinned: false, baseRevision: N });
  expect(saved.revision).toBe(N + 1);
  const after = (await s.get(made.id))!;
  expect(after.config.title).toBe("Aperto, modificato");
  expect(after.pinned).toBe(true);
  // Its next saves (a camera move, another edit) keep echoing what it loaded: the pin stays.
  await s.save(made.id, { config: edited, ui: { ...loaded.ui, views: { "page-1": { x: 5, y: 5, z: 1 } } }, pinned: false, baseRevision: N + 1 });
  await s.save(made.id, { config: { ...edited, title: "Terza" }, ui: loaded.ui, pinned: false, baseRevision: N + 1 });
  expect((await s.get(made.id))!).toMatchObject({ pinned: true, config: { title: "Terza" } });
  // Unpinned from outside again: the editor's echo does not pin it back.
  await s.pin(made.id, false);
  await s.save(made.id, { config: { ...edited, title: "Quarta" }, ui: loaded.ui, pinned: false, baseRevision: N + 2 });
  expect((await s.get(made.id))!.pinned).toBe(false);
});

it("a save that carries another pinned changes it as before, and the pin itself is no edit", async () => {
  const { store: s } = await store();
  const made = await s.create({ title: "Diretto" });
  const before = (await s.get(made.id))!;
  // canvas.save { pinned } as the canvas app has always sent it.
  const r1 = await s.save(made.id, { config: before.config, pinned: true, baseRevision: before.revision });
  expect(r1.revision).toBe(before.revision + 1);
  expect((await s.get(made.id))!.pinned).toBe(true);
  const r2 = await s.save(made.id, { config: before.config, pinned: false, baseRevision: r1.revision });
  expect((await s.get(made.id))!.pinned).toBe(false);
  // A pin keeps the revision and the time of the last change.
  const now = (await s.get(made.id))!;
  await s.pin(made.id, true);
  const pinned = (await s.get(made.id))!;
  expect(pinned).toMatchObject({ pinned: true, revision: r2.revision, updatedAt: now.updatedAt });
  // A stale base is still a conflict: only a pin-only step is not one.
  await s.save(made.id, { config: { ...before.config, title: "x" }, baseRevision: pinned.revision });
  await expect(s.save(made.id, { config: before.config, baseRevision: pinned.revision })).rejects.toThrow(/changed elsewhere/);
  // A copy starts unpinned, with no echo of its source's.
  const copy = await s.duplicate(made.id);
  expect(copy.pinned).toBe(false);
  expect(copy).not.toHaveProperty("savedPinned", true);
});
