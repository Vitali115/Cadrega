import { afterEach, expect, it, vi } from "vitest";
import { appearanceSchema, languagePreferenceSchema, windowAppearanceSchema } from "@cadrega/contracts";
import {
  ACTIVE_LOCALES, PLANNED_LOCALES, applyLanguagePreference, formatDate, formatNumber, formatRelativeTime,
  formatTime, getLanguagePreference, getLocale, initRuntimeLocale, intlLocale, normalizeLocaleTag,
  resetI18nForTests, resolveLocale, setLocale, subscribeLocale, t, tPlural,
} from ".";

afterEach(resetI18nForTests);

it("matches every planned language in both appearance contracts and tolerates future values", () => {
  expect(new Set(languagePreferenceSchema.options)).toEqual(new Set(["system", ...PLANNED_LOCALES.map((l) => l.code)]));
  for (const schema of [appearanceSchema, windowAppearanceSchema]) {
    expect(schema.parse({}).language).toBeUndefined();
    expect(schema.parse({ language: "unknown" }).language).toBeUndefined();
    expect(schema.parse({ language: "zh-CN" }).language).toBe("zh-CN");
  }
  expect(ACTIVE_LOCALES).toEqual(["it", "en"]);
});

it("normalizes tags and takes the first supported language, defaulting to English", () => {
  for (const { code, intl } of PLANNED_LOCALES) expect(normalizeLocaleTag(intl)).toBe(code);
  expect(["IT_it", "en-GB", "zh-Hans-CN", "pt", "no", "ru_RU.UTF-8"].map(normalizeLocaleTag)).toEqual(["it", "en", "zh-CN", "pt-BR", null, "ru"]);
  expect(resolveLocale(null, ["es", "it-IT", "en"])).toBe("it");
  expect(resolveLocale("it", ["en"])).toBe("it");
  expect(resolveLocale("fr", ["it"])).toBe("it");
  expect(resolveLocale("system", ["sv"])).toBe("en");
  expect(resolveLocale(undefined)).toBe("en");
});

it("keeps tests deterministic and distinguishes overrides from initialized system locales", () => {
  expect(getLocale()).toBe("it");
  expect(applyLanguagePreference("en")).toBe("en");
  expect(applyLanguagePreference(null)).toBe("it");
  expect(applyLanguagePreference("system", [])).toBe("en");
  expect(applyLanguagePreference(undefined)).toBe("it");
  applyLanguagePreference("it");
  initRuntimeLocale(["en-GB"]);
  expect(getLocale()).toBe("it");
  expect(applyLanguagePreference("system", ["it"])).toBe("it");
  expect(applyLanguagePreference("system")).toBe("en");
  expect(getLanguagePreference()).toBe("system");
});

it("notifies only on actual changes until unsubscribe", () => {
  const change = vi.fn();
  const off = subscribeLocale(change);
  initRuntimeLocale(["fr"]);
  setLocale("en");
  applyLanguagePreference("en");
  expect(change.mock.calls).toEqual([["en"]]);
  off();
  setLocale("it");
  expect(change).toHaveBeenCalledTimes(1);
});

it("interpolates once, preserves missing keys and handles plural count overrides", () => {
  expect(t("shell.menu.quit", { app: "{name}", name: "test" })).toBe("Esci da {name}");
  expect(t("shell.menu.quit")).toBe("Esci da {app}");
  expect(t("toString" as string)).toBe("toString");
  expect(tPlural("common.items", 1)).toBe("1 elemento");
  expect(tPlural("common.items", 1_000_000)).toBe("1000000 elementi");
  setLocale("en");
  expect(tPlural("common.items", 0, { count: "No" })).toBe("No items");
  expect(tPlural("missing" as string, 2)).toBe("missing");
});

it("formats with the live locale", () => {
  for (const locale of ACTIVE_LOCALES) {
    setLocale(locale);
    const tag = locale === "it" ? "it-IT" : "en-US";
    expect(intlLocale()).toBe(tag);
    expect(formatNumber(1234.5)).toBe(new Intl.NumberFormat(tag).format(1234.5));
    expect(formatDate(0)).toBe(new Intl.DateTimeFormat(tag).format(0));
    expect(formatTime(0)).toBe(new Intl.DateTimeFormat(tag, { hour: "2-digit", minute: "2-digit" }).format(0));
    expect(formatRelativeTime(-2, "day")).toBe(new Intl.RelativeTimeFormat(tag).format(-2, "day"));
  }
});
