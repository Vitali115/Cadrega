import { useT } from "./i18n";
import { useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation, ModelCatalog } from "@cadrega/contracts";
import { Icon, sameItems, useCell, useCellSelector } from "./ui";
import { modelStore, type ModelsRead } from "./models";
import { settingsOpener } from "./settings/settingsOpener";
import { onboardingOpener, type OnboardingOpenOptions } from "./onboarding/onboardingOpener";
import claudeRelief from "./assets/providers/claude.png";
import codexRelief from "./assets/providers/codex.png";
import geminiRelief from "./assets/providers/gemini.png";
import { realProvidersReady } from "./settings/cliParts";
import { realDirectory } from "./projectless";
import { Composer } from "./Composer";
import { ContextBar, type Launcher, type PlaceBar } from "./ContextBar";
import { placeLine, wayBack, type ComposerPlace } from "./launcherPlace";
import { remoteComputer, remoteNote } from "./settings/workWhere";

/** The projects a new chat can start in: the one chosen, then those of the chats the sidebar shows. */
export function chatProjects(directory: string, conversations: readonly Conversation[], hiddenProjects: readonly string[]) {
  return projectsIn(directory, chatFolders(conversations), hiddenProjects);
}
/** The folders of the chats that have a project, each once, in the list's order: what `chatProjects` reads of them. */
export const chatFolders = (conversations: readonly Conversation[]) => [
  ...new Set(conversations.filter((c) => !c.bot && !c.projectless).map((c) => c.cwd)),
];
/** `chatProjects` from the chats' folders (`chatFolders`). */
export function projectsIn(directory: string, folders: readonly string[], hiddenProjects: readonly string[]) {
  const hidden = new Set(hiddenProjects);
  return [...new Set([realDirectory(directory), ...folders.filter((cwd) => !hidden.has(cwd))].filter(Boolean))];
}
/** The chats' folders, drawn again only when one comes, goes or moves in the list: not at every change of a chat. */
export const useChatFolders = (client: Pick<Client, "conversations">) => useCellSelector(client.conversations, chatFolders, sameItems);

/**
 * Whether this computer, its catalog read, has no real provider ready. The demo's models are
 * Cadrega's own stand-in and never count: with nothing else the invitation still shows.
 */
export function noProvidersReady(readState: ModelsRead, catalog: Pick<ModelCatalog, "models">, remote: boolean) {
  return !remote && readState === "read" && realProvidersReady(catalog).length === 0;
}

/** A grey of the page: the text's ink at `share` per cent over the page's own ground, in either theme. */
const ink = (share: number) => `color-mix(in srgb, var(--text) ${share}%, var(--s-page-solid, var(--bg)))`;
/** The page's ground: what «cuts» the cord and the plug out of what lies under them. */
const GROUND = "var(--s-page-solid, var(--bg))";
const CORD = "M259 63c28 4 33 31 1 48-15 8-50 13-65 25-16 13 3 21 9 9 8-17-35-32-66-12";

/**
 * The drawing over the invitation: Codex, Claude and Gemini in relief on a dashed orbit, and a cord
 * whose plug is not in yet. Every stroke is one of the page's own greys (`ink`), every «cut» the
 * page's ground, so it reads on the dark page and on the light one with nothing drawn twice.
 */
function ZeroArt() {
  return (
    <svg className="nc-zero-art" viewBox="0 0 300 164" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <g className="nc-zero-orbit">
        <path d="M56 59Q103 43 154 42C211 40 256 49 271 68M52 61C25 70 14 84 19 96q3 7 11 11" style={{ stroke: ink(31) }} strokeDasharray="14 8 7 6" strokeWidth="2.1" />
        <path d="M31 107c21 13 53 17 74 17M77 128l17 1" style={{ stroke: ink(41) }} strokeWidth="2.1" />
        <path d="M201 21c-1 6-2 8-8 9 6 .5 7 2 8 9 1-7 2-8 8-9-6-1-7-3-8-9Z" style={{ stroke: ink(58) }} strokeWidth="1.8" />
        <path d="m85 19 1 11m-6-5.7 11-.6M270 114l-.6 10m-4.4-5.1 10 .4" style={{ stroke: ink(46) }} strokeWidth="2.2" />
      </g>
      <g className="nc-zero-emblems">
        <g className="nc-zero-cloud">
          <image x="104" y="1" width="91" height="91" transform="rotate(6 150 46)" href={codexRelief} />
        </g>
        <g className="nc-zero-crab">
          <image x="32" y="32" width="77" height="77" transform="rotate(-5 70 70)" href={claudeRelief} />
        </g>
        <g className="nc-zero-arch">
          <image x="190" y="38" width="76" height="76" transform="rotate(3 228 76)" href={geminiRelief} />
        </g>
      </g>
      <g className="nc-zero-cord">
        <path d={CORD} style={{ stroke: GROUND }} strokeWidth="10" />
        <path d={CORD} style={{ stroke: ink(41) }} strokeWidth="5.6" />
        <path d="M259 61.5c30 4 34 31 1 48-15 8-50 13-65 25-16 13 3 21 9 9 8-17-35-32-66-12" style={{ stroke: ink(76) }} strokeWidth="1.45" opacity=".8" />
        <path d="m198 125 4 5" style={{ stroke: GROUND }} strokeWidth="9" />
        <path d="m194 121q8 6 11 14" style={{ stroke: ink(47) }} strokeWidth="5.4" />
        <path d="M106 144c10 2 21-4 34-12" style={{ stroke: ink(49) }} strokeWidth="5.6" />
        <path d="M106 142.5c10 2 21-4 34-12" style={{ stroke: ink(74) }} strokeWidth="1.35" />
      </g>
      <g className="nc-zero-plug">
        <g transform="translate(113 126) rotate(32)">
          <path d="M-5-8v-12m10 12v-12" style={{ stroke: GROUND }} strokeWidth="10" />
          <path d="M-5-8v-12m10 12v-12" style={{ stroke: ink(87) }} strokeWidth="4.3" />
          <path d="M-5 6h10v10c0 3-10 3-10 0Z" style={{ fill: ink(55), stroke: GROUND }} strokeWidth="3" />
          <path d="M-11-9h22v9q0 11-11 11T-11 0Z" style={{ fill: ink(63), stroke: GROUND }} strokeWidth="5" />
          <path d="M-10-9H8V0Q8 10-1 10T-10 0Z" style={{ fill: ink(83) }} />
          <path d="M-11-9h22v4h-22" style={{ fill: ink(100), stroke: ink(100) }} strokeWidth="2.5" />
          <path d="M-5-1v3m5-3v3m5-3v3" style={{ stroke: ink(42) }} strokeWidth="1.7" />
        </g>
      </g>
      <g className="nc-zero-sparks" style={{ stroke: ink(65) }} strokeWidth="2.7">
        <path d="m110 101-3-7m14 4 1-8m9 12 7-5M39 44l-9-4m17-4-4-11m15 7 2-7" />
      </g>
    </svg>
  );
}

/**
 * «Collega un provider»: the welcome, asked for (on the provider named, when one is); where no
 * welcome can be shown, Settings › Provider.
 */
export function connectProvider(
  openWelcome: ((options?: OnboardingOpenOptions) => void) | undefined,
  openSettings: ((section: "providers") => void) | undefined,
) {
  return (provider?: string) => (openWelcome ? openWelcome({ manual: true, ...(provider ? { provider } : {}) }) : openSettings?.("providers"));
}

/** The new chat's page: where it starts (its project), then its composer. */
export function NewChatBody({
  client,
  draft,
  covered,
  directory,
  projects,
  onDirectory,
  onNewProject,
  onCreated,
  floating = false,
  focusInput,
  launcher,
  onLauncher,
  place,
  composerPlace,
}: {
  client: Client;
  /** Which new chat's page, when it is not "new": its own draft. */
  draft?: string;
  covered: boolean;
  directory: string;
  projects: string[];
  onDirectory: (cwd: string) => void;
  onNewProject: () => void;
  onCreated: (id: string, visit?: number, placeVisit?: number) => Promise<void>;
  focusInput?: boolean;
  /** On the native shell's floating card (floating.rs): the bar and the composer as FloatingChat's. */
  floating?: boolean;
  /** The launcher's «Lavora in» as the shell lists it, and how a row asks for a new chat there. */
  launcher?: Launcher | null;
  onLauncher?: (computer?: string) => void;
  /** Delivery 2: the place the shell tells for this draft (launcherPlace.ts); absent, as before. */
  place?: PlaceBar | null;
  composerPlace?: ComposerPlace;
}) {
  const t = useT();
  // A window on another Computer says where it is and what can be done there (workWhere.ts); with a
  // place the shell tells, what the place means (a refusal, the relation, a folder to choose).
  const remote = remoteComputer();
  // On this Mac's page only the shell's refusal is said (its list and words stay as before), but on
  // the way back from another Computer (the shell names the relation for this Mac): the same
  // explanation as there.
  const said = !place
    ? null
    : remote || wayBack(place.place)
      ? placeLine(place.place)
      : place.place.reason
        ? { tone: "refused" as const, text: place.place.reason }
        : null;
  // The one place of a held send's card and the store's card (AttemptRow.tsx): above the whole block,
  // never between the project tray and the form, which stay one shape.
  const [attemptSlot, setAttemptSlot] = useState<HTMLDivElement | null>(null);
  const models = modelStore(client);
  const modelRead = useCell(models.readState);
  const catalog = useCell(models.catalog);
  const showNoProviders = !floating && !said && noProvidersReady(modelRead, catalog, !!remote);
  const openSettings = settingsOpener();
  const openWelcome = onboardingOpener();
  const connect = connectProvider(openWelcome, openSettings);
  return (
    <div className="new-chat-body">
      <div className="new-agent-wrap">
        {showNoProviders && (
          // No provider yet: an invitation over the composer, not an error after the send. The draft stays where it is.
          <div className="nc-zero" role="status" data-first-run-no-providers="1">
            <ZeroArt />
            <strong>{t("chat.newChatBody.zero.title")}</strong>
            <p>{t("chat.newChatBody.zero.say")}</p>
            {(openWelcome || openSettings) && (
              <button type="button" className="nc-zero-button" data-action="connect-provider" onClick={() => connect()}>
                {t("chat.newChatBody.zero.connect")}
                <Icon name="forward" />
              </button>
            )}
          </div>
        )}
        <div ref={setAttemptSlot} className="composer-attempt-slot" />
        <ContextBar
          client={client}
          variant={floating ? "floating" : "page"}
          directory={directory}
          projects={projects}
          onDirectory={onDirectory}
          onNewProject={onNewProject}
          launcher={launcher}
          onLauncher={onLauncher}
          place={place}
        />
        {!covered && (
          <Composer
            key={draft ?? "new"}
            client={client}
            newChat={draft}
            focusInput={focusInput}
            cwd={directory}
            onCreated={onCreated}
            floating={floating}
            place={composerPlace}
            attemptSlot={attemptSlot}
          />
        )}
        {remote && !place && <p className="ctx-remote-note">{remoteNote(remote, projects.length)}</p>}
        {said && (
          <p className={said.tone === "refused" ? "ctx-remote-note ctx-place-refused" : "ctx-remote-note"} role={said.tone === "refused" ? "alert" : "status"} data-place-line={said.tone}>
            {said.text}
          </p>
        )}
      </div>
    </div>
  );
}
