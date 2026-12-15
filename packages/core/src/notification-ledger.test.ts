import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  NOTIFICATION_DEFAULTS,
  notificationLedgerSchema,
  type UsageSnapshot,
  type UsageAccount,
  type LimitDelivery,
} from "@cadrega/contracts";
import { jsonFile } from "./json-file";
import { advanceLimits } from "./notification-ledger";

const enabledSettings = { ...NOTIFICATION_DEFAULTS, enabled: true };

const account = (pct: number, resetsAt?: number, id = "A"): UsageAccount => ({
  provider: "claude",
  instanceId: id,
  tokens: null,
  limits: {
    source: "live",
    checkedAt: 1,
    windows: [{ id: "primary", kind: "session", usedPercent: pct, resetsAt }],
  },
});
const snapshot = (...accounts: UsageAccount[]): UsageSnapshot => ({
  accounts,
  scanning: false,
  scannedAt: null,
  timeZone: "UTC",
});

it("serializes concurrent claims, retains peaks over stale, partial and lower readings and reloads them after restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "notch-ledger-"));
  const file = () =>
    jsonFile(dir, "notifications-ledger", notificationLedgerSchema);
  let db = file();
  const take = async (now: number, ...accounts: UsageAccount[]) => {
    let events: LimitDelivery["events"] = [];
    await db.update((current) => {
      const next = advanceLimits(
        current ?? notificationLedgerSchema.parse({}),
        snapshot(...accounts),
        enabledSettings,
        now,
      );
      events = next.delivery.events;
      return next.ledger;
    }, true);
    return events.map((e) => e.stage);
  };
  try {
    expect(
      (await Promise.all([take(0, account(92)), take(0, account(92))])).flat(),
    ).toEqual(["near"]);
    expect(await take(1, account(100, 1000))).toEqual(["reached"]);
    db = file();
    const stale = account(100, 1000);
    stale.limits!.stale = true;
    const partial = account(100, 1000);
    partial.limits!.windows = [];
    for (const rows of [
      [stale],
      [],
      [partial],
      [account(98, 1000)],
      [account(100, 1000)],
    ])
      expect(await take(2, ...rows)).toEqual([]);
    expect(await take(1000, account(100, 2000))).toEqual(["reset", "reached"]);
    expect(await take(1000, account(100, 2000))).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("keeps every account and window independent and checks mutes at reset", () => {
  const a = account(100, 1000);
  a.limits!.windows.push({
    id: "weekly",
    kind: "weekly",
    usedPercent: 94,
    resetsAt: 2000,
  });
  const result = advanceLimits(
    notificationLedgerSchema.parse({}),
    snapshot(a, account(93, 3000, "B")),
    enabledSettings,
    0,
  );
  expect(result.delivery.events.map((e) => e.stage)).toEqual([
    "reached",
    "near",
    "near",
  ]);
  expect(result.delivery.nextWake).toBe(1000);
  const mute = {
    ...enabledSettings,
    muted: [
      { provider: "claude", account: "A", window: "primary", resetsAt: 1000 },
    ],
  };
  expect(advanceLimits(result.ledger, null, mute, 1000).delivery).toEqual({
    events: [],
    nextWake: 2000,
  });
});

it("rearms an exhausted credit balance only after an affirmative replenishment", () => {
  let ledger = notificationLedgerSchema.parse({});
  function read(balance: number) {
    const a = account(0);
    a.limits!.credits = { balance };
    const next = advanceLimits(ledger, snapshot(a), enabledSettings, 1);
    ledger = next.ledger;
    return next.delivery.events.map((e) => e.stage);
  }
  expect([read(0), read(0), read(10), read(0)]).toEqual([
    ["reached"],
    [],
    [],
    ["reached"],
  ]);
});

it("updates one owner's group inside three seconds and keeps its cooldown over serialisation", async () => {
  const { claimGroup } = await import("./notification-ledger");
  let ledger = notificationLedgerSchema.parse({});
  function claim(now: number, consumer: string, occurrence: string) {
    const result = claimGroup(
      ledger,
      { key: "tree/done", consumer, occurrence, cooldown: 60000 },
      now,
    );
    ledger = notificationLedgerSchema.parse(
      JSON.parse(JSON.stringify(result.ledger)),
    );
    return [result.granted, result.count];
  }
  expect(claim(1, "A", "1")).toEqual([true, 1]);
  expect(claim(2, "B", "1")).toEqual([false, 1]);
  expect(claim(3, "A", "1")).toEqual([false, 1]);
  expect(claim(2999, "A", "2")).toEqual([true, 2]);
  expect(claim(3001, "A", "3")).toEqual([false, 2]);
  expect(claim(60001, "B", "4")).toEqual([true, 1]);
});

it("hands an abandoned limit to another window and accepts only its current presentation token", async () => {
  const { pendingLimits, reserveDelivery, settleDelivery } = await import(
    "./notification-ledger"
  );
  const read = pendingLimits(
    notificationLedgerSchema.parse({}),
    snapshot(account(100, 100000)),
    enabledSettings,
    0,
    () => "cycle",
  );
  const ledger = read.ledger;
  const id = { key: "limit", occurrence: "cycle" };
  expect(reserveDelivery(ledger, id, "A", "first", 0).granted).toBe(true);
  expect(reserveDelivery(ledger, id, "B", "second", 1)).toMatchObject({
    granted: false,
    until: 30000,
  });
  expect(reserveDelivery(ledger, id, "B", "second", 30000).granted).toBe(true);
  expect(settleDelivery(ledger, "A", "first", "presented", 30001)).toBe(false);
  expect(settleDelivery(ledger, "B", "second", "presented", 30002)).toBe(true);
  expect(ledger.pendingLimits).toEqual([]);
  expect(
    pendingLimits(
      ledger,
      null,
      enabledSettings,
      100000,
      () => "reset",
    ).delivery.events.map((e) => e.stage),
  ).toEqual(["reset"]);
});

it("retains out-of-order occurrences and prunes old, deleted and excess receipts", async () => {
  const { pruneLedger, receiptStillValid, reserveDelivery, settleDelivery } =
    await import("./notification-ledger");
  let ledger = notificationLedgerSchema.parse({});
  const id = { key: "later:live", occurrence: "A" };
  reserveDelivery(ledger, id, "one", "1", 0);
  settleDelivery(ledger, "one", "1", "release", 1);
  reserveDelivery(ledger, id, "two", "2", 2);
  settleDelivery(ledger, "two", "2", "presented", 3);
  reserveDelivery(ledger, { ...id, occurrence: "B" }, "one", "3", 4, true);
  expect(reserveDelivery(ledger, id, "one", "4", 5).granted).toBe(false);
  const valid = (row: typeof id) =>
    receiptStillValid(
      row,
      (chat) => chat === "live",
      () => false,
    );
  ledger.receipts = {
    "later:deleted": "C",
    "ask:old": "D",
    "provider-version": "E",
  };
  ledger = pruneLedger(ledger, 6, valid);
  expect(ledger.history.map((r) => r.occurrence).sort()).toEqual([
    "A",
    "B",
    "E",
  ]);
  expect(pruneLedger(ledger, 31 * 86400000, valid).history).toHaveLength(0);
  ledger.history = Array.from({ length: 5000 }, (_, i) => ({
    ...id,
    key: "key" + i,
    at: i,
    status: "presented",
  }));
  expect(pruneLedger(ledger, 5000, valid).history).toHaveLength(4096);
});

it("suppresses a disabled stage through re-enabling, including its reset", async () => {
  const { pendingLimits } = await import("./notification-ledger");
  const usage = snapshot(account(100, 500));
  const first = pendingLimits(
    notificationLedgerSchema.parse({}),
    usage,
    NOTIFICATION_DEFAULTS,
    1,
    () => "1",
  );
  expect(
    pendingLimits(first.ledger, usage, enabledSettings, 2, () => "2")
      .delivery.events,
  ).toEqual([]);
  expect(
    pendingLimits(first.ledger, null, enabledSettings, 501, () => "3")
      .delivery.events,
  ).toEqual([]);
});

it("never announces a reset after the reached reservation was abandoned, suppressed, or expired in the queue", async () => {
  const { pendingLimits, reserveDelivery } = await import(
    "./notification-ledger"
  );
  for (const suppressed of [true, false]) {
    const first = pendingLimits(
      notificationLedgerSchema.parse({}),
      snapshot(account(100, 1000)),
      enabledSettings,
      0,
      () => "one",
    );
    reserveDelivery(
      first.ledger,
      { key: "limit", occurrence: "one" },
      "A",
      "lease",
      50,
      suppressed,
    );
    const restarted = notificationLedgerSchema.parse(
      JSON.parse(JSON.stringify(first.ledger)),
    );
    const reset = pendingLimits(
      restarted,
      null,
      enabledSettings,
      1000,
      () => "two",
    );
    expect(reset.delivery.events).toEqual([]);
  }
});

it("retains the latest 64 distinct confirmations per key and remembers suppression across reload", async () => {
  const { pruneLedger, reserveDelivery } = await import(
    "./notification-ledger"
  );
  let ledger = notificationLedgerSchema.parse({});
  for (let i = 0; i < 70; i++)
    reserveDelivery(
      ledger,
      { key: "chat-finished:c", occurrence: String(i) },
      "A",
      "token",
      i,
      true,
    );
  ledger = notificationLedgerSchema.parse(
    JSON.parse(JSON.stringify(pruneLedger(ledger, 70, () => true))),
  );
  expect(ledger.history.map((row) => row.occurrence)).toEqual(
    Array.from({ length: 64 }, (_, i) => String(i + 6)),
  );
  expect(
    reserveDelivery(
      ledger,
      { key: "chat-finished:c", occurrence: "6" },
      "B",
      "new",
      71,
    ),
  ).toEqual({ granted: false, suppressed: true });
});
