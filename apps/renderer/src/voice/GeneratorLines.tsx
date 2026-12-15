import type { ReactNode } from "react";
import { ProviderMark } from "../ModelPicker";
import { Line, Row, Select } from "../settings/controls";
import { CLEANER_NAMES } from "./voiceState";
import { modelsOf, pick, shownAccount, type GeneratorChoice, type GeneratorStatus } from "./generatorChoice";
import { useT } from "../i18n";

export type { GeneratorChoice } from "./generatorChoice";

const MARKS: Record<string, string> = { grok: "grok", claude: "claude", codex: "codex", meta: "meta" };

/** The lines' own words: English unless the page says them (Settings › Voce reads in Italian). */
export interface GeneratorWords {
  account: string;
  model: string;
  unavailable: string;
  accountGone: string;
}

/**
 * The lines that choose a one-shot generator (Settings › Voice, who cleans a dictation; Settings ›
 * Appearance, who writes a chat's title): the generator, its account when it offers more than one
 * and `accounts` is on, its model when it has more than one. The generators and their words
 * (available, why not, how it bills) are the core's (`dictation.engines`, `titles.engines`).
 * In a sheet they are its lines (`Line`); `rows` draws them as rows of a card instead, indented
 * under the switch that turns them on (Voce › Dettatura).
 */
export function GeneratorLines({
  ids,
  labels,
  generators,
  value,
  automatic,
  say,
  warn,
  accounts = false,
  rows,
  words: wordsProp,
  onChange,
}: {
  /** Each line's `data-setting`: the generator's, the account's, the model's. */
  ids: { generator: string; account: string; model: string };
  labels: { generator: string; account: string; model: string; automatic: string };
  generators: GeneratorStatus[];
  value: GeneratorChoice;
  automatic: string;
  say: string;
  warn: boolean;
  /** Titles: the account line, and every pick stores what the lines then show (`pick`). */
  accounts?: boolean;
  /** Rows of a card, not lines of a sheet: each row's own class, and the class of a sentence that warns. */
  rows?: { className?: string; warnClass?: string };
  words?: GeneratorWords;
  onChange: (choice: GeneratorChoice) => void;
}) {
  const t = useT();
  const words: GeneratorWords = wordsProp ?? {
    account: t("voice.generator.account"),
    model: t("voice.generator.model"),
    unavailable: t("voice.generator.unavailable"),
    accountGone: t("voice.generator.accountGone"),
  };
  const chosen = value.provider ? generators.find((g) => g.engine === value.provider) : undefined;
  const choices = chosen?.accounts ?? [];
  const shown = accounts ? shownAccount(chosen, value) : { id: undefined, gone: false };
  const account = shown.id;
  // A saved account that is gone has no models to offer: only the account line, saying so.
  const models = chosen && !shown.gone ? modelsOf(chosen, accounts ? account : undefined) : [];
  // One line, in the sheet's shape or the card's.
  const line = (id: string, label: string, sentence: string, control: ReactNode, tells = false) =>
    rows ? (
      <Row id={id} sub className={rows.className} title={label} description={sentence && tells && warn ? <span className={rows.warnClass}>{sentence}</span> : sentence || undefined} control={control} />
    ) : (
      <Line id={id} label={label} say={sentence} {...(tells ? { tone: warn ? ("warn" as const) : undefined, wide: true } : {})}>
        {control}
      </Line>
    );
  return (
    <>
      {line(
        ids.generator,
        labels.generator,
        say,
        <Select<string>
          label={labels.automatic}
          value={value.provider ?? "auto"}
          width={250}
          options={[
            { value: "auto", label: automatic },
            ...generators.map((g) => ({
              value: g.engine,
              label: CLEANER_NAMES[g.engine] ?? g.engine,
              glyph: <ProviderMark provider={MARKS[g.engine] ?? g.engine} />,
              ...(g.available ? {} : { hint: words.unavailable, disabled: g.engine !== value.provider }),
            })),
          ]}
          // Another generator starts on its own first account and model.
          onChange={(provider) => onChange(provider === "auto" ? {} : pick(generators.find((g) => g.engine === provider), provider, accounts))}
        />,
        true,
      )}
      {accounts &&
        chosen &&
        (choices.length > 1 || shown.gone) &&
        line(
          ids.account,
          words.account,
          labels.account,
          <Select<string>
            label={labels.account}
            value={account!}
            width={250}
            options={[
              ...(shown.gone ? [{ value: account!, label: words.accountGone, hint: words.unavailable, disabled: true }] : []),
              ...choices.map((a) => ({ value: a.id, label: a.name })),
            ]}
            // Another account: that account's own first model, written now.
            onChange={(next) => onChange(pick(chosen, value.provider!, true, next))}
          />,
        )}
      {chosen &&
        models.length > 1 &&
        line(
          ids.model,
          words.model,
          labels.model,
          <Select<string>
            label={labels.model}
            value={value.model && models.some((m) => m.id === value.model) ? value.model : models[0]!.id}
            width={250}
            options={models.map((m) => ({ value: m.id, label: m.label }))}
            onChange={(model) => onChange({ ...value, ...(accounts && account ? { account } : {}), model })}
          />,
        )}
    </>
  );
}
