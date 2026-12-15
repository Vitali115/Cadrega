// Third reading of codex/gemini-account, head ca9c6911: the setup card in every state of Settings ›
// Providers (the builder's harness). All confirmations but the last, which states a corner.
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
const codex={id:'codex:default',name:'Codex',provider:'codex',managed:false,enabled:true,state:'connected'};
const first=(extra:any)=>({id:'antigravity:default',name:'Gemini',provider:'antigravity',managed:true,enabled:true,...extra});
const second=(extra:any)=>({id:'antigravity:11111111-2222-4333-8444-555555555555',name:'Gemini 2',provider:'antigravity',managed:true,enabled:true,...extra});
/** The page with what the core sends: the account list, the catalog's accounts and models. */
function setup(listed:any[],catalogAccounts:any[],models:any[]=[],errors:any={}){
 const client:any={usage:new Cell({accounts:[]}),accountNeeds:new Cell({}),request:async(r:any)=>r.method==='accounts.list'?[codex,...listed]:{}};
 h.model={catalog:new Cell({models,errors,accounts:[codex,...catalogAccounts]}),load:vi.fn(async()=>{})};
 h.appearance={state:new Cell(appearanceSchema.parse({font:'system',theme:'light',providers:{order:['codex:default'],colors:{},hidden:[],subagentTint:true}})),update(change:any){this.state.set({...this.state.get(),...change});}};
 h.slots=[];h.at=0;ProviderSettings({client});
 const slot=h.slots.findIndex(s=>s.value===null);
 h.slots[slot].value=[codex,...listed];
 h.at=0;return all(ProviderSettings({client})).some(n=>n.type?.name==='AntigravitySetup');
}
const model=(extra:any={})=>({provider:'antigravity',model:'gemini',label:'Gemini',description:'',efforts:[],effort:'',fast:false,isDefault:true,...extra});

it('CONFIRMED: the setup card by state: no runtime, not signed in, signed in, turned off, the first removed with another left',()=>{
 // No runtime: the list says unavailable.
 expect(setup([first({state:'unavailable'})],[first({state:'signedOut'})],[],{antigravity:'x'})).toBe(true);
 // The runtime, nobody signed in.
 expect(setup([first({state:'signedOut'})],[first({state:'signedOut'})],[],{antigravity:'x'})).toBe(true);
 // Signed in: the card is gone.
 expect(setup([first({state:'connected'})],[first({state:'connected'})],[model()])).toBe(false);
 // The first turned off, another signed in: no card.
 expect(setup([first({enabled:false,state:'disabled'}),second({state:'connected'})],[first({enabled:false,state:'disabled'}),second({state:'connected'})],[model({providerInstanceId:second({}).id,accountName:'Gemini 2'})])).toBe(false);
 // The first removed, another left and signed in: no card, so nothing there brings antigravity:default back.
 expect(setup([second({state:'connected'})],[second({state:'connected'})],[model({providerInstanceId:second({}).id,accountName:'Gemini 2'})])).toBe(false);
 // The first removed, another left, no runtime: the card is there to install.
 expect(setup([second({state:'unavailable'})],[second({state:'signedOut'})],[],{antigravity:'x'})).toBe(true);
});
// The one corner: no runtime and the only Gemini account turned off. The list says «disabled»
// before it says «unavailable», so no condition holds and nothing offers Install until the account
// is turned on again.
it('offers the setup card when the runtime is missing and the only Gemini account is turned off',()=>{
 expect(setup([first({enabled:false,state:'disabled'})],[first({enabled:false,state:'disabled'})],[],{})).toBe(true);
});
