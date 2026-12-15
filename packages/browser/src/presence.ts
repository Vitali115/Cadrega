import type { HoldState } from "./hold";

/**
 * Where the agent is in the browser during its turn (docs/browser.md, «Cursore dell'agente e
 * takeover»): the page it acts on now, or acted on last, and whether it has gone on to
 * another tool since. The tab bar's mark and the agent's pointer show on that page only.
 *
 * Before 16 November 2026 the mark followed «an agent's turn holds this chat's pages» and
 * stood on every page of the chat, the ones the agent never touched included.
 */
export interface AgentPresence {
  /** The page the agent's latest command named (or opened). */
  page?: string;
  /** The agent started another tool of its own after its last browser command (`browser.activity`). */
  idle: boolean;
  /** The turn is over (released, stopped), or ending. */
  ended: boolean;
}
export type PresenceEvent =
  /** A command of the agent's names a page (any but `tabs` and `close`), or `open` gave one. */
  | { type: "acted"; page: string }
  /** The agent started another of its tools, not one beside a browser command still running. */
  | { type: "tool" }
  | { type: "ended" };

export const NO_PRESENCE: AgentPresence = { idle: false, ended: false };

/** The presence after an event of the turn. */
export function presenceAfter(presence: AgentPresence, event: PresenceEvent): AgentPresence {
  if (presence.ended) return presence;
  switch (event.type) {
    case "acted":
      return { page: event.page, idle: false, ended: false };
    case "tool":
      return { ...presence, idle: true };
    case "ended":
      return { ...presence, ended: true };
  }
}

/**
 * Whether the agent is using this page now: it is the page of its latest command in a turn
 * still going, it has not gone on to another tool since, and the person is not holding or
 * using it (a page held for a moment or taken is the person's while it is).
 */
export function agentOn(page: string, presence: AgentPresence | undefined, hold: Pick<HoldState, "mode">): boolean {
  return !!presence && !presence.ended && !presence.idle && presence.page === page && hold.mode === "agent";
}
