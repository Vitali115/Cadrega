/** Line totals for one provider operation, never totals accumulated across a turn. */
export interface DiffStats {
  additions: number;
  deletions: number;
}

/** Provider patches may be full unified diffs or headerless hunk bodies. */
export function patchStats(patch: string): DiffStats | null {
  if (/^(?:GIT binary patch|Binary files .* differ)$/m.test(patch)) return null;
  let additions = 0,
    deletions = 0,
    inHunk = false;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (!inHunk && (line.startsWith("--- ") || line.startsWith("+++ ")))
      continue;
    if (line.startsWith("+")) additions++;
    else if (line.startsWith("-")) deletions++;
  }
  return { additions, deletions };
}

/** Claude returns exact hunk bodies, including all replace_all occurrences. */
export function structuredPatchStats(value: unknown): DiffStats | null {
  if (!Array.isArray(value)) return null;
  let additions = 0,
    deletions = 0;
  for (const hunk of value) {
    if (
      !hunk ||
      !Array.isArray(hunk.lines) ||
      hunk.lines.some((line: unknown) => typeof line !== "string")
    )
      return null;
    for (const line of hunk.lines as string[]) {
      if (line.startsWith("+")) additions++;
      else if (line.startsWith("-")) deletions++;
    }
  }
  return { additions, deletions };
}
