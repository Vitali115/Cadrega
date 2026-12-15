import { MspError } from "@muse-code/sdk";
import { resolve } from "node:path";
import type { ForkProviderSeed } from "@cadrega/contracts";
import { metaControl, metaHost } from "./meta-protocol";

/** MSP only forks within the source workspace; it has no relocation override. */
export async function forkMeta(
  seed: ForkProviderSeed,
  cwd: string,
): Promise<string> {
  if (seed.checkpoint.kind !== "meta-turn")
    throw new Error("Wrong Meta Code checkpoint kind");
  if (resolve(cwd) !== resolve(seed.sourceWorkspace))
    throw new Error(
      "Meta Code cannot relocate a native fork to another workspace. Choose the current workspace.",
    );
  const host = await metaHost(cwd);
  try {
    const result = await metaControl(
      host.connection.command("session/fork", {
        sessionId: seed.sourceSessionId,
        cutPoint: { lastTurnId: seed.checkpoint.id },
        excludeItems: true,
      }),
      "session/fork",
    );
    const session = result.session as {
      sessionId?: string;
      workspaceRoot?: string;
      forkedFrom?: { sessionId?: string; cutExplicit?: boolean };
    };
    if (
      !session?.sessionId ||
      session.sessionId === seed.sourceSessionId ||
      resolve(session.workspaceRoot ?? "") !== resolve(cwd) ||
      session.forkedFrom?.sessionId !== seed.sourceSessionId ||
      !session.forkedFrom?.cutExplicit
    )
      throw new Error(
        "Meta Code did not confirm the exact historical fork boundary",
      );
    let cursor: string | undefined;
    let lastTurn: string | undefined;
    for (let pageNo = 0; pageNo < 100; pageNo++) {
      const page = await metaControl(
        host.connection.request("view/page", {
          sessionId: session.sessionId,
          limit: 200,
          ...(cursor ? { cursor } : {}),
        }),
        "view/page",
      );
      for (const event of page.events as {
        method: string;
        params: { turnId?: string };
      }[])
        if (event.method === "turn/completed") lastTurn = event.params.turnId;
      if (!page.nextCursor) {
        if (lastTurn !== seed.checkpoint.id)
          throw new Error(
            "Meta Code fork did not preserve the selected completed turn",
          );
        return session.sessionId;
      }
      if (page.nextCursor === cursor)
        throw new Error("Meta Code fork history stalled");
      cursor = page.nextCursor as string;
    }
    throw new Error("Meta Code fork exceeded the history verification budget");
  } catch (error) {
    if (error instanceof MspError && error.kind === "forkBoundaryInvalid")
      throw new Error(
        "Meta Code rejected this historical checkpoint. No newer context was copied. Muse 1.4.0 supports the latest completed turn; choose that turn or update the CLI.",
      );
    throw error;
  } finally {
    await host.close();
  }
}
