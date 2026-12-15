import { t, useT } from "./i18n";
import type { Client } from "@cadrega/client";
import type { Conversation, OrchestraAsk } from "@cadrega/contracts";
import { ChatMark, findKnownChat, useOpenSide } from "./orchestraChats";
import { sameItems, useCellSelector, useConversationsIn } from "./ui";

/**
 * The started chats that ask the person something (docs/orchestra.md, «Le domande»): a
 * question or a permission that holds them still until someone answers. The first chat of the
 * tree keeps them (`Conversation.orchestraAsks`), so they reach every page with the
 * conversation's own push, as soon as a chat asks and with nothing read on a clock;
 * `orchestra.chats` says the same in `tree.asks` for a page that has the tree but not that
 * conversation. Three places show them, all from here: the card's and the Subagenti tab's
 * «Chiedono a te» (`TreeAsks`) and one compact line each over the composer of the chat in
 * front (`ComposerAsks`).
 */

/** The first chat of the tree a chat is in: itself when it was not started by an agent. */
export function rootOf(conversations: Conversation[], id: string) {
  return conversations.find((c) => c.id === id)?.orchestra?.root ?? id;
}

/** Whether `chat` was started under `owner`, at any depth, as the conversations' links say. */
function under(byId: Map<string, Conversation>, chat: string, owner: string) {
  let at = byId.get(chat)?.orchestra?.parent;
  // A tree is at most a few levels deep; the bound only guards a broken link.
  for (let step = 0; at && step < 16; step++) {
    if (at === owner) return true;
    at = byId.get(at)?.orchestra?.parent;
  }
  return false;
}

/**
 * The asks a chat should show: those of the chats under it, at any depth, as its tree's first
 * chat keeps them (else `fallback`, the tree `orchestra.chats` read). Never its own: a chat's
 * own question is its own card (Approvals).
 */
export function treeAsks(conversations: Conversation[], owner: string, fallback?: OrchestraAsk[]) {
  const rootId = rootOf(conversations, owner);
  const root = conversations.find((c) => c.id === rootId);
  const asks = root?.orchestraAsks ?? fallback ?? [];
  if (!asks.length) return asks;
  const byId = new Map(conversations.map((c) => [c.id, c]));
  return asks.filter((ask) => ask.chat !== owner && (owner === rootId || under(byId, ask.chat, owner)));
}

/** What it asks, after its title: «chiede: Quale branch?», «chiede un permesso: Run pnpm test». */
export function askText(ask: OrchestraAsk) {
  const what = ask.question?.trim();
  if (ask.kind === "permission") return what ? t("chat.shared.requestsPermission", { what }) : t("chat.shared.requestsPermissionLabel");
  return what ? t("orchestra.orchestraAsks.asks", { what }) : t("chat.shared.needsAReply");
}

/** The asking chat's title and provider, from its conversation, else from a list that showed it. */
export function askingChat(conversations: Conversation[], ask: OrchestraAsk) {
  const conversation = conversations.find((c) => c.id === ask.chat);
  const known = conversation ? undefined : findKnownChat(ask.chat);
  return {
    title: conversation?.title || known?.title || t("chat.shared.startedChat"),
    provider: (conversation?.provider as string | undefined) ?? known?.provider,
  };
}

/**
 * Over the composer of the chat in front (ChatColumn's ChatFooter, also the native shell's
 * composer surface): one compact line per ask of the chats it started, «Titolo chiede: …» and
 * «Apri», which opens that chat at its right. A line, never a dialog: it takes no focus and
 * the composer stays as it was. Gone as soon as the chat is answered.
 */
export function ComposerAsks({ client, conversation }: { client: Client; conversation: Conversation }) {
  const t = useT();
  // The asks of its tree, then the asking chats' records: the line over the composer draws again
  // when an ask comes or goes, or an asking chat changes, never for another chat at work.
  const asks = useCellSelector(client.conversations, (list) => treeAsks(list, conversation.id), sameItems);
  const conversations = useConversationsIn(client, asks.map((ask) => ask.chat));
  // «Apri»: that chat beside its parent (orchestraChats.ts `useOpenSide`). On another Computer's page
  // (delivery 1) it asks THIS window's shell (`remote.panel` op "child", with what was drawn and the
  // band the line is in, given by the composer page's RemoteWindowProvider); this Mac's pages as before.
  const openSide = useOpenSide(client);
  if (!asks.length) return null;
  return (
    <div className="composer-asks" role="status" aria-label={t("orchestra.orchestraAsks.startedChatsThatNeedYourInput")}>
      {asks.map((ask) => {
        const { title, provider } = askingChat(conversations, ask);
        const text = askText(ask);
        return (
          <div key={`${ask.chat}:${ask.approval ?? ask.at}`} className="composer-ask" data-kind={ask.kind}>
            <ChatMark provider={provider} size={16} />
            <span className="composer-ask-text" title={`${title} ${text}`}>
              <span className="composer-ask-title">{title}</span> {text}
            </span>
            <button
              type="button"
              className="composer-ask-open"
              aria-label={t("chat.shared.openWithValue", { title })}
              onClick={() => openSide(conversation.id, ask.chat, title)}
            >
              {t("chat.shared.open")}
            </button>
          </div>
        );
      })}
    </div>
  );
}
