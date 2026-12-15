/** Git identity belongs to a worktree, not to a conversation or cwd subfolder. */
export interface Environment {
  id: string;
  repository: string;
  commonDirectory: string;
  worktree: string;
  relativeCwd: string;
  branch: string | null;
  /** Null until the repository has its first commit. */
  head: string | null;
}
export interface WorkspaceCheckpoint {
  id: string;
  environment: Environment;
  tree: string;
  indexTree: string;
  /** Null until the repository has its first commit. */
  head: string | null;
  capturedAt: number;
  forkable: boolean;
  limitations: string[];
}
export interface DiffFile {
  path: string;
  previousPath?: string;
  kind: "create" | "modify" | "delete" | "rename" | "mode";
  binary: boolean;
  additions: number | null;
  deletions: number | null;
}
export interface WorkspaceDiff {
  conversationId: string;
  runId: string;
  turnId: string;
  revision: number;
  state: "live" | "reconciling" | "complete" | "incomplete" | "unavailable";
  attribution: "workspace-observed";
  environment?: Environment;
  before?: WorkspaceCheckpoint;
  after?: WorkspaceCheckpoint;
  currentTree?: string;
  files: number;
  additions: number;
  deletions: number;
  binaryFiles: number;
  kinds?: Record<DiffFile["kind"], number>;
  /** Other conversations whose turns ran in this worktree during this one:
   * the observed diff may include their changes. */
  sharedWith?: string[];
  updatedAt: number;
  error?: string;
}
