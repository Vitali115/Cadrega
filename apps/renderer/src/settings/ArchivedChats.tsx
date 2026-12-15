import { useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import { formatDate, t, useT } from "../i18n";
import { Icon, useCellSelector, useConversationsIn } from "../ui";
import { sidebarStore } from "../sidebarState";
import { Button, Group, Page, Row } from "./controls";
import { fold } from "./sections";

const day = (at: number) => formatDate(at, { day: "numeric", month: "short", year: "numeric" });

/** Where a chat goes back to: its project's folder, «Recents» (as the sidebar names the chats without a project), or its Bot. */
const placeOf = (c: Conversation) => (c.bot ? c.bot.name || "Bot" : c.projectless ? t("settings.archived.recents") : c.cwd.split("/").filter(Boolean).at(-1) || c.cwd);

/** The list filters itself only once it is long enough to be looked through. */
const FILTER_FROM = 8;

/**
 * The chats taken out of the sidebar with «Archivia» that still exist, the last archived first,
 * and how to put one back. Drawn again only when one of those chats changes, not at every chat's.
 */
export function useArchivedChats(client: Client) {
  const store = sidebarStore(client);
  useEffect(() => void store.load(), [store]);
  const ids = useCellSelector(store.state, (arrangement) => arrangement.archived);
  const archived = useConversationsIn(client, ids);
  return { archived, restore: (id: string) => store.toggleArchived(id) };
}

/**
 * The archived chats, each with where it goes back to and «Ripristina»; a field over them narrows a
 * long list by title or place. Archiving keeps all of a chat; restoring one puts it back in its project.
 */
export function ArchivedChatsList({ client, bare = false }: { client: Client; /** Under a page that already says what archiving is: no heading of its own. */ bare?: boolean }) {
  const t = useT();
  const { archived, restore } = useArchivedChats(client);
  const [typed, setTyped] = useState("");
  // A list restored down to a few has no field any more: nothing stays filtered out of sight.
  const filtering = archived.length >= FILTER_FROM;
  const words = filtering ? fold(typed).split(/\s+/).filter(Boolean) : [];
  const shown = words.length ? archived.filter((c) => words.every((word) => fold(`${c.title} ${placeOf(c)}`).includes(word))) : archived;
  return (
    <Group
      {...(bare ? {} : { title: t("settings.archived.title"), description: t("settings.archived.about") })}
      actions={
        filtering ? (
          <label className="st-search hs-arch-filter">
            <Icon name="stSearch" />
            <input
              aria-label={t("settings.archived.filterLabel")}
              placeholder={t("settings.archived.filterPlaceholder")}
              spellCheck={false}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                // Escape empties the field first; the next one is the modal's.
                if (e.key !== "Escape" || !typed) return;
                e.stopPropagation();
                e.preventDefault();
                setTyped("");
              }}
            />
          </label>
        ) : undefined
      }
    >
      <div data-setting="archived-chats" className="hs-arch st-found-target">
        {shown.length ? (
          shown.map((c) => (
            <Row
              key={c.id}
              title={c.title}
              description={t("settings.archived.lastActive", { place: placeOf(c), date: day(c.updatedAt) })}
              control={
                <Button aria-label={t("settings.archived.restoreLabel", { title: c.title })} onClick={() => restore(c.id)}>
                  {t("settings.archived.restore")}
                </Button>
              }
            />
          ))
        ) : (
          <div className="st-empty">{words.length ? t("settings.archived.noMatch", { query: typed.trim() }) : t("settings.archived.empty")}</div>
        )}
      </div>
    </Group>
  );
}

/** The archived chats as a page of their own, where the modal's section has not taken them in. */
export function ArchivedChatsSettingsPanel({ client }: { client: Client }) {
  const t = useT();
  return (
    <Page title={t("settings.archived.title")} description={t("settings.archived.about")}>
      <ArchivedChatsList client={client} bare />
    </Page>
  );
}
