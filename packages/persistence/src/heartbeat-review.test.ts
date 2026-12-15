// The independent review of 02d47a37 (17 November 2026), copied from review-tests/heartbeat.review.test.ts.
// Adapted: imports; heartbeat ids given a Claude tool id's prefix (toolu_), and the raw table its
// title and provider columns and the rule's SQL function, as the rule now asks for them.
import {afterEach,expect,it} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {Database} from './database';
import {heartbeatRow,HEARTBEAT_ROW_SQL,registerHeartbeatRow} from './executions';
import {TurnEmitter} from '../../providers/src/types';
import {CodexNormalizer} from '../../providers/src/codex-normalizer';
import {ClaudeNormalizer} from '../../providers/src/claude-normalizer';
import {part} from '../../providers/src/activity';
const opened:Database[]=[];afterEach(()=>{for(const db of opened.splice(0))db.close();});
function journal(provider='claude'){
 const db=new Database(':memory:');opened.push(db);
 db.append([{type:'conversation',conversation:{id:'c',title:'Synthetic',cwd:'/tmp',provider,model:'',state:'running',runId:'r',updatedAt:1}},{type:'turn.started',conversationId:'c',turn:{id:'t',conversationId:'c',runId:'r',selection:{provider,model:'',effort:'',fast:false},effectiveModel:null,workspace:'/tmp',providerInstanceId:provider+':default',sessionBindingId:null,sessionGeneration:null,status:'running',startedAt:1,endedAt:null,native:{},checkpoint:null,legacy:false}}] as any);
 const e=new TurnEmitter({conversationId:'c',runId:'r',turnId:'t',provider,cwd:'/tmp',model:'',text:'',instruction:'',session:null,signal:new AbortController().signal,env:{},approve:async()=>({allow:false}),emit:(event:any)=>{db.append([event]);}} as any);
 const tool=(native:string,real=false,activity:any={kind:'agent',agentStatus:'running'})=>{const key='tool:'+native;e.start(key,'tool','Agent','',{itemId:native},{activity});e.snapshot(key,part(real?'input':'progress',real?'input':'progress'),real?'{}':'Running · 30s');return e.items.get(key)!;};
 return {db,e,tool};
}
it('a backward page full of old heartbeats must not crash',()=>{
 const {db,tool}=journal();tool('real',true);for(let n=0;n<5;n++)tool('toolu_call-heartbeat-'+n);
 expect(()=>db.page('c',undefined,2)).not.toThrow();
});
it('a forward page full of old heartbeats must not crash',()=>{
 const {db,tool}=journal();for(let n=0;n<5;n++)tool('toolu_call-heartbeat-'+n);tool('real',true);
 expect(()=>db.page('c',undefined,2,0)).not.toThrow();
});
it('filters heartbeats before limiting a page so it is filled with visible rows',()=>{
 const {db,tool}=journal();for(let n=0;n<3;n++)tool('real-'+n,true);for(let n=0;n<2;n++)tool('toolu_call-heartbeat-'+n);
 expect(db.page('c',undefined,3).items.map(i=>i.native?.itemId)).toEqual(['real-0','real-1','real-2']);
});
it('does not hide a genuine inputless Codex webSearch with a heartbeat-shaped native id',()=>{
 const {db,e}=journal('codex');const codex=new CodexNormalizer(e);codex.setRoot('root');
 codex.accept({method:'item/completed',params:{threadId:'root',item:{id:'search-heartbeat-7',type:'webSearch',query:'known document',status:'completed'}}});
 expect([...e.items.values()]).toHaveLength(1);
 expect(db.page('c').items.map(i=>i.title)).toEqual(['Web search']);
});
it('SQL and TS agree that a nonnumeric heartbeat suffix is a real row',()=>{
 const {db,tool}=journal();const row=tool('toolu_call-heartbeat-12tail');
 expect(heartbeatRow({kind:'tool',title:'Agent',provider:'claude',native:row.native,parts:[{kind:'progress'}]})).toBe(false);
 expect(db.page('c').items).toHaveLength(1);
 expect(db.executions('c').map(i=>i.id)).toContain(row.id);
});
it('SQL and TS agree for empty task ids',()=>{
 const db=new DatabaseSync(':memory:');try{
 db.exec('CREATE TABLE items(id TEXT PRIMARY KEY,kind TEXT,title TEXT,provider TEXT,native TEXT,detail TEXT);CREATE TABLE item_parts(item_id TEXT,kind TEXT);');registerHeartbeatRow(db);
 db.prepare('INSERT INTO items VALUES(?,?,?,?,?,?)').run('x','tool','Agent','claude',JSON.stringify({itemId:'toolu_call-heartbeat-1'}),JSON.stringify({activity:{taskId:''}}));
 const sql=db.prepare('SELECT coalesce('+HEARTBEAT_ROW_SQL('i')+',0) AS hidden FROM items i').get()!.hidden;
 expect(Boolean(sql)).toBe(heartbeatRow({kind:'tool',title:'Agent',provider:'claude',native:{itemId:'toolu_call-heartbeat-1'},activity:{taskId:''}}));
 }finally{db.close();}
});
it('retains a real tool when normal progress precedes its tool_use',()=>{
 const {db,e}=journal();const normalizer=new ClaudeNormalizer(e);
 normalizer.accept({type:'tool_progress',tool_use_id:'bash-1',tool_name:'Bash',elapsed_time_seconds:5});
 normalizer.accept({type:'assistant',message:{id:'msg',content:[{type:'tool_use',id:'bash-1',name:'Bash',input:{command:'pwd'}}]}});
 const items=db.page('c').items;expect(items).toHaveLength(1);expect(items[0].title).toBe('Bash');
});
it('ignores late Agent heartbeat after completion and preserves an active Bash heartbeat',()=>{
 const {e}=journal();const n=new ClaudeNormalizer(e);
 n.accept({type:'assistant',message:{id:'msg',content:[{type:'tool_use',id:'a',name:'Agent',input:{description:'work',prompt:'x'}}]}});
 n.accept({type:'user',message:{content:[{type:'tool_result',tool_use_id:'a',content:'done'}]}});
 n.accept({type:'tool_progress',tool_use_id:'a-heartbeat-1',parent_tool_use_id:'a',tool_name:'Agent',heartbeat:true,elapsed_time_seconds:30});
 expect([...e.items.values()].filter(i=>i.native?.itemId?.includes('heartbeat'))).toHaveLength(0);
 n.accept({type:'assistant',message:{id:'msg2',content:[{type:'tool_use',id:'b',name:'Bash',input:{command:'long command'}}]}});
 n.accept({type:'tool_progress',tool_use_id:'b-heartbeat-1',parent_tool_use_id:'b',tool_name:'Bash',heartbeat:true,elapsed_time_seconds:30});
 expect(e.items.get('tool:b')?.detail.activity?.elapsedMs).toBe(30000);
});

it('routes an old parent heartbeat through the current activation alias after a resumed task',()=>{
 const {e}=journal();const n=new ClaudeNormalizer(e);
 n.accept({type:'assistant',message:{id:'m1',content:[{type:'tool_use',id:'a',name:'Agent',input:{description:'work',prompt:'x'}}]}});
 n.accept({type:'system',subtype:'task_started',task_id:'agent-task',tool_use_id:'a',task_type:'local_agent',description:'work'});
 n.accept({type:'system',subtype:'task_notification',task_id:'agent-task',tool_use_id:'a',status:'completed',output:'done'});
 n.accept({type:'system',subtype:'task_started',task_id:'agent-task',tool_use_id:'b',task_type:'local_agent',description:'resumed'});
 n.accept({type:'tool_progress',tool_use_id:'a-heartbeat-9',parent_tool_use_id:'a',heartbeat:true,tool_name:'Agent',elapsed_time_seconds:90});
 expect(e.items.get('tool:a')?.done).toBe(true);
 expect(e.items.get('tool:b')?.detail.activity?.elapsedMs).toBe(90000);
 expect([...e.items.values()].filter(i=>i.native?.itemId?.includes('heartbeat'))).toHaveLength(0);
});
