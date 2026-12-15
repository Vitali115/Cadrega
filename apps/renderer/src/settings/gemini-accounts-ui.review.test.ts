// Sol's review of 17 November 2026 (imports changed only): the page's real handlers, on stubbed hooks.
import {beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>({slots:[] as any[],at:0,appearance:null as any,model:null as any}));
vi.mock("./controls", async (original) => ({
  ...await original<typeof import("./controls")>(),
  useSettingsNav: () => ({ activeTab: "", setSubView: vi.fn() }),
}));
vi.mock('react',async()=>({...await vi.importActual<any>('react'),useEffect:()=>{},useMemo:(fn:any)=>fn(),useState:(init:any)=>{const i=h.at++;if(!h.slots[i])h.slots[i]={value:typeof init==='function'?init():init};return[h.slots[i].value,(v:any)=>{h.slots[i].value=typeof v==='function'?v(h.slots[i].value):v;}];},useRef:(init:any)=>{const i=h.at++;return h.slots[i]??(h.slots[i]={current:init});}}));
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
// Several Gemini accounts in Settings › Providers: added from the same menu, signed in through
// Google with its page opened once it appears, no «Esci», and «Remove» after a confirmation.
const account=(id:string,name:string,extra:any={})=>({id,name,provider:id.split(':')[0],managed:true,enabled:true,state:'connected',...extra});
function all(n:any):any[]{if(!n||typeof n!=='object')return[];if(Array.isArray(n))return n.flatMap(all);return[n,...all(n.props?.children),...all(n.props?.actions),...all(n.props?.state),...all(n.props?.say)];}
const gemini='antigravity:11111111-2222-4333-8444-555555555555';
function setup(){const accounts=[account('antigravity:default','Gemini'),account(gemini,'Gemini lavoro',{state:'signedOut'})];const requests:any[]=[];const client:any={usage:new Cell({accounts:[]}),accountNeeds:new Cell({}),request:async(r:any)=>{requests.push(r);if(r.method==='accounts.list')return accounts;if(r.method==='accounts.add')return account(gemini,r.name,{state:'signedOut'});if(r.method==='accounts.login')return{accountId:r.accountId,status:'pending',expiresAt:0};if(r.method==='accounts.loginStatus')return{accountId:r.accountId,status:'pending',authUrl:'https://accounts.google.com/o/oauth2/v2/auth?state=x',expiresAt:0};return{};}};h.model={catalog:new Cell({models:[],errors:{},accounts}),load:vi.fn(async()=>{})};h.appearance={state:new Cell(appearanceSchema.parse({font:'system',theme:'light',providers:{order:accounts.map(a=>a.id),colors:{},hidden:[],subagentTint:true}})),update(change:any){this.state.set({...this.state.get(),...change});}};return{client,requests};}
function render(client:any,initialAccount?:string){h.at=0;return ProviderSettings({client,initialAccount});}
const details=(tree:any)=>all(tree).find(n=>n.type?.name==='Details');
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
const buttons=(tree:any)=>all(tree).filter(n=>typeof n.props?.onClick==='function'&&typeof n.props?.children==='string');
beforeEach(()=>{h.slots=[];h.at=0;vi.stubGlobal('window',{cadregaDesktop:{openClaudeLogin:vi.fn(async()=>{}),openCodexLogin:vi.fn(async()=>{}),openAntigravityLogin:vi.fn(async()=>{})}});});

it('adds a Gemini account from the dialog with its name only, then starts its Google sign-in',async()=>{
 const {client,requests}=setup();let tree=render(client);
 all(tree).find(n=>n.props?.['data-setting']==='add-account').props.onClick({currentTarget:{}});tree=render(client);
 const choice=all(tree).find(n=>n.type?.name==='ProviderChoice');
 expect(choice).toBeTruthy();choice.props.onPick('antigravity');tree=render(client);
 const add=all(tree).find(n=>n.type?.name==='AddAccount');expect(add.props.draft).toMatchObject({provider:'antigravity',name:'Gemini 2'});
 add.props.onCreate();await flush();
 expect(requests).toContainEqual({method:'accounts.add',provider:'antigravity',name:'Gemini 2'});
 expect(requests).toContainEqual({method:'accounts.login',accountId:gemini});
});

it('shows no «Esci» for a Gemini account, and removes it only after the confirmation',async()=>{
 const {client,requests}=setup();const tree=render(client,'antigravity:default');const d=details(tree);
 expect(d.props.entry.id).toBe('antigravity:default');
 const start=h.at;let body=d.type(d.props);
 expect(buttons(body).map((b:any)=>b.props.children)).not.toContain('Esci');
 buttons(body).find((b:any)=>b.props.children==='Rimuovi…').props.onClick();
 expect(requests.some(r=>r.method==='accounts.remove')).toBe(false);
 h.at=start;body=d.type(d.props);
 expect(JSON.stringify(all(body).map((n:any)=>typeof n.props?.say==='string'?n.props.say:''))).toContain('eliminare il suo accesso Google da questo Mac');
 buttons(body).find((b:any)=>b.props.children==='Rimuovi account').props.onClick();await flush();
 expect(requests).toContainEqual({method:'accounts.remove',accountId:'antigravity:default'});
});

it('starts a signed-out Gemini account\'s sign-in from its own panel, the attempt kept on that account',async()=>{
 const {client,requests}=setup();
 let tree=render(client,gemini);let d=details(tree);
 await d.props.state.props.onClick?.();await flush();tree=render(client,gemini);d=details(tree);
 expect(requests).toContainEqual({method:'accounts.login',accountId:gemini});
 expect(d.props.login).toMatchObject({accountId:gemini,status:'pending'});
});
