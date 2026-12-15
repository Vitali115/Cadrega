import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {appendTranscript} from '@cadrega/client';
import {DictationTake} from './dictation';
import {followUp} from '../attempt';
import {messageSelection} from '../chatModel';
import {leftAfterSend} from '../artifactReferences';
import {createDictation} from '../canvas/dictation';
import {cleanDictation} from '../../../../packages/core/src/dictation/cleanup';
import {acceptCleanedDictation} from '../../../../packages/core/src/dictation/prompts';

// Execute the actual Composer callbacks and submit function, including queue handling.
const file='apps/renderer/src/Composer.tsx';
const source=ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function find(predicate:(n:ts.Node)=>boolean){
 let found:ts.Node|undefined;
 const walk=(n:ts.Node)=>{if(!found&&predicate(n))found=n;else if(!found)ts.forEachChild(n,walk);};walk(source);
 if(!found)throw new Error('production callback not found');return found;
}
const textMethod=find(n=>ts.isMethodDeclaration(n)&&n.name.getText(source)==='onText') as ts.MethodDeclaration;
const submitMethod=find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='submit');
const keyHandler=find(n=>ts.isJsxAttribute(n)&&n.name.getText(source)==='onKeyDown'&&n.getText(source).includes('void submit(e)')) as ts.JsxAttribute;
const evaluate=(code:string,vars:Record<string,unknown>)=>new Function(...Object.keys(vars),ts.transpileModule(`return (${code});`,{compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText)(...Object.values(vars));

let processor:any;
const node=()=>({connect(){},disconnect(){}});
class Context {sampleRate=24000;destination={};resume=async()=>{};close=async()=>{};createMediaStreamSource=node;createGain=()=>({...node(),gain:{value:1}});createScriptProcessor=()=>processor=node();}
const takes:DictationTake[]=[];
const tick=()=>new Promise(r=>setTimeout(r,0));
const feed=()=>processor.onaudioprocess({inputBuffer:{getChannelData:()=>new Float32Array(2048).fill(.1)}});
beforeEach(()=>{
 vi.stubGlobal('window',globalThis);vi.stubGlobal('AudioContext',Context);
 vi.stubGlobal('navigator',{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}],getAudioTracks:()=>[{stop(){}}]})}});
});
afterEach(()=>{for(const take of takes.splice(0))take.cancel();vi.unstubAllGlobals();});

function composer(take:DictationTake,queued=false){
 const latest={current:{text:'',files:[],selection:{provider:'codex',model:'fake'}}};
 const request=vi.fn(async(_r:any)=>({}));
 const queue={add:vi.fn(async(_id:any,message:any)=>({id:'queue',...message})),edit:vi.fn(),send:vi.fn(),through:new Set()};
 const update=(change:any)=>{latest.current={...latest.current,...change};};
 const voice={get busy(){return take.busy;},get state(){return take.phase;},toggle:()=>take.finish('insert')};
 const submit=evaluate(submitMethod.getText(source),{
  inCall:false,voice,editing:null,busy:false,loading:false,hasContent:true,imagine:undefined,cwd:'/fake',latest,
  running:queued,conversation:{id:'conv',canSteer:false},setBusy:()=>{},queue,inChatQuestions:false,
  dispatch:{current:null},reply:null,edit:undefined,update,client:{request},simple:false,
  followUp,messageSelection,leftAfterSend,configuring:{current:null},sending:{current:false},sendHeld:()=>false,sendToOther:async()=>false,otherPage:null,
 });
 const onText=evaluate(`(text,intent)=>${textMethod.body!.getText(source)}`,{latest,appendTranscript,input:{current:null},flushSync:(fn:()=>void)=>fn(),update,sendNow:{current:submit}});
 const key=evaluate((keyHandler.initializer as ts.JsxExpression).expression!.getText(source),{submit,editing:null,latest,busy:false,held:false,lockedNow:false});
 return {latest,request,queue,submit,onText,key,update};
}
function newTake(){const take=new DictationTake();takes.push(take);return take;}
async function recording(take:DictationTake,raw:string,clean:any){
 const client={transport:{transcribe:vi.fn(async()=>({text:raw})),prepareDictation:vi.fn(async()=>{}),cleanDictation:vi.fn(clean)}};
 await take.start({client:client as never,cwd:'/fake',cleanup:true});feed();return client;
}
const cleanup=(raw:string,output:string,level:'light'|'medium'|'strong'='medium')=>cleanDictation(raw,{enabled:true,level},[{provider:'fake',status:async()=>({engine:'fake',available:true}),clean:async()=>({output,model:'fake'})}]);
const enter=(repeat=false)=>({key:'Enter',repeat,shiftKey:false,ctrlKey:false,metaKey:false,nativeEvent:{isComposing:false},preventDefault(){}});

for(const queue of [false,true])for(const at of ['recording','cleaning'] as const)it(`A control: Send during ${at} never ${queue?'queues':'sends'} removed text before a second action`,async()=>{
 const raw='Ehm, apri il file.',out='Apri il file.';
 const take=newTake(),c=composer(take,queue);take.attach(c.onText);
 let resolve!:(v:any)=>void;
 await recording(take,raw,()=>new Promise(r=>resolve=r));
 take.finish(at==='recording'?'send':'insert');await tick();
 expect(take.phase).toBe('cleaning');
 // Keyboard submission while cleaning is ignored; repeated round-button clicks only record intent.
 c.key(enter());take.finish('send');take.finish('send');
 resolve(await cleanup(raw,out));await tick();
 expect(c.latest.current.text).toBe(out);
 expect(c.request).not.toHaveBeenCalled();expect(c.queue.add).not.toHaveBeenCalled();
 expect(take.state.get().review).toMatchObject({raw,text:out,at:0});
 await c.submit();
 if(queue)expect(c.queue.add).toHaveBeenCalledExactlyOnceWith('conv',expect.objectContaining({text:out}),expect.any(String));
 else expect(c.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({method:'run.start',text:out}));
});

for(const removed of [true,undefined])it(`A control: removed=${removed} is held, including a receiver change`,async()=>{
 const take=newTake(),first=composer(take),last=composer(take);
 const detach=take.attach(first.onText);let resolve!:(v:any)=>void;
 await recording(take,'Ehm apri il file',()=>new Promise(r=>resolve=r));take.finish('send');await tick();
 detach();take.attach(last.onText);
 resolve({raw:'Ehm apri il file',text:'Apri il file.',cleaned:true,...(removed===undefined?{}:{removed})});await tick();
 expect(first.request).not.toHaveBeenCalled();expect(last.request).not.toHaveBeenCalled();
 expect(first.latest.current.text).toBe('');expect(last.latest.current.text).toBe('Apri il file.');
 expect(take.state.get().review).toMatchObject({at:0});
});

it('A control: punctuation alone still sends once',async()=>{
 const take=newTake(),c=composer(take);take.attach(c.onText);
 await recording(take,'apri il file',()=>cleanup('apri il file','Apri il file.'));take.finish('send');await tick();
 expect(c.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({text:'Apri il file.'}));
});

it('A control: an already-started send in another view keeps its own snapshot',async()=>{
 const recordingTake=newTake(),otherTake=newTake(),recordingView=composer(recordingTake),otherView=composer(otherTake);
 recordingTake.attach(recordingView.onText);let resolveClean!:(v:any)=>void,resolveSend!:(v:any)=>void;
 await recording(recordingTake,'Ehm apri il file',()=>new Promise(r=>resolveClean=r));recordingTake.finish('send');await tick();
 otherView.update({text:'Messaggio precedente'});
 otherView.request.mockImplementation(()=>new Promise(r=>resolveSend=r));
 const sending=otherView.submit();
 resolveClean(await cleanup('Ehm apri il file','Apri il file.'));await tick();
 resolveSend({});await sending;
 expect(otherView.request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({text:'Messaggio precedente'}));
 expect(recordingView.request).not.toHaveBeenCalled();expect(recordingView.latest.current.text).toBe('Apri il file.');
});

// A fresh press is required by A. Holding Enter through cleanup is not a fresh press.
for(const queue of [false,true])it(`A-key: a held Enter must not ${queue?'queue':'send'} the newly cleaned text on key autorepeat`,async()=>{
 const take=newTake(),c=composer(take,queue);take.attach(c.onText);let resolve!:(v:any)=>void;
 await recording(take,'Ehm apri il file',()=>new Promise(r=>resolve=r));take.finish('insert');await tick();
 c.key(enter(false));c.key(enter(true)); // key stays down throughout the request
 resolve(await cleanup('Ehm apri il file','Apri il file.'));await tick();
 expect(c.request).not.toHaveBeenCalled();expect(c.queue.add).not.toHaveBeenCalled();
 c.key(enter(true));await tick(); // next OS-generated repeat, no second physical press
 expect(c.request).not.toHaveBeenCalled();expect(c.queue.add).not.toHaveBeenCalled();
 expect(c.latest.current.text).toBe('Apri il file.');
});

const codeCases=[
 ['previous-directory argument erased','Esegui cd -','Esegui cd'],
 ['previous-directory argument added','Esegui cd','Esegui cd -'],
 ['bracket removed from code','Controlla items[0]','Controlla items[0'],
 ['single quote changes shell expansion',"Esegui echo '$USER'",'Esegui echo $USER'],
] as const;
for(const [name,raw,out] of codeCases)it(`A-code: refuse ${name} before Send`,async()=>{
 const take=newTake(),c=composer(take);take.attach(c.onText);
 let result:any;
 await recording(take,raw,async()=>result=await cleanup(raw,out));take.finish('send');await tick();
 // Preserve raw if refused, or at least force a visible review. Never auto-send altered code.
 expect.soft(result.cleaned,JSON.stringify(result)).toBe(false);
 expect(c.request.mock.calls.map(([r])=>r.text)).not.toContain(out);
});

const forbidden=[
 ['addition','Apri il file.','Apri subito il file.'],
 ['word change','Apri il file.','Cancella il file.'],
 ['move','Apri il file e lancia i test.','Lancia i test e apri il file.'],
 ['translation','Apri il file.','Open the file.'],
 ['identifier','Usa getUserId','Usa getuserId'],
 ['number','Imposta 1.5 secondi','Imposta 5.1 secondi'],
 ['path','Apri ../data/db.sqlite','Apri /data/db.sqlite'],
 ['end of options','Esegui rm -- -rf','Esegui rm -rf'],
 ['correction without substitute','Cancella il file, no.','Cancella il file.'],
 ['negation after correction','Aspetta, non cancellare il file.','Cancellare il file.'],
 ['nothing left','Ehm',''],
] as const;
for(const [name,raw,out] of forbidden)it(`quality control: refuses ${name}`,()=>expect(acceptCleanedDictation(raw,out,'strong')).toBeNull());
it('quality control: levels distinguish a correction from a repetition',()=>{
 const raw='Ci vediamo lunedì, no aspetta, martedì.',out='Ci vediamo martedì.';
 expect(acceptCleanedDictation(raw,out,'light')).toBeNull();expect(acceptCleanedDictation(raw,out,'medium')).toBe(out);
 expect(acceptCleanedDictation('Apri il il file.','Apri il file.','medium')).toBeNull();
 expect(acceptCleanedDictation('Apri il il file.','Apri il file.','strong')).toBe('Apri il file.');
});
it('quality control: over 5000 characters never calls the cleaner',async()=>{
 const status=vi.fn(),clean=vi.fn();
 const result=await cleanDictation('a'.repeat(5001),{enabled:true,level:'medium'},[{provider:'fake',status,clean}]);
 expect(result.kept).toBe('tooLong');expect(status).not.toHaveBeenCalled();expect(clean).not.toHaveBeenCalled();
});

// Adapted to the conductor's decision (fourth round): this third finding stays as a
// known limit (docs/voice.md). A short foreign reply can pass the language check, but
// removed:true holds it for the person's review, so it never bypasses A.
it('language: a short English answer passes the language check, and is held for review',async()=>{
 const raw='Come si dice in inglese apri il file? Aspetta, open file.',out='Open file.';
 const result=await cleanup(raw,out);
 expect(result,JSON.stringify(result)).toMatchObject({text:out,cleaned:true,removed:true});
});

it('canvas control: raw transcription only, never the cleaner',async()=>{
 const clean=vi.fn(),onText=vi.fn();
 const client={transport:{transcribe:async()=>({text:'Ehm apri il file'}),prepareDictation:vi.fn(),cleanDictation:clean}};
 const d=createDictation(client as never,'/fake',{onText,onState(){},onError(e){throw new Error(e);}});
 try {d.toggle();await tick();feed();vi.spyOn(performance,'now').mockReturnValue(performance.now()+300);d.toggle();await tick();
 expect(onText).toHaveBeenCalledExactlyOnceWith('Ehm apri il file');expect(clean).not.toHaveBeenCalled();
 } finally {d.dispose();vi.restoreAllMocks();}
});

it('questions control: the actual Approvals props and hook start disable cleanup even when Settings enable it',async()=>{
 function extract(path:string,predicate:(n:ts.Node,s:ts.SourceFile)=>boolean){
  const s=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);let found:ts.Node|undefined;
  const walk=(n:ts.Node)=>{if(!found&&predicate(n,s))found=n;else if(!found)ts.forEachChild(n,walk);};walk(s);
  if(!found)throw new Error('production node missing');return{node:found,source:s};
 }
 const propsNode=extract('apps/renderer/src/Approvals.tsx',n=>ts.isCallExpression(n)&&n.expression.getText()==='useVoiceRecorder');
 const startNode=extract('apps/renderer/src/voiceRecorder.ts',n=>ts.isVariableDeclaration(n)&&n.name.getText()==='start');
 const clean=vi.fn(),client={transport:{transcribe:async()=>({text:'Ehm apri il file'}),prepareDictation:vi.fn(),cleanDictation:clean}};
 let details='';
 const props=evaluate((propsNode.node as ts.CallExpression).arguments[0]!.getText(propsNode.source),{client,voiceAccount:'codex:fake',conversation:{cwd:'/fake'},setDetails:(f:(v:string)=>string)=>details=f(details),appendTranscript});
 const take=newTake();take.attach(props.onText);
 const start=evaluate((startNode.node as ts.VariableDeclaration).initializer!.getText(startNode.source),{latest:{current:props},dictationEngines:()=>({load:async()=>{}}),take,settings:{engine:'codex',cleanup:{enabled:true}}});
 start();await tick();feed();take.finish('insert');await tick();
 expect(details).toBe('Ehm apri il file');expect(clean).not.toHaveBeenCalled();
});
