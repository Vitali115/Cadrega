import { useContext, useEffect, useState } from "react";
import type { Client } from "@cadrega/client";
import type {
  EnvironmentResource,
  EnvironmentSnapshot,
} from "@cadrega/contracts";
import { TabParked } from "./tabParked";
import { formatNumber, t } from "./i18n";

/** The last list per conversation: a panel that mounts again starts from it, not empty. */
const snapshots = new Map<string, EnvironmentSnapshot>();
/** A chat's list read once ahead, while its panel is closed: the panel that opens then starts
 * with it, rather than waiting for its first answer. */
export async function prefetchEnvironment(client: Client, conversationId: string) {
  if (snapshots.has(conversationId)) return;
  try {
    snapshots.set(conversationId, await client.request<EnvironmentSnapshot>({ method: "environment.list", conversationId }));
  } catch {
    // The panel asks again when it opens.
  }
}
/** Only panels that show poll; requests never overlap and logs are fetched separately. */
export function useEnvironment(client: Client, conversationId: string) {
  const [state, setState] = useState<{ id: string; snapshot: EnvironmentSnapshot }>();
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const parked = useContext(TabParked);
  useEffect(() => {
    if (parked) return;
    let disposed = false,
      timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        if (!document.hidden) {
          const next = await client.request<EnvironmentSnapshot>({
            method: "environment.list",
            conversationId,
          });
          snapshots.set(conversationId, next);
          if (!disposed) {
            setState({ id: conversationId, snapshot: next });
            setError("");
          }
        }
      } catch (error) {
        if (!disposed) setError(String(error));
      }
      if (!disposed) timer = setTimeout(() => void poll(), 2500);
    };
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [client, conversationId, revision, parked]);
  const snapshot =
    state?.id === conversationId
      ? state.snapshot
      : (snapshots.get(conversationId) ?? { resources: [] });
  return {
    ...snapshot,
    error,
    /** A list has arrived for this conversation, now or on an earlier mount; or it failed. */
    loaded: state?.id === conversationId || snapshots.has(conversationId) || !!error,
    refresh: () => refresh((n) => n + 1),
  };
}
/** The terminal a Terminale tab shows: the one chosen, else a running one, else the last. */
export const currentTerminal = (
  resources: EnvironmentResource[],
  selected: string | null,
) => {
  const sessions = resources.filter((r) => r.kind === "terminal");
  return (
    sessions.find((r) => r.id === selected) ??
    sessions.find((r) => r.status === "running") ??
    sessions.at(-1)
  );
};
/** What a managed process costs, for its row: «2,1 GB · 12 %» (packages/terminal/src/usage.ts). */
export function usageLabel(resource: Pick<EnvironmentResource, "usage">) {
  const u = resource.usage;
  if (!u) return "";
  const memory =
    u.memoryMb >= 1024
      ? `${formatNumber(u.memoryMb / 1024, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false })} GB`
      : `${u.memoryMb} MB`;
  return t("workspace.env.usage", { memory, cpu: u.cpu });
}
/** Why its row is marked, in words: never an act, nothing is stopped for it. */
export function heavyWords(resource: Pick<EnvironmentResource, "usage">) {
  const heavy = resource.usage?.heavy;
  return heavy === "memory"
    ? t("workspace.env.heavyMemory")
    : heavy === "cpu"
      ? t("workspace.env.heavyCpu")
      : "";
}
export const resourceStatus = (resource: EnvironmentResource) =>
  resource.status === "running"
    ? t("workspace.env.status.running")
    : resource.status === "stopping"
      ? t("workspace.env.status.stopping")
      : resource.exitCode === undefined
        ? t("workspace.env.status.exited")
        : t("workspace.env.status.exitedCode", { code: resource.exitCode });
