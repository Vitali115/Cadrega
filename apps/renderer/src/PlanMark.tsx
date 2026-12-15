import { Icon } from "./ui";
import "./plan-marks.css";

/** A plan step's state as its mark draws it, whatever the provider called it. */
export type PlanMarkState = "pending" | "running" | "completed" | "failed";

const ICON: Record<PlanMarkState, string> = {
  pending: "planPending",
  running: "planRunning",
  completed: "planDone",
  failed: "planFailed",
};

/**
 * A step's mark, the same in the chat's card, the to-do list, the proposed plan and the
 * Riepilogo's «Piano» (and drawn from the same files by the native timeline, rows.rs
 * `plan_steps`): a dashed ring to do, a ring with three dots at work, a ring with a check done.
 * It takes the row's ink (`currentColor`), so each place colours it with its own text.
 */
export function PlanMark({ state, className = "" }: { state: PlanMarkState; className?: string }) {
  return (
    <span className={`plan-mark ${className}`} data-mark={state} aria-hidden="true">
      <Icon name={ICON[state]} />
    </span>
  );
}

/**
 * The arrow that moves the plan (the sidebar's «Sposta i Bot» arrow): «→» from the chat to the
 * Riepilogo, «←» back. Seen at the card's top right while the pointer is over the card or it has
 * the keyboard (plan-marks.css `.plan-dock`).
 */
export function PlanDockButton({ to, onMove }: { to: "panel" | "chat"; onMove: () => void }) {
  const label = to === "panel" ? "Sposta nel Riepilogo" : "Riporta in chat";
  return (
    <button
      type="button"
      className="plan-dock"
      data-to={to}
      data-tip={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        onMove();
      }}
    >
      <Icon name={to === "panel" ? "moveRight" : "moveLeft"} />
    </button>
  );
}
