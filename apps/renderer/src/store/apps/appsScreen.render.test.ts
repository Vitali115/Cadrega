import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@cadrega/client";
import { CERTIFIED_APPS, type AppEntry } from "@cadrega/contracts";

vi.hoisted(() => {
  const query = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  (globalThis as any).matchMedia = query;
  (globalThis as any).window ??= globalThis;
});
import { appsStore } from "../../settings/appsStore";
import { walletStore } from "../../settings/walletStore";
import { AppsScreen } from "./AppsScreen";
import { PreviewFacts } from "./MyApps";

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
const videoEditor: AppEntry = {
  id: "video-editor",
  name: "Video Editor",
  description: "Montaggio con gli agenti, su FilmCraft.",
  tier: "installed",
  enabled: true,
  surfaces: { tab: { label: "Video Editor" } },
  opensAs: "tab",
  openTarget: { kind: "package", appId: "video-editor" },
  agent: { mcp: "app_video_editor", toolCount: 1, toolList: [{ name: "project_status", readOnly: true }], skills: ["video-editor"] },
  needs: {},
  providers: ["claude", "codex"],
  color: "#339cff",
  current: "a1",
  next: "a2",
  versions: [
    { id: "a1", createdAt: 1, version: "0.1.0" },
    { id: "a2", createdAt: 2, version: "0.2.0" },
  ],
  nextWidens: ["the address https://api.example.net"],
  reaches: ["http://127.0.0.1:47821"],
  sizeBytes: 57_094_950,
  store: {
    icon: "/app-store/video-editor/a1/store/icon.png",
    tagline: "Montaggio con gli agenti, su FilmCraft",
    category: "creativity",
    description: "**Un montatore vero.** <img src=x onerror=alert(1)>",
    media: [
      { kind: "video", src: "/app-store/video-editor/a1/store/preview.mp4", poster: "/app-store/video-editor/a1/store/preview.jpg" },
      { kind: "image", src: "/app-store/video-editor/a1/store/gallery.png", caption: "Tutti i progetti" },
    ],
    story: { eyebrow: "In evidenza", title: "Video Editor su FilmCraft", body: "Testo." },
    changelog: [{ version: "0.2.0", date: "2026-12-06", notes: "- Export più veloce" }],
    repository: "https://github.com/example/video-editor",
  },
};

/** An app whose page shows in the chat when an agent calls it, and one only agents use. */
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
const helper: AppEntry = { ...excalidraw, id: "helper", name: "Helper", description: "Solo strumenti.", opensAs: "agents" };
const everything = [...certified, videoEditor, excalidraw, helper];
const JARGON = /MCP|ui:\/\/|plugin\.json|mcp\.json|com\.cadrega|CSP|Superfici|Agent Plugins/;

function draw(path: string, entries: AppEntry[] = [...certified, videoEditor], connections: { id: string; catalogId: string }[] = []) {
  const client = new Client({ request: async () => null, subscribe: () => () => {}, storeAssetURL: (asset: string) => `${asset}?token=t` } as any);
  appsStore(client).apps.set(entries);
  walletStore(client).state.set({ available: true, connections: connections as any });
  return renderToStaticMarkup(createElement(AppsScreen, { client, initialPath: path }));
}

/** One headless look at each page of the section: it draws, from real entries only. */
describe("AppsScreen", () => {
  it("opens on My Apps with installation and Connect in the rail", () => {
    const html = draw("");
    const rail = html.split("</nav>")[0]!;
    for (const word of ["Le mie App", "Installa da cartella o Git…", "Connect"]) expect(rail).toContain(word);
    expect(rail).not.toMatch(/Scopri|Creatività|Sviluppo|Incluse|Aggiornamenti|type="search"/);
    expect(html).toContain("Costruisci le tue app con il tuo agente");
    expect(html).toContain("Chiedi a qualsiasi agente in Cadrega");
    // Assets go through the transport's token.
    expect(html).toContain("/app-store/video-editor/a1/store/icon.png?token=t");
  });
  it("draws an app's page with its derived permissions, media and changelog, and no markup from the package", () => {
    const html = draw("detail/video-editor");
    for (const word of ["Permessi e sandbox", "Informazioni", "Novità", "Versione 0.2.0", "Approva", "app_video_editor", "Anteprima", "Tutti i progetti", "57,1"]) expect(html).toContain(word);
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    // A short single-line description stays unclipped without a toggle button.
    expect(html).toContain('class="ax-dt-text is-open"');
    expect(html).not.toContain("Mostra di più");
  });
  it("draws My apps, Updates and the included apps, with the one switch on the turn plan", () => {
    const mine = draw("mine");
    expect(mine).toContain("App installate");
    expect(mine).toContain("App create dall&#x27;agente");
    expect(mine).toContain("Sperimentale");
    const included = draw("included");
    expect((included.match(/role="switch"/g) ?? []).length).toBe(1);
    expect(included).toContain('data-setting="app-plan"');
    const updates = draw("updates");
    expect(updates).toContain("Chiede di più della versione in uso.");
    expect(draw("updates", certified)).toContain("Tutte le app sono aggiornate");
  });
  it("keeps installed apps and the empty state visible without showcase shelves", () => {
    const html = draw("", everything, [{ id: "conn-notion", catalogId: "notion" }]);
    for (const word of ["Video Editor", "Excalidraw", "Helper"]) expect(html).toContain(word);
    const empty = draw("", certified);
    expect(empty).toContain("App installate");
    for (const page of [html, empty]) expect(page).not.toMatch(/Da provare|Servizi in Connect|ax-hero-track|Ottieni/);
  });
  it("says how each app opens, on its page and in My apps", () => {
    const chat = draw("detail/excalidraw", everything);
    for (const word of ["Si apre", "In chat", "Come si apre", "Si apre dentro la chat, quando la chiedi all&#x27;agente.", "Si apre in chat quando la chiedi all&#x27;agente"]) expect(chat).toContain(word);
    const agents = draw("detail/helper", everything);
    expect(agents).toContain("Attiva per gli agenti");
    expect(agents).toContain(">Agenti<");
    const tab = draw("detail/video-editor", everything);
    expect(tab).toContain("In una scheda");
    expect(tab).toContain("Dettagli tecnici");
    const mine = draw("mine", everything);
    const row = (name: string) => mine.split('class="ax-my-row').find((part) => part.includes(`>${name}</button>`))?.split("</section>")[0] ?? "";
    expect(row("Video Editor")).toContain("Si apre in una scheda");
    expect(row("Video Editor")).toContain(">Apri</button>");
    expect(row("Excalidraw")).toContain("Si apre in chat quando la chiedi all&#x27;agente");
    expect(row("Excalidraw")).not.toContain(">Apri</button>");
    expect(row("Helper")).toContain("Attiva per gli agenti");
    expect(row("Helper")).not.toContain(">Apri</button>");
  });
  it("speaks without jargon on every page a person reads", () => {
    for (const path of ["", "mine", "included", "updates", "detail/video-editor", "detail/excalidraw", "detail/helper", "detail/canvas"]) expect(draw(path, everything)).not.toMatch(JARGON);
  });
  it("tells what a package would bring in plain words, the technical facts on request", () => {
    const preview = { stagingId: "00000000-0000-4000-8000-000000000000", name: "Meteo", description: "", format: "agent-plugins" as const, servers: [{ name: "meteo", kind: "stdio" as const, address: "./bin/meteo", missing: [], inClear: [] }], skills: [], surfaces: ["tab"], chatgptOnly: false, problems: [], reaches: [] };
    const withPage = renderToStaticMarkup(createElement(PreviewFacts, { preview: { ...preview, page: "web/index.html" } }));
    expect(withPage).toContain("in una scheda");
    expect(withPage).toContain("Dettagli tecnici");
    expect(withPage).not.toMatch(JARGON);
    expect(withPage).not.toContain("web/index.html");
    expect(renderToStaticMarkup(createElement(PreviewFacts, { preview }))).toContain("lo vedi dopo l&#x27;installazione");
  });
  it("draws a page for an included app, and says when an app is not there", () => {
    const memory = draw("detail/memory");
    expect(memory).toContain("Configura");
    // Every provider an app can run on (contracts' APP_PROVIDERS, OpenCode the sixth since Wave 9, Mistral Vibe the seventh).
    expect(memory).toContain("Claude, Codex, Grok +4");
    expect(draw("detail/nothing-here")).toContain("Quest&#x27;app non c&#x27;è più");
  });
});
