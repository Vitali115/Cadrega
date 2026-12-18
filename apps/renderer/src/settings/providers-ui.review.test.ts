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
import {ProviderSettings,providerRows} from '../ProviderSettings';
import {providerEntries} from '../providers';
import {modelStore} from '../models';
import {providerSetup} from './cliParts';
const account=(id:string,name=id)=>({id,name,provider:id.split(':')[0],managed:true,enabled:true,state:'connected',kind:'account',storage:'keyring'});
const model=(a:{id:string;name:string;provider:string})=>({provider:a.provider,providerInstanceId:a.id,accountName:a.name,model:'m-'+a.id,label:'Model',description:'',efforts:[],effort:'',fast:false,isDefault:false});
function all(n:any):any[]{if(!n||typeof n!=='object')return[];if(Array.isArray(n))return n.flatMap(all);return[n,...all(n.props?.children),...all(n.props?.actions)];}
/** Everything the tree would draw or hand down, but the core's client itself. */
function dump(tree:any){const seen=new WeakSet();return JSON.stringify(tree,(key,value)=>{if(key==='client'||key==='store'||key==='_owner')return undefined;if(value&&typeof value==='object'){if(seen.has(value))return undefined;seen.add(value);}return value;});}
/** The page over a core that answers as the real one does and remembers what it was asked. */
function setup(accounts:any[]=[account('claude:a','Claude A'),account('codex:b','Codex B')]){
 const requests:any[]=[],answers:Record<string,(r:any)=>unknown>={};
 const client=new Client({request:async(r:any)=>{requests.push(r);if(answers[r.method])return answers[r.method]!(r);if(r.method==='accounts.list')return accounts;if(r.method==='models.list')return store.catalog.get();if(r.method==='accounts.login')return{accountId:r.accountId,status:'pending',requiresCode:true,authUrl:'https://login.invalid/FAKE'};if(r.method==='accounts.cancelLogin')return{accountId:r.accountId,status:'cancelled'};return null;},subscribe:()=>()=>{}} as never);
 const store=modelStore(client);store.catalog.set({models:accounts.map(model),errors:{},accounts} as never);store.readState.set('read');
 providerSetup(client).accounts.set(accounts as never);
 h.appearance={state:new Cell(appearanceSchema.parse({font:'system',theme:'light',providers:{order:accounts.map(a=>a.id),colors:{'claude:a':'coral','codex:b':'aqua'},hidden:['meta:default'],subagentTint:true}})),update(change:any){this.state.set({...this.state.get(),...change});}};
 return{client,requests,accounts,answers,store,engine:providerSetup(client)};
}
function render(client:any){h.at=0;return ProviderSettings({client});}
const details=(tree:any)=>all(tree).find(n=>n.type?.name==='Details');
const cards=(tree:any)=>all(tree).filter(n=>n.props?.className==='pvx-card-hit');
const rows=(tree:any)=>all(tree).filter(n=>n.props?.['data-card']!==undefined);
const grid=(tree:any)=>all(tree).find(n=>typeof n.props?.className==='string'&&n.props.className.startsWith('pvx-grid')&&n.props.ref);
/** «Aggiungi account»'s menu while it is open, and one of its choices by what it adds. */
const addMenu=(tree:any)=>all(tree).find(n=>n.type?.name==='CxMenu'&&n.props.items?.some((i:any)=>i.attrs?.['data-add']));
const addItem=(tree:any,id:string)=>addMenu(tree).props.items.find((i:any)=>i.attrs?.['data-add']===id);
/** Everything the core was asked has been answered, and what followed it is done. */
const flush=()=>new Promise(done=>setTimeout(done,0));
const desktop=()=>(window as any).cadregaDesktop;
beforeEach(()=>{h.slots=[];h.at=0;(window as any).cadregaDesktop={openClaudeLogin:vi.fn(async()=>{}),openCodexLogin:vi.fn(async()=>{})};});
it('a catalogue refresh during drag must not crash when a new row appears',()=>{
 const {client,accounts,store}=setup();let tree=render(client);const boxes=[{left:0,top:0,width:100,height:60},{left:110,top:0,width:100,height:60}];
 grid(tree).props.ref.current={querySelectorAll:()=>boxes.map(box=>({getBoundingClientRect:()=>box}))};
 cards(tree)[0].props.onPointerDown({button:0,pointerId:1,clientX:50,clientY:30,currentTarget:{setPointerCapture:()=>{}}});
 tree=render(client);cards(tree)[0].props.onPointerMove({clientX:160,clientY:30});tree=render(client);
 // The drag is under way: the row follows the pointer, the other makes room.
 expect(grid(tree).props.className).toBe('pvx-grid is-dragging');expect(rows(tree).map(r=>r.props.style.transform)).toEqual(['translate(110px, 0px)','translate(-110px, 0px)']);
 const added=account('codex:c','New C');store.catalog.set({models:[...accounts,added].map(model),errors:{},accounts:[...accounts,added]} as never);
 expect(()=>{tree=render(client);}).not.toThrow();
 // The row the catalog added meanwhile has no slot of the drag: it stays where it is.
 expect(rows(tree).map(r=>r.props['data-account'])).toEqual(['claude:a','codex:b','codex:c']);expect(rows(tree)[2].props.style.transform).toBeUndefined();
 // Released over a list that is no longer the one the drag began among: nothing is saved.
 const before=structuredClone(h.appearance.state.get());cards(tree)[0].props.onPointerUp();expect(h.appearance.state.get()).toEqual(before);
});
it('keyboard ordering skips unavailable providers that are no row, moving one visible slot',()=>{
 const {client,store}=setup();store.catalog.set({...store.catalog.get(),errors:{grok:'synthetic unavailable'}});const prefs=h.appearance.state.get();prefs.providers.order=['claude:a','grok:default','codex:b'];h.appearance.state.set(prefs);
 const tree=render(client);expect(rows(tree).map(r=>r.props['data-account'])).toEqual(['claude:a','codex:b']);
 cards(tree)[1].props.onKeyDown({altKey:true,key:'ArrowLeft',preventDefault:()=>{}});
 const visible=providerRows(providerEntries(store.catalog.get(),h.appearance.state.get().providers)).listed.map(e=>e.id);
 expect(visible).toEqual(['codex:b','claude:a']);
 expect(rows(render(client)).map(r=>r.props['data-account'])).toEqual(['codex:b','claude:a']);
});
it.each(['onColor','onTint','onHidden'])('%s preserves unrelated appearance and provider settings',kind=>{
 const {client}=setup();const before=structuredClone(h.appearance.state.get()),expected=structuredClone(before);const d=details(render(client));
 expect(d.props.entry.id).toBe('claude:a');
 if(kind==='onColor'){d.props.onColor('blue');expected.providers.colors['claude:a']='blue';}
 if(kind==='onTint'){d.props.onTint(false);expected.providers.subagentTint=false;}
 if(kind==='onHidden'){d.props.onHidden();expected.providers.hidden.push('claude:a');}
 expect(h.appearance.state.get()).toEqual(expected);
});
it('all account actions target the selected account, and a pending login can be recovered by its row',async()=>{
 const {client,requests,accounts,engine}=setup();accounts[1].state='signedOut';let tree=render(client);
 cards(tree)[1].props.onClick({detail:0});tree=render(client);let d=details(tree);expect(d.props.entry.id).toBe('codex:b');
 expect(d.props.state).toEqual({word:'Accesso richiesto',tone:'warn',ok:false});expect(d.props.login).toBeNull();
 d.props.onSignIn(d.props.entry.account);await flush();tree=render(client);d=details(tree);
 expect(requests.filter(r=>r.method==='accounts.login')).toEqual([{method:'accounts.login',accountId:'codex:b'}]);
 expect(desktop().openCodexLogin).toHaveBeenCalledWith('https://login.invalid/FAKE');expect(desktop().openClaudeLogin).not.toHaveBeenCalled();
 // The sign-in is kept by its account, in the engine every row shares.
 expect([...engine.state.get().logins.keys()]).toEqual(['codex:b']);
 expect(d.props.login).toMatchObject({key:'codex:b',provider:'codex',status:'pending',requiresCode:true,authUrl:'https://login.invalid/FAKE'});
 // Another account opened: its view has no sign-in, and the one under way is still on its own row.
 cards(tree)[0].props.onClick({detail:0});tree=render(client);expect(details(tree).props.entry.id).toBe('claude:a');expect(details(tree).props.login).toBeNull();expect(cards(tree)[1].props['aria-label']).toContain('Codex B, Accesso in corso');
 const waiting=all(tree).filter(n=>n.type?.name==='LoginActions');expect(waiting.map(n=>n.props.attempt.key)).toEqual(['codex:b']);expect(rows(tree).map(r=>r.props['data-state'])).toEqual(['ready','signing']);
 cards(tree)[1].props.onClick({detail:0});tree=render(client);d=details(tree);expect(d.props.login?.key).toBe('codex:b');
 d.props.onCancelLogin();await flush();expect(requests).toContainEqual({method:'accounts.cancelLogin',accountId:'codex:b'});
 // Called off: nothing waits, and an account that was there before the sign-in is not taken away.
 expect(engine.state.get().logins.size).toBe(0);expect(requests.some(r=>r.method==='accounts.remove')).toBe(false);
 tree=render(client);expect(details(tree).props.login).toBeNull();expect(all(tree).some(n=>n.type?.name==='LoginActions')).toBe(false);
});
it('rename, logout and disable keep their selected account id',async()=>{
 const {client,requests}=setup();const d=details(render(client));
 // One thing at a time on a row (cliParts.tsx `run`): each is done before the next is asked.
 d.props.onRename('New name');await flush();d.props.onSignOut(d.props.entry.account);await flush();d.props.onEnabled(d.props.entry.account);await flush();
 expect(requests).toContainEqual({method:'accounts.update',accountId:'claude:a',name:'New name'});
 expect(requests).toContainEqual({method:'accounts.logout',accountId:'claude:a'});
 expect(requests).toContainEqual({method:'accounts.update',accountId:'claude:a',enabled:false});
 expect(requests.filter(r=>'accountId' in r).every(r=>r.accountId==='claude:a')).toBe(true);
});
it('new synthetic API key is only sent in the command; echoed errors are redacted',async()=>{
 const {client,requests,answers,engine}=setup(),secret='FAKE-REVIEW-KEY-only-123456';
 answers['accounts.add']=()=>{throw Error('Rejected '+secret);};
 // «Aggiungi account» opens its menu; «Altre opzioni…» opens the dialog, where the key is typed.
 let tree=render(client);all(tree).find(n=>n.props?.['data-setting']==='add-account').props.onClick({currentTarget:{}});tree=render(client);
 expect(addMenu(tree).props.items.filter((i:any)=>i.attrs?.['data-add']).map((i:any)=>i.attrs['data-add'])).toEqual(['codex','claude','claude-key','antigravity','more']);
 addItem(tree,'more').onSelect();tree=render(client);expect(addMenu(tree)).toBeUndefined();
 let add=all(tree).find(n=>n.type?.name==='AddAccount');expect(add.props.draft).toMatchObject({provider:'claude',kind:'account'});
 add.props.onChange({...add.props.draft,kind:'apiKey',apiKey:secret});tree=render(client);add=all(tree).find(n=>n.type?.name==='AddAccount');add.props.onCreate();
 await flush();tree=render(client);
 expect(requests.filter(r=>r.method==='accounts.add')).toEqual([{method:'accounts.add',provider:'claude',name:add.props.draft.name,kind:'apiKey',apiKey:secret}]);
 // The dialog is closed, and what the core refused is said under the head, where the account was asked for.
 expect(all(tree).some(n=>n.type?.name==='AddAccount')).toBe(false);expect(addMenu(tree)).toBeUndefined();
 const error=all(tree).find(n=>n.props?.role==='alert');expect(error.props.className).toBe('cli-error pvx-add-error');expect(error.props.children).toBe('Rejected [redacted]');
 expect(dump(tree)).toContain('Rejected [redacted]');expect(dump(tree)).not.toContain(secret);
 expect(JSON.stringify(engine.state.get())).not.toContain(secret);expect(JSON.stringify(h.appearance.state.get())).not.toContain(secret);expect(String(client.error.get())).not.toContain(secret);
});
it('change API key uses the selected account and a synthetic error cannot expose the key',async()=>{
 const key={...account('claude:key','API account'),kind:'apiKey'};const {client,requests,answers,engine}=setup([key]);const secret='FAKE-CHANGED-KEY-only';
 answers['accounts.update']=(r:any)=>{if(r.apiKey)throw Error('Bad '+secret);return null;};
 let tree=render(client);expect(details(tree).props.entry.id).toBe('claude:key');details(tree).props.onEditKey();tree=render(client);
 let edit=all(tree).find(n=>n.type?.name==='EditApiKey');expect(edit.props).toMatchObject({name:'API account',error:''});edit.props.onSave(secret);await flush();tree=render(client);
 expect(requests).toContainEqual({method:'accounts.update',accountId:'claude:key',apiKey:secret});
 // The dialog stays, with what the core refused and never the key.
 edit=all(tree).find(n=>n.type?.name==='EditApiKey');expect(edit.props.error).toBe('Bad [redacted]');
 expect(dump(tree)).toContain('Bad [redacted]');expect(dump(tree)).not.toContain(secret);
 // The same key from the row's own field (cliParts.tsx `saveKey`): refused there too, said on that row, redacted.
 edit.props.onCancel();const other='FAKE-ROW-KEY-only';answers['accounts.update']=(r:any)=>{if(r.apiKey)throw Error('Bad '+other);return null;};
 await engine.saveKey(other,'claude:key','claude:key');tree=render(client);
 expect(requests).toContainEqual({method:'accounts.update',accountId:'claude:key',apiKey:other});
 expect(engine.state.get().errors['claude:key']).toBe('Bad [redacted]');
 expect(all(tree).filter(n=>n.type?.name==='LineError').map(n=>n.props.error)).toContain('Bad [redacted]');
 expect(dump(tree)).not.toContain(other);expect(JSON.stringify(engine.state.get())).not.toContain(other);expect(JSON.stringify(h.appearance.state.get())).not.toContain(secret);
});
it('Add account and the providers nobody set up (Gemini, an unavailable one) are outside the draggable slots; cancel saves nothing',()=>{
 const {client,store}=setup();store.catalog.set({...store.catalog.get(),errors:{grok:'synthetic'}});let tree=render(client);expect(rows(tree)).toHaveLength(2);
 // The slots are the grid's cards and nothing else: «Aggiungi account» is in the head, the providers
 // with no account (what the setup card and the unavailable cards were) are rows of «Altri provider».
 const inGrid=all(grid(tree));expect(inGrid.filter(n=>n.props?.['data-card']!==undefined)).toHaveLength(2);
 expect(inGrid.some(n=>n.type?.name==='ProviderSetupRow'||n.props?.['data-setting']==='add-account'||n.props?.['data-add'])).toBe(false);
 const lines=all(tree).filter(n=>n.type?.name==='ProviderSetupRow');expect(lines.map(n=>n.props.provider)).toEqual(['antigravity','opencode','mistral','grok','meta']);
 expect(all(tree).filter(n=>n.props?.['data-setting']==='add-account')).toHaveLength(1);
 const before=structuredClone(h.appearance.state.get());grid(tree).props.ref.current={querySelectorAll:()=>[0,1].map(i=>({getBoundingClientRect:()=>({left:110*i,top:0,width:100,height:60})}))};cards(tree)[0].props.onPointerDown({button:0,pointerId:1,clientX:50,clientY:30,currentTarget:{setPointerCapture:()=>{}}});tree=render(client);cards(tree)[0].props.onPointerMove({clientX:160,clientY:30});tree=render(client);expect(grid(tree).props.className).toBe('pvx-grid is-dragging');cards(tree)[0].props.onPointerCancel();tree=render(client);expect(grid(tree).props.className).toBe('pvx-grid');expect(rows(tree).every(r=>r.props.style.transform===undefined)).toBe(true);expect(h.appearance.state.get()).toEqual(before);
});
