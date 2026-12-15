import { readAdopted } from "../../connect/src/app-files";
import type { ProjectIds } from "./project-ids";

/**
 * The register of the checkouts this Computer offers the other Computers (docs/connect.md,
 * «Lavorare su un progetto di un altro Computer», step 2): those the person adopted on its own page
 * (connect/adopted.json, the helper's), each with its stable local id. Step 3 adds the checkouts
 * Cadrega clones into the destination; a window on another Computer will pick ONLY among these,
 * never the rest of a folder. Read only; a path that is no longer a directory is left out.
 */
export async function offeredCheckouts(dataDir: string, ids: ProjectIds): Promise<Array<{ projectId: string; path: string; repository: string }>> {
  const out: Array<{ projectId: string; path: string; repository: string }> = [];
  for (const entry of await readAdopted(dataDir)) {
    const projectId = await ids.idOf(entry.path);
    if (projectId) out.push({ projectId, path: entry.path, repository: entry.repository });
  }
  return out;
}
