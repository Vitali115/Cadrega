import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n";
import { SEARCH, WELCOME_ROW, searchSettings, settingsRoute } from "./sections";
import { onboardingOpener, setOnboardingOpener } from "../onboarding/onboardingOpener";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

/**
 * «Benvenuto» again, from Settings: the search finds it in both languages and opens it at once, the
 * sidebar has its button, and both ask whoever shows the welcome here, after Settings has made way.
 * Provider e modelli has no row for it any more: one thing, said once.
 */
describe("the welcome, reopened from Settings", () => {
  it("is found by the search in Italian and in English, as the thing it opens", () => {
    expect(WELCOME_ROW).toBe("reopen-onboarding");
    const entry = SEARCH.find((e) => e.id === WELCOME_ROW);
    // Where nobody can show a welcome the result still goes somewhere: Provider › Account.
    expect(entry).toMatchObject({ section: "providers", at: { section: "providers", tab: "account" } });
    for (const words of ["benvenuto", "configurazione iniziale", "primo avvio", "onboarding", "welcome", "first run", "initial setup", "guida"]) {
      expect(searchSettings(words).map((hit) => hit.row), words).toContain("reopen-onboarding");
    }
    // Under its title the result says what it does, not a page it would go to.
    expect(searchSettings("configurazione iniziale")[0]).toMatchObject({ kind: "row", row: "reopen-onboarding", title: "Configurazione iniziale", where: "Apre il benvenuto" });
    setLocale("en");
    try {
      expect(searchSettings("initial setup")[0]).toMatchObject({ row: "reopen-onboarding", title: "Initial setup", where: "Opens the welcome" });
    } finally {
      setLocale("it");
    }
    // What follows «providers/» in an address is an account: the picker's «Versioni» is said by its tab.
    expect(settingsRoute("providers/versioni")).toEqual({ section: "providers", tab: "versioni" });
  });

  it("opens straight from its search result: Settings makes way, then the welcome is asked for", () => {
    const shell = read("./Settings.tsx");
    const open = shell.slice(shell.indexOf("const openHit = "), shell.indexOf("const stepSection = "));
    // Pressed or chosen with Return (never while only walking the results with the arrows), and only
    // where a welcome can be shown: Settings closes first, the welcome opens as something asked for
    // (it closes freely), and nothing in the modal is navigated to.
    expect(open).toMatch(/if \(!keep && hit\.row === WELCOME_ROW && welcome\) \{\s*onClose\(\);\s*welcome\(\{ manual: true \}\);\s*return;\s*\}/);
    expect(open.indexOf("hit.row === WELCOME_ROW")).toBeLessThan(open.indexOf("go({"));
    // Both ways of choosing a result go through it.
    expect(shell).toMatch(/if \(hit\) openHit\(hit\);/);
    expect(shell).toContain("onClick={() => openHit(hit)}");
  });

  it("has no row on Provider e modelli any more", () => {
    const page = read("../ProviderSettings.tsx");
    for (const gone of ["reopen-onboarding", "onboardingOpener", "settings.providers.welcome", "welcome("]) expect(page, gone).not.toContain(gone);
    const words = JSON.parse(read("../../../../packages/i18n/locales/it/settings.json")) as Record<string, string>;
    expect(Object.keys(words).filter((key) => key.startsWith("settings.providers.welcome."))).toEqual([]);
    // The sidebar's button and the search's title keep their words.
    expect(words["settings.shell.welcome.label"]).toBe("Benvenuto");
    expect(words["settings.search.reopen-onboarding"]).toBe("Configurazione iniziale");
  });

  it("has its button under the sections of the sidebar, a rail's icon when the modal is narrow", () => {
    const shell = read("./Settings.tsx");
    const at = shell.indexOf('className="st-side-welcome"');
    expect(at).toBeGreaterThan(shell.indexOf('<nav ref={nav} className="st-nav"'));
    expect(at).toBeLessThan(shell.indexOf('className="st-side-foot"'));
    const button = shell.slice(at, shell.indexOf('className="st-side-foot"'));
    expect(button).toContain('className="st-nav-item"');
    expect(button).toContain('aria-label={t("settings.shell.welcome.label")}');
    expect(button).toContain("data-tip");
    expect(button).toContain("title:");
    expect(button.indexOf("onClose()")).toBeLessThan(button.indexOf("welcome({ manual: true })"));
    // Not while searching (the results have the sidebar), nor where nobody can show the welcome.
    expect(shell).toContain("{welcome && !query && (");
    const css = read("./settings.css");
    expect(css).toContain(".st-side-welcome {");
    // In the rail the button is an icon like the sections: their rule hides every item's words.
    expect(css).toMatch(/\.st-side:not\(\.is-searching\) \.st-nav-item > span,/);
  });

  it("is opened by the host: the app's own sheet, or the native shell's layer after Settings has closed", () => {
    const app = read("../App.tsx");
    expect(app).toMatch(/setOnboardingOpener\(\(options\) => \{\s*setCatalog\(false\);/);
    expect(app).toContain('method: "onboarding.status"');
    expect(app).toContain("status?.shouldShow");
    const main = read("../main.tsx");
    const opener = main.slice(main.indexOf("setOnboardingOpener("));
    expect(opener.indexOf('action: "settings.close"')).toBeGreaterThan(-1);
    expect(opener.indexOf('action: "settings.close"')).toBeLessThan(opener.indexOf('action: "overlay.open", kind: "onboarding"'));
    expect(opener).toContain("manual: options?.manual ?? true");
    const overlay = read("../surfaces/OverlaySurface.tsx");
    expect(overlay).toContain('shown?.kind === "onboarding"');
    expect(overlay).toContain("manual={!!shown.args?.manual}");
    expect(overlay).toContain("initialProvider={shown.args?.provider}");
    // The welcome does everything from its own rows: neither host hands it a way to Settings.
    expect(app).not.toContain("onOpenSettings");
    expect(overlay).not.toContain("onOpenSettings");
    expect(read("../onboarding/OnboardingSheet.tsx")).not.toMatch(/onOpenSettings|toSettings|inSettings/);
  });

  it("asks the opener of the moment, and nobody once it is gone", () => {
    const open = vi.fn();
    const clear = setOnboardingOpener(open);
    onboardingOpener()?.({ manual: true });
    expect(open).toHaveBeenCalledWith({ manual: true });
    clear();
    expect(onboardingOpener()).toBeUndefined();
  });
});
