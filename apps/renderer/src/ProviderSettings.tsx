import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Client, type Cell } from "@cadrega/client";
import { instanceId, type AccountNeed, type ModelSelection, type ProviderAccount, type VersionedProvider } from "@cadrega/contracts";
import { CxMenu, type CxItem } from "./CxMenu";
import { DefaultModels, DefaultModelSelect, exportLoadout } from "./settings/DefaultModels";
import { ProviderRelief } from "./ProviderRelief";
import { catalogModelLabel, modelStore, selectionFor } from "./models";
import {
  CODEX_PRESET,
  CLAUDE_PRESET,
  ANTIGRAVITY_PRESET,
  NATIVE_PRESETS,
  OWN_AGENT_PALETTE,
  PRESETS,
  cardPreset,
  freePreset,
  presetById,
  providerEntries,
  providerPlan,
  swatchOf,
  type ProviderEntry,
} from "./providers";
import { appearanceStore } from "./appearance";
import { useHolding } from "./settings/holding";
import { saveProviderPrefs } from "./providerState";
import { Icon, useCell } from "./ui";
import { providerUpdates } from "./notch/updates";
import { ProviderVersions } from "./settings/ProviderVersions";
import { ProviderSetupRow } from "./settings/ProviderRows";
import {
  CliProgress,
  Fold,
  KeyField,
  LineError,
  LineLive,
  LoginActions,
  LoginCode,
  PLAN_NAMES,
  REAL_PROVIDERS,
  SIGN_IN,
  cliUsable,
  deviceName,
  entryName,
  freeName,
  isRealProvider,
  phaseLabel,
  providerName,
  rowState,
  useProviderSetup,
  type LoginAttempt,
} from "./settings/cliParts";
import { Button, Dialog, Field, SectionTabs, Segmented, Switch, useSettingsNav, useSettingsToast } from "./settings/controls";
import { getLocale, intlLocale, subscribeLocale, t, tPlural, type ActiveLocale } from "./i18n";
import { dropIndex, limitLines, orderAfterMove, slotOffsets, type Box, type LimitLine } from "./settings/providerCards";
import "./settings/provider-cards.css";

type AccountDraft = {
  provider: "codex" | "claude" | "antigravity";
  kind: "account" | "apiKey";
  name: string;
  preset: string;
  storage: "keyring" | "file";
  apiKey: string;
};
const originalPreset = (entry: ProviderEntry) =>
  entry.provider === "antigravity"
    ? ANTIGRAVITY_PRESET
    : entry.provider === "claude"
      ? CLAUDE_PRESET
      : entry.provider === "opencode" || entry.provider === "mistral"
        ? NATIVE_PRESETS[entry.provider]!
        : CODEX_PRESET;
const isApiKey = (account: ProviderAccount | undefined) => account?.provider === "claude" && account.kind === "apiKey";
/** Mistral Vibe signed in with an API key (its `vibe-acp --setup`, or MISTRAL_API_KEY), not a Mistral plan. */
const mistralKey = (entry: ProviderEntry, usagePlan?: string) => entry.provider === "mistral" && providerPlan(entry, usagePlan) === "API key";

/**
 * How an account signs in and where its credentials are kept, for the «Accesso» line of its own
 * view: «CLI del Mac», «Account · Portachiavi», «Account Google», «Chiave API di Anthropic».
 */
function identityOf(entry: ProviderEntry, attempt: LoginAttempt | undefined, usagePlan?: string) {
  const a = entry.account;
  if (attempt?.status === "pending") return attempt.requiresCode ? t("settings.providers.meta.loginPendingCode") : t("settings.providers.meta.loginPending");
  // Mistral Vibe has no account of Cadrega's: its usage says whether it runs on a key.
  if (mistralKey(entry, usagePlan)) return t("settings.providers.identity.mistralApiKey");
  if (!a) return entry.provider === "demo" ? t("settings.providers.meta.demo") : t("settings.setup.tag.macCli", { device: deviceName(t) });
  if (isApiKey(a)) return t("settings.providers.identity.apiKey");
  if (!a.managed) return t("settings.setup.tag.macCli", { device: deviceName(t) });
  const where = a.provider === "antigravity" ? t("settings.providers.identity.google") : a.storage === "file" ? t("settings.providers.identity.file") : t("settings.providers.identity.keyring");
  return a.email ? `${a.email} · ${where}` : where;
}

/**
 * Under an account's name: the subscription it signs in with («ChatGPT Pro», «Claude Max»), and
 * before it the provider's name once the account is called something else («Codex · ChatGPT Pro»).
 */
function captionOf(entry: ProviderEntry, usagePlan?: string) {
  const a = entry.account,
    label = providerName(entry.provider);
  if (entry.provider === "demo") return t("settings.providers.meta.demo");
  const family = PLAN_NAMES[entry.provider] ?? label,
    plan = providerPlan(entry, usagePlan);
  // A key's account is told by its key, whatever it is called.
  if (isApiKey(a)) return t("settings.providers.caption.apiKey");
  if (mistralKey(entry, usagePlan)) return t("settings.providers.caption.mistralApiKey");
  const sub = plan && plan !== "API key" ? `${family} ${plan}` : (a?.email ?? ((SIGN_IN as readonly string[]).includes(entry.provider) ? family : t("settings.setup.tag.macCli", { device: deviceName(t) })));
  return entryName(entry) === label || sub === label ? sub : `${label} · ${sub}`;
}

/**
 * What an account needs, as its row says it: read from the core's one field (`Client.accountNeeds`,
 * the `accounts` push), which the island's standing notice reads too (docs/notch.md).
 */
export const needWord = (need: AccountNeed) => t(`settings.providers.need.${need}`);

/** The language as a cell: the page draws again when it changes, and its parts read `t` as they draw. */
const LOCALE = { get: getLocale, subscribe: subscribeLocale } as unknown as Cell<ActiveLocale>;

/**
 * The state of an account in a word, for its card and its own view. `ok` is what «collegati» counts.
 */
export function lineState(entry: ProviderEntry, signing: LoginAttempt | undefined, need?: AccountNeed): { word: string; tone: "on" | "pending" | "off" | "warn"; ok: boolean } {
  const a = entry.account;
  if (signing) return { word: t(signing.requiresCode ? "settings.setup.say.signingCode" : "settings.setup.say.signing"), tone: "pending", ok: false };
  if (a && !a.enabled) return { word: t("settings.providers.state.off"), tone: "off", ok: false };
  if (need) return { word: needWord(need), tone: "warn", ok: false };
  if (a?.managed && a.state !== "connected") return { word: isApiKey(a) ? t("settings.providers.apiKey.missing") : t("settings.providers.loginRequired"), tone: "warn", ok: false };
  if (a && a.state !== "connected") return { word: t("settings.providers.state.unavailable"), tone: "warn", ok: false };
  if (entry.hidden) return { word: t("settings.providers.row.hidden"), tone: "off", ok: true };
  // Signed in, its models not listed (yet): connected, which is all that can be said of it.
  if (!entry.ready) return { word: t("settings.setup.tag.connected"), tone: "on", ok: true };
  return { word: t("settings.onboarding.say.ready"), tone: "on", ok: true };
}
/**
 * A default sign-in that is not there (the CLI's own never signed in, Gemini's first never
 * connected): not an account to list. Its provider is said once, under «Altri provider», or not at
 * all when another account of it works.
 */
export const notAnAccount = (entry: ProviderEntry) => entry.id === `${entry.provider}:default` && !entry.ready && !!entry.account && entry.account.enabled && entry.account.state !== "connected";
/** The accounts the page lists, and the real providers none of them stands for. */
export function providerRows(entries: readonly ProviderEntry[]) {
  const listed = entries.filter((e) => (e.ready || e.account) && !notAnAccount(e));
  return { listed, unconfigured: REAL_PROVIDERS.filter((id) => !listed.some((e) => e.provider === id)) };
}

/** A window that is the account's own, not one model's («Week · Opus»): what its card shows. */
const modelOf = (line: LimitLine) => /^Week · (.+)$/.exec(line.label)?.[1];
/**
 * A window of the account's own with nothing left: the account cannot run a chat until it refills.
 * (A model's week alone being empty leaves the account working with its other models.)
 */
export const fullWindow = (lines: readonly LimitLine[]) => lines.find((line) => line.used >= 100 && !modelOf(line));

/** «18:20», or «lun 09:00» past today. */
const when = (ms: number) => {
  const d = new Date(ms),
    today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString(intlLocale(), today ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
};
/**
 * What a card says of a limit that is reached. The account's own window with nothing left: said
 * under the card («Limite raggiunto»), and here for whoever does not see it. Only a model's week
 * empty: the account still works with its other models, and a tag beside its name names the model
 * («Fable al limite fino a…»).
 */
function limitWords(lines: readonly LimitLine[]): { tag?: string; said: string } | undefined {
  const full = fullWindow(lines);
  if (full) return { said: full.resetsAt ? t("settings.providers.limit.reachedInlineUntil", { when: when(full.resetsAt) }) : t("settings.providers.limit.reachedInline") };
  const model = lines.find((line) => line.used >= 100 && modelOf(line));
  if (!model) return undefined;
  const tag = model.resetsAt ? t("settings.providers.limit.modelReachedUntil", { model: modelOf(model)!, when: when(model.resetsAt) }) : t("settings.providers.limit.modelReached", { model: modelOf(model)! });
  return { tag, said: tag };
}

/** A window's name as `limitLines` writes it («Week · Opus», «5 hours»), in the page's language. */
function limitLabel(label: string) {
  const week = /^Week(?: · (.+))?$/.exec(label),
    hours = /^(\d+) hours$/.exec(label);
  if (week) return week[1] ? `${t("settings.providers.limit.window.week")} · ${week[1]}` : t("settings.providers.limit.window.week");
  if (hours) return tPlural("settings.providers.limit.window.hours", Number(hours[1]));
  if (label === "Session") return t("settings.providers.limit.window.session");
  if (label === "Month") return t("settings.providers.limit.window.month");
  if (label === "Budget") return t("settings.providers.limit.window.budget");
  if (label === "Credits") return t("settings.providers.limit.window.credits");
  return label;
}

/** «Si azzera fra 2 h 15 min» within a day, «Si azzera lunedì alle 10:00» after it. */
export function resetWords(at: number, now: number) {
  const left = at - now;
  if (left <= 60_000) return t("settings.providers.limit.resetsSoon");
  if (left < 24 * 3_600_000) {
    const hours = Math.floor(left / 3_600_000),
      minutes = Math.floor((left % 3_600_000) / 60_000);
    const time = hours && minutes ? t("settings.providers.limit.span.hm", { hours, minutes }) : hours ? t("settings.providers.limit.span.h", { hours }) : t("settings.providers.limit.span.m", { minutes });
    return t("settings.providers.limit.resetsIn", { time });
  }
  const d = new Date(at);
  return t("settings.providers.limit.resetsOn", { day: d.toLocaleDateString(intlLocale(), { weekday: "long" }), time: d.toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" }) });
}

/**
 * A window as a row of ticks: its name, how much of it is used, the figure; in an account's own
 * view, when it refills. The ticks are neutral, like the whole page (provider-cards.css `.pvx-track`).
 */
function Meter({ line, now, full = false }: { line: LimitLine; now: number; full?: boolean }) {
  const label = limitLabel(line.label),
    resets = line.resetsAt ? resetWords(line.resetsAt, now) : "";
  return (
    <span className="pvx-meter" title={[t("settings.providers.limit.used", { window: label, used: line.used }), resets].filter(Boolean).join(" · ")}>
      <span className="pvx-meter-label">{label}</span>
      <span className="pvx-track" role="meter" aria-label={t("settings.providers.limit.meter", { window: label })} aria-valuenow={line.used} aria-valuemin={0} aria-valuemax={100}>
        <span style={{ width: `${line.used}%` }} />
      </span>
      <strong>{line.used}%</strong>
      {full && <small>{resets}</small>}
    </span>
  );
}

/** What «Aggiungi account» adds in one press. */
const QUICK = [
  { id: "codex", provider: "codex", kind: "account" },
  { id: "claude", provider: "claude", kind: "account" },
  { id: "claude-key", provider: "claude", kind: "apiKey" },
  { id: "antigravity", provider: "antigravity", kind: "account" },
] as const;

/**
 * Settings › Provider e modelli. Its head says what a new chat starts with and adds an account; its
 * three tabs are Account (a card for every account, with its limits as ticks, and under them the
 * providers nobody connected yet), Modelli and Versioni. One engine across them
 * (settings/cliParts.tsx `useProviderSetup`): what is being installed, updated or signed in is said
 * on its own card or row and nowhere else, so nothing on the page moves or waits for it.
 */
export function ProviderSettings({ client, initialAccount, onChoose }: { client: Client; initialAccount?: string; onChoose?: (selection: ModelSelection) => void }) {
  const { activeTab, setActiveTab, subView, setSubView, closeSettings } = useSettingsNav();
  const toast = useSettingsToast();
  useCell(LOCALE);
  const accountTab = !activeTab || activeTab === "account";
  const store = modelStore(client),
    catalog = useCell(store.catalog),
    read = useCell(store.readState),
    loadout = useCell(store.loadout),
    prefs = useCell(appearanceStore(client).state).providers,
    usage = useCell(client.usage),
    needs = useCell(client.accountNeeds);
  const versionStore = providerUpdates(client),
    versions = useCell(versionStore.versions);
  const { setup, doing, errors, logins, codes, keys } = useProviderSetup(client);
  const accounts = useCell(setup.accounts);
  const usageOf = (id: string) => usage?.accounts.find((a) => a.instanceId === id);
  const usagePlan = (id: string) => usageOf(id)?.limits?.plan;
  const versionOf = (provider: string) => versions?.versions.find((v) => v.provider === provider);
  // «Si azzera fra 2 h 15 min» moves with the half minute and with each new reading.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => setNow(Date.now()), [usage]);
  const entries = useMemo(
    // The catalog's accounts, and those only the account list has (a core whose catalog leaves one out).
    () => providerEntries(accounts ? { ...catalog, accounts: [...(catalog.accounts ?? []), ...accounts.filter((a) => !catalog.accounts?.some((b) => b.id === a.id))] } : catalog, prefs),
    [catalog, accounts, prefs],
  );
  const { listed, unconfigured } = useMemo(() => providerRows(entries), [entries]);
  const [selected, setSelected] = useState<string | null>(initialAccount ?? null);
  /** The account whose name is being written, from its menu's «Rinomina». */
  const [renaming, setRenaming] = useState<string | null>(null);
  const openAccount = (id: string, rename = false) => {
    setSelected(id);
    setRenaming(rename ? id : null);
    if (!accountTab) setActiveTab("account");
    setSubView(`account/${id}`);
  };
  // An account address from the island is consumed once, when its catalog entry arrives.
  const opening = useRef(initialAccount);
  useEffect(() => {
    const id = opening.current;
    if (!accountTab) opening.current = undefined;
    else if (id && listed.some((entry) => entry.id === id)) {
      opening.current = undefined;
      setSubView(`account/${id}`);
    }
  }, [listed, accountTab, setSubView]);
  useEffect(() => {
    void store.load();
    versionStore.load();
    // The accounts, and the sign-ins the core still holds from before this page.
    void setup.resume().catch(() => {});
  }, [store, versionStore, setup]);
  const [adding, setAdding] = useState<AccountDraft | null>(null);
  const [addMenu, setAddMenu] = useState<HTMLElement | null>(null);
  const [addError, setAddError] = useState("");
  const [editingKey, setEditingKey] = useState<ProviderEntry | null>(null);
  const [keyError, setKeyError] = useState("");
  const [rechecking, setRechecking] = useState(false);
  /** The account whose «⋯» is open. */
  const [menu, setMenu] = useState<{ anchor: HTMLElement; id: string } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // What a close of Settings would lose (settings/holding.ts): the page is kept while it holds it.
  useHolding({ kind: "sign-in", status: [...logins.values()].some((a) => a.status === "pending") ? "pending" : null });
  useHolding({ kind: "sign-in code", code: Object.values(codes).join("") });
  useHolding({ kind: "account draft", open: adding !== null || Object.values(keys).some(Boolean) });

  /** «Rileva di nuovo»: the accounts and the catalog read again, the computer looked at again. */
  const recheck = async () => {
    if (rechecking) return;
    setRechecking(true);
    await Promise.allSettled([setup.reread(), versionStore.check(true)]);
    if (mounted.current) setRechecking(false);
  };

  const order = (ids: string[]) => saveProviderPrefs(client, { order: ids });
  // A move is among the cards the page shows, as a drag is: an account with no card (a provider
  // that does not answer) keeps its place after them and is never a step of its own.
  const move = (id: string, by: number) => {
    const cards = listed.map((e) => e.id),
      from = cards.indexOf(id),
      to = from + by;
    if (from < 0 || to < 0 || to >= cards.length) return;
    order(orderAfterMove(cards, entries.map((e) => e.id), from, to));
  };
  // Colours not chosen yet are the free ones in turn: saving one would shift the
  // rest, so every account's colour is written down together.
  const colours = () => Object.fromEntries(entries.flatMap((e) => (e.preset ? [[e.id, e.preset.id]] : []))) as Record<string, string>;
  const setColor = (id: string, preset: string) => saveProviderPrefs(client, { colors: { ...colours(), [id]: preset } });
  /** Back to the provider's own colour, none written down: OpenCode's graphite, Mistral's orange, their sub-agents' own palette. */
  const clearColor = (id: string) => saveProviderPrefs(client, { colors: Object.fromEntries(Object.entries(colours()).filter(([account]) => account !== id)) });
  const toggleHidden = (id: string) =>
    saveProviderPrefs(client, {
      hidden: prefs.hidden.includes(id) ? prefs.hidden.filter((h) => h !== id) : [...prefs.hidden, id],
    });
  const rename = (entry: ProviderEntry, name: string) => {
    const next = name.trim();
    if (!next || next === entry.name) return;
    void setup.perform(entry.id, async () => {
      await client.request({ method: "accounts.update", accountId: entry.id, name: next });
      await setup.reread(entry.id);
    });
  };
  const enable = (a: ProviderAccount) =>
    void setup.perform(a.id, async () => {
      await client.request({ method: "accounts.update", accountId: a.id, enabled: !a.enabled });
      await setup.reread(a.id);
    });
  /** An account's sign-in from its card: what runs it installed first where it is missing and Cadrega can. */
  const signInRow = async (a: ProviderAccount) => {
    const provider = (a.provider ?? "codex") as VersionedProvider;
    const v = versionOf(provider);
    if (v && !cliUsable(v) && v.canInstall) {
      await setup.install(provider, provider, false);
      const after = versionStore.versions.get()?.versions.find((x) => x.provider === provider);
      if (!after || !cliUsable(after)) return;
    }
    await setup.signInAccount(a);
  };
  /** The account whose model new chats start on: the default shortcut's. */
  const defaultSlot = loadout.slots[loadout.defaultSlot];
  const defaultId = defaultSlot ? instanceId(defaultSlot) : undefined;
  /**
   * «Usa per le nuove chat»: the shortcut that already has a model of this account becomes the
   * default; with none, its first model takes the first free shortcut (or the default one's place
   * when all five are taken) and becomes it.
   */
  const makeDefault = (entry: ProviderEntry) => {
    const slots = [...loadout.slots];
    let at = slots.findIndex((s) => s && instanceId(s) === entry.id);
    if (at < 0) {
      const model = catalog.models.find((m) => instanceId(m) === entry.id && m.isDefault) ?? catalog.models.find((m) => instanceId(m) === entry.id);
      if (!model) return;
      at = slots.indexOf(null);
      if (at < 0) at = loadout.defaultSlot;
      slots[at] = selectionFor(model);
    }
    store.save({ ...loadout, slots, defaultSlot: at });
    const model = catalog.models.find((m) => slots[at] && instanceId(m) === entry.id && m.model === slots[at]!.model);
    toast(t("settings.providers.toast.defaultSet", { model: model ? catalogModelLabel(model) : entryName(entry) }));
  };

  /* «Aggiungi account», in one press: the account is made with the next free name and colour, and
     its sign-in begins on its own card; a key's account opens on its field. */
  const quickAdd = async (provider: AccountDraft["provider"], kind: AccountDraft["kind"]) => {
    setAddMenu(null);
    setAddError("");
    try {
      const real = provider as VersionedProvider;
      // Nothing of this provider yet: its own row under «Altri provider» does it all (installs what is missing, signs in).
      if (kind === "account" && unconfigured.includes(real))
        return void (rowState(real, versionOf(real), catalog) === "missing" && versionOf(real)?.canInstall ? setup.install(real) : setup.signIn(real));
      const account = await setup.add(provider, freeName(entries, provider), { kind });
      saveProviderPrefs(client, { colors: { ...colours(), [account.id]: freePreset(entries) } });
      await setup.listAccounts();
      if (kind === "apiKey") setup.keyField(account.id, true);
      else await signInRow(account);
    } catch (failure) {
      if (!mounted.current) return;
      setAddError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  const addItems = (): CxItem[] => [
    { kind: "heading", label: t("settings.providers.addAnAccount") },
    ...QUICK.map(
      (q): CxItem => ({
        key: q.id,
        label: q.kind === "apiKey" ? t("settings.providers.quick.claudeKey") : providerName(q.provider),
        glyph: <ProviderRelief provider={q.provider} size={20} />,
        trailing: <span className="cx-item-value">{q.kind === "apiKey" ? t("settings.providers.apiKey.anthropic") : t("settings.onboarding.act.signInWith", { name: PLAN_NAMES[q.provider]! })}</span>,
        attrs: { "data-add": q.id },
        onSelect: () => void quickAdd(q.provider, q.kind),
      }),
    ),
    { kind: "separator" },
    {
      key: "more",
      label: t("settings.providers.quick.more"),
      icon: "settings",
      attrs: { "data-add": "more" },
      onSelect: () => {
        setAddMenu(null);
        setAdding({ provider: "claude", kind: "account", name: freeName(entries, "claude"), preset: freePreset(entries), storage: "keyring", apiKey: "" });
      },
    },
  ];

  /* Drag: the card follows the pointer, the others slide into their new slots;
     on release the new order is saved. A press that does not move opens it. */
  const grid = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ id: string; from: number; to: number; x: number; y: number; dx: number; dy: number; boxes: Box[]; moved: boolean } | null>(null);
  const press = (e: React.PointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const cards = [...(grid.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])];
    const boxes = cards.map((c) => {
      const r = c.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    });
    const from = listed.findIndex((l) => l.id === id);
    setDrag({ id, from, to: from, x: e.clientX, y: e.clientY, dx: 0, dy: 0, boxes, moved: false });
  };
  const follow = (e: React.PointerEvent) => {
    if (!drag) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    // Under five points it is still a press.
    if (!drag.moved && dx * dx + dy * dy < 25) return;
    const box = drag.boxes[drag.from]!;
    setDrag({ ...drag, dx, dy, moved: true, to: dropIndex(drag.boxes, box.left + box.width / 2 + dx, box.top + box.height / 2 + dy) });
  };
  const release = () => {
    if (!drag) return;
    // The cards the drag began among are still these: if the catalog changed them meanwhile,
    // its places are of another list, and nothing is saved.
    const same = listed.length === drag.boxes.length && listed[drag.from]?.id === drag.id;
    if (same && drag.moved && drag.from !== drag.to)
      order(
        orderAfterMove(
          listed.map((l) => l.id),
          entries.map((e) => e.id),
          drag.from,
          drag.to,
        ),
      );
    if (same && !drag.moved) openAccount(drag.id);
    setDrag(null);
  };
  const offsets = drag?.moved ? slotOffsets(drag.boxes, drag.from, drag.to) : null;

  const real = listed.filter((e) => isRealProvider(e.provider));
  const states = new Map(listed.map((e) => [e.id, lineState(e, logins.get(e.id)?.status === "pending" ? logins.get(e.id) : undefined, needs[e.id])] as const));
  // What the heading counts: real accounts only, never the demo.
  const readyCount = real.filter((e) => states.get(e.id)!.ok).length;
  const settled = read !== "reading";
  const limitsOf = (id: string) => limitLines(usageOf(id)?.limits);
  const anyUsage = real.some((e) => states.get(e.id)!.ok && limitsOf(e.id).length > 0);

  /** What the account's «⋯» offers: its view, its place among new chats and in the picker, and what turns it off or takes it away. */
  const accountItems = (entry: ProviderEntry): CxItem[] => {
    const a = entry.account,
      at = listed.indexOf(entry),
      s = states.get(entry.id)!;
    return [
      { kind: "heading", label: entryName(entry) },
      { key: "manage", label: t("settings.providers.menu.manage"), icon: "settings", attrs: { "data-menu-act": "manage" }, onSelect: () => openAccount(entry.id) },
      ...(s.ok && entry.ready && defaultId !== entry.id ? [{ key: "default", label: t("settings.providers.menu.useForNew"), icon: "star", attrs: { "data-menu-act": "default" }, onSelect: () => makeDefault(entry) } as CxItem] : []),
      ...(a?.managed ? [{ key: "rename", label: t("settings.providers.menu.rename"), icon: "edit", attrs: { "data-menu-act": "rename" }, onSelect: () => openAccount(entry.id, true) } as CxItem] : []),
      { key: "hidden", label: entry.hidden ? t("settings.providers.menu.show") : t("settings.providers.menu.hide"), icon: entry.hidden ? "eye" : "eyeOff", attrs: { "data-menu-act": "hidden" }, onSelect: () => toggleHidden(entry.id) },
      ...(at > 0 ? [{ key: "earlier", label: t("settings.providers.detail.moveEarlier"), icon: "moveUp", onSelect: () => move(entry.id, -1) } as CxItem] : []),
      ...(at < listed.length - 1 ? [{ key: "later", label: t("settings.providers.detail.moveLater"), icon: "moveDown", onSelect: () => move(entry.id, 1) } as CxItem] : []),
      ...(a?.managed
        ? [
            { kind: "separator" } as CxItem,
            { key: "enable", label: a.enabled ? t("settings.providers.detail.turnOffAccount") : t("settings.providers.detail.turnOnAccount"), icon: "power", disabled: !!doing[entry.id] || !!logins.get(entry.id), attrs: { "data-menu-act": "enable" }, onSelect: () => enable(a) } as CxItem,
            { key: "remove", label: t("settings.providers.remove.account"), icon: "trash", attrs: { "data-menu-act": "remove" }, onSelect: () => openAccount(entry.id) } as CxItem,
          ]
        : []),
    ];
  };

  /** An account as a card: what it is on top (pressed, it opens; dragged, it moves), its limits or what it needs under it. */
  const card = (entry: ProviderEntry, i: number) => {
    const a = entry.account,
      id = entry.id,
      s = states.get(id)!,
      attempt = logins.get(id),
      signing = attempt?.status === "pending",
      need = needs[id],
      v = versionOf(entry.provider),
      busy = doing[id],
      cli = doing[entry.provider],
      // What runs the account being installed for its sign-in: said on the cards it is for.
      working = !s.ok && (cli === "install" || cli === "update" || cli === "refresh"),
      lines = limitsOf(id),
      full = fullWindow(lines),
      limit = limitWords(lines),
      name = entryName(entry),
      main = defaultId === id,
      error = errors[id] ?? attempt?.notice ?? (attempt?.status === "failed" ? attempt.error || t("settings.providers.error.loginFailed") : undefined),
      dragging = drag?.moved && drag.id === id,
      // The offsets are of the cards as the drag found them: one the catalog adds meanwhile
      // has none, and stays where it is.
      slot = offsets?.[i],
      shift = dragging ? `translate(${drag!.dx}px, ${drag!.dy}px)` : slot ? `translate(${slot.x}px, ${slot.y}px)` : undefined;
    const missing = !!a?.managed && !!v && !cliUsable(v) && !!v.canInstall;
    /** A word, a line under it, and the one press that answers it. */
    const problem = (word: string, sub: string, action?: ReactNode) => (
      <div className="pvx-problem">
        <span className="pvx-copy">
          <b>{word}</b>
          {sub && <small>{sub}</small>}
        </span>
        {action}
      </div>
    );
    let lower: ReactNode;
    if (working) lower = problem(name, "", <LineLive>{phaseLabel(v, cli, t)}</LineLive>);
    else if (signing && attempt) lower = problem(t("settings.providers.signing"), t(attempt.requiresCode ? "settings.providers.signingCode" : "settings.providers.signingBrowser"), <span className="pvx-problem-acts"><LoginActions attempt={attempt} busy={!!busy} onReopen={() => setup.reopen(id)} onCancel={() => void setup.cancelSignIn(id)} /></span>);
    else if (busy || attempt?.status === "completed")
      lower = problem(s.word, "", <LineLive>{busy === "signin" ? t("settings.setup.live.opening") : busy === "work" ? t("settings.setup.live.working") : t("settings.onboarding.live.connecting")}</LineLive>);
    else if (a && !a.enabled)
      lower = problem(
        s.word,
        "",
        a.managed ? (
          <button type="button" className="pvx-act" data-row-act="enable" onClick={() => enable(a)}>
            {t("settings.providers.row.reactivate")}
          </button>
        ) : undefined,
      );
    else if (a?.managed && isApiKey(a) && (a.state !== "connected" || need === "key"))
      lower = problem(
        s.word,
        "",
        !keys[id] && (
          <button type="button" className="pvx-act" data-row-act="key" onClick={() => setup.keyField(id, true)}>
            {t("settings.providers.row.enterKey")}
          </button>
        ),
      );
    else if (a?.managed && a.state !== "connected")
      lower = problem(
        s.word,
        "",
        <button type="button" className="pvx-act" data-row-act="signin" onClick={() => void signInRow(a)}>
          {missing ? t("settings.onboarding.act.installSignIn") : t("settings.providers.row.signIn")}
        </button>,
      );
    else if (a?.managed && (need === "signin" || need === "key"))
      lower = problem(
        s.word,
        "",
        <button type="button" className="pvx-act" data-row-act="reconnect" onClick={() => void signInRow(a)}>
          {t("settings.providers.row.reconnect")}
        </button>,
      );
    else if (!s.ok) lower = problem(s.word, a && !a.managed ? t("settings.providers.detail.cliHint", { provider: providerName(entry.provider) }) : "");
    else if (full)
      lower = problem(
        t("settings.providers.limit.reachedTitle"),
        full.resetsAt ? resetWords(full.resetsAt, now) : "",
        <button type="button" className="pvx-act" data-row-act={main ? "change-model" : "limits"} onClick={() => (main ? setActiveTab("modelli") : openAccount(id))}>
          {main ? t("settings.providers.limit.changeModel") : t("settings.providers.limit.see")}
        </button>,
      );
    else if (lines.length)
      lower = (
        <div className="pvx-gauges" data-row-act="limits" onClick={() => openAccount(id)}>
          {(lines.some((line) => !modelOf(line)) ? lines.filter((line) => !modelOf(line)) : lines).slice(0, 2).map((line, index) => (
            <Meter key={index} line={line} now={now} />
          ))}
        </div>
      );
    else
      lower = (
        <div className="pvx-problem is-plain" data-row-act="limits" onClick={() => openAccount(id)}>
          <span className="pvx-copy">
            <b>{entry.provider === "demo" ? s.word : identityOf(entry, undefined, usagePlan(id))}</b>
            {entry.provider !== "demo" && <small>{t("settings.providers.usage.unavailable")}</small>}
          </span>
          <Icon name="right" />
        </div>
      );
    return (
      <article
        key={id}
        role="listitem"
        data-card
        data-account={id}
        data-state={working ? "updating" : signing ? "signing" : s.ok ? (full ? "limit" : "ready") : entry.disabled ? "off" : "todo"}
        data-setting={entry.provider === "antigravity" && listed.find((e) => e.provider === "antigravity") === entry ? "antigravity" : undefined}
        className={`pvx-card${dragging ? " is-dragging" : ""}${entry.hidden || entry.disabled ? " is-off" : ""}${s.ok && !full ? "" : " is-attention"}`}
        style={{ transform: shift }}
      >
        <button
          type="button"
          className="pvx-card-hit"
          aria-label={t("settings.providers.card.label", {
            summary: [name, s.word, isApiKey(a) ? t("settings.providers.row.apiKey") : providerPlan(entry, usagePlan(id)), limit?.said].filter(Boolean).join(", "),
          })}
          title={t("settings.providers.accounts.description")}
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
          onPointerDown={(e) => press(e, id)}
          onPointerMove={follow}
          onPointerUp={release}
          onPointerCancel={() => setDrag(null)}
          onClick={(e) => {
            // A press from the keyboard (a press of the pointer is told by its release).
            if (e.detail === 0) openAccount(id);
          }}
          onKeyDown={(e) => {
            if (!e.altKey) return;
            const by = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
            if (!by) return;
            e.preventDefault();
            move(id, by);
          }}
        >
          <ProviderRelief provider={entry.provider} size={50} />
          <span className="pvx-copy">
            <span className="pvx-name">
              <b>{name}</b>
              {main && <span className="pvx-tag">{t("settings.providers.defaultLabel")}</span>}
              {limit?.tag && <span className="pvx-tag is-warn">{limit.tag}</span>}
              {entry.hidden && <Icon name="eyeOff" />}
            </span>
            <small>{captionOf(entry, usagePlan(id))}</small>
          </span>
        </button>
        <button
          type="button"
          className="pvx-more"
          aria-label={t("settings.providers.menu.options", { name })}
          title={t("settings.providers.menu.options", { name })}
          aria-haspopup="menu"
          aria-expanded={menu?.id === id}
          data-row-act="menu"
          onClick={(e) => {
            const anchor = e.currentTarget;
            setMenu((open) => (open?.id === id ? null : { anchor, id }));
          }}
        >
          <Icon name="more" />
        </button>
        {lower}
        {a?.managed && !isApiKey(a) && (
          <Fold open={!!signing && !!attempt?.requiresCode} className="pvx-fold">
            {attempt && <LoginCode attempt={attempt} code={codes[id] ?? ""} busy={!!busy} onCode={(code) => setup.setCode(id, code)} onComplete={() => void setup.completeSignIn(id)} />}
          </Fold>
        )}
        {isApiKey(a) && (
          <Fold open={!!keys[id]} className="pvx-fold">
            {keys[id] && <KeyField busy={!!busy} onSave={(key) => void setup.saveKey(key, id, id)} onCancel={() => setup.keyField(id, false)} />}
          </Fold>
        )}
        <Fold open={!!error && !working} className="pvx-fold">
          {error && <LineError error={error} onRetry={attempt?.status === "failed" && a ? () => void signInRow(a) : undefined} />}
        </Fold>
        {(working || signing) && <CliProgress />}
      </article>
    );
  };

  const current = listed.find((e) => e.id === selected) ?? (!subView ? listed[0] : undefined);
  const detail = accountTab && !!current && subView === `account/${current.id}`;
  const pending = (versions?.versions ?? []).filter((v) => cliUsable(v) && v.newer).length;
  useEffect(() => {
    if (subView && !detail) setSubView(null);
  }, [subView, detail, setSubView]);
  const attemptOfCurrent = current ? logins.get(current.id) : undefined;
  const usableClis = (versions?.versions ?? []).filter(cliUsable).length;
  const menuEntry = menu ? listed.find((e) => e.id === menu.id) : undefined;
  const checking = !!versions?.checking;
  const add = (
    <button
      type="button"
      className="st-button is-primary pvx-pearl pvx-add"
      data-setting="add-account"
      aria-label={t("settings.providers.addAnAccount")}
      aria-haspopup="menu"
      aria-expanded={!!addMenu}
      onClick={(e) => {
        const anchor = e.currentTarget;
        setAddMenu((open) => (open ? null : anchor));
      }}
    >
      <Icon name="plus" />
      <span>{t("settings.providers.accounts.add")}</span>
    </button>
  );
  return (
    <>
      {!detail && (
        <>
          {/* The section's head: its name, what a new chat starts with (the default shortcut, chosen
              from its menu) and the one «Aggiungi account». `data-st-title`: the tabs say the
              section's name once this is out of sight. */}
          <header className="pvx-head" data-st-title="">
            <div className="pvx-head-copy">
              <h1>{t("settings.providers.title")}</h1>
              <div className="pvx-default-line" data-setting="default-model">
                {defaultSlot || real.some((e) => e.ready) ? (
                  <>
                    {defaultSlot && <span>{t("settings.providers.newChatsWith")}</span>}
                    <DefaultModelSelect client={client} onModels={() => setActiveTab("modelli")} />
                  </>
                ) : (
                  <span data-pvx-headline>{!settled || !versions ? "" : usableClis ? tPlural("settings.providers.clisFound", usableClis, { device: deviceName(t) }) : t("settings.onboarding.sum.none")}</span>
                )}
              </div>
            </div>
            {add}
          </header>
          {addError && (
            <p className="cli-error pvx-add-error" role="alert">
              {addError}
            </p>
          )}
          <SectionTabs
            counts={pending > 0 ? { versioni: pending } : undefined}
            actions={
              activeTab === "modelli" ? (
                <button type="button" className="pvx-plain" aria-label={t("settings.models.loadout.exportLabel")} data-action="export" onClick={() => exportLoadout(loadout)}>
                  <Icon name="download" />
                  <span>{t("settings.models.loadout.export")}</span>
                </button>
              ) : activeTab === "versioni" ? (
                <button type="button" className="pvx-plain" disabled={checking} data-cli-act="check" onClick={() => void versionStore.check(true)}>
                  {checking ? <span className="cli-spin" /> : <Icon name="refresh" />}
                  <span>{checking ? t("settings.providers.versions.checking") : t("settings.providers.versions.check")}</span>
                </button>
              ) : (
                <button type="button" className="pvx-plain" disabled={rechecking} data-action="recheck" onClick={() => void recheck()}>
                  {rechecking ? <span className="cli-spin" /> : <Icon name="refresh" />}
                  <span>{rechecking ? t("settings.providers.versions.checking") : t("settings.providers.recheck")}</span>
                </button>
              )
            }
          />
        </>
      )}
      {activeTab === "modelli" && <DefaultModels client={client} onChoose={onChoose} onClose={closeSettings} onProviders={() => setActiveTab("account")} />}
      {activeTab === "versioni" && <ProviderVersions client={client} />}
      {accountTab && !detail && (
        <>
          {listed.length > 0 ? (
            <section className="pvx-linked">
              <div className="pvx-title">
                <h2>{anyUsage ? t("settings.providers.usage.title") : t("settings.providers.accounts.yours")}</h2>
                <span className="pvx-hint" data-pvx-count>
                  {readyCount === real.length ? tPlural("settings.providers.connected", readyCount) : tPlural("settings.providers.activeOf", readyCount, { total: real.length })}
                </span>
              </div>
              <div ref={grid} className={`pvx-grid${drag?.moved ? " is-dragging" : ""}`} role="list" aria-label={t("settings.providers.accounts.title")} data-setting="providers">
                {listed.map(card)}
              </div>
            </section>
          ) : (
            <section className="pvx-vacant" data-setting="providers">
              {settled && accounts ? (
                <>
                  <h2>{t("settings.providers.vacant.title")}</h2>
                  <p>{t("settings.providers.vacant.say")}</p>
                </>
              ) : (
                <p>{t("settings.providers.accounts.reading")}</p>
              )}
            </section>
          )}
          {settled && unconfigured.length > 0 && (
            <section className="pvx-others" data-setting={listed.some((e) => e.provider === "antigravity") ? undefined : "antigravity"} data-pvx-unconfigured>
              <div className="pvx-title">
                <h2>{t("settings.providers.others.title")}</h2>
              </div>
              <div className="st-card pvx-surface">
                {unconfigured.map((id) => (
                  <ProviderSetupRow key={id} client={client} provider={id} v={versionOf(id)} catalog={catalog} />
                ))}
              </div>
            </section>
          )}
          {listed.length > 0 && (
            <div className="st-card pvx-surface pvx-tint" data-setting="subagent-colours">
              <div className="pvx-setting">
                <span className="pvx-copy">
                  <b>{t("settings.providers.subagentTint.label")}</b>
                </span>
                <Switch label={t("settings.providers.subagentTint.label")} checked={prefs.subagentTint} onChange={(subagentTint) => saveProviderPrefs(client, { subagentTint })} />
              </div>
            </div>
          )}
          <p className="pvx-note">{t("settings.providers.foot")}</p>
        </>
      )}
      {current && (detail || !activeTab) && (
        <Details
          key={current.id}
          entry={current}
          index={listed.indexOf(current)}
          count={listed.length}
          caption={captionOf(current, usagePlan(current.id))}
          identity={identityOf(current, attemptOfCurrent, usagePlan(current.id))}
          limits={limitsOf(current.id)}
          now={now}
          models={catalog.models.filter((m) => instanceId(m) === current.id).length}
          tint={prefs.subagentTint}
          state={states.get(current.id)!}
          need={needs[current.id]}
          busy={!!doing[current.id]}
          error={errors[current.id] ?? attemptOfCurrent?.notice ?? (attemptOfCurrent?.status === "failed" ? attemptOfCurrent.error || t("settings.providers.error.loginFailed") : undefined)}
          login={attemptOfCurrent?.status === "pending" ? attemptOfCurrent : null}
          loginCode={codes[current.id] ?? ""}
          isDefault={defaultId === current.id}
          renaming={renaming === current.id}
          version={versionOf(current.provider)?.installed ?? null}
          onBack={() => setSubView(null)}
          onVersions={() => {
            setSubView(null);
            setActiveTab("versioni");
          }}
          onDefault={() => makeDefault(current)}
          onLoginCode={(code) => setup.setCode(current.id, code)}
          onColor={(id) =>
            // A provider with a palette of its own goes back to it on its own colour, written down as none.
            OWN_AGENT_PALETTE.has(current.provider) && id === originalPreset(current) ? clearColor(current.id) : setColor(current.id, id)
          }
          onTint={(subagentTint) => saveProviderPrefs(client, { subagentTint })}
          onHidden={() => toggleHidden(current.id)}
          onMove={(by) => move(current.id, by)}
          onRename={(name) => rename(current, name)}
          onSignIn={(a) => void signInRow(a)}
          onSignOut={(a) =>
            void setup.perform(a.id, async () => {
              await client.request({ method: "accounts.logout", accountId: a.id });
              await setup.reread(a.id);
            })
          }
          onEditKey={() => {
            setKeyError("");
            setEditingKey(current);
          }}
          onEnabled={enable}
          onRemove={(a) =>
            void setup.perform(a.id, async () => {
              await client.request({ method: "accounts.remove", accountId: a.id });
              await setup.reread(a.id);
              if (!mounted.current) return;
              setSelected(null);
              setSubView(null);
            })
          }
          onReopenLogin={() => setup.reopen(current.id)}
          onCancelLogin={() => void setup.cancelSignIn(current.id)}
          onCompleteLogin={() => void setup.completeSignIn(current.id)}
        />
      )}
      {addMenu && <CxMenu anchor={addMenu} align="end" offset={6} width={300} label={t("settings.providers.addAnAccount")} items={addItems()} onClose={() => setAddMenu(null)} />}
      {menu && menuEntry && <CxMenu anchor={menu.anchor} align="end" offset={4} width={264} label={t("settings.providers.menu.options", { name: entryName(menuEntry) })} items={accountItems(menuEntry)} onClose={() => setMenu(null)} />}
      {adding && (
        <AddAccount
          draft={adding}
          busy={false}
          names={{ claude: freeName(entries, "claude"), codex: freeName(entries, "codex"), antigravity: freeName(entries, "antigravity") }}
          onChange={setAdding}
          onCancel={() => setAdding(null)}
          onCreate={() => {
            const draft = adding;
            setAdding(null);
            setAddError("");
            void (async () => {
              try {
                const account = await setup.add(draft.provider, draft.name.trim(), { storage: draft.storage, kind: draft.kind, ...(draft.kind === "apiKey" ? { apiKey: draft.apiKey.trim() } : {}) });
                saveProviderPrefs(client, { colors: { ...colours(), [account.id]: draft.preset } });
                await setup.listAccounts();
                if (draft.kind === "account") await signInRow(account);
                else await setup.reread(account.id);
              } catch (failure) {
                if (!mounted.current) return;
                const text = failure instanceof Error ? failure.message : String(failure);
                setAddError(draft.apiKey.trim() ? text.replaceAll(draft.apiKey.trim(), "[redacted]") : text);
              }
            })();
          }}
        />
      )}
      {editingKey && (
        <EditApiKey
          name={entryName(editingKey)}
          busy={!!doing[editingKey.id]}
          error={keyError}
          onCancel={() => setEditingKey(null)}
          onSave={(apiKey) => {
            const id = editingKey.id;
            setKeyError("");
            void (async () => {
              try {
                await client.request({ method: "accounts.update", accountId: id, apiKey });
                if (mounted.current) setEditingKey(null);
                await setup.reread(id);
              } catch (failure) {
                const text = failure instanceof Error ? failure.message : String(failure);
                if (mounted.current) setKeyError(text.replaceAll(apiKey, "[redacted]"));
              }
            })();
          }}
        />
      )}
    </>
  );
}

/**
 * The chosen account's own view, in the panel's place: «← Account» over it, its badge and name (the
 * pencil writes another), what it signs in with and how it stands, whether new chats start on it;
 * its limits as ticks with when each refills; then one card of what is the person's to set (its
 * sign-in, its place in the model picker, its colour, the sub-agents' switch), and at the foot its
 * provider's command, a step from Versioni, beside what turns it off or takes it away.
 */
function Details(props: {
  entry: ProviderEntry;
  index: number;
  count: number;
  /** «ChatGPT Pro», under the name. */
  caption: string;
  /** «CLI del Mac», «Account · Portachiavi»: the «Accesso» line's own words. */
  identity: string;
  limits: LimitLine[];
  now: number;
  /** How many models the catalogue lists for it. */
  models: number;
  tint: boolean;
  state: ReturnType<typeof lineState>;
  need?: AccountNeed;
  busy: boolean;
  error?: string;
  login: LoginAttempt | null;
  loginCode: string;
  /** New chats start on a model of this account. */
  isDefault: boolean;
  /** Opened from «Rinomina»: its name is being written at once. */
  renaming: boolean;
  /** Its provider's command as installed, or none. */
  version: string | null;
  onBack: () => void;
  onVersions: () => void;
  onDefault: () => void;
  onLoginCode: (code: string) => void;
  onColor: (preset: string) => void;
  onTint: (on: boolean) => void;
  onHidden: () => void;
  onMove: (by: number) => void;
  onRename: (name: string) => void;
  onSignIn: (account: ProviderAccount) => void;
  onSignOut: (account: ProviderAccount) => void;
  onEditKey: () => void;
  onEnabled: (account: ProviderAccount) => void;
  /** Removed with its own sign-in folder, after a confirmation here. */
  onRemove: (account: ProviderAccount) => void;
  onReopenLogin: () => void;
  onCancelLogin: () => void;
  onCompleteLogin: () => void;
}) {
  const { entry, login } = props,
    a = entry.account,
    managed = !!a?.managed,
    preset = cardPreset(entry),
    own = presetById(originalPreset(entry)),
    label = providerName(entry.provider),
    name = entryName(entry);
  const blocked = props.busy || !!login;
  const [removing, setRemoving] = useState(false);
  // The name as typed until it is kept (Return or leaving the field): Settings is not closed meanwhile.
  const [editing, setEditing] = useState(props.renaming && managed);
  const [nameTyped, setNameTyped] = useState<string | null>(null);
  useHolding({ kind: "name", typed: nameTyped, saved: entry.name });
  // OpenCode's and Mistral Vibe's colour is chosen here too: their own Graphite and Mistral until then.
  const ownPalette = OWN_AGENT_PALETTE.has(entry.provider);
  const chosen = entry.preset ?? (ownPalette ? own : undefined);
  const needsSignIn = managed && !!a && a.enabled && !isApiKey(a) && (a.state !== "connected" || props.need === "signin" || props.need === "key");
  const setting = (title: string, sub: ReactNode, tools: ReactNode, more: { id?: string } = {}) => (
    <div className="pvx-setting" data-detail-line={more.id}>
      <span className="pvx-copy">
        <b>{title}</b>
        {sub && <small>{sub}</small>}
      </span>
      {tools && <div className="pvx-tools">{tools}</div>}
    </div>
  );
  return (
    <section className="pvx-detail" aria-label={t("settings.providers.detail.label", { name })}>
      <button type="button" className="pvx-plain pvx-back" data-detail-act="back" onClick={props.onBack}>
        <Icon name="back" />
        <span>{t("settings.providers.accounts.title")}</span>
      </button>
      <header className="pvx-detail-head">
        <ProviderRelief provider={entry.provider} size={63} />
        <div className="pvx-detail-copy">
          {editing ? (
            <input
              className="st-input pvx-name-input"
              defaultValue={entry.name}
              aria-label={t("settings.providers.detail.nameOf", { name })}
              maxLength={80}
              autoFocus
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setNameTyped(e.currentTarget.value)}
              onBlur={(e) => {
                props.onRename(e.currentTarget.value);
                setNameTyped(null);
                setEditing(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") {
                  e.stopPropagation();
                  e.currentTarget.value = entry.name;
                  e.currentTarget.blur();
                }
              }}
            />
          ) : (
            <h1>
              <span>{name}</span>
              {managed && (
                <button type="button" className="pvx-icon" aria-label={t("settings.providers.detail.rename")} title={t("settings.providers.detail.rename")} disabled={blocked} data-detail-act="rename" onClick={() => setEditing(true)}>
                  <Icon name="edit" />
                </button>
              )}
            </h1>
          )}
          <p data-detail-state={props.state.tone}>{[props.caption, props.state.word].filter(Boolean).join(" · ")}</p>
        </div>
        {props.isDefault ? (
          <span className="pvx-tag is-large">{t("settings.providers.defaultLabel")}</span>
        ) : (
          props.state.ok &&
          entry.ready && (
            <button type="button" className="pvx-act" data-detail-act="default" onClick={props.onDefault}>
              {t("settings.providers.menu.useForNew")}
            </button>
          )
        )}
      </header>
      {props.limits.length > 0 && (
        <>
          <h2 className="pvx-usage-title">{t("settings.providers.detail.usage")}</h2>
          <div className="st-card pvx-surface pvx-detail-usage">
            {props.limits.map((limit, index) => (
              <Meter key={index} line={limit} now={props.now} full />
            ))}
          </div>
        </>
      )}
      <div className="st-card pvx-surface pvx-config">
        {setting(
          t("settings.providers.detail.signIn"),
          props.identity,
          login ? (
            <LoginActions attempt={login} busy={props.busy} onReopen={props.onReopenLogin} onCancel={props.onCancelLogin} />
          ) : (
            <>
              {needsSignIn && a && (
                <button type="button" className="pvx-act" disabled={props.busy} data-detail-act="signin" onClick={() => props.onSignIn(a)}>
                  {a.state === "connected" ? t("settings.providers.row.reconnect") : t("settings.providers.row.signIn")}
                </button>
              )}
              {/* A Gemini account has no sign-out of its own (the core refuses it): it is removed, below. */}
              {managed && a && a.enabled && a.state === "connected" && !isApiKey(a) && a.provider !== "antigravity" && (
                <button type="button" className="pvx-act" disabled={blocked} data-detail-act="signout" onClick={() => props.onSignOut(a)}>
                  {t("settings.providers.detail.signOut")}
                </button>
              )}
              {managed && a && isApiKey(a) && (
                <button type="button" className="pvx-act" disabled={props.busy} data-detail-act="key" onClick={props.onEditKey}>
                  {a.state === "connected" ? t("settings.providers.detail.changeKey") : t("settings.providers.row.enterKey")}
                </button>
              )}
              {managed && a && isApiKey(a) && a.enabled && a.state === "connected" && (
                <button type="button" className="pvx-plain" disabled={blocked} data-detail-act="remove-key" onClick={() => props.onSignOut(a)}>
                  {t("settings.providers.apiKey.remove")}
                </button>
              )}
            </>
          ),
          { id: "signin" },
        )}
        {login?.requiresCode && (
          <div className="pvx-detail-code">
            <LoginCode attempt={login} code={props.loginCode} busy={props.busy} onCode={props.onLoginCode} onComplete={props.onCompleteLogin} />
          </div>
        )}
        {props.error && (
          <div className="pvx-detail-code">
            <LineError error={props.error} />
          </div>
        )}
        {entry.provider === "opencode" && entry.ready && setting(t("settings.providers.detail.models"), tPlural("settings.providers.detail.opencodeModels", props.models), null)}
        {entry.provider === "mistral" && entry.ready && setting(t("settings.providers.detail.models"), tPlural("settings.providers.detail.mistralModels", props.models), null)}
        {setting(
          t("settings.providers.detail.showInPicker"),
          entry.hidden ? t("settings.providers.detail.pickerOff") : t("settings.providers.detail.pickerOn"),
          <Switch label={t("settings.providers.detail.showInPicker")} checked={!entry.hidden} onChange={props.onHidden} />,
          { id: "picker" },
        )}
        {props.count > 1 &&
          setting(
            t("settings.providers.detail.place"),
            null,
            <>
              <button type="button" className="pvx-icon" aria-label={t("settings.providers.detail.moveEarlier")} title={t("settings.providers.detail.moveEarlier")} disabled={props.index <= 0} data-detail-act="earlier" onClick={() => props.onMove(-1)}>
                <Icon name="moveUp" />
              </button>
              <span>{t("settings.providers.detail.placeOf", { position: props.index + 1, count: props.count })}</span>
              <button type="button" className="pvx-icon" aria-label={t("settings.providers.detail.moveLater")} title={t("settings.providers.detail.moveLater")} disabled={props.index >= props.count - 1} data-detail-act="later" onClick={() => props.onMove(1)}>
                <Icon name="moveDown" />
              </button>
            </>,
            { id: "place" },
          )}
        {chosen
          ? setting(
              t("settings.providers.detail.colorTitle"),
              ownPalette && !entry.preset
                ? entry.provider === "mistral"
                  ? t("settings.providers.color.ownCoats", { color: chosen.name, provider: label })
                  : t("settings.providers.color.ownPalette", { color: chosen.name, provider: label })
                : chosen.name,
              <Swatches label={t("settings.providers.color.of", { name })} value={chosen.id} original={own?.id} provider={label} onChange={props.onColor} />,
              { id: "color" },
            )
          : setting(t("settings.providers.detail.colorTitle"), preset ? t("settings.providers.color.keepsNamed", { provider: label, color: preset.name }) : t("settings.providers.color.keeps", { provider: label }), null, { id: "color" })}
        {setting(t("settings.providers.subagentTint.label"), t("settings.providers.detail.subagentsAll"), <Switch label={t("settings.providers.subagentTint.label")} checked={props.tint} onChange={props.onTint} />, { id: "subagents" })}
      </div>
      <div className="pvx-detail-foot">
        {entry.provider !== "demo" && (
          <button type="button" className="pvx-plain" data-detail-act="versions" onClick={props.onVersions}>
            <Icon name="terminal" />
            <span>
              {t("settings.providers.detail.cli", { provider: label })} · {props.version ?? t("settings.providers.detail.cliMissing")}
            </span>
            <Icon name="right" />
          </button>
        )}
        {a && !managed && <span className="pvx-foot-say">{t("settings.providers.detail.cliOwned", { provider: label })}</span>}
        {a && managed && removing && <span className="pvx-foot-say">{t("settings.providers.remove.confirm", { name })}</span>}
        {a && managed && !removing && (
          <button type="button" className="pvx-act" disabled={blocked} title={a.enabled ? t("settings.providers.detail.turnOffSay") : t("settings.providers.detail.turnOnSay")} data-detail-act="enable" onClick={() => props.onEnabled(a)}>
            {a.enabled ? t("settings.providers.detail.turnOff") : t("settings.providers.row.reactivate")}
          </button>
        )}
        {a &&
          managed &&
          (removing ? (
            <>
              <button
                type="button"
                className="pvx-act is-danger"
                disabled={blocked}
                data-detail-act="remove-confirm"
                onClick={() => {
                  setRemoving(false);
                  props.onRemove(a);
                }}
              >
                {t("settings.providers.remove.account")}
              </button>
              <button type="button" className="pvx-act" disabled={props.busy} onClick={() => setRemoving(false)}>
                {t("common.cancel")}
              </button>
            </>
          ) : (
            <button type="button" className="pvx-act" disabled={blocked} title={t("settings.providers.remove.say")} data-detail-act="remove" onClick={() => setRemoving(true)}>
              {t("settings.providers.remove.title")}
            </button>
          ))}
      </div>
    </section>
  );
}

/** The presets as round swatches, the chosen one checked. */
function Swatches({
  value,
  onChange,
  label,
  original,
  provider,
}: {
  value: string | undefined;
  onChange: (id: string) => void;
  label?: string;
  /** The provider's own colour, named as such. */
  original?: string;
  provider?: string;
}) {
  return (
    <div className="pvx-swatches" role="radiogroup" aria-label={label ?? t("settings.providers.color.title")}>
      {PRESETS.map((q) => {
        const name = q.id === original && provider ? t("settings.providers.color.original", { color: q.name, provider }) : q.name;
        return (
          <button
            key={q.id}
            type="button"
            role="radio"
            className="pvx-swatch"
            aria-checked={q.id === value}
            aria-label={name}
            title={name}
            data-swatch={q.id}
            style={{ background: swatchOf(q) }}
            onClick={() => onChange(q.id)}
          >
            <Icon name="check" />
          </button>
        );
      })}
    </div>
  );
}

/** «Altre opzioni…»: the account's provider, its name, its colour and where its credentials are kept, chosen before it is made. */
function AddAccount({
  draft,
  busy,
  names,
  onChange,
  onCancel,
  onCreate,
}: {
  draft: AccountDraft;
  busy: boolean;
  /** The next free name of each provider: a provider chosen renames a draft still called by one of them. */
  names: Record<AccountDraft["provider"], string>;
  onChange: (d: AccountDraft) => void;
  onCancel: () => void;
  onCreate: () => void;
}) {
  const colour = presetById(draft.preset);
  const claude = draft.provider === "claude";
  const api = claude && draft.kind === "apiKey";
  const ready = !busy && !!draft.name.trim() && (!api || !!draft.apiKey.trim());
  return (
    <Dialog
      title={
        api
          ? t("settings.providers.add.apiKeyTitle")
          : t("settings.providers.add.accountTitle", { provider: providerName(draft.provider) })
      }
      description={
        api
          ? t("settings.providers.add.apiKeyStep")
          : t("settings.providers.add.accountStep", { provider: claude ? "Claude" : draft.provider === "antigravity" ? "Google" : "ChatGPT" })
      }
      busy={busy}
      onCancel={onCancel}
      onSubmit={() => ready && onCreate()}
      actions={
        <>
          <Button variant="ghost" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <button className="st-button is-primary" disabled={!ready}>
            {api ? t("settings.providers.state.addApiKey") : t("settings.providers.add.signIn")}
          </button>
        </>
      }
    >
      <Field label={t("settings.providers.add.provider")}>
        <Segmented
          wide
          label={t("settings.providers.add.provider")}
          value={draft.provider}
          options={(["claude", "codex", "antigravity"] as const).map((id) => [id, providerName(id)] as [AccountDraft["provider"], string])}
          onChange={(provider) => onChange({ ...draft, provider, kind: "account", apiKey: "", name: Object.values(names).includes(draft.name) || !draft.name.trim() ? names[provider] : draft.name })}
        />
      </Field>
      {claude && (
        <Field label={t("settings.providers.add.connection")}>
          <Segmented
            wide
            label={t("settings.providers.add.connection")}
            value={draft.kind}
            options={[
              ["account", t("settings.providers.add.claudeAccount")],
              ["apiKey", t("settings.providers.apiKey.title")],
            ]}
            onChange={(kind) => onChange({ ...draft, kind, apiKey: "" })}
          />
        </Field>
      )}
      <Field label={t("settings.providers.detail.name")}>
        <input
          className="st-input"
          aria-label={t("settings.providers.detail.name")}
          value={draft.name}
          maxLength={80}
          required
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange({ ...draft, name: e.target.value })}
        />
      </Field>
      {api && (
        <Field label={t("settings.providers.apiKey.anthropic")} hint={t("settings.providers.add.apiKeyHint")}>
          <input
            className="st-input"
            type="password"
            aria-label={t("settings.providers.apiKey.anthropic")}
            value={draft.apiKey}
            autoComplete="new-password"
            spellCheck={false}
            required
            onChange={(e) => onChange({ ...draft, apiKey: e.target.value })}
          />
        </Field>
      )}
      <Field label={t("settings.providers.color.title")}>
        <Swatches value={colour?.id} onChange={(preset) => onChange({ ...draft, preset })} />
      </Field>
      {draft.provider === "codex" && (
        <Field label={t("settings.providers.add.credentials")} hint={t("settings.providers.add.credentialsHint")}>
          <Segmented
            wide
            label={t("settings.providers.add.credentials")}
            value={draft.storage}
            options={[
              ["keyring", t("settings.providers.add.keyring")],
              ["file", t("settings.providers.add.file")],
            ]}
            onChange={(storage) => onChange({ ...draft, storage })}
          />
        </Field>
      )}
    </Dialog>
  );
}

function EditApiKey({
  name,
  busy,
  error,
  onCancel,
  onSave,
}: {
  name: string;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onSave: (key: string) => void;
}) {
  const [key, setKey] = useState("");
  useHolding({ kind: "api key", key });
  return (
    <Dialog
      title={t("settings.providers.editKey.title", { name })}
      description={t("settings.providers.editKey.description")}
      busy={busy}
      onCancel={onCancel}
      onSubmit={() => !busy && key.trim() && onSave(key.trim())}
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <button className="st-button is-primary" disabled={busy || !key.trim()}>
            {t("settings.providers.editKey.save")}
          </button>
        </>
      }
    >
      <Field label={t("settings.providers.apiKey.anthropic")}>
        <input
          className="st-input"
          type="password"
          aria-label={t("settings.providers.apiKey.anthropic")}
          autoComplete="new-password"
          spellCheck={false}
          autoFocus
          required
          disabled={busy}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
      </Field>
      {error && (
        <div className="st-alert" role="alert">
          {error}
        </div>
      )}
    </Dialog>
  );
}
