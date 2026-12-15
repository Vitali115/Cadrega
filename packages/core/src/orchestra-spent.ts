import type { OrchestraSpent, Turn } from "@cadrega/contracts";
import type { AsyncPersistence } from "../../persistence/src/client";
import type { SpentFigures, SpentQuery } from "./usage/ledger";

/**
 * What started chats have used (docs/orchestra.md, "Priorità, consumi e
 * budget"): tokens, and dollars where the models' prices are known, from the
 * app's usage records, never estimated. A chat's own turns are the ones it
 * began itself after it was made: a fork's copy repeats its original's turns
 * in its journal (and its native history), and those were the original's.
 */

/** Turns read per chat at most, the newest first: a started chat rarely has more. */
const TURN_PAGES = 3;

/** The native sessions of a chat's own turns, as the usage ledger finds their files. */
export async function sessionsOf(
  storage: Pick<AsyncPersistence, "turns">,
  chat: { id: string; since: number },
): Promise<SpentQuery["sessions"]> {
  const found = new Map<string, SpentQuery["sessions"][number]>();
  let before: number | undefined;
  for (let page = 0; page < TURN_PAGES; page++) {
    const turns: Turn[] = await storage.turns(chat.id, before, 100);
    for (const turn of turns) {
      // A fork's journal holds its source's turns too, begun before it was made.
      if (turn.conversationId !== chat.id || turn.startedAt < chat.since) continue;
      const session = turn.native?.sessionId ?? turn.native?.threadId;
      if (!session) continue;
      const known = found.get(session);
      if (known && known.at <= turn.startedAt) continue;
      found.set(session, {
        session,
        provider: turn.selection.provider as SpentQuery["sessions"][number]["provider"],
        instance: turn.providerInstanceId,
        cwd: turn.workspace,
        at: turn.startedAt,
      });
    }
    const first = turns[0];
    if (turns.length < 100 || !first || first.startedAt < chat.since) break;
    before = first.startSeq;
  }
  return [...found.values()];
}

/**
 * What these chats' own turns used, each since it was made: the engine's side
 * of `OrchestraHost.spent`. Absent for a chat whose usage is not known.
 */
export async function chatsSpent(
  storage: Pick<AsyncPersistence, "turns">,
  usage: { spent(queries: SpentQuery[]): Promise<Record<string, SpentFigures>> },
  chats: Array<{ id: string; since: number }>,
): Promise<Record<string, OrchestraSpent>> {
  const queries: SpentQuery[] = [];
  for (const chat of chats)
    queries.push({ ...chat, sessions: await sessionsOf(storage, chat) });
  const read = await usage.spent(queries);
  return Object.fromEntries(
    Object.entries(read).map(([id, f]) => [
      id,
      {
        tokens: f.tokens,
        cost: f.cost,
        ...(f.unpriced ? { unpriced: f.unpriced } : {}),
      },
    ]),
  );
}

/** Added up: a branch, a tree. */
export function addSpent(all: Array<OrchestraSpent | undefined>): OrchestraSpent | undefined {
  const known = all.filter((each): each is OrchestraSpent => !!each);
  if (!known.length) return undefined;
  const unpriced = known.reduce((n, each) => n + (each.unpriced ?? 0), 0);
  return {
    tokens: known.reduce((n, each) => n + each.tokens, 0),
    cost: known.reduce((n, each) => n + each.cost, 0),
    ...(unpriced ? { unpriced } : {}),
  };
}

export const sameSpent = (a?: OrchestraSpent, b?: OrchestraSpent) =>
  a?.tokens === b?.tokens && a?.cost === b?.cost && (a?.unpriced ?? 0) === (b?.unpriced ?? 0);

/** Dollars as an agent reads them: two decimals, four under a cent. */
export const dollars = (n: number) =>
  `$${n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;

/** Tokens in a word: 950, 41k, 1.2M. */
export const tokensWord = (n: number) =>
  n >= 1e6
    ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M`
    : n >= 1000
      ? `${Math.round(n / 1000)}k`
      : String(n);

/** "412k tokens, $1.84", and the tokens no price is known for. */
export function spentWords(spent: OrchestraSpent) {
  const priced = spent.tokens - (spent.unpriced ?? 0);
  return spent.unpriced
    ? priced
      ? `${tokensWord(spent.tokens)} tokens, ${dollars(spent.cost)} (${tokensWord(spent.unpriced)} of them of models without a known price)`
      : `${tokensWord(spent.tokens)} tokens (of models without a known price: no dollars)`
    : `${tokensWord(spent.tokens)} tokens, ${dollars(spent.cost)}`;
}

/** " (+ 2.1M tokens without a known price)" when unpriced tokens were spent, else "". */
export function unpricedNote(spent: OrchestraSpent | undefined) {
  return spent?.unpriced
    ? ` (+ ${tokensWord(spent.unpriced)} tokens without a known price)`
    : "";
}

/** A budget and where it stands, in words: "$5.00: $4.10 used, $0.90 left". */
export function budgetWords(limit: number, spent: OrchestraSpent | undefined) {
  if (!spent) return `${dollars(limit)}: what was used is not known`;
  const note = unpricedNote(spent);
  if (spent.cost >= limit)
    return `${dollars(limit)}: ${dollars(spent.cost)} used, past it${note}`;
  if (spent.unpriced && spent.cost === 0)
    return `${dollars(limit)}: ${dollars(0)} priced${note}`;
  return `${dollars(limit)}: ${dollars(spent.cost)} used, ${dollars(limit - spent.cost)} left${note}`;
}
