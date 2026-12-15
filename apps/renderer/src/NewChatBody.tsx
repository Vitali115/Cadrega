import { useT } from "./i18n";
import { useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation, ModelCatalog } from "@cadrega/contracts";
import { sameItems, useCell, useCellSelector } from "./ui";
import { modelStore, type ModelsRead } from "./models";
import { settingsOpener } from "./settings/settingsOpener";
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

/** Whether a local first-run has completed reading the catalog and found zero ready CLI providers. */
export function noProvidersReady(readState: ModelsRead, catalog: Pick<ModelCatalog, "models">, remote: boolean) {
  return !remote && readState === "read" && catalog.models.length === 0;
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
  return (
    <div className="new-chat-body">
      <div className="new-agent-wrap">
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
        {showNoProviders && (
          <p className="ctx-remote-note ctx-first-run-note" role="status" data-first-run-no-providers="1">
            <span>
              {t("chat.newChatBody.noCLIProviderConnectedInstallOrConnect")}
            </span>
            {openSettings && (
              <button
                type="button"
                className="ctx-first-run-action"
                onClick={() => openSettings("providers")}
              >
                {t("chat.newChatBody.openSettingsProviders")}
              </button>
            )}
          </p>
        )}
      </div>
    </div>
  );
}
