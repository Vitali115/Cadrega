import { Cell } from "@cadrega/client";
import { isNoProject } from "./projectless";

/**
 * The deferred «Nuovo worktree» of a new chat (ContextBar.tsx «•••»): armed on the tray, nothing made
 * until the first message is sent, when `conversation.create` carries `worktree` (and the message as
 * `nameHint`, the branch's name) and the core makes the checkout. `baseBranch`: the branch it starts
 * from, the project's HEAD when none is picked.
 */
export interface WorktreeDraft {
  enabled: boolean;
  baseBranch?: string;
}

/** Off: the chat works in the project's own checkout, as before. */
export const WORKTREE_OFF: WorktreeDraft = { enabled: false };

/**
 * The armed drafts by project folder. The tray and the composer are siblings (NewChatBody.tsx,
 * FloatingChat.tsx): the tray writes here, the composer reads at its Return. Kept in this page only,
 * never saved: a page drawn again starts with the worktree off.
 */
export const worktreeDrafts = new Cell<Readonly<Record<string, WorktreeDraft>>>({});

/** The draft of a folder; off for none, or a chat without a project. */
export function worktreeDraftOf(cwd: string, drafts = worktreeDrafts.get()): WorktreeDraft {
  if (!cwd || isNoProject(cwd)) return WORKTREE_OFF;
  return drafts[cwd] ?? WORKTREE_OFF;
}

export function setWorktreeDraft(cwd: string, draft: WorktreeDraft) {
  if (!cwd || isNoProject(cwd)) return;
  const drafts = worktreeDrafts.get();
  const was = drafts[cwd];
  if (!draft.enabled && !draft.baseBranch) {
    if (!was) return;
    const { [cwd]: _gone, ...rest } = drafts;
    worktreeDrafts.set(rest);
    return;
  }
  if (was && was.enabled === draft.enabled && was.baseBranch === draft.baseBranch) return;
  worktreeDrafts.set({ ...drafts, [cwd]: { enabled: draft.enabled, ...(draft.baseBranch ? { baseBranch: draft.baseBranch } : {}) } });
}

/** Back to off: the folder changed, «×» on the project, or the chat it armed was made. */
export function clearWorktreeDraft(cwd: string) {
  setWorktreeDraft(cwd, WORKTREE_OFF);
}

/** The core's limit on `nameHint` (packages/contracts `conversation.create`). */
const NAME_HINT_MAX = 4000;

/**
 * What `conversation.create` adds for an armed draft (packages/contracts: `worktree` with an optional
 * `baseBranch`, the message as `nameHint`): nothing when it is off, without a project, or on another
 * Computer's page (a core there may not know `worktree`).
 */
export function worktreeCreateFields(
  cwd: string,
  text: string,
  draft: WorktreeDraft,
  otherWindow = false,
): { worktree: { baseBranch?: string }; nameHint: string } | Record<string, never> {
  if (otherWindow || !draft.enabled || !cwd || isNoProject(cwd)) return {};
  return {
    worktree: draft.baseBranch ? { baseBranch: draft.baseBranch } : {},
    nameHint: text.slice(0, NAME_HINT_MAX),
  };
}
