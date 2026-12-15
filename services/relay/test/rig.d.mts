export interface Seen {
  requests: Array<{ method: string; url: string; headers: Record<string, string | string[] | undefined> }>;
  frames: Array<{ way: "to-relay" | "to-client"; binary: boolean; data: Buffer | string }>;
  tampered: number;
  /** Who closed each socket, when (ms from the start), with what code. */
  closes: Array<{ at: number; url: string; by: "client" | "relay"; code: number; reason: string }>;
}
export function startRelayWatch(options: { upstream: string; tamper?: { keyPem: string; certPem: string } }): Promise<{ url: string; seen: Seen; everything(): Buffer; close(): Promise<void> }>;
