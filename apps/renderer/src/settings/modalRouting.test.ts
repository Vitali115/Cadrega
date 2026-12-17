import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PANELS, VIEWS, mountOf, peersOf, viewPanel, type PanelId } from "./modalPanels";
import {
  MODAL_GROUPS,
  MODAL_SECTIONS,
  SEARCH,
  WELCOME_ROW,
  SECTIONS,
  WALLET_VIEW,
  addressOf,
  firstTab,
  isModalSection,
  isWalletRoute,
  keepSection,
  keptSection,
  modalSection,
  routeAddress,
  searchSettings,
  settingsRoute,
  settingsTarget,
  tabOr,
  walletAt,
  type ModalSection,
  type SettingsSection,
} from "./sections";

/**
 * Settings as a modal: its ten sections, where every address Cadrega has ever said opens it, and
 * the search over every row. The last group holds the search and the panels together: a result
 * goes to a tab (sections.ts `SEARCH[].at`), and the panel of that tab (modalPanels.ts `PANELS`)
 * must be the one whose source draws the row. A row moved to another tab or another file moves here too.
 */

describe("the modal's sections", () => {
  it("are ten, in Italian, in four groups with no headings", () => {
    expect(MODAL_SECTIONS.map((s) => [s.id, s.label, s.icon])).toEqual([
      ["appearance", "Aspetto", "stPalette"],
      ["voice", "Voce", "stVoice"],
      ["moveset", "Gesti e Panoramica", "cxGrid"],
      ["notifications", "Notifiche", "bell"],
      ["history", "Chat e memoria", "clock"],
      ["bots", "Bot", "stBots"],
      ["providers", "Provider e modelli", "stModels"],
      ["orchestra", "Orchestra", "orchestra"],
      ["connect-apps", "Connect e App", "connect"],
      ["computer", "Computer e dispositivi", "laptop"],
    ]);
    expect(MODAL_GROUPS.map((group) => group.map((s) => s.id))).toEqual([
      ["appearance", "voice", "moveset", "notifications"],
      ["history", "bots"],
      ["providers", "orchestra", "connect-apps"],
      ["computer"],
    ]);
  });

  it("have these tabs, by id and by name", () => {
    const tabs = Object.fromEntries(MODAL_SECTIONS.map((s) => [s.id, s.tabs.map((t) => `${t.id}=${t.label}`)]));
    expect(tabs).toEqual({
      appearance: ["tema=Tema", "stile=Stile", "interfaccia=Interfaccia"],
      voice: ["voce=Chat vocale", "dettatura=Dettatura", "pill=Pill"],
      moveset: ["gesti=Gesti", "panoramica=Panoramica"],
      notifications: ["categorie=Categorie", "limiti=Limiti", "quiete=Quiete"],
      history: ["memoria=Memoria", "titoli=Titoli e trascrizione", "archivio=Archivio"],
      bots: [],
      providers: ["account=Account", "modelli=Modelli", "versioni=Versioni"],
      orchestra: ["grandezza=Grandezza", "lavoro=Mentre lavorano", "account=Account"],
      "connect-apps": ["connect=Connect", "incluse=Incluse", "app=App"],
      computer: ["questo-mac=Questo Mac", "altri-computer=Altri computer", "dispositivo=Dispositivo"],
    });
    expect(modalSection("history").views).toEqual([expect.objectContaining({ id: "import", label: "Importa chat", tab: "archivio" })]);
    // The Wallet is a view of «Connect e App», entered from its Connect tab, laid out in the whole panel.
    expect(modalSection("connect-apps").views).toEqual([expect.objectContaining({ id: "wallet", label: "Wallet", tab: "connect", full: true })]);
    expect(WALLET_VIEW).toBe("wallet");
    expect(firstTab("bots")).toBeUndefined();
    // Gesti e Panoramica opens on the gestures.
    expect(firstTab("moveset")).toBe("gesti");
    expect(tabOr("moveset", undefined)).toBe("gesti");
    expect(tabOr("moveset", "panoramica")).toBe("panoramica");
    expect(tabOr("voice", "pill")).toBe("pill");
    expect(tabOr("voice", "nowhere")).toBe("voce");
    expect(isModalSection("connect-apps")).toBe(true);
    expect(isModalSection("connect")).toBe(false);
  });
});

describe("where an address opens Settings", () => {
  it("opens each of the seventeen old pages where the modal shows it", () => {
    const routes: Record<string, object> = {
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
      "providers/claude:work": { section: "providers", tab: "account", account: "claude:work" },
      models: { section: "providers", tab: "modelli" },
      orchestra: { section: "orchestra", tab: "grandezza" },
      connect: { section: "connect-apps", tab: "connect", subView: "wallet" },
      "connect-settings": { section: "connect-apps", tab: "connect" },
      "connect-apps": { section: "connect-apps", tab: "connect" },
      apps: { section: "connect-apps", tab: "app" },
      "apps/detail/video-editor": { section: "connect-apps", tab: "app", appPath: "detail/video-editor" },
      "apps/updates": { section: "connect-apps", tab: "app", appPath: "updates" },
      "apps/included": { section: "connect-apps", tab: "incluse", appPath: "included" },
      computer: { section: "computer", tab: "questo-mac" },
      device: { section: "computer", tab: "dispositivo" },
    };
    for (const [address, route] of Object.entries(routes)) expect(settingsRoute(address), address).toEqual(route);
    // Every page the old sidebar listed is among them.
    for (const page of SECTIONS) expect(routes[page.id], page.id).toBeDefined();
    // A tab the route names is one the section has; a view, one of its views.
    for (const [address, route] of Object.entries(routes)) {
      const { section, tab, subView } = route as { section: ModalSection; tab?: string; subView?: string };
      const def = modalSection(section);
      if (tab) expect(def.tabs.map((t) => t.id), address).toContain(tab);
      else expect(def.tabs, address).toEqual([]);
      if (subView) expect(def.views.map((v) => v.id), address).toContain(subView);
    }
  });

  it("opens the Wallet inside the modal for «connect», as a view of «Connect e App»", () => {
    const wallet = { section: "connect-apps", tab: "connect", subView: "wallet" };
    expect(settingsRoute("connect")).toEqual(wallet);
    expect(settingsRoute(walletAt())).toEqual(wallet);
    expect(settingsRoute(walletAt({ connectionId: "vercel-1" }))).toEqual({ ...wallet, wallet: { connectionId: "vercel-1" } });
    expect(settingsRoute(walletAt({ catalogId: "gmail" }))).toEqual({ ...wallet, wallet: { catalogId: "gmail" } });
    // An id may hold a slash; a card or a service said without its id is the Wallet on its cards.
    expect(settingsRoute(walletAt({ connectionId: "a/b" }))).toEqual({ ...wallet, wallet: { connectionId: "a/b" } });
    expect(settingsRoute("connect/card")).toEqual(wallet);
    expect(settingsRoute("connect/nowhere/x")).toEqual(wallet);
    // The same place by the modal's own name.
    expect(settingsRoute("connect-apps/wallet")).toEqual(wallet);
    expect(settingsRoute("connect-apps/connect/wallet")).toEqual(wallet);
    expect(settingsRoute("connect-apps/wallet/card/vercel-1")).toEqual({ ...wallet, wallet: { connectionId: "vercel-1" } });
    expect(settingsRoute("connect-apps/connect/wallet/catalog/gmail")).toEqual({ ...wallet, wallet: { catalogId: "gmail" } });
    // Said back, the Wallet is «connect», «connect/card/<id>», «connect/catalog/<id>»: what the rest of Cadrega says.
    for (const to of [undefined, { connectionId: "a/b" }, { catalogId: "x" }]) {
      expect(walletAt(to)).toMatch(/^connect(\/|$)/);
      expect(routeAddress(settingsRoute(walletAt(to))!)).toBe(walletAt(to));
    }
    expect(routeAddress(settingsRoute("connect-apps/wallet/card/vercel-1")!)).toBe("connect/card/vercel-1");
    // Every route is a place of the modal: none is drawn over the whole window.
    for (const s of [...MODAL_SECTIONS.map((m) => m.id as string), ...SECTIONS.map((m) => m.id as string), "connect-settings", "connect/card/x", "connect/catalog/y", "connect-apps/wallet"]) {
      const route = settingsRoute(s)!;
      expect(Object.keys(route), s).not.toContain("fullScreenWallet");
      expect(isModalSection(route.section), s).toBe(true);
      // Only «connect» (and the view's own name) is the Wallet's view; «Connect e App» itself is its list.
      expect(isWalletRoute(route), s).toBe(s === "connect" || s.startsWith("connect/") || s === "connect-apps/wallet");
    }
    expect(settingsRoute("connect-settings")).toEqual({ section: "connect-apps", tab: "connect" });
    expect(routeAddress(settingsRoute("connect-settings")!)).toBe("connect-apps/connect");
    expect(routeAddress(settingsRoute("connect-apps/connect")!)).toBe("connect-apps/connect");
  });

  it("opens a place of the modal by its own name", () => {
    expect(settingsRoute("appearance/stile")).toEqual({ section: "appearance", tab: "stile" });
    expect(settingsRoute("history/archivio/import")).toEqual({ section: "history", tab: "archivio", subView: "import" });
    expect(settingsRoute("history/import")).toEqual({ section: "history", tab: "archivio", subView: "import" });
    expect(settingsRoute("providers/modelli")).toEqual({ section: "providers", tab: "modelli" });
    expect(settingsRoute("providers/account/claude:work")).toEqual({ section: "providers", tab: "account", account: "claude:work" });
    expect(settingsRoute("connect-apps/app/updates")).toEqual({ section: "connect-apps", tab: "app", appPath: "updates" });
    expect(settingsRoute("connect-apps/incluse")).toEqual({ section: "connect-apps", tab: "incluse" });
    expect(settingsRoute("bots/deleted-bots")).toEqual({ section: "bots", row: "deleted-bots" });
    // A row by its name is shown on the tab it is in.
    expect(settingsRoute("notifications/notifications-dnd")).toEqual({ section: "notifications", tab: "quiete", row: "notifications-dnd" });
    expect(settingsRoute("voice/pill")).toEqual({ section: "voice", tab: "pill" });
    // Gesti e Panoramica: the section and its two tabs by name, a row of the quality on the Panoramica's.
    expect(settingsRoute("moveset")).toEqual({ section: "moveset", tab: "gesti" });
    expect(settingsRoute("moveset/gesti")).toEqual({ section: "moveset", tab: "gesti" });
    expect(settingsRoute("moveset/panoramica")).toEqual({ section: "moveset", tab: "panoramica" });
    expect(settingsRoute("moveset/panoramica-quality")).toEqual({ section: "moveset", tab: "panoramica", row: "panoramica-quality" });
    expect(settingsRoute("moveset/panoramica-spaces")).toEqual({ section: "moveset", tab: "gesti", row: "panoramica-spaces" });
    // An old page takes nothing after its name, and an unknown address is nowhere.
    expect(settingsRoute("styles/claude:work")).toEqual({ section: "appearance", tab: "stile" });
    expect(settingsRoute("nowhere")).toBeUndefined();
    expect(settingsRoute("nowhere/tema")).toBeUndefined();
    expect(settingsRoute(undefined)).toBeUndefined();
    expect(settingsRoute("")).toBeUndefined();
  });

  it("says a route back as an address that opens the same place", () => {
    const addresses = [...SECTIONS.map((s) => s.id as string), "connect-settings", "connect-apps", "connect-apps/connect", "connect-apps/wallet", "providers/claude:work", "apps/updates", "apps/included", "connect/card/x", "connect/catalog/y", "history/archivio/import", "voice/dettatura"];
    for (const address of addresses) {
      const route = settingsRoute(address)!;
      expect(settingsRoute(routeAddress(route)), address).toEqual(route);
    }
  });

  it("keeps the address vocabulary as it was said", () => {
    expect(settingsTarget("notifications")).toEqual({ section: "notifications" });
    expect(settingsTarget("providers/claude:work")).toEqual({ section: "providers", account: "claude:work" });
    expect(settingsTarget("apps/detail/video-editor")).toEqual({ section: "apps", appPath: "detail/video-editor" });
    expect(settingsTarget("connect")).toEqual({ section: "connect" });
    expect(settingsTarget("connect/card/x")).toEqual({ section: "connect" });
    expect(settingsTarget("connect-apps/app/updates")).toEqual({ section: "connect-apps" });
    expect(settingsTarget("styles/claude:work")).toEqual({ section: "styles" });
    expect(settingsTarget("nowhere")).toEqual({});
    expect(addressOf("providers", "claude:work")).toBe("providers/claude:work");
    expect(addressOf("apps", undefined, "updates")).toBe("apps/updates");
    expect(addressOf("styles", "claude:work", "updates")).toBe("styles");
  });

  it("never opens anew on the Wallet's view", () => {
    const fields = new Map<string, string>();
    const store = { getItem: (key: string) => fields.get(key) ?? null, setItem: (key: string, value: string) => void fields.set(key, value) };
    expect(keptSection(store)).toBeUndefined();
    keepSection("orchestra", store);
    expect(keptSection(store)).toBe("orchestra");
    keepSection("connect-apps", store);
    expect(keptSection(store)).toBe("connect-apps");
    // Asked to keep it, or kept by an earlier build: the modal on «Connect e App».
    keepSection("connect", store);
    expect(keptSection(store)).toBe("connect-apps");
    fields.set("cadrega.settings.section", "connect");
    expect(keptSection(store)).toBe("connect-apps");
    expect(settingsRoute(keptSection(store))).toEqual({ section: "connect-apps", tab: "connect" });
    fields.set("cadrega.settings.section", "removed-section");
    expect(keptSection(store)).toBeUndefined();
  });
});

describe("the search", () => {
  const rows = (query: string) => searchSettings(query, 400);
  const row = (query: string, id: string) => rows(query).find((hit) => hit.kind === "row" && hit.row === id);

  it("gives every row a place the modal has", () => {
    for (const entry of SEARCH) {
      const def = modalSection(entry.at.section);
      if (def.tabs.length) expect(def.tabs.map((t) => t.id), entry.id).toContain(entry.at.tab);
      else expect(entry.at.tab, entry.id).toBeUndefined();
      if (entry.at.subView) expect(def.views.map((v) => v.id), entry.id).toContain(entry.at.subView);
    }
    // The rows that moved with the modal.
    const at = (id: string) => SEARCH.find((e) => e.id === id)!.at;
    expect(at("styles")).toEqual({ section: "appearance", tab: "stile" });
    expect(at("font")).toEqual({ section: "appearance", tab: "interfaccia" });
    expect(at("auto-titles")).toEqual({ section: "history", tab: "titoli" });
    expect(at("transcript-view")).toEqual({ section: "history", tab: "titoli" });
    expect(at("default-model")).toEqual({ section: "providers", tab: "modelli" });
    expect(at("device-enabled")).toEqual({ section: "computer", tab: "dispositivo" });
    expect(at("computer-detail")).toEqual({ section: "computer", tab: "altri-computer" });
    expect(at("archived-chats")).toEqual({ section: "history", tab: "archivio" });
    expect(at("import-link")).toEqual({ section: "history", tab: "archivio", subView: "import" });
    expect(at("deleted-bots")).toEqual({ section: "bots" });
    expect(at("wallet-cards")).toEqual({ section: "connect-apps", tab: "connect" });
    expect(at("apps-included")).toEqual({ section: "connect-apps", tab: "incluse" });
    expect(at("apps-updates")).toEqual({ section: "connect-apps", tab: "app" });
    expect(at("orchestra-budget")).toEqual({ section: "orchestra", tab: "lavoro" });
    expect(at("notifications-dnd")).toEqual({ section: "notifications", tab: "quiete" });
    expect(at("dictation-engine")).toEqual({ section: "voice", tab: "dettatura" });
    // Gesti e Panoramica: the three gestures on its first tab, the quality's rows on the second.
    for (const id of ["double-command", "moveset-walk", "panoramica-spaces"]) expect(at(id), id).toEqual({ section: "moveset", tab: "gesti" });
    for (const id of ["panoramica-quality", "panoramica-live", "panoramica-rate", "panoramica-budget"]) expect(at(id), id).toEqual({ section: "moveset", tab: "panoramica" });
    expect(at("device-connected")).toEqual({ section: "computer", tab: "dispositivo" });
    // The orb's look has no setting any more: nothing to find.
    expect(SEARCH.some((e) => e.id === "voice-look")).toBe(false);
  });

  it("finds every row by its own title, with where it goes", () => {
    for (const entry of SEARCH) {
      const hit = rows(entry.title).find((h) => h.kind === "row" && h.row === entry.id && h.title === entry.title);
      expect(hit, entry.title).toBeDefined();
      expect(hit!.at).toEqual(entry.at);
      // «Benvenuto» goes nowhere in the modal: its result says what it does instead.
      if (entry.id === WELCOME_ROW) expect(hit!.where).toBe("Apre il benvenuto");
      else expect(hit!.where.startsWith(modalSection(entry.at.section).label), entry.title).toBe(true);
    }
    expect(row("budget", "orchestra-budget")?.where).toBe("Orchestra › Mentre lavorano");
    expect(row("importa link", "import-link")?.where).toBe("Chat e memoria › Importa chat");
    expect(row("eliminati", "deleted-bots")?.where).toBe("Bot");
    expect(row("su e giù", "panoramica-spaces")?.where).toBe("Gesti e Panoramica › Gesti");
    // A row of App says the page of App it lives on.
    expect(row("aggiornamenti app", "apps-updates")?.appPath).toBe("updates");
    expect(row("incluse", "apps-included")?.appPath).toBe("included");
  });

  it("understands Italian and English, with or without accents", () => {
    expect(row("do not disturb", "notifications-dnd")?.at).toEqual({ section: "notifications", tab: "quiete" });
    expect(row("non disturbare", "notifications-dnd")).toBeDefined();
    expect(row("qualita", "panoramica-quality")?.where).toBe("Gesti e Panoramica › Panoramica");
    expect(row("QUALITÀ", "panoramica-quality")).toBeDefined();
    expect(row("quality", "panoramica-quality")).toBeDefined();
    expect(row("dark theme", "dark-theme")).toBeDefined();
    expect(row("tema scuro", "dark-theme")).toBeDefined();
    expect(row("archived", "archived-chats")).toBeDefined();
    expect(row("dictation", "dictation-engine")).toBeDefined();
    expect(row("wallet", "wallet-cards")).toBeDefined();
    expect(rows("zzzz nothing")).toEqual([]);
    expect(rows("   ")).toEqual([]);
  });

  it("finds sections, tabs and inner views by their names, a section before its rows", () => {
    expect(rows("appearance")[0]).toMatchObject({ kind: "section", title: "Aspetto", at: { section: "appearance", tab: "tema" } });
    expect(rows("orchestra")[0]).toMatchObject({ kind: "section", title: "Orchestra" });
    expect(rows("versioni").find((h) => h.kind === "tab")).toMatchObject({ title: "Versioni", where: "Provider e modelli", at: { section: "providers", tab: "versioni" } });
    expect(rows("versions").find((h) => h.kind === "tab" && h.at.tab === "versioni")).toBeDefined();
    expect(rows("importa").find((h) => h.kind === "view")).toMatchObject({ title: "Importa chat", at: { section: "history", tab: "archivio", subView: "import" } });
    // The Wallet by its name: the view; the row «Connect» stays the list of services it is entered from.
    expect(rows("wallet").find((h) => h.kind === "view")).toMatchObject({ title: "Wallet", where: "Connect e App", at: { section: "connect-apps", tab: "connect", subView: "wallet" } });
    expect(rows("portafoglio").find((h) => h.kind === "view" && h.at.subView === "wallet")).toBeDefined();
    expect(rows("mentre lavorano")[0]).toMatchObject({ kind: "tab", at: { section: "orchestra", tab: "lavoro" } });
    // No more than it is asked for.
    expect(searchSettings("a", 5)).toHaveLength(5);
  });
});

describe("the panels of the tabs", () => {
  /** Where each panel's rows are written (their `id` or `data-setting`). */
  const SOURCES: Record<PanelId, string[]> = {
    appearance: ["../AppearanceSettings.tsx", "./LanguageRow.tsx", "./StyleSettings.tsx"],
    styles: ["./StyleSettings.tsx"],
    voice: ["../voice/VoiceSettings.tsx", "../voice/DictationSettings.tsx"],
    moveset: ["./MovesetSettings.tsx", "./PanoramicaQuality.tsx"],
    notifications: ["./NotificationSettings.tsx", "./notificationRows.ts"],
    history: ["./HistorySettings.tsx", "./ChatTitles.tsx", "./TitleWriterLines.tsx", "./ArchivedChats.tsx"],
    "archived-chats": ["./ArchivedChats.tsx"],
    import: ["./ImportSettings.tsx"],
    bots: ["../bots/BotsSettings.tsx", "../bots/DeletedBotsSettings.tsx"],
    providers: ["../ProviderSettings.tsx", "../AntigravitySetup.tsx", "./ProviderVersions.tsx", "./DefaultModels.tsx"],
    models: ["./DefaultModels.tsx"],
    orchestra: ["./OrchestraSettings.tsx", "./OrchestraSize.tsx", "./OrchestraBudget.tsx", "./OrchestraAccounts.tsx"],
    connect: ["./ConnectAppsSettings.tsx", "../store/apps/StoreHome.tsx", "../store/apps/MyApps.tsx", "../store/apps/AppsScreen.tsx", "../store/apps/AppUpdates.tsx", "../store/apps/AppDetail.tsx"],
    "apps-included": ["../store/apps/StoreHome.tsx", "../store/apps/MyApps.tsx"],
    apps: ["../store/apps/StoreHome.tsx", "../store/apps/MyApps.tsx", "../store/apps/AppsScreen.tsx", "../store/apps/AppUpdates.tsx", "../store/apps/AppDetail.tsx"],
    computer: ["./ComputerSettings.tsx", "./DeviceSettings.tsx"],
    device: ["./DeviceSettings.tsx"],
  };
  /** Rows named from two values at once (`${mode}-${key}`), which no pattern of the source tells apart. */
  const COMPOSED: Partial<Record<PanelId, RegExp>> = { appearance: /^(dark|light)-(accent|surface|ink)$/ };
  const text = new Map<PanelId, string>();
  const source = (panel: PanelId) => {
    if (!text.has(panel)) text.set(panel, SOURCES[panel].map((file) => readFileSync(new URL(file, import.meta.url), "utf8")).join("\n"));
    return text.get(panel)!;
  };
  /** Whether the panel's source writes the row: by name, or by a name it builds («glass-${part}», «${mode}-theme»). */
  const draws = (panel: PanelId, id: string) => {
    const code = source(panel);
    if (code.includes(`"${id}"`)) return true;
    if (COMPOSED[panel]?.test(id)) return true;
    for (const [, template] of code.matchAll(/`([^`\n]*\$\{[^`\n]*)`/g)) {
      const fixed = template!.replace(/\$\{[^}]*\}/g, "");
      // A name with too little of its own would stand for any row.
      if (fixed.length < 4 || !/^[a-z0-9${}().\-_ ]+$/i.test(template!)) continue;
      const pattern = template!.split(/\$\{[^}]*\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[a-z0-9-]+");
      if (new RegExp(`^${pattern}$`).test(id)) return true;
    }
    return false;
  };

  it("draw every tab of every section", () => {
    for (const def of MODAL_SECTIONS) {
      expect(Object.keys(PANELS[def.id]), def.id).toEqual(def.tabs.length ? def.tabs.map((t) => t.id) : [""]);
      for (const tab of Object.keys(PANELS[def.id])) expect(SOURCES[mountOf(def.id, tab).panel], `${def.id}/${tab}`).toBeDefined();
      for (const view of Object.keys(VIEWS[def.id] ?? {})) expect(def.views.map((v) => v.id), def.id).toContain(view);
    }
    expect(viewPanel("history", "import")).toBe("import");
    expect(viewPanel("history", null)).toBeUndefined();
    expect(viewPanel("voice", "import")).toBeUndefined();
    expect(mountOf("bots", "").panel).toBe("bots");
    expect(mountOf("connect-apps", "app")).toEqual({ panel: "connect" });
    // The tabs of one panel: Voce's three, Aspetto's three.
    expect(peersOf("voice", "pill").map((p) => p.id)).toEqual(["voce", "dettatura", "pill"]);
    expect(peersOf("appearance", "tema").map((p) => p.id)).toEqual(["tema", "stile", "interfaccia"]);
    expect(peersOf("appearance", "stile").map((p) => p.id)).toEqual(["tema", "stile", "interfaccia"]);
  });

  it("begin a tab of a shared page at a row that page draws", () => {
    for (const def of MODAL_SECTIONS)
      for (const [tab, mount] of Object.entries(PANELS[def.id])) {
        if (mount.anchor) expect(draws(mount.panel, mount.anchor), `${def.id}/${tab}: ${mount.anchor}`).toBe(true);
        // A page several tabs share by places has one tab at most that begins at its top (a panel that draws its own tabs has no places).
        if (peersOf(def.id, tab).some((peer) => peer.anchor)) expect(peersOf(def.id, tab).filter((peer) => !peer.anchor).length, `${def.id}/${tab}`).toBeLessThanOrEqual(1);
      }
  });

  it("draw the row of every search result on the tab the result goes to", () => {
    const missing: string[] = [];
    for (const entry of SEARCH) {
      // Not a row of any panel: the welcome itself, opened from its result (Settings.tsx `openHit`).
      if (entry.id === WELCOME_ROW) continue;
      const { section, tab, subView } = entry.at;
      const panel = viewPanel(section, subView ?? null) ?? mountOf(section, tab ?? "").panel;
      if (draws(panel, entry.id)) continue;
      missing.push(`${entry.id} → ${section}/${tab ?? ""}${subView ? `/${subView}` : ""} (${panel})`);
    }
    expect(missing).toEqual([]);
    // The check does see a row that is not there.
    expect(draws("voice", "orchestra-budget")).toBe(false);
    expect(draws("appearance", "dark-nothing")).toBe(false);
  });

  it("keeps the old pages' addresses out of the modal's own names", () => {
    const old: SettingsSection[] = ["styles", "models", "apps", "device", "deleted-bots", "archived-chats", "import", "connect"];
    for (const id of old) expect(isModalSection(id), id).toBe(false);
  });
});
