import { describe, expect, it } from "vitest";
import { CERTIFIED_APPS, isConnectCard, type AppEntry, type AppPreview, type WalletAuth } from "@cadrega/contracts";
import { APP_ROW_PATHS, SEARCH, SECTIONS, appsAt, providersAt, settingsTarget } from "../../settings/sections";
import { EDITORIAL_STORIES, OPEN_MODE, STORE_PICKS, buildStoreCatalog, deriveAppPermissions, formatBytes, homeStories, searchApps, splitDomain, storySpecs, toStoreCategory, tryApps, type StoreCatalog } from "./appsCatalog";
import { CTA_LABELS, resolveAppCtaState } from "./CtaPill";
import { parseInline, parseMarkdown, safeHref } from "./SafeMarkdown";
import { parseStorePath } from "./storePath";

/** Cadrega's own apps as `apps.list` returns them. */
const certified: AppEntry[] = CERTIFIED_APPS.map((app) => ({
  id: app.id,
  name: app.name,
  description: app.description,
  tier: "certified",
  enabled: true,
  ...(app.off ? { off: app.off } : {}),
  ...(app.managedIn ? { managedIn: app.managedIn } : {}),
  surfaces: app.surfaces,
  // As the core classifies them (`appOpening`): a tab, a block in the chat, or what agents use.
  opensAs: app.surfaces.tab ? "tab" : app.surfaces.chat ? "chat" : app.agent.mcp || app.agent.cli ? "agents" : "none",
  agent: { ...app.agent },
  needs: app.needs,
  providers: app.providers,
}));

/** A credential-less local app, as the Video Editor package is. */
const videoEditor: AppEntry = {
  id: "video-editor",
  name: "Video Editor",
  description: "Montaggio con gli agenti, su FilmCraft.",
  tier: "installed",
  enabled: true,
  off: "everything",
  surfaces: { tab: { label: "Video Editor" }, activity: { title: "Video Editor", refreshSeconds: 60 } },
  opensAs: "tab",
  openTarget: { kind: "package", appId: "video-editor" },
  agent: {
    mcp: "app_video_editor",
    toolCount: 3,
    toolList: [
      { name: "project_status", readOnly: true },
      { name: "sequence_inspect", readOnly: true },
      { name: "command_run", readOnly: false },
    ],
    skills: ["video-editor"],
  },
  needs: {},
  providers: ["claude", "codex", "grok", "meta", "antigravity"],
  color: "#339cff",
  source: "~/Progetti/video-editor",
  version: "0.1.0",
  current: "aaaaaaaa1",
  next: null,
  versions: [{ id: "aaaaaaaa1", createdAt: 1, version: "0.1.0" }],
  reaches: ["http://127.0.0.1:47821", "ws://127.0.0.1:47821"],
  servers: [{ name: "video-editor", kind: "stdio", address: "${PLUGIN_ROOT}/bin/video-editor-mcp", missing: [], inClear: [] }],
  sizeBytes: 57_094_950,
  store: {
    tagline: "Montaggio con gli agenti, su FilmCraft",
    category: "creativity",
    story: { eyebrow: "In evidenza", title: "Video Editor su FilmCraft", body: "**Un montatore vero.**" },
    changelog: [{ version: "0.1.0", date: "2026-12-06", notes: "- Prima versione" }],
  },
};

/** An app that also signs in somewhere: its card stays in Connect. */
const mixed: AppEntry = {
  id: "meteo",
  name: "Meteo",
  description: "Il meteo per gli agenti.",
  tier: "installed",
  enabled: true,
  surfaces: { tab: {} },
  opensAs: "tab",
  openTarget: { kind: "package", appId: "meteo" },
  agent: { mcp: "app_meteo", toolCount: 1, toolList: [{ name: "forecast", readOnly: true }] },
  needs: { wallet: ["Meteo API"] },
  providers: ["claude"],
  current: "c1",
  next: "c2",
  versions: [
    { id: "c1", createdAt: 1, version: "1.0.0" },
    { id: "c2", createdAt: 2, version: "1.1.0" },
  ],
  nextWidens: ["the address https://api.example.net"],
  reaches: ["https://api.meteo.example", "https://tiles.meteo.example"],
  reachesResources: ["https://cdn.meteo.example"],
  walletCards: [{ id: "conn-1", label: "Meteo API", status: "needs-secret" }],
};

const catalogOf = (entries: AppEntry[]): StoreCatalog => buildStoreCatalog(entries);

describe("resolveAppCtaState", () => {
  it("follows get → preparing → downloading → open for a package being installed", () => {
    expect(resolveAppCtaState({ entry: null })).toEqual({ kind: "get" });
    expect(resolveAppCtaState({ entry: null, progress: { phase: "preparing" } })).toEqual({ kind: "preparing" });
    expect(resolveAppCtaState({ entry: null, progress: { phase: "installing", progress: 0.4 } })).toEqual({ kind: "downloading", progress: 0.4 });
    expect(resolveAppCtaState({ entry: null, progress: { phase: "installing", progress: 7 } })).toEqual({ kind: "downloading", progress: 1 });
    expect(resolveAppCtaState({ entry: videoEditor, progress: { phase: "ready" } })).toEqual({ kind: "open" });
    expect(resolveAppCtaState({ entry: videoEditor })).toEqual({ kind: "open" });
  });
  it("offers update, then a ring while it runs, then open", () => {
    const waiting = { ...videoEditor, next: "bbbbbbbb2", versions: [...videoEditor.versions!, { id: "bbbbbbbb2", createdAt: 2, version: "0.2.0" }] };
    expect(resolveAppCtaState({ entry: waiting })).toEqual({ kind: "update" });
    expect(resolveAppCtaState({ entry: waiting, progress: { phase: "updating", progress: 0.62 } })).toEqual({ kind: "updating", progress: 0.62 });
    expect(resolveAppCtaState({ entry: { ...waiting, current: "bbbbbbbb2", next: null } })).toEqual({ kind: "open" });
  });
  it("asks for approval when the waiting version widens, or for an agent-made app's first version", () => {
    expect(resolveAppCtaState({ entry: mixed })).toEqual({ kind: "approve" });
    expect(resolveAppCtaState({ entry: { ...videoEditor, tier: "built", current: null, next: "n1" } })).toEqual({ kind: "approve" });
  });
  it("says enable, installed, included and managed where they apply", () => {
    expect(resolveAppCtaState({ entry: { ...videoEditor, enabled: false } })).toEqual({ kind: "enable" });
    expect(resolveAppCtaState({ entry: { ...videoEditor, surfaces: {}, opensAs: "agents" } })).toEqual({ kind: "installed" });
    expect(resolveAppCtaState({ entry: { ...videoEditor, surfaces: {}, opensAs: "chat" } })).toEqual({ kind: "installed" });
    // A server's page the core promoted to a tab opens, though the package declares no tab of its own.
    expect(resolveAppCtaState({ entry: { ...videoEditor, surfaces: {}, opensAs: "tab" } })).toEqual({ kind: "open" });
    const byId = new Map(certified.map((entry) => [entry.id, entry]));
    expect(resolveAppCtaState({ entry: byId.get("plan") })).toEqual({ kind: "included" });
    expect(resolveAppCtaState({ entry: byId.get("memory") })).toEqual({ kind: "managed", section: "history" });
    expect(resolveAppCtaState({ entry: byId.get("bots") })).toEqual({ kind: "managed", section: "bots" });
    expect(resolveAppCtaState({ entry: byId.get("styles") })).toEqual({ kind: "managed", section: "styles" });
    expect(resolveAppCtaState({ entry: byId.get("canvas"), opens: true })).toEqual({ kind: "open" });
  });
  it("has Italian words for every state", () => {
    expect(CTA_LABELS.get).toBe("Ottieni");
    expect(CTA_LABELS.open).toBe("Apri");
    expect(CTA_LABELS.update).toBe("Aggiorna");
    expect(CTA_LABELS.included).toBe("Inclusa");
  });
});

describe("deriveAppPermissions", () => {
  it("reads a local app's facts: no credentials, local network only, its tools, skill and server", () => {
    const facts = deriveAppPermissions(videoEditor);
    expect(facts.walletCards).toEqual([]);
    expect(facts.summary.find((card) => card.id === "credentials")).toMatchObject({ title: "Nessuna credenziale", tone: "ok" });
    expect(facts.summary.find((card) => card.id === "network")).toMatchObject({ title: "Solo questo Mac" });
    expect(facts.network).toEqual([
      { domain: "127.0.0.1:47821", scheme: "http", kind: "connect" },
      { domain: "127.0.0.1:47821", scheme: "ws", kind: "connect" },
    ]);
    expect(facts.mcp).toEqual(["app_video_editor"]);
    expect(facts.tools.map((tool) => tool.name)).toEqual(["project_status", "sequence_inspect", "command_run"]);
    expect(facts.readOnlyTools).toBe(2);
    expect(facts.skills).toEqual(["video-editor"]);
    expect(facts.servers).toEqual([expect.objectContaining({ name: "video-editor", kind: "stdio", local: true })]);
    expect(facts.widens).toEqual([]);
    expect(facts.page).toBe(true);
  });
  it("shows a mixed app's Connect cards, its declared domains and what the next version widens", () => {
    const facts = deriveAppPermissions(mixed);
    expect(facts.walletCards).toEqual([{ id: "conn-1", label: "Meteo API", status: "needs-secret" }]);
    expect(facts.summary.find((card) => card.id === "credentials")).toMatchObject({ title: "1 carta in Connect", tone: "warn" });
    expect(facts.summary.find((card) => card.id === "network")).toMatchObject({ title: "3 indirizzi dichiarati", tone: "warn" });
    expect(facts.network.filter((entry) => entry.kind === "resource").map((entry) => entry.domain)).toEqual(["cdn.meteo.example"]);
    expect(facts.widens).toEqual(["the address https://api.example.net"]);
    expect(facts.providers).toEqual(["claude"]);
  });
  it("says nothing the package does not hold", () => {
    const bare: AppEntry = { id: "bare", name: "Bare", description: "", tier: "installed", enabled: true, surfaces: {}, opensAs: "none", agent: {}, needs: {}, providers: [] };
    const facts = deriveAppPermissions(bare);
    expect(facts).toMatchObject({ mcp: [], servers: [], network: [], tools: [], skills: [], walletCards: [], needs: [], widens: [], data: false, page: false });
    expect(facts.summary.map((card) => card.title)).toEqual(["Nessuna credenziale", "Nessuna scheda", "Nessuno strumento"]);
  });
  it("reads a preview the same way, before anything runs", () => {
    const preview: AppPreview = {
      stagingId: "00000000-0000-4000-8000-000000000000",
      name: "Meteo Locale",
      description: "",
      format: "agent-plugins",
      servers: [{ name: "meteo", kind: "stdio", address: "./bin/meteo-mcp", missing: [], inClear: [] }],
      skills: [{ name: "meteo", description: "Il meteo" }],
      surfaces: ["tab"],
      chatgptOnly: false,
      problems: [],
      page: "web/index.html",
      reaches: [],
    };
    const facts = deriveAppPermissions(preview);
    expect(facts.skills).toEqual(["meteo"]);
    expect(facts.mcp).toEqual(["meteo"]);
    expect(facts.allProviders).toBe(true);
    expect(facts.summary.find((card) => card.id === "network")).toMatchObject({ title: "Nessun indirizzo" });
  });
  it("says that an installed app's own programs run as the person, outside any system sandbox", () => {
    const facts = deriveAppPermissions(videoEditor);
    expect(facts.programs).toBe(1);
    const card = facts.summary.find((entry) => entry.id === "tools")!;
    expect(card.tone).toBe("warn");
    expect(card.text).toContain("Il suo programma locale gira su questo Mac con i tuoi permessi, senza una sandbox di sistema");
    expect(card.text).toContain("isolata è solo la pagina");
    // What it already said stays: where it runs and what only reads.
    expect(card.text).toContain("Un collegamento su questo Mac.");
    expect(card.text).toContain("2 di 3 solo in lettura.");
    const two = deriveAppPermissions({ ...videoEditor, servers: [...videoEditor.servers!, { name: "indice", kind: "stdio", address: "./bin/indice", missing: [], inClear: [] }] });
    expect(two.programs).toBe(2);
    expect(two.summary.find((entry) => entry.id === "tools")!.text).toContain("I suoi programmi locali girano su questo Mac con i tuoi permessi");
  });
  it("tells a preview apart from what runs after installing", () => {
    const preview: AppPreview = {
      stagingId: "00000000-0000-4000-8000-000000000001",
      name: "Meteo Locale",
      description: "",
      format: "agent-plugins",
      servers: [{ name: "meteo", kind: "stdio", address: "./bin/meteo-mcp", missing: [], inClear: [] }],
      skills: [],
      surfaces: [],
      chatgptOnly: false,
      problems: [],
      reaches: [],
    };
    const card = deriveAppPermissions(preview).summary.find((entry) => entry.id === "tools")!;
    expect(card.tone).toBe("warn");
    expect(card.text).toContain("Finora Cadrega l'ha solo letta: nulla è partito.");
    expect(card.text).toContain("Una volta installata, il suo programma locale gira su questo Mac con i tuoi permessi, senza una sandbox di sistema.");
  });
  it("warns of no program where a package starts none: a remote server, no server, an included app", () => {
    const remote = deriveAppPermissions({ ...videoEditor, servers: [{ name: "meteo", kind: "http", address: "https://api.meteo.example/mcp", missing: [], inClear: [] }] });
    expect(remote.programs).toBe(0);
    expect(remote.summary.find((entry) => entry.id === "tools")).not.toHaveProperty("tone");
    expect(remote.summary.find((entry) => entry.id === "tools")!.text).not.toMatch(/sandbox di sistema/);
    expect(deriveAppPermissions(mixed).programs).toBe(0);
    for (const entry of certified) {
      const facts = deriveAppPermissions(entry);
      expect(facts.programs).toBe(0);
      expect(facts.summary.map((card) => card.text).join(" ")).not.toMatch(/sandbox di sistema/);
    }
  });
  it("splits an address from its scheme", () => {
    expect(splitDomain("https://api.example.net/")).toEqual({ domain: "api.example.net", scheme: "https", kind: "connect" });
    expect(splitDomain("127.0.0.1:47821")).toEqual({ domain: "127.0.0.1:47821", kind: "connect" });
  });
});

describe("buildStoreCatalog", () => {
  it("shows only what apps.list returned: the twelve included and the real packages, never one more", () => {
    const catalog = catalogOf([...certified, videoEditor]);
    const given = new Set([...certified, videoEditor].map((entry) => entry.id));
    expect(catalog.all.every((app) => given.has(app.id))).toBe(true);
    expect(catalog.included.map((app) => app.id)).toEqual(["canvas", "pages", "browser", "terminal", "media", "bots", "styles", "pull-requests", "voice", "plan", "memory", "visual"]);
    // The Wallet is Connect itself, not an app of the Store.
    expect(catalog.byId.has("wallet")).toBe(false);
    expect(catalog.mine.map((app) => app.id)).toEqual(["video-editor"]);
    expect(catalog.updates).toEqual([]);
  });
  it("draws each included app with its own framed icon, and a package with the one it ships", () => {
    const catalog = catalogOf([...certified, videoEditor]);
    for (const app of catalog.included) {
      expect(app.iconUrl, app.id).toMatch(new RegExp(`/icons/${app.id}(-[\\w-]+)?\\.png$`));
      expect(app.iconFramed).toBe(true);
    }
    expect(new Set(catalog.included.map((app) => app.iconUrl)).size).toBe(12);
    const package_ = catalog.byId.get("video-editor")!;
    expect(package_.iconFramed).toBeUndefined();
  });
  it("is empty of packages when none is installed, and its stories are the Store's own", () => {
    const catalog = catalogOf(certified);
    expect(catalog.mine).toEqual([]);
    const { hero, editorial } = homeStories(catalog);
    expect(hero.length).toBeGreaterThanOrEqual(2);
    expect([...hero, ...editorial].every((story) => story.editorial)).toBe(true);
    // An editorial story never points at an app that is not there.
    expect([...hero, ...editorial].some((story) => story.cta?.kind === "app")).toBe(false);
    expect(EDITORIAL_STORIES[0]!.title).toBe("Come funzionano le App in Cadrega");
  });
  it("puts an installed app's own story first, read from its manifest", () => {
    const { hero } = homeStories(catalogOf([...certified, videoEditor]));
    expect(hero[0]).toMatchObject({ id: "app:video-editor", title: "Video Editor su FilmCraft", editorial: false, cta: { kind: "app", appId: "video-editor" } });
  });
  it("counts an app with a version waiting as an update, and finds apps by their words", () => {
    const catalog = catalogOf([...certified, videoEditor, mixed]);
    expect(catalog.updates.map((app) => app.id)).toEqual(["meteo"]);
    expect(searchApps(catalog, "filmcraft").map((app) => app.id)).toEqual(["video-editor"]);
    expect(searchApps(catalog, "piano turno").map((app) => app.id)).toEqual(["plan"]);
    expect(searchApps(catalog, "   ")).toEqual([]);
  });
  it("speaks sizes as the Mac App Store does", () => {
    expect(formatBytes(57_094_950)).toBe("57,1 MB");
    expect(formatBytes(900)).toBe("900 byte");
    expect(formatBytes(24_000)).toBe("24 KB");
    expect(formatBytes(undefined)).toBe("—");
  });
});

/** Words a person should not meet outside «Dettagli tecnici». */
const JARGON = /MCP|ui:\/\/|plugin\.json|mcp\.json|com\.cadrega|CSP|Superfici|Agent Plugins/;

describe("how an app opens", () => {
  const excalidraw: AppEntry = {
    id: "excalidraw",
    name: "Excalidraw",
    description: "Lavagna a mano libera.",
    tier: "installed",
    enabled: true,
    surfaces: {},
    opensAs: "chat",
    agent: { mcp: "app_excalidraw", toolCount: 2 },
    needs: {},
    providers: ["claude"],
  };
  const helper: AppEntry = { ...excalidraw, id: "helper", name: "Helper", opensAs: "agents" };
  const monitor: AppEntry = { ...excalidraw, id: "system-monitor", name: "System Monitor", opensAs: "tab", openTarget: { kind: "server", connectionId: "conn-monitor", tool: "show_monitor" } };
  it("reads the core's opensAs: a tab opens, a chat page and an agents' app do not", () => {
    const catalog = catalogOf([...certified, videoEditor, excalidraw, helper, monitor]);
    const app = (id: string) => catalog.byId.get(id)!;
    expect([app("video-editor"), app("excalidraw"), app("helper"), app("system-monitor")].map((item) => [item.openMode, item.opens, item.openLabel])).toEqual([
      ["tab", true, "In una scheda"],
      ["chat", false, "In chat"],
      ["agents", false, "Agenti"],
      ["tab", true, "In una scheda"],
    ]);
    expect(app("system-monitor").openTarget).toEqual({ kind: "server", connectionId: "conn-monitor", tool: "show_monitor" });
    expect(app("video-editor").openTarget).toEqual({ kind: "package", appId: "video-editor" });
    // The included apps keep their own words; Memoria lives in the chats.
    expect(app("memory").openLabel).toBe("Nelle chat");
    expect(app("canvas").openLabel).toBe("Scheda Canvas");
    expect(storySpecs(app("excalidraw"))).toContainEqual(["Si apre", "In chat"]);
    // A page shown in the chat is still a page: its permissions say so, an agents' app has none.
    expect(deriveAppPermissions(excalidraw).summary.find((card) => card.id === "network")).toMatchObject({ title: "Nessun indirizzo" });
    expect(deriveAppPermissions(helper).summary.find((card) => card.id === "network")).toMatchObject({ title: "Nessuna scheda" });
    expect(OPEN_MODE.chat.row).toBe("Si apre in chat quando la chiedi all'agente");
    expect(OPEN_MODE.agents.row).toBe("Attiva per gli agenti");
    expect(OPEN_MODE.tab.done).toBe("È pronta: aprila ora o da Nuova scheda.");
  });
  it("groups the installed apps to try by how they open, and never offers what is not installed", () => {
    const groups = tryApps(catalogOf([...certified, videoEditor, excalidraw, helper, monitor, { ...excalidraw, id: "off", enabled: false }]));
    expect(groups.tab.map((app) => app.id)).toEqual(["video-editor", "system-monitor"]);
    expect(groups.chat.map((app) => app.id)).toEqual(["excalidraw"]);
    expect(tryApps(catalogOf(certified))).toEqual({ tab: [], chat: [] });
  });
  it("turns a publisher's category into one of the Store's, or none", () => {
    expect(toStoreCategory("Productivity")).toBe("productivity");
    expect(toStoreCategory("Design")).toBe("creativity");
    expect(toStoreCategory("Something else")).toBeUndefined();
    expect(catalogOf([{ ...excalidraw, store: { category: "Developer Tools" } }]).byId.get("excalidraw")!.category).toBe("development");
  });
});

describe("STORE_PICKS", () => {
  it("points to four services of Connect's catalog, signed in with one click, and to no other", () => {
    expect(STORE_PICKS.map((pick) => pick.entry.id)).toEqual(["asana", "monday", "notion", "linear"]);
    expect(STORE_PICKS.every((pick) => pick.entry.access === "signin" && pick.blurb.length > 0)).toBe(true);
    expect(STORE_PICKS.some((pick) => pick.entry.id === "figma" || pick.entry.id === "canva")).toBe(false);
  });
  it("is not an app of the Store: not in the catalog, not found by search", () => {
    const catalog = catalogOf([...certified, videoEditor]);
    for (const pick of STORE_PICKS) {
      expect(catalog.byId.has(pick.entry.id)).toBe(false);
      expect(searchApps(catalog, pick.entry.label)).toEqual([]);
    }
  });
});

describe("the Store's words", () => {
  it("tell how apps work without file names or protocol names", () => {
    for (const story of EDITORIAL_STORIES) {
      expect(story.body).not.toMatch(JARGON);
      expect(story.specs.flat().join(" ")).not.toMatch(JARGON);
      expect(`${story.title} ${story.subtitle ?? ""} ${story.cta && "sub" in story.cta ? story.cta.sub : ""}`).not.toMatch(JARGON);
    }
    for (const card of deriveAppPermissions(videoEditor).summary) expect(`${card.title} ${card.text}`).not.toMatch(JARGON);
  });
  it("say that reading a package runs nothing and that installing it does", () => {
    const intro = EDITORIAL_STORIES.find((story) => story.id === "come-funzionano")!;
    // The preview: read only.
    expect(intro.body).toContain("**Leggere non esegue nulla.**");
    expect(intro.body).toContain("L'anteprima è in sola lettura");
    // After installing: an external app's local tools are programs of the person's, unsandboxed.
    expect(intro.body).toContain("girano su questo Mac con i tuoi permessi, senza una sandbox di sistema");
    expect(intro.body).toContain("Installa solo app di cui ti fidi");
    // The page's isolation is the page's alone.
    expect(intro.body).toContain("L'isolamento riguarda la pagina, non gli strumenti locali.");
    expect(intro.specs).toContainEqual(["Dopo l'installazione", "gli strumenti locali girano con i tuoi permessi"]);
  });
});

describe("settingsTarget and the App section", () => {
  it("opens App at its pages and keeps every other target as it was", () => {
    expect(settingsTarget("apps")).toEqual({ section: "apps" });
    expect(settingsTarget("apps/detail/video-editor")).toEqual({ section: "apps", appPath: "detail/video-editor" });
    expect(settingsTarget("apps/updates")).toEqual({ section: "apps", appPath: "updates" });
    expect(settingsTarget("apps/mine")).toEqual({ section: "apps", appPath: "mine" });
    expect(settingsTarget("apps/included")).toEqual({ section: "apps", appPath: "included" });
    expect(settingsTarget(appsAt("creativity"))).toEqual({ section: "apps", appPath: "creativity" });
    expect(settingsTarget(providersAt("claude:work"))).toEqual({ section: "providers", account: "claude:work" });
    expect(settingsTarget("styles/claude:work")).toEqual({ section: "styles" });
    expect(settingsTarget("connect")).toEqual({ section: "connect" });
    expect(settingsTarget("nowhere")).toEqual({});
  });
  it("places App right after Connect, and its search rows on the pages they live on", () => {
    const ids = SECTIONS.map((section) => section.id);
    expect(ids.indexOf("apps")).toBe(ids.indexOf("connect") + 1);
    expect(SECTIONS.find((section) => section.id === "apps")).toMatchObject({ label: "App", icon: "stApps", group: "Agents" });
    const rows = SEARCH.filter((entry) => entry.section === "apps").map((entry) => entry.id);
    expect(rows).not.toContain("apps-store");
    expect(rows).toEqual(expect.arrayContaining(["apps-mine", "apps-updates", "apps-folder", "apps-built", "apps-included", "app-plan"]));
    for (const row of rows) expect(APP_ROW_PATHS[row]).toBeDefined();
    // Connect keeps only its cards.
    expect(SEARCH.filter((entry) => entry.section === "connect").map((entry) => entry.title)).toEqual(["Connect"]);
  });
  it("turns a path into the Store's stack", () => {
    expect(parseStorePath(undefined)).toEqual({ stack: [{ name: "mine" }], install: false });
    expect(parseStorePath("detail/video-editor")).toEqual({ stack: [{ name: "mine" }, { name: "detail", id: "video-editor" }], install: false });
    expect(parseStorePath("updates").stack).toEqual([{ name: "updates" }]);
    expect(parseStorePath("development").stack).toEqual([{ name: "mine" }]);
    expect(parseStorePath("folder")).toEqual({ stack: [{ name: "mine" }], install: true });
    expect(parseStorePath("detail/%E0%A4%A")).toEqual({ stack: [{ name: "mine" }, { name: "detail", id: "%E0%A4%A" }], install: false });
  });
});

describe("isConnectCard", () => {
  const connection = (patch: { appId?: string; auth: WalletAuth; secretNames?: string[]; missingSecrets?: string[] }) => ({ secretNames: [], missingSecrets: [], ...patch });
  it("keeps standalone services and mixed apps in Connect, and leaves credential-less local apps to App", () => {
    const deck = [
      { id: "github", ...connection({ auth: "oauth" }) },
      { id: "local-script", ...connection({ auth: "none" }) },
      { id: "video-editor", ...connection({ appId: "video-editor", auth: "none" }) },
      { id: "meteo-oauth", ...connection({ appId: "meteo", auth: "oauth" }) },
      { id: "meteo-key", ...connection({ appId: "meteo", auth: "none", secretNames: ["METEO_KEY"] }) },
      { id: "meteo-missing", ...connection({ appId: "meteo", auth: "none", missingSecrets: ["METEO_KEY"] }) },
    ];
    expect(deck.filter((entry) => isConnectCard(entry)).map((entry) => entry.id)).toEqual(["github", "local-script", "meteo-oauth", "meteo-key", "meteo-missing"]);
  });
});

describe("SafeMarkdown", () => {
  it("parses headings, lists, quotes and inline marks into data, never HTML", () => {
    const blocks = parseMarkdown("## Novità\n\n- **Nuovo** export\n- `weblayer_bake`\n\n1. uno\n2. due\n\n> citazione\n\nTesto *corsivo* <script>alert(1)</script>");
    expect(blocks.map((block) => block.t)).toEqual(["h", "ul", "ol", "quote", "p"]);
    const last = blocks.at(-1)!;
    expect(last.t === "p" && last.c.some((node) => node.t === "text" && node.v.includes("<script>"))).toBe(true);
  });
  it("keeps only https links", () => {
    expect(parseInline("[sito](https://cadrega.example)")).toEqual([{ t: "link", href: "https://cadrega.example", c: [{ t: "text", v: "sito" }] }]);
    expect(parseInline("[x](javascript:alert(1))").some((node) => node.t === "link")).toBe(false);
    expect(parseInline("[x](http://insecure.example)")).toEqual([{ t: "text", v: "x" }]);
    expect(safeHref("data:text/html,hi")).toBeUndefined();
  });
});
