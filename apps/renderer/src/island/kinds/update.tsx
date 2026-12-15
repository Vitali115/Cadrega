import { t } from "../../i18n";
import { segnoRender, type SegnoWords } from "../segno/layer";
import { PRIORITY, type ActivityAction, type ActivityInput } from "../types";

/**
 * A provider's command has a newer version (Codex, Grok, Muse, Antigravity; or
 * Claude Code, which comes inside Cadrega). Four phases:
 *
 *   available ──Aggiorna──▶ updating ──▶ updated (the way back said)
 *                              └──────▶ failed (what stays)
 *
 * «Aggiorna» is drawn, not built: the island shows it only when the host gives
 * `onUpdate`. How a provider updates (`via`) changes the words: its own command
 * (`cli`), Cadrega's next version (`cadrega`), or the provider by itself (`self`).
 */
export type UpdatePhase = "available" | "updating" | "updated" | "failed";

export interface UpdateData {
  phase: UpdatePhase;
  /** The stable key (`codex`): the activity's id and group, never built from the words. */
  providerId: string;
  /** As the person reads it: «Codex», «Claude Code». */
  provider: string;
  installed: string;
  latest: string;
  via: "cli" | "cadrega" | "self";
  /** 0–1 while updating, when known. */
  progress?: number;
  /** Why it failed. */
  error?: string;
}

export interface UpdateHandlers {
  /** Runs the update. Not built yet: without it no «Aggiorna» is offered. */
  onUpdate?: () => void;
  /** Goes back to the version before. */
  onRollback?: () => void;
  /** Settings › Providers. */
  onSettings?: () => void;
  /** The release notes. */
  onNotes?: () => void;
}

function words(d: UpdateData): { title: string; body: string; short: string } {
  switch (d.phase) {
    case "available":
      return {
        title: t("island.update.availableTitle", { provider: d.provider, latest: d.latest }),
        short: `${d.provider} ${d.latest}`,
        body:
          d.via === "cadrega"
            ? t("island.update.availableBodyCadrega", { installed: d.installed })
            : d.via === "self"
              ? t("island.update.availableBodySelf", { installed: d.installed, provider: d.provider })
              : t("island.update.availableBodyCli", { installed: d.installed }),
      };
    case "updating":
      return {
        title: t("island.update.updatingTitle", { provider: d.provider, latest: d.latest }),
        short: t("island.update.updatingShort", { provider: d.provider }),
        body: t("island.update.updatingBody"),
      };
    case "updated":
      return {
        title: t("island.update.updatedTitle", { provider: d.provider, latest: d.latest }),
        short: `${d.provider} ${d.latest}`,
        body: t("island.update.updatedBody", { latest: d.latest, installed: d.installed }),
      };
    case "failed":
      return {
        title: t("island.update.failedTitle", { provider: d.provider }),
        short: t("island.update.failedShort"),
        body: d.error
          ? t("island.update.failedBodyWithError", { installed: d.installed, error: d.error })
          : t("island.update.failedBody", { installed: d.installed }),
      };
  }
}

/** The capsule's line: the provider in bold, then the phase in a few words; a failure's word in red. */
function line(d: UpdateData): SegnoWords {
  const body = words(d).body;
  switch (d.phase) {
    case "available":
      return { subject: d.provider, text: t("island.update.lineAvailable", { latest: d.latest }), detail: body };
    case "updating":
      return {
        subject: d.provider,
        text:
          d.progress !== undefined
            ? t("island.update.lineUpdatingPct", { latest: d.latest, pct: Math.round(Math.min(1, Math.max(0, d.progress)) * 100) })
            : t("island.update.lineUpdating", { latest: d.latest }),
        detail: body,
      };
    case "updated":
      return { subject: d.provider, text: t("island.update.lineUpdated", { latest: d.latest }), detail: body };
    case "failed":
      return { subject: d.provider, word: t("island.update.failedShort"), wordTone: "danger", text: t("island.update.lineFailed", { installed: d.installed }), detail: body };
  }
}

export function updateActivity(d: UpdateData, handlers: UpdateHandlers = {}): ActivityInput<UpdateData> {
  const w = words(d);
  const actions: ActivityAction[] = [];
  if (d.phase === "available") {
    if (handlers.onNotes) actions.push({ id: "notes", label: t("island.update.notes"), run: () => handlers.onNotes?.() });
    if (d.via === "cli" && handlers.onUpdate) actions.push({ id: "update", label: t("island.update.update"), tone: "primary", compact: true, run: () => handlers.onUpdate?.() });
    else if (handlers.onSettings) actions.push({ id: "settings", label: t("island.update.providers"), tone: "primary", run: () => handlers.onSettings?.() });
  } else if (d.phase === "updated") {
    if (handlers.onRollback) actions.push({ id: "rollback", label: t("island.update.rollback", { installed: d.installed }), icon: "undo", run: () => handlers.onRollback?.() });
    if (handlers.onNotes) actions.push({ id: "notes", label: t("island.update.notes"), run: () => handlers.onNotes?.() });
  } else if (d.phase === "failed") {
    if (handlers.onSettings) actions.push({ id: "settings", label: t("island.update.details"), run: () => handlers.onSettings?.() });
    if (handlers.onUpdate) actions.push({ id: "update", label: t("common.retry"), tone: "primary", run: () => handlers.onUpdate?.() });
  }
  const tone = d.phase === "failed" ? "danger" : d.phase === "updated" ? "ok" : d.phase === "updating" ? "accent" : "info";
  return {
    id: `update:${d.providerId}`,
    kind: "update",
    notificationTopic: "update",
    priority: d.phase === "updating" ? PRIORITY.live : d.phase === "failed" ? PRIORITY.attention : PRIORITY.info,
    label: `${w.title}. ${w.body}`,
    tone,
    data: d,
    actions,
    persistent: d.phase === "updating",
    ttlMs: d.phase === "updated" ? 9000 : undefined,
    untilSeenMs: d.phase === "available" ? 10000 : d.phase === "failed" ? 8000 : undefined,
    dismissible: d.phase !== "updating",
    alert: { ms: d.phase === "updating" ? 1800 : 3000, mode: "peek" },
    realert: d.phase !== "updating",
    group: `update:${d.providerId}`,
    shape: "card",
    render: segnoRender<UpdateData>({
      words: (ctx) => line(ctx.data),
      progress: (ctx) => (ctx.data.phase === "updating" ? ctx.data.progress : undefined),
    }),
  };
}
