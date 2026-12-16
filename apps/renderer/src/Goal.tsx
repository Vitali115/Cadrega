import { useEffect, useReducer, useState } from "react";
import type { Client } from "@cadrega/client";
import type { ConversationGoal, TurnMode } from "@cadrega/contracts";
import { t, useT } from "./i18n";
import { Icon } from "./ui";

export function ModeIcon({ mode }: { mode: TurnMode }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {mode === "plan" ? (
        <path d="M12 1v2M4 4l1.5 1.5M1 11h2M20 4l-1.5 1.5M21 11h2M9 18c0-3-3-3-3-7a6 6 0 1 1 12 0c0 4-3 4-3 7ZM10 21h4" />
      ) : (
        <path d="M13 2a10 10 0 1 0 9 9M12 6a6 6 0 1 0 6 6M12 12l6-6m-1 1V4l3-3v3h3l-3 3Z" />
      )}
    </svg>
  );
}

export function goalPlaceholder(modes?: TurnMode[]) {
  return modes?.includes("goal") && !modes.includes("plan")
    ? t("composer.goal.placeholder")
    : undefined;
}

export function visibleGoal(goal?: ConversationGoal | null) {
  return goal &&
    ["active", "paused", "blocked", "usageLimited", "budgetLimited"].includes(
      goal.status,
    )
    ? goal
    : undefined;
}

export function goalDuration(seconds: number) {
  const s = Math.floor(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m` + (s % 60 ? ` ${s % 60}s` : "");
  return `${Math.floor(m / 60)}h` + (m % 60 ? ` ${m % 60}m` : "");
}

export function goalLabel(goal: ConversationGoal) {
  switch (goal.status) {
    case "active":
      return t("composer.goal.active");
    case "paused":
      return t("composer.goal.paused");
    case "blocked":
      return t("composer.goal.blocked");
    case "usageLimited":
      return t("composer.goal.usageLimited");
    case "budgetLimited":
      return t("composer.goal.budgetLimited");
    case "complete":
      return "";
  }
}

// Re-read the wall clock on each tick so background tabs catch up without drift.
export function useGoalTime(goal: ConversationGoal) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const active = goal.status === "active";
  const delta = active ? Math.max(0, Date.now() - goal.updatedAt) : 0;
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      timer = setTimeout(
        () => {
          tick();
          schedule();
        },
        1000 - (Math.max(0, Date.now() - goal.updatedAt) % 1000),
      );
    }
    schedule();
    return () => clearTimeout(timer);
  }, [active, goal.updatedAt]);
  return goalDuration(goal.timeUsedSeconds + Math.floor(delta / 1000));
}

export function GoalBanner({
  client,
  conversationId,
  goal,
}: {
  client: Client;
  conversationId: string;
  goal: ConversationGoal;
}) {
  const t = useT();
  const elapsed = useGoalTime(goal);
  const [draft, setDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const active = goal.status === "active";
  const toggle = active ? t("composer.goal.pause") : t("composer.goal.resume");
  const edit = t("composer.goal.edit");
  async function change(
    update: { objective: string } | { status: "paused" | "active" } | null,
  ) {
    if (busy) return;
    setBusy(true);
    try {
      await client.request(
        update
          ? { method: "goal.set", conversationId, ...update }
          : { method: "goal.clear", conversationId },
      );
      setDraft(null);
    } catch (error) {
      client.error.set(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  if (draft !== null) {
    const save = () => draft.trim() && void change({ objective: draft.trim() });
    return (
      <div className="goal-band goal-editor">
        <div>
          <strong>{edit}</strong>
          <button type="button" disabled={busy} onClick={() => setDraft(null)}>
            {t("composer.goal.cancel")}
          </button>
          <button type="button" disabled={busy || !draft.trim()} onClick={save}>
            {t("composer.goal.save")}
          </button>
        </div>
        <textarea
          autoFocus
          aria-label={edit}
          value={draft}
          maxLength={100000}
          readOnly={busy}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            event.stopPropagation();
            if (event.key === "Escape") setDraft(null);
            if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
              event.preventDefault();
              save();
            }
          }}
        />
      </div>
    );
  }
  return (
    <div className="goal-band">
      <ModeIcon mode="goal" />
      <strong>{goalLabel(goal)}</strong>
      <span className="goal-objective" title={goal.objective}>
        {goal.objective}
      </span>
      <span className="goal-duration">· {elapsed}</span>
      <div className="goal-actions">
        <button
          type="button"
          disabled={busy}
          title={t("composer.goal.delete")}
          aria-label={t("composer.goal.delete")}
          onClick={() => void change(null)}
        >
          <Icon name="trash" />
        </button>
        <button
          type="button"
          disabled={busy}
          title={toggle}
          aria-label={toggle}
          onClick={() => void change({ status: active ? "paused" : "active" })}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="9.5" />
            <path d={active ? "M9 8v8M15 8v8" : "M10 8l6 4-6 4Z"} />
          </svg>
        </button>
        <button
          type="button"
          disabled={busy}
          title={edit}
          aria-label={edit}
          onClick={() => setDraft(goal.objective)}
        >
          <Icon name="edit" />
        </button>
      </div>
    </div>
  );
}
