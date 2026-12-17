import { afterEach, expect, it } from "vitest";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, Event, Item } from "@cadrega/contracts";
import { Database } from "../../persistence/src/database";
import { AttachmentStore } from "../../core/src/attachments";
import { TurnEmitter, type MediaSink } from "./types";
import { ClaudeNormalizer } from "./claude-normalizer";
import { CodexNormalizer } from "./codex-normalizer";
import { GrokNormalizer } from "./grok-normalizer";
import { imageName, splitImages } from "./media";
import { png } from "./demo";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});
const photo = png(120, 80, (x, y) => [x * 2, y * 3, 90]);
const b64 = photo.toString("base64");

async function harness(
  provider: "codex" | "claude" | "grok",
  sink: "store" | "none" = "store",
) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-media-"));
  const db = new Database(":memory:"),
    store = new AttachmentStore(join(root, "attachments")),
    events: Event[] = [];
  const conversation: Conversation = {
    id: "c",
    title: "Media",
    cwd: root,
    provider,
    model: "",
    state: "running",
    runId: "r",
    updatedAt: 1,
  };
  db.append([{ type: "conversation", conversation }]);
  const emit = new TurnEmitter({
    conversationId: "c",
    runId: "r",
    turnId: "t",
    provider,
    cwd: root,
    model: "",
    text: "",
    instruction: "",
    session: null,
    signal: new AbortController().signal,
    env: {},
    approve: async () => ({ allow: false }),
    ...(sink === "store" ? { media: store as MediaSink } : {}),
    emit: (e) => {
      events.push(e);
      db.append([e]);
    },
  });
  cleanup.push(async () => {
    await emit.flushMedia();
    // Let the files still on their way land before the folder goes.
    const ids = db
      .page("c")
      .items.flatMap((i) => i.media?.map((m) => m.id) ?? []);
    await store.resolve(ids).catch(() => {});
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const item = (title?: string): Item =>
    db
      .page("c")
      .items.find((i) => i.kind === "tool" && (!title || i.title === title))!;
  return { root, db, store, emit, events, item };
}

it("reuses just the viewed image explicitly embedded in the final answer, across archive rebuilds", async () => {
  const h = await harness("codex");
  const codex = new CodexNormalizer(h.emit);
  codex.setRoot("root");
  const done = (item: Record<string, unknown>) =>
    codex.accept({ method: "item/completed", params: { threadId: "root", turnId: "turn", item } });
  const path = join(h.root, "icon.png");
  await writeFile(path, photo);
  done({ id: "v", type: "imageView", path });
  done({ id: "c", type: "agentMessage", phase: "commentary", text: "![Work](icon.png)" });
  done({ id: "a", type: "agentMessage", phase: "final_answer", text: `![App](${path}) [file](other.png) ![Other](elsewhere/icon.png)` });
  await h.emit.flushMedia();
  const view = h.item("View image").media![0];
  const replies = () => h.db.page("c").items.filter((i) => i.kind === "assistant").map((i) => i.media);
  expect(replies()).toEqual([undefined, [{ ...view, src: path }]]);
  expect(h.db.media("c")).toHaveLength(1);
  h.db.rebuild();
  expect(replies()).toEqual([undefined, [{ ...view, src: path }]]);
});

it("keeps a local reply reference by path or file URI, never following links or reading code examples", async () => {
  const h = await harness("claude");
  const other = await harness("claude");
  const outside = join(other.root, "elsewhere.png");
  await writeFile(outside, photo);
  await symlink(outside, join(h.root, "alias.png"));
  await symlink(other.root, join(h.root, "links"));
  await writeFile(join(h.root, "bad.png"), "plain text");
  await writeFile(join(h.root, "a b.png"), photo);
  const uri = `file://${h.root}/a%20b.png`;
  const text = [
    `![Logo](${uri}) ![Second][img]`,
    "[img]: ./a%20b.png",
    `![x](${outside}) ![x](alias.png) ![x](links/elsewhere.png) ![x](bad.png) ![x](https://a.org/test.png)`,
    "![x](data:image/png;base64,abc) ![x](file://host/a.png) ![x](%2e%2e/a.png)",
    "`![example](a%20b.png)`",
    "~~~text\n![example](a%20b.png)\n~~~",
  ].join("\n\n");
  h.emit.start("a", "assistant", "Claude", "Draft");
  h.emit.complete("a");
  h.emit.final("a", text); // Claude can correct the streamed text after closing it.
  await h.emit.flushMedia();
  await h.emit.flushMedia();
  const item = h.db.page("c").items.find((i) => i.kind === "assistant")!;
  expect(item.media?.map((m) => m.src)).toEqual([uri, "./a%20b.png"]);
  expect(item.media![0].id).toBe(item.media![1].id);
  const [file] = await h.store.resolve([item.media![0].id]);
  expect(await readFile(file.path)).toEqual(photo);
  expect(JSON.stringify(h.events)).not.toContain(b64.slice(0, 100));
});

it("shows a Claude Read of a picture on its activity, kept beside the attachments", async () => {
  const h = await harness("claude");
  const claude = new ClaudeNormalizer(h.emit);
  const path = join(h.root, "evidence", "topdown-walk.png");
  claude.accept({
    type: "assistant",
    message: {
      id: "m",
      content: [
        {
          type: "tool_use",
          id: "read",
          name: "Read",
          input: { file_path: path },
        },
      ],
    },
  });
  claude.accept({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "read",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: b64 },
            },
          ],
        },
      ],
    },
  });
  await h.emit.flushMedia();
  const item = h.item();
  expect(item.media).toEqual([
    {
      id: expect.any(String),
      name: "topdown-walk.png",
      size: photo.length,
      type: "image/png",
      width: 120,
      height: 80,
      origin: "agent",
      action: "read",
    },
  ]);
  // Neither the bytes nor a placeholder for them reach the journal or the output.
  const journal = JSON.stringify(h.events);
  expect(journal).not.toContain(b64.slice(0, 200));
  expect(journal).not.toContain("binary payload omitted");
  expect(item.parts?.map((p) => p.kind)).toEqual(["input"]);
  // The file is served as soon as it has landed; a rebuild keeps the reference.
  const [file] = await h.store.resolve([item.media![0]!.id]);
  expect(await readFile(file!.path)).toEqual(photo);
  h.db.rebuild();
  await h.emit.flushMedia();
  expect(h.item().media).toEqual(item.media);
});

it("keeps the person's attachment when the agent reads it back", async () => {
  const h = await harness("claude");
  const [mine] = await h.store
    .importPath(
      await writeFile(join(h.root, "mine.png"), photo).then(() =>
        join(h.root, "mine.png"),
      ),
    )
    .then((a) => h.store.resolve([a.id]));
  const claude = new ClaudeNormalizer(h.emit);
  claude.accept({
    type: "assistant",
    message: {
      id: "m",
      content: [
        {
          type: "tool_use",
          id: "read",
          name: "Read",
          input: { file_path: mine!.path },
        },
      ],
    },
  });
  claude.accept({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "read",
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: b64 },
            },
          ],
        },
      ],
    },
  });
  await h.emit.flushMedia();
  expect(h.item().media).toMatchObject([
    { id: mine!.id, name: "mine.png", origin: "user", action: "read" },
  ]);
});

it("leaves an MCP result's text as its output and names the screenshot after the tool", async () => {
  const h = await harness("claude");
  const claude = new ClaudeNormalizer(h.emit);
  claude.accept({
    type: "assistant",
    message: {
      id: "m",
      content: [
        {
          type: "tool_use",
          id: "shot",
          name: "mcp__cadrega_browser__browser",
          input: { action: "screenshot" },
        },
      ],
    },
  });
  claude.accept({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "shot",
          content: [
            { type: "text", text: "Saved the tab." },
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: b64 },
            },
          ],
        },
      ],
    },
  });
  await h.emit.flushMedia();
  const item = h.item();
  expect(item.media).toMatchObject([
    { name: "browser.png", origin: "agent", action: "created" },
  ]);
  expect(item.parts?.find((p) => p.kind === "output")?.text).toBe(
    "Saved the tab.",
  );
});

it("keeps Codex's viewed file as it was and its generated image without its bytes", async () => {
  const h = await harness("codex");
  const codex = new CodexNormalizer(h.emit);
  codex.setRoot("root");
  const send = (item: Record<string, unknown>) =>
    codex.accept({
      method: "item/completed",
      params: { threadId: "root", turnId: "turn", item },
    });
  const viewed = join(h.root, "view.png");
  await writeFile(viewed, photo);
  send({ id: "view", type: "imageView", path: viewed });
  send({ id: "view", type: "imageView", path: viewed });
  await h.emit.flushMedia();
  const view = h.item("View image");
  expect(view.media).toHaveLength(1);
  expect(view.media![0]).toMatchObject({
    name: "view.png",
    width: 120,
    height: 80,
    action: "read",
  });
  // A copy, taken as soon as the agent viewed it: later changes stay out.
  const [kept] = await h.store.resolve([view.media![0]!.id]);
  await writeFile(viewed, "changed afterwards");
  expect(await readFile(kept!.path)).toEqual(photo);

  send({
    id: "gen",
    type: "imageGeneration",
    status: "completed",
    revisedPrompt: "A gradient.",
    result: b64,
    savedPath: join(h.root, "ig_123.png"),
  });
  await h.emit.flushMedia();
  const generated = h.item("Generate image");
  expect(generated.media).toMatchObject([
    { name: "ig_123.png", action: "generated", origin: "agent" },
  ]);
  expect(generated.parts?.find((p) => p.label === "Prompt")?.text).toBe(
    "A gradient.",
  );
  expect(JSON.stringify(h.events)).not.toContain(b64.slice(0, 200));

  send({
    id: "mcp",
    type: "mcpToolCall",
    server: "cadrega_canvas",
    tool: "canvas_render",
    status: "completed",
    result: { content: [{ type: "image", data: b64, mimeType: "image/png" }] },
  });
  await h.emit.flushMedia();
  const mcp = h.item("cadrega_canvas · canvas_render");
  expect(mcp.media).toMatchObject([
    { name: "canvas_render.png", action: "created" },
  ]);
  expect((mcp.parts ?? []).some((p) => p.kind === "output")).toBe(false);
  h.emit.seal("completed");
  // Only an intentional generation becomes a picture-only answer. The view and
  // internal MCP screenshot stay in the work log.
  const replies = h.db.page("c").items.filter((i) => i.kind === "assistant");
  expect(replies).toMatchObject([{ responsePhase: "final", text: "", media: generated.media }]);
  expect(h.db.media("c")).toHaveLength(3);
});

it.each(["Eccola", "![Gradient](art.png)"])("uses a generation once in an existing answer: %s", async (text) => {
  const h = await harness("codex");
  const codex = new CodexNormalizer(h.emit);
  codex.setRoot("root");
  const done = (item: Record<string, unknown>) =>
    codex.accept({ method: "item/completed", params: { threadId: "root", turnId: "turn", item } });
  done({ id: "g", type: "imageGeneration", status: "completed", result: b64, savedPath: join(h.root, "art.png") });
  done({ id: "a", type: "agentMessage", phase: "final_answer", text });
  await h.emit.flushMedia();
  h.emit.seal("completed");
  const made = h.item("Generate image").media![0];
  const replies = h.db.page("c").items.filter((i) => i.kind === "assistant");
  expect(replies).toMatchObject([{ text }]);
  expect(replies[0].media).toEqual([text.includes("![") ? { ...made, src: "art.png" } : made]);
  expect(h.db.media("c")).toHaveLength(1);
});

it("shows a Grok tool's ACP image", async () => {
  const h = await harness("grok");
  h.emit.session("root", "grok-real");
  const grok = new GrokNormalizer(h.emit, "root", "grok-real", 500000);
  grok.update({
    sessionId: "root",
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "tc",
      title: "Screenshot",
      kind: "other",
      status: "completed",
      content: [
        { type: "content", content: { type: "text", text: "Done." } },
        {
          type: "content",
          content: { type: "image", data: b64, mimeType: "image/png" },
        },
      ],
    },
  });
  await h.emit.flushMedia();
  const item = h.item();
  expect(item.media).toMatchObject([
    { type: "image/png", width: 120, height: 80 },
  ]);
  expect(item.parts?.find((p) => p.kind === "output")?.text).toBe("Done.");
});

it("leaves the output as it was when nothing can be kept", async () => {
  const none = await harness("claude", "none"),
    broken = await harness("claude");
  for (const h of [none, broken]) {
    const claude = new ClaudeNormalizer(h.emit);
    claude.accept({
      type: "assistant",
      message: {
        id: "m",
        content: [
          {
            type: "tool_use",
            id: "read",
            name: "Read",
            input: { file_path: "/x.png" },
          },
        ],
      },
    });
    claude.accept({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "read",
            content: [
              {
                type: "image",
                source: {
                  type: "base64",
                  media_type: "image/png",
                  data:
                    h === none ? b64 : Buffer.alloc(6000, 7).toString("base64"),
                },
              },
            ],
          },
        ],
      },
    });
    await h.emit.flushMedia();
  const item = h.item();
    expect(item.media).toBeUndefined();
    expect(item.parts?.find((p) => p.kind === "output")?.text).toContain(
      "binary payload omitted",
    );
  }
});

it("splits the documented image shapes and names them", () => {
  const url = `data:image/png;base64,${b64}`;
  const split = splitImages(
    [
      { type: "text", text: "a" },
      { type: "input_image", image_url: url },
      { type: "image_url", image_url: { url } },
      { type: "inputImage", imageUrl: url },
      { type: "image", data: b64, mimeType: "image/png" },
      {
        type: "image",
        source: { type: "base64", media_type: "image/png", data: b64 },
      },
      { type: "resource", resource: { uri: "file:///a" } },
    ],
    (i, n, type) => imageName("mcp__server__shot", i, n, type),
  )!;
  expect(split.images.map((i) => i.name)).toEqual([
    "shot-1.png",
    "shot-2.png",
    "shot-3.png",
    "shot-4.png",
    "shot-5.png",
  ]);
  expect(split.images.every((i) => i.source.data === b64)).toBe(true);
  expect(split.rest).toContain('"file": "shot-1.png"');
  expect(split.rest).toContain("file:///a");
  expect(splitImages([{ type: "text", text: "only" }], () => "x")).toBeNull();
  expect(splitImages("text", () => "x")).toBeNull();
  expect(imageName("/a/b/photo.jpg", 0, 1, "image/jpeg")).toBe("photo.jpg");
  expect(imageName("/a/b/photo.jpg", 1, 2, "image/jpeg")).toBe("photo-2.jpg");
  expect(imageName(undefined, 0, 1)).toBe("image.png");
});

it("lists a chat's images once each, the person's attachment marked as seen by the agent", async () => {
  const h = await harness("claude");
  const mine = await h.store.importPath(
    await writeFile(join(h.root, "mine.png"), photo).then(() =>
      join(h.root, "mine.png"),
    ),
  );
  h.db.append([
    {
      type: "item.start",
      item: {
        id: "u",
        conversationId: "c",
        runId: "r",
        kind: "user",
        title: "You",
        text: "Guarda",
        status: "completed",
        provider: "claude",
        attachments: [mine],
      },
    } as Event,
  ]);
  const [resolved] = await h.store.resolve([mine.id]);
  const claude = new ClaudeNormalizer(h.emit);
  const result = (id: string) => ({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content: [
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: b64 },
            },
          ],
        },
      ],
    },
  });
  claude.accept({
    type: "assistant",
    message: {
      id: "m",
      content: [
        {
          type: "tool_use",
          id: "read",
          name: "Read",
          input: { file_path: resolved!.path },
        },
      ],
    },
  });
  claude.accept(result("read"));
  claude.accept({
    type: "assistant",
    message: {
      id: "m2",
      content: [
        {
          type: "tool_use",
          id: "shot",
          name: "mcp__cadrega_browser__browser",
          input: {},
        },
      ],
    },
  });
  claude.accept(result("shot"));
  await h.emit.flushMedia();
  const list = h.db.media("c");
  expect(list.map((m) => [m.name, m.origin, m.action, !!m.seen])).toEqual([
    ["mine.png", "user", "attached", true],
    ["browser.png", "agent", "created", false],
  ]);
  expect(list[0]).toMatchObject({ itemId: "u", width: 120, height: 80 });
});

it("publishes a save failure, never a phantom image, even after the tool completes", async () => {
  const h = await harness("codex");
  await writeFile(h.store.root, "a file blocks the attachment directory");
  h.emit.start("picture", "tool", "Picture");
  h.emit.media("picture", [{ block: "one", keep: sink => sink.bytes(photo, "result.png") }], "generated");
  h.emit.complete("picture");
  await h.emit.flushMedia();
  expect(h.item().media ?? []).toHaveLength(0);
  expect(h.db.page("c").items).toContainEqual(expect.objectContaining({ kind: "notice", title: "Image could not be saved", status: "failed" }));
});

it("shows the pictures Grok names only in a result: an MCP tool's, one it made, one Cadrega rendered", async () => {
  const h = await harness("grok");
  h.emit.session("root", "grok-real");
  const grok = new GrokNormalizer(h.emit, "root", "grok-real", 500000);
  const update = (u: object) => grok.update({ sessionId: "root", update: u });
  const item = (id: string) => h.db.page("c").items.find((i) => i.native?.itemId === id)!;
  const output = (id: string) => item(id).parts?.find((p) => p.kind === "output")?.text;
  // As 1.0.77 sends an MCP call: its name and input first, its result alone last.
  const mcp = (id: string, tool: string, OkayOutput: string) => {
    update({
      sessionUpdate: "tool_call",
      toolCallId: id,
      title: "use_tool",
      rawInput: { tool_name: tool, tool_input: {} },
      _meta: { "x.ai/tool": { name: "use_tool", kind: "use_tool", namespace: "grok_build" } },
    });
    const [server, name] = tool.split("__");
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: id,
      status: "completed",
      rawOutput: { type: "MCP", tool_name: name, server_name: server, output: { OkayOutput } },
    });
  };

  // A small image comes inline, a data URL on a line of its own between the texts.
  mcp("inline", "probe__text_and_image", `caption before\ndata:image/png;base64,${b64}\ncaption after`);
  // A picture Grok made: a file of its session, its path in the result.
  const made = join(h.root, "1.png");
  await writeFile(made, photo);
  update({ sessionUpdate: "tool_call", toolCallId: "gen", title: "image_gen", rawInput: { variant: "ImageGen", prompt: "A red circle." }, _meta: { "x.ai/tool": { name: "image_gen" } } });
  update({
    sessionUpdate: "tool_call_update",
    toolCallId: "gen",
    status: "completed",
    content: [{ type: "content", content: { type: "text", text: JSON.stringify({ path: made, message: "Image generated and saved." }) } }],
    rawOutput: { type: "ImageGen", path: made, filename: "1.png", session_folder: "images" },
  });
  // A larger image Grok withholds: Cadrega's own render is read where it was saved.
  const shot = join(h.root, "render.png");
  await writeFile(shot, photo);
  const report = JSON.stringify({ rendered: true, screenshotPath: shot });
  mcp("render", "cadrega_canvas__canvas_render", `${report}\n[image content will be provided separately]`);
  // Another server's path is only text.
  mcp("other", "someone__render", `${report}\n[image content will be provided separately]`);
  await h.emit.flushMedia();

  expect(item("inline").media).toMatchObject([{ type: "image/png", width: 120, height: 80, action: "created" }]);
  expect(output("inline")).toBe("caption before\n\ncaption after");
  expect(item("gen").media).toMatchObject([{ name: "1.png", action: "generated" }]);
  expect(item("render").media).toMatchObject([{ name: "render.png", action: "created" }]);
  expect(output("render")).toBe(report);
  expect(item("other").media ?? []).toHaveLength(0);
  expect(output("other")).toBe(`${report}\n[image content will be provided separately]`);
  expect(JSON.stringify(h.events)).not.toContain(b64.slice(0, 200));
});
