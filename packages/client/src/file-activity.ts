import {
  codePointLength,
  patchStats,
  type DiffStats,
  type Item,
} from "@cadrega/contracts";
/** Old Codex events have complete patch parts; newer events retain counts even when parts are bounded. */
export function fileActivityDiffs(
  item: Item,
): { path: string; diff: DiffStats | null }[] {
  const activity = item.activity;
  if (activity?.kind !== "file.change" || activity.scope === "turn") return [];
  return (activity.files ?? []).map((file) => {
    if (item.status === "failed" || item.status === "interrupted")
      return { path: file.path, diff: null };
    if (file.diff !== undefined) return { path: file.path, diff: file.diff };
    const part = item.parts?.find(
      (p) => p.kind === "diff" && p.label === file.path,
    );
    return {
      path: file.path,
      diff:
        part && part.length === codePointLength(part.text)
          ? patchStats(part.text)
          : null,
    };
  });
}
