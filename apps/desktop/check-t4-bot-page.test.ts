import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { T4_BOT_PAGE, t4BotPageLine, t4BotPageOn, t4BotPageRequest } from "./check-t4-bot-page";
import { DELEGATION_ROWS, T4_WORK_PAGE } from "./check-t4-work-page";

/** Minimal DOM tree for evaluating `T4_BOT_PAGE` in an isolated VM context (mirrors check-t3-page.test.ts). */
class El {
  parent: El | null = null;
  value = "";
  disabled = false;
  constructor(
    public tag: string,
    public attrs: Record<string, string>,
    public rect: [number, number, number, number],
    public children: El[] = [],
    opts: { value?: string; disabled?: boolean } = {},
  ) {
    if (opts.value !== undefined) this.value = opts.value;
    if (opts.disabled !== undefined) this.disabled = opts.disabled;
    for (const c of children) c.parent = this;
  }
  getAttribute(name: string) {
    return name in this.attrs ? this.attrs[name]! : null;
  }
  hasAttribute(name: string) {
    return name in this.attrs;
  }
  getBoundingClientRect() {
    const [x, y, width, height] = this.rect;
    return { x, y, width, height };
  }
  closest(selector: string): El | null {
    for (let el: El | null = this; el; el = el.parent) if (matches(el, selector)) return el;
    return null;
  }
  contains(node: El | null): boolean {
    for (let el = node; el; el = el.parent) if (el === this) return true;
    return false;
  }
  *all(): Generator<El> {
    yield this;
    for (const c of this.children) yield* c.all();
  }
  querySelectorAll(selector: string) {
    return [...this.all()].filter((el) => matches(el, selector));
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matches(el: El, selector: string) {
  if (/^[a-z]+$/.test(selector)) return el.tag === selector;
  const m = /^\[([\w-]+)(?:='([^']*)')?\]$/.exec(selector);
  if (!m) throw new Error(`unexpected selector: ${selector}`);
  return el.hasAttribute(m[1]!) && (m[2] === undefined || el.getAttribute(m[1]!) === m[2]);
}

const w = (el: El) => el.rect[2] > 0 && el.rect[3] > 0;
const inside = (el: El, x: number, y: number) => w(el) && x >= el.rect[0] && x <= el.rect[0] + el.rect[2] && y >= el.rect[1] && y <= el.rect[1] + el.rect[3];

function look(root: El, arming = false) {
  const document = {
    body: { dataset: arming ? { arming: "1" } : {} },
    querySelector: (s: string) => root.querySelector(s),
    querySelectorAll: (s: string) => root.querySelectorAll(s),
    elementFromPoint: (x: number, y: number) => [...root.all()].reverse().find((el) => inside(el, x, y)) ?? null,
    addEventListener: () => {
      throw new Error("the observation installs nothing in the page");
    },
  };
  return runInContext(T4_BOT_PAGE, createContext({ document, innerWidth: 900, innerHeight: 700 })) as Record<string, any>;
}

const PIN_MINI = "M".repeat(43);
const PIN_STUDIO = "S".repeat(43);
const UUID = "11111111-2222-4333-8444-555555555555";

function buildCreateDialogDom(opts: {
  state?: string;
  attemptId?: string;
  refusal?: string;
  away?: boolean;
  armed?: boolean;
  name?: string;
  description?: string;
} = {}) {
  const state = opts.state ?? "editing";
  const anchorAttrs: Record<string, string> = { "data-arm": `bot-create:7:${PIN_MINI}:${state}` };
  if (opts.armed) anchorAttrs["data-armed"] = "";

  const primaryBtn =
    state === "unknown"
      ? new El("button", { "data-bot-create-retry": "", "data-arm-control": "" }, [420, 520, 80, 32], [], { disabled: !!opts.away })
      : new El("button", { "data-bot-create-submit": "", "data-arm-control": "" }, [420, 520, 80, 32], [], { disabled: !!opts.away });

  const form = new El(
    "form",
    {
      "data-bot-create": "",
      "data-bot-create-visit": "7",
      "data-bot-create-computer": PIN_MINI,
      "data-bot-create-state": state,
      "data-bot-create-attempt-id": opts.attemptId ?? "",
      "data-bot-create-refusal": opts.refusal ?? "",
      "data-bot-create-models": "read",
      "data-bot-create-away": opts.away ? "1" : "0",
      "data-arm-moved": "0",
    },
    [100, 60, 460, 520],
    [
      new El("button", { "data-bot-create-close": "" }, [520, 70, 24, 24]),
      new El("button", { "data-bot-home": "here", "data-bot-home-available": "1", "data-bot-home-selected": "0", "data-bot-home-reason": "0" }, [120, 120, 100, 28]),
      new El("button", { "data-bot-home": PIN_MINI, "data-bot-home-available": "1", "data-bot-home-selected": "1", "data-bot-home-reason": "0" }, [230, 120, 100, 28]),
      new El("button", { "data-bot-home": PIN_STUDIO, "data-bot-home-available": "0", "data-bot-home-selected": "0", "data-bot-home-reason": "1", "aria-disabled": "true" }, [340, 120, 100, 28], [], { disabled: true }),
      new El("input", { "data-bot-field": "name" }, [120, 180, 360, 32], [], { value: opts.name ?? "Ada" }),
      new El("textarea", { "data-bot-field": "description" }, [120, 230, 360, 80], [], { value: opts.description ?? "Ricerca" }),
      new El("select", { "data-bot-field": "provider" }, [120, 330, 160, 28], [], { value: "demo", disabled: !!opts.away }),
      new El("select", { "data-bot-field": "model" }, [300, 330, 180, 28], [], { value: "demo-1", disabled: !!opts.away }),
      new El("select", { "data-bot-field": "effort" }, [120, 370, 160, 28], [], { value: "high", disabled: !!opts.away }),
      new El("button", { "data-bot-create-cancel": "" }, [320, 520, 80, 32]),
      new El("div", anchorAttrs, [410, 515, 100, 42], [primaryBtn]),
    ],
  );
  return new El("div", {}, [0, 0, 900, 700], [form]);
}

function buildRemotePanelDom(opts: { armed?: boolean; dirty?: boolean; state?: string; refusal?: string } = {}) {
  const anchorAttrs: Record<string, string> = { "data-arm": "bot-panel:bot-mini-1:4" };
  if (opts.armed) anchorAttrs["data-armed"] = "";
  const saveBtn = new El("button", { "data-bot-panel-save": "", "data-arm-control": "" }, [420, 500, 80, 32], [], {
    disabled: !opts.dirty,
  });
  const children: El[] = [
    new El("input", { "data-bot-field": "name" }, [40, 100, 300, 32], [], { value: "Ada" }),
    new El("textarea", { "data-bot-field": "description" }, [40, 160, 300, 80], [], { value: "Istruzioni" }),
    new El("select", { "data-bot-field": "provider" }, [40, 260, 140, 28], [], { value: "demo" }),
    new El("select", { "data-bot-field": "model" }, [200, 260, 140, 28], [], { value: "demo-1" }),
    new El("section", { "data-bot-panel-folder": "" }, [40, 310, 300, 28]),
    new El("div", anchorAttrs, [410, 495, 100, 42], [saveBtn]),
    new El("section", { "data-bot-panel-home-only": "" }, [40, 550, 400, 120], [
      new El("li", { "data-bot-home-only": "folder" }, [40, 560, 380, 16]),
      new El("li", { "data-bot-home-only": "photo" }, [40, 580, 380, 16]),
    ]),
  ];
  if (opts.state === "conflict") {
    children.push(new El("button", { "data-bot-panel-reload": "" }, [40, 440, 120, 28]));
  }
  const panel = new El(
    "div",
    {
      "data-bot-panel": "",
      "data-bot-panel-chat": "bot-mini-1",
      "data-bot-panel-revision": "4",
      "data-bot-panel-dirty": opts.dirty ? "1" : "0",
      "data-bot-panel-state": opts.state ?? "idle",
      "data-bot-panel-refusal": opts.refusal ?? "",
      "data-bot-panel-models": "read",
      "data-bot-panel-away": "0",
      "data-bot-panel-shape": "hex",
      "data-bot-panel-color": "blue",
      "data-arm-moved": "0",
    },
    [0, 0, 560, 700],
    children,
  );
  return new El("div", { "data-bot-surface-sight": "shown" }, [0, 0, 900, 700], [panel]);
}

describe("delivery 4 Bot pages check reader (check-t4-bot-page)", () => {
  it("observes «Nuovo Bot» dialog choices, digests (never clear text), attempt state/id, and gates submit/retry on arming", () => {
    // Gated page, NOT armed yet -> submit is null, choices and digests are reported.
    const unarmed = look(buildCreateDialogDom({ armed: false, name: "Segreto", description: "Nota" }), true);
    expect(unarmed.panel).toBeNull();
    expect(unarmed.dialog).toMatchObject({
      visit: 7,
      computer: PIN_MINI,
      state: "editing",
      attemptId: null,
      refusal: null,
      models: "read",
      away: false,
      moved: 0,
      submitDisabled: false,
      submit: null,
      retry: null,
      cancel: [360, 536],
      close: [532, 82],
    });
    // Choices list availability, disabled state and points without text.
    expect(unarmed.dialog.choices).toEqual([
      { computer: null, available: true, selected: false, hasReason: false, disabled: false, point: [170, 134] },
      { computer: PIN_MINI, available: true, selected: true, hasReason: false, disabled: false, point: [280, 134] },
      { computer: PIN_STUDIO, available: false, selected: false, hasReason: true, disabled: true, point: null },
    ]);
    // Digests never expose clear text and change when value changes.
    expect(JSON.stringify(unarmed)).not.toContain("Segreto");
    expect(JSON.stringify(unarmed)).not.toContain("Nota");
    expect(unarmed.dialog.fields.nameDigest).toMatch(/^[0-9a-f]{8}$/);
    expect(unarmed.dialog.fields.nameLen).toBe(7);
    expect(unarmed.dialog.fields.provider).toBe("demo");
    expect(unarmed.dialog.fields.model).toBe("demo-1");
    expect(unarmed.dialog.fields.effort).toBe("high");

    // Once armed -> submit returns its hittable point.
    const armed = look(buildCreateDialogDom({ armed: true, name: "Altro", description: "Nota" }), true);
    expect(armed.dialog.submit).toEqual([460, 536]);
    expect(armed.dialog.fields.nameDigest).not.toBe(unarmed.dialog.fields.nameDigest);

    // Unknown attempt -> retry returns its point only while armed and carries attemptId.
    const unknownUnarmed = look(buildCreateDialogDom({ state: "unknown", attemptId: UUID, armed: false }), true);
    expect(unknownUnarmed.dialog).toMatchObject({ state: "unknown", attemptId: UUID, submit: null, retry: null });
    const unknownArmed = look(buildCreateDialogDom({ state: "unknown", attemptId: UUID, armed: true }), true);
    expect(unknownArmed.dialog).toMatchObject({ state: "unknown", attemptId: UUID, submit: null, retry: [460, 536] });

    // Away -> submitDisabled is true and submit is null even if armed.
    const away = look(buildCreateDialogDom({ away: true, armed: true }), true);
    expect(away.dialog.away).toBe(true);
    expect(away.dialog.submitDisabled).toBe(true);
    expect(away.dialog.submit).toBeNull();
    expect(away.dialog.fields.providerDisabled).toBe(true);
  });

  it("observes the remote Bot panel fields, revision, conflict reload point, home-only keys with 0 controls, and armed save", () => {
    // Clean panel -> saveDisabled true, save null even when armed.
    const clean = look(buildRemotePanelDom({ dirty: false, armed: true }), true);
    expect(clean.dialog).toBeNull();
    expect(clean.panel).toMatchObject({
      chat: "bot-mini-1",
      revision: 4,
      dirty: false,
      state: "idle",
      refusal: null,
      models: "read",
      away: false,
      sight: "shown",
      shape: "hex",
      color: "blue",
      hasFolder: true,
      homeOnlyKeys: ["folder", "photo"],
      homeOnlyControls: 0,
      saveDisabled: true,
      save: null,
      reload: null,
    });

    // Dirty & unarmed -> save is null.
    const dirtyUnarmed = look(buildRemotePanelDom({ dirty: true, armed: false }), true);
    expect(dirtyUnarmed.panel.saveDisabled).toBe(false);
    expect(dirtyUnarmed.panel.save).toBeNull();

    // Dirty & armed -> save returns its point.
    const dirtyArmed = look(buildRemotePanelDom({ dirty: true, armed: true }), true);
    expect(dirtyArmed.panel.save).toEqual([460, 516]);

    // Stale conflict -> state conflict, refusal stale, reload point hittable.
    const conflict = look(buildRemotePanelDom({ dirty: true, armed: true, state: "conflict", refusal: "stale" }), true);
    expect(conflict.panel).toMatchObject({ state: "conflict", refusal: "stale", reload: [100, 454] });
  });

  // bot-remoto (rule 2): the paired panel opens as BotPanelBody; its wheel leads to the remote editor.
  it("observes the initial paired panel's chat, sight and settings wheel, then the editor's fields as before", () => {
    const wheel = new El("button", { "data-bot-settings": "" }, [480, 12, 32, 32]);
    const initial = new El("div", { "data-bot-surface-sight": "shown" }, [0, 0, 900, 700], [
      new El("header", { "data-bot-panel-body": "bot-mini-1" }, [0, 0, 560, 56], [wheel]),
    ]);
    const first = look(initial, true);
    expect(first.dialog).toBeNull();
    expect(first.panel).toEqual({ chat: "bot-mini-1", sight: "shown", settings: [496, 28], delegations: [] });
    // Under another layer (a menu over the wheel): not hittable.
    const covered = new El("div", { "data-bot-surface-sight": "away" }, [0, 0, 900, 700], [
      new El("header", { "data-bot-panel-body": "bot-mini-1" }, [0, 0, 560, 56], [new El("button", { "data-bot-settings": "" }, [480, 12, 32, 32])]),
      new El("div", {}, [470, 0, 60, 60]),
    ]);
    expect(look(covered, true).panel).toEqual({ chat: "bot-mini-1", sight: "away", settings: null, delegations: [] });
    // The settings page open: the editor's fields as before, the wheel hidden.
    const editor = buildRemotePanelDom({ dirty: true, armed: true });
    editor.children.unshift(new El("header", { "data-bot-panel-body": "bot-mini-1" }, [0, 0, 560, 56]));
    editor.children[0]!.parent = editor;
    const open = look(editor, true);
    expect(open.panel).toMatchObject({ chat: "bot-mini-1", revision: 4, dirty: true, sight: "shown", save: [460, 516], settings: null });
    expect(open.panel.fields).toMatchObject({ nameLen: 3, namePoint: [190, 116] });
  });

  // bot-remoto (REVISION 2): «Lavori affidati» in the panel, the Riepilogo's rows, so a scene goes pill → panel → row,
  // read in the work page sample's own shape (check-t4-work-page.ts DELEGATION_ROWS).
  it("publishes the panel's delegation rows in the work page sample's shape, «Ferma» / «Apri» only while armed", () => {
    const D1 = "00112233-4455-4677-8899-aabbccddeeff";
    const D2 = "99887766-5544-4332-8110-ffeeddccbbaa";
    const row = (id: string, phase: string, top: number, armedRow: boolean, buttons: El[], extra: Record<string, string> = {}) =>
      new El(
        "div",
        {
          "data-delegation-row": id,
          "data-delegation-target": PIN_STUDIO,
          "data-delegation-phase": phase,
          "data-delegation-reach": "reachable",
          "data-delegation-since": "1764460000000",
          "data-arm": `delegation:${id}`,
          ...(armedRow ? { "data-armed": "" } : {}),
          ...extra,
        },
        [20, top, 500, 60],
        buttons,
      );
    const dom = (armedRow: boolean) =>
      new El("div", { "data-bot-surface-sight": "shown" }, [0, 0, 900, 700], [
        new El("header", { "data-bot-panel-body": "bot-mini-1" }, [0, 0, 560, 56], [new El("button", { "data-bot-settings": "" }, [480, 12, 32, 32])]),
        new El("section", { "data-bot-delegations": "" }, [10, 180, 540, 200], [
          row(D1, "working", 200, armedRow, [
            new El("button", { "data-delegation-open": D1, "data-arm-control": "" }, [380, 215, 50, 28]),
            new El("button", { "data-delegation-stop": D1, "data-arm-control": "" }, [440, 215, 60, 28]),
          ], { "data-delegation-stop-asked": "1", "data-delegation-tokens": "1200" }),
          // Stopped and confirmed: no stop pending, no «Ferma».
          row(D2, "stopped", 300, true, []),
        ]),
      ]);
    const shown = look(dom(true), true).panel;
    expect(shown.delegations).toEqual([
      { id: D1, targetPin: PIN_STUDIO, phase: "working", reach: "reachable", since: 1764460000000, stopAsked: true, tokens: 1200, cost: null, open: [405, 229], stop: [470, 229], notice: null },
      { id: D2, targetPin: PIN_STUDIO, phase: "stopped", reach: "reachable", since: 1764460000000, stopAsked: false, tokens: null, cost: null, open: null, stop: null, notice: null },
    ]);
    // Not still yet: no point to press.
    expect(look(dom(false), true).panel.delegations[0]).toMatchObject({ id: D1, open: null, stop: null });
    // The same builder as the work page's sample: the same keys, in the same order.
    expect(T4_WORK_PAGE).toContain(DELEGATION_ROWS);
    expect(T4_BOT_PAGE).toContain(DELEGATION_ROWS);
  });

  it("gates on shield + CADREGA_CHECK_T4_BOT_PAGES=1, accepts only its three page kinds with generation, and formats one stderr line", () => {
    expect(t4BotPageOn(true, { CADREGA_CHECK_T4_BOT_PAGES: "1" })).toBe(true);
    expect(t4BotPageOn(false, { CADREGA_CHECK_T4_BOT_PAGES: "1" })).toBe(false);
    expect(t4BotPageOn(true, {})).toBe(false);

    const ov = t4BotPageRequest({ type: "check.t4-bot-page", id: "overlay#2", label: "dlg-1" });
    expect(ov).toEqual({ id: "overlay#2", label: "dlg-1", kind: "overlay" });

    const bc = t4BotPageRequest({ type: "check.t4-bot-page", id: `bot-create@${PIN_MINI}/7#3`, label: "bc-1" });
    expect(bc).toEqual({ id: `bot-create@${PIN_MINI}/7#3`, label: "bc-1", kind: "bot-create" });

    const bp = t4BotPageRequest({ type: "check.t4-bot-page", id: `tab@${PIN_MINI}/bot-mini-1/bot#5`, label: "bp-1" });
    expect(bp).toEqual({ id: `tab@${PIN_MINI}/bot-mini-1/bot#5`, label: "bp-1", kind: "bot" });

    // Refuses missing generation, wrong page kinds, or bad labels.
    expect(t4BotPageRequest({ type: "check.t4-bot-page", id: "overlay", label: "x" })).toBeNull();
    expect(t4BotPageRequest({ type: "check.t4-bot-page", id: `bot-create@${PIN_MINI}/7`, label: "x" })).toBeNull();
    expect(t4BotPageRequest({ type: "check.t4-bot-page", id: `tab@${PIN_MINI}/m1/agents#2`, label: "x" })).toBeNull();
    expect(t4BotPageRequest({ type: "check.t4-bot-page", id: "overlay#2", label: "bad label" })).toBeNull();

    const lineBc = t4BotPageLine(bc!, { dialog: { state: "editing" }, panel: { chat: "ignored" } })!;
    expect(lineBc.endsWith("\n")).toBe(true);
    expect(JSON.parse(lineBc.slice("t4.bot-page ".length))).toEqual({
      label: "bc-1",
      page: bc!.id,
      kind: "bot-create",
      dialog: { state: "editing" },
      panel: null,
    });

    const lineBp = t4BotPageLine(bp!, { dialog: { state: "ignored" }, panel: { chat: "bot-mini-1" } })!;
    expect(JSON.parse(lineBp.slice("t4.bot-page ".length))).toEqual({
      label: "bp-1",
      page: bp!.id,
      kind: "bot",
      dialog: null,
      panel: { chat: "bot-mini-1" },
    });
    expect(t4BotPageLine(bp!, null)).toBeNull();
  });

  it("is wired in apps/desktop/shell-host.ts inside the isolated world", () => {
    const source = readFileSync(new URL("./shell-host.ts", import.meta.url), "utf8");
    const branch = source.split('m?.type === "check.t4-bot-page"')[1]!.split("return true;")[0]!;
    expect(branch).toContain("t4BotPageOn(isShielded())");
    expect(branch).toContain("executeJavaScriptInIsolatedWorld(WORLD, [{ code: T4_BOT_PAGE }])");
    expect(branch).toContain("t4BotPageLine(request, seen)");
  });
});
