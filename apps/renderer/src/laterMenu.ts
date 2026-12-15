import { t } from "./i18n";
import { Cell, type Client } from "@cadrega/client";
import { canSaveLater, laterOf, type Conversation } from "@cadrega/contracts";
import type { CxItem } from "./CxMenu";
import { sidebarStore } from "./sidebarState";
import { laterPick, laterPresets } from "./sidebarView";
import { remoteComputer } from "./settings/workWhere";

// «Per dopo» in a chat's menus (ChatMenu.tsx `chatRowMenuItems`, `useChatMenuItems`): their own
// module, which the forms (LaterDialog.tsx) and the overlay page read too.

/** Which chat «Ricordamelo › Scegli…» is for, and which saved chat «Nota…» is for: the menus set
 * them, LaterDialog.tsx answers them (mounted where RenameDialog is). */
export const remindRequest = new Cell<string | null>(null);
export const noteRequest = new Cell<string | null>(null);
/** What a preset of «Ricordamelo ›» says when its time passed while the menu stayed open (the shell says the same). */
export const LATER_PASSED = "Quell'ora è passata. Scegline un'altra.";

/**
 * «Per dopo» in a chat's menus, right after «Fissa» (docs/sidebar.md «Per dopo»): «Per dopo» or
 * «Togli da Per dopo»; «Ricordamelo ›», the shared presets with their time on the right and
 * «Scegli…»; «Nota…» on a saved chat. Read as the menu opens: a menu shows what was true when it
 * opened, and a preset picked stands for what it showed (`laterPick`); one whose time passed says
 * so. None for a chat that cannot be saved (`canSaveLater`: a Bot, a group, an archived chat, a
 * started chat not shown), nor in a window on another Computer, whose core takes only pins and
 * archives from afar.
 */
export function laterItems(client: Client, conversation: Conversation): CxItem[] {
  const store = sidebarStore(client),
    state = store.state.get(),
    id = conversation.id;
  if (remoteComputer() || !canSaveLater(conversation, state)) return [];
  const saved = laterOf(state, id);
  const presets = laterPresets(Date.now());
  return [
    saved
      ? { label: t("sidebar.laterMenu.removeFromLater"), icon: "cxBookmarkFilled", onSelect: () => store.setLater(id, false) }
      : { label: t("chat.shared.later"), icon: "cxBookmark", onSelect: () => store.setLater(id, true) },
    {
      label: t("chat.shared.remindMe"),
      icon: "cxClock",
      submenu: [
        ...presets.map((p) => ({
          key: p.id,
          label: p.label,
          shortcut: p.when,
          onSelect: () => {
            // A time that passed while the menu stayed open is said, never a reminder in the past.
            const until = laterPick(presets, p.id, Date.now());
            if (until === null) client.error.set(t("sidebar.laterMenu.thatTimeHasPassedChooseAnother"));
            else store.remind(id, until);
          },
        })),
        { kind: "separator" as const, key: "custom" },
        { label: t("chat.shared.choose"), onSelect: () => remindRequest.set(id) },
      ],
    },
    ...(saved ? [{ label: t("sidebar.laterMenu.note"), icon: "cxNote", onSelect: () => noteRequest.set(id) }] : []),
  ];
}
