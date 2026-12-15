import type { Conversation, Later } from "@cadrega/contracts";
import { describe, expect, it, vi } from "vitest";
import { laterKey } from "../island/kinds/later";
import { IslandQueue } from "../island/queue";
import { actionFace } from "../island/types";
import { LATER_PUT_OFF } from "../sidebarView";
import { NotchBinder, type NotchActions } from "./bind";
import { LINK_GRACE_MS, NotchDeriver, type NotchInput, type Reminders } from "./derive";

const NOW = 1_000_000;
const chat = (id: string, patch: Partial<Conversation> = {}): Conversation =>
  ({ id, title: `Chat ${id}`, cwd: "/tmp", provider: "codex", model: "gpt", state: "idle", runId: null, updatedAt: 0, ...patch }) as Conversation;
const come = (id: string, until: number, note?: string): Reminders["rows"][number] => ({ chat: chat(id), later: { id, at: until - 3_600_000, until, ...(note ? { note } : {}) } as Later });
const reminders = (rows: Reminders["rows"], next: number | null = null): Reminders => ({ rows, next });
const base = (patch: Partial<NotchInput> = {}): NotchInput => ({ now: NOW, front: "a", conversations: [chat("a"), chat("b")], approvals: [], usage: null, online: true, linked: true, ...patch });
const actions = () =>
  ({ open: vi.fn(), resolve: vi.fn(), more: vi.fn(async () => null), allowMore: vi.fn(), openProviders: vi.fn(), stopVoice: vi.fn(), takeLater: vi.fn(), remind: vi.fn() }) satisfies NotchActions;

describe("«Ricordamelo» in the island", () => {
  it("stands for every reminder that has come, its chat in front too", () => {
    const d = new NotchDeriver();
    const out = d.update(base({ front: "a", reminders: reminders([come("a", NOW - 10), come("b", NOW - 20, "Perché")]) }));
    expect(out.standing.map((s) => s.key)).toEqual(["later:a", "later:b"]);
    expect(out.moments).toEqual([]);
  });

  it("is said at the first reading after a start, for reminders that came while the app was closed", () => {
    const q = new IslandQueue();
    const b = new NotchBinder(q, actions(), () => NOW);
    // A deriver new as at a start: no snapshot before this one.
    b.apply(new NotchDeriver().update(base({ reminders: reminders([come("b", NOW - 86_400_000)]) })), []);
    const shown = q.get("later:b");
    expect(shown?.kind).toBe("later");
    // It arrives compact.
    expect(shown?.alertedAt).not.toBeNull();
    expect(shown?.alert).toMatchObject({ mode: "peek" });
  });

  it("goes at once when it no longer stands (taken, put off, archived), and comes back as a new arrival", () => {
    const q = new IslandQueue();
    const b = new NotchBinder(q, actions(), () => NOW);
    const d = new NotchDeriver();
    b.apply(d.update(base({ reminders: reminders([come("b", NOW - 10)]) })), []);
    const first = q.get("later:b")!;
    b.apply(d.update(base({ reminders: reminders([], NOW + LATER_PUT_OFF) })), []);
    expect(q.get("later:b")).toBeUndefined();
    b.apply(d.update(base({ now: NOW + LATER_PUT_OFF, reminders: reminders([come("b", NOW + LATER_PUT_OFF)]) })), []);
    const again = q.get("later:b")!;
    expect(again.seq).not.toBe(first.seq);
    expect(again.alertSeq).not.toBe(first.alertSeq);
  });

  it("changes in place when its note or its chat's title change, without saying it again", () => {
    const q = new IslandQueue();
    const b = new NotchBinder(q, actions(), () => NOW);
    const d = new NotchDeriver();
    b.apply(d.update(base({ reminders: reminders([come("b", NOW - 10)]) })), []);
    const alerted = q.get("later:b")!.alertSeq;
    b.apply(d.update(base({ reminders: reminders([come("b", NOW - 10, "Una nota")]) })), []);
    expect((q.get("later:b")!.data as { note?: string }).note).toBe("Una nota");
    expect(q.get("later:b")!.alertSeq).toBe(alerted);
  });

  it("several at once each stand, ranked by the queue", () => {
    const q = new IslandQueue();
    const b = new NotchBinder(q, actions(), () => NOW);
    b.apply(new NotchDeriver().update(base({ reminders: reminders([come("a", NOW - 5), come("b", NOW - 9), come("c", NOW - 1)]) })), []);
    expect(q.snapshot().activities.filter((a) => a.kind === "later")).toHaveLength(3);
  });

  it("«Apri» opens the chat and takes the reminder; «Fra 1 ora» puts it off an hour; «Fatto» takes it", () => {
    const q = new IslandQueue();
    const a = actions();
    const b = new NotchBinder(q, a, () => NOW);
    b.apply(new NotchDeriver().update(base({ reminders: reminders([come("b", NOW - 10)]) })), []);
    const run = (id: string) => q.get("later:b")!.actions!.find((x) => x.id === id)!.run!({} as never);
    run("open");
    expect(a.open).toHaveBeenCalledWith("b");
    expect(a.takeLater).toHaveBeenCalledWith("b");
    run("put-off");
    expect(a.remind).toHaveBeenCalledWith("b", NOW + LATER_PUT_OFF);
    a.takeLater.mockClear();
    run("done");
    expect(a.takeLater).toHaveBeenCalledWith("b");
    expect(a.open).toHaveBeenCalledTimes(1);
    // Every button stands for this reminder at this time.
    expect(q.get("later:b")!.actions!.map((x) => x.key)).toEqual([laterKey({ conversationId: "b", until: NOW - 10 }), laterKey({ conversationId: "b", until: NOW - 10 }), laterKey({ conversationId: "b", until: NOW - 10 })]);
    expect(new Set(q.get("later:b")!.actions!.map(actionFace)).size).toBe(3);
  });

  it("wakes once, at the next reminder to come; never with none to come; the link's grace first when it is sooner", () => {
    const d = new NotchDeriver();
    d.update(base());
    expect(d.wakeAt()).toBeNull();
    d.update(base({ reminders: reminders([], NOW + 60_000) }));
    expect(d.wakeAt()).toBe(NOW + 60_000);
    d.update(base({ linked: false, reminders: reminders([], NOW + 60_000) }));
    expect(d.wakeAt()).toBe(NOW + LINK_GRACE_MS);
    d.update(base({ linked: false, reminders: reminders([], NOW + 1_000) }));
    expect(d.wakeAt()).toBe(NOW + 1_000);
    d.update(base({ reminders: reminders([]) }));
    expect(d.wakeAt()).toBeNull();
  });

  it("one whose take or put-off never reached the core comes back as its resting pill, not as a new arrival; a new time is news", () => {
    const q = new IslandQueue();
    const b = new NotchBinder(q, actions(), () => NOW);
    const d = new NotchDeriver();
    b.apply(d.update(base({ reminders: reminders([come("b", NOW - 10)]) })), []);
    expect(q.get("later:b")!.alertedAt).not.toBeNull();
    // «Fatto»: the page's copy takes it at once…
    b.apply(d.update(base({ reminders: reminders([]) })), []);
    expect(q.get("later:b")).toBeUndefined();
    // …and the core never had it: the page goes back to what the core holds.
    b.apply(d.update(base({ reminders: reminders([come("b", NOW - 10)]) })), []);
    expect(q.get("later:b")).toBeTruthy();
    expect(q.get("later:b")!.alertedAt).toBeNull();
    // Put off for real, and come at its new time: said again.
    b.apply(d.update(base({ reminders: reminders([]) })), []);
    b.apply(d.update(base({ now: NOW + LATER_PUT_OFF, reminders: reminders([come("b", NOW + LATER_PUT_OFF)]) })), []);
    expect(q.get("later:b")!.alertedAt).not.toBeNull();
  });
});
