import { personEnvironment } from "../../shared/src/person-environment";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { ForkProviderSeed } from "@cadrega/contracts";
import type { JsonRpcProcess } from "./json-rpc";
import {
  array,
  grokProcess,
  grokResult,
  initializeGrok,
  number,
  record,
  string,
} from "./grok-protocol";

/** Hash bounded pages of the native transcript, keeping the selected prompt inclusive. */
async function prefix(
  rpc: JsonRpcProcess,
  sessionId: string,
  cwd: string,
  cut: number,
) {
  const hash = createHash("sha256");
  let offset = 0,
    max = -1,
    count = 0;
  for (;;) {
    const page = grokResult(
      await rpc.request("_x.ai/session/updates", {
        sessionId,
        cwd,
        offset,
        limit: 100,
      }),
    );
    const updates = array(page.updates);
    if (page.hasMore && !updates.length)
      throw new Error("Grok returned an empty transcript page");
    for (const row of updates) {
      const update = record(row.params?.update);
      const index = number(update._meta?.promptIndex);
      if (index !== null) max = Math.max(max, index);
      if (max > cut) return { digest: hash.digest("hex"), max: cut, count };
      // Session identity and transport event IDs are reminted by native forks.
      // The actual update payload (including text, tools and images) must match.
      hash.update(JSON.stringify(update));
      ++count;
    }
    offset += updates.length;
    if (!page.hasMore) return { digest: hash.digest("hex"), max, count };
    if (offset > 1_000_000)
      throw new Error("Grok transcript exceeds the fork verification limit");
  }
}

export async function forkGrok(seed: ForkProviderSeed, cwd: string) {
  if (
    seed.checkpoint.kind !== "grok-prompt" ||
    !/^(0|[1-9]\d*)$/.test(seed.checkpoint.id)
  )
    throw new Error("Wrong Grok checkpoint kind or index");
  const cut = Number(seed.checkpoint.id);
  if (!Number.isSafeInteger(cut)) throw new Error("Invalid Grok prompt index");
  const rpc = grokProcess(cwd, personEnvironment());
  try {
    await initializeGrok(rpc, personEnvironment());
    const source = await prefix(
      rpc,
      seed.sourceSessionId,
      seed.sourceWorkspace,
      cut,
    );
    if (source.max !== cut || !source.count)
      throw new Error(
        "Grok checkpoint no longer exists in the native transcript",
      );
    const fork = grokResult(
      await rpc.request(
        "_x.ai/session/fork",
        {
          sourceSessionId: seed.sourceSessionId,
          sourceCwd: seed.sourceWorkspace,
          newCwd: cwd,
          targetPromptIndex: cut,
          sessionKind: "worktree",
          sourceWorkspaceDir: seed.sourceWorkspace,
        },
        60000,
      ),
    );
    const id = string(fork.newSessionId);
    if (
      !id ||
      id === seed.sourceSessionId ||
      fork.parentSessionId !== seed.sourceSessionId ||
      resolve(fork.newCwd ?? "") !== resolve(cwd)
    )
      throw new Error(
        "Grok did not acknowledge an independent fork in the selected workspace",
      );
    const target = await prefix(rpc, id, cwd, Number.MAX_SAFE_INTEGER);
    if (
      target.max !== cut ||
      target.count !== source.count ||
      target.digest !== source.digest
    )
      throw new Error(
        "Grok fork did not preserve exactly the selected transcript prefix",
      );
    return id;
  } finally {
    await rpc.dispose();
  }
}
