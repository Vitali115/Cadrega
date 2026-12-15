/**
 * The cadrega_computers tools (delivery 4, work entrusted to another Computer), named once for
 * every provider that pre-approves them, as Orchestra's are (orchestra-tools.ts). The list is the
 * contracts' `COMPUTERS_TOOLS` written out here on purpose: a tool added there is pre-approved only
 * once it is added here too, and a test (core/src/computers-mcp.test.ts) says the two are equal.
 */
export const COMPUTERS_SERVER = "cadrega_computers";
export const COMPUTERS_TOOLS = [
  "computers_list",
  "job_start",
  "job_list",
  "job_send",
  "job_stop",
  "job_wait",
] as const;
export type ComputersTool = (typeof COMPUTERS_TOOLS)[number];
