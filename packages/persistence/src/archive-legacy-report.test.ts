import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { Conversation } from "@cadrega/contracts";
import { Database } from "./database";

it("accepts the persisted empty IDs used for stopped, unstarted Orchestra turns", async () => {
  const root = await mkdtemp(join(tmpdir(), "coda-legacy-report-"));
  const file = join(root, "fixture.sqlite");
  const child: Conversation = {
    id: "child",
    title: "Task",
    cwd: root,
    provider: "demo",
    model: "",
    runId: null,
    state: "idle",
    updatedAt: 5,
    orchestra: {
      parent: "parent",
      root: "parent",
      context: "prompt",
      depth: 1,
      key: "task",
      report: {
        runId: "",
        turnId: "",
        status: "interrupted",
        startedAt: 4,
        at: 5,
        unstarted: true,
        reason: "starter",
      },
    },
  };
  let db = new Database(file);
  try {
    db.append([{ type: "conversation", conversation: child }]);
    db.close();
    db = new Database(file);
    expect(() => db.recover()).not.toThrow();
    expect(db.inventoryPage()).toEqual([
      expect.objectContaining({ orchestra: child.orchestra }),
    ]);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
