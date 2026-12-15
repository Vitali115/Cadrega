// Astra's sixth reading of 493cfad2 (review-tests/sixth-fork.test.ts), as tracked tests: every
// public fork command ends in one record (W1), nothing is written after close returns (W2), and the
// one door's close, joins, refusals and «Apri» (W3–W6). As written, but the import paths and what
// the typecheck asks for.
import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import type { Conversation, ForkMode, ForkOperation, Provider } from "@cadrega/contracts";
import { Engine } from "./engine";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter, type ProviderContext } from "../../providers/src/types";
import { WorkspaceService } from "../../workspace/src/service";
import { git } from "../../workspace/src/git";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
async function setup(mode: ForkMode, onTurn?: (ctx: ProviderContext) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "cadrega-antigravity-fork-")), cwd = join(root, "source");
  await mkdir(cwd);
  if (mode === "worktree") {
    await git(cwd, ["init", "-b", "main"]);
    await git(cwd, ["config", "user.name", "Test"]);
    await git(cwd, ["config", "user.email", "test@invalid.example"]);
    await writeFile(join(cwd, "file.txt"), "initial\n");
    await git(cwd, ["add", "."]);
    await git(cwd, ["commit", "-m", "initial"]);
  }
  const path = join(root, "test.sqlite"), db = new Database(path);
  const methods = ["append", "list", "inventoryPage", "conversation", "page", "session", "history", "turns", "questions", "outbox", "executions", "workspaceDiff", "forkOperation", "forkPoint", "forkHistory"] as const;
  const storage = Object.fromEntries(methods.map((method) => [method, async (...args: any[]) => (db[method] as (...args: any[]) => unknown).apply(db, args)])) as AsyncPersistence;
  const observed: Array<{ cid: string; session?: string; instruction: string; agents: ProviderContext["agents"] }> = [];
  const adapter: Adapter = async (c) => {
    await onTurn?.(c);
    observed.push({ cid: c.conversationId, session: c.session?.nativeId, instruction: c.instruction ?? "", agents: c.agents });
    const emitter = new TurnEmitter(c);
    emitter.session(c.session?.nativeId ?? `native-${c.provider}-${c.conversationId}`);
    if (c.provider !== "antigravity") emitter.nativeTurn({ turnId: c.turnId }, { kind: c.provider === "claude" ? "claude-assistant" : "codex-turn", id: c.turnId });
    await writeFile(join(c.cwd, "file.txt"), c.text + "\n");
    emitter.start("answer", "assistant", "Answer", c.text);
    emitter.complete("answer");
    if (c.text === "limited") throw new Error("provider usage limit");
  };
  const native = vi.fn(async (seed: { provider: Provider }) => `forked-${seed.provider}-${randomUUID()}`);
  const service = new WorkspaceService((diff) => engine.workspaceUpdated(diff));
  const engine = new Engine(storage, { antigravity: adapter, codex: adapter, claude: adapter }, {
    defaultCwd: cwd, maxRuns: 3, workspaceService: service,
    forks: { root: join(root, "forks"), native },
    history: () => ({ instruction: "", env: {}, revoke() {} }),
  });
  cleanup.push(async () => { await engine.close(); await service.close(); db.close(); await rm(root, { recursive: true, force: true }); });
  await engine.init();
  const source = await engine.request({ method: "conversation.create", cwd, provider: "antigravity" }) as Conversation;
  const run = async (cid: string, text: string, provider?: Provider) => {
    if (provider) await engine.request({ method: "conversation.configure", conversationId: cid, provider });
    const started = await engine.request({ method: "run.start", conversationId: cid, text }) as { runId: string; turnId: string };
    await engine.runs.get(cid)?.done;
    await engine.flush();
    return started;
  };
  const fork = (cid: string, turnId: string, selected = mode) => engine.request({ method: "fork.create", conversationId: cid, turnId, mode: selected, requestId: randomUUID() }) as Promise<ForkOperation>;
  return { storage, root, cwd, path, db, engine, source, run, fork, native, observed };
}

import {NotchDeriver} from "../../../apps/renderer/src/notch/derive";
function gate() {
  let release!:()=>void;
  const promise=new Promise<void>(r=>{release=r;});
  return {promise,release};
}
import { Client } from "../../client/src/index";
import { NotchBinder } from "../../../apps/renderer/src/notch/bind";
import { IslandQueue } from "../../../apps/renderer/src/island/queue";

it("W1 the public recovery of a copy being prepared by Orchestra reports its own outcome", async () => {
  const s = await setup("current");
  const cut = await s.run(s.source.id, "source", "claude");
  const source = s.engine.conversations.get(s.source.id)!;
  const root = await s.engine.request({method:"conversation.create", provider:"antigravity", cwd:s.cwd}) as Conversation;
  const copy = (s.engine as any).orchestraHost().copy;
  const requestId = randomUUID();
  const draft = await copy(source, cut.turnId, requestId, (c: Conversation) => ({
    ...c, orchestra: {parent:root.id, root:root.id, depth:1, key:"helper", context:"prompt", copyOf:source.id}
  }), true) as ForkOperation;
  expect(draft.phase).toBe("workspace_ready");
  const entered = gate(), release = gate();
  s.native.mockImplementationOnce(async () => {entered.release(); await release.promise; throw Error("simulated native session refusal");});
  const background = (s.engine as any).orchestra.nativeOf(draft.conversation.id);
  const settled = vi.spyOn(s.engine as any, "forkOutcome");
  let fromCommand: unknown, fromBackground: unknown;
  try {
    await entered.promise;
    const door = vi.spyOn((s.engine as any).forks, "create");
    const saved = await s.engine.request({method:"fork.get",requestId}) as ForkOperation;
    const recovery = s.engine.request({method:"fork.create", conversationId:saved.sourceConversationId, turnId:saved.sourceTurnId,
      requestId:saved.id, mode:saved.mode}).catch(error => error);
    await vi.waitFor(() => expect(door).toHaveBeenCalledOnce());
    release.release();
    [fromCommand, fromBackground] = await Promise.all([recovery, background]);
  } finally { release.release(); await background; }
  expect(fromCommand).toBeInstanceOf(Error);
  // Orchestra keeps why a copy has no native session in closed words (docs/archive-compatibility.md,
  // "Closed words"): the inner failure's bounded code, carried by the ForkFailure (here an Error,
  // its class); the fork operation's own record keeps its error, as before.
  expect(fromBackground).toBe("The fork could not be prepared (Error)");
  expect(s.db.forkOperation(requestId)?.phase).toBe("failed");
  expect(settled).toHaveBeenCalledTimes(1);
  expect(s.engine.conversations.get(source.id)?.forkOutcome).toMatchObject({ok:false, fork:draft.conversation.id});
});

it("W2 a cancelled pre-copy settings read cannot emit a conversation write after Engine.close returned", async () => {
  const s = await setup("current"), t = await s.run(s.source.id, "source");
  // This is the standing tree-full flag persisted when the previous settings had no room.
  (s.engine as any).update({...s.engine.conversations.get(s.source.id), orchestraFull:{at:Date.now()}});
  await s.engine.flush();
  const entered = gate(), release = gate();
  (s.engine as any).options.orchestraSettings = {get: async () => {
    entered.release(); await release.promise; return {enabled:true, total:100};
  }};
  const fetch = vi.spyOn((s.engine as any).orchestra, "forkExtra");
  const work = s.fork(s.source.id,t.turnId).catch(error => error);
  await entered.promise;
  await s.engine.close();
  expect(await work).toBeInstanceOf(Error);
  expect(s.engine.conversations.get(s.source.id)?.forkOutcome?.ok).toBe(false);
  const emitted: string[] = [];
  const append = s.storage.append.bind(s.storage);
  vi.spyOn(s.storage,"append").mockImplementation(async (...args) => {
    emitted.push(...args[0].filter(e => e.type === "conversation").map(e => e.conversation.id));
    return append(...args);
  });
  release.release();
  // Adapted (seventh round): the read ends the step with the named closing error, as the rule asks.
  await expect(fetch.mock.results[0]!.value).rejects.toThrow("shutting down");
  // Let a late write run with its real 32 ms drain timer. Keep the fixture DB open.
  await new Promise(r => setTimeout(r,75));
  expect(emitted).toEqual([]);
});

it.each(["copy","finish"] as const)("W3 close awaits the %s and one settled record shared by the earlier join", async phase => {
  const s = await setup("current"), t = await s.run(s.source.id,"source");
  const entered = gate(), release = gate();
  if (phase === "copy") {
    const original = s.storage.forkHistory.bind(s.storage);
    vi.spyOn(s.storage,"forkHistory").mockImplementationOnce(async (...args) => {
      entered.release(); await release.promise; return original(...args);
    });
  } else {
    const o = (s.engine as any).orchestra, original = o.forked.bind(o);
    vi.spyOn(o,"forked").mockImplementationOnce(async (...args) => {
      entered.release(); await release.promise; return original(...args);
    });
  }
  const request = {method:"fork.create", conversationId:s.source.id, turnId:t.turnId, requestId:randomUUID(), mode:"current"};
  const settled = vi.spyOn(s.engine as any,"forkOutcome");
  const first = s.engine.request(request);
  await entered.promise;
  const door = vi.spyOn((s.engine as any).forks,"create");
  const joined = s.engine.request(request);
  try { await vi.waitFor(() => expect(door).toHaveBeenCalledOnce()); } catch(e) { release.release(); throw e; }
  let done = false;
  const closing = s.engine.close().then(() => {done=true;});
  try {
    await expect(s.engine.request(request)).rejects.toThrow("shutting down");
    expect(done).toBe(false);
    expect(settled).not.toHaveBeenCalled();
  } finally { release.release(); await closing; }
  expect(await joined).toBe(await first);
  expect(settled).toHaveBeenCalledTimes(1);
  expect(s.db.list().find(c => c.id === s.source.id)?.forkOutcome).toMatchObject({ok:true});
});

it("W4 Open reaches the fork timeline before the reset bootstrap names its tab", async () => {
  const s = await setup("current"), t = await s.run(s.source.id,"a message copied to the fork");
  const hold = gate(), refreshes: Promise<unknown>[] = [];
  let delayed = false;
  const client = new Client({
    request: async (cmd:any) => {const result = await s.engine.request(cmd); if (delayed && cmd.method === "bootstrap") await hold.promise; return result;},
    subscribe: (fn:any) => {s.engine.listeners.add(fn); return () => s.engine.listeners.delete(fn);}
  } as any, fn => queueMicrotask(fn));
  const realRefresh = client.refresh.bind(client);
  vi.spyOn(client,"refresh").mockImplementation(() => {const p=realRefresh(); refreshes.push(p); return p;});
  const q = new IslandQueue(), d = new NotchDeriver();
  let selection: Promise<void> | undefined;
  const b = new NotchBinder(q,{open:id => {selection=client.select(id);}, openProviders:vi.fn(), stopVoice:vi.fn(), resolve:vi.fn(), more:vi.fn(), allowMore:vi.fn()});
  const read = () => b.apply(d.update({now:Date.now(),front:"elsewhere", conversations:client.conversations.get(), linked:true,online:true,usage:null,approvals:[]}),[]);
  try {
    await client.refresh(); read(); delayed=true;
    const made = await s.fork(s.source.id,t.turnId);
    read();
    const id = made.conversation.id;
    expect(client.conversations.get().some(c => c.id===id)).toBe(false);
    const outcome = client.conversations.get().find(c=>c.id===s.source.id)?.forkOutcome!;
    const card = q.get("fork:"+id)!;
    expect(card.actions![0]!.key).toBe("open:"+id+":fork-done:"+outcome.id);
    expect(outcome.forkTitle).toBe(made.conversation.title);
    card.actions![0]!.run!({} as never);
    await selection;
    expect(client.ids.get().length).toBeGreaterThan(0);
    expect(client.ids.get().every(i=>client.items.get(i)?.get().conversationId===id)).toBe(true);
  } finally { hold.release(); await Promise.allSettled(refreshes); client.dispose(); }
});

it("W5 a preference failure settles once without a copy, even with two waiters", async () => {
  const s = await setup("current"), t = await s.run(s.source.id, "source");
  const entered = gate(), release = gate(), failure = Error("fixture preference step");
  vi.spyOn((s.engine as any).orchestra, "forkExtra").mockImplementationOnce(async () => {
    entered.release(); await release.promise; throw failure;
  });
  const saved = vi.spyOn(s.storage, "forkOperation");
  const settled = vi.spyOn(s.engine as any, "forkOutcome");
  const cmd = {method:"fork.create",conversationId:s.source.id,turnId:t.turnId,requestId:randomUUID(),mode:"current"};
  const first = s.engine.request(cmd).catch(e => e);
  await entered.promise;
  const door = vi.spyOn((s.engine as any).forks, "create");
  const second = s.engine.request(cmd).catch(e => e);
  try {await vi.waitFor(() => expect(door).toHaveBeenCalledOnce());} finally {release.release();}
  expect(await first).toBe(failure);
  expect(await second).toBe(failure);
  expect(saved).not.toHaveBeenCalled();
  expect(settled).toHaveBeenCalledTimes(1);
  expect(s.engine.conversations.get(s.source.id)?.forkOutcome).toMatchObject({ok:false,open:s.source.id});
});

it("W6 refusal with a held id is recorded on the caller without modifying the other chat's reservation", async () => {
  const s = await setup("current"), t = await s.run(s.source.id, "source");
  const other = await s.engine.request({method:"conversation.create",provider:"antigravity",cwd:s.cwd}) as Conversation;
  const entered = gate(), release = gate();
  (s.engine as any).options.orchestraSettings={get:vi.fn(async()=>({})).mockImplementationOnce(async()=>{entered.release();await release.promise;return {};})};
  const cmd = {method:"fork.create",conversationId:s.source.id,turnId:t.turnId,requestId:randomUUID(),mode:"current"};
  const first = s.engine.request(cmd) as Promise<ForkOperation>;
  await entered.promise;
  try {
    await expect(s.engine.request({...cmd,conversationId:other.id})).rejects.toThrow("identity reused");
    expect(s.engine.conversations.get(s.source.id)?.forkOutcome).toBeUndefined();
    expect(s.engine.conversations.get(other.id)?.forkOutcome).toMatchObject({ok:false,open:other.id});
  } finally {release.release();}
  const fork = await first;
  expect(s.engine.conversations.get(s.source.id)?.forkOutcome).toMatchObject({ok:true,open:fork.conversation.id});
  expect(s.db.forkOperation(cmd.requestId)?.sourceConversationId).toBe(s.source.id);
});

import { Forks, type ForkCommand } from "./forks";
// The structural check (W1): every road out of the one door for a public command — one with
// `settled` — tells that command's outcome exactly once; a public command joining another public
// one shares that one's single outcome; none joins the copies' lane.
it("every road out of the door for a public command is told its outcome once", async () => {
  const held = new Map<string, () => void>();
  const storage = {
    forkOperation: (id: string) =>
      new Promise((_, reject) => held.set(id, () => reject(new Error(`fixture: ${id} failed`)))),
  };
  const forks = new Forks(storage as never, {} as never, { root: "/tmp", persist: async () => {}, ready() {}, native: async () => "unused" });
  const source = { id: "source" } as Conversation;
  const told: Array<{ who: string; ok: boolean; fork?: string }> = [];
  const command = (who: string): ForkCommand => ({ settled: async (outcome) => void told.push({ who, ...outcome }) });
  const quiet = (p: Promise<unknown>) => p.catch((e: Error) => e.message);

  // Admitted: two at once, the limit.
  const a = quiet(forks.create(source, "t", "a", "current", {}, command("a")));
  const b = quiet(forks.create(source, "t", "b", "current", {}, command("b")));
  await vi.waitFor(() => expect(held.size).toBe(2));
  // The limit: refused, told.
  expect(await quiet(forks.create(source, "t", "c", "current", {}, command("c")))).toContain("Two fork operations");
  // Another identity with a held id: refused, told.
  expect(await quiet(forks.create(source, "other-turn", "a", "current", {}, command("a-other")))).toContain("identity reused");
  // The same request: joins, told nothing of its own (the one outcome is shared).
  const aAgain = quiet(forks.create(source, "t", "a", "current", {}, command("a-again")));
  // The copies' lane holds an id: a public command of it is refused, told.
  const lane = quiet(forks.create(source, "t", "lane", "current", { lane: "copies" }));
  await vi.waitFor(() => expect(held.has("lane")).toBe(true));
  expect(await quiet(forks.create(source, "t", "lane", "current", {}, command("lane-public")))).toContain("being prepared by Orchestra");
  // Failures settle what was admitted.
  for (const fail of held.values()) fail();
  await Promise.all([a, b, aAgain, lane]);
  // Closed: refused, told.
  await forks.close();
  expect(await quiet(forks.create(source, "t", "d", "current", {}, command("d")))).toContain("shutting down");

  const count = (who: string) => told.filter((t) => t.who === who).length;
  for (const who of ["a", "b", "c", "a-other", "lane-public", "d"]) expect({ who, times: count(who) }).toEqual({ who, times: 1 });
  expect(count("a-again")).toBe(0);
  expect(told.every((t) => !t.ok)).toBe(true);
});

// Astra's sixth reading (W7, older than this branch: the same at b6209d67), as written: Orchestra's
// automatic finalisation of a fork at a start is held to its end by the core's close.
it("W7 close also drains the automatic startup finalisation of a previously ready fork", async () => {
  const s = await setup("current"), t = await s.run(s.source.id, "source");
  const engine = s.engine as any, orchestra = engine.orchestra;
  // Same persisted boundary as the project's restart test: history ready, no finalisation yet.
  const op = await engine.forks.create(s.engine.conversations.get(s.source.id),t.turnId,randomUUID(),"current",await orchestra.forkExtra("leave"));
  expect(s.db.forkOperation(op.id)?.orchestra?.done).toBeFalsy();
  const entered = gate(), release = gate();
  const turns = s.storage.turns.bind(s.storage);
  vi.spyOn(s.storage,"turns").mockImplementationOnce(async (...args) => {
    entered.release(); await release.promise; return turns(...args);
  });
  orchestra.finishForks();
  await entered.promise;
  const recovery = orchestra.forkedOps.get(op.id) as Promise<void>;
  expect(recovery).toBeDefined();
  let closed = false;
  const closing = s.engine.close().then(() => {closed=true;});
  let premature: boolean;
  try {await Promise.race([closing,new Promise<void>(resolve=>setTimeout(resolve,40))]); premature=closed;}
  finally {release.release();await Promise.all([closing,recovery]);}
  expect(s.db.forkOperation(op.id)?.orchestra?.done).toBe(true);
  expect(premature).toBe(false);
});

// Astra's seventh reading of 68fcf514 (review-tests/seventh-fork.test.ts), as tracked tests: X1, X2,
// X4 and X5 as written but for `existingCopy`, which builds on this file's engine (the proof could
// also build b6209d67's, for its comparisons).
async function existingCopy() {
  const s = await setup("current"), t = await s.run(s.source.id,"source","claude");
  const source = s.engine.conversations.get(s.source.id)!;
  const root = await s.engine.request({method:"conversation.create",provider:"antigravity",cwd:s.cwd}) as Conversation;
  const engine = s.engine as any;
  const copy = await engine.orchestraHost().copy(source,t.turnId,randomUUID(),(c:Conversation)=>({
    ...c, orchestra:{parent:root.id,root:root.id,depth:1,key:"helper",context:"prompt",copyOf:source.id}
  }),true) as ForkOperation;
  const command = {method:"fork.create",conversationId:source.id,turnId:t.turnId,requestId:copy.id,mode:"current"};
  return {s, copy, engine, command};
}

it("X1 Riprendi while the copies lane rereads an existing operation must still name its listed copy", async () => {
  const {s, copy, engine, command} = await existingCopy();
  const entered=gate(), release=gate();
  const read = s.storage.forkOperation.bind(s.storage);
  // prepareNative reads the operation and knows both ids; execute then reads the same operation again.
  vi.spyOn(s.storage,"forkOperation").mockImplementationOnce(read).mockImplementationOnce(async (...args) => {
    entered.release(); await release.promise; return read(...args);
  });
  const background = engine.orchestra.nativeOf(copy.conversation.id);
  let outcome;
  try {
    await entered.promise;
    await expect(s.engine.request(command)).rejects.toThrow("being prepared by Orchestra");
    outcome=s.engine.conversations.get(s.source.id)?.forkOutcome;
  } finally {release.release();await background;}
  expect(s.engine.conversations.has(copy.conversation.id)).toBe(true);
  expect(outcome).toMatchObject({ok:false,fork:copy.conversation.id,open:copy.conversation.id});
});

it("X2 a second recovery after a failed background preparation reuses the same copy and records success", async () => {
  const {s, copy, engine, command}=await existingCopy(), entered=gate(),release=gate();
  s.native.mockImplementationOnce(async () => {entered.release();await release.promise;throw Error("diagnostic refusal");});
  const back=engine.orchestra.nativeOf(copy.conversation.id);
  try {
    await entered.promise;
    await expect(s.engine.request(command)).rejects.toThrow("being prepared by Orchestra");
    expect(s.engine.conversations.get(s.source.id)?.forkOutcome).toMatchObject({fork:copy.conversation.id,ok:false});
  } finally {release.release();await back;}
  const retried=await s.engine.request(command) as ForkOperation;
  expect(retried.phase).toBe("ready");
  expect(s.engine.conversations.get(s.source.id)?.forkOutcome).toMatchObject({fork:copy.conversation.id,ok:true});
});

it("X4 a starting read stays in drain, but cannot start a finalisation after shutdown began", async () => {
  const s=await setup("current"), t=await s.run(s.source.id,"cut"), engine=s.engine as any;
  const op=await engine.forks.create(s.source,t.turnId,randomUUID(),"current",await engine.orchestra.forkExtra("leave"));
  const entered=gate(), release=gate(), inDrain=gate();
  const read=s.storage.forkOperation.bind(s.storage);
  vi.spyOn(s.storage,"forkOperation").mockImplementationOnce(async (...args)=>{entered.release();await release.promise;return read(...args);});
  const original=engine.orchestra.drain.bind(engine.orchestra);
  vi.spyOn(engine.orchestra,"drain").mockImplementation(()=>{inDrain.release();return original();});
  const finish=vi.spyOn(engine.orchestra,"forked");
  engine.orchestra.finishForks(); await entered.promise;
  let closed=false;
  const closing=engine.close().then(()=>{closed=true;});
  try {
    await inDrain.promise;
    expect(closed).toBe(false);
    await expect(engine.request({method:"fork.create",conversationId:s.source.id,turnId:t.turnId,requestId:op.id,mode:"current"})).rejects.toThrow("shutting down");
  } finally {release.release();await closing;}
  expect(finish).not.toHaveBeenCalled();
  expect(s.db.forkOperation(op.id)?.orchestra?.done).toBeFalsy();
});

it("X5 the copies lane admitted between stop and close is drained by the final close", async () => {
  const s=await setup("current"),t=await s.run(s.source.id,"cut");
  const engine=s.engine as any, drainEntered=gate(), finishDrain=gate();
  vi.spyOn(engine.orchestra,"drain").mockImplementation(async()=>{drainEntered.release();await finishDrain.promise;});
  const closeEntered=gate(), shut=engine.forks.close.bind(engine.forks);
  vi.spyOn(engine.forks,"close").mockImplementation(()=>{closeEntered.release();return shut();});
  let closed=false;
  const closing=engine.close().then(()=>{closed=true;});
  await drainEntered.promise;
  const entered=gate(), release=gate(),read=s.storage.forkOperation.bind(s.storage);
  vi.spyOn(s.storage,"forkOperation").mockImplementationOnce(async(...args)=>{entered.release();await release.promise;return read(...args);});
  const host=engine.orchestraHost(), copy=host.copy(s.source,t.turnId,randomUUID(),undefined,true);
  try {
    await entered.promise; finishDrain.release(); await closeEntered.promise;
    expect(closed).toBe(false);
    await expect(host.copy(s.source,t.turnId,randomUUID(),undefined,true)).rejects.toThrow("shutting down");
  } finally {release.release();finishDrain.release();await Promise.all([copy,closing]);}
  expect((await copy).phase).toBe("workspace_ready");
});

// Astra's seventh reading (X3, X7): a settings read the close crosses ends the command before it has
// written anything. As written but run on this branch's engine only (the proof also ran b6209d67's,
// where both passed and this branch's 68fcf514 failed).
it("X3 refuses a queued budget increase when closing and the just-read settings removed the budget", async () => {
  const s = await setup("current"), engine = s.engine as any;
  engine.options.orchestraSettings = { get: async () => ({ budget: 10 }) };
  await engine.orchestra.refresh();
  const entered = gate(), release = gate();
  engine.options.orchestraSettings = { get: async () => { entered.release(); await release.promise; return { budget: 0 }; } };
  const cmd = engine.request({ method: "orchestra.more", conversationId: s.source.id, budget: 5 }).catch((e: Error) => e);
  await entered.promise;
  try { await engine.close(); } finally { release.release(); }
  const result = await cmd;
  expect({ accepted: !(result instanceof Error), persisted: s.db.list().find((c) => c.id === s.source.id)?.orchestraBudgetMore })
    .toEqual({ accepted: false, persisted: undefined });
});

it("X7 cannot write an agent budget above the newly read cap after the turn and core ended", async () => {
  const s = await setup("current"), engine = s.engine as any, live = gate(), entered = gate(), release = gate();
  engine.options.orchestraSettings = { get: async () => ({ enabled: true, budget: 50 }) };
  await engine.orchestra.refresh();
  engine.adapters.antigravity = async (ctx: ProviderContext) => {
    live.release();
    await new Promise<void>((done) => ctx.signal.addEventListener("abort", () => done(), { once: true }));
  };
  await engine.request({ method: "run.start", conversationId: s.source.id, text: "fixture" });
  await live.promise;
  engine.options.orchestraSettings = { get: vi.fn(async () => ({ enabled: true, budget: 5 })).mockImplementationOnce(async () => { entered.release(); await release.promise; return { enabled: true, budget: 5 }; }) };
  const transport = new AbortController();
  const result = engine.orchestra.tool({ conversationId: s.source.id }, "orchestra_set", { budget: 20 }, transport.signal).catch((e: Error) => e);
  await entered.promise;
  try { transport.abort(); await engine.close(); } finally { release.release(); }
  const reply = await result;
  expect({ accepted: !(reply instanceof Error), persisted: s.db.list().find((c) => c.id === s.source.id)?.orchestraBudget })
    .toEqual({ accepted: false, persisted: undefined });
});

// Astra's eighth reading of 83256c70 (review-tests/eighth-core.test.ts, Y1): as written, on this branch
// only (on b6209d67 it failed the same way: older than the branch).
import { jsonFile } from "./json-file";
import { orchestraSettingsSchema } from "@cadrega/contracts";
it("Y1 a real rejected settings read during shutdown cannot persist an allowance",async()=>{
  const s=await setup("current"),engine=s.engine as any,ready=gate(),release=gate();
  const file=jsonFile(s.root,"orchestra",orchestraSettingsSchema);
  await file.save(orchestraSettingsSchema.parse({budget:10}));
  engine.options.orchestraSettings=file;
  await engine.orchestra.refresh();
  const read=file.get.bind(file);
  await writeFile(join(s.root,"orchestra.json"),"{unreadable");
  vi.spyOn(file,"get").mockImplementation(async()=>{ready.release();await release.promise;return read();});
  const action=engine.request({method:"orchestra.more",conversationId:s.source.id,budget:5}).catch((e:Error)=>e);
  await ready.promise;
  try {await engine.close();} finally {release.release();}
  const answer=await action;
  expect({accepted:!(answer instanceof Error),more:s.db.list().find(c=>c.id===s.source.id)?.orchestraBudgetMore})
    .toEqual({accepted:false,more:undefined});
});
