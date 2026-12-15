import type { LanguagePreference } from "@cadrega/contracts";
import { ACTIVE_LOCALES, PLANNED_LOCALES, isActiveLocale, useT } from "../i18n";
import type { AppearanceStore } from "../appearance";
import { useCell } from "../ui";
import { Row, Select } from "./controls";

export function LanguageRow({ store }: { store: AppearanceStore }) {
  const { language } = useCell(store.state);
  const t = useT();
  const label = t("settings.appearance.language.label");
  return (
    <Row
      id="interface-language"
      title={label}
      description={t("settings.appearance.language.description")}
      control={
        <Select<LanguagePreference>
          label={label}
          value={isActiveLocale(language) ? language : "system"}
          width={220}
          options={[
            { value: "system", label: t("common.language.system") },
            ...ACTIVE_LOCALES.map((value) => ({ value, label: PLANNED_LOCALES.find(({ code }) => code === value)!.name })),
          ]}
          onChange={(language) => store.update({ language })}
        />
      }
    />
  );
}
