import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { callActivity, callStatus, orbPhase, type CallData } from "./kinds/call";
import { liveActivity, type LiveData } from "./kinds/live";
import { NOTICE_SPECS, noticeActivity, type NoticeTopic } from "./kinds/notice";
import { initialIslandState, islandReducer, islandView } from "./machine";
import { IslandQueue } from "./queue";
import { PRIORITY, type ActivityContext, type ActivityInput, type IslandMode } from "./types";

const call = (patch: Partial<CallData> = {}): CallData => ({
  phase: "live",
  title: "Isola dinamica",
  voice: "Cove",
  engine: "Codex",
  startedAt: 1000,
  muted: false,
  speaker: true,
  talker: "none",
  ...patch,
});

/** Renders one of an activity's renderers to markup, with a context that records what it asks. */
function draw<D>(input: ActivityInput<D>, mode: IslandMode, part: "leading" | "trailing" | "minimal" | "expanded" = "expanded") {
  const asked: string[] = [];
  const activity = { ...input, createdAt: 0, updatedAt: 0, expiresAt: null, alertedAt: null, alertSeq: null, seq: 1, seenAt: null };
  const ctx: ActivityContext<D> = {
    activity,
    data: input.data,
    mode,
    act: (id) => asked.push(`act:${id}`),
    press: (a) => asked.push(`press:${a.id}`),
    dismiss: () => asked.push("dismiss"),
    expand: () => asked.push("expand"),
    collapse: () => asked.push("collapse"),
    reducedMotion: true,
  };
  const render = input.render[part];
  return { html: render ? renderToStaticMarkup(<>{render(ctx)}</>) : "", asked };
}

describe("call", () => {
  it("says what happens in each state", () => {
    expect(callStatus(call({ phase: "connecting" }))).toBe("Mi collego a Cove…");
    expect(callStatus(call({ talker: "voice" }))).toBe("Cove parla");
    expect(callStatus(call({ talker: "person" }))).toBe("Ti ascolto");
    expect(callStatus(call({ muted: true, talker: "voice" }))).toBe("Microfono spento · Cove non ti sente");
    expect(callStatus(call())).toBe("Cove · Codex");
    expect(callStatus(call({ phase: "ending" }))).toBe("Chiusura della chat vocale…");
    expect(callStatus(call({ phase: "ended", endedAt: 1000 + 252_000 }))).toBe("Chat vocale finita · 4:12");
    expect(callStatus(call({ phase: "failed", error: "Nessun accesso alla voce" }))).toBe("Nessun accesso alla voce");
  });

  it("maps its phases to the voice orb's", () => {
    expect(orbPhase("connecting")).toBe("starting");
    expect(orbPhase("live")).toBe("active");
    expect(orbPhase("ending")).toBe("stopping");
    expect(orbPhase("ended")).toBe("inactive");
  });

  it("owns the island while it lasts, cannot be dismissed, and leaves soon once over", () => {
    const live = callActivity("c", call());
    expect(live.priority).toBe(PRIORITY.call);
    expect(live.persistent).toBe(true);
    expect(live.dismissible).toBe(false);
    const over = callActivity("c", call({ phase: "ended", endedAt: 5000 }), {}, call());
    expect(over.persistent).toBe(false);
    expect(over.ttlMs).toBeGreaterThan(1000);
    expect(over.dismissible).toBe(true);
  });

  it("alerts when it starts and when its phase changes, but not on mute or talk", () => {
    const first = callActivity("c", call({ phase: "connecting" }));
    expect(first.alert).toBeTruthy();
    const live = callActivity("c", call(), {}, call({ phase: "connecting" }));
    expect(live.realert).toBe(false);
    const muted = callActivity("c", call({ muted: true }), {}, call());
    expect(muted.alert).toBeUndefined();
    const ending = callActivity("c", call({ phase: "ending" }), {}, call());
    expect(ending.alert).toBeTruthy();
    expect(ending.realert).toBe(true);
  });

  it("offers speaker, mute and end (and open when the host can open the chat); mute toggles", () => {
    const onMute = vi.fn();
    const onEnd = vi.fn();
    const a = callActivity("c", call({ muted: true }), { onMute, onEnd });
    expect(a.actions!.map((x) => x.id)).toEqual(["speaker", "mute", "end"]);
    const mute = a.actions!.find((x) => x.id === "mute")!;
    expect(mute.pressed).toBe(true);
    expect(mute.label).toBe("Attiva il microfono");
    mute.run!({} as ActivityContext);
    expect(onMute).toHaveBeenCalledWith(false);
    const end = a.actions!.find((x) => x.id === "end")!;
    expect(end.tone).toBe("danger");
    expect(end.collapses).toBe(false);
    end.run!({} as ActivityContext);
    expect(onEnd).toHaveBeenCalled();
    expect(callActivity("c", call(), { onOpen: () => {} }).actions!.map((x) => x.id)).toContain("open");
    expect(callActivity("c", call({ phase: "ended" })).actions!.every((x) => x.disabled)).toBe(true);
  });

  it("draws its card with the orb slot, the status and the buttons, and its compact sides", () => {
    const a = callActivity("c", call({ muted: true }), { onOpen: () => {} });
    const card = draw(a, "expanded").html;
    expect(card).toContain("Isola dinamica");
    expect(card).toContain("Microfono spento · Cove non ti sente");
    expect(card).toContain('aria-label="Attiva il microfono"');
    expect(card).toContain('aria-label="Interrompi la chat vocale"');
    expect(card).toContain("isl-orb");
    expect(draw(a, "compact", "trailing").html).toContain("isl-icon");
    expect(draw(callActivity("c", call({ talker: "voice" })), "compact", "trailing").html).toContain('data-talker="voice"');
  });
});

describe("notices", () => {
  const topics = Object.keys(NOTICE_SPECS) as NoticeTopic[];

  it("alert on arrival, and may be dismissed unless they say a state that only ends by itself", () => {
    for (const topic of topics) {
      const n = noticeActivity({ topic, title: topic });
      expect(n.dismissible).toBe(topic !== "net-down" && topic !== "core-down");
      expect(n.alert).toBeTruthy();
      expect(n.kind).toBe("notice");
    }
  });

  it("present all arrivals compact", () => {
    const mode = (topic: NoticeTopic) => (noticeActivity({ topic, title: "" }).alert as { mode: string }).mode;
    for (const topic of ["credits-out", "billing-refused", "login-expired", "key-invalid", "limit-reached", "orchestra-budget"] as const)
      expect(mode(topic)).toBe("peek");
    for (const topic of ["credits-low", "limit-near", "model-swapped", "net-down", "core-down", "fork-done", "chat-failed"] as const)
      expect(mode(topic)).toBe("peek");
  });

  it("expire a failure after ten seconds even without a pointer", () => {
    const failed = noticeActivity({ topic: "chat-failed", chat: "A", title: "" });
    expect(failed.persistent).toBe(false);
    expect(failed.untilSeenMs).toBeUndefined();
    expect(failed.ttlMs).toBe(10000);
    const q = new IslandQueue({ now: () => 1000 });
    q.present(q.push(failed).seq);
    expect(q.nextExpiry()).toBe(11000);
    q.markSeen(failed.id);
    expect(q.nextExpiry()).toBe(11000);
  });

  it("the network back replaces the network down", () => {
    const q = new IslandQueue();
    q.push(noticeActivity({ topic: "net-down", title: "Senza rete" }));
    q.push(noticeActivity({ topic: "net-back", title: "Di nuovo in rete" }));
    expect(q.snapshot().activities.map((a) => (a.data as { topic: string }).topic)).toEqual(["net-back"]);
  });

  it("rank what stops the work above what can wait", () => {
    const p = (topic: NoticeTopic) => noticeActivity({ topic, title: "" }).priority;
    for (const blocking of ["credits-out", "billing-refused", "login-expired", "key-invalid", "limit-reached", "core-down"] as const)
      expect(p(blocking)).toBe(PRIORITY.blocking);
    expect(p("chat-failed")).toBeGreaterThan(p("chat-finished"));
    expect(p("orchestra-budget")).toBeGreaterThan(p("fork-done"));
    expect(p("credits-out")).toBeLessThan(PRIORITY.call);
  });

  it("stay until handled when they block, and leave by themselves when they can wait", () => {
    expect(noticeActivity({ topic: "credits-out", title: "" }).persistent).toBe(false);
    expect(noticeActivity({ topic: "login-expired", title: "" }).persistent).toBe(true);
    const done = noticeActivity({ topic: "chat-finished", title: "" });
    expect(done.persistent).toBe(false);
    expect(done.ttlMs).toBeGreaterThan(0);
    expect(noticeActivity({ topic: "fork-done", title: "" }).persistent).toBe(false);
  });

  it("keep one per provider: a second «login expired» for Codex replaces the first", () => {
    const q = new IslandQueue();
    q.push(noticeActivity({ topic: "login-expired", provider: "Codex", title: "first" }));
    q.push(noticeActivity({ topic: "login-expired", provider: "Grok", title: "grok" }));
    q.push(noticeActivity({ topic: "login-renew", provider: "Codex", title: "second" }));
    expect(q.snapshot().activities.map((a) => (a.data as { title: string }).title).sort()).toEqual(["grok", "second"]);
  });

  it("let the caller override the topic's life", () => {
    const n = noticeActivity({ topic: "chat-finished", title: "", persistent: true });
    expect(n.persistent).toBe(true);
    expect(n.ttlMs).toBeUndefined();
  });

  // «Segno» (Proposta A): the headline is no longer in a card of its own. The capsule's line says
  // who and what (the provider in bold, the badge as the tinted word, the headline) and carries
  // the ×; the card adds only the body and the actions, as full buttons.
  it("draw the line (subject, word, headline, the ×) and, in the card, the body and full buttons", () => {
    const n = noticeActivity({
      topic: "billing-refused",
      provider: "Meta",
      title: "Meta refused the request",
      body: "402 Payment Required",
      badge: "402",
      actions: [{ id: "billing", label: "Open billing", tone: "primary" }],
    });
    const line = draw(n, "compact", "leading").html;
    expect(line).toContain("<b>Meta</b>");
    expect(line).toContain('<span class="sg-word">402</span>');
    expect(line).toContain("Meta refused the request");
    expect(draw(n, "compact", "trailing").html).toContain('aria-label="Chiudi"');
    const { html } = draw(n, "expanded");
    expect(html).toContain('<p class="sg-detail">402 Payment Required</p>');
    expect(html).toMatch(/class="sg-button"[^>]*data-face="primary"[^>]*>Open billing<\/button>/);
    expect(html).not.toContain("Meta refused the request");
  });

  it("during a call an urgent notice spends its time in front while a quiet notice waits", () => {
    let t = 1000;
    const q = new IslandQueue({ now: () => t });
    let s = initialIslandState();
    const sync = () => {
      s = islandReducer(s, { type: "sync", activities: q.snapshot().activities, now: t });
      q.present(islandView(s).main?.seq ?? null);
    };
    // Already live (its own «connecting» pop is over).
    q.push(callActivity("call", call(), {}, call()));
    sync();
    q.push(noticeActivity({ topic: "chat-finished", chat: "A", title: "A finished" }));
    sync();
    expect(islandView(s).main?.id).toBe("call");
    expect(islandView(s).mode).not.toBe("expanded");
    expect(islandView(s).secondary?.kind).toBe("notice");
    q.push(noticeActivity({ topic: "credits-out", provider: "Claude", title: "Claude is out of credits" }));
    sync();
    // The call's card is never covered: the notice comes to the front as a pill, the call beside it.
    expect(islandView(s).mode).toBe("compact");
    expect(islandView(s).main?.kind).toBe("notice");
    expect(islandView(s).secondary?.id).toBe("call");
    t += 8000;
    expect(q.prune()).toEqual(["credits:Claude"]);
    sync();
    expect(islandView(s).main?.id).toBe("call");
  });
});

describe("live activity", () => {
  const data = (patch: Partial<LiveData> = {}): LiveData => ({
    scope: "orchestra",
    title: "Pill orchestra",
    status: "working",
    startedAt: 0,
    marks: [
      { id: "a", label: "Deck", state: "working" },
      { id: "b", label: "Browser", state: "asks" },
      { id: "c", label: "Review", state: "done" },
    ],
    spend: { used: 12.4, budget: 70 },
    ...patch,
  });

  it("stays while at work, below notices and calls, and is not dismissible until it ends", () => {
    const a = liveActivity("o", data());
    expect(a.priority).toBe(PRIORITY.live);
    expect(a.persistent).toBe(true);
    expect(a.dismissible).toBe(false);
    const done = liveActivity("o", data({ status: "done" }));
    expect(done.persistent).toBe(false);
    expect(done.dismissible).toBe(true);
    expect(done.tone).toBe("ok");
  });

  it("offers stop only while at work", () => {
    const h = { onOpen: () => {}, onStop: () => {} };
    expect(liveActivity("o", data(), h).actions!.map((x) => x.id)).toEqual(["open", "stop"]);
    expect(liveActivity("o", data({ status: "done" }), h).actions!.map((x) => x.id)).toEqual(["open"]);
  });

  it("draws its marks, a summary of the chats and the spend against the budget", () => {
    const { html } = draw(liveActivity("o", data()), "expanded");
    expect(html).toContain("1 al lavoro · 1 chiede · 1 finita");
    expect(html).toContain("Deck");
    expect(html).toContain("$12.40");
    expect(html).toContain("$70");
    expect(draw(liveActivity("o", data()), "compact", "trailing").html.match(/<i /g)?.length).toBe(3);
  });
});
