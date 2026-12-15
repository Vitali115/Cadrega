import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import type { LanguagePreference } from "@cadrega/contracts";
import { getLocale, initRuntimeLocale, resetI18nForTests } from "@cadrega/i18n";
import { AppearanceStore } from "../appearance";
import { LanguageRow } from "./LanguageRow";
import type { Select } from "./controls";
import { searchPlace } from "./sections";

vi.mock("../chromeTheme", () => ({ applyChromeThemes() {} }));
// Capture the same menu callback that a pointer selection invokes, rendering the real button.
let select: ComponentProps<typeof Select<LanguagePreference>>;
vi.mock("./controls", async (load) => {
  const controls = await load<typeof import("./controls")>();
  return { ...controls, Select: (props: typeof select) => {
    select = props;
    return createElement(controls.Select<LanguagePreference>, props);
  } };
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetI18nForTests();
});

it("renders and saves the language from Appearance › Interface, updating the page immediately", async () => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", {
    body: { style: { setProperty() {} }, classList: { toggle() {} }, dataset: {} },
    documentElement: { style: {}, classList: { add() {} } },
  });
  const request = vi.fn(async () => {});
  const store = new AppearanceStore({ request, pushes: new Set(), transport: { clientId: "settings" } } as never);
  const render = () => renderToStaticMarkup(createElement(LanguageRow, { store }));
  initRuntimeLocale(["it-IT"]);
  expect(searchPlace("appearance", "interface-language")).toEqual({ section: "appearance", tab: "interfaccia" });
  expect(render()).toContain("Automatica (sistema)");
  expect(select.label).toBe("Lingua");
  expect(select.options.map(({ value, label }) => [value, label])).toEqual([
    ["system", "Automatica (sistema)"], ["it", "Italiano"], ["en", "English"],
  ]);
  select.onChange("en");
  expect(getLocale()).toBe("en");
  expect(document.documentElement.lang).toBe("en");
  expect(render()).toContain('aria-label="Language"');
  expect(select.options[0].label).toBe("System (automatic)");
  expect(select.value).toBe("en");
  await Promise.resolve();
  expect(request).toHaveBeenCalledWith({ method: "appearance.save", clientId: "settings", appearance: expect.objectContaining({ language: "en" }) });
  select.onChange("system");
  expect(getLocale()).toBe("it");
});
