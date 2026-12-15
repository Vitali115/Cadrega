
/** Physical addresses travel beside the private SQLite reply. They never enter a
 * persisted payload, a conversation map key, or the public turn/page result. */
const sources = new WeakMap<object, unknown>();
export function withRowSource<T>(row: T, key: unknown): T {
  if (typeof row === "object" && row !== null) sources.set(row, key);
  return row;
}
export function rowSource(row: unknown, fallback?: unknown): unknown {
  if (typeof row !== "object" || row === null) return fallback;
  if (sources.has(row)) return sources.get(row);
  return fallback;
}

function rowsOf(result: unknown): unknown[] {
  if (Array.isArray(result)) return result;
  const page = result as { conversations?: unknown[] } | null;
  return page?.conversations ?? [];
}
const positions = new WeakMap<unknown[],unknown[]>();
export function indexedRows<T>(rows:T[], keys:unknown[]) {
  positions.set(rows,keys);
  return rows;
}
export function keyAt(rows:unknown[], index:number) {
  const keys=positions.get(rows);
  return keys ? keys[index] : rowSource(rows[index]);
}
export function replySources(result:unknown) {
  const rows = rowsOf(result);
  return positions.get(rows) ?? rows.map(row => rowSource(row));
}
export function restoreSources(result:unknown, keys:unknown[]) {
  const rows = rowsOf(result);
  indexedRows(rows,keys);
  rows.forEach((row,i) => withRowSource(row,keys[i]));
}
