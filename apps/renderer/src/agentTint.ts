import { Cell } from "@cadrega/client";
import type { Shade } from "./agentShades";

/**
 * The sub-agents' marks in their account's colour, for this window: null while
 * the switch is off (Settings › Providers), so no mark redraws for it then.
 * agentTintWatch.ts keeps it, AgentAvatar.tsx reads it.
 */
export interface AgentTint {
  /** The shades of the account a chat runs on (its id, or the provider's default account). */
  shadesFor(conversationId?: string, provider?: string): { dark: Shade[]; light: Shade[] } | undefined;
}
export const agentTint = new Cell<AgentTint | null>(null);
