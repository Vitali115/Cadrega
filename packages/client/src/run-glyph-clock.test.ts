// From GPT-6 Astra's review of ec034197 (review-tests/web-clock.test.tsx): the real component,
// React's hooks and the DOM stood in for, no window.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({effects: [] as Array<() => unknown>, refs: [] as unknown[], refAt: 0, ticks: [] as number[]}));
vi.mock("react", async original => ({...await original<typeof import("react")>(),
  useEffect: (fn: () => unknown) => { state.effects.push(fn); },
  useMemo: (fn: () => unknown) => fn(),
  useRef: (initial: unknown) => ({current: state.refAt < 2 ? state.refs[state.refAt++] : initial}),
  useState: (value: unknown) => [typeof value === "function" ? value() : value, () => {}],
}));
vi.mock("../../../apps/renderer/src/runProgressGlyphModel", () => ({
  RUN_PROGRESS_GLYPHS: ["█"], runProgressMode: () => "mixed", runProgressMixedSegmentAt: () => ({variantId:"breath",startMs:0,endMs:Infinity}),
  runProgressFrame: (_key: string, elapsed: number) => {state.ticks.push(elapsed);return {glyph:"█",scale:0.9};},
}));
import { RunProgressGlyph } from "../../../apps/renderer/src/RunProgressGlyph";
const cleanups: Array<() => void> = [];
let visible: () => void;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(10_000); state.effects=[];state.ticks=[];state.refAt=0;
  const layer = {style:{opacity:"",transform:""},textContent:"█",replaceChildren() {},getBoundingClientRect:()=>({top:0,height:20})};
  state.refs=[{dataset:{}},layer];
  vi.stubGlobal("matchMedia",()=>({matches:false,addEventListener(){},removeEventListener(){}}));
  vi.stubGlobal("getComputedStyle",()=>({fontWeight:"400",fontSize:"18px",fontFamily:"sans"}));
  vi.stubGlobal("window",{setTimeout:(fn:()=>void,ms:number)=>setTimeout(fn,ms),clearTimeout:(id:any)=>clearTimeout(id)});
  vi.stubGlobal("document",{hidden:false,addEventListener:(_type:string,fn:()=>void)=>{visible=fn;},removeEventListener(){},
    createElement:(tag:string)=>tag==="canvas"?{getContext:()=>({measureText:()=>({actualBoundingBoxDescent:2,actualBoundingBoxAscent:14})})}:
      {style:{cssText:""},append(){},getBoundingClientRect:()=>({top:15})}});
});
afterEach(()=>{for(const fn of cleanups.splice(0))fn();vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();});
function start(active=true) {
  RunProgressGlyph({active,runId:"run",startedAt:0});
  for (const effect of state.effects) {const cleanup=effect();if(typeof cleanup==="function")cleanups.push(cleanup as ()=>void);}
}
it("the web glyph has one 30Hz clock and resumes at current time after being hidden",async()=>{
  start();await vi.advanceTimersByTimeAsync(1000);
  expect(state.ticks.length).toBeGreaterThanOrEqual(29);expect(state.ticks.length).toBeLessThanOrEqual(32);
  expect(vi.getTimerCount()).toBe(1);
  (document as any).hidden=true;visible();await vi.advanceTimersByTimeAsync(50);
  const stopped=state.ticks.length;expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000);expect(state.ticks.length).toBe(stopped);
  (document as any).hidden=false;visible();expect(state.ticks.at(-1)).toBe(Date.now());expect(vi.getTimerCount()).toBe(1);
});
it("a completed run has no clock",()=>{start(false);expect(vi.getTimerCount()).toBe(0);expect(state.ticks).toEqual([]);});
