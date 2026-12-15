import { afterEach, expect, it } from "vitest";
import { inOtherWindow } from "../inWindow";

/**
 * Another Computer's composer page inside this Mac's window (P1a, inWindow.ts): its gestures that
 * the helper's table refuses are not shown, and the side of a started chat becomes «Porta
 * davanti» (that Computer's chat in front, which the shell qualifies by the channel).
 */
const original = (globalThis as { window?: unknown }).window;
afterEach(() => {
  (globalThis as { window?: unknown }).window = original;
});

it("is the single window's helper's page alone, never the mirror window's nor this Mac's", () => {
  (globalThis as { window?: unknown }).window = { cadregaDesktop: { computer: "Studio", inWindow: true } };
  expect(inOtherWindow()).toBe(true);
  (globalThis as { window?: unknown }).window = { cadregaDesktop: { computer: "Studio" } };
  expect(inOtherWindow()).toBe(false);
  (globalThis as { window?: unknown }).window = { cadregaDesktop: {} };
  expect(inOtherWindow()).toBe(false);
});

/**
 * The conductor's rule 8, extended after scene p1a-7 (requests open 1 → 1, queued 6): in another
 * Computer's page, while a permission waits in that chat, ⌘↵ queued what was typed blind as
 * messages to that Computer's agent. There the keyboard does not send while a permission waits
 * (the same state that shows its card); the button still sends; decided, the keyboard sends again.
 */
it("holds the keyboard's send in another Computer's page while a permission waits in that chat, never on this Mac", async () => {
  const { keyboardSendHeld } = await import("../inWindow");
  const permission = { conversationId: "mini-chat" };
  const question = { conversationId: "mini-chat", questions: [{ id: "q" }] };
  (globalThis as { window?: unknown }).window = { cadregaDesktop: { computer: "Studio", inWindow: true } };
  expect(keyboardSendHeld([permission], "mini-chat")).toBe(true);
  expect(keyboardSendHeld([permission], "other-chat")).toBe(false);
  expect(keyboardSendHeld([question], "mini-chat")).toBe(false);
  expect(keyboardSendHeld([], "mini-chat"), "decided: the keyboard sends again").toBe(false);
  (globalThis as { window?: unknown }).window = { cadregaDesktop: { computer: "Studio" } };
  expect(keyboardSendHeld([permission], "mini-chat"), "its own window («Apri»)").toBe(false);
  (globalThis as { window?: unknown }).window = { cadregaDesktop: {} };
  expect(keyboardSendHeld([permission], "mini-chat"), "this Mac's chats").toBe(false);
  // ONE decision, at the entrance of the composer's send (the fourth reading of d906018f), before
  // the draft or the queue: Return in the field and the round button from the keyboard are the
  // keyboard's; a click is the pointer's, and sends.
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
  const submit = source.slice(source.indexOf("async function submit("), source.indexOf("if (sending.current) return;", source.indexOf("async function submit(")));
  expect(submit).toContain("if (sendHeld(event)) return;");
  // Judged with the approvals of the instant (the store), not those this render closed.
  expect(source).toContain("if (heldVia.current === \"pointer\" || !keyboardSendHeld(client.approvals.get(), conversation?.id)) return false;");
  expect(source).toContain("submitVia.current = e.detail > 0 ? \"pointer\" : \"keyboard\";");
  // Two points since stage 3, and no more: the gesture (`sendHeld`), and the cut's check again right
  // before the first effect on the other Computer, in the dispatch of an attempt (`runHeld`).
  expect(source.match(/keyboardSendHeld\(/g)?.length, "two points only").toBe(2);
  const run = source.slice(source.indexOf("  async function runHeld("), source.indexOf("  async function submit("));
  expect(run).toContain('held: () => via === "keyboard" && keyboardSendHeld(client.approvals.get(), attempt.content.conversationId),');
  // The eleventh reading: no road of `submit` reaches a request that sends without asking AFTER its
  // last wait. Every `await` that comes before a sending request in submit is followed, before that
  // request, by `sendHeld(event, true)`.
  const body = source.slice(source.indexOf("async function submit("), source.indexOf("  const closeStash ="));
  const sends = /queue\.add\(|queue\.edit\(|method: "run\.start"|sendToVoice\(\)/g;
  for (const send of body.matchAll(sends)) {
    const before = body.slice(0, send.index);
    const lastWait = Math.max(...[...body.matchAll(/await (?!queue\.add|queue\.edit|client\.request\(\{\s*method: "run\.start"|sendToVoice)/g)].map((m) => m.index!).filter((at) => at < send.index!));
    const asked = before.lastIndexOf("sendHeld(event");
    expect(asked, `${send[0]} at ${send.index}: asked after its last wait`).toBeGreaterThan(lastWait);
  }
});
