// GPT-6.2 Sol's twelve tests of the continuity's design on the line f99f010b (worktree
// verifica-continuita, untracked there), adapted to wire 4 as the design's table «Le cinque prove
// rosse di Sol» says: the stimuli name their subjects (a read its observed outcome, a Stop its run,
// a queue command its chat), the reading's assertions are on `outcome`/`seen`, and the orders that
// made the five red are kept. The legacy launcher test now attests the opposite of what it showed.
import { afterEach, expect, it, vi } from "vitest";
import { setImmediate as tick } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { Conversation, Event, QueuedMessage } from "@cadrega/contracts";
import { applySidebarOp, sidebarStateSchema } from "../../contracts/src/sidebar-state";
import { wireRefusal } from "../../connect/src/session";
import { Database } from "../../persistence/src/database";
import type { AsyncPersistence } from "../../persistence/src/client";
import { TurnEmitter, type Adapter } from "../../providers/src/types";
import { Engine } from "./engine";
import { CatalogHub } from "./catalog-stream";
import { AttachmentStore } from "./attachments";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanup.splice(0)) await fn();
});
const fixtureRoot = process.cwd();
const selection = { provider: "codex" as const, model: "", effort: "", fast: false };
function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { open, wait };
}
async function fixture(adapter: Adapter, beforeAppend?: (events: Event[]) => Promise<void>) {
  const db = new Database(":memory:");
  // Adapted (D2): a launch asks the storage whether its archive binds launches (`launchIndexed`).
  const methods = ["append","list","inventoryPage","conversation","page","session","history","turns","questions","outbox","executions","forkOperation","launchIndexed"] as const;
  const storage = Object.fromEntries(methods.map((method) => [
    method, async (...args: unknown[]) => {
      if (method === "append") await beforeAppend?.(args[0] as Event[]);
      return (db[method] as (...a: unknown[]) => unknown).apply(db,args);
    },
  ])) as AsyncPersistence;
  const engine = new Engine(storage,{codex:adapter},{
    defaultCwd: fixtureRoot,
    history: () => ({ instruction:"Synthetic review", env:{}, revoke(){} }),
  });
  await engine.init();
  cleanup.push(async () => { await engine.close(); db.close(); });
  return {engine,db};
}
const create = (e: Engine) => e.request({method:"conversation.create",cwd:fixtureRoot,provider:"codex"}) as Promise<Conversation>;
const start = (e: Engine, id:string, text:string) =>
  e.request({method:"run.start",conversationId:id,text}) as Promise<{runId:string;turnId:string}>;
async function settle(e: Engine,id:string) {
  await e.runs.get(id)?.done;
  await e.flush();
}
async function queue(e: Engine,chat:string,text:string) {
  return e.request({method:"queue.add",id:crypto.randomUUID(),conversationId:chat,text,attachments:[],selection}) as Promise<QueuedMessage>;
}
const say: Adapter = async (ctx) => {
  const out = new TurnEmitter(ctx);
  out.start("answer","assistant","Synthetic answer");
  out.delta("answer","a");
  out.complete("answer");
};

it("RED p5 delayed read of ending 100 leaves ending 120 unread", async () => {
  const {engine,db}=await fixture(say);
  const chat=await create(engine);
  const clock=vi.spyOn(Date,"now").mockReturnValue(100);
  await start(engine,chat.id,"first");
  await settle(engine,chat.id);
  expect(db.list()[0]?.turnEndedAt).toBe(100);
  // The visit saw ending 100: the outcome the chat showed then. Its reading travels late.
  const shown=engine.conversations.get(chat.id)!.outcome!;
  expect(shown).toBe(1);
  const command={method:"conversation.read",conversationId:chat.id,through:shown};
  clock.mockReturnValue(120);
  await start(engine,chat.id,"next");
  await settle(engine,chat.id);
  expect(db.list()[0]?.turnEndedAt).toBe(120);
  clock.mockReturnValue(130);
  expect(await engine.request(command)).toEqual({outcome:2,seen:1});
  // Ending 120 stays unread, as the journal holds it.
  expect(db.list()[0]).toMatchObject({outcome:2,seen:1});
  expect(db.list()[0]?.readAt ?? -1).toBeLessThan(120);
});

it("RED p5 two turns ending within the same millisecond still leave a new answer unread", async () => {
  const {engine,db}=await fixture(say);
  const chat=await create(engine);
  vi.spyOn(Date,"now").mockReturnValue(100);
  await start(engine,chat.id,"first");
  await settle(engine,chat.id);
  await engine.request({method:"conversation.read",conversationId:chat.id,through:engine.conversations.get(chat.id)!.outcome!});
  await start(engine,chat.id,"second");
  await settle(engine,chat.id);
  const row=db.list()[0]!;
  expect(db.turns(chat.id)).toHaveLength(2);
  // Two ends within one millisecond are two outcomes: the second is unread.
  expect(row.turnEndedAt).toBe(100);
  expect([row.outcome,row.seen]).toEqual([2,1]);
  expect(row.outcome!).toBeGreaterThan(row.seen!);
});

it("RED p5 late Stop for A cannot stop B started from the queue", async () => {
  const admitA=gate(), finishA=gate(), admitB=gate(), finishB=gate();
  let calls=0, abortedB=false;
  const {engine}=await fixture(async (ctx) => {
    if (++calls===1) { admitA.open(); await finishA.wait; return; }
    ctx.signal.addEventListener("abort",()=>{abortedB=true;finishB.open();},{once:true});
    admitB.open();
    await finishB.wait;
  });
  const chat=await create(engine);
  const stopped=vi.spyOn((engine as unknown as {orchestra:{personStopped(id:string):void}}).orchestra,"personStopped");
  try {
    const a=await start(engine,chat.id,"A");
    await admitA.wait;
    // The Stop drawn for A names A's run: wire 4's subject.
    const delayed={method:"run.cancel",conversationId:chat.id,target:{kind:"run",runId:a.runId}};
    const queued=await queue(engine,chat.id,"B");
    finishA.open();
    await settle(engine,chat.id);
    const sent=await engine.request({method:"queue.send",conversationId:chat.id,id:queued.id,revision:queued.revision,mode:"next_turn"}) as QueuedMessage;
    await admitB.wait;
    expect(sent.runId).not.toBe(a.runId);
    expect(await engine.request(delayed)).toEqual({cancelled:false,stop:"gone"});
    expect(abortedB).toBe(false);
    expect(engine.runs.get(chat.id)?.id).toBe(sent.runId);
    // No side effect: the started chats' answers do not wait, nothing admitted was touched.
    expect(stopped).not.toHaveBeenCalled();
    expect(engine.conversations.get(chat.id)?.state).toBe("running");
  } finally {
    finishA.open();
    finishB.open();
  }
});

it("p5 queued new turn reaches the adapter only after the durable turn row",async()=>{
  const committing=gate(), commit=gate();
  let calls=0;
  const {engine,db}=await fixture(async()=>{calls++;},async(events)=>{
    if (events.some(e=>e.type==="turn.started")) {
      committing.open();
      await commit.wait;
    }
  });
  const chat=await create(engine);
  const queued=await queue(engine,chat.id,"message");
  const sending=engine.request({method:"queue.send",conversationId:chat.id,id:queued.id,revision:queued.revision,mode:"next_turn"});
  try {
    await committing.wait;
    // Give the adapter's async preparation work a chance to run up to the barrier.
    for (let i=0;i<4;i++) await tick();
    expect(db.outbox(queued.id)[0]?.state).toBe("sending");
    expect(db.turns(chat.id)).toHaveLength(0);
    expect(calls).toBe(0);
  } finally {
    commit.open();
  }
  await sending;
  await settle(engine,chat.id);
  expect(db.turns(chat.id)[0]?.inputQueueId).toBe(queued.id);
  expect(calls).toBe(1);
});

it("p5 recovery separates queued, sending with admission, and sending without admission", async () => {
  const {engine,db}=await fixture(say);
  const chat=await create(engine);
  const committed=await queue(engine,chat.id,"one");
  await engine.request({method:"queue.send",conversationId:chat.id,id:committed.id,revision:committed.revision,mode:"next_turn"});
  await settle(engine,chat.id);
  const first=db.outbox(committed.id)[0]!;
  const left=await queue(engine,chat.id,"two");
  const untouched=await queue(engine,chat.id,"three");
  // Materialize the durable crash cut: the turn is present, the final Outbox state is absent.
  const setSending = (entry:QueuedMessage):Event => ({type:"outbox.updated",conversationId:chat.id,message:{
    ...entry,state:"sending",revision:entry.revision+1,delivery:undefined,runId:undefined,
  }});
  db.append([setSending(first),setSending(left)]);
  db.recover();
  expect(db.outbox(committed.id)[0]).toMatchObject({state:"sent",delivery:"new_turn",runId:first.runId});
  expect(db.outbox(left.id)[0]?.state).toBe("uncertain");
  expect(db.outbox(untouched.id)[0]?.state).toBe("queued");
});

it("p5 two launcher attempts of one launchId make one chat and one first message (wire 4)",async()=>{
  // On the line this showed two chats and two first messages; on wire 4 the launcher repeats
  // create → add → send with the same ids, and finds what the first attempt made.
  const {engine,db}=await fixture(say);
  const identity=crypto.randomUUID(), message=crypto.randomUUID();
  const launch={method:"conversation.create",cwd:fixtureRoot,provider:"codex",launchId:identity};
  const attempt=async()=>{
    const chat=await engine.request(launch) as Conversation;
    const row=await engine.request({method:"queue.add",conversationId:chat.id,id:message,text:"lost answer",attachments:[],selection}) as QueuedMessage;
    await engine.request({method:"queue.send",conversationId:chat.id,id:message,revision:row.state==="queued"?row.revision:1,mode:"next_turn"});
    await settle(engine,chat.id);
    return chat;
  };
  const a=await attempt(), b=await attempt();
  expect(db.list().length).toBe(1);
  expect(a.id).toBe(b.id);
  expect(db.page(a.id).items.filter(i=>i.kind==="user")).toHaveLength(1);
  expect(db.turns(a.id)).toHaveLength(1);
});


it("RED p5 a catalog reattach does not expose an ending before its commit", async () => {
  const writing = gate(), commit = gate();
  const { engine, db } = await fixture(say, async (events) => {
    if (events.some((event) => event.type === "conversation" && event.conversation.turnEndedAt !== undefined)) {
      writing.open();
      await commit.wait;
    }
  });
  const chat = await create(engine);
  await start(engine, chat.id, "answer");
  const timeline = vi.fn();
  engine.listeners.add(timeline);
  try {
    await writing.wait;
    expect(db.list().find((row) => row.id === chat.id)?.turnEndedAt).toBeUndefined();
    expect(timeline.mock.calls.some(([push]) => push.type === "events" &&
      push.events.some((event: Event) => event.type === "turn.completed"))).toBe(false);

    const catalog = new CatalogHub(engine.catalogSource());
    const rows: Array<{ id: string; turnEndedAt?: number }> = [];
    const detach = catalog.attach({
      backlog: 0,
      send(text) { rows.push(...JSON.parse(text).rows); },
      beat() {},
      end() {},
      destroy() {},
    });
    expect(rows.map((row) => row.id)).toContain(chat.id);
    expect(rows.find((row) => row.id === chat.id)?.turnEndedAt).toBeUndefined();
    expect(rows.find((row) => row.id === chat.id)).toMatchObject({ outcome: 0, seen: 0 });
    // A delta of another origin (the arrangement changed) makes every row again: from the
    // committed records still, never the ending waiting for its commit.
    const deltas: Array<{ upsert: Array<{ id: string; turnEndedAt?: number; outcome?: number }> }> = [];
    const watch = catalog.attach({ backlog: 0, send(text) { const f = JSON.parse(text); if (f.type === "catalog.rows") deltas.push(f); }, beat() {}, end() {}, destroy() {} });
    catalog.push({ type: "sidebar", sidebar: {} as never, revision: 1 });
    catalog.push({ type: "approvals", approvals: [{ id: "q", conversationId: chat.id, runId: "r", title: "t", detail: "" }] });
    for (const f of deltas) for (const row of f.upsert.filter((r) => r.id === chat.id)) expect([row.turnEndedAt, row.outcome]).toEqual([undefined, 0]);
    // Bootstrap, too, tells the committed chat.
    const boot = await engine.request({ method: "bootstrap" }) as { conversations: Conversation[] };
    expect(boot.conversations.find((c) => c.id === chat.id)).toMatchObject({ outcome: 0 });
    expect(boot.conversations.find((c) => c.id === chat.id)?.turnEndedAt).toBeUndefined();
    watch();
    detach();
  } finally {
    commit.open();
    await settle(engine, chat.id);
    engine.listeners.delete(timeline);
  }
});

it("p5 archiving removes the pin and restoring alone leaves the chat unpinned", () => {
  const pinned = sidebarStateSchema.parse({ pinned: ["chat"] });
  const archived = applySidebarOp(pinned, { type: "chat.archive", id: "chat", archived: true });
  expect(archived.archived).toEqual(["chat"]);
  expect(archived.pinned).toEqual([]);
  const restored = applySidebarOp(archived, { type: "chat.archive", id: "chat", archived: false });
  expect(restored.archived).toEqual([]);
  expect(restored.pinned).toEqual([]);
});

it("RED p5 a late pin does not survive while the chat is archived or after restore", () => {
  const archived = sidebarStateSchema.parse({ archived: ["chat"] });
  const afterPin = applySidebarOp(archived, { type: "chat.pin", id: "chat", pinned: true });
  const restored = applySidebarOp(afterPin, { type: "chat.archive", id: "chat", archived: false });
  expect([afterPin.pinned, restored.pinned]).toEqual([[], []]);
});

it("p5 wire comparison names the older side when the local wire is supplied", () => {
  const v3 = { wire: 3, release: "draft-v3" };
  const v4 = { wire: 4, release: "draft-v4" };
  expect(wireRefusal(v3, v3)).toBeUndefined();
  expect(wireRefusal(v3, v4)).toMatchObject({ older: "here" });
  expect(wireRefusal(v4, v3)).toMatchObject({ older: "there" });
  expect(wireRefusal(v4, {})).toMatchObject({ older: "there" });
  expect(wireRefusal({}, v4)).toBeUndefined();
});


it("p5 Outbox deduplicates sends by id but does not enforce head-of-queue order", async () => {
  let calls = 0;
  const { engine, db } = await fixture(async () => { calls++; });
  const chat = await create(engine);
  const older = await queue(engine, chat.id, "older");
  const id = crypto.randomUUID();
  const add = { method: "queue.add", id, conversationId: chat.id, text: "newer", attachments: [], selection };
  const [first, same] = await Promise.all([engine.request(add), engine.request(add)]) as QueuedMessage[];
  expect(same).toEqual(first);
  await expect(engine.request({ ...add, text: "changed" })).rejects.toThrow("different content");
  const send = { method: "queue.send", conversationId: chat.id, id, revision: first!.revision, mode: "next_turn" };
  const [received, recovered] = await Promise.all([engine.request(send), engine.request(send)]);
  expect(recovered).toEqual(received);
  await settle(engine, chat.id);
  expect(db.outbox(older.id)[0]?.state).toBe("queued");
  expect(db.turns(chat.id).map((turn) => turn.inputQueueId)).toEqual([id]);
  expect(calls).toBe(1);
});

it("p5 retrying an upload with the same bytes creates two attachment ids", async () => {
  const folder = await mkdtemp(join(fixtureRoot, "p5-attachment-"));
  try {
    const store = new AttachmentStore(folder);
    const source = () => Object.assign(Readable.from([Buffer.from("synthetic")]), {
      headers: { "content-type": "text/plain" },
    }) as unknown as IncomingMessage;
    const url = new URL("http://localhost/upload?name=test.txt");
    const a = await store.upload(source(), url);
    const b = await store.upload(source(), url);
    expect([a.size, b.size]).toEqual([9, 9]);
    expect(a.id).not.toBe(b.id);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
