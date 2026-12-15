/**
 * Delivery 2: a Computer's projects as its own sidebar lists them (projects-projector.ts), its
 * activity, and how they travel: in its catalog (a reorder alone is a delta) and to its own shell
 * (`bootstrap.projects`, the `projects` push). Synthetic chats only.
 */
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { PROJECTS_MAX_ITEMS, sidebarStateSchema, type CatalogProjects, type Conversation, type Push, type SidebarState } from "@cadrega/contracts";
import { buildSidebarView } from "../../../apps/renderer/src/sidebarView";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { CatalogHub, type CatalogSource } from "./catalog-stream";
import { Engine } from "./engine";
import type { LiveClient } from "./live-socket";
import { sidebarDocument } from "./shared-documents";
import { activityOf, orderedProjects, projectsBlock } from "./projects-projector";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const chat = (id: string, cwd: string, updatedAt: number, over: Partial<Conversation> = {}): Conversation =>
  ({ id, title: id, cwd, provider: "codex", model: "", state: "idle", runId: null, updatedAt, ...over }) as Conversation;
const state = (over: Record<string, unknown> = {}, view: Record<string, unknown> = {}) =>
  sidebarStateSchema.parse({ ...over, view: { groupBy: "project", ...view } }) as SidebarState;
const none = () => undefined;

it("groups managed worktrees under the source in the catalog and renderer, including hidden projects", () => {
  const managed = chat("w", "/data/worktrees/cadrega-work", 2, { projectCwd: "/p/app" });
  const chats = [managed, chat("a", "/p/app", 1)];
  for (const emptyGroups of [true, false]) {
    const visible = state({}, { emptyGroups });
    expect(orderedProjects(chats, visible, none)).toMatchObject([{ cwd: "/p/app", chats: 2 }]);
    expect(buildSidebarView(chats, visible, managed.cwd, new Set(), {}).groups).toMatchObject([{ cwd: "/p/app", chats }]);
    const hidden = state({ hiddenProjects: ["/p/app"] }, { emptyGroups });
    expect(orderedProjects(chats, hidden, none)).toMatchObject([{ cwd: "/p/app", hidden: true, chats: 2 }]);
    expect(buildSidebarView(chats, hidden, managed.cwd, new Set(), {}).groups).toEqual([]);
  }
  const hub = new CatalogHub({
    conversations: new Map([[managed.id, managed]]), approvals: () => [], pulses: () => new Map(),
    arrangement: () => state({ hiddenProjects: ["/p/app"] }),
  });
  const c = client();
  hub.attach(c.live);
  expect(c.frames[0]).toMatchObject({ rows: [{ cwd: managed.cwd, projectCwd: "/p/app", hidden: true }] });
});

/** A seeded generator, so a failing case can be named and run again. */
function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

it("orders the projects as the sidebar does, on many arrangements: pinned, never placed by chat order, then the order made", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const r = random(seed);
    const pick = <T,>(list: T[]) => list[Math.floor(r() * list.length)]!;
    const folders = Array.from({ length: 2 + Math.floor(r() * 7) }, (_, i) => `/p/f${i}`);
    const chats: Conversation[] = [];
    for (let i = 0; i < 4 + Math.floor(r() * 16); i++) {
      const roots = chats.filter((c) => !c.forkRoot);
      chats.push(
        chat(`c${i}`, pick(folders), Math.floor(r() * 50), {
          createdAt: Math.floor(r() * 50),
          title: pick(["Alfa", "beta", "Gamma", "delta"]),
          ...(r() < 0.1 ? { projectless: true } : {}),
          ...(r() < 0.1 && roots.length ? { forkRoot: pick(roots).id, cwd: `/p/worktree${i}` } : {}),
          ...(r() < 0.05 ? { bot: { instructions: "x" } as never } : {}),
        }),
      );
    }
    const s = state(
      {
        pinned: chats.filter(() => r() < 0.2).map((c) => c.id),
        archived: chats.filter(() => r() < 0.1).map((c) => c.id),
        pinnedProjects: folders.filter(() => r() < 0.25),
        projectOrder: folders.filter(() => r() < 0.5).sort(() => r() - 0.5),
        hiddenProjects: folders.filter(() => r() < 0.15),
      },
      { sortBy: pick(["updated", "created", "title"]), direction: pick(["asc", "desc"]), emptyGroups: r() < 0.5 },
    );
    const sidebar = buildSidebarView(chats, s, "", new Set(), {}).groups.filter((g) => g.cwd).map((g) => g.id);
    const ours = orderedProjects(chats, s, none);
    // Every folder the sidebar shows is one of ours, in the same order; ours adds hidden and known empty ones only.
    const shown = new Set(sidebar);
    expect(ours.filter((p) => shown.has(p.cwd)).map((p) => p.cwd), `seed ${seed}`).toEqual(sidebar);
    for (const p of ours.filter((p) => !shown.has(p.cwd)))
      expect(p.hidden || p.chats === 0 || chats.filter((c) => c.cwd === p.cwd && !c.bot && !c.projectless && !s.archived.includes(c.id)).every((c) => s.pinned.includes(c.id)), `seed ${seed}: ${p.cwd}`).toBe(true);
  }
});

it("says hidden and known empty projects as such, with their counts and identities", () => {
  const s = state({ pinnedProjects: ["/p/pinned-empty"], projectOrder: ["/p/b", "/p/ordered-empty"], hiddenProjects: ["/p/hidden", "/p/hidden-empty"] });
  const chats = [chat("a1", "/p/a", 3), chat("a2", "/p/a", 2), chat("b", "/p/b", 1), chat("h", "/p/hidden", 5), chat("x", "/p/a", 9, { archived: true } as never)];
  const ours = orderedProjects(chats, state({ ...s, archived: ["x"] }), (cwd) => (cwd === "/p/a" ? { origin: "github.com/o/a", upstream: null, branch: "main" } : undefined));
  expect(ours.map((p) => [p.cwd, p.pinned, p.hidden, p.chats])).toEqual([
    ["/p/pinned-empty", true, false, 0],
    ["/p/a", false, false, 2],
    ["/p/b", false, false, 1],
    ["/p/ordered-empty", false, false, 0],
    ["/p/hidden", false, true, 1],
    ["/p/hidden-empty", false, true, 0],
  ]);
  expect(ours[1]).toMatchObject({ origin: "github.com/o/a", upstream: null, branch: "main" });
  // A relative or too long folder is no target: left out.
  expect(orderedProjects([chat("r", "relativo", 1), chat("l", "/" + "x".repeat(5000), 1)], state(), none)).toEqual([]);
});

it("cuts the block at its bounds, the pinned visible ones first, the rest in the owner's order, and says the total", () => {
  const items = Array.from({ length: PROJECTS_MAX_ITEMS + 100 }, (_, i) => ({
    cwd: `/p/${String(i).padStart(5, "0")}`,
    pinned: i >= PROJECTS_MAX_ITEMS + 50,
    hidden: i % 7 === 0,
    chats: 1,
    origin: null,
    upstream: null,
    branch: null,
  }));
  const block = projectsBlock(items, "/p/00001", true);
  expect([block.items.length, block.total, block.defaultCwd, block.folders]).toEqual([PROJECTS_MAX_ITEMS, items.length, "/p/00001", 1]);
  // The pinned visible ones made it, though they come last; the kept ones stay in order.
  expect(items.filter((p) => p.pinned && !p.hidden).every((p) => block.items.includes(p))).toBe(true);
  expect(block.items.map((p) => p.cwd)).toEqual([...block.items.map((p) => p.cwd)].sort());
  // Hidden ones go first when something must go.
  expect(block.items.filter((p) => p.hidden).length).toBeLessThan(items.filter((p) => p.hidden).length);
  // The bytes bound holds too: long folders.
  const long = Array.from({ length: 500 }, (_, i) => ({ ...items[0]!, cwd: `/p/${i}/` + "x".repeat(900) }));
  const cut = projectsBlock(long, null, false);
  expect(Buffer.byteLength(JSON.stringify(cut.items))).toBeLessThanOrEqual(256 * 1024);
  expect([cut.total, cut.items.length < 500, "folders" in cut]).toEqual([500, true, false]);
});

it("counts who works and who waits once, before the cut: a started chat under its starter, archived chats apart", () => {
  const s = state({ archived: ["old"] });
  const chats = [
    chat("run", "/p", 1, { runId: "r", state: "running" }),
    chat("asks", "/p", 1, { state: "approval", runId: "r2" }),
    chat("parent", "/p", 1),
    chat("child", "/p", 1, { orchestra: { parent: "parent", root: "parent", depth: 1, key: "k", context: "prompt", live: { runId: "x", turnId: "t", startedAt: 1, by: "starter" } } } as never),
    chat("old", "/p", 1, { runId: "z", state: "running" }),
    chat("bot", "/p", 1, { bot: { instructions: "x" } as never, state: "running", runId: "b" }),
    chat("approving", "/p", 1),
  ];
  expect(activityOf(chats, s, new Set(["approving"]))).toEqual({ working: 2, waiting: 2 });
});

/** A live client keeping its frames, parsed. */
function client() {
  const frames: Array<Record<string, any>> = [];
  const live: LiveClient = { send: (t) => void frames.push(JSON.parse(t)), beat() {}, end() {}, destroy() {}, backlog: 0 };
  return { live, frames };
}

it("the catalog carries them: in the baseline, in a delta of order only, never again when nothing moved; a source without them as before", () => {
  const conversations = new Map([chat("a", "/p/a", 2), chat("b", "/p/b", 1)].map((c) => [c.id, c]));
  let arrangement = state({ projectOrder: ["/p/a", "/p/b"] });
  const make = () => {
    const projects = projectsBlock(orderedProjects(conversations.values(), arrangement, none), null, false);
    return { projects, activity: activityOf(conversations.values(), arrangement, new Set()), json: JSON.stringify(projects) };
  };
  const src: CatalogSource = { conversations, approvals: () => [], arrangement: () => arrangement, pulses: () => new Map(), projects: make };
  const hub = new CatalogHub(src);
  const c = client();
  hub.attach(c.live);
  expect(c.frames[0]).toMatchObject({ type: "catalog", projects: { items: [{ cwd: "/p/a" }, { cwd: "/p/b" }], total: 2 }, activity: { working: 0, waiting: 0 } });
  // A reorder made on that Computer: a delta with nothing but the projects.
  arrangement = state({ projectOrder: ["/p/b", "/p/a"] });
  hub.push({ type: "sidebar" } as Push);
  expect(c.frames.at(-1)).toEqual({ type: "catalog.rows", upsert: [], remove: [], total: 2, projects: expect.objectContaining({ items: [expect.objectContaining({ cwd: "/p/b" }), expect.objectContaining({ cwd: "/p/a" })] }) });
  // Nothing moved: no frame.
  const before = c.frames.length;
  hub.push({ type: "sidebar" } as Push);
  expect(c.frames.length).toBe(before);
  // A chat at work: the activity alone rides the delta with its row.
  conversations.set("a", { ...conversations.get("a")!, state: "running", runId: "r", updatedAt: 3 });
  hub.push({ type: "events", events: [{ type: "conversation", conversation: conversations.get("a")!, seq: 1 } as never] });
  expect(c.frames.at(-1)).toMatchObject({ type: "catalog.rows", activity: { working: 1, waiting: 0 } });
  expect(c.frames.at(-1)).not.toHaveProperty("projects");
  // An older core's source: no fields at all.
  const old = new CatalogHub({ conversations, approvals: () => [], arrangement: () => arrangement, pulses: () => new Map() });
  const o = client();
  old.attach(o.live);
  expect(o.frames[0]).not.toHaveProperty("projects");
  expect(o.frames[0]).not.toHaveProperty("activity");
});

it("this Computer's own shell gets them at bootstrap and as a push when they move", async () => {
  const root = await mkdtemp(join(tmpdir(), "projects-engine-"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "page", "session", "history", "turns", "questions", "outbox", "executions"].map((m) => [m, async (...a: unknown[]) => (db as any)[m](...a)]),
  ) as AsyncPersistence;
  let saved: unknown = null;
  const engine = new Engine(storage, {}, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }), sidebar: sidebarDocument({ get: async () => saved as never, save: async (next) => void (saved = next) }) });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await engine.request({ method: "sidebar.get" });
  const a = join(root, "a"), b = join(root, "b");
  await mkdir(a);
  await mkdir(b);
  await engine.request({ method: "conversation.create", provider: "codex", cwd: a, title: "Uno" });
  // The second chat is the later one by the clock too: made in the same millisecond, the two projects
  // tie and their order is not the one this test names (it failed so about one run in five).
  await new Promise((r) => setTimeout(r, 5));
  await engine.request({ method: "conversation.create", provider: "codex", cwd: b, title: "Due" });
  await engine.flush();
  const pushed: CatalogProjects[] = [];
  engine.listeners.add((p) => {
    if (p.type === "projects") pushed.push(p.projects);
  });
  const boot = (await engine.request({ method: "bootstrap" })) as { projects?: CatalogProjects };
  expect(boot.projects?.items.map((p) => p.cwd)).toEqual([b, a]);
  await engine.request({ method: "sidebar.apply", ops: [{ type: "project.pin", cwd: a, pinned: true }] as never });
  await new Promise((r) => setTimeout(r, 250));
  expect(pushed.at(-1)?.items.map((p) => [p.cwd, p.pinned])).toEqual([[a, true], [b, false]]);
});

it("a project in a checkout carries its Git identity once read, told as a change of the projects", async () => {
  const root = await mkdtemp(join(tmpdir(), "projects-identity-"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "page", "session", "history", "turns", "questions", "outbox", "executions"].map((m) => [m, async (...a: unknown[]) => (db as any)[m](...a)]),
  ) as AsyncPersistence;
  const engine = new Engine(storage, {}, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }) });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  const app = join(root, "app");
  await mkdir(join(app, ".git"), { recursive: true });
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(app, ".git", "config"), '[remote "origin"]\n\turl = git@github.com:owner/app.git\n[remote "upstream"]\n\turl = https://github.com/upstream/app\n');
  await writeFile(join(app, ".git", "HEAD"), "ref: refs/heads/main\n");
  const pushed: CatalogProjects[] = [];
  engine.listeners.add((p) => {
    if (p.type === "projects") pushed.push(p.projects);
  });
  await engine.request({ method: "conversation.create", provider: "codex", cwd: app, title: "Uno" });
  await engine.flush();
  const deadline = Date.now() + 3000;
  while (!pushed.at(-1)?.items[0]?.origin && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  expect(pushed.at(-1)?.items[0]).toMatchObject({ cwd: app, origin: "github.com/owner/app", upstream: "github.com/upstream/app", branch: "main" });
});

it("a project that left the list and comes back at the same path as another checkout is read again at once; so is a listed one at a new chat", async () => {
  // Seen on the two real Macs on 24 November: the test projects' folders were made again at the paths
  // of an hour before, and their core told them with no repository and no branch (still none 20 s
  // after their chats started): a path asked once was never asked again before the five-minute
  // refresh. A person who deletes a repository and clones another at the same path saw no relation.
  const root = await mkdtemp(join(tmpdir(), "projects-identity-again-"));
  const db = new Database(join(root, "test.sqlite"));
  const storage = Object.fromEntries(
    ["append", "list", "inventoryPage", "page", "session", "history", "turns", "questions", "outbox", "executions"].map((m) => [m, async (...a: unknown[]) => (db as any)[m](...a)]),
  ) as AsyncPersistence;
  let saved: unknown = null;
  const engine = new Engine(storage, {}, { defaultCwd: root, history: () => ({ instruction: "", env: {}, revoke() {} }), sidebar: sidebarDocument({ get: async () => saved as never, save: async (next) => void (saved = next) }) });
  await engine.init();
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await engine.request({ method: "sidebar.get" });
  const { writeFile } = await import("node:fs/promises");
  const app = join(root, "app");
  const checkout = async (repository: string, branch: string) => {
    await rm(app, { recursive: true, force: true });
    await mkdir(join(app, ".git"), { recursive: true });
    await writeFile(join(app, ".git", "config"), `[remote "origin"]\n\turl = https://github.com/${repository}\n`);
    await writeFile(join(app, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
  };
  const pushed: CatalogProjects[] = [];
  engine.listeners.add((p) => {
    if (p.type === "projects") pushed.push(p.projects);
  });
  const told = async (origin: string, branch: string) => {
    const now = () => pushed.at(-1)?.items.find((p) => p.cwd === app);
    const deadline = Date.now() + 3000;
    while (!(now()?.origin === origin && now()?.branch === branch) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    return now();
  };
  await checkout("owner/app", "main");
  const first = (await engine.request({ method: "conversation.create", provider: "codex", cwd: app, title: "Uno" })) as { id: string };
  await engine.flush();
  expect(await told("github.com/owner/app", "main")).toMatchObject({ origin: "github.com/owner/app", branch: "main", chats: 1 });
  // Its only chat is archived and the folder goes; later another repository is cloned at the same path.
  await engine.request({ method: "sidebar.apply", ops: [{ type: "chat.archive", id: first.id, archived: true }] as never });
  await engine.flush();
  await new Promise((r) => setTimeout(r, 300));
  await checkout("owner/other", "trunk");
  await engine.request({ method: "conversation.create", provider: "codex", cwd: app, title: "Due" });
  await engine.flush();
  expect(await told("github.com/owner/other", "trunk")).toMatchObject({ origin: "github.com/owner/other", branch: "trunk" });
  // A listed project whose checkout moved to another branch: a new chat there reads it again.
  await writeFile(join(app, ".git", "HEAD"), "ref: refs/heads/lavoro\n");
  await engine.request({ method: "conversation.create", provider: "codex", cwd: app, title: "Tre" });
  await engine.flush();
  expect(await told("github.com/owner/other", "lavoro")).toMatchObject({ origin: "github.com/owner/other", branch: "lavoro" });
});
