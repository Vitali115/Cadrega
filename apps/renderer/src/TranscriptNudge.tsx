import { useT } from "./i18n";
import type { Client } from "@cadrega/client";
import {
  TRANSCRIPT_VIEW_LABEL,
  chooseDefaultView,
  declineNudge,
  transcriptNudge,
} from "./transcriptView";
import { Icon, useCell } from "./ui";

/**
 * Claude's offer after the same view is picked in a second chat: make it the
 * default. Closing it means no, and that view is not offered again.
 */
export function TranscriptNudge({ client }: { client: Client }) {
  const t = useT();
  const view = useCell(transcriptNudge);
  if (!view) return null;
  const label = TRANSCRIPT_VIEW_LABEL[view];
  return (
    <div className="transcript-nudge-anchor">
      <div
        className="transcript-nudge"
        role="dialog"
        aria-label={t("chat.transcriptNudge.setAsTheDefaultView", { label })}
      >
        <Icon name="info" />
        <div className="transcript-nudge-copy">
          <div className="transcript-nudge-title">
            {t("chat.transcriptNudge.set")} {label} {t("chat.transcriptNudge.asTheDefaultView")}
          </div>
          <div className="transcript-nudge-text">
            {t("chat.transcriptNudge.youveChosen")} {label} {t("chat.transcriptNudge.inMoreThanOneChatYouCan")}
          </div>
          <button
            type="button"
            className="transcript-nudge-action"
            onClick={() => chooseDefaultView(client, view)}
          >
            {t("chat.transcriptNudge.useAsDefault")}
          </button>
        </div>
        <button
          type="button"
          className="transcript-nudge-close"
          aria-label={t("chat.shared.close")}
          onClick={() => declineNudge(view)}
        >
          <Icon name="close" />
        </button>
      </div>
    </div>
  );
}
