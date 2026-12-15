// The independent review of a2c87507 (17 November 2026), copied from review-tests/fork-heartbeat.review.test.ts.
// Adapted: the import of Database, and the unused imports left out (node:fs, node:os, node:path,
// node:sqlite), which the typecheck refuses. Its heartbeat rows already have a Claude tool id,
// the title "Agent" and the provider claude, as the rule asks.
import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Database } from "./database";
import type {
  Conversation,
  Event,
  ForkOperation,
  Provider,
  Session,
  Turn,
  WorkspaceCheckpoint,
  WorkspaceDiff,
} from "@cadrega/contracts";
const databases: Database[] = [];
afterEach(() => databases.splice(0).forEach((db) => db.close()));
const c: Conversation = {
  id: "parent",
  cwd: "/source",
  title: "Parent",
  provider: "codex",
  model: "",
  state: "idle",
  runId: null,
  updatedAt: 1,
};
const checkpoint = (id: string): WorkspaceCheckpoint => ({
  id,
  environment: {
    id: "environment",
    repository: "/source",
    commonDirectory: "/source/.git",
    worktree: "/source",
    relativeCwd: "",
    branch: "main",
    head: "base",
  },
  tree: id + "-tree",
  indexTree: "index-tree",
  head: "base",
  capturedAt: 1,
  forkable: true,
  limitations: [],
});
function setup() {
  const db = new Database(":memory:");
  databases.push(db);
  db.append([{ type: "conversation", conversation: c }]);
  return db;
}
function turn(db: Database, id: string, provider: Provider, cid = c.id, providerInstanceId = provider + ":default", stream: string[] = []) {
  const session: Session = db.session(cid, provider, "/source", providerInstanceId) ?? {
    bindingId: cid + providerInstanceId,
    conversationId: cid,
    provider,
    providerInstanceId,
    workspace: "/source",
    generation: 1,
    nativeId: providerInstanceId + "-native",
    model: null,
    runtimeSignature: "test",
    lastTurnEndSeq: 0,
    legacy: false,
  };
  const context = {
    turnId: id,
    runId: id,
    sessionBindingId: session.bindingId,
    sessionGeneration: 1,
  };
  const t: Omit<Turn, "startSeq" | "endSeq"> = {
    id,
    conversationId: cid,
    runId: id,
    selection: { provider, providerInstanceId, model: "", effort: "", fast: false },
    effectiveModel: null,
    workspace: "/source",
    providerInstanceId,
    sessionBindingId: null,
    sessionGeneration: null,
    status: "running",
    startedAt: 1,
    endedAt: null,
    native: {},
    checkpoint: null,
    legacy: false,
  };
  const cp = {
    kind:
      provider === "codex"
        ? ("codex-turn" as const)
        : ("claude-assistant" as const),
    id: id + "-native-point",
  };
  const diff: WorkspaceDiff = {
    conversationId: cid,
    runId: id,
    turnId: id,
    revision: 1,
    state: "complete",
    attribution: "workspace-observed",
    before: checkpoint(id + "before"),
    after: checkpoint(id),
    currentTree: id + "-tree",
    files: 1,
    additions: 1,
    deletions: 0,
    binaryFiles: 0,
    updatedAt: 1,
  };
  const events: Event[] = [
    { type: "turn.started", conversationId: cid, turn: t },
    { type: "session.bound", conversationId: cid, session, context },
    {
      type: "turn.native",
      conversationId: cid,
      turnId: id,
      native: { sessionId: session.nativeId },
      checkpoint: cp,
      context,
    },
    {
      type: "item.start",
      item: {
        id: id + "-item",
        conversationId: cid,
        runId: id,
        turnId: id,
        provider,
        kind: "assistant",
        status: "running",
        title: id,
        text: "",
      },
      context,
    },
    // A tool's input streamed a token at a time, when asked for (the journal's fold).
    ...stream.map((text, i): Event => ({
      type: "item.part",
      conversationId: cid,
      itemId: id + "-item",
      part: { id: "input", kind: "input", format: "json" },
      operation: "append",
      baseRevision: i,
      revision: i + 1,
      text,
      context,
    })),
    {
      type: "item.part",
      conversationId: cid,
      itemId: id + "-item",
      part: { id: "body", kind: "summary", format: "text" },
      operation: "replace",
      baseRevision: 0,
      revision: 1,
      text: id + " SECRET",
      context,
    },
    {
      type: "item.complete",
      conversationId: cid,
      itemId: id + "-item",
      status: "completed",
      context,
    },
    { type: "workspace.diff", conversationId: cid, diff },
    ...reviewTools,
    {
      type: "turn.completed",
      conversationId: cid,
      turnId: id,
      status: "completed",
      endedAt: 2,
      context,
    },
  ];
  db.append(events);
}
function fork(db: Database, cid: string, turnId: string) {
  return db.forkHistory(prepare(db, cid, turnId));
}
function prepare(db: Database, cid: string, turnId: string) {
  const point = db.forkPoint(cid, turnId),
    id = randomUUID();
  const op: ForkOperation = {
    id,
    sourceConversationId: cid,
    sourceTurnId: turnId,
    cutoff: point.turn.endSeq!,
    conversation: {
      ...c,
      id: id + "-child",
      forkOperationId: id,
      cwd: "/child",
    },
    checkpoint: point.checkpoint,
    branch: "codex/fork-" + id,
    worktree: "/child",
    phase: "preparing",
    seeds: point.seeds,
    updatedAt: 3,
  };
  db.append([
    { type: "fork.updated", conversationId: op.conversation.id, operation: op },
  ]);
  return op;
}

let reviewTools: Event[] = [];
function row(id:string,beat:boolean):Event[]{return [
 {type:'item.start',item:{id,conversationId:'parent',runId:'A1',turnId:'A1',provider:'claude',kind:'tool',title:'Agent',status:'running',text:'',native:{itemId:beat?'toolu_abc-heartbeat-'+id.replace(/[^0-9]/g,''):'toolu_real'+id},activity:{kind:'agent',agentStatus:'running'}}},
 {type:'item.part',conversationId:'parent',itemId:id,part:{id:'progress',kind:'progress',format:'text'},operation:'replace',baseRevision:0,revision:1,text:'Running'},
 {type:'item.complete',conversationId:'parent',itemId:id,status:'completed'},
] as Event[];}
function walk(db:Database,cid:string,forward:boolean){
 let cursor:number|undefined=forward?0:undefined;let ids:string[]=[];
 for(let n=0;n<20;n++){
  const page=db.page(cid,forward?undefined:cursor,2,forward?cursor:undefined);
  expect(page.items.every(i=>!i.native?.itemId?.includes('heartbeat'))).toBe(true);
  ids=forward?[...ids,...page.items.map(i=>i.id)]:[...page.items.map(i=>i.id),...ids];
  const next=forward?page.after:page.before;if(next===null||next===undefined)return ids;
  expect(next).not.toBe(cursor);cursor=next;
 }throw Error('cursor did not finish');
}
it('walks both directions across heartbeat-only edges and a fork without skipped rows',()=>{
 const db=setup();reviewTools=[...row('beat1',true),...row('beat2',true),...row('realA',false),...row('beat3',true),...row('realB',false),...row('beat4',true),...row('beat5',true),...row('realC',false),...row('beat6',true)];
 turn(db,'A1','claude');reviewTools=[];
 const child=fork(db,'parent','A1').conversation.id;
 for(const cid of ['parent',child]){
  expect(walk(db,cid,false)).toEqual(['A1-item','realA','realB','realC']);
  expect(walk(db,cid,true)).toEqual(['A1-item','realA','realB','realC']);
  expect(db.page(cid,undefined,1,undefined,undefined,true).items.map(i=>i.id)).toEqual(['A1-item','realA','realB','realC']);
 }
});
it('a fork judges heartbeat input against its frozen parts, not input added after its cutoff',()=>{
 const db=setup();reviewTools=row('beat1',true);turn(db,'A1','claude');reviewTools=[];
 const child=fork(db,'parent','A1').conversation.id;
 expect(db.page(child).items.map(i=>i.id)).not.toContain('beat1');
 // A later imported update adds input to this native row. Its old version still has none.
 db.append([{type:'item.part',conversationId:'parent',itemId:'beat1',part:{id:'input',kind:'input',format:'json'},operation:'replace',baseRevision:0,revision:1,text:'{}'}] as Event[]);
 const frozen=(db as any).db.prepare('SELECT parts FROM item_versions WHERE id=?').get('beat1');
 expect(frozen).toBeDefined();expect(JSON.parse(frozen.parts).some((p:any)=>p.kind==='input')).toBe(false);
 expect(db.page('parent').items.map(i=>i.id)).toContain('beat1');
 expect(db.page(child).items.map(i=>i.id),'frozen row had no input at the cutoff').not.toContain('beat1');
});
