// The modules' stylesheets first, in the order they had when every mode was imported here:
// the modes' code loads on demand, their stylesheets do not (styles/prelude.ts).
import "./styles/prelude";
import { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { IS_CHAT_OVERLAY } from "./chatOverlay";
import { IS_PILL } from "./pill/bridge";
import { IS_PIP } from "./pip/bridge";
import { SURFACE, shell } from "./surfaces/bridge";
import { loadSettings } from "./settings/loadSettings";
import { setSettingsOpener } from "./settings/settingsOpener";
import { setOnboardingOpener } from "./onboarding/onboardingOpener";
import { followWindowMedia } from "./surfaces/media";
import { clearClasses, surfaceBroke } from "./surfaces/guard";
import { loadKeptDrafts } from "./surfaces/memory";
import { firstLook } from "./surfaces/firstLook";
import { applyLanguagePreference, initRuntimeLocale } from "@cadrega/i18n";
import { applyAppearance } from "./appearance";
import { applyWindowChrome } from "./windowChrome";
import "./fonts/inter.css";
import "./design.css";
import "./runtime.css";
import "./theme-light.generated.css";
import "./theme.css";
import "./bots/bots.css";
import "./model-picker.css";
import "./voice/voice.css";
import "./styles/shapes.css";

initRuntimeLocale(window.cadregaDesktop?.systemLocales ?? (typeof navigator !== "undefined" ? navigator.languages : undefined));
document.documentElement.lang = applyLanguagePreference(window.cadregaDesktop?.language);

const App = lazy(() => import("./App").then((m) => ({ default: m.App })));
const ChatOverlayApp = lazy(() => import("./ChatOverlayApp").then((m) => ({ default: m.ChatOverlayApp })));
const PillApp = lazy(() => import("./pill/PillApp").then((m) => ({ default: m.PillApp })));
const PipApp = lazy(() => import("./pip/PipApp").then((m) => ({ default: m.PipApp })));
const ChatSurface = lazy(() => import("./surfaces/ChatSurface").then((m) => ({ default: m.ChatSurface })));
const TabSurface = lazy(() => import("./surfaces/TabSurface").then((m) => ({ default: m.TabSurface })));
const BotSurface = lazy(() => import("./surfaces/BotSurface").then((m) => ({ default: m.BotSurface })));
const BotCreateSurface = lazy(() => import("./surfaces/BotCreateSurface").then((m) => ({ default: m.BotCreateSurface })));
const SettingsSurface = lazy(() => {
  // Start the panel alongside the shell. CatalogSurface still owns its fallback and errors,
  // so the client and the shell listeners can mount while the panel is loading.
  void loadSettings().catch(() => {});
  return import("./surfaces/SettingsSurface").then((m) => ({ default: m.SettingsSurface }));
});
const OverlaySurface = lazy(() => import("./surfaces/OverlaySurface").then((m) => ({ default: m.OverlaySurface })));
const ComposerSurface = lazy(() => import("./surfaces/ComposerSurface").then((m) => ({ default: m.ComposerSurface })));
const PreviewSurface = lazy(() => import("./surfaces/PreviewSurface").then((m) => ({ default: m.PreviewSurface })));
const CallSurface = lazy(() => import("./surfaces/CallSurface").then((m) => ({ default: m.CallSurface })));
const NotchSurface = lazy(() => import("./surfaces/NotchSurface").then((m) => ({ default: m.NotchSurface })));
const ActivitySurface = lazy(() => import("./surfaces/ActivitySurface").then((m) => ({ default: m.ActivitySurface })));
const FacesSurface = lazy(() => import("./surfaces/FacesSurface").then((m) => ({ default: m.FacesSurface })));
const IslandSurface = lazy(() => import("./surfaces/IslandSurface").then((m) => ({ default: m.IslandSurface })));
const DiffIsland = lazy(() => import("./surfaces/DiffIsland").then((m) => ({ default: m.DiffIsland })));
const EditIsland = lazy(() => import("./surfaces/EditIsland").then((m) => ({ default: m.EditIsland })));

// Windows and Linux: no room for traffic lights that are not there, the system's controls kept clear (windowChrome.ts).
applyWindowChrome(document.documentElement, window.cadregaDesktop);
// A piece of the window answers its stylesheets' media queries for the whole window.
if (SURFACE) followWindowMedia();
// Settings is a surface of its own in the native shell: a control far from it asks the shell (CatalogSurface.tsx).
if (SURFACE) setSettingsOpener((section) => void shell.request({ action: "settings.open", section }).catch(() => {}));
// The welcome is a layer over the whole window there (OverlaySurface.tsx, kind «onboarding»):
// Settings makes way first, as in the app's own window.
if (SURFACE)
  setOnboardingOpener((options) => {
    void shell.request({ action: "settings.close" }).catch(() => {});
    void shell
      .request({ action: "overlay.open", kind: "onboarding", args: { manual: options?.manual ?? true, ...(options?.provider ? { provider: options.provider } : {}) } })
      .catch(() => {});
  });
// A piece the shell draws under is clear from its first frame, and stays clear whatever
// happens to its tree (surfaces/guard.tsx).
const clear = clearClasses(SURFACE);
document.body.classList.add(...clear);
const pip = IS_PIP && window.cadregaDesktop?.pip;
if (pip) pip.on("language", (choice) => {
  if (typeof choice === "string") document.documentElement.lang = applyLanguagePreference(choice);
});
const pill = IS_PILL && window.cadregaDesktop?.pill;
const chatOverlay = IS_CHAT_OVERLAY && window.cadregaDesktop?.chat;
if (clear.length || pip || pill || chatOverlay) document.documentElement.classList.add("clear-window");
// A page the shell shows from its first frame (a panel's «Nuova scheda», a chat's Immagini) opens
// in the look this Mac's pages last had, or stays clear over the shell's ground until it has one
// (surfaces/firstLook.ts, index.html): never Cadrega's default grey first. Every other page shows at once.
firstLook(!!SURFACE && !clear.length && !pip && !pill && !chatOverlay, applyAppearance);
/** A piece of the native shell's window (docs/shell.md), or the whole app as today. */
const surface = () => {
  switch (SURFACE?.surface) {
    case "chat":
      return <ChatSurface conversationId={SURFACE.conversation} />;
    case "tab":
      return <TabSurface tabId={SURFACE.tab} conversationId={SURFACE.conversation} />;
    case "bot":
      return <BotSurface conversationId={SURFACE.conversation} />;
    case "bot-create":
      return <BotCreateSurface visit={Number(SURFACE.visit)} />;
    case "settings":
      return <SettingsSurface initialSection={SURFACE.section} />;
    case "overlay":
      return <OverlaySurface />;
    case "composer":
      return <ComposerSurface />;
    case "preview":
      return <PreviewSurface />;
    case "activity":
      return <ActivitySurface />;
    case "notch":
      return <NotchSurface />;
    case "call":
      return <CallSurface />;
    case "faces":
      return <FacesSurface />;
    case "island":
      if (SURFACE.kind === "diff") return <DiffIsland conversationId={SURFACE.conversation} />;
      if (SURFACE.kind === "edit") return <EditIsland conversationId={SURFACE.conversation} itemId={SURFACE.item} />;
      return <IslandSurface conversationId={SURFACE.conversation} itemId={SURFACE.item} />;
    default:
      return <App />;
  }
};
// A piece whose whole tree breaks says why and loads again (surfaces/guard.tsx); the app's own
// window keeps React's default.
const name = SURFACE ? SURFACE.surface : "";
const mount = () =>
  createRoot(
    document.getElementById("root")!,
    SURFACE ? { onUncaughtError: (error, info) => void surfaceBroke(name, error, info.componentStack) } : {},
  ).render(
    <Suspense fallback={null}>
      {pip ? <PipApp /> : pill ? <PillApp /> : chatOverlay ? <ChatOverlayApp /> : surface()}
    </Suspense>,
  );
// Another Computer's composer page inside this window (P5): its drafts kept on this Mac first,
// within a bounded wait (surfaces/memory.ts `loadKeptDrafts`); every other page at once.
if (SURFACE?.surface === "composer" && (window as { cadregaDesktop?: { drafts?: unknown } }).cadregaDesktop?.drafts) void loadKeptDrafts().finally(mount);
else mount();
