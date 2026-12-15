import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { named } from "../notch/review-source";
import { laterActivity, laterKey, type LaterData, type LaterHandlers } from "./kinds/later";
import { initialIslandState, islandReducer, islandView, type IslandState } from "./machine";
import { DISMISS } from "./parts";
import { IslandQueue } from "./queue";
import { actionFace, PRIORITY, type ActivityContext, type ActivityInput, type IslandMode } from "./types";

const d = (patch: Partial<LaterData> = {}): LaterData => ({ conversationId: "c1", chat: "Refactor del core", until: 1_000_000, ...patch });
const handlers = (): LaterHandlers & Record<string, ReturnType<typeof vi.fn>> => ({ onOpen: vi.fn(), onPutOff: vi.fn(), onDone: vi.fn() });

function draw<D>(input: ActivityInput<D>, mode: IslandMode, part: "leading" | "trailing" | "minimal" | "expanded" = "expanded") {
  const activity = { ...input, createdAt: 0, updatedAt: 0, expiresAt: null, alertedAt: null, alertSeq: null, seq: 1, seenAt: null };
  const ctx: ActivityContext<D> = { activity, data: input.data, mode, act: () => {}, press: () => {}, dismiss: () => {}, expand: () => {}, collapse: () => {}, reducedMotion: true };
  const render = input.render[part];
  return render ? renderToStaticMarkup(<>{render(ctx)}</>) : "";
}
/** The island's real `makeCtx` (Island.tsx), read as the press review reads it. */
const ctxFor = (q: IslandQueue) => named("apps/renderer/src/island/Island.tsx", "makeCtx", { queue: q, reduced: false, onAction: undefined, dispatch: vi.fn(), actionFace, DISMISS });

describe("«Ricordamelo»: a saved chat's reminder that has come", () => {
  it("is one per chat, asks for attention, stays for eight seconds, and has no ×", () => {
    const a = laterActivity(d(), handlers());
    expect(a.id).toBe("later:c1");
    expect(a.kind).toBe("later");
    expect(a.priority).toBe(PRIORITY.attention);
    expect(a.persistent).toBe(false);
    expect(a.ttlMs).toBe(8000);
    expect(a.untilSeenMs).toBeUndefined();
    expect(a.dismissible).toBe(false);
    expect(a.alert).toEqual({ ms: 8000, mode: "peek" });
    expect(a.tone).toBe("warn");
    // «Segno»: the × is in the capsule's line; a reminder has none there either.
    expect(draw(a, "compact", "trailing")).not.toMatch(/sg-close|Chiudi/);
  });

  // «Segno»: the words are the capsule's line («Promemoria», then the chat and the person's own
  // note, as the approved widget writes it); the card adds the three actions as full buttons, the
  // first one filled. The old card's eyebrow, title and tinted primary button are gone.
  it("its line says «Promemoria», the chat's title and the note; its card has Apri · Fra 1 ora · Fatto", () => {
    const a = laterActivity(d({ note: "Riprendere la migrazione" }), handlers());
    const line = draw(a, "compact", "leading");
    expect(line).toContain("<b>Promemoria</b>");
    expect(line).toContain("Refactor del core: «Riprendere la migrazione»");
    const html = draw(a, "expanded");
    const labels = [...html.matchAll(/class="sg-button"[^>]*>([^<]+)<\/button>/g)].map((m) => m[1]);
    expect(labels).toEqual(["Apri", "Fra 1 ora", "Fatto"]);
    // None of them commits a consent: none shows the arming.
    expect(html).not.toContain("data-arming");
    expect(html).toMatch(/data-face="primary"[^>]*data-action="open"[^>]*>Apri/);
    expect(html.match(/data-face="secondary"/g)).toHaveLength(2);
    // Without a note the line is the chat's title alone.
    const bare = draw(laterActivity(d(), handlers()), "compact", "leading");
    expect(bare).toContain("Refactor del core");
    expect(bare).not.toContain("«");
  });

  it("rests as its pill: the bookmark and the title, and «Apri»", () => {
    const a = laterActivity(d(), handlers());
    expect(draw(a, "compact", "leading")).toContain("Refactor del core");
    expect(draw(a, "compact", "trailing")).toContain(">Apri<");
    expect(a.actions!.filter((x) => x.compact).map((x) => x.id)).toEqual(["open"]);
    expect(a.label).toBe("Ricordamelo: «Refactor del core»");
    expect(laterActivity(d({ note: "Perché" }), handlers()).label).toBe("Ricordamelo: «Refactor del core». Perché");
  });

  it("each button does its own thing", () => {
    const h = handlers();
    const q = new IslandQueue();
    q.push(laterActivity(d(), h));
    const ctx = ctxFor(q)(q.get("later:c1")!, "expanded");
    ctx.act("open");
    expect(h.onOpen).toHaveBeenCalledTimes(1);
    ctx.act("put-off");
    expect(h.onPutOff).toHaveBeenCalledTimes(1);
    ctx.act("done");
    expect(h.onDone).toHaveBeenCalledTimes(1);
    // None of them closes it: the document takes it away (notch/bind.ts).
    expect(q.get("later:c1")).toBeTruthy();
    expect(q.ending("later:c1")).toBeUndefined();
  });

  it("a press armed on one reminder does nothing once the chat's reminder is another", () => {
    const first = handlers();
    const second = handlers();
    const q = new IslandQueue();
    q.push(laterActivity(d({ until: 1_000 }), first));
    const drawn = ctxFor(q)(q.get("later:c1")!, "expanded");
    // Put off in another window, and come again: the same id, another time.
    q.push(laterActivity(d({ until: 2_000 }), second));
    drawn.act("open");
    drawn.act("done");
    expect(first.onOpen).not.toHaveBeenCalled();
    expect(second.onOpen).not.toHaveBeenCalled();
    expect(first.onDone).not.toHaveBeenCalled();
    expect(second.onDone).not.toHaveBeenCalled();
    expect(laterKey(d({ until: 1_000 }))).not.toBe(laterKey(d({ until: 2_000 })));
  });

  it("arrives compact and leaves after eight visible seconds", () => {
    let t = 1000;
    const q = new IslandQueue({ now: () => t });
    let s: IslandState = initialIslandState();
    const sync = () => (s = islandReducer(s, { type: "sync", activities: q.snapshot().activities, now: t }));
    q.push(laterActivity(d(), handlers()));
    sync();
    q.present(islandView(s).main!.seq);
    expect(islandView(s).mode).toBe("compact");
    t += 6000;
    q.prune(t);
    sync();
    s = islandReducer(s, { type: "tick", now: t });
    expect(islandView(s).mode).toBe("compact");
    expect(islandView(s).main?.id).toBe("later:c1");
    t += 2000;
    q.prune(t);
    sync();
    expect(islandView(s).main).toBeNull();
  });

  it("several at once are ranked as any activities: the newest reminder first, a chat that asks above them", () => {
    let t = 1000;
    const q = new IslandQueue({ now: () => t });
    q.push(laterActivity(d({ conversationId: "a", chat: "A" }), handlers()));
    t += 10;
    q.push(laterActivity(d({ conversationId: "b", chat: "B" }), handlers()));
    expect(q.snapshot().activities.map((a) => a.id)).toEqual(["later:b", "later:a"]);
    q.push({ id: "ask:x", kind: "ask", priority: PRIORITY.blocking, label: "x", data: null, render: { expanded: () => null }, persistent: true });
    expect(q.snapshot().activities.map((a) => a.id)).toEqual(["ask:x", "later:b", "later:a"]);
  });
});
