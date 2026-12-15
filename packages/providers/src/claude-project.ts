import { constants } from "node:fs";
import { copyFile, mkdir, realpath, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
/** Project encoding verified with the pinned SDK (including long-path hash).
 * Keep this compatibility boundary local; newer CLIs can resume across projects.
 * https://code.claude.com/docs/en/agent-sdk/sessions#resume-a-specific-session */
export function claudeProjectName(canonicalCwd: string) {
  const encoded = canonicalCwd.replace(/[^a-zA-Z0-9]/g, "-");
  if (encoded.length <= 200) return encoded;
  let hash = 0;
  for (let i = 0; i < canonicalCwd.length; i++)
    hash = ((hash << 5) - hash + canonicalCwd.charCodeAt(i)) | 0;
  return `${encoded.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
}
/** Relocates only the fresh SDK-generated fork, never the original transcript. */
export async function relocateClaudeFork(
  nativeId: string,
  sourceCwd: string,
  destinationCwd: string,
) {
  if (!/^[a-f0-9-]{36}$/i.test(nativeId))
    throw new Error("Invalid Claude session ID");
  const home = resolve(
    process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"),
  );
  const source = claudeProjectName(
    (await realpath(sourceCwd)).normalize("NFC"),
  );
  const target = claudeProjectName(
    (await realpath(destinationCwd)).normalize("NFC"),
  );
  if (source === target) return;
  const folder = join(home, "projects", target);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const from = join(home, "projects", source, nativeId + ".jsonl"),
    to = join(folder, nativeId + ".jsonl");
  await copyFile(from, to, constants.COPYFILE_EXCL);
  await unlink(from);
}
