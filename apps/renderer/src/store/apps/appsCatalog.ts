import { t } from "../../i18n";
import { WALLET_CATALOG, type AppEntry, type AppPreview, type AppServerFact, type AppStoreCategory, type AppStoreChangelogEntry, type AppStoreMedia, type AppTool, type AppViewTarget, type AppWalletCardRef, type WalletCatalogEntry } from "@cadrega/contracts";
import botsIcon from "./icons/bots.png";
import browserIcon from "./icons/browser.png";
import canvasIcon from "./icons/canvas.png";
import mediaIcon from "./icons/media.png";
import memoryIcon from "./icons/memory.png";
import pagesIcon from "./icons/pages.png";
import planIcon from "./icons/plan.png";
import pullRequestsIcon from "./icons/pull-requests.png";
import stylesIcon from "./icons/styles.png";
import terminalIcon from "./icons/terminal.png";
import visualIcon from "./icons/visual.png";
import voiceIcon from "./icons/voice.png";

/**
 * The Store's view of `apps.list`: nothing here is invented. Every app shown is an `AppEntry` the core
 * returned (Cadrega's own included apps, the installed packages, the apps an agent built); what an
 * included app says in Italian, its colour and its glyph are Cadrega's words for its own apps, and an
 * installed package speaks through its manifest (`entry.store`). The only editorial pieces are the
 * stories about how apps work, and they say so.
 */

/** The browsing categories: the manifest's four, plus the ones the Store may show later. */
export type StoreCategory = AppStoreCategory | "data" | "communication";
export const CATEGORY_LABELS: Readonly<Record<StoreCategory, string>> = {
  get creativity() { return t("chat.shared.creativity"); },
  get development() { return t("chat.shared.development"); },
  get productivity() { return t("chat.shared.productivity"); },
  get utilities() { return t("chat.store.appsCatalog.utilities"); },
  get data() { return t("chat.store.appsCatalog.data"); },
  get communication() { return t("chat.store.appsCatalog.communication"); },
};
/** The glyph each category shows in the metadata strip and the rail. */
export const CATEGORY_ICONS: Readonly<Record<StoreCategory, string>> = {
  creativity: "brush",
  development: "code",
  productivity: "list",
  utilities: "customize",
  data: "layers",
  communication: "chatBubble",
};
export const categoryLabel = (category: StoreCategory | undefined) => (category ? CATEGORY_LABELS[category] : t("chat.shared.moreLabel"));
/** A publisher's own category (a Codex plugin says «Productivity», «Design»…) as one of the Store's, or none. */
const CATEGORY_WORDS: Readonly<Record<string, StoreCategory>> = {
  creativity: "creativity", creative: "creativity", design: "creativity", media: "creativity", video: "creativity", creatività: "creativity",
  development: "development", developer: "development", "developer tools": "development", coding: "development", code: "development", sviluppo: "development",
  productivity: "productivity", produttività: "productivity",
  utilities: "utilities", utility: "utilities", tools: "utilities", utilità: "utilities",
  data: "data", analytics: "data", dati: "data",
  communication: "communication", social: "communication", comunicazione: "communication",
};
export const toStoreCategory = (category: string | undefined): StoreCategory | undefined => (category ? CATEGORY_WORDS[category.trim().toLowerCase()] : undefined);

/**
 * Cadrega's own apps as the Store presents them. `visual` is the Widget, the Wallet is Connect itself.
 * `art` is the app's icon in the «C+B+E» material (chrome, RGB fringes and a dithered fade toward the
 * bottom) of the Pixel set the owner chose: rendered once from its WebGL shader to a 256 px PNG that
 * carries its own dark squircle, so a grid of icons costs no live GPU context. `icon` stays the glyph
 * drawn on `color` if the picture cannot load.
 */
type IncludedFace = { name: string; tagline: string; color: string; icon: string; art: string; category: StoreCategory; surfaces: string };
export const INCLUDED_FACES: Readonly<Record<string, IncludedFace>> = {
  canvas: { name: "Canvas", get tagline() { return t("chat.store.appsCatalog.designBoardsWithHTMLArtboards"); }, color: "#ff8a2a", icon: "codexCanvas", art: canvasIcon, category: "creativity", get surfaces() { return t("chat.store.appsCatalog.canvasTab"); } },
  pages: { get name() { return t("chat.store.appsCatalog.pages"); }, get tagline() { return t("chat.store.appsCatalog.blockDocumentsBesideChats"); }, color: "#66779a", icon: "codexPage", art: pagesIcon, category: "productivity", get surfaces() { return t("chat.store.appsCatalog.pageTab"); } },
  browser: { name: "Browser", get tagline() { return t("chat.store.appsCatalog.theBuiltInBrowserSharedWithAgents"); }, color: "#2f86ee", icon: "codexGlobe", art: browserIcon, category: "development", get surfaces() { return t("chat.store.appsCatalog.browserTab"); } },
  terminal: { get name() { return t("chat.store.appsCatalog.terminal"); }, get tagline() { return t("chat.store.appsCatalog.serversAndWatchersThatStayRunning"); }, color: "#3a3f4a", icon: "codexTerminal", art: terminalIcon, category: "development", get surfaces() { return t("chat.store.appsCatalog.terminalTab"); } },
  media: { name: "Media", get tagline() { return t("chat.store.appsCatalog.imagesAndVideosCreatedInChats"); }, color: "#f2a01c", icon: "codexPhotos", art: mediaIcon, category: "creativity", get surfaces() { return t("chat.store.appsCatalog.mediaTab"); } },
  bots: { name: "Bot", get tagline() { return t("chat.store.appsCatalog.assistantsWithTheirOwnPurpose"); }, color: "#6b58ea", icon: "codexRobot", art: botsIcon, category: "productivity", get surfaces() { return t("chat.store.appsCatalog.sidebarAndChat"); } },
  styles: { get name() { return t("chat.store.appsCatalog.styles"); }, get tagline() { return t("chat.store.appsCatalog.appMaterialsFamiliesAndShapes"); }, color: "#e8508c", icon: "stPalette", art: stylesIcon, category: "creativity", get surfaces() { return t("chat.store.appsCatalog.settingsStyles"); } },
  "pull-requests": { name: "Pull request", get tagline() { return t("chat.store.appsCatalog.pRsLinkedToEachChat"); }, color: "#24a866", icon: "cxBranch", art: pullRequestsIcon, category: "development", get surfaces() { return t("chat.shared.activityPanelLabel"); } },
  voice: { get name() { return t("chat.store.appsCatalog.voice"); }, get tagline() { return t("chat.store.appsCatalog.dictationAndRealTimeVoice"); }, color: "#e5485a", icon: "stVoice", art: voiceIcon, category: "productivity", get surfaces() { return t("chat.store.appsCatalog.pillAndComposer"); } },
  plan: { get name() { return t("chat.store.appsCatalog.turnPlan"); }, get tagline() { return t("chat.store.appsCatalog.agentStepsInTheActivityPanel"); }, color: "#3399e6", icon: "list", art: planIcon, category: "productivity", get surfaces() { return t("chat.shared.activityPanelLabel"); } },
  memory: { get name() { return t("chat.store.appsCatalog.memory"); }, get tagline() { return t("chat.store.appsCatalog.chatHistoryAndSearch"); }, color: "#1fae9f", icon: "cxClock", art: memoryIcon, category: "productivity", get surfaces() { return t("chat.store.appsCatalog.inChats"); } },
  visual: { name: "Widget", get tagline() { return t("chat.store.appsCatalog.liveVisualsInReplies"); }, color: "#7fb21f", icon: "chatBubble", art: visualIcon, category: "creativity", get surfaces() { return t("chat.store.appsCatalog.repliesAndWidgetPanel"); } },
};
export const INCLUDED_ORDER = ["canvas", "pages", "browser", "terminal", "media", "bots", "styles", "pull-requests", "voice", "plan", "memory", "visual"] as const;
/** The included apps whose switch is on their row in the Store: only the turn plan (docs/piano-di-turno.md). */
export const SWITCHED_HERE: ReadonlySet<string> = new Set(["plan"]);
/** The tab type an included app opens, when it has one of the panel's. */
export const INCLUDED_TABS: Readonly<Record<string, "canvas" | "page" | "media" | "terminal" | "browser" | "widgets">> = { canvas: "canvas", pages: "page", media: "media", terminal: "terminal", browser: "browser", visual: "widgets" };

const PROVIDER_LABELS: Readonly<Record<string, string>> = { claude: "Claude", codex: "Codex", grok: "Grok", meta: "Muse Code", antigravity: "Antigravity", opencode: "OpenCode", mistral: "Mistral Vibe", demo: "Demo" };
export const providerLabel = (provider: string) => PROVIDER_LABELS[provider] ?? provider;

export type StoreMedia = AppStoreMedia & { url: string; posterUrl?: string };
export type StoreApp = {
  id: string;
  entry: AppEntry;
  tier: AppEntry["tier"];
  name: string;
  tagline: string;
  /** Markdown, already sanitised by the core for packages; plain words for the included ones. */
  description: string;
  category?: StoreCategory;
  color: string;
  /** An `Icon` name drawn on the colour, when the package has no icon of its own. */
  glyph: string;
  iconUrl?: string;
  /** The picture brings its own squircle (Cadrega's included apps): the Store draws no rim or gloss on it. */
  iconFramed?: boolean;
  author: string;
  /** The version in use, as its manifest says it, or a short hash. */
  versionLabel?: string;
  sizeBytes?: number;
  media: StoreMedia[];
  changelog: AppStoreChangelogEntry[];
  links: { repository?: string; homepage?: string; docs?: string };
  license?: string;
  platforms: string[];
  /** Where it opens, in a few words: an included app's own place, else its `OPEN_MODE` label. */
  openLabel: string;
  /** How it opens, as the core classified it. */
  openMode: OpenMode;
  /** What a package or server tab opens; the included apps open their native tab instead. */
  openTarget?: AppViewTarget;
  keywords: string[];
  /** A version is waiting for the person (an update, or an agent-made app's next). */
  waiting: boolean;
  /** It opens as a tab of the panel (an included app's tool, a package's own page, a server's page). */
  opens: boolean;
};

const https = (value: string | undefined) => (value && /^https:\/\//i.test(value) ? value : undefined);
/** A short hash or the manifest's version, for a version id of `entry.versions`. */
export function versionLabel(entry: Pick<AppEntry, "versions">, id: string | null | undefined): string | undefined {
  if (!id) return undefined;
  const found = entry.versions?.find((version) => version.id === id);
  return found?.version ?? id.slice(0, 7);
}
export type OpenMode = AppEntry["opensAs"];
/**
 * How an app opens, in the person's words: the short label of the metadata strip, the sentence of
 * «Informazioni», the line under an installed app and what the install sheet says when it is done.
 */
export const OPEN_MODE: Readonly<Record<OpenMode, { label: string; icon: string; sentence: string; row: string; done: string }>> = {
  tab: { get label() { return t("chat.store.appsCatalog.inATab"); }, icon: "codexFullView", get sentence() { return t("chat.store.appsCatalog.opensInATabBesideTheChat"); }, get row() { return t("chat.store.appsCatalog.opensInATab"); }, get done() { return t("chat.store.appsCatalog.readyOpenItNowOrFromNew"); } },
  chat: { get label() { return t("chat.store.appsCatalog.inChat"); }, icon: "chatBubble", get sentence() { return t("chat.store.appsCatalog.opensInsideTheChatWhenYouAsk"); }, get row() { return t("chat.shared.opensInChatWhenYouAskThe"); }, get done() { return t("chat.store.appsCatalog.readyAskTheAgentInAChat"); } },
  agents: { get label() { return t("chat.shared.agents"); }, icon: "codexRobot", get sentence() { return t("chat.store.appsCatalog.itHasNoPageOfItsOwn"); }, get row() { return t("chat.shared.enableForAgents"); }, get done() { return t("chat.store.appsCatalog.readyForAgentsToUseImmediately"); } },
  none: { get label() { return t("chat.store.appsCatalog.noPage"); }, icon: "minus", get sentence() { return t("chat.store.appsCatalog.itHasNoPageAndProvidesNothing"); }, get row() { return t("chat.store.appsCatalog.noPageToOpen"); }, get done() { return t("chat.store.appsCatalog.installed"); } },
};
/** How an app opens: the core says it; an entry from before `opensAs` existed reads as its tab or as agents'. */
export const openModeOf = (entry: Pick<AppEntry, "opensAs" | "surfaces" | "agent">): OpenMode =>
  entry.opensAs ?? (entry.surfaces.tab ? "tab" : entry.surfaces.chat ? "chat" : entry.agent.toolCount || entry.agent.mcp || entry.agent.skills?.length ? "agents" : "none");
/** What a tab of a package opens: the core's target, else its own page when it declares one. */
export const openTargetOf = (entry: AppEntry): AppViewTarget | undefined =>
  entry.openTarget ?? (entry.tier !== "certified" && entry.surfaces.tab ? { kind: "package", appId: entry.id } : undefined);

/** One app as the Store shows it. `asset` turns a `/app-store/…` path into a URL the page may load. */
export function toStoreApp(entry: AppEntry, asset: (path: string) => string = (path) => path): StoreApp {
  const face = entry.tier === "certified" ? INCLUDED_FACES[entry.id] : undefined;
  const store = entry.store;
  const media: StoreMedia[] = (store?.media ?? []).map((item) =>
    item.kind === "video" ? { ...item, url: asset(item.src), ...(item.poster ? { posterUrl: asset(item.poster) } : {}) } : { ...item, url: asset(item.src) },
  );
  const category = face?.category ?? toStoreCategory(store?.category);
  const openMode = openModeOf(entry);
  const openTarget = openTargetOf(entry);
  const repository = https(store?.repository);
  const homepage = https(store?.homepage);
  const docs = https(store?.docs);
  const version = entry.tier === "certified" ? undefined : (entry.version ?? versionLabel(entry, entry.current ?? entry.next));
  return {
    id: entry.id,
    entry,
    tier: entry.tier,
    name: face?.name ?? entry.name,
    tagline: face?.tagline ?? store?.tagline ?? entry.description.split(/(?<=\.)\s/)[0] ?? "",
    description: store?.description ?? entry.description,
    ...(category ? { category } : {}),
    color: face?.color ?? entry.color ?? "#5d6a80",
    glyph: face?.icon ?? (entry.tier === "built" ? "star" : "stApps"),
    ...(face ? { iconUrl: face.art, iconFramed: true } : store?.icon ? { iconUrl: asset(store.icon) } : {}),
    author: entry.tier === "certified" ? "Cadrega" : (store?.author ?? (entry.tier === "built" ? t("chat.store.appsCatalog.builtWithAnAgent") : (entry.source ?? t("chat.store.appsCatalog.localPackage")))),
    ...(version ? { versionLabel: version } : {}),
    ...(entry.sizeBytes !== undefined ? { sizeBytes: entry.sizeBytes } : {}),
    media,
    changelog: store?.changelog ?? [],
    links: { ...(repository ? { repository } : {}), ...(homepage ? { homepage } : {}), ...(docs ? { docs } : {}) },
    ...(store?.license ? { license: store.license } : {}),
    platforms: store?.platforms ?? [],
    openLabel: face?.surfaces ?? OPEN_MODE[openMode].label,
    openMode,
    ...(openTarget ? { openTarget } : {}),
    keywords: store?.keywords ?? [],
    waiting: entry.tier !== "certified" && !!entry.next && entry.next !== entry.current,
    opens: entry.tier === "certified" ? !!INCLUDED_TABS[entry.id] : openMode === "tab" && !!openTarget,
  };
}

export type StoreCatalog = {
  all: StoreApp[];
  /** The twelve that come with Cadrega, in Connect's order. */
  included: StoreApp[];
  /** Installed packages and agent-made apps. */
  mine: StoreApp[];
  installed: StoreApp[];
  built: StoreApp[];
  updates: StoreApp[];
  byId: ReadonlyMap<string, StoreApp>;
};
/** Every app `apps.list` returned and the Store can show: never one more. The Wallet is Connect, not an app here. */
export function buildStoreCatalog(entries: readonly AppEntry[], asset?: (path: string) => string): StoreCatalog {
  const all = entries.filter((entry) => entry.tier !== "certified" || INCLUDED_FACES[entry.id]).map((entry) => toStoreApp(entry, asset));
  const order = (id: string) => INCLUDED_ORDER.indexOf(id as (typeof INCLUDED_ORDER)[number]);
  const included = all.filter((app) => app.tier === "certified").sort((a, b) => order(a.id) - order(b.id));
  const installed = all.filter((app) => app.tier === "installed");
  const built = all.filter((app) => app.tier === "built");
  return {
    all,
    included,
    mine: [...installed, ...built],
    installed,
    built,
    updates: all.filter((app) => app.waiting),
    byId: new Map(all.map((app) => [app.id, app])),
  };
}
/** The apps of one category, the installed ones first. */
export const inCategory = (catalog: StoreCatalog, category: StoreCategory) =>
  [...catalog.mine, ...catalog.included].filter((app) => app.category === category);
/** What the in-store search finds: every word in the name, tagline, keywords, category or description. */
export function searchApps(catalog: StoreCatalog, query: string): StoreApp[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return catalog.all.filter((app) => {
    const text = [app.name, app.entry.name, app.tagline, app.keywords.join(" "), categoryLabel(app.category), app.description, app.author].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Bytes as the Mac App Store says them: decimal, one decimal digit, Italian comma. */
export function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1000) return t("chat.store.appsCatalog.bytes", { round: Math.round(bytes) });
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  const digits = value < 10 ? 1 : value < 100 ? 1 : 0;
  return `${value.toFixed(digits).replace(".", ",").replace(/,0$/, "")} ${units[unit]}`;
}
/** The number and the unit apart, for the metadata strip. */
export function splitBytes(bytes: number | undefined): [string, string] {
  const text = formatBytes(bytes);
  const at = text.lastIndexOf(" ");
  return at < 0 ? [text, ""] : [text.slice(0, at), text.slice(at + 1)];
}

/* ───────── Permissions and sandbox: derived, never declared ───────── */

export type PermissionNetwork = { domain: string; scheme?: string; kind: "connect" | "resource" };
export type PermissionServer = AppServerFact & { local: boolean };
export type PermissionSummary = { id: "credentials" | "network" | "tools" | "included"; icon: string; title: string; text: string; tone?: "ok" | "warn" };
export type AppPermissions = {
  summary: PermissionSummary[];
  /** The MCP server names agents see (`app_*`, or `wallet_*` for a card). */
  mcp: string[];
  servers: PermissionServer[];
  network: PermissionNetwork[];
  tools: AppTool[];
  readOnlyTools: number;
  skills: string[];
  /** It keeps data of its own (an agent-made app's data folder). */
  data: boolean;
  /** Only these providers' agents get it; empty with `allProviders`, every one. */
  providers: string[];
  allProviders: boolean;
  /** The Connect cards it needs, for an app that also signs in somewhere. */
  walletCards: AppWalletCardRef[];
  /** Services that still wait for a sign-in or a key. */
  needs: string[];
  /** What the version waiting can do that the one in use cannot. */
  widens: string[];
  /** Its page asks for peer connections. */
  peers?: { allowed: boolean };
  /** It has a page, which Cadrega shows in a sandboxed frame. */
  page: boolean;
  /**
   * The programs of its own Cadrega starts once it is installed (its `stdio` servers): they run with the
   * person's permissions, outside any system sandbox. Never an included app's.
   */
  programs: number;
  activityTool?: string;
};
const isPreview = (value: AppEntry | AppPreview): value is AppPreview => "stagingId" in value;
/** «https://api.example.net», «ws://127.0.0.1:47821», «127.0.0.1:47821»: the address and the scheme it names. */
export function splitDomain(raw: string): PermissionNetwork & { kind: "connect" } {
  const match = /^([a-z][a-z0-9+.-]*):\/\/(.+)$/i.exec(raw.trim());
  return match ? { domain: match[2]!.replace(/\/$/, ""), scheme: match[1]!.toLowerCase(), kind: "connect" } : { domain: raw.trim(), kind: "connect" };
}
const isLocalAddress = (domain: string) => /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i.test(domain);

/**
 * What an app can do, read from what its package really holds: its servers (`mcp.json`), the tools
 * those servers listed, its skills, the addresses its page may reach (CSP), its Connect cards and the
 * providers it is for. An author cannot under-declare: none of it is the author's prose.
 */
export function deriveAppPermissions(app: AppEntry | AppPreview): AppPermissions {
  const preview = isPreview(app);
  const servers: PermissionServer[] = (app.servers ?? []).map((server) => ({ ...server, local: server.kind === "stdio" || isLocalAddress(server.address.replace(/^https?:\/\//, "")) }));
  const connect = (app.reaches ?? []).map(splitDomain);
  const resource = (preview ? [] : (app.reachesResources ?? [])).map((raw) => ({ ...splitDomain(raw), kind: "resource" as const }));
  const network = [...connect, ...resource];
  const tools = preview ? [] : [...(app.agent.toolList ?? [])];
  const skills = preview ? app.skills.map((skill) => skill.name) : [...(app.agent.skills ?? [])];
  const mcp = preview ? servers.map((server) => server.name) : (app.agent.mcp ? app.agent.mcp.split(/,\s*/).filter(Boolean) : []);
  const walletCards = preview ? [] : [...(app.walletCards ?? [])];
  const needs = preview ? [] : [...(app.needs.wallet ?? []), ...(app.needs.account ?? []).map((account) => t("chat.store.appsCatalog.aAccount", { account })), ...(app.needs.program ? [t("chat.store.appsCatalog.theProgram", { program: app.needs.program })] : [])];
  const providerList = preview ? (app.providers ?? []) : [...app.providers];
  const allProviders = preview ? !app.providers?.length : false;
  const widens = preview ? [] : [...(app.nextWidens ?? [])];
  // A page in a tab, or one an agent shows in the chat: either runs in Cadrega's sandboxed frame.
  const page = preview ? !!app.page : app.tier === "certified" ? !!(app.surfaces.tab || app.surfaces.page) : !!app.surfaces.tab || app.opensAs === "tab" || app.opensAs === "chat";
  const peers = preview ? (app.peerConnections ? { allowed: false } : undefined) : app.peers !== undefined ? { allowed: app.peers } : undefined;
  const readOnlyTools = tools.filter((tool) => tool.readOnly).length;
  const toolCount = preview ? 0 : (app.agent.toolCount ?? tools.length);
  // Only the page is sandboxed: a package's own programs are started as the person (packages/core/src/wallet/stdio.ts).
  const programs = preview || app.tier !== "certified" ? servers.filter((server) => server.kind === "stdio").length : 0;
  const programWords = !programs
    ? ""
    : preview
      ? t("chat.store.appsCatalog.soFarCadregaHasOnlyReadIt", { value: programs === 1 ? t("chat.store.appsCatalog.itsLocalProgramRuns") : t("chat.store.appsCatalog.itsLocalProgramsRun") })
      : t("chat.store.appsCatalog.onThisMacWithYourPermissionsWithout", { value: programs === 1 ? t("chat.store.appsCatalog.itsLocalProgramRunsLabel") : t("chat.store.appsCatalog.itsLocalProgramsRunLabel") });

  const summary: PermissionSummary[] = [];
  if (!preview && app.tier === "certified") {
    summary.push({ id: "included", icon: "cube", title: t("chat.shared.partOfCadrega"), text: t("chat.store.appsCatalog.comesAndUpdatesWithTheAppNo") });
  }
  summary.push(
    walletCards.length
      ? { id: "credentials", icon: "lock", title: walletCards.length === 1 ? t("chat.store.appsCatalog.1CardInConnect") : t("chat.store.appsCatalog.cardsInConnect", { length: walletCards.length }), text: t("chat.store.appsCatalog.itsKeysStayInConnect", { map: walletCards.map((card) => card.label).join(", ") }), tone: "warn" }
      : needs.length
        ? { id: "credentials", icon: "lock", title: t("chat.store.appsCatalog.requiresSignIn"), text: t("chat.store.appsCatalog.requires", { join: needs.join(", ") }), tone: "warn" }
        : { id: "credentials", icon: "shield", title: t("chat.store.appsCatalog.noCredentials"), text: t("chat.store.appsCatalog.doesntUseConnectNoKeysOrSign"), tone: "ok" },
  );
  if (preview || app.tier !== "certified") {
    const local = network.length > 0 && network.every((entry) => isLocalAddress(entry.domain));
    summary.push(
      !page
        ? { id: "network", icon: "globe", title: t("chat.store.appsCatalog.noTab"), text: t("chat.store.appsCatalog.itHasNoPageOnlyAgentsCan"), tone: "ok" }
        : !network.length
          ? { id: "network", icon: "globe", title: t("chat.store.appsCatalog.noAddresses"), text: t("chat.store.appsCatalog.itsPageDoesntRequestAccessToAny"), tone: "ok" }
          : local
            ? { id: "network", icon: "globe", title: t("chat.store.appsCatalog.thisMacOnly"), text: t("chat.store.appsCatalog.itsPageCanOnlyReachProgramsOn"), tone: "ok" }
            : { id: "network", icon: "globe", title: network.length === 1 ? t("chat.store.appsCatalog.1DeclaredAddress") : t("chat.store.appsCatalog.declaredAddresses", { length: network.length }), text: t("chat.store.appsCatalog.itsPageCanOnlyReachDeclaredAddresses"), tone: "warn" },
    );
  }
  const toolWords = [toolCount ? `${toolCount} ${toolCount === 1 ? t("chat.store.appsCatalog.tool") : t("chat.store.appsCatalog.tools")}` : "", skills.length ? t("chat.store.appsCatalog.skills", { length: skills.length }) : ""].filter(Boolean).join(" · ");
  // Server names and addresses are technical details: the summary says only where they run.
  const serverWords = servers.length
    ? servers.length === 1
      ? t("chat.store.appsCatalog.oneConnection", { value: servers[0]!.local ? t("chat.store.appsCatalog.onThisMac") : t("chat.store.appsCatalog.toAnExternalService") })
      : t("chat.store.appsCatalog.connections", { length: servers.length, every: servers.every((server) => server.local) ? t("chat.store.appsCatalog.onThisMac") : servers.some((server) => server.local) ? t("chat.store.appsCatalog.onThisMacAndToExternalServices") : t("chat.store.appsCatalog.toExternalServices") })
    : mcp.length
      ? t("chat.store.appsCatalog.agentsReachItThroughCadrega")
      : "";
  summary.push(
    toolWords || serverWords
      ? { id: "tools", icon: "server", title: toolWords || (servers.length ? t("chat.shared.connections") : t("chat.store.appsCatalog.forAgents")), text: [serverWords, readOnlyTools && tools.length ? t("chat.store.appsCatalog.ofReadOnly", { readOnlyTools, length: tools.length }) : "", programWords].filter(Boolean).join(" ") || t("chat.store.appsCatalog.agentsUseItThroughCadrega"), ...(programs ? { tone: "warn" as const } : {}) }
      : { id: "tools", icon: "server", title: t("chat.store.appsCatalog.noTools"), text: preview || app.tier !== "certified" ? t("chat.store.appsCatalog.providesNoToolsToAgents") : t("chat.store.appsCatalog.worksInsideCadregaWithoutItsOwnServer") },
  );
  return {
    summary,
    mcp,
    servers,
    network,
    tools,
    readOnlyTools,
    skills,
    data: preview ? false : !!app.agent.data,
    providers: providerList,
    allProviders,
    walletCards,
    needs,
    widens,
    ...(peers ? { peers } : {}),
    page,
    programs,
    ...(preview && app.activityTool ? { activityTool: app.activityTool } : {}),
  };
}

/* ───────── Stories: the Store's own, about how apps work ───────── */

export type StoryCta =
  | { kind: "app"; appId: string }
  | { kind: "view"; path: string; label: string; title: string; sub: string }
  | { kind: "connect"; title: string; sub: string }
  | { kind: "folder"; title: string; sub: string };
export type StoreStory = {
  id: string;
  eyebrow: string;
  title: string;
  subtitle?: string;
  /** A poster from the package, else the art is drawn from the colour and glyph. */
  artUrl?: string;
  color: string;
  glyph: string;
  /** Markdown. */
  body: string;
  specs: [string, string][];
  cta?: StoryCta;
  /** The Store's own words, not a package's. */
  editorial: boolean;
};

/** The facts a story about one app opens with, as frames 05–07 show them. */
export function storySpecs(app: StoreApp): [string, string][] {
  const permissions = deriveAppPermissions(app.entry);
  const specs: [string, string][] = [];
  if (app.author) specs.push([t("chat.shared.author"), app.author]);
  specs.push([t("chat.shared.category"), categoryLabel(app.category)]);
  specs.push([t("chat.shared.opens"), app.openLabel]);
  if (permissions.tools.length || app.entry.agent.toolCount) specs.push([t("chat.shared.tools"), String(app.entry.agent.toolCount ?? permissions.tools.length)]);
  if (permissions.skills.length) specs.push(["Skill", permissions.skills.join(", ")]);
  if (app.sizeBytes !== undefined) specs.push([t("chat.shared.size"), formatBytes(app.sizeBytes)]);
  return specs;
}

const introBody = () => t("chat.store.appsCatalog.anAppIsAFolderItContains");

const keysBody = () => t("chat.store.appsCatalog.appsAndServicesAppsContainsTabsLocal");

const builtBody = () => t("chat.store.appsCatalog.askTheAgentToBuildAnApp");

const checksBody = () => t("chat.store.appsCatalog.writtenExpectationsAppCreatorsCanListWhat");

const includedBody = () => t("chat.store.appsCatalog.twelveAppsComeWithCadregaCanvasPages");

/** The Store's editorial stories: true of every Cadrega, whatever is installed. */
export const EDITORIAL_STORIES: readonly StoreStory[] = [
  {
    id: "come-funzionano",
    get eyebrow() { return t("chat.store.appsCatalog.gettingStarted"); },
    get title() { return t("chat.store.appsCatalog.howAppsWorkInCadrega"); },
    get subtitle() { return t("chat.store.appsCatalog.aFolderAPageToOpenAnd"); },
    color: "#3d7bf2",
    glyph: "stApps",
    get body() { return introBody(); },
    get specs() { return [[t("chat.shared.opens"), t("chat.store.appsCatalog.inATabInChatOrJust")], [t("chat.store.appsCatalog.beforeInstallation"), t("chat.store.appsCatalog.cadregaReadsTheFolderWithoutRunningIt")], [t("chat.store.appsCatalog.afterInstallation"), t("chat.store.appsCatalog.localToolsRunWithYourPermissions")], [t("chat.store.appsCatalog.network"), t("chat.store.appsCatalog.declaredAddressesOnly")], [t("chat.store.appsCatalog.alsoFrom"), t("chat.store.appsCatalog.codexAndClaude")]] as [string, string][]; },
    cta: { kind: "folder", get title() { return t("chat.shared.installFromFolder"); }, get sub() { return t("chat.store.appsCatalog.chooseAnAppFolder"); } },
    editorial: true,
  },
  {
    id: "incluse",
    get eyebrow() { return t("chat.store.appsCatalog.alreadyHere"); },
    get title() { return t("chat.shared.includedInCadrega"); },
    get subtitle() { return t("chat.store.appsCatalog.twelveAppsNoSignInNeeded"); },
    color: "#ff8a2a",
    glyph: "codexCanvas",
    get body() { return includedBody(); },
    get specs() { return [["App", "12"], [t("chat.store.appsCatalog.signIns"), t("chat.shared.noneLabel")], [t("chat.shared.updates"), t("chat.shared.withCadrega")]] as [string, string][]; },
    cta: { kind: "view", path: "included", get label() { return t("chat.shared.open"); }, get title() { return t("chat.shared.includedInCadrega"); }, get sub() { return t("chat.store.appsCatalog.allAppsThatComeWithCadrega"); } },
    editorial: true,
  },
  {
    id: "chiavi-in-connect",
    get eyebrow() { return t("chat.shared.behindTheApps"); },
    get title() { return t("chat.store.appsCatalog.keysStayInConnect"); },
    get subtitle() { return t("chat.store.appsCatalog.appsAndServicesRequiringSignInHave"); },
    color: "#1f9d6b",
    glyph: "lock",
    get body() { return keysBody(); },
    get specs() { return [["App", t("chat.store.appsCatalog.tabsLocalToolsSkills")], ["Connect", t("chat.store.appsCatalog.servicesRequiringSignInOrAKey")]] as [string, string][]; },
    cta: { kind: "connect", get title() { return t("chat.store.appsCatalog.openConnect"); }, get sub() { return t("chat.store.appsCatalog.servicesAndCredentialsInTheWalletDeck"); } },
    editorial: true,
  },
  {
    id: "create-dall-agente",
    get eyebrow() { return t("chat.shared.experimental"); },
    get title() { return t("chat.shared.agentBuiltApps"); },
    get subtitle() { return t("chat.store.appsCatalog.fromAPromptToATabWith"); },
    color: "#8a5cf0",
    glyph: "star",
    get body() { return builtBody(); },
    get specs() { return [[t("chat.store.appsCatalog.whereItStarts"), t("chat.store.appsCatalog.aFolderAndAChat")], [t("chat.store.appsCatalog.beforeGoingLive"), t("chat.store.appsCatalog.packageChecks")], [t("chat.store.appsCatalog.newAccess"), t("chat.store.appsCatalog.waitsForYourApproval")]] as [string, string][]; },
    cta: { kind: "view", path: "mine", get label() { return t("chat.shared.open"); }, get title() { return t("chat.shared.myApps"); }, get sub() { return t("chat.store.appsCatalog.createANewAppWithAnAgent"); } },
    editorial: true,
  },
  {
    id: "interazioni-che-restano",
    get eyebrow() { return t("chat.shared.behindTheApps"); },
    get title() { return t("chat.store.appsCatalog.interactionsThatLast"); },
    get subtitle() { return t("chat.store.appsCatalog.checksDefineWhatAnAppMustKeep"); },
    color: "#e0682f",
    glyph: "checkCircle",
    get body() { return checksBody(); },
    get specs() { return [[t("chat.store.appsCatalog.whoWritesThem"), t("chat.store.appsCatalog.theAppCreator")], [t("chat.store.appsCatalog.steps"), t("chat.store.appsCatalog.clickTypeExpectReopen")], [t("chat.store.appsCatalog.when"), t("chat.store.appsCatalog.withEveryNewVersion")]] as [string, string][]; },
    editorial: true,
  },
];

/** A package's own story, as its manifest tells it. */
export function appStory(app: StoreApp): StoreStory | undefined {
  const story = app.entry.store?.story;
  if (!story) return undefined;
  return {
    id: `app:${app.id}`,
    eyebrow: story.eyebrow,
    title: story.title,
    ...(story.subtitle ? { subtitle: story.subtitle } : {}),
    ...(story.art ? { artUrl: story.art } : {}),
    color: app.color,
    glyph: app.glyph,
    body: story.body,
    specs: storySpecs(app),
    cta: { kind: "app", appId: app.id },
    editorial: false,
  };
}
/**
 * The Store's home: the hero holds the installed apps' own stories first, then how apps work and the
 * included ones, so it reads curated with no app installed; the editorial row, the rest.
 */
export function homeStories(catalog: StoreCatalog, asset: (path: string) => string = (path) => path) {
  const own = catalog.mine.flatMap((app) => {
    const story = appStory(app);
    return story ? [{ ...story, ...(story.artUrl ? { artUrl: asset(story.artUrl) } : {}) }] : [];
  });
  const [intro, included, ...rest] = EDITORIAL_STORIES;
  return { hero: [...own, intro!, included!], editorial: rest };
}
/** A story by id, as `homeStories` names them. */
export function findStory(catalog: StoreCatalog, id: string, asset?: (path: string) => string): StoreStory | undefined {
  const { hero, editorial } = homeStories(catalog, asset);
  return [...hero, ...editorial].find((story) => story.id === id);
}

/* ───────── Da provare: services that live in Connect, pointed at from the Store ───────── */

/**
 * The services Scopri points to in Connect. Only ids of `WALLET_CATALOG` whose sign-in Cadrega measured
 * (`access: "signin"`), with the Store's own words for them: they are links to Connect, never `StoreApp`s,
 * so they are not in `catalog.all`, not in search and have no install button. Figma admits only the clients it
 * approved and Canva's sign-in is still to be checked, so neither is here.
 */
const pickWords = (): readonly (readonly [id: string, blurb: string])[] => [
  ["asana", t("chat.store.appsCatalog.teamTasksAndGoalsReadAndUpdated")],
  ["monday", t("chat.store.appsCatalog.boardsAndWorkflowsFromChatToYour")],
  ["notion", t("chat.store.appsCatalog.pagesAndDatabasesInYourSpaceWithin")],
  ["linear", t("chat.store.appsCatalog.agentsCanReadAndOpenIssuesAnd")],
];
export type StorePick = { entry: WalletCatalogEntry; blurb: string };
export const STORE_PICKS: readonly StorePick[] = pickWords().flatMap(([id], index) => {
  const entry = WALLET_CATALOG.find((item) => item.id === id && item.access === "signin");
  return entry ? [{ entry, get blurb() { return pickWords()[index]![1]; } }] : [];
});
/** The installed apps «Da provare» shows, by how they open: a tab, or a page in the chat. Nothing not installed. */
export const tryApps = (catalog: Pick<StoreCatalog, "mine">) => ({
  tab: catalog.mine.filter((app) => app.openMode === "tab" && app.entry.enabled),
  chat: catalog.mine.filter((app) => app.openMode === "chat" && app.entry.enabled),
});
