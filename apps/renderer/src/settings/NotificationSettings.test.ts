import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "@cadrega/client";
import {
  NOTIFICATION_CATEGORIES,
  MOBILE_PUSH_CATEGORIES, mobilePushDeviceSchema, mobilePushSettingsSchema,
  applyNotificationPatch,
  notificationDndUntil,
  notificationMuteKey,
  notificationSettingsPatchSchema,
  notificationSettingsSchema,
  type NotificationSettings,
  type NotificationSettingsPatch,
  type UsageSnapshot,
} from "@cadrega/contracts";
import { lifeMs, noticeClass } from "../notch/model";
import { CATEGORY_ROWS, PHONE_ROWS, mobileOwner, phoneState, dndShown, dndWords, limitRows, mutePatch, resetWords, windowWords } from "./notificationRows";
import { notificationSettingsStore } from "./notificationSettingsStore";
import { GROUPS, SEARCH, SECTIONS, modalSection, searchSettings, settingsTarget } from "./sections";

// The provider marks sit beside the model picker, which touches the page on import.
vi.mock("../ModelPicker", () => ({ ProviderMark: ({ provider }: { provider: string }) => createElement("i", { "data-mark": provider }) }));

const { NotificationPage, capsulePlan, sampleOf } = await import("./NotificationSettings");
const { EmptyPhones, PhoneRows, changePhone, readPhones } = await import("./MobileNotificationSettings");
type Tab = "categorie" | "limiti" | "quiete";

const settings = (change: Partial<NotificationSettings> = {}) => notificationSettingsSchema.parse({ enabled: true, ...change });

/** 6 December 2026, 15:00 local: a Sunday afternoon. */
const NOW = new Date(2026, 11, 6, 15, 0, 0).getTime();
const TODAY_1840 = new Date(2026, 11, 6, 18, 40).getTime();
const MONDAY_0900 = new Date(2026, 11, 7, 9, 0).getTime();

const usage: UsageSnapshot = {
  scannedAt: NOW,
  scanning: false,
  timeZone: "Europe/Rome",
  accounts: [
    {
      instanceId: "codex:two",
      provider: "codex",
      tokens: null,
      limits: { checkedAt: NOW, source: "probe", windows: [{ id: "secondary", kind: "weekly", usedPercent: 100, resetsAt: NOW + 2 * 3_600_000 }] },
    },
    {
      instanceId: "claude:default",
      provider: "claude",
      tokens: null,
      limits: {
        checkedAt: NOW,
        source: "live",
        windows: [
          { id: "five_hour", kind: "session", usedPercent: 92.4, resetsAt: TODAY_1840 },
          { id: "seven_day", kind: "weekly", usedPercent: 61, resetsAt: MONDAY_0900 },
        ],
      },
    },
    // An API key: no subscription windows, so nothing to silence.
    { instanceId: "grok:default", provider: "grok", tokens: null, limits: null },
  ],
};
/** Settings › Providers' order: Claudio first, then the second Codex account. */
const names = new Map([
  ["claude:default", "Claudio"],
  ["codex:two", "Codex 2"],
  ["grok:default", "Grok"],
]);

/** A store that keeps what it was sent, and the settings with every patch applied. */
function fakeStore(start: NotificationSettings = settings()) {
  const sent: [NotificationSettingsPatch, boolean | undefined][] = [];
  const store = {
    settings: start,
    sent,
    update(patch: NotificationSettingsPatch, soon?: boolean) {
      // What a control sends is what the core accepts.
      notificationSettingsPatchSchema.parse(patch);
      sent.push([patch, soon]);
      store.settings = applyNotificationPatch(store.settings, patch);
    },
  };
  return store;
}

type Host = { type: unknown; props: Record<string, any> };
/** Every element the page draws, its own components called (none of them keeps state). */
function hosts(node: any): Host[] {
  if (node == null || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(hosts);
  if (typeof node.type === "function") return hosts(node.type(node.props));
  return [node, ...hosts(node.props?.children), ...hosts(node.props?.control)];
}
const text = (node: any): string =>
  node == null || typeof node === "boolean" ? "" : typeof node !== "object" ? String(node) : Array.isArray(node) ? node.map(text).join("") : typeof node.type === "function" ? text(node.type(node.props)) : text(node.props?.children);

function page(store: ReturnType<typeof fakeStore>, now = NOW, tab?: Tab) {
  const s = store.settings;
  const tree = hosts(createElement(NotificationPage, { store, settings: s, rows: limitRows(usage, names, s, now), now, phones: createElement(EmptyPhones), ...(tab ? { tab } : {}) }));
  return {
    tree,
    toggle: (label: string) => tree.find((n) => n.props.role === "switch" && n.props["aria-label"] === label)!,
    radio: (group: string, name: string) => {
      const box = tree.find((n) => n.props.role === "radiogroup" && n.props["aria-label"] === group)!;
      return hosts(box.props.children).find((n) => n.props.role === "radio" && text(n) === name)!;
    },
    slider: (label: string) => tree.find((n) => n.type === "input" && n.props["aria-label"] === label)!,
    button: (label: string) => tree.find((n) => n.type === "button" && n.props["aria-label"] === label)!,
    ids: tree.map((n) => n.props["data-setting"]).filter((id): id is string => typeof id === "string"),
  };
}
const html = (store: ReturnType<typeof fakeStore>, now = NOW) =>
  renderToStaticMarkup(createElement(NotificationPage, { store, settings: store.settings, rows: limitRows(usage, names, store.settings, now), now }));

afterEach(() => vi.useRealTimers());

describe("Settings › Notifiche: the section", () => {
  it("is «Notifiche», in General, right after Moveset, and a deep link opens it", () => {
    const general = GROUPS.find((g) => g.group === "General")!.sections.map((s) => s.id);
    expect(general[general.indexOf("moveset") + 1]).toBe("notifications");
    expect(SECTIONS.find((s) => s.id === "notifications")).toMatchObject({ label: "Notifiche", icon: "bell", group: "General" });
    expect(settingsTarget("notifications")).toEqual({ section: "notifications" });
  });

  it("puts every row in the search, and every search result on a row the page draws", () => {
    const { ids } = page(fakeStore());
    const found = SEARCH.filter((e) => e.section === "notifications").map((e) => e.id);
    // The lines of single accounts are found through «Silenzia fino al reset», their heading.
    const rows = ids.filter((id) => !id.startsWith("notifications-mute-"));
    expect(new Set(found)).toEqual(new Set(rows));
    expect(found).toHaveLength(new Set(found).size);
    // In both languages, as the other sections' rows.
    const hit = (query: string) => SEARCH.filter((e) => query.split(" ").every((w) => `${e.title} ${e.words} notifiche`.toLowerCase().includes(w))).map((e) => e.id);
    expect(hit("do not disturb")).toContain("notifications-dnd");
    expect(hit("non disturbare")).toContain("notifications-dnd");
    expect(hit("silenzia")).toContain("notifications-muted");
    expect(hit("threshold")).toContain("notifications-threshold");
    expect(hit("promemoria")).toContain("notifications-reminders");
  });
});

describe("Settings › Notifiche: what the page draws", () => {
  it("draws the hero with the master switch, the eight categories with their words, the limits and the quiet", () => {
    const out = html(fakeStore());
    // The section's name is in its hero, with the master switch and what turning it off leaves.
    expect(out).toContain("<h1>Notifiche</h1>");
    expect(out).toMatch(/<header class="st-mhero[^"]*"[^>]*>.*Mostra le notifiche.*<\/header>/s);
    expect(out).toContain("Spento: passa solo la chiamata in corso. Le richieste restano nella chat e nella sidebar.");
    expect(CATEGORY_ROWS.map((c) => c.id)).toEqual([...NOTIFICATION_CATEGORIES]);
    for (const c of CATEGORY_ROWS) {
      expect(out).toContain(`data-setting="notifications-${c.id}"`);
      expect(out).toContain(c.title);
      expect(out).toContain(c.description.replace(/'/g, "&#x27;"));
    }
    expect(out).toContain("Accesso scaduto e chiave non valida passano sempre.");
    for (const words of ["Chat avviate finite", "Solo a lavoro finito", "Ognuna", "Avvisa quando l&#x27;uso supera", "Di&#x27; quando un limite si azzera", "Silenzia fino al reset"]) expect(out).toContain(words);
    for (const words of ["Durata", "Breve", "Normale", "Lunga", "Non disturbare", "1 ora", "Fino a domattina", "Finché non lo spengo", "Lascia passare ciò che blocca"]) expect(out).toContain(words);
    // Every switch on, the threshold at 90%, «Normale», «Solo a lavoro finito», every window listed, «Spento».
    expect(out.match(/role="switch"[^>]*aria-checked="true"/g)).toHaveLength(11);
    expect(out).not.toMatch(/role="switch"[^>]*aria-checked="false"/);
    expect(out).toMatch(/<input type="range" min="50" max="95" step="5" aria-label="Soglia del preavviso"[^>]* value="90"\/>/);
    expect(out).toContain("<output>90%</output>");
    const chosen = [...out.matchAll(/role="radio" aria-checked="true"[^>]*>([^<]+)/g)].map((m) => m[1]);
    expect(chosen).toEqual(["Solo a lavoro finito", "Tutte", "Normale", "Spento"]);
    // The times «Durata» says are the engine's own.
    expect(out).toContain("Ora un completamento resta 5 s, un errore 10 s.");
    expect(html(fakeStore(settings({ duration: "long" })))).toContain("Ora un completamento resta 8 s, un errore 16 s.");
  });

  it("draws each tab's rows where the search sends them, the hero over every one", () => {
    const tabs = modalSection("notifications").tabs.map((t) => t.id as Tab);
    expect(tabs).toEqual(["categorie", "limiti", "quiete"]);
    const drawn = new Map(tabs.map((tab) => [tab, page(fakeStore(), NOW, tab).ids.filter((id) => !id.startsWith("notifications-mute-"))]));
    // The master switch is the hero's: in sight whatever the tab.
    for (const tab of tabs) expect(drawn.get(tab)).toContain("notifications-enabled");
    for (const entry of SEARCH.filter((e) => e.section === "notifications")) {
      expect(entry.at.section).toBe("notifications");
      expect(drawn.get(entry.at.tab as Tab), `${entry.id} → ${entry.at.tab}`).toContain(entry.id);
    }
    // A row is on one tab only (the hero's switch aside).
    const all = tabs.flatMap((tab) => drawn.get(tab)!.filter((id) => id !== "notifications-enabled"));
    expect(all).toHaveLength(new Set(all).size);
    expect(drawn.get("limiti")).toEqual(["notifications-enabled", "notifications-threshold", "notifications-limit-reset", "notifications-muted"]);
    expect(drawn.get("quiete")).toEqual(["notifications-enabled", "notifications-duration", "notifications-dnd", "notifications-dnd-pass"]);
    // Said no tab (drawn alone): every pane, as the first test reads it.
    expect(new Set(page(fakeStore()).ids.filter((id) => !id.startsWith("notifications-mute-")))).toEqual(new Set(["notifications-enabled", ...all]));
  });

  it("hides Orchestra's own choice while Orchestra is off; the limits' stay in sight, off, with what turns them on", () => {
    const store = fakeStore(settings({ categories: { ...settings().categories, orchestra: false, limits: false } }));
    const off = page(store);
    expect(off.ids).not.toContain("notifications-orchestra-finished");
    expect(off.ids).toContain("notifications-orchestra");
    expect(off.ids).toContain("notifications-limits");
    // «Limiti» is a tab of its own: the search still finds its rows there, and they answer nothing.
    for (const id of ["notifications-threshold", "notifications-limit-reset", "notifications-muted"]) expect(off.ids).toContain(id);
    expect(off.slider("Soglia del preavviso").props.disabled).toBe(true);
    expect(off.toggle("Di' quando un limite si azzera").props.disabled).toBe(true);
    expect(off.button("Silenzia Claudio, 5 ore · 92% · reset 18:40").props.disabled).toBe(true);
    expect(html(store)).toContain("«Limiti e utilizzo» è spenta");
    off.button("Accendi Limiti e utilizzo").props.onClick();
    expect(store.sent.pop()).toEqual([{ categories: { limits: true } }, undefined]);
    // On again: the note is gone, the rows answer.
    expect(html(store)).not.toContain("«Limiti e utilizzo» è spenta");
    expect(page(store).slider("Soglia del preavviso").props.disabled).toBeFalsy();
    // Under «Limiti e utilizzo», in Categorie, where its choices are and how they stand.
    expect(html(store)).toContain("Soglia e finestre silenziate");
    expect(html(store)).toContain("Avvisa dal 90% · nessuna finestra silenziata");
  });

  it("with the master switch off, everything under it is off and only that switch answers", () => {
    const store = fakeStore(settings({ enabled: false, dnd: "on" }));
    const { tree } = page(store);
    const controls = tree.filter((n) => n.type === "button" || n.type === "input");
    const live = controls.filter((n) => !n.props.disabled);
    expect(live.map((n) => n.props["aria-label"])).toEqual(["Mostra le notifiche"]);
    live[0]!.props.onClick();
    expect(store.sent).toEqual([[{ enabled: true }, undefined]]);
  });
});

describe("Settings › Notifiche: each control sends its own patch", () => {
  it("the master switch and the categories", () => {
    const store = fakeStore();
    page(store).toggle("Mostra le notifiche").props.onClick();
    expect(store.sent.pop()).toEqual([{ enabled: false }, undefined]);
    store.settings = settings();
    page(store).toggle("Errori").props.onClick();
    expect(store.sent.pop()).toEqual([{ categories: { errors: false } }, undefined]);
    expect(store.settings.categories).toEqual({ ...settings().categories, errors: false });
    // Off again to on: only that category, never the others.
    page(store).toggle("Errori").props.onClick();
    expect(store.sent.pop()).toEqual([{ categories: { errors: true } }, undefined]);
    for (const c of CATEGORY_ROWS) {
      page(store).toggle(c.title).props.onClick();
      expect(store.sent.pop()).toEqual([{ categories: { [c.id]: false } }, undefined]);
    }
    expect(Object.values(store.settings.categories).every((on) => !on)).toBe(true);
  });

  it("Orchestra's finished chats, the threshold a moment later, the reset", () => {
    const store = fakeStore();
    page(store).radio("Chat avviate finite", "Ognuna").props.onClick();
    expect(store.sent.pop()).toEqual([{ orchestraFinished: "each" }, undefined]);
    page(store).radio("Chat avviate finite", "Solo a lavoro finito").props.onClick();
    expect(store.sent.pop()).toEqual([{ orchestraFinished: "end" }, undefined]);
    // The slider's changes are sent together, after the thumb rests (`soon`).
    page(store).slider("Soglia del preavviso").props.onChange({ target: { value: "75" } });
    expect(store.sent.pop()).toEqual([{ limitThreshold: 75 }, true]);
    expect(page(store).slider("Soglia del preavviso").props).toMatchObject({ min: 50, max: 95, step: 5, value: 75 });
    page(store).toggle("Di' quando un limite si azzera").props.onClick();
    expect(store.sent.pop()).toEqual([{ limitReset: false }, undefined]);
    page(store).radio("Durata", "Lunga").props.onClick();
    expect(store.sent.pop()).toEqual([{ duration: "long" }, undefined]);
    page(store).radio("Durata", "Breve").props.onClick();
    expect(store.sent.pop()).toEqual([{ duration: "short" }, undefined]);
  });

  it("«Non disturbare» sets the mode and its end together", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const store = fakeStore();
    // Off: «Lascia passare ciò che blocca» has nothing to let through.
    expect(page(store).toggle("Lascia passare ciò che blocca").props.disabled).toBe(true);
    page(store).radio("Non disturbare", "1 ora").props.onClick();
    expect(store.sent.pop()).toEqual([{ dnd: "hour", dndUntil: NOW + 3_600_000 }, undefined]);
    expect(page(store).radio("Non disturbare", "1 ora").props["aria-checked"]).toBe(true);
    expect(html(store)).toContain("Niente arriva animato fino alle 16:00.");
    expect(page(store).toggle("Lascia passare ciò che blocca").props.disabled).toBe(false);
    page(store).toggle("Lascia passare ciò che blocca").props.onClick();
    expect(store.sent.pop()).toEqual([{ dndPassBlocking: false }, undefined]);

    page(store).radio("Non disturbare", "Fino a domattina").props.onClick();
    const morning = new Date(2026, 11, 7, 8, 0, 0).getTime();
    expect(morning).toBe(notificationDndUntil("morning", NOW));
    expect(store.sent.pop()).toEqual([{ dnd: "morning", dndUntil: morning }, undefined]);
    expect(html(store)).toContain("Niente arriva animato fino alle 08:00 di domani.");

    page(store).radio("Non disturbare", "Finché non lo spengo").props.onClick();
    expect(store.sent.pop()).toEqual([{ dnd: "on", dndUntil: null }, undefined]);
    expect(store.settings).toMatchObject({ dnd: "on", dndUntil: null });
    expect(html(store)).toContain("Niente arriva animato, finché non lo spegni.");

    page(store).radio("Non disturbare", "Spento").props.onClick();
    expect(store.sent.pop()).toEqual([{ dnd: "off", dndUntil: null }, undefined]);
    expect(html(store)).toContain("Niente arriva animato.");
  });

  it("a timed «Non disturbare» whose end has passed reads as off", () => {
    const past = settings({ dnd: "hour", dndUntil: NOW - 1 });
    expect(dndShown(past, NOW)).toBe("off");
    expect(dndWords(past, NOW)).toBe("Niente arriva animato.");
    const p = page(fakeStore(past));
    expect(p.radio("Non disturbare", "Spento").props["aria-checked"]).toBe(true);
    expect(p.radio("Non disturbare", "1 ora").props["aria-checked"]).toBe(false);
    expect(p.toggle("Lascia passare ciò che blocca").props.disabled).toBe(true);
    expect(dndShown(settings({ dnd: "hour", dndUntil: NOW + 1 }), NOW)).toBe("hour");
  });
});

describe("Settings › Notifiche: silencing a limit per account and window", () => {
  it("lists every window of every account in Providers' order, with its share and its reset", () => {
    const rows = limitRows(usage, names, settings(), NOW);
    expect(rows.map((r) => [r.name, r.detail, r.level, r.muted])).toEqual([
      ["Claudio", "5 ore · 92% · reset 18:40", "near", false],
      ["Claudio", "settimanale · 61% · reset lun 09:00", "under", false],
      ["Codex 2", "settimanale · 100% · reset 17:00", "reached", false],
    ]);
    // The meter's colour follows the threshold the person set.
    expect(limitRows(usage, names, settings({ limitThreshold: 60 }), NOW).map((r) => r.level)).toEqual(["near", "near", "reached"]);
    expect(limitRows(usage, names, settings({ limitThreshold: 95 }), NOW).map((r) => r.level)).toEqual(["under", "under", "reached"]);
    expect(limitRows(null, names, settings(), NOW)).toEqual([]);
    const out = html(fakeStore());
    expect(out).toContain('data-mark="claude"');
    expect(out).toContain("<b>Claudio</b><small>5 ore · 92% · reset 18:40</small>");
    expect(out).toContain('data-level="near" style="width:92%"');
    expect(out).toContain('data-level="reached" style="width:100%"');
    expect(out.match(/>Silenzia<\/button>/g)).toHaveLength(3);
    expect(windowWords({ kind: "weekly", model: "Fable" })).toBe("settimanale · Fable");
    expect(windowWords({ kind: "other" })).toBe("crediti");
    expect(resetWords(new Date(2027, 0, 4, 9, 0).getTime(), NOW)).toMatch(/^4 gen/);
  });

  it("groups the windows by provider, and lists all, those from the threshold up, or the silenced ones", () => {
    const claudio = { provider: "claude", account: "claude:default", window: "five_hour", resetsAt: TODAY_1840 };
    const s = settings({ muted: [claudio] });
    const draw = (filter: "all" | "over" | "muted") => renderToStaticMarkup(createElement(NotificationPage, { store: fakeStore(s), settings: s, rows: limitRows(usage, names, s, NOW), now: NOW, tab: "limiti", filter }));
    const lines = (out: string) => [...out.matchAll(/<b>([^<]+)<\/b><small>([^<]+)<\/small><\/span><span class="st-notif-meter"/g)].map((m) => `${m[1]} ${m[2]}`);
    const all = draw("all");
    expect(lines(all)).toEqual(["Claudio 5 ore · 92% · reset 18:40", "Claudio settimanale · 61% · reset lun 09:00", "Codex 2 settimanale · 100% · reset 17:00"]);
    // A card for each provider, in the order of its first account, with how much it holds.
    expect([...all.matchAll(/class="st-nt-provider-head">.*?<b>([^<]+)<\/b><small>([^<]+)<\/small>/g)].map((m) => `${m[1]}: ${m[2]}`)).toEqual(["Claude: 1 account · 2 finestre", "Codex: 1 account · 1 finestra"]);
    expect(all).toContain("<b>2 finestre</b> dal 90% in su · 1 silenziata");
    expect(lines(draw("over"))).toEqual(["Claudio 5 ore · 92% · reset 18:40", "Codex 2 settimanale · 100% · reset 17:00"]);
    expect(lines(draw("muted"))).toEqual(["Claudio 5 ore · 92% · reset 18:40"]);
    // Nothing to list says so; no account with limits, and there is nothing to choose among.
    const none = settings({ limitThreshold: 95 });
    const quiet = renderToStaticMarkup(createElement(NotificationPage, { store: fakeStore(none), settings: none, rows: limitRows(usage, names, none, NOW).filter((r) => r.level === "under"), now: NOW, tab: "limiti", filter: "over" }));
    expect(quiet).toContain("Nessuna finestra dal 95% in su.");
    const empty = renderToStaticMarkup(createElement(NotificationPage, { store: fakeStore(), settings: settings(), rows: [], now: NOW, tab: "limiti" }));
    expect(empty).toContain("Nessun account riporta ancora i suoi limiti.");
    expect(empty).not.toContain("Finestre mostrate");
    // The filter is the page's own: choosing one is said to who holds it.
    const chosen: string[] = [];
    const tree = hosts(createElement(NotificationPage, { store: fakeStore(), settings: settings(), rows: limitRows(usage, names, settings(), NOW), now: NOW, tab: "limiti", onFilter: (f: string) => chosen.push(f) }));
    const box = tree.find((n) => n.props.role === "radiogroup" && n.props["aria-label"] === "Finestre mostrate")!;
    hosts(box.props.children).find((n) => n.props.role === "radio" && text(n) === "Sopra la soglia")!.props.onClick();
    expect(chosen).toEqual(["over"]);
  });

  it("«Silenzia» adds the window with its reset, «Riattiva» takes it off by key", () => {
    const store = fakeStore();
    page(store).button("Silenzia Claudio, 5 ore · 92% · reset 18:40").props.onClick();
    const claudio = { provider: "claude", account: "claude:default", window: "five_hour", resetsAt: TODAY_1840 };
    expect(store.sent.pop()).toEqual([{ mute: { add: [claudio], remove: [] } }, undefined]);
    expect(store.settings.muted).toEqual([claudio]);
    // Now it reads «Riattiva», the others still «Silenzia».
    const after = html(store);
    expect(after.match(/>Riattiva<\/button>/g)).toHaveLength(1);
    expect(after.match(/>Silenzia<\/button>/g)).toHaveLength(2);
    expect(after).toContain('class="st-row st-notif-account is-muted"');
    // A second account, then the first one back on: each by its own key.
    page(store).button("Silenzia Codex 2, settimanale · 100% · reset 17:00").props.onClick();
    expect(store.settings.muted).toHaveLength(2);
    page(store).button("Riattiva Claudio, 5 ore · 92% · reset 18:40").props.onClick();
    expect(store.sent.pop()).toEqual([{ mute: { add: [], remove: [notificationMuteKey(claudio)] } }, undefined]);
    expect(store.settings.muted).toEqual([{ provider: "codex", account: "codex:two", window: "secondary", resetsAt: NOW + 2 * 3_600_000 }]);
  });

  it("a mute ends with its reset, and one the snapshot no longer lists can still be taken off", () => {
    const claudio = { provider: "claude", account: "claude:default", window: "five_hour", resetsAt: TODAY_1840 };
    const gone = { provider: "codex", account: "codex:left", window: "primary", resetsAt: null };
    const s = settings({ muted: [claudio, gone] });
    expect(limitRows(usage, names, s, NOW).map((r) => [r.name, r.detail, r.muted])).toEqual([
      ["Claudio", "5 ore · 92% · reset 18:40", true],
      ["Claudio", "settimanale · 61% · reset lun 09:00", false],
      ["Codex 2", "settimanale · 100% · reset 17:00", false],
      ["codex:left", "silenziato", true],
    ]);
    // Past the reset the window can be said again: the row is back to «Silenzia».
    expect(limitRows(usage, names, s, TODAY_1840 + 1).find((r) => r.window === "five_hour")!.muted).toBe(false);
    const store = fakeStore(s);
    page(store).button("Riattiva codex:left, silenziato").props.onClick();
    expect(store.sent.pop()).toEqual([{ mute: { add: [], remove: [notificationMuteKey(gone)] } }, undefined]);
    expect(store.settings.muted).toEqual([claudio]);
    // A window without a reset is silenced until taken off.
    expect(mutePatch({ key: "k", provider: "grok", account: "grok:default", window: "credits", resetsAt: null }, true)).toEqual({
      mute: { add: [{ provider: "grok", account: "grok:default", window: "credits", resetsAt: null }], remove: [] },
    });
  });
});

describe("Settings › Notifiche: the capsule of the hero", () => {
  const rows = (s = settings()) => limitRows(usage, names, s, NOW);
  const state = (category: (typeof CATEGORY_ROWS)[number]["id"], s = settings()) => capsulePlan(category, s, rows(s), NOW);
  const said = (node: unknown) => renderToStaticMarkup(createElement("p", null, node as never));

  it("has a notification for every category, classed by the engine as that category", () => {
    for (const c of CATEGORY_ROWS) {
      for (const orchestraFinished of ["end", "each"] as const) {
        const sample = sampleOf(c.id, { orchestraFinished }, rows())!;
        expect(sample, c.id).not.toBeNull();
        expect(noticeClass(sample.topic).category, `${c.id}: ${sample.topic}`).toBe(c.id);
        expect(sample.notice.subject, c.id).toBeTruthy();
      }
    }
    expect(sampleOf("orchestra", { orchestraFinished: "end" }, [])!.topic).toBe("orchestra-finished");
    expect(sampleOf("orchestra", { orchestraFinished: "each" }, [])!.topic).toBe("orchestra-done");
  });

  it("comes out for the time «Durata» gives it; a request then stays as its mark", () => {
    const done = state("background");
    expect(done).toMatchObject({ state: "out", stayMs: lifeMs("info", "normal"), stays: false, notice: { severity: "info", subject: "Teaser Fumé" } });
    expect(said(done.caption)).toBe("<p><b>Completamenti in background</b> · resta 5 s</p>");
    expect(state("background", settings({ duration: "short" }))).toMatchObject({ stayMs: 3000 });
    expect(state("errors", settings({ duration: "long" }))).toMatchObject({ state: "out", stayMs: 16_000, notice: { severity: "error", word: "Fermata" } });
    const ask = state("ask");
    expect(ask).toMatchObject({ state: "out", stays: true, stayMs: 6000, notice: { severity: "block" } });
    expect(said(ask.caption)).toBe("<p><b>Domande e approvazioni</b> · si presenta per 6 s, poi resta come segno</p>");
  });

  it("stays in the notch with notifications off, a category off, or under «Non disturbare»", () => {
    expect(said(state("ask", settings({ enabled: false })).caption)).toContain("Notifiche spente.");
    expect(state("ask", settings({ enabled: false })).state).toBe("in");
    const off = state("errors", settings({ categories: { ...settings().categories, errors: false } }));
    expect(off.state).toBe("in");
    expect(said(off.caption)).toBe("<p><b>Errori</b> è spenta: resta nella chat, la capsula tace.</p>");
    // «Non disturbare»: nothing animated; what blocks passes as its mark alone, if let through.
    expect(state("background", settings({ dnd: "on" })).state).toBe("in");
    expect(state("ask", settings({ dnd: "on" }))).toMatchObject({ state: "rest", notice: { severity: "block" } });
    expect(state("ask", settings({ dnd: "on", dndPassBlocking: false })).state).toBe("in");
    // A timed one whose end has passed is over.
    expect(state("background", settings({ dnd: "hour", dndUntil: NOW - 1 })).state).toBe("out");
    expect(state("background", settings({ dnd: "hour", dndUntil: NOW + 1 })).state).toBe("in");
  });

  it("says the limit the threshold and the mutes leave it: the fullest window near the limit, else one at it, else nothing", () => {
    const near = state("limits");
    expect(near).toMatchObject({ state: "out", stayMs: lifeMs("warn", "normal"), stays: false });
    expect(sampleOf("limits", settings(), rows())).toMatchObject({
      topic: "limit-near",
      notice: { subject: "Claudio", sender: { kind: "provider", provider: "claude", account: "claude:default" }, usage: [{ label: "Claudio", pct: 92, window: "5 h", resetsAt: TODAY_1840 }] },
    });
    // Claudio's five hours silenced: what is left to say is the window at its limit.
    const muted = settings({ muted: [{ provider: "claude", account: "claude:default", window: "five_hour", resetsAt: TODAY_1840 }] });
    expect(sampleOf("limits", muted, rows(muted))).toMatchObject({ topic: "limit-reached", notice: { subject: "Codex 2", usage: [{ pct: 100, window: "settimana" }] } });
    // A lower threshold brings the week in; the fullest one under the limit still speaks.
    expect(sampleOf("limits", settings({ limitThreshold: 60 }), rows(settings({ limitThreshold: 60 })))!.notice.usage![0]).toMatchObject({ pct: 92 });
    // Nothing from the threshold up, or no account with limits: silent, and it says which.
    const calm = rows().filter((r) => r.level === "under");
    expect(capsulePlan("limits", settings(), calm, NOW)).toMatchObject({ state: "in", caption: "Nessuna finestra dal 90% in su da dire: la capsula tace." });
    expect(capsulePlan("limits", settings(), [], NOW)).toMatchObject({ state: "in", caption: "Nessun account riporta ancora i suoi limiti: la capsula tace." });
  });
});

describe("Settings › Notifiche › Sul mio iPhone", () => {
  const installationId = Buffer.alloc(16, 1).toString("base64url");
  const peerPin = Buffer.alloc(32, 2).toString("base64url");
  const device = mobilePushDeviceSchema.parse({
    installationId, peerPin, revision: 42, state: "verified", env: "development", settings: {},
  });
  const computers = { view: async () => ({ visitors: [{ id: peerPin, name: "Telefono di prova" }] }) };
  const home = { platform: "darwin", computers };
  afterEach(() => vi.unstubAllGlobals());

  it("only exposes the section and search result on the owning Mac", () => {
    const found = () => searchSettings("iPhone").find(r => r.row === "notifications-iphone");
    for (const cadregaDesktop of [undefined, { ...home, computer: "Mini" }, { ...home, platform: "linux" }, { platform: "darwin" }]) {
      vi.stubGlobal("window", { cadregaDesktop });
      expect(mobileOwner()).toBe(false);
      expect(found()).toBeUndefined();
    }
    vi.stubGlobal("window", { cadregaDesktop: home });
    expect(mobileOwner()).toBe(true);
    expect(found()?.at).toEqual({ section: "notifications", tab: "categorie" });
    expect(html(fakeStore())).not.toContain("notifications-iphone");
    const empty = renderToStaticMarkup(createElement(EmptyPhones));
    expect(empty).toContain("Attiva le notifiche dall’app Cadrega su iPhone nei dettagli di questo Mac");
  });

  it("draws the independent master, four base categories and five optional switches, initially off", () => {
    const out = renderToStaticMarkup(createElement(PhoneRows, {
      phone: { device, name: "Telefono di prova" }, desktop: settings(), busy: false, now: NOW,
      configure: vi.fn(), remove: vi.fn(),
    }));
    expect(out.match(/role="switch"[^>]+aria-checked="false"/g)).toHaveLength(10);
    expect(PHONE_ROWS.map(r => r.id).sort()).toEqual([...MOBILE_PUSH_CATEGORIES].sort());
    for (const title of ["Verificato", "Risposta completata", "Domande", "Approvazioni", "Errori bloccanti",
      "Altri avvisi", "Nessun invio", "Disattiva", "Rimuovi"]) expect(out).toContain(title);
    for (const hidden of [installationId, peerPin]) expect(out).not.toContain(hidden);
  });

  it("explains temporary suspension, verification and the last redacted provider outcome", () => {
    expect(phoneState({ ...device, state: "pending" }, settings(), NOW).state).toBe("In attesa di verifica");
    expect(phoneState({ ...device, validUntilMs: NOW }, settings(), NOW)).toMatchObject({ verified: false, state: "Disattivato" });
    expect(phoneState(device, settings({ enabled: false }), NOW).reason).toContain("Mac disattivate");
    expect(phoneState(device, settings({ dnd: "on" }), NOW).reason).toBe("Quiete attiva");
    expect(phoneState(device, settings(), NOW, { available: false }).reason).toBe("Relay non disponibile");
    const current = { ...device, settings: mobilePushSettingsSchema.parse({ enabled: true, categories: { approval: true } }) };
    const status = { available: true, lastOutcome: { code: "accepted" as const, at: NOW } };
    expect(phoneState(current, settings(), NOW, status).last).toContain("Accettato da APNs");
    const out = renderToStaticMarkup(createElement(PhoneRows, {
      phone: { device: current, name: "Telefono", status }, desktop: settings({ categories: { ...settings().categories, ask: false } }),
      busy: false, now: NOW, configure: vi.fn(), remove: vi.fn(),
    }));
    expect(out).toContain("Attiva «Domande e approvazioni»");
    expect(out).toContain('aria-checked="true" aria-label="Approvazioni su Telefono"');
    expect(out).toContain('aria-checked="false" aria-label="Domande su Telefono"');
  });

  it("reads only public metadata and writes targeted CAS patches, without any delivery RPC", async () => {
    vi.stubGlobal("window", { cadregaDesktop: home });
    const request = vi.fn()
      .mockResolvedValueOnce({ ok: true, devices: [device] })
      .mockResolvedValueOnce({ mobile: { 42: { available: false } } })
      .mockResolvedValue({ ok: true });
    const client = { request } as unknown as Client;
    expect(await readPhones(client)).toEqual([{ device, name: "Telefono di prova", status: { available: false } }]);
    await changePhone(client, device, { categories: { question: true } });
    await changePhone(client, device, { enabled: false });
    await changePhone(client, device, "remove");
    expect(request.mock.calls.map(([cmd]) => cmd)).toEqual([
      { method: "mobile.push.devices" }, { method: "notifications.settings.read" },
      { method: "mobile.push.configure", installationId, expectedRevision: 42, patch: { categories: { question: true } } },
      { method: "mobile.push.configure", installationId, expectedRevision: 42, patch: { enabled: false } },
      { method: "mobile.push.remove", installationId, expectedRevision: 42 },
    ]);
  });
});

describe("Settings › Notifiche: through the real store", () => {
  it("a control's patch is what the core is asked, and the page shows it at once", async () => {
    let held = settings();
    let revision = 0;
    const asked: unknown[] = [];
    const client = {
      error: { set: vi.fn() },
      request: vi.fn(async (command: { method: string; patch?: NotificationSettingsPatch }) => {
        asked.push(command);
        if (command.method === "notifications.settings.patch") held = applyNotificationPatch(held, notificationSettingsPatchSchema.parse(command.patch));
        return { settings: held, revision: ++revision, run: "r1" };
      }),
    } as unknown as Client;
    const store = notificationSettingsStore(client);
    await store.load();
    const draw = () => page({ settings: store.state.get(), sent: [], update: (patch, soon) => store.update(patch, soon) });
    draw().toggle("Promemoria").props.onClick();
    // Shown before the core answers.
    expect(store.state.get().categories.reminders).toBe(false);
    draw().button("Silenzia Codex 2, settimanale · 100% · reset 17:00").props.onClick();
    await vi.waitFor(() => expect(held.muted).toHaveLength(1));
    expect(asked).toEqual([
      { method: "notifications.settings.read" },
      { method: "notifications.settings.patch", patch: { categories: { reminders: false } } },
      { method: "notifications.settings.patch", patch: { mute: { add: [{ provider: "codex", account: "codex:two", window: "secondary", resetsAt: NOW + 2 * 3_600_000 }], remove: [] } } },
    ]);
    expect(store.state.get()).toEqual(held);
    expect(draw().button("Riattiva Codex 2, settimanale · 100% · reset 17:00")).toBeTruthy();
  });

  it("recovers saved settings after the first read fails while the core is starting", async () => {
    const pushes = new Set<(push: { type: string }) => void>();
    const request = vi.fn()
      .mockRejectedValueOnce(new Error("Core is starting"))
      .mockResolvedValueOnce({ settings: settings({ enabled: true }), revision: 0, run: "ready" });
    const store = notificationSettingsStore({ error: { set: vi.fn() }, pushes, request } as unknown as Client);
    await store.load();
    expect(store.state.get().enabled).toBe(false);
    pushes.forEach((heard) => heard({ type: "reset" }));
    await vi.waitFor(() => expect(store.state.get().enabled).toBe(true));
    expect(request).toHaveBeenCalledTimes(2);
  });

  // The store itself hears the core (no page listens for it): a change made in another window,
  // the capsule's own «Silenzia», is read again by every page that holds the store.
  it("reads again when the core says another window changed the settings, once it has been loaded", async () => {
    let held = settings();
    let reads = 0;
    const pushes = new Set<(push: { type: string }) => void>();
    const client = {
      error: { set: vi.fn() },
      pushes,
      request: vi.fn(async (command: { method: string }) => {
        if (command.method === "notifications.settings.read") reads++;
        return { settings: held, revision: reads, run: "r1" };
      }),
    } as unknown as Client;
    const store = notificationSettingsStore(client);
    expect(pushes.size).toBe(1);
    const say = (type: string) => pushes.forEach((heard) => heard({ type }));
    // Nobody reads it yet: nothing is asked for a store no page has loaded.
    say("notifications.settings.changed");
    expect(reads).toBe(0);
    await store.load();
    expect(reads).toBe(1);
    held = settings({ muted: [{ provider: "claude", account: "claude:default", window: "five_hour", resetsAt: TODAY_1840 }], duration: "long" });
    say("notifications.settings.changed");
    await vi.waitFor(() => expect(store.state.get().duration).toBe("long"));
    expect(store.state.get().muted).toHaveLength(1);
    expect(reads).toBe(2);
    // Other news of the core is not its business; the core starting again is.
    say("usage");
    expect(reads).toBe(2);
    say("reset");
    await vi.waitFor(() => expect(reads).toBe(3));
    // One listener for the client, however many pages ask for the store.
    expect(notificationSettingsStore(client)).toBe(store);
    expect(pushes.size).toBe(1);
  });
});
