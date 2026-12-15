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
import {providerEntries} from '../providers';
const account=(id:string,name=id)=>({id,name,provider:id.split(':')[0],managed:true,enabled:true,state:'connected',kind:'account',storage:'keyring'});
function all(n:any):any[]{if(!n||typeof n!=='object')return[];if(Array.isArray(n))return n.flatMap(all);return[n,...all(n.props?.children),...all(n.props?.actions),...all(n.props?.state)];}
function setup(){const accounts=[account('claude:a','Claude A'),account('codex:b','Codex B')];const requests:any[]=[];const client:any={usage:new Cell({accounts:[]}),accountNeeds:new Cell({}),request:async(r:any)=>{requests.push(r);if(r.method==='accounts.list')return accounts;if(r.method==='accounts.login')return{accountId:r.accountId,status:'pending',requiresCode:true,authUrl:'https://login.invalid/FAKE'};return{};}};h.model={catalog:new Cell({models:[],errors:{},accounts}),load:vi.fn(async()=>{})};h.appearance={state:new Cell(appearanceSchema.parse({font:'system',theme:'light',providers:{order:accounts.map(a=>a.id),colors:{'claude:a':'coral','codex:b':'aqua'},hidden:['meta:default'],subagentTint:true}})),update(change:any){this.state.set({...this.state.get(),...change});}};return{client,requests,accounts};}
function render(client:any){h.at=0;return ProviderSettings({client});}
const details=(tree:any)=>all(tree).find(n=>n.type?.name==='Details');
const cards=(tree:any)=>all(tree).filter(n=>n.props?.className==='pvx-card-hit');
beforeEach(()=>{h.slots=[];h.at=0;vi.stubGlobal('window',{cadregaDesktop:{openClaudeLogin:vi.fn(async()=>{}),openCodexLogin:vi.fn(async()=>{})}});});
it('a catalogue refresh during drag must not crash when a new card appears',()=>{
 const {client,accounts}=setup();let tree=render(client);const grid=all(tree).find(n=>n.props?.className==='pvx-grid');const boxes=[{left:0,top:0,width:100,height:60},{left:110,top:0,width:100,height:60}];
 grid.props.ref.current={querySelectorAll:()=>boxes.map(box=>({getBoundingClientRect:()=>box}))};
 cards(tree)[0].props.onPointerDown({button:0,pointerId:1,clientX:50,clientY:30,currentTarget:{setPointerCapture:()=>{}}});
 tree=render(client);cards(tree)[0].props.onPointerMove({clientX:160,clientY:30});tree=render(client);
 h.model.catalog.set({models:[],errors:{},accounts:[...accounts,account('codex:c','New C')]});
 expect(()=>render(client)).not.toThrow();
});
it('keyboard ordering skips unavailable non-card providers, moving one visible slot',()=>{
 const {client}=setup();h.model.catalog.set({...h.model.catalog.get(),errors:{grok:'synthetic unavailable'}});const prefs=h.appearance.state.get();prefs.providers.order=['claude:a','grok:default','codex:b'];h.appearance.state.set(prefs);
 const tree=render(client);cards(tree)[1].props.onKeyDown({altKey:true,key:'ArrowLeft',preventDefault:()=>{}});
 const visible=providerEntries(h.model.catalog.get(),h.appearance.state.get().providers).filter(e=>e.ready||e.account).map(e=>e.id);
 expect(visible).toEqual(['codex:b','claude:a']);
});
it.each(['onColor','onTint','onHidden'])('%s preserves unrelated appearance and provider settings',kind=>{
 const {client}=setup();const before=structuredClone(h.appearance.state.get()),expected=structuredClone(before);const d=details(render(client));
 if(kind==='onColor'){d.props.onColor('blue');expected.providers.colors['claude:a']='blue';}
 if(kind==='onTint'){d.props.onTint(false);expected.providers.subagentTint=false;}
 if(kind==='onHidden'){d.props.onHidden();expected.providers.hidden.push('claude:a');}
 expect(h.appearance.state.get()).toEqual(expected);
});
it('all account actions target the selected account, and a pending login can be recovered by its card',async()=>{
 const {client,requests,accounts}=setup();accounts[1].state='signedOut';let tree=render(client);
 cards(tree)[1].props.onClick({detail:0});tree=render(client);let d=details(tree);expect(d.props.entry.id).toBe('codex:b');
 await d.props.state.props.onClick();await Promise.resolve();await Promise.resolve();tree=render(client);d=details(tree);expect(d.props.login?.accountId).toBe('codex:b');
 cards(tree)[0].props.onClick({detail:0});tree=render(client);expect(details(tree).props.login).toBeNull();expect(cards(tree)[1].props['aria-label']).toContain('Accesso in corso');
 cards(tree)[1].props.onClick({detail:0});tree=render(client);d=details(tree);expect(d.props.login?.accountId).toBe('codex:b');
 d.props.onCancelLogin(d.props.login);await Promise.resolve();expect(requests).toContainEqual({method:'accounts.cancelLogin',accountId:'codex:b'});
});
it('rename, logout and disable keep their selected account id',async()=>{
 const {client,requests}=setup();const d=details(render(client));
 d.props.onRename('New name');await Promise.resolve();d.props.onSignOut(d.props.entry.account);await Promise.resolve();d.props.onEnabled(d.props.entry.account);await Promise.resolve();
 expect(requests).toContainEqual({method:'accounts.update',accountId:'claude:a',name:'New name'});
 expect(requests).toContainEqual({method:'accounts.logout',accountId:'claude:a'});
 expect(requests).toContainEqual({method:'accounts.update',accountId:'claude:a',enabled:false});
});
it('new synthetic API key is only sent in the command; echoed errors are redacted',async()=>{
 const {client,requests}=setup(),secret='FAKE-REVIEW-KEY-only-123456';const request=client.request;
 client.request=async(r:any)=>{if(r.method==='accounts.add'){requests.push(r);throw Error('Rejected '+secret);}return request(r);};
 let tree=render(client);all(tree).find(n=>n.props?.['data-setting']==='add-account').props.onClick({currentTarget:{}});tree=render(client);
 all(tree).find(n=>n.type?.name==='ProviderChoice').props.onPick('claude');tree=render(client);
 let add=all(tree).find(n=>n.type?.name==='AddAccount');add.props.onChange({...add.props.draft,kind:'apiKey',apiKey:secret});tree=render(client);add=all(tree).find(n=>n.type?.name==='AddAccount');add.props.onCreate();
 await Promise.resolve();await Promise.resolve();tree=render(client);
 expect(requests.find(r=>r.method==='accounts.add')?.apiKey).toBe(secret);
 const error=all(tree).find(n=>n.props?.role==='alert');expect(error.props.children).toContain('[redacted]');expect(JSON.stringify(tree)).not.toContain(secret);expect(JSON.stringify(h.appearance.state.get())).not.toContain(secret);
});
it('change API key uses the selected account and a synthetic error cannot expose the key',async()=>{
 const {client,requests}=setup();h.model.catalog.set({...h.model.catalog.get(),accounts:[{...account('claude:key','API account'),kind:'apiKey'}]});const secret='FAKE-CHANGED-KEY-only';
 const request=client.request;client.request=async(r:any)=>{if(r.method==='accounts.update'&&r.apiKey){requests.push(r);throw Error('Bad '+secret);}return request(r);};
 let tree=render(client);details(tree).props.onEditKey();tree=render(client);all(tree).find(n=>n.type?.name==='EditApiKey').props.onSave(secret);await Promise.resolve();await Promise.resolve();tree=render(client);
 expect(requests).toContainEqual({method:'accounts.update',accountId:'claude:key',apiKey:secret});expect(JSON.stringify(tree)).not.toContain(secret);
});
it('Add account, unavailable providers and setup Antigravity are outside the draggable slots; cancel saves nothing',()=>{
 const {client}=setup();h.model.catalog.set({...h.model.catalog.get(),errors:{grok:'synthetic'}});let tree=render(client);const grid=all(tree).find(n=>n.props?.className==='pvx-grid');expect(all(tree).filter(n=>n.props?.['data-card']!==undefined)).toHaveLength(2);
 const before=structuredClone(h.appearance.state.get());grid.props.ref.current={querySelectorAll:()=>[0,1].map(i=>({getBoundingClientRect:()=>({left:110*i,top:0,width:100,height:60})}))};cards(tree)[0].props.onPointerDown({button:0,pointerId:1,clientX:50,clientY:30,currentTarget:{setPointerCapture:()=>{}}});tree=render(client);cards(tree)[0].props.onPointerMove({clientX:160,clientY:30});tree=render(client);cards(tree)[0].props.onPointerCancel();tree=render(client);expect(all(tree).find(n=>n.props?.className==='pvx-grid')).toBeTruthy();expect(h.appearance.state.get()).toEqual(before);
});
