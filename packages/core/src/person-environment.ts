// Imported first by server.ts: the person's environment, given by the shell as one value
// (apps/shell/src/env.rs), is taken out of the core's own environment before anything else runs
// or starts, and held for the person's processes only (packages/shared/src/person-environment.ts).
import { isBootstrap } from "../../shared/src/bootstrap-env";
import { holdPersonEnvironment, takePersonEnvironment } from "../../shared/src/person-environment";

takePersonEnvironment(process.env);

const coreControls = new Set(["CADREGA_DATA_DIR", "CADREGA_PORT", "CADREGA_CORE_RESIDENT", "CADREGA_TEST_WIRE", "CADREGA_RELAY_URL"]);

/** Keep the user's tool settings in the held environment and CLI controls in the core's. */
export function prepareHeadlessEnvironment(env: NodeJS.ProcessEnv) {
  const person: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !coreControls.has(key)) person[key] = value;
    if (isBootstrap(key) || key.startsWith("LD_")) delete env[key];
  }
  holdPersonEnvironment(person);
  env.PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
}
