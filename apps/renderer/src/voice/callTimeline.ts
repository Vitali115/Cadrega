/**
 * A call's card among a Bot's messages (Voce & Chiamate 3.5). A Bot's chat shows a
 * projection of its journal (packages/client `botItems`: what the person wrote, what the
 * Bot answered); a finished call is neither, and belongs there all the same, where it
 * happened. Kept in the journal's order.
 */
export function withCallCards<T extends { id: string; call?: unknown; agent?: unknown; parentItemId?: unknown }>(all: readonly T[], shown: T[]): T[] {
  if (!all.some((item) => item.call)) return shown;
  const keep = new Set(shown.map((item) => item.id));
  return all.filter((item) => keep.has(item.id) || (!!item.call && !item.agent && !item.parentItemId));
}
