import { useMemo, useSyncExternalStore } from "react";
import { getLocale, subscribeLocale, t, type TranslationVars } from "@cadrega/i18n";
export * from "@cadrega/i18n";

export function useLocale() {
  return useSyncExternalStore(subscribeLocale, getLocale, getLocale);
}

/** A stable translator until the language changes, including in memo dependencies. */
export function useT(): typeof t {
  const locale = useLocale();
  return useMemo(() => (key: string, vars?: TranslationVars) => t(key, vars), [locale]);
}
