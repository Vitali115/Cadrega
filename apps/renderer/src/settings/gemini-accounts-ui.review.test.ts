// Sol's review of 17 November 2026: the page's real handlers, on stubbed hooks. The page's state is
// React's (stubbed by slot); what the core is told, the accounts and the sign-ins are the real stores'
// over a real Client (models.ts, notch/updates.ts, settings/cliParts.tsx `providerSetup`).
import {beforeEach,expect,it,vi} from 'vitest';
const h=vi.hoisted(()=>{
 const media=()=>({matches:false,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){}});
 (globalThis as any).matchMedia=media;(globalThis as any).window={matchMedia:media,addEventListener(){},removeEventListener(){}};
 (globalThis as any).localStorage={getItem:()=>null,setItem(){},removeItem(){}};(globalThis as any).sessionStorage={getItem:()=>null,setItem(){},removeItem(){}};(globalThis as any).location={search:'',hash:''};
 return{slots:[] as any[],at:0,appearance:null as any};
});
vi.mock("./controls", async (original) => ({
  ...await original<typeof import("./controls")>(),
  useSettingsNav: () => ({ activeTab: "", setSubView: vi.fn(), setActiveTab: vi.fn(), closeSettings: vi.fn() }),
  // The modal's toast is a context of React's: outside one, saying something does nothing.
  useSettingsToast: () => () => {},
}));
vi.mock('react',async()=>({...await vi.importActual<any>('react'),useEffect:()=>{},useMemo:(fn:any)=>fn(),useState:(init:any)=>{const i=h.at++;if(!h.slots[i])h.slots[i]={value:typeof init==='function'?init():init};return[h.slots[i].value,(v:any)=>{h.slots[i].value=typeof v==='function'?v(h.slots[i].value):v;}];},useRef:(init:any)=>{const i=h.at++;return h.slots[i]??(h.slots[i]={current:init});}}));
vi.mock('../ui',()=>({Icon:()=>null,useCell:(c:any)=>c.get()}));
vi.mock('../appearance',()=>({appearanceStore:()=>h.appearance}));
vi.mock('../ModelPicker',()=>({ProviderMark:()=>null}));
vi.mock('../CxMenu',()=>({CxMenu:()=>null}));
vi.mock('../AgentAvatar',()=>({AgentAvatar:()=>null}));
vi.mock('@numeric-text/react',()=>({default:()=>null}));
import {Cell,Client} from '../../../../packages/client/src/index';
import {appearanceSchema} from '../../../../packages/contracts/src/index';
import {ProviderSettings} from '../ProviderSettings';
import {modelStore} from '../models';
import {providerSetup} from './cliParts';
// Several Gemini accounts in Settings › Provider e modelli: added from the same «Aggiungi account»
// as the others (in one press, or from «Altre opzioni…»), signed in through Google, no «Esci» (the
// core's Gemini logout always refuses), and «Rimuovi» after a confirmation.
const account=(id:string,name:string,extra:any={})=>({id,name,provider:id.split(':')[0],managed:true,enabled:true,state:'connected',...extra});
function all(n:any):any[]{if(!n||typeof n!=='object')return[];if(Array.isArray(n))return n.flatMap(all);return[n,...all(n.props?.children),...all(n.props?.actions),...all(n.props?.say)];}
const gemini='antigravity:11111111-2222-4333-8444-555555555555',made='antigravity:22222222-3333-4444-8555-666666666666';
function setup(){
 const accounts=[account('antigravity:default','Gemini'),account(gemini,'Gemini lavoro',{state:'signedOut'})];const requests:any[]=[];
 const client=new Client({request:async(r:any)=>{requests.push(r);if(r.method==='accounts.list')return accounts;if(r.method==='models.list')return store.catalog.get();if(r.method==='accounts.add'){const next=account(made,r.name,{state:'signedOut'});accounts.push(next);return next;}if(r.method==='accounts.login')return{accountId:r.accountId,status:'pending',expiresAt:0};if(r.method==='accounts.loginStatus')return{accountId:r.accountId,status:'pending',authUrl:'https://accounts.google.com/o/oauth2/v2/auth?state=x',expiresAt:0};return null;},subscribe:()=>()=>{}} as never);
 // The first account is signed in and lists Gemini's model; the other waits for its sign-in.
 const store=modelStore(client);store.catalog.set({models:[{provider:'antigravity',model:'gemini',label:'Gemini',description:'',efforts:[],effort:'',fast:false,isDefault:true}],errors:{},accounts} as never);store.readState.set('read');
 providerSetup(client).accounts.set(accounts as never);
 h.appearance={state:new Cell(appearanceSchema.parse({font:'system',theme:'light',providers:{order:accounts.map(a=>a.id),colors:{},hidden:[],subagentTint:true}})),update(change:any){this.state.set({...this.state.get(),...change});}};
 return{client,requests,engine:providerSetup(client)};
}
function render(client:any,initialAccount?:string){h.at=0;return ProviderSettings({client,initialAccount});}
const details=(tree:any)=>all(tree).find(n=>n.type?.name==='Details');
/** «Aggiungi account»'s menu while it is open, and one of its choices by what it adds. */
const addMenu=(tree:any)=>all(tree).find(n=>n.type?.name==='CxMenu'&&n.props.items?.some((i:any)=>i.attrs?.['data-add']));
const addItem=(tree:any,id:string)=>addMenu(tree).props.items.find((i:any)=>i.attrs?.['data-add']===id);
/** Everything the core was asked has been answered, and what followed it is done. */
const flush=()=>new Promise(done=>setTimeout(done,0));
const buttons=(tree:any)=>all(tree).filter(n=>typeof n.props?.onClick==='function'&&typeof n.props?.children==='string');
const sign=(requests:any[])=>requests.filter(r=>r.method==='accounts.add'||r.method==='accounts.login'||r.method==='antigravity.login');
beforeEach(()=>{h.slots=[];h.at=0;(window as any).cadregaDesktop={openClaudeLogin:vi.fn(async()=>{}),openCodexLogin:vi.fn(async()=>{}),openAntigravityLogin:vi.fn(async()=>{})};});

it('adds a Gemini account in one press with its name only, then starts its Google sign-in',async()=>{
 const {client,requests,engine}=setup();let tree=render(client);
 all(tree).find(n=>n.props?.['data-setting']==='add-account').props.onClick({currentTarget:{}});tree=render(client);
 expect(addMenu(tree)).toBeDefined();
 // Gemini is among the one-press choices, with Codex, Claude and its key.
 expect(addMenu(tree).props.items.filter((i:any)=>i.attrs?.['data-add']).map((i:any)=>i.attrs['data-add'])).toEqual(['codex','claude','claude-key','antigravity','more']);
 addItem(tree,'antigravity').onSelect();await flush();tree=render(client);
 // A Gemini account is already a row: this is another one of Cadrega's own, by the next free name,
 // signed in as an account (never the first one's `antigravity.login`).
 expect(sign(requests)).toEqual([{method:'accounts.add',provider:'antigravity',name:'Gemini 2'},{method:'accounts.login',accountId:made}]);
 expect(engine.state.get().logins.get(made)).toMatchObject({key:made,provider:'antigravity',status:'pending'});
 // The menu is put away, and the new account's card says its sign-in is under way.
 expect(addMenu(tree)).toBeUndefined();
 expect(all(tree).filter(n=>n.props?.['data-card']!==undefined).map(n=>[n.props['data-account'],n.props['data-state']])).toEqual([['antigravity:default','ready'],[gemini,'todo'],[made,'signing']]);
 // It has a colour of its own, written down with the others'.
 expect(h.appearance.state.get().providers.colors[made]).toEqual(expect.any(String));
});

it('adds a Gemini account from «Altre opzioni…» with its name only, then starts its Google sign-in',async()=>{
 const {client,requests}=setup();let tree=render(client);
 all(tree).find(n=>n.props?.['data-setting']==='add-account').props.onClick({currentTarget:{}});tree=render(client);
 addItem(tree,'more').onSelect();tree=render(client);
 let add=all(tree).find(n=>n.type?.name==='AddAccount');expect(add.props.draft).toMatchObject({provider:'claude',kind:'account'});// One rule for every way of adding (cliParts.tsx `freeName`): the provider's bare name while it is free, then «… 2».
 expect(add.props.names).toEqual({claude:'Claude',codex:'Codex',antigravity:'Gemini 2'});
 // The provider is chosen in the dialog itself: a draft still called by a free name takes Gemini's.
 const provider=all(add.type(add.props)).find(n=>n.type?.name==='Segmented'&&n.props.value==='claude');
 expect(provider.props.options).toEqual([['claude','Claude'],['codex','Codex'],['antigravity','Gemini']]);
 provider.props.onChange('antigravity');tree=render(client);
 add=all(tree).find(n=>n.type?.name==='AddAccount');expect(add.props.draft).toMatchObject({provider:'antigravity',kind:'account',name:'Gemini 2',apiKey:''});
 // Its dialog asks for nothing but the name and the colour: no key, no connection, no place for credentials.
 const dialog=add.type(add.props);expect(dialog.props.title).toBe('Aggiungi un account Gemini');expect(all(dialog).filter(n=>n.type?.name==='Segmented')).toHaveLength(1);expect(all(dialog).some(n=>n.props?.type==='password')).toBe(false);
 add.props.onCreate();await flush();
 expect(sign(requests)).toEqual([{method:'accounts.add',provider:'antigravity',name:'Gemini 2'},{method:'accounts.login',accountId:made}]);
 expect(all(render(client)).some(n=>n.type?.name==='AddAccount')).toBe(false);
});

it('shows no «Esci» for a Gemini account, and removes it only after the confirmation',async()=>{
 const {client,requests}=setup();const tree=render(client,'antigravity:default');const d=details(tree);
 expect(d.props.entry.id).toBe('antigravity:default');expect(d.props.state).toEqual({word:'Pronto',tone:'on',ok:true});
 const start=h.at;let body=d.type(d.props);
 expect(buttons(body).map((b:any)=>b.props.children)).not.toContain('Esci');
 expect(all(body).some((n:any)=>n.props?.['data-detail-act']==='signout')).toBe(false);
 buttons(body).find((b:any)=>b.props.children==='Rimuovi').props.onClick();
 expect(requests.some(r=>r.method==='accounts.remove')).toBe(false);
 h.at=start;body=d.type(d.props);
 expect(all(body).filter((n:any)=>n.props?.className==='pvx-foot-say').map((n:any)=>n.props.children)).toContain('Rimuovere «Gemini» ed eliminare il suo accesso da questo Mac? Le chat restano e puoi riprenderle con un altro account.');
 buttons(body).find((b:any)=>b.props.children==='Rimuovi account').props.onClick();await flush();
 expect(requests).toContainEqual({method:'accounts.remove',accountId:'antigravity:default'});
 expect(requests.filter(r=>r.method==='accounts.remove')).toHaveLength(1);expect(requests.some(r=>r.method==='accounts.logout')).toBe(false);
});

it('starts a signed-out Gemini account\'s sign-in from its own panel, the attempt kept on that account',async()=>{
 const {client,requests,engine}=setup();
 let tree=render(client,gemini);let d=details(tree);
 expect(d.props.entry.id).toBe(gemini);expect(d.props.state).toEqual({word:'Accesso richiesto',tone:'warn',ok:false});expect(d.props.login).toBeNull();
 // «Accedi», on the sign-in's own line of the panel.
 const signIn=all(d.type(d.props)).find((n:any)=>n.props?.['data-detail-act']==='signin');expect(signIn.props.children).toBe('Accedi');
 signIn.props.onClick();await flush();tree=render(client,gemini);d=details(tree);
 expect(sign(requests)).toEqual([{method:'accounts.login',accountId:gemini}]);
 expect(d.props.login).toMatchObject({key:gemini,provider:'antigravity',status:'pending'});
 expect([...engine.state.get().logins.keys()]).toEqual([gemini]);
 // While it waits the panel has the sign-in's own actions in place of «Accedi», and the first account's view has none.
 const waiting=d.type(d.props);expect(all(waiting).some((n:any)=>n.props?.['data-detail-act']==='signin')).toBe(false);expect(all(waiting).filter((n:any)=>n.type?.name==='LoginActions').map((n:any)=>n.props.attempt.key)).toEqual([gemini]);
 h.slots=[];expect(details(render(client,'antigravity:default')).props.login).toBeNull();
});
