// «Segno» in the island: what each notification kind draws from the engine's own presentation
// (notch/model.ts), the activity pushed through a real queue as the app pushes it.
import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Approval } from "@cadrega/contracts";
import { consentShownNow } from "../../pill/consent";
import { DEFAULT_SPRINGS } from "../Island";
import { named } from "../../notch/review-source";
import { IslandSlotsContext, useIslandSlots } from "../parts";
import { PILL_REQUEST_CHARS, askActivity, askFromApproval, askText, fitsLine, type AskData } from "../kinds/ask";
import { doneActivity } from "../kinds/done";
import { laterActivity } from "../kinds/later";
import { noticeActivity, type NoticeInput } from "../kinds/notice";
import { updateActivity } from "../kinds/update";
import { IslandQueue } from "../queue";
import { SPRINGS, dampingRatio } from "../spring";
import type { Activity, ActivityAction, ActivityContext, ActivityInput, IslandMode } from "../types";
import { ORCHESTRA_CIRCLE } from "./marks";
import { lifeOf, noticeOf, presentationOf, shownKey } from "./layer";

/** The queue's clock, still: 6 December 2026, 15:00 local. */
const NOW = new Date(2026, 11, 6, 15, 0, 0).getTime();
const AT_1840 = new Date(2026, 11, 6, 18, 40).getTime();

type Part = "minimal" | "leading" | "trailing" | "expanded";
/** One activity as the app has it: pushed, presented by the queue, and drawn part by part. */
function shown<D>(input: ActivityInput<D>, more: Partial<ActivityContext<D>> & { room?: number; others?: ActivityInput<any>[] } = {}) {
  const queue = new IslandQueue({ now: () => NOW });
  for (const other of more.others ?? []) queue.push(other);
  queue.push(input);
  const activity = queue.get(input.id) as Activity<D>;
  const pressed: ActivityAction[] = [];
  const dismissed = vi.fn();
  const { room, others, ...rest } = more;
  const ctx = (mode: IslandMode): ActivityContext<D> => ({
    activity,
    data: activity.data,
    mode,
    queueCount: queue.snapshot().activities.length - 1,
    restingCount: queue.snapshot().activities.filter((a) => a.rest === "minimal" && a.persistent).length,
    press: (a) => pressed.push(a),
    act: () => {},
    dismiss: dismissed,
    expand: () => {},
    collapse: () => {},
    reducedMotion: true,
    ...rest,
  });
  const draw = (part: Part, mode: IslandMode = part === "expanded" ? "expanded" : "compact") =>
    renderToStaticMarkup(<IslandSlotsContext.Provider value={{ now: () => NOW, room }}>{activity.render[part]?.(ctx(mode))}</IslandSlotsContext.Provider>);
  return { activity, p: activity.presentation!, draw, ctx, pressed, dismissed, line: () => draw("minimal") + draw("leading") + draw("trailing") };
}
const glyph = (html: string) => html.match(/<svg class="sg-glyph" data-sender="([^"]+)"/)?.[1];
const texts = (html: string) => html.replace(/<svg.*?<\/svg>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const open: ActivityAction = { id: "open", label: "Apri", tone: "primary", compact: true };
const notice = (input: NoticeInput) => noticeActivity(input);

const approval = (detail: string, extra: Partial<Approval> = {}) =>
  ({ id: "ap1", title: "Vuole eseguire un comando", detail, options: [{ id: "once", label: "Consenti", allow: true, scope: "once" }], ...extra }) as unknown as Approval;
const chat = { id: "c1", title: "Refactor del core", provider: "claude" };
const ask = (detail: string, handlers: Partial<Parameters<typeof askActivity>[1]> = { onAllow: () => {}, onDeny: () => {} }, extra: Partial<Approval> = {}) =>
  askActivity(askFromApproval(approval(detail, extra), chat), { onOpen: () => {}, ...handlers });

it("exposes the arming clock only to controls in the current visible row or open card", () => {
  const { activity, ctx } = shown(ask("ls"));
  function Visibility({ part }: { part: string }) {
    return <span data-part={part} data-sight={useIslandSlots().inSight ? "visible" : "hidden"} />;
  }
  const renderLayer = named("apps/renderer/src/island/Island.tsx", "renderLayer", {
    React,
    IslandSlotsContext,
    slots: { inSight: true },
    ISLAND_SIZES: { segnoCard: 340 },
    currentEl: { current: null },
    room: 450,
    width: 340,
    makeCtx: (_: unknown, mode: IslandMode) => ctx(mode),
    view: { restingCount: 1 },
    isSegno: () => true,
  });
  const render = { trailing: () => <Visibility part="row" />, expanded: () => <Visibility part="card" /> };
  const sight = (mode: IslandMode, current = true) => renderToStaticMarkup(
    renderLayer({ key: "approval", activity: { ...activity, render }, mode }, current),
  );
  expect(sight("minimal")).toContain('data-part="row" data-sight="hidden"');
  expect(sight("compact")).toContain('data-part="row" data-sight="visible"');
  expect(sight("compact")).toContain('data-part="card" data-sight="hidden"');
  expect(sight("expanded")).toContain('data-part="card" data-sight="visible"');
  expect(sight("expanded", false)).toContain('data-part="card" data-sight="hidden"');
});

describe("the main states, from the engine's own model", () => {
  it("Orchestra held: the circle, the subject in bold, the sentence in amber, «Consegna ora» as text, a ring", () => {
    const s = shown(notice({ topic: "orchestra-held", chat: "t1", chatName: "Refactor del core", title: "2 risposte in attesa di consegna", actions: [{ id: "deliver", label: "Consegna ora", tone: "primary", compact: true }, { id: "open", label: "Apri" }] }), {
      clock: { totalMs: 8000, expiresAt: NOW + 6000, pausedAt: null },
    });
    expect(s.p).toMatchObject({ severity: "warn", category: "orchestra", sender: { kind: "orchestra" }, lifeMs: 8000 });
    const mark = s.draw("minimal");
    expect(glyph(mark)).toBe("orchestra");
    expect(mark).toContain(`d="${ORCHESTRA_CIRCLE}"`);
    expect(mark).not.toContain("sg-badge");
    expect(mark).toContain('class="sg-ring"');
    expect(mark).toContain("animation-duration:8000ms");
    expect(mark).toContain("animation-delay:-2000ms;animation-play-state:running");
    expect(s.draw("leading")).toBe('<span class="sg-text"><b>Refactor del core</b><span class="sg-what"> <span class="sg-said" data-tone="warn">2 risposte in attesa di consegna</span></span></span>');
    const end = s.draw("trailing");
    expect(end).toMatch(/<button[^>]*class="sg-act"[^>]*data-action="deliver"[^>]*>Consegna ora<\/button>/);
    expect(end).not.toContain("Apri<");
    // In the card both, the first one the full button.
    expect([...s.draw("expanded").matchAll(/data-face="(\w+)" data-action="(\w+)"/g)].map((m) => `${m[2]}:${m[1]}`)).toEqual(["deliver:primary", "open:secondary"]);
  });

  it("Orchestra finished: plain words, «Apri», and the detail in the card", () => {
    const s = shown(notice({ topic: "orchestra-finished", chat: "t1", chatName: "Refactor del core", title: "Finito, 5 chat in 12 min", body: "Review, test e2e e migrazione hanno risposto.", actions: [open] }));
    expect(s.p.severity).toBe("info");
    expect(texts(s.line())).toBe("Refactor del core Finito, 5 chat in 12 min Apri");
    expect(s.line()).not.toMatch(/data-tone="(warn|danger)"|sg-badge/);
    expect(s.draw("expanded")).toContain('<p class="sg-detail">Review, test e2e e migrazione hanno risposto.</p>');
  });

  it("Orchestra budget: it waits for an answer, so «?» on the circle, no ring, «Concedi $15» armed", () => {
    const s = shown(notice({ topic: "orchestra-budget", chat: "t1", chatName: "Refactor del core", title: "Il budget è finito", short: "Budget di $40 finito", actions: [{ id: "more", label: "Concedi $15", tone: "primary", compact: true, key: "15" }, { id: "open", label: "Apri" }] }), {
      // The engine gives a clock for the six seconds of its presentation: it still has no ring.
      clock: { totalMs: 6000, expiresAt: NOW + 6000, pausedAt: null },
    });
    expect(s.p).toMatchObject({ severity: "block", sender: { kind: "orchestra" } });
    expect(s.activity.persistent).toBe(true);
    const mark = s.draw("minimal");
    expect(mark).toContain('class="sg-badge" data-badge="ask"');
    expect(mark).toContain(`d="${ORCHESTRA_CIRCLE}"`);
    expect(mark).not.toContain("sg-ring");
    expect(lifeOf(s.ctx("compact"), s.p, NOW)).toBeNull();
    // A concession commits: its button shows the arming (parts.tsx `IslandButton`).
    expect(s.draw("trailing")).toMatch(/class="sg-act"[^>]*data-action="more"[^>]*data-arming="true"[^>]*>Concedi \$15</);
  });

  it("a started chat failed: «×» on the circle, «Non riuscita» in red, said at once to a screen reader", () => {
    const s = shown(notice({ topic: "orchestra-failed", word: "Non riuscita", chat: "c9", chatName: "Refactor del core", title: "«Test e2e»: connessione interrotta", actions: [open] }));
    expect(s.p.severity).toBe("error");
    expect(s.draw("minimal")).toContain('class="sg-badge" data-badge="error"');
    expect(s.draw("leading")).toContain('<span class="sg-word" data-tone="danger">Non riuscita</span> · <span class="sg-said">«Test e2e»: connessione interrotta</span>');
    expect(s.activity.assertive).toBe(true);
  });

  it("a limit on several accounts: the usage gauge, a segment each with its logo, ticks by the person's threshold", () => {
    const usage = [
      { provider: "claude", account: "claude:default", label: "Claudio", pct: 95, window: "five_hour", windowLabel: "5 ore", resetsAt: AT_1840 },
      { provider: "codex", account: "codex:two", label: "Codex 2", pct: 100, window: "secondary", windowLabel: "settimanale", resetsAt: NOW + 2 * 3_600_000 },
    ];
    const s = shown(notice({ topic: "limit-near", id: "limit:multi", title: "Limiti vicini", sender: { kind: "provider", provider: "claude" }, usage, actions: [{ id: "mute", label: "Silenzia", compact: true }] }));
    expect(s.p).toMatchObject({ severity: "warn", category: "limits", limitThreshold: 90 });
    expect(glyph(s.draw("minimal"))).toBe("usage");
    const line = s.draw("leading");
    expect(line.match(/class="sg-seg"/g)).toHaveLength(2);
    expect([...line.matchAll(/data-sender="(\w+)"/g)].map((m) => m[1])).toEqual(["claude", "codex"]);
    expect(texts(line)).toBe("Claudio 95% Codex 2 reset fra 2 h");
    expect(line).toContain('<span data-level="near">95%</span>');
    expect(line).toContain('<i data-tick="danger"></i>');
    expect(s.draw("trailing")).toMatch(/class="sg-act"[^>]*>Silenzia</);
    // The card says each window whole, in the engine's own words for it.
    const card = texts(s.draw("expanded"));
    expect(card).toContain("Claudio 95% · 5 ore · reset 18:40");
    expect(card).toContain("Codex 2 100% · settimanale · reset fra 2 h");
    // One account: its own logo is the mark, and the line says the window too.
    const one = shown(notice({ topic: "limit-near", source: "claude:default", title: "Limite vicino", sender: { kind: "provider", provider: "claude", account: "claude:default", accountLabel: "Claudio" }, usage: [{ ...usage[0]!, pct: 92 }] }));
    expect(glyph(one.draw("minimal"))).toBe("claude");
    expect(texts(one.draw("leading"))).toBe("Claudio 92% · 5 ore · reset 18:40");
  });

  it("a question: the provider's logo with «?», the question itself, «Apri»; in the card «Apri e rispondi» alone", () => {
    const q = askActivity(askFromApproval(approval("Uso la v16 o la v17?", { questions: [{ id: "a", question: "Uso la v16 o la v17?" }] } as Partial<Approval>), { ...chat, provider: "codex" }), { onOpen: () => {} });
    const s = shown(q);
    expect(s.p).toMatchObject({ severity: "block", category: "ask", dismissible: false });
    expect(glyph(s.draw("minimal"))).toBe("codex");
    expect(s.draw("minimal")).toContain('data-badge="ask"');
    expect(texts(s.line())).toBe("Refactor del core Uso la v16 o la v17? Apri");
    expect([...s.draw("expanded").matchAll(/data-action="([\w-]+)"/g)].map((m) => m[1])).toEqual(["answer"]);
  });

  it("a chat stopped, a confirmation, a reminder, an update", () => {
    const failed = shown(notice({ topic: "chat-failed", word: "Fermata", chat: "c5", chatName: "Landing prezzi", title: "non entra più nel contesto", sender: { kind: "provider", provider: "antigravity" }, actions: [open] }));
    expect(glyph(failed.draw("minimal"))).toBe("antigravity");
    expect(failed.draw("minimal")).toContain('data-badge="error"');
    expect(texts(failed.line())).toBe("Landing prezzi Fermata · non entra più nel contesto Apri");

    // A confirmation: Cadrega's own mark and nothing on it; what was done in bold, how many times.
    const done = shown(doneActivity({ text: "Copiato", detail: "negli appunti", count: 3 }));
    expect(done.p.severity).toBe("ok");
    expect(glyph(done.draw("minimal"))).toBe("cadrega");
    expect(done.draw("minimal")).not.toContain("sg-badge");
    expect(done.draw("leading")).toBe('<span class="sg-text"><b>Copiato</b><span class="sg-what"> <span class="sg-said">negli appunti ×3</span></span></span>');
    expect(done.draw("expanded")).toBe("");
    const fork = shown(notice({ topic: "fork-done", chat: "c7", chatName: "Refactor del core (copia)", title: "Fork riuscito", actions: [open] }));
    expect(fork.p.severity).toBe("ok");
    expect(fork.line()).not.toMatch(/sg-badge|class="sg-(word|said)" data-tone/);

    const later = shown(laterActivity({ conversationId: "c8", chat: "Schema v16", note: "Riprendere dagli indici", until: NOW - 60_000 }, { onOpen: () => {}, onPutOff: () => {}, onDone: () => {} }));
    expect(glyph(later.draw("minimal"))).toBe("reminder");
    expect(texts(later.line())).toBe("Promemoria Schema v16: «Riprendere dagli indici» Apri");
    expect(later.line()).not.toMatch(/sg-close|sg-badge/);

    const update = shown(updateActivity({ phase: "available", providerId: "codex", provider: "Codex", installed: "0.169.1", latest: "0.170.0", via: "cli" }, { onUpdate: () => {}, onNotes: () => {} }));
    expect(glyph(update.draw("minimal"))).toBe("codex");
    expect(texts(update.line())).toBe("Codex 0.170.0 è uscita Aggiorna");
    expect(update.draw("expanded")).toContain("Hai la 0.169.1.");
  });
});

describe("what the capsule offers, and when", () => {
  it("the × only where the presentation says it may be closed, and it closes through the island", () => {
    const closable = shown(notice({ topic: "chat-finished", chat: "c6", chatName: "Bozza newsletter", title: "Ha finito" }));
    expect(closable.p.dismissible).toBe(true);
    expect(closable.draw("trailing")).toMatch(/<button type="button" class="sg-close"[^>]*aria-label="Chiudi"/);
    for (const fixed of [shown(ask("pnpm test")), shown(notice({ topic: "net-down", title: "Senza rete" })), shown(laterActivity({ conversationId: "c", chat: "X", until: 1 }, { onOpen: () => {}, onPutOff: () => {}, onDone: () => {} }))]) {
      expect(fixed.p.dismissible).toBe(false);
      expect(fixed.draw("trailing")).not.toMatch(/sg-close|Chiudi/);
      expect(fixed.draw("expanded")).not.toMatch(/sg-close|Chiudi/);
    }
  });

  it("«+N» is how many others wait, as plain text, and nothing when none does", () => {
    const alone = shown(notice({ topic: "chat-finished", chat: "c6", chatName: "Bozza newsletter", title: "Ha finito" }));
    expect(alone.ctx("compact").queueCount).toBe(0);
    expect(alone.draw("trailing")).not.toContain("sg-count");
    const busy = shown(notice({ topic: "chat-finished", chat: "c6", chatName: "Bozza newsletter", title: "Ha finito" }), {
      others: [ask("git status"), notice({ topic: "orchestra-budget", chat: "t1", chatName: "Refactor del core", title: "Il budget è finito" })],
    });
    expect(busy.ctx("compact").queueCount).toBe(2);
    expect(busy.draw("trailing")).toMatch(/class="sg-count sg-num"[^>]*title="Passa alla successiva"[^>]*aria-label="Altre 2: passa alla successiva">\+2<\/button>/);
    const css = readFileSync("apps/renderer/src/island/segno/segno.css", "utf8");
    expect(css.slice(css.indexOf("\n.sg .sg-count {"), css.indexOf("}", css.indexOf("\n.sg .sg-count {")))).not.toMatch(/background|border/);
  });

  it("at rest it is the mark alone, with how many requests rest when more than one", () => {
    const one = shown(ask("git status"));
    expect(one.draw("minimal", "minimal")).not.toContain("sg-rest-n");
    const two = shown(ask("git status"), { others: [notice({ topic: "orchestra-budget", chat: "t1", chatName: "Refactor del core", title: "Il budget è finito" })] });
    expect(two.ctx("minimal").restingCount).toBe(2);
    expect(two.draw("minimal", "minimal")).toContain('<b class="sg-rest-n sg-num">2</b>');
    // While its line shows, the count of what waits is the line's own «+N».
    expect(two.draw("minimal", "compact")).not.toContain("sg-rest-n");
    expect(two.draw("minimal", "minimal")).not.toContain("sg-ring");
  });

  it("the ring is there only with a clock, never for what stays, and stands still when the clock does", () => {
    const input = notice({ topic: "chat-finished", chat: "c6", chatName: "Bozza newsletter", title: "Ha finito" });
    expect(shown(input).draw("minimal")).not.toContain("sg-ring");
    const running = shown(input, { clock: { totalMs: 5000, expiresAt: NOW + 5000, pausedAt: null } });
    expect(running.draw("minimal")).toContain("animation-duration:5000ms");
    expect(running.draw("minimal")).toContain("animation-delay:0ms;animation-play-state:running");
    // Held (the pointer over it, the window out of sight): what is left is counted to the pause.
    const held = shown(input, { clock: { totalMs: 5000, expiresAt: NOW + 5000, pausedAt: NOW + 2000 } });
    expect(lifeOf(held.ctx("compact"), held.p, NOW + 4000)).toEqual({ totalMs: 5000, leftMs: 3000, running: false });
    expect(held.draw("minimal")).toContain("animation-play-state:paused");
    // A request keeps none, whatever its clock; nor does a resting mark.
    const request = shown(ask("git status"), { clock: { totalMs: 6000, expiresAt: NOW + 6000, pausedAt: null } });
    expect(request.draw("minimal")).not.toContain("sg-ring");
    expect(running.draw("minimal", "minimal")).not.toContain("sg-ring");
  });

  it("the mark pulses only when what it shows changed in place, not for an update that shows the same", () => {
    const queue = new IslandQueue({ now: () => NOW });
    const push = (title: string) => queue.push(notice({ topic: "orchestra-finished", chat: "t1", chatName: "Refactor del core", title }));
    const key = (a: Activity<any>) => shownKey(a, a.presentation!, noticeOf(a.presentation!));
    const first = push("2 chat finite");
    const same = push("2 chat finite");
    expect(same.revision).toBe((first.revision ?? 0) + 1);
    expect(key(same)).toBe(key(first));
    expect(key(push("3 chat finite"))).not.toBe(key(first));
  });
});

describe("«Consenti» on the capsule: only beside the request drawn whole", () => {
  it("a short, plain permission is drawn whole on the line, and the line offers its «Consenti», armed", () => {
    const s = shown(ask("pnpm test --filter core"));
    const d = s.activity.data as AskData;
    const line = s.draw("leading");
    expect(line).toContain('<code class="sg-inline" data-consent-text="true">pnpm test --filter core</code>');
    // Drawn, so it is what the button may answer (consent.ts `consentShown`).
    expect(consentShownNow(`notch:${d.conversationId}`, d.approvalId, askText(d))).toBe(true);
    const end = s.draw("trailing");
    expect(end).toMatch(/class="sg-act"[^>]*data-action="allow"[^>]*data-arming="true"[^>]*>Consenti</);
    expect(end).not.toContain(">Apri<");
    // The card has the request and all three, «Consenti» the full one.
    const card = s.draw("expanded");
    expect(card).toContain('<code class="sg-code">pnpm test --filter core</code>');
    expect([...card.matchAll(/data-face="(\w+)" data-action="(\w+)"/g)].map((m) => `${m[2]}:${m[1]}`)).toEqual(["allow:primary", "open:secondary", "deny:secondary"]);
    // Open, the line no longer carries the request or its button: the card does.
    expect(s.draw("leading", "expanded")).not.toContain("sg-inline");
    expect(s.draw("trailing", "expanded")).not.toContain('data-action="allow"');
  });

  it("anything the line cannot show whole only opens: too long, several lines, not plain, no way to allow, a column too narrow", () => {
    const only = (s: { draw: (part: Part) => string }) => {
      expect(s.draw("leading")).not.toContain("sg-inline");
      const end = s.draw("trailing");
      expect(end).toMatch(/class="sg-act"[^>]*data-action="open"[^>]*>Apri</);
      expect(end).not.toContain("Consenti");
    };
    only(shown(ask("x".repeat(PILL_REQUEST_CHARS + 1))));
    only(shown(ask("echo uno\necho due")));
    // Whole but not plain (a zero-width space): shown in the card, only opened (the pill's rule).
    only(shown(ask("rm -rf ​/tmp/x")));
    // The host cannot allow from here (another Computer's chat): no «Consenti» anywhere.
    const far = shown(ask("git status", {}));
    only(far);
    expect(far.draw("expanded")).not.toContain("Consenti");
    // A resource and a command are two lines: the card's.
    only(shown(ask("git push", { onAllow: () => {}, onDeny: () => {} }, { resource: "origin/main" } as Partial<Approval>)));
    // A column where the request would be cut: «Apri». The same request in a wide one: «Consenti».
    expect(fitsLine("pnpm test --filter core", 276)).toBe(false);
    expect(fitsLine("pnpm test --filter core", 696)).toBe(true);
    only(shown(ask("pnpm test --filter core"), { room: 276 }));
    expect(shown(ask("pnpm test --filter core"), { room: 696 }).draw("trailing")).toContain(">Consenti<");
    // Exactly at the limit it is still drawn whole.
    expect(shown(ask("y".repeat(PILL_REQUEST_CHARS))).draw("leading")).toContain("sg-inline");
  });

  it("the permission's own run still answers only what is drawn there", () => {
    const onAllow = vi.fn();
    const s = shown(ask("pnpm test --filter core", { onAllow, onDeny: () => {} }));
    s.draw("leading");
    const allow = s.activity.actions!.find((a) => a.id === "allow")!;
    allow.run!(s.ctx("compact"));
    expect(onAllow).toHaveBeenCalledTimes(1);
    // Another permission drawn in that chat's place since: this button answers nothing.
    shown(ask("rm -rf build")).draw("leading");
    allow.run!(s.ctx("compact"));
    expect(onAllow).toHaveBeenCalledTimes(1);
  });

  it("every press goes through the island: the action as drawn to `ctx.press`, the × to `ctx.dismiss`", () => {
    const s = shown(notice({ topic: "chat-finished", chat: "c6", chatName: "Bozza newsletter", title: "Ha finito", actions: [open] }));
    // The island's own buttons (parts.tsx `IslandButton`, `CloseButton`), by what only they write:
    // the action's tone and id on the one, the title on the other. No handler of the pieces' own.
    const end = s.draw("trailing");
    expect(end).toMatch(/<button type="button" class="sg-act" data-tone="primary" data-action="open">Apri<\/button>/);
    expect(end).toMatch(/<button type="button" class="sg-close" aria-label="Chiudi" title="Chiudi">/);
    expect(s.draw("expanded")).toMatch(/<button type="button" class="sg-button" data-tone="primary" data-face="primary" data-action="open">Apri<\/button>/);
    const source = readFileSync("apps/renderer/src/island/segno/layer.tsx", "utf8");
    expect(source).not.toMatch(/onAction|onClose=/);
    expect(presentationOf(s.activity)).toBe(s.p);
  });
});

describe("the capsule's motion and outline", () => {
  const island = readFileSync("apps/renderer/src/island/island.css", "utf8");
  const segno = readFileSync("apps/renderer/src/island/segno/segno.css", "utf8");

  it("its outline moves on springs that never pass their target", () => {
    for (const [name, config] of Object.entries(DEFAULT_SPRINGS)) expect(dampingRatio(config), name).toBeGreaterThanOrEqual(0.9999);
    // The Figma file's own, which overshoot, are still there for whoever asks for them by name.
    expect(dampingRatio(SPRINGS.open)).toBeLessThan(1);
  });

  it("nothing blurs, no curve passes its end, no edge takes a state's colour, no second dot", () => {
    for (const css of [island, segno]) {
      expect(css).not.toMatch(/blur\(|backdrop-filter/);
      for (const m of css.matchAll(/cubic-bezier\(([^)]+)\)/g)) for (const n of m[1]!.split(",").map(Number)) expect(n >= 0 && n <= 1, m[0]).toBe(true);
      // (A live activity's own small mark keeps its ring in its tone: it is not the capsule's edge.)
      expect(css).not.toMatch(/\.isl-body[^{]*\{[^}]*inset 0 0 0 1px color-mix\(in srgb, var\(--tone\)/);
    }
    expect(island).not.toMatch(/\.isl-bubble|\.isl-more\b/);
    expect(island).not.toMatch(/\.isl-body:is\(\[data-tone/);
    const source = readFileSync("apps/renderer/src/island/Island.tsx", "utf8");
    expect(source).not.toContain("isl-bubble");
  });

  it("the pulse is small and returns: at most 1.06, 200 ms, and none with reduced motion", () => {
    expect(segno).toMatch(/\.sg-mark\[data-bump\] \{\s*animation: sg-bump 0\.2s ease-in-out;/);
    const scale = Number(segno.match(/@keyframes sg-bump \{\s*50% \{\s*transform: scale\(([\d.]+)\)/)![1]);
    expect(scale).toBeLessThanOrEqual(1.06);
    expect(segno).toMatch(/\.isl\[data-reduced\] \.sgi \.sg-mark \{\s*transition: none;\s*animation: none;/);
  });

  it("with reduced motion the layers and the words only fade", () => {
    expect(island).toMatch(/\.isl\[data-reduced\] \.isl-layer\[data-state="in"\] \{\s*animation: isl-fade/);
    expect(segno).toMatch(/\.isl\[data-reduced\] \.sgi \.sg-fold,\s*\.isl\[data-reduced\] \.sgi \.sgi-more \{\s*transition: opacity/);
    expect(island).toMatch(/\.isl\[data-reduced\]\[data-mode="hidden"\]\[data-idle="none"\] \.isl-body \{\s*scale: 1;/);
  });
});
