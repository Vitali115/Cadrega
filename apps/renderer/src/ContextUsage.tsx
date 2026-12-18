import { useT } from "./i18n";
import { useState, useEffect, type RefObject } from "react";
import { Client } from "@cadrega/client";
import { selectContext } from "../../../packages/client/src/context";
import {
  contextCategories,
  type Conversation,
  type ModelSelection,
} from "@cadrega/contracts";
import { useCell, Icon } from "./ui";
import { Popover } from "./Popover";
import { useFooterData } from "./footerData";

function tokens(value: number | null | undefined, capacity = false) {
  if (value == null) return "—";
  if (value < 1000) return String(Math.round(value));
  const unit = value >= 1e6 ? 1e6 : 1000,
    formatted = (value / unit).toFixed(1);
  return `${capacity ? Number(formatted) : formatted}${unit === 1e6 ? "M" : "K"}`;
}

export function ContextUsage({
  client,
  conversation,
  selection,
  composer,
}: {
  client: Client;
  conversation: Conversation;
  selection: ModelSelection;
  composer: RefObject<HTMLDivElement | null>;
}) {
  const t = useT();
  const view = useCell(useFooterData(client).context),
    display = selectContext(view, conversation, selection),
    usage = display.snapshot,
    percent =
      usage?.used != null && usage.capacity
        ? Math.round((usage.used / usage.capacity) * 100)
        : null,
    ratio =
      usage?.used != null && usage.capacity
        ? Math.min(100, (usage.used / usage.capacity) * 100)
        : 0,
    provider =
      display.provider === "codex"
        ? "Codex"
        : display.provider === "claude"
          ? "Claude"
          : display.provider === "grok" ? "Grok" : display.provider === "meta" ? "Muse Code" : display.provider === "antigravity" ? "Antigravity" : display.provider === "opencode" ? "OpenCode" : display.provider === "mistral" ? "Mistral Vibe" : "Demo",
    source =
      display.reason === "compacted"
        ? t("activity.contextUsage.contextCompactedWaitingForANewReport")
        : display.reason === "model-changed"
          ? t("activity.contextUsage.waitingForAContextReportForThe")
          : !usage
            ? t("activity.contextUsage.contextUsageHasNotBeenReportedBy")
            : `${provider} · ${usage.model ?? t("activity.contextUsage.modelNotReported")} · ${display.historical ? t("activity.contextUsage.lastReport") : t("activity.contextUsage.currentTurn")} · ${new Date(usage.measuredAt).toLocaleTimeString()} · ${usage.source === "estimated" ? t("activity.contextUsage.estimated") : t("activity.contextUsage.providerReport")}`,
    knownTotal = Object.values(usage?.categories ?? {}).reduce(
      (sum, value) => sum + (value ?? 0),
      0,
    ),
    consistent = usage?.used != null && knownTotal <= usage.used,
    segmented = !!usage?.capacity && knownTotal > 0 && consistent;
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (anchor)
      void client
        .request({ method: "context.refresh", conversationId: conversation.id })
        .catch(() => {});
  }, [anchor, client, conversation.id]);
  const close = () => {
    setAnchor(null);
    anchor?.focus({ preventScroll: true });
  };
  return (
    <>
      <span className="context-right" title={source}>
        {provider} ·{" "}
        {display.active
          ? t("activity.contextUsage.currentTurn")
          : usage
            ? t("activity.contextUsage.lastReport")
            : t("chat.shared.notReported")}
      </span>
      <button
        type="button"
        className="context-usage-trigger"
        data-level={
          percent !== null && percent >= 100
            ? "full"
            : percent !== null && percent > 70
              ? "high"
              : "normal"
        }
        aria-label={t("activity.contextUsage.contextUsage", { value: percent === null ? t("activity.contextUsage.notReported") : percent + t("activity.contextUsage.full") })}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        title={source}
        onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
      >
        <span
          className="context-usage-percent"
          hidden={percent === null || percent <= 70}
        >
          {percent ?? "—"}%
        </span>
        <svg className="context-ring" viewBox="0 0 20 20" aria-hidden="true">
          <circle className="context-track" cx="10" cy="10" r="7" />
          <circle
            className="context-fill"
            cx="10"
            cy="10"
            r="7"
            pathLength="100"
            strokeDasharray={`${ratio} 100`}
          />
        </svg>
      </button>
      {anchor && composer.current && (
        <Popover
          anchor={anchor}
          fitTo={composer.current}
          onClose={() => setAnchor(null)}
          className="context-usage-panel"
          label={t("activity.contextUsage.contextUsageLabel")}
          data={{ "data-source": usage?.source ?? "unreported" }}
        >
          <header className="cu-heading">
            <h2 title={source}>{t("activity.contextUsage.contextUsageLabel")}</h2>
            <button
              type="button"
              className="cu-close"
              onClick={close}
              aria-label={t("activity.contextUsage.closeContextUsage")}
            >
              <Icon name="close" />
            </button>
          </header>
          <div className="cu-statistics">
            <span className="cu-full">
              {percent === null ? t("chat.shared.notReported") : t("activity.contextUsage.fullWithValue", { percent })}
            </span>
            <span className="cu-tokens">
              {usage
                ? t("activity.contextUsage.tokens", { tokens: tokens(usage.used), tokens2: tokens(usage.capacity, true) })
                : t("activity.contextUsage.tokensNotReported")}
            </span>
          </div>
          <div
            className="cu-bar"
            role="meter"
            aria-label={t("activity.contextUsage.contextWindowUsage")}
            aria-valuemin={0}
            aria-valuemax={usage?.capacity ?? 100}
            aria-valuenow={
              usage?.used != null && usage.capacity
                ? Math.min(usage.used, usage.capacity)
                : undefined
            }
            aria-valuetext={
              percent === null ? t("chat.shared.notReported") : t("activity.contextUsage.fullWithValueAlt", { percent })
            }
          >
            {segmented ? (
              <>
                {contextCategories.map(([key, , color]) => (
                  <span
                    key={key}
                    className="cu-segment"
                    style={{
                      width: `${((usage.categories[key] ?? 0) / usage.capacity!) * 100}%`,
                      background: color,
                    }}
                  />
                ))}
                {usage.used! > knownTotal && (
                  <span
                    className="cu-segment"
                    title={t("activity.contextUsage.notAttributedByProvider")}
                    style={{
                      width: `${((usage.used! - knownTotal) / usage.capacity!) * 100}%`,
                      background: "#999",
                    }}
                  />
                )}
              </>
            ) : (
              <span
                className="cu-segment"
                style={{ width: `${ratio}%`, background: "#999" }}
              />
            )}
            <span className="cu-remaining" />
          </div>
          <div className="cu-legend">
            {contextCategories.map(([key, label, color]) => (
              <div className="cu-row" key={key}>
                <span className="cu-swatch" style={{ background: color }} />
                <span className="cu-row-label">{label}</span>
                <span className="cu-value" data-context-value={key}>
                  {tokens(usage?.categories[key])}
                </span>
              </div>
            ))}
          </div>
          <div className="cu-empty" title={source}>
            {source}
            {usage?.autoCompactThreshold != null && (
              <div>
                {usage.autoCompactEnabled === false
                  ? t("activity.contextUsage.autoCompactionDisabled")
                  : t("activity.contextUsage.autoCompactionAtTokens", { tokens: tokens(usage.autoCompactThreshold) })}
              </div>
            )}
            {usage && !consistent && (
              <div>{t("activity.contextUsage.categoryEstimatesDifferFromTheReportedTotal")}</div>
            )}
          </div>
        </Popover>
      )}
    </>
  );
}
