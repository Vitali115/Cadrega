import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * How much of the composer's model button shows, in the order its parts give way
 * when the row narrows: the account first, then the effort, then the model's
 * name, down to the provider's mark alone. A part leaves whole: no word is ever
 * cut in the middle («Opus 5.5 Molto a…»), and the field keeps the room to show
 * its placeholder whole («Send follow-up», never «Sen»). On the controls' own row
 * the permission's label is one more part, the second to go (`rowSteps`). A long
 * placeholder gives up whole clauses from its end (`placeholderSteps`), never letters.
 *
 * The step is found by trying them on the real row, from the widest down, and
 * reading the room the field (or, on the expanded row, the spacer) has at each:
 * names and efforts differ in length («Opus 5.5» and «Gemini 4 Neon», «Alto» and
 * «Molto alto»), so a fixed breakpoint would cut one too soon and the other too
 * late. The tries happen before paint, in the layout pass, so nothing flickers;
 * the answer depends only on the row's width and the other controls, never on
 * the step shown, so it cannot loop.
 */
export type ModelFit = "full" | "effort" | "model" | "icon";
export const MODEL_FITS: readonly ModelFit[] = ["full", "effort", "model", "icon"];

export interface ModelParts {
  /** The model as its row reads it: «Opus 5.5», «GPT-6 Astra». */
  name: string;
  /** The thinking effort: «Alto», «Molto alto». */
  effort: string;
  /** The account the model runs on, when the person has named one: «Claudio», «Gemini 3». */
  account?: string;
}

/** The steps that differ for these parts: no account means the first two are one. */
export function fitsFor(parts: ModelParts): ModelFit[] {
  return MODEL_FITS.filter(
    (fit) => !(fit === "full" && !parts.account) && !(fit === "effort" && !parts.effort),
  );
}

/**
 * The widest step that leaves the field `reserve` pixels: `room` puts a step on
 * the row and says what the field has then. The mark alone is the floor: it is
 * kept even when the row has less than the reserve.
 */
export function chooseFit(
  fits: readonly ModelFit[],
  room: (fit: ModelFit) => number,
  reserve: number,
): ModelFit {
  for (const fit of fits) if (fit === "icon" || room(fit) >= reserve) return fit;
  return "icon";
}

/**
 * On the controls' own row the permission's label («Accesso completo») shares the
 * room: it goes right after the account, before the effort, and the permission
 * keeps its icon and colour, as it has on one line. A step of the row is the
 * model's step and whether the permission still shows its label.
 */
export type PermissionFit = "label" | "icon";
export interface RowStep {
  fit: ModelFit;
  permission: PermissionFit;
}
export function rowSteps(fits: readonly ModelFit[], labelled: boolean): RowStep[] {
  if (!labelled) return fits.map((fit) => ({ fit, permission: "icon" }));
  const steps: RowStep[] = [];
  for (const fit of fits) {
    if (fit === "full") steps.push({ fit, permission: "label" });
    else if (!steps.some((s) => s.fit !== "full")) steps.push({ fit, permission: "label" }, { fit, permission: "icon" });
    else steps.push({ fit, permission: "icon" });
  }
  return steps;
}
/** The widest step of the row that leaves `reserve`; the last one is the floor. */
export function chooseStep(steps: readonly RowStep[], room: (step: RowStep) => number, reserve: number): RowStep {
  for (const [i, step] of steps.entries()) if (i === steps.length - 1 || room(step) >= reserve) return step;
  return steps.at(-1)!;
}

/** The room the field must keep: its placeholder whole and a breath after it, within bounds. */
export function fieldReserve(placeholderWidth: number, { breath = 14, floor = 72, cap = 232 } = {}) {
  return Math.round(Math.min(cap, Math.max(floor, placeholderWidth + breath)));
}

/**
 * The placeholder's readings, longest first: its clauses dropped from the end, never a
 * word cut. «Plan, Build, / for skills, @ for context» reads «Plan, Build, / for skills»,
 * then «Plan, Build», then «Plan»; «Send follow-up» has one reading.
 */
export function placeholderSteps(text: string): string[] {
  const cuts = [...text.matchAll(/,\s+|\s+·\s+/g)].map((m) => m.index!);
  return [text, ...cuts.reverse().map((at) => text.slice(0, at))];
}
/** The longest reading that fits `room`; the shortest when none does (it then fades at the edge). */
export function placeholderFor(steps: readonly string[], room: number, width: (text: string) => number) {
  return steps.find((text) => width(text) <= room) ?? steps.at(-1)!;
}
/**
 * What the field keeps for its placeholder: the longest reading that fits under the cap,
 * and a breath. A long hint gives up its last clauses before the model gives up its name.
 */
export function placeholderReserve(
  steps: readonly string[],
  width: (text: string) => number,
  bounds: { breath?: number; floor?: number; cap?: number } = {},
) {
  const { breath = 14, cap = 232 } = bounds;
  const reading = steps.find((text) => width(text) + breath <= cap) ?? steps.at(-1)!;
  return fieldReserve(width(reading), bounds);
}

/** The microphone that comes with the first letter: kept free, so typing never changes the step. */
export const MIC_ROOM = 32;
/** On the expanded row, the least gap between the left group and the microphone and send. */
export const ROW_BREATH = 8;

let ruler: CanvasRenderingContext2D | null | undefined;
function textWidth(text: string, font: string) {
  ruler ??= typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!ruler || !text) return 0;
  ruler.font = font;
  return ruler.measureText(text).width;
}

/**
 * Tries the steps on the row and returns the one that fits; the row is left
 * showing it. `elastic` is what gives way to the button: the field on one line,
 * the spacer when the controls have a row of their own. The permission's step
 * is the composer's `data-permission`.
 */
export function fitButton(
  button: HTMLElement,
  elastic: HTMLElement,
  steps: readonly RowStep[],
  reserve: number,
  row?: HTMLElement,
): RowStep {
  const put = (step: RowStep) => {
    button.dataset.fit = step.fit;
    if (row) row.dataset.permission = step.permission;
  };
  const step = chooseStep(
    steps,
    (step) => {
      put(step);
      return elastic.getBoundingClientRect().width;
    },
    reserve,
  );
  put(step);
  return step;
}

/**
 * Keeps the model button at the widest step that leaves the field its room.
 * `key` changes whenever what the row holds changes (the label, the row's
 * layout, the controls that come and go); the composer's own resizes are
 * followed with an observer.
 */
export function useModelFit({
  composer,
  button,
  parts,
  placeholder,
  expanded,
  permission,
  micMayAppear,
  disabled,
  frozen,
  key,
}: {
  composer: RefObject<HTMLElement | null>;
  button: RefObject<HTMLElement | null>;
  parts: ModelParts;
  /** The field's placeholder in full: on one line it shows its longest reading that fits. */
  placeholder: string;
  expanded: boolean;
  /** The composer has the permission's control (its label shows only on the controls' own row). */
  permission: boolean;
  /** The microphone is hidden now and comes with the first letter. */
  micMayAppear: boolean;
  /** No steps at all (Immagini's button is its logo alone): the placeholder is shown whole. */
  disabled?: boolean;
  /** The picker is open: everything stays as it is, so its anchor does not move. */
  frozen?: boolean;
  key: string;
}): RowStep & { placeholder: string } {
  const labelled = expanded && permission;
  const [step, setStep] = useState<RowStep & { placeholder: string }>(() => ({ ...rowSteps(fitsFor(parts), labelled)[0]!, placeholder }));
  const fits = fitsFor(parts).join(" ");
  useLayoutEffect(() => {
    const row = composer.current,
      el = button.current;
    if (!row || !el || disabled || frozen) return;
    const steps = rowSteps(fits.split(" ") as ModelFit[], labelled),
      readings = placeholderSteps(placeholder);
    const run = () => {
      // A composer out of the layout (a parked footer, a hidden tab) has no room to read.
      if (!row.isConnected || !row.getBoundingClientRect().width) return;
      const elastic = expanded
        ? row.querySelector<HTMLElement>(".composer-controls > .control-spacer")
        : row.querySelector<HTMLElement>("textarea.composer-input");
      if (!elastic) return;
      let reserve = ROW_BREATH,
        shown = placeholder;
      const field = expanded ? null : (elastic as HTMLTextAreaElement);
      const style = field && getComputedStyle(field),
        width = (text: string) => (style ? textWidth(text, `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`) : 0);
      if (field) reserve = placeholderReserve(readings, width);
      if (micMayAppear) reserve += MIC_ROOM;
      const next = fitButton(el, elastic, steps, reserve, row);
      own = el.getBoundingClientRect().width;
      // On one line the placeholder is its longest reading the field holds (a hair of room
      // for the caret); on the controls' own row the field is the composer's width and wraps.
      if (field) shown = placeholderFor(readings, field.clientWidth - 2, width);
      setStep((now) =>
        now.fit === next.fit && now.permission === next.permission && now.placeholder === shown ? now : { ...next, placeholder: shown },
      );
    };
    /** The button's width as the last fit left it. */
    let own = 0,
      frame = 0;
    run();
    let width = row.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const now = row.getBoundingClientRect().width;
      // The row's width moves its room (a field growing taller does not): fitted at once,
      // before paint. What changes deeper in it is delivered after this, and is ours.
      if (now !== width) {
        width = now;
        cancelAnimationFrame(frame);
        run();
        return;
      }
      // The button changed width by itself: its type changed size (a media query of the
      // window, the app's font) while the row kept its width, as a floating chat's card does.
      // Fitted on the next frame, so the fit never resizes what is being observed.
      if (Math.abs(el.getBoundingClientRect().width - own) < 0.5) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(run);
    });
    observer.observe(row);
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [composer, button, fits, placeholder, expanded, labelled, micMayAppear, disabled, frozen, key]);
  // Off, or before the fit has read a new placeholder (it does before paint), the placeholder is whole.
  const current = disabled || !placeholderSteps(placeholder).includes(step.placeholder) ? placeholder : step.placeholder;
  return { ...step, placeholder: current };
}
