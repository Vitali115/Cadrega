import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DictationTake } from './dictation';
import type { Client } from '@cadrega/client';
import type { DictationCleanup } from '@cadrega/contracts';
let processor:any;
const node=() => ({connect(){},disconnect(){}});
class FakeContext {
  sampleRate=24000; destination={}; resume=async()=>{};close=async()=>{};
  createMediaStreamSource=node; createGain=()=>({...node(),gain:{value:1}});
  createScriptProcessor=()=>processor=node();
}
const track={stop(){},onended:null};
const clean=vi.fn();
const client={transport:{transcribe:vi.fn(async()=>({text:'Ehm, apri il file.'})),prepareDictation:async()=>{},cleanDictation:clean}} as unknown as Client;
let take:DictationTake;
let received:[string,string][];
const feed=()=>processor.onaudioprocess({inputBuffer:{getChannelData:()=>new Float32Array(2048).fill(0.1)}});
const flush=()=>new Promise(r=>setTimeout(r,0));
beforeEach(()=>{
  vi.stubGlobal('window',globalThis);vi.stubGlobal('AudioContext',FakeContext);
  vi.stubGlobal('navigator',{mediaDevices:{getUserMedia:async()=>({getTracks:()=>[track],getAudioTracks:()=>[track]})}});
  take=new DictationTake();received=[];take.attach((text,intent)=>received.push([text,intent]));
});
afterEach(()=>{take.cancel();clean.mockReset();vi.unstubAllGlobals();});
it('U1: Send pressed during cleanup must use the latest intent', async()=>{
  let resolve!: (value:DictationCleanup)=>void;
  clean.mockImplementation(()=>new Promise(r=>resolve=r));
  await take.start({client,cwd:'/fake',cleanup:true});feed();take.finish('insert');await flush();
  expect(take.phase).toBe('cleaning');take.finish('send');
  expect(take.state.get().intent).toBe('send');
  // Adapted for decision A (third review): a text with words removed is never sent
  // unseen, so the latest intent is proved with a cleanup that removed none.
  resolve({raw:'ehm apri il file',text:'Ehm, apri il file.',cleaned:true,removed:false});await flush();
  expect(received).toEqual([['Ehm, apri il file.','send']]);
});
// Contract changed again by decision A (third review, reversing the earlier U2): a
// dictation ended with Send whose cleanup removed words lands in the composer with
// «Originale» and is NOT sent; refused (or nothing removed) it is sent once.
it('U2: a dictation ended with Send whose cleanup removed words lands, unsent, with Originale',async()=>{
  clean.mockResolvedValue({raw:'Ehm, apri il file.',text:'Apri il file.',cleaned:true,removed:true});
  const sent:string[]=[], landed:string[]=[];
  take.attach((text,intent)=>{(intent==='send'?sent:landed).push(text);return 0;});
  await take.start({client,cwd:'/fake',cleanup:true});feed();take.finish('send');await flush();
  expect(take.state.get().review).toMatchObject({raw:'Ehm, apri il file.',at:0});
  expect(sent).toEqual([]);
  expect(landed).toEqual(['Apri il file.']);
  clean.mockResolvedValue({raw:'Ehm, apri il file.',text:'Ehm, apri il file.',cleaned:false,kept:'refused',reason:'La risposta non era il testo sistemato.'});
  await take.start({client,cwd:'/fake',cleanup:true});feed();take.finish('send');await flush();
  expect(sent).toEqual(['Ehm, apri il file.']);
});
// The owner's choice (Settings › Dictation): with «Send directly» the same dictation
// goes out cleaned at once, exactly once (the earlier U2).
it('U2 send: with afterSend send, a dictation ended with Send whose cleanup removed words is sent once',async()=>{
  clean.mockResolvedValue({raw:'Ehm, apri il file.',text:'Apri il file.',cleaned:true,removed:true});
  const sent:string[]=[], landed:string[]=[];
  take.attach((text,intent)=>{(intent==='send'?sent:landed).push(text);return 0;});
  await take.start({client,cwd:'/fake',cleanup:true,afterSend:'send'});feed();take.finish('send');await flush();
  expect(sent).toEqual(['Apri il file.']);
  expect(landed).toEqual([]);
});
// Rewritten for decision 6 (15 November 2026, reversing the first U3): a new
// dictation makes the previous one's choice final, so «Originale» can never act on
// a text another dictation may have repeated.
it('U3: a second recording makes the first dictation\'s choice final',async()=>{
  clean.mockResolvedValue({raw:'Ehm, apri il file.',text:'Apri il file.',cleaned:true});
  await take.start({client,cwd:'/fake',cleanup:true});feed();take.finish('insert');await flush();
  expect(take.state.get().review?.raw).toBe('Ehm, apri il file.');
  await take.start({client,cwd:'/fake',cleanup:true});
  expect(take.state.get().review).toBeUndefined();
});
it('control: skip followed by a late cleanup answer delivers raw once',async()=>{
  let resolve!: (value:DictationCleanup)=>void;
  clean.mockImplementation(()=>new Promise(r=>resolve=r));
  await take.start({client,cwd:'/fake',cleanup:true});feed();take.finish('insert');await flush();
  take.skipCleanup();resolve({raw:'Ehm, apri il file.',text:'Apri il file.',cleaned:true});await flush();
  expect(received).toEqual([['Ehm, apri il file.','insert']]);
});
