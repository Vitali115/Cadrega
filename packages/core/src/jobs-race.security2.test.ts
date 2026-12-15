/**
 * Second security reading of delivery 4 (t4-sicurezza.md, «Second reading (61654cda)»): the job's
 * place AFTER its gate. On a real core configured with the reserved places as server.ts gives them,
 * the asker the road's table as the fenced route calls it. The swap of the offered folder for a link
 * to a Bot's folder is done at the last moment a test can reach before the provider starts (the
 * turn's History issue, `options.history`, called in `execute` before every await that precedes the
 * adapter): what another job working in a parent folder can do with two renames. Synthetic folders only.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, realpathSync, renameSync, symlinkSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { Conversation, PeerAnswer } from "@cadrega/contracts";
import { Engine } from "./engine";
import { PeerTable } from "./peer-road";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";

const ASKER = { pin: "M".repeat(43), name: "MacBook" };
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function owner(options: { offerParent?: boolean; chatsNotYetIn?: "project" } = {}) {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "cadrega-jobs-race-"));
  const data = join(root, "data"), botsRoot = join(data, "bots"), chatsRoot = options.chatsNotYetIn ? join(root, "Sviluppo", "app", "chat-future") : join(root, "chats");
  // A folder offered to other Computers holding a project of the sidebar (Impostazioni › Computer): nested places.
  const parent = join(root, "Sviluppo"), project = join(parent, "app"), attachmentsRoot = join(data, "attachments");
  for (const dir of [data, botsRoot, ...(options.chatsNotYetIn ? [] : [chatsRoot]), project, attachmentsRoot]) await mkdir(dir, { recursive: true });
  const db = new Database(join(data, "test.sqlite"));
  const storage = new Proxy({}, { get: (_, method: keyof Database) => async (...args: any[]) => (db[method] as any).apply(db, args) }) as AsyncPersistence;
  const seen: Array<ProviderContext & { realCwd: string }> = [];
  const adapter: Adapter = async (c) => {
    // Where a provider started now would really be: its cwd resolved at this moment.
    seen.push({ ...c, realCwd: realpathSync(c.cwd) });
    const e = new TurnEmitter(c);
    e.start("a", "assistant", "Answer", "Fatto.");
    e.complete("a");
  };
  const hooks = { atTurn: undefined as undefined | ((conversationId: string) => Promise<void>) };
  const table = new PeerTable({ jobsAccepted: async () => true });
  const engine = new Engine(storage, { codex: adapter, claude: adapter }, {
    defaultCwd: project,
    botsRoot,
    chatsRoot,
    attachmentsRoot,
    history: (conversationId: string) => {
      // The race won late: the turn is admitted, its place was checked, the provider not yet started.
      const at = hooks.atTurn;
      hooks.atTurn = undefined;
      if (at) swaps.push(at(conversationId));
      // (the swap below is synchronous: it is done when this returns)
      return { instruction: "", env: {}, revoke() {} };
    },
    remoteReserved: [{ path: data, except: [join(data, "worktrees"), botsRoot, chatsRoot, join(data, "imports", "chats")] }],
    // Each job's own folders (its provider memory), as server.ts gives them.
    jobsRoot: join(data, "jobs"),
    // The parent offered to other Computers (Impostazioni › Computer), as the reader's setup describes it.
    ...(options.offerParent ? { remoteFolders: async () => { const { statSync } = await import("node:fs"); const s = statSync(parent); return { cadrega: null, added: [{ path: parent, dev: s.dev, ino: s.ino }], name: "Mac mini" }; } } : {}),
    peer: {
      table,
      computers: async () => [{ pin: ASKER.pin, name: ASKER.name }],
      offered: async () => ({ providers: [{ provider: "claude", models: [{ model: "claude-test", efforts: ["low"] }] }], defaultSelection: { provider: "claude", model: "claude-test", effort: null } }),
    },
  } as never);
  const swaps: Promise<void>[] = [];
  cleanup.push(async () => {
    await engine.close();
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  await engine.init();
  // The project is a project of the sidebar: a chat of the person's lives there.
  await engine.request({ method: "conversation.create", title: "App", cwd: project, provider: "codex" });
  const call = (verb: string, body: Record<string, unknown>) => table.call({ verb, callId: randomUUID(), body }, ASKER);
  const bot = (await engine.request({ method: "bot.create", profile: { name: "Aiutante" }, selection: { provider: "codex", model: "", effort: "" } })) as Conversation;
  /** What another job working in `parent` does: the project moved aside, a link to the Bot's folder in its place. */
  const swap = async () => swapNow();
  /** The same, in one step of this thread (two syscalls, as a `mv` and an `ln -s` in a loop elsewhere would be). */
  const swapNow = () => {
    renameSync(project, `${project}-vera`);
    symlinkSync(bot.cwd, project);
  };
  return { root, data, parent, project, bot, engine, seen, call, hooks, swap, swaps, attachmentsRoot, chatsRoot };
}

const until = async <T>(read: () => T | undefined, what: string, ms = 4000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const jobId = (a: PeerAnswer) => (a as { body: { jobChatId: string } }).body.jobChatId;

it("R1 (turned to the rule, N2 and point 2): the FIRST turn: the place is swapped for a link after its gate, before the provider starts; the place is checked again right before the adapter, the turn does not run, the job ends `failed` with `place`, nothing reaches the Bot's folder", async () => {
  // At 61654cda it read: the adapter was called with `cwd` the project and `realCwd` the Bot's folder.
  const o = await owner();
  const delegationId = randomUUID();
  const botBefore = readdirSync(o.bot.cwd).sort();
  o.hooks.atTurn = async () => o.swap();
  const a = await o.call("peer.job.start", { delegationId, askingChatId: randomUUID(), askingTitle: "Chiede", task: "lavora", place: { project: o.project } });
  expect(a).toMatchObject({ ok: true, body: { created: true } });
  const report = await until(() => o.engine.conversations.get(jobId(a))?.job?.reports[0], "the job's first report");
  await Promise.all(o.swaps);
  expect(report.status).toBe("failed");
  expect(report.failure).toMatchObject({ class: "place", message: expect.stringMatching(/^La cartella di questo lavoro è cambiata dalla sua nascita/) });
  // The provider never started: no adapter call for the job, so nothing was read or written in the Bot's folder.
  expect(o.seen.find((c) => c.conversationId === jobId(a))).toBeUndefined();
  expect(readdirSync(o.bot.cwd).sort()).toEqual(botBefore);
});

it("R2 (turned to the rule, point 2): a LATER turn: the place is checked again; after the swap, the asker's next words do not run, the job ends `failed` with `place`", async () => {
  // At 61654cda it read: the second turn's `realCwd` was the Bot's folder.
  const o = await owner();
  const delegationId = randomUUID();
  const a = await o.call("peer.job.start", { delegationId, askingChatId: randomUUID(), askingTitle: "Chiede", task: "lavora", place: { project: o.project } });
  expect(a.ok).toBe(true);
  const first = await until(() => o.seen.find((c) => c.conversationId === jobId(a)), "the first turn");
  expect(first.realCwd).toBe(realpathSync(o.project));
  // The adapter is handed the real path.
  expect(first.cwd).toBe(realpathSync(o.project));
  await until(() => !o.engine.runs.get(jobId(a)) || undefined, "the first turn's end");
  await o.swap();
  const sent = await o.call("peer.job.send", { delegationId, sendId: randomUUID(), text: "continua" });
  expect(sent.ok).toBe(true);
  const report = await until(() => o.engine.conversations.get(jobId(a))?.job?.reports[1], "the second report");
  expect(report.failure?.class).toBe("place");
  expect(o.seen.filter((c) => c.conversationId === jobId(a))).toHaveLength(1);
  // The job's own state says it failed.
  const state = await o.call("peer.job.state", { delegationId, afterSeq: 0 });
  expect(state).toMatchObject({ ok: true, body: { phase: "failed" } });
});

it("N2 (a): offered folders do not nest for jobs: a project inside an offered folder is not offered, a start naming it is refused with words that name the outer one; the outer folder is the place", async () => {
  const o = await owner({ offerParent: true });
  // What peer.catalog says as `folders` (the engine's one function, peer-wiring.ts).
  const folders = await o.engine.jobFolders();
  expect(folders.projects.map((p) => p.cwd)).toEqual([realpathSync(o.parent)]);
  // The default place (the project) sits inside the offered folder: not offered either.
  expect(folders.defaultCwd).toBeNull();
  const refused = await o.call("peer.job.start", { delegationId: randomUUID(), askingChatId: randomUUID(), askingTitle: "Chiede", task: "lavora", place: { project: o.project } });
  expect(refused).toMatchObject({ ok: false, refusal: { reason: "place", words: "Questa cartella sta dentro un'altra cartella offerta, «Sviluppo»: nomina quella. Un lavoro lavora in una cartella offerta, mai in una che sta dentro un'altra." } });
  const outer = await o.call("peer.job.start", { delegationId: randomUUID(), askingChatId: randomUUID(), askingTitle: "Chiede", task: "lavora", place: { project: o.parent } });
  expect(outer).toMatchObject({ ok: true });
  const ran = await until(() => o.seen.find((c) => c.conversationId === jobId(outer)), "the job in the outer folder");
  expect(ran.cwd).toBe(realpathSync(o.parent));
});

it("point 2: a job with no place named works in its own fresh folder at every turn (under the chats' root by design)", async () => {
  const o = await owner();
  // No default place: the sidebar's default is the project; a job naming none gets that default, so make one with none.
  const delegationId = randomUUID();
  const a = await o.call("peer.job.start", { delegationId, askingChatId: randomUUID(), askingTitle: "Chiede", task: "lavora" });
  expect(a.ok).toBe(true);
  await until(() => o.engine.conversations.get(jobId(a))?.job?.reports[0], "the first report");
  await o.call("peer.job.send", { delegationId, sendId: randomUUID(), text: "continua" });
  const second = await until(() => o.engine.conversations.get(jobId(a))?.job?.reports[1], "the second report");
  expect(second.status).toBe("completed");
  expect(o.engine.conversations.get(jobId(a))!.job!.place).toMatch(/^\d+:\d+$/);
});

it("R3 (the owner's change of course, 29 Nov): a job's turn is given the folder of the chats' attachments and a managed terminal, as the person's own chat", async () => {
  // At 61654cda it read that a job was given the attachments' root; N1 had taken it away; the owner gives it back.
  const o = await owner();
  const a = await o.call("peer.job.start", { delegationId: randomUUID(), askingChatId: randomUUID(), askingTitle: "Chiede", task: "lavora", place: { project: o.project } });
  const ran = await until(() => o.seen.find((c) => c.conversationId === jobId(a)), "the job's turn");
  expect(ran.attachmentsRoot).toBe(o.attachmentsRoot);
  // The terminal's route answers a job's agent as a chat's (this test core has no terminals: its own words).
  await expect(o.engine.request({ method: "terminal.open", conversationId: jobId(a), command: "echo da un lavoro" }, undefined, undefined, undefined, "agent")).rejects.toThrow(/Terminali non disponibili/);
});

it("point 5 (the owner's change of course): a job's mode is changeable from its chat's picker, as any chat's", async () => {
  const o = await owner();
  const a = await o.call("peer.job.start", { delegationId: randomUUID(), askingChatId: randomUUID(), askingTitle: "Chiede", task: "lavora", place: { project: o.project } });
  const ran = await until(() => o.seen.find((c) => c.conversationId === jobId(a)), "the job's turn");
  // An asker that sends no level (as this one): «ask».
  expect(ran.permissionMode).toBe("ask");
  await expect(o.engine.request({ method: "permissions.configure", conversationId: jobId(a), provider: "claude", mode: "fullAccess" })).resolves.toBeDefined();
  expect(o.engine.conversations.get(jobId(a))!.permissions).toMatchObject({ claude: "fullAccess" });
});

it("a core root that does not exist YET is still a root: a folder that will contain it is not offered, and is refused «above»", async () => {
  const o = await owner({ chatsNotYetIn: "project" });
  const { existsSync } = await import("node:fs");
  expect(existsSync(o.chatsRoot)).toBe(false);
  const folders = await o.engine.jobFolders();
  expect(folders.projects.map((p) => p.cwd)).not.toContain(realpathSync(o.project));
  expect(folders.defaultCwd).toBeNull();
  await expect(o.engine.admitJobPlace(o.project)).rejects.toThrow(/contiene cartelle che Cadrega tiene per sé/);
  // Spelled with another case, the same folder on macOS: refused the same.
  if (process.platform === "darwin") await expect(o.engine.admitJobPlace(o.project.toUpperCase())).rejects.toThrow();
});

it("N5: the folders offered for jobs are kept a few seconds and read once for calls at once; a change of the projects drops them; the gate still stats the place it admits", async () => {
  const o = await owner();
  // The sidebar's default folder settles once the core has read its projects: the key includes it.
  await until(() => (o.engine as unknown as { projectsNow(): { projects: { defaultCwd?: string | null } } }).projectsNow().projects.defaultCwd || undefined, "the default folder");
  const [a, b] = await Promise.all([o.engine.jobFolders(), o.engine.jobFolders()]);
  expect(a).toBe(b);
  expect(a.projects.map((p) => p.cwd)).toEqual([realpathSync(o.project)]);
  // Asked again with nothing changed: the same reading, no folder stat'd again.
  expect(await o.engine.jobFolders()).toBe(a);
  // The project moves away: whatever the kept offer says, the gate admits nothing that is not there.
  renameSync(o.project, `${o.project}-altrove`);
  await expect(o.engine.admitJobPlace(o.project)).rejects.toThrow(/non offre quella cartella/);
  // A new project in the sidebar changes the key: read again at once.
  const other = join(o.root, "Altro");
  await mkdir(other);
  await o.engine.request({ method: "conversation.create", title: "Altro", cwd: other, provider: "codex" });
  expect((await o.engine.jobFolders()).projects.map((p) => p.cwd)).toEqual([realpathSync(other)]);
});

it("the third reading: each job's provider is given a memory folder of ITS OWN under the core's data (owner-only, never in its place, never another job's), and no job can work there", async () => {
  const o = await owner();
  const a = await o.call("peer.job.start", { delegationId: randomUUID(), askingChatId: randomUUID(), askingTitle: "Chiede", task: "uno", place: { project: o.project } });
  const b = await o.call("peer.job.start", { delegationId: randomUUID(), askingChatId: randomUUID(), askingTitle: "Chiede", task: "due", place: { project: o.project } });
  const first = await until(() => o.seen.find((c) => c.conversationId === jobId(a)), "the first job's turn");
  const second = await until(() => o.seen.find((c) => c.conversationId === jobId(b)), "the second job's turn");
  expect(first.job?.memory).toBe(join(o.data, "jobs", jobId(a), "memory"));
  expect(second.job?.memory).toBe(join(o.data, "jobs", jobId(b), "memory"));
  const { statSync } = await import("node:fs");
  for (const dir of [join(o.data, "jobs"), join(o.data, "jobs", jobId(a)), first.job!.memory!]) expect(statSync(dir).mode & 0o777).toBe(0o700);
  expect(first.job!.memory!.startsWith(realpathSync(o.project))).toBe(false);
  // The person's own chat is given none.
  const mine = (await o.engine.request({ method: "conversation.create", title: "Mia", cwd: o.project, provider: "claude" })) as Conversation;
  await o.engine.request({ method: "run.start", conversationId: mine.id, text: "ciao" });
  expect((await until(() => o.seen.find((c) => c.conversationId === mine.id), "the person's turn")).job).toBeUndefined();
  // The jobs' folders are a core root: never a job's place.
  await expect(o.engine.admitJobPlace(join(o.data, "jobs", jobId(a)))).rejects.toThrow();
});
