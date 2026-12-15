import { useEffect, useLayoutEffect, useState } from "react";
import type { DeliveryPort } from "../notch/delivery";
import type { IslandQueue } from "./queue";
import type { Activity } from "./types";

/** Acquire only for the front occurrence. Acknowledge after its first visible frame. */
export function useDeliveryPermit(
  port: DeliveryPort | undefined,
  queue: IslandQueue,
  candidate: Activity | null,
  visible: boolean,
) {
  const [permit, setPermit] = useState<{
    seq: number;
    token: string;
    until: number;
    presented: boolean;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const key = candidate?.receipt?.key,
    occurrence = candidate?.receipt?.occurrence;
  const seq = candidate?.seq,
    id = candidate?.id;
  const allowed = !port || !candidate?.receipt || port.allowed(candidate);
  useEffect(() => {
    if (!port || !key || !occurrence || seq === undefined || !id) return;
    if (!allowed) {
      port.suppress({ key, occurrence });
      if (queue.get(id)?.seq === seq) queue.remove(id);
      return;
    }
    if (!visible) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let owned: typeof permit = null;
    const reserve = async () => {
      try {
        const grant = await port.reserve({ key, occurrence });
        if (grant.token) {
          if (
            !live ||
            queue.get(id)?.seq !== seq ||
            document.visibilityState === "hidden"
          ) {
            await port.settle(grant.token, "release");
            return;
          }
          const current = queue.get(id)!;
          if (!port.allowed(current)) {
            port.suppress({ key, occurrence });
            queue.remove(id);
            return;
          }
          if (grant.until! <= Date.now()) {
            timer = setTimeout(reserve, 50);
            return;
          }
          owned = {
            seq,
            token: grant.token,
            until: grant.until!,
            presented: false,
          };
          if (current.persistent && current.alert)
            queue.update(id, { alert: current.alert, realert: true });
          setPermit(owned);
          timer = setTimeout(
            () => setRetry((n) => n + 1),
            Math.max(1, owned.until - Date.now()),
          );
        } else if (live && queue.get(id)?.seq === seq) {
          if (grant.until)
            timer = setTimeout(
              reserve,
              Math.max(50, Math.min(1000, grant.until - Date.now())),
            );
          else queue.deliveredElsewhere(id, grant.suppressed);
        }
      } catch {
        if (live) timer = setTimeout(reserve, 1000);
      }
    };
    void reserve();
    return () => {
      live = false;
      clearTimeout(timer);
      if (owned && !owned.presented)
        void port.settle(owned.token, "release").catch(() => {});
      setPermit(null);
    };
  }, [port, queue, visible, allowed, key, occurrence, seq, id, retry]);

  const admitted =
    allowed &&
    !!permit &&
    permit.seq === seq &&
    permit.until > Date.now() &&
    visible;
  useLayoutEffect(() => {
    if (
      !port ||
      !admitted ||
      !permit ||
      !id ||
      queue.get(id)?.seq !== seq ||
      document.visibilityState === "hidden"
    )
      return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const confirm = async () => {
      try {
        const result = await port.settle(permit.token, "presented");
        if (!live || queue.get(id)?.seq !== seq) return;
        if (result.saved) queue.update(id, { receipt: undefined });
        else setRetry((n) => n + 1);
      } catch {
        if (!live) return;
        if (Date.now() < permit.until) timer = setTimeout(confirm, 500);
        else setRetry((n) => n + 1);
      }
    };
    // A grant can arrive immediately before a hide or unmount. Give the committed
    // capsule a paint opportunity before recording presentation in the Core.
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        const current = queue.get(id);
        if (!live || current?.seq !== seq || !current || document.visibilityState === "hidden" || !port.allowed(current)) return;
        permit.presented = true;
        void confirm();
      }, 0);
    });
    return () => {
      // An immediate click on the visible capsule also proves presentation.
      if (!permit.presented && queue.ending(id) === "closed") {
        permit.presented = true;
        void port.settle(permit.token, "presented").catch(() => {});
      }
      cancelAnimationFrame(frame);
      live = false;
      clearTimeout(timer);
    };
  }, [admitted, permit, id, seq, port, queue]);
  return !port || !key || admitted;
}
