/**
 * Zero call notices on the island (Voce & Chiamate 3.5 v2): a call that is on, one that
 * rings and one that just ended are the floating pill's alone. The deriver still knows a
 * chat has its voice on (other readers may ask), but nothing of a call reaches the island's
 * queue: no card, no banner, no «finita». Everything else the island says is untouched.
 */
import { readFileSync } from "node:fs";
import type { Approval, Conversation } from "@cadrega/contracts";
import { describe, expect, it, vi } from "vitest";
import { IslandQueue } from "../island/queue";
import { NotchBinder, type NotchActions } from "./bind";
import { NotchDeriver, type NotchInput } from "./derive";
import { showsOnIsland } from "./shows";

const chat = (id: string, patch: Partial<Conversation> = {}): Conversation =>
  ({ id, title: `Chat ${id}`, cwd: "/tmp", provider: "codex", model: "gpt", state: "idle", runId: null, updatedAt: 0, ...patch }) as Conversation;
const approval = (id: string, conversationId: string): Approval =>
  ({ id, conversationId, runId: "r", title: "Vuole eseguire un comando", detail: "pnpm test", options: [{ id: "once", label: "Consenti", allow: true, scope: "once" }] }) as Approval;
const base = (patch: Partial<NotchInput> = {}): NotchInput => ({ now: 1_000_000, front: "a", conversations: [chat("a"), chat("b")], approvals: [], usage: null, online: true, linked: true, ...patch });
const actions = () => ({ open: vi.fn(), resolve: vi.fn(), stopVoice: vi.fn(), openProviders: vi.fn() }) as unknown as NotchActions;
/** The island's own filter, as NotchIsland.tsx applies it between the deriver and the binder. */
const shown = (deriver: NotchDeriver, input: NotchInput) => {
  const answer = deriver.update(input);
  return { ...answer, standing: answer.standing.filter((s) => showsOnIsland(s.kind)) };
};

describe("the island never says a call", () => {
  it("a call is not the island's; a permission, a notice, a reminder, another Computer's chat are", () => {
    expect(showsOnIsland("call")).toBe(false);
    for (const kind of ["ask", "notice", "later", "elsewhere", "orchestra-budget", "orchestra-full"]) expect(showsOnIsland(kind)).toBe(true);
  });

  it("a call starting, on, and ended: nothing in the queue at any moment, on the call's own chat or another", () => {
    const deriver = new NotchDeriver(),
      queue = new IslandQueue(),
      binder = new NotchBinder(queue, actions());
    const step = (conversations: Conversation[]) => {
      binder.apply(shown(deriver, base({ conversations })), conversations);
      return queue.snapshot().activities.map((a) => a.kind);
    };
    expect(step([chat("a"), chat("b")])).toEqual([]);
    // The deriver knows; the island does not say.
    expect(new NotchDeriver().update(base({ conversations: [chat("a"), chat("b", { voice: "starting" })] })).standing.map((s) => s.kind)).toEqual(["call"]);
    expect(step([chat("a"), chat("b", { voice: "starting" })])).toEqual([]);
    expect(step([chat("a"), chat("b", { voice: "active" })])).toEqual([]);
    expect(step([chat("a", { voice: "active" }), chat("b")])).toEqual([]);
    // Ended: no «finita» either.
    expect(step([chat("a"), chat("b")])).toEqual([]);
    expect(queue.get("call")).toBeUndefined();
  });

  it("a permission asked during a call still stands: only the call is kept off", () => {
    const deriver = new NotchDeriver(),
      queue = new IslandQueue(),
      binder = new NotchBinder(queue, actions());
    const conversations = [chat("a"), chat("b", { voice: "active" })];
    binder.apply(shown(deriver, base({ conversations, approvals: [approval("p1", "b")] })), conversations);
    expect(queue.snapshot().activities.map((a) => a.kind)).toEqual(["ask"]);
  });

  it("NotchIsland applies the rule to what stands and to what is already queued, whoever holds the call", () => {
    const source = readFileSync(new URL("./NotchIsland.tsx", import.meta.url), "utf8");
    expect(source).toContain("const show = showsOnIsland(s.kind) && allowed(");
    expect(source).toContain("!showsOnIsland(a.kind)) { delivery.suppress(a.receipt); queue.remove(a.id); }");
    // No exception for a page that does not draw the pill: the old «only while the pill shows» is gone.
    for (const gone of ["pillShows", "callStore", "onPill"]) expect(source).not.toContain(gone);
  });
});
