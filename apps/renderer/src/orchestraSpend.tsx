import { intlLocale, t } from "./i18n";
import type { Client } from "@cadrega/client";
import type { ChatPresence, Conversation, ExecutionSummary, OrchestraSpent, OrchestraTreeState } from "@cadrega/contracts";
import { countLabel, dollarLabel } from "./UsageActivity";
import type { CxItem } from "./CxMenu";

/**
 * What the chats of an Orchestra tree used, and the person's budget for them (docs/orchestra.md,
 * «Il budget»). Figures are written with the usage page's own functions, so a chat's «$1.84»
 * here is the same «$1.84» the usage page shows for it; a budget the person chose is whole
 * dollars, «$15». Nothing here reads on its own: every figure comes with the summaries and
 * `orchestra.chats` the pages already read.
 */

/** A budget as the person chose it: «$15»; a part of a dollar (an agent's) as the usage page writes it. */
export function budgetLabel(dollars: number) {
  return Number.isInteger(dollars) ? `$${dollars.toLocaleString(intlLocale())}` : dollarLabel(dollars);
}

/** A started chat's own figure: its branch's when it started chats of its own, else its own. */
const chatSpent = (chat: ChatPresence | undefined) => chat?.branch ?? chat?.spent;

/**
 * What the tree has used, as fresh as the page can have it. The rows' presences come with
 * every summary, `orchestra.chats` only when states change: on the tree's first chat, the sum
 * of its rows (each its whole branch) is the same figure, sooner. Either only grows, so the
 * larger is the fresher. Under a started chat in front the rows are only its branch: the
 * tree's own figure then, against the tree's budget. A fork's memories of the original's chats
 * and the chats the person detached are not this tree's.
 */
export function headSpent(rows: ExecutionSummary[], tree: OrchestraTreeState | undefined, first: boolean) {
  const told = tree?.spent;
  if (!first) return told;
  let sum: OrchestraSpent | undefined;
  for (const e of rows) {
    if (e.chat?.elsewhere || e.chat?.detached || e.chat?.state === "detached") continue;
    const spent = chatSpent(e.chat);
    if (!spent) continue;
    sum = {
      tokens: (sum?.tokens ?? 0) + spent.tokens,
      cost: (sum?.cost ?? 0) + spent.cost,
      ...(spent.unpriced || sum?.unpriced ? { unpriced: (sum?.unpriced ?? 0) + (spent.unpriced ?? 0) } : {}),
    };
  }
  // Rows that all say nothing was used are no fresher news than a tree that says nothing.
  if (!sum || sum.tokens <= 0) return told;
  if (!told) return sum;
  return sum.tokens >= told.tokens ? sum : told;
}

/**
 * The tree's figure beside the section's name: «$6.20 di $15» against a budget, «$6.20» without
 * one, the tokens where no price is known, «budget $15» where nothing is known of what was used.
 * `warn` from three quarters of the budget: the page draws it in the attention ink. `limit`
 * already holds what the person allowed past it.
 */
export function treeSpend(tree: OrchestraTreeState | undefined, spent = tree?.spent) {
  const budget = tree?.budget;
  // Unknown (usage off, or nothing said for its providers) is not «$0.00»: the budget alone,
  // or nothing.
  if (!spent)
    return budget && budget.limit > 0 ? { text: `budget ${budgetLabel(budget.limit)}`, warn: !!budget.reached } : { text: "", warn: false };
  const cost = spent.cost;
  if (budget && budget.limit > 0)
    return { text: t("chat.shared.of", { at: dollarLabel(cost), total: budgetLabel(budget.limit) }), warn: !!budget.reached || cost >= budget.limit * 0.75 };
  if (spent.tokens <= 0) return { text: "", warn: false };
  return { text: cost > 0 ? dollarLabel(cost) : countLabel(spent.tokens), warn: false };
}

/**
 * What the tree's first chat says the pages should follow: its budget, what the person allowed
 * past it, a spent budget. Any of them changed, `orchestra.chats` is read again.
 */
export const rootVersion = (root: Conversation | undefined) =>
  `${root?.orchestraOver?.at ?? ""}|${root?.orchestraBudget ?? ""}|${root?.orchestraBudgetMore ?? ""}`;

/** The tree's budget is spent, and nothing was allowed since: the core says it either way. */
export const budgetReached = (tree: OrchestraTreeState | undefined, root: Conversation | undefined) =>
  !!(tree?.budget?.reached ?? root?.orchestraOver);

/**
 * How many dollars «Concedi altri» allows: the budget's own size again (what the tree may use,
 * less what was allowed past it already), at least $5, in whole dollars.
 */
export function moreBudget(tree: OrchestraTreeState | undefined, root?: Conversation) {
  const limit = tree?.budget?.limit ?? (root?.orchestraBudget ?? 0) + (root?.orchestraBudgetMore ?? 0);
  const more = tree?.budget?.more ?? root?.orchestraBudgetMore ?? 0;
  return Math.min(100000, Math.max(5, Math.round(limit - more)));
}

/** Allows the tree that many dollars more, once; the page reads the tree again after. */
export async function allowMoreBudget(client: Client, conversationId: string, dollars: number) {
  try {
    await client.request({ method: "orchestra.more", conversationId, budget: dollars });
    return true;
  } catch (error) {
    client.error.set(String(error));
    return false;
  }
}

/**
 * This work's own budget: a number of dollars (0: none for this work), or `null` for the
 * setting's again. What the person had allowed past the old one goes with it (the core).
 */
export async function setTreeBudget(client: Client, conversationId: string, budget: number | null) {
  try {
    await client.request({ method: "orchestra.budget", conversationId, budget });
    return true;
  } catch (error) {
    client.error.set(String(error));
    return false;
  }
}

/** The sizes offered for one work's budget, in dollars. */
export const BUDGET_SIZES = [5, 10, 25, 50, 100] as const;

/**
 * «Budget di questo lavoro» in the section's «⋯»: the setting's (only when the setting has
 * one), none, or a size, the one in force checked. `own` is the tree's own budget as its first
 * chat keeps it (`orchestraBudget`): absent, the setting's applies; 0, this work has none. An
 * own budget that is none of the sizes (an agent set it) is listed in its place, checked.
 */
export function budgetItems({
  setting,
  own,
  choose,
}: {
  /** The settings' `budget`: 0 for none. */
  setting: number;
  own: number | undefined;
  choose: (budget: number | null) => void;
}): CxItem[] {
  const sizes = [...new Set<number>([...BUDGET_SIZES, ...(own ? [own] : [])])].sort((a, b) => a - b);
  return [
    { kind: "heading", key: "budget-heading", label: t("chat.shared.budgetForThisJob") },
    ...(setting > 0
      ? [
          {
            key: "budget-setting",
            label: t("orchestra.orchestraSpend.asInSettings", { budgetLabel: budgetLabel(setting) }),
            radio: true,
            checked: own === undefined,
            onSelect: () => choose(null),
          },
        ]
      : []),
    {
      key: "budget-none",
      label: t("chat.shared.none"),
      radio: true,
      checked: own === 0 || (own === undefined && setting <= 0),
      onSelect: () => choose(0),
    },
    ...sizes.map((size) => ({
      key: `budget-${size}`,
      label: budgetLabel(size),
      radio: true,
      checked: own === size,
      onSelect: () => choose(size),
    })),
  ];
}

/**
 * The tree's own budget as the pages know it: its first chat's `orchestraBudget` when the
 * conversation is listed, else what `orchestra.chats` says (`own`: its limit less what was
 * allowed past it).
 */
export function ownBudget(root: Conversation | undefined, tree: OrchestraTreeState | undefined) {
  if (root) return root.orchestraBudget;
  return tree?.budget?.own ? tree.budget.limit - tree.budget.more : undefined;
}

