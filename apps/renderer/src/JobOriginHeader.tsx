import { t, useLocale } from "./i18n";
import type { Conversation, JobOriginMark } from "@cadrega/contracts";

/**
 * Header strip on a delegated job's chat («Affidato da MacBook · nome della chat»):
 * reads strictly from `conversation.jobOrigin` stored on this chat, so it remains readable when the
 * asking Computer is off. Plain non-interactive text — never an arbitrary openable link in a third
 * window (t4-guscio-disegno.md §5).
 */
export function jobOriginLabel(origin: Pick<JobOriginMark, "askingName" | "askingTitle">): string {
  const title = origin.askingTitle.trim();
  return title ? t("chat.jobOriginHeader.delegatedBy", { askingName: origin.askingName, title }) : t("chat.jobOriginHeader.delegatedByWithValue", { askingName: origin.askingName });
}

export function JobOriginHeader({ conversation }: { conversation: Pick<Conversation, "jobOrigin"> | undefined }) {
  useLocale();
  const origin = conversation?.jobOrigin;
  if (!origin) return null;
  const label = jobOriginLabel(origin);
  return (
    <div
      className="job-origin-bar"
      role="note"
      aria-label={label}
      data-job-origin=""
      data-origin-pin={origin.askingPin}
      data-origin-chat={origin.askingChatId}
      data-origin-delegation={origin.delegationId}
      data-origin-has-title={origin.askingTitle.trim() ? "1" : "0"}
    >
      <span className="job-origin-text" data-origin-text="">{label}</span>
    </div>
  );
}
