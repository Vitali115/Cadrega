import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { UsageAccount, UsageLimits, UsageWindow } from "@cadrega/contracts";
import { LIMIT_WORDS, LIMIT_WORDS_IT, LimitsCard } from "./UsageMenu";
import type { ProviderEntry } from "./providers";

// They touch the page on import, and none decides what the table says.
vi.mock("./ModelPicker", () => ({ ProviderMark: () => null }));
vi.mock("./UsageActivity", () => ({ UsageActivity: () => null, useUsageWidth: () => ({}) }));
vi.mock("./providerState", () => ({ useProviders: () => ({ entries: [] }) }));
vi.mock("./models", () => ({ modelStore: () => ({}) }));

const week: UsageWindow = { id: "seven_day", kind: "weekly", usedPercent: 32 };
const session: UsageWindow = { id: "five_hour", kind: "session", usedPercent: 1 };
const entry = (id: string): ProviderEntry => ({ id, provider: "claude", name: id, hidden: false, disabled: false, ready: true });
const account = (id: string, plan: string, windows: UsageWindow[]): UsageAccount => {
  const limits: UsageLimits = { checkedAt: 1, source: "probe", plan, windows };
  return { instanceId: id, provider: "claude", limits, tokens: null };
};
const card = (...list: UsageAccount[]) =>
  renderToStaticMarkup(
    <LimitsCard rows={list.map((a) => entry(a.instanceId))} accounts={new Map(list.map((a) => [a.instanceId, a]))} now={2} />,
  );

describe("LimitsCard", () => {
  it("draws a verified Ultra account's five hours as none, and says so in its tooltip", () => {
    const html = card(account("ultra", "Claude Ultra", [week]), account("max", "Claude Max", [session, week]));
    expect(html.match(/class="is-none"/g)).toHaveLength(1);
    expect(html).toContain("No 5-hour limit");
    expect(html).toContain("ultra · Ultra");
    expect(html).toContain("max · Max");
  });
  it("gives a window alone the whole circle, without an empty five hours", () => {
    const html = card(account("pro", "Claude Pro", [week]));
    expect(html).not.toContain("is-none");
    expect(html).toContain(">68%<");
  });
  it("shows what runs out first: the temporary five hours of an Ultra account not verified yet", () => {
    const html = card(account("ultra", "Claude Ultra", [session, week]));
    expect(html).toContain(">68%<");
    expect(html).toContain("temporary");
  });
  it("turns the figure amber when little is left, and says when an empty window comes back", () => {
    const low = card(account("max", "Claude Max", [session, { ...week, usedPercent: 80 }]));
    expect(low).toContain('class="ul-fig is-low">20%<');
    const empty = card(account("max", "Claude Max", [session, { ...week, usedPercent: 100, resetsAt: Date.parse("2026-11-12T21:20:00") }]));
    expect(empty).toMatch(/class="ul-fig is-exhausted">back /);
  });
  it("folds the accounts with nothing to show into one gauge, Fable's week only in words", () => {
    const signedOut: UsageAccount = { instanceId: "out", provider: "claude", tokens: null, limits: { checkedAt: 1, source: "probe", windows: [], unavailable: { reason: "signedOut", message: "Signed out" } } };
    const fable: UsageWindow = { id: "seven_day_fable", kind: "weekly", model: "Fable", usedPercent: 0 };
    const html = card(account("ultra", "Claude Ultra", [week, fable]), signedOut);
    expect(html).toContain(">+1<");
    expect(html).toContain(">Others<");
    expect(html).not.toContain(">out<");
    expect(html).toContain("Weekly · Fable 100% left");
    expect(html.match(/class="ul-tile"/g)).toHaveLength(1);
  });
});

/**
 * The same card in the head of Settings › Provider e modelli (ProviderSettings.tsx): pressed, a
 * gauge opens its account; `plain`, it has no ground of its own; and it is said in the words it is
 * given. None of it reaches the Usage panel, which passes nothing.
 */
describe("LimitsCard on a page", () => {
  const signedOut: UsageAccount = { instanceId: "out", provider: "claude", tokens: null, limits: { checkedAt: 1, source: "probe", windows: [], unavailable: { reason: "signedOut", message: "Signed out" } } };
  type Props = Parameters<typeof LimitsCard>[0];
  const props = (list: UsageAccount[], more: Partial<Props> = {}): Props => ({ rows: list.map((a) => entry(a.instanceId)), accounts: new Map(list.map((a) => [a.instanceId, a])), now: 2, ...more });
  /** The card's own elements, its gauges drawn too (none of them holds a state): what a page presses. */
  const drawn = (p: Props) => {
    let tree: unknown;
    const Probe = () => ((tree = LimitsCard(p)), null);
    renderToStaticMarkup(<Probe />);
    const all = (n: any): any[] => {
      if (!n || typeof n !== "object") return [];
      if (Array.isArray(n)) return n.flatMap(all);
      if (typeof n.type === "function") return all(n.type(n.props));
      return [n, ...all(n.props?.children)];
    };
    return all(tree);
  };

  it("is the Usage panel's to the letter when nothing more is passed", () => {
    // What LimitsCard drew for these two accounts before it took `onOpen`, `plain`, `title` and `words`.
    expect(card(account("max", "Claude Max", [session, week]), signedOut)).toBe(
      '<section class="uw-card uw-limits" aria-label="Limits per account"><div class="ul-head"><span>Limits</span><span class="ul-legend" aria-hidden="true"><svg viewBox="0 0 16 16"><path d="M 3.99 3.54 A 6 6 0 0 1 12.01 3.54" class="is-on"></path><path d="M 2.52 5.56 A 6 6 0 1 0 13.48 5.56"></path></svg>5-hour<svg viewBox="0 0 16 16"><path d="M 3.99 3.54 A 6 6 0 0 1 12.01 3.54"></path><path d="M 2.52 5.56 A 6 6 0 1 0 13.48 5.56" class="is-on"></path></svg>Week</span></div><div class="ul-row" role="list"><div class="ul-tile" role="listitem" data-tip="max · Max · 5-hour 99% left · Weekly 68% left · read just now" data-tip-place="above"><span class="ul-gauge"><svg class="ul-ring" viewBox="0 0 40 40" aria-hidden="true"><path d="M 3.56 12.68 A 18 18 0 1 0 36.44 12.68" pathLength="100" class="is-track"></path><path d="M 3.56 12.68 A 18 18 0 1 0 36.44 12.68" pathLength="100" class="is-ok" stroke-dasharray="68 100"></path><path d="M 7.96 6.62 A 18 18 0 0 1 32.04 6.62" pathLength="100" class="is-track"></path><path d="M 7.96 6.62 A 18 18 0 0 1 32.04 6.62" pathLength="100" class="is-ok" stroke-dasharray="99 100"></path></svg></span><span class="ul-name">max</span><span class="ul-fig is-ok">68%</span></div><button type="button" class="ul-tile is-more" aria-expanded="false" data-tip="out: Signed out" data-tip-place="above"><span class="ul-gauge"><svg class="ul-ring" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="18.5" class="is-more"></circle></svg><span class="ul-more">+1</span></span><span class="ul-name">Others</span><span class="ul-fig is-muted">Show</span></button></div></section>',
    );
  });

  it("opens the account whose gauge is pressed, and still opens the others with theirs", () => {
    const opened: string[] = [];
    const list = [account("max", "Claude Max", [session, week]), account("pro", "Claude Pro", [week]), signedOut];
    const nodes = drawn(props(list, { onOpen: (id) => opened.push(id) }));
    const gauges = nodes.filter((n) => n.type === "button" && n.props["data-account"]);
    // Each a button of its own (Tab reaches it, Return and Space press it), named by what it shows.
    expect(gauges.map((n) => n.props["data-account"])).toEqual(["max", "pro"]);
    expect(gauges[0].props["aria-label"]).toBe("max · Max · 5-hour 99% left · Weekly 68% left · read just now. Open its settings.");
    gauges[1].props.onClick();
    gauges[0].props.onClick();
    expect(opened).toEqual(["pro", "max"]);
    // The gauge of the others opens them in the grid, as in the panel: it is not an account.
    const more = nodes.find((n) => n.type === "button" && String(n.props.className).includes("is-more"));
    expect(more.props["data-account"]).toBeUndefined();
    expect(more.props["aria-expanded"]).toBe(false);
    // No list of items any more, and no side written for a tooltip: the row says it as a gauge is pointed at.
    const html = renderToStaticMarkup(<LimitsCard {...props(list, { onOpen: () => {} })} />);
    expect(html).not.toContain("role=");
    expect(html).not.toContain("data-tip-place");
    expect(html.match(/<button type="button" class="ul-tile"/g)).toHaveLength(2);
    // Without `onOpen` nothing is pressed but the others' gauge.
    expect(drawn(props(list)).filter((n) => n.type === "button")).toHaveLength(1);
  });

  it("puts a pressed gauge's tooltip under it in the grid's first row, over it in the rows below", () => {
    const row = drawn(props([account("max", "Claude Max", [session, week])], { onOpen: () => {} })).find((n) => n.props?.className === "ul-row");
    const first = { offsetTop: 40 };
    const tile = (offsetTop: number, dataset: Record<string, string> = {}) => ({ offsetTop, dataset, parentElement: { firstElementChild: first } });
    const point = (at: ReturnType<typeof tile>) => row.props.onPointerOverCapture({ target: { closest: () => at } });
    // First row: what is over it is the head of the card it is in. The tooltip's own default is under.
    const top = tile(40, { tipPlace: "above" });
    point(top);
    expect(top.dataset.tipPlace).toBeUndefined();
    // A row below: over the gauge, as in the Usage panel.
    const below = tile(130);
    point(below);
    expect(below.dataset.tipPlace).toBe("above");
    // The keyboard's focus says it the same way; a press outside a gauge says nothing.
    const focused = tile(130);
    row.props.onFocusCapture({ target: { closest: () => focused } });
    expect(focused.dataset.tipPlace).toBe("above");
    expect(() => row.props.onPointerOverCapture({ target: { closest: () => null } })).not.toThrow();
    // The Usage panel's row hears nothing: its tooltips keep the side they are written with.
    const panel = drawn(props([account("max", "Claude Max", [session, week])])).find((n) => n.props?.className === "ul-row");
    expect(panel.props.onPointerOverCapture).toBeUndefined();
    expect(panel.props.role).toBe("list");
  });

  it("is said in the words it is given, without a ground of its own when plain", () => {
    const now = Date.parse("2026-12-13T09:00:00"),
      monday = Date.parse("2026-12-14T10:00:00");
    const read = (a: UsageAccount): UsageAccount => ({ ...a, limits: { ...a.limits!, checkedAt: now - 130_000 } });
    const fable: UsageWindow = { id: "seven_day_fable", kind: "weekly", model: "Fable", usedPercent: 100, resetsAt: monday };
    const list = [
      read(account("ultra", "Claude Ultra", [{ ...week, usedPercent: 71, resetsAt: monday }, fable])),
      read(account("max", "Claude Max", [{ ...session, usedPercent: 100, resetsAt: monday }, week])),
      signedOut,
    ];
    const rows: ProviderEntry[] = [
      ...list.map((a) => entry(a.instanceId)),
      // Signed out of an account Cadrega holds; a key; a provider that declares no limits; one never read.
      { ...entry("held"), account: { id: "held", provider: "claude", kind: "account", name: "held", managed: true, enabled: true, state: "signedOut" } },
      { ...entry("key"), account: { id: "key", provider: "claude", kind: "apiKey", name: "key", managed: true, enabled: true, state: "connected" } },
      { ...entry("opencode:default"), provider: "opencode" },
      { ...entry("meta:default"), provider: "meta" },
      entry("never"),
    ];
    const html = renderToStaticMarkup(
      <LimitsCard rows={rows} accounts={new Map(list.map((a) => [a.instanceId, a]))} now={now} onOpen={() => {}} plain words={LIMIT_WORDS_IT} />,
    );
    expect(html).toContain('<section class="uw-limits is-plain" aria-label="Limiti per account">');
    expect(html).not.toContain("uw-card");
    expect(html).toContain("<span>Limiti</span>");
    expect(html).toMatch(/<\/svg>5 ore<svg[\s\S]*<\/svg>Settimana<\/span>/);
    expect(html).toContain('data-tip="ultra · Ultra · nessun limite a 5 ore · Settimana 29% rimasto, si azzera lun 10:00 · Settimana · Fable 0% rimasto, torna lun 10:00 · letto 2 min fa"');
    expect(html).toContain('aria-label="max · Max · 5 ore 0% rimasto, torna lun 10:00 · Settimana 68% rimasto · letto 2 min fa. Apri le sue impostazioni."');
    expect(html).toContain('class="ul-fig is-exhausted">torna lun 10:00<');
    // The others, closed: each with its reason, the more exact ones first.
    expect(html).toContain(">+6<");
    expect(html).toContain(">Altri<");
    expect(html).toContain(">Mostra<");
    expect(html).toContain('data-tip="out: Non connesso · held: Da collegare · key: A consumo · opencode:default: A consumo · meta:default: Non dichiarati · never: Non letti"');
    // Its own name for the block, when the page has one.
    expect(renderToStaticMarkup(<LimitsCard {...props(list, { title: "Quanto resta" })} />)).toContain("<span>Quanto resta</span>");
  });
});

// Mistral Vibe's one window: its plan's budget for the month, read from its `_account/read`.
describe("LimitsCard with Mistral Vibe", () => {
  const budget: UsageWindow = { id: "budget", kind: "monthly", usedPercent: 37, windowMinutes: 30 * 24 * 60 };
  const mistral = (plan: string | undefined, windows: UsageWindow[]): UsageAccount => ({
    instanceId: "mistral:default",
    provider: "mistral",
    limits: { checkedAt: 1, source: "probe", windows, ...(plan ? { plan } : {}) },
    tokens: null,
  });
  const draw = (a: UsageAccount, words = LIMIT_WORDS) =>
    renderToStaticMarkup(
      <LimitsCard rows={[{ id: a.instanceId, provider: "mistral", name: "Mistral Vibe", hidden: false, disabled: false, ready: true }]} accounts={new Map([[a.instanceId, a]])} now={2} words={words} />,
    );
  it("names it its monthly budget, in each language", () => {
    expect(LIMIT_WORDS.window(budget)).toBe("Monthly budget");
    expect(LIMIT_WORDS_IT.window(budget)).toBe("Budget mensile");
    // A month of another provider is still a month.
    expect(LIMIT_WORDS.window({ ...budget, id: "monthly" })).toBe("Monthly");
  });
  it("gives the budget the whole circle, with the plan beside the account's name", () => {
    const html = draw(mistral("Pro", [budget]));
    expect(html).not.toContain("is-none");
    expect(html).toContain(">63%<");
    expect(html).toContain("Mistral Vibe · Pro");
    expect(html).toContain("Monthly budget 63% left");
  });
  it("bills an API key by use, and says so", () => {
    const html = draw(mistral("api_key", []), LIMIT_WORDS_IT);
    expect(html).toContain("A consumo");
  });
});
