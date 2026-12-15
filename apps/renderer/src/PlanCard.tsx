import { useT } from "./i18n";
import { lazy, Suspense, useEffect, useState } from "react";
import type { Item } from "@cadrega/contracts";
import { Icon } from "./ui";
import { PlanMark, type PlanMarkState } from "./PlanMark";

const Markdown = lazy(() => import("./MarkdownContent"));
type Step = { step?: string; content?: string; status?: string };

/** Provider wording varies; the card only knows four states. */
export const stepState = (status = "") =>
  /^(done|completed?|complete)$/i.test(status)
    ? "completed"
    : /^(in_progress|inprogress|running|active)$/i.test(status)
      ? "running"
      : /^(failed|error|cancell?ed|skipped)$/i.test(status)
        ? "failed"
        : "idle";

/** The card's state as its mark draws it (PlanMark.tsx). */
export const planMarkOf = (state: ReturnType<typeof stepState>): PlanMarkState =>
  state === "idle" ? "pending" : state;

export function planOf(item: Item): { steps: Step[] | null; markdown: string } {
  const parts = item.parts?.filter((p) => p.kind === "plan") ?? [];
  for (const part of parts) {
    if (part.format !== "json") continue;
    try {
      const value = JSON.parse(part.text);
      const steps = Array.isArray(value)
        ? value
        : (value?.plan ?? value?.steps);
      if (Array.isArray(steps)) return { steps, markdown: "" };
    } catch {
      // A partial JSON part while streaming: fall through to the text.
    }
  }
  return {
    steps: null,
    markdown: parts.map((p) => p.text).join("\n\n") || item.text,
  };
}

/**
 * Cadrega 2's plan card: a labelled header with copy and download, and the plan
 * cropped to a preview that fades out until it is expanded.
 */
export function PlanCard({ item }: { item: Item }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false),
    [status, setStatus] = useState<"idle" | "copied">("idle");
  useEffect(() => {
    if (status === "idle") return;
    const timer = setTimeout(() => setStatus("idle"), 1400);
    return () => clearTimeout(timer);
  }, [status]);
  const { steps, markdown } = planOf(item);
  const text = steps
    ? steps.map((s) => `- ${s.step ?? s.content ?? ""}`).join("\n")
    : markdown;
  const title =
    markdown.match(/^#{1,3}\s+(.+)$/m)?.[1]?.slice(0, 96) ?? t("chat.planCard.proposedPlan");
  return (
    <article
      className="plan-card"
      data-expanded={expanded}
      data-item-status={item.status}
    >
      <div className="plan-card-header">
        <span className="plan-card-badge">
          <Icon name="list" />
          {t("chat.shared.plan")}
        </span>
        <span className="plan-card-title">{title}</span>
        {status === "copied" && (
          <span className="plan-card-status" aria-live="polite">
            {t("chat.planCard.copied")}
          </span>
        )}
        <button
          type="button"
          className="plan-card-action"
          aria-label={t("chat.planCard.copyPlan")}
          title={t("chat.planCard.copyPlan")}
          onClick={() =>
            void navigator.clipboard
              .writeText(text)
              .then(() => setStatus("copied"))
              .catch(() => {})
          }
        >
          <Icon name="copy" />
        </button>
        <button
          type="button"
          className="plan-card-action"
          aria-label={expanded ? t("chat.planCard.collapsePlan") : t("chat.planCard.expandPlan")}
          title={expanded ? t("chat.planCard.collapsePlan") : t("chat.planCard.expandPlan")}
          aria-expanded={expanded}
          onClick={() => setExpanded((x) => !x)}
        >
          <Icon name={expanded ? "minimize" : "expand"} />
        </button>
      </div>
      <div className="plan-card-body">
        {steps ? (
          <ol className="plan-steps">
            {steps.map((step, i) => (
              <li key={i} data-state={stepState(step.status)}>
                <PlanMark className="plan-step-mark" state={planMarkOf(stepState(step.status))} />
                <span>{step.step ?? step.content}</span>
              </li>
            ))}
          </ol>
        ) : (
          <div className="markdown plan-card-markdown">
            <Suspense
              fallback={<span style={{ whiteSpace: "pre-wrap" }}>{text}</span>}
            >
              <Markdown text={markdown} />
            </Suspense>
          </div>
        )}
      </div>
    </article>
  );
}
