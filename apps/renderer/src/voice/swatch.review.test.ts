import { beforeEach, expect, it, vi } from 'vitest';
// Deterministic hook host: effect dependencies, refs, state and RAF are retained across renders.
// No DOM/window is opened; the component and its event/RAF callbacks are the actual product code.
const h=vi.hoisted(()=>({slots:[] as any[],at:0,pending:[] as (()=>void)[],draw:vi.fn((..._args:unknown[])=>true)}));
vi.mock('react',async()=>{
 const actual=await vi.importActual<any>('react');
 const effect=(fn:any,deps:any[])=>{const i=h.at++;const old=h.slots[i];if(!old||deps.some((d,j)=>d!==old.deps[j])){h.pending.push(()=>{old?.cleanup?.();h.slots[i]={deps,cleanup:fn()};});}};
 return {...actual,useRef:(initial:any)=>{const i=h.at++;return h.slots[i]??(h.slots[i]={current:initial});},useState:(initial:any)=>{const i=h.at++;if(!h.slots[i])h.slots[i]={value:typeof initial==='function'?initial():initial};return[h.slots[i].value,(v:any)=>h.slots[i].value=v];},useEffect:effect,useLayoutEffect:effect};
});
vi.mock('../ui',()=>({Icon:()=>null}));
vi.mock('./orb',()=>({drawStill:h.draw,STILL_TIMES:{mist:352,silk:365,aurora:352,halo:362,opal:352},Orb:class{}}));
import { Swatch } from './OrbLook';
import type { OrbLook } from './looks';
const frames=new Map<number,FrameRequestCallback>();let serial=0;
const target={};
function render(look:OrbLook){h.at=0;const tree:any=Swatch({look,size:22});const canvas=tree.props.children;if(canvas.type==='canvas')canvas.props.ref.current=target;else if(h.slots[0])h.slots[0].current=null;for(const effect of h.pending.splice(0))effect();return tree;}
function tick(){const jobs=[...frames];frames.clear();for(const [,fn]of jobs)fn(1000);}
function unmount(){h.slots[0].current=null;for(const slot of h.slots)slot?.cleanup?.();}
beforeEach(()=>{h.slots=[];h.at=0;h.pending=[];h.draw.mockReset().mockReturnValue(true);frames.clear();serial=0;vi.stubGlobal('requestAnimationFrame',(fn:FrameRequestCallback)=>{frames.set(++serial,fn);return serial;});vi.stubGlobal('cancelAnimationFrame',(id:number)=>frames.delete(id));vi.stubGlobal('matchMedia',()=>({matches:false}));});
it('an animated swatch follows a new look without needing the pointer to leave',()=>{
 const old:OrbLook={type:'mist',palette:'sky'},next:OrbLook={type:'halo',palette:'rose'};
 const tree=render(old);tree.props.onPointerEnter();tick();expect(h.draw.mock.lastCall?.[1]).toEqual(old);
 render(next);expect(h.draw.mock.lastCall?.[1]).toEqual(next);tick();
 try{expect(h.draw.mock.lastCall?.[1]).toEqual(next);}finally{unmount();}
});
it('a lost shared draw can recover after the context is restored',()=>{
 const look:OrbLook={type:'mist',palette:'sky'};h.draw.mockReturnValue(false);
 render(look);const flat=render(look);expect(flat.props.children.type).toBe('span');
 h.draw.mockReturnValue(true);render({...look,palette:'rose'});const restored=render({...look,palette:'rose'});
 try{expect(restored.props.children.type).toBe('canvas');}finally{unmount();}
});
it('pointer leave and unmount stop the animation RAF',()=>{
 const tree=render({type:'silk',palette:'sky'});tree.props.onPointerEnter();expect(frames.size).toBe(1);tick();expect(frames.size).toBe(1);tree.props.onPointerLeave();expect(frames.size).toBe(0);tree.props.onPointerEnter();unmount();expect(frames.size).toBe(0);
});
