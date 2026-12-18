import { applyLanguagePreference, getLanguagePreference, initRuntimeLocale } from "@cadrega/i18n";
import { personEnvironment } from "../../shared/src/person-environment";
import { nodeShellPrefix } from "../../shared/src/processes";
import { prepareHeadlessEnvironment } from "./person-environment";
import { InternalStorageError } from "../../persistence/src/errors";
import { InvalidStorageRow } from "../../persistence/src/stored-row";
import { startWithStorage } from "./startup-read";
import { logStrayRejections } from "./stray-rejections";
import { keepFromEnding } from "../../terminal/src/held";
import { cleanup } from "../../shared/src/cleanup";
import { forkLink, SocketLink } from "../../shared/src/desktop-link";
import { CORE_READY_PREFIX, type CoreReady } from "../../contracts/src/shell";
import { WIRE_VERSION } from "../../contracts/src/wire";
import { SUBJECT_REFUSAL_STATUS, type SubjectRefusal } from "../../contracts/src/continuity";
import { BOT_REFUSAL_STATUS, type BotRefusal } from "../../contracts/src/bot-door";
import { FOLDER_REFUSAL_STATUS, type FolderRefusal } from "../../contracts/src/folders";
import { BROWSER_DOOR_COMMANDS, BROWSER_REFUSAL_STATUS, type BrowserRefusal } from "../../contracts/src/browser-door";
import { askerOf, BrowserRemoteService, peerOf, selfOf, type BrowserAsker } from "./browser-remote";
import { DataFolderTaken, buildOf, clearCoreRecord, coreRunFolder, holdDataFolder, lockHolder, releaseDataFolder, releaseOf, writeCoreRecord } from "./resident";
import { answerConnectProof, remoteCredentialOf } from "./connect-proof";
import { connectHost, serveConnectOnLink } from "./connect-host";
import { projectIds } from "./project-ids";
import { destinationReserved, providerHomes } from "./reserved";
import { CORE_SHUTDOWN_MS } from "./shutdown";
import { allowsMethod, coreRoute } from "../../shared/src/core-routes";
import type { RequestActor } from "./folder-rule";
import type { EnvironmentSnapshot, MobileNotice, Push } from "@cadrega/contracts";
import { mobileRpcAllowed, pushReaches, requestActor } from "./request-actor";
import { mobileBotVoiceAllowed, remoteVersions } from "./remote-commands";
import { MobilePushService, type MobileNoticeTarget, type MobilePushHostBridge } from "./mobile-push";
import { MobilePushSettingsStore } from "./mobile-push-settings";
import { sidebarDocument, workspaceDocument } from "./shared-documents";
import { canvasPosterBridge, canvasPreviewBridge, canvasRenderBridge } from "./canvas-render";
import { CanvasShow, setVisualAppearance } from "./canvas-show";
import { jsonFile as documentFile } from "./json-file";
import { WidgetStreams } from "./widget-stream";
import { CanvasPreviews } from "./canvas-previews";
import { sendDownload } from "./zip";
import { ArtifactPinStore } from "./artifact-pins";
import { createServer, type ServerResponse } from "node:http";
import { refuse, socketClient, streamClient, type LiveClient, type LiveMessage } from "./live-socket";
import { CatalogHub } from "./catalog-stream";
import { machineOnDemand } from "./machine";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, readFile, writeFile, rename } from "node:fs/promises";
import { resolve, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir, hostname, userInfo } from "node:os";
import { defaultBotsRoot } from "./bot-workspace";
import { defaultChatsRoot, projectsPlace } from "./chat-workspace";
import { readConnectSettings, thisMacName, type ConnectSettings } from "../../connect/src/app-files";
import { jobsSwitched, servePeerRoute } from "./peer-route";
import { wireRoad } from "./peer-wiring";
import { PEER_JOBS_SWITCHED } from "@cadrega/contracts";
import { cadregaProjectsRoot } from "./folder-rule";
import { WorkspaceWorker } from "../../workspace/src/client";
import { forkNativeInWorker } from "../../providers/src/fork-client";
import { HistorySearch } from "../../semantic/src/service";
import { answerHistory } from "../../history-cli/src/args";
import { existsSync, realpathSync } from "node:fs";
import { Storage } from "../../persistence/src/client";
import { Engine } from "./engine";
import { TerminalService } from "../../terminal/src/service";
import { ImagineService } from "./imagine/service";
import { codexVoiceAuth } from "../../providers/src/voice-auth";
import { agentCommands, agentQuote, agentShellNote } from "../../providers/src/agent-commands";
import { AttachmentStore } from "./attachments";
import { CanvasStore } from "./canvas";
import { runCanvasTool, serveCanvasMcp } from "./canvas-mcp";
import { SpazioStore } from "./spazio";
import { StyleStore } from "./styles";
import { AppService } from "./apps/service";
import { certifiedAppCosts, certifiedAppTools } from "./apps/costs";
import { appsRoute } from "./apps/mcp";
import { routinesRoute } from "./routines/mcp";
import { ROUTINES_PATH } from "@cadrega/contracts";
import { AppViews } from "./apps/views";
import { noSealer, walletDesktopBridge } from "./wallet/seal";
import { WalletService } from "./wallet/service";
import { serveBotsMcp } from "./bots-mcp";
import { serveOrchestraMcp } from "./orchestra-mcp";
import { serveComputersMcp } from "./computers-mcp";
import { serveTurnMcp } from "./turn-plan";
import { DictationService } from "./dictation/service";
import { DictationError } from "./dictation/errors";
import { dictationCleaners } from "./dictation/cleaners";
import { titleClaudeEnvironment, titleCleaners, titleEnvironment, titleGenerators, writeTitle, type TitleWriter } from "./title-writers";
import {
  DEFAULT_CLAUDE_ACCOUNT,
  MAX_CANVAS_ASSET_BYTES,
  MAX_EDITABLE_FILE_BYTES,
  MAX_VOICE_BYTES,
  appearanceSchema,
  type Appearance,
  botsSettingsSchema,
  orchestraSettingsSchema, notificationSettingsSchema, notificationLedgerSchema,
  historySettingsSchema,
  voiceSettingsSchema,
  deviceSettingsSchema,
  dictationEngineSchema,
  commandSchema,
  loadoutSchema,
  sidebarStateSchema,
  stashSchema,
  workspaceStateSchema,
styleSheet, } from "@cadrega/contracts";
import { CodexAccounts } from "../../providers/src/codex-accounts";
import { ClaudeAccounts } from "../../providers/src/claude-accounts";
import { claudeEnvironment } from "../../providers/src/claude-instance";
import { instanceId, providerInstanceSchema } from "@cadrega/contracts";
import { Catalog } from "../../providers/src/catalog";
import { codex } from "../../providers/src/codex";
import { claude } from "../../providers/src/claude";
import { meta } from "../../providers/src/meta";
import { grok } from "../../providers/src/grok";
import { antigravity } from "../../providers/src/antigravity";
import { opencode } from "../../providers/src/opencode";
import { mistral } from "../../providers/src/mistral";
import { probeMistral } from "../../providers/src/mistral-protocol";
import { AntigravityService } from "./antigravity";
import { AntigravityAccounts } from "../../providers/src/antigravity-accounts";
import { AppUpdateService } from "./app-update";
import { OnboardingService } from "./onboarding";
import { ProviderBinaries } from "./provider-binaries";
import { bindProviderBinaries } from "../../providers/src/provider-binary";
import { setClaudeSdkInstallDir } from "../../providers/src/claude-sdk";
import { ProviderVersionService } from "./provider-versions";
import { followAccounts } from "./accounts-changed";
import { demo, demoUsage } from "../../providers/src/demo";
import { browserCoreBridge } from "../../browser/src/core-bridge";
import { checkoutBranch } from "./git-branch";
import { UsageService } from "./usage/service";
import { MistralUsage } from "./usage/mistral";
import { PullRequestService } from "./pull-requests/service";
import { branchPullRequest, currentBranch, openDetails, processRunner, pullRequestContext, viewPullRequest } from "./pull-requests/github";
import { servePullRequestsMcp } from "./pull-requests/mcp";
import { DeviceService } from "./device/DeviceService";
import { serveDevicesMcp } from "./device/devices-mcp";
import { UsageScanner } from "./usage/scanner";
import { readGrokUsage } from "../../providers/src/usage";
import { serveImportMcp } from "./import/mcp";
import { testWire } from "./test-wire";
import { rendererFile } from "./static-path";
// Monotonic offsets from Node startup, including module loading. Keep stderr
// quiet by default and record only fixed phase names and milliseconds.
const startup: string[] = [];
const startupMark = process.env.CADREGA_BENCH_STARTUP === "1"
  ? (phase: string) => { startup.push(`${phase}=${Math.round(performance.now())}`); }
  : undefined;
startupMark?.("server");
const here = dirname(fileURLToPath(import.meta.url));
const cli = new URL(import.meta.url).searchParams;
if (cli.has("headless")) prepareHeadlessEnvironment(process.env);
initRuntimeLocale(process.env.CADREGA_SYSTEM_LOCALES?.split(",") ?? [Intl.DateTimeFormat().resolvedOptions().locale]);
delete process.env.CADREGA_SYSTEM_LOCALES;
const shielded = process.env.CADREGA_CHECK_CORE === "1";
const dataDir = resolve(process.env.CADREGA_DATA_DIR ?? ".cadrega");
await mkdir(dataDir, { recursive: true, mode: 0o700 });
/** The folder's real path: what core.json and the Connect proof name it by (a copy is another). */
const realDataDir = realpathSync(dataDir);
// The folder is this core's before anything is written in it (docs/connect.md).
try {
  // A keeper that goes while this core lives has let go of the folder: not one more write, so no
  // closing in order (that writes): the core ends here, as a kill would end it, and SQLite's
  // journal keeps whatever was in flight whole. A new core is not let in while this one lives
  // (resident.ts), but this one must not outlive its right to the folder either.
  await holdDataFolder(dataDir, undefined, () => {
    console.error("Cadrega core: the data folder's lock keeper went; this core ends now.");
    process.exit(70);
  });
} catch (error) {
  if (!(error instanceof DataFolderTaken)) throw error;
  console.error(`Cadrega core: ${error.message}; this one goes.`);
  process.exit(73);
}
// Working files with the person's content (dictation's clean-up): this core's own folder in the
// data folder, never the shared temporary one (resident.ts `coreRunFolder`; a check's data, and so
// this folder, is inside the check's own).
const coreRun = (() => {
  try {
    return coreRunFolder(dataDir);
  } catch (error) {
    console.error(`Cadrega core: ${(error as Error).message}; dictation's clean-up works in the data folder itself.`);
    return dataDir;
  }
})();
// A core that outlives the window that started it (docs/connect.md): stdin's end, a hangup or
// a closed pipe are not its end; only SIGTERM, SIGINT or being asked. The shell decides and
// says so; the agents' processes do not inherit it.
const resident = process.env.CADREGA_CORE_RESIDENT === "1";
delete process.env.CADREGA_CORE_RESIDENT;
// A check's other wire (scripts/connect/guscio-check.mjs): the integer this core says it speaks,
// so that a paired Mac finds it «versione diversa». A repository's switch: a bundle's shell never
// passes it on (apps/shell/src/installation.rs, REPOSITORY_ONLY), and the agents' processes do not
// inherit it.
const wire = testWire(process.env.CADREGA_TEST_WIRE) ?? WIRE_VERSION;
delete process.env.CADREGA_TEST_WIRE;
if (resident) {
  process.on("SIGHUP", () => {});
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
}
const archive = join(dataDir, "cadrega.sqlite");
const storage = new Storage(
  archive,
  join(here, "persistence-worker.mjs"),
);
const workspaceService = new WorkspaceWorker(join(here, "workspace-worker.mjs"), dataDir);
const previousFileSaves = await workspaceService.drafts.previous().catch(error => {
  console.error("Could not list unconfirmed file saves", error);
  return null;
});
const attachments = new AttachmentStore(join(dataDir, "attachments"));
// Images and videos made straight from a prompt, kept with the attachments (docs/immagini.md).

// Handed to Claude as an additional directory: it must exist from the start.
await mkdir(attachments.root, { recursive: true, mode: 0o700 });
// Canvas artifacts live beside attachments, each in its own folder, never in a project.
const canvasStore = new CanvasStore(join(dataDir, "artifacts"));
await mkdir(canvasStore.root, { recursive: true, mode: 0o700 });
// The desktop process, for what only Electron can do: the app's forked us and speaks over
// IPC, or the native shell started us and its helper connects to the socket it named, again
// after a restart (docs/shell.md, "Resilience").
const desktopSocket = process.env.CADREGA_DESKTOP_LINK
  ? await SocketLink.listen(resolve(process.env.CADREGA_DESKTOP_LINK), {
      ...(Number(process.env.CADREGA_DESKTOP_LINK_WAIT_MS) > 0 ? { wait: Number(process.env.CADREGA_DESKTOP_LINK_WAIT_MS) } : {}),
    })
  : undefined;
const desktop = process.env.CADREGA_DESKTOP_BROWSER === "1" ? (desktopSocket ?? forkLink()) : undefined;
const coreStartedAt = Date.now();
/** The kind of Mac this core runs on (machine.ts): asked when its host's first authenticated hello
 *  says it (connect-host.ts `machine`), never at the start; its pages hear it once known. */
const machine = machineOnDemand(shielded, undefined, (line) => console.error(line));
/**
 * «Raggiungibile» (docs/connect.md, «Il Computer dall'app»): this Mac's Connect host, a child of
 * this core while Cadrega is open, started and stopped as the settings say: read once by the core
 * at its start (below, once its address is known), then whenever the helper asks over the desktop
 * link. A standalone core opts in explicitly through the CLI.
 */
const headlessBridge = cli.get("bridge");
const headlessName = cli.get("name") ?? undefined;
const connect = desktop || headlessBridge
  ? connectHost({
      ...(headlessBridge ? { headless: { bridge: headlessBridge, name: headlessName, fingerprint: (key: string) => console.log(`Connect fingerprint: ${key}`) } } : {}),
      dataDir: realDataDir,
      connectBundle: join(here, "../connect/connect.mjs"),
      // The app's own core: its host may open the direct road, unless the person switched it off.
      // Never a shielded check's core (check-core.cjs takes only the host's exact invocation, and a
      // check listens on nothing of this Mac's network).
      direct: !shielded,
      // The host forwards with the remote credential and gives it to the windows of other Macs:
      // what comes through it is the remote actor (request-actor.ts). The core's own token never
      // leaves this Mac.
      record: () => ({ url: origin, remote: remoteToken, pid: process.pid, dataDir: realDataDir, build: buildOf(join(here, "core.mjs")), release: releaseOf(join(here, "core.mjs")), wire, startedAt: coreStartedAt }),
      machine: () => machine.ask(),
      log: (line) => console.error(line),
    })
  : undefined;
// Delivery 2: this Mac's own page asks where the «Cadrega projects» folder is (only the core knows the
// layout), and says when the owner's folders for the other Computers changed: read again now.
if (desktop && connect)
  serveConnectOnLink(desktop, connect, {
    cadrega: async () => {
      const path = await cadregaRoot();
      return path === null ? null : { path, made: !!(await lstat(path).catch(() => undefined))?.isDirectory() };
    },
    changed: () => engine.placesChanged(),
  });
const canvasVisual = desktop ? canvasRenderBridge(desktop, () => origin, canvasStore.assetKey, join(dataDir, "evidence", "canvas")) : undefined;
// Board previews for the canvas's gutter and grid, made by the desktop when asked.
const canvasPreviews = new CanvasPreviews(canvasStore, canvasVisual && desktop ? canvasPreviewBridge(desktop) : undefined, () => origin, (push) => canvasStore.announce(push));
// Pages shown in the chat: measured and stilled by the same desktop previewer.
// CADREGA_VISUAL_STILLS=0 shows visuals unmeasured and without stills, for diagnosis.
const canvasShow = new CanvasShow(canvasStore, canvasVisual && desktop && process.env.CADREGA_VISUAL_STILLS !== "0" ? canvasPosterBridge(desktop) : undefined, () => origin, join(dataDir, "widgets"));
// Spazio's pages, one file each; their tools ride on the canvas MCP server.
const spazioStore = new SpazioStore(join(dataDir, "spazio", "pages"));
// The look of the app: custom styles, one file each; their tools ride on the same server.
const styleStore = new StyleStore(join(dataDir, "styles"));
// Artefatti v3: the pins of widgets and media, which have no document of their own.
const artifactPins = new ArtifactPinStore(join(dataDir, "artifact-pins.json"));
const canvasMcp = await serveCanvasMcp(canvasStore, canvasVisual, canvasShow, spazioStore, styleStore);
// Which apps are on; each stays in its own service (docs/apps.md).
const apps = new AppService(join(dataDir, "apps"), certifiedAppCosts, undefined, certifiedAppTools);
await apps.load();
// Sign-ins for the person's own services: sealed by the desktop process, used through a loopback proxy.
const walletDesktop = desktop && !shielded ? walletDesktopBridge(
  desktop, process.argv.includes("--native-wallet") ? desktopSocket?.wallet : undefined,
) : undefined;
// Its failing must not stop the app: chats work without it, and the page says it is unavailable.
const wallet = await WalletService.open({
  directory: join(dataDir, "wallet"),
  sealer: walletDesktop?.sealer ?? noSealer,
  open: async (url) => {
    // A test window's script follows the address itself, so no tab opens on the person's screen.
    if (process.env.CADREGA_WALLET_NO_BROWSER === "1") return;
    if (!walletDesktop) throw new Error("There is no browser to open the sign-in in.");
    await walletDesktop.open(url);
  },
  ...(process.env.CADREGA_WALLET_CLIENT_METADATA_URL ? { clientMetadataUrl: process.env.CADREGA_WALLET_CLIENT_METADATA_URL } : {}),
  ...(process.env.CADREGA_WALLET_CALLBACK_PORT ? { callbackPort: Number(process.env.CADREGA_WALLET_CALLBACK_PORT) } : {}),
}).catch((error) => {
  console.error("Wallet is unavailable", error);
  return undefined;
});
let serverOrigin = "";
const appViews = wallet
  ? new AppViews(apps, wallet, join(dataDir, "apps"), () => serverOrigin, async (url) => {
      if (process.env.CADREGA_WALLET_NO_BROWSER === "1") return;
      if (!walletDesktop) throw new Error("There is no browser to open the address in.");
      await walletDesktop.open(url);
    }, walletDesktop?.checkPage, walletDesktop?.prepareView, walletDesktop?.revokePeers)
  : undefined;
if (wallet && appViews) {
  apps.attachWallet(wallet);
  wallet.appsRoute = appsRoute(apps, appViews);
  wallet.onUiCall = (conversationId, connection, tool, args, result) => appViews.recordCall(conversationId, connection, tool, args, result);
}
// Widgets drawn while the agent writes them (docs/visivi.md).
const widgetStreams = new WidgetStreams(process.env.CADREGA_WIDGET_ENTER === "none" ? "none" : "progressive");
// Bots message each other through the core; the engine answers the calls.
const botsMcp = await serveBotsMcp();
// Chats that agents start and follow (docs/orchestra.md); the engine answers the calls.
const orchestraMcp = await serveOrchestraMcp();
// Work entrusted to another Computer (delivery 4); the engine answers the calls, for chats where Connect has a paired Computer.
const computersMcp = await serveComputersMcp();
// The turn plan (docs/piano-di-turno.md): the list of steps an agent keeps; the engine keeps each run's.
const turnMcp = await serveTurnMcp();
// Codex chats brought in by an agent, at the person's word (docs/import.md); the engine answers the calls.
const importMcp = process.env.CADREGA_IMPORT === "0" ? undefined : await serveImportMcp();
const terminals = shielded ? undefined : await TerminalService.create(dataDir);
// What a provider's session held is ended with it (held.ts), never a managed terminal's process.
if (terminals) keepFromEnding(() => terminals.ownProcesses());
const defaultCwd = process.env.CADREGA_WORKSPACE ?? process.cwd();
// Native credentials and sessions never live in a project or Cadrega's journal.
setClaudeSdkInstallDir(join(dataDir, "runtime", "claude-sdk"));
const demoMode = process.env.CADREGA_DEMO === "1";
// Collaudo already supplies a private HOME. A development demo may still have the real one.
const isolatedHome = demoMode ? (homedir() === userInfo().homedir ? join(dataDir, "home") : homedir()) : undefined;
const providerBinaries = new ProviderBinaries(dataDir);
await providerBinaries.load();
bindProviderBinaries(provider => providerBinaries.get(provider));
const homesOfProviders = providerHomes(dataDir);
const codexAccountsRoot = homesOfProviders.codex;
const accounts = new CodexAccounts(codexAccountsRoot);
await accounts.init();
const claudeAccountsRoot = homesOfProviders.claude;
const claudeAccounts = new ClaudeAccounts(claudeAccountsRoot);
await claudeAccounts.init();
if (wallet) {
  const enabled = <T extends { enabled: boolean }>(list: T[]) => list.filter((account) => account.enabled);
  wallet.accounts = {
    files: () => ({
      // Without a folder of its own, the default account reads ~/.claude.json, beside its folder and not in it.
      claude: enabled(claudeAccounts.homes()).map((account) => (account.instanceId === DEFAULT_CLAUDE_ACCOUNT && !personEnvironment().CLAUDE_CONFIG_DIR?.trim() ? join(homedir(), ".claude.json") : join(account.home, ".claude.json"))),
      codex: enabled(accounts.homes()).map((account) => join(account.home, "config.toml")),
    }),
    claudeEnvironments: () => enabled(claudeAccounts.homes()).flatMap((account) => {
      const launch = claudeAccounts.resolve(account.instanceId);
      return launch.kind === "apiKey" ? [] : [claudeEnvironment(launch)];
    }),
  };
}
const antigravityRoot = demoMode ? join(dataDir, "antigravity") : homesOfProviders.antigravity;
const antigravityService = new AntigravityService({
  cwd: defaultCwd,
  root: antigravityRoot,
});
// Every Gemini account, the first being the sign-in in `<root>/profile` as it always was
// (`antigravity:default`, nothing moved); the others each in a folder of their own.
const antigravityAccounts = new AntigravityAccounts({
  root: antigravityRoot,
  env: antigravityService.env,
  first: antigravityService,
  service: (env) => new AntigravityService({ cwd: defaultCwd, root: antigravityRoot, env }),
});
await antigravityAccounts.init();
const catalog = new Catalog(defaultCwd, process.env.CADREGA_DEMO === "1", accounts, claudeAccounts, antigravityService.env, antigravityAccounts);
// Whether the providers' commands have newer versions (docs/notch.md): read from disk, the
// channels asked once a day and when Settings › Providers opens, including Collaudo.
const versionsOffline = shielded || process.env.CADREGA_PROVIDER_VERSIONS === "0";
const providerVersions = new ProviderVersionService({
  dataDir,
  offline: versionsOffline,
  readOnly: shielded,
  isolatedHome,
  binaries: providerBinaries,
  antigravityStatus: () => antigravityService.status(),
  // Reuse the engine's active-session and concurrent sign-in guards.
  installAntigravity: async (onInstalling): Promise<unknown> => {
    antigravityService.onInstalling = onInstalling;
    try {
      return await engine.request({ method: "antigravity.install" });
    } finally {
      antigravityService.onInstalling = undefined;
    }
  },
  onInstalledChanged: async () => {
    catalog.invalidate();
    await catalog.list(true).catch(() => {});
    accountsChanged();
  },
});
providerVersions.start();
const appUpdate = new AppUpdateService({ dataDir, offline: versionsOffline || demoMode, runningAppImage: !!process.env.APPIMAGE });
appUpdate.start();
// An account changed, in any of its services: the catalog made anew, then every window told
// (the engine's, once made): `followAccounts`, the one hook for all of them.
let accountsChanged = () => {};
followAccounts(catalog, () => accountsChanged(), [antigravityAccounts, accounts, claudeAccounts]);
// Late provider results update the same catalog. Windows read it again.
catalog.onLate = () => accountsChanged();
// Images and videos made straight from a prompt, kept with the attachments (docs/immagini.md).
const imagine = new ImagineService({
  file: join(dataDir, "imagine", "generations.json"),
  attachments,
  fake: process.env.CADREGA_IMAGINE_FAKE === "1",
  // GPT Image reads the ChatGPT token of the chosen Codex account, as dictation does.
  codexAuth: async (id) => {
    const lease = accounts.acquire(providerInstanceSchema.parse(id));
    try {
      await accounts.verifyHome(lease.launch);
      const auth = await codexVoiceAuth(defaultCwd, false, lease.launch);
      return auth && { token: auth.token };
    } finally {
      lease.release();
    }
  },
});
await imagine.load();
// Limits and tokens per provider account, read through each account's own CLI
// and from the CLIs' transcripts (docs/usage.md). CADREGA_USAGE=0 turns it off;
// CADREGA_USAGE=demo keeps only the diagnostic provider's records, so smokes and
// pictures show what Orchestra's chats used without reading any real transcript.
const botsRoot = resolve(process.env.CADREGA_BOTS_DIR ?? defaultBotsRoot(homedir(), process.platform));
const chatsRoot = resolve(process.env.CADREGA_CHATS_DIR ?? defaultChatsRoot(homedir()));
/**
 * Delivery 2: the «Cadrega projects» folder (folder-rule.ts `cadregaProjectsRoot`): the destination
 * chosen on this Computer's page, else the place this installation's layout gives (chat-workspace.ts
 * `projectsPlace`), read at each use.
 */
async function cadregaRoot(settings?: ConnectSettings): Promise<string | null> {
  const saved = settings ?? (await readConnectSettings(dataDir));
  return cadregaProjectsRoot(saved.projects, projectsPlace({ chatsRoot, dataDir }), destinationReserved(dataDir));
}
const grokHome = personEnvironment().GROK_HOME?.trim() || join(homedir(), ".grok");
const usageDemo = process.env.CADREGA_USAGE === "demo";
// Mistral Vibe's allowance: the account its catalog probe read, else a probe of its own (usage/mistral.ts).
const mistralUsage = new MistralUsage({ probe: () => probeMistral(defaultCwd, personEnvironment()) });
catalog.onMistralAccount = (account) => mistralUsage.observed(account);
// What the diagnostic provider's turns "use" ("spesa 0.40"), where the ledger reads it.
const demoSessions = join(dataDir, "usage", "demo", "sessions");
const usage =
  process.env.CADREGA_USAGE === "0"
    ? undefined
    : new UsageService({
        dataDir,
        scanner: new UsageScanner(join(here, "usage-worker.mjs"), { ledgerPath: join(dataDir, "usage", "ledger.sqlite"), ratesPath: join(dataDir, "usage", "rates.json") }),
        attribution: async () => {
          const a = await storage.usageAttribution();
          return {
            conversations: a.conversations.map(({ fork, bot, ...c }) => ({
              ...c,
              ...(bot !== undefined ? { bot: { id: c.id, name: bot || "Bot" } } : {}),
              ...(fork && a.forks[fork] ? { forkOf: a.forks[fork] } : {}),
            })),
            turns: a.turns,
            home: homedir(),
            botsRoot,
            chatsRoot,
          };
        },
        // Antigravity keeps per-conversation SQLite files under each account's profile and T3 Code's folders.
        history: () => {
          const sources: Array<{ instanceId: string; provider: "demo" | "antigravity"; dir: string }> = [
            { instanceId: "demo:default", provider: "demo", dir: demoSessions },
          ];
          if (usageDemo) return sources;
          const external = personEnvironment().ANTIGRAVITY_DATA_DIR?.split(",").map((d) => d.trim()).filter(Boolean)
            ?? ["antigravity", "antigravity-cli", "antigravity-ide", "antigravity-backup"].map((d) => join(homedir(), ".gemini", d));
          const defaultProfile = join(antigravityService.env.CADREGA_ANTIGRAVITY_PROFILE_DIR ?? join(antigravityService.env.CADREGA_ANTIGRAVITY_DIR!, "profile"), "antigravity-acp");
          const seen = new Set<string>();
          const push = (instanceId: string, dir: string) => {
            const key = `${instanceId}\0${dir}`;
            if (seen.has(key)) return;
            seen.add(key);
            sources.push({ instanceId, provider: "antigravity" as const, dir });
          };
          for (const dir of [...external, defaultProfile]) push("antigravity:default", join(dir, "conversations"));
          for (const entry of antigravityAccounts.entries()) {
            push(entry.id, join(antigravityAccounts.profile(entry.id), "antigravity-acp", "conversations"));
          }
          return sources;
        },
        instances: () => usageDemo ? [] : [
          ...claudeAccounts.homes().map((h) => ({ instanceId: h.instanceId, provider: "claude" as const, transcripts: join(h.home, "projects"), enabled: h.enabled })),
          // Codex compresses old rollouts and moves archived ones: both folders count.
          ...accounts.homes().map((h) => ({ instanceId: h.instanceId, provider: "codex" as const, transcripts: [join(h.home, "sessions"), join(h.home, "archived_sessions")], enabled: h.enabled })),
          { instanceId: "grok:default", provider: "grok", transcripts: join(grokHome, "sessions"), enabled: true },
          // Its limits only: Vibe keeps no per-response record of tokens for the ledger to read.
          ...(shielded ? [] : [{ instanceId: "mistral:default", provider: "mistral" as const, transcripts: [], enabled: true }]),
        ],
        read: async (instanceId, provider) =>
          provider === "codex"
            ? accounts.readUsage(instanceId)
            : provider === "claude" ? claudeAccounts.readUsage(instanceId) : provider === "mistral" ? mistralUsage.read() : { limits: await readGrokUsage() },
      });
if (usage) demoUsage(demoSessions);
await usage?.start();
// Each chat's pull requests, read through gh from the branches its turns
// worked on (docs/pull-requests.md). CADREGA_PULL_REQUESTS=0 turns it off.
const github = processRunner();
const pullRequests =
  process.env.CADREGA_PULL_REQUESTS === "0"
    ? undefined
    : new PullRequestService({
        dataDir,
        lookup: (cwd, branch) => branchPullRequest(github, cwd, branch),
        view: (url, cwd) => viewPullRequest(github, url, cwd),
        details: (pr, cwd) => openDetails(github, pr, cwd),
        context: (pr, cwd) => pullRequestContext(github, pr, cwd),
        current: (cwd) => currentBranch(github, cwd),
        history: () => storage.workspaceBranches(),
      });
if (pullRequests) pullRequests.active = () => apps.enabled("pull-requests");
await pullRequests?.start();
// The agent's tools to register the pull requests it creates (Codex's attach_artifact).
const pullRequestsMcp = pullRequests ? await servePullRequestsMcp(pullRequests) : undefined;
const token = randomBytes(32).toString("hex"),
  scopes = new Map<string, { conversationId: string; runId: string }>();
/**
 * The remote credential (connect-proof.ts `remoteCredentialOf`): what reaches this core through
 * its Connect host is the remote actor (request-actor.ts). Derived once, here; given, already
 * derived, to the host the core starts (connect-host.ts), never printed, never in core.json.
 */
const remoteToken = remoteCredentialOf(token);
let origin = "";
/**
 * The agents' history command: the native one (crates/history-cli, built into dist/bin by
 * scripts/build.mjs) where it is, else the same pipe in Node, started by Electron as Node.
 * Named by its whole path: a provider's shell may rebuild PATH from the person's profile
 * (Claude Code's snapshot does).
 */
const historyBinary = (() => {
  const name = process.platform === "win32" ? "cadrega-history.exe" : "cadrega-history";
  return [process.env.CADREGA_HISTORY_BIN, join(here, "../bin", name), join(here, "../../target/release", name)].find((path) => path && existsSync(path));
})();
/**
 * Cadrega's own commands an agent runs (the history, the managed terminal) start with Cadrega's
 * own environment, never the agent's: an agent runs them through its shell, which has the
 * person's (NODE_OPTIONS, DYLD_*…). Outside Windows, `env -i` starts them with the two values
 * they read and nothing else (docs/shell.md, "The app bundle"); on Windows they are paths in
 * double quotes and read the two values from the session's environment
 * (providers/src/agent-commands.ts).
 */
const quote = (value: string) => agentQuote(value);
// The runtime this core runs on: Electron as Node (a bundle, the repository's fallback) needs
// ELECTRON_RUN_AS_NODE, a standalone Node (CADREGA_NODE, installation.rs `NodeRuntime`) does not
// (processes.ts `nodeShellPrefix`).
const nodeCommand = `${nodeShellPrefix()}${quote(process.execPath)}`;
const { history: historyCommand, environment: environmentCommand } = agentCommands({
  historyBinary,
  historyScript: join(here, "history.mjs"),
  environmentScript: join(here, "environment.mjs"),
  nodeCommand,
});
/** One small settings file in the data directory, replaced atomically; one it cannot read is
 * kept beside it (json-file.ts). */
const jsonFile = <T>(name: string, schema: { parse(value: unknown): T }) => documentFile(dataDir, name, schema);
const historySettings = jsonFile("history", historySettingsSchema);
const historySearch = new HistorySearch({
  database: join(dataDir, "cadrega.sqlite"),
  root: join(dataDir, "semantic"),
  workerPath: join(here, "semantic-worker.mjs"),
  measurePath: join(here, "history-measure.mjs"),
  addonPath: process.platform === "darwin" ? join(here, "../desktop/nlembed.node") : undefined,
  save: async (semantic) => historySettings.save({ ...historySettingsSchema.parse((await historySettings.get()) ?? {}), semantic }),
});
{
  const saved = await historySettings.get().catch(() => null);
  historySearch.start(saved?.semantic, saved?.enabled !== false);
}
const appearanceFile = jsonFile("appearance", appearanceSchema);
// Pages shown in the chat and the canvas take the person's theme (docs/visivi.md).
const initialAppearance = await appearanceFile.get().catch(() => null);
applyLanguagePreference(initialAppearance?.language);
setVisualAppearance(initialAppearance);
// Dispositivo (Fase A): this Mac's iOS Simulators and USB iPhones. Its settings are read here and
// nothing starts: the hub starts when a simulator is opened, agent-device only for an agent.
const devices = new DeviceService({
  dataDir,
  settingsStore: jsonFile("devices", deviceSettingsSchema),
  log: (level, message) => console[level === "info" ? "log" : level](`device: ${message}`),
});
await devices.init();
// cadrega_devices: a token per chat's provider session, given only while Dispositivo and its agent access are on.
const devicesMcp = await serveDevicesMcp(devices);
// Who transcribes a dictation and who cleans it (docs/voice.md › Dettatura).
const voiceFile = jsonFile("voice", voiceSettingsSchema);
// Who cleans a dictation, on the person's sign-ins (docs/voice.md › Dettatura).
const cleaners = dictationCleaners({
  env: personEnvironment(),
  catalog: () => catalog.list(false),
  claudeEnv: (id) => claudeEnvironment(claudeAccounts.resolve(id)),
  codexLaunch: (id) => accounts.resolve(id),
  // Where the cleaners' processes start: a folder of this core's own, outside every project.
  root: join(coreRun, "dictation"),
});
const dictation = new DictationService({
  // Not read as «no settings» when it fails: an unknown saved engine is said, not swapped for ChatGPT.
  settings: () => voiceFile.get(),
  codex: accounts,
  claude: {
    acquire: (id) => claudeAccounts.acquire(id),
    verifyHome: (launch) => claudeAccounts.verifyHome(launch),
    homes: () => claudeAccounts.homes(),
    resolve: (id) => claudeAccounts.resolve(id),
    // A usage read makes Claude Code renew the profile's sign-in before it asks.
    renew: async (id) => void (await claudeAccounts.readUsage(id, 15_000)),
  },
  catalog: () => catalog.list(false),
  antigravityProfile: antigravityService.env.CADREGA_ANTIGRAVITY_PROFILE_DIR || join(antigravityService.env.CADREGA_ANTIGRAVITY_DIR!, "profile"),
  defaultCwd,
  env: personEnvironment(),
  cleaners,
});
// Who writes a chat's title (titles.ts): instances of their own, never the dictation's, on the
// accounts of Settings › Providers alone: no key or endpoint of the person's environment.
const titleEnv = titleEnvironment(personEnvironment());
const titleWriters = titleCleaners(
  {
    env: titleEnv,
    catalog: () => catalog.list(false),
    claudeEnv: (id) => titleClaudeEnvironment(claudeAccounts.resolve(id), titleEnv),
    codexLaunch: (id) => accounts.resolve(id),
    root: join(coreRun, "titles"),
  },
  { claude: (id) => claudeAccounts.resolve(id) },
);
const notificationSettings = jsonFile("notifications", notificationSettingsSchema);
function makeMobilePush(host?: MobilePushHostBridge) {
  return new MobilePushService({
    host,
    store: new MobilePushSettingsStore(dataDir),
    desktopSettings: async () => notificationSettingsSchema.parse((await notificationSettings.read()).value ?? {}),
    sendMobileNotice,
  });
}
const mobilePush = desktop && !shielded && process.env.CADREGA_DEMO !== "1" ? makeMobilePush(connect) : undefined;
const engine = new Engine(
  storage,
  shielded ? { demo } : { codex, claude, grok, meta, antigravity, opencode, mistral, ...(process.env.CADREGA_DEMO === "1" ? { demo } : {}) },
  {
    startupMark,
    machine: machine.now,
    browser: desktop ? browserCoreBridge(desktop) : undefined,
    // Orchestra loads accounts during init, independently of the model catalog.
    ...(shielded ? { githubStatus: async () => "unknown" as const } : { accounts, claudeAccounts, antigravity: antigravityService, antigravityAccounts }),
    providerVersions,
    onboarding: new OnboardingService(dataDir),
    appUpdate,
    usage,
    // A chat's title, written beside it (docs/sidebar.md, «Il titolo»); none in the shielded core.
    ...(shielded
      ? {}
      : {
          titles: (request: Parameters<TitleWriter>[0]) => writeTitle(request, { cleaners: titleWriters, catalog: () => catalog.list(false) }),
          titleEngines: async () => titleGenerators(titleWriters, await catalog.list(false)),
          titlesClose: async () => void (await Promise.all(titleWriters.map((c) => c.drain?.()))),
        }),
    pullRequests,
    pullRequestsMcp,
    devices,
    devicesMcp,
    ...(wallet ? { wallet, routinesRoute: true } : {}),
    apps,
    ...(appViews ? { appViews } : {}),
    imagine,
    canvas: canvasStore,
    spazio: spazioStore,
    styles: styleStore,
    canvasVisual,
    canvasPreviews,
    artifactPins,
    canvasMcp,
    botsMcp,
    orchestraMcp,
    computersMcp,
    turnMcp,
    ...(importMcp ? { importMcp } : {}),
    terminals,
    workspaceService,
    streamLeases: true,
    // What a window on another Mac never reaches (folder-rule.ts): the app's data, but the
    // workspaces the core makes in it (forks' worktrees, Bots, chats without a project, imported
    // chats whose folder is gone); its Connect folder whatever holds it; the provider homes
    // Cadrega keeps.
    // The stable local id of each checkout (project-ids.ts): what a window on another Computer names a project by.
    projectIds: projectIds(dataDir),
    remoteReserved: [
      { path: dataDir, except: [join(dataDir, "worktrees"), botsRoot, join(dataDir, "bots"), chatsRoot, join(dataDir, "imports", "chats")] },
      { path: join(dataDir, "connect") },
      { path: codexAccountsRoot },
      { path: claudeAccountsRoot },
      { path: antigravityRoot },
      { path: homesOfProviders.mistral },
    ],
    forks: { root: join(dataDir, "worktrees"), native: async (seed, cwd) => {
      const lease = seed.provider === "codex" ? accounts.acquire(instanceId(seed)) : undefined;
      const claudeLease = seed.provider === "claude" ? claudeAccounts.acquire(instanceId(seed)) : undefined;
      try {
        if (lease) await accounts.verifyHome(lease.launch);
        if (claudeLease) await claudeAccounts.verifyHome(claudeLease.launch);
        return await forkNativeInWorker(join(here, "fork-worker.mjs"), seed, cwd, lease?.launch, claudeLease?.launch);
      } finally { lease?.release(); claudeLease?.release(); }
    } },
    // Codex's threads read from their homes, never written (docs/import.md); CADREGA_IMPORT=0 turns it off.
    ...(process.env.CADREGA_IMPORT === "0"
      ? {}
      : {
          imports: {
            root: join(dataDir, "imports"),
            homes: () => accounts.homes().filter((h) => h.enabled).map((h) => ({ path: h.home, label: h.name, instanceId: h.instanceId })),
          },
        }),
    defaultCwd,
    // Delivery 2: where a paired Computer may browse, choose and create folders, besides this
    // Computer's projects (folder-rule.ts `admitRemotePlace`), read at each use from the settings its
    // own window writes (connect/settings.json) and from the installation's layout.
    remoteFolders: async () => {
      const settings = await readConnectSettings(dataDir);
      return { cadrega: await cadregaRoot(settings), added: settings.projects.folderRoots, name: headlessName ?? await thisMacName(dataDir) };
    },
    botsRoot,
    legacyBotsRoot: join(dataDir, "bots"),
    chatsRoot,
    // Delivery 4: each job's own folders (its provider memory), under the core's data, owner-only.
    jobsRoot: join(dataDir, "jobs"),
    // No cap by default, as in T3 Code and Synara; one turn per conversation.
    ...(Number(process.env.CADREGA_MAX_RUNS) > 0
      ? { maxRuns: Number(process.env.CADREGA_MAX_RUNS) }
      : {}),
    catalog: (refresh) => catalog.list(refresh),
    loadout: jsonFile("loadout", loadoutSchema),
    sidebar: sidebarDocument(jsonFile("sidebar", sidebarStateSchema)),
    workspace: workspaceDocument(jsonFile("workspace", workspaceStateSchema)),
    appearance: {
      get: () => appearanceFile.get(),
      // A page shown after this gets the new theme (docs/visivi.md).
      async save(value: Appearance) {
        await appearanceFile.save(value);
        if (getLanguagePreference() !== (value.language ?? "system")) {
          applyLanguagePreference(value.language);
          desktop?.post({ type: "appearance.language", language: getLanguagePreference() });
        }
        setVisualAppearance(value);
      },
    },
    botsSettings: jsonFile("bots", botsSettingsSchema),
    notificationSettings,
    mobilePush,
    notificationLedger: jsonFile("notifications-ledger", notificationLedgerSchema),
    orchestraSettings: jsonFile("orchestra", orchestraSettingsSchema),
    historySettings,
    historySearch,
    voiceSettings: voiceFile,
    mobileBotVoiceAllowed: visitor => mobileBotVoiceAllowed(dataDir, visitor),
    voiceCallsDir: join(dataDir, "voice-calls"),
    voiceCleaners: cleaners,
    dictation,
    stash: jsonFile("stash", stashSchema),
    checkout: checkoutBranch,
    attachments: (ids) => attachments.resolve(ids),
    attachmentsRoot: attachments.root,
    // The session bridge's live trial writes here, only with CADREGA_BRIDGE_TRACE=1 (masked lines).
    diagnosticsDir: join(dataDir, "diagnostics"),
    media: attachments,
    visualStream: (itemId, input) => widgetStreams.feed(itemId, input),
    visualOf: (input) => canvasShow.recall(input),
    visualWidth: (width) => canvasShow.setWidth(width),
    visualToCanvas: async (conversationId, widget, project) => {
      const { artifactId, boards } = await canvasShow.toCanvas(
        conversationId,
        [widget],
        (tool, input) =>
          runCanvasTool(canvasStore, tool, input, canvasVisual, AbortSignal.timeout(60_000), conversationId, undefined, project),
        project,
      );
      return { artifactId, board: boards[0]!.board };
    },
    widgetSource: (sha256) => canvasShow.widgetSource(sha256),
    widgetStillFile: (input) => canvasShow.existingStill(input),
    widgetStill: (input) => canvasShow.still(input),
    history: (conversationId, runId) => {
      const key = randomBytes(32).toString("hex");
      scopes.set(key, { conversationId, runId });
      const command = historyCommand;
      const environment = environmentCommand;
      return {
        instruction: `You are working in a Cadrega conversation that can switch providers. No full transcript is injected: when this session missed turns, a short Cadrega session bridge precedes the person's message. To inspect original conversation history on demand, run ${command} ACTION, where ACTION is one of:\nstats\nturns: the table of contents, what was asked and answered in each turn\nshow --tail 10: the latest records; add --dialog for the messages alone, without tools\nshow ITEM_ID --offset 0: one record in full; --around 3 for the records beside it\nshow ITEM_ID --part PART_ID --offset 0: one typed part (input, output, progress, diff)\nsearch "terms": records with all the words; "exact words" and prefix* work\nhelp: every option\nHistory output is paged; follow nextOffset for the original complete content. This CLI is read-only.${agentShellNote()}`,
        environmentInstruction: `For long-running local development servers and watchers, use the managed terminal so it survives turn completion and is visible and stoppable in this conversation's activity summary and Terminale tab. Run: ${environment} start --command ${agentQuote("npm run dev")} --title ${agentQuote("Dev server")}. Replace the example command as needed; run it in the foreground, without nohup, &, or daemonization. It starts in the conversation workspace; use cd inside the command for a subdirectory. The call returns immediately with a terminal ID; use ${environment} read ID --offset 0 for bounded logs (continue with the returned offset), ${environment} list for live processes and listening TCP ports, and ${environment} stop ID to stop it. Do not poll idle servers indefinitely. Starting a process does not prove readiness; inspect its logs and check the service. Only start services needed for the user's task.${agentShellNote()}`,
        env: {
          ...terminals?.env(conversationId),
          CADREGA_HISTORY_URL: origin + "/history",
          CADREGA_HISTORY_TOKEN: key,
        },
        revoke: () => {
          scopes.delete(key);
        },
      };
    },
  },
);
// Routine (docs/routine.md): `cadrega_routines` on the Wallet's proxy, answering for the session's chat.
if (wallet)
  wallet.ownRoutes[ROUTINES_PATH] = routinesRoute({
    routines: engine.routines,
    currentTurn: (conversationId) => engine.currentTurnOf(conversationId),
    author: (conversationId) => ({ kind: "agent", conversationId, title: engine.titleOf(conversationId) }),
    timeZone: () => engine.routinesTimeZone(),
    computerName: () => hostname().replace(/\.local$/, ""),
  });
accountsChanged = () => engine.accountsChanged();
/**
 * One live connection: its conversation and the agent lanes it is reading. Made BEFORE anything that can
 * publish to the windows: the browser's service below answers its first read of the switch, and hears
 * this Computer's helper, while the storage is still opening (a cold start), and what it says goes
 * through this registry. Declared after the start, the first push threw before any window existed
 * and the start's guard ended the core («Avvio non riuscito: errore interno»).
 */
const clients = new Map<
  LiveClient,
  /** `asker`: a window elsewhere as its host and door name it (browser-remote.ts `askerOf`); null for any other client. */
  { actor: RequestActor; conversationId: string; clientId: string; scopes: Set<string>; asker: BrowserAsker | null; selfPin?: string }
>();
/**
 * Delivery 3 (browser-remote.ts): this Computer's browser for windows on paired Computers: the door's
 * commands and the page's own stream, decided here at each use (the switch, the page's chat, a
 * server's port), then handed to this Computer's own helper on the desktop link. Its pushes go to the
 * windows elsewhere only (remote clients of the events stream), each to its recipients: the service
 * decides per client from that client's asker (a page's holder named in full to itself alone, a copy
 * and a download to the holding window alone).
 */
/**
 * Delivery 4, the road between two cores (peer-wiring.ts): the engine first, then THE table the
 * fenced route runs (with `peer.catalog`), the link, the paired Computers and the road's own offer
 * function, handed to the engine by its one entry `attachPeer`; the road's users get them there.
 */
const { table: peerTable, link: peerLink, jobsAccepted } = wireRoad(engine, {
  dataDir,
  wire,
  release: releaseOf(join(here, "core.mjs")),
  connectBundle: join(here, "../connect/connect.mjs"),
  runDir: coreRun,
  log: (line) => console.error(line),
});
const browserRemote = new BrowserRemoteService({
  dataDir,
  ...(desktop ? { link: desktop } : {}),
  broadcast: (pushFor) => {
    for (const [client, { actor, asker }] of clients) {
      if (actor !== "remote") continue;
      const push = pushFor(asker);
      if (push) sendPush(client, actor, push as Push);
    }
  },
  environment: async (conversationId) => (await engine.request({ method: "environment.list", conversationId })) as EnvironmentSnapshot,
  chatOffered: (conversationId) => engine.chatForBrowser(conversationId),
});
// The switch «Browser da altri Computer» written by this Computer's own page: read again now (and at every use).
desktop?.onMessage((message: { type?: unknown }) => {
  if (message?.type === "connect.browser") void browserRemote.switchChanged();
  // «Lavori da altri Computer» written by this Computer's own page: the peers streaming now are told (the gate reads it at every call).
  if (message?.type === PEER_JOBS_SWITCHED) void jobsSwitched(peerTable, () => thisMacName(dataDir), jobsAccepted);
});
void browserRemote.switchChanged();
workspaceService.onDiff = (diff) => engine.workspaceUpdated(diff);
workspaceService.onChanged = (change) => engine.workspaceChanged(change);
startupMark?.("storage");
await startWithStorage(engine, storage, archive, resident ? join(dataDir, "core.log") : undefined, process.stderr.fd, true);
// The start is over (its guard ended the core on any stray error): from here an unhandled
// rejection is logged and counted and the core goes on; an uncaught exception still ends it.
logStrayRejections();
/** A window reconnects (it switches conversation, EventSource retries): its
 * folder leases outlive a short gap and are dropped only if it stays away. */
const releases = new Map<string, NodeJS.Timeout>();
/** A paired Mac's directory (`catalog=1`): catalog frames only, held apart from every other
 * client (catalog-stream.ts), so nothing else this core pushes can reach it. */
const catalogs = new CatalogHub(engine.catalogSource());
/** A page starts reading: the documents every page shows, as they are now (a page that
 * was away starts again from them), then each change after them. The answer lets it go. */
const attach = (client: LiveClient, url: URL, actor: RequestActor, asker: BrowserAsker | null, selfPin?: string) => {
  if (url.searchParams.get("catalog") === "1") return catalogs.attach(client);
  for (const push of engine.sharedState()) sendPush(client, actor, push);
  const clientId = url.searchParams.get("client") ?? "";
  if (clientId && url.searchParams.get("leases") === "1")
    sendPush(client, actor, { type: "workspace.lease", leaseId: engine.attachLeaseWindow(clientId) });
  clients.set(client, { actor, conversationId: url.searchParams.get("conversationId") ?? "", clientId, scopes: new Set(), asker: actor === "remote" ? asker : null, selfPin });
  const key = releaseKey(clientId, actor, asker);
  clearTimeout(releases.get(key));
  releases.delete(key);
  return () => leave(client);
};
/** Only an authenticated local window gets the archive diagnosis. Both RPC and
 * event transports cross this boundary, including the first retained reset. */
function archiveMessage(actor: RequestActor | undefined, detail: string, row = false) {
  if (actor !== "local" && row) return "L’archivio del Computer collegato contiene un record danneggiato.";
  return actor === "local" ? detail : "Il Computer collegato non riesce ad aprire il suo archivio.";
}
/** Only a global stream with both host stamps. During a reconnect just
 * the latest matching opening can earn the foreground receipt. */
function sendMobileNotice(target: MobileNoticeTarget, notice: MobileNotice) {
  function current() {
    let selected: LiveClient | undefined;
    for (const [client, entry] of clients) {
      if (entry.actor === "remote" && !entry.conversationId && entry.clientId === target.clientId &&
          entry.asker?.computer === target.peerPin && entry.asker.window === target.window && entry.selfPin === target.selfPin)
        selected = client;
    }
    return selected;
  }
  const socket = current();
  if (!socket) return;
  sendPush(socket, "remote", notice, socket);
  return () => current() === socket;
}
function sendPush(client: LiveClient, actor: RequestActor, push: Push, target?: LiveClient) {
  // Only for this push and its identical event selection. Check permission even
  // on a cache hit, and never reuse a local archive diagnosis for a remote page.
  let common: LiveMessage | undefined;
  const resets: Partial<Record<RequestActor, LiveMessage>> = {};
  let remoteVersionMessage: LiveMessage | undefined;
  const deliver = (client: LiveClient, actor: RequestActor) => {
    if (push.type === "mobile.notice" ? actor !== "remote" || target !== client : !pushReaches(actor, push)) return;
    const message = push.type === "provider.versions" && actor === "remote"
      ? (remoteVersionMessage ??= { text: JSON.stringify({ type: push.type, versions: remoteVersions(push.versions) }) })
      : push.type === "reset" && push.error
      ? (resets[actor] ??= { text: JSON.stringify({ type: "reset", error: archiveMessage(actor, push.error) }) })
      : (common ??= { text: JSON.stringify(push) });
    client.send(message.text, message);
  };
  deliver(client, actor);
  return deliver;
}
/** A coincident client id from another visitor cannot prolong this call or
 * cancel its timer. An unstamped remote stream never counts as this Mac. */
function releaseKey(clientId: string, actor: RequestActor, asker: BrowserAsker | null) {
  return JSON.stringify([actor, asker?.computer, asker?.window, clientId]);
}
const leave = (client: LiveClient) => {
  const entry = clients.get(client);
  if (!clients.delete(client) || !entry?.clientId) return;
  const { actor, asker, clientId } = entry;
  const key = releaseKey(clientId, actor, asker);
  const connected = () => [...clients.values()].some(c =>
    c.clientId === clientId && c.actor === actor && c.asker?.computer === asker?.computer && c.asker?.window === asker?.window);
  if (connected()) return;
  clearTimeout(releases.get(key));
  releases.set(key, setTimeout(() => {
    releases.delete(key);
    if (!connected()) {
      const noOtherLease = ![...clients.values()].some(c => c.clientId === clientId);
      const source = actor === "local" ? { peerPin: null } : { peerPin: asker?.computer ?? "", window: asker?.window };
      engine.releaseClient(clientId, source, noOtherLease);
    }
  }, 15_000));
};
engine.listeners.add((push) => {
  if (push.type === "mobile.notice") return;
  catalogs.push(push);
  const deliveries = clients.size > 1 ? new Map<string, ReturnType<typeof sendPush>>() : undefined;
  for (const [client, { actor, conversationId, clientId, scopes }] of clients) {
    if (push.type === "workspace.changed" && !engine.watching(clientId, push.cwd))
      continue;
    if (push.type === "executions" && push.conversationId !== conversationId) continue;
    // Key by exactly the selected indices in this batch. Neither a conversation
    // alone nor a concatenation of arbitrary scope names identifies a payload.
    let selection = "";
    let filtered = push;
    if (push.type === "events") {
      const events = push.events.filter((event, index) => {
        const visible = event.type === "conversation" || event.type === "outbox.updated" ||
          ((event.type === "item.start" ? event.item.conversationId : event.conversationId) === conversationId &&
            (!event.context?.scope || event.context.scope === "root" || scopes.has(event.context.scope)));
        if (deliveries && visible) selection += "," + index;
        return visible;
      });
      if (!events.length) continue;
      if (events.length !== push.events.length) filtered = { ...push, events };
    }
    if (client.backlog > 1_000_000) {
      client.destroy();
      leave(client);
    } else if (!deliveries) sendPush(client, actor, filtered);
    else {
      const deliver = deliveries.get(selection);
      if (deliver) deliver(client, actor);
      else deliveries.set(selection, sendPush(client, actor, filtered));
    }
  }
});
const respond = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(data));
};
const server = createServer(async (req, res) => {
  let authenticated: RequestActor | undefined;
  try {
    const url = new URL(req.url ?? "/", origin);
    if (req.headers.host !== new URL(origin).host) {
      respond(res, 403, { error: "Invalid host" });
      return;
    }
    // The request's route, from the one registry the Connect forwarder allows from too
    // (core-routes.ts): every handler below runs for its route's id, and a path that is no route
    // is a page. A handler is added to the registry first, or it is not reached.
    const matched = coreRoute(url.pathname);
    const route = matched?.route;
    const params = matched?.params ?? {};
    // The Connect host's question before it trusts core.json (connect-proof.ts): an HMAC keyed
    // with the token, over its nonce, tells nothing of the token, so it asks for none.
    if (route?.id === "connect.proof") {
      const answer = answerConnectProof(req.method, url, token, realDataDir, process.pid, remoteToken);
      respond(res, answer.status, answer.body);
      return;
    }
    // An app's page, in its sandboxed frame. The address opens this page and nothing else: it
    // holds no key, because a page can read its own location. The frame has no origin, so its
    // own module or font arrives saying "null".
    const appView = route?.id === "app-views";
    if (req.headers.origin && req.headers.origin !== origin && !(appView && req.headers.origin === "null")) {
      respond(res, 403, { error: "Invalid origin" });
      return;
    }
    if (route?.id === "app-views") {
      if (!allowsMethod(route, req.method) || !appViews) {
        respond(res, 404, { error: "Not found" });
        return;
      }
      await appViews.serve(params.id!, (params.rest ?? "").replace(/^\//, ""), res);
      return;
    }
    if (route && route.auth !== "none") {
      const credential =
        req.headers.authorization?.replace(/^Bearer /, "") ??
        url.searchParams.get("token");
      const scope = credential ? scopes.get(credential) : undefined;
      // A board's source is read with the asset key alone: the sandboxed page
      // that loads it must never learn the API token.
      const key = Buffer.from(url.searchParams.get("key") ?? "");
      const assetRead =
        route.auth === "token-or-asset-key" &&
        req.method === "GET" &&
        key.length === canvasStore.assetKey.length &&
        timingSafeEqual(key, Buffer.from(canvasStore.assetKey));
      // Who asks, from the credential alone (request-actor.ts): this Mac's own pages, or a window
      // on another Mac through the Connect host, only where the registry lets it cross.
      // A simulator's stream, from an <img> or a WebSocket of this Mac's page: its short-lived ticket,
      // for that simulator and an allowlisted path only (device/DeviceHubProxy.ts).
      const deviceTicket = route.id === "device.proxy" && devices.proxy.ticketAllows(req.url, url, false, req.method);
      const actor = requestActor(route, { credential, token, remote: remoteToken, scoped: !!scope, assetRead, deviceTicket });
      if (typeof actor === "number") {
        respond(res, actor, { error: actor === 403 ? "Forbidden" : "Unauthorized" });
        return;
      }
      authenticated = actor;
      if (!allowsMethod(route, req.method)) {
        respond(res, 405, { error: `${route.methods.join(", ")} required` });
        return;
      }
      switch (route.id) {
      // A widget shown in the chat: its page, or one of its stills.
      case "widgets.stream":
        widgetStreams.serve(params.name!, res);
        return;
      case "widgets.page":
        await canvasShow.serveWidget(params.name!, res, url.searchParams.get("bridge") === "1");
        return;
      case "widgets.poster":
        await canvasShow.serveWidget(`posters/${params.name!}`, res, false);
        return;
      case "canvas.previews":
        await canvasPreviews.serve(params.id!, params.name!, res);
        return;
      // The device hub's stream, config and screenshots, this Mac only; checked again there against
      // the raw request target, never the normalized path.
      case "device.proxy":
        await devices.proxy.handleHttp(req, res, req.url, url);
        return;
      case "app-store.asset":
        await apps.serveStoreAsset(params.id!, params.version!, (params.rest ?? "").replace(/^\//, ""), req, res);
        return;
      case "canvas.posters":
        await canvasShow.serve(params.id!, params.name!, res);
        return;
      // Artefatti v3: a canvas as a zip, a page as Markdown, to download.
      case "canvas.export":
        await canvasStore.serveExport(params.id!, res);
        return;
      case "spazio.export": {
        const exported = await spazioStore.exportMarkdown(params.id!).catch(() => undefined);
        if (exported === undefined) {
          respond(res, 500, { error: "The page could not be exported" });
          return;
        }
        if (!exported) {
          respond(res, 404, { error: "Not found" });
          return;
        }
        sendDownload(res, { filename: exported.filename, type: "text/markdown; charset=utf-8", body: Buffer.from(exported.markdown, "utf8") });
        return;
      }
      case "canvas.assets": {
        const id = params.id!, board = params.name!;
        if (req.method === "GET") {
          await canvasStore.serveAsset(id, board, res, url.searchParams.get("hash") ?? undefined, url.searchParams.get("bridge") === "1");
          return;
        }
        if (req.method === "DELETE") {
          await canvasStore.deleteAsset(id, board);
          respond(res, 200, { result: { deleted: true } });
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_CANVAS_ASSET_BYTES) {
            respond(res, 413, { error: "A board source is limited to 20 MB" });
            return;
          }
          chunks.push(chunk);
        }
        respond(res, 200, { result: await canvasStore.putAsset(id, board, Buffer.concat(chunks)) });
        return;
      }
      case "attachments.upload":
        respond(res, 200, { result: await attachments.upload(req, url) });
        return;
      case "attachments.import": {
        req.setEncoding("utf8");
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 16_384) {
            respond(res, 413, { error: "Path too long" });
            return;
          }
        }
        const { path } = JSON.parse(body || "{}") as { path?: unknown };
        if (typeof path !== "string") {
          respond(res, 400, { error: "A file path is required" });
          return;
        }
        respond(res, 200, { result: await attachments.importPath(path) });
        return;
      }
      case "attachments.inline":
        respond(res, 200, { result: await attachments.putInline(params.id!, req) });
        return;
      case "attachments.thumb":
        await attachments.serveThumbnail(params.id!, res);
        return;
      case "attachments.file":
        await attachments.serve(params.id!, res, typeof req.headers.range === "string" ? req.headers.range : undefined);
        return;
      case "voice.transcribe":
      case "voice.clean": {
        // Raw WAV bytes: a few seconds of audio already outgrow the /rpc limit.
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > MAX_VOICE_BYTES) {
            respond(res, 413, {
              error: "La dettatura è limitata a 10 MB di audio.",
            });
            return;
          }
          chunks.push(chunk);
        }
        // The person's cancel closes the request: the engine stops with it
        // (its CLI killed, its socket closed), and nothing is answered.
        const cancel = new AbortController();
        res.on("close", () => {
          if (!res.writableFinished) cancel.abort();
        });
        try {
          if (route.id === "voice.clean") {
            const { text, prepare } = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { text?: unknown; prepare?: unknown };
            // A dictation has started: the cleaner readies itself while the person speaks.
            if (prepare === true) {
              void dictation.prepare().catch(() => {});
              respond(res, 200, { result: null });
              return;
            }
            if (typeof text !== "string") {
              respond(res, 400, { error: "Testo mancante." });
              return;
            }
            respond(res, 200, { result: await dictation.clean(text, cancel.signal) });
            return;
          }
          // The chat's folder picks the account's project settings: a folder the one rule admits.
          const folder = url.searchParams.get("cwd");
          const cwd = folder ? engine.requireKnownFolder(folder, actor, "read").cwd : "";
          // An engine asked for by name must be one: anything else is said, and nothing is transcribed.
          const asked = url.searchParams.get("engine");
          const named = asked === null ? undefined : dictationEngineSchema.safeParse(asked);
          if (named && !named.success) {
            respond(res, 400, { error: `Motore di dettatura sconosciuto: ${String(asked).slice(0, 40)}`, failure: "unavailable" });
            return;
          }
          const result = await dictation.transcribe(Buffer.concat(chunks), {
            cwd,
            ...(url.searchParams.get("accountId") ? { accountId: url.searchParams.get("accountId")! } : {}),
            ...(named?.success ? { engine: named.data } : {}),
            signal: cancel.signal,
          });
          respond(res, 200, { result });
        } catch (error) {
          if (cancel.signal.aborted) return;
          respond(res, 400, {
            error: error instanceof Error ? error.message : String(error),
            ...(error instanceof DictationError ? { engine: error.engine, failure: error.failure } : {}),
          });
        }
        return;
      }
      case "documents": {
        const path = join(dataDir, "documents", `${params.id!}.json`);
        if (req.method === "GET") {
          try {
            respond(res, 200, {
              result: JSON.parse(await readFile(path, "utf8")),
            });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            respond(res, 200, { result: null });
          }
          return;
        }
        // Canvases embed their images, so they outgrow the command limit.
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 64 * 1024 * 1024) {
            respond(res, 413, { error: "Document exceeds 64 MB" });
            return;
          }
          chunks.push(chunk);
        }
        const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (
          !data ||
          typeof data !== "object" ||
          Array.isArray(data) ||
          Object.values(data).some((value) => typeof value !== "string")
        ) {
          respond(res, 400, { error: "Expected a map of strings" });
          return;
        }
        await mkdir(join(dataDir, "documents"), {
          recursive: true,
          mode: 0o700,
        });
        const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
        await writeFile(temporary, JSON.stringify(data), { mode: 0o600 });
        await rename(temporary, path);
        respond(res, 200, { result: { saved: true } });
        return;
      }
      case "files": {
        // Saving a file: the same command as /rpc, without its 256,000
        // character limit (JSON escaping can make text up to 6x longer).
        req.setEncoding("utf8");
        let body = "";
        for await (const chunk of req) {
          body += chunk;
          if (body.length > MAX_EDITABLE_FILE_BYTES * 6 + 65_536) {
            respond(res, 413, { error: "Il file è troppo grande per essere salvato qui." });
            return;
          }
        }
        const parsed = commandSchema.parse(JSON.parse(body));
        if (parsed.method !== "files.write") throw new Error("Only files.write is accepted here");
        respond(res, 200, { result: await engine.request(parsed, undefined, undefined, undefined, "user", actor) });
        return;
      }
      case "events":
        req.on("close", attach(streamClient(res), url, actor, actor === "remote" ? askerOf(req.headers) : null, actor === "remote" ? selfOf(req.headers) : undefined));
        return;
      // Delivery 3: a page's stream is an upgrade (the server's upgrade handler), never a request.
      // Delivery 4: the road between two cores (peer-route.ts), for a paired Computer's link only:
      // the remote credential and this Computer's own pairing of the peer the host stamped.
      case "peer.call":
      case "peer.pushes":
        await servePeerRoute(route.id, actor, req, res, peerTable);
        return;
      case "browser.page":
        respond(res, 426, { error: "An upgrade only" });
        return;
      case "rpc":
      case "history":
      case "environment":
        break;
      default: {
        // Every route of the registry has its handler here: one added there without one fails to compile.
        const unhandled: never = route.id;
        throw new Error(`No handler for ${String(unhandled)}`);
      }
      }
      req.setEncoding("utf8");
      let body = "";
      for await (const chunk of req) {
        body += chunk.toString();
        if (body.length > 256_000) {
          respond(res, 413, { error: "Request too large" });
          return;
        }
      }
      let command;
      try { command = JSON.parse(body); }
      catch {
        // JSON.parse diagnostics can quote parts of a registration or challenge.
        respond(res, 400, { error: "Invalid JSON" });
        return;
      }
      const asker = actor === "remote" ? askerOf(req.headers) : null;
      if (typeof command?.method === "string" && command.method.startsWith("mobile.")) {
        if (route.id !== "rpc" || scope || !mobileRpcAllowed(command.method, actor, {
          desktop: !!desktop, demo: shielded || process.env.CADREGA_DEMO === "1",
          localOrigin: req.headers.origin === origin, window: asker?.window,
          peerPin: asker?.computer, selfPin: actor === "remote" ? selfOf(req.headers) : undefined,
        })) {
          respond(res, 403, { error: "Richiesta mobile non autorizzata." });
          return;
        }
      }
      if (route.id === "environment" && scope) {
        if (!["terminal.open", "terminal.read", "environment.list", "environment.stop"].includes(command?.method))
          throw new Error("Unsupported environment action");
        respond(res, 200, { result: await engine.request({ ...command, conversationId: scope.conversationId }, undefined, undefined, undefined, "agent", actor) });
        return;
      }
      // Delivery 3: another Computer's browser, for a window elsewhere only (browser-remote.ts).
      if (route.id === "rpc" && !scope && typeof command?.method === "string" && (BROWSER_DOOR_COMMANDS as readonly string[]).includes(command.method)) {
        if (actor !== "remote") {
          respond(res, 403, { error: "Solo da una finestra su un altro computer." });
          return;
        }
        respond(res, 200, { result: await browserRemote.command(command, askerOf(req.headers)) });
        return;
      }
      // A history command line as typed (crates/history-cli, history.mjs): parsed, read and
      // printed here, answered as text. A request already parsed is the old script's.
      if (route.id === "history" && scope && Array.isArray(command?.argv)) {
        const argv = (command.argv as unknown[]).map(String);
        const answer = await answerHistory(argv, (request) =>
          engine.request({ ...request, method: "history", conversationId: scope.conversationId }, scope.runId, undefined, undefined, "user", actor),
        );
        const text = Buffer.from(answer.text, "utf8");
        res.writeHead(answer.ok ? 200 : 400, { "Content-Type": "text/plain; charset=utf-8", "Content-Length": text.length, "Cache-Control": "no-store" });
        res.end(text);
        return;
      }
      if (!scope && command?.method === "events.scopes") {
        // The lane selection of a live connection: no reconnection, no snapshot.
        const parsed = commandSchema.parse(command);
        if (parsed.method !== "events.scopes") throw new Error("Unexpected command");
        let found = false;
        for (const entry of clients.values())
          if (entry.clientId === parsed.clientId && entry.conversationId === parsed.conversationId) {
            entry.scopes = new Set(parsed.scopes);
            found = true;
          }
        respond(res, 200, { result: { subscribed: found } });
        return;
      }
      respond(res, 200, {
        result: await engine.request(
          scope
            ? {
                ...command,
                method: "history",
                conversationId: scope.conversationId,
              }
            : command,
          scope?.runId,
          undefined,
          undefined,
          "user",
          actor,
          // Delivery 4: which paired Computer asks, as this Computer's host stamped it (a Bot's creation is bound to it).
          actor === "remote" ? peerOf(req.headers) : undefined,
          // D3: this Computer's own pin as its host stamps it (bot-door.ts SELF_HEADER): what a consent must name.
          actor === "remote" ? selfOf(req.headers) : undefined,
          actor === "remote" ? {
            window: asker?.window,
            // Voice mutations carry the call id. Bind the owning client to
            // the authenticated event stream even when the RPC omits clientId.
            hasClient: (id: string) => !!asker && [...clients.values()].some(c =>
              c.actor === "remote" && c.asker?.computer === asker.computer && c.asker.window === asker.window && c.clientId === id),
          } : command.method === "notifications.settings.read" && route.id === "rpc" && !scope &&
            mobileRpcAllowed("mobile.push.devices", actor, {
              desktop: !!desktop, demo: shielded || process.env.CADREGA_DEMO === "1", localOrigin: req.headers.origin === origin,
            }) ? { mobileOwner: true } : undefined,
        ),
      });
      return;
    }
    if (req.method !== "GET") {
      respond(res, 405, { error: "GET required" });
      return;
    }
    // Confined by the platform's own separator (static-path.ts): Windows' paths have backslashes.
    const file = rendererFile(resolve(here, "../renderer"), url.pathname);
    if (!file) {
      respond(res, 403, { error: "Invalid path" });
      return;
    }
    const mime: Record<string, string> = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
    };
    let content: Buffer | string = await readFile(file);
    // The style in use is in the page itself, so a window never opens on Flat and changes.
    // Its text is only validated colours and numbers (docs/stili.md).
    if (url.pathname === "/" || url.pathname === "/index.html") {
      // Styles that cannot be read are no reason not to open: the stylesheets' own values stand.
      const sheet = await styleStore.active().then(styleSheet, () => "");
      if (sheet) content = content.toString("utf8").replace("</head>", `<style id="cadrega-style">${sheet}</style></head>`);
    }
    res.writeHead(200, {
      "Content-Type": mime[extname(file)] ?? "application/octet-stream",
      // Only Vite's content-addressed filenames. A decoded /assets/ path
      // can also lead back to the styled index (e.g. ..%2findex.html).
      "Cache-Control": /^\/assets\/[\w.-]+-[\w-]{8}\.\w+$/.test(url.pathname)
        ? "private, max-age=31536000, immutable"
        : "no-store",
      // wss://api.x.ai: the voice in front of the agent, whose audio goes from the page to xAI
      // and back with a short-lived secret the core mints (docs/voice.md); nothing else leaves.
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' wss://api.x.ai; font-src 'self'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
    });
    res.end(content);
  } catch (e) {
    const conflict = e as { code?: unknown; current?: unknown; recoveryWarning?: string };
    if (res.headersSent) res.end();
    else if (engine.storageFailure) respond(res, 400, { error: archiveMessage(authenticated, engine.storageFailure.message) });
    else if (e instanceof InvalidStorageRow) respond(res, 422, { error: archiveMessage(authenticated, `Cadrega non riesce a leggere il record richiesto: ${e.message}.`, true) });
    else if (e instanceof InternalStorageError) respond(res, 400, {error: authenticated === "local" ? e.message : e.remoteMessage});
    // Wire 4: a command that named its subject, refused with its reason and nothing changed
    // (contracts/src/continuity.ts). Read by its name: the class may come from another bundle.
    else if (e instanceof Error && e.name === "SubjectRefusal" && typeof (e as SubjectRefusal).body === "function")
      respond(res, SUBJECT_REFUSAL_STATUS, (e as SubjectRefusal).body());
    // Delivery 4: a Bot's creation or change refused, in this Computer's words and with its code (contracts/src/bot-door.ts).
    else if (e instanceof Error && e.name === "BotRefusal" && typeof (e as BotRefusal).body === "function")
      respond(res, BOT_REFUSAL_STATUS, (e as BotRefusal).body());
    // Delivery 2: a folder a paired Computer may not browse, choose or create in, said in this Computer's words (contracts/src/folders.ts).
    else if (e instanceof Error && e.name === "FolderRefusal" && typeof (e as FolderRefusal).body === "function")
      respond(res, FOLDER_REFUSAL_STATUS, (e as FolderRefusal).body());
    // Delivery 3: another Computer's browser refused, in this Computer's words (contracts/src/browser-door.ts).
    else if (e instanceof Error && e.name === "BrowserRefusal" && typeof (e as BrowserRefusal).body === "function")
      respond(res, BROWSER_REFUSAL_STATUS, (e as BrowserRefusal).body());
    // A guarded save that found other bytes: the version now on disk travels
    // with the error so the editor can offer to reload or overwrite.
    else if (conflict?.code === "stash_conflict")
      respond(res, 409, { error: e instanceof Error ? e.message : String(e), conflict: { code: "stash_conflict" } });
    else if (conflict?.code === "conflict")
      respond(res, 409, {
        error: e instanceof Error ? e.message : String(e),
        conflict: { code: "conflict", current: conflict.current ?? null, recoveryWarning: conflict.recoveryWarning },
      });
    else respond(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});
// The live events over a WebSocket, which a page's six connections to the core do not
// count: what the pages read (live-socket.ts says why). The same checks as /events.
server.on("upgrade", (req, socket, head) => {
  // Node hands the socket over without its own error handler: a connection reset while
  // it is refused or open would otherwise end the core.
  socket.on("error", () => socket.destroy());
  try {
    const url = new URL(req.url ?? "/", origin);
    if (req.headers.host !== new URL(origin).host || (req.headers.origin && req.headers.origin !== origin)) return refuse(socket, 403, "Forbidden");
    // Delivery 3: a page's own stream, as this Computer's host hands it over (browser-remote.ts): the
    // remote credential only, never a window of this Mac; checked whole before anything else.
    // The live events, or (delivery 3) a page's own stream, which the Connect host alone opens.
    const events = coreRoute(url.pathname)?.route;
    if (events?.id !== "events" && events?.id !== "browser.page" && events?.id !== "device.proxy") return refuse(socket, 404, "Not Found");
    // The same decision as a request's (request-actor.ts): the core's token, or the remote credential;
    // a simulator's input socket (device/DeviceHubProxy.ts) also its ticket, this Mac only.
    const page = events.id === "browser.page";
    const device = events.id === "device.proxy";
    const deviceTicket = device && devices.proxy.ticketAllows(req.url, url, true, req.method);
    const actor = requestActor(events, { credential: page ? (req.headers.authorization?.replace(/^Bearer /, "") ?? null) : url.searchParams.get("token"), token, remote: remoteToken, scoped: false, assetRead: false, deviceTicket });
    if (typeof actor === "number") return refuse(socket, actor, actor === 403 ? "Forbidden" : "Unauthorized");
    if (device) {
      devices.proxy.handleUpgrade(req, socket, head, req.url, url);
      return;
    }
    if (page) {
      // A window on another Computer only (browser-remote.ts): this Mac's own pages never open one.
      if (actor !== "remote") return refuse(socket, 403, "Forbidden");
      void browserRemote.acceptStream(req, socket).catch(() => socket.destroy());
      return;
    }
    let detach = () => {};
    const client = socketClient(req, socket, () => detach());
    if (client) {
      // Delivery 3: a window elsewhere's command session, by who it is (its host's and door's headers):
      // the browser's pushes it gets are its own (browser-remote.ts `seenBy`, `isHolder`), and its holds
      // on this Computer's pages wait a grace when it goes (`presence`).
      const asker = actor === "remote" ? askerOf(req.headers) : null;
      const left = attach(client, url, actor, asker, actor === "remote" ? selfOf(req.headers) : undefined);
      browserRemote.presence(asker, true);
      let once = false;
      detach = () => {
        left();
        if (once) return;
        once = true;
        browserRemote.presence(asker, false);
      };
    }
  } catch {
    socket.destroy();
  }
});
startupMark?.("listen");
await new Promise<void>((resolve) =>
  server.listen(Number(process.env.CADREGA_PORT ?? 0), "127.0.0.1", resolve),
);
const address = server.address();
if (!address || typeof address === "string")
  throw new Error("Server did not bind");
origin = `http://127.0.0.1:${address.port}`;
serverOrigin = origin;
// Whether this Mac is reachable is worked out from the settings at every meeting, never from what
// was last sent (docs/connect.md, «La vita dell'interruttore»; GPT-6.2 Astra's T1): once here, by
// the core itself, as soon as it knows its own address (the host is told it); then by each helper
// at each connection of its desktop link, and after each change.
void connect?.reconcile().catch((error: Error) => console.error(`connect: the settings could not be read at the core's start (${error.message})`));
const ready = {
  type: "ready", url: origin, token, previousFileSaves, startupWarnings: [...engine.startupWarnings],
  // SocketLink serializes this greeting anew for every helper, even after a restart.
  get language() { return getLanguagePreference(); },
};
if (startupMark) {
  startupMark("ready");
  console.error(`avvio: core (ms) ${startup.join(" ")}`);
}
if (desktopSocket) {
  // Every helper that connects is told, as the fork's parent is; the shell reads this line.
  desktopSocket.greet(ready);
  const announced: CoreReady = { url: origin, token, link: { path: desktopSocket.path, token: desktopSocket.token } };
  // A resident core's output goes to a log no shell reads: its tokens stay in core.json alone.
  if (!resident) console.log(CORE_READY_PREFIX + JSON.stringify(announced));
} else if (process.send) {
  process.send(ready);
  // Only the standalone desktop needs the verified identity directly from its own fork.
  const sendUpdate = (push: import("@cadrega/contracts").AppUpdatePush) => {
    if (process.connected) process.send?.(push, () => {});
  };
  appUpdate.listeners.add(sendUpdate);
  void appUpdate.read().then(update => sendUpdate({ type: "app.update", update }));
} else if (!resident) console.log(`Cadrega 3: ${origin}/#${token}`);
// Where a resident core runs, for a shell that attaches later and for the Connect host beside
// it. Only a resident core writes it: a core that is the shell's alone keeps its tokens off disk.
let recordFailed: unknown;
if (resident)
  try {
    writeCoreRecord(dataDir, {
      pid: process.pid,
      lockHolder: lockHolder() ?? 0,
      dataDir: realDataDir,
      url: origin,
      token,
      link: desktopSocket ? { path: desktopSocket.path, token: desktopSocket.token } : null,
      build: buildOf(join(here, "core.mjs")),
      release: releaseOf(join(here, "core.mjs")),
      wire,
      startedAt: Date.now(),
      resident,
      ...(headlessName ? { name: headlessName } : {}),
    });
    if (cli.has("headless")) console.log(`Data directory: ${realDataDir}`);
    console.log(`Cadrega core: resident (pid ${process.pid}) at ${origin}`);
  } catch (error) {
    recordFailed = error;
  }
// Nobody could attach to a resident core that cannot say where it is.
if (recordFailed) {
  console.error("Cadrega core: could not write core.json", recordFailed);
  void close();
}
const heartbeat = setInterval(() => {
  for (const client of clients.keys()) client.beat();
  catalogs.beat();
}, 15000);
// Once the start has settled: what this namespace's providers left under launchd (a core that
// crashed, sessions that ended by themselves) is written to the log, never ended (leftovers.ts).
setTimeout(() => {
  if (!closing) void terminals?.reportOrphans((id) => engine.sessionAlive(id));
}, 30_000).unref();
let closing = false;
async function close(remainingMs = CORE_SHUTDOWN_MS) {
  if (closing) return;
  closing = true;
  // One deadline for everything the quit waits for; the engine keeps time for the archive's flush.
  const endsAt = Date.now() + remainingMs;
  clearInterval(heartbeat);
  for (const client of clients.keys()) client.end();
  catalogs.end();
  server.close();
  // Nobody attaches to a core that is going.
  clearCoreRecord(dataDir);
  let failed = false;
  // A shell-owned close uses its remaining time. Independent core stops use shutdown.ts.
  const pendingWrites = () => ({
    unconfirmedJournalEvents: engine.unconfirmedEvents,
    unconfirmedStorageWrites: storage.unconfirmedWrites,
    unsentStorageWrites: storage.unsentWrites,

  });
  const reportSaves = () => {
    const saves = workspaceService.pendingSaves ?? [];
    for (const save of saves) console.error("Unconfirmed file save", save.target, save.recoveryCopyConfirmed ? "recovery copy confirmed" : "no confirmed recovery copy");
    console.error("Core closing with unconfirmed file saves", saves.length);
  };
  if (workspaceService.pendingSaves?.length) reportSaves();
  const deadline = setTimeout(() => { reportSaves(); console.error("Core shutdown timed out", pendingWrites()); process.exit(1); }, remainingMs);
  deadline.unref();
  try {
    // Remote access ends first: no window of another Mac reaches what is being closed; the road too.
    mobilePush?.close();
    await connect?.close();
    peerLink.close();
    await cleanup([
      () => canvasMcp.close(), () => botsMcp.close(), () => orchestraMcp.close(), () => computersMcp.close(), () => turnMcp.close(), () => importMcp?.close(), () => engine.close(endsAt), () => wallet?.close(), () => apps.close(),
      () => imagine.close(), () => dictation.close(), () => titleWriters.forEach((c) => c.close?.()), () => attachments.drain(), () => usage?.close(), () => pullRequestsMcp?.close(), () => devicesMcp.close(), () => devices.dispose(),
      () => pullRequests?.close(), () => accounts.close(), () => claudeAccounts.close(), () => antigravityAccounts.close(), () => antigravityService.close(), () => providerVersions.close(), () => appUpdate.close(), () => terminals?.close(),
      () => historySearch.close(), () => workspaceService.close(), () => storage.close(), () => desktopSocket?.close(),
    ]);
    // Last: the folder is let go once everything in it is written (and in any case when this
    // process ends: the keeper's stdin closes with it).
    await releaseDataFolder(dataDir);
  } catch (error) { failed = true; console.error("Core shutdown failed", error); }
  finally { clearTimeout(deadline); process.exit(failed ? 1 : 0); }
}
process.on("SIGTERM", () => void close());
process.on("SIGINT", () => void close());
process.on("disconnect", () => void close());
// The shell holds our stdin for as long as it lives: its end is the shell's, whether it quit
// or crashed. A helper may still be writing its last edits through us, so it goes first. A
// resident core is the shell's no longer: it stays for the next window.
if (desktopSocket && !resident) {
  let instruction = "";
  process.stdin
    .on("data", (chunk: Buffer) => { instruction = (instruction + chunk.toString()).slice(0, 64); })
    .once("end", () => {
      const match = /^close-in (\d{1,16})\n$/.exec(instruction);
      if (match) {
        // The shell has settled or named the helper's edits and closed its link.
        void close(Number(match[1]));
        return;
      }
      // Unexpected EOF: the helper can still be writing.
      void connect?.close();
      void desktopSocket.whenDown(5000).then(() => close());
    })
    .once("error", () => void close())
    .resume();
}
