import type { Conversation, Provider, Turn } from "./index";
import type { WorkspaceCheckpoint } from "./workspace-diff";
export type ForkMode = "current" | "worktree";
export interface ForkProviderSeed {
  providerInstanceId?: string;
  provider: Provider;
  sourceSessionId: string;
  sourceWorkspace: string;
  checkpoint: NonNullable<Turn["checkpoint"]>;
  nativeId?: string;
}
export interface ForkOperation {
  id: string;
  sourceConversationId: string;
  sourceTurnId: string;
  cutoff: number;
  conversation: Conversation;
  checkpoint?: WorkspaceCheckpoint;
  /** Absent on operations saved before destination selection was introduced. */
  mode?: ForkMode;
  branch: string | null;
  worktree: string;
  phase:
    | "preparing"
    | "history_ready"
    | "workspace_ready"
    | "native_ready"
    | "ready"
    | "failed";
  seeds: ForkProviderSeed[];
  /** Instances whose bounded Cadrega history is copied into a fresh native session. */
  handoffs?: string[];
  /**
   * What the fork does with the chats its source had started (docs/orchestra.md,
   * «Fork di una chat che ne ha avviate»), as its first request chose: a retry
   * with the same request id keeps it. `done` once they have been copied or
   * left: a quit before then is finished at the next start.
   */
  orchestra?: { mode: "copy" | "leave"; done?: boolean };
  /**
   * The journal copy, made in steps: source events read through seq `through`,
   * `copied` of `total`. Only the copy writes it; it is absent on copies made
   * in one transaction, before steps.
   */
  history?: { through: number; copied: number; total: number };
  error?: string;
  updatedAt: number;
}
export interface ForkPoint {
  turn: Turn;
  /** The conversation the turn ran in: a fork's inherited turn belongs to its source. */
  owner?: string;
  checkpoint?: WorkspaceCheckpoint;
  seeds: ForkProviderSeed[];
  handoffs?: string[];
}
