// The eleventh reading of the shell's keyboard (point 1): a permission raised while a keyboard Return
// waited for a model's pick did not hold the send. Since stage 3's cut a Return to another Computer
// never waits: a pick in progress refuses it at once; the permission guard is asked at the gesture,
// and again right before the first effect on that Computer (a permission then: the attempt is kept,
// not started). A click sends, the permission open or not (the pointer decides on purpose). The
// harness is continuityHarness.ts (the REAL `submit`, `sendHeld`, `sendToOther` and `runHeld`).
import { afterEach, expect, it, vi } from "vitest";
import { KEYBOARD_SEND_HELD } from "../inWindow";
import { field, helper, page, slowWriter, Studio, until } from "./continuityHarness";
afterEach(() => vi.unstubAllGlobals());

async function fixture(via: "keyboard" | "pointer", running: boolean, at = helper()) {
  const pg = await page(at.store);
  await pg.memory.loadKeptDrafts();
  const studio = new Studio();
  studio.chats.push({ id: "chat", provider: "codex" });
  const f = field(pg, studio, { key: "chat", conversation: { id: "chat", runId: running ? "run" : undefined }, text: "risposta", via });
  await until(() => pg.attempts.attemptsNow().state === "open");
  return { f, studio, pg, calls: () => studio.requests.map((r) => r.method) };
}

for (const running of [true, false]) {
  it(`a keyboard Return while a model's pick is in progress is refused at once, and nothing waits to go later (${running ? "the queue" : "a new turn"})`, async () => {
    const t = await fixture("keyboard", running);
    t.f.c.configuring.current = new Promise<boolean>(() => {});
    await t.f.c.submit({ key: "Enter", preventDefault() {} });
    expect(t.f.errors.at(-1)).toBe("Il cambio di modello non è ancora finito: non è partito niente.");
    t.f.raise();
    await new Promise((r) => setTimeout(r, 20));
    expect(t.calls(), "nothing goes, then or later").toEqual([]);
    expect(t.f.c.latest.current.text, "the text stays").toBe("risposta");
  });
}

it("a permission raised before the first effect holds a keyboard Return (kept, not started); a click sends, the permission open or not", async () => {
  const slow = slowWriter();
  const t = await fixture("keyboard", false, helper(undefined, { write: slow.write }));
  slow.hold();
  await t.f.c.submit({ key: "Enter", preventDefault() {} });
  await until(() => t.f.locked());
  t.f.raise();
  slow.release();
  await until(() => t.f.row()?.attempt.state, "kept");
  expect(t.f.row()!.attempt.state).toEqual({ kind: "notStarted", reason: "permission" });
  expect(t.calls()).toEqual([]);
  // Its card says it («Non è partito: c'è un permesso da decidere.»): the polish pass before delivery 4
  // says what a card shows there alone, so the page's line no longer repeats it (Composer.tsx `runHeld`).
  expect(t.f.errors, "said by the card alone").not.toContain(KEYBOARD_SEND_HELD);
  expect(t.f.errors).toEqual([]);
  // A click on «Verifica e completa»: the pointer decides, the permission still open.
  await t.f.c.completeHeld(t.f.row()!.attempt.attemptId, "pointer");
  await until(() => !t.f.row(), "done");
  expect(t.calls()).toEqual(["queue.add", "queue.send"]);
});
