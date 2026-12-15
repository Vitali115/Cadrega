// Review of codex/isola-colore at a1df3204 (GPT-6 Sol, review-tests/matrix.review.test.ts), copied next to the
// code. Adapted: imports from the contracts package; no JSON written; the badge check covers both
// modes and the four tones (it covered warn and danger in light).
import {it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {certifiedStyle,resolveStyle,contrastRatio} from "@cadrega/contracts";
const css=readFileSync("apps/renderer/src/island/island.css","utf8");
function block(selector:string){const at=css.indexOf(selector);return css.slice(at+selector.length,css.indexOf("}",at)).replace(/^\s*\{/,"");}
function declarations(s:string){return Object.fromEntries([...s.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(m=>[m[1],m[2]]));}
function fill(s:string){return [...s.split(" padding-box")[0]!.matchAll(/#[\da-f]{3,8}\b/gi)].map(m=>m[0]);}
function resolve(s:string,v:Record<string,string>):string {for(let i=0;i<30 && s.includes("var(");i++)s=s.replace(/var\((--[\w-]+)(?:,\s*([^()]*))?\)/g,(_,n,f)=>v[n]??f??"INVALID");return s;}
function blend(a:string,b:string,opacity:number){const c=(s:string)=>s.slice(1).match(/../g)!.map(x=>parseInt(x,16));const x=c(a),y=c(b);return "#"+x.map((n,i)=>Math.round(n*opacity+y[i]!*(1-opacity)).toString(16).padStart(2,"0")).join("");}
const report:any[]=[];
for(const style of ["flat","fume"])for(const mode of ["dark","light"] as const){
 const v={...declarations(block('.isl[data-look="theme"]')),...(mode==="light"?declarations(block('body.synara-light .isl[data-look="theme"]')):{}),"--text":mode==="light"?"#212121":"#dedede","--muted":mode==="light"?"#696969":"#969696",...resolveStyle(certifiedStyle(style)!,mode)};
 const val=(s:string)=>resolve(s,v);
 const body=fill(val("var(--s-menu-bg, var(--s-panel-bg, var(--isl-body)))"));
 const pairs=[
  ["title",val("var(--isl-text)"),body],
  ["secondary",val("var(--isl-sub)"),body],
  ["request",val("var(--isl-text)"),fill(val("var(--s-field-bg,var(--isl-well))"))],
  ["button",val("var(--isl-text)"),fill(val("var(--s-button-bg,var(--isl-pill))"))],
  ["button-hover/pressed",val("var(--isl-text)"),fill(val("var(--s-button-bg-hover,var(--isl-pill-hover))"))],
  ["primary/second-activity",val("var(--isl-on-ink)"),fill(val("var(--s-primary-bg,var(--isl-on))"))],
  ["primary-hover/pressed",val("var(--isl-on-ink)"),fill(val("var(--s-primary-bg-hover,var(--isl-on))"))],
 ] as const;
 for(const [name,ink,grounds] of pairs){const ratio=Math.min(...grounds.map(bg=>contrastRatio(ink,bg)));report.push({style,mode,name,ink,grounds,ratio});it(`${style}/${mode}/${name}`,()=>expect(ratio).toBeGreaterThanOrEqual(4.5));}
 // Disabled controls and quiet state are intentionally faded: recorded, not active-text failures.
 const button=fill(val("var(--s-button-bg,var(--isl-pill))"));
 report.push({style,mode,name:"disabled-button",ratios:body.flatMap(bg=>button.map(b=>contrastRatio(blend(val("var(--isl-text)"),bg,.4),blend(b,bg,.4))))});
 // Adapted: the badges are checked in both modes and for every tone (the theme look's own value first,
 // then the island's base one in dark).
 for(const name of ["warn","danger","ok","info"]){
 const scope=mode==="light"?css.slice(css.indexOf('body.synara-light .isl[data-look="theme"]')):css.slice(css.indexOf('.isl[data-look="theme"] {'),css.indexOf('body.synara-light .isl[data-look="theme"]'));
 const ink=(scope.match(new RegExp("--isl-"+name+":\\s*(#[0-9a-f]+)"))??css.match(new RegExp("--isl-"+name+":\\s*(#[0-9a-f]+)")))![1]!;
 const grounds=body.map(bg=>blend(ink,bg,.18));const ratio=Math.min(...grounds.map(bg=>contrastRatio(ink,bg)));
 report.push({style,mode,name:name+"-badge",ink,grounds,ratio});it(`${style}/${mode}/${name} badge text`,()=>expect(ratio).toBeGreaterThanOrEqual(4.5));
 }
}
it("a custom style that only changes button material leaves panel fallback available",()=>{const doc=structuredClone(certifiedStyle("flat")!);doc.families.button.material="pearl";const vars=resolveStyle(doc,"light");expect(vars["--s-button-bg"]).toBeDefined();expect(vars["--s-panel-bg"]).toBeUndefined();expect(vars["--s-menu-bg"]).toBeUndefined();});
