// Third review of codex/isola-montata at 4ca10843 (GPT-6 Astra, review-tests/third-boundary.review.test.tsx):
// T2 and its controls, copied next to the code. Adapted: imports made relative; the T1 «capture»
// that wrote what a fresh page reports to review-tests/third-occlusion-startup.json now asserts it
// (the first state is said, «false», and only once) and writes nothing. The Rust proof
// (review-tests/third-native.rs) is a test of the real code in apps/shell/src/notch.rs
// (`t1_crashed_page_must_not_leave_the_new_page_muting_the_island`) instead of a copy of the
// shell's branches. Production functions are still read from their sources by the TypeScript AST.
import {it,expect,vi,afterEach} from 'vitest';
import {named} from './review-source';
import {IslandQueue} from '../island/queue';
import {initialIslandState,islandReducer,islandView} from '../island/machine';
import {askActivity,askFromApproval} from '../island/kinds/ask';
import {CONSENT_ARM_MS,pageInSight} from '../pill/consent';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals()});


it('T1 (page side): a fresh menu-free page says its first state, «nothing open»',()=>{
 const request=vi.fn(async(_arg:any)=>{});let update!:()=>void;
 const useOccluded=named('apps/renderer/src/surfaces/hooks.ts','useOccludedReport',{useEffect:(f:any)=>f(),trackLayout:(_e:any,f:any)=>{update=f;return()=>{}},shell:{request},domOccluded:()=>false});
 useOccluded();update();const reports=request.mock.calls.map(([arg])=>arg);expect(reports.every(r=>r.action==='occluded' && typeof r.occluded==='boolean')).toBe(true);
 // Adapted: asserted here instead of captured to a file; the first state is said, and only once.
 expect(reports.map(r=>r.occluded)).toEqual([false]);update();expect(request).toHaveBeenCalledTimes(1);
});
function arming(){
 const ref={current:null};let back=0;
 const use=named('apps/renderer/src/pill/ConsentButton.tsx','useArming',{useRef:()=>ref,CONSENT_ARM_MS,pageInSight,pageShownSince:()=>back});
 return {use,returned:()=>back=Date.now()};
}
it.each([[false,'visible'],[true,'hidden'],[false,'hidden']])('control: inSight=%s, page=%s cannot arm', (sight,visibility)=>{
 vi.useFakeTimers();vi.setSystemTime(10000);vi.stubGlobal('document',{visibilityState:visibility});
 const a=arming();a.use('approve',sight);vi.advanceTimersByTime(10000);expect(a.use('approve',sight)()).toBe(false);
});
it('control: away then in sight requires a fresh 500ms even if the page always says visible',()=>{
 vi.useFakeTimers();vi.setSystemTime(10000);vi.stubGlobal('document',{visibilityState:'visible'});const a=arming();
 a.use('approve',true);vi.advanceTimersByTime(1000);expect(a.use('approve',true)()).toBe(true);
 a.use('approve',false);vi.advanceTimersByTime(10000);expect(a.use('approve',true)()).toBe(false);
 vi.advanceTimersByTime(500);expect(a.use('approve',true)()).toBe(true);
});
it('control: visibility return without a component render also rearms from the last visible event',()=>{
 vi.useFakeTimers();vi.setSystemTime(10000);vi.stubGlobal('document',{visibilityState:'visible'});const a=arming();const press=a.use('approve',true);
 vi.advanceTimersByTime(10000);a.returned();expect(press()).toBe(false);vi.advanceTimersByTime(500);expect(press()).toBe(true);
});
it('control: a waiting consent remains announced as a pill; menu close does not immediately open its card',()=>{
 let t=10000;const q=new IslandQueue({now:()=>t});let s=islandReducer(initialIslandState(),{type:'quiet',on:true,now:t});
 q.push(askActivity(askFromApproval({id:'a',title:'Command',detail:'ls'},{id:'c',title:'chat'}),{onOpen:vi.fn(),onAllow:vi.fn()}));
 s=islandReducer(s,{type:'sync',activities:q.snapshot().activities,now:t});expect(islandView(s)).toMatchObject({mode:'hidden',main:null});
 t+=60000;s=islandReducer(s,{type:'tick',now:t});q.prune();expect(q.get('ask:a')).toBeDefined();
 s=islandReducer(s,{type:'quiet',on:false,now:t});expect(islandView(s).mode).toBe('minimal');
 s=islandReducer(s,{type:'expand',id:'ask:a',now:t});expect(islandView(s).mode).toBe('expanded');
 // Its card controls start arming when the card becomes visible.
 vi.useFakeTimers();vi.setSystemTime(t);const a=arming();expect(a.use('approve',true)()).toBe(false);vi.advanceTimersByTime(500);expect(a.use('approve',true)()).toBe(true);
});
