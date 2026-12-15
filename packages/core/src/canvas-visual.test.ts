import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { CanvasStore } from "./canvas";
import { runCanvasTool, serveCanvasMcp } from "./canvas-mcp";
import type { CanvasArtifactDetail } from "../../contracts/src/canvas";
import type { CanvasVisualResult } from "../../contracts/src/canvas-tools";
const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "canvas-visual-"));
  roots.push(root);
  const store = new CanvasStore(root);
  const a = await store.create({ title: "Visual" });
  await runCanvasTool(store, "canvas_note_put", {
    artifactId: a.id,
    id: "n",
    x: 90,
    y: 120,
    text: "Measured",
  });
  return { store, a: (await store.get(a.id))! };
}
function result(a: CanvasArtifactDetail): CanvasVisualResult {
  return {
    revision: a.revision,
    version: `${a.revision}:${a.assetRevision}`,
    page: a.config.pages[0]!.id,
    viewport: { width: 800, height: 600 },
    elements: [{ kind: "note", id: "n", x: 90, y: 120, w: 240, h: 100 }],
    overlaps: [],
    diagnostics: { errors: [], fonts: [], overflow: false },
    sourceHashes: {},
    passed: true,
  };
}
it("marks observations stale and refuses layout derived from an obsolete snapshot", async () => {
  const { store, a } = await setup();
  const visual = async (snapshot: CanvasArtifactDetail) => {
    await runCanvasTool(store, "canvas_rename", {
      artifactId: a.id,
      title: "Concurrent edit",
    });
    return result(snapshot);
  };
  const report: any = await runCanvasTool(
    store,
    "canvas_inspect",
    { artifactId: a.id },
    visual,
  );
  expect(report.stale).toBe(true);
  await expect(
    runCanvasTool(
      store,
      "canvas_layout",
      { artifactId: a.id, page: a.config.pages[0]!.id },
      visual,
    ),
  ).rejects.toThrow("VERSION_CONFLICT");
  expect((await store.get(a.id))!.config.notes.n!.x).toBe(90);
  await expect(
    runCanvasTool(store, "canvas_render", { artifactId: a.id }),
  ).rejects.toThrow("RENDERER_UNAVAILABLE");
});
it("revoking the MCP run aborts an in-flight visual job", async () => {
  const { store, a } = await setup();
  let started!: () => void;
  const running = new Promise<void>((r) => (started = r));
  let aborted = false;
  const server = await serveCanvasMcp(
    store,
    async (_a, _o, signal) =>
      new Promise((_resolve, reject) => {
        started();
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(Error("Canvas render cancelled"));
          },
          { once: true },
        );
      }),
  );
  const run = server.issue();
  const client = new Client({ name: "visual-cancel", version: "1" });
  try {
    await client.connect(
      new StreamableHTTPClientTransport(new URL(run.access.url), {
        requestInit: {
          headers: { Authorization: `Bearer ${run.access.token}` },
        },
      }),
    );
    const pending = client.callTool({
      name: "canvas_render",
      arguments: { artifactId: a.id },
    });
    await running;
    run.revoke();
    const response = await pending;
    expect(aborted).toBe(true);
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.content)).toContain("cancelled");
  } finally {
    await client.close();
    await server.close();
  }
});
it("checks a snapshot at multiple sizes with bounded workers, explicit scroll policy and no images", async () => {
  const { store, a } = await setup();
  await runCanvasTool(store, "canvas_board_put", {
    artifactId: a.id,
    id: "b.html",
    html: "<h1>Board</h1>",
  });
  let active = 0,
    peak = 0;
  const visual = async (snapshot: CanvasArtifactDetail) => {
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return {
      ...result(snapshot),
      passed: false,
      image: "must not leak",
      diagnostics: {
        errors: [],
        fonts: [],
        overflow: true,
        overflowX: false,
        overflowY: true,
      },
    };
  };
  const input = {
    artifactId: a.id,
    boardIds: ["b.html"],
    viewports: [
      { width: 1280, height: 900 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
    ],
  };
  const check: any = await runCanvasTool(store, "canvas_check", input, visual);
  expect(check).toMatchObject({ passed: true, stale: false });
  expect(peak).toBe(2);
  expect(check.cases).toHaveLength(3);
  expect(check.cases[0].result).not.toHaveProperty("passed");
  expect(check.cases[0].result.strictLayoutPassed).toBe(false);
  expect(JSON.stringify(check)).not.toContain("must not leak");
  expect(check.cases.every((c: any) => c.warnings.length === 1)).toBe(true);
  expect(
    (
      (await runCanvasTool(
        store,
        "canvas_check",
        { ...input, allowVerticalScroll: false },
        visual,
      )) as any
    ).passed,
  ).toBe(false);
  const stale: any = await runCanvasTool(
    store,
    "canvas_check",
    input,
    async (snapshot) => {
      await runCanvasTool(store, "canvas_rename", {
        artifactId: a.id,
        title: "Changed",
      });
      return result(snapshot);
    },
  );
  // Renaming the artifact doesn't invalidate observations of this board's HTML.
  expect(stale).toMatchObject({
    passed: true,
    stale: false,
    staleBoardIds: [],
  });
  expect(stale.currentVersion).not.toBe(stale.version);
  let changed = false;
  const sourceChanged: any = await runCanvasTool(
    store,
    "canvas_check",
    input,
    async (snapshot) => {
      if (!changed) {
        changed = true;
        await runCanvasTool(store, "canvas_board_put", {
          artifactId: a.id,
          id: "b.html",
          html: "<h1>New source</h1>",
        });
      }
      return result(snapshot);
    },
  );
  expect(sourceChanged).toMatchObject({
    passed: false,
    stale: true,
    staleBoardIds: ["b.html"],
  });
});

it("keeps evidence for a board valid during another writer's note edit, but detects board deletion", async () => {
  const { store, a } = await setup();
  await runCanvasTool(store, "canvas_board_put", {
    artifactId: a.id,
    id: "b.html",
    html: "Board",
  });
  const inspect: any = await runCanvasTool(
    store,
    "canvas_inspect",
    { artifactId: a.id, boardId: "b.html" },
    async (snapshot) => {
      await runCanvasTool(store, "canvas_note_put", {
        artifactId: a.id,
        id: "n",
        text: "Other writer",
      });
      return result(snapshot);
    },
  );
  expect(inspect.stale).toBe(false);
  const deleted: any = await runCanvasTool(
    store,
    "canvas_inspect",
    { artifactId: a.id, boardId: "b.html" },
    async (snapshot) => {
      await runCanvasTool(store, "canvas_remove", {
        artifactId: a.id,
        kind: "board",
        id: "b.html",
      });
      return result(snapshot);
    },
  );
  expect(deleted.stale).toBe(true);
});
