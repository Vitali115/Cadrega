import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { blocksToMarkdown, markdownToBlocks, SPAZIO_TOOL_NAMES, type SpazioPush } from "@cadrega/contracts";
import { SpazioStore } from "./spazio";
import { runSpazioTool, SPAZIO_TOOL_DEFINITIONS } from "./spazio-tools";

let dir: string;
let store: SpazioStore;
const me = { kind: "user" } as const;
const agent = { kind: "agent", conversationId: "chat-1" } as const;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "spazio-"));
  store = new SpazioStore(dir);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe("SpazioStore", () => {
  test("creates a page and edits it block by block", async () => {
    const pushes: SpazioPush[] = [];
    store.listeners.add((p) => pushes.push(p));
    const page = await store.create({ title: "Piano", blocks: [{ type: "h1", text: "Uno" }, { text: "corpo" }] }, me);
    expect(page.blocks.map((b) => b.type)).toEqual(["h1", "text"]);
    const [h1, body] = page.blocks;
    const { page: next, inserted } = await store.edit(
      page.id,
      [
        { op: "insert", after: h1!.id, blocks: [{ type: "todo", text: "fare", checked: false }] },
        { op: "update", id: body!.id, text: "corpo nuovo" },
        { op: "move", id: body!.id, after: "start" },
        { op: "title", title: "Piano B" },
      ],
      agent,
    );
    expect(next.title).toBe("Piano B");
    expect(next.blocks.map((b) => b.text)).toEqual(["corpo nuovo", "Uno", "fare"]);
    expect(next.blocks[0]!.by).toEqual(agent);
    expect(inserted).toHaveLength(1);
    expect(next.revision).toBe(2);
    expect(pushes.map((p) => p.kind)).toEqual(["created", "updated"]);
    // Survives a restart: everything is on disk.
    const again = new SpazioStore(dir);
    expect((await again.get(page.id))?.blocks.map((b) => b.text)).toEqual(["corpo nuovo", "Uno", "fare"]);
  });

  test("two writers on different blocks never overwrite each other", async () => {
    const page = await store.create({ blocks: [{ text: "a" }, { text: "b" }] }, me);
    const [a, b] = page.blocks;
    await Promise.all([
      store.edit(page.id, [{ op: "update", id: a!.id, text: "a dalla persona" }], me),
      store.edit(page.id, [{ op: "update", id: b!.id, text: "b dall'agente" }], agent),
    ]);
    const after = await store.get(page.id);
    expect(after?.blocks.map((x) => x.text)).toEqual(["a dalla persona", "b dall'agente"]);
    expect(after?.revision).toBe(3);
  });

  test("a subpage shows in its parent, follows its title and goes to the Cestino with it", async () => {
    const parent = await store.create({ title: "Padre" }, me);
    const child = await store.create({ title: "Figlia", parentId: parent.id }, me);
    expect((await store.get(parent.id))?.blocks).toMatchObject([{ type: "subpage", pageId: child.id, text: "Figlia" }]);
    await store.edit(child.id, [{ op: "title", title: "Figlia 2" }], me);
    expect((await store.get(parent.id))?.blocks[0]?.text).toBe("Figlia 2");
    await store.trash(parent.id, me);
    expect(await store.list()).toHaveLength(0);
    expect((await store.list(true)).map((p) => p.title).sort()).toEqual(["Figlia 2", "Padre"]);
    await expect(store.remove(child.id, me)).resolves.toEqual({ deleted: true });
    await store.restore(parent.id, me);
    expect((await store.list()).map((p) => p.title)).toEqual(["Padre"]);
    await expect(store.remove(parent.id, me)).rejects.toThrow(/Cestino/);
    expect((await readdir(dir)).filter((f) => f.endsWith(".json"))).toHaveLength(1);
  });
});

describe("Markdown", () => {
  test("round-trips every block Space has", () => {
    const md = [
      "# Titolo",
      "",
      "Un paragrafo",
      "su due righe",
      "",
      "- uno",
      "- [x] fatto",
      "- [ ] da fare",
      "1. primo",
      "2. secondo",
      "",
      "> citazione",
      "",
      "```ts",
      "const x = 1;",
      "```",
      "",
      "---",
      "",
      ":::istruzioni",
      "Aggiorna la tabella",
      ":::",
      "",
      ":::prompt",
      "Riassumi",
      ":::",
      "",
      ":::evidenza",
      "Importante",
      ":::",
      "",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "[Altra](spazio:page/abc123)",
    ].join("\n");
    const blocks = markdownToBlocks(md);
    expect(blocks.map((b) => b.type)).toEqual(["h1", "text", "bullet", "todo", "todo", "numbered", "numbered", "quote", "code", "divider", "instructions", "prompt", "highlight", "table", "link"]);
    expect(blocks[3]).toMatchObject({ checked: true });
    expect(blocks[13]).toMatchObject({ rows: [["A", "B"], ["1", "2"]] });
    const back = blocksToMarkdown(blocks.map((b) => ({ type: b.type ?? "text", text: b.text ?? "", checked: b.checked, language: b.language, pageId: b.pageId, rows: b.rows })));
    expect(markdownToBlocks(back)).toEqual(blocks);
  });
});

describe("page tools", () => {
  test("an agent creates, edits and rewrites a page tied to its chat and project", async () => {
    // The names providers pre-approve are exactly the tools served.
    expect(SPAZIO_TOOL_DEFINITIONS.map((t) => t.name).sort()).toEqual([...SPAZIO_TOOL_NAMES].sort());
    const owner = { conversationId: "chat-1", cwd: "/progetti/demo" };
    const created = (await runSpazioTool(store, "page_create", { title: "Note", markdown: "# Note\n\n- uno" }, owner)) as { pageId: string; blocks: { id: string }[] };
    const page = await store.get(created.pageId);
    expect(page).toMatchObject({ project: "/progetti/demo", conversationId: "chat-1", createdBy: { kind: "agent", conversationId: "chat-1" } });
    await runSpazioTool(store, "page_edit", { pageId: created.pageId, ops: [{ op: "insert", after: "end", markdown: "- due\n- tre" }] }, owner);
    expect((await store.get(created.pageId))?.blocks.map((b) => b.text)).toEqual(["Note", "uno", "due", "tre"]);
    await runSpazioTool(store, "page_write", { pageId: created.pageId, markdown: "Solo questo", title: "Note 2" }, owner);
    const read = (await runSpazioTool(store, "page_read", { pageId: created.pageId }, owner)) as { title: string; markdown: string };
    expect(read).toMatchObject({ title: "Note 2", markdown: "Solo questo" });
    const list = (await runSpazioTool(store, "page_list", { query: "note" }, owner)) as { id: string; thisChat?: boolean }[];
    expect(list).toMatchObject([{ id: created.pageId, thisChat: true }]);
    // page_open right after a restart, before anything listed the pages: it
    // opens beside the asking chat.
    const fresh = new SpazioStore(dir);
    const pushes: SpazioPush[] = [];
    fresh.listeners.add((p) => pushes.push(p));
    await runSpazioTool(fresh, "page_open", { pageId: created.pageId }, owner);
    expect(pushes).toEqual([{ type: "spazio", kind: "open", pageId: created.pageId, conversationId: "chat-1" }]);
  });
});

describe("Cronologia", () => {
  afterEach(() => vi.useRealTimers());
  const at = (minutes: number) => vi.setSystemTime(new Date(2026, 9, 30, 9, 0) .getTime() + minutes * 60_000);

  test("typing keeps no versions; a pause, another hand and a rewrite do", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    at(0);
    const page = await store.create({ title: "Note", blocks: [{ text: "a" }] }, me);
    const id = page.blocks[0]!.id;
    // A burst of typing: one edit a second for a minute, no version.
    for (let s = 1; s <= 60; s++) {
      vi.setSystemTime(Date.now() + 1000);
      await store.edit(page.id, [{ op: "update", id, text: "a".repeat(s) }], me);
    }
    expect(await store.history(page.id)).toHaveLength(0);
    // Back after a pause: what was there is kept.
    at(15);
    await store.edit(page.id, [{ op: "update", id, text: "dopo la pausa" }], me);
    expect((await store.history(page.id)).map((v) => v.reason)).toEqual(["pause"]);
    // An agent takes over three minutes later: the person's text is kept.
    at(18);
    await store.edit(page.id, [{ op: "insert", after: "end", blocks: [{ type: "text", text: "dall'agente" }] }], agent);
    // Taking turns within two minutes keeps nothing more.
    at(19);
    await store.edit(page.id, [{ op: "update", id, text: "di nuovo io" }], me);
    expect((await store.history(page.id)).map((v) => v.reason)).toEqual(["author", "pause"]);
    // page_write keeps the page it replaces.
    at(19.5);
    await runSpazioTool(store, "page_write", { pageId: page.id, markdown: "tutto nuovo" }, { conversationId: "chat-1" });
    const history = await store.history(page.id);
    expect(history[0]).toMatchObject({ reason: "rewrite", blocks: 2 });
    // Going back to it keeps the rewrite first, then brings the old blocks back.
    const restored = await store.revert(page.id, history[0]!.revision, me);
    expect(restored.blocks.map((b) => b.text)).toEqual(["di nuovo io", "dall'agente"]);
    expect((await store.history(page.id))[0]).toMatchObject({ reason: "revert", blocks: 1 });
    // Kept on disk, beside the pages.
    expect((await readdir(join(dir, "..", "history"))).some((f) => f === `${page.id}.json`)).toBe(true);
  });
});

describe("photos and files", () => {
  test("an Immagine and a File survive Markdown both ways", async () => {
    const page = await store.create(
      {
        blocks: [
          { type: "image", text: "La copertina", images: [{ id: "att-1", kind: "attachment" }, { id: "out-2", kind: "output" }] },
          { type: "file", file: { id: "att-3", name: "brief.pdf", size: 2048, type: "application/pdf" } },
        ],
      },
      me,
    );
    const md = blocksToMarkdown(page.blocks);
    expect(md).toContain("![La copertina](cadrega:attachment/att-1)");
    expect(markdownToBlocks(md)).toEqual([
      { type: "image", text: "La copertina", images: [{ id: "att-1", kind: "attachment" }, { id: "out-2", kind: "output" }] },
      { type: "file", text: "", file: { id: "att-3", name: "brief.pdf", size: 2048, type: "application/pdf" } },
    ]);
    // An image block turned into text loses its photos.
    const [image] = page.blocks;
    const { page: next } = await store.edit(page.id, [{ op: "update", id: image!.id, type: "text" }], me);
    expect(next.blocks[0]).not.toHaveProperty("images");
  });
});

describe("tags and project", () => {
  test("a page takes tags (once each, without #) and a project, and lists them", async () => {
    const page = await store.create({ title: "Brief" }, me);
    await store.edit(page.id, [{ op: "tags", tags: ["#Cliente", "cliente", " lancio ", ""] }, { op: "project", project: "/progetti/demo" }], me);
    expect((await store.list())[0]).toMatchObject({ tags: ["Cliente", "lancio"], project: "/progetti/demo" });
    await store.edit(page.id, [{ op: "tags", tags: [] }, { op: "project", project: null }], me);
    const after = (await store.list())[0]!;
    expect(after).not.toHaveProperty("tags");
    expect(after).not.toHaveProperty("project");
  });

  test("a page takes a colour, and null takes it back to neutral", async () => {
    const page = await store.create({ title: "Brief" }, me);
    await store.edit(page.id, [{ op: "color", color: "blue" }], me);
    expect((await store.list())[0]).toMatchObject({ color: "blue" });
    await store.edit(page.id, [{ op: "color", color: null }], me);
    expect((await store.list())[0]).not.toHaveProperty("color");
  });
});
