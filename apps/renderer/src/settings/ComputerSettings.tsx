import { useEffect, useMemo, useRef, useState } from "react";
import { Cell, type Client } from "@cadrega/client";
import type { ComputersBridge, PairedComputer, ThisMac, Visitor } from "../../../../packages/contracts/src/computers";
import { SCREEN_STATE_SAY, screenEndSay, screenPasswordSay, screenSwitch, watchingSay } from "../../../../packages/contracts/src/computers";
import { CxMenu } from "../CxMenu";
import { Icon, useCell } from "../ui";
import { Advanced, Button, Dialog, Group, Line, ModalHero, Row, SectionTabs, Sheet, Status, SubViewHeader, Switch, useSettingsNav, useSettingsToast } from "./controls";
import { deviceStore, EMPTY_DEVICE_STATE } from "../device/deviceStore";
import { ComputerPlan, PlanDock } from "./ComputerPlan";
import { DeviceSettingsPanel, DeviceSettingsView, connectedDevices } from "./DeviceSettings";
import { ComputerDrawing, RoadMark } from "./ComputerDrawing";
import { PairingSheet } from "./ComputerSheet";
import { computersBridge, computersSceneWants } from "./computersScene";
import { remoteComputer } from "./workWhere";
import { computersStore, type ComputersStore, type ComputersUi } from "./computersStore";
import {
  bridgeSay,
  defaultBridgeAction,
  defaultBridgeLabel,
  defaultBridgeText,
  DEFAULT_RELAY_URL,
  directSay,
  switchSay,
  canOffer,
  canOpen,
  confirmSay,
  defaultBridgeSay,
  detailFacts,
  fixOf,
  whileOpenSay,
  liveSay,
  lookOf,
  offConfirmed,
  offerSay,
  onDay,
  openTitle,
  showLabel,
  thisMacSay,
  tileFacts,
  when,
} from "./computersWords";
import { useHolding } from "./holding";
import { t as translate, useT } from "../i18n";
import itSettings from "../../../../packages/i18n/locales/it/settings.json";
import "./computer-settings.css";

const NO_DEVICES = new Cell(EMPTY_DEVICE_STATE);
/** The Italian reference wording of the notice, as the tests hold it (read from the Italian catalog); the page says it in the person's language. */
export const UNAVAILABLE = itSettings["settings.computer.page.unavailable"];
/**
 * Whether the page draws «Progetti per gli altri computer». Not in this install: the group comes
 * back with steps (3) and (4) of docs/connect.md's «Lavorare su un progetto di un altro Computer»,
 * after GPT-6.2 Astra's B and C of her eighth reading. Its code, the helper's side and their tests
 * stay; only the page does not draw it.
 */
export const projectsShown = () => false;
/**
 * In a window on another Computer (N3): no helper serves this page there (`computers` absent; its
 * calls would be refused by power `computer.admin` anyway), so nothing that acts is drawn; where
 * each Computer's pairings are managed is said instead.
 */
export const unavailableOn = (remote: string) => translate("settings.computer.page.unavailableOn", { remote });
/**
 * Delivery 3, «Browser da altri Computer» (the conductor's brief, fork 2: off until turned on HERE):
 * what a paired Computer's window may do with this Computer's browser, the plain words of it.
 */
export const BROWSER_SAY = {
  get title() { return translate("settings.computer.browser.title"); },
  get label() { return translate("settings.computer.browser.label"); },
  get can() { return translate("settings.computer.browser.can"); },
  get why() { return translate("settings.computer.browser.why"); },
  get older() { return translate("settings.computer.olderChoice"); },
};
/** Delivery 3: in a window on another Computer, where that Computer's browser is opened to the others. */
export const browserOn = (remote: string) => translate("settings.computer.browser.on", { remote, title: BROWSER_SAY.title });

/**
 * Delivery 4 (A4), «Lavori da altri Computer» — two states only («Disattivato» initial,
 * «Avvia automaticamente dai miei Computer abbinati») backed by boolean `jobsFromOthers`.
 */
export const JOBS_OPTIONS: ReadonlyArray<{ id: "off" | "auto"; on: boolean; readonly label: string }> = [
  { id: "off", on: false, get label() { return translate("settings.computer.jobs.off"); } },
  { id: "auto", on: true, get label() { return translate("settings.computer.jobs.auto"); } },
];

export const JOBS_SAY = {
  get title() { return translate("settings.computer.jobs.title"); },
  get label() { return translate("settings.computer.jobs.label"); },
  get why() { return translate("settings.computer.jobs.why"); },
  get older() { return translate("settings.computer.olderChoice"); },
};
/** Delivery 4: in a window on another Computer, where that Computer's jobs switch lives. */
export const jobsOn = (remote: string) => translate("settings.computer.jobs.on", { remote, title: JOBS_SAY.title });
/** Delivery 2: in a window on another Computer, where that Computer's folders for the others are chosen. */
export const foldersOn = (remote: string) => translate("settings.computer.folders.on", { remote, title: FOLDERS_SAY.title });

/**
 * Delivery 2, «Cartelle per gli altri computer» (the conductor's brief, fork 2: narrow by default,
 * widened only ON this Computer): what a paired Computer may browse, choose and create in, besides
 * this Mac's projects and its «Cadrega projects» folder. Written only here, by this window's helper
 * (`addFolderRoot`, `removeFolderRoot`, behind `computer.admin`); none added by default.
 */
export const FOLDERS_SAY = {
  get title() { return translate("settings.computer.folders.title"); },
  get can() { return translate("settings.computer.folders.can"); },
  get never() { return translate("settings.computer.folders.never"); },
  get cadrega() { return translate("settings.computer.folders.cadrega"); },
  get unmade() { return translate("settings.computer.folders.unmade"); },
  /** The core did not say where it is (not answering, or an installation that has none): never guessed. */
  get unknown() { return translate("settings.computer.folders.unknown"); },
  get again() { return translate("settings.computer.folders.again"); },
  get none() { return translate("settings.computer.folders.none"); },
  get replaced() { return translate("settings.computer.folders.replaced"); },
  get older() { return translate("settings.computer.folders.older"); },
};

/** Device access is independent of the window helper that serves the two Computer tabs. */
export function ComputerSettingsPanel({ client, bridge, now, store: given }: { client?: Client; bridge?: ComputersBridge | null; now?: number; store?: ComputersStore }) {
  const t = useT();
  const { activeTab } = useSettingsNav();
  // The helper is taken once: the page keeps one store, whatever the next read of it returns.
  const [store] = useState(() => {
    if (given) return given;
    const helper = bridge === undefined ? computersBridge() : bridge;
    return helper ? computersStore(helper) : null;
  });
  if (!store) {
    const remote = remoteComputer();
    return (
      <>
        <ModalHero title={t("settings.computer.page.title")} description={t("settings.computer.page.description")} />
        <SectionTabs />
        {activeTab === "dispositivo" && client ? <DeviceSettingsPanel client={client} /> : (
          <>
            <div className="st-notice cp-unavailable" data-setting="computer-unavailable">
              <Icon name="laptop" />
              <span>{remote ? unavailableOn(remote) : t("settings.computer.page.unavailable")}</span>
            </div>
            {remote && (
              <div className="st-notice cp-unavailable" data-setting="computer-folders-unavailable">
                <Icon name="folder" />
                <span>{foldersOn(remote)}</span>
              </div>
            )}
            {remote && (
              <div className="st-notice cp-unavailable" data-setting="computer-browser-unavailable">
                <Icon name="globe" />
                <span>{browserOn(remote)}</span>
              </div>
            )}
            {remote && (
              <div className="st-notice cp-unavailable" data-setting="computer-jobs-unavailable">
                <Icon name="laptop" />
                <span>{jobsOn(remote)}</span>
              </div>
            )}
          </>
        )}
      </>
    );
  }
  return <ComputerPageLive client={client} store={store} now={now} />;
}

function ComputerPageLive({ store, now: fixedNow, client }: { client?: Client; store: ComputersStore; now?: number }) {
  useEffect(() => {
    const stop = store.start();
    return () => {
      stop();
      store.leave();
    };
  }, [store]);
  const ui = useCell(store.state);
  // A pairing under way, a rename or a bridge typed, a pairing's end unseen (settings/holding.ts).
  useHolding({ kind: "computer sheet", open: !!ui.sheet });
  useHolding({ kind: "rename", edited: !!ui.rename?.edited });
  useHolding({ kind: "bridge", typed: ui.bridgeDraft });
  useHolding({ kind: "computer outcome", unseen: !!ui.notice?.outcome });
  const now = useClock(fixedNow);
  // Drawn again while a time relative to now is shown, and only then.
  useTicking(
    fixedNow === undefined &&
      !!ui.view &&
      (ui.view.visitors.some((v) => v.lastSeen !== undefined) || ui.view.computers.some((c) => c.status.reach.lastContact !== undefined || c.status.reach.checkedAt !== undefined || c.status.access.since !== undefined)),
  );
  // A scene that opens Avanzate (pictures only), once the page has drawn it.
  const revealed = useRef(false);
  useEffect(() => {
    if (!ui.view || revealed.current || !computersSceneWants().advanced) return;
    revealed.current = true;
    revealBridge(false);
  }, [ui.view]);
  return <ComputerPage client={client} ui={ui} store={store} now={now} fixedNow={fixedNow} />;
}

/** Opens Avanzate on the bridge's address and goes there (a search result does the same). */
function revealBridge(focus = true) {
  const row = document.querySelector<HTMLElement>('[data-setting="computer-bridge"]');
  if (!row) return;
  row.dispatchEvent(new Event("st-reveal", { bubbles: true }));
  if (focus) setTimeout(() => row.querySelector("input")?.focus({ preventScroll: true }), 280);
}

export function ComputerPage({ client, ui, store, now, fixedNow }: { client?: Client; ui: ComputersUi; store: ComputersStore; now: number; /** The sheet's countdown clock, fixed for pictures and tests. */ fixedNow?: number }) {
  const t = useT();
  const { activeTab, setActiveTab, subView, setSubView, navigate } = useSettingsNav();
  const toast = useSettingsToast();
  // One subscription for the entire section. The tab reads this very snapshot too.
  const ds = client && deviceStore(client);
  const dstate = useCell(ds?.state ?? NO_DEVICES);
  useEffect(() => ds?.watch(), [ds]);
  const view = ui.view;
  const busy = (key: string) => ui.busy.includes(key);
  const plan = {
    devices: connectedDevices(dstate),
    enabled: dstate.status?.settings.enabled !== false,
    checking: busy("check"),
    onOffer: () => void store.offer(),
  };
  const check = async () => {
    await Promise.all([store.check(), ds?.refresh({ list: true })]);
    const latest = store.state.get();
    if (!latest.loadError && latest.notice?.tone !== "warn" && !ds?.state.get().error) toast(t("settings.computer.page.checkDone"));
  };
  const here = !activeTab || activeTab === "questo-mac";
  const others = !activeTab || activeTab === "altri-computer";
  const selected = view?.computers.find((c) => c.id === ui.selected);
  // A refresh may forget a computer and select the next one. Never silently transfer its open view.
  const detail = others && selected && subView === `computer/${selected.id}` ? selected : undefined;
  useEffect(() => {
    if (subView && !detail) setSubView(null);
  }, [subView, detail, setSubView]);
  const open = (id: string) => {
    store.select(id);
    if (activeTab !== "altri-computer") setActiveTab("altri-computer");
    setSubView(`computer/${id}`);
  };
  return (
    <>
      {detail ? (
        <SubViewHeader title={detail.name} />
      ) : (
        <>
          <ModalHero
            banner
            height={348}
            title={t("settings.computer.page.title")}
            className="cp-hero cp-plan"
            stage={view && (
              <ComputerPlan
                {...plan}
                view={view}
                now={now}
                switching={busy("switch")}
                onSwitch={(on) => void store.setReachable(on)}
                onOpen={open}
                onAccept={() => store.startAccept()}
                onBridge={() => {
                  navigate("computer/questo-mac/computer-bridge");
                  setTimeout(() => revealBridge(), 0);
                }}
              />
            )}
            dock={view && <PlanDock {...plan} view={view} onCheck={() => void check()} />}
          />
          <SectionTabs counts={{ "altri-computer": view?.computers.length }} />
        </>
      )}
      {ui.notice && (
        <div className={`st-notice cp-notice is-${ui.notice.tone}`} role="status">
          <span>{ui.notice.text}</span>
          <Button variant="ghost" onClick={() => store.dismissNotice()}>
            {t("common.close")}
          </Button>
        </div>
      )}
      {ui.loadError && (
        <div className="st-notice cp-notice is-warn" role="alert">
          <span>{t("settings.computer.page.loadError", { error: ui.loadError })}</span>
          <Button variant="secondary" onClick={() => void store.load()}>
            {t("common.retry")}
          </Button>
        </div>
      )}
      {activeTab === "dispositivo" && ds && <DeviceSettingsView store={ds} state={dstate} />}
      {!view && !ui.loadError && (here || others) && <p className="st-empty">{t("settings.computer.page.moment")}</p>}
      {view && here && (
        <>
          <ThisMacSheet mac={view.thisMac} visitors={view.visitors} screenStops={ui.screenStops} store={store} busy={busy} now={now} />
          {projectsShown() && view.projects && <ProjectsGroup offer={view.projects} store={store} busy={busy("projects")} />}
          {view.folders && <FoldersGroup offer={view.folders} store={store} busy={busy("folders")} />}
          {view.browserFromOthers !== undefined && <BrowserGroup on={view.browserFromOthers} store={store} busy={busy("browser")} />}
          <JobsGroup on={view.jobsFromOthers} store={store} busy={busy("jobs")} />
          <div className="cp-advanced">
            <Advanced title={t("settings.computer.page.advanced")} hint={t("settings.computer.page.advancedHint")}>
              <Sheet>
                <BridgeLine mac={view.thisMac} ui={ui} store={store} busy={busy("bridge")} />
                <DefaultBridgeLine mac={view.thisMac} store={store} busy={busy("bridge")} />
                <Line id="computer-direct" label={t("settings.computer.direct.label")} say={directSay()}>
                  <Switch label={t("settings.computer.direct.label")} checked={view.thisMac.direct} disabled={busy("direct")} onChange={(on) => void store.setDirect(on)} />
                </Line>
              </Sheet>
            </Advanced>
          </div>
        </>
      )}
      {detail && <ComputerDetail key={detail.id} computer={detail} store={store} busy={busy} now={now} />}
      {view && others && !detail && (
        <div data-setting="computer-detail">
          <Group
            title={t("settings.computer.others.title")}
            description={t("settings.computer.others.description")}
            plain
            actions={
              view.computers.length > 0 ? (
                <Button variant="ghost" icon="refresh" disabled={busy("check")} onClick={() => void store.check()}>
                  {t("settings.computer.others.checkAll")}
                </Button>
              ) : undefined
            }
          >
            <ComputerTiles onOpen={open} computers={view.computers} selected={ui.selected} store={store} busy={busy} now={now} />
            {!activeTab && selected && <ComputerDetail computer={selected} store={store} busy={busy} now={now} />}
            <p className="cp-foot">
              <Icon name="lock" />
              <span>{t("settings.computer.others.foot")}</span>
            </p>
          </Group>
        </div>
      )}
      {ui.confirm && <ConfirmDialog ui={ui} store={store} />}
      {ui.rename && <RenameDialog ui={ui} store={store} />}
      {ui.sheet && (
        <PairingSheet
          sheet={ui.sheet}
          store={store}
          now={fixedNow}
          onBridge={() => {
            store.close();
            setActiveTab("questo-mac");
            setTimeout(() => revealBridge(), 0);
          }}
        />
      )}
    </>
  );
}

function ThisMacSheet({
  mac,
  visitors,
  screenStops,
  store,
  busy,
  now,
}: {
  mac: ThisMac;
  visitors: Visitor[];
  screenStops: ComputersUi["screenStops"];
  store: ComputersStore;
  busy: (key: string) => boolean;
  now: number;
}) {
  const t = useT();
  const say = thisMacSay(mac),
    whileOpen = whileOpenSay(mac);
  return (
    <>
      <Group title={t("settings.computer.mac.title")} description={t("settings.computer.mac.description")}>
        <Row
          id="computer-reachable"
          title={t("settings.computer.reachable")}
          description={switchSay()}
          control={<Switch label={t("settings.computer.reachable")} checked={mac.reachable} disabled={busy("switch")} onChange={(on) => void store.setReachable(on)} />}
        />
        <Row
          id="computer-state"
          title={<>{t("settings.computer.mac.state")} <Status tone={say.tone}>{say.word}</Status></>}
          description={say.say}
          control={say.action === "bridge" && <Button onClick={() => revealBridge()}>{t("settings.computer.bridge.set")}</Button>}
        />
        <Row
          id="computer-while-open"
          title={t("settings.computer.mac.closeTitle")}
          description={whileOpen ?? t("settings.computer.mac.closeSay")}
        />
        <Row id="computer-name" title={t("settings.computer.mac.name")} description={t("settings.computer.mac.nameSay")}
          control={<NameField name={mac.name} busy={busy("name")} onSave={(name) => void store.setName(name)} />}
        />
      </Group>
      <div data-setting="computer-visitors">
        <Group
          title={t("settings.computer.visitors.title")}
          description={offerSay(mac)}
          actions={<Button variant="secondary" icon="plus" disabled={!canOffer(mac)} onClick={() => void store.offer()}>{t("settings.computer.visitors.offer")}</Button>}
        >
          <div className={`cp-visitors${offConfirmed(mac) ? " is-off" : ""}`} aria-label={t("settings.computer.visitors.title")}>
            {visitors.length ? (
              visitors.map((v) => <VisitorRow key={v.id} visitor={v} stopUnconfirmed={screenStops[v.id] !== undefined} store={store} now={now} busy={busy(`screen:${v.id}`)} />)
            ) : (
              <p className="cp-visitors-empty">{t("settings.computer.visitors.empty")}</p>
            )}
          </div>
        </Group>
      </div>
    </>
  );
}

function VisitorRow({ visitor, stopUnconfirmed, store, now, busy }: { visitor: Visitor; stopUnconfirmed: boolean; store: ComputersStore; now: number; busy: boolean }) {
  const t = useT();
  const label = screenSwitch(visitor.name);
  return (
    <div className="cp-visitor-block" data-visitor={visitor.id}>
      <div className="cp-visitor">
        <ComputerDrawing look="on" size={20} />
        <span className="cp-visitor-name">{visitor.name}</span>
        <span className="cp-visitor-meta">
          {t("settings.computer.visitors.meta", {
            day: onDay(visitor.pairedAt, now),
            seen: visitor.lastSeen ? t("settings.computer.visitors.lastSeen", { when: when(visitor.lastSeen, now) }) : t("settings.computer.visitors.never"),
          })}
        </span>
        <Button variant="ghost" onClick={() => store.startRename("visitor", visitor.id)}>
          {t("settings.computer.rename")}
        </Button>
        <Button variant="ghost" onClick={() => store.ask("remove", visitor.id)}>
          {t("settings.computer.confirm.remove.action")}
        </Button>
      </div>
      {/* The screen (docs/connect.md, «Lo schermo di un Computer»): the consent, chosen here; who looks, and the stop that takes it away. */}
      <div className="cp-visitor-screen" data-setting="computer-screen">
        <span className="cp-visitor-screen-label">{label}</span>
        <Switch label={label} checked={!!visitor.screen} disabled={busy} onChange={(on) => void store.setScreen(visitor.id, on)} />
        {visitor.watching && <Status tone={visitor.watching === "open" ? "warn" : "pending"}>{watchingSay(visitor.name, visitor.watching)}</Status>}
        {(visitor.watching || stopUnconfirmed) && (
          <Button variant="danger" disabled={busy} onClick={() => void store.stopScreen(visitor.id)}>
            {t("settings.computer.stop")}
          </Button>
        )}
      </div>
    </div>
  );
}

function NameField({ name, busy, onSave }: { name: string; busy: boolean; onSave: (name: string) => void }) {
  const t = useT();
  const [draft, setDraft] = useState<string | null>(null);
  useHolding({ kind: "name", typed: draft, saved: name });
  const save = () => {
    if (draft !== null) onSave(draft);
    setDraft(null);
  };
  return (
    <input
      className="st-input cp-name-field"
      aria-label={t("settings.computer.mac.nameField")}
      spellCheck={false}
      disabled={busy}
      value={draft ?? name}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          save();
        } else if (e.key === "Escape" && draft !== null) {
          e.stopPropagation();
          setDraft(null);
        }
      }}
    />
  );
}

function BridgeLine({ mac, ui, store, busy }: { mac: ThisMac; ui: ComputersUi; store: ComputersStore; busy: boolean }) {
  const t = useT();
  const value = ui.bridgeDraft ?? mac.bridge ?? "";
  const changed = ui.bridgeDraft !== null && ui.bridgeDraft.trim() !== (mac.bridge ?? "");
  return (
    <Line id="computer-bridge" label={t("settings.computer.bridge.label")} say={ui.bridgeProblem ?? bridgeSay()} tone={ui.bridgeProblem ? "warn" : undefined} wide>
      <input
        className="st-input cp-bridge-field"
        aria-label={t("settings.computer.bridge.field")}
        placeholder="wss://…"
        spellCheck={false}
        autoComplete="off"
        disabled={busy}
        value={value}
        onChange={(e) => store.typeBridge(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void store.saveBridge();
          }
        }}
      />
      <Button variant="secondary" disabled={busy || !changed} onClick={() => void store.saveBridge()}>
        {t("common.save")}
      </Button>
    </Line>
  );
}

/**
 * Cadrega's own bridge, under the field (docs/connect.md, «The default relay»): its address, what it is and is
 * not in plain words (`DEFAULT_BRIDGE_SAY`), whether it is the one set on this Mac, and, when it is
 * not (another address saved, or none), «Usa il ponte di Cadrega», which saves it as a typed address
 * is saved: asking first when this Mac's room is on another bridge (computersStore.ts `saveBridge`).
 */
function DefaultBridgeLine({ mac, store, busy }: { mac: ThisMac; store: ComputersStore; busy: boolean }) {
  useT();
  const say = defaultBridgeSay(mac);
  return (
    <Line id="computer-bridge-default" label={defaultBridgeLabel()} say={`${say.now} ${defaultBridgeText()}`} wide>
      <span className="cp-path" data-bridge-default={say.kind}>
        {DEFAULT_RELAY_URL}
      </span>
      {say.restore && (
        <Button variant="ghost" disabled={busy} onClick={() => void store.restoreDefaultBridge()}>
          {defaultBridgeAction()}
        </Button>
      )}
    </Line>
  );
}

/**
 * «Altri computer» as tiles. One the shell's sidebar hides says so, with «Mostra» in its foot: a
 * button beside the tile's own, never inside it, and only when the shell said it is hidden.
 */
function ComputerTiles({ computers, selected, store, busy, now, onOpen }: { onOpen: (id: string) => void; computers: PairedComputer[]; selected: string | null; store: ComputersStore; busy: (key: string) => boolean; now: number }) {
  const t = useT();
  return (
    <div className="cp-tiles">
      {computers.map((c) => {
        const look = lookOf(c.status),
          facts = tileFacts(c, now),
          // An open window's own road outranks what a look found (the window says it once verified), then its chats' in this window.
          road = c.live?.road ? (c.live.road === "bridge" ? "bridge" : c.live.road) : c.inWindow?.road ? c.inWindow.road : c.status.reach.state === "reachable" ? c.status.reach.road : undefined;
        const tile = (
          <button
            key={c.id}
            type="button"
            className={`cp-tile${selected === c.id ? " is-selected" : ""}${look === "off" || look === "unknown" || look === "removed" ? " is-dim" : ""}${c.hidden ? " is-hidden" : ""}`}
            aria-pressed={selected === c.id}
            aria-label={tileLabel(c, facts, t)}
            data-computer={c.id}
            onClick={() => onOpen(c.id)}
          >
            <span className="cp-tile-art">
              <ComputerDrawing look={look} size={50} />
              {road && <RoadMark road={road} />}
              {c.open && <span className="cp-tile-open" title={t("settings.computer.tile.windowTitle")} />}
              {c.screen && <span className="cp-tile-screen" title={t("settings.computer.screen.state", { state: SCREEN_STATE_SAY[c.screen.state] })} />}
            </span>
            <span className="cp-tile-name">{c.name}</span>
            {facts.map((f) => (
              <span key={f.key} className={`cp-tile-fact${f.tone ? ` is-${f.tone}` : ""}`}>
                {f.text}
              </span>
            ))}
          </button>
        );
        if (!c.hidden) return tile;
        return (
          <div key={c.id} className="cp-tile-slot" data-hidden={c.id}>
            {tile}
            <Button variant="secondary" className="cp-tile-show" aria-label={showLabel(c.name)} disabled={busy(`show:${c.id}`)} onClick={() => void store.show(c.id)}>
              {t("settings.computer.tile.show")}
            </Button>
          </div>
        );
      })}
      <button type="button" className="cp-tile is-add" onClick={() => store.startAccept()}>
        <span className="cp-tile-art">
          <Icon name="plus" />
        </span>
        <span className="cp-tile-name">{t("settings.computer.tile.add")}</span>
        <span className="cp-tile-fact">{t("settings.computer.tile.addHint")}</span>
      </button>
    </div>
  );
}

/** A tile's spoken line: its facts, an open window or its chats here with their road, its screen. */
function tileLabel(c: PairedComputer, facts: ReturnType<typeof tileFacts>, t: ReturnType<typeof useT>) {
  const live = c.live && liveSay(c.live),
    here = c.inWindow && liveSay(c.inWindow);
  const said = [
    ...facts.map((f) => f.text),
    ...(c.open || c.live ? [live ? t("settings.computer.tile.windowOpenOn", { road: live }) : t("settings.computer.detail.windowOpen")] : []),
    ...(c.inWindow ? [here ? t("settings.computer.tile.chatsHereOn", { road: here }) : t("settings.computer.detail.chatsHere")] : []),
    ...(c.screen ? [t("settings.computer.tile.screen", { state: SCREEN_STATE_SAY[c.screen.state] })] : []),
  ];
  return t("settings.computer.tile.label", { name: c.name, facts: said.join(", ") });
}

function ComputerDetail({ computer: c, store, busy, now }: { computer: PairedComputer; store: ComputersStore; busy: (key: string) => boolean; now: number }) {
  const t = useT();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  // `t` changes with the language: the facts are said again in it.
  const facts = useMemo(() => detailFacts(c, now), [c, now, t]),
    fix = fixOf(c),
    openable = canOpen(c);
  return (
    <Sheet className="cp-detail">
      <div className="cp-detail-head">
        <ComputerDrawing look={lookOf(c.status)} size={30} />
        <div className="cp-detail-name">
          {c.name}
          {c.pairedAt && <small>{t("settings.computer.detail.paired", { day: onDay(c.pairedAt, now) })}</small>}
        </div>
        <div className="cp-detail-actions">
          {fix.kind === "pair" ? (
            <Button variant="secondary" onClick={() => store.startAccept()}>
              {fix.label}
            </Button>
          ) : (
            <Button variant="ghost" icon="refresh" disabled={busy(`check:${c.id}`)} onClick={() => void store.check(c.id)}>
              {fix.label}
            </Button>
          )}
          <Button variant="secondary" disabled={!openable || busy(`open:${c.id}`)} title={openTitle(c)} onClick={() => void store.open(c.id)}>
            {t("common.open")}
          </Button>
          {c.screen ? (
            <Button variant="secondary" disabled={busy(`screen:${c.id}`)} onClick={() => void store.closeScreen(c.id)}>
              {t("settings.computer.detail.closeScreen")}
            </Button>
          ) : (
            <Button variant="secondary" disabled={!openable || busy(`screen:${c.id}`)} title={screenPasswordSay(c.name)} onClick={() => void store.openScreen(c.id)}>
              {t("settings.computer.detail.screen")}
            </Button>
          )}
          <Button variant="ghost" icon="dots" aria-label={t("settings.computer.detail.more", { name: c.name })} aria-haspopup="menu" aria-expanded={!!menu} onClick={(e) => setMenu(menu ? null : e.currentTarget)} />
        </div>
      </div>
      {(c.screen || c.screenEnd) && (
        <div className="cp-screen" data-setting="computer-screen-here">
          {c.screen ? (
            <>
              <Status tone={c.screen.state === "active" ? "on" : "pending"}>{t("settings.computer.screen.state", { state: SCREEN_STATE_SAY[c.screen.state] })}</Status>
              <span className="st-say">{screenPasswordSay(c.name)}</span>
            </>
          ) : (
            <span className="st-say">{screenEndSay(c.screenEnd!.why, c.name, c.screenEnd!.after)}</span>
          )}
        </div>
      )}
      <dl className="cp-facts">
        {facts.map((f) => (
          <div key={f.key} className="cp-fact">
            <dt>{f.label}</dt>
            <dd className={f.tone ? `is-${f.tone}` : undefined}>{f.text}</dd>
          </div>
        ))}
      </dl>
      {menu && (
        <CxMenu
          anchor={menu}
          label={t("settings.computer.detail.more", { name: c.name })}
          align="end"
          offset={4}
          width={220}
          onClose={() => setMenu(null)}
          items={[
            { key: "rename", label: t("settings.computer.rename"), icon: "edit", onSelect: () => store.startRename("computer", c.id) },
            { key: "forget", label: t("settings.computer.detail.forget", { name: c.name }), icon: "trash", onSelect: () => store.ask("forget", c.id) },
          ]}
        />
      )}
    </Sheet>
  );
}

function ConfirmDialog({ ui, store }: { ui: ComputersUi; store: ComputersStore }) {
  const t = useT();
  const c = ui.confirm!,
    say = confirmSay(c.kind, c.name, c.both);
  return (
    <Dialog
      title={say.title}
      description={say.body}
      busy={c.busy}
      onCancel={() => store.cancelConfirm()}
      onSubmit={() => void store.confirmNow()}
      actions={
        <>
          <Button variant="ghost" disabled={c.busy} autoFocus onClick={() => store.cancelConfirm()}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="danger" disabled={c.busy}>
            {say.action}
          </Button>
        </>
      }
    >
      {c.error && (
        <p className="st-alert" role="alert">
          {c.error}
        </p>
      )}
    </Dialog>
  );
}

function RenameDialog({ ui, store }: { ui: ComputersUi; store: ComputersStore }) {
  const t = useT();
  const r = ui.rename!;
  return (
    <Dialog
      title={t("settings.computer.rename")}
      description={r.kind === "visitor" ? t("settings.computer.renameDialog.visitor") : t("settings.computer.renameDialog.computer")}
      busy={r.busy}
      onCancel={() => store.cancelRename()}
      onSubmit={() => void store.saveRename()}
      actions={
        <>
          <Button variant="ghost" disabled={r.busy} onClick={() => store.cancelRename()}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="primary" disabled={r.busy}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <input
        className="st-input"
        aria-label={t("settings.computer.mac.name")}
        spellCheck={false}
        autoFocus
        value={r.name}
        onChange={(e) => store.typeRename(e.target.value)}
      />
      {r.error && (
        <p className="st-alert cp-dialog-alert" role="alert">
          {r.error}
        </p>
      )}
    </Dialog>
  );
}

/**
 * The page drawn again every 30 s (enough for «2 min fa») while it shows a time relative to now,
 * and never otherwise: an idle page makes no timer (GPT-6.2 Astra's A15).
 */
function useTicking(needed: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!needed) return;
    const timer = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, [needed]);
}

/** The page's words for «Progetti per gli altri computer» (docs/connect.md, «Lavorare su un progetto di un altro Computer»). */
export const PROJECTS_SAY = {
  get title() { return translate("settings.computer.projects.title"); },
  get destination() { return translate("settings.computer.projects.destination"); },
  get clone() { return translate("settings.computer.projects.clone"); },
  get adopt() { return translate("settings.computer.projects.adopt"); },
};

/**
 * «Progetti per gli altri computer», on this Computer's own page only (a window on another Computer
 * has no helper: the whole page is a notice there). The destination of new clones, the clone
 * authorisation (named owners, none by default), the checkouts adopted for the other Computers.
 */
export function ProjectsGroup({ offer, store, busy }: { offer: NonNullable<import("../../../../packages/contracts/src/computers").ComputersView["projects"]>; store: ComputersStore; busy: boolean }) {
  const t = useT();
  const [owners, setOwners] = useState(offer.cloneOwners.join(", "));
  useEffect(() => setOwners(offer.cloneOwners.join(", ")), [offer.cloneOwners]);
  useHolding({ kind: "owners", typed: owners, saved: offer.cloneOwners.join(", ") });
  const cloning = offer.cloneOwners.length > 0;
  return (
    <Group title={PROJECTS_SAY.title}>
      <Sheet>
        <Line id="computer-clone-destination" label={t("settings.computer.projects.destinationLabel")} say={PROJECTS_SAY.destination} wide>
          <span className="cp-path" title={offer.destination}>
            {offer.destination}
            {!offer.chosen && ` ${t("settings.computer.projects.default")}`}
          </span>
          <Button variant="secondary" disabled={busy} onClick={() => void store.chooseCloneDestination()}>
            {t("settings.computer.projects.choose")}
          </Button>
          {offer.chosen && (
            <Button variant="ghost" disabled={busy} onClick={() => void store.chooseCloneDestination(true)}>
              {t("settings.computer.projects.useDefault")}
            </Button>
          )}
        </Line>
        <Line id="computer-clone-github" label={t("settings.computer.projects.cloneLabel")} say={PROJECTS_SAY.clone} wide>
          <Switch label={t("settings.computer.projects.cloneLabel")} checked={cloning} disabled={busy || (!cloning && !owners.trim())} onChange={(on) => void store.setCloneOwners(on ? owners : "")} />
          <input
            className="st-input cp-owners-field"
            aria-label={t("settings.computer.projects.owners")}
            placeholder={t("settings.computer.projects.ownersPlaceholder")}
            spellCheck={false}
            autoComplete="off"
            disabled={busy}
            value={owners}
            onChange={(e) => setOwners(e.target.value)}
          />
          <Button variant="secondary" disabled={busy || owners.trim() === offer.cloneOwners.join(", ")} onClick={() => void store.setCloneOwners(owners)}>
            {t("common.save")}
          </Button>
        </Line>
        <Line id="computer-adopt" label={t("settings.computer.projects.adoptLabel")} say={PROJECTS_SAY.adopt} wide>
          <Button variant="secondary" icon="plus" disabled={busy} onClick={() => void store.adopt()}>
            {t("settings.computer.projects.adoptAction")}
          </Button>
        </Line>
        {offer.adopted.map((a) => (
          <Line key={a.path} label={a.name} say={`${a.repository} · ${a.path}`}>
            <Button variant="ghost" disabled={busy} onClick={() => void store.unadopt(a.path)}>
              {t("settings.computer.remove")}
            </Button>
          </Line>
        ))}
      </Sheet>
    </Group>
  );
}

/**
 * «Cartelle per gli altri computer», on this Computer's own page only (a window on another Computer
 * has no helper: the page is a notice there, `foldersOn`). What a paired Computer can do with them and
 * what it never can, «Cadrega projects», the parents added with «Togli», and «Aggiungi cartella…»
 * with this Mac's own folder picker.
 */
export function FoldersGroup({ offer, store, busy }: { offer: NonNullable<import("../../../../packages/contracts/src/computers").ComputersView["folders"]>; store: ComputersStore; busy: boolean }) {
  const t = useT();
  const served = store.foldersServed();
  return (
    <Group
      title={FOLDERS_SAY.title}
      description={`${FOLDERS_SAY.can} ${FOLDERS_SAY.never}`}
      actions={
        <Button variant="secondary" icon="plus" disabled={busy || !served} title={served ? undefined : FOLDERS_SAY.older} onClick={() => void store.addFolderRoot()}>
          {t("settings.computer.folders.add")}
        </Button>
      }
    >
      <Sheet>
        <Line id="computer-folders-cadrega" label="Cadrega projects" say={FOLDERS_SAY.cadrega} wide>
          {offer.cadrega ? (
            <span className="cp-path" title={offer.cadrega.path} data-folder-offer="cadrega">
              {offer.cadrega.path}
              {!offer.cadrega.made && ` (${FOLDERS_SAY.unmade})`}
            </span>
          ) : (
            <span className="cp-path" data-folder-offer="cadrega">
              {FOLDERS_SAY.unknown}
            </span>
          )}
        </Line>
        {offer.added.map((a) => (
          <Line key={a.path} label={a.name} say={a.present ? a.path : `${a.path} · ${FOLDERS_SAY.replaced}`} wide>
            {/* Replaced under its name: adding it again trusts the folder that is there now. */}
            {!a.present && (
              <Button variant="secondary" disabled={busy || !served} data-folder-again={a.path} onClick={() => void store.addFolderRoot(a.path)}>
                {FOLDERS_SAY.again}
              </Button>
            )}
            <Button variant="ghost" disabled={busy || !served} data-folder-offer={a.path} onClick={() => void store.removeFolderRoot(a.path)}>
              {t("settings.computer.remove")}
            </Button>
          </Line>
        ))}
        {!offer.added.length && (
          <Line id="computer-folders-none" label={FOLDERS_SAY.none} say={served ? t("settings.computer.folders.addHint") : FOLDERS_SAY.older}>
            {null}
          </Line>
        )}
      </Sheet>
    </Group>
  );
}

/**
 * «Browser da altri Computer», on this Computer's own page only (a window on another Computer has no
 * helper: the page is a notice there, `browserOn`). One switch, off by default, and what it allows.
 */
export function BrowserGroup({ on, store, busy }: { on: boolean; store: ComputersStore; busy: boolean }) {
  useT();
  const served = store.browserServed();
  return (
    <Group title={BROWSER_SAY.title} description={BROWSER_SAY.why}>
      <Sheet>
        <Line id="computer-browser-from-others" label={BROWSER_SAY.label} say={served ? BROWSER_SAY.can : BROWSER_SAY.older} wide>
          <Switch label={BROWSER_SAY.label} checked={on} disabled={busy || !served} onChange={(next) => void store.setBrowserFromOthers(next)} />
        </Line>
      </Sheet>
    </Group>
  );
}

/**
 * «Lavori da altri Computer» (A4), on this Computer's own page only (a window on another Computer
 * has no helper: the page shows `jobsOn`). Two states only (`false` = «Disattivato», `true` =
 * «Avvia automaticamente dai miei Computer abbinati»), backed by boolean `jobsFromOthers`, with ONE
 * line under the control and VoiceOver `aria-describedby`.
 */
export function JobsGroup({ on, store, busy }: { on: boolean | undefined; store: ComputersStore; busy: boolean }) {
  useT();
  const served = store.jobsServed() && on !== undefined;
  const current = on === true;
  const select = (next: boolean) => {
    if (busy || !served || next === current) return;
    void store.setJobsFromOthers(next);
  };
  return (
    <Group title={JOBS_SAY.title}>
      <Sheet>
        <div className="cp-jobs-wrap" data-setting="computer-jobs-from-others">
          <div
            className="cp-jobs-options"
            role="radiogroup"
            aria-label={JOBS_SAY.label}
            aria-describedby="computer-jobs-description"
          >
            {JOBS_OPTIONS.map((opt, idx) => {
              const checked = current === opt.on;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="radio"
                  className={`cp-jobs-option${checked ? " is-selected" : ""}`}
                  data-jobs-option={opt.id}
                  aria-checked={checked}
                  aria-describedby="computer-jobs-description"
                  disabled={busy || !served}
                  tabIndex={checked ? 0 : -1}
                  onClick={() => select(opt.on)}
                  onKeyDown={(e) => {
                    if (busy || !served) return;
                    const step =
                      e.key === "ArrowDown" || e.key === "ArrowRight"
                        ? 1
                        : e.key === "ArrowUp" || e.key === "ArrowLeft"
                          ? -1
                          : 0;
                    if (!step) return;
                    e.preventDefault();
                    const nextIdx = (idx + step + JOBS_OPTIONS.length) % JOBS_OPTIONS.length;
                    const next = JOBS_OPTIONS[nextIdx]!;
                    select(next.on);
                    (e.currentTarget.parentElement?.children[nextIdx] as HTMLElement | undefined)?.focus();
                  }}
                >
                  <span className="cp-jobs-option-dot" aria-hidden="true" />
                  <span className="cp-jobs-option-label">{opt.label}</span>
                </button>
              );
            })}
          </div>
          <p id="computer-jobs-description" className="cp-jobs-desc">
            {served ? JOBS_SAY.why : JOBS_SAY.older}
          </p>
        </div>
      </Sheet>
    </Group>
  );
}

/** The time relative times read: this drawing's moment (it ticks nothing by itself: `useTicking`). */
function useClock(fixed?: number) {
  return fixed ?? Date.now();
}

