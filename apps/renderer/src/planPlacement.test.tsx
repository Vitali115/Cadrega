/**
 * Where a turn's plan shows (planPlacement.ts, docs/piano-di-turno.md): in the chat by default; in
 * the chat's Riepilogo only while docked there AND that Riepilogo is open; never in both. The arrow
 * on the chat's card docks it (opening the Riepilogo if it was closed), the one in the Riepilogo
 * brings it back. The chat's card and the Riepilogo draw the same marks in the same veiled card, and
 * the native timeline (rows.rs) the same files and numbers.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Cell, type Client } from "@cadrega/client";
import type { Item } from "@cadrega/contracts";

const fake = vi.hoisted(() => ({
  updates: [] as unknown[],
  opened: [] as Array<[string, boolean]>,
  activity: null as unknown as { get(): ReadonlySet<string>; set(v: ReadonlySet<string>): void },
}));
vi.mock("./appearance", () => ({
  appearanceStore: () => ({ state: { get: () => ({}), subscribe: () => () => {} }, update: (change: unknown) => fake.updates.push(change) }),
}));
vi.mock("./workspaceState", async () => {
  const { Cell } = await import("@cadrega/client");
  fake.activity = new Cell<ReadonlySet<string>>(new Set());
  return {
    workspaceStore: () => ({
      activity: fake.activity,
      setActivity: (owner: string, open: boolean) => {
        fake.opened.push([owner, open]);
        const next = new Set(fake.activity.get());
        if (open) next.add(owner);
        else next.delete(owner);
        fake.activity.set(next);
      },
    }),
  };
});
// TranscriptFlow's other pieces touch the page on import (as silenzio.test.tsx mocks them).
vi.mock("@numeric-text/react", () => ({ default: ({ value }: { value: string }) => <span>{value}</span> }));
vi.mock("./RunProgressGlyph", () => ({ RunProgressGlyph: () => <span /> }));
vi.mock("./AgentAvatar", () => ({ ExecutionMark: () => <i />, AgentAvatar: () => <i />, ProcessMark: () => <i /> }));
vi.mock("./ModelPicker", () => ({ ProviderMark: () => <i /> }));
vi.mock("./Popover", () => ({ Popover: () => null }));

const { movePlan, planInPanel } = await import("./planPlacement");
const { Checklist } = await import("./TranscriptFlow");

const client = {} as unknown as Client;

beforeEach(() => {
  fake.updates.length = 0;
  fake.opened.length = 0;
  fake.activity.set(new Set());
});

describe("planInPanel", () => {
  it("in the Riepilogo only docked there AND with that Riepilogo open; else in the chat", () => {
    expect(planInPanel("panel", true)).toBe(true);
    // Docked but its Riepilogo closed: back in the chat, so a plan at work is never hidden.
    expect(planInPanel("panel", false)).toBe(false);
    // The default: the chat, whether the Riepilogo is open or not.
    expect(planInPanel("chat", true)).toBe(false);
    expect(planInPanel("chat", false)).toBe(false);
    expect(planInPanel(undefined, true)).toBe(false);
  });
});

describe("movePlan", () => {
  it("to the Riepilogo: saves the choice and opens that chat's Riepilogo when it was closed", () => {
    movePlan(client, "chat-1", "panel");
    expect(fake.updates).toEqual([{ planPlacement: "panel" }]);
    expect(fake.opened).toEqual([["chat-1", true]]);
    expect(fake.activity.get().has("chat-1")).toBe(true);
  });
  it("to the Riepilogo already open: only the choice, the Riepilogo is not toggled", () => {
    fake.activity.set(new Set(["chat-1"]));
    movePlan(client, "chat-1", "panel");
    expect(fake.updates).toEqual([{ planPlacement: "panel" }]);
    expect(fake.opened).toEqual([]);
  });
  it("back to the chat: only the choice, the Riepilogo stays as it is", () => {
    fake.activity.set(new Set(["chat-1"]));
    movePlan(client, "chat-1", "chat");
    expect(fake.updates).toEqual([{ planPlacement: "chat" }]);
    expect(fake.opened).toEqual([]);
    expect(fake.activity.get().has("chat-1")).toBe(true);
  });
});

const list = (statuses: string[]): Item =>
  ({
    id: "plan-1",
    kind: "tool",
    runId: "run-1",
    activity: { kind: "plan" },
    parts: [{ id: "p", kind: "plan", format: "json", text: JSON.stringify({ plan: statuses.map((status, i) => ({ step: `Passo ${i + 1}`, status })) }) }],
  }) as unknown as Item;

describe("the chat's card", () => {
  it("is a veiled card with one family of marks, and the arrow to the Riepilogo at its top right", () => {
    const html = renderToStaticMarkup(<Checklist item={list(["completed", "in_progress", "pending", "failed"])} onDock={() => {}} />);
    expect(html).toContain('class="flow-checklist plan-veil plan-dockable"');
    expect(html).toContain('data-plan-place="chat"');
    expect(html).toMatch(/<button type="button" class="plan-dock" data-to="panel" data-tip="Sposta nel Riepilogo" aria-label="Sposta nel Riepilogo">/);
    for (const mark of ["completed", "running", "pending", "failed"]) expect(html).toContain(`class="plan-mark plan-step-mark" data-mark="${mark}"`);
    // No spinner, no filled disc: the marks are the icons.
    expect(html).not.toMatch(/plan-step-spin/);
  });
  it("without a place to dock to (a page of another Computer) it draws no arrow", () => {
    const html = renderToStaticMarkup(<Checklist item={list(["in_progress"])} />);
    expect(html).toContain('class="flow-checklist plan-veil"');
    expect(html).not.toContain("plan-dock");
  });
  it("the live row draws it in the open views unless it is docked in the open Riepilogo", () => {
    const source = readFileSync(new URL("./TranscriptFlow.tsx", import.meta.url), "utf8");
    expect(source).toContain("const inPanel = usePlanInPanel(client, turn.conversationId);");
    expect(source).toMatch(/\{view !== "compact" && checklist && !inPanel && \(/);
  });
});

describe("the same in the web build and the native timeline", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  it("each mark and the arrows are the same drawing in icons.ts and the shell's files", async () => {
    const { icons } = await import("./icons");
    for (const name of ["planPending", "planRunning", "planDone", "planFailed", "moveRight", "moveLeft"]) {
      const svg = read(`../../shell/assets/icons/${name}.svg`);
      expect(svg, name).toContain(icons[name]);
    }
    // The arrows are the sidebar's «Sposta i Bot» ones (the same paths).
    const paths = (svg: string) => [...svg.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
    expect(paths(read("../../shell/assets/inline/cc/right.svg"))).toEqual(paths(icons.moveRight));
    expect(paths(read("../../shell/assets/inline/cc/left.svg"))).toEqual(paths(icons.moveLeft));
  });
  it("the card's veil is the same share of the events' ground", () => {
    const css = read("./plan-marks.css");
    const opacity = Number(css.match(/\.plan-veil::before \{[^}]*opacity: ([\d.]+);/)?.[1]);
    const native = Number(read("../../shell/src/timeline/worklog/look.rs").match(/pub const PLAN_VEIL: f32 = ([\d.]+);/)?.[1]);
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBe(native);
    // B1: 60 % of the ground.
    expect(opacity).toBe(0.6);
  });
  it("the card's edge is the same quieter share of the events' rim or border, never under the veil", () => {
    const css = read("./plan-marks.css");
    const look = read("../../shell/src/timeline/worklog/look.rs");
    const after = css.match(/\.plan-veil::after \{([^}]*)\}/)?.[1] ?? "";
    expect(Number(after.match(/opacity: ([\d.]+);/)?.[1])).toBe(Number(look.match(/pub const PLAN_RIM: f32 = ([\d.]+);/)?.[1]));
    expect(Number(after.match(/opacity: ([\d.]+);/)?.[1])).toBe(0.78);
    // Fumé's rim, drawn in the border's place only (masked off the padding box), and the style's border there too.
    expect(after).toContain("var(--s-events-rim, none) border-box");
    expect(after).toContain("border: var(--plan-edge)");
    expect(after).toMatch(/mask:\s*linear-gradient\(#000 0 0\) padding-box exclude/);
    // The card's own border keeps the room but paints nothing: the edge is the layer above.
    expect(css.match(/\.plan-veil \{([^}]*)\}/)?.[1]).toContain("border-color: transparent");
  });
  it("the chat card's three inks are B1's, as the native timeline mixes them", () => {
    const css = read("./plan-marks.css");
    const look = read("../../shell/src/timeline/worklog/look.rs");
    expect(css).toContain("color: color-mix(in srgb, var(--text, #dedede) 82%, var(--plan-far));");
    expect(css).toContain("color: color-mix(in srgb, var(--work-verb, #a2a2a2) 94%, transparent);");
    expect(css).toContain("color: color-mix(in srgb, var(--work-detail, #6d6d6d) 89%, transparent);");
    expect(css).toMatch(/body\.synara-light \.plan-veil \{\s*--plan-far: #000;/);
    expect(look).toContain("PlanInks { running: mix2(text, far, 0.82), pending: mix(verb, 0.94), done: mix(detail, 0.89) }");
  });
});

// Unused import guard (Cell is re-exported for the mocks above).
void Cell;
