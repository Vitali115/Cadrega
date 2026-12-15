// Astra's fifth reading of 81567eeb (review-tests/fifth-fork.test.ts), as tracked tests: the fork's
// one door (forks.ts `create`), its one record, and the island reading it. As written, except V7
// (see there), the import paths, two unused imports and two `!` the typecheck asks for.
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
it("V1 an earlier admission keeps its request id while its Orchestra preferences are being read",async()=>{
  const s=await setup("current");
  const a=await s.run(s.source.id,"first cut"), b=await s.run(s.source.id,"second cut");
  const entered=gate(), release=gate();
  (s.engine as any).options.orchestraSettings={get:vi.fn(async()=>({})).mockImplementationOnce(async()=>{entered.release();await release.promise;return {};})};
  const requestId=randomUUID();
  const request=(turnId:string)=>s.engine.request({method:"fork.create",conversationId:s.source.id,turnId,requestId,mode:"current"}).then(()=>true,()=>false);
  const first=request(a.turnId);
  await entered.promise;
  let second:boolean;
  try {second=await request(b.turnId);} finally {release.release();}
  expect({first:await first,second,stored:s.db.forkOperation(requestId)?.sourceTurnId}).toEqual({first:true,second:false,stored:a.turnId});
});
it("V2 an independent second fork does not acquire the earlier outcome of its parent",async()=>{
  const s=await setup("current");
  const turn=await s.run(s.source.id,"first cut");
  const first=await s.fork(s.source.id,turn.turnId);
  const parent=s.engine.conversations.get(s.source.id)?.forkOutcome;
  expect(parent?.fork).toBe(first.conversation.id);
  const second=await s.fork(s.source.id,turn.turnId);
  expect(s.engine.conversations.get(second.conversation.id)?.forkOutcome).toBeUndefined();
});
it("V3 a failed request finishing after a Bot enters the bin cannot offer Open on the deleted Bot",async()=>{
  const s=await setup("current");
  (s.engine as any).options.botsRoot=join(s.root,"bots");
  const bot=await s.engine.request({method:"bot.create",profile:{name:"fixture"},selection:{provider:"antigravity",model:"",effort:"",fast:false}}) as Conversation;
  const entered=gate(),release=gate(),d=new NotchDeriver();
  const snap=async()=>d.update({conversations:((await s.engine.request({method:"bootstrap"})) as any).conversations,now:Date.now(),front:"somewhere-else",linked:true,online:true,usage:null,approvals:[]}).moments;
  const turn=await s.run(bot.id,"valid cut");
  await snap();
  vi.spyOn(s.storage,"forkOperation").mockImplementationOnce(async()=>{entered.release();await release.promise;throw Error("fixture");});
  const pending=s.fork(bot.id,turn.turnId).catch(e=>e);
  await entered.promise;
  try {await s.engine.request({method:"bot.delete",conversationId:bot.id});} finally {release.release();}
  expect(await pending).toBeInstanceOf(Error);
  expect(await snap()).not.toContainEqual(expect.objectContaining({conversationId:bot.id,notice:expect.objectContaining({topic:"fork-failed"})}));
});
it("V4 closing the core does not allow an admitted fork to start copying after close returns",async()=>{
  const s=await setup("current");
  const t=await s.run(s.source.id,"cut");
  const entered=gate(),release=gate();
  (s.engine as any).options.orchestraSettings={get:vi.fn(async()=>({})).mockImplementationOnce(async()=>{entered.release();await release.promise;return {};})};
  const request=s.fork(s.source.id,t.turnId).catch(e=>e);
  await entered.promise;
  let closed=false;
  const closing=s.engine.close().then(()=>{closed=true;});
  await Promise.race([closing,new Promise<void>(r=>setTimeout(r,20))]);
  const read=s.storage.forkHistory.bind(s.storage);
  const afterClose:boolean[]=[];
  vi.spyOn(s.storage,"forkHistory").mockImplementation((...args)=>{afterClose.push(closed);return read(...args);});
  release.release();await Promise.all([request,closing]);
  expect(afterClose.filter(Boolean)).toHaveLength(0);
});
it("V5 a fork result while the source works advances the journal without touching its turn or unread state",async()=>{
  const inside=gate(),finish=gate();
  const s=await setup("current",async ctx=>{if(ctx.text==="working"){inside.release();await finish.promise;}});
  const cut=await s.run(s.source.id,"first");
  const ongoing=s.run(s.source.id,"working");
  await inside.promise;
  const summary=()=>{const c=s.engine.conversations.get(s.source.id)!;return [c.state,c.runId,c.readAt,c.turnEndedAt,c.updatedAt,c.preview,c.resume];};
  let outcome:unknown;
  try {
    await s.engine.flush();
    const prior=summary(), page=s.db.page(s.source.id), session=s.db.session(s.source.id,"antigravity",s.cwd);
    expect(prior[0]).toBe("running");
    await s.fork(s.source.id,cut.turnId);
    const after=s.db.page(s.source.id);
    expect(summary()).toEqual(prior);
    expect(after.context!.seq).toBeGreaterThan(page.context!.seq);
    expect({...after,context:{...after.context,seq:0}}).toEqual({...page,context:{...page.context,seq:0}});
    expect(s.db.session(s.source.id,"antigravity",s.cwd)).toEqual(session);
    outcome=s.engine.conversations.get(s.source.id)?.forkOutcome;
  } finally {finish.release();await ongoing;}
  expect(s.engine.conversations.get(s.source.id)?.forkOutcome).toEqual(outcome);
  expect(s.observed.some(t=>t.cid===s.source.id && t.session)).toBe(true);
});
it("V6 an unread failure followed by success in one snapshot is intentionally represented only by the success",async()=>{
  const s=await setup("current"),d=new NotchDeriver();
  const read=async()=>d.update({conversations:(await s.engine.request({method:"bootstrap"}) as any).conversations,now:Date.now(),front:"elsewhere",linked:true,online:true,usage:null,approvals:[]}).moments.flatMap(m=>m.kind==="notice"?[m.notice.topic]:[]);
  const cut=await s.run(s.source.id,"cut");
  expect(await read()).toEqual([]);
  await expect(s.fork(s.source.id,"missing")).rejects.toThrow();
  expect(s.engine.conversations.get(s.source.id)?.forkOutcome?.ok).toBe(false);
  await s.fork(s.source.id,cut.turnId);
  expect(await read()).toEqual(["fork-done"]);
  expect(await read()).toEqual([]);
});
// Adapted: the proof inspected `Engine.forkRuns`, which is gone. What it documented — requests
// admitted ahead of the limit — is now refused at the one door: the limit counts whole commands,
// and a third is refused before it asks anything.
it("V7 the limit counts whole commands at the one door; when they settle the door is empty",async()=>{
  const s=await setup("current"), release=gate();
  const get=vi.fn(async()=>{await release.promise;return {};});
  (s.engine as any).options.orchestraSettings={get};
  const requests=Array.from({length:3},()=>s.fork(s.source.id,"invalid").catch(e=>e));
  try {
    await vi.waitFor(()=>expect(get).toHaveBeenCalledTimes(2));
    expect((s.engine as any).forks.pending.size).toBe(2);
    expect(await requests[2]).toEqual(expect.objectContaining({message:expect.stringContaining("Two fork operations")}));
  } finally {release.release();await Promise.all(requests);}
  expect((s.engine as any).forks.pending.size).toBe(0);
});
import { Client } from "../../client/src/index";
it("V8 a successful fork is announced even when the reset bootstrap naming its tab arrives after its outcome",async()=>{
  const s=await setup("current"), cut=await s.run(s.source.id,"cut");
  const hold=gate(),d=new NotchDeriver();
  let delayed=false;
  const client=new Client({
    request:async(cmd:any)=>{const reply=await s.engine.request(cmd);if(delayed && cmd.method==="bootstrap") await hold.promise;return reply;},
    subscribe:(listen:any)=>{s.engine.listeners.add(listen);return ()=>s.engine.listeners.delete(listen);}
  } as any,fn=>queueMicrotask(fn));
  const topics:string[]=[];
  const read=()=>{const result=d.update({conversations:client.conversations.get(),now:Date.now(),front:"other-window-chat",linked:true,online:true,usage:null,approvals:[]});
    for(const m of result.moments) if(m.kind==="notice")topics.push(m.notice.topic);};
  await client.refresh();read();delayed=true;
  const off=client.conversations.subscribe(()=>queueMicrotask(read));
  try {
    const fork=await s.fork(s.source.id,cut.turnId);
    expect(client.conversations.get().find(c=>c.id===s.source.id)?.forkOutcome).toMatchObject({ok:true,fork:fork.conversation.id});
    hold.release();
    await vi.waitFor(()=>expect(client.conversations.get().some(c=>c.id===fork.conversation.id)).toBe(true));
    await new Promise(r=>setImmediate(r));
    expect(topics.filter(t=>t==="fork-done")).toHaveLength(1);
  }finally{hold.release();off();client.dispose();}
});
