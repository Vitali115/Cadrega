import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { ModelSelection } from "@cadrega/contracts";
import { OUTDATED, version } from "./onboardingFixtures";

vi.hoisted(() => {
  const media = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  (globalThis as any).matchMedia = media;
  (globalThis as any).window = { matchMedia: media, addEventListener() {}, removeEventListener() {} };
  (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  (globalThis as any).location = { search: "", hash: "" };
});
vi.mock("@numeric-text/react", () => ({ default: () => null }));

const { CliHintRows, cliBehind, cliHints, modelLabelParts, needsReconnect, placeholder } = await import("../ModelPicker");
const { entryName, providerName } = await import("../settings/cliParts");
const { ModelTrigger } = await import("../ModelTrigger");

const codex = OUTDATED.versions[0]!;
const rows = (hints: ReturnType<typeof cliHints>, error?: string) => renderToStaticMarkup(createElement(CliHintRows, { hints, error, onAct: () => {} }));

describe("the picker's row for a command that is behind (.mp-cli)", () => {
  it("says nothing of a command that is current, not installed, or only Cadrega's stand-in", () => {
    expect(cliHints([])).toEqual([]);
    // Up to date, and never updated from here: no row.
    expect(cliHints([version("codex", "Codex", { installed: "0.178.0", latest: "0.178.0" })], new Set())).toEqual([]);
    // Not installed: «newer» of a command that is not there is nothing the picker can act on.
    expect(cliHints([version("grok", "Grok", { latest: "0.9.6", newer: true })], new Set())).toEqual([]);
    expect(rows([])).toBe("");
  });

  it("updates in place when the core can, and names both versions", () => {
    const hints = cliHints(OUTDATED.versions, new Set());
    // One row: Codex. Claude Code and OpenCode are current, the others are not installed.
    expect(hints.map((h) => [h.version.provider, h.kind])).toEqual([["codex", "update"]]);
    const html = rows(hints);
    expect(html).toContain('class="mp-cli"');
    expect(html).toContain('data-cli="codex"');
    expect(html).toContain('data-kind="update"');
    expect(html).toContain("<button");
    // «0.158.0» is said short, the latest whole: «0.158 → 0.178.0».
    expect(html).toContain("0.158 → 0.178.0");
    expect(html).toContain("Aggiorna per gli ultimi modelli");
  });

  it("offers the newer copy found on this computer when the command cannot be updated in place", () => {
    const stuck = { ...codex, canUpdate: false };
    const [hint] = cliHints([stuck], new Set());
    expect(hint).toMatchObject({ kind: "copy", path: "/Applications/Codex.app/Contents/Resources/codex" });
    const html = rows([hint!]);
    expect(html).toContain('data-kind="copy"');
    expect(html).toContain("Usa la copia più recente su questo");
    // Only the version in use: the copy's own is said in Settings and in the welcome.
    expect(html).not.toContain("→");
    // A provider whose command Cadrega cannot be pointed at never gets «copy», whatever the core lists.
    const claude = version("claude", "Claude Code", { installed: "2.4.0", latest: "2.4.1", newer: true, via: "cadrega", alternateBinaries: [{ path: "/x/claude", version: "2.4.1", source: "npm", newer: true }] });
    expect(cliHints([claude], new Set())[0]!.kind).toBe("manual");
  });

  it("sends to Settings › Provider › Versioni what only the person can update", () => {
    const self = version("grok", "Grok", { installed: "0.9.1", latest: "0.9.6", newer: true, via: "self", binaryPath: "/Users/me/.grok/bin/grok" });
    const [hint] = cliHints([self], new Set());
    expect(hint!.kind).toBe("manual");
    const html = rows([hint!]);
    expect(html).toContain('data-kind="manual"');
    expect(html).toContain("0.9.1 → 0.9.6");
    expect(html).toContain("Vedi come aggiornare");
  });

  it("shows the update under way, then that the list of models was read again", () => {
    const busy = rows(cliHints([{ ...codex, updating: true, updatePhase: "updating" }], new Set()));
    expect(busy).toContain('class="mp-cli is-busy"');
    expect(busy).toContain('role="status"');
    expect(busy).toContain("Aggiorno Codex…");
    expect(busy).toContain("mp-cli-bar");
    // While it works there is nothing to press.
    expect(busy).not.toContain("<button");

    const after = version("codex", "Codex", { installed: "0.178.0", latest: "0.178.0", binaryPath: "/opt/homebrew/bin/codex" });
    const done = rows(cliHints([after], new Set(["codex"])));
    expect(done).toContain('class="mp-cli is-done"');
    expect(done).toContain("0.178.0");
    expect(done).toContain("Elenco modelli aggiornato");
    expect(done).not.toContain("<button");
  });

  it("says a refusal under the rows", () => {
    const html = rows(cliHints(OUTDATED.versions, new Set()), "brew: comando non trovato");
    expect(html).toContain('role="alert"');
    expect(html).toContain("brew: comando non trovato");
  });
});

describe("the amber dot on the model button (.mp-cli-dot)", () => {
  const selection: ModelSelection = { provider: "codex", model: "gpt-6.1-sol", effort: "", fast: false };
  const trigger = (props: object) => renderToStaticMarkup(createElement(ModelTrigger, { selection, open: false, fit: "full", onClick: () => {}, ...props } as never));

  it("follows the chosen provider's command only", () => {
    expect(cliBehind(OUTDATED.versions, "codex")).toBe(true);
    expect(cliBehind(OUTDATED.versions, "claude")).toBe(false);
    // Not installed, or being updated right now: no dot.
    expect(cliBehind([version("grok", "Grok", { latest: "0.9.6", newer: true })], "grok")).toBe(false);
    expect(cliBehind([{ ...codex, updating: true }], "codex")).toBe(false);
    expect(cliBehind(undefined, "codex")).toBe(false);
  });

  it("is drawn after the label and said in the tooltip, never where no provider is ready", () => {
    const html = trigger({ cliBehind: true });
    expect(html).toContain('class="mp-cli-dot"');
    expect(html).toContain("CLI da aggiornare");
    expect(html.indexOf("model-label")).toBeLessThan(html.indexOf("mp-cli-dot"));
    expect(trigger({})).not.toContain("mp-cli-dot");
    const none = trigger({ cliBehind: true, noProviders: true });
    expect(none).not.toContain("mp-cli-dot");
    expect(none).not.toContain("CLI da aggiornare");
  });
});

describe("what the picker lists for a provider that is not there", () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
  const account = (more: object) => ({ account: { id: "claude:1", name: "Claude", managed: true, enabled: true, state: "signedOut", ...more } }) as never;

  it("sends back to its sign-in only a real account of Cadrega's own whose session ended", () => {
    expect(needsReconnect(account({}))).toBe(true);
    // The system's default of a command that is not installed or never signed in: no row, no «Accedi».
    expect(needsReconnect(account({ managed: false }))).toBe(false);
    expect(needsReconnect(account({ managed: false, state: "unavailable" }))).toBe(false);
    // Runtime missing, turned off, or simply working: nothing to reconnect.
    expect(needsReconnect(account({ state: "unavailable" }))).toBe(false);
    expect(needsReconnect(account({ enabled: false, state: "disabled" }))).toBe(false);
    expect(needsReconnect(account({ state: "connected" }))).toBe(false);
    // A provider with no account at all (an error of the catalog and nothing else).
    expect(needsReconnect({ account: undefined })).toBe(false);
  });

  it("lists an account with no models only by that rule, and calls its row «Ricollega»", () => {
    const picker = read("../ModelPicker.tsx");
    expect(picker).toContain("entries.filter((e) => !e.hidden && !e.disabled && (byAccount.has(e.id) || needsReconnect(e)))");
    expect(picker).not.toContain("(byAccount.has(e.id) || e.account)");
    expect(picker).toContain('t("composer.modelPicker.reconnect")');
    expect(picker).not.toContain("composer.modelPicker.signIn");
    const words = JSON.parse(read("../../../../packages/i18n/locales/it/chat.json")) as Record<string, string>;
    expect(words["composer.modelPicker.reconnect"]).toBe("Ricollega");
    expect(words["composer.modelPicker.signIn"]).toBeUndefined();
    // One quiet way to set providers up at the foot, said as that when none is ready.
    expect(words["composer.modelPicker.setUpProviders"]).toBe("Configura provider…");
    expect(picker).toContain('{loaded && !models.some((m) => isRealProvider(m.provider)) ? t("composer.modelPicker.setUpProviders") : t("composer.modelPicker.manageProviders")}');
  });

  it("names every provider one way, in the button and in the list", () => {
    expect((["claude", "codex", "antigravity", "opencode", "grok", "meta"] as const).map(providerName)).toEqual(["Claude", "Codex", "Gemini", "OpenCode", "Grok", "Muse"]);
    // A default account still called after its adapter reads by the one name; a name the person gave stays.
    expect(entryName({ provider: "meta", name: "Muse Code" })).toBe("Muse");
    // What it was called before: a core or a saved list may still say it.
    expect(entryName({ provider: "meta", name: "Meta Code" })).toBe("Muse");
    expect(entryName({ provider: "antigravity", name: "Antigravity" })).toBe("Gemini");
    expect(entryName({ provider: "antigravity", name: "Gemini lavoro" })).toBe("Gemini lavoro");
    // The closed button with no model to name: the provider's one name, or what there is to do.
    expect(modelLabelParts({ provider: "antigravity", model: "", effort: "", fast: false }).name).toBe("Gemini");
    expect(modelLabelParts({ provider: "meta", model: "", effort: "", fast: false }).name).toBe("Muse");
    expect(modelLabelParts({ provider: "codex", model: "", effort: "", fast: false }, undefined, false, true)).toEqual({ name: "Collega un provider", effort: "" });
    const some = [{ provider: "codex", model: "gpt", label: "GPT", description: "", efforts: [], effort: "", fast: false, isDefault: true }] as never;
    expect(placeholder(some, { provider: "meta", model: "", effort: "", fast: false }).label).toBe("Muse");
    for (const file of ["../ModelPicker.tsx", "../ModelTrigger.tsx", "../NewChatBody.tsx"]) expect(read(file), file).not.toContain("providerLabel");
  });
});
