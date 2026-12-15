import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DictationTake } from './dictation';
import type { Client } from '@cadrega/client';
// Execute the actual production callbacks, rather than copying the replacement algorithm.
function find(file:string,predicate:(n:ts.Node,s:ts.SourceFile)=>boolean):{node:ts.Node;source:ts.SourceFile} {
 const source=ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let node:ts.Node|undefined;
 const walk=(n:ts.Node)=>{if(!node&&predicate(n,source))node=n;else if(!node)ts.forEachChild(n,walk);};walk(source);
 if(!node)throw new Error('production callback missing');return {node,source};
}
function evaluate(code:string,vars:Record<string,unknown>){
 const js=ts.transpileModule(`return (${code});`,{compilerOptions:{target:ts.ScriptTarget.ES2023,module:ts.ModuleKind.ESNext}}).outputText;
 return new Function(...Object.keys(vars),js)(...Object.values(vars));
}
const swap=find('apps/renderer/src/Composer.tsx',n=>ts.isMethodDeclaration(n)&&n.name.getText()==='onSwap');
const original=find('apps/renderer/src/voiceRecorder.ts',n=>ts.isPropertyAssignment(n)&&n.name.getText()==='original');
function restore(take:DictationTake,field:string){
 const latest={current:{text:field}};
 const onSwap=evaluate(`(from,to,at)=>${(swap.node as ts.MethodDeclaration).body!.getText(swap.source)}`,{latest,update:(change:{text:string})=>Object.assign(latest.current,change)});
 const callback=evaluate((original.node as ts.PropertyAssignment).initializer.getText(original.source),{info:take.state.get(),latest:{current:{onSwap}},take});
 callback();return latest.current.text;
}
let processor:any;
const node=()=>({connect(){},disconnect(){}});
class Context {sampleRate=24000;destination={};resume=async()=>{};close=async()=>{};createMediaStreamSource=node;createGain=()=>({...node(),gain:{value:1}});createScriptProcessor=()=>processor=node();}
const clean=vi.fn(),transcribe=vi.fn();
const client={transport:{transcribe,cleanDictation:clean,prepareDictation:async()=>{}}} as unknown as Client;
const tick=()=>new Promise(r=>setTimeout(r,0));
let take:DictationTake;
beforeEach(()=>{
 vi.stubGlobal('window',globalThis);vi.stubGlobal('AudioContext',Context);
 vi.stubGlobal('navigator',{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[{stop(){}}],getAudioTracks:()=>[{stop(){}}]})}});
 take=new DictationTake();
});
afterEach(()=>{take.cancel();vi.unstubAllGlobals();clean.mockReset();transcribe.mockReset();});
async function dictate(raw:string,text:string,intent:'insert'|'send'='insert'){
 transcribe.mockResolvedValue({text:raw});clean.mockResolvedValue({raw,text,cleaned:true});
 await take.start({client,cwd:'/fake',cleanup:true});
 processor.onaudioprocess({inputBuffer:{getChannelData:()=>new Float32Array(2048).fill(.1)}});
 take.finish(intent);await tick();
}
// Rewritten for decision 6 (15 November 2026): «Originale» acts on the LATEST
// dictation only, at its recorded range, and only while the cleaned text there is
// intact. What they protect against stays: corruption and lost text.
// The field, as the composer: appends, and says where the text went.
const appending=(box:{field:string})=>(text:string)=>{const at=box.field?box.field.length+1:0;box.field+=(box.field?' ':'')+text;return at;};
it('R7: Originale restores only the latest of two identical cleaned dictations, at its own range',async()=>{
 const box={field:''};take.attach(appending(box));
 await dictate('Apri il file. Ehm.','Apri il file.');
 await dictate('Apri il file. Allora.','Apri il file.');
 expect(take.state.get().review).toMatchObject({raw:'Apri il file. Allora.',at:14});
 // The first dictation is untouched, the latest is given back once: no duplicated text.
 expect(restore(take,box.field)).toBe('Apri il file. Apri il file. Allora.');
});
it('R7b: once the latest cleaned text is no longer intact at its range, Originale touches nothing',async()=>{
 const box={field:''};take.attach(appending(box));
 await dictate('Apri il file. Ehm.','Apri il file.');
 await dictate('Apri il file. Allora.','Apri il file.');
 // One of the two repeated texts deleted by hand: the latest range no longer holds it.
 expect(restore(take,'Apri il file.')).toBe('Apri il file.');
 // Edited inside the range: nothing replaced, nothing lost.
 await dictate('Apri il file. Ehm.','Apri il file.');
 expect(restore(take,'Apri il file. Apri la cartella.')).toBe('Apri il file. Apri la cartella.');
});
for(const result of [
 {raw:'Ehm, apri il file.',text:'Ehm, apri il file.',cleaned:false,kept:'refused'},
 {raw:'Ehm, apri il file.',text:'Ehm, apri il file.',cleaned:false,kept:'timeout'},
]) it(`control U2: Send on ${result.kept} delivers the raw text once`,async()=>{
 const received:any[]=[];take.attach((text,intent)=>received.push([text,intent]));
 transcribe.mockResolvedValue({text:result.raw});clean.mockResolvedValue(result);
 await take.start({client,cwd:'/fake',cleanup:true});
 processor.onaudioprocess({inputBuffer:{getChannelData:()=>new Float32Array(2048).fill(.1)}});
 take.finish('send');await tick();take.finish('send');await tick();
 expect(received).toEqual([[result.raw,'send']]);
});
