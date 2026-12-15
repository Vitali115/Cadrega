import { realpath } from "node:fs/promises";
import type { ForkProviderSeed } from "@cadrega/contracts";
import { personEnvironment } from "../../shared/src/person-environment";
import { OpenCodeClient } from "./opencode-client";
import { findOpencodeBinary, OpenCodeServer } from "./opencode-runtime";
import { OPENCODE_MISSING } from "./opencode-session";

/**
 * A native fork of an OpenCode session at a turn's end (`opencode-message`: the turn's last assistant
 * message), on a short-lived server of the source's workspace: no model request, the source untouched.
 * OpenCode's fork boundary is exclusive (the first message NOT kept): the message after the checkpoint,
 * or none when the checkpoint is the session's last. The copy is checked message by message.
 */
export async function forkOpencode(seed: ForkProviderSeed, _cwd: string, env: NodeJS.ProcessEnv = personEnvironment()): Promise<string> {
  if (seed.checkpoint.kind !== "opencode-message" || !/^msg_[A-Za-z0-9]{6,64}$/.test(seed.checkpoint.id))
    throw new Error("Wrong OpenCode checkpoint kind");
  const binary = await findOpencodeBinary(env);
  if (!binary) throw new Error(OPENCODE_MISSING);
  const directory = await realpath(seed.sourceWorkspace);
  const server = await OpenCodeServer.start({ binary, cwd: directory, env });
  try {
    const client = new OpenCodeClient({ baseUrl: server.url, password: server.password, directory });
    const source = await client.messages(seed.sourceSessionId);
    const index = source.findIndex((entry) => entry?.info?.id === seed.checkpoint.id);
    if (index < 0 || source[index]?.info?.role !== "assistant")
      throw new Error("OpenCode checkpoint no longer exists in the source session");
    const boundary: string | undefined = source[index + 1]?.info?.id;
    const status = await client.sessionStatus();
    if (status?.[seed.sourceSessionId] && status[seed.sourceSessionId]!.type !== "idle")
      throw new Error("The OpenCode session is still working: fork it once its turn has ended");
    const fork = await client.fork(seed.sourceSessionId, boundary);
    if (typeof fork?.id !== "string" || !fork.id || fork.id === seed.sourceSessionId)
      throw new Error("OpenCode did not create an independent session");
    const copied = await client.messages(fork.id);
    const kept = source.slice(0, index + 1);
    if (copied.length !== kept.length || copied.some((entry, i) => entry?.info?.role !== kept[i]?.info?.role))
      throw new Error("OpenCode fork did not preserve exactly the selected messages");
    return fork.id;
  } finally {
    await server.close();
  }
}
