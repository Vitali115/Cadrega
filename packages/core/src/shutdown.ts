/**
 * The core's two deadlines at its end, in one place (GPT-6.2 Astra's R13): the core gives itself
 * CORE_SHUTDOWN_MS to close (server.ts, then it exits whatever is left), and a child of the core
 * (the Connect host, a rotation of its room: connect-host.ts) that has not ended by itself within
 * CHILD_STOP_MS of being told is ended through the handle the core holds. The second comes well
 * before the first, so a child is never left to outlive the core's own deadline, and what the core
 * closes after its children still has its time.
 */
export const CORE_SHUTDOWN_MS = 7000;
export const CHILD_STOP_MS = 3000;
if (!(CHILD_STOP_MS < CORE_SHUTDOWN_MS - 2000)) throw new Error("a child's forced end must come well before the core's own deadline");
