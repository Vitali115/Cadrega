/** Product order. Language names are autonyms, including in the picker. */
export const PLANNED_LOCALES = [
  { code: "en", name: "English", intl: "en-US" },
  { code: "it", name: "Italiano", intl: "it-IT" },
  { code: "es", name: "Español", intl: "es-ES" },
  { code: "zh-CN", name: "简体中文", intl: "zh-CN" },
  { code: "pt-BR", name: "Português (Brasil)", intl: "pt-BR" },
  { code: "fr", name: "Français", intl: "fr-FR" },
  { code: "de", name: "Deutsch", intl: "de-DE" },
  { code: "ja", name: "日本語", intl: "ja-JP" },
  { code: "ko", name: "한국어", intl: "ko-KR" },
  { code: "pl", name: "Polski", intl: "pl-PL" },
  { code: "ru", name: "Русский", intl: "ru-RU" },
  { code: "sv", name: "Svenska", intl: "sv-SE" },
] as const;
export type PlannedLocaleCode = (typeof PLANNED_LOCALES)[number]["code"];
export type LanguagePreference = "system" | PlannedLocaleCode;

export const ACTIVE_LOCALES = ["it", "en"] as const satisfies readonly PlannedLocaleCode[];
export type ActiveLocale = (typeof ACTIVE_LOCALES)[number];
export function isActiveLocale(code: string | null | undefined): code is ActiveLocale {
  return ACTIVE_LOCALES.some((active) => active === code);
}

export function normalizeLocaleTag(tag: string): PlannedLocaleCode | null {
  const language = tag.trim().toLowerCase().split(/[-_.]/, 1)[0];
  return PLANNED_LOCALES.find(({ code }) => code.split("-")[0] === language)?.code ?? null;
}

export function resolveLocale(pref: string | null | undefined, systemLocales: readonly string[] = []): ActiveLocale {
  if (isActiveLocale(pref)) return pref;
  for (const tag of systemLocales) {
    const code = normalizeLocaleTag(tag);
    if (isActiveLocale(code)) return code;
  }
  return "en";
}
