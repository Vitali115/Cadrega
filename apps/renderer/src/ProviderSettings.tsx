import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Client, type Cell } from "@cadrega/client";
import {
  instanceId,
  type AccountNeed,
  type ModelSelection,
  type ProviderAccount,
  type ProviderLogin,
} from "@cadrega/contracts";
import { DefaultModels, DefaultModelSelect } from "./settings/DefaultModels";
import { ProviderMark } from "./ModelPicker";
import { modelStore } from "./models";
import {
  CODEX_PRESET,
  CLAUDE_PRESET,
  ANTIGRAVITY_PRESET,
  OWN_AGENT_PALETTE,
  PRESETS,
  adapterLabel,
  agentPreset,
  cardPreset,
  freeClaudeName,
  freeGeminiName,
  freeCodexName,
  freePreset,
  presetById,
  providerEntries,
  providerPlan,
  swatchOf,
  tintStyle,
  type ProviderEntry,
} from "./providers";
import { appearanceStore } from "./appearance";
import { useHolding } from "./settings/holding";
import { saveProviderPrefs } from "./providerState";
import { Icon, useCell } from "./ui";
import { AntigravitySetup } from "./AntigravitySetup";
import { ProviderVersions } from "./settings/ProviderVersions";
import { Advanced, Button, Dialog, Field, Group, Line, Row, SectionTabs, Segmented, Sheet, SheetTitle, Status, SubViewHeader, Switch, Tiles, useSettingsNav } from "./settings/controls";
import { LIMIT_WORDS, LIMIT_WORDS_IT, LimitsCard } from "./UsageMenu";
import { getLocale, intlLocale, subscribeLocale, t, tPlural, type ActiveLocale } from "./i18n";
import { AgentAvatar } from "./AgentAvatar";
import { shades } from "./agentShades";
import { dropIndex, limitLines, orderAfterMove, slotOffsets, type Box, type LimitLine } from "./settings/providerCards";
import "./settings/provider-cards.css";

function metaOf(entry: ProviderEntry, login: ProviderLogin | null, usagePlan?: string) {
  const a = entry.account;
  if (login?.accountId === entry.id && login.status === "pending")
    return login.requiresCode
      ? t("settings.providers.meta.loginPendingCode")
      : t("settings.providers.meta.loginPending");
  if (!a)
    return entry.ready
      ? entry.provider === "claude"
        ? t("settings.providers.meta.claudeCli")
        : entry.provider === "meta"
          ? t("settings.providers.meta.museCli")
          : entry.provider === "demo"
            ? t("settings.providers.meta.demo")
            : entry.provider === "antigravity"
              ? t("settings.providers.meta.antigravity")
            : entry.provider === "opencode"
              ? t("settings.providers.meta.opencode")
            : [providerPlan(entry, usagePlan), t("settings.providers.meta.cli")].filter(Boolean).join(" · ")
      : entry.provider === "opencode"
        ? t("settings.providers.meta.opencodeMissing")
        : t("settings.providers.meta.catalogUnavailable");
  const where = a.provider === "claude" && a.kind === "apiKey" ? t("settings.providers.where.file") : a.provider === "antigravity" ? t("settings.providers.where.google") : !a.managed
    ? t("settings.providers.where.cli", { provider: adapterLabel(entry.provider) })
    : a.storage === "file"
      ? t("settings.providers.where.file")
      : a.storage === "keyring"
        ? t("settings.providers.where.keyring")
        : t("settings.providers.where.code", { provider: adapterLabel(entry.provider) });
  if (a.provider === "claude" && a.kind === "apiKey")
    return `${a.state === "signedOut" ? t("settings.providers.apiKey.missing") : t("settings.providers.apiKey.anthropic")} · ${where}`;
  if (a.managed && a.state === "signedOut") return `${t("settings.providers.loginRequired")} · ${where}`;
  return [
    a.email ?? (a.managed ? t("settings.providers.meta.separateAccount") : undefined),
    providerPlan(entry, usagePlan),
    where,
  ]
    .filter(Boolean)
    .join(" · ");
}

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
      : entry.provider === "opencode"
        ? "graphite"
        : CODEX_PRESET;
const isApiKey = (account: ProviderAccount | undefined) =>
  account?.provider === "claude" && account.kind === "apiKey";
const loginOpener = (id: string) =>
  id.startsWith("claude:")
    ? window.cadregaDesktop?.openClaudeLogin
    : id.startsWith("antigravity:")
      ? window.cadregaDesktop?.openAntigravityLogin
      : window.cadregaDesktop?.openCodexLogin;
const isGemini = (account: ProviderAccount | undefined) => account?.provider === "antigravity";

/**
 * What an account needs, as its card says it: read from the core's one field (`Client.accountNeeds`,
 * the `accounts` push), which the island's standing notice reads too (docs/notch.md).
 */
export const needWord = (need: AccountNeed) => t(`settings.providers.need.${need}`);

/** The language as a cell: the page draws again when it changes, and its parts read `t` as they draw. */
const LOCALE = { get: getLocale, subscribe: subscribeLocale } as unknown as Cell<ActiveLocale>;

/** The state of an account in a word, for its card: its dot is filled while it can run chats. */
function cardState(entry: ProviderEntry, login: ProviderLogin | null, need?: AccountNeed): { word: string; ok: boolean } {
  const a = entry.account;
  if (login?.accountId === entry.id && login.status === "pending") return { word: t("settings.providers.state.signingIn"), ok: false };
  if (a && !a.enabled) return { word: t("settings.providers.state.off"), ok: false };
  if (need) return { word: needWord(need), ok: false };
  if (a?.managed && a.state !== "connected") return { word: isApiKey(a) ? t("settings.providers.apiKey.missing") : t("settings.providers.loginRequired"), ok: false };
  if (a && a.state !== "connected") return { word: t("settings.providers.state.unavailable"), ok: false };
  if (!a && !entry.ready) return { word: t("settings.providers.state.unavailable"), ok: false };
  return { word: isApiKey(a) ? t("settings.providers.state.keySaved") : t("settings.providers.state.connected"), ok: true };
}

/**
 * «Al limite fino a lun 10:00», beside an account's name in the list: a window of its own with
 * nothing left, until it refills. When only a model's week is empty the account still works with
 * its other models, and the tag names the model («Fable al limite fino a…»).
 */
function atLimit(lines: LimitLine[]): { tag: string; said: string } | undefined {
  const model = (line: LimitLine) => /^Week · (.+)$/.exec(line.label)?.[1];
  const empty = lines.filter((line) => line.used >= 100),
    full = empty.find((line) => !model(line)) ?? empty[0];
  if (!full) return undefined;
  const whose = model(full),
    until = full.resetsAt ? when(full.resetsAt) : undefined;
  if (whose) {
    const tag = until ? t("settings.providers.limit.modelReachedUntil", { model: whose, when: until }) : t("settings.providers.limit.modelReached", { model: whose });
    return { tag, said: tag };
  }
  return until
    ? { tag: t("settings.providers.limit.reachedUntil", { when: until }), said: t("settings.providers.limit.reachedInlineUntil", { when: until }) }
    : { tag: t("settings.providers.limit.reached"), said: t("settings.providers.limit.reachedInline") };
}

/** A window's name as `limitLines` writes it («Week · Opus», «5 hours»), in the page's language. */
function limitLabel(label: string) {
  const week = /^Week(?: · (.+))?$/.exec(label),
    hours = /^(\d+) hours$/.exec(label);
  if (week) return week[1] ? `${t("settings.providers.limit.window.week")} · ${week[1]}` : t("settings.providers.limit.window.week");
  if (hours) return tPlural("settings.providers.limit.window.hours", Number(hours[1]));
  if (label === "Session") return t("settings.providers.limit.window.session");
  if (label === "Month") return t("settings.providers.limit.window.month");
  if (label === "Credits") return t("settings.providers.limit.window.credits");
  return label;
}

/** One store and one set of sign-in handlers across Account, Modelli and Versioni. */
export function ProviderSettings({ client, initialAccount, onChoose }: { client: Client; initialAccount?: string; onChoose?: (selection: ModelSelection) => void }) {
  const { activeTab, setActiveTab, subView, setSubView, closeSettings } = useSettingsNav();
  useCell(LOCALE);
  const accountTab = !activeTab || activeTab === "account";
  const store = modelStore(client),
    catalog = useCell(store.catalog),
    prefs = useCell(appearanceStore(client).state).providers,
    usage = useCell(client.usage),
    needs = useCell(client.accountNeeds);
  const usageOf = (id: string) => usage?.accounts.find((a) => a.instanceId === id);
  const usagePlan = (id: string) => usageOf(id)?.limits?.plan;
  // The limits in the head are the Usage panel's own (UsageMenu.tsx `LimitsCard`), on its clock:
  // «letto 2 min fa» and «torna lun 10:00» move with the half minute and with each new reading.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => setNow(Date.now()), [usage]);
  const [accounts, setAccounts] = useState<ProviderAccount[] | null>(null);
  const entries = useMemo(
    // The catalog's accounts, and those only the account list has (a core whose catalog leaves one out).
    () => providerEntries(accounts ? { ...catalog, accounts: [...(catalog.accounts ?? []), ...accounts.filter((a) => !catalog.accounts?.some((b) => b.id === a.id))] } : catalog, prefs),
    [catalog, accounts, prefs],
  );
  const listed = useMemo(() => entries.filter((e) => e.ready || e.account), [entries]),
    missing = entries.filter((e) => !e.ready && !e.account && e.provider !== "antigravity");
  const [login, setLogin] = useState<ProviderLogin | null>(null);
  const [loginCode, setLoginCode] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [selected, setSelected] = useState<string | null>(initialAccount ?? null);
  const openAccount = (id: string) => {
    setSelected(id);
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
  useEffect(() => void store.load(), [store]);
  const [adding, setAdding] = useState<AccountDraft | null>(null);
  const [editingKey, setEditingKey] = useState<ProviderEntry | null>(null);
  /** Bumped by the page's Refresh: Antigravity reads its status again too. */
  const [refresh, setRefresh] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const mounted = useRef(true);
  // What a close of Settings would lose (settings/holding.ts): the page is kept while it holds it.
  useHolding({ kind: "sign-in", status: login?.status });
  useHolding({ kind: "sign-in code", code: loginCode });
  useHolding({ kind: "account draft", open: choosing || adding !== null });

  const reload = async (refreshState = true) => {
    const rows = await client.request<ProviderAccount[]>({
      method: "accounts.list",
      refresh: refreshState,
    });
    if (mounted.current) setAccounts(rows);
  };
  const changed = async (instanceId?: string) => {
    await reload();
    await store.load(true);
    await client.request({ method: "usage.refresh", instanceId, force: true }).catch(() => {});
  };
  const action = async (fn: () => Promise<void>, secret?: string) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      if (mounted.current) {
        const message = e instanceof Error ? e.message : String(e);
        setError(secret?.trim() ? message.replaceAll(secret.trim(), "[redacted]") : message);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const beginLogin = async (accountId: string) => {
    const attempt = await client.request<ProviderLogin>({
      method: "accounts.login",
      accountId,
    });
    if (!mounted.current) return;
    setLoginCode("");
    setLogin(attempt);
    const open = loginOpener(accountId);
    if (attempt.status === "pending" && attempt.authUrl && open)
      try {
        await open(attempt.authUrl);
      } catch {
        setError(t("settings.providers.error.browser"));
      }
  };
  useEffect(() => {
    mounted.current = true;
    void action(async () => {
      const rows = await client.request<ProviderAccount[]>({
        method: "accounts.list",
      });
      if (!mounted.current) return;
      setAccounts(rows);
      for (const account of rows.filter((a) => a.managed)) {
        const attempt = await client.request<ProviderLogin | null>({
          method: "accounts.loginStatus",
          accountId: account.id,
        });
        if (mounted.current && attempt?.status === "pending") {
          setLogin(attempt);
          break;
        }
      }
    });
    return () => {
      mounted.current = false;
    };
  }, [client]);
  useEffect(() => {
    if (refresh) void action(changed);
  }, [refresh]);
  // While the browser is open, ask every 2 s how the sign-in went.
  useEffect(() => {
    if (login?.status !== "pending") return;
    let stopped = false;
    const timer = window.setTimeout(async () => {
      try {
        const next = await client.request<ProviderLogin | null>({
          method: "accounts.loginStatus",
          accountId: login.accountId,
        });
        if (stopped) return;
        setLogin(next);
        // A Gemini sign-in tells its Google page a moment after it starts: opened once, when it appears.
        const open = loginOpener(login.accountId);
        if (login.accountId.startsWith("antigravity:") && !login.authUrl && next?.status === "pending" && next.authUrl && open)
          void open(next.authUrl).catch(() => setError(t("settings.providers.error.browser")));
        if (next?.status !== "pending") await changed(login.accountId);
      } catch (e) {
        if (!stopped) {
          setError(String(e));
          setLogin(null);
        }
      }
    }, 2000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [client, login]);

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
  /** Back to the provider's own colour, none written down: OpenCode's graphite, its sub-agents' own palette. */
  const clearColor = (id: string) =>
    saveProviderPrefs(client, { colors: Object.fromEntries(Object.entries(colours()).filter(([account]) => account !== id)) });
  const toggleHidden = (id: string) =>
    saveProviderPrefs(client, {
      hidden: prefs.hidden.includes(id) ? prefs.hidden.filter((h) => h !== id) : [...prefs.hidden, id],
    });
  const rename = (entry: ProviderEntry, name: string) => {
    const next = name.trim();
    if (!next || next === entry.name) return;
    void action(async () => {
      await client.request({
        method: "accounts.update",
        accountId: entry.id,
        name: next,
      });
      await changed(entry.id);
    });
  };

  /* Drag: the card follows the pointer, the others slide into their new slots;
     on release the new order is saved. A press that does not move chooses it. */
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

  const state = (entry: ProviderEntry) => {
    const a = entry.account;
    const need = needs[entry.id];
    if (login?.accountId === entry.id && login.status === "pending") return <Status tone="pending">{t("settings.providers.state.signingIn")}</Status>;
    if (a && !a.enabled) return <Status tone="off">{t("settings.providers.state.off")}</Status>;
    // A saved API key already has a change button in Details. Keep the error visible beside it.
    if (a?.managed && a.state === "connected" && !isApiKey(a) && (need === "signin" || need === "key"))
      return (
        <Button
          icon="stSignIn"
          disabled={busy || login?.status === "pending"}
          title={needWord(need)}
          onClick={() => void action(() => beginLogin(a.id))}
        >
          {t("settings.providers.state.signInAgain")}
        </Button>
      );
    if (need && !(a?.managed && a.state !== "connected")) return <Status tone="warn">{needWord(need)}</Status>;
    if (a?.managed && a.state !== "connected")
      return (
        <Button
          icon={isApiKey(a) ? undefined : "stSignIn"}
          disabled={busy || login?.status === "pending"}
          onClick={() => {
            if (isApiKey(a)) {
              setError("");
              setEditingKey(entry);
            } else void action(() => beginLogin(a.id));
          }}
        >
          {isApiKey(a)
            ? t("settings.providers.state.addApiKey")
            : t("settings.providers.state.signInWith", { provider: entry.provider === "claude" ? "Claude" : isGemini(a) ? "Google" : "ChatGPT" })}
        </Button>
      );
    if (a && a.state !== "connected")
      return (
        <Status tone="warn" title={entry.error}>
          {t("settings.providers.state.unavailable")}
        </Status>
      );
    if (!a && !entry.ready) return <Status tone="warn">{t("settings.providers.state.unavailable")}</Status>;
    return <Status tone="on">{isApiKey(a) ? t("settings.providers.state.keySaved") : t("settings.providers.state.connected")}</Status>;
  };

  const card = (entry: ProviderEntry, i: number) => {
    const preset = cardPreset(entry),
      s = cardState(entry, login, needs[entry.id]),
      plan = providerPlan(entry, usagePlan(entry.id)),
      limit = atLimit(limitLines(usageOf(entry.id)?.limits)),
      dragging = drag?.moved && drag.id === entry.id,
      // The offsets are of the cards as the drag found them: a card the catalog adds meanwhile
      // has none, and stays where it is.
      slot = offsets?.[i],
      shift = dragging ? `translate(${drag!.dx}px, ${drag!.dy}px)` : slot ? `translate(${slot.x}px, ${slot.y}px)` : undefined;
    return (
      <div
        key={entry.id}
        role="listitem"
        data-card
        data-setting={!geminiSetup && entry === firstGemini ? "antigravity" : undefined}
        className={`pvx-card${dragging ? " is-dragging" : ""}${entry.hidden || entry.disabled ? " is-off" : ""}`}
        style={{ ...tintStyle(preset), transform: shift }}
      >
        <button
          type="button"
          className="pvx-card-hit"
          aria-label={t("settings.providers.card.label", {
            summary: [entry.name, s.word, plan, limit?.said, entry.hidden ? t("settings.providers.card.hiddenInPicker") : ""].filter(Boolean).join(", "),
          })}
          aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
          onPointerDown={(e) => press(e, entry.id)}
          onPointerMove={follow}
          onPointerUp={release}
          onPointerCancel={() => setDrag(null)}
          onClick={(e) => {
            // A press from the keyboard (a press of the pointer is told by its release).
            if (e.detail === 0) openAccount(entry.id);
          }}
          onKeyDown={(e) => {
            if (!e.altKey) return;
            const by = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : 0;
            if (!by) return;
            e.preventDefault();
            move(entry.id, by);
          }}
        >
          <Icon name="stGrip" />
          <span className="pvx-dot" style={preset ? { background: swatchOf(preset) } : undefined} />
          <ProviderMark provider={entry.provider} tint={entry.preset} brand />
          <span className="pvx-account-copy">
            <span className="pvx-account-name">
              <b>{entry.name}</b>
              {limit && <span className="st-tag is-warn">{limit.tag}</span>}
            </span>
            <small>{metaOf(entry, login, usagePlan(entry.id))}</small>
          </span>
          {entry.hidden && <span className="st-tag">{t("settings.providers.card.hidden")}</span>}
          <Status tone={s.ok ? "on" : entry.disabled ? "off" : "warn"}>{s.word}</Status>
          <Icon name="stChevronRight" />
        </button>
      </div>
    );
  };

  const limits = new Map((usage?.accounts ?? []).map((a) => [a.instanceId, a] as const));
  const current = listed.find((e) => e.id === selected) ?? (!subView ? listed[0] : undefined);
  const detail = accountTab && !!current && subView === `account/${current.id}`;
  const providerCount = new Set(listed.map((e) => e.provider)).size;
  useEffect(() => {
    if (subView && !detail) setSubView(null);
  }, [subView, detail, setSubView]);
  const failed =
    login?.status === "failed" && login.error
      ? login.error
      : login?.status === "failed"
      ? t("settings.providers.error.loginFailed")
      : "";
  const blocked = busy || login?.status === "pending";
  const startAdding = (provider: AccountDraft["provider"]) =>
    setAdding({
      provider,
      kind: "account",
      name: provider === "codex" ? freeCodexName(entries) : provider === "antigravity" ? freeGeminiName(entries) : freeClaudeName(entries),
      preset: freePreset(entries),
      storage: "keyring",
      apiKey: "",
    });
  // The setup card installs Gemini's runtime and signs in its first account: shown while no Gemini
  // account is listed, while any reports the runtime missing, or while the first is not signed in.
  const firstGemini = listed.find((e) => e.provider === "antigravity");
  const geminiSetup =
    !firstGemini ||
    !!accounts?.some((a) => a.provider === "antigravity" && a.state === "unavailable") ||
    // Every Gemini account turned off: nothing else tells whether the runtime is there.
    !listed.some((e) => e.provider === "antigravity" && e.account?.enabled !== false) ||
    listed.some((e) => e.id === "antigravity:default" && !!e.account && e.account.enabled && e.account.state !== "connected");
  return (
    <>
      {detail ? (
        <SubViewHeader title={current.name} />
      ) : (
        <>
          {/* The section's head: its name, how many accounts of how many providers, the default
              model and «Aggiungi»; under them the limits of every account, in the picker's order,
              as the Usage panel draws them. A gauge pressed opens its account. `data-st-title`:
              the tabs say the section's name once this is out of sight. */}
          <header className="st-mhero is-flat pvx-limits" data-st-title="">
            <div className="pvx-lhead">
              <div className="pvx-ltitle">
                <h1>{t("settings.providers.title")}</h1>
                <p className="pvx-headline">
                  <b>{listed.length}</b>
                  {` ${tPlural("settings.providers.headline.accounts", listed.length)} · `}
                  <b>{providerCount}</b>
                  {` ${tPlural("settings.providers.headline.providers", providerCount)}`}
                </p>
              </div>
              <div className="pvx-ltools">
                <span className="pvx-deflabel" aria-hidden="true">
                  {t("settings.providers.defaultLabel")}
                </span>
                <DefaultModelSelect client={client} />
                <Button icon="stPlus" disabled={blocked} aria-haspopup="dialog" aria-label={t("settings.providers.addAnAccount")} onClick={() => setChoosing(true)}>
                  {t("settings.providers.add")}
                </Button>
              </div>
            </div>
            <LimitsCard rows={listed} accounts={limits} now={now} onOpen={openAccount} plain words={getLocale() === "it" ? LIMIT_WORDS_IT : LIMIT_WORDS} />
          </header>
          <SectionTabs
            counts={{ account: listed.length }}
            actions={accountTab && (
              <Button variant="ghost" icon="stRefresh" disabled={busy} onClick={() => setRefresh((n) => n + 1)}>
                {busy ? t("settings.providers.refreshing") : t("settings.providers.refresh")}
              </Button>
            )}
          />
        </>
      )}
      {activeTab === "modelli" && <DefaultModels client={client} onChoose={onChoose} onClose={closeSettings} onProviders={() => setActiveTab("account")} />}
      {activeTab === "versioni" && <ProviderVersions client={client} />}
      {(error || failed) && (
        <p className="st-alert" role="alert">
          {error || failed}
        </p>
      )}
      {accountTab && !detail && (
        <>
          <Group
            title={t("settings.providers.accounts.title")}
            description={t("settings.providers.accounts.description")}
            actions={
              <Button icon="stPlus" data-setting="add-account" disabled={blocked} aria-haspopup="dialog" onClick={() => setChoosing(true)}>
                {t("settings.providers.accounts.add")}
              </Button>
            }
          >
            <div ref={grid} className={`pvx-grid${drag?.moved ? " is-dragging" : ""}`} role="list" aria-label={t("settings.providers.accounts.title")} data-setting="providers">
              {listed.map(card)}
              {!listed.length && <p className="st-empty">{busy ? t("settings.providers.accounts.reading") : t("settings.providers.accounts.none")}</p>}
            </div>
          </Group>
          <Group title={t("settings.providers.colors.title")}>
            <Row
              id="subagent-colours"
              title={t("settings.providers.subagentTint.label")}
              description={t("settings.providers.subagentTint.description")}
              control={<Switch label={t("settings.providers.subagentTint.label")} checked={prefs.subagentTint} onChange={(subagentTint) => saveProviderPrefs(client, { subagentTint })} />}
            />
          </Group>
          {(missing.length > 0 || geminiSetup) && (
            <Group title={t("settings.providers.setup.title")} plain>
              <div role="list" className="pvx-setup">
                {missing.map((entry) => (
                  <div key={entry.id} role="listitem" className="pvx-card is-plain is-off" title={entry.error}>
                    <span className="pvx-card-top">
                      <span className="pvx-card-name">{entry.name}</span>
                      <ProviderMark provider={entry.provider} brand />
                    </span>
                    <span className="pvx-card-say">{metaOf(entry, null)}</span>
                    <span className="pvx-card-foot">
                      <Status tone="warn" title={entry.error}>
                        {t("settings.providers.state.unavailable")}
                      </Status>
                      <Button icon="stRefresh" disabled={busy} onClick={() => void action(() => changed(entry.id))}>
                        {t("common.retry")}
                      </Button>
                    </span>
                  </div>
                ))}
                {geminiSetup && <AntigravitySetup client={client} refresh={refresh} onConnected={() => changed("antigravity:default")} />}
              </div>
            </Group>
          )}
          <p className="st-foot">{t("settings.providers.foot")}</p>
        </>
      )}
      {current && (detail || !activeTab) && (
        <Details
          key={current.id}
          entry={current}
          index={listed.indexOf(current)}
          count={listed.length}
          meta={metaOf(current, login, usagePlan(current.id))}
          limits={limitLines(usageOf(current.id)?.limits)}
          models={catalog.models.filter((m) => instanceId(m) === current.id).length}
          plan={providerPlan(current, usagePlan(current.id))}
          tint={prefs.subagentTint}
          state={state(current)}
          busy={busy}
          login={login?.accountId === current.id && login.status === "pending" ? login : null}
          loginCode={loginCode}
          onLoginCode={setLoginCode}
          onColor={(id) =>
            // A provider with a palette of its own goes back to it on its own colour, written down as none.
            OWN_AGENT_PALETTE.has(current.provider) && id === originalPreset(current) ? clearColor(current.id) : setColor(current.id, id)
          }
          onTint={(subagentTint) => saveProviderPrefs(client, { subagentTint })}
          onHidden={() => toggleHidden(current.id)}
          onMove={(by) => move(current.id, by)}
          onRename={(name) => rename(current, name)}
          onSignOut={(a) =>
            void action(async () => {
              await client.request({ method: "accounts.logout", accountId: a.id });
              await changed(a.id);
            })
          }
          onEditKey={() => {
            setError("");
            setEditingKey(current);
          }}
          onEnabled={(a) =>
            void action(async () => {
              await client.request({ method: "accounts.update", accountId: a.id, enabled: !a.enabled });
              await changed(a.id);
            })
          }
          onRemove={(a) =>
            void action(async () => {
              await client.request({ method: "accounts.remove", accountId: a.id });
              setSelected(null);
              setSubView(null);
              await changed(a.id);
            })
          }
          onOpenLogin={(url) => {
            const open = loginOpener(current.id);
            if (open) void action(() => open(url));
            else window.open(url, "_blank", "noopener,noreferrer");
          }}
          onCopyLink={(url) => void action(() => navigator.clipboard.writeText(url))}
          onCancelLogin={(l) =>
            void action(async () => {
              setLogin(await client.request({ method: "accounts.cancelLogin", accountId: l.accountId }));
              setLoginCode("");
              await changed(l.accountId);
            })
          }
          onCompleteLogin={(l, code) =>
            void action(async () => {
              const next = await client.request<ProviderLogin>({ method: "accounts.completeLogin", accountId: l.accountId, code });
              setLoginCode("");
              setLogin(next);
              if (next.status !== "pending") await changed(l.accountId);
            }, code)
          }
        />
      )}
      {choosing && (
        <ProviderChoice
          onCancel={() => setChoosing(false)}
          onPick={(provider) => {
            setChoosing(false);
            startAdding(provider);
          }}
        />
      )}
      {adding && (
        <AddAccount
          draft={adding}
          busy={busy}
          onChange={setAdding}
          onCancel={() => setAdding(null)}
          onCreate={() => {
            const draft = adding;
            setAdding(null);
            void action(async () => {
              const account = await client.request<ProviderAccount>({
                method: "accounts.add",
                provider: draft.provider,
                name: draft.name.trim(),
                ...(draft.provider === "codex" ? { storage: draft.storage } : {}),
                ...(draft.provider === "claude" ? { kind: draft.kind } : {}),
                ...(draft.kind === "apiKey" ? { apiKey: draft.apiKey.trim() } : {}),
              });
              saveProviderPrefs(client, {
                colors: { ...colours(), [account.id]: draft.preset },
              });
              await reload(false);
              if (mounted.current) openAccount(account.id);
              if (draft.kind === "account") await beginLogin(account.id);
              await changed(account.id);
            }, draft.apiKey);
          }}
        />
      )}
      {editingKey && (
        <EditApiKey
          name={editingKey.name}
          busy={busy}
          error={error}
          onCancel={() => setEditingKey(null)}
          onSave={(apiKey) =>
            void action(async () => {
              await client.request({
                method: "accounts.update",
                accountId: editingKey.id,
                apiKey,
              });
              setEditingKey(null);
              await changed(editingKey.id);
            }, apiKey)
          }
        />
      )}
    </>
  );
}

/** «18:20», or «lun 09:00» past today. */
const when = (ms: number) => {
  const d = new Date(ms),
    today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString(intlLocale(), today ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
};

/**
 * The chosen account’s settings: its sign-in, its name, its plan
 * and limits; its colour and the sub-agents' switch; its place in the model
 * picker; and, folded, what turns it off or removes its key. Each line says what
 * it changes; no setting is left in a menu.
 */
function Details(props: {
  entry: ProviderEntry;
  index: number;
  count: number;
  meta: string;
  limits: LimitLine[];
  /** How many models the catalogue lists for it. */
  models: number;
  plan: string;
  tint: boolean;
  state: ReactNode;
  busy: boolean;
  login: ProviderLogin | null;
  loginCode: string;
  onLoginCode: (code: string) => void;
  onColor: (preset: string) => void;
  onTint: (on: boolean) => void;
  onHidden: () => void;
  onMove: (by: number) => void;
  onRename: (name: string) => void;
  onSignOut: (account: ProviderAccount) => void;
  onEditKey: () => void;
  onEnabled: (account: ProviderAccount) => void;
  /** A Gemini account: removed with its own sign-in folder, after a confirmation here. */
  onRemove?: (account: ProviderAccount) => void;
  onOpenLogin: (url: string) => void;
  onCopyLink: (url: string) => void;
  onCancelLogin: (login: ProviderLogin) => void;
  onCompleteLogin: (login: ProviderLogin, code: string) => void;
}) {
  const { entry, login } = props,
    a = entry.account,
    managed = !!a?.managed,
    preset = cardPreset(entry),
    own = presetById(originalPreset(entry)),
    label = adapterLabel(entry.provider);
  const blocked = props.busy || !!login;
  const [removing, setRemoving] = useState(false);
  // The name as typed until it is kept (Return or leaving the field): Settings is not closed meanwhile.
  const [nameTyped, setNameTyped] = useState<string | null>(null);
  useHolding({ kind: "name", typed: nameTyped, saved: entry.name });
  // Its sub-agents as they look now: in shades of its colour with the switch on, in their own colours with it off
  // (OpenCode's in their own graphite until the person chooses its account a colour).
  const agentTone = agentPreset(entry);
  const tones = props.tint && agentTone ? { dark: shades(agentTone.mark, "dark"), light: shades(agentTone.light.mark, "light") } : undefined;
  // OpenCode's colour is chosen here too, its own Graphite until then.
  const ownPalette = OWN_AGENT_PALETTE.has(entry.provider);
  const chosen = entry.preset ?? (ownPalette ? own : undefined);
  const agents = (
    <span className="pvx-agents" aria-hidden="true">
      {[3, 10, 17, 24, 31, 38].map((n) => (
        <AgentAvatar key={n} id={`${entry.id}-agent-${n}`} provider={entry.provider} size={20} tones={tones} />
      ))}
    </span>
  );
  return (
    <section className="pvx-detail" aria-label={t("settings.providers.detail.label", { name: entry.name })} style={tintStyle(preset)}>
      <header className="pvx-detail-head">
        <ProviderMark provider={entry.provider} tint={entry.preset} brand />
        <h2>{entry.name}</h2>
        {props.plan && <span className="st-tag">{props.plan}</span>}
        {props.limits.length > 0 && (
          <span className="pvx-bars">
            {props.limits.map((limit, index) => (
              <span key={index} className="pvx-limit">
                <span>{t("settings.providers.limit.used", { window: limitLabel(limit.label), used: limit.used })}</span>
                <i><b style={{ width: `${limit.used}%` }} /></i>
                {limit.resetsAt && <span className="st-say is-faint">{t("settings.providers.limit.resets", { when: when(limit.resetsAt) })}</span>}
              </span>
            ))}
          </span>
        )}
      </header>
      <Sheet>
        <SheetTitle>{t("settings.providers.detail.account")}</SheetTitle>
        <Line label={t("settings.providers.detail.signIn")} say={props.meta} wide>
          {props.state}
          {managed && a && a.enabled && a.state === "connected" && !isApiKey(a) && !isGemini(a) && (
            <Button disabled={blocked} onClick={() => props.onSignOut(a)}>
              {t("settings.providers.detail.signOut")}
            </Button>
          )}
          {managed && a && isApiKey(a) && a.state === "connected" && (
            <Button disabled={props.busy} onClick={props.onEditKey}>
              {t("settings.providers.detail.changeKey")}
            </Button>
          )}
          {!managed && a && <span className="st-say is-faint">{t("settings.providers.detail.cliHint", { provider: label })}</span>}
        </Line>
        {entry.provider === "opencode" && entry.ready && (
          <Line
            label={t("settings.providers.detail.models")}
            say={tPlural("settings.providers.detail.opencodeModels", props.models)}
            wide
          />
        )}
        {login && (
          <div className="pvx-login">
            {login.authUrl && (
              <>
                <Button icon="stExternal" onClick={() => props.onOpenLogin(login.authUrl!)}>
                  {t("settings.providers.login.reopen")}
                </Button>
                <Button icon="stCopy" onClick={() => props.onCopyLink(login.authUrl!)}>
                  {t("settings.providers.login.copyLink")}
                </Button>
              </>
            )}
            <Button variant="ghost" disabled={props.busy} onClick={() => props.onCancelLogin(login)}>
              {t("common.cancel")}
            </Button>
            {login.requiresCode && (
              <form
                className="pv-code"
                onSubmit={(e) => {
                  e.preventDefault();
                  const code = props.loginCode.trim();
                  if (code && !props.busy) props.onCompleteLogin(login, code);
                }}
              >
                <label className="sr-only" htmlFor="pv-login-code">
                  {t("settings.providers.login.code")}
                </label>
                <input
                  id="pv-login-code"
                  className="st-input"
                  type="password"
                  placeholder={t("settings.providers.login.codePlaceholder")}
                  autoComplete="off"
                  spellCheck={false}
                  value={props.loginCode}
                  disabled={props.busy}
                  onChange={(e) => props.onLoginCode(e.target.value)}
                />
                <button className="st-button is-primary" disabled={props.busy || !props.loginCode.trim()}>
                  {t("settings.providers.login.complete")}
                </button>
              </form>
            )}
          </div>
        )}
        {managed && (
          <Line label={t("settings.providers.detail.name")} say={t("settings.providers.detail.nameSay")}>
            <input
              className="st-input pvx-name"
              defaultValue={entry.name}
              aria-label={t("settings.providers.detail.nameOf", { name: entry.name })}
              maxLength={80}
              onChange={(e) => setNameTyped(e.currentTarget.value)}
              onBlur={(e) => {
                props.onRename(e.currentTarget.value);
                setNameTyped(null);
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
          </Line>
        )}
        <SheetTitle>{t("settings.providers.color.title")}</SheetTitle>
        {chosen ? (
          <Line
            label={t("settings.providers.color.title")}
            say={
              ownPalette && !entry.preset
                ? t("settings.providers.color.ownPalette", { color: chosen.name, provider: label })
                : t(props.tint ? "settings.providers.color.paintsTint" : "settings.providers.color.paints", { color: chosen.name })
            }
            wide
          >
            <Tiles<string>
              label={t("settings.providers.color.of", { name: entry.name })}
              kind="dot"
              value={chosen.id}
              options={PRESETS.map((p) => ({
                value: p.id,
                title: p.id === own?.id ? t("settings.providers.color.original", { color: p.name, provider: label }) : p.name,
                art: <span className="pvx-swatch" style={{ background: swatchOf(p) }} />,
              }))}
              onChange={props.onColor}
            />
            {own && chosen.id !== own.id && (
              <Button variant="ghost" onClick={() => props.onColor(own.id)}>
                {t("settings.providers.color.restore", { color: own.name, provider: label })}
              </Button>
            )}
          </Line>
        ) : (
          <Line
            label={t("settings.providers.color.title")}
            say={preset ? t("settings.providers.color.keepsNamed", { provider: label, color: preset.name }) : t("settings.providers.color.keeps", { provider: label })}
          />
        )}
        <Line label={t("settings.providers.detail.subagents")} say={props.tint ? t("settings.providers.detail.subagentsTint") : t("settings.providers.detail.subagentsOwn")} wide>
          <Switch label={t("settings.providers.subagentTint.label")} checked={props.tint} onChange={props.onTint} />
          {agents}
        </Line>
        <SheetTitle>{t("settings.providers.detail.inPicker")}</SheetTitle>
        <Line
          label={t("settings.providers.detail.visibility")}
          say={
            entry.hidden
              ? t("settings.providers.detail.hiddenSay")
              : t("settings.providers.detail.position", { position: props.index + 1, count: props.count })
          }
          wide
        >
          <Switch label={t("settings.providers.detail.showInPicker")} checked={!entry.hidden} onChange={props.onHidden} />
          <Button disabled={props.index <= 0} onClick={() => props.onMove(-1)}>
            {t("settings.providers.detail.moveEarlier")}
          </Button>
          <Button disabled={props.index >= props.count - 1} onClick={() => props.onMove(1)}>
            {t("settings.providers.detail.moveLater")}
          </Button>
        </Line>
      </Sheet>
      {managed && a && (
        <Advanced
          title={t("settings.providers.detail.offOrRemove")}
          hint={isApiKey(a) ? t("settings.providers.detail.offOrRemoveKey") : isGemini(a) ? t("settings.providers.detail.offOrRemoveGemini") : t("settings.providers.detail.offOnly")}
        >
          <Sheet>
            <Line
              label={a.enabled ? t("settings.providers.detail.turnOff") : t("settings.providers.detail.turnOn")}
              say={a.enabled ? t("settings.providers.detail.turnOffSay") : t("settings.providers.detail.turnOnSay")}
              wide
            >
              <Button disabled={blocked} onClick={() => props.onEnabled(a)}>
                {a.enabled ? t("settings.providers.detail.turnOffAccount") : t("settings.providers.detail.turnOnAccount")}
              </Button>
            </Line>
            {isApiKey(a) && a.enabled && a.state === "connected" && (
              <Line label={t("settings.providers.apiKey.title")} say={t("settings.providers.apiKey.removeSay")} wide>
                <Button variant="danger" disabled={blocked} onClick={() => props.onSignOut(a)}>
                  {t("settings.providers.apiKey.remove")}
                </Button>
              </Line>
            )}
            {isGemini(a) && props.onRemove && (
              <Line
                label={t("settings.providers.remove.title")}
                say={removing ? t("settings.providers.remove.confirm", { name: entry.name }) : t("settings.providers.remove.say")}
                wide
              >
                {removing ? (
                  <>
                    <Button variant="danger" disabled={blocked} onClick={() => { setRemoving(false); props.onRemove!(a); }}>
                      {t("settings.providers.remove.account")}
                    </Button>
                    <Button disabled={props.busy} onClick={() => setRemoving(false)}>
                      {t("common.cancel")}
                    </Button>
                  </>
                ) : (
                  <Button variant="danger" disabled={blocked} onClick={() => setRemoving(true)}>
                    {t("settings.providers.remove.ask")}
                  </Button>
                )}
              </Line>
            )}
          </Sheet>
        </Advanced>
      )}
    </section>
  );
}

function Swatches({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (id: string) => void;
}) {
  return (
    <div className="pv-swatches" role="radiogroup" aria-label={t("settings.providers.color.title")}>
      {PRESETS.map((q) => (
        <button
          key={q.id}
          type="button"
          role="radio"
          className="pvc-swatch"
          aria-checked={q.id === value}
          aria-label={q.name}
          title={q.name}
          style={{ background: swatchOf(q), ...tintStyle(q) }}
          onClick={() => onChange(q.id)}
        >
          <Icon name="stCheck" />
        </button>
      ))}
    </div>
  );
}

function ProviderChoice({ onCancel, onPick }: { onCancel: () => void; onPick: (provider: AccountDraft["provider"]) => void }) {
  const [selected, setSelected] = useState<AccountDraft["provider"] | null>(null);
  return (
    <Dialog
      className="pvx-choose"
      title={t("settings.providers.addAnAccount")}
      description={t("settings.providers.choice.step")}
      onCancel={onCancel}
      onSubmit={() => selected && onPick(selected)}
      actions={
        <>
          <Button variant="ghost" onClick={onCancel}>{t("common.cancel")}</Button>
          <button className="st-button is-primary" disabled={!selected}>{t("settings.providers.choice.continue")}</button>
        </>
      }
    >
      <div className="pvx-choices">
        {([
          ["claude", "Claude", t("settings.providers.choice.claude")],
          ["codex", "Codex", t("settings.providers.choice.codex")],
          ["antigravity", "Gemini", t("settings.providers.choice.gemini")],
        ] as const).map(([id, label, description], i) => (
          <button key={id} type="button" autoFocus={!i} aria-pressed={selected === id} onClick={() => setSelected(id)}>
            <ProviderMark provider={id} brand />
            <b>{label}</b>
            <span>{description}</span>
          </button>
        ))}
      </div>
      <p className="st-say">{t("settings.providers.choice.cliOnly")}</p>
    </Dialog>
  );
}

function AddAccount({
  draft,
  busy,
  onChange,
  onCancel,
  onCreate,
}: {
  draft: AccountDraft;
  busy: boolean;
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
          : t("settings.providers.add.accountTitle", { provider: draft.provider === "antigravity" ? "Gemini" : adapterLabel(draft.provider) })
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
