import { isActiveLocale, PLANNED_LOCALES, resolveLocale, type ActiveLocale, type LanguagePreference } from "./locales";
import itCommon from "../locales/it/common.json";
import itShell from "../locales/it/shell.json";
import itSettings from "../locales/it/settings.json";
import itBotsVoice from "../locales/it/bots_voice.json";
import itChat from "../locales/it/chat.json";
import itWorkspace from "../locales/it/workspace.json";
import itDesktop from "../locales/it/desktop.json";
import enCommon from "../locales/en/common.json";
import enShell from "../locales/en/shell.json";
import enSettings from "../locales/en/settings.json";
import enBotsVoice from "../locales/en/bots_voice.json";
import enChat from "../locales/en/chat.json";
import enWorkspace from "../locales/en/workspace.json";
import enDesktop from "../locales/en/desktop.json";

export * from "./locales";

const it = { ...itCommon, ...itShell, ...itSettings, ...itBotsVoice, ...itChat, ...itWorkspace, ...itDesktop };
const en = { ...enCommon, ...enShell, ...enSettings, ...enBotsVoice, ...enChat, ...enWorkspace, ...enDesktop };
export type TranslationKey = keyof typeof it;
type PluralBase<K> = K extends `${infer Key}.other` ? Key : never;
export type PluralKey = PluralBase<TranslationKey>;
export type TranslationVars = Readonly<Record<string, string | number | bigint>>;
const catalogs: Record<ActiveLocale, Record<TranslationKey, string>> = { it, en };

// Unit tests and library consumers start deterministically, regardless of the host.
let current: ActiveLocale = "it";
let preference: LanguagePreference = "system";
let runtimeInitialized = false;
let storedSystemLocales: readonly string[] = [];
const listeners = new Set<(locale: ActiveLocale) => void>();

export const getLocale = () => current;
export const getLanguagePreference = () => preference;
export function subscribeLocale(listener: (locale: ActiveLocale) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setLocale(locale: ActiveLocale): ActiveLocale {
  if (locale !== current) {
    current = locale;
    for (const listener of listeners) listener(locale);
  }
  return current;
}
export function initRuntimeLocale(systemLocales: readonly string[] = []): ActiveLocale {
  storedSystemLocales = [...systemLocales];
  runtimeInitialized = true;
  return applyLanguagePreference(preference);
}
export function applyLanguagePreference(pref: string | undefined | null, overrideSystemLocales?: readonly string[]): ActiveLocale {
  preference = PLANNED_LOCALES.find(({ code }) => code === pref)?.code ?? "system";
  if (isActiveLocale(preference)) return setLocale(preference);
  return setLocale(runtimeInitialized || overrideSystemLocales !== undefined
    ? resolveLocale(preference, overrideSystemLocales ?? storedSystemLocales)
    : "it");
}
export function resetI18nForTests() {
  current = "it";
  preference = "system";
  runtimeInitialized = false;
  storedSystemLocales = [];
  listeners.clear();
}

function lookup(key: string): string | undefined {
  for (const catalog of [catalogs[current], catalogs.en, catalogs.it]) {
    if (Object.hasOwn(catalog, key)) return catalog[key as TranslationKey];
  }
}
function interpolate(template: string, vars?: TranslationVars) {
  return vars ? template.replace(/\{(\w+)\}/g, (original, name) =>
    Object.hasOwn(vars, name) ? String(vars[name]) : original) : template;
}
// Check literals against the catalog and still allow keys built at runtime.
type Computed<K extends string> = K & (string extends K ? unknown : never);
export function t(key: TranslationKey, vars?: TranslationVars): string;
export function t<K extends string>(key: Computed<K>, vars?: TranslationVars): string;
export function t(key: string, vars?: TranslationVars) {
  return interpolate(lookup(key) ?? key, vars);
}
const pluralRules = new Map<ActiveLocale, Intl.PluralRules>();
export function tPlural(key: PluralKey, count: number, vars?: TranslationVars): string;
export function tPlural<K extends string>(key: Computed<K>, count: number, vars?: TranslationVars): string;
export function tPlural(key: string, count: number, vars?: TranslationVars) {
  let rules = pluralRules.get(current);
  if (!rules) {
    rules = new Intl.PluralRules(intlLocale());
    pluralRules.set(current, rules);
  }
  const category = rules.select(count);
  const template = lookup(`${key}.${category}`) ?? lookup(`${key}.other`) ?? key;
  return interpolate(template, { count, ...vars });
}

export function intlLocale(locale: ActiveLocale = current): string {
  return PLANNED_LOCALES.find(({ code }) => code === locale)!.intl;
}
export function formatNumber(value: number | bigint, options?: Intl.NumberFormatOptions) {
  return new Intl.NumberFormat(intlLocale(), options).format(value);
}
export function formatDate(value: Date | number, options?: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(intlLocale(), options).format(value);
}
export function formatTime(value: Date | number, options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" }) {
  return formatDate(value, options);
}
export function formatRelativeTime(value: number, unit: Intl.RelativeTimeFormatUnit, options?: Intl.RelativeTimeFormatOptions) {
  return new Intl.RelativeTimeFormat(intlLocale(), options).format(value, unit);
}
