/**
 * The Activity panel's «Piano» (docs/piano-di-turno.md): what it shows for each state of the chat's
 * plan — open («2 di 5», the step at work shimmering unless its run rests; also while the run waits
 * for its own background work), ended interrupted or failed («fermo a 3 di 5», still), ended
 * regularly whatever is pending (nothing: the group leaves), or none (nothing) — and where it sits.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import type { Conversation, PlanPlacement, TurnPlan } from "@cadrega/contracts";
import { PlanSection, planView } from "./PlanSection";
import { appearanceStore, DEFAULT_APPEARANCE } from "./appearance";
import { SECTIONS } from "./activity/prefs";

const steps = (...s: Array<"c" | "i" | "p">) =>
  s.map((x, i) => ({ content: `Passo ${i + 1}`, status: x === "c" ? ("completed" as const) : x === "i" ? ("in_progress" as const) : ("pending" as const) }));
const plan = (patch: Partial<TurnPlan> = {}): TurnPlan => ({ runId: "run-1", turnId: "turn-1", source: "cadrega", steps: steps("c", "i", "p", "p", "p"), updatedAt: 1, ...patch });
const chat = (patch: Partial<Conversation> = {}) => ({ id: "chat-1", runId: "run-1", state: "running", plan: plan(), ...patch }) as Conversation;
const client = (conversation: Conversation) => ({ conversations: new Cell<Conversation[]>([conversation]), pushes: new Set(), transport: {} }) as unknown as Client;
/** Drawn with the plan docked in the Riepilogo (`planPlacement: "panel"`), unless said otherwise. */
const draw = (c: Conversation, placement: PlanPlacement = "panel") => {
  const k = client(c);
  appearanceStore(k).state.set({ ...DEFAULT_APPEARANCE, planPlacement: placement });
  return renderToStaticMarkup(<PlanSection client={k} conversation={c} />);
};

describe("planView", () => {
  it("open while its run is the chat's current one, also while it waits for its own background work", () => {
    expect(planView(chat())).toMatchObject({ open: true, head: "2 di 5" });
    expect(planView(chat({ state: "running" }))).toMatchObject({ open: true });
  });
  it("stopped or failed: still, where it stopped", () => {
    expect(planView(chat({ runId: null, plan: plan({ ended: "interrupted", steps: steps("c", "c", "i", "p", "p") }) }))).toMatchObject({ open: false, head: "fermo a 3 di 5" });
    expect(planView(chat({ runId: null, plan: plan({ ended: "failed", steps: steps("c", "i", "p") }) }))).toMatchObject({ open: false, head: "fermo a 2 di 3" });
    // A core's restart ended the run without a word on the list: it was interrupted.
    expect(planView(chat({ runId: null }))).toMatchObject({ open: false, head: "fermo a 2 di 5" });
  });
  it("nothing after a regular end, whatever is still pending; nothing with no plan, or no step", () => {
    expect(planView(chat({ runId: null, plan: plan({ ended: "completed", steps: steps("c", "c", "c") }) }))).toBeNull();
    expect(planView(chat({ runId: null, plan: plan({ ended: "completed", steps: steps("c", "c", "p", "p", "p") }) }))).toBeNull();
    expect(planView(chat({ plan: undefined }))).toBeNull();
    expect(planView(chat({ plan: plan({ steps: [] }) }))).toBeNull();
  });
  it("while open, every step done still shows, at its last step", () => {
    expect(planView(chat({ plan: plan({ steps: steps("c", "c") }) }))).toMatchObject({ open: true, head: "2 di 2" });
  });
  it("waiting for Orchestra children: stays visible and still with in attesa label", () => {
    expect(planView(chat({ runId: null, plan: plan({ ended: "waiting", steps: steps("c", "i", "p", "p") }) }))).toMatchObject({
      open: false,
      head: "in attesa · 2 di 4",
    });
  });
});

describe("PlanSection", () => {
  it("draws the head and one row per step, the one at work shimmering, the whole text in the title", () => {
    const html = draw(chat());
    expect(html).toContain('data-group="plan"');
    expect(html).toContain(">Piano<");
    expect(html).toContain("· 2 di 5");
    expect(html.match(/<li /g)).toHaveLength(5);
    expect(html).toContain('<li data-state="completed" title="Passo 1">');
    expect(html).toContain('<li data-state="in_progress" title="Passo 2" aria-current="step">');
    expect(html).toContain('class="activity-plan-text is-moving">Passo 2<');
    expect(html.match(/is-moving/g)).toHaveLength(1);
    // Every step has its mark of the one family the chat's card draws (PlanMark.tsx).
    expect(html.match(/class="plan-mark activity-plan-mark" data-mark="completed"/g)).toHaveLength(1);
    expect(html.match(/class="plan-mark activity-plan-mark" data-mark="running"/g)).toHaveLength(1);
    expect(html.match(/class="plan-mark activity-plan-mark" data-mark="pending"/g)).toHaveLength(3);
    // In the chat's veiled card, its arrow back to the chat at the top right.
    expect(html).toContain('class="activity-plan-card plan-veil"');
    expect(html).toContain('class="activity-group activity-plan-group plan-dockable"');
    expect(html).toMatch(/<button type="button" class="plan-dock" data-to="chat" data-tip="Riporta in chat" aria-label="Riporta in chat">/);
  });
  it("by default the plan is in the chat: the Riepilogo draws no «Piano», so it is never in both", () => {
    expect(draw(chat(), "chat")).toBe("");
    expect(draw(chat({ runId: null, plan: plan({ ended: "interrupted" }) }), "chat")).toBe("");
  });
  it("rests with its run: a silent run, or one waiting for the person, does not shimmer", () => {
    expect(draw(chat({ silent: true }))).not.toContain("is-moving");
    expect(draw(chat({ state: "approval" }))).not.toContain("is-moving");
  });
  it("stays still after a stop, saying where it stopped; draws nothing after a regular end or with no plan", () => {
    const html = draw(chat({ runId: null, state: "interrupted", plan: plan({ ended: "interrupted", steps: steps("c", "c", "i", "p", "p") }) }));
    expect(html).toContain("· fermo a 3 di 5");
    expect(html).not.toContain("is-moving");
    expect(html).not.toContain("data-open");
    expect(draw(chat({ plan: undefined }))).toBe("");
    expect(draw(chat({ runId: null, plan: plan({ ended: "completed", steps: steps("c", "c") }) }))).toBe("");
    expect(draw(chat({ runId: null, plan: plan({ ended: "completed", steps: steps("c", "c", "p") }) }))).toBe("");
    expect(draw(chat({ runId: null, state: "failed", plan: plan({ ended: "failed" }) }))).toContain("· fermo a 2 di 5");
  });
  it("never carries Compatta's `activity-plan` class, whose global rule set it in, small and apart", () => {
    const html = draw(chat());
    // No class token `activity-plan` alone anywhere in the group (its parts are `activity-plan-*`).
    for (const m of html.matchAll(/class="([^"]*)"/g)) expect(m[1].split(" "), m[1]).not.toContain("activity-plan");
    // That rule is still Compatta's (ActivityDetails.tsx), and it names a list, not this group.
    const runtime = readFileSync(new URL("./runtime.css", import.meta.url), "utf8");
    expect(runtime).toMatch(/\.activity-plan \{[^}]*padding: 8px 14px 14px;[^}]*font-size: 12px;/);
    expect(readFileSync(new URL("./ActivityDetails.tsx", import.meta.url), "utf8")).toContain('<ol className="activity-plan">');
  });
  it("stands on the panel's grid: marks in the rows' glyph column, text at the rows' inset, 33 px steps", () => {
    const css = readFileSync(new URL("./activity-panel.css", import.meta.url), "utf8");
    const rule = (selector: string) => {
      const at = css.indexOf(`\n${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(at, css.indexOf("}", at));
    };
    const px = (block: string, prop: string) => block.match(new RegExp(`\\n\\s*${prop}: ([^;]+);`))?.[1].trim();
    // The rows: glyph 9 px in, 20 px wide, 8.5 px to the label; 33 px tall at 20 px a line.
    expect(px(rule(".activity-row-body"), "padding")).toBe("0 10px 0 9px");
    expect(px(rule(".activity-row-body"), "gap")).toBe("8.5px");
    expect(px(rule(".activity-glyph,\n.activity-card .pr-row .activity-glyph"), "width")).toBe("20px");
    // The card is as wide as a row (no margin at the sides), its edge 1 px (plan-marks.css).
    expect(px(rule(".activity-plan-card"), "margin")).toBe("0");
    const step = rule(".activity-plan-steps li");
    // 8 px + the card's 1 px edge = the rows' 9 px; 6.5 + 20 + 6.5 = 33 px; the label's 8.5 px gap.
    expect(px(step, "padding")).toBe("6.5px 0 6.5px 8px");
    expect(px(step, "gap")).toBe("8.5px");
    expect(px(step, "margin")).toBe("0");
    // The mark: 16 px plus 2 px round = the 20 px glyph column, centred on the first line.
    const mark = rule(".activity-plan-steps .activity-plan-mark");
    expect([px(mark, "width"), px(mark, "height"), px(mark, "margin")]).toEqual(["16px", "16px", "2px"]);
    // The «←»: 24 px, 3.5 px + the 1 px edge from the top, centred on the first 33 px step.
    const dock = rule(".activity-plan-group .plan-dock");
    expect([px(dock, "top"), px(dock, "right")]).toEqual(["3.5px", "3.5px"]);
    expect(css).not.toMatch(/\.activity-plan[ .{:]/);
  });
  it("sits under the project, right after «Obiettivo» in the card's own order, wherever the person moves it", () => {
    const card = readFileSync(new URL("./ActivityPanel.tsx", import.meta.url), "utf8");
    const project = card.indexOf('data-group="project"');
    const sections = card.indexOf("{shown.map((key, i) => (");
    expect(project).toBeGreaterThan(0);
    // The sections come after the project, in the person's layout (activity/prefs.ts), the plan among them.
    expect(sections).toBeGreaterThan(project);
    expect(card).toMatch(/case "plan":\s*return <PlanSection client=\{client\} conversation=\{conversation\} \/>;/);
    // The native card's own order (data.rs `Section::ALL`, the review of 8 December): «Obiettivo», then «Piano».
    expect(SECTIONS.slice(0, 2)).toEqual(["work", "plan"]);
  });
});
