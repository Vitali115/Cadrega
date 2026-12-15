import { createContext, useContext } from "react";
import type { Cell, Client } from "@cadrega/client";
import type { ContextView, ExecutionSummary, Turn, WorkspaceDiff } from "@cadrega/contracts";

/**
 * What the chat's footer reads of its conversation beyond the chat's own row: the context
 * indicator's view, the running turn (its phase: a parent waiting on its agents takes a
 * message at once) and the running turn's diff (the live pill). In the app's window these
 * are the client's, filled by the timeline it has selected; the native shell's composer
 * surface reads no timeline and gives each chat's footer its own, from a narrower contract
 * (surfaces/footerFeed.ts).
 */
export interface FooterData {
  readonly context: Cell<ContextView>;
  turn(runId: string): Cell<Turn> | undefined;
  diffCell(runId: string): Cell<WorkspaceDiff | null>;
  /** The chat's agents and processes, for the activity panel. */
  readonly executions: Cell<ExecutionSummary[]>;
}

export const FooterDataContext = createContext<FooterData | null>(null);

const ofClients = new WeakMap<Client, FooterData>();
/** The client's own: the selected chat's, as the web build has always read them. */
export function clientFooterData(client: Client): FooterData {
  let data = ofClients.get(client);
  if (!data)
    ofClients.set(
      client,
      (data = {
        context: client.context,
        turn: (runId) => client.turns.get(runId),
        diffCell: (runId) => client.diffCell(runId),
        executions: client.executions,
      }),
    );
  return data;
}

/** The footer's data: its chat's own under a provider (the composer surface), else the client's. */
export function useFooterData(client: Client): FooterData {
  return useContext(FooterDataContext) ?? clientFooterData(client);
}
