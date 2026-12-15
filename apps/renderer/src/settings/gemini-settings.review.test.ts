// Review of codex/gemini-account at fa73f5b1: Settings › Providers with the owner's present state,
// one Gemini sign-in. The builder's own harness (apps/renderer/src/settings/gemini-accounts-ui.review.test.ts),
// with the catalog as the core makes it for one account: catalog.ts lists Gemini accounts only when
// there are several, or one that is not the first (`entries.length > 1 || …`), and the page takes
// its accounts from the catalog whenever the catalog has any (ProviderSettings.tsx:154; Codex's are
// always there). So the one Gemini sign-in has no account behind its card: no «Turn off or remove».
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
vi.mock('../AntigravitySetup',()=>({AntigravitySetup:()=>null}));
import {Cell} from '../../../../packages/client/src/index';
import {appearanceSchema} from '../../../../packages/contracts/src/index';
import {ProviderSettings} from '../ProviderSettings';

function all(n:any):any[]{if(!n||typeof n!=='object')return[];if(Array.isArray(n))return n.flatMap(all);return[n,...all(n.props?.children),...all(n.props?.actions),...all(n.props?.state),...all(n.props?.say)];}
const details=(tree:any)=>all(tree).find(n=>n.type?.name==='Details');
const buttons=(tree:any)=>all(tree).filter(n=>typeof n.props?.onClick==='function'&&typeof n.props?.children==='string');
beforeEach(()=>{h.slots=[];h.at=0;vi.stubGlobal('window',{cadregaDesktop:{openClaudeLogin:vi.fn(async()=>{}),openCodexLogin:vi.fn(async()=>{}),openAntigravityLogin:vi.fn(async()=>{})}});});

it('lets the one Gemini sign-in be removed from its card',()=>{
 const codex={id:'codex:default',name:'Codex',provider:'codex',managed:false,enabled:true,state:'connected'};
 const first={id:'antigravity:default',name:'Gemini',provider:'antigravity',managed:true,enabled:true,state:'connected'};
 // What the core sends: the catalog's accounts without the one Gemini account, its model untagged; accounts.list with it.
 const catalog={models:[{provider:'antigravity',model:'gemini',label:'Gemini',description:'',efforts:[],effort:'',fast:false,isDefault:true}],errors:{},accounts:[codex]};
 const client:any={usage:new Cell({accounts:[]}),accountNeeds:new Cell({}),request:async(r:any)=>r.method==='accounts.list'?[codex,first]:{}};
 h.model={catalog:new Cell(catalog),load:vi.fn(async()=>{})};
 h.appearance={state:new Cell(appearanceSchema.parse({font:'system',theme:'light',providers:{order:['codex:default','antigravity:default'],colors:{},hidden:[],subagentTint:true}})),update(change:any){this.state.set({...this.state.get(),...change});}};
 // The page's own list of accounts, as its first load leaves it.
 h.at=0;ProviderSettings({client,initialAccount:'antigravity:default'});
 const slot=h.slots.findIndex(s=>s.value===null);
 h.slots[slot].value=[codex,first];
 h.at=0;const tree=ProviderSettings({client,initialAccount:'antigravity:default'});
 const d=details(tree);
 expect(d.props.entry.id).toBe('antigravity:default');
 const body=d.type(d.props);
 expect(buttons(body).map((b:any)=>b.props.children)).toContain('Rimuovi…');
});
