// Settings follows the language live: the sidebar, the tabs, the search and the shared controls say
// it in the language of the moment, without anything being built again (sections.ts `said`).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { resetI18nForTests, setLocale } from "@cadrega/i18n";
import { Select } from "./controls";
import { MODAL_SECTIONS, SEARCH, SECTIONS, modalSection, searchSettings } from "./sections";

afterEach(() => resetI18nForTests());

it("names the sections, their tabs and views in Italian, then in English as soon as the language changes", () => {
  expect(MODAL_SECTIONS.map((s) => s.label)).toEqual([
    "Aspetto", "Voce", "Gesti e Panoramica", "Notifiche", "Chat e memoria", "Bot", "Provider e modelli", "Orchestra", "Connect e App", "Computer e dispositivi",
  ]);
  expect(modalSection("appearance").tabs.map((t) => t.label)).toEqual(["Tema", "Stile", "Interfaccia"]);
  expect(modalSection("history").views[0]!.label).toBe("Importa chat");
  setLocale("en");
  expect(MODAL_SECTIONS.map((s) => s.label)).toEqual([
    "Appearance", "Voice", "Gestures and Overview", "Notifications", "Chats and memory", "Bots", "Providers and models", "Orchestra", "Connect and Apps", "Computers and devices",
  ]);
  expect(modalSection("appearance").tabs.map((t) => t.label)).toEqual(["Theme", "Style", "Interface"]);
  expect(modalSection("moveset").tabs.map((t) => t.label)).toEqual(["Gestures", "Overview"]);
  expect(modalSection("history").views[0]!.label).toBe("Import chats");
  expect(modalSection("connect-apps").views[0]!.label).toBe("Wallet");
  // The shape stays: a spread copies the name said now.
  expect({ ...modalSection("computer") }.label).toBe("Computers and devices");
  expect(SECTIONS.find((s) => s.id === "styles")!.label).toBe("Styles");
  setLocale("it");
  expect(modalSection("computer").label).toBe("Computer e dispositivi");
});

it("titles every search row in the language of the moment, the categories of Notifiche included", () => {
  const title = (id: string) => SEARCH.find((e) => e.id === id)!.title;
  expect(title("panoramica-quality")).toBe("Qualità della Panoramica");
  const ask = SEARCH.find((e) => e.id.endsWith("ask") && e.section === "notifications")!;
  expect(ask.title).toBe("Domande e approvazioni");
  setLocale("en");
  expect(ask.title).not.toBe("Domande e approvazioni");
  expect(ask.title).not.toMatch(/^settings\./);
  expect(title("panoramica-quality")).toBe("Overview quality");
  expect(title("interface-language")).toBe("Language");
  // Both titles of the one row that has two.
  expect(SEARCH.filter((e) => e.id === "across-chats").map((e) => e.title)).toEqual(["Agents can read your other chats", "Attach a chat to a message"]);
  for (const entry of SEARCH) expect(entry.title, entry.id).not.toMatch(/^settings\./);
});

it("finds a row by its Italian or English words in either language, and says where it is in the language of the moment", () => {
  for (const locale of ["it", "en"] as const) {
    setLocale(locale);
    for (const query of ["lingua", "language"]) expect(searchSettings(query).map((h) => h.row), `${locale}: ${query}`).toContain("interface-language");
    for (const query of ["notifiche", "notifications"]) expect(searchSettings(query)[0]!.kind, `${locale}: ${query}`).toBe("section");
  }
  setLocale("it");
  expect(searchSettings("lingua").find((h) => h.row === "interface-language")!.where).toBe("Aspetto › Interfaccia");
  expect(searchSettings("aspetto")[0]).toMatchObject({ kind: "section", title: "Aspetto", where: "Sezione" });
  setLocale("en");
  expect(searchSettings("lingua").find((h) => h.row === "interface-language")).toMatchObject({ title: "Language", where: "Appearance › Interface" });
  expect(searchSettings("appearance")[0]).toMatchObject({ kind: "section", title: "Appearance", where: "Section" });
});

it("gives a Select without a value its placeholder in the language of the moment", () => {
  const select = () => renderToStaticMarkup(createElement(Select<string>, { value: null, options: [], onChange() {}, label: "x" }));
  expect(select()).toContain("Scegli");
  setLocale("en");
  expect(select()).toContain("Choose");
});
