import { notificationMuteKey } from "@cadrega/contracts";
import { notificationSettingsStore } from "../settings/notificationSettingsStore";
import { notificationAllowed } from "./model";
import type { Activity } from "../island/types";
import type { Client } from "@cadrega/client";
import type {
  NotificationIdentity,
  NotificationReservation,
} from "@cadrega/contracts";

/** One consumer for the lifetime of a mounted notification surface. */
export function deliveryPort(client: Client) {
  const consumer = crypto.randomUUID();
  const suppressed = new Set<string>();
  const settings = notificationSettingsStore(client);
  return {
    allowed(activity: Activity) {
      const config = settings.state.get();
      const now = Date.now();
      if (
        !notificationAllowed(
          activity.notificationTopic ?? activity.kind,
          config,
          now,
        )
      )
        return false;
      const reset = activity.notificationTopic === "limit-reset";
      if (reset && !config.limitReset) return false;
      const window = activity.limitCycle;
      if (!window) return true;
      return (
        (reset || window.resetsAt === null || window.resetsAt > now) &&
        !config.muted.some(
          (m) =>
            notificationMuteKey(m) === notificationMuteKey(window) &&
            (m.resetsAt === null || m.resetsAt === window.resetsAt),
        )
      );
    },
    reserve: (id: NotificationIdentity) =>
      client.request<NotificationReservation>({
        method: "notifications.claim",
        consumer,
        ...id,
      }),
    settle: (token: string, status: "release" | "presented") =>
      client.request<{ saved: boolean }>({
        method: "notifications.settle",
        token,
        consumer,
        status,
      }),
    suppress(id: NotificationIdentity | undefined) {
      if (!id) return;
      const key = JSON.stringify([id.key, id.occurrence]);
      if (suppressed.has(key)) return;
      suppressed.add(key);
      if (suppressed.size > 4096)
        suppressed.delete(suppressed.values().next().value!);
      void client
        .request({
          method: "notifications.claim",
          consumer,
          ...id,
          suppressed: true,
        })
        .catch(() => suppressed.delete(key));
    },
  };
}
export type DeliveryPort = ReturnType<typeof deliveryPort>;
