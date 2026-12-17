import "./settings.css";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Client } from "@cadrega/client";
import { isConnectCard, type ModelSelection } from "@cadrega/contracts";
import { CadregaMcpActivityGlyph } from "../EventIcons";
import { tPlural, useT } from "../i18n";
import { Icon, useCell } from "../ui";
import { AppearanceSettings } from "../AppearanceSettings";
import { ProviderSettings } from "../ProviderSettings";
import { onboardingOpener } from "../onboarding/onboardingOpener";
import { OrchestraMark } from "../OrchestraMark";
import { DeletedBotsSettingsPanel } from "../bots/DeletedBotsSettings";
import { ArchivedChatsSettingsPanel } from "./ArchivedChats";
import { HistorySettingsPanel } from "./HistorySettings";
import { MovesetSettings } from "./MovesetSettings";
import { ComputerSettingsPanel } from "./ComputerSettings";
import { ConnectAppsSettings } from "./ConnectAppsSettings";
import { DeviceSettingsPanel } from "./DeviceSettings";
import { DefaultModels } from "./DefaultModels";
import { Button, Group, Row, SectionTabs, SettingsNavContext, SettingsToastContext, SubViewHeader, type SettingsNav } from "./controls";
import {
  MODAL_GROUPS,
  MODAL_SECTIONS,
  WALLET_VIEW,
  WELCOME_ROW,
  addressOf,
  fold,
  isWalletRoute,
  modalSection,
  searchSettings,
  settingsRoute,
  tabOr,
  type ModalSection,
  type ModalSectionDef,
  type SearchHit,
  type SettingsRoute,
  type SettingsSection,
  type WalletTarget,
} from "./sections";
import { mountOf, peersOf, viewPanel, type PanelId } from "./modalPanels";
import { appsStore } from "./appsStore";
import { StyleSettings } from "./StyleSettings";
import { walletStore } from "./walletStore";

const BotsSettingsPanel = lazy(() => import("../bots/BotsSettings").then((m) => ({ default: m.BotsSettingsPanel })));
const OrchestraSettingsPanel = lazy(() => import("./OrchestraSettings").then((m) => ({ default: m.OrchestraSettingsPanel })));
const NotificationSettingsPanel = lazy(() => import("./NotificationSettings").then((m) => ({ default: m.NotificationSettingsPanel })));
const ImportSettingsPanel = lazy(() => import("./ImportSettings").then((m) => ({ default: m.ImportSettingsPanel })));
const VoiceSettingsPanel = lazy(() => import("../voice/VoiceSettings").then((m) => ({ default: m.VoiceSettingsPanel })));

// The App pages (Store, My apps, Updates) load the first time they open; the Wallet's bundle never imports them.
const AppsSection = lazy(() => import("../store/sections").then((m) => ({ default: m.AppsSection })));

export type { SettingsSection } from "./sections";

const OPENING: SettingsRoute = { section: "appearance", tab: "tema" };
/** The modal's width under which its sidebar is a rail of icons (settings.css). */
const RAIL = 820;
const FOCUSABLE = 'button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary,[tabindex]:not([tabindex="-1"])';
const NOT_TEXT = new Set(["range", "checkbox", "radio", "button", "submit", "color", "file"]);
const typing = (el: Element | null) =>
  !!el && (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el instanceof HTMLElement && el.isContentEditable) || (el instanceof HTMLInputElement && !NOT_TEXT.has(el.type)));
/** Inside one of these the arrows are its own. */
const OWN_ARROWS = '[role="radiogroup"],[role="slider"],[role="listbox"],[role="menu"],[role="grid"],[role="tree"],[role="tablist"]:not(.st-tabs-list),input[type="range"]';
const rowSelector = (id: string) => `[data-setting="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(id) : id}"]`;

function SectionIcon({ def }: { def: ModalSectionDef }) {
  if (def.id === "connect-apps") return <CadregaMcpActivityGlyph size={18} />;
  if (def.id === "orchestra") return <OrchestraMark size={16} className="st-nav-orchestra" />;
  return <Icon name={def.icon} />;
}

/** A result's title with the first word that found it lit. */
function Marked({ title, query }: { title: string; query: string }) {
  const folded = fold(title);
  // Folding keeps every letter in its place unless one becomes several: then the title is shown plain.
  if (folded.length === title.length)
    for (const token of fold(query).split(/\s+/).filter(Boolean)) {
      const at = folded.indexOf(token);
      if (at >= 0)
        return (
          <>
            {title.slice(0, at)}
            <mark>{title.slice(at, at + token.length)}</mark>
            {title.slice(at + token.length)}
          </>
        );
    }
  return <>{title}</>;
}

/**
 * Settings: a sheet that floats over the app, which stays in sight behind it, dimmed. «Impostazioni»
 * and × on top; the search and the ten sections on the left; on the right the section in front,
 * which alone scrolls. Typing in the search turns the sections into its results, over every row of
 * every section; a result opens its section on its tab and lights its row.
 *
 * ⌘, closes; ⌘K and ⌘F go to the search; ↑ ↓ change section, ← → the section's tab; Escape goes
 * back a step at a time (a menu, a sub-modal, the search, an inner view, Settings); Tab stays inside.
 *
 * Nothing of Settings is drawn outside the sheet. «connect» is the Wallet: a view of «Connect e App»
 * that has the whole panel (its cards in 3D, each with what it is and has done), entered from that
 * section's Connect tab or by its address, and left with «‹» or Escape.
 */
export function Settings({
  client,
  onClose,
  onChoose,
  initialSection = "appearance",
  initialAccount,
  initialAppPath,
  initialAddress,
  onAskAgent,
  onSection,
  visible = true,
  named = false,
}: {
  client: Client;
  onClose: () => void;
  /** Each section of the modal as it comes in front (the native shell's Settings page keeps the last one). */
  onSection?: (section: SettingsSection) => void;
  /** "Chiedi all'agente" on Stili: a new chat with the request written, ready to send. */
  onAskAgent?: (request: string) => void;
  /** "Use in this chat" on Default models, when opened from a composer. */
  onChoose?: (s: ModelSelection) => void;
  /** Where it opens, as an address (sections.ts): an old page's name or a section of the modal. */
  initialSection?: SettingsSection;
  /** Providers opened at this account's card (the island's «Apri» on an account). */
  initialAccount?: string;
  /** App opened at one of its pages (`detail/video-editor`, `updates`…), from `apps/<path>`. */
  initialAppPath?: string;
  /** The whole address of the opening, as it was said («connect/card/<id>»): it wins over the three above. */
  initialAddress?: string;
  /**
   * Whether the host shows Settings now. The native shell keeps Settings' page a while after it is
   * dismissed, and shows the same one again: an opening that names a place (`named`: the sidebar's
   * Connect, an account's «Apri») then goes to that place again, the same name twice too, since
   * the person may have gone elsewhere in the sheet meanwhile (the Wallet left for «Connect e
   * App»). One that names none finds Settings as it was left. Elsewhere Settings is mounted for
   * each opening, and neither is said.
   */
  visible?: boolean;
  named?: boolean;
}) {
  const opening = useMemo(
    () => settingsRoute(initialAddress || addressOf(initialSection, initialAccount, initialAppPath)) ?? OPENING,
    // Read once: Settings starts again (its key) when an opening names another place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  /** The card or the service the Wallet's view opens on, and a count that starts it again when something sends it to another. */
  const [walletTo, setWalletTo] = useState<WalletTarget & { at: number }>({ ...opening.wallet, at: 0 });
  const [section, setSection] = useState<ModalSection>(opening.section);
  /** The tab each section was left on, while Settings is open. */
  const [tabs, setTabs] = useState<Partial<Record<ModalSection, string>>>(() => (opening.tab ? { [opening.section]: opening.tab } : {}));
  const [subView, setSubViewState] = useState<string | null>(opening.subView ?? null);
  const t = useT();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const [searchFocus, setSearchFocus] = useState(false);
  const [rail, setRail] = useState(false);
  // «Benvenuto», under the sections: the welcome again, asked of whoever shows it here (none, no button).
  const welcome = onboardingOpener();
  /** The account Providers opens at, and a count that starts it again when something sends it to another. */
  const [account, setAccount] = useState<{ id?: string; at: number }>({ ...(opening.account ? { id: opening.account } : {}), at: 0 });
  /** Where the App pages open, and a count that starts them again when something else sends them there. */
  const [appsPath, setAppsPath] = useState<{ path: string; at: number }>({ path: opening.appPath ?? "", at: 0 });
  /** The row a result went to: scrolled into view and lit for a moment. */
  const [target, setTarget] = useState<{ id: string; at: number } | null>(opening.row ? { id: opening.row, at: 0 } : null);
  /** A tab chosen by name: its place in a page several tabs share is scrolled to. */
  const [aim, setAim] = useState<{ tab: string; at: number } | null>(opening.tab && !opening.row && !opening.subView ? { tab: opening.tab, at: 0 } : null);
  /** Panels drawing their own tabs now (controls.tsx `SectionTabs`): Settings draws none over them. */
  const [claims, setClaims] = useState(0);
  /** The panels that ever did: one stays its own while it shows a view of its, where it draws no tabs. */
  const [ownPanels, setOwnPanels] = useState<ReadonlySet<PanelId>>(() => new Set());
  const inFront = useRef<PanelId | null>(null);
  const claimTabs = useCallback(() => {
    const panel = inFront.current;
    setClaims((n) => n + 1);
    if (panel) setOwnPanels((all) => (all.has(panel) ? all : new Set(all).add(panel)));
    return () => setClaims((n) => n - 1);
  }, []);

  /** A word that something was done, at the modal's foot (controls.tsx `useSettingsToast`): gone by itself. */
  const [toast, setToast] = useState({ text: "", on: false });
  const toastTimer = useRef(0);
  const say = useCallback((text: string) => {
    setToast({ text, on: true });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast((shown) => ({ ...shown, on: false })), 3200);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const def = modalSection(section),
    tab = tabOr(section, tabs[section]) ?? "",
    mount = mountOf(section, tab),
    native = claims > 0 || ownPanels.has(mount.panel),
    /** An inner view Settings draws itself, over a panel that has not its own yet (modalPanels.ts `VIEWS`). */
    ownView = native ? undefined : viewPanel(section, subView),
    /** The panel has the whole pane, which does not scroll under it: a panel that asks it, or a view that does (the Wallet). */
    full = !ownView && (!!mount.full || !!def.views.find((v) => v.id === subView)?.full);

  inFront.current = mount.panel;

  useEffect(() => {
    onSection?.(section);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section]);

  const walletState = useCell(walletStore(client).state);
  useEffect(() => void walletStore(client).refresh().catch(() => {}), [client]);
  // The count on «Connect e App»: apps with a version waiting for the person, else the cards.
  const apps = useCell(appsStore(client).apps);
  useEffect(() => void appsStore(client).refresh().catch(() => {}), [client]);
  const updates = apps?.filter((app) => app.tier !== "certified" && !!app.next && app.next !== app.current).length ?? 0;
  // Only the cards Connect shows: an app's own local server is App's, not a card.
  const connections = useMemo(() => walletState?.connections.filter((connection) => isConnectCard(connection)) ?? [], [walletState]);

  const root = useRef<HTMLDivElement>(null),
    modal = useRef<HTMLDivElement>(null),
    scroller = useRef<HTMLDivElement>(null),
    search = useRef<HTMLInputElement>(null),
    nav = useRef<HTMLElement>(null),
    previousFocus = useRef(document.activeElement as HTMLElement | null),
    /** The place left for an inner view, found again on the way back. */
    left = useRef<{ section: ModalSection; top: number } | null>(null),
    /** Until when a scroll is ours: the page's place moves no pill meanwhile. */
    quiet = useRef(0),
    /** An Escape passed on to a sub-modal that had not heard it. */
    passing = useRef(false);

  // The results are said in the language of the moment: a new language finds them again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const results = useMemo(() => searchSettings(query), [query, t]);
  const searching = searchFocus || !!query;

  /* ── Going places ──────────────────────────────────────────────────────────────────── */

  /** Opens the modal somewhere. `keep` leaves the search as it is (↑ ↓ through its results). */
  const go = (route: SettingsRoute, keep = false) => {
    const at = Date.now();
    const nextTab = tabOr(route.section, route.tab ?? tabs[route.section]) ?? "";
    // A tab said by name stays the one in front while its page comes and is placed.
    if (route.tab) quiet.current = performance.now() + 600;
    setSection(route.section);
    if (route.tab) setTabs((all) => ({ ...all, [route.section]: nextTab }));
    setSubViewState(route.subView ?? null);
    left.current = null;
    if (route.account) setAccount({ id: route.account, at });
    if (route.appPath !== undefined) setAppsPath({ path: route.appPath, at });
    if (isWalletRoute(route)) setWalletTo({ ...route.wallet, at });
    setTarget(route.row ? { id: route.row, at } : null);
    setAim(route.tab && !route.row && !route.subView ? { tab: nextTab, at } : null);
    if (!keep) setQuery("");
    // From the top, but for a row (shown where it is) and a tab of the section in front (placed below).
    if (!route.row && !(route.tab && route.section === section)) scroller.current?.scrollTo({ top: 0 });
  };
  const navigate = (address: string) => {
    const route = settingsRoute(address);
    if (route) go(route);
  };
  /**
   * The Wallet, in the panel's place: on its cards, or on a card or a service if one is named. From
   * «Connect e App» itself its tab stays the one in front, and the place left is found again on the
   * way back; from anywhere else it is entered from the Connect tab.
   */
  const openWallet = (to?: WalletTarget) => {
    const from = section === "connect-apps" && !subView ? { section, top: scroller.current?.scrollTop ?? 0 } : null;
    const wallet = to?.connectionId ? { connectionId: to.connectionId } : to?.catalogId ? { catalogId: to.catalogId } : undefined;
    go({ section: "connect-apps", ...(from ? {} : { tab: "connect" }), subView: WALLET_VIEW, ...(wallet ? { wallet } : {}) });
    left.current = from;
  };
  const chooseTab = (id: string) => {
    if (!def.tabs.some((t) => t.id === id)) return;
    quiet.current = performance.now() + 600;
    setTabs((all) => ({ ...all, [section]: id }));
    setSubViewState(null);
    left.current = null;
    setTarget(null);
    setAim({ tab: id, at: Date.now() });
  };
  const setSubView = (view: string | null) => {
    if (view && !subView) left.current = { section, top: scroller.current?.scrollTop ?? 0 };
    setTarget(null);
    setAim(null);
    setSubViewState(view);
  };
  const openHit = (hit: SearchHit, keep = false) => {
    // «Benvenuto» found by the search is the thing itself, not a row to go to: Settings makes way and
    // the welcome opens, as the sidebar's own button does (hidden while a search is typed).
    if (!keep && hit.row === WELCOME_ROW && welcome) {
      onClose();
      welcome({ manual: true });
      return;
    }
    go({ ...hit.at, ...(hit.row ? { row: hit.row } : {}), ...(hit.appPath !== undefined ? { appPath: hit.appPath } : {}) }, keep);
    // Out of the search: in a narrow modal the sidebar folds back to its rail, and the row is in sight.
    if (!keep) modal.current?.focus({ preventScroll: true });
  };
  const stepSection = (by: number) => {
    const i = MODAL_SECTIONS.findIndex((s) => s.id === section),
      next = MODAL_SECTIONS[(i + by + MODAL_SECTIONS.length) % MODAL_SECTIONS.length]!;
    go({ section: next.id });
    return next.id;
  };
  /** To the search, its words selected; or after them, for what is being typed (`select` false). */
  const focusSearch = (select = true) => {
    setSearchFocus(true);
    // Once the sidebar has opened over the rail, where the field is not drawn.
    requestAnimationFrame(() => {
      const field = search.current;
      if (!field) return;
      field.focus();
      if (select) field.select();
      else field.setSelectionRange(field.value.length, field.value.length);
    });
  };

  // Shown again by its host on an opening that names a place: there again (see `visible`).
  const wasVisible = useRef(visible);
  useLayoutEffect(() => {
    const again = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (again && named) go(opening);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // What a panel may ask: the same functions for as long as Settings is open, doing what is asked now.
  const asks = useRef({ chooseTab, setSubView, navigate, openWallet, onClose });
  asks.current = { chooseTab, setSubView, navigate, openWallet, onClose };
  const sectionLabel = def.label,
    sectionTabs = def.tabs;
  const navValue = useMemo<SettingsNav>(
    () => ({
      section,
      sectionLabel,
      tabs: sectionTabs,
      activeTab: tab,
      setActiveTab: (id) => asks.current.chooseTab(id),
      subView,
      setSubView: (view) => asks.current.setSubView(view),
      navigate: (address) => asks.current.navigate(address),
      openWalletScreen: (to) => asks.current.openWallet(to),
      closeSettings: () => asks.current.onClose(),
      scroller: () => scroller.current,
      claimTabs,
    }),
    [section, sectionLabel, sectionTabs, tab, subView, claimTabs],
  );

  /* ── Focus, the app behind, the modal's width ──────────────────────────────────────── */

  useEffect(() => {
    const shell = document.getElementById("shell");
    if (shell) shell.inert = true;
    return () => {
      if (shell) shell.inert = false;
      previousFocus.current?.focus({ preventScroll: true });
    };
  }, []);
  // The sheet has the keys; the search takes them as soon as a letter is typed (below), so typing
  // still finds a setting, as when the search had the cursor from the start.
  useEffect(() => {
    (modal.current ?? root.current)?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const el = modal.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const sizes = new ResizeObserver(() => setRail(el.getBoundingClientRect().width <= RAIL));
    sizes.observe(el);
    return () => sizes.disconnect();
  }, []);

  /* ── Keys ──────────────────────────────────────────────────────────────────────────── */

  useEffect(() => {
    const trap = (e: KeyboardEvent, scope: HTMLElement) => {
      const all = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.tabIndex >= 0 && el.getClientRects().length && !el.closest("[inert]"));
      if (!all.length) return;
      const first = all[0]!,
        last = all.at(-1)!,
        active = document.activeElement;
      if (!active || active === scope || !scope.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    const key = (e: KeyboardEvent) => {
      if (passing.current) return;
      const mod = e.metaKey || e.ctrlKey,
        plain = !mod && !e.altKey && !e.shiftKey,
        scrims = document.querySelectorAll<HTMLElement>(".st-scrim"),
        scrim = scrims[scrims.length - 1],
        el = document.activeElement as HTMLElement | null,
        inSearch = el === search.current;
      if (mod && !e.shiftKey && !e.altKey && e.key === ",") {
        e.preventDefault();
        onClose();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && !scrim && (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "k")) {
        e.preventDefault();
        focusSearch();
        return;
      }
      // A step at a time. An open menu took it before it came here (CxMenu, in capture), and so did
      // a sub-modal with the focus in it, and the Wallet and the App pages for their own steps (a
      // service being chosen, the catalog, a card's details): then the view, then Settings.
      if (e.key === "Escape") {
        if (e.defaultPrevented) return;
        e.preventDefault();
        if (scrim) {
          // A sub-modal that did not hear it (the focus is elsewhere): it is told, and closes as it would.
          passing.current = true;
          try {
            (scrim.querySelector<HTMLElement>('[role="dialog"]') ?? scrim).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          } finally {
            passing.current = false;
          }
          return;
        }
        if (query) {
          setQuery("");
          setCursor(0);
          return;
        }
        if (subView) return setSubView(null);
        onClose();
        return;
      }
      if (e.key === "Tab") {
        // A menu has its own keys.
        if (document.querySelector("[data-cx-menu]")) return;
        const scope = scrim ? (scrim.querySelector<HTMLElement>('[role="dialog"]') ?? scrim) : (modal.current ?? root.current);
        if (scope) trap(e, scope);
        return;
      }
      if (scrim || e.defaultPrevented || mod || e.altKey || document.querySelector("[data-cx-menu]")) return;
      // A letter typed outside the panel and outside any field begins a search.
      if (/^[\p{L}\p{N}]$/u.test(e.key) && !inSearch && !typing(el) && !(el && scroller.current?.contains(el))) {
        e.preventDefault();
        setQuery((words) => words + e.key);
        setCursor(0);
        focusSearch(false);
        return;
      }
      if (!plain) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        // In the panel the arrows are the panel's (a list, a slider, the page); in a field, the field's.
        if (el && scroller.current?.contains(el)) return;
        if (inSearch ? !!query : typing(el)) return;
        e.preventDefault();
        const next = stepSection(e.key === "ArrowDown" ? 1 : -1);
        const item = nav.current?.querySelector<HTMLElement>(`[data-section="${next}"]`);
        if (!inSearch) item?.focus({ preventScroll: true });
        item?.scrollIntoView({ block: "nearest" });
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        if (inSearch ? !!query : typing(el) || !!el?.closest(OWN_ARROWS)) return;
        if (subView || !def.tabs.length) return;
        e.preventDefault();
        const i = def.tabs.findIndex((t) => t.id === tab),
          next = def.tabs[Math.max(0, Math.min(def.tabs.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)))]!;
        if (next.id === tab) return;
        chooseTab(next.id);
        // On a pill, the focus goes with the choice.
        if (el?.closest(".st-tabs-list")) requestAnimationFrame(() => scroller.current?.querySelector<HTMLElement>('.st-tabs-list [aria-selected="true"]')?.focus({ preventScroll: true }));
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  });

  /* ── The panel's place ─────────────────────────────────────────────────────────────── */

  // Into an inner view: from its top. Back from it: the place left, once its page is there again.
  const wasIn = useRef(!!subView);
  useLayoutEffect(() => {
    const sc = scroller.current,
      back = wasIn.current && !subView;
    wasIn.current = !!subView;
    if (!sc) return;
    if (subView) {
      if (!target) sc.scrollTop = 0;
      return;
    }
    const place = left.current;
    left.current = null;
    if (!back || !place || place.section !== section || target) return;
    let frames = 0,
      frame = 0;
    const put = () => {
      quiet.current = performance.now() + 300;
      sc.scrollTop = place.top;
      if (sc.scrollTop < place.top - 1 && ++frames < 30) frame = requestAnimationFrame(put);
    };
    put();
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subView]);

  // A tab chosen by name. With a panel of its own it starts from the top; a place of a page several
  // tabs share is scrolled to, under the bar. A panel that draws its own tabs places itself.
  useLayoutEffect(() => {
    const sc = scroller.current;
    if (!aim || !sc || native || subView || target) return;
    const place = mountOf(section, aim.tab);
    quiet.current = performance.now() + 300;
    if (!place.anchor || peersOf(section, aim.tab).length < 2) {
      sc.scrollTop = 0;
      if (place.anchor) setTarget({ id: place.anchor, at: aim.at });
      return;
    }
    let frames = 0,
      frame = 0;
    const find = () => {
      const el = sc.querySelector<HTMLElement>(rowSelector(place.anchor!));
      if (el?.getClientRects().length) {
        const bar = sc.querySelector<HTMLElement>(".st-tabs")?.offsetHeight ?? 0;
        quiet.current = performance.now() + 300;
        // The group's heading, when the row is a group's first: the tab begins there.
        const from = el.closest(".st-group, .st-scene, .st-advanced") ?? el;
        sc.scrollTop += from.getBoundingClientRect().top - sc.getBoundingClientRect().top - bar - 12;
        return;
      }
      if (++frames < 60) frame = requestAnimationFrame(find);
    };
    find();
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aim, native]);

  // A result opens its page on its row. Pages that load (providers, voice) draw
  // the row a moment later, so it is looked for over a few frames.
  useLayoutEffect(() => {
    if (!target) return;
    let frames = 0,
      frame = 0;
    const find = () => {
      const el = scroller.current?.querySelector<HTMLElement>(rowSelector(target.id));
      if (el?.getClientRects().length) {
        quiet.current = performance.now() + 500;
        // A row inside a fold (Appearance › Advanced) opens it on this.
        el.dispatchEvent(new Event("st-reveal", { bubbles: true }));
        el.scrollIntoView({ block: "center" });
        el.classList.remove("is-found");
        void el.offsetWidth;
        el.classList.add("is-found");
        return;
      }
      if (++frames < 60) frame = requestAnimationFrame(find);
    };
    find();
    return () => cancelAnimationFrame(frame);
  }, [target, section, tab, subView]);

  // A page several tabs share: the pill follows the place the page is scrolled to.
  useEffect(() => {
    const sc = scroller.current;
    if (!sc || native || subView) return;
    const peers = peersOf(section, tab);
    if (peers.length < 2) return;
    let frame = 0;
    const spy = () => {
      frame = 0;
      if (performance.now() < quiet.current) return;
      const box = sc.getBoundingClientRect(),
        end = sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 2,
        line = end ? box.bottom - 40 : box.top + 120;
      let first: { id: string; at: number } | undefined, best: { id: string; at: number } | undefined;
      for (const peer of peers) {
        const el = peer.anchor ? sc.querySelector<HTMLElement>(rowSelector(peer.anchor)) : null;
        // The page is still coming (or draws no such row now): nothing is said of where it is.
        if (peer.anchor && !el?.getClientRects().length) return;
        const from = el ? (el.closest(".st-group, .st-scene, .st-advanced") ?? el) : null;
        const at = from ? from.getBoundingClientRect().top : box.top - sc.scrollTop;
        if (!first || at < first.at) first = { id: peer.id, at };
        if (at <= line && (!best || at > best.at)) best = { id: peer.id, at };
      }
      const next = (best ?? first)?.id;
      if (next && next !== tab) setTabs((all) => ({ ...all, [section]: next }));
    };
    const ask = () => {
      frame ||= requestAnimationFrame(spy);
    };
    ask();
    sc.addEventListener("scroll", ask, { passive: true });
    return () => {
      sc.removeEventListener("scroll", ask);
      cancelAnimationFrame(frame);
    };
  }, [section, tab, native, subView]);

  /* ── What each tab shows today ─────────────────────────────────────────────────────── */

  const panel = (id: PanelId): ReactNode => {
    switch (id) {
      case "appearance":
        return <AppearanceSettings client={client} {...(onAskAgent ? { onAskAgent } : {})} />;
      case "styles":
        return <StyleSettings client={client} {...(onAskAgent ? { onAskAgent } : {})} />;
      case "voice":
        return <VoiceSettingsPanel client={client} onSection={navigate} />;
      case "moveset":
        return <MovesetSettings client={client} />;
      case "notifications":
        return <NotificationSettingsPanel client={client} />;
      case "history":
        return <HistorySettingsPanel client={client} />;
      case "import":
        return <ImportSettingsPanel client={client} onClose={onClose} />;
      case "archived-chats":
        return (
          <>
            <ArchivedChatsSettingsPanel client={client} />
            <Group title={t("settings.shell.import.title")} description={t("settings.shell.import.groupDescription")}>
              <Row
                title={t("settings.shell.import.title")}
                description={t("settings.shell.import.rowDescription")}
                control={
                  <Button variant="secondary" onClick={() => setSubView("import")}>
                    {t("common.open")}
                  </Button>
                }
              />
            </Group>
          </>
        );
      case "bots":
        return (
          <>
            <BotsSettingsPanel client={client} />
            <DeletedBotsSettingsPanel client={client} />
          </>
        );
      case "providers":
        return <ProviderSettings key={account.at} client={client} initialAccount={account.id} onChoose={onChoose} />;
      case "models":
        return <DefaultModels client={client} onChoose={onChoose} onClose={onClose} onProviders={() => chooseTab("account")} />;
      case "orchestra":
        return <OrchestraSettingsPanel client={client} />;
      case "connect":
        return <ConnectAppsSettings client={client} initialPath={appsPath.path} pathKey={appsPath.at} walletTo={walletTo} />;
      case "apps-included":
      case "apps":
        return (
          <AppsSection
            key={id === "apps" ? appsPath.at : "included"}
            client={client}
            initialPath={id === "apps" ? appsPath.path : "included"}
            onOpenConnect={openWallet}
            onOpenSection={navigate}
            onClose={onClose}
          />
        );
      case "computer":
        return <ComputerSettingsPanel client={client} />;
      case "device":
        return <DeviceSettingsPanel client={client} />;
    }
  };

  /* ── The modal ─────────────────────────────────────────────────────────────────────── */

  const badge = updates ? (
    <small className="st-nav-count is-accent" aria-label={tPlural("settings.shell.badge.updates", updates)}>
      {updates}
    </small>
  ) : connections.length ? (
    <small className="st-nav-count" aria-label={tPlural("settings.shell.badge.services", connections.length)}>
      {connections.length}
    </small>
  ) : null;

  return createPortal(
    <div ref={root} className="runtime-catalog st" role="dialog" aria-modal="true" aria-labelledby="st-title" tabIndex={-1}>
      <div
        className="st-backdrop"
        onPointerDown={(e) => {
          // A sub-modal open in the modal is answered first.
          if (e.button === 0 && e.target === e.currentTarget && !document.querySelector(".st-scrim")) onClose();
        }}
      />
      <div ref={modal} className="st-modal" tabIndex={-1}>
        <header className="st-topbar">
          <h2 className="st-topbar-title" id="st-title">
            {t("common.settings")}
          </h2>
          <span className="st-topbar-space" />
          <button type="button" className="st-close" aria-label={t("common.close")} data-tip={t("common.close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div className="st-body">
          <aside className={`st-side${searching ? " is-searching" : ""}`}>
            <label className={`st-search${query ? " has-text" : ""}`} onClick={() => !searching && focusSearch()}>
              <Icon name="stSearch" />
              <input
                ref={search}
                aria-label={t("settings.shell.search.label")}
                placeholder={t("common.search")}
                value={query}
                spellCheck={false}
                autoComplete="off"
                aria-controls="st-results"
                onFocus={() => setSearchFocus(true)}
                onBlur={() => setSearchFocus(false)}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setCursor(0);
                }}
                onKeyDown={(e) => {
                  if (!results.length) return;
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    const next = (cursor + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
                    setCursor(next);
                    // Each result is shown as it is reached; the search keeps the cursor.
                    openHit(results[next]!, true);
                    requestAnimationFrame(() => root.current?.querySelector(".st-result.is-active")?.scrollIntoView({ block: "nearest" }));
                  }
                  if (e.key === "Enter") {
                    e.preventDefault();
                    const hit = results[cursor];
                    if (hit) openHit(hit);
                  }
                }}
              />
              <kbd>⌘K</kbd>
              {query && (
                <button
                  type="button"
                  className="st-search-clear"
                  aria-label={t("settings.shell.search.clear")}
                  onClick={() => {
                    setQuery("");
                    search.current?.focus();
                  }}
                >
                  <Icon name="stClear" />
                </button>
              )}
            </label>
            {query ? (
              <div className="st-nav" id="st-results" role="listbox" aria-label={t("settings.shell.search.results")}>
                {results.length ? (
                  <>
                    <div className="st-results-head">{tPlural("settings.shell.search.count", results.length)}</div>
                    <div className="st-nav-group">
                      {results.map((hit, i) => (
                        <button
                          key={`${hit.kind}:${hit.at.section}:${hit.at.tab ?? ""}:${hit.row ?? hit.at.subView ?? ""}:${hit.title}`}
                          type="button"
                          role="option"
                          aria-selected={i === cursor}
                          className={`st-nav-item st-result${i === cursor ? " is-active" : ""}`}
                          onPointerMove={() => i !== cursor && setCursor(i)}
                          onClick={() => openHit(hit)}
                        >
                          <SectionIcon def={modalSection(hit.at.section)} />
                          <span className="st-result-copy">
                            <b>
                              <Marked title={hit.title} query={query} />
                            </b>
                            <small>{hit.where}</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="st-no-results">
                    {t("settings.shell.search.none", { query: query.trim() })}
                    <br />
                    {t("settings.shell.search.tryAnother")}
                  </p>
                )}
              </div>
            ) : (
              <nav ref={nav} className="st-nav" aria-label={t("settings.shell.nav.label")}>
                {MODAL_GROUPS.map((group, g) => (
                  <div key={g} className="st-nav-group">
                    {group.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        data-section={s.id}
                        className={`st-nav-item${section === s.id ? " is-selected" : ""}`}
                        aria-current={section === s.id ? "page" : undefined}
                        aria-label={s.label}
                        {...(rail && !searching ? { "data-tip": s.label } : {})}
                        onClick={() => go({ section: s.id })}
                      >
                        <SectionIcon def={s} />
                        <span>{s.label}</span>
                        {s.id === "connect-apps" && badge}
                      </button>
                    ))}
                  </div>
                ))}
              </nav>
            )}
            {welcome && !query && (
              <div className="st-side-welcome">
                <button
                  type="button"
                  className="st-nav-item"
                  data-action="reopen-onboarding"
                  aria-label={t("settings.shell.welcome.label")}
                  {...(rail && !searching ? { "data-tip": t("settings.shell.welcome.tip") } : { title: t("settings.shell.welcome.tip") })}
                  onClick={() => {
                    onClose();
                    welcome({ manual: true });
                  }}
                >
                  <Icon name="smile" />
                  <span>{t("settings.shell.welcome.label")}</span>
                </button>
              </div>
            )}
            <div className="st-side-foot" aria-hidden="true">
              <span>
                <kbd>↑↓</kbd> {t("settings.shell.foot.sections")}
              </span>
              <span>
                <kbd>⌘K</kbd> {t("settings.shell.foot.search")}
              </span>
              <span>
                <kbd>esc</kbd> {t("settings.shell.foot.close")}
              </span>
            </div>
          </aside>
          <main className="st-main">
            <div ref={scroller} className={`st-scroll${full ? " is-full" : ""}`}>
              <SettingsToastContext.Provider value={say}>
              <SettingsNavContext.Provider value={navValue}>
                {ownView && (
                  <div className="st-panel st-sub" data-section={section} data-view={subView}>
                    <SubViewHeader title={def.views.find((v) => v.id === subView)?.label ?? subView} />
                    <Suspense fallback={null}>{panel(ownView)}</Suspense>
                  </div>
                )}
                {/* Under a view of Settings' own the section stays as it was left, out of sight. */}
                <div key={section} className={`st-panel${full ? " is-full" : ""}`} data-section={section} data-tab={tab} {...(subView && !ownView ? { "data-view": subView } : {})} hidden={!!ownView}>
                  {!native && def.tabs.length > 0 && <SectionTabs provisional />}
                  <div key={mount.panel} className="st-pane" data-panel={mount.panel}>
                    <Suspense fallback={null}>{panel(mount.panel)}</Suspense>
                  </div>
                </div>
              </SettingsNavContext.Provider>
              </SettingsToastContext.Provider>
            </div>
          </main>
        </div>
        <div className={`st-toast${toast.on ? " is-on" : ""}`} role="status" aria-live="polite">
          {toast.text}
        </div>
      </div>
    </div>,
    document.body,
  );
}
