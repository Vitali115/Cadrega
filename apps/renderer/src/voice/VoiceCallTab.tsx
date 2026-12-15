import type { Client } from "@cadrega/client";
import type { WorkspaceTab } from "@cadrega/contracts";
import { Icon } from "../ui";
import { CallBubbles } from "./callParts";
import { callCardTitle, callDate, callHasLength, callLength } from "./callFormat";
import { useCallRecord } from "./callRecords";
import { useT } from "../i18n";
import "./call-pill.css";

/**
 * A «Voce» tab a workspace saved before calls left the panel (Voce & Chiamate 3.5 v2).
 * Nothing opens one any more: a call lives in the floating pill, and its transcript in its
 * card in the chat. A tab that is still there shows what it can and says where things went:
 * a saved call's transcript, read-only, or a word to close it.
 */
export function VoiceCallTab({ client, tab, onClose }: { client: Client; tab: WorkspaceTab; onClose?: () => void }) {
  const t = useT();
  const callId = tab.voice?.callId;
  const read = useCallRecord(client, callId);
  const record = read.record;
  return (
    <div className="vct" data-voice-tab={callId ? "transcript" : "empty"}>
      <header className="vct-head">
        <Icon name="wave" className="vct-wave" />
        <span className="vct-title">
          {record ? callCardTitle(record) : t("voice.chatTitle")}
          {record && callHasLength(record) && <span className="vct-sub"> · {callLength(record.durationMs ?? 0)}</span>}
        </span>
        {onClose && (
          <button type="button" className="vct-close" aria-label={t("voice.tab.closeAria")} title={t("voice.tab.closeAria")} onClick={onClose}>
            <Icon name="close" />
          </button>
        )}
      </header>
      {record?.entries.length ? (
        <>
          <p className="vct-note">{t("voice.tab.transcriptNote", { date: callDate(record.startedAt) })}</p>
          <CallBubbles entries={record.entries} fade className="vct-log" />
        </>
      ) : (
        <p className="vct-rest" role="status">
          {callId && read.loading
            ? t("voice.call.loadingTranscript")
            : t("voice.tab.legacyNote")}
        </p>
      )}
    </div>
  );
}
