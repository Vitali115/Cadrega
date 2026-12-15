// The independent review of 02d47a37 (17 November 2026), copied from review-tests/performance.review.test.ts.
// Adapted: imports; the rows given a Claude tool id's prefix (toolu_) and the title column, as the
// rule now asks for them; its report written to the temporary folder, not into the repository.
import {expect,it} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ExecutionProjection,HEARTBEAT_ROW_SQL,heartbeatRow} from './executions';
it('measures execution listing over a synthetic 10000-row journal using its real projection',()=>{
 const db=new DatabaseSync(':memory:');try{
 db.exec("CREATE TABLE items(id TEXT PRIMARY KEY,kind TEXT,native TEXT,detail TEXT,provider TEXT,title TEXT);CREATE TABLE item_parts(item_id TEXT,kind TEXT,ord INTEGER);CREATE INDEX item_parts_order ON item_parts(item_id,ord);"+ExecutionProjection.schema);
 const item=db.prepare('INSERT INTO items VALUES(?,?,?,?,?,?)'),execution=db.prepare('INSERT INTO executions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)');
 db.exec('BEGIN');for(let n=0;n<10000;n++){
  const id='item-'+n,heartbeat=n%5000>=500,native=heartbeat?'toolu_call-heartbeat-'+n:'toolu_call-'+n;
  item.run(id,'tool',JSON.stringify({itemId:native}),'{}','claude','Agent');
  execution.run(id,n<5000?'c':'other','run','agent','Agent',null,'running',n,null,n,1,null,'{}');
 }db.exec('COMMIT');
 const projection=new ExecutionProjection(db);
 const sql="SELECT e.id FROM executions e LEFT JOIN items i ON i.id=e.id WHERE e.conversation_id=? AND e.last_seq<? AND NOT coalesce("+HEARTBEAT_ROW_SQL('i')+",0) ORDER BY e.last_seq DESC LIMIT ?";
 const plan=db.prepare('EXPLAIN QUERY PLAN '+sql).all('c',Number.MAX_SAFE_INTEGER,60);
 const elapsed:number[]=[];for(let n=0;n<5;n++){const start=performance.now();const result=projection.list('c');elapsed.push(performance.now()-start);expect(result).toHaveLength(60);}
 const matrix:any[]=[];
 const samples=[null,'toolu_call-heartbeat-1','toolu_call-heartbeat-12tail','toolu_call-heartbeat-1.2','toolu_call-heartbeat-1\nx','toolu_call-HEARTBEAT-1','x%_[*]-heartbeat-1'];
 const insert=db.prepare('INSERT OR REPLACE INTO items VALUES(?,?,?,?,?,?)');
 for(const native of samples)for(const task of [undefined,null,'','task'])for(const input of [false,true]){
  insert.run('matrix','tool',JSON.stringify({itemId:native}),JSON.stringify({activity:{taskId:task}}),'claude','Agent');db.prepare('DELETE FROM item_parts WHERE item_id=?').run('matrix');if(input)db.prepare('INSERT INTO item_parts VALUES(?,?,?)').run('matrix','input',1);
  const sqlHidden=Boolean(db.prepare("SELECT coalesce("+HEARTBEAT_ROW_SQL('i')+",0) AS hidden FROM items i WHERE id='matrix'").get()!.hidden);
  const tsHidden=heartbeatRow({kind:'tool',title:'Agent',provider:'claude',native:{itemId:native},activity:{taskId:task},parts:input?[{kind:'input'}]:[]} as any);
  if(sqlHidden!==tsHidden)matrix.push({native,task:task??null,input,sqlHidden,tsHidden});
 }
 writeFileSync(join(tmpdir(),'heartbeat-performance.json'),JSON.stringify({rows:10000,rowsInChat:5000,hiddenInChat:4500,plan,elapsedMs:elapsed,predicateMismatches:matrix},null,2));
 expect(plan.some(row=>String(row.detail).includes('executions_conversation'))).toBe(true);
 }finally{db.close();}
});
