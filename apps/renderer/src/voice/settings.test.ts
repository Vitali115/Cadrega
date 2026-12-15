import {describe,it,expect} from 'vitest';
import {voiceSettingsSchema} from '@cadrega/contracts';
import {VoiceSettingsStore} from './settings';
import {withLook,resolveLook,chosenLook,currentVoice,ownLook} from './looks';
const saved=()=>voiceSettingsSchema.parse({voice:'sol',language:'it',style:'warm',instructions:'Keep my words',effortNotice:false,effortNoticeDismissed:true,pill:false,pillShortcut:'Command+Shift+P',voiceShortcut:'Control+Shift+V',dictation:{engine:'grok',account:'grok:default',language:'en',cleanup:{enabled:true,level:'strong',provider:'claude',model:'sonnet'}},realtime:{engine:'grok',account:'grok:default',voices:{grok:'ara',gemini:'Kore'},looks:{grok:{ara:{type:'opal',palette:'pine'}}}}});
describe('review: settings safety',()=>{
 for(const looks of [undefined,null,'mist',42,[],{grok:null},{grok:{ara:null}},{grok:{ara:{type:'future',palette:'future'}}}])it(`keeps unrelated fields for looks ${JSON.stringify(looks)}`,()=>{
 const base=saved();const result=voiceSettingsSchema.parse({...base,realtime:{...base.realtime,looks}});const {looks:_a,...actual}=result.realtime;const {looks:_b,...expected}=base.realtime;expect(actual).toEqual(expected);expect({...result,realtime:undefined}).toEqual({...base,realtime:undefined});
 });
 it('saves a look through real store without resetting settings',async()=>{
 let disk=saved();const client={request:async(cmd:any)=>{if(cmd.method==='voice.settings.get')return disk;disk=voiceSettingsSchema.parse(cmd.settings);return disk},error:{set(){}}};const store=new VoiceSettingsStore(client as any);await store.load();const base=structuredClone(disk);await store.save({realtime:withLook(store.state.get(),'grok','ara',{type:'halo'})});expect(disk).toEqual({...base,realtime:{...base.realtime,looks:{grok:{ara:{type:'halo',palette:'pine'}}}}});
 });
 it('reset preserves other voices and does not mutate original',()=>{
 const base=saved(),before=structuredClone(base);const result=withLook(base,'grok','ara',null);expect(result.looks).toEqual({});expect(result.voices).toEqual(before.realtime.voices);expect(base).toEqual(before);
 });
 it('unknown engine/voice hashes deterministically, and a saved look is kept but no longer acts',()=>{
 expect(ownLook('future','A brand new voice')).toEqual(ownLook('future','a brand new voice'));const base=saved();
 // Since 3.5 Settings › Voce has no look to choose: the choice saved before stays in the settings, the voice shows its own.
 expect(chosenLook(base,'grok','ara')).toEqual({type:'opal',palette:'pine'});expect(resolveLook(base,'grok','ara')).toEqual(ownLook('grok','ara'));expect(resolveLook(base,'grok','ara')).toEqual({type:'halo',palette:'amber'});expect(currentVoice(base)).toEqual({engine:'grok',voice:'ara'});
 });
 it('saving anything else writes the saved looks back whole',async()=>{
 let disk=saved();const client={request:async(cmd:any)=>{if(cmd.method==='voice.settings.get')return disk;disk=voiceSettingsSchema.parse(cmd.settings);return disk},error:{set(){}}};const store=new VoiceSettingsStore(client as any);await store.load();const base=structuredClone(disk);
 // What the page's one selector saves: the engine and its voice, together.
 await store.save({realtime:{...store.state.get().realtime,engine:'grok',voices:{...store.state.get().realtime.voices,grok:'rex'}}});await store.save({voice:'cove',realtime:{...store.state.get().realtime,engine:'codex'}});
 expect(disk.realtime.looks).toEqual(base.realtime.looks);expect(disk).toEqual({...base,voice:'cove',realtime:{...base.realtime,engine:'codex',voices:{...base.realtime.voices,grok:'rex'}}});
 });
});
it('review: most recent pill read must win if responses arrive out of order',async()=>{
 const reads:Array<(v:unknown)=>void>=[];const client={request:()=>new Promise(resolve=>reads.push(resolve))};const store=new VoiceSettingsStore(client as any);
 const onVisible=store.load(true);const onCallStarting=store.load(true);
 const old=saved(),fresh=saved();fresh.realtime.looks.grok.ara={type:'halo',palette:'rose'};
 reads[1](fresh);await onCallStarting;expect(chosenLook(store.state.get(),'grok','ara')).toEqual({type:'halo',palette:'rose'});
 reads[0](old);await onVisible;
 expect(chosenLook(store.state.get(),'grok','ara')).toEqual({type:'halo',palette:'rose'});
});
