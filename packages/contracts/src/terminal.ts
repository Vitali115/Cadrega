import { z } from "zod";

export const terminalCommands = [
  z.object({
    method: z.literal("environment.list"),
    conversationId: z.string(),
  }),
  z.object({
    method: z.literal("environment.stop"),
    conversationId: z.string(),
    id: z.string().max(100),
  }),
  z.object({
    method: z.literal("terminal.open"),
    conversationId: z.string(),
    command: z.string().trim().min(1).max(16000).optional(),
    title: z.string().trim().max(100).optional(),
    cols: z.number().int().min(20).max(400).default(80),
    rows: z.number().int().min(5).max(200).default(24),
  }),
  z.object({
    method: z.literal("terminal.read"),
    conversationId: z.string(),
    id: z.string().uuid(),
    offset: z.number().int().nonnegative().default(0),
    /** Only the last characters, whatever the offset: a glance, not a stream. */
    tail: z.number().int().min(1).max(16384).optional(),
  }),
  z.object({
    method: z.literal("terminal.write"),
    conversationId: z.string(),
    id: z.string().uuid(),
    data: z.string().max(65536),
  }),
  z.object({
    method: z.literal("terminal.resize"),
    conversationId: z.string(),
    id: z.string().uuid(),
    cols: z.number().int().min(20).max(400),
    rows: z.number().int().min(5).max(200),
  }),
  z.object({
    method: z.literal("terminal.clear"),
    conversationId: z.string(),
    id: z.string().uuid(),
  }),
  z.object({
    method: z.literal("terminal.remove"),
    conversationId: z.string(),
    id: z.string().uuid(),
  }),
] as const;

export interface EnvironmentResource {
  id: string;
  conversationId: string;
  terminalId?: string;
  kind: "terminal" | "server";
  source: "user" | "agent";
  title: string;
  command?: string;
  cwd?: string;
  pid: number;
  status: "running" | "stopping" | "exited";
  startedAt: number;
  exitCode?: number;
  ports: number[];
  /**
   * Delivery 3, the chat's servers as first-class rows (on this Mac and on another Computer's page
   * alike): who started it, said plainly (a terminal of the chat, or one of its agents: its process
   * carries the chat's mark `CADREGA_PROCESS_OWNER` either way), and each port it listens on with
   * since when it was seen listening (ms). Read from what the processes hold; no port is ever
   * connected to, none forwarded to another Computer. An older Computer sends neither.
   */
  startedBy?: "terminal" | "agent";
  listening?: Array<{ port: number; since: number }>;
  /**
   * What it costs now, the command and everything it started (packages/terminal/src/usage.ts):
   * resident memory in MB, CPU in percent of one core, and `heavy` past 4 GB or a CPU above 80 %
   * for a minute: the row says so in amber. Nothing is ever stopped for it.
   */
  usage?: { memoryMb: number; cpu: number; heavy?: "memory" | "cpu" };
}
export interface EnvironmentSnapshot {
  resources: EnvironmentResource[];
  /** Discovery failures must never look like an empty environment. */
  discoveryError?: string;
}
export interface TerminalOutput {
  data: string;
  offset: number;
  reset: boolean;
  dropped: number;
  status: EnvironmentResource["status"];
  /** With a tail read: the terminal's size, to draw the tail as it was drawn. */
  cols?: number;
  rows?: number;
}
