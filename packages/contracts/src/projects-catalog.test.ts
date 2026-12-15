import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  catalogFrameSchema,
  catalogRow,
  catalogRowSchema,
  commandSchema,
  FOLDER_REFUSALS,
  folderRefusalSchema,
  foldersCreateAnswerSchema,
  foldersCreateRequestSchema,
  foldersListAnswerSchema,
  foldersListRequestSchema,
  foldersRootsAnswerSchema,
  foldersRootsRequestSchema,
  FolderRefusal,
  readCatalogProjects,
  type Conversation,
} from "./index";

/**
 * Delivery 2's fixture (fixtures/projects.json) against the contracts: a Computer's projects beside
 * its rows, old and new frames alike, a delta of order only, the cut and its total, two rows with the
 * same cut prefix; the folder commands' exact requests, answers and refusals.
 */
const fixture = JSON.parse(readFileSync(new URL("./fixtures/projects.json", import.meta.url), "utf8"));
const frames = fixture.frames as Record<string, Record<string, unknown>>;

it("an old frame reads as today, with no projects and no activity", () => {
  const frame = catalogFrameSchema.parse(frames.old);
  expect(frame).not.toHaveProperty("projects");
  expect(frame).not.toHaveProperty("activity");
});

it("a new frame carries its projects in the owner's order and its activity; each item read again", () => {
  const frame = catalogFrameSchema.parse(frames.new) as { projects?: unknown; activity?: unknown };
  const projects = readCatalogProjects(frame.projects)!;
  expect(projects.items.map((p) => [p.cwd, p.pinned, p.hidden, p.chats])).toEqual([
    ["/Users/owner/progetti/app", true, false, 1],
    ["/Users/owner/progetti/fork", false, false, 0],
    ["/Users/owner/vecchio", false, true, 3],
  ]);
  expect([projects.total, projects.defaultCwd, projects.folders]).toEqual([3, "/Users/owner/progetti/app", 1]);
  expect(frame.activity).toEqual({ working: 1, waiting: 0 });
  // A fork: another origin, its upstream the other's origin.
  expect(projects.items[1]).toMatchObject({ origin: "github.com/owner/app-fork", upstream: "github.com/owner/app" });
  // An invalid item costs that item only: a relative folder, a URL as a key.
  const spoiled = readCatalogProjects({ ...(frame.projects as object), items: [...projects.items, { ...projects.items[0], cwd: "relativo" }, { ...projects.items[0], origin: "https://github.com/owner/app.git" }] })!;
  expect(spoiled.items).toHaveLength(3);
});

it("a delta of order only carries the block again; a delta without it keeps it", () => {
  const order = catalogFrameSchema.parse(frames.orderOnly) as { type: string; upsert: unknown[]; projects?: unknown };
  expect([order.type, order.upsert.length]).toEqual(["catalog.rows", 0]);
  expect(readCatalogProjects(order.projects)!.items.map((p) => p.cwd)).toEqual(["/Users/owner/progetti/app", "/Users/owner/vecchio", "/Users/owner/progetti/fork"]);
  expect(catalogFrameSchema.parse(frames.keeps)).not.toHaveProperty("projects");
});

it("a cut block says how many projects there are", () => {
  const projects = readCatalogProjects((catalogFrameSchema.parse(frames.cut) as { projects?: unknown }).projects)!;
  expect([projects.items.length, projects.total, projects.defaultCwd]).toEqual([1, 2001, null]);
});

it("two rows with the same cut prefix: each its whole folder beside it, or null; the cut prefix is never a target", () => {
  const rows = (frames.samePrefix.rows as unknown[]).map((r) => catalogRowSchema.parse(r));
  expect(rows[0]!.cwd).toBe(rows[1]!.cwd);
  expect([rows[0]!.projectCwd?.endsWith("/uno"), rows[1]!.projectCwd?.endsWith("/due"), rows[2]!.projectCwd]).toEqual([true, true, null]);
  // The one row maker adds it only when it cut.
  const facts = { waiting: false, archived: false, pinned: false, hidden: false };
  const base = { id: "c", title: "t", provider: "codex", state: "idle", updatedAt: 1 } as unknown as Conversation;
  const long = "/Users/owner/" + "p".repeat(1100);
  expect(catalogRow({ ...base, cwd: long }, facts)).toMatchObject({ cwd: long.slice(0, 1024), projectCwd: long });
  expect(catalogRow({ ...base, cwd: "/Users/owner/a" }, facts)).not.toHaveProperty("projectCwd");
  expect(catalogRow({ ...base, cwd: "/" + "x".repeat(5000) }, facts)).toMatchObject({ projectCwd: null });
});

it("the folder commands: exact requests, their answers, a refusal for every code", () => {
  const strict = { "folders.roots": foldersRootsRequestSchema, "folders.list": foldersListRequestSchema, "folders.create": foldersCreateRequestSchema } as const;
  for (const c of fixture.folders.requests as Array<{ name: string; door: string; request: { method: keyof typeof strict } }>) {
    expect(strict[c.request.method].safeParse(c.request).success, c.name).toBe(c.door === "admitted");
    if (c.door === "admitted") expect(commandSchema.safeParse(c.request).success, c.name).toBe(true);
  }
  const answers = fixture.folders.answers;
  expect(foldersRootsAnswerSchema.parse(answers.roots)).toEqual(answers.roots);
  expect(foldersListAnswerSchema.parse(answers.list)).toEqual(answers.list);
  expect(foldersListAnswerSchema.parse(answers.listDeeper)).toEqual(answers.listDeeper);
  expect(foldersCreateAnswerSchema.parse(answers.create)).toEqual(answers.create);
  const codes = (fixture.folders.refusals as Array<{ code: string; error: string }>).map((r) => folderRefusalSchema.parse({ error: r.error, folder: { code: r.code } }).folder.code);
  expect(codes.sort()).toEqual([...FOLDER_REFUSALS].sort());
  expect(new FolderRefusal("exists", "C'è già").body()).toEqual({ error: "C'è già", folder: { code: "exists" } });
});
