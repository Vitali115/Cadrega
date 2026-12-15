import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readFile, readdir, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { atomicWrite } from "../../shared/src/io";
import { createChatWorktree, worktreeCommit, worktreeGit, worktreeSource, worktreeSubfolder } from "./git-branch";

export interface OrchestraWorktreeRequest {
  worktreesRoot: string;
  id: string;
  parentId: string;
  key: string;
  cwd: string;
  expectedHead?: string;
  projectless?: boolean;
}

export interface OrchestraWorkspace {
  cwd: string;
  projectCwd: string;
  worktree: string;
  branch: string;
  baseOid: string;
  operationId: string;
}

const uuid = z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
const manifestSchema = z.object({
  id: uuid, parentId: z.string().min(1), key: z.string(), operationId: uuid,
  repo: z.string(), projectCwd: z.string(), worktree: z.string(), cwd: z.string(),
  branch: z.string(), baseOid: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  state: z.enum(["prepared", "created", "bound"]),
  identity: z.string().optional(),
});
export type OrchestraWorktreeManifest = Readonly<z.infer<typeof manifestSchema>>;
/** Only "unused" after a durable lookup of both chat and path authorizes compensation. */
export type WorktreeUsage = "bound" | "unused" | "unknown" | "in-use";
export type InspectWorktree = (record: OrchestraWorktreeManifest) => WorktreeUsage | Promise<WorktreeUsage>;
export type WorktreeRecovery = { id: string; state: "bound" | "removed" | "preserved"; reason?: string };

const journal = ".cadrega-orchestra";
const file = (root: string, id: string) => join(root, journal, uuid.parse(id) + ".json");
const pathFor = (root: string, id: string) => join(root, "cadrega-orch-" + id);
const ref = (m: OrchestraWorktreeManifest) => "refs/heads/" + m.branch;
const unsafe = () => new Error("Worktree Orchestra non verificabile. Conservato per verifica manuale.");

function branchBase(key: string, id: string) {
  const hint = key.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-/, "").slice(0, 24).replace(/-$/, "");
  return "cadrega/orch-" + (hint || "task") + "-" + id.replaceAll("-", "").slice(0, 12);
}

async function entry(path: string) {
  return lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

// The engine owns the root. Reject symlinks at either managed directory, including dangling links.
async function storage(worktreesRoot: string, create: boolean) {
  if (!worktreesRoot || !isAbsolute(worktreesRoot)) throw new Error("Cartella dei worktree non disponibile");
  if (create) await mkdir(worktreesRoot, { recursive: true, mode: 0o700 });
  const dir = await entry(worktreesRoot);
  if (!dir && !create) return;
  if (!dir?.isDirectory()) throw unsafe();
  const root = await realpath(worktreesRoot);
  const logs = join(root, journal);
  if (create) await mkdir(logs, { recursive: true, mode: 0o700 });
  const info = await entry(logs);
  if (!info && !create) return;
  if (!info?.isDirectory() || await realpath(logs) !== logs) throw unsafe();
  return root;
}

async function identity(path: string) {
  const info = await entry(path);
  if (!info?.isDirectory() || await realpath(path) !== path) throw unsafe();
  return [info.dev, info.ino, info.birthtimeNs].join(":");
}

async function readRecord(root: string, id: string) {
  const path = file(root, id);
  const info = await entry(path);
  if (info === undefined) return;
  if (!info.isFile() || info.size > 64_000n) throw unsafe();
  const m = manifestSchema.parse(JSON.parse(await readFile(path, "utf8")));
  const sub = relative(m.repo, m.projectCwd);
  const base = branchBase(m.key, m.id);
  if (m.id !== id || m.worktree !== pathFor(root, id) || !isAbsolute(m.repo) ||
      !isAbsolute(m.projectCwd) || isAbsolute(sub) || sub === ".." || sub.startsWith(".." + sep) ||
      m.cwd !== join(m.worktree, sub) ||
      (m.branch !== base && !Array.from({ length: 20 }, (_, i) => base + "-" + (i + 1)).includes(m.branch)))
    throw unsafe();
  return Object.freeze(m);
}

async function reserve(root: string, m: OrchestraWorktreeManifest) {
  // Publish a complete prepared record exclusively, including against a concurrent process.
  const path = file(root, m.id);
  const temp = path + "." + m.operationId + ".tmp";
  await writeFile(temp, JSON.stringify(m), { flag: "wx", mode: 0o600, flush: true });
  try {
    await link(temp, path);
  } finally {
    await unlink(temp);
  }
}

async function transition(root: string, before: OrchestraWorktreeManifest, patch: Partial<OrchestraWorktreeManifest>) {
  const current = await readRecord(root, before.id);
  if (!current || current.operationId !== before.operationId || current.state !== before.state ||
      current.identity !== before.identity) throw unsafe();
  const next = Object.freeze({ ...before, ...patch });
  await atomicWrite(file(root, before.id), JSON.stringify(next));
  return next;
}

// The starter serializes by parent/key. Serialize here by reserved chat UUID as well,
// so a retry, bind and startup reconciliation cannot race one another in this core.
const lanes = new Map<string, Promise<void>>();
async function serialized<T>(id: string, run: () => Promise<T>) {
  const previous = lanes.get(id);
  let release!: () => void;
  const lane = new Promise<void>(resolve => { release = resolve; });
  lanes.set(id, lane);
  try {
    await previous;
    return await run();
  } finally {
    release();
    if (lanes.get(id) === lane) lanes.delete(id);
  }
}

async function registry(repo: string) {
  const list = await worktreeGit(repo, "worktree", "list", "--porcelain", "-z");
  return list.split("\0\0").filter(Boolean).map(block => block.split("\0"));
}

async function chooseBranch(repo: string, worktree: string, base: string) {
  const entries = await registry(repo);
  if (entries.some(r => r.includes("worktree " + worktree)) || await entry(worktree)) throw unsafe();
  const refs = new Set((await worktreeGit(repo, "for-each-ref", "--format=%(refname)", "refs/heads/" + base + "*")).split("\n"));
  for (let i = 0; i <= 20; i++) {
    const branch = i ? base + "-" + i : base;
    const name = "refs/heads/" + branch;
    if (!refs.has(name) && !entries.some(r => r.includes("branch " + name))) return branch;
  }
  throw new Error("Nessun nome di ramo Orchestra disponibile");
}

async function verify(m: OrchestraWorktreeManifest, initial: boolean) {
  if (!m.identity || await identity(m.worktree) !== m.identity ||
      !(await entry(join(m.worktree, ".git")))?.isFile()) throw unsafe();
  const entries = await registry(m.repo);
  const row = entries.find(r => r.includes("worktree " + m.worktree));
  if (!row || (await worktreeSource(m.worktree)).top !== m.worktree) throw unsafe();
  const common = async (cwd: string) => realpath((await worktreeGit(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir")).replace(/\r?\n$/, ""));
  if (await common(m.repo) !== await common(m.worktree)) throw unsafe();
  // A .git file copied from a sibling checkout shares the common directory but points back elsewhere.
  const gitDir = (await worktreeGit(m.worktree, "rev-parse", "--absolute-git-dir")).replace(/\r?\n$/, "");
  const back = (await readFile(join(gitDir, "gitdir"), "utf8")).replace(/\r?\n$/, "");
  if (await realpath(resolve(gitDir, back)) !== join(m.worktree, ".git")) throw unsafe();
  if (initial && (!row.includes("HEAD " + m.baseOid) || !row.includes("branch " + ref(m)) ||
      row.some(line => /^(locked|prunable)\b/.test(line)) ||
      entries.some(r => r !== row && r.includes("branch " + ref(m))) ||
      await worktreeCommit(m.worktree) !== m.baseOid ||
      (await worktreeGit(m.worktree, "symbolic-ref", "--no-recurse", "HEAD")).trim() !== ref(m))) throw unsafe();
}

async function checkCwd(m: OrchestraWorktreeManifest, create = false) {
  await worktreeSubfolder(m.worktree, relative(m.worktree, m.cwd), create);
  if (m.cwd !== m.worktree && (await worktreeSource(m.cwd)).top !== m.worktree) throw unsafe();
}

async function clean(m: OrchestraWorktreeManifest, removing = false) {
  if (removing) {
    // Git status omits untracked empty directories and may trust assume-unchanged or
    // skip-worktree entries. Only the indexed hierarchy and the recreated cwd are ours.
    const files = await worktreeGit(m.worktree, "ls-files", "-v", "-z");
    const directories = new Set<string>();
    function include(dir: string) {
      while (dir !== m.worktree && !directories.has(dir)) {
        directories.add(dir);
        dir = dirname(dir);
      }
    }
    include(m.cwd);
    for (const row of files.split("\0")) {
      if (!row) continue;
      if (!row.startsWith("H ")) throw unsafe();
      include(dirname(join(m.worktree, row.slice(2))));
    }
    const scan = [m.worktree];
    for (const dir of scan) {
      for (const item of await readdir(dir, { withFileTypes: true })) {
        if (!item.isDirectory()) continue;
        const path = join(dir, item.name);
        if (!directories.has(path)) throw unsafe();
        scan.push(path);
      }
    }
  }
  const status = await worktreeGit(m.worktree, "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
    "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none");
  if (status) throw unsafe();
}

function workspace(m: OrchestraWorktreeManifest): OrchestraWorkspace {
  const { cwd, projectCwd, worktree, branch, baseOid, operationId } = m;
  return { cwd, projectCwd, worktree, branch, baseOid, operationId };
}

/** Before each admission. A bound chat may have made commits or switched branch. Never recreate its cwd. */
export async function verifyOrchestraWorktree(place: OrchestraWorkspace) {
  const root = await storage(dirname(place.worktree), false);
  if (!root) throw unsafe();
  const id = basename(place.worktree).replace(/^cadrega-orch-/, "");
  const m = await readRecord(root, id);
  if (!m || m.operationId !== place.operationId || m.worktree !== place.worktree || m.cwd !== place.cwd ||
      m.branch !== place.branch || m.baseOid !== place.baseOid || m.projectCwd !== place.projectCwd) throw unsafe();
  await verify(m, m.state !== "bound");
  await checkCwd(m);
}

/** Cheap preflight for a score, without reserving or pinning a task's base. */
export async function preflightOrchestraWorktree(options: Pick<OrchestraWorktreeRequest, "cwd" | "worktreesRoot" | "projectless">) {
  if (options.projectless || !options.cwd) throw new Error("Un worktree richiede un progetto");
  await storage(options.worktreesRoot, false);
  const source = await worktreeSource(options.cwd);
  const head = await worktreeCommit(source.top);
  return { ...source, head };
}

/** Local prompt/history or detached chat only. Fork continues to use its own historical checkpoint. */
export async function prepareOrchestraWorktree(options: OrchestraWorktreeRequest): Promise<OrchestraWorkspace> {
  const { id, parentId, key, expectedHead } = options;
  uuid.parse(id);
  if (!parentId) throw unsafe();
  return serialized(id, async () => {
    const { top, projectCwd, relativeCwd, head } = await preflightOrchestraWorktree(options);
    const root = (await storage(options.worktreesRoot, true))!;
    const worktree = pathFor(root, id);
    let m = await readRecord(root, id);
    if (m) {
      if (m.parentId !== parentId || m.key !== key || m.projectCwd !== projectCwd ||
          m.repo !== top || (expectedHead !== undefined && expectedHead !== m.baseOid)) throw unsafe();
      if (m.state !== "prepared" || await entry(join(worktree, ".git"))) {
        await verify(m, m.state !== "bound");
        if (m.state !== "bound") await clean(m);
        await checkCwd(m, m.state === "prepared");
        if (m.state === "prepared") m = await transition(root, m, { state: "created" });
        return workspace(m);
      }
    } else {
      const baseOid = expectedHead === undefined ? head : await worktreeCommit(top, expectedHead);
      const branch = await chooseBranch(top, worktree, branchBase(key, id));
      m = Object.freeze({
        id, parentId, key, repo: top, projectCwd, worktree, cwd: join(worktree, relativeCwd),
        branch, baseOid, state: "prepared", operationId: randomUUID(),
      });
      await reserve(root, m);
    }
    let record: OrchestraWorktreeManifest = m;
    await createChatWorktree({
      cwd: projectCwd, worktreesRoot: root, id, requireCommit: true,
      operation: {
        branch: record.branch, baseOid: record.baseOid,
        async beforeAdd(place) {
          if (place.worktree !== worktree || place.cwd !== record.cwd || place.projectCwd !== record.projectCwd) throw unsafe();
          if (!record.identity) {
            // Reserve even an empty directory exclusively. Persist its identity before Git can populate it.
            await mkdir(worktree, { mode: 0o700 });
            record = await transition(root, record, { identity: await identity(worktree) });
          }
          if (await identity(worktree) !== record.identity || (await readdir(worktree)).length) throw unsafe();
        },
        async afterAdd() {
          await verify(record, true);
          await checkCwd(record);
          await clean(record);
          record = await transition(root, record, { state: "created" });
        },
        // Still inside creation, before the caller can see or bind this workspace.
        async compensate() {
          await removeUnused(root, record, () => "unused");
        },
      },
    });
    return workspace(record);
  });
}

/** Call only after flushing the chat and row together, before admitting the first turn. */
export async function bindOrchestraWorktree(worktreesRoot: string, id: string, operationId: string) {
  return serialized(id, async () => {
    const root = await storage(worktreesRoot, false);
    const m = root && await readRecord(root, id);
    if (!root || !m || m.operationId !== operationId || m.state === "prepared") throw unsafe();
    if (m.state !== "bound") await transition(root, m, { state: "bound" });
  });
}

async function removeUnused(root: string, m: OrchestraWorktreeManifest, inspect: InspectWorktree) {
  if (m.state === "bound") throw unsafe();
  const checkUnused = async () => {
    const latest = await readRecord(root, m.id);
    if (!latest || latest.operationId !== m.operationId || latest.state !== m.state ||
        latest.identity !== m.identity) throw unsafe();
    const usage = await inspect(latest);
    if (usage === "bound") await transition(root, latest, { state: "bound" });
    if (usage !== "unused") throw unsafe();
  };
  if (m.state === "prepared" && !(await entry(join(m.worktree, ".git")))) {
    const rows = await registry(m.repo);
    if (rows.some(row => row.includes("worktree " + m.worktree)) ||
        (await worktreeGit(m.repo, "for-each-ref", "--format=%(refname)", ref(m))).trim()) throw unsafe();
    await checkUnused();
    if (await entry(m.worktree)) {
      if (await identity(m.worktree) !== m.identity) throw unsafe();
      await rmdir(m.worktree); // Only our empty, never populated reservation.
    }
  } else {
    await checkUnused();
    await verify(m, true);
    await clean(m, true);
    if (await identity(m.worktree) !== m.identity) throw unsafe();
    await worktreeGit(m.repo, "worktree", "remove", m.worktree);
    const rows = await registry(m.repo);
    if (await entry(m.worktree) || rows.some(row => row.includes("worktree " + m.worktree) ||
        row.includes("branch " + ref(m)))) throw unsafe();
    // Compare and delete only our initial, unmoved direct ref.
    const tip = await worktreeGit(m.repo, "for-each-ref", "--format=%(refname) %(objectname) %(symref)", ref(m));
    if (tip.trim() !== ref(m) + " " + m.baseOid) throw unsafe();
    await worktreeGit(m.repo, "update-ref", "--no-deref", "-d", ref(m), m.baseOid);
  }
  await unlink(file(root, m.id));
}

/** Startup before restarting the DAG, or one failed operation after the persistence barrier.
 * A missing, conflicting or unreadable DB/checkout is never evidence that deletion is safe. */
export async function reconcileOrchestraWorktrees(
  worktreesRoot: string,
  inspect: InspectWorktree,
  onlyId?: string,
): Promise<WorktreeRecovery[]> {
  const root = await storage(worktreesRoot, false);
  if (!root) return [];
  const ids = onlyId ? [uuid.parse(onlyId)] :
    (await readdir(join(root, journal))).filter(n => n.endsWith(".json")).map(n => n.slice(0, -5)).sort();
  const results: WorktreeRecovery[] = [];
  for (const id of ids) {
    await serialized(id, async () => {
      try {
        const m = await readRecord(root, id);
        if (!m) return;
        const usage = m.state === "bound" ? "bound" : await inspect(m);
        if (usage === "bound") {
          if (m.state !== "bound") await transition(root, m, { state: "bound" });
          await verify(m, false);
          await checkCwd(m);
          results.push({ id, state: "bound" });
        } else if (usage === "unused") {
          await removeUnused(root, m, inspect);
          results.push({ id, state: "removed" });
        } else {
          results.push({ id, state: "preserved", reason: usage });
        }
      } catch (error) {
        results.push({ id, state: "preserved", reason: error instanceof Error ? error.message : "unknown" });
      }
    });
  }
  return results;
}
