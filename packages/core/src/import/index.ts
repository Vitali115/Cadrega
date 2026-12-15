import { join } from "node:path";
import { CodexSource, type CodexHome } from "./codex/source";
import { Importer, type ImportHost } from "./importer";

export { Importer, importedTurnId, type ImportHost } from "./importer";
export { CodexSource, type CodexHome } from "./codex/source";
export type { ImportSource } from "./source";

/** What the core is given: where the importer keeps its files, and Codex's homes with their accounts. */
export interface ImportOptions {
  root: string;
  homes(): CodexHome[];
}

/** The importer with today's sources: Codex only (docs/import.md, «Altre sorgenti»). */
export function createImporter(options: ImportOptions, host: ImportHost) {
  return new Importer(host, [new CodexSource({ homes: () => options.homes(), scratch: join(options.root, "tmp") })], options.root);
}

/**
 * The native sessions Cadrega's own chats ran (from the turns Usage attributes):
 * a Codex thread that is one of them is a Cadrega chat already.
 */
export function boundSessions(attribution: { turns: { conversationId: string; session: string | null }[] }) {
  const map = new Map<string, string>();
  for (const turn of attribution.turns) if (turn.session) map.set(turn.session, turn.conversationId);
  return map;
}
