import { z } from "zod";
import type { Session, Turn } from "./index";

export const contextCategories = [
  ["systemPrompt", "System prompt", "#999999"],
  ["toolDefinitions", "Tool definitions", "#9583ed"],
  ["rules", "Rules", "#39a269"],
  ["skills", "Skills", "#f2b763"],
  ["mcp", "MCP & dynamic tools", "#ad8ba6"],
  ["subagents", "Subagent definitions", "#78ace4"],
  ["conversation", "Conversation", "#d77b74"],
] as const;
export type ContextCategory = (typeof contextCategories)[number][0];
const tokens = z.number().finite().nonnegative().max(1e12);
export const contextObservationSchema = z
  .object({
    status: z.enum(["observed", "invalidated"]),
    source: z.enum(["provider", "estimated", "unknown"]),
    method: z.enum([
      "codex-last-request",
      "claude-context-usage",
      "grok-context-usage",
      "meta-context-usage",
      "antigravity-context-usage",
      "opencode-context-usage",
      "mistral-context-usage",
      "compaction",
    ]),
    measuredAt: z.number().int().nonnegative(),
    model: z.string().max(160).nullable(),
    nativeSessionId: z.string().min(1).max(300),
    nativeTurnId: z.string().max(300).optional(),
    used: tokens.nullable(),
    capacity: tokens.positive().nullable(),
    effectiveLimit: tokens.positive().nullable(),
    autoCompactThreshold: tokens.positive().nullable(),
    autoCompactEnabled: z.boolean().nullable(),
    categories: z.partialRecord(
      z.enum(contextCategories.map(([key]) => key)),
      tokens,
    ),
  })
  .refine(
    (o) =>
      o.status !== "invalidated" ||
      (o.used === null && !Object.keys(o.categories).length),
  );
export type ContextObservation = z.infer<typeof contextObservationSchema>;
export interface ContextSnapshot extends ContextObservation {
  /** The selected alias is usable only because this exact turn confirmed it. */
  selectedModel: string;
  turnId: string;
  runId: string;
  sessionBindingId: string;
  sessionGeneration: number;
  seq: number;
}
export interface ContextView {
  sessions: { session: Session; snapshot: ContextSnapshot | null }[];
  activeTurn: Turn | null;
  /** Snapshot watermark prevents delayed SSE from undoing a page load. */
  seq: number;
}
