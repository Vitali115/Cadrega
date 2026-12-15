import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// The polish pass before delivery 4 (the owner's three points): a held send's card and the store's card
// (AttemptRow.tsx) in ONE place, above the composer's whole block, never between the launcher's tray and
// the form; a finished card with the app's compact buttons; the attributes, words and controls the
// scenes and tests read (check-p3-page.ts) unchanged. What is tested here is markup: the page modules
// that touch the page on import are stand-ins.
vi.mock("./Composer", () => ({
  Composer: (props: { attemptSlot?: unknown }) => <form className="composer-form" data-slot-given={"attemptSlot" in props ? "yes" : "no"} />,
}));
vi.mock("./ContextBar", () => ({ ContextBar: () => <div className="fc-tray" /> }));
vi.mock("./ui", () => ({ useCell: () => null }));
vi.mock("./imagine/ImaginePage", () => ({ ImaginePage: () => null }));
vi.mock("./bots/BotThread", () => ({ BotThreadFooter: () => null, BotThreadView: () => null }));
vi.mock("./bots/BotTranscript", () => ({ BotTranscript: () => null }));
vi.mock("./bots/BotWorking", () => ({ BotWorking: () => null }));
vi.mock("./Transcript", () => ({ Transcript: () => null }));
vi.mock("./voice/VoiceStage", () => ({ VoiceStage: () => null }));
vi.mock("./Approvals", () => ({ Approvals: () => null }));
vi.mock("./orchestraAsks", () => ({ ComposerAsks: () => null }));
vi.mock("./LiveDiffPill", () => ({ LiveDiffPill: () => null }));
vi.mock("./ActivityPanel", () => ({ ActivityPanel: () => null }));
vi.mock("./settings/workWhere", () => ({ remoteComputer: () => "Studio", remoteNote: () => "" }));

const { AttemptCard, AttemptPlace, StoreCard } = await import("./AttemptRow");
const { NewChatBody } = await import("./ChatColumn");
const words = await import("./attempt");

type State = Parameters<typeof words.rowLine>[1];
const attempt = (state: State, content: Record<string, unknown> = {}) =>
  ({
    attemptId: "a1",
    ids: { queueId: "q1" },
    content: { conversationId: "chat", text: "il primo tentativo", attachments: [], selection: { provider: "codex" }, mode: "next_turn", computer: "Studio", ...content },
    ...(state ? { state } : {}),
  }) as never;
const noop = () => {};
const card = (state: State, options: { sending?: boolean; fieldEmpty?: boolean; canNewAttempt?: boolean; asking?: "new" | "forget" | null; content?: Record<string, unknown> } = {}) =>
  renderToStaticMarkup(
    <AttemptCard
      attempt={attempt(state, options.content)}
      sending={options.sending ?? false}
      name="Studio"
      fieldEmpty={options.fieldEmpty ?? true}
      canNewAttempt={options.canNewAttempt}
      asking={options.asking ?? null}
      onAsk={noop}
      onVerify={noop}
      onNewAttempt={noop}
      onForget={noop}
    />,
  );
/** The buttons in their order: action, label, disabled, armed control, primary. */
const buttons = (html: string) =>
  [...html.matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map(([, attrs, label]) => ({
    action: /data-attempt-action="([^"]+)"/.exec(attrs!)?.[1] ?? null,
    label,
    disabled: / disabled=""/.test(attrs!),
    armed: /data-arm-control=""/.test(attrs!),
    confirm: /class="[^"]*\bis-confirm\b/.test(attrs!),
    compact: /class="composer-attempt-button\b/.test(attrs!),
  }));
const text = (html: string, cls: string) => new RegExp(`<span class="${cls}">([^<]*)</span>`).exec(html)?.[1] ?? null;

describe("a held send's card, in each state", () => {
  const states: [State, string][] = [
    [undefined, "found"],
    [{ kind: "queued" }, "queued"],
    [{ kind: "uncertain" }, "uncertain"],
    [{ kind: "unknown", received: "no" }, "unknown"],
    [{ kind: "refused", reason: "Questa cartella non c'è più su Studio", folder: "missing" }, "refused"],
    [{ kind: "notStarted" }, "notStarted"],
  ];
  for (const [state, kind] of states)
    it(`${kind}: role, state, where it goes, its text, the line of its state, then the three actions as compact buttons`, () => {
      const html = card(state);
      expect(html.startsWith('<div class="composer-attempt" role="status" data-attempt-state="' + kind + '">')).toBe(true);
      // The hierarchy, in the reader's classes: destination, text, reason.
      expect(text(html, "composer-attempt-where")).toBe("Per Studio");
      expect(text(html, "composer-attempt-text")).toBe("il primo tentativo");
      expect(text(html, "composer-attempt-line")).toBe(words.rowLine("Studio", state, false).replace(/'/g, "&#x27;"));
      expect(html.indexOf("composer-attempt-where")).toBeLessThan(html.indexOf("composer-attempt-text"));
      expect(html.indexOf("composer-attempt-text")).toBeLessThan(html.indexOf("composer-attempt-line"));
      expect(buttons(html)).toEqual([
        { action: "verify", label: words.VERIFY, disabled: false, armed: true, confirm: false, compact: true },
        { action: "new", label: words.NEW_ATTEMPT, disabled: false, armed: false, confirm: false, compact: true },
        { action: "forget", label: words.FORGET, disabled: false, armed: false, confirm: false, compact: true },
      ]);
    });

  it("the launcher's: «Nuova chat su …» with its folder", () => {
    expect(text(card(undefined, { content: { conversationId: undefined, cwd: "/Users/mini/progetto" } }), "composer-attempt-where")).toBe("Nuova chat su Studio · progetto");
  });

  it("«Nuovo tentativo» disabled while the field holds something, and absent where the page holds no drafts", () => {
    expect(buttons(card(undefined, { fieldEmpty: false })).map((b) => [b.action, b.disabled])).toEqual([["verify", false], ["new", true], ["forget", false]]);
    expect(buttons(card(undefined, { canNewAttempt: false })).map((b) => b.action)).toEqual(["verify", "forget"]);
  });

  it("while it has a sender: «In invio…», no actions", () => {
    const html = card({ kind: "queued" }, { sending: true });
    expect(html).toContain('data-attempt-state="sending"');
    expect(text(html, "composer-attempt-line")).toBe("In invio su Studio…");
    expect(buttons(html)).toEqual([]);
  });

  for (const asking of ["new", "forget"] as const)
    it(`the step that asks (${asking}): its warning, then «Conferma» (the confirming button, armed) and «Annulla», as one thing`, () => {
      const html = card({ kind: "unknown", received: "no" }, { asking });
      const confirming = /<span class="composer-attempt-choice is-confirming">(.*)<\/span><\/div>$/.exec(html)?.[1] ?? "";
      expect(text(confirming, "composer-attempt-warning")).toBe(asking === "new" ? words.newAttemptWarning("Studio") : words.forgetWarning("Studio"));
      expect(confirming.indexOf("composer-attempt-warning")).toBeLessThan(confirming.indexOf("<button"));
      expect(buttons(confirming)).toEqual([
        { action: "confirm", label: words.CONFIRM, disabled: false, armed: true, confirm: true, compact: true },
        { action: "cancel", label: words.CANCEL, disabled: false, armed: false, confirm: false, compact: true },
      ]);
      // The card's words stay above it, and no other action while it asks.
      expect(buttons(html).map((b) => b.action)).toEqual(["confirm", "cancel"]);
      expect(text(html, "composer-attempt-text")).toBe("il primo tentativo");
    });
});

describe("the store's card", () => {
  it("its line, and «Ricomincia da vuoto…» as a compact button; then its warning, «Conferma» and «Annulla»", () => {
    const shut = renderToStaticMarkup(<StoreCard name="Studio" asking={false} onAsk={noop} onStartAgain={noop} />);
    expect(shut.startsWith('<div class="composer-attempt" role="status" data-attempt-state="unopenable">')).toBe(true);
    expect(text(shut, "composer-attempt-line")).toBe(words.unopenableLine("Studio"));
    expect(buttons(shut)).toEqual([{ action: null, label: words.START_AGAIN, disabled: false, armed: false, confirm: false, compact: true }]);
    const asking = renderToStaticMarkup(<StoreCard name="Studio" asking onAsk={noop} onStartAgain={noop} />);
    expect(text(asking, "composer-attempt-warning")).toBe(words.startAgainWarning("Studio").replace(/'/g, "&#x27;"));
    expect(buttons(asking)).toEqual([
      { action: null, label: words.CONFIRM, disabled: false, armed: true, confirm: true, compact: true },
      { action: null, label: words.CANCEL, disabled: false, armed: false, confirm: false, compact: true },
    ]);
  });
});

describe("the one place: above the composer's whole block", () => {
  it("in the launcher, the slot first, then the project tray and the form adjacent; the composer is given the slot", () => {
    const html = renderToStaticMarkup(
      <NewChatBody client={{} as never} covered={false} directory="/p" projects={[]} onDirectory={noop} onNewProject={noop} onCreated={async () => {}} />,
    );
    const wrap = /<div class="new-agent-wrap">(.*?)<\/div><\/div>$/.exec(html)?.[1] ?? html;
    expect(wrap.startsWith('<div class="composer-attempt-slot"></div><div class="fc-tray"></div><form class="composer-form" data-slot-given="yes"></form>')).toBe(true);
  });

  it("with a slot the cards are never drawn where the composer renders them (between the tray and the form); without one, right above the form", () => {
    const cards = <div className="composer-attempt" role="status" />;
    expect(renderToStaticMarkup(<AttemptPlace slot={null}>{cards}</AttemptPlace>)).toBe("");
    expect(renderToStaticMarkup(<AttemptPlace>{cards}</AttemptPlace>)).toBe('<div class="composer-attempt" role="status"></div>');
    expect(renderToStaticMarkup(<AttemptPlace>{false}</AttemptPlace>)).toBe("");
  });

  it("the composer renders its cards through that place, before its form", () => {
    const source = readFileSync("apps/renderer/src/Composer.tsx", "utf8");
    const at = source.indexOf("<AttemptPlace slot={attemptSlot}>{attemptCards}</AttemptPlace>");
    expect(at).toBeGreaterThan(0);
    expect(source.indexOf('className="composer-form"', at)).toBeGreaterThan(at);
    expect(source.match(/<StoreUnopenable\b/g)?.length, "drawn in one place only").toBe(1);
    expect(source.match(/<AttemptRow\b/g)?.length, "drawn in one place only").toBe(1);
  });
});

describe("the card's look: the theme's variables, the app's compact buttons", () => {
  const css = readFileSync("apps/renderer/src/runtime.css", "utf8");
  const rules = [...css.matchAll(/([^{}]*\.composer-attempt[^{}]*)\{([^}]*)\}/g)].map(([, selector, body]) => ({ selector: selector!.trim(), body: body! }));
  const body = (selector: string) => rules.find((r) => r.selector.split(/\n/).at(-1)!.trim() === selector)?.body ?? "";

  it("no underlined bare links, and no colour of its own (only the theme's variables, their Flat fallbacks inside)", () => {
    expect(rules.length).toBeGreaterThan(8);
    for (const rule of rules) {
      expect(rule.body, rule.selector).not.toMatch(/text-decoration/);
      const outside = rule.body.replace(/var\(--[\w-]+,?[^()]*(\([^()]*\))?[^()]*\)/g, "");
      expect(outside, `${rule.selector}: a colour of its own`).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });

  it("the card in the card family; the buttons in the button family; «Conferma» in the primary family; a disabled button looks disabled", () => {
    expect(body(".composer-attempt")).toMatch(/background: var\(--s-card-bg,/);
    expect(body(".composer-attempt")).toMatch(/border: var\(--s-card-border,/);
    expect(body(".composer-attempt-button")).toMatch(/background: var\(--s-button-bg,/);
    expect(body(".composer-attempt-button")).toMatch(/border-radius: var\(--s-button-radius,/);
    expect(body(".composer-attempt-button.is-confirm")).toMatch(/background: var\(--s-primary-bg,/);
    expect(body(".composer-attempt-button.is-confirm")).toMatch(/color: var\(--s-primary-ink,/);
    expect(body(".composer-attempt-button:disabled")).toMatch(/opacity: 0\.4/);
    expect(body(".composer-attempt-button:focus-visible")).toMatch(/outline: 2px solid/);
  });

  it("the launcher's slot takes no room on the centred page, and its room above where the block is anchored at its bottom", () => {
    expect(body(".composer-attempt-slot")).toMatch(/position: absolute;[\s\S]*bottom: 100%/);
    expect(rules.find((r) => r.selector.includes(".cs-box.is-floating .composer-attempt-slot"))?.body).toMatch(/position: static/);
  });
});
