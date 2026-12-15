import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CanvasStore } from "./canvas";
import { runCanvasTool } from "./canvas-mcp";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "canvas-context-"));
  roots.push(root);
  const store = new CanvasStore(root);
  const a = await store.create({ title: "Collaboration" });
  await runCanvasTool(store, "canvas_board_put", {
    artifactId: a.id,
    id: "original.html",
    html: "<h1>Original</h1>",
  });
  return { store, id: a.id, version: store.version((await store.get(a.id))!) };
}
it("pins tokens and feedback to content, detects stale edits and makes variants independent", async () => {
  const { store, id, version } = await setup();
  const target = { kind: "board", id: "original.html" };
  const assigned: any = await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    baseVersion: version,
    patch: {
      tokenSets: [{ id: "brand", values: { accent: "red", space: 8 } }],
      assignments: [{ target, value: { owner: "agent-a", tokenSet: "brand" } }],
      feedback: [
        {
          id: "review-1",
          value: {
            target,
            text: "Make the heading larger",
            observedVersion: version,
          },
        },
      ],
    },
  });
  let context: any = await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    target,
  });
  expect(context.assignments["board:original.html"].tokenStale).toBe(false);
  expect(context.feedback["review-1"].stale).toBe(false);
  await expect(
    runCanvasTool(store, "canvas_context", {
      artifactId: id,
      baseVersion: version,
      patch: { assignments: [{ target, value: { owner: "agent-b" } }] },
    }),
  ).rejects.toThrow("VERSION_CONFLICT");
  const variantArgs = {
    artifactId: id,
    boardId: "original.html",
    id: "alternative.html",
    baseVersion: assigned.version,
    requestId: "variant-1",
    owner: "agent-b",
  };
  const variant: any = await runCanvasTool(
    store,
    "canvas_variant",
    variantArgs,
  );
  expect(
    ((await runCanvasTool(store, "canvas_variant", variantArgs)) as any)
      .replayed,
  ).toBe(true);
  const a = (await store.get(id))!;
  expect(a.assets["alternative.html"]!.sha256).toBe(
    a.assets["original.html"]!.sha256,
  );
  expect(
    a.config.coordination!.assignments["board:alternative.html"]!.variantOf,
  ).toEqual(target);
  await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    baseVersion: variant.version,
    patch: { tokenSets: [{ id: "brand", values: { accent: "blue" } }] },
  });
  context = await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    target,
  });
  expect(context.assignments["board:original.html"].tokenStale).toBe(true);
  expect(context.feedback["review-1"].stale).toBe(false);
  const merged: any = await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    baseVersion: context.version,
    patch: {
      assignments: [
        { target, value: { brief: "Preserve this brief" }, merge: true },
      ],
    },
  });
  context = await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    target,
  });
  expect(context.assignments["board:original.html"]).toMatchObject({
    owner: "agent-a",
    brief: "Preserve this brief",
    tokenStale: true,
  });
  await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    baseVersion: merged.version,
    patch: {
      assignments: [{ target, value: {}, merge: true, rebaseToken: true }],
      feedbackStatuses: [{ id: "review-1", status: "resolved" }],
    },
  });
  context = await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    target,
  });
  expect(context.assignments["board:original.html"]).toMatchObject({
    owner: "agent-a",
    brief: "Preserve this brief",
    tokenStale: false,
  });
  expect(context.feedback["review-1"]).toMatchObject({
    status: "resolved",
    stale: false,
    observedVersion: version,
  });
  await runCanvasTool(store, "canvas_board_put", {
    artifactId: id,
    id: "alternative.html",
    html: "<h1>Different</h1>",
  });
  expect((await store.readAsset(id, "original.html")).toString()).toBe(
    "<h1>Original</h1>",
  );
  await runCanvasTool(store, "canvas_board_put", {
    artifactId: id,
    id: "original.html",
    html: "<h1>Changed</h1>",
  });
  context = await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    target,
  });
  expect(context.feedback["review-1"].stale).toBe(true);
  await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    baseVersion: context.version,
    patch: {
      assignments: [
        { target, value: {}, merge: true, clearFields: ["owner", "tokenSet"] },
      ],
    },
  });
  context = await runCanvasTool(store, "canvas_context", {
    artifactId: id,
    target,
  });
  expect(context.assignments["board:original.html"].owner).toBeUndefined();
  expect(context.assignments["board:original.html"].tokenHash).toBeUndefined();
  expect(context.assignments["board:original.html"].brief).toBe(
    "Preserve this brief",
  );
});
it("rolls back invalid target metadata and refuses overwrite of existing variants", async () => {
  const { store, id, version } = await setup();
  await expect(
    runCanvasTool(store, "canvas_context", {
      artifactId: id,
      baseVersion: version,
      patch: {
        tokenSets: [{ id: "brand", values: { accent: "red" } }],
        assignments: [
          { target: { kind: "board", id: "missing" }, value: { owner: "a" } },
        ],
      },
    }),
  ).rejects.toThrow("TARGET_NOT_FOUND");
  expect((await store.get(id))!.config.coordination).toBeUndefined();
  await expect(
    runCanvasTool(store, "canvas_variant", {
      artifactId: id,
      boardId: "original.html",
      id: "original.html",
      baseVersion: version,
    }),
  ).rejects.toThrow("already exists");
  expect(store.version((await store.get(id))!)).toBe(version);
});
