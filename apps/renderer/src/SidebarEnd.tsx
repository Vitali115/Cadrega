import { useT } from "./i18n";
import { Fragment, useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { ModeIcon, goalLabel, useGoalTime } from "./Goal";
import type { ConversationGoal, PullRequest } from "@cadrega/contracts";
import { OrchestraMark } from "./OrchestraMark";
import { PullRequestGlyph } from "./pullRequests";
import { BOOKMARK_INK, SideIcon } from "./sidebarIcons";
import { projectsEnd, type EndSign, type GiveWay, type OrchestraIndicator } from "./sidebarView";

/**
 * A row's end as one system (the guideline's fine riga, r9-sidebar/fine-riga.css): it hangs on
 * the row's right padding (--sb-fr-margin), its signs --sb-fr-gap apart ink to ink and
 * --sb-fr-gap-in inside one, every glyph drawn to its ink. Order and what gives way are the
 * shared logic's (sidebarView.ts `projectsEnd`, `activityEnds`, `PROJECTS_GIVE_WAY`,
 * `ACTIVITY_GIVE_WAY`); the measures that decide when are the page's, here.
 */

/** Below this the title never goes: the end's signs give way first (--fr-title-min). */
export const TITLE_MIN = 96;
/** Activity's second line: the project's name is held to this share of it before the numbers go. */
export const PROJECT_SHARE = 0.45;
/** The share as the stylesheet reads it (`.sb-act-project` `max-width`), written on the sidebar. */
export const endVars = { "--sb-project-share": `${PROJECT_SHARE * 100}%` } as CSSProperties;

/**
 * Writes on `el` how many of `steps` give way (`data-give`, the steps' names), one at a time
 * while `short()` still says there is no room, and none as soon as there is. Each step's CSS
 * hides what it names, so `short()` reads the new layout.
 */
export function fitGiveWay(el: HTMLElement, steps: readonly GiveWay[], short: () => boolean) {
  let n = 0;
  el.dataset.give = "";
  while (n < steps.length && short()) el.dataset.give = steps.slice(0, ++n).join(" ");
  return n;
}

/** A title box is short when its text is really cut and the box is under its minimum. */
export const titleShort = (title: HTMLElement | null) => () =>
  !!title && title.scrollWidth > title.clientWidth + 0.5 && title.getBoundingClientRect().width < TITLE_MIN;

/** One observer for every row's width: a sidebar resized refits each row once. */
const watched = new Map<Element, () => void>();
let observer: ResizeObserver | null = null;
function watch(el: Element, fit: () => void) {
  observer ??= new ResizeObserver((entries) => entries.forEach((e) => watched.get(e.target)?.()));
  watched.set(el, fit);
  observer.observe(el);
  return () => {
    watched.delete(el);
    observer?.unobserve(el);
  };
}

/** Fits a row again now, when something in it changed width that its `useFit` key does not
 * say (Activity's time, which grows or shrinks only when its words or its number of figures do). */
export function refitRow(row: Element | null) {
  if (row) watched.get(row)?.();
}

/**
 * Keeps a row's end fitted: when what it shows changes (`key`), when the row's width changes,
 * when the pointer comes and goes (the actions take the pull request's place) and once the
 * fonts have loaded (the title's width is the font's). `fit` reads and writes only that row.
 */
export function useFit(row: RefObject<HTMLElement | null>, fit: () => void, key: string) {
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    fit();
    let gone = false;
    void document.fonts?.ready.then(() => !gone && fit());
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    el.addEventListener("pointerenter", later);
    el.addEventListener("pointerleave", later);
    const unwatch = watch(el, fit);
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      el.removeEventListener("pointerenter", later);
      el.removeEventListener("pointerleave", later);
      unwatch();
    };
    // `fit` reads the row as it is; it changes only with what `key` says.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row, key]);
}

/** A pull request as the end shows it: its number, then its glyph cut to its ink. */
export function EndPullRequest({ pr }: { pr: PullRequest }) {
  return (
    <span className="sb-pr fr-pr" data-sign="pull-request">
      <span className="sb-pr-number fr-pr-n">#{pr.number}</span>
      <PullRequestGlyph pr={pr} ink />
    </span>
  );
}

/**
 * Orchestra: its square cut to its ink and its number (what waits for the person, else the chats
 * not ended, else how many), amber while something waits for the person, beating while one
 * works (OrchestraMark's own beat: in sight, with motion allowed, nothing left running).
 */
export function EndOrchestra({ o }: { o: OrchestraIndicator }) {
  return (
    <span className="fr-orch" data-sign="orchestra" data-wants={o.wants || undefined}>
      <OrchestraMark size={12} working={o.working} ink />
      <span className="fr-orch-n">{o.number}</span>
    </span>
  );
}

export function EndGoal({ goal }: { goal: ConversationGoal }) {
  useT();
  const elapsed = useGoalTime(goal);
  const el = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    refitRow(el.current?.closest(".sb-chat") ?? null);
  }, [elapsed.replace(/\d/g, "0")]);
  return <span ref={el} className="fr-goal" data-sign="goal" title={`${goalLabel(goal)} · ${elapsed}`}>
    <ModeIcon mode="goal" /><span>{elapsed}</span>
  </span>;
}

/** How a chat saved «Per dopo» stands: saved, or its reminder has come (`laterDue`). */
export type LaterMark = "saved" | "due";

/**
 * A chat saved «Per dopo»: the bookmark cut to its ink, in the signs' ink; amber once its
 * reminder has come. Always the first sign, and the first to give way.
 */
export function EndLater({ mark }: { mark: LaterMark }) {
  const t = useT();
  const label = mark === "due" ? t("sidebar.sidebarEnd.laterReminderDue") : t("chat.shared.later");
  return (
    <span className="fr-later" data-sign="later" data-due={mark === "due" || undefined} role="img" aria-label={label}>
      <SideIcon name="later" ink={BOOKMARK_INK} />
    </span>
  );
}

/**
 * The end of a row of Projects, in the shared order (`projectsEnd`): bookmark · pull request ·
 * [the actions under the pointer, in its place] · Orchestra · tail. `tail` is a fork's age or an
 * original's «+N»; `rest`: whether it shows without the pointer. The pointer only swaps what
 * CSS shows, so the order at rest and under the pointer are laid as one.
 */
export function RowEnd({
  level,
  later,
  pr,
  orchestra,
  goal,
  actions,
  tail,
  rest = true,
}: {
  level: "solo" | "originale" | "fork" | "activity";
  /** Saved «Per dopo», and whether its reminder has come; absent when it is not saved. */
  later?: LaterMark | undefined;
  pr?: PullRequest | undefined;
  orchestra?: OrchestraIndicator | undefined;
  goal?: ConversationGoal | undefined;
  actions: ReactNode;
  tail?: ReactNode;
  rest?: boolean;
}) {
  const has = { later: !!later, pullRequest: !!pr, computer: false, goal: !!goal, orchestra: !!orchestra, tail: !!tail };
  const atRest = projectsEnd(has, false),
    hovered = projectsEnd(has, true);
  // The actions go where the pointer's order puts them: before the first sign after them that
  // both orders keep (the bookmark, kept by both, stays before them).
  const next = hovered.slice(hovered.indexOf("actions") + 1).find((sign) => atRest.includes(sign));
  const at = next ? atRest.indexOf(next) : -1;
  const order: EndSign[] = [...atRest];
  order.splice(at < 0 ? order.length : at, 0, "actions");
  const draw: Partial<Record<EndSign, ReactNode>> = {
    later: later && <EndLater mark={later} />,
    "pull-request": pr && <EndPullRequest pr={pr} />,
    actions: <span className="fr-actions">{actions}</span>,
    goal: goal && <EndGoal goal={goal} />,
    orchestra: orchestra && <EndOrchestra o={orchestra} />,
    tail: tail && (
      <span className="fr-tail" data-rest={rest || undefined}>
        {tail}
      </span>
    ),
  };
  // With nothing at rest the end keeps no gap and the title runs to the margin.
  const quiet = !later && !pr && !goal && !orchestra && (!tail || !rest);
  return (
    <span className="fr" data-level={level} data-void={quiet || undefined}>
      {order.map((sign) => (
        <Fragment key={sign}>{draw[sign]}</Fragment>
      ))}
    </span>
  );
}
