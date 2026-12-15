// Second reading of codex/gemini-account, head cf6959a8: Settings › Providers on a Mac where
// Gemini's runtime is not installed (or nobody ever signed in). The setup card is the only place
// that installs the runtime (AntigravitySetup.tsx: `antigravity.install`), and it is shown only
// while no Gemini entry is listed (ProviderSettings.tsx: `!antigravityListed`). Since a3da57c5 the
// first account is always in the catalog's accounts and in accounts.list, so its entry is always
// listed and the setup card never shows: nothing left installs the runtime.
import {beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({slots:[] as any[],at:0,appearance:null as any,model:null as any}));
vi.mock("./controls", async (original) => ({
  ...await original<typeof import("./controls")>(),
  useSettingsNav: () => ({ activeTab: "", setSubView: vi.fn() }),
}));
vi.mock('react',async()=>({...await vi.importActual<any>('react'),useEffect:()=>{},useMemo:(fn:any)=>fn(),useState:(init:any)=>{const i=h.at++;if(!h.slots[i])h.slots[i]={value:typeof init==='function'?init():init};return[h.slots[i].value,(v:any)=>{h.slots[i].value=typeof v==='function'?v(h.slots[i].value):v;}];},useRef:(v:any)=>({current:v})}));
vi.mock('../ui',()=>({Icon:()=>null,useCell:(c:any)=>c.get()}));
vi.mock('../models',()=>({modelStore:()=>h.model}));
vi.mock('../appearance',()=>({appearanceStore:()=>h.appearance}));
vi.mock('../ModelPicker',()=>({ProviderMark:()=>null}));
vi.mock('../CxMenu',()=>({CxMenu:()=>null}));
vi.mock('../AgentAvatar',()=>({AgentAvatar:()=>null}));
vi.mock('../AntigravitySetup',()=>({AntigravitySetup:function AntigravitySetup(){return null;}}));
import {Cell} from '../../../../packages/client/src/index';
import {appearanceSchema} from '../../../../packages/contracts/src/index';
import {ProviderSettings} from '../ProviderSettings';

function all(n:any):any[]{if(!n||typeof n!=='object')return[];if(Array.isArray(n))return n.flatMap(all);return[n,...all(n.props?.children),...all(n.props?.actions),...all(n.props?.state),...all(n.props?.say)];}
beforeEach(()=>{h.slots=[];h.at=0;vi.stubGlobal('window',{cadregaDesktop:{openClaudeLogin:vi.fn(async()=>{}),openCodexLogin:vi.fn(async()=>{}),openAntigravityLogin:vi.fn(async()=>{})}});});
function page(first:any,catalogAccounts:any[],errors:any){
 const codex={id:'codex:default',name:'Codex',provider:'codex',managed:false,enabled:true,state:'connected'};
 const client:any={usage:new Cell({accounts:[]}),accountNeeds:new Cell({}),request:async(r:any)=>r.method==='accounts.list'?[codex,first]:{}};
 h.model={catalog:new Cell({models:[],errors,accounts:[codex,...catalogAccounts]}),load:vi.fn(async()=>{})};
 h.appearance={state:new Cell(appearanceSchema.parse({font:'system',theme:'light',providers:{order:['codex:default','antigravity:default'],colors:{},hidden:[],subagentTint:true}})),update(change:any){this.state.set({...this.state.get(),...change});}};
 h.at=0;ProviderSettings({client});
 const slot=h.slots.findIndex(s=>s.value===null);
 h.slots[slot].value=[codex,first];
 h.at=0;return all(ProviderSettings({client}));
}
const setup=(tree:any[])=>tree.some(n=>n.type?.name==='AntigravitySetup');

it('still offers the setup card when Gemini’s runtime is not installed',()=>{
 // What the core sends without a runtime: the catalog's error for the provider, the first account
 // listed as signed out by the catalog and as unavailable by accounts.list.
 const first={id:'antigravity:default',name:'Gemini',provider:'antigravity',managed:true,enabled:true};
 const tree=page({...first,state:'unavailable'},[{...first,state:'signedOut'}],{antigravity:'Error: Install the Antigravity ACP runtime in Settings → Providers → Antigravity.'});
 expect(setup(tree)).toBe(true);
});
it('CONFIRMED: with the first account removed and none left, the setup card is back',()=>{
 const codex={id:'codex:default',name:'Codex',provider:'codex',managed:false,enabled:true,state:'connected'};
 const client:any={usage:new Cell({accounts:[]}),accountNeeds:new Cell({}),request:async(r:any)=>r.method==='accounts.list'?[codex]:{}};
 h.model={catalog:new Cell({models:[],errors:{},accounts:[codex]}),load:vi.fn(async()=>{})};
 h.appearance={state:new Cell(appearanceSchema.parse({font:'system',theme:'light',providers:{order:['codex:default'],colors:{},hidden:[],subagentTint:true}})),update(change:any){this.state.set({...this.state.get(),...change});}};
 h.at=0;ProviderSettings({client});
 const slot=h.slots.findIndex(s=>s.value===null);
 h.slots[slot].value=[codex];
 h.at=0;expect(setup(all(ProviderSettings({client})))).toBe(true);
});
