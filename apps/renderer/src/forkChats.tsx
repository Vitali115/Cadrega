import { t } from "./i18n";
import { useEffect } from "react";
import type { Client } from "@cadrega/client";
import type { Conversation } from "@cadrega/contracts";
import type { CxItem } from "./CxMenu";
import { useCell } from "./ui";
import { orchestraSettingsStore } from "./settings/orchestraSettingsStore";

/**
 * A fork of a chat that started chats (docs/orchestra.md, «Il fork di una chat che ha avviato
 * chat»): copies of them come along, or they stay with the original. Apart from the Orchestra
 * pages so that the fork's menu and dialog, which every chat loads, load nothing more.
 */

/** What a fork does with the chats its chat started: copies come along, or they stay. */
export type ForkChats = "copy" | "leave";

/**
 * How many chats this chat started that are still its own: the conversations whose link
 * names it as their starter. A chat the person detached has no link any more; a fork's
 * memory of the original's chats is the original's.
 */
export function ownStartedChats(conversations: Conversation[], id: string) {
  return conversations.filter((c) => c.orchestra?.parent === id).length;
}

/** The two ways, each in the words of the fork's menu and dialog. */
export const FORK_CHATS_LABEL: Record<ForkChats, string> = {
  get copy() { return t("chat.forkChats.includeStartedChats"); },
  get leave() { return t("chat.forkChats.excludeStartedChats"); },
};

/**
 * The fork's choice for the chats, the setting's (`forkChats`) first: what `fork.create`'s
 * `orchestra` defaults to. Read again each time a menu or dialog that shows it opens
 * (`active`), since the settings page may be another page of the shell.
 */
export function useForkChats(client: Client, active: boolean): ForkChats {
  const store = orchestraSettingsStore(client);
  const settings = useCell(store.state);
  useEffect(() => {
    if (active) void store.refresh();
  }, [active, store]);
  return settings.forkChats;
}

/**
 * «Crea un fork»'s destinations in a chat's «⋯». For a chat that started chats still its own,
 * each destination is a heading with the two ways for those chats under it, the setting's
 * first and marked «predefinita»: one level, since a third one opened over the chat's own menu.
 * Otherwise, as before, a destination forks at once and `fork.create` says nothing of them.
 */
export function forkSubmenu(
  chats: number,
  first: ForkChats,
  fork: (mode: "current" | "worktree", way?: ForkChats) => void,
): CxItem[] {
  if (!chats)
    return [
      { label: t("chat.forkChats.locally"), onSelect: () => fork("current") },
      { label: t("chat.forkChats.inANewWorktree"), onSelect: () => fork("worktree") },
    ];
  const other: ForkChats = first === "copy" ? "leave" : "copy";
  const ways = (mode: "current" | "worktree"): CxItem[] => [
    {
      key: `${mode}-${first}`,
      label: FORK_CHATS_LABEL[first],
      trailing: <span className="cx-item-value">{t("chat.forkChats.default")}</span>,
      onSelect: () => fork(mode, first),
    },
    { key: `${mode}-${other}`, label: FORK_CHATS_LABEL[other], onSelect: () => fork(mode, other) },
  ];
  return [
    { kind: "heading", key: "current", label: t("chat.forkChats.locally") },
    ...ways("current"),
    { kind: "separator", key: "between" },
    { kind: "heading", key: "worktree", label: t("chat.forkChats.inANewWorktree") },
    ...ways("worktree"),
  ];
}
