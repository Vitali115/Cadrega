import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { orchestraSettingsSchema, type OrchestraSettings, type ProviderAccount } from "@cadrega/contracts";

const { AccountChoiceLine, AccountChips, StallLine, accountDetail, allowAccount, stallLabel, stallSay } = await import("./OrchestraAccounts");

const settings = (change: Partial<OrchestraSettings> = {}) => orchestraSettingsSchema.parse({ enabled: true, ...change });
const account = (id: string, change: Partial<ProviderAccount> = {}): ProviderAccount =>
  ({ provider: "claude", kind: "account", id, name: id, managed: true, enabled: true, state: "connected", ...change }) as ProviderAccount;
const max = account("claude:max", { name: "Claudio", plan: "max" });
const key = account("claude:key", { name: "API", kind: "apiKey" });

const rows = (value: OrchestraSettings, accounts: ProviderAccount[], disabled = false) => {
  const store = { update: vi.fn() };
  return { store, html: renderToStaticMarkup(createElement(AccountChips, { store, settings: value, accounts, disabled })) };
};
/** Each chip's state in the markup, in order: "on", "off", "off-disabled"… (every chip is a switch). */
const switches = (html: string) =>
  [...html.matchAll(/<button type="button" role="switch" class="oc-account" aria-checked="(true|false)"[^>]*?( disabled="")?>/g)].map(
    (m) => `${m[1] === "true" ? "on" : "off"}${m[2] ? "-disabled" : ""}`,
  );

describe("Orchestra's accounts", () => {
  it("leaves an API key off and a subscription on until the person says otherwise", () => {
    const { html } = rows(settings(), [max, key]);
    expect(switches(html)).toEqual(["on", "off"]);
    expect(html).toContain("Claudio");
    expect(html).toContain("Chiave API · a consumo");
    expect(html).toMatch(/data-attention="true"[^>]*>.*?Chiave API · a consumo/);
    expect(html).not.toContain("si pagano a consumo");
    // Turned on, the key says what it costs under its row; a subscription turned off reads off.
    const turned = rows(settings({ accountsAllowed: { "claude:key": true, "claude:max": false } }), [max, key]).html;
    expect(switches(turned)).toEqual(["off", "on"]);
    expect(turned).toContain("Le chat avviate su API si pagano a consumo.");
    expect(turned).toContain('aria-label="Orchestra può usare API, Chiave API · a consumo"');
  });

  it("writes what the person said for the account and only that: the core keeps the others", async () => {
    const { applyOrchestraPatch } = await import("@cadrega/contracts");
    const value = settings({ accountsAllowed: { "codex:work": false } });
    expect(allowAccount("claude:key", true)).toEqual({ accountsAllowed: { "claude:key": true } });
    expect(allowAccount("claude:max", false)).toEqual({ accountsAllowed: { "claude:max": false } });
    expect(applyOrchestraPatch(value, allowAccount("claude:key", true)).accountsAllowed).toEqual({ "codex:work": false, "claude:key": true });
  });

  it("shows an account off in Providers, or signed out, as off and not pressable", () => {
    const off = account("claude:off", { enabled: false });
    const out = account("claude:out", { state: "signedOut" });
    const offKey = account("claude:offkey", { kind: "apiKey", enabled: false });
    // Even allowed here: nothing can run on them.
    const { html } = rows(settings({ accountsAllowed: { "claude:off": true, "claude:offkey": true } }), [off, out, offKey]);
    expect(switches(html)).toEqual(["off-disabled", "off-disabled", "off-disabled"]);
    expect(html).toContain("spento in Providers");
    expect(html).toContain("non connesso");
    expect(html).toContain("Chiave API · spento in Providers");
    expect(html).not.toContain("si pagano a consumo");
    expect(html.match(/data-setting="orchestra-account-[^"]*"/g)).toHaveLength(3);
  });

  it("says the plan when known, the usage's when the sign-in does not, and nothing otherwise", () => {
    expect(accountDetail(max)).toEqual({ text: "Max", attention: false });
    expect(accountDetail(account("claude:a"), "pro")).toEqual({ text: "Pro", attention: false });
    expect(accountDetail(account("codex:b", { provider: "codex", kind: undefined, authType: "api_key" } as never)).text).toBe("Chiave API · a consumo");
    expect(accountDetail(account("claude:c")).text).toBe("");
  });

  it("disables every account while Orchestra or its provider is off", () => {
    expect(switches(rows(settings(), [max, key], true).html)).toEqual(["on-disabled", "off-disabled"]);
  });

  it("draws nothing for a provider with no accounts, and a chip writes the opposite of what it shows", () => {
    expect(rows(settings(), []).html).toBe("");
    const store = { update: vi.fn() };
    const tree = AccountChips({ store, settings: settings(), accounts: [max, key], disabled: false }) as { props: { children: [{ props: { children: { props: { onClick: () => void } }[] } }] } };
    const [onMax, onKey] = tree.props.children[0].props.children;
    onMax!.props.onClick();
    onKey!.props.onClick();
    expect(store.update.mock.calls).toEqual([[{ accountsAllowed: { "claude:max": false } }], [{ accountsAllowed: { "claude:key": true } }]]);
  });
});

describe("the account a started chat runs on", () => {
  const render = (value: OrchestraSettings) => {
    const store = { update: vi.fn() };
    return { store, html: renderToStaticMarkup(createElement(AccountChoiceLine, { store, settings: value, off: !value.enabled })) };
  };
  it("is spread by default, each choice said in a sentence", () => {
    const { html } = render(settings());
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>A rotazione/);
    expect(html).toMatch(/role="radio" aria-checked="false"[^>]*>Quello di chi avvia/);
    expect(html).toContain("quello con meno chat dell&#x27;albero, così non pesano tutte sullo stesso abbonamento");
    const starter = render(settings({ accounts: "starter" })).html;
    expect(starter).toMatch(/role="radio" aria-checked="true"[^>]*>Quello di chi avvia/);
    expect(starter).toContain("tiene le chat sullo stesso account della chat che le avvia");
    expect(render(settings({ enabled: false })).html.match(/disabled=""/g)).toHaveLength(2);
  });
  it("writes the choice", async () => {
    // The line's control is the Segmented: its onChange is the line's write.
    const { Segmented } = await import("./controls");
    const store = { update: vi.fn() };
    const line = AccountChoiceLine({ store, settings: settings(), off: false }) as { props: { children: { type: unknown; props: { onChange: (v: string) => void } } } };
    expect(line.props.children.type).toBe(Segmented);
    line.props.children.props.onChange("starter");
    expect(store.update).toHaveBeenCalledWith({ accounts: "starter" });
  });
});

describe("the stall warning", () => {
  const render = (value: OrchestraSettings) =>
    renderToStaticMarkup(createElement(StallLine, { store: { update: vi.fn() }, settings: value, off: !value.enabled }));
  it("reads 0 as «mai», minutes otherwise, and is off with the page", () => {
    expect(stallLabel(0)).toBe("mai");
    expect(stallLabel(10)).toBe("10 min");
    expect(render(settings({ stallMinutes: 0 }))).toContain("<output>mai</output>");
    expect(render(settings())).toContain("<output>10 min</output>");
    expect(render(settings())).toContain('max="60"');
    // A value past the slider's end shows as it is, the knob at the end.
    const long = render(settings({ stallMinutes: 120 }));
    expect(long).toContain("<output>120 min</output>");
    expect(long).toContain('value="60"');
    expect(render(settings({ enabled: false }))).toContain('disabled=""');
    // Beside it, what the value in force does.
    expect(stallSay(0)).toBe("Mai: nessun avviso, per quanto una chat resti ferma.");
    expect(render(settings())).toContain("Dopo 10 minuti senza un passo, chi ha avviato la chat viene avvisato che potrebbe essersi bloccata.");
    expect(stallSay(1)).toContain("Dopo un minuto senza un passo");
    expect(long).toContain("Dopo 120 minuti");
  });
  it("writes once the slider rests", async () => {
    const store = { update: vi.fn() };
    const line = StallLine({ store, settings: settings(), off: false }) as { props: { children: { props: { children: { props: { onChange: (v: number) => void } } } } } };
    line.props.children.props.children.props.onChange(25);
    expect(store.update).toHaveBeenCalledWith({ stallMinutes: 25 }, true);
  });
});
