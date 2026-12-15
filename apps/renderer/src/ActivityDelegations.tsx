import { useT } from "./i18n";
import { useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import type { ChatPresence, ChildStopSubject } from "@cadrega/contracts";
import {
  delegationOpenState,
  delegationStatus,
  delegationUsageReceipt,
  isDelegationOpen,
  stopAllWorkOut,
  stopDelegation,
  type DelegationRowView,
  type DelegationStopKind,
  type StopAllReport,
} from "./delegations";
import { drawnOf, PANEL_STALE, panelSaid, useAskPanel, useRemoteWindow } from "./remoteWindow";
import { armAnchor, armControl, onArmRefused } from "./surfaces/arming";
import { LIST_MOVED } from "./orchestraChats";
import { inOtherWindow, otherComputer } from "./inWindow";
// The row's look wherever it is drawn: the Riepilogo, and a Bot panel's «Lavori affidati».
import "./activity-panel.css";

/**
 * Delegated jobs rendered inside the asking chat's Riepilogo (the one place for work that is out,
 * alongside Orchestra started chats — never a second tray).
 *
 * Every row shows `Affidato a {targetName}`, phase/reach/stop state, usage receipt («account di …»),
 * «Apri» (sending ONLY `remote.panel { op: "job", owner, source?, exposure, delegationId }`), and
 * «Ferma» (sending `delegation.stop` with the exact drawn `stopSubject`).
 * On another Computer's page, «Apri», «Ferma», and «Ferma tutte» are consequential (arming.ts).
 */
function childStopSubjectKey(stop: ChildStopSubject): string {
  if (stop.kind === "run") return `run:${stop.runId}`;
  if (stop.kind === "queued") return `queued:${stop.since}`;
  return `held:${stop.turnId}`;
}

export function ActivityDelegations({
  client,
  owner,
  rows,
  startedChats = [],
  standalone = false,
  onChanged,
}: {
  client: Client;
  owner: string;
  rows: DelegationRowView[];
  /** All Orchestra started chats held by the card (folded rows included); those carrying a drawn `stop` subject are included in «Ferma tutte». */
  startedChats?: Array<Pick<ChatPresence, "id" | "stop">>;
  /** True when the asking chat has delegated jobs but no local Orchestra started chats. */
  standalone?: boolean;
  onChanged?: () => void;
}) {
  const t = useT();
  const remoteWindow = useRemoteWindow();
  const drawn = drawnOf(remoteWindow);
  const ask = useAskPanel();
  const visitStillCurrent = () => {
    if (!drawn || !remoteWindow.current) return !inOtherWindow();
    const now = remoteWindow.current();
    return !!now && now.owner === drawn.owner && now.exposure === drawn.exposure;
  };
  const [rowNotices, setRowNotices] = useState<Record<string, { words: string; kind: DelegationStopKind | "open-stale" }>>({});
  const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(new Set());
  const [stopAllBusy, setStopAllBusy] = useState(false);
  const [stopAllReport, setStopAllReport] = useState<StopAllReport | null>(null);
  const [listMoved, setListMoved] = useState(false);
  const stopAllBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setRowNotices({});
    setStoppingIds(new Set());
    setStopAllReport(null);
    setListMoved(false);
  }, [owner]);

  useEffect(() => onArmRefused(stopAllBox.current, () => setListMoved(true)), [rows.length, startedChats.length]);

  if (!rows.length) return null;

  const openDelegations = rows.filter((r) => isDelegationOpen(r) && !!r.stopSubject);
  const activeStarted = startedChats.filter((c) => !!c.stop);
  const canStopAll = openDelegations.length > 0 || activeStarted.length > 0;

  // Computers involved in «Ferma tutte» as drawn right now: human names for UI + pins/codes only for data-*.
  const involvedComputers: string[] = [];
  const involvedTargets: string[] = [];
  if (activeStarted.length > 0) {
    involvedComputers.push(inOtherWindow() ? (otherComputer() ?? "Computer") : t("chat.shared.thisMac"));
    involvedTargets.push("here");
  }
  for (const row of openDelegations) {
    if (!involvedComputers.includes(row.targetName)) involvedComputers.push(row.targetName);
    if (!involvedTargets.includes(row.targetPin)) involvedTargets.push(row.targetPin);
  }
  const stopAllSubject = `stop-all:${owner}:${openDelegations.map((r) => `${r.delegationId}:${r.phase}:${r.since}`).join(",")}:${activeStarted.map((c) => `${c.id}:${childStopSubjectKey(c.stop!)}`).join(",")}`;

  const handleOpen = async (row: DelegationRowView) => {
    if (!ask) return;
    setListMoved(false);
    const asked = await ask({ op: "job", delegationId: row.delegationId });
    if (asked === "stale") {
      setRowNotices((prev) => ({ ...prev, [row.delegationId]: { words: panelSaid.get() ?? PANEL_STALE, kind: "open-stale" } }));
    } else {
      setRowNotices((prev) => {
        if (!(row.delegationId in prev)) return prev;
        const next = { ...prev };
        delete next[row.delegationId];
        return next;
      });
    }
  };

  const handleStop = async (row: DelegationRowView) => {
    if (!visitStillCurrent()) return;
    if (!row.stopSubject || stoppingIds.has(row.delegationId)) return;
    setListMoved(false);
    setStoppingIds((prev) => new Set(prev).add(row.delegationId));
    try {
      const result = await stopDelegation(client, owner, row);
      setRowNotices((prev) => ({ ...prev, [row.delegationId]: { words: result.words, kind: result.kind } }));
      onChanged?.();
    } finally {
      setStoppingIds((prev) => {
        const next = new Set(prev);
        next.delete(row.delegationId);
        return next;
      });
    }
  };

  const handleStopAll = async () => {
    if (!visitStillCurrent()) return;
    if (!canStopAll || stopAllBusy) return;
    // Capture ONLY the items held by the card at the gesture (never rows born after).
    const snapshot = {
      startedChats: activeStarted.map((c) => ({ id: c.id, stop: c.stop })),
      delegations: openDelegations.map((r) => ({ ...r })),
    };
    setListMoved(false);
    setStopAllBusy(true);
    try {
      const report = await stopAllWorkOut(client, owner, snapshot);
      setStopAllReport(report);
      onChanged?.();
    } finally {
      setStopAllBusy(false);
    }
  };

  const now = Date.now();
  const stopAllLabel =
    involvedComputers.length > 0
      ? t("activity.activityDelegations.stopAll", { join: involvedComputers.join(", ") })
      : t("chat.shared.stopAll");

  const body = (
    <div className="activity-delegations" data-delegation-list="">
      {standalone ? (
        <div className="activity-delegations-head">
          <span className="activity-head-label">{rows.every((r) => r.orchestraKey) ? t("chat.shared.orchestraOtherComputers") : t("chat.shared.delegatedJobs")}</span>
          <span className="activity-count">· {rows.length}</span>
          <span className="od-spacer" />
          {canStopAll && (
            <div ref={stopAllBox} className="activity-delegations-stopall-wrap" {...armAnchor(stopAllSubject)}>
              <button
                type="button"
                className="activity-delegation-btn is-stop-all"
                data-stop-all=""
                data-stop-all-targets={involvedTargets.join(",")}
                aria-label={stopAllLabel}
                title={stopAllLabel}
                disabled={stopAllBusy}
                {...armControl}
                onClick={() => void handleStopAll()}
              >
                {stopAllLabel}
              </button>
            </div>
          )}
        </div>
      ) : (
        canStopAll && (
          <div className="activity-delegations-bar">
            <span className="activity-delegations-subhead">{t("activity.activityDelegations.onOtherComputers")}</span>
            <span className="od-spacer" />
            <div ref={stopAllBox} className="activity-delegations-stopall-wrap" {...armAnchor(stopAllSubject)}>
              <button
                type="button"
                className="activity-delegation-btn is-stop-all"
                data-stop-all=""
                data-stop-all-targets={involvedTargets.join(",")}
                aria-label={stopAllLabel}
                title={stopAllLabel}
                disabled={stopAllBusy}
                {...armControl}
                onClick={() => void handleStopAll()}
              >
                {stopAllLabel}
              </button>
            </div>
          </div>
        )
      )}

      {listMoved && (
        <div className="activity-delegation-notice" role="status" data-delegation-moved="">
          {LIST_MOVED}
        </div>
      )}

      {stopAllReport && (
        <div
          className="activity-delegation-notice"
          role="status"
          data-stop-all-report=""
          >
          {stopAllReport.summary}
        </div>
      )}

      {rows.map((row) => (
        <DelegationRowItem
          key={row.delegationId}
          row={row}
          now={now}
          canAskPanel={!!ask}
          stopping={stoppingIds.has(row.delegationId)}
          notice={(() => {
            const entry = rowNotices[row.delegationId];
            if (!entry) return undefined;
            if (entry.kind === "open-stale") return entry.words;
            // Once the row has ended (e.g. confirmed stopped/done/failed), the row's own state replaces any earlier stop notice.
            if (!isDelegationOpen(row)) return undefined;
            // Once the snapshot itself carries stopAskedAt, status.detail already shows the live stop state.
            if (row.stopAskedAt && (entry.kind === "asked" || entry.kind === "asked-unreachable" || entry.kind === "already")) {
              return undefined;
            }
            return entry.words;
          })()}
          onOpen={() => void handleOpen(row)}
          onStop={() => void handleStop(row)}
          onRefused={() => setListMoved(true)}
        />
      ))}
    </div>
  );

  if (standalone) {
    return (
      <div className="activity-group activity-orchestra od-section" data-kind="card" data-group="orchestra">
        <div className="activity-rule" />
        {body}
      </div>
    );
  }
  return body;
}

function DelegationRowItem({
  row,
  now,
  canAskPanel,
  stopping,
  notice,
  onOpen,
  onStop,
  onRefused,
}: {
  row: DelegationRowView;
  now: number;
  canAskPanel: boolean;
  stopping: boolean;
  notice?: string;
  onOpen: () => void;
  onStop: () => void;
  onRefused: () => void;
}) {
  const t = useT();
  const rowEl = useRef<HTMLDivElement>(null);
  useEffect(() => onArmRefused(rowEl.current, onRefused), [onRefused]);

  const status = delegationStatus(row, now);
  const receipt = delegationUsageReceipt(row);
  const openState = delegationOpenState(row, canAskPanel);
  const canStop = isDelegationOpen(row) && !!row.stopSubject;
  const anchorSubject = `delegation:${row.delegationId}:${row.phase}:${row.since}:${row.reach}:${row.stopAskedAt ?? 0}`;

  return (
    <div
      ref={rowEl}
      className="activity-row activity-delegation"
      data-delegation-row={row.delegationId}
      data-delegation-target={row.targetPin}
      data-delegation-phase={row.phase}
      data-delegation-reach={row.reach}
      // The phase's own «since», the one the stop's subject and the armed anchor carry: what a reader
      // compares with the core's subject. Since when the Computer is away is said in the row's words.
      data-delegation-since={row.since}
      data-delegation-stop-asked={row.stopAskedAt ? "1" : undefined}
      data-delegation-tokens={row.usage?.tokens ?? undefined}
      data-delegation-cost={row.usage?.cost ?? undefined}
      data-delegation-tone={status.tone}
      {...armAnchor(anchorSubject)}
    >
      <div className="activity-delegation-text">
        <div className="activity-delegation-head">
          <span className="activity-delegation-title">{t("activity.activityDelegations.delegatedTo")} {row.targetName}</span>
          <span className="activity-delegation-phase">{status.label}</span>
        </div>
        {(row.jobTitle || row.orchestraKey) && <div className="activity-delegation-job">{row.jobTitle || row.orchestraKey}</div>}
        {status.detail && (
          <div className="activity-delegation-meta" title={status.why}>
            {status.detail}
          </div>
        )}
        {receipt && (
          <div className="activity-delegation-usage" data-delegation-usage="">
            {receipt}
          </div>
        )}
        {!openState.canOpen && openState.reason && !status.detail && (
          <div className="activity-delegation-meta">{openState.reason}</div>
        )}
        {notice && (
          <div className="activity-delegation-said" role="status" data-delegation-said="">
            {notice}
          </div>
        )}
      </div>

      <div className="activity-delegation-actions">
        {openState.canOpen ? (
          <button
            type="button"
            className="activity-delegation-btn"
            data-delegation-open={row.delegationId}
            aria-label={t("activity.activityDelegations.openJobOn", { targetName: row.targetName })}
            {...armControl}
            onClick={onOpen}
          >
            {t("chat.shared.open")}
          </button>
        ) : openState.reason ? (
          <span className="activity-delegation-wait" data-delegation-wait="">
            {openState.reason}
          </span>
        ) : null}

        {canStop && (
          <button
            type="button"
            className="activity-delegation-btn is-stop"
            data-delegation-stop={row.delegationId}
            aria-label={t("activity.activityDelegations.stopJobOn", { targetName: row.targetName })}
            disabled={stopping}
            {...armControl}
            onClick={onStop}
          >
            {t("chat.shared.stop")}
          </button>
        )}
      </div>
    </div>
  );
}
