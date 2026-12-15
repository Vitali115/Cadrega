import type { FileContent } from "@cadrega/contracts";

/**
 * Above this a file opens read-only (with «Apri con»), below the core's 8 MiB
 * save limit. Measured with Pierre 1.5.1 in the app: a 2 MB file takes 9.4 s
 * to become editable, 6.9 MB about 16 s with 1.5 s main-thread stalls and a
 * 630 MB heap, and every keystroke moves the whole text through the session.
 * Around 1 MB editing starts in a couple of seconds (design §7 «Limiti»).
 */
export const EDIT_LIMIT_BYTES = 1024 * 1024;

export type FileReadOnlyReason = NonNullable<FileContent["readOnly"]> | "eol";

export function readOnlyReason(
  content: Pick<FileContent, "readOnly" | "binary" | "truncated" | "eol"> & { size?: number },
): FileReadOnlyReason | null {
  if (content.readOnly) return content.readOnly;
  if (content.binary) return "binary";
  if (content.truncated || (content.size ?? 0) > EDIT_LIMIT_BYTES) return "large";
  if (content.eol === "mixed") return "mixed-eol";
  if (content.eol === "cr") return "eol";
  return null;
}
