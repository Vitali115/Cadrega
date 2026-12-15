/**
 * The cadrega_orchestra tools, named once for every provider that pre-approves
 * them (docs/orchestra.md). The core's tool table (core/src/orchestra-mcp.ts)
 * must declare exactly these: providers cannot import from the core.
 */
export const ORCHESTRA_SERVER = "cadrega_orchestra";
export const ORCHESTRA_TOOLS = [
  "orchestra_catalog",
  "orchestra_start",
  "orchestra_send",
  "orchestra_wait",
  "orchestra_list",
  "orchestra_stop",
  "orchestra_score",
  "orchestra_answer",
  "orchestra_note",
  "orchestra_set",
] as const;
export type OrchestraTool = (typeof ORCHESTRA_TOOLS)[number];
