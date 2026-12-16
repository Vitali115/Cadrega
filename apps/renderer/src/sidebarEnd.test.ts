import { describe, expect, it } from "vitest";
import { fitGiveWay } from "./SidebarEnd";
import { ACTIVITY_GIVE_WAY, PROJECTS_GIVE_WAY } from "./sidebarView";

/** An end whose title has `room` px to grow back for each step given up (`widths`). */
function end(titleWidth: number, freed: Record<string, number>, min = 96) {
  const el = { dataset: {} as Record<string, string> } as unknown as HTMLElement;
  const width = () => titleWidth + (el.dataset.give ?? "").split(" ").filter(Boolean).reduce((w, s) => w + (freed[s] ?? 0), 0);
  return { el, short: () => width() < min };
}

describe("the row's end gives way", () => {
  it("nothing goes while the title has its room", () => {
    const e = end(120, {});
    expect(fitGiveWay(e.el, PROJECTS_GIVE_WAY, e.short)).toBe(0);
    expect(e.el.dataset.give).toBe("");
  });

  it("the bookmark first, then the pull request's number, then Orchestra's, then the whole pull request, one step at a time", () => {
    const mark = end(80, { later: 20 });
    fitGiveWay(mark.el, PROJECTS_GIVE_WAY, mark.short);
    expect(mark.el.dataset.give).toBe("later");
    const one = end(80, { "pull-request-number": 30 });
    fitGiveWay(one.el, PROJECTS_GIVE_WAY, one.short);
    expect(one.el.dataset.give).toBe("later pull-request-number");
    const all = end(40, { later: 13, "pull-request-number": 20, "orchestra-number": 10, "pull-request": 14 });
    fitGiveWay(all.el, PROJECTS_GIVE_WAY, all.short);
    expect(all.el.dataset.give).toBe("later pull-request-number orchestra-number pull-request");
  });

  it("keeps the target while only the timer needs to give way", () => {
    for (const steps of [PROJECTS_GIVE_WAY, ACTIVITY_GIVE_WAY]) {
      const row = end(65, { "goal-time": 40, goal: 24 });
      fitGiveWay(row.el, steps, row.short);
      expect(row.el.dataset.give?.split(" ").at(-1)).toBe("goal-time");
    }
  });

  it("is undone as soon as there is room again", () => {
    const e = end(40, { "pull-request-number": 20, "orchestra-number": 10, "pull-request": 14 });
    fitGiveWay(e.el, PROJECTS_GIVE_WAY, e.short);
    const wide = end(200, {});
    wide.el.dataset.give = e.el.dataset.give;
    fitGiveWay(wide.el, PROJECTS_GIVE_WAY, wide.short);
    expect(wide.el.dataset.give).toBe("");
  });

  it("Activity's second line gives way as Projects, then says its time short: the name, the time and Orchestra's square never go", () => {
    const e = end(0, {});
    expect(fitGiveWay(e.el, ACTIVITY_GIVE_WAY, e.short)).toBe(7);
    expect(e.el.dataset.give).toBe("later pull-request-number orchestra-number pull-request time-words goal-time goal");
  });
});

describe("one source for the end's measures", () => {
  it("the project's share is the component's constant, written for the sheet, never a second number", async () => {
    const { readFileSync } = await import("node:fs");
    const { PROJECT_SHARE, endVars } = await import("./SidebarEnd");
    const sheet = readFileSync(new URL("./sidebar.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const project = /\.sb-act-project\s*\{([^}]*)\}/.exec(sheet)![1]!;
    expect(project).toMatch(/max-width:\s*var\(--sb-project-share\);/);
    expect(sheet).not.toMatch(/max-width:\s*45%/);
    expect((endVars as Record<string, string>)["--sb-project-share"]).toBe(`${PROJECT_SHARE * 100}%`);
  });
});

describe("the row's end under the pointer", () => {
  it("one place for the actions, where the pull request was: pull request · «⋯» · Orchestra · tail", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { RowEnd } = await import("./SidebarEnd");
    const pr = { number: 8, state: "open", isDraft: false, updatedAt: 1, syncedAt: 1 } as never;
    const orchestra = { count: 3, working: false, active: 0, forYou: 0, full: false, asks: 0, over: false, wants: false, number: 3 };
    const html = renderToStaticMarkup(
      createElement(RowEnd, { level: "originale", pr, orchestra, actions: createElement("button", { className: "cc-row-more" }), tail: "+2" }),
    );
    const order = [...html.matchAll(/class="(fr-actions|fr-orch|fr-tail|sb-pr fr-pr)"/g)].map((m) => m[1]);
    expect(order).toEqual(["sb-pr fr-pr", "fr-actions", "fr-orch", "fr-tail"]);
    // One button in the actions' place, the row's «⋯».
    expect(html.match(/<button/g)?.length).toBe(1);
  });

  it("a saved chat's bookmark is the first sign and stays before «⋯»: bookmark · pull request · «⋯» · Orchestra · tail", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { RowEnd } = await import("./SidebarEnd");
    const pr = { number: 8, state: "open", isDraft: false, updatedAt: 1, syncedAt: 1 } as never;
    const orchestra = { count: 3, working: false, active: 0, forYou: 0, full: false, asks: 0, over: false, wants: false, number: 3 };
    const html = renderToStaticMarkup(
      createElement(RowEnd, { level: "originale", later: "due", pr, orchestra, actions: createElement("button", { className: "cc-row-more" }), tail: "+2" }),
    );
    const order = [...html.matchAll(/class="(fr-later|fr-actions|fr-orch|fr-tail|sb-pr fr-pr)"/g)].map((m) => m[1]);
    expect(order).toEqual(["fr-later", "sb-pr fr-pr", "fr-actions", "fr-orch", "fr-tail"]);
    expect(html).toContain('data-due="true"');
    expect(html).toContain('aria-label="Per dopo: il promemoria è arrivato"');
    // Read by its name, as the other signs, with no tooltip of its own.
    expect(html).not.toMatch(/class="fr-later"[^>]*title=/);
    // Saved alone, the end keeps its gap at rest: the bookmark is a sign.
    const alone = renderToStaticMarkup(createElement(RowEnd, { level: "solo", later: "saved", actions: null }));
    expect(alone).not.toContain("data-void");
    expect(alone).not.toContain("data-due");
    expect(renderToStaticMarkup(createElement(RowEnd, { level: "solo", actions: null }))).toContain("data-void");
  });
});
