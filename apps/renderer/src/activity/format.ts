import { t, tPlural } from "../i18n";
/**
 * The Riepilogo's words and figures, as the native card says them (apps/shell/src/panel/activity/
 * data.rs, card.rs): pure, so the card and its checks read the same.
 */
import type { GitSummary } from "@cadrega/contracts";

/** The true minus sign (U+2212): `+` and `−` have the same width in tabular figures. */
export const MINUS = "−";

/**
 * The uncommitted lines as the branch row says them: whole numbers, never shortened («+514786»,
 * the owner's word of 8 December), the deleted ones after the true minus sign (data.rs `diff_words`).
 */
export function diffWords(additions: number, deletions: number): [string, string] {
  const whole = (n: number) => String(Math.max(0, Math.trunc(Number.isFinite(n) ? n : 0)));
  return [`+${whole(additions)}`, `${MINUS}${whole(deletions)}`];
}

/** Nothing uncommitted: the branch row says «pulito» instead of «+0 −0» (data.rs `Branch::clean`). */
export const isClean = (g: Pick<GitSummary, "files" | "additions" | "deletions" | "partial">) =>
  !g.files && !g.additions && !g.deletions && !g.partial;

/** A branch's commits to push and to pull, «↑2 ↓1»; none while both are none (card.rs `branch_sync`). */
export function branchSync(g: Pick<GitSummary, "ahead" | "behind">): string | null {
  const words = [
    [g.ahead ?? 0, "↑"],
    [g.behind ?? 0, "↓"],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, arrow]) => `${arrow}${n}`);
  return words.length ? words.join(" ") : null;
}

/** «3 completati», «1 completato»: the subagents' row's tooltip (data.rs `done_words`). */
export const doneWords = (n: number) => `${n} ${n === 1 ? t("chat.shared.completed") : t("activity.format.completed")}`;

/** A fork's count of forks, for its tooltip: «1 fork», «3 fork»; none for none. */
export const forkWords = (n: number) => (n > 0 ? tPlural("activity.format.forks", n) : null);

/** The processes shown before «Mostra altri N» (data.rs `PROCESSES_SHOWN`). */
export const PROCESSES_SHOWN = 6;
