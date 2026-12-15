import { useEffect, useState } from "react";
import type { OrchestraSettings } from "@cadrega/contracts";
import { Line, Segmented, Tiles } from "./controls";
import type { SizeStore } from "./OrchestraSize";
import { budgetLabel } from "../orchestraSpend";
import { QUICK_BUDGETS } from "./orchestraChanges";
import { useHolding } from "./holding";
import { t } from "../i18n";

/**
 * Two settings of Orchestra born of its first real use (14 November 2026): a budget for what
 * the chats of one tree may spend («you have 15 euros of budget»), and what a fork does with
 * the chats its chat started (a fork showed the original's chats with the diagnostic mark,
 * and none of them came along).
 */

/** The budget as the field shows it: dollars as the usage page writes them, empty for none. */
export function budgetText(dollars: number) {
  if (dollars <= 0) return "";
  return Number.isInteger(dollars) ? String(dollars) : dollars.toFixed(2);
}

/**
 * What the person typed, in dollars: «15», «15.50», «15,50», «$15»; empty is none (0). Cents at
 * most, within what the setting allows. Anything else is not a budget yet: nothing is saved.
 */
export function parseBudget(text: string): number | null {
  const plain = text.trim().replace(/^\$/, "").replace(/\s/g, "").replace(",", ".");
  if (!plain) return 0;
  if (!/^\d+(\.\d{0,2})?$/.test(plain)) return null;
  const value = Math.round(Number(plain) * 100) / 100;
  return Number.isFinite(value) && value <= 100000 ? value : null;
}

/** What the budget does, said under the row for the value in force. */
export function budgetLine(dollars: number) {
  return dollars > 0 ? t("settings.orchestra.budget.lineSet", { amount: budgetLabel(dollars) }) : t("settings.orchestra.budget.lineNone");
}

/** A quick budget's name on its chip: «$15», or «Nessuno». */
export const quickBudgetLabel = (dollars: number) => (dollars > 0 ? budgetLabel(dollars) : t("settings.orchestra.budget.none"));

/**
 * The budget of one tree, in dollars: a field with the dollar sign before it and the usual
 * amounts one press away. The field saves as the sliders do, once the typing rests a moment,
 * and shows the saved value again when it is left with something that is not an amount; a
 * chip saves at once. The chip of the amount in force is chosen; an amount of one's own
 * chooses none.
 */
export function BudgetLine({ store, settings, off }: { store: Pick<SizeStore, "update">; settings: OrchestraSettings; off: boolean }) {
  const [text, setText] = useState(() => budgetText(settings.budget));
  const [editing, setEditing] = useState(false);
  // A budget typed that is not the one saved (only a whole amount is): Settings is not closed meanwhile.
  useHolding({ kind: "budget", editing, typed: text, saved: budgetText(settings.budget) });
  // The saved value changed elsewhere (loaded, a chip, another page): shown, unless the person is typing.
  useEffect(() => {
    if (!editing) setText(budgetText(settings.budget));
  }, [settings.budget, editing]);
  const quick = (QUICK_BUDGETS as readonly number[]).includes(settings.budget) ? String(settings.budget) : null;
  return (
    <Line id="orchestra-budget" label={t("settings.orchestra.budget.label")} say={budgetLine(settings.budget)} wide>
      <label className="st-orchestra-money" data-disabled={off || undefined}>
        <span className="st-orchestra-money-sign" aria-hidden="true">
          $
        </span>
        <input
          className="st-input"
          inputMode="decimal"
          placeholder={t("settings.orchestra.budget.placeholder")}
          aria-label={t("settings.orchestra.budget.field")}
          value={text}
          disabled={off}
          onFocus={() => setEditing(true)}
          onBlur={() => {
            setEditing(false);
            setText(budgetText(settings.budget));
          }}
          onChange={(event) => {
            setText(event.target.value);
            const value = parseBudget(event.target.value);
            if (value !== null && value !== settings.budget) store.update({ budget: value }, true);
          }}
        />
      </label>
      <Tiles<string>
        kind="chip"
        label={t("settings.orchestra.budget.quick")}
        value={quick}
        options={QUICK_BUDGETS.map((dollars) => ({ value: String(dollars), label: quickBudgetLabel(dollars), disabled: off }))}
        onChange={(value) => store.update({ budget: Number(value) })}
      />
    </Line>
  );
}

export const forkChatsChoices = () =>
  [
    ["copy", t("settings.orchestra.fork.copy")],
    ["leave", t("settings.orchestra.fork.leave")],
  ] as const satisfies ReadonlyArray<readonly [OrchestraSettings["forkChats"], string]>;

/** Each way in a sentence, said beside the choice for the one chosen. */
export const forkChatsLine = (way: OrchestraSettings["forkChats"]) => t(`settings.orchestra.fork.${way}Line`);

/**
 * What a fork does with the chats its chat started, unless its menu says otherwise. Not tied
 * to Orchestra's switch: chats started before it was turned off can still be forked.
 */
export function ForkChatsLine({ store, settings }: { store: Pick<SizeStore, "update">; settings: OrchestraSettings }) {
  return (
    <Line id="orchestra-fork-chats" label={t("settings.orchestra.fork.label")} say={`${forkChatsLine(settings.forkChats)} ${t("settings.orchestra.fork.menu")}`} wide>
      <Segmented label={t("settings.orchestra.fork.choice")} value={settings.forkChats} options={forkChatsChoices()} onChange={(forkChats) => store.update({ forkChats })} />
    </Line>
  );
}

export const deliverChoices = () =>
  [
    ["auto", t("settings.orchestra.deliver.auto")],
    ["person", t("settings.orchestra.deliver.person")],
  ] as const satisfies ReadonlyArray<readonly [OrchestraSettings["deliver"], string]>;

/** Each way in a sentence, said beside the choice for the one chosen. */
export const deliverLine = (way: OrchestraSettings["deliver"]) => t(`settings.orchestra.deliver.${way}Line`);

export function DeliverLine({ store, settings, off }: { store: Pick<SizeStore, "update">; settings: OrchestraSettings; off: boolean }) {
  return (
    <Line id="orchestra-deliver" label={t("settings.orchestra.deliver.label")} say={deliverLine(settings.deliver)} wide>
      <Segmented
        label={t("settings.orchestra.deliver.choice")}
        value={settings.deliver}
        options={deliverChoices()}
        disabled={off}
        onChange={(deliver) => store.update({ deliver })}
      />
    </Line>
  );
}
