import { useT } from "./i18n";
import { inOtherWindow } from "./inWindow";
import type { Client } from "@cadrega/client";
import { pullRequestStatus, type PullRequest } from "@cadrega/contracts";
import { CxMenu, type CxItem } from "./CxMenu";
import { Icon } from "./ui";
import {
  addPullRequestToChat,
  copyPullRequestLink,
  DiffCounts,
  dismissPullRequest,
  openOnGitHub,
  PullRequestGlyph,
  stateLabel,
  viewPullRequest,
} from "./pullRequests";

/** Codex's plus-minus-square, the summary panel's diff glyph at the menus' stroke. */
const plusMinus = (
  <svg className="cx-item-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" aria-hidden="true">
    <path d="M9.25 10.5H14.75M12 7.75V13.25M9.25 16H14.75" />
    <path d="M20.25 18.25V5.75a2 2 0 0 0-2-2H5.75a2 2 0 0 0-2 2v12.5a2 2 0 0 0 2 2h12.5a2 2 0 0 0 2-2Z" />
  </svg>
);

/**
 * A pull request's "⋯" in the summary panel, Codex's in its order (gitSummary
 * in local-conversation-thread): "Visualizza PR" with the link and GitHub on
 * the same line, "Modifiche al codice" with its counts, "Stato", "Aggiungi
 * alla chat", and apart "Rimuovi la PR dall'attività". Codex's "Ripara" and
 * "Unisci" need the pull request's details and its panel, which come later.
 */
export function PullRequestMenu({
  client,
  conversationId,
  pr,
  pending = false,
  anchor,
  onClose,
}: {
  client: Client;
  conversationId: string;
  pr: PullRequest;
  /** Linked but not read from GitHub yet: no counts, no state, nothing to add. */
  pending?: boolean;
  /** The row: the menu opens to its left, out of the panel. */
  anchor: HTMLElement;
  onClose: () => void;
}) {
  const t = useT();
  const act = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const items: CxItem[] = [
    {
      kind: "custom",
      key: "view",
      render: () => (
        <div className="pr-menu-view">
          <button type="button" role="menuitem" className="cx-item" onClick={act(() => viewPullRequest(client, conversationId, pr.url))}>
            <Icon name="cxPageLines" className="cx-item-icon" />
            <span className="cx-item-label">{t("chat.pullRequestMenu.viewPR")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="cx-item pr-menu-icon"
            aria-label={t("chat.pullRequestMenu.copyLink")}
            data-tip={t("chat.pullRequestMenu.copyLink")}
            onClick={act(() => copyPullRequestLink(client, pr.url))}
          >
            <Icon name="link" className="cx-item-icon" />
          </button>
          <button
            type="button"
            role="menuitem"
            className="cx-item pr-menu-icon"
            aria-label={t("chat.pullRequestMenu.openOnGitHub")}
            data-tip={t("chat.pullRequestMenu.openOnGitHub")}
            onClick={act(() => openOnGitHub(client, pr.url))}
          >
            <Icon name="github" className="cx-item-icon" />
          </button>
        </div>
      ),
    },
    {
      label: t("chat.pullRequestMenu.codeChanges"),
      glyph: plusMinus,
      trailing: pending ? undefined : <DiffCounts pr={pr} />,
      // Codex opens its pull request's code tab; its page's Files tab meanwhile.
      onSelect: () => viewPullRequest(client, conversationId, `${pr.url}/files`),
    },
    {
      label: t("chat.shared.status"),
      glyph: <PullRequestGlyph pr={{ ...pr, state: "open", isDraft: false, checks: undefined }} tone="summary" className="cx-item-icon" />,
      trailing: (
        <span className={`pr-menu-value ${pending || pullRequestStatus(pr) === "open" ? "is-quiet" : ""}`}>
          {pending ? t("chat.pullRequestMenu.reading") : stateLabel(pr)}
        </span>
      ),
      onSelect: () => viewPullRequest(client, conversationId, pr.url),
    },
    {
      label: t("chat.pullRequestMenu.addToChat"),
      icon: "cxChatPlus",
      disabled: pending,
      onSelect: () => void addPullRequestToChat(client, conversationId, pr.url),
    },
    // Not in another Computer's page inside this Mac's window: its activity is that Computer's.
    ...(inOtherWindow() ? [] : [{ kind: "separator" as const }, { label: t("chat.pullRequestMenu.removePRFromActivity"), onSelect: () => dismissPullRequest(client, conversationId, pr.url) }]),
  ];
  return (
    <CxMenu
      anchor={anchor}
      items={items}
      label={t("chat.shared.actionsFor", { title: pr.title })}
      className="pr-menu"
      side="left"
      onClose={onClose}
    />
  );
}
