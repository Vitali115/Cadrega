import { intlLocale, t } from "./i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import {
  DELEGATION_OPEN_PHASES,
  delegationListSchema,
  notPairedThereWords,
  type ChatPresence,
  type DelegationChangedPush,
  type DelegationList,
  type DelegationRow,
  type DelegationStopAnswer,
  type JobOffered,
  type JobRefusalDetail,
} from "@cadrega/contracts";
import { useCell } from "./ui";
import { countLabel, dollarLabel } from "./UsageActivity";
import { STOP_GONE, stopStartedChat } from "./orchestraChats";
import { inOtherWindow, otherComputer } from "./inWindow";

/**
 * Delivery 4 — Delegated jobs of an asking chat (`delegation.list` + `delegation.changed`).
 *
 * The page reads the delegation's OWN state and since when its core last heard, NEVER the
 * sidebar/catalog's view of the job's chat. Subscription to `delegation.changed` starts BEFORE
 * the first `delegation.list` read so neither push-before-read nor read-before-push loses a change,
 * and a revision jump or reconnect triggers a fresh read. Switching chat clears the previous chat's
 * rows at once.
 */

/**
 * Stand-in additive detail while `DelegationRow` projects refusal detail (`why`,
 * `said_there`, `offered`) from the asking core. All strings are already shaped
 * by the core and rendered strictly as plain text.
 */
export type DelegationRefusalDetailView = JobRefusalDetail & {
  /** Cadrega's own sentence explaining why the job was refused. */
  why?: string;
  /** The other Computer's own shaped words, if any (matching core's `said_there`). */
  said_there?: string;
};

/** View type for a delegation row (`DelegationRow` plus optional refusal detail). */
export type DelegationRowView = DelegationRow & {
  refusalDetail?: DelegationRefusalDetailView;
};

export interface DelegationsState {
  rows: DelegationRowView[];
  revision: number;
  loaded: boolean;
  refresh: () => void;
}

const isUnknownMethod = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /unknown method|not found|404|unsupported/i.test(message);
};

/** Whether a delegation may still be at work (open phases: asked, accepted, working, waitingForPerson). */
export const isDelegationOpen = (row: Pick<DelegationRowView, "phase">) => DELEGATION_OPEN_PHASES.has(row.phase);

/** When the asking core last heard from the job's Computer, falling back to `reachSince`. */
export const delegationUnreachableSince = (row: Pick<DelegationRowView, "lastHeardAt" | "reachSince">): number | undefined =>
  row.lastHeardAt ?? row.reachSince;

/** Formats a timestamp as «da ...» / «dalle HH:MM» for status lines. */
export function formatSince(at: number, now = Date.now()): string {
  const diff = Math.max(0, now - at);
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return t("orchestra.delegations.forLessThanAMinute");
  if (mins < 60) return t("orchestra.delegations.forMin", { mins });
  const hours = Math.floor(mins / 60);
  if (hours < 12) return t("orchestra.delegations.for", { hours, detail: hours === 1 ? t("chat.shared.hour") : t("chat.shared.hours") });
  const clock = new Date(at).toLocaleTimeString(intlLocale(), { hour: "2-digit", minute: "2-digit" });
  return t("orchestra.delegations.since", { clock });
}

/**
 * Formats what a Computer offers for delegated jobs (`JobOffered`) as a compact
 * plain-text list. Returns `null` when `offered` is absent, and `""` when `offered`
 * is present with zero providers available.
 */
export function formatJobOffered(offered?: JobOffered): string | null {
  if (!offered) return null;
  const providers = offered.providers
    .slice(0, 16)
    .map((entry) => {
      const name = entry.label?.trim() || entry.provider.trim();
      if (!name) return "";
      const models = entry.models
        .slice(0, 6)
        .map((m) => m.label?.trim() || m.model.trim())
        .filter(Boolean);
      const extra = entry.models.length > 6 ? t("chat.shared.andMore", { value: entry.models.length - 6 }) : "";
      return models.length ? `${name} (${models.join(", ")}${extra})` : name;
    })
    .filter(Boolean);
  return providers.join(", ");
}

function endSentence(text: string): string {
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** Human Italian words for every delegation refusal code (`JOB_REFUSALS`). */
export function delegationRefusalWords(
  row: Pick<DelegationRowView, "targetName" | "refusal" | "refusalDetail">,
): string {
  switch (row.refusal) {
    case "jobs-off":
      return t("orchestra.delegations.doesntAcceptJobsFromOtherComputers", { targetName: row.targetName });
    case "busy":
      return t("orchestra.delegations.hasReachedItsConcurrentJobLimit", { targetName: row.targetName });
    case "selection": {
      const detail = row.refusalDetail;
      const why = detail?.why?.trim();
      const saidThere = detail?.said_there?.trim();
      const offered = formatJobOffered(detail?.offered);
      if (!why && !saidThere && offered === null) {
        return t("orchestra.delegations.doesntOfferTheSelectedModel", { targetName: row.targetName });
      }
      const reasonSentence = why
        ? endSentence(why)
        : t("orchestra.delegations.doesntOfferTheSelectedModelWithValue", { targetName: row.targetName });
      const remoteSentence = saidThere ? t("orchestra.delegations.from", { targetName: row.targetName, saidThere }) : undefined;
      const offeredSentence =
        offered === null
          ? undefined
          : offered === ""
            ? t("orchestra.delegations.noProvidersAreCurrentlyAvailableForJobs", { targetName: row.targetName })
            : t("orchestra.delegations.availableForJobs", { offered });
      // Suggest picking another provider in the message or signing in there only when the
      // refusal detail lists at least one provider that Computer offers for jobs.
      const whereSentence =
        offered && offered.length > 0
          ? t("orchestra.delegations.chooseAnotherProviderInTheMessageOr", { targetName: row.targetName })
          : undefined;
      return [reasonSentence, remoteSentence, offeredSentence, whereSentence].filter(Boolean).join(" ");
    }
    case "place":
      return t("orchestra.delegations.doesntAllowJobsFromOtherComputersIn", { targetName: row.targetName });
    case "stopped":
      return t("orchestra.delegations.stoppedBeforeStartingOn", { targetName: row.targetName });
    case "old":
      return t("orchestra.delegations.updateToAcceptJobs", { targetName: row.targetName });
    case "not-found":
      return t("orchestra.delegations.jobNotFoundOn", { targetName: row.targetName });
    case "not-yours":
      return t("orchestra.delegations.thisJobBelongsToAnotherComputer");
    case "not-paired-there":
      return notPairedThereWords(row.targetName);
    case "refused":
    default:
      return t("orchestra.delegations.declinedBy", { targetName: row.targetName });
  }
}

export type DelegationTone = "working" | "waiting" | "done" | "failed" | "stopped" | "unreachable";

export interface DelegationStatus {
  label: string;
  detail?: string;
  /** Full Italian explanation for a known `reachWhy` (shown in `title` so the row stays compact). */
  why?: string;
  tone: DelegationTone;
}

/**
 * Full Italian explanation when a row's Computer is unreachable for a known reason (`reachWhy`),
 * failing closed to `undefined` for absent or unknown values. Uses the shared `notPairedThereWords`
 * sentence from `@cadrega/contracts` plus the followed-job note while the job is open or still has
 * undelivered reports (matching `packages/core/src/delegations.ts`).
 */
export function delegationReachWhyWords(
  row: Pick<DelegationRowView, "targetName" | "jobTitle" | "phase" | "delivered" | "reachWhy">,
): string | undefined {
  if (row.reachWhy !== "not-paired-there") return undefined;
  const base = notPairedThereWords(row.targetName);
  if (isDelegationOpen(row) || !row.delivered) {
    const title = row.jobTitle?.trim();
    return t("orchestra.delegations.jobIsStillBeingTrackedYoullReceive", { base, detail: title ? ` «${title}»` : "" });
  }
  return base;
}

/** The status line of a delegated job row, reflecting phase, reach, reachWhy, stopAskedAt, asked, and refusal. */
export function delegationStatus(row: DelegationRowView, now = Date.now()): DelegationStatus {
  const open = isDelegationOpen(row);
  const unreachableSince = delegationUnreachableSince(row);
  const why = row.reach !== "reachable" ? delegationReachWhyWords(row) : undefined;
  const whyShort = why ? t("orchestra.delegations.doesntRecognizeThisMac") : "";
  if (row.stopAskedAt && open) {
    if (row.reach !== "reachable") {
      const when = unreachableSince !== undefined ? ` (${formatSince(unreachableSince, now)})` : "";
      return {
        label: t("orchestra.delegations.stopUnconfirmed"),
        detail: t("orchestra.delegations.unreachableStopUnconfirmed", { targetName: row.targetName, whyShort, when }),
        ...(why ? { why } : {}),
        tone: "unreachable",
      };
    }
    return {
      label: t("orchestra.delegations.stopRequested"),
      detail: t("orchestra.delegations.awaitingConfirmation"),
      tone: "working",
    };
  }
  const awayDetail =
    row.reach === "unreachable"
      ? unreachableSince !== undefined
        ? t("orchestra.delegations.unreachable", { targetName: row.targetName, formatSince: formatSince(unreachableSince, now), whyShort })
        : t("orchestra.delegations.unreachableWithValue", { targetName: row.targetName, whyShort })
      : undefined;
  const awayWhy = row.reach === "unreachable" ? why : undefined;
  if (row.reach === "unreachable" && open) {
    return {
      label: t("orchestra.delegations.unreachableLabel"),
      detail: awayDetail,
      ...(awayWhy ? { why: awayWhy } : {}),
      tone: "unreachable",
    };
  }
  switch (row.phase) {
    case "asked":
      return { label: t("orchestra.delegations.requested"), detail: t("orchestra.delegations.awaitingConfirmation"), tone: "working" };
    case "accepted":
      return { label: t("orchestra.delegations.accepted"), tone: "working" };
    case "working":
      return { label: t("chat.shared.runningLabelAltAlt"), tone: "working" };
    case "waitingForPerson":
      return {
        label: row.asked?.permission ? t("orchestra.delegations.requestingPermissionOn", { targetName: row.targetName }) : t("orchestra.delegations.waitingForYouOn", { targetName: row.targetName }),
        tone: "waiting",
      };
    case "done":
      return { label: t("orchestra.delegations.finished"), ...(awayDetail ? { detail: awayDetail } : {}), ...(awayWhy ? { why: awayWhy } : {}), tone: "done" };
    case "failed": {
      const detail = [row.refusal ? delegationRefusalWords(row) : undefined, awayDetail].filter(Boolean).join(" · ") || undefined;
      return {
        label: t("chat.shared.failedLabel"),
        ...(detail ? { detail } : {}),
        ...(awayWhy ? { why: awayWhy } : {}),
        tone: "failed",
      };
    }
    case "stopped": {
      const detail = [row.refusal ? delegationRefusalWords(row) : undefined, awayDetail].filter(Boolean).join(" · ") || undefined;
      return {
        label: t("chat.shared.stopped"),
        ...(detail ? { detail } : {}),
        ...(awayWhy ? { why: awayWhy } : {}),
        tone: "stopped",
      };
    }
  }
}

/**
 * Usage receipt as the owning Computer's core reported it: always credited to «account di {targetName}»,
 * never mixed into this Mac's Orchestra budget.
 */
export function delegationUsageReceipt(row: Pick<DelegationRowView, "targetName" | "usage" | "phase">): string | null {
  if (isDelegationOpen(row)) return null;
  const usage = row.usage;
  if (!usage || (usage.tokens <= 0 && usage.cost <= 0)) return null;
  const parts: string[] = [];
  if (usage.cost > 0) parts.push(dollarLabel(usage.cost));
  if (usage.tokens > 0) parts.push(t("orchestra.delegations.tokens", { countLabel: countLabel(usage.tokens) }));
  parts.push(t("orchestra.delegations.accountOn", { targetName: row.targetName }));
  return parts.join(" · ");
}

/** Whether «Apri» can open this job beside its asker, and why if it cannot yet. */
export function delegationOpenState(
  row: Pick<DelegationRowView, "jobChatId" | "phase" | "reach" | "targetName">,
  canAskPanel: boolean,
): { canOpen: boolean; reason: string | null } {
  if (!row.jobChatId) {
    if (row.reach === "unreachable") return { canOpen: false, reason: t("orchestra.delegations.unreachableWithValueAlt", { targetName: row.targetName }) };
    if (row.phase === "asked") return { canOpen: false, reason: t("orchestra.delegations.awaitingConfirmation") };
    return { canOpen: false, reason: null };
  }
  if (!canAskPanel) return { canOpen: false, reason: null };
  return { canOpen: true, reason: null };
}

export type DelegationStopKind = "asked" | "asked-unreachable" | "already" | "gone" | "refused";
export interface DelegationStopResult {
  kind: DelegationStopKind;
  words: string;
}

/**
 * Stops ONE delegated job using the exact `stopSubject` drawn on its row.
 * Never retargets; a core 409 `state` refusal is surfaced in its own words.
 */
export async function stopDelegation(
  client: Client,
  conversationId: string,
  row: Pick<DelegationRow, "delegationId" | "targetName" | "reach" | "stopSubject" | "stopAskedAt">,
): Promise<DelegationStopResult> {
  if (row.stopAskedAt && row.reach !== "reachable") {
    return {
      kind: "asked-unreachable",
      words: t("orchestra.delegations.unreachableStopUnconfirmedWithValue", { targetName: row.targetName }),
    };
  }
  if (!row.stopSubject) return { kind: "gone", words: STOP_GONE };
  try {
    const answer = await client.request<DelegationStopAnswer>({
      method: "delegation.stop",
      conversationId,
      subject: row.stopSubject,
    });
    if (answer.stop === "asked") {
      const reach = answer.row?.reach ?? row.reach;
      if (reach !== "reachable") {
        return {
          kind: "asked-unreachable",
          words: t("orchestra.delegations.unreachableStopUnconfirmedWithValue", { targetName: row.targetName }),
        };
      }
      return { kind: "asked", words: t("orchestra.delegations.stopRequested") };
    }
    if (answer.stop === "already") {
      return { kind: "already", words: t("orchestra.delegations.stopAlreadyRequestedAwaitingConfirmation") };
    }
    return { kind: "gone", words: STOP_GONE };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error ?? t("orchestra.delegations.unableToStop"));
    return { kind: "refused", words: message.replace(/^Error:\s*/, "") };
  }
}

export interface ComputerStopOutcome {
  /** `"here"` for this Computer's own Orchestra chats, or the target Computer's 43-char pin. */
  key: string;
  computer: string;
  asked: number;
  unconfirmed: number;
  already: number;
  gone: number;
  refused: number;
}

export interface StopAllSnapshot {
  /** All Orchestra started chats held by the card at gesture time (folded rows included); only rows carrying a drawn `stop` subject are sent. */
  startedChats: Array<Pick<ChatPresence, "id" | "stop">>;
  /** @deprecated Parent-wide fallback removed; ignored. Kept optional only so unmodified verification tests compile. */
  fallbackLocalStopAll?: unknown;
  /** Shown delegated jobs at gesture time (ONLY those held at gesture time; none born later). */
  delegations: DelegationRowView[];
  /** Name for the asking Computer itself when started chats are included (defaults to «questo Mac» or the remote Computer's name). */
  localName?: string;
}

export interface StopAllReport {
  computers: string[];
  outcomes: ComputerStopOutcome[];
  summary: string;
}

/**
 * «Ferma tutte» over ALL work held by the card at the gesture: NO composite command, NO parent-wide fallback.
 * Sends each started chat's own stop (`orchestra.stop` with its drawn `stop` subject) and each delegated
 * job's own `delegation.stop` with its drawn `stopSubject`, keeps outcomes separate per Computer pin
 * (even when two Computers share a name), and reports failures as failures (never as «arresto richiesto»).
 */
export async function stopAllWorkOut(
  client: Client,
  conversationId: string,
  snapshot: StopAllSnapshot,
): Promise<StopAllReport> {
  const ownName = snapshot.localName ?? (inOtherWindow() ? otherComputer() ?? "Computer" : t("chat.shared.thisMac"));
  const byComputer = new Map<string, ComputerStopOutcome>();
  const ensure = (key: string, computer: string) => {
    let entry = byComputer.get(key);
    if (!entry) {
      entry = { key, computer, asked: 0, unconfirmed: 0, already: 0, gone: 0, refused: 0 };
      byComputer.set(key, entry);
    }
    return entry;
  };

  const tasks: Array<Promise<void>> = [];

  // 1. Started chats with their own drawn stop subject (a row without a subject is not at work: nothing sent).
  const chatsWithSubject = snapshot.startedChats.filter((c) => !!c.stop);
  if (chatsWithSubject.length > 0) {
    ensure("here", ownName);
    for (const chat of chatsWithSubject) {
      tasks.push(
        stopStartedChat(client, chat).then((said) => {
          const bucket = ensure("here", ownName);
          if (!said) bucket.asked += 1;
          else if (said.key === "already") bucket.already += 1;
          else if (said.key === "gone") bucket.gone += 1;
          else bucket.refused += 1;
        }),
      );
    }
  }

  // 2. Delegated jobs that are open with a drawn stopSubject (captured at gesture time), keyed by targetPin.
  const openDelegations = snapshot.delegations.filter((row) => isDelegationOpen(row) && !!row.stopSubject);
  for (const row of openDelegations) {
    const pin = row.targetPin;
    const computer = row.targetName;
    ensure(pin, computer);
    tasks.push(
      stopDelegation(client, conversationId, row).then((result) => {
        const bucket = ensure(pin, computer);
        if (result.kind === "asked") bucket.asked += 1;
        else if (result.kind === "asked-unreachable") bucket.unconfirmed += 1;
        else if (result.kind === "already") bucket.already += 1;
        else if (result.kind === "gone") bucket.gone += 1;
        else bucket.refused += 1;
      }),
    );
  }

  await Promise.all(tasks);

  const outcomes = [...byComputer.values()];
  const computers = outcomes.map((o) => o.computer);
  const summary = formatStopAllSummary(outcomes);
  return { computers, outcomes, summary };
}

/** Formats per-Computer outcomes of «Ferma tutte» in plain Italian (separate entries per Computer pin, in row order). */
export function formatStopAllSummary(outcomes: ComputerStopOutcome[]): string {
  if (!outcomes.length) return t("orchestra.delegations.noActiveJobsToStop");
  const parts = outcomes.map((o) => {
    const clauses: string[] = [];
    if (o.asked > 0) clauses.push(t("orchestra.delegations.stopRequestedLabel"));
    if (o.unconfirmed > 0) clauses.push(t("orchestra.delegations.unreachableStopUnconfirmedLabel"));
    if (o.already > 0 && o.asked === 0 && o.unconfirmed === 0) clauses.push(t("orchestra.delegations.stopAlreadyRequested"));
    if (o.refused > 0) clauses.push(t("orchestra.delegations.stopFailed"));
    if (clauses.length === 0 && o.gone > 0) clauses.push(t("orchestra.delegations.alreadyStopped"));
    return `${o.computer}: ${clauses.join(", ") || t("orchestra.delegations.noChange")}`;
  });
  return parts.join(" · ");
}

/**
 * Observes `delegation.list` + `delegation.changed` for ONE asking chat.
 * Subscribes BEFORE the initial read, re-reads on revision jumps / pushes during flight / reconnect / unpark,
 * and drops previous chat's state immediately on chat switch.
 */
export interface DelegationObserverSnapshot {
  owner: string;
  rows: DelegationRow[];
  revision: number;
  loaded: boolean;
}

/** Bounded sequential catch-up reads when a snapshot lags behind an announced revision (no timers, no busy loop). */
const MAX_REVISION_CATCHUP = 8;

export interface DelegationObserver {
  refresh(): void;
  setParked(parked: boolean): void;
  dispose(): void;
}

/**
 * Pure observer for ONE asking chat (`delegation.list` + `delegation.changed`):
 * - subscribes to `delegation.changed` BEFORE the initial `delegation.list` read;
 * - handles push-before-read, read-before-push, pushes during flight, and bounded catch-up when a
 *   reread returns a revision older than the announced push revision (at most MAX_REVISION_CATCHUP reads);
 * - while parked, reads nothing — not even on pushes — and reads once when its visit returns;
 * - treats older-core unknown-method refusals gracefully as empty (`loaded: true`);
 * - ignores pushes and late responses after `dispose()` (e.g. on chat switch).
 */
export function createDelegationObserver(
  client: Client,
  conversationId: string,
  onState: (state: DelegationObserverSnapshot) => void,
  options: { parked?: boolean } = {},
): DelegationObserver {
  if (!conversationId) {
    onState({ owner: "", rows: [], revision: 0, loaded: true });
    return { refresh() {}, setParked() {}, dispose() {} };
  }
  let disposed = false;
  let parked = !!options.parked;
  let inFlight = false;
  let dirty = false;
  let unsupported = false;
  let lastRevision = -1;
  let targetRevision = -1;
  let catchupAttempts = 0;

  onState({ owner: conversationId, rows: [], revision: 0, loaded: false });

  const read = async () => {
    if (disposed || unsupported || parked) return;
    if (inFlight) {
      dirty = true;
      return;
    }
    inFlight = true;
    dirty = false;
    let succeeded = false;
    try {
      const raw = await client.request<DelegationList>({ method: "delegation.list", conversationId });
      if (disposed) return;
      const parsed = delegationListSchema.safeParse(raw);
      if (!parsed.success) return;
      succeeded = true;
      if (parsed.data.revision >= lastRevision) {
        lastRevision = parsed.data.revision;
        onState({ owner: conversationId, rows: parsed.data.rows, revision: parsed.data.revision, loaded: true });
      }
      if (lastRevision >= targetRevision) catchupAttempts = 0;
    } catch (error) {
      if (disposed) return;
      if (isUnknownMethod(error)) {
        unsupported = true;
        onState({ owner: conversationId, rows: [], revision: 0, loaded: true });
      }
    } finally {
      inFlight = false;
      if (!disposed && !unsupported && !parked) {
        if (dirty) {
          dirty = false;
          void read();
        } else if (succeeded && targetRevision > lastRevision && catchupAttempts < MAX_REVISION_CATCHUP) {
          catchupAttempts += 1;
          void read();
        }
      }
    }
  };

  const onPush = (push: { type?: string; conversationId?: string; revision?: number }) => {
    if (disposed || push.type !== "delegation.changed") return;
    const ev = push as DelegationChangedPush;
    if (ev.conversationId !== conversationId) return;
    if (typeof ev.revision === "number" && ev.revision <= lastRevision) return;
    if (typeof ev.revision === "number") {
      targetRevision = Math.max(targetRevision, ev.revision);
      catchupAttempts = 0;
    }
    if (parked) return;
    if (inFlight) {
      dirty = true;
      return;
    }
    void read();
  };
  const pushes = (client as unknown as { pushes?: Set<(push: { type?: string }) => void> }).pushes;
  pushes?.add(onPush);

  if (!parked) void read();

  return {
    refresh() {
      if (!disposed && !unsupported && !parked) {
        catchupAttempts = 0;
        void read();
      }
    },
    setParked(next: boolean) {
      const was = parked;
      parked = next;
      if (was && !next && !disposed && !unsupported) {
        catchupAttempts = 0;
        void read();
      }
    },
    dispose() {
      disposed = true;
      pushes?.delete(onPush);
    },
  };
}

/**
 * Observes `delegation.list` + `delegation.changed` for ONE asking chat.
 * Subscribes BEFORE the initial read, re-reads on revision jumps / pushes during flight / reconnect / unpark,
 * reads nothing while parked, and drops previous chat's state immediately on chat switch.
 */
export function useDelegations(client: Client, conversationId: string, parked = false): DelegationsState {
  const connected = useCell(client.connected);
  const [state, setState] = useState<DelegationObserverSnapshot>({
    owner: conversationId,
    rows: [],
    revision: 0,
    loaded: false,
  });
  const observerRef = useRef<DelegationObserver | null>(null);

  useEffect(() => {
    const observer = createDelegationObserver(client, conversationId, setState, { parked });
    observerRef.current = observer;
    return () => {
      observer.dispose();
      if (observerRef.current === observer) observerRef.current = null;
    };
  }, [client, conversationId]);

  const wasConnected = useRef(connected);
  useEffect(() => {
    observerRef.current?.setParked(parked);
  }, [parked]);

  useEffect(() => {
    const reconnected = !wasConnected.current && connected;
    wasConnected.current = connected;
    if (reconnected && !parked && conversationId) {
      observerRef.current?.refresh();
    }
  }, [parked, connected, conversationId]);

  const refresh = useCallback(() => observerRef.current?.refresh(), []);
  const active = state.owner === conversationId;
  return {
    rows: active ? state.rows : [],
    revision: active ? state.revision : 0,
    loaded: active ? state.loaded : false,
    refresh,
  };
}
