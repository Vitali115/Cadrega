/**
 * The composer's model button as the row narrows (modelFit.ts, ModelTrigger.tsx): its parts give
 * way whole and in order (account → effort → name → the mark alone), the field keeps the room for
 * its placeholder («Send follow-up», never «Sen»), the mark takes the account's colour only on
 * hover, the context ring is a segment of the joined pill on the controls' own row and stands
 * outside it on one line, and the floating chat narrows the same way instead of dropping the model.
 */
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ModelDescriptor, ModelSelection } from "@cadrega/contracts";
import { compactLabel, modelLabelParts } from "./ModelPicker";
import { ModelTrigger, PICKER_KEYS, triggerHue, triggerTip } from "./ModelTrigger";
import {
  MIC_ROOM,
  MODEL_FITS,
  chooseFit,
  placeholderFor,
  placeholderReserve,
  placeholderSteps,
  chooseStep,
  fieldReserve,
  fitButton,
  fitsFor,
  rowSteps,
  type ModelFit,
  type ModelParts,
  type RowStep,
} from "./modelFit";
import { presetById, type ProviderEntry } from "./providers";

const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

/* ---------------------------------------------------------------------------
   A row laid out as the composer lays it out on one line, in the real rule's
   measures: 16 px Inter averages ~8.4 px a character, the button has 6 px sides,
   a 15 px mark, 7 px gaps and a 13 px chevron; the joined pill's mark alone is
   34 px. The field is what is left. */
const CHAR = 8.4;
const text = (s: string) => s.length * CHAR;
function buttonWidth(parts: ModelParts, fit: ModelFit) {
  if (fit === "icon") return 34;
  const words = [parts.name];
  if (fit !== "model") words.push(parts.effort);
  if (fit === "full" && parts.account) words.push(`· ${parts.account}`);
  // The label's parts are 0.3 em apart.
  const label = words.reduce((w, s) => w + text(s), 0) + (words.length - 1) * 4.8;
  return 9 + 15 + 7 + label + 7 + 13 + 7;
}
interface Row {
  /** The composer's content box. */
  width: number;
  /** Everything but the field and the model: +, ring, permission, stash, mic, send and the gaps. */
  others: number;
}
const fieldAt = (row: Row, parts: ModelParts) => (fit: ModelFit) => row.width - row.others - buttonWidth(parts, fit);

/** The one-line placeholder at 18 px: «Send follow-up». */
const PLACEHOLDER = text("Send follow-up") * (18 / 16);
const RESERVE = fieldReserve(PLACEHOLDER);

const SHORT: ModelParts = { name: "Opus 5.5", effort: "Alto" };
const LONG: ModelParts = { name: "Gemini 4 Neon", effort: "Molto alto", account: "Gemini 3" };
const ACCOUNT: ModelParts = { name: "Opus 5.5", effort: "Molto alto", account: "Claudio" };

/** The steps the row takes from wide to narrow, each width in turn. */
function sweep(parts: ModelParts, others: number, reserve = RESERVE, from = 1100, to = 260) {
  const seen: { width: number; fit: ModelFit; field: number }[] = [];
  for (let width = from; width >= to; width--) {
    const row = { width, others },
      field = fieldAt(row, parts),
      fit = chooseFit(fitsFor(parts), field, reserve);
    seen.push({ width, fit, field: field(fit) });
  }
  return seen;
}
const order = (fit: ModelFit) => MODEL_FITS.indexOf(fit);

describe("the model button's steps", () => {
  it("cuts the account first, then the effort, then the name, down to the mark", () => {
    const steps = sweep(LONG, 200);
    const distinct = steps.map((s) => s.fit).filter((f, i, all) => f !== all[i - 1]);
    expect(distinct).toEqual(["full", "effort", "model", "icon"]);
    // Never back up while the row narrows.
    for (let i = 1; i < steps.length; i++) expect(order(steps[i]!.fit)).toBeGreaterThanOrEqual(order(steps[i - 1]!.fit));
  });

  it("keeps the field its placeholder whole at every step but the mark alone", () => {
    for (const parts of [SHORT, LONG, ACCOUNT])
      for (const { fit, field } of sweep(parts, 200))
        if (fit !== "icon") expect(field, `${parts.name} at ${fit}`).toBeGreaterThanOrEqual(RESERVE);
    // The reserve is the placeholder and a breath: «Send follow-up» is never cut to «Sen».
    expect(RESERVE).toBeGreaterThan(PLACEHOLDER);
  });

  it("shows the widest step that leaves the room, never a narrower one", () => {
    for (const parts of [SHORT, LONG])
      for (const { width, fit } of sweep(parts, 200)) {
        const wider = fitsFor(parts).slice(0, fitsFor(parts).indexOf(fit));
        for (const w of wider) expect(fieldAt({ width, others: 200 }, parts)(w), `${w} at ${width}`).toBeLessThan(RESERVE);
      }
  });

  it("measures the real lengths: a short name keeps its effort where a long one has lost it", () => {
    const at = (parts: ModelParts, width: number) =>
      chooseFit(fitsFor(parts), fieldAt({ width, others: 200 }, parts), RESERVE);
    // «Opus 5.5 Alto» and «Gemini 4 Neon Molto alto · Gemini 3» in the same 540 px row.
    expect(at(SHORT, 540)).toBe("effort");
    expect(at(LONG, 540)).toBe("model");
    // Wide enough, everything shows; narrow, both are the mark alone.
    expect(at(LONG, 1000)).toBe("full");
    expect(at(SHORT, 330)).toBe("icon");
    expect(at(LONG, 330)).toBe("icon");
  });

  it("has no step that would only repeat another", () => {
    expect(fitsFor(SHORT)).toEqual(["effort", "model", "icon"]);
    expect(fitsFor(LONG)).toEqual(["full", "effort", "model", "icon"]);
    expect(fitsFor({ name: "GPT-6 Astra", effort: "", account: "Lavoro" })).toEqual(["full", "model", "icon"]);
  });

  it("leaves room for the microphone that comes with the first letter", () => {
    // Empty, the microphone is hidden: the step already counts it, so typing does not change it.
    const empty = { width: 560, others: 200 },
      typing = { width: 560, others: 200 + MIC_ROOM };
    const before = chooseFit(fitsFor(LONG), fieldAt(empty, LONG), RESERVE + MIC_ROOM),
      after = chooseFit(fitsFor(LONG), fieldAt(typing, LONG), RESERVE);
    expect(before).toBe(after);
  });

  it("bounds the reserve: a missing or very long placeholder never starves the button", () => {
    expect(fieldReserve(0)).toBe(72);
    expect(fieldReserve(900)).toBe(232);
  });
});

describe("fitButton on the row", () => {
  /** A button and the field beside it: the field has what the button leaves. */
  function row(width: number, parts: ModelParts) {
    const tried: string[] = [];
    const button = { dataset: {} as Record<string, string> };
    const field = {
      getBoundingClientRect: () => {
        tried.push(button.dataset.fit!);
        return { width: width - 200 - buttonWidth(parts, button.dataset.fit as ModelFit) };
      },
    };
    return { button, field, tried };
  }
  const fit = (width: number, parts: ModelParts) => {
    const r = row(width, parts);
    const step = fitButton(r.button as unknown as HTMLElement, r.field as unknown as HTMLElement, rowSteps(fitsFor(parts), false), RESERVE);
    return { ...r, step };
  };

  it("tries from the widest down and leaves the button showing the step it chose", () => {
    const { button, tried, step } = fit(540, LONG);
    expect(step.fit).toBe("model");
    expect(button.dataset.fit).toBe("model");
    expect(tried).toEqual(["full", "effort", "model"]);
  });

  it("stops at the first step that fits", () => {
    const { tried, step } = fit(1000, LONG);
    expect(step.fit).toBe("full");
    expect(tried).toEqual(["full"]);
  });

  it("keeps the mark when nothing fits, without measuring it", () => {
    const { button, tried, step } = fit(300, LONG);
    expect(step.fit).toBe("icon");
    expect(button.dataset.fit).toBe("icon");
    expect(tried).toEqual(["full", "effort", "model"]);
  });
});

describe("the controls' own row", () => {
  // The permission's label: «Accesso completo» at 16 px, its icon and chevron; alone, its icon.
  const permissionWidth = (step: RowStep) => (step.permission === "label" ? 9 + 18 + 7 + text("Accesso completo") + 7 + 13 + 11 : 34);
  const room = (width: number, parts: ModelParts) => (step: RowStep) =>
    width - 160 - permissionWidth(step) - buttonWidth(parts, step.fit);

  it("lets the permission's label go after the account and before the effort", () => {
    expect(rowSteps(fitsFor(LONG), true)).toEqual([
      { fit: "full", permission: "label" },
      { fit: "effort", permission: "label" },
      { fit: "effort", permission: "icon" },
      { fit: "model", permission: "icon" },
      { fit: "icon", permission: "icon" },
    ]);
    // No account: the label is the first to go.
    expect(rowSteps(fitsFor(SHORT), true).slice(0, 2)).toEqual([
      { fit: "effort", permission: "label" },
      { fit: "effort", permission: "icon" },
    ]);
    // On one line the permission is always its icon.
    expect(rowSteps(fitsFor(LONG), false).every((s) => s.permission === "icon")).toBe(true);
  });

  it("never shows the permission's label once the model has lost its effort", () => {
    for (const parts of [SHORT, LONG, ACCOUNT])
      for (let width = 1100; width >= 300; width--) {
        const step = chooseStep(rowSteps(fitsFor(parts), true), room(width, parts), 8);
        if (step.fit === "model" || step.fit === "icon") expect(step.permission, `${parts.name} at ${width}`).toBe("icon");
      }
  });

  it("leaves the composer showing the permission's step it chose", () => {
    const button = { dataset: {} as Record<string, string> },
      composer = { dataset: {} as Record<string, string> };
    const spacer = {
      getBoundingClientRect: () => ({
        width: room(600, LONG)({ fit: button.dataset.fit as ModelFit, permission: composer.dataset.permission as RowStep["permission"] }),
      }),
    };
    const step = fitButton(
      button as unknown as HTMLElement,
      spacer as unknown as HTMLElement,
      rowSteps(fitsFor(LONG), true),
      8,
      composer as unknown as HTMLElement,
    );
    expect(step).toEqual({ fit: "effort", permission: "icon" });
    expect(composer.dataset.permission).toBe("icon");
    expect(button.dataset.fit).toBe("effort");
  });

  it("draws the permission's icon alone from that step, not from a fixed width", () => {
    const css = source("./permissions.css");
    expect(css).not.toMatch(/@container \(max-width: 560px\)/);
    expect(css).toMatch(/\.chat-composer\.is-expanded\[data-permission="icon"\] \.permission-mode-button > :not\(\.permission-icon\) \{\s*display: none;/);
    expect(source("./Composer.tsx")).toContain("data-permission={permissioned ? rowStep.permission : undefined}");
  });
});

describe("the floating chat narrows like the composer", () => {
  // The floating card from its 360 px minimum to its widest: + 30, ring 28 (4 px off the pill),
  // permission 32 joined, send 30, four 10 px gaps and the 10 px sides, as floating-chat.css lays it out.
  const others = 30 + 28 - 6 + 32 + 30 + 4 * 10 + 20;
  it("never drops the model: at its narrowest it is the provider's mark, with the field whole", () => {
    for (const parts of [SHORT, LONG, ACCOUNT]) {
      const steps = sweep(parts, others, RESERVE + MIC_ROOM, 760, 360);
      expect(steps.every((s) => MODEL_FITS.includes(s.fit))).toBe(true);
      expect(steps.at(-1)!.fit).toBe("icon");
      // At 360 px, the mark alone still leaves «Send follow-up» whole.
      expect(steps.at(-1)!.field).toBeGreaterThanOrEqual(PLACEHOLDER);
    }
  });

  it("has no rule left that hides the model or the ring under a width", () => {
    const css = source("./floating-chat.css");
    expect(css).not.toMatch(/model-button[^{]*\{[^}]*display:\s*none/);
    expect(css).not.toMatch(/context-usage-trigger[^{]*\{[^}]*display:\s*none/);
    // Its one row keeps the model and the ring, the ring before the model, on the row's own gap.
    expect(css).toMatch(/is-floating\.is-compact \.context-usage-trigger \{\s*order: 3;\s*\}/);
    expect(css).toMatch(/is-floating\.is-compact \.model-button \{\s*order: 4;/);
    expect(css).toMatch(/--cx-gap: 10px;[\s\S]*?gap: var\(--cx-gap\);/);
  });

  it("fits the floating composer as it fits the others", () => {
    const composer = source("./Composer.tsx");
    const call = composer.slice(composer.indexOf("useModelFit({"), composer.indexOf("useModelFit({") + 1200);
    expect(call).toMatch(/disabled: simple \|\| !!imagine,/);
    expect(call).toMatch(/frozen: !!picker,/);
    expect(call).not.toMatch(/disabled:[^\n]*floating/);
  });
});

/* --------------------------------------------------------------------------- */
const selection: ModelSelection = { provider: "claude", model: "opus-5.5", effort: "xhigh", fast: false };
const model = {
  provider: "claude",
  model: "opus-5.5",
  label: "Opus 5.5",
  description: "",
  efforts: ["high", "xhigh"],
  effort: "xhigh",
  fast: false,
  isDefault: true,
} as ModelDescriptor;
const entry = (over: Partial<ProviderEntry>): ProviderEntry => ({
  id: "claude:default",
  provider: "claude",
  name: "Claude",
  hidden: false,
  disabled: false,
  ready: true,
  ...over,
});

describe("the model button's label, colour and tooltip", () => {
  it("splits the label it always had into its parts", () => {
    const parts = modelLabelParts(selection, { ...model, accountName: "Claudio" });
    expect(parts).toEqual({ name: "Opus 5.5", effort: "Molto alto", account: "Claudio" });
    expect(compactLabel(selection, { ...model, accountName: "Claudio" })).toBe("Opus 5.5 Molto alto · Claudio");
    expect(compactLabel(selection, model)).toBe("Opus 5.5 Molto alto");
    expect(compactLabel(selection, model, true)).toBe("opus-5.5 · non disponibile");
  });

  it("draws each part apart, so a step removes it whole", () => {
    const html = renderToStaticMarkup(
      <ModelTrigger selection={selection} model={{ ...model, accountName: "Claudio" }} open={false} fit="effort" onClick={() => {}} />,
    );
    expect(html).toContain('data-fit="effort"');
    expect(html).toContain('<span class="model-name">Opus 5.5</span>');
    expect(html).toContain('<span class="model-effort">Molto alto</span>');
    expect(html).toContain('<span class="model-account">Claudio</span>');
    // No account: no empty part.
    expect(renderToStaticMarkup(<ModelTrigger selection={selection} model={model} open={false} fit="effort" onClick={() => {}} />)).not.toContain("model-account");
  });

  it("is neutral at rest and carries the account's colour for its hover", () => {
    const violet = presetById("violet")!,
      aqua = presetById("aqua")!;
    // The account's own colour, from Settings › Provider.
    const codex: ModelSelection = { provider: "codex", providerInstanceId: "codex:work", model: "gpt-6", effort: "high", fast: false };
    expect(triggerHue(codex, [entry({ id: "codex:work", provider: "codex", name: "Lavoro", preset: aqua })])).toEqual({
      "--tint-mark": aqua.mark,
      "--tint-mark-light": aqua.light.mark,
    });
    // An account with no colour of its own wears its provider's; Claude's is terracotta.
    expect(triggerHue(selection, [])).toEqual({ "--tint-mark": presetById("terracotta")!.mark, "--tint-mark-light": presetById("terracotta")!.light.mark });
    expect(triggerHue({ ...codex, providerInstanceId: undefined }, undefined)["--tint-mark" as never]).toBe(violet.mark);

    const html = renderToStaticMarkup(<ModelTrigger selection={selection} model={model} open={false} fit="full" onClick={() => {}} />);
    expect(html).toMatch(/style="--tint-mark:#c6785c;--tint-mark-light:#b0603f"/);
    // The mark itself is the neutral one: no brand colours, no tint class.
    expect(html).toContain('class="provider-mark claude"');
    expect(html).not.toMatch(/is-brand|is-tinted/);

    // The stylesheet: the mark in currentColor, the account's colour on hover, focus and while open, in both themes.
    const css = source("./runtime.css");
    expect(css).toMatch(/\.chat-composer \.model-button \.provider-mark \{[^}]*color: currentColor;/);
    expect(css).toContain(
      '.chat-composer .model-button[data-model-control]:is(:hover, :focus-visible, [aria-expanded="true"]) .provider-mark {\n  color: var(--tint-mark, currentColor);',
    );
    expect(css).toContain(
      'body.synara-light .chat-composer .model-button[data-model-control]:is(:hover, :focus-visible, [aria-expanded="true"]) .provider-mark {\n  color: var(--tint-mark-light, currentColor);',
    );
  });

  it("says everything a narrowed label leaves out, in the app's tooltip with its shortcut", () => {
    const withAccount = { ...model, accountName: "Claudio" };
    const html = renderToStaticMarkup(
      <ModelTrigger selection={{ ...selection, fast: true }} model={withAccount} open={false} fit="icon" onClick={() => {}} />,
    );
    expect(html).toContain('data-tip="Opus 5.5 · Molto alto · Speed · Claudio"');
    expect(html).toContain(`data-tip-keys="${PICKER_KEYS}"`);
    expect(html).toContain('data-tip-place="above"');
    expect(html).toContain('aria-label="Seleziona modello: Opus 5.5 · Molto alto · Speed · Claudio"');
    // One tooltip, the app's: no native title beside it.
    expect(html).not.toMatch(/ title="/);
    // The bolt is said by the label, not read twice.
    expect(html).toMatch(/<svg class="fast-indicator"[^>]*aria-hidden="true"/);
    // Without an account name the tooltip names the account's entry, or the provider.
    expect(triggerTip(modelLabelParts(selection, model), selection, [entry({ name: "Claude personale" })])).toBe("Opus 5.5 · Molto alto · Claude personale");
    expect(triggerTip(modelLabelParts(selection, model), selection)).toBe("Opus 5.5 · Molto alto · Claude");
  });

  it("keeps Immagini's button its logo alone", () => {
    const html = renderToStaticMarkup(
      <ModelTrigger selection={selection} open={false} fit="full" imagine={{ provider: "grok", modelLabel: "Grok Imagine" }} onClick={() => {}} />,
    );
    expect(html).not.toContain("model-label");
    expect(html).toContain('title="Modello: Grok Imagine"');
  });

  it("removes each part whole at its step, and the mark alone is a round control", () => {
    const css = source("./runtime.css");
    expect(css).toContain('.chat-composer .model-button[data-fit="effort"] .model-account,');
    expect(css).toContain('.chat-composer .model-button[data-fit="model"] :is(.model-effort, .model-account),');
    expect(css).toMatch(/\[data-fit="icon"\] :is\(\.model-label, \.fast-indicator, \.model-chevron\) \{\s*display: none;/);
    expect(css).toMatch(/\[data-model-control\]\[data-fit="icon"\] \{[^}]*width: 30px;/);
    // The placeholder never wraps to a broken word on one line; past the last step it fades at the edge.
    expect(css).toMatch(/is-compact textarea\.composer-input::placeholder \{\s*white-space: nowrap;\s*\}/);
    expect(css).toMatch(/is-compact textarea\.composer-input:placeholder-shown \{[^}]*mask-image: linear-gradient\(to right, #000 calc\(100% - 12px\), transparent\);/);
  });

  it("has no fixed cap left that would cut the label in the middle of a word", () => {
    // The composer's button (older bare `.model-button` rules are outweighed by these).
    for (const file of ["./design.css", "./chat-overlay.css", "./runtime.css", "./floating-chat.css", "./styles/shapes.css"])
      expect(source(file), file).not.toMatch(/\.chat-composer[^{}]*\.model-button[^{,]*\{[^}]*max-width:\s*(?:\d+px|calc)/);
    expect(source("./design.css")).toContain(".chat-composer .model-button{font-size:16px;max-width:100%;");
  });
});

describe("the context ring beside the model", () => {
  const shapes = source("./styles/shapes.css"),
    runtime = source("./runtime.css"),
    composer = source("./Composer.tsx");
  const joined = shapes.slice(shapes.indexOf("@container style(--s-run: joined)"), shapes.indexOf("/* The chosen row"));

  it("comes between the permission and the model, and the composer says it has one", () => {
    const at = (s: string) => composer.indexOf(s, composer.indexOf('<div className="composer-controls">'));
    expect(at("{permissions}")).toBeLessThan(at("<ContextUsage"));
    expect(at("<ContextUsage")).toBeLessThan(at("<ModelTrigger"));
    expect(at("<ModelTrigger")).toBeLessThan(at("{!tray && stashPill}"));
    expect(composer).toContain('${ringed ? "has-context" : ""}');
    expect(composer).toMatch(/\{ringed && \(\s*<ContextUsage/);
  });

  it("on the controls' own row is a segment of the joined pill: its height, its surface, its grooves", () => {
    // The pill's height everywhere on that row.
    expect(runtime).toMatch(/\.chat-composer\.is-expanded \.context-usage-trigger \{[^}]*height: 30px;/);
    // A segment: the run's surface, no hole on either side.
    expect(joined).toMatch(/\.chat-composer\.has-context\.is-expanded \.context-usage-trigger \{[^}]*margin-right: 0;[^}]*background: var\(--s-run-bg/);
    expect(joined).toMatch(
      /\.chat-composer\.has-permissions\.has-context\.is-expanded \.context-usage-trigger \{[^}]*margin-left: calc\(-1 \* var\(--cx-gap, 12px\)\);[^}]*border-radius: 0;[^}]*inset 1px 0 0 var\(--s-divider-color/,
    );
    // The model meets the ring as it met the permission.
    expect(joined).toMatch(
      /\.chat-composer\.is-expanded:is\(\.has-permissions, \.has-context\) \.model-button\[data-model-control\] \{[^}]*margin-left: calc\(-1 \* var\(--cx-gap, 12px\)\);[^}]*border-radius: 0 15px 15px 0;/,
    );
    // Hover is the pill's own, in both themes.
    expect(joined).toMatch(/has-context\.is-expanded \.context-usage-trigger:is\(:hover, \[aria-expanded="true"\]\) \{[^}]*--s-run-bg-hover/);
    expect(joined).toMatch(/body\.synara-light \.chat-composer\.has-context\.is-expanded \.context-usage-trigger \{/);
  });

  it("on one line stands outside the pill, 4 px from it, with no surface of its own", () => {
    const rule = runtime.match(/\.chat-composer\.is-compact \.context-usage-trigger \{[^}]*\}/)![0];
    expect(rule).toContain("margin-right: calc(4px - var(--cx-gap, 10px));");
    expect(rule).not.toContain("background");
    expect(joined).not.toMatch(/is-compact[^{]*\.context-usage-trigger/);
    // Its order on the chat's one-line row: before the model.
    expect(runtime).toMatch(/is-followup\.is-compact:not\(\.is-floating\) \.context-usage-trigger \{\s*order: 3;\s*\}/);
  });

  it("joins every segment on the row's own gap, whatever it is at this width", () => {
    expect(joined).not.toMatch(/margin-left: -1\dpx/);
    const design = source("./design.css");
    expect(design).toContain(".chat-composer{--cx-gap:12px;");
    expect(design).toContain(".chat-composer.is-compact{--cx-gap:10px;");
    expect(design).toContain("gap:0 var(--cx-gap)");
    expect(design).toContain(".chat-composer .composer-controls{height:51px;min-height:51px;display:flex;align-items:center;gap:var(--cx-gap)");
  });
});

describe("a long placeholder on one line (the new chat, floating)", () => {
  const LONG_HINT = "Plan, Build, / for skills, @ for context";
  const FABLE: ModelParts = { name: "Fable 5.2", effort: "Alto", account: "Claude 4" };
  /** The field's 18 px Inter, as measured on the page: «Plan, Build, / for skills» is ~173 px. */
  const field = (s: string) => s.length * 7;

  it("reads shorter by whole clauses, never a word cut", () => {
    expect(placeholderSteps(LONG_HINT)).toEqual([LONG_HINT, "Plan, Build, / for skills", "Plan, Build", "Plan"]);
    expect(placeholderSteps("Send follow-up")).toEqual(["Send follow-up"]);
    expect(placeholderSteps("Empty: ↵ deletes the queued message · Esc keeps it")).toEqual([
      "Empty: ↵ deletes the queued message · Esc keeps it",
      "Empty: ↵ deletes the queued message",
    ]);
    // Every reading is the start of the text, ending where a clause ends.
    for (const reading of placeholderSteps(LONG_HINT)) expect(LONG_HINT.startsWith(reading)).toBe(true);
  });

  it("keeps «Send follow-up» whole as before", () => {
    // One reading under the cap: the reserve is that reading and its breath, as fieldReserve always gave.
    expect(placeholderReserve(placeholderSteps("Send follow-up"), field)).toBe(fieldReserve(field("Send follow-up")));
    expect(placeholderReserve(placeholderSteps("Send follow-up"), () => PLACEHOLDER)).toBe(RESERVE);
  });

  it("gives the hint's last clause before the model's name, and shows the longest reading that fits", () => {
    const readings = placeholderSteps(LONG_HINT),
      reserve = placeholderReserve(readings, field);
    // The reserve is a reading's whole width: «Plan, Build, / for skills» and a breath.
    expect(reserve).toBe(Math.round(field("Plan, Build, / for skills") + 14));
    for (let width = 1100; width >= 300; width--) {
      const room = fieldAt({ width, others: 150 }, FABLE),
        fit = chooseFit(fitsFor(FABLE), room, reserve + MIC_ROOM),
        shown = placeholderFor(readings, room(fit) - 2, field);
      // Never a cut word: what shows is a whole reading that fits the field, or the shortest at the floor.
      expect(readings).toContain(shown);
      if (fit !== "icon") {
        expect(field(shown), `${shown} at ${width}`).toBeLessThanOrEqual(room(fit) - 2);
        expect(readings.indexOf(shown), `at ${width}`).toBeLessThanOrEqual(1);
      }
    }
  });

  it("is what the composer's field shows, from the full placeholder", () => {
    const composer = source("./Composer.tsx");
    expect(composer).toContain("placeholder={rowStep.placeholder}");
    expect(composer).toMatch(/placeholder: fieldPlaceholder,/);
    expect(composer).toContain(': t("composer.composer.planBuildForSkillsForContext"));');
    const enChat = JSON.parse(source("../../../packages/i18n/locales/en/chat.json"));
    expect(enChat["composer.composer.planBuildForSkillsForContext"]).toBe("Plan, Build, / for skills, @ for context");
  });
});

describe("the floating chat of a started chat on the composer surface", () => {
  const floating = source("./floating-chat.css");
  it("lays its one line out as a flex row with the ring before the model, never a second grid row", () => {
    expect(floating).toMatch(/:is\(\.fc-card, \.surface-composer \.cs-box\.is-floating\) \.chat-composer\.is-floating\.is-compact \{[^}]*display: flex;[^}]*gap: var\(--cx-gap\);/);
    for (const [part, order] of [["attachment-button", 1], ["composer-input", 2], ["context-usage-trigger", 3], ["model-button", 4], ["permission-picker", 5], ["dictation-button", 6], ["submit-button", 7]] as const)
      expect(floating, part).toMatch(new RegExp(`\\.cs-box\\.is-floating\\) \\.chat-composer\\.is-floating\\.is-compact \\.${part} \\{[^}]*order: ${order};`));
    // The stash pill joins them after the permission (stash.css), as on the chat's own line.
    expect(source("./stash.css")).toMatch(/\.chat-composer\.is-compact \.stash-pill \{\s*order: 5;/);
  });
});
