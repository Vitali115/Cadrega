import { t, useLocale, useT } from "./i18n";
import { useContext, useEffect, useRef, useState } from "react";
import type { Client } from "@cadrega/client";
import { turnPlanPosition, type Conversation, type TurnPlan, type TurnPlanStep } from "@cadrega/contracts";
import { useRunRests } from "./runRest";
import { PlanDockButton, PlanMark, type PlanMarkState } from "./PlanMark";
import { movePlan, usePlanPlacement } from "./planPlacement";
import { TabParked } from "./tabParked";
import { SectionTitle } from "./activity/Section";

/**
 * How a chat's plan shows (docs/piano-di-turno.md): «2 di 5» while its run is open (also while it
 * waits for its own background work: the run is open); once that run ended INTERRUPTED or FAILED,
 * still, «fermo a 3 di 5» until the next run; after a regular end, nothing (the turn is over and its
 * answer says what remains: the group leaves). No plan, nothing either: no empty state.
 */
export function planView(conversation: Pick<Conversation, "runId" | "plan">): { plan: TurnPlan; open: boolean; head: string } | null {
  const plan = conversation.plan;
  if (!plan?.steps.length) return null;
  const { at, total } = turnPlanPosition(plan);
  if (!plan.ended && conversation.runId === plan.runId) return { plan, open: true, head: t("chat.shared.of", { at, total }) };
  // A run that is gone without a word on the list (a core's restart) was interrupted.
  if (plan.ended === "completed") return null;
  if (plan.ended === "waiting") return { plan, open: false, head: t("chat.planSection.waitingOf", { at, total }) };
  return { plan, open: false, head: t("chat.planSection.stoppedAtOf", { at, total }) };
}

const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
/** How long the group takes to leave when its run ends regularly (activity-panel.css). */
const LEAVE_MS = 240;

/**
 * The Activity panel's «Piano»: the list the agent keeps in this chat's run, from the chat's record
 * (`Conversation.plan`, the core's), first under the project. It follows every update at once while
 * the run is open; the step at work shimmers as the timeline's work does, and rests with its run
 * (runRest.ts) or when its tab is parked. Collapsible like the other sections.
 *
 * Only while the plan is docked here (planPlacement.ts, `planPlacement: "panel"`): by default the
 * plan is in the chat, and never in both. Its card is the chat's (plan-marks.css `.plan-veil`), and
 * its arrow at the top right takes it back to the chat. The group's class is `activity-plan-group`:
 * `activity-plan` is Compatta's details list (ActivityDetails.tsx, runtime.css), whose rule would
 * set this group in by 14 px, at 12 px, with its steps apart.
 */
export function PlanSection({ client, conversation }: { client: Client; conversation: Conversation }) {
  const t = useT();
  const view = planView(conversation);
  const [collapsed, setCollapsed] = useState(false);
  // The list last shown, kept a moment while the group leaves (its run ended regularly).
  const [leaving, setLeaving] = useState<TurnPlan | null>(null);
  const last = useRef<TurnPlan | null>(null);
  useEffect(() => {
    if (view) {
      last.current = view.plan;
      setLeaving(null);
      return;
    }
    const was = last.current;
    last.current = null;
    const ended = conversation.plan;
    // Only the list it was showing, closed by its run's regular end, leaves quietly; reduced motion, at once.
    if (!was || ended?.ended !== "completed" || ended.runId !== was.runId || reducedMotion()) return;
    setLeaving(ended);
    const timer = setTimeout(() => setLeaving(null), LEAVE_MS);
    return () => clearTimeout(timer);
    // Only a change of what is shown starts or ends a leave.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view?.plan]);
  const plan = view?.plan ?? leaving;
  const rests = useRunRests(client, conversation.id, plan?.runId);
  const parked = useContext(TabParked);
  const placement = usePlanPlacement(client);
  if (!plan || placement !== "panel") return null;
  const open = !!view?.open;
  const head = view?.head ?? t("chat.shared.of", { at: turnPlanPosition(plan).at, total: turnPlanPosition(plan).total });
  const moving = open && !rests && !parked;
  return (
    <div className={`activity-group activity-plan-group plan-dockable${leaving && !view ? " is-leaving" : ""}`} data-group="plan" data-open={open || undefined} data-plan-place="panel">
      <div className="activity-rule" />
      <SectionTitle label={t("chat.shared.plan")} count={head} folded={collapsed} onToggle={() => setCollapsed(!collapsed)} />
      {!collapsed && (
        <div className="activity-plan-card plan-veil">
          <PlanDockButton to="chat" onMove={() => movePlan(client, conversation.id, "chat")} />
          <ol className="activity-plan-steps" aria-label={t("chat.planSection.plan", { head })}>
            {plan.steps.map((step, i) => (
              <PlanStep key={i} step={step} moving={moving} />
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

const MARKS: Record<TurnPlanStep["status"], PlanMarkState> = { completed: "completed", in_progress: "running", pending: "pending" };
const STATE_WORDS: Record<TurnPlanStep["status"], string> = { get completed() { return t("chat.planSection.done"); }, get in_progress() { return t("chat.shared.runningLabelAlt"); }, get pending() { return t("chat.planSection.toDo"); } };

function PlanStep({ step, moving }: { step: TurnPlanStep; moving: boolean }) {
  useLocale();
  const working = step.status === "in_progress";
  return (
    <li data-state={step.status} title={step.content} aria-current={working ? "step" : undefined}>
      <PlanMark className="activity-plan-mark" state={MARKS[step.status]} />
      <span className={`activity-plan-text${working && moving ? " is-moving" : ""}`}>{step.content}</span>
      <span className="activity-plan-sr">{STATE_WORDS[step.status]}</span>
    </li>
  );
}
