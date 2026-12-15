import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HALF_WINDOW } from "../../packages/contracts/src/computers";
import { connectSettingsWriter } from "../../packages/connect/src/app-files";
import { computers } from "./computers";

/**
 * A pairing's end that asks the person to act is kept by the helper until the page has shown it
 * and the person has seen it (GPT-6.2 Astra's T5): `view().outcomes`, `seen`. Harness as in her R12
 * (apps/desktop/second-profile.review.test.ts): the protocol's accept stood in for.
 */
vi.mock("electron", () => ({ app: {}, globalShortcut: {}, nativeImage: {}, session: {}, shell: {}, systemPreferences: {} }));
const controls = vi.hoisted(() => ({ accept: vi.fn() }));
vi.mock("../../packages/connect/src/pairing", async (load) => ({ ...(await load<typeof import("../../packages/connect/src/pairing")>()), acceptPairing: controls.accept }));
const roots: string[] = [];
afterEach(async () => {
  controls.accept.mockReset();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it("keeps an end that asks the person, after its sheet was cancelled, until the page says it was seen; a plain failure is not kept", async () => {
  const root = await mkdtemp(join(tmpdir(), "outcomes-"));
  roots.push(root);
  await connectSettingsWriter(root).patch({ bridge: "ws://127.0.0.1:1", name: "Casa" });
  const sent: unknown[] = [];
  const service = computers({ data: root, send: (e: unknown) => sent.push(e), core: { onState: () => () => {}, state: () => undefined }, powers: {} } as never);
  try {
    let fail!: (e: Error) => void;
    controls.accept.mockImplementation(() => new Promise((_, reject) => (fail = reject)));
    const { id } = await service.accept("ABCD123456");
    await service.cancel(id);
    fail(new Error(HALF_WINDOW));
    await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ id, kind: "failed", reason: "half" })));
    expect((await service.view()).outcomes).toEqual([{ id, side: "accept", end: expect.objectContaining({ kind: "failed", reason: "half" }) }]);
    // Read again and again: still there until the person saw it.
    expect((await service.view()).outcomes).toHaveLength(1);
    await service.seen(id);
    expect((await service.view()).outcomes).toEqual([]);
    // A failure that asks nothing more of the person (a wrong code) is said, not kept.
    controls.accept.mockRejectedValueOnce(new Error("code unknown"));
    const second = await service.accept("ABCD123457");
    await vi.waitFor(() => expect(sent).toContainEqual(expect.objectContaining({ id: second.id, kind: "failed" })));
    expect((await service.view()).outcomes).toEqual([]);
  } finally {
    service.close();
  }
});

it("at capacity the ends to see are all kept and a new pairing is refused, with the reason, until the person has seen one (GPT-6.2 Astra's F3)", async () => {
  const { outcomesFull } = await import("./computers");
  const root = await mkdtemp(join(tmpdir(), "outcomes-"));
  roots.push(root);
  await connectSettingsWriter(root).patch({ bridge: "ws://127.0.0.1:1", name: "Casa" });
  const ended = new Set<string>();
  const service = computers({ data: root, send: (e: { id: string; kind: string }) => e.kind === "failed" && ended.add(e.id), core: { onState: () => () => {}, state: () => undefined }, powers: {} } as never);
  try {
    controls.accept.mockRejectedValue(new Error(HALF_WINDOW));
    // Up to the room kept for them, counting those still under way.
    let admitted = 0;
    for (;;) {
      const tried = await service.accept("ABCD123456").then(
        () => true,
        (error: Error) => (expect(error.message).toBe(outcomesFull()), false),
      );
      if (!tried) break;
      admitted++;
      expect(admitted).toBeLessThanOrEqual(64);
    }
    await vi.waitFor(() => expect(ended.size).toBe(admitted));
    // Nothing dropped: every end the person must see is there.
    const kept = (await service.view()).outcomes.map((o) => o.id);
    expect(kept.sort()).toEqual([...ended].sort());
    // Still full: refused again, nothing dropped.
    await expect(service.accept("ABCD123456")).rejects.toThrow(outcomesFull());
    expect((await service.view()).outcomes).toHaveLength(admitted);
    // One seen: there is room for one more.
    await service.seen(kept[0]!);
    await expect(service.accept("ABCD123456")).resolves.toMatchObject({ id: expect.any(String) });
  } finally {
    service.close();
  }
});
