import {
  notificationDndActive,
  notificationMuteKey,
  type LimitCycle,
  type LimitDelivery,
  type NotificationGroup,
  type NotificationLedger,
  type NotificationSettings,
  type UsageSnapshot,
} from "@cadrega/contracts";

/** LimitReducer in the native engine. Only a deadline or an explicit new cycle ends a receipt. */
export function advanceLimits(
  ledger: NotificationLedger,
  usage: UsageSnapshot | null,
  settings: NotificationSettings,
  now: number,
) {
  const events: LimitDelivery["events"] = [];
  const cycles = new Map(ledger.cycles.map((c) => [notificationMuteKey(c), c]));
  const enabled =
    settings.enabled &&
    settings.categories.limits &&
    !notificationDndActive(settings, now);
  const muted = (c: LimitCycle) =>
    settings.muted.some(
      (m) =>
        notificationMuteKey(m) === notificationMuteKey(c) &&
        (m.resetsAt === null || m.resetsAt > now || m.resetsAt === c.resetsAt),
    );
  for (const [key, c] of cycles) {
    if (c.resetsAt === null || c.resetsAt > now) continue;
    if (
      enabled &&
      settings.limitReset &&
      c.stage === "reached" &&
      c.announced !== false &&
      !muted(c)
    )
      events.push({ cycle: c, stage: "reset" });
    cycles.delete(key);
  }
  for (const a of usage?.accounts ?? []) {
    const limits = a.limits;
    if (!limits || limits.stale || limits.unavailable) continue;
    const windows = [...limits.windows];
    if (
      limits.credits?.balance !== undefined &&
      !limits.credits.unlimited &&
      !windows.some((w) => w.id === "credits")
    ) {
      if (limits.credits.balance > 0)
        cycles.delete(
          notificationMuteKey({
            provider: a.provider,
            account: a.instanceId,
            window: "credits",
          }),
        );
      windows.push({
        id: "credits",
        kind: "other",
        usedPercent: limits.credits.balance <= 0 ? 100 : 0,
      });
    }
    for (const w of windows) {
      if (w.resetsAt !== undefined && w.resetsAt <= now) continue;
      const c: LimitCycle = {
        provider: a.provider,
        account: a.instanceId,
        window: w.id,
        resetsAt: w.resetsAt ?? null,
        pct: w.usedPercent,
        stage: w.usedPercent >= 100 ? "reached" : "near",
      };
      const key = notificationMuteKey(c);
      let prior = cycles.get(key);
      if (
        prior &&
        prior.resetsAt !== null &&
        c.resetsAt !== null &&
        prior.resetsAt !== c.resetsAt
      ) {
        if (c.resetsAt < prior.resetsAt) continue;
        cycles.delete(key);
        prior = undefined;
      }
      if (prior && prior.resetsAt === null && c.resetsAt !== null)
        cycles.set(key, { ...prior, resetsAt: c.resetsAt });
      c.resetsAt ??= prior?.resetsAt ?? null;
      if (
        c.pct < settings.limitThreshold ||
        prior?.stage === "reached" ||
        prior?.stage === c.stage
      )
        continue;
      if (!prior && cycles.size >= MAX_RECEIPTS) continue;
      cycles.set(key, c);
      if (enabled && !muted(c)) events.push({ cycle: c, stage: c.stage });
      else c.announced = false;
    }
  }
  const remaining = [...cycles.values()].slice(-MAX_RECEIPTS);
  const deadlines = remaining.flatMap((c) =>
    c.resetsAt === null ? [] : [c.resetsAt],
  );
  return {
    ledger: { ...ledger, cycles: remaining },
    delivery: {
      events,
      nextWake: deadlines.length ? Math.min(...deadlines) : null,
    },
  };
}

/** GroupReceipt in the native engine. The presenting surface alone updates a live group. */
export function claimGroup(
  ledger: NotificationLedger,
  event: NotificationGroup,
  now: number,
) {
  const groups = Object.fromEntries(
    Object.entries(ledger.groups).filter(([, g]) => g.until > now),
  );
  const existing = groups[event.key];
  if (!existing && Object.keys(groups).length >= MAX_RECEIPTS)
    return { ledger: { ...ledger, groups }, granted: false, count: 0 };
  const joining = existing && now - existing.at < 3000;
  if (
    existing &&
    (!joining ||
      existing.consumer !== event.consumer ||
      existing.seen.includes(event.occurrence))
  ) {
    return {
      ledger: { ...ledger, groups },
      granted: false,
      count: existing.count,
    };
  }
  const count = event.count ?? (existing?.count ?? 0) + 1;
  groups[event.key] = {
    at: existing?.at ?? now,
    until: existing?.until ?? now + event.cooldown,
    consumer: event.consumer,
    seen: [...(existing?.seen ?? []), event.occurrence],
    count,
  };
  return { ledger: { ...ledger, groups }, granted: true, count };
}

const RETENTION = 30 * 24 * 60 * 60 * 1000;
const MAX_RECEIPTS = 4096;
const MAX_PER_KEY = 64;
type Identity = import("@cadrega/contracts").NotificationIdentity;
type ReceiptStatus = NotificationLedger["history"][number]["status"];

function same(a: Identity, b: Identity) {
  return a.key === b.key && a.occurrence === b.occurrence;
}

export function pruneLedger(
  saved: NotificationLedger,
  now: number,
  valid: (id: Identity) => boolean,
): NotificationLedger {
  const migrated = Object.entries(saved.receipts).map(([key, occurrence]) => ({
    key,
    occurrence,
    at: now,
    status: "presented" as const,
  }));
  const counts = new Map<string, number>();
  const history = [...migrated, ...saved.history]
    .reverse()
    .filter((row) => {
      if (row.at <= now - RETENTION || !valid(row)) return false;
      const count = counts.get(row.key) ?? 0;
      counts.set(row.key, count + 1);
      return count < MAX_PER_KEY;
    })
    .slice(0, MAX_RECEIPTS)
    .reverse();
  return {
    ...saved,
    receipts: {},
    history,
    leases: saved.leases.filter((row) => row.until > now && valid(row)),
    pendingLimits: saved.pendingLimits
      .filter((row) => row.at > now - RETENTION)
      .slice(-MAX_RECEIPTS),
    groups: Object.fromEntries(
      Object.entries(saved.groups)
        .filter(([, g]) => g.until > now)
        .slice(-MAX_RECEIPTS),
    ),
  };
}

/** DeliveryLease. A window gets a short exclusive turn; only settlement consumes the occurrence. */
export function reserveDelivery(
  ledger: NotificationLedger,
  id: Identity,
  consumer: string,
  token: string,
  now: number,
  suppressed = false,
): import("@cadrega/contracts").NotificationReservation {
  if (
    id.key === "limit" &&
    !ledger.pendingLimits.some((row) => row.occurrence === id.occurrence)
  )
    return { granted: false };
  const receipt = ledger.history.find((row) => same(row, id));
  if (receipt)
    return { granted: false, suppressed: receipt.status === "suppressed" };
  const existing = ledger.leases.find(
    (row) => same(row, id) && row.until > now,
  );
  if (suppressed) {
    finishDelivery(ledger, id, "suppressed", now);
    return { granted: false, suppressed: true };
  }
  // A delayed release from an earlier request must never cancel a newer attempt.
  if (existing) return { granted: false, until: existing.until };
  if (ledger.leases.length >= MAX_RECEIPTS)
    return { granted: false, until: now + 30000 };
  const until = now + 30000;
  ledger.leases.push({
    key: id.key,
    occurrence: id.occurrence,
    consumer,
    token,
    until,
  });
  return { granted: true, token, until };
}

function finishDelivery(
  ledger: NotificationLedger,
  id: Identity,
  status: ReceiptStatus,
  now: number,
) {
  ledger.leases = ledger.leases.filter((row) => !same(row, id));
  if (id.key === "limit") {
    const event = ledger.pendingLimits.find(
      (row) => row.occurrence === id.occurrence,
    );
    if (event?.stage === "reached") {
      const cycle = ledger.cycles.find(
        (c) =>
          notificationMuteKey(c) === notificationMuteKey(event.cycle) &&
          c.resetsAt === event.cycle.resetsAt,
      );
      if (cycle) cycle.announced = status === "presented";
    }
    ledger.pendingLimits = ledger.pendingLimits.filter(
      (row) => row.occurrence !== id.occurrence,
    );
  } else {
    ledger.history.push({
      key: id.key,
      occurrence: id.occurrence,
      at: now,
      status,
    });
  }
}

export function settleDelivery(
  ledger: NotificationLedger,
  consumer: string,
  token: string,
  status: ReceiptStatus | "release",
  now: number,
) {
  const lease = ledger.leases.find(
    (row) =>
      row.consumer === consumer && row.token === token && row.until > now,
  );
  if (!lease) return false;
  if (status === "release")
    ledger.leases = ledger.leases.filter((row) => row !== lease);
  else finishDelivery(ledger, lease, status, now);
  return true;
}

/** LimitOutbox. Observing a threshold and presenting it can happen on different clients. */
export function pendingLimits(
  saved: NotificationLedger,
  usage: UsageSnapshot | null,
  settings: NotificationSettings,
  now: number,
  newId: () => string,
) {
  const next = advanceLimits(saved, usage, settings, now);
  const ledger = next.ledger;
  const allowed = (c: LimitCycle) =>
    settings.enabled &&
    settings.categories.limits &&
    !notificationDndActive(settings, now) &&
    !settings.muted.some(
      (m) =>
        notificationMuteKey(m) === notificationMuteKey(c) &&
        (m.resetsAt === null || m.resetsAt === c.resetsAt),
    );
  ledger.pendingLimits = ledger.pendingLimits.filter((row) => {
    if (row.stage === "reset") return settings.limitReset && allowed(row.cycle);
    const c = ledger.cycles.find(
      (c) => notificationMuteKey(c) === notificationMuteKey(row.cycle),
    );
    if (
      !c ||
      c.stage !== row.stage ||
      (row.cycle.resetsAt !== null && c.resetsAt !== row.cycle.resetsAt)
    )
      return false;
    row.cycle = c;
    return allowed(c);
  });
  for (const event of next.delivery.events) {
    if (event.stage === "reached") event.cycle.announced = false;
    ledger.pendingLimits.push({ ...event, occurrence: newId(), at: now });
  }
  ledger.pendingLimits = ledger.pendingLimits.slice(-MAX_RECEIPTS);
  return {
    ledger,
    delivery: { ...next.delivery, events: ledger.pendingLimits },
  };
}

export function receiptStillValid(
  id: Identity,
  hasChat: (chat: string) => boolean,
  hasApproval: (approval: string) => boolean,
) {
  if (id.key.startsWith("ask:")) return hasApproval(id.occurrence);
  const match =
    /^(?:later|chat-failed|chat-finished|orchestra-finished):(.+)$/.exec(
      id.key,
    );
  return !match || hasChat(match[1]!);
}
