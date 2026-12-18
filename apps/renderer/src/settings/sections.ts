import { getLocale, t } from "../i18n";
import { CATEGORY_ROWS, categoryRowId, mobileOwner } from "./notificationRows";

/**
 * Settings, in two vocabularies.
 *
 * ADDRESSES are what the rest of Cadrega says to open Settings somewhere: the 17 pages the old
 * sidebar listed («styles», «archived-chats», «providers/claude:work», «apps/updates»…), kept one
 * for one because the shell, the island, the menus and `--open settings/<section>` still say them,
 * and two the modal adds («connect-settings», «connect-apps»). `SettingsSection`, `SECTIONS`,
 * `GROUPS` and `settingsTarget` are that vocabulary, unchanged.
 *
 * The MODAL has ten sections in four groups, each with its tabs (`MODAL_SECTIONS`). `settingsRoute`
 * turns any address into where the modal opens: a section, a tab, an inner view, an account, a page
 * of App, a row to show. «connect» is the Wallet: a view of «Connect e App», inside the modal as
 * every other place of Settings (nothing of Settings is drawn over the whole window).
 */

/* ── Addresses ───────────────────────────────────────────────────────────────────────────── */

export type SettingsSection =
  | "appearance"
  | "styles"
  | "providers"
  | "models"
  | "connect"
  | "apps"
  | "voice"
  | "moveset"
  | "notifications"
  | "computer"
  | "device"
  | "bots"
  | "orchestra"
  | "deleted-bots"
  | "archived-chats"
  | "import"
  | "history"
  /** The modal on «Connect e App», at its Connect tab: the list of services, not the Wallet's view. */
  | "connect-settings"
  | "connect-apps";

/**
 * A name read in the language of the moment: the object keeps its shape (`.label`, `.title`), and
 * what it says follows `setLocale` without anything being built again.
 */
function said<T extends object, P extends string>(target: T, prop: P, key: string): T & Record<P, string> {
  return Object.defineProperty(target, prop, { get: () => t(key), enumerable: true, configurable: true }) as T & Record<P, string>;
}

interface LegacySection {
  id: SettingsSection;
  label: string;
  icon: string;
  group: string;
}
/** The pages Settings had before the modal, as addresses: what a deep link may name. */
export const SECTIONS: LegacySection[] = ([
  { id: "appearance", icon: "stAppearance", group: "General" },
  { id: "styles", icon: "stPalette", group: "General" },
  { id: "voice", icon: "stVoice", group: "General" },
  { id: "moveset", icon: "stMoveRight", group: "General" },
  { id: "notifications", icon: "bell", group: "General" },
  { id: "computer", icon: "laptop", group: "General" },
  { id: "device", icon: "codexDevice", group: "General" },
  { id: "history", icon: "clock", group: "Chats" },
  { id: "archived-chats", icon: "cxArchive", group: "Chats" },
  { id: "import", icon: "stDownload", group: "Chats" },
  { id: "connect", icon: "connect", group: "Agents" },
  { id: "apps", icon: "stApps", group: "Agents" },
  { id: "providers", icon: "stProviders", group: "Agents" },
  { id: "models", icon: "stModels", group: "Agents" },
  { id: "orchestra", icon: "codexSideChat", group: "Agents" },

  { id: "bots", icon: "stBots", group: "Bots" },
  { id: "deleted-bots", icon: "stTrash", group: "Bots" },
] satisfies Omit<LegacySection, "label">[]).map((s) => said(s, "label", `settings.legacy.${s.id}`));
/** Those pages by the groups the old sidebar had. */
export const GROUPS = [...new Set(SECTIONS.map((s) => s.group))].map((group) => ({
  group,
  sections: SECTIONS.filter((s) => s.group === group),
}));

/* ── The modal's sections ────────────────────────────────────────────────────────────────── */

export type ModalSection = "appearance" | "voice" | "moveset" | "notifications" | "history" | "bots" | "providers" | "orchestra" | "connect-apps" | "computer";

export interface ModalTab {
  id: string;
  label: string;
  /** What the search finds the tab by, besides its name (Italian and English). */
  words: string;
}
/** A view that takes the panel's place, with «‹ Sezione / Titolo» over it. */
export interface ModalView {
  id: string;
  label: string;
  /** The tab it is entered from: where «‹» goes back to. */
  tab?: string;
  /** It lays itself out in the whole panel, which does not scroll under it (the Wallet's deck). */
  full?: true;
  words: string;
}
export interface ModalSectionDef {
  id: ModalSection;
  label: string;
  /** An icon's name; Orchestra and Connect e App draw their own marks (Settings.tsx `SectionIcon`). */
  icon: string;
  /** The sidebar's group, 0 to 3: a hairline between two, no headings. */
  group: 0 | 1 | 2 | 3;
  /** None: one page. */
  tabs: readonly ModalTab[];
  views: readonly ModalView[];
  words: string;
}

/** The Wallet's view of «Connect e App»: what «connect» opens. */
export const WALLET_VIEW = "wallet";

type RawTab = Omit<ModalTab, "label">;
type RawView = Omit<ModalView, "label">;
interface RawSection extends Omit<ModalSectionDef, "label" | "tabs" | "views"> {
  tabs: readonly RawTab[];
  views: readonly RawView[];
}
/** The sections as data; their names, and their tabs' and views', are in the catalog (`settings.nav.*`). */
const MODAL_RAW: readonly RawSection[] = [
  {
    id: "appearance",
    icon: "stPalette",
    group: 0,
    tabs: [
      { id: "tema", words: "theme light dark system colours colors accent preset chiaro scuro sistema colori accento" },
      { id: "stile", words: "style styles skin flat fumé fume materials families stili materiali famiglie" },
      { id: "interfaccia", words: "lingua language locale italiano english interface font icons blur glass canvas toolbar icone sfocatura vetro barra" },
    ],
    views: [],
    words: "appearance look styles theme aspetto stili stile tema chiaro scuro flat fume colori accento font sfocatura vetro",
  },
  {
    id: "voice",
    icon: "stVoice",
    group: 0,
    tabs: [
      { id: "voce", words: "voice chat realtime orb speak talk parlare motore timbro personalità" },
      { id: "dettatura", words: "dictation transcribe speech to text whisper cleanup trascrive pulizia microfono" },
      { id: "pill", words: "pill overlay floating bar shortcuts pillola scorciatoie" },
    ],
    views: [],
    words: "voice dictation pill orb microphone voce dettatura microfono parlare",
  },
  {
    id: "moveset",
    icon: "cxGrid",
    group: 0,
    tabs: [
      // Gesti first: the section opens on what the hands do, the Panoramica's quality is its second place.
      { id: "gesti", words: "moveset gestures swipe trackpad command two fingers gesti scorri due dita" },
      { id: "panoramica", words: "panoramica overview quality fps frames live chats qualità fotogrammi chat vive" },
    ],
    views: [],
    words: "moveset gestures panoramica overview swipe command gesti qualità fps",
  },
  {
    id: "notifications",
    icon: "bell",
    group: 0,
    tabs: [
      { id: "categorie", words: "categories what notifies island capsule categorie cosa avvisa capsula isola" },
      { id: "limiti", words: "limits usage threshold reset mute limiti utilizzo soglia azzera silenzia" },
      { id: "quiete", words: "quiet do not disturb duration silence quiete non disturbare durata silenzio" },
    ],
    views: [],
    words: "notifications alerts island capsule limits do not disturb notifiche avvisi capsula isola limiti non disturbare",
  },
  {
    id: "history",
    icon: "clock",
    group: 1,
    tabs: [
      { id: "memoria", words: "memory history vector semantic search secrets cronologia memoria vettori ricerca segreti" },
      { id: "titoli", words: "titles transcript view automatic names titoli trascrizione vista nomi automatici" },
      { id: "archivio", words: "archive archived restore import archivio archiviate ripristina importa" },
    ],
    views: [{ id: "import", tab: "archivio", words: "import codex chatgpt thread link importa importare" }],
    words: "history memory vector archive archived import titles transcript chat cronologia memoria archivio archiviate importa titoli trascrizione",
  },
  {
    id: "bots",
    icon: "stBots",
    group: 1,
    tabs: [],
    views: [],
    words: "bots deleted restore colour light messages bot eliminati ripristina colore luce messaggi",
  },
  {
    id: "providers",
    icon: "stModels",
    group: 2,
    tabs: [
      { id: "account", words: "accounts providers sign in login api key add account accedi aggiungi chiave" },
      { id: "modelli", words: "models default model loadout effort modelli modello predefinito" },
      { id: "versioni", words: "versions updates cli installed update versioni aggiornamenti installate aggiorna" },
    ],
    views: [],
    words: "providers accounts default models loadout claude codex grok antigravity muse opencode mistral vibe api key provider account modelli",
  },
  {
    id: "orchestra",
    icon: "orchestra",
    group: 2,
    tabs: [
      { id: "grandezza", words: "size tree levels parallel limits grandezza albero livelli insieme limiti" },
      { id: "lavoro", words: "while working budget answers wakes sidebar resume mentre lavorano budget risposte risvegli riprendi" },
      { id: "account", words: "accounts rotation subscription api key account rotazione abbonamento chiave" },
    ],
    views: [],
    words: "orchestra agents subagents start chats delegate agenti subagenti avviare chat grandezza budget risvegli",
  },
  {
    id: "connect-apps",
    icon: "connect",
    group: 2,
    tabs: [
      { id: "connect", words: "connect wallet mcp services servers cards sign in servizi connettori carte accessi" },
      { id: "incluse", words: "included built in canvas browser terminal media memory incluse integrate" },
      { id: "app", words: "apps store plugins install updates my apps app negozio plugin installa aggiornamenti le mie" },
    ],
    // The Wallet: the cards in 3D, each with what it is and has done, and the catalog of services.
    views: [{ id: WALLET_VIEW, tab: "connect", full: true, words: "wallet cards deck add a service sign in catalog portafoglio carte mazzo collega un servizio accedi catalogo" }],
    words: "connect wallet mcp services apps store plugins video editor connettori servizi app negozio plugin",
  },
  {
    id: "computer",
    icon: "laptop",
    group: 3,
    tabs: [
      { id: "questo-mac", words: "this mac reachable name bridge who can come in questo mac raggiungibile nome ponte chi può entrare" },
      { id: "altri-computer", words: "other computers pair pairing code remote altri computer abbina abbinare codice remoto" },
      { id: "dispositivo", words: "device simulator ios iphone xcode usb dispositivo simulatore" },
    ],
    views: [],
    words: "computer computers mac bridge remote pair device simulator ios iphone xcode computer mac ponte remoto abbina dispositivo simulatore",
  },
];
export const MODAL_SECTIONS: readonly ModalSectionDef[] = MODAL_RAW.map((raw) =>
  said(
    {
      ...raw,
      tabs: raw.tabs.map((tab) => said({ ...tab }, "label", `settings.nav.${raw.id}.tab.${tab.id}`)),
      views: raw.views.map((view) => said({ ...view }, "label", `settings.nav.${raw.id}.view.${view.id}`)),
    },
    "label",
    `settings.nav.${raw.id}.label`,
  ),
);
/** The sidebar: the sections of each group, in order. */
export const MODAL_GROUPS: readonly (readonly ModalSectionDef[])[] = [0, 1, 2, 3].map((group) => MODAL_SECTIONS.filter((s) => s.group === group));
const MODAL_IDS = new Set<string>(MODAL_SECTIONS.map((s) => s.id));
export const isModalSection = (id: string | undefined): id is ModalSection => !!id && MODAL_IDS.has(id);
export const modalSection = (id: ModalSection) => MODAL_SECTIONS.find((s) => s.id === id)!;
/** The tab a section opens on; none for a section that is one page. */
export const firstTab = (id: ModalSection) => modalSection(id).tabs[0]?.id;
/** A tab of the section, or its first when it has no such one. */
export const tabOr = (id: ModalSection, tab: string | undefined) => (modalSection(id).tabs.some((t) => t.id === tab) ? tab! : firstTab(id));

/* ── Routes ──────────────────────────────────────────────────────────────────────────────── */

/** Where an address opens Settings. */
export interface SettingsRoute {
  /** The modal's section. */
  section: ModalSection;
  tab?: string;
  /** An inner view of the section («import», «wallet»). */
  subView?: string;
  /** Providers at this account's card. */
  account?: string;
  /** App at one of its pages (`detail/<id>`, `updates`, `mine`, `included`…). */
  appPath?: string;
  /** A row to scroll to and light, as a search result does (`data-setting`). */
  row?: string;
  /** The card or the service of its catalog the Wallet's view opens on. */
  wallet?: WalletTarget;
}
/** A card of the Wallet, or a service of its catalog. */
export interface WalletTarget {
  connectionId?: string;
  catalogId?: string;
}

/** Each old page as the modal shows it. */
const LEGACY: Readonly<Record<SettingsSection, SettingsRoute>> = {
  appearance: { section: "appearance", tab: "tema" },
  styles: { section: "appearance", tab: "stile" },
  voice: { section: "voice", tab: "voce" },
  moveset: { section: "moveset", tab: "gesti" },
  notifications: { section: "notifications", tab: "categorie" },
  history: { section: "history", tab: "memoria" },
  "archived-chats": { section: "history", tab: "archivio" },
  import: { section: "history", tab: "archivio", subView: "import" },
  bots: { section: "bots" },
  "deleted-bots": { section: "bots", row: "deleted-bots" },
  providers: { section: "providers", tab: "account" },
  models: { section: "providers", tab: "modelli" },
  orchestra: { section: "orchestra", tab: "grandezza" },
  connect: { section: "connect-apps", tab: "connect", subView: WALLET_VIEW },
  "connect-settings": { section: "connect-apps", tab: "connect" },
  "connect-apps": { section: "connect-apps", tab: "connect" },
  apps: { section: "connect-apps", tab: "app" },
  computer: { section: "computer", tab: "questo-mac" },
  device: { section: "computer", tab: "dispositivo" },
};
const ADDRESSES = new Set<string>(Object.keys(LEGACY));
const isAddress = (id: string | undefined): id is SettingsSection => !!id && ADDRESSES.has(id);

/** «card/<id>», «catalog/<id>»: what the Wallet opens on, said after its name. */
const walletTarget = (parts: readonly string[]): WalletTarget | undefined => {
  const id = parts.slice(1).join("/");
  return parts[0] === "card" && id ? { connectionId: id } : parts[0] === "catalog" && id ? { catalogId: id } : undefined;
};
/** Whether a route is the Wallet's view. */
export const isWalletRoute = (route: Pick<SettingsRoute, "section" | "subView">) => route.section === "connect-apps" && route.subView === WALLET_VIEW;

/** The tab of «Connect e App» a page of App is shown in: «Incluse» has its own. */
const appTab = (path: string) => (path === "included" || path.startsWith("included/") ? "incluse" : "app");

/**
 * Where an address opens Settings; nothing for one Settings does not know.
 *
 * - An old page: «styles», «archived-chats», «import», «device», «providers/claude:work»,
 *   «apps/detail/video-editor»…
 * - «connect», «connect/card/<id>», «connect/catalog/<id>»: the Wallet, a view of «Connect e App»,
 *   on its cards, on one of them, on a service of its catalog.
 * - A place of the modal, said as the modal names it: «appearance/stile», «history/archivio/import»,
 *   «providers/account/claude:work», «connect-apps/app/updates», «connect-apps/wallet»,
 *   «bots/deleted-bots».
 */
export function settingsRoute(raw: string | undefined): SettingsRoute | undefined {
  if (!raw) return undefined;
  const [head, ...parts] = raw.split("/");
  const rest = parts.join("/");
  if (!isAddress(head)) return undefined;
  const base = LEGACY[head];
  if (head === "connect") {
    const wallet = walletTarget(parts);
    return { ...base, ...(wallet ? { wallet } : {}) };
  }
  if (head === "apps") return rest ? { ...base, tab: appTab(rest), appPath: rest } : base;
  if (!rest) return base;
  // A place of the modal: its tab first, then what the tab opens on.
  if (isModalSection(head)) {
    const def = modalSection(head);
    const tab = def.tabs.find((t) => t.id === parts[0]);
    const after = parts.slice(tab ? 1 : 0).join("/");
    // «connect-apps/wallet», «connect-apps/connect/wallet/card/<id>»: the Wallet by the modal's own name.
    if (head === "connect-apps" && (!tab || tab.id === "connect")) {
      const [view, ...to] = parts.slice(tab ? 1 : 0);
      const wallet = walletTarget(to);
      if (view === WALLET_VIEW && (!to.length || wallet)) return { ...LEGACY.connect, ...(wallet ? { wallet } : {}) };
    }
    if (tab) {
      const route: SettingsRoute = { section: head, tab: tab.id };
      if (!after) return route;
      const view = def.views.find((v) => v.id === after);
      if (view) return { ...route, subView: view.id };
      if (head === "providers" && tab.id === "account") return { ...route, account: after };
      if (head === "connect-apps" && tab.id !== "connect") return { ...route, tab: appTab(after), appPath: after };
      return { ...route, row: after };
    }
    const view = def.views.find((v) => v.id === rest);
    if (view) return { section: head, ...(view.tab ? { tab: view.tab } : {}), subView: view.id };
    // «providers/claude:work»: the account, as the island's «Apri» says it.
    if (head === "providers") return { ...base, account: rest };
    // A row by its name, on the tab it is in.
    const own = ROW_TABS[rest];
    return own?.section === head ? { ...own, row: rest } : { ...base, row: rest };
  }
  // An old page takes nothing after its name («styles/claude:work» is Stili).
  return base;
}

/** The address of a place of the modal, for `navigate` and for what a host is asked to open. */
export function routeAddress(route: SettingsRoute): string {
  if (isWalletRoute(route)) return walletAt(route.wallet);
  if (route.section === "providers" && route.account) return `providers/account/${route.account}`;
  if (route.section === "connect-apps" && route.appPath !== undefined && route.tab !== "connect") return `connect-apps/${route.tab ?? "app"}${route.appPath ? `/${route.appPath}` : ""}`;
  const tail = route.subView ?? route.row;
  return [route.section, ...(route.tab ? [route.tab] : []), ...(tail ? [tail] : [])].join("/");
}

/**
 * «providers/claude:work»: a section and, for Providers, the account to show — what the island's
 * «Apri» on an account asks (docs/notch.md). One string, so it travels as the shell's `section`.
 * The address alone, as it was said: `settingsRoute` says where the modal shows it.
 */
export function settingsTarget(raw: string | undefined): { section?: SettingsSection; account?: string; appPath?: string } {
  if (!raw) return {};
  const [id, ...rest] = raw.split("/");
  const section = isAddress(id) ? id : undefined;
  const account = rest.join("/");
  // «apps/detail/video-editor», «apps/updates»: a page of the App section, said the same way.
  return { ...(section ? { section } : {}), ...(section === "providers" && account ? { account } : {}), ...(section === "apps" && account ? { appPath: account } : {}) };
}
/** The page of the App section each of its search rows opens on (the row's `data-setting` lives there). */
export const APP_ROW_PATHS: Readonly<Record<string, string>> = {
  "apps-store": "",
  "apps-mine": "mine",
  "apps-folder": "mine",
  "apps-built": "mine",
  "apps-updates": "updates",
  "apps-included": "included",
  "app-plan": "included",
};
/** Settings › App at one of its pages: `detail/<id>`, `updates`, `mine`, `included`, `creativity`, `development`. */
export const appsAt = (path: string) => `apps/${path}`;
/** Settings › Providers at an account. */
export const providersAt = (account: string) => `providers/${account}`;
/** The Wallet, a view of «Connect e App»: on its cards, on one of them, or on a service of its catalog. */
export const walletAt = (to?: WalletTarget) => (to?.connectionId ? `connect/card/${to.connectionId}` : to?.catalogId ? `connect/catalog/${to.catalogId}` : "connect");
/** The whole address of an opening said in parts (App.tsx's `initialSection`, `initialAccount`, `initialAppPath`). */
export const addressOf = (section: SettingsSection, account?: string, appPath?: string) =>
  section === "providers" && account ? providersAt(account) : section === "apps" && appPath ? appsAt(appPath) : section;

/* ── Search ──────────────────────────────────────────────────────────────────────────────── */

/** Where a search result goes: the modal's section, the tab the row is in, the inner view if it is in one. */
export interface SearchPlace {
  section: ModalSection;
  tab?: string;
  subView?: string;
}
export interface SearchEntry {
  /** The old page the row belongs to: the panel that draws it. */
  section: SettingsSection;
  /** The row's `data-setting`, where Settings scrolls. */
  id: string;
  title: string;
  /** What someone would type for it, in English and in Italian. */
  words: string;
  /** Where the modal shows the row. */
  at: SearchPlace;
}

/** The rows that are not on their page's first tab. */
const ROW_TABS: Readonly<Record<string, SearchPlace>> = {
  // Aspetto › Interfaccia.
  "interface-language": { section: "appearance", tab: "interfaccia" },
  font: { section: "appearance", tab: "interfaccia" },
  "timeline-icons": { section: "appearance", tab: "interfaccia" },
  "canvas-toolbar": { section: "appearance", tab: "interfaccia" },
  "glass-sidebar": { section: "appearance", tab: "interfaccia" },
  "glass-center": { section: "appearance", tab: "interfaccia" },
  "glass-panels": { section: "appearance", tab: "interfaccia" },
  "glass-menus": { section: "appearance", tab: "interfaccia" },
  // They are about the chats, not about the look: Chat e memoria › Titoli e trascrizione.
  "auto-titles": { section: "history", tab: "titoli" },
  "title-writer": { section: "history", tab: "titoli" },
  "transcript-view": { section: "history", tab: "titoli" },
  // Voce.
  "dictation-engine": { section: "voice", tab: "dettatura" },
  "dictation-account": { section: "voice", tab: "dettatura" },
  "dictation-language": { section: "voice", tab: "dettatura" },
  "dictation-cleanup": { section: "voice", tab: "dettatura" },
  "dictation-level": { section: "voice", tab: "dettatura" },
  "dictation-after-send": { section: "voice", tab: "dettatura" },
  pill: { section: "voice", tab: "pill" },
  shortcuts: { section: "voice", tab: "pill" },
  // Bot: the light is the Bots', whatever the style.
  "bot-light": { section: "bots" },
  // Gesti e Panoramica: the three gestures on Gesti, the Panoramica's quality on its own tab.
  "double-command": { section: "moveset", tab: "gesti" },
  "moveset-walk": { section: "moveset", tab: "gesti" },
  "panoramica-spaces": { section: "moveset", tab: "gesti" },
  "panoramica-quality": { section: "moveset", tab: "panoramica" },
  "panoramica-live": { section: "moveset", tab: "panoramica" },
  "panoramica-rate": { section: "moveset", tab: "panoramica" },
  "panoramica-budget": { section: "moveset", tab: "panoramica" },
  // Notifiche.
  "notifications-threshold": { section: "notifications", tab: "limiti" },
  "notifications-limit-reset": { section: "notifications", tab: "limiti" },
  "notifications-muted": { section: "notifications", tab: "limiti" },
  "notifications-duration": { section: "notifications", tab: "quiete" },
  "notifications-dnd": { section: "notifications", tab: "quiete" },
  "notifications-dnd-pass": { section: "notifications", tab: "quiete" },
  // Orchestra.
  "orchestra-budget": { section: "orchestra", tab: "lavoro" },
  "orchestra-answers": { section: "orchestra", tab: "lavoro" },
  "orchestra-answers-per-turn": { section: "orchestra", tab: "lavoro" },
  "orchestra-deliver": { section: "orchestra", tab: "lavoro" },
  "orchestra-shown": { section: "orchestra", tab: "lavoro" },
  "orchestra-resume": { section: "orchestra", tab: "lavoro" },
  "orchestra-stall": { section: "orchestra", tab: "lavoro" },
  "orchestra-fork-chats": { section: "orchestra", tab: "lavoro" },
  "orchestra-wakes": { section: "orchestra", tab: "grandezza" },
  "orchestra-accounts": { section: "orchestra", tab: "account" },
  // Provider e modelli.
  "provider-versions": { section: "providers", tab: "versioni" },
  // Computer e dispositivi.
  "computer-detail": { section: "computer", tab: "altri-computer" },
};

/** Where the modal shows a row of an old page: its own tab, else the page's place. */
export function searchPlace(section: SettingsSection, id: string): SearchPlace {
  const own = ROW_TABS[id];
  if (own) return own;
  // A row of App is on the page of App it lives on.
  if (section === "apps") return { section: "connect-apps", tab: appTab(APP_ROW_PATHS[id] ?? "") };
  // A row of Connect is in the list of services, on the tab the Wallet is entered from.
  if (section === "connect") return { section: "connect-apps", tab: "connect" };
  const { section: at, tab, subView } = LEGACY[section];
  return { section: at, ...(tab ? { tab } : {}), ...(subView ? { subView } : {}) };
}

/**
 * «Benvenuto» as the search finds it: not a row of a page but the welcome itself. Settings closes
 * and opens it (Settings.tsx `openHit`), as its sidebar's button does; where nobody can show a
 * welcome, the result goes to Provider › Account like any other.
 */
export const WELCOME_ROW = "reopen-onboarding";

/** A row as data: its title is the catalog's `key`, read when it is shown. */
type RawRow = Omit<SearchEntry, "at" | "title"> & { key: string };
const ROWS: RawRow[] = [
  { section: "moveset", id: "panoramica-quality", key: "settings.search.panoramica-quality", words: "panoramica quality graphics preset still light balanced fluid max performance frames per second fps smooth live alive side chats cost cpu processor qualità grafica prestazioni fluidità fotogrammi vive schede costo processore" },
  { section: "moveset", id: "panoramica-live", key: "settings.search.panoramica-live", words: "chats alive at once panoramica how many tabs chats alive live followed side quante schede chat vive seguite insieme reggere" },
  { section: "moveset", id: "panoramica-rate", key: "settings.search.panoramica-rate", words: "redraws a second each panoramica frames per second fps rate smooth redraw fotogrammi al secondo fluidità ridisegno ogni chat" },
  { section: "moveset", id: "panoramica-budget", key: "settings.search.panoramica-budget", words: "redraws a second in all panoramica budget ceiling total cost limit cpu tetto totale costo limite processore" },
  { section: "connect", id: "wallet-cards", key: "settings.search.wallet-cards", words: "wallet mcp services servers sign in login accessi servizi connettori carte cards" },
  { section: "apps", id: "apps-included", key: "settings.search.apps-included", words: "everything that comes with cadrega canvas pages browser terminal media memory styles visuals pull requests voice bots widget included incluso incluse app integrate" },
  { section: "apps", id: "app-plan", key: "settings.search.app-plan", words: "turn plan steps task list todo checklist activity panel agent piano di turno passi elenco attività riepilogo agente" },
  { section: "apps", id: "apps-mine", key: "settings.search.apps-mine", words: "my apps le mie app app store plugins estensioni extensions installate installed abilita disabilita enable disable disinstalla uninstall remove rimuovi" },
  { section: "apps", id: "apps-updates", key: "settings.search.apps-updates", words: "updates aggiornamenti aggiorna update all aggiorna tutto versioni versions novità changelog rollback ripristina" },
  { section: "apps", id: "apps-folder", key: "settings.search.apps-folder", words: "install from folder installa da cartella pacchetto package plugin.json manifest mcp.json skill locale local git" },
  { section: "apps", id: "apps-built", key: "settings.search.apps-built", words: "built apps agent made create crea nuova app con agente sperimentale experimental publish pubblica approva rollback versioni builder" },
  { section: "appearance", id: "theme", key: "settings.search.theme", words: "appearance theme light dark system auto tema chiaro scuro aspetto" },
  { section: "appearance", id: "preset", key: "settings.search.preset", words: "theme preset colours colors palette tema colori codex linear catppuccin nord" },
  { section: "appearance", id: "accent", key: "settings.search.accent", words: "accent colour color blue purple accento colore" },
  { section: "appearance", id: "interface-language", key: "settings.search.interface-language", words: "lingua language locale italiano english" },
  { section: "appearance", id: "font", key: "settings.search.font", words: "inter sf pro system typeface carattere tipografia" },
  { section: "appearance", id: "dark-theme", key: "settings.search.dark-theme", words: "dark theme preset colours colors palette tema scuro colori codex linear catppuccin nord" },
  { section: "appearance", id: "dark-accent", key: "settings.search.dark-accent", words: "dark accent colour color tema scuro accento colore" },
  { section: "appearance", id: "dark-surface", key: "settings.search.dark-surface", words: "dark background colour surface tema scuro sfondo" },
  { section: "appearance", id: "dark-ink", key: "settings.search.dark-ink", words: "dark foreground colour ink text tema scuro testo" },
  { section: "appearance", id: "dark-contrast", key: "settings.search.dark-contrast", words: "dark contrast tema scuro contrasto" },
  { section: "appearance", id: "light-theme", key: "settings.search.light-theme", words: "light theme preset colours colors palette tema chiaro colori" },
  { section: "appearance", id: "light-accent", key: "settings.search.light-accent", words: "light accent colour color tema chiaro accento colore" },
  { section: "appearance", id: "light-surface", key: "settings.search.light-surface", words: "light background colour surface tema chiaro sfondo" },
  { section: "appearance", id: "light-ink", key: "settings.search.light-ink", words: "light foreground colour ink text tema chiaro testo" },
  { section: "appearance", id: "light-contrast", key: "settings.search.light-contrast", words: "light contrast tema chiaro contrasto" },
  { section: "appearance", id: "timeline-icons", key: "settings.search.timeline-icons", words: "timeline icons glyph activity icone timeline" },
  { section: "appearance", id: "auto-titles", key: "settings.search.auto-titles", words: "automatic titles titolo titoli chat nome automatico rigenera title name" },
  { section: "appearance", id: "title-writer", key: "settings.search.title-writer", words: "titles by titolo titoli modello provider account chi scrive haiku codex grok title model" },
  { section: "appearance", id: "transcript-view", key: "settings.search.transcript-view", words: "transcript view compact reasoning detailed compatta ragionamento dettagliata vista trascrizione verbose" },
  { section: "appearance", id: "canvas-toolbar", key: "settings.search.canvas-toolbar", words: "canvas toolbar fancy simple barra canvas" },
  { section: "appearance", id: "glass-sidebar", key: "settings.search.glass-sidebar", words: "blurred sidebar glass blur translucent vetro sfocato barra laterale" },
  { section: "appearance", id: "glass-center", key: "settings.search.glass-center", words: "blurred conversation glass blur translucent vetro sfocato chat" },
  { section: "appearance", id: "glass-panels", key: "settings.search.glass-panels", words: "blurred workspace panels glass blur translucent vetro sfocato pannelli" },
  { section: "appearance", id: "glass-menus", key: "settings.search.glass-menus", words: "blurred menus and dialogs glass blur menu popover tooltip dialog vetro sfocato menu finestre" },
  { section: "styles", id: "styles", key: "settings.search.styles", words: "style styles skin look custom certified certificato tema temi flat fumé fume materiali famiglie" },
  { section: "styles", id: "bot-light", key: "settings.search.bot-light", words: "bot light luce alone ambient glow sfumatura" },
  { section: "styles", id: "style-history", key: "settings.search.style-history", words: "history versions restore cronologia ripristina versione stile" },
  { section: "providers", id: "providers", key: "settings.search.providers", words: "providers and accounts codex claude grok meta antigravity opencode mistral vibe account sign in login order colour color ordine colore accedi" },
  { section: "providers", id: "add-account", key: "settings.search.add-account", words: "add an account codex claude api key new account aggiungi" },
  { section: "providers", id: "antigravity", key: "settings.search.antigravity", words: "google gemini install sign in" },
  { section: "providers", id: "subagent-colours", key: "settings.search.subagent-colours", words: "sub-agents in their account's colour subagent subagents sub-agents subagenti colour color colore sfumature shades tint marks segni" },
  { section: "providers", id: "provider-versions", key: "settings.search.provider-versions", words: "versions updates provider aggiornamenti CLI" },
  { section: "providers", id: WELCOME_ROW, key: "settings.search.reopen-onboarding", words: "benvenuto welcome onboarding primo avvio first run configurazione iniziale initial setup guida guide setup get started ricomincia riapri reopen" },
  { section: "models", id: "default-model", key: "settings.search.default-model", words: "default model new chat model effort predefinito modello nuova chat" },
  { section: "models", id: "loadout", key: "settings.search.loadout", words: "slots shortcuts models effort speed fast option scorciatoie modelli" },
  { section: "moveset", id: "double-command", key: "settings.search.double-command", words: "command twice moveset gesture gesti panoramica doppio command cmd mission control expose finestre trackpad swipe" },
  { section: "moveset", id: "moveset-walk", key: "settings.search.moveset-walk", words: "two fingers sideways moveset swipe scorri due dita sidebar activity attività projects progetti chat ordine order walk completate inattivo" },
  { section: "moveset", id: "panoramica-spaces", key: "settings.search.panoramica-spaces", words: "up and down in the panoramica moveset panoramica spaces spazi nuova chat new chat più plus su giù up down bozze drafts" },
  { section: "notifications", id: "notifications-enabled", key: "settings.search.notifications-enabled", words: "notifications notification island notch capsule banner alerts show hide off notifiche notifica capsula isola avvisi mostra nascondi spegni" },
  // The categories say their own titles (notificationRows.ts), in the language of the moment.
  ...CATEGORY_ROWS.map((c) => ({ section: "notifications" as const, id: categoryRowId(c.id), key: "", get title() { return c.title; }, words: `notifications notifiche category categoria ${c.words}` })),
  { section: "notifications", id: "notifications-iphone", key: "settings.search.notifications-iphone", words: "mobile push notifications phone APNs avvisi telefono notifiche iOS domande approvazioni risposte chiamate errori" },
  { section: "notifications", id: "notifications-orchestra-finished", key: "settings.search.notifications-orchestra-finished", words: "notifications notifiche orchestra started chats finished each summary end tree chat avviate finite ognuna riepilogo lavoro finito albero rumore" },
  { section: "notifications", id: "notifications-threshold", key: "settings.search.notifications-threshold", words: "notifications notifiche limits usage threshold percent near warning limiti utilizzo soglia percentuale preavviso vicino" },
  { section: "notifications", id: "notifications-limit-reset", key: "settings.search.notifications-limit-reset", words: "notifications notifiche limits reset refilled back limiti azzera azzerato torna reset" },
  { section: "notifications", id: "notifications-muted", key: "settings.search.notifications-muted", words: "notifications notifiche limits mute silence unmute account window reset limiti silenzia silenziato riattiva account finestra" },
  { section: "notifications", id: "notifications-duration", key: "settings.search.notifications-duration", words: "notifications notifiche duration time short normal long how long stay durata tempo breve normale lunga quanto restano" },
  { section: "notifications", id: "notifications-dnd", key: "settings.search.notifications-dnd", words: "notifications notifiche do not disturb dnd quiet focus silence hour morning non disturbare silenzio un'ora domattina" },
  { section: "notifications", id: "notifications-dnd-pass", key: "settings.search.notifications-dnd-pass", words: "notifications notifiche do not disturb blocking questions approvals budget pass non disturbare domande approvazioni budget bloccanti lascia passare segno" },
  { section: "voice", id: "voice-engine", key: "settings.search.voice-engine", words: "voice engine realtime engine codex grok gemini modalità voce motore chi parla" },
  { section: "voice", id: "voice", key: "settings.search.voice", words: "voice realtime speech talk voce timbro" },
  { section: "voice", id: "language", key: "settings.search.language", words: "voice language italian english lingua" },
  { section: "voice", id: "style", key: "settings.search.style", words: "voice style concise warm professional stile" },
  { section: "voice", id: "personality", key: "settings.search.personality", words: "personality instructions prompt personalità istruzioni" },
  { section: "voice", id: "effort-notice", key: "settings.search.effort-notice", words: "suggest immediato effort fast voice sforzo" },
  { section: "voice", id: "dictation-engine", key: "settings.search.dictation-engine", words: "dictation engine transcribe speech to text whisper grok codex apple local dettatura trascrive trascrizione motore microfono" },
  { section: "voice", id: "dictation-account", key: "settings.search.dictation-account", words: "dictation account dettatura account" },
  { section: "voice", id: "dictation-language", key: "settings.search.dictation-language", words: "dictation language italian english dettatura lingua" },
  { section: "voice", id: "dictation-cleanup", key: "settings.search.dictation-cleanup", words: "dictation cleanup clean filler words rewrite dettatura pulizia pulisce riscrive intercalari" },
  { section: "voice", id: "dictation-level", key: "settings.search.dictation-level", words: "dictation cleanup level light strong dettatura livello pulizia leggera forte" },
  { section: "voice", id: "dictation-after-send", key: "settings.search.dictation-after-send", words: "dictation enter send review after dettatura invio manda rivedi dopo" },
  { section: "voice", id: "pill", key: "settings.search.pill", words: "pill overlay floating bar pillola" },
  { section: "voice", id: "shortcuts", key: "settings.search.shortcuts", words: "pill and voice shortcuts shortcut keyboard scorciatoia tasti" },
  { section: "computer", id: "computer-reachable", key: "settings.search.computer-reachable", words: "computer computers reachable remote access other computers window closed keep running raggiungibile accesso remoto altri computer finestra chiusa resta acceso" },
  { section: "computer", id: "computer-state", key: "settings.search.computer-state", words: "computer status state ready connecting stato pronto si collega errore error" },
  { section: "computer", id: "computer-while-open", key: "settings.search.computer-while-open", words: "computer close quit hide minimize window reachable chiudi esci nascondi riduci finestra raggiungibile" },
  { section: "computer", id: "computer-name", key: "settings.search.computer-name", words: "computer name this mac rename nome rinomina questo mac" },
  { section: "computer", id: "computer-visitors", key: "settings.search.computer-visitors", words: "computer pair code who can come in visitors guests remove abbina abbinare abbinamento codice chi può entrare ospiti rimuovi" },
  { section: "computer", id: "computer-detail", key: "settings.search.computer-detail", words: "computer computers other open add forget rename check altri computer apri aggiungi dimentica rinomina controlla riprova" },
  { section: "computer", id: "computer-bridge", key: "settings.search.computer-bridge", words: "computer bridge address url wss other network own self-hosted ponte indirizzo altra rete proprio avanzate advanced" },
  { section: "computer", id: "computer-bridge-default", key: "settings.search.computer-bridge-default", words: "computer bridge default public cadrega europe eu log account encrypted open source restore ponte predefinito pubblico europa cifrato codice aperto ripristina avanzate advanced" },
  { section: "device", id: "device-enabled", key: "settings.search.device-enabled", words: "dispositivo simulatore ios iphone xcode usb deploy agent-device mcp device simulator scheda tab attiva enable" },
  { section: "device", id: "device-agents", key: "settings.search.device-agents", words: "dispositivo simulatore ios iphone xcode usb deploy agent-device mcp cadrega_devices agenti agents accesso screenshot" },
  { section: "device", id: "device-connected", key: "settings.search.device-connected", words: "dispositivo dispositivi collegati connected devices iphone usb simulatore simulator ios avviato booted cavo cable questo mac" },
  { section: "device", id: "device-tools", key: "settings.search.device-tools", words: "dispositivo simulatore ios iphone xcode usb deploy agent-device mcp expo-device-hub simctl devicectl installa ripara strumenti tools repair versione" },
  { section: "orchestra", id: "orchestra-deliver", key: "settings.search.orchestra-deliver", words: "orchestra consegna risposte deliver delivery answers" },
  { section: "orchestra", id: "orchestra-on", key: "settings.search.orchestra-on", words: "orchestra agents start chats avviare chat agenti subagenti delegate delega multi provider" },
  { section: "orchestra", id: "orchestra-shown", key: "settings.search.orchestra-shown", words: "orchestra sidebar started chats shown mostra" },
  { section: "orchestra", id: "orchestra-resume", key: "settings.search.orchestra-resume", words: "orchestra resume restart riavvio riprendi" },
  { section: "orchestra", id: "orchestra-size", key: "settings.search.orchestra-size", words: "orchestra tree size preset light recommended large max unlimited no limits infinite big graphics limits cost subscriptions albero grandezza misura leggero consigliato grande massimo senza limiti illimitato infinito nessun tetto risonanza limiti costo abbonamenti" },
  { section: "orchestra", id: "orchestra-parallel", key: "settings.search.orchestra-parallel", words: "orchestra parallel concurrency limit parallelo limiti coda queue" },
  { section: "orchestra", id: "orchestra-depth", key: "settings.search.orchestra-depth", words: "orchestra depth levels tree profondità livelli albero" },
  { section: "orchestra", id: "orchestra-total", key: "settings.search.orchestra-total", words: "orchestra total limit allow more full tree totale limiti concedi altre albero pieno" },
  { section: "orchestra", id: "orchestra-wakes", key: "settings.search.orchestra-wakes", words: "orchestra wakes wake risvegli" },
  { section: "orchestra", id: "orchestra-budget", key: "settings.search.orchestra-budget", words: "orchestra budget cost money dollars euro spend spending limit tokens costo soldi dollari spesa limite token" },
  { section: "orchestra", id: "orchestra-fork-chats", key: "settings.search.orchestra-fork-chats", words: "orchestra fork copy leave started chats copia lascia chat avviate originale" },
  { section: "orchestra", id: "orchestra-stall", key: "settings.search.orchestra-stall", words: "orchestra stall stalled stuck idle warning minutes ferma bloccata avviso minuti passo" },
  { section: "orchestra", id: "orchestra-answers", key: "settings.search.orchestra-answers", words: "orchestra questions answers domande risposte risponde agente" },
  { section: "orchestra", id: "orchestra-answers-per-turn", key: "settings.search.orchestra-answers-per-turn", words: "orchestra questions answers budget domande risposte turno" },
  { section: "orchestra", id: "orchestra-accounts", key: "settings.search.orchestra-accounts", words: "orchestra accounts account spread rotation starter subscription api key billing pay per use rotazione chi avvia abbonamento chiave api consumo pagare claude codex" },
  { section: "bots", id: "chat-messages", key: "settings.search.chat-messages", words: "chats can message bots messages mcp scrivere" },
  { section: "bots", id: "bot-color", key: "settings.search.bot-color", words: "bot color bubble colour colore bolla" },
  { section: "deleted-bots", id: "deleted-bots", key: "settings.search.deleted-bots", words: "deleted bots restore trash ripristina eliminati" },
  { section: "history", id: "history-on", key: "settings.search.history-on", words: "history cadrega history cli registro cronologia memory memoria chats quante chat off spegni mosaic treemap mappa disk disco spazio" },
  { section: "history", id: "history-vector", key: "settings.search.history-vector", words: "vector vettori semantic embedding significato meaning model modello bekko granite apple e5 download index indice benchmark requirements requisiti windows linux" },
  { section: "history", id: "across-chats", key: "settings.search.across-chats", words: "agents can read your other chats history cli search read other chats cronologia leggere altre chat ricerca agenti" },
  { section: "history", id: "mask-secrets", key: "settings.search.mask-secrets", words: "hide secrets from agents secrets keys tokens passwords mask redact segreti chiavi password nascondere mascherare" },
  { section: "history", id: "across-chats", key: "settings.search.attach-chat", words: "attach a chat to a message attach drag chat message allega allegare trascina messaggio sidebar" },
  { section: "archived-chats", id: "archived-chats", key: "settings.search.archived-chats", words: "archived chats archive archived restore unarchive archivio archiviate archiviata ripristina chat" },
  { section: "import", id: "import", key: "settings.search.import", words: "import importa importare codex chatgpt thread chat app cli fork" },
  { section: "import", id: "import-link", key: "settings.search.import-link", words: "import importa codex chatgpt thread link id codex://threads incolla paste" },
];

/**
 * What the sidebar's search finds: every row of every page, by its title and
 * the words someone would type for it (English and Italian). `id` is the row's
 * data-setting, where Settings scrolls; `at` the section, the tab and the inner
 * view the modal shows it in.
 */
export const SEARCH: SearchEntry[] = ROWS.map((row) => {
  // A category reads its title from its own row (a getter: spreading it would freeze it).
  const own = Object.getOwnPropertyDescriptor(row, "title");
  const entry = { section: row.section, id: row.id, words: row.words, at: searchPlace(row.section, row.id) };
  return own ? (Object.defineProperty(entry, "title", { ...own, enumerable: true }) as SearchEntry) : said(entry, "title", row.key);
});

/** A search result: a row, or a place of the modal found by its own name. */
export interface SearchHit {
  kind: "section" | "tab" | "view" | "row";
  title: string;
  /** Under the title: where it goes («Orchestra › Mentre lavorano»). */
  where: string;
  at: SearchPlace;
  /** The row to scroll to and light (`data-setting`). */
  row?: string;
  /** The page of App the row lives on. */
  appPath?: string;
}

/** Lower case, without accents: «qualita» finds «Qualità». */
export const fold = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

const whereOf = (at: SearchPlace) => {
  const def = modalSection(at.section);
  const inner = at.subView ? def.views.find((v) => v.id === at.subView)?.label : def.tabs.find((t) => t.id === at.tab)?.label;
  return inner ? `${def.label} › ${inner}` : def.label;
};

interface Indexed {
  hit: SearchHit;
  /** The title, folded: a word that begins it counts most. */
  ft: string;
  /** Its words and where it is, folded. */
  fw: string;
}
/** The index in the language of the moment: built again when the language changes. */
let built: { locale: string; index: Indexed[] } | undefined;
const indexed = () => {
  const locale = getLocale();
  if (built?.locale !== locale) built = { locale, index: buildIndex() };
  return built.index;
};
const buildIndex = (): Indexed[] => {
  const hits: (SearchHit & { words: string })[] = [];
  for (const def of MODAL_SECTIONS) {
    const first = firstTab(def.id);
    hits.push({ kind: "section", title: def.label, where: t("settings.search.sectionKind"), at: { section: def.id, ...(first ? { tab: first } : {}) }, words: def.words });
    for (const tab of def.tabs) hits.push({ kind: "tab", title: tab.label, where: def.label, at: { section: def.id, tab: tab.id }, words: tab.words });
    for (const view of def.views) hits.push({ kind: "view", title: view.label, where: def.label, at: { section: def.id, ...(view.tab ? { tab: view.tab } : {}), subView: view.id }, words: view.words });
  }
  for (const entry of SEARCH) {
    const appPath = entry.section === "apps" ? APP_ROW_PATHS[entry.id] : undefined;
    hits.push({ kind: "row", title: entry.title, where: entry.id === WELCOME_ROW ? t("settings.search.opensWelcome") : whereOf(entry.at), at: entry.at, row: entry.id, ...(appPath !== undefined ? { appPath } : {}), words: entry.words });
  }
  return hits.map(({ words, ...hit }) => ({ hit, ft: fold(hit.title), fw: fold(`${words} ${hit.where}`) }));
};

/**
 * What a search finds, best first: every word must be in the title, the words or the place. A word
 * that begins the title counts most, then one that begins a word of it, then one inside it, then one
 * only among the words; a section by its own name comes before its rows.
 */
export function searchSettings(query: string, limit = 30): SearchHit[] {
  const tokens = fold(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const whole = tokens.join(" ");
  const scored: { entry: Indexed; score: number; order: number }[] = [];
  indexed().forEach((entry, order) => {
    if (entry.hit.row === "notifications-iphone" && typeof window !== "undefined" && !mobileOwner()) return;
    let score = 0;
    for (const token of tokens) {
      const at = entry.ft.indexOf(token);
      if (at === 0) score += 12;
      else if (at > 0) score += entry.ft[at - 1] === " " ? 9 : 6;
      else if (entry.fw.includes(token)) score += 2;
      else return;
    }
    if (entry.ft === whole) score += 10;
    if (entry.hit.kind === "section") score += 3;
    else if (entry.hit.kind === "row") score += 1;
    scored.push({ entry, score, order });
  });
  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (const { entry } of scored) {
    // One result for one place: a row said twice (two titles of one row) keeps both titles.
    const { hit } = entry;
    const key = `${hit.at.section}|${entry.ft}|${hit.kind === "row" ? hit.row : hit.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

/* ── The section Settings was left on ────────────────────────────────────────────────────── */

/**
 * The section Settings last showed, written by its own page (localStorage: the native shell ends
 * Settings' page 5 minutes after it is dismissed, docs/shell.md «Pages at rest»), read when an
 * opening names no section: Settings opens anew on the section it was left on. An opening that
 * names one (a deep link, `--open settings/<section>`) wins.
 *
 * Never the Wallet's view: that is asked for by name («connect»), each time. A «connect» kept by an
 * earlier build, or asked to be kept, opens the modal on «Connect e App», at its Connect tab.
 */
const LAST_SECTION = "cadrega.settings.section";
type SectionStore = Pick<Storage, "getItem" | "setItem">;
const sectionStore = (): SectionStore | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};
export function keptSection(store: SectionStore | undefined = sectionStore()): SettingsSection | undefined {
  try {
    const kept = settingsTarget(store?.getItem(LAST_SECTION) ?? undefined).section;
    return kept === "connect" ? "connect-apps" : kept;
  } catch {
    return undefined;
  }
}
export function keepSection(section: SettingsSection, store: SectionStore | undefined = sectionStore()) {
  try {
    store?.setItem(LAST_SECTION, section === "connect" ? "connect-apps" : section);
  } catch {
    // Kept nowhere: the next opening anew shows Aspetto.
  }
}
/** What an opening shows: the section it names, else the one Settings was left on. */
export const openingSection = (named: string | undefined, kept: SettingsSection | undefined) => (named ? named : kept);
