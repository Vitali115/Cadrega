import type { Client } from "@cadrega/client";
import { routineSummary, type Conversation } from "@cadrega/contracts";
import { Icon } from "../../ui";
import { askInComposer } from "./askAgent";
import { RUN_TONE, nextWords, routineAction } from "./words";
import "./routines.css";
import { useT } from "../../i18n";

/**
 * A normal chat's routines, in its Activity card (docs/routine.md): one row each with the last
 * outcome's dot, the triggers in words and the next start, a switch, and a press that writes
 * «Modifica la routine …» in the composer: the agent changes it, as in a Bot's panel.
 */
export function ChatRoutines({ client, conversation: c }: { client: Client; conversation: Conversation }) {
  const t = useT();
  const routines = (c.routines ?? []).filter((r) => !r.deletedAt);
  if (!routines.length) return null;
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <div className="activity-group" data-group="routines">
      <div className="activity-rule" />
      <div className="activity-head">
        <span className="activity-head-label">{t("bots.routines.title")}</span>
      </div>
      {routines.map((r) => {
        const last = r.runs?.at(-1);
        return (
          <div key={r.id} className="activity-row chat-routine" data-routine={r.id}>
            <button type="button" className="activity-row-body" onClick={() => askInComposer(c.id, t("bots.routines.composerEdit", { name: r.name, id: r.id }))} data-tip={t("bots.routines.askAgentTip")}>
              <Icon name="clock" />
              <span className="activity-label">
                {r.name}
                <span className="chat-routine-sub">
                  <span className={`ba-dot ${!r.enabled ? "is-idle" : last ? RUN_TONE[last.state] : "is-idle"}`} /> {r.enabled ? `${routineSummary(r, zone)}${r.nextAt ? ` · ${nextWords(r.nextAt)}` : ""}` : t("bots.routines.paused")}
                </span>
              </span>
            </button>
            <button type="button" role="switch" aria-checked={r.enabled} aria-label={r.enabled ? t("bots.routines.pauseAria") : t("bots.routines.resumeAria")} className="ba-toggle" onClick={() => void routineAction(client, c.id, r.id, r.enabled ? "disable" : "enable")} />
          </div>
        );
      })}
    </div>
  );
}
