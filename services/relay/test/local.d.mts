export function freePort(): Promise<number>;
export interface LocalWorker {
  url: string;
  port: number;
  pid: number;
  kill(): Promise<void>;
  close(): Promise<void>;
}
/** `module`: the Worker's built module; by default the one already in `home`, else one built now from the sources. */
export const relayDependenciesInstalled: boolean;
export function startLocalWorker(options: { persistTo: string; home: string; port?: number; log?: string; module?: string }): Promise<LocalWorker>;
/** What the Worker's Durable Objects keep, read from their local SQLite files. */
export function keptBy(persistTo: string): Array<{ file: string; kv: Record<string, string>; alarm: number | null; tables: string[] }>;
