import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Client } from "@cadrega/client";
import { notificationDndActive, type NotificationCategory, type NotificationSettings, type NotificationSettingsPatch } from "@cadrega/contracts";
import { Icon, useCell } from "../ui";
import { modelStore } from "../models";
import { useProviders } from "../providerState";
import { ChatMark } from "../orchestraChats";
import { FOLD_CLOSE_MS, SegnoCapsule, SegnoRest } from "../island/segno/Segno";
import type { SegnoNotice } from "../island/segno/types";
import { lifeMs, noticeClass, notificationAllowed } from "../notch/model";
import { Button, Group, ModalHero, Row, SectionTabs, Segmented, Slider, Switch, useSettingsNav } from "./controls";
import { formatNumber, formatTime, t, tPlural, useT } from "../i18n";
import { CATEGORY_ROWS, dndOptions, mobileOwner, categoryPatch, categoryRowId, dndPatch, dndShown, dndWords, limitRows, mutePatch, type LimitRow } from "./notificationRows";
import { MobileNotificationSettings } from "./MobileNotificationSettings";
import { notificationSettingsStore } from "./notificationSettingsStore";
import "./notification-settings.css";

/** What the page asks of its store: a change, sent at once or a moment later (a slider). */
export interface NotificationStore {
  update: (patch: NotificationSettingsPatch, soon?: boolean) => void;
}

/** The section's tabs (sections.ts `MODAL_SECTIONS`). */
export type NotificationTab = "categorie" | "limiti" | "quiete";
const TABS: readonly NotificationTab[] = ["categorie", "limiti", "quiete"];
/** Which windows «Silenzia fino al reset» lists: all, those at or over the threshold, the silenced ones. */
export type LimitFilter = "all" | "over" | "muted";

/** The categories' glyphs, 24 grid, drawn in the row's ink (the approved preview's). */
const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const GLYPHS: Record<NotificationCategory, ReactNode> = {
  ask: (
    <>
      <path {...stroke} d="M5.5 4.5h13a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H10l-4 3v-3h-.5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2Z" />
      <path {...stroke} d="M10.1 8.8a2 2 0 0 1 3.8.6c0 1.2-1.9 1.5-1.9 2.6M12 14.4v.1" />
    </>
  ),
  // Orchestra is always its circle (OrchestraMark.tsx `ORCHESTRA_PATHS.circle`).
  orchestra: <path {...stroke} d="M12 3c4.97 0 9 4.03 9 9s-4.03 9-9 9-9-4.03-9-9 4.03-9 9-9" />,
  limits: (
    <>
      <path {...stroke} d="M6.2 17.8a8.2 8.2 0 1 1 11.6 0" opacity={0.3} />
      <path {...stroke} d="M6.2 17.8a8.2 8.2 0 1 1 11.6 0" pathLength={100} strokeDasharray="78 100" />
    </>
  ),
  background: <path {...stroke} d="M5 12.5l4.2 4.2L19 7" />,
  errors: (
    <>
      <circle {...stroke} cx={12} cy={12} r={9} />
      <path {...stroke} d="M9 9l6 6M15 9l-6 6" />
    </>
  ),
  reminders: <path {...stroke} d="M7 4h10v16l-5-3.6L7 20Z" />,
  connect: (
    <>
      <rect {...stroke} x={3} y={5} width={11} height={8} rx={2} />
      <rect {...stroke} x={10} y={11} width={11} height={8} rx={2} />
    </>
  ),
  providers: (
    <>
      <circle {...stroke} cx={9} cy={9} r={4} />
      <path {...stroke} d="M12 12l8 8M16.5 16.5l2-2" />
    </>
  ),
};
const Glyph = ({ id }: { id: NotificationCategory }) => (
  <svg className="st-notif-glyph" viewBox="0 0 24 24" width={18} height={18} aria-hidden="true">
    {GLYPHS[id]}
  </svg>
);

/** A provider by the name the person reads over its accounts' windows. */
const PROVIDER_NAMES: Record<string, string> = { claude: "Claude", codex: "Codex", grok: "Grok", antigravity: "Antigravity", meta: "Muse", opencode: "OpenCode", mistral: "Mistral Vibe" };
/** «6 s», «9,6 s». */
const seconds = (ms: number) => t("settings.notifications.seconds", { value: formatNumber(Math.round(ms / 100) / 10) });
/** A sentence of the catalog with its `**…**` parts in bold. */
function rich(text: string): ReactNode {
  const parts = text.split(/\*\*(.+?)\*\*/);
  return parts.length === 1 ? text : <>{parts.map((part, i) => (i % 2 ? <b key={i}>{part}</b> : part))}</>;
}

/**
 * Settings › Notifiche (packages/contracts/src/notifications.ts): what the capsule at the top of
 * the window may say, for how long, and when it keeps quiet. The hero is that capsule on a small
 * screen, live: it says the notification of the category under the pointer, as the settings would
 * let it (off, silent under «Non disturbare», for as long as «Durata» gives it). Then the three
 * tabs: the eight categories, the limits with each account's windows to silence, and the quiet.
 * Every setting of `notificationSettingsSchema` has its control here.
 */
export function NotificationSettingsPanel({ client }: { client: Client }) {
  const store = notificationSettingsStore(client),
    settings = useCell(store.state),
    usage = useCell(client.usage),
    { entries } = useProviders(client),
    nav = useSettingsNav();
  // The page's words are read in the language in use: a change of it draws the page again
  // (its parts keep no state and call no hook) and reads the rows' words again.
  const t = useT();
  useEffect(() => {
    void store.load();
    void modelStore(client).load();
    // The windows as they stand now: what is older than a few minutes is read again. (A change
    // made in another window, the capsule's own «Silenzia», reaches the store by itself.)
    void client.request({ method: "usage.refresh" }).catch(() => {});
  }, [store, client]);
  const now = useNow(settings.dndUntil);
  // The accounts by name, in the order of Settings › Providers.
  const names = useMemo(() => new Map(entries.map((e) => [e.id, e.name])), [entries]);
  const rows = useMemo(() => limitRows(usage, names, settings, now), [usage, names, settings, now, t]);
  const tab = TABS.find((t) => t === nav.activeTab) ?? "categorie";
  /** The category the capsule says, how many times «Prova» was pressed, and which windows are listed. */
  const [shown, setShown] = useState<NotificationCategory>("ask"),
    [again, setAgain] = useState(0),
    [filter, setFilter] = useState<LimitFilter>("all");
  // On «Limiti» the capsule says a limit: the one the threshold and the mutes leave it.
  useEffect(() => {
    if (tab === "limiti") setShown("limits");
  }, [tab]);
  return (
    <NotificationPage
      store={store}
      settings={settings}
      rows={rows}
      now={now}
      phones={mobileOwner() && <MobileNotificationSettings client={client} settings={settings} now={now} />}
      // Outside the modal (drawn alone) there are no tabs to choose with: every pane.
      {...(nav.section ? { tab } : {})}
      tabs={<SectionTabs counts={{ categorie: CATEGORY_ROWS.filter((c) => settings.categories[c.id]).length, ...(rows.length ? { limiti: rows.length } : {}) }} />}
      stage={<CapsulePreview settings={settings} rows={rows} now={now} shown={shown} again={again} />}
      shown={shown}
      onShow={setShown}
      onTry={() => setAgain((n) => n + 1)}
      onTab={nav.setActiveTab}
      filter={filter}
      onFilter={setFilter}
    />
  );
}

/** The time, read again each minute and when «Non disturbare» ends, so the page says what holds. */
function useNow(until: number | null) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const wait = until != null && until > now ? Math.min(60_000, until - now + 50) : 60_000;
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [now, until]);
  return now;
}

/**
 * The page from its values alone (no store of its own, no clock, no state): what the panel draws.
 * The hero with the master switch, then the pane of `tab`, or every pane when none is said (a page
 * drawn alone, a test). What moves (the capsule on the hero's screen, the modal's tabs) comes in
 * from the panel: `stage`, `tabs`.
 */
export function NotificationPage({
  store,
  settings,
  rows,
  now,
  tab,
  tabs,
  phones,
  stage,
  shown,
  onShow,
  onTry,
  onTab,
  filter = "all",
  onFilter,
}: {
  store: NotificationStore;
  settings: NotificationSettings;
  rows: LimitRow[];
  now: number;
  tab?: NotificationTab;
  /** The section's tabs, between the hero and the panes. */
  tabs?: ReactNode;
  phones?: ReactNode;
  /** The hero's scene: the capsule on its screen. */
  stage?: ReactNode;
  /** The category the capsule is saying: its row is lit. */
  shown?: NotificationCategory;
  /** A category came under the pointer or took the focus. */
  onShow?: (id: NotificationCategory) => void;
  /** «Prova»: the capsule comes out again. */
  onTry?: () => void;
  onTab?: (tab: NotificationTab) => void;
  filter?: LimitFilter;
  onFilter?: (filter: LimitFilter) => void;
}) {
  const off = !settings.enabled;
  const dnd = dndShown(settings, now);
  const every = !tab;
  return (
    <>
      <ModalHero
        title={t("settings.notifications.title")}
        description={t("settings.notifications.description")}
        className="st-nt-hero"
        stage={stage}
        controls={
          <>
            <label className="st-nt-master st-found-target" data-setting="notifications-enabled" data-tip={t("settings.notifications.master.tip")}>
              <Switch label={t("settings.notifications.master.label")} checked={settings.enabled} onChange={(enabled) => store.update({ enabled })} />
              {t("settings.notifications.master.label")}
            </label>
            <Button variant="secondary" className="st-nt-try" disabled={off} aria-label={t("settings.notifications.try.aria")} onClick={() => onTry?.()}>
              {t("settings.notifications.try.label")}
            </Button>
            <button type="button" className={`st-mhero-pill st-nt-dnd${dnd === "off" ? "" : " is-on"}`} disabled={off} aria-label={t("settings.notifications.dnd.pill", { state: dndState(settings, now) })} onClick={() => onTab?.("quiete")}>
              <Icon name="moon" />
              {t("settings.notifications.dnd.title")}
              <small>{dndState(settings, now)}</small>
            </button>
          </>
        }
      />
      {tabs}
      {(every || tab === "categorie") && (
        <Group title={t("settings.notifications.what.title")} description={t("settings.notifications.what.description")}>
          <div
            className="st-nt-cats"
            // A category under the pointer, or with the focus in it, is the one the capsule says.
            onPointerOver={onShow && ((e) => showFrom(e.target, onShow))}
            onFocus={onShow && ((e) => showFrom(e.target, onShow))}
          >
            {CATEGORY_ROWS.map((c) => (
              <CategoryRows key={c.id} id={c.id} store={store} settings={settings} rows={rows} off={off} shown={shown} onTab={onTab} />
            ))}
          </div>
        </Group>
      )}
      {(every || tab === "categorie") && phones && <div className="st-group" data-setting="notifications-iphone">{phones}</div>}
      {(every || tab === "limiti") && <LimitsPane store={store} settings={settings} rows={rows} off={off} filter={filter} onFilter={onFilter} />}
      {(every || tab === "quiete") && (
        <Group title={t("settings.notifications.quiet.title")} description={t("settings.notifications.quiet.description")}>
          <BehaviourRows store={store} settings={settings} off={off} now={now} />
        </Group>
      )}
    </>
  );
}

/** «Non disturbare» in a word, for the hero: off, on, or until when. */
function dndState(settings: Pick<NotificationSettings, "dnd" | "dndUntil">, now: number) {
  const mode = dndShown(settings, now);
  if (mode === "off") return t("settings.notifications.dnd.state.off");
  if (mode === "on") return t("settings.notifications.dnd.state.on");
  return t("settings.notifications.dnd.state.until", { time: formatTime(settings.dndUntil!) });
}

/** The category of the row an event came from: its own row, or the one a line is set in under. */
function showFrom(target: EventTarget, onShow: (id: NotificationCategory) => void) {
  for (let row = (target as HTMLElement).closest?.<HTMLElement>(".st-row") ?? null; row; row = row.previousElementSibling as HTMLElement | null) {
    const category = CATEGORY_ROWS.find((c) => row!.dataset.setting === categoryRowId(c.id));
    if (category) return onShow(category.id);
  }
}

/** A category's row and, while it is on, the choices of its own under it. */
export function CategoryRows({
  id,
  store,
  settings,
  rows,
  off,
  shown,
  onTab,
}: {
  id: NotificationCategory;
  store: NotificationStore;
  settings: NotificationSettings;
  rows: LimitRow[];
  off: boolean;
  shown?: NotificationCategory;
  onTab?: (tab: NotificationTab) => void;
}) {
  const c = CATEGORY_ROWS.find((row) => row.id === id)!;
  const on = settings.categories[id];
  const lit = shown === id ? "is-shown" : undefined;
  return (
    <>
      <Row
        id={categoryRowId(id)}
        title={c.title}
        description={c.description}
        disabled={off}
        {...(lit ? { className: lit } : {})}
        leading={<Glyph id={id} />}
        control={<Switch label={c.title} checked={on} disabled={off} onChange={(next) => store.update(categoryPatch(id, next))} />}
      />
      {id === "orchestra" && on && <OrchestraRows store={store} settings={settings} off={off} />}
      {id === "limits" && on && <LimitsLink settings={settings} rows={rows} off={off} onTab={onTab} />}
    </>
  );
}

/** Under Orchestra: each started chat that finishes, or one summary when the work is done. */
export function OrchestraRows({ store, settings, off }: { store: NotificationStore; settings: NotificationSettings; off: boolean }) {
  return (
    <Row
      id="notifications-orchestra-finished"
      className="st-notif-sub"
      title={t("settings.notifications.orchestra.title")}
      description={t("settings.notifications.orchestra.description")}
      disabled={off}
      control={
        <Segmented
          label={t("settings.notifications.orchestra.title")}
          value={settings.orchestraFinished}
          disabled={off}
          options={[
            ["end", t("settings.notifications.orchestra.end")],
            ["each", t("settings.notifications.orchestra.each")],
          ]}
          onChange={(orchestraFinished) => store.update({ orchestraFinished })}
        />
      }
    />
  );
}

/** Under the limits: where their own choices are, and how they stand. Pressed whole, it goes to «Limiti». */
function LimitsLink({ settings, rows, off, onTab }: { settings: NotificationSettings; rows: LimitRow[]; off: boolean; onTab?: (tab: NotificationTab) => void }) {
  const muted = rows.filter((r) => r.muted).length;
  return (
    <Row
      className="st-notif-sub"
      title={t("settings.notifications.limitsLink.title")}
      description={t("settings.notifications.limitsLink.description", {
        threshold: settings.limitThreshold,
        muted: muted === 0 ? t("settings.notifications.limitsLink.noneMuted") : tPlural("settings.notifications.limitsLink.muted", muted),
      })}
      disabled={off}
      {...(onTab ? { onClick: () => onTab("limiti") } : {})}
      control={
        <>
          {t("settings.notifications.limitsLink.go")}
          <Icon name="stChevronRight" />
        </>
      }
    />
  );
}

/**
 * «Limiti»: the threshold and the reset, then every account's usage windows to silence, by
 * provider. With the category off its choices stay in sight, off, with what turns it on again:
 * the search still finds each of them here.
 */
export function LimitsPane({
  store,
  settings,
  rows,
  off,
  filter = "all",
  onFilter,
}: {
  store: NotificationStore;
  settings: NotificationSettings;
  rows: LimitRow[];
  off: boolean;
  filter?: LimitFilter;
  onFilter?: (filter: LimitFilter) => void;
}) {
  const category = settings.categories.limits,
    quiet = off || !category;
  const limitsTitle = CATEGORY_ROWS.find((c) => c.id === "limits")!.title;
  const over = rows.filter((r) => r.level !== "under").length,
    muted = rows.filter((r) => r.muted).length;
  const listed = rows.filter((r) => (filter === "over" ? r.level !== "under" : filter === "muted" ? r.muted : true));
  // One card for each provider, in the order its first account comes.
  const providers = [...new Set(listed.map((r) => r.provider))];
  return (
    <>
      <Group title={t("settings.notifications.limits.title")} description={t("settings.notifications.limits.description")}>
        {!category && (
          <Row
            title={t("settings.notifications.limits.off.title", { category: limitsTitle })}
            description={t("settings.notifications.limits.off.description")}
            disabled={off}
            control={
              <Button variant="secondary" disabled={off} aria-label={t("settings.notifications.limits.off.aria", { category: limitsTitle })} onClick={() => store.update(categoryPatch("limits", true))}>
                {t("settings.notifications.limits.off.button")}
              </Button>
            }
          />
        )}
        <LimitRows store={store} settings={settings} off={quiet} />
      </Group>
      <section className="st-group" data-setting="notifications-muted">
        <div className="st-group-head">
          <div className="st-group-copy">
            <h2>{t("settings.notifications.muted.title")}</h2>
            <p>{rows.length ? t("settings.notifications.muted.description") : t("settings.notifications.muted.noAccounts")}</p>
          </div>
        </div>
        {rows.length > 0 && (
          <div className="st-nt-tools">
            <Segmented<LimitFilter>
              label={t("settings.notifications.filter.label")}
              value={filter}
              disabled={quiet}
              options={[
                ["all", t("settings.notifications.filter.all")],
                ["over", t("settings.notifications.filter.over")],
                ["muted", t("settings.notifications.filter.muted")],
              ]}
              onChange={(next) => onFilter?.(next)}
            />
            <span className="st-nt-tally">
              {over
                ? rich(t("settings.notifications.tally.over", { windows: tPlural("settings.notifications.windows", over), threshold: settings.limitThreshold }))
                : t("settings.notifications.tally.none", { threshold: settings.limitThreshold })}
              {muted > 0 && ` · ${tPlural("settings.notifications.tally.muted", muted)}`}
            </span>
          </div>
        )}
        {providers.map((provider) => {
          const own = listed.filter((r) => r.provider === provider);
          return (
            <div key={provider} className="st-card st-nt-provider">
              <div className="st-nt-provider-head">
                <ChatMark provider={provider} size={16} />
                <b>{PROVIDER_NAMES[provider] ?? provider}</b>
                <small>
                  {tPlural("settings.notifications.accounts", new Set(own.map((r) => r.account)).size)} · {tPlural("settings.notifications.windows", own.length)}
                </small>
              </div>
              {own.map((row) => (
                <MuteRow key={row.key} row={row} store={store} off={quiet} />
              ))}
            </div>
          );
        })}
        {rows.length > 0 && listed.length === 0 && (
          <div className="st-card">
            <div className="st-empty">{filter === "muted" ? t("settings.notifications.empty.muted") : t("settings.notifications.empty.over", { threshold: settings.limitThreshold })}</div>
          </div>
        )}
      </section>
    </>
  );
}

/** The limits' own choices: the threshold, and whether a reset is said. */
export function LimitRows({ store, settings, off }: { store: NotificationStore; settings: NotificationSettings; off: boolean }) {
  return (
    <>
      <Row
        id="notifications-threshold"
        title={t("settings.notifications.threshold.title")}
        description={t("settings.notifications.threshold.description")}
        disabled={off}
        control={
          <div className="st-notif-slider">
            <Slider label={t("settings.notifications.threshold.label")} value={settings.limitThreshold} min={50} max={95} step={5} disabled={off} onChange={(limitThreshold) => store.update({ limitThreshold }, true)} />
          </div>
        }
      />
      <Row
        id="notifications-limit-reset"
        title={t("settings.notifications.limitReset.title")}
        description={t("settings.notifications.limitReset.description")}
        disabled={off}
        control={<Switch label={t("settings.notifications.limitReset.title")} checked={settings.limitReset} disabled={off} onChange={(limitReset) => store.update({ limitReset })} />}
      />
    </>
  );
}

/** One usage window of one account: how full it is, when it resets, and its «Silenzia». */
export function MuteRow({ row, store, off }: { row: LimitRow; store: NotificationStore; off: boolean }) {
  return (
    <div className={`st-row st-notif-account${row.muted ? " is-muted" : ""}${off ? " is-disabled" : ""}`} data-setting={`notifications-mute-${row.account}-${row.window}`}>
      <span className="st-notif-account-name">
        <ChatMark provider={row.provider} size={16} />
        <b>{row.name}</b>
        <small>{row.detail}</small>
      </span>
      <span className="st-notif-meter" aria-hidden="true">
        {row.percent != null && <i data-level={row.level} style={{ width: `${row.percent}%` }} />}
      </span>
      <Button variant="secondary" className="st-notif-mute" disabled={off} aria-label={t(row.muted ? "settings.notifications.unmute.aria" : "settings.notifications.mute.aria", { name: row.name, detail: row.detail })} onClick={() => store.update(mutePatch(row, !row.muted))}>
        {t(row.muted ? "settings.notifications.unmute.label" : "settings.notifications.mute.label")}
      </Button>
    </div>
  );
}

/** How long a notification stays, and «Non disturbare». */
export function BehaviourRows({ store, settings, off, now }: { store: NotificationStore; settings: NotificationSettings; off: boolean; now: number }) {
  const dnd = dndShown(settings, now);
  return (
    <>
      <Row
        id="notifications-duration"
        title={t("settings.notifications.duration.title")}
        // The times are the engine's own (notch/model.ts `lifeMs`), at the lever's place.
        description={t("settings.notifications.duration.description", { info: seconds(lifeMs("info", settings.duration)), error: seconds(lifeMs("error", settings.duration)) })}
        disabled={off}
        control={
          <Segmented
            label={t("settings.notifications.duration.title")}
            value={settings.duration}
            disabled={off}
            options={[
              ["short", t("settings.notifications.duration.short")],
              ["normal", t("settings.notifications.duration.normal")],
              ["long", t("settings.notifications.duration.long")],
            ]}
            onChange={(duration) => store.update({ duration })}
          />
        }
      />
      <Row id="notifications-dnd" title={t("settings.notifications.dnd.title")} description={dndWords(settings, now)} disabled={off}>
        {/* Four choices with long names: on their own line, under the words. */}
        <Segmented label={t("settings.notifications.dnd.title")} value={dnd} disabled={off} options={dndOptions()} onChange={(mode) => store.update(dndPatch(mode, Date.now()))} />
      </Row>
      <Row
        id="notifications-dnd-pass"
        className="st-notif-sub"
        title={t("settings.notifications.dnd.pass.title")}
        description={t("settings.notifications.dnd.pass.description")}
        disabled={off || dnd === "off"}
        control={<Switch label={t("settings.notifications.dnd.pass.title")} checked={settings.dndPassBlocking} disabled={off || dnd === "off"} onChange={(dndPassBlocking) => store.update({ dndPassBlocking })} />}
      />
    </>
  );
}

/* ── The hero's scene: the capsule on a small screen ──────────────────────────────────────── */

/** What a category's notification looks like: the engine's topic for it, and what the capsule shows. */
interface Sample {
  /** The topic the engine classes it by (notch/model.ts `noticeClass`): its severity, whether it stays. */
  topic: string;
  notice: Omit<SegnoNotice, "severity">;
}

const open = () => ({ id: "open", label: t("common.open"), compact: true }) as const;
/** A usage window in the capsule's few words, from the row's own («5 ore», «settimanale · Fable»). */
const windowInBrief = (words: string) =>
  (["weekly", "session", "monthly"] as const)
    .reduce((said, kind) => said.replace(t(`settings.notifications.window.${kind}`), t(`settings.notifications.window.brief.${kind}`)), words)
    .replace(" · ", " ");

/**
 * One notification of each category, as the capsule would say it now. The words are examples; who
 * speaks, how much it matters and how long it stays are the engine's for that topic. The limits'
 * one is real: the fullest window at or over the threshold that is not silenced, or none.
 */
export function sampleOf(category: NotificationCategory, settings: Pick<NotificationSettings, "orchestraFinished">, rows: readonly LimitRow[]): Sample | null {
  const OPEN = open();
  switch (category) {
    case "ask":
      return { topic: "ask", notice: { sender: { kind: "provider", provider: "claude" }, subject: "Fix timeline", text: t("settings.notifications.sample.ask.text"), actions: [{ id: "allow", label: t("settings.notifications.sample.ask.allow"), compact: true }] } };
    case "orchestra":
      return settings.orchestraFinished === "each"
        ? { topic: "orchestra-done", notice: { sender: { kind: "orchestra" }, subject: t("settings.notifications.sample.orchestra.subject"), text: t("settings.notifications.sample.orchestra.each"), actions: [OPEN] } }
        : { topic: "orchestra-finished", notice: { sender: { kind: "orchestra" }, subject: t("settings.notifications.sample.orchestra.subject"), text: t("settings.notifications.sample.orchestra.end"), actions: [OPEN] } };
    case "limits": {
      const said = rows.filter((r) => !r.muted && r.percent != null && r.level !== "under").sort((a, b) => b.percent! - a.percent!);
      const row = said.find((r) => r.level === "near") ?? said[0];
      if (!row) return null;
      // The window in words, as the row's own line begins («5 ore», «settimanale · Fable»).
      const window = windowInBrief(row.detail.slice(0, Math.max(0, row.detail.indexOf(` · ${row.percent}%`)))) || row.window;
      return {
        topic: row.level === "reached" ? "limit-reached" : "limit-near",
        notice: {
          sender: { kind: "provider", provider: row.provider, account: row.account, accountLabel: row.name },
          subject: row.name,
          usage: [{ provider: row.provider, account: row.account, label: row.name, pct: row.percent!, window, resetsAt: row.resetsAt }],
          actions: [{ id: "mute", label: t("settings.notifications.mute.label"), compact: true }],
        },
      };
    }
    case "background":
      return { topic: "chat-finished", notice: { sender: { kind: "provider", provider: "codex" }, subject: "Teaser Fumé", text: t("settings.notifications.sample.background.text"), actions: [OPEN] } };
    case "errors":
      return { topic: "chat-failed", notice: { sender: { kind: "provider", provider: "grok" }, subject: t("settings.notifications.sample.errors.subject"), word: t("settings.notifications.sample.errors.word"), text: t("settings.notifications.sample.errors.text"), actions: [OPEN] } };
    case "reminders":
      return { topic: "later", notice: { sender: { kind: "reminder" }, subject: "Schema v16", text: t("settings.notifications.sample.reminders.text"), actions: [OPEN] } };
    case "connect":
      return { topic: "chat-elsewhere", notice: { sender: { kind: "connect", computer: "Mac-mini" }, subject: "Mac-mini", text: t("settings.notifications.sample.connect.text"), actions: [OPEN] } };
    case "providers":
      return { topic: "update", notice: { sender: { kind: "provider", provider: "codex" }, subject: "Codex", text: t("settings.notifications.sample.providers.text"), actions: [{ id: "update", label: t("settings.notifications.sample.providers.update"), compact: true }] } };
  }
}

/** What the capsule does now with the category in view, and the line under it that says why. */
export type CapsulePlan =
  /** Out with its words for `stayMs`; `stays`: a request, which then waits as its mark until answered. */
  | { state: "out"; notice: SegnoNotice; stayMs: number; stays: boolean; caption: ReactNode }
  /** Its mark alone: a blocking request let through «Non disturbare». */
  | { state: "rest"; notice: SegnoNotice; caption: ReactNode }
  /** Silent, in the notch. */
  | { state: "in"; caption: ReactNode };

/**
 * The capsule as the settings leave it: out with its notification for as long as «Durata» gives
 * it, only its mark (a blocking request let through «Non disturbare»), or back in the notch,
 * silent. Whether it may speak is the engine's own rule (`notificationAllowed`), and so are its
 * severity, its time and whether it stays (`noticeClass`, `lifeMs`).
 */
export function capsulePlan(category: NotificationCategory, settings: NotificationSettings, rows: readonly LimitRow[], now: number): CapsulePlan {
  const title = CATEGORY_ROWS.find((c) => c.id === category)!.title;
  if (!settings.enabled) return { state: "in", caption: rich(t("settings.notifications.caption.off")) };
  if (!settings.categories[category]) return { state: "in", caption: rich(t("settings.notifications.caption.categoryOff", { category: title })) };
  const sample = sampleOf(category, settings, rows);
  if (!sample) return { state: "in", caption: rows.length ? t("settings.notifications.caption.noWindows", { threshold: settings.limitThreshold }) : t("settings.notifications.caption.noAccounts") };
  const rule = noticeClass(sample.topic);
  const notice: SegnoNotice = { ...sample.notice, severity: rule.severity };
  if (!notificationAllowed(sample.topic, settings, now)) return { state: "in", caption: rich(t("settings.notifications.caption.dndQuiet")) };
  if (notificationDndActive(settings, now)) return { state: "rest", notice, caption: rich(t("settings.notifications.caption.dndRest")) };
  const stayMs = lifeMs(rule.severity, settings.duration);
  return {
    state: "out",
    notice,
    stayMs,
    stays: !!rule.persistent,
    caption: rich(t(rule.persistent ? "settings.notifications.caption.persistent" : "settings.notifications.caption.stays", { category: title, time: seconds(stayMs) })),
  };
}

/** prefers-reduced-motion, followed while the page is open. */
function useReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const query = matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => setReduced(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  return reduced;
}

/** How long the capsule stays in the notch between two showings of one notification, and a request as its mark. */
const BETWEEN_MS = 1400;
const MARK_MS = 2600;

/** Where the capsule of the preview is: out with its words, going back in, or (a request) waiting as its mark. */
type Step = { at: "out" } | { at: "closing"; then: "out" | "mark"; waitMs: number } | { at: "mark" };

/**
 * The capsule on a small screen with its notch: the real one (island/segno), saying the category
 * in view. It comes out of the notch, stays for the time «Durata» gives it (the ring round its
 * mark), goes back, and after a moment comes again, so the preview stays alive; a request stays as
 * its mark in between, as it does until answered. «Prova» sends it out anew. Nothing runs while
 * the hero is out of sight or the window hidden, and with reduced motion it is simply there. It
 * answers nothing: it is a picture of the capsule, not one.
 */
function CapsulePreview({ settings, rows, now, shown, again }: { settings: NotificationSettings; rows: LimitRow[]; now: number; shown: NotificationCategory; again: number }) {
  const screen = useRef<HTMLDivElement>(null),
    cap = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const [seen, setSeen] = useState(true);
  /** The step it is at, and which showing this is (each one opens out of the mark, its ring whole). */
  const [step, setStep] = useState<Step>({ at: "out" }),
    [turn, setTurn] = useState(0);
  const t = useT();
  const plan = useMemo(() => capsulePlan(shown, settings, rows, now), [shown, settings, rows, now, t]);
  const comeOut = () => {
    setStep({ at: "out" });
    setTurn((n) => n + 1);
  };
  // What is said: a change of it (another category, a setting that changes the words) arrives anew.
  const said = plan.state === "in" ? "in" : `${plan.state}:${shown}:${JSON.stringify(plan.notice)}:${plan.state === "out" ? plan.stayMs : ""}`;
  useEffect(comeOut, [said]);
  // «Prova»: back into the notch, and out again.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (reduced) comeOut();
    else setStep({ at: "closing", then: "out", waitMs: 180 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [again]);
  useEffect(() => {
    const el = screen.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    let on = true;
    const say = () => setSeen(on && document.visibilityState === "visible");
    const observer = new IntersectionObserver((entries) => {
      on = entries[entries.length - 1]!.isIntersecting;
      say();
    });
    observer.observe(el);
    document.addEventListener("visibilitychange", say);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", say);
    };
  }, []);
  // The screen is a miniature: a capsule wider than it is drawn smaller, whole, never cut.
  useLayoutEffect(() => {
    const el = cap.current,
      box = screen.current;
    if (!el || !box || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const room = box.clientWidth - 16,
        wide = el.offsetWidth;
      el.style.setProperty("--st-nt-fit", String(wide > room && room > 0 ? Math.max(0.6, room / wide) : 1));
    };
    fit();
    const sizes = new ResizeObserver(fit);
    sizes.observe(el);
    sizes.observe(box);
    return () => sizes.disconnect();
  }, []);
  const live = plan.state === "out" && seen && !reduced;
  const stays = plan.state === "out" && plan.stays,
    stayMs = plan.state === "out" ? plan.stayMs : 0;
  // The steps that are a matter of time. (A notification with a ring leaves when the ring is empty: below.)
  useEffect(() => {
    if (!live) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (step.at === "out" && stays) timer = setTimeout(() => setStep({ at: "closing", then: "mark", waitMs: 120 }), stayMs);
    else if (step.at === "closing") timer = setTimeout(() => (step.then === "mark" ? setStep({ at: "mark" }) : comeOut()), FOLD_CLOSE_MS + step.waitMs);
    else if (step.at === "mark") timer = setTimeout(comeOut, MARK_MS);
    return () => clearTimeout(timer);
  }, [step, turn, live, stays, stayMs]);
  return (
    <div ref={screen} className="st-nt-screen" aria-hidden="true">
      <div className="st-nt-app">
        <div className="st-nt-app-side">
          <i className="is-lit" />
          <i />
          <i />
          <i />
          <i />
        </div>
        <div className="st-nt-app-main">
          <i />
          <i />
          <i />
        </div>
      </div>
      <div className="st-nt-notch" />
      <div
        ref={cap}
        className="st-nt-cap"
        inert
        // Its time is over (the ring is empty): back into the notch, and out again after a moment.
        onAnimationEnd={(e) => {
          if (e.animationName === "sg-ring" && live && step.at === "out") setStep({ at: "closing", then: "out", waitMs: BETWEEN_MS });
        }}
      >
        {plan.state === "out" && step.at !== "mark" && (
          <SegnoCapsule
            key={turn}
            notice={plan.notice}
            life={plan.stays ? null : { totalMs: plan.stayMs, leftMs: plan.stayMs, running: live && step.at === "out" }}
            now={now}
            threshold={settings.limitThreshold}
            open={step.at === "out"}
            animate={!reduced}
            reducedMotion={reduced}
          />
        )}
        {(plan.state === "rest" || (plan.state === "out" && step.at === "mark")) && <SegnoRest notice={plan.notice} reducedMotion={reduced} />}
      </div>
      <div className="st-nt-caption">{plan.caption}</div>
    </div>
  );
}
