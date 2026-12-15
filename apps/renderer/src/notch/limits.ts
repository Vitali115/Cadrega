import type { DeliveryPort } from "./delivery";
import type { Client } from "@cadrega/client";
import {
  instanceId,
  notificationDndActive,
  notificationMuteKey,
  type LimitDelivery,
  type NotificationSettings,
  type NotificationMute,
} from "@cadrega/contracts";
import { wakeAt } from "../activityClock";
import { t } from "../i18n";
import { noticeActivity } from "../island/kinds/notice";
import type { IslandQueue } from "../island/queue";
import { usageWindowLabel } from "./model";
import { providerLabel } from "./derive";

/** One serialized consumer per surface. Deadlines are wall time, even while the pointer holds the queue. */
export function followLimits(
  client: Client,
  queue: IslandQueue,
  names: () => Record<string, string>,
  settings: {
    subscribe(fn: () => void): () => void;
    get(): NotificationSettings;
  },
  open: (account: string) => void,
  mute: (cycle: NotificationMute) => void,
  port: DeliveryPort,
) {
  let stopped = false,
    running = false,
    dirty = false;
  let cancelWake = () => {};
  const run = async () => {
    dirty = true;
    if (running) return;
    running = true;
    try {
      while (dirty && !stopped) {
        dirty = false;
        const now = Date.now();
        for (const a of queue.snapshot().activities) {
          const u = a.limitCycle;
          if (
            u &&
            ((u.resetsAt !== null &&
              u.resetsAt <= now &&
              (a.data as { topic: string }).topic !== "limit-reset") ||
              settings
                .get()
                .muted.some(
                  (m) =>
                    notificationMuteKey(m) === notificationMuteKey(u) &&
                    (m.resetsAt === null || m.resetsAt > now),
                ))
          ) {
            port.suppress(a.receipt);
            queue.remove(a.id);
          }
        }
        if (!client.linked.get())
          break;
        const result = await client.request<LimitDelivery>({
          method: "notifications.limits",
        });
        if (stopped) break;
        cancelWake();
        cancelWake = wakeAt(result.nextWake, run);
        const pending = new Set(result.events.map(event => event.occurrence));
        for (const a of queue.snapshot().activities)
          if (a.receipt?.key === "limit" && !pending.has(a.receipt.occurrence)) queue.remove(a.id);
        for (const { cycle, stage, occurrence } of result.events) {
          const receipt = occurrence ? { key: "limit", occurrence } : undefined;
          const { provider, account, window, pct, resetsAt } = cycle;
          const config = settings.get();
          if (
            !config.enabled ||
            !config.categories.limits ||
            notificationDndActive(config, Date.now()) ||
            config.muted.some(
              (m) =>
                notificationMuteKey(m) === notificationMuteKey(cycle) &&
                (m.resetsAt === null || m.resetsAt === resetsAt),
            )
          ) { port.suppress(receipt); continue; }
          const count = client.conversations
            .get()
            .filter(
              (c) =>
                instanceId(c) === account &&
                ((c.state === "failed" &&
                  c.resume?.failure?.class === "usage_limit") ||
                  c.orchestraHeld?.reason === "quota"),
            ).length;
          const label = names()[account] ?? account;
          const subject =
            (client.usage.get()?.accounts.filter((a) => a.provider === provider)
              .length ?? 0) > 1
              ? label
              : providerLabel(provider);
          const title =
            stage === "reset"
              ? t("notch.limit.reset")
              : stage === "reached"
                ? t("notch.limit.reached")
                : t("notch.limit.atPct", { pct: Math.round(pct) });
          const reading = client.usage.get()?.accounts.find(a => a.instanceId === account)?.limits?.windows.find(w => w.id === window);
          const windowLabel = usageWindowLabel(window, reading?.kind, reading?.windowMinutes);
          const source = notificationMuteKey(cycle);
          const id = occurrence ? "limit:" + occurrence : JSON.stringify([source, resetsAt, stage]);
          if (queue.get(id)?.presentation?.usage?.[0]?.resetsAt === resetsAt || (stage === "reset" && queue.get(id))) continue;
          queue.push({
            ...noticeActivity({
              id,
              source,
              count: Math.max(1, count),
              topic: `limit-${stage}`,
              title,
              chatName: subject,
              sender: {
                kind: "provider",
                provider,
                account,
                accountLabel: label,
              },
              usage: stage === "reset" ? undefined : [{ provider, account, label, pct, window, windowLabel, resetsAt }],
              actions: [
                {
                  id: "providers",
                  label: t("common.open"),
                  compact: true,
                  run: () => open(account),
                },
                ...(stage === "reset"
                  ? []
                  : [
                      {
                        id: "mute",
                        label: t("notch.limit.mute"),
                        run: () =>
                          mute({ account, provider, window, resetsAt }),
                      },
                    ]),
              ],
            }), receipt, occurrence, limitCycle: cycle,
          });
        }
      }
    } catch {
      if (!stopped) {
        cancelWake();
        cancelWake = wakeAt(Date.now() + 5000, run);
      }
    } finally {
      running = false;
    }
  };
  const offs = [client.usage, client.linked, settings].map((cell) =>
    cell.subscribe(run),
  );
  document.addEventListener("visibilitychange", run);
  void run();
  return () => {
    stopped = true;
    cancelWake();
    offs.forEach((off) => off());
    document.removeEventListener("visibilitychange", run);
  };
}
