// Astra's sixth check (15 Nov 2026): look-alike characters and a no-break space must never pass as harmless.
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {cleanDictation} from '../../../../packages/core/src/dictation/cleanup';
import {DictationTake} from './dictation';

let processor:any,take:DictationTake;
const node=()=>({connect(){},disconnect(){}});
class Context {sampleRate=24000;destination={};resume=async()=>{};close=async()=>{};createMediaStreamSource=node;createGain=()=>({...node(),gain:{value:1}});createScriptProcessor=()=>processor=node();}
beforeEach(()=>{
 vi.stubGlobal('window',globalThis);vi.stubGlobal('AudioContext',Context);
 vi.stubGlobal('navigator',{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}],getAudioTracks:()=>[{stop(){}}]})}});
 take=new DictationTake();
});
afterEach(()=>{take.cancel();vi.unstubAllGlobals();});
const cases=[
 ['Unicode fullwidth punctuation must not become ASCII','Apri report\uFF0Etxt','Apri report.txt'],
 ['backticks carrying shell substitution must stay','Esegui echo `pwd`','Esegui echo pwd'],
 ['NBSP in a quoted filename must not become an ASCII space',"Esegui cat 'report\u00a0finale.txt'","Esegui cat 'report finale.txt'"],
] as const;
for(const [name,raw,output] of cases)it(`sixth edge: ${name}`,async()=>{
 const result=await cleanDictation(raw,{enabled:true,level:'medium'},[{provider:'fake',status:async()=>({engine:'fake',available:true}),clean:async()=>({output,model:'fake'})}]);
 // Reject changed code, or at least require review; never mark such a change harmless.
 expect.soft(result.cleaned && result.removed===false,JSON.stringify(result)).toBe(false);
 const sent:string[]=[];
 take.attach((text,intent)=>{if(intent==='send')sent.push(text);return 0;});
 await take.start({client:{transport:{transcribe:async()=>({text:raw}),prepareDictation:async()=>{},cleanDictation:async()=>result}} as never,cwd:'/fake',cleanup:true});
 processor.onaudioprocess({inputBuffer:{getChannelData:()=>new Float32Array(2048).fill(.1)}});
 take.finish('send');await new Promise(r=>setTimeout(r,0));
 expect(sent).not.toContain(output);
});
