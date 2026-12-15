import { useState } from "react";
import type { Client } from "@cadrega/client";
import { ROUTINE_DEFAULT_CATCH_UP_HOURS, ROUTINE_DEFAULT_PER_HOUR, routineTriggerWords, type Conversation, type Routine, type RoutineRun, type RoutineTrigger } from "@cadrega/contracts";
import { Icon } from "../../ui";
import { otherComputer, servesOtherComputer } from "../../inWindow";
import { askInComposer } from "./askAgent";
import { armAnchor, armControl } from "../../surfaces/arming";
import { RUN_TONE, nextWords, routineAction, routineRunStateLabel, whenWords } from "./words";
import { t, useT } from "../../i18n";

const ownZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const triggerIcon = (tr: RoutineTrigger) => (tr.kind === "chat-turn" ? "automation" : "clock");
const triggerDetail = (tr: RoutineTrigger) => {
  if (tr.kind === "schedule") return tr.window ? t("bots.routines.trigger.scheduleWindow", { minutes: tr.window, timeZone: tr.timeZone }) : t("bots.routines.trigger.scheduleExact", { timeZone: tr.timeZone });
  if (tr.kind === "every") return t("bots.routines.trigger.every");
  if (tr.kind === "once") return t("bots.routines.trigger.once", { timeZone: tr.timeZone });
  return tr.by === "any" ? t("bots.routines.trigger.turnAny") : t("bots.routines.trigger.turnUser");
};

/**
 * A routine read in the panel, as Grok Bot shows it: what it does, when, where, what it did. Not a
 * form: «Modifica» writes «Modifica la routine «…»: » in the composer and the agent changes it.
 * Better than Grok: the state and the next start on top, «Dove», and an Activity that also keeps
 * the times it did NOT start, with the reason («Perché non è partita?»).
 */
export function RoutineDetail({ client, conversation: c, routine: r, onBack }: { client: Client; conversation: Conversation; routine: Routine; onBack(): void }) {
  const t = useT();
  const [why, setWhy] = useState<string | undefined>();
  const [confirm, setConfirm] = useState(false);
  const runs = (r.runs ?? []).slice().reverse();
  const last = runs[0];
  const lastMissed = runs.find((x) => x.state === "missed" || x.state === "skipped" || x.state === "expired");
  const where = servesOtherComputer() ? otherComputer() : t("bots.thisMacLower");
  return (
    <div className="rd" data-routine-detail={r.id}>
      <div className="ba-card">
        {/* Its switch and the foot's actions act on the routine there: armed on another Computer's page (arming.ts). */}
        <div className="ba-row is-two" {...armAnchor(`routine:${r.id}:${r.enabled}`)}>
          <span className={`ba-dot ${!r.enabled ? "is-idle" : last ? RUN_TONE[last.state] : "is-idle"}`} />
          <span className="ba-x">
            {r.enabled ? (r.nextAt ? t("bots.routines.activeNext", { when: nextWords(r.nextAt) }) : t("bots.routines.activeWaiting")) : t("bots.routines.paused")}
            <span className="ba-sub">{last ? t("bots.routines.lastRun", { when: whenWords(last.startedAt ?? last.queuedAt), state: routineRunStateLabel(last.state).toLowerCase() }) : t("bots.routines.neverRan")}</span>
          </span>
          <button type="button" role="switch" aria-checked={r.enabled} aria-label={r.enabled ? t("bots.routines.pauseAria") : t("bots.routines.resumeAria")} className="ba-toggle" {...armControl} onClick={() => void routineAction(client, c.id, r.id, r.enabled ? "disable" : "enable")} />
        </div>
      </div>
      <h4 className="rd-label">{t("bots.routines.instruction")}</h4>
      <p className="rd-prose">{r.instruction}</p>
      <h4 className="rd-label">{t("bots.routines.whenToRun")}</h4>
      <ul className="rd-triggers">
        {r.triggers.map((tr) => (
          <li key={tr.id} className="rd-trigger">
            <Icon name={triggerIcon(tr)} />
            <span>
              {routineTriggerWords(tr, ownZone())}
              <span className="rd-note">{triggerDetail(tr)}</span>
            </span>
          </li>
        ))}
      </ul>
      <h4 className="rd-label">{t("bots.routines.where")}</h4>
      <div className="rd-trigger">
        <Icon name="laptop" />
        <span>
          {c.bot ? t("bots.routines.whereBotChat", { where }) : t("bots.routines.whereChat", { where })}
          <span className="rd-note">{t("bots.routines.whereNote")}</span>
        </span>
      </div>
      <h4 className="rd-label">{t("bots.panel.tab.activity")}</h4>
      {runs.length ? (
        <ul className="rd-runs">
          {runs.slice(0, 12).map((run) => (
            <RunRow key={run.id} run={run} onWhy={() => setWhy(why === run.id ? undefined : run.id)} open={why === run.id} />
          ))}
        </ul>
      ) : (
        <p className="rd-note is-block">{t("bots.routines.runsEmpty")}</p>
      )}
      {lastMissed && why !== lastMissed.id && (
        <button type="button" className="rd-why" onClick={() => setWhy(lastMissed.id)}>
          {t("bots.routines.whyMissed", { when: whenWords(lastMissed.dueAt ?? lastMissed.queuedAt).toLowerCase() })}
        </button>
      )}
      <p className="rd-note is-block">
        {t("bots.routines.limitsSummary", {
          hours: r.catchUpHours ?? ROUTINE_DEFAULT_CATCH_UP_HOURS,
          perHour: r.perHour ?? ROUTINE_DEFAULT_PER_HOUR,
          revision: r.revision,
        })}
      </p>
      <div className="rd-foot" {...armAnchor(`routine-foot:${r.id}:${r.enabled}:${confirm ? 1 : 0}`)}>
        <button type="button" className="rd-pill" {...armControl} onClick={() => void routineAction(client, c.id, r.id, r.enabled ? "disable" : "enable")}>
          {r.enabled ? t("bots.routines.pause") : t("bots.routines.resume")}
        </button>
        <button
          type="button"
          className="rd-pill"
          data-routine-edit=""
          onClick={() => askInComposer(c.id, t("bots.routines.composerEdit", { name: r.name, id: r.id }))}
        >
          {t("common.edit")}
        </button>
        <button type="button" className="rd-pill is-square" aria-label={t("bots.routines.runNow")} data-tip={t("bots.routines.runNow")} {...armControl} onClick={() => void routineAction(client, c.id, r.id, "run")}>
          <Icon name="play" />
        </button>
        {confirm ? (
          <button
            type="button"
            className="rd-pill is-danger"
            {...armControl}
            onClick={async () => {
              if (await routineAction(client, c.id, r.id, "delete")) onBack();
            }}
          >
            {t("common.delete")}
          </button>
        ) : (
          <button type="button" className="rd-pill is-square" aria-label={t("bots.routines.deleteAria", { name: r.name })} data-tip={t("common.delete")} onClick={() => setConfirm(true)}>
            <Icon name="trash" />
          </button>
        )}
      </div>
      {confirm && <p className="rd-note is-block">{t("bots.routines.deleteConfirmNote")}</p>}
    </div>
  );
}

function RunRow({ run, open, onWhy }: { run: RoutineRun; open: boolean; onWhy(): void }) {
  const t = useT();
  const when = whenWords(run.startedAt ?? run.dueAt ?? run.queuedAt);
  const detail = run.report ?? run.trigger.label;
  return (
    <li className="rd-run">
      <button type="button" className="rd-run-line" onClick={onWhy} aria-expanded={open}>
        <span className="rd-run-time">{when}</span>
        <span className={`ba-dot ${RUN_TONE[run.state]}`} />
        <span className="rd-run-what">
          {routineRunStateLabel(run.state)}
          {run.count && run.count > 1 ? ` (${run.count})` : ""} · {detail}
        </span>
      </button>
      {open && (
        <p className="rd-run-why">
          {run.reason ?? (run.state === "delivered" ? t("bots.routines.runDelivered") : run.state === "silent" ? t("bots.routines.runSilent") : routineRunStateLabel(run.state))}
          {run.trigger.label && run.reason ? ` ${t("bots.routines.runTrigger", { label: run.trigger.label })}` : ""}
        </p>
      )}
    </li>
  );
}
