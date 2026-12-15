import { useT } from "./i18n";
import { inOtherWindow } from "./inWindow";
import { useEffect, useMemo, useState } from "react";
import NumericText from "@numeric-text/react";
import type { Client } from "@cadrega/client";
import type { DiffScope } from "@cadrega/contracts";
import { useCell } from "./ui";
import { Popover } from "./Popover";
import { DiffNumbers } from "./DiffNumbers";
import { splitPath } from "./code/diffPath";
import { reviewFileKey, useReviewSummary } from "./code/reviewStore";
import { workspaceStore } from "./workspaceState";
import { useFooterData } from "./footerData";
import "./workspace-diff.css";

/** Names listed in the pill's popover; the Revisione tab shows every file. */
const LISTED_FILES = 500;

/**
 * The running turn's changes, after the reference: "N file modificati" and the
 * counts in a pill over the composer; it opens the file names with their counts.
 * Mounted only for the active run; completed turns retain their final card instead.
 *
 * The counts come from the turn's diff pushes; the list is the review store's
 * turn scope, subscribed only while the list is open (the store refreshes a
 * live turn at most every 400 ms), the same entry the card and the Revisione
 * tab read. A name opens Revisione on the turn at that file.
 */
export function LiveDiffPill({
  client,
  conversationId,
  runId,
}: {
  client: Client;
  conversationId: string;
  runId: string;
}) {
  const t = useT();
  const diff = useCell(useFooterData(client).diffCell(runId));
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  // Its files open a Revisione tab, another Computer's layout from here (inWindow.ts): not shown.
  const hidden = inOtherWindow();
  useEffect(() => {
    if (!diff?.files) setAnchor(null);
  }, [diff?.files]);
  const scope = useMemo<DiffScope | null>(
    () => (anchor ? { kind: "turn", conversationId, runId } : null),
    [anchor, conversationId, runId],
  );
  const { summary, error, loading } = useReviewSummary(client, scope);
  if (
    hidden ||
    !diff ||
    diff.conversationId !== conversationId ||
    !diff.files ||
    diff.state === "unavailable"
  )
    return null;
  const files = summary?.files ?? [];
  const openReview = (path?: string) => {
    setAnchor(null);
    workspaceStore(client).openReview({ scope: "turn", runId, ...(path ? { path } : {}) });
  };
  return (
    <div className="live-diff-stack" data-run-id={runId}>
      <button
        className="live-diff-pill"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        title={t("chat.liveDiffPill.changesInTheCurrentTurn")}
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
      >
        <span className="live-diff-pill__label">
          <NumericText
            value={`${diff.files} ${diff.files === 1 ? t("chat.liveDiffPill.fileChanged") : t("chat.liveDiffPill.filesChanged")}`}
            respectMotionPreference
          />
        </span>
        <DiffNumbers diff={diff} />
      </button>
      {anchor && (
        <Popover
          anchor={anchor}
          onClose={() => setAnchor(null)}
          width={336}
          label={t("chat.liveDiffPill.filesChangedInThisTurn")}
          className="live-diff-files"
        >
          {files.slice(0, LISTED_FILES).map((file) => (
            <button
              type="button"
              className="live-diff-file"
              key={reviewFileKey(file)}
              title={
                file.previousPath ? `${file.previousPath} → ${file.path}` : file.path
              }
              onClick={() => openReview(file.path)}
            >
              <span className="live-diff-file__name">
                {splitPath(file.path).name}
              </span>
              {file.binary ? (
                <small>{t("chat.liveDiffPill.binary")}</small>
              ) : file.additions === null || file.deletions === null ? (
                <small>{t("chat.liveDiffPill.notCounted")}</small>
              ) : (
                <DiffNumbers
                  diff={{ additions: file.additions, deletions: file.deletions }}
                />
              )}
            </button>
          ))}
          {loading && <p className="live-diff-files__status">{t("chat.liveDiffPill.loading")}</p>}
          {files.length > LISTED_FILES && (
            <button
              type="button"
              className="live-diff-files__more"
              onClick={() => openReview()}
            >
              {t("chat.shared.more")} {files.length - LISTED_FILES} {t("chat.liveDiffPill.filesInReview")}
            </button>
          )}
          {error && !summary && (
            <p className="live-diff-files__status" role="alert">
              {error}
            </p>
          )}
        </Popover>
      )}
    </div>
  );
}
