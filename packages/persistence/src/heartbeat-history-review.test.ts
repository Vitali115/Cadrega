// The independent review of 02d47a37 (17 November 2026), copied from review-tests/history.review.test.ts.
// Adapted: imports; the heartbeat id given a Claude tool id's prefix (toolu_).
import {expect,it} from 'vitest';
import {Database} from './database';
import {TurnEmitter} from '../../providers/src/types';
import {part} from '../../providers/src/activity';
it('keeps hidden heartbeat rows readable by history show and search without rewriting the journal',()=>{
 const db=new Database(':memory:');try{
 db.append([{type:'conversation',conversation:{id:'c',title:'Synthetic',cwd:'/tmp',provider:'claude',model:'',state:'running',runId:'r',updatedAt:1}}] as any);
 const e=new TurnEmitter({conversationId:'c',runId:'r',provider:'claude',cwd:'/tmp',model:'',text:'',instruction:'',session:null,signal:new AbortController().signal,env:{},approve:async()=>({allow:false}),emit:(event:any)=>{db.append([event]);}} as any);
 e.start('beat','tool','Agent','',{itemId:'toolu_call-heartbeat-1'},{activity:{kind:'agent',agentStatus:'running'}});
 e.snapshot('beat',part('progress','progress'),'Running syntheticneedle');e.complete('beat');
 const id=e.items.get('beat')!.id;
 expect(db.page('c').items).toHaveLength(0);
 expect(db.history('c','show','',id)).toMatchObject({id,text:'Running syntheticneedle'});
 expect(db.history('c','search','syntheticneedle')).toEqual(expect.arrayContaining([expect.objectContaining({id})]));
 }finally{db.close();}
});
