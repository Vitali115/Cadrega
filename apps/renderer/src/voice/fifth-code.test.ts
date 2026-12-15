import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appendTranscript } from '@cadrega/client';
import { DictationTake } from './dictation';
import { cleanDictation } from '../../../../packages/core/src/dictation/cleanup';

// Actual core -> actual DictationTake -> actual Composer.onText.
// Fake audio/transcription/model and a captured sendNow: no microphone, provider or real send.
const path='apps/renderer/src/Composer.tsx';
const source=ts.createSourceFile(path,readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let onText:ts.MethodDeclaration|undefined;
function walk(n:ts.Node){if(ts.isMethodDeclaration(n)&&n.name.getText(source)==='onText')onText=n;ts.forEachChild(n,walk);}
walk(source);if(!onText)throw new Error('Composer.onText missing');
const callback=ts.transpileModule(`return (text,intent)=>${onText.body!.getText(source)}`,{compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText;
let processor:any;
const node=()=>({connect(){},disconnect(){}});
class Context {sampleRate=24000;destination={};resume=async()=>{};close=async()=>{};createMediaStreamSource=node;createGain=()=>({...node(),gain:{value:1}});createScriptProcessor=()=>processor=node();}
let take:DictationTake;
beforeEach(()=>{
 vi.stubGlobal('window',globalThis);vi.stubGlobal('AudioContext',Context);
 vi.stubGlobal('navigator',{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}],getAudioTracks:()=>[{stop(){}}]})}});
 take=new DictationTake();
});
afterEach(()=>{take.cancel();vi.unstubAllGlobals();});
async function drive(raw:string,output:string,level:'light'|'medium'|'strong'){
 const result=await cleanDictation(raw,{enabled:true,level},[{provider:'fake',status:async()=>({engine:'fake',available:true}),clean:async()=>({output,model:'fake'})}]);
 const latest={current:{text:''}},sent:string[]=[];
 const vars={latest,appendTranscript,input:{current:null},flushSync:(fn:()=>void)=>fn(),update:(change:{text:string})=>latest.current=change,sendNow:{current:()=>sent.push(latest.current.text)}};
 take.attach(new Function(...Object.keys(vars),callback)(...Object.values(vars)));
 const client={transport:{transcribe:async()=>({text:raw}),prepareDictation:async()=>{},cleanDictation:async()=>result}};
 await take.start({client:client as never,cwd:'/fake',cleanup:true});
 processor.onaudioprocess({inputBuffer:{getChannelData:()=>new Float32Array(2048).fill(.1)}});
 take.finish('send');await new Promise(r=>setTimeout(r,0));
 return {result,sent,field:latest.current.text,review:take.state.get().review};
}

const cases=[
 ['current-directory operand','Esegui git add .','Esegui git add'],
 ['shell negation operator','Esegui ! false','Esegui false'],
 ['shell exit-status parameter','Esegui echo $?','Esegui echo $'],
] as const;
for(const level of ['light','medium','strong'] as const)for(const [name,raw,out] of cases)
 it(`A-code-general ${level}: ${name} cannot be erased as sentence punctuation`,async()=>{
  const seen=await drive(raw,out,level);
  expect.soft(seen.result,JSON.stringify(seen.result)).toMatchObject({cleaned:false,text:raw});
  expect(seen.sent).not.toContain(out);
 });

it('control: accent changes now require review even when the lexical filter accepts them',async()=>{
 const seen=await drive('È pronto.','E pronto.','medium');
 expect(seen.result).toMatchObject({cleaned:true,removed:true});expect(seen.sent).toEqual([]);
 expect(seen.review).toMatchObject({raw:'È pronto.',text:'E pronto.',at:0});
});
it('control: ordinary sentence punctuation and capitalization may still send',async()=>{
 const seen=await drive('apri il file','Apri il file.','light');
 expect(seen.result).toMatchObject({cleaned:true,removed:false});expect(seen.sent).toEqual(['Apri il file.']);
});
