import { t } from "./i18n";
import { prGlyphs, prDot } from "./inlineIcons";
import { inOtherWindow } from "./inWindow";
import { useContext, useEffect, type ReactNode } from "react";
import { Cell, type Client } from "@cadrega/client";
import {
  currentPullRequest,
  pullRequestStatus,
  pullRequestVisual,
  type ChatPullRequest,
  type PullRequest,
  type PullRequestContext,
  type PullRequestVisual,
} from "@cadrega/contracts";
import { useCell } from "./ui";
import { TabParked } from "./tabParked";
import "./pull-requests.css";

/**
 * A chat's pull requests in the renderer (docs/pull-requests.md): the
 * glyphs, the words and the actions the sidebar, its hover card and the
 * summary panel share. The lists come from the core (client.pullRequests).
 */

const GLYPH: Record<PullRequestVisual, keyof typeof prGlyphs> = {
  open: "open",
  draft: "draft",
  merged: "merged",
  closed: "closed",
  ready: "dot",
  successful: "dot",
  in_progress: "dot",
  failing: "dot",
};

/** Painted bounds on the 24 grid, including the status dot (sidebar/end.rs). */
const INK: Record<keyof typeof prGlyphs, string> = {
  open: "3.27 2.85 17.46 18.3",
  draft: "3.35 2.95 17.3 18.1",
  merged: "3.27 2.85 17.46 18.3",
  closed: "3.35 2.75 17.7 18.3",
  dot: "3.35 2.95 17.65 18.4",
};

/**
 * One pull request's glyph. "status" is the sidebar's and the hover card's
 * (Codex's status tone: merged purple, closed red, the rest grey, with the
 * checks' dot); "summary" is the summary panel's, where only merged has a
 * colour of its own (Codex's panel rows). `ink`: drawn to its ink rather than its square.
 */
export function PullRequestGlyph({
  pr,
  tone = "status",
  className = "",
  ink = false,
}: {
  pr: PullRequest;
  tone?: "status" | "summary";
  className?: string;
  ink?: boolean;
}) {
  // The state comes from a core: one the table does not own ("__proto__") draws as closed.
  const visual = pullRequestVisual(pr),
    shape = Object.hasOwn(GLYPH, visual) ? GLYPH[visual] : "closed";
  return (
    <svg
      className={`pr-glyph ${className}`}
      data-visual={visual}
      data-tone={tone}
      viewBox={ink ? INK[shape] : "0 0 24 24"}
      fill="none"
      aria-hidden="true"
    >
      <g dangerouslySetInnerHTML={{ __html: prGlyphs[shape] }} />
      {shape === "dot" && <circle className="pr-glyph-dot" {...prDot} />}
    </svg>
  );
}

/** A chat's pull requests, the one updated last first. */
export function useChatPullRequests(client: Client, conversationId: string | undefined): ChatPullRequest[] {
  const all = useCell(client.pullRequests);
  return (conversationId && all[conversationId]) || NONE;
}
const NONE: ChatPullRequest[] = [];
export const chatPullRequest = (client: Client, conversationId: string) =>
  currentPullRequest(client.pullRequests.get()[conversationId]);

/**
 * While a chat's pull requests are on screen they are read again when older
 * than a minute (the core decides), as Codex refetches an open one's summary.
 * Parked out of sight, they are not on screen.
 */
export function useLookAtPullRequests(client: Client, conversationId: string | undefined) {
  const parked = useContext(TabParked);
  useEffect(() => {
    if (!conversationId || parked) return;
    const look = () => {
      if (document.hidden) return;
      void client.request({ method: "pullRequests.refresh", conversationId }).catch(() => {});
    };
    look();
    const timer = setInterval(look, 60_000);
    // Outside the front-only rule: the page's visibility, no key and no pointer; shown again, it
    // reads the chat's pull requests again (`pullRequests.refresh`, a read), front or not.
    document.addEventListener("visibilitychange", look);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [client, conversationId, parked]);
}

/** Codex's words for the state (pullRequestSidePanel.state.*): the right side of "Stato". */
export function stateLabel(pr: PullRequest) {
  const status = pullRequestStatus(pr);
  if (status === "merged") return mergedAgo(pr.mergedAt);
  return status === "draft" ? t("chat.pullRequests.draft") : status === "closed" ? t("chat.pullRequests.closed") : t("chat.pullRequests.readyForReview");
}
/** "Unita 16 h fa" (gitSummary.pullRequestMergedRelativeTime), in Codex's compact units. */
export function mergedAgo(at: number | null, now = Date.now()) {
  if (at === null) return t("chat.pullRequests.merged");
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 60) return t("chat.pullRequests.mergedMinAgo", { max: Math.max(1, minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("chat.pullRequests.mergedHAgo", { hours });
  const days = Math.floor(hours / 24);
  if (days < 7) return t("chat.pullRequests.mergedDAgo", { days });
  if (days < 30) return t("chat.pullRequests.mergedWkAgo", { floor: Math.floor(days / 7) });
  if (days < 365) return t("chat.pullRequests.mergedMoAgo", { floor: Math.floor(days / 30) });
  return t("chat.pullRequests.mergedYrAgo", { floor: Math.floor(days / 365) });
}

/**
 * "Visualizza PR": Codex opens its pull request panel; until Cadrega has one
 * the page opens in a browser tab of the chat's panel, beside the chat.
 */
export function viewPullRequest(client: Client, conversationId: string, url: string) {
  const bridge = window.cadregaDesktop?.browser;
  // Another Computer's page inside this Mac's window: never a tab of that Computer's chat in this
  // Mac's panel; the system's browser, by the road of «Apri su GitHub» (inWindow.ts): a page's own
  // `window.open` opens nothing there.
  if (inOtherWindow()) return openOnGitHub(client, url);
  if (!bridge) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void bridge
    .action({ conversationId, cwd: "" }, { action: "open", newTab: true, url })
    .catch((error) => client.error.set(String(error)));
}
/** "Apri su GitHub": the page in the system's browser, as Codex opens it as a website. */
export function openOnGitHub(client: Client, url: string) {
  const files = window.cadregaDesktop?.files;
  if (!files) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  void files.openGitHub(url).catch((error) => client.error.set(String(error)));
}
export function copyPullRequestLink(client: Client, url: string) {
  void navigator.clipboard.writeText(url).catch((error) => client.error.set(String(error)));
}

/**
 * "Aggiungi alla chat": the pull request as a Markdown file in the chat's
 * composer, which takes it as it takes a long paste (Composer subscribes).
 */
export const composerFiles = new Cell<{ key: string; file: File; serial: number } | null>(null);
let serial = 0;
export async function addPullRequestToChat(client: Client, conversationId: string, url: string) {
  try {
    const context = await client.request<PullRequestContext>({ method: "pullRequests.context", conversationId, url });
    composerFiles.set({
      key: conversationId,
      file: new File([context.text], context.name, { type: "text/markdown" }),
      serial: ++serial,
    });
  } catch (error) {
    client.error.set(error instanceof Error ? error.message : String(error));
  }
}
export function dismissPullRequest(client: Client, conversationId: string, url: string) {
  if (inOtherWindow()) return;
  void client
    .request({ method: "pullRequests.dismiss", conversationId, url })
    .catch((error) => client.error.set(String(error)));
}

/** "+3094 −27" as Codex's menu shows it, green and red in tabular figures. */
export function DiffCounts({ pr }: { pr: PullRequest }): ReactNode {
  return (
    <span className="pr-counts">
      <span className="pr-added">+{pr.additions}</span>
      <span className="pr-deleted">-{pr.deletions}</span>
    </span>
  );
}
