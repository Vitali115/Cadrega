import { TITLE_ACCOUNT_GONE, TITLE_WRITER_NAMES, titleWriterUnavailable, type TitleEngines, type TitleWriterChoice } from "@cadrega/contracts";
import { t } from "../i18n";

/** «Automatico» in one sentence: what it picks, and what it never does. In the language in use, when asked. */
export const automaticTitles = () => t("settings.titles.writer.automaticSay");

/** What the line under «Titles by» says: the chosen generator's cost or why it cannot run, or «Automatico». */
export function titleWriterSay(choice: TitleWriterChoice | undefined, engines: TitleEngines | null): { say: string; warn: boolean } {
  if (!choice?.provider) return { say: automaticTitles(), warn: false };
  if (!engines) return { say: t("settings.titles.writer.checking"), warn: false };
  const chosen = engines.generators.find((g) => g.engine === choice.provider);
  if (!chosen) return { say: t("settings.titles.writer.notConfigured"), warn: true };
  // The account saved is gone: said in the core's own words, never another account in its place.
  if (choice.account && chosen.accounts && !chosen.accounts.some((a) => a.id === choice.account))
    return { say: titleWriterUnavailable(TITLE_WRITER_NAMES[choice.provider] ?? choice.provider, TITLE_ACCOUNT_GONE), warn: true };
  if (!chosen.available) return { say: t("settings.titles.writer.unavailable", { reason: chosen.reason ?? t("settings.titles.writer.notAvailable") }), warn: true };
  return { say: `${chosen.note ?? ""} ${t("settings.titles.writer.sends")}`.trim(), warn: false };
}
