// The shell reports the mini's list and holder. A page coordinate is tied to the
// actual window, viewer life and host target before AppKit delivers the press.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { raw, row } from "./p3-scenes.mjs";
import { startBrowserInputFixture, startStudioBrowserGround } from "./t3-browser-fixture.mjs";
export { startStudioBrowserGround };

/** Open via Studio's diagnostic provider and its actual agent tool, returning the published row. */
export async function openStudioBrowser({studio, owner, url, until}) {
  const tabs = async () => (await studio({method:"workspace.get"})).workspace.tabs;
  const existing = await tabs();
  const previous = new Set(existing.map(tab => tab.id));
  const live = tab => tab.browser?.conversationId === owner && !!tab.browser.tabId;
  const fresh = tab => live(tab) && !previous.has(tab.id);
  async function open(text, accepts, label) {
    const {runId} = await studio({method:"run.start", conversationId:owner, text});
    if (!runId) throw new Error("Il turno di Studio non è partito.");
    try {
      const tab = await until(async () => (await tabs()).find(accepts), label);
      await until(async () => !(await studio({method:"bootstrap"})).conversations.find(chat => chat.id === owner)?.runId,
        "fine del turno di prova di Studio");
      return {runId, id:tab.id, pageId:tab.browser.tabId};
    } catch (error) {
      await studio({method:"run.cancel", conversationId:owner, target:{kind:"run", runId}}).catch(() => {});
      throw error;
    }
  }
  // «browser» navigates the active page. «pagine» explicitly opens a new tab on the same host.
  const blank = existing.some(live) ? await open("pagine 1 1", fresh, "nuova scheda distinta su Studio") : null;
  return open("browser 1 " + url, tab => fresh(tab) && tab.browser.url === url &&
    (!blank || (tab.id === blank.id && tab.browser.tabId === blank.pageId)), "scheda aperta dal provider di Studio");
}

export function t3FramePoint(viewer, x, y) {
  if (!Array.isArray(viewer?.box) || viewer.box.length !== 4 || !viewer.box.every(Number.isFinite) ||
      viewer.box[2] <= 0 || viewer.box[3] <= 0 || !(x >= 0 && x <= 1 && y >= 0 && y <= 1)) {
    throw new Error("Il riquadro dell’immagine non è mirabile.");
  }
  const [left, top, width, height] = viewer.box;
  return [left + width*x, top + height*y];
}

export async function t3Sample(ctx, label, front, predicate, prepare, overview = false) {
  const result = await ctx.sample(label,front,overview,{
    seen:false, shellOnly:true,
    shellAccept: shell => !shell.pending && !!shell.t3 && predicate(shell.t3,shell),
  });
  if (prepare) await prepare(result.shell);
  ctx.touch(join(ctx.data,"p3-seen-"+ctx.name+"-"+label+".json"));
  return result.shell;
}

// Both sides must have sampled the same numbered surface before its pixels can be aimed at.
export async function t3PageSample(ctx, label, front, kind, accept, prepare) {
  const tag = ctx.name + "-" + label;
  const sample = await ctx.until(() => {
    const shell = ctx.observed.get("shell", tag);
    if (shell?.front !== front || shell.pending || shell.open) return;
    const page = ctx.observed.get(kind + "-t3", tag);
    if (!page || shell.t3?.pages?.[kind] !== page.page) return;
    return accept(page, shell.t3, shell) && {shell, page};
  }, tag);
  if (prepare) await prepare(sample.page, sample.shell);
  ctx.touch(join(ctx.data, "p3-seen-" + tag + ".json"));
  return sample;
}

export function t3Aim(ctx,label,shell,action) {
  const {watch,exposure,page,life,target} = shell.t3;
  if ("point" in action && (!Array.isArray(action.point) || action.point.length!==2 || !action.point.every(Number.isFinite))) {
    throw new Error("Punto della spettatrice assente");
  }
  writeFileSync(join(ctx.data,"p3-hit-"+ctx.name+"-"+label+".json"),JSON.stringify({
    t3:true,front:shell.front,watch,exposure,page,life,target,...action,
  }));
}

export function t3TabAim(ctx, label, shell, id) {
  const action = shell.t3.rows.find(row => row.id === id)?.action;
  if (!action) throw new Error("Il titolo della scheda di Studio non è disegnato.");
  writeFileSync(join(ctx.data,"p3-hit-" + ctx.name + "-" + label + ".json"), JSON.stringify({ax:action}));
}

const browser = (front,id) => "tab@"+front.replace("/chat/","/")+"/browser/"+id;
const select = page => "press-now panel.tab:"+page;
// Folded, the header's tabs' box shows the panel again on the tab it had in front (a fresh chat's: Media).
const openPanel = "press tip:panel-open";
const fold = "press tip:media-fold";
const media = front => "tab@"+front.replace("/chat/","/")+"/media";
const hereLists = (ctx,local,remote) => ctx.sample("catalogo",local,false,{shellOnly:true,shellAccept:s=>s.rows.includes(remote)});

// Saved tabs are a real mini workspace, including their durable row ids. This
// scene needs no mini BrowserHost and makes no claims about a live picture.
async function savedRows(rpc,owner,ids) {
  const ops = ids.flatMap(id=>[{type:"tab.new",owner,id},{type:"browser.own",tabId:id,conversationId:owner,home:false}]);
  const pages=ids.map((id,i)=>({id,conversationId:owner,url:"about:blank",title:"Pagina "+(i+1)}));
  await rpc({method:"workspace.apply",ops:[...ops,{type:"browser.sync",scope:owner,first:false,pages}]});
}

export async function runT3Scenes({scene}) {
  await scene("t3-elenco",1,({local:[local],remote:[front],watch})=>{
    const ids=[randomUUID(),randomUUID()];
    const page=browser(front,ids[1]);
    return {
      browser:true,
      async prepareProjects({there}) {await savedRows(there,raw(front),ids);},
      steps:[watch("catalogo"),row(front),watch("elenco"),openPanel,watch("striscia"),select(page),watch("carta"),
        "double-command","wait 650",watch("miniature"),"press-now pano.window:"+front+":"+page,"wait 650",watch("scelta")],
      async observe(ctx) {
        await hereLists(ctx,local,front);
        const doc=await ctx.there({method:"workspace.get"});
        const expected=doc.workspace.tabs.filter(t=>ids.includes(t.id)).map(t=>t.id);
        if (expected.length!==2) throw new Error("Studio non ha le due schede del terreno");
        const listed=v=>JSON.stringify(v.rows.map(r=>r.id))===JSON.stringify(expected);
        await t3Sample(ctx,"elenco",front,v=>listed(v) && v.access==="off" && !v.open);
        ctx.verify("i due titoli seguono il documento di Studio anche a consenso spento",true);
        await t3Sample(ctx,"striscia",front,v=>listed(v) && v.open && v.selected===media(front));
        await t3PageSample(ctx,"carta",front,"browser",(p,v)=>v.page===page && v.ready && v.card==="off" &&
          !v.aimable && v.controls.length===0 && p.viewer?.card==="off" && !p.viewer.digest);
        ctx.verify("la scheda scelta presenta la carta del consenso e non offre comandi al sito",true);
        await t3Sample(ctx,"miniature",front,v=>v.thumbnail && v.paused && !v.viewers.includes(ids[0]),undefined,true);
        ctx.verify("la Panoramica disegna la scheda scelta e lascia senza spettatrice quella mai vista",true);
        await t3Sample(ctx,"scelta",front,(v,s)=>v.page===page && v.ready && s.keyboard===null);
        ctx.verify("il clic sulla miniatura sceglie la scheda con i tasti alla radice",true);
        ctx.verify("la scelta e la Panoramica conservano revisione e contenuto di Studio",
          JSON.stringify(doc)===JSON.stringify(await ctx.there({method:"workspace.get"})));
      },
    };
  });
  await scene("t3-divisore",1,({local:[local],remote:[front],watch})=>{
    const id=randomUUID(),page=browser(front,id);
    return {
      async prepareProjects({there}) {await savedRows(there,raw(front),[id]);},
      steps:[watch("catalogo"),row(front),watch("chat"),openPanel,watch("bordo"),"t3-divider t3-divisore-presa -61",
        watch("misura"),select(page),watch("browser"),"press tip:media-view",watch("piena"),
        "press tip:media-view",watch("affiancata"),fold,watch("ripiegata"),openPanel,watch("riaperta")],
      async observe(ctx) {
        await hereLists(ctx,local,front);
        const doc=await ctx.there({method:"workspace.get"});
        await t3Sample(ctx,"chat",front,v=>v.rows.some(r=>r.id===id));
        const first=await t3Sample(ctx,"bordo",front,v=>v.open && !!v.divider && v.width===474,s=>t3Aim(ctx,"presa",s,{dividerOffset:0}));
        const width=first.t3.width+61;
        const wide=v=>Math.abs(v.width-width)<1;
        await t3Sample(ctx,"misura",front,v=>wide(v) && v.selected===media(front));
        ctx.verify("una presa sul divisore sposta di 61 punti il pannello di questa chat",true);
        await t3Sample(ctx,"browser",front,v=>wide(v) && v.page===page && v.ready);
        await t3Sample(ctx,"piena",front,v=>wide(v) && v.full && !v.divider);
        await t3Sample(ctx,"affiancata",front,v=>wide(v) && !v.full && !!v.divider);
        ctx.verify("Browser e Media condividono la larghezza, conservata a piena finestra",true);
        await t3Sample(ctx,"ripiegata",front,v=>wide(v) && !v.open);
        await t3Sample(ctx,"riaperta",front,v=>wide(v) && v.open && !!v.divider && v.selected===page);
        ctx.verify("la misura sopravvive alla piega e alla riapertura",true);
        ctx.verify("il documento su Studio conserva revisione e contenuto dopo il trascinamento",
          JSON.stringify(doc)===JSON.stringify(await ctx.there({method:"workspace.get"})));
      },
    };
  });
  // The panel's bar of a Studio chat beside a local chat's, one strip and one list of controls for both
  // (panel/controls.rs `controls`, panel/strip.rs `strip`): pictures of each, folded, beside the chat and at full window, a browser tab in front, "+"
  // open, and the Panoramica's bar; "+" chooses Media and a browser tab, the Panoramica's «Nuova scheda»
  // Subagenti (its menu: Media, Subagenti, a rule, Studio's browser tabs in their order). Then the light look,
  // saved in Portatile's core as Settings saves it: Studio's launcher (by the new chat's chip, its menu's row
  // of Studio), Studio's chat and its browser tab, each page of Studio's in this window's light.
  await scene("t3-barra",1,({local:[local],remote:[front],watch,hit})=>{
    const ids=[randomUUID(),randomUUID()];
    const page=browser(front,ids[1]);
    const agents="tab@"+front.replace("/chat/","/")+"/agents";
    const dir=mkdtempSync(join(realpathSync(tmpdir()),"t3-barra-"));
    const names=[];
    const pic=name=>{names.push(name); return "picture "+join(dir,name+".png");};
    const shot=name=>["wait 900",pic(name)];
    const add="press tip:panel-add";
    const pin=front.split("/")[0];
    const point=p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite);
    const look=async (rpc,theme)=>{
      const saved=await rpc({method:"appearance.get"}).catch(()=>null);
      await rpc({method:"appearance.save",appearance:{...(saved ?? {}),theme}});
      return saved;
    };
    return {
      async prepareProjects({there}) {await savedRows(there,raw(front),ids);},
      steps:[watch("catalogo"),row(front),watch("chat"),...shot("remota-ripiegata"),
        openPanel,watch("aperta"),...shot("remota-affiancata-media"),
        select(page),watch("browser"),...shot("remota-affiancata-browser"),
        add,"wait 700",pic("remota-affiancata-piu"),"c3-choose 0",watch("scelta-media"),
        add,"wait 700","c3-choose 4",watch("scelta-pagina"),
        "press tip:media-view",watch("piena"),...shot("remota-piena-browser"),
        add,"wait 700",pic("remota-piena-piu"),"key escape","wait 500",
        fold,watch("ripiegata"),...shot("remota-ripiegata-dopo"),
        "double-command","wait 1200",pic("remota-panoramica"),"press tip:pano-tab","wait 700",pic("remota-panoramica-nuova-scheda"),
        "c3-choose 1","wait 1500",pic("remota-panoramica-subagenti"),"key escape","wait 1200",watch("dopo-panoramica"),
        row(local),"wait 1200","press tip:hd-tabs","wait 1200","press tip:tab-add:"+raw(local),...shot("locale-affiancata"),
        "press tip:tools-view",...shot("locale-piena"),
        // «Nascondi schede» folds from the full view, a local chat's as a Studio chat's (panel/controls.rs).
        "press tip:tools-split",...shot("locale-ripiegata"),
        "double-command","wait 1200",pic("locale-panoramica"),"key escape","wait 900"],
      async observe(ctx) {
        await hereLists(ctx,local,front);
        const doc=await ctx.there({method:"workspace.get"});
        await t3Sample(ctx,"chat",front,v=>v.rows.length===2 && !v.open);
        await t3Sample(ctx,"aperta",front,v=>v.open && !v.full && v.selected===media(front));
        await t3Sample(ctx,"browser",front,v=>v.open && v.selected===page);
        await t3Sample(ctx,"scelta-media",front,v=>v.open && !v.full && v.selected===media(front));
        ctx.verify("il «+» della striscia sceglie Media",true);
        await t3Sample(ctx,"scelta-pagina",front,v=>v.open && v.selected===page);
        ctx.verify("il «+» sceglie la seconda scheda del browser di Studio, dopo Media, Subagenti e il filetto",true);
        await t3Sample(ctx,"piena",front,v=>v.open && v.full && v.selected===page);
        await t3Sample(ctx,"ripiegata",front,v=>!v.open);
        await t3Sample(ctx,"dopo-panoramica",front,v=>v.open && v.selected===agents && v.tabs.includes("agents"));
        ctx.verify("la «Nuova scheda» della Panoramica apre Subagenti sulla chat di Studio",true);
        await ctx.until(()=>names.every(name=>existsSync(join(dir,name+".png"))),"le fotografie delle barre",120000);
        ctx.verify("le fotografie della barra remota e di quella locale",true,dir+": "+names.join(", "));
        let rpc=ctx.here, was=null;
        try {
          was=await look(rpc,"light");
          const light=await ctx.restartWindow([
            watch("chiaro-nuova"),"await "+ctx.gate("chip"),hit("chip"),
            watch("chiaro-menu"),"await "+ctx.gate("studio"),hit("studio"),
            watch("chiaro-lancio"),"wait 2500",pic("chiaro-lancio"),
            row(front),watch("chiaro-chat"),"wait 2500",pic("chiaro-chat"),
            openPanel,"wait 900",select(page),watch("chiaro-browser"),"wait 1500",pic("chiaro-browser"),
          ],"new");
          rpc=light.here;
          const nuova=await ctx.sample("chiaro-nuova","new",false,{accept:p=>point(p.where?.chip)});
          ctx.aim("chip",nuova,nuova.page.where.chip);
          ctx.touch(ctx.gate("chip"));
          const menu=await ctx.sample("chiaro-menu","new",false,{accept:p=>(p.where?.items ?? []).some(i=>i.id===pin && point(i.at))});
          ctx.aim("studio",menu,menu.page.where.items.find(i=>i.id===pin).at);
          ctx.touch(ctx.gate("studio"));
          await ctx.sample("chiaro-lancio",pin+"/new",false,{accept:p=>point(p.fieldPoint)});
          await ctx.sample("chiaro-chat",front,false);
          await t3Sample(ctx,"chiaro-browser",front,v=>v.open && v.selected===page);
          await ctx.until(()=>["chiaro-lancio","chiaro-chat","chiaro-browser"].every(name=>existsSync(join(dir,name+".png"))),"le fotografie chiare",120000);
          ctx.verify("le fotografie chiare del lanciatore, della chat e della scheda del browser di Studio",true,dir);
        } finally {
          // Back to the look it had: with none saved (`appearance.get` null), the default's dark.
          await look(rpc,was?.theme ?? "dark").catch(()=>{});
        }
        ctx.verify("le scelte e la Panoramica conservano revisione e contenuto di Studio",
          JSON.stringify(doc)===JSON.stringify(await ctx.there({method:"workspace.get"})));
      },
    };
  });
  await liveBrowserScenes(scene);
}
// These observations come from the HTTP service that served Studio's document.
// Only synthetic page counters cross this boundary. The window probe sees pixels.
export async function readBrowserInput(url) {
  const response = await fetch(url + "/observed", {signal:AbortSignal.timeout(4000)});
  if (!response.ok) throw new Error("La pagina di prova su Studio non risponde.");
  return response.json();
}

function livePage(record,id) {
  return record.viewer?.row === id && record.viewer.frames > 0 &&
    !!record.viewer.digest && record.viewer.box?.[2] > 0 && record.viewer.box[3] > 0;
}

// Set up the consent only in Portatile's temporary, shielded test profile, before
// its helper starts. Its pasteboard belongs to the check, and no dialog is opened.
function allowSceneCopy({data, pin}) {
  const profile = join(data, "computers", pin, "in-window");
  mkdirSync(profile, {recursive:true, mode:0o700});
  const file = join(profile, "connect-consents.json");
  const previous = existsSync(file) ? readFileSync(file) : null;
  const grants = previous ? JSON.parse(previous.toString("utf8")) : {};
  if (grants["clipboard.write"] === true) return;
  writeFileSync(file, JSON.stringify({...grants, "clipboard.write":true}), {mode:0o600});
  return () => {
    if (previous) writeFileSync(file, previous);
    else unlinkSync(file);
  };
}

async function liveBrowserScenes(scene) {
  // The window's picture of the live tab once (its bar and page), beside the checks.
  const live=join(mkdtempSync(join(realpathSync(tmpdir()),"t3-visione-")),"remota-browser-dal-vivo.png");
  await scene("t3-visione",1,({local:[local],remote:[front],watch,hit})=>({
    browser:true, liveBrowser:true,
    steps:[watch("catalogo"),row(front),watch("campo"),watch("video"),watch("moto"),"picture "+live,
      hit("guarda"),watch("passivo"),"double-command","wait 650",watch("miniatura"),
      "key escape","wait 650",watch("ripresa"),watch("spento"),watch("riaccesa"),hit("prendi"),
      watch("tenuta"),watch("revoca"),watch("restituita")],
    async observe(ctx) {
      await hereLists(ctx,local,front);
      const ground = await startStudioBrowserGround();
      try {
        const composer = "composer@" + front.split("/")[0];
        await t3Sample(ctx,"campo",front,(v,s)=>v.access==="on" && !v.open && s.keyboard===composer);
        const {id,pageId} = await openStudioBrowser({studio:ctx.there,owner:raw(front),url:ground.video,until:ctx.until});
        const page = browser(front,id);
        const doc = await ctx.there({method:"workspace.get"});
        const see = (label,test,prepare) => t3PageSample(ctx,label,front,"browser",test,prepare);
        const first = await see("video",(p,v,s)=>livePage(p,id) && v.page===page && v.ready && v.open &&
          v.target?.pageId===pageId && s.keyboard===composer && v.holder?.kind==="agent" && !v.controlling);
        ctx.verify("la scheda aperta dall’agente è visibile mentre il campo della chat conserva i tasti",true);
        const since = Date.now();
        const moving = await see("moto",(p,v)=>Date.now() - since >= 2000 && livePage(p,id) && v.controls.includes("take") &&
          p.viewer.frames > first.page.viewer.frames && p.viewer.digest !== first.page.viewer.digest,
          (p,s)=>t3Aim(ctx,"guarda",s,{point:t3FramePoint(p.viewer,0.5,0.45)}));
        ctx.measure("T3 video con Studio su Impostazioni " + JSON.stringify({
          fps: moving.page.measures?.fps, presentati: moving.page.viewer.frames - first.page.viewer.frames,
        }));
        ctx.verify("due fotogrammi presentati hanno pixel diversi con Studio rimasto su Impostazioni",true);
        await see("passivo",(p,v)=>p.viewer?.state==="watching" && v.notice && v.holder?.kind==="agent" && !v.aimable);
        ctx.verify("il clic di chi guarda lascia la presa all’agente e il guscio offre «Prendi il controllo»",true);
        await t3Sample(ctx,"miniatura",front,v=>v.thumbnail && v.paused && !v.aimable,undefined,true);
        await see("ripresa",(p,v)=>livePage(p,id) && v.holder?.kind==="agent" && !v.paused);
        ctx.verify("la Panoramica sospende la visione e la stessa scheda torna in diretta",true);
        await ctx.browserSession.set(false);
        const off = (p,v) => v.access==="off" && !v.controlling && !v.aimable && v.target===null
          && p.viewer?.card==="off" && !p.viewer.digest;
        await see("spento",off);
        ctx.verify("spegnere il consenso su Studio elimina l’immagine e lascia la carta al suo posto",true);
        await ctx.browserSession.set(true);
        const watching = (p,v) => livePage(p,id) && v.target?.pageId===pageId && v.holder?.kind==="agent" && !v.controlling
          && !v.aimable && v.controls.includes("take");
        await see("riaccesa",watching,(_,s)=>t3Aim(ctx,"prendi",s,{control:"take"}));
        const held = await see("tenuta",(p,v,s)=>livePage(p,id) && v.controlling && v.aimable && s.keyboard===v.page);
        await ctx.browserSession.set(false);
        await see("revoca",off);
        ctx.verify("la revoca sul mini durante il controllo toglie la presa e l’immagine a Portatile",true);
        await ctx.browserSession.set(true);
        const returned = await see("restituita",watching);
        ctx.verify("dopo la riaccensione la stessa pagina torna all’agente con una nuova generazione",
          returned.shell.t3.target.controlGeneration!==held.shell.t3.target.controlGeneration);
        const after = await ctx.there({method:"workspace.get"});
        ctx.verify("guardare, sfogliare e ritirare il consenso conservano il documento di lavoro del mini",
          after.revision===doc.revision && JSON.stringify(after.workspace)===JSON.stringify(doc.workspace));
        ctx.verify("la fotografia della scheda dal vivo",existsSync(live),live);
      } finally { await ground.close(); }
    },
  }));

  await scene("t3-ime", 1, ({local:[local], remote:[front], watch, hit}) => ({
    browser:true, liveBrowser:true,
    steps:[watch("catalogo"), row(front), watch("chat"), "replace 0 0 z", watch("bozza"),
      watch("scheda"), hit("prendi"), watch("tenuta"), hit("campo"), watch("confermato"),
      "replace 0 5 cielo", watch("prima"), "replace 6 4 blu", watch("seconda"),
      "mark è", watch("marcato"), "replace 9 1 é", watch("concluso"), hit("rilascia"), watch("agente")],
    async observe(ctx) {
      await hereLists(ctx,local,front);
      const ground = await startBrowserInputFixture();
      try {
        const first = await ctx.sample("chat",front,false,{focus:true});
        await ctx.sample("bozza",front,false,{focus:true,accept:p => p.length === first.page.length+1});
        const {id} = await openStudioBrowser({studio:ctx.there,owner:raw(front),url:ground.ime,until:ctx.until});
        const see = (label, accept, prepare) => t3PageSample(ctx,label,front,"browser",
          (p,v,s) => livePage(p,id) && accept(v,s),prepare);
        const held = (v,s) => v.controlling && v.aimable && s.keyboard === v.page;
        const control = (label, name) => (_,s) => t3Aim(ctx,label,s,{control:name});
        await see("scheda",v => v.controls.includes("take"),control("prendi","take"));
        await see("tenuta",held,(p,s) => t3Aim(ctx,"campo",s,{point:t3FramePoint(p.viewer,0.5,0.25)}));
        const stage = (label, number, prepare) => see(label,(v,s) => held(v,s) && v.fieldReady,async (p,s) => {
          await ctx.until(async () => (await readBrowserInput(ground.ime)).stage === number,"testo di prova su Studio: " + label);
          if (prepare) await prepare(p,s);
        });
        await stage("confermato",1);
        ctx.verify("il mini conferma il suo campo dopo che la finestra ha già scritto nella chat",true);
        await stage("prima",2);
        ctx.verify("Studio sostituisce la prima parola e conserva quella successiva",true);
        await stage("seconda",3);
        ctx.verify("la seconda sostituzione usa il campo ridetto dal mini",true);
        await stage("marcato",4);
        await stage("concluso",5,control("rilascia","release"));
        ctx.verify("il mini mostra il testo marcato e riceve la sua conferma nello stesso punto",true);
        await see("agente",v => !v.controlling && v.holder?.kind === "agent");
      } finally { await ground.close(); }
    },
  }));

  await scene("t3-copia", 1, ({local:[local], remote:[front], watch, hit}) => ({
    browser:true, liveBrowser:true, prepareWindow:allowSceneCopy,
    steps:[watch("catalogo"), row(front), watch("chat"), watch("scheda"), hit("prendi"),
      watch("tenuta"), hit("campo"), watch("nel-campo"), "key cmd-a", watch("selezione"),
      "wait 1700", "key cmd-c", watch("copia-studio"), watch("copia-portatile"),
      hit("rilascia"), watch("agente")],
    async observe(ctx) {
      await hereLists(ctx,local,front);
      const ground = await startBrowserInputFixture();
      try {
        await t3Sample(ctx,"chat",front,v => v.access === "on" && !v.open);
        const {id} = await openStudioBrowser({studio:ctx.there, owner:raw(front), url:ground.copy, until:ctx.until});
        const see = (label, accept, prepare) => t3PageSample(ctx,label,front,"browser",
          (p,v,s) => livePage(p,id) && accept(p,v,s), prepare);
        const held = (_,v,s) => v.controlling && v.aimable && s.keyboard === v.page;
        const control = (label,name) => (_,s) => t3Aim(ctx,label,s,{control:name});
        await see("scheda", (_,v) => v.controls.includes("take"), control("prendi","take"));
        await see("tenuta", held, (p,s) => t3Aim(ctx,"campo",s,{point:t3FramePoint(p.viewer,0.5,0.25)}));
        await see("nel-campo", held, async () => {
          await ctx.until(async () => {
            const state = await readBrowserInput(ground.copy);
            return state.down === 1 && state.up === 1 && state.length === 4;
          }, "campo di quattro caratteri su Studio");
        });
        let count;
        await see("selezione", held, async p => {
          await ctx.until(async () => (await readBrowserInput(ground.copy)).selected === 4,
            "quattro caratteri selezionati su Studio");
          count = p.measures?.copy?.count ?? 0;
        });
        await see("copia-studio", held, async () => {
          await ctx.until(async () => {
            const state = await readBrowserInput(ground.copy);
            return state.copies === 1 && state.selected === 4;
          }, "evento copy fidato su Studio");
          ctx.verify("la pagina tenuta sul mini riceve un solo Copia sui quattro caratteri selezionati",true);
        });
        const {page} = await see("copia-portatile", (p,v,s) => {
          const copy = p.measures?.copy;
          return held(p,v,s) && copy?.count === count+1 && copy.units === 4 &&
            Number.isFinite(copy.afterMs) && copy.afterMs >= 0 && copy.afterMs <= 1500;
        }, control("rilascia","release"));
        ctx.verify("Portatile riceve la copia di quella pagina entro 1,5 s dal proprio ⌘C",true);
        ctx.measure("T3 copia accettata su Portatile " + JSON.stringify({unita:page.measures.copy.units, ms:page.measures.copy.afterMs}));
        await see("agente", (_,v) => !v.controlling && v.holder?.kind === "agent");
      } finally { await ground.close(); }
    },
  }));

  await scene("t3-presa",1,({local:[local],remote:[front],watch,hit})=>{
    const select = label => "t3-ax t3-presa-" + label;
    return {
      browser:true, liveBrowser:true, tabActions:true,
      steps:[watch("catalogo"),row(front),watch("campo"),watch("schede"),hit("prendi-a"),
        watch("mia-a"),hit("testo-a"),"type 20 ciao",watch("scritto"),select("mostra-b"),
        watch("visibile-b"),hit("prendi-b"),watch("mia-b"),select("mostra-a"),watch("torna-a"),
        "p3-down t3-presa-premi-a",watch("premuta"),select("cambia-b"),watch("torna-b"),
        "p3-up t3-presa-lascia-b",watch("rilascio"),hit("clic-b"),watch("clic"),
        hit("rilascia-b"),watch("agente-b"),select("ancora-a"),watch("altra-presa"),hit("rilascia-a"),watch("agente-a")],
      async observe(ctx) {
        await hereLists(ctx,local,front);
        const ground = await startStudioBrowserGround();
        try {
          await t3Sample(ctx,"campo",front,v=>v.access==="on" && !v.open);
          const request = url => openStudioBrowser({studio:ctx.there,owner:raw(front),url,until:ctx.until});
          const a = await request(ground.a), b = await request(ground.b);
          const see = (label,test,prepare)=>t3PageSample(ctx,label,front,"browser",test,prepare);
          const own = (id,p,v)=>livePage(p,id) && v.controlling && v.aimable;
          const viewing = (id,p,v)=>livePage(p,id) && !v.controlling && v.holder?.kind==="agent" && v.controls.includes("take");
          const control = (label,name)=>(_,s)=>t3Aim(ctx,label,s,{control:name});
          const tab = (label,id)=>(_,s)=>t3TabAim(ctx,label,s,id);
          const point = (label,y)=>(p,s)=>t3Aim(ctx,label,s,{point:t3FramePoint(p.viewer,0.5,y)});
          await see("schede",(p,v)=>viewing(a.id,p,v) && v.rows.some(r=>r.id===b.id && r.action),control("prendi-a","take"));
          await see("mia-a",(p,v,s)=>own(a.id,p,v) && s.keyboard===v.page,point("testo-a",0.25));
          await see("scritto",(p,v)=>own(a.id,p,v),async(p,s)=>{
            await ctx.until(async()=> (await readBrowserInput(ground.a)).length===4,"quattro lettere lette su Studio A");
            tab("mostra-b",b.id)(p,s);
          });
          const before = await readBrowserInput(ground.a);
          ctx.verify("la pagina A su Studio ha ricevuto il clic nel campo e le quattro lettere",
            before.down===1 && before.up===1 && before.length===4);
          await see("visibile-b",(p,v)=>viewing(b.id,p,v),control("prendi-b","take"));
          await see("mia-b",(p,v)=>own(b.id,p,v),tab("mostra-a",a.id));
          await see("torna-a",(p,v)=>own(a.id,p,v),point("premi-a",0.75));
          await see("premuta",(p,v)=>own(a.id,p,v),async(p,s)=>{
            await ctx.until(async()=> (await readBrowserInput(ground.a)).down===before.down+1,"pressione arrivata ad A");
            tab("cambia-b",b.id)(p,s);
          });
          await see("torna-b",(p,v)=>own(b.id,p,v),point("lascia-b",0.75));
          await see("rilascio",(p,v)=>own(b.id,p,v),point("clic-b",0.75));
          await see("clic",(p,v)=>own(b.id,p,v),async(p,s)=>{
            await ctx.until(async()=> (await readBrowserInput(ground.b)).clicks===1,"il clic fresco su B");
            control("rilascia-b","release")(p,s);
          });
          const [onA,onB] = await Promise.all([readBrowserInput(ground.a),readBrowserInput(ground.b)]);
          ctx.verify("B riceve un solo down, up e clic dal suo gesto fresco dopo il rilascio della pressione nata su A",
            onA.clicks===0 && onA.length===4 && onB.down===1 && onB.up===1 && onB.clicks===1 && onB.length===0);
          await see("agente-b",(p,v)=>viewing(b.id,p,v),tab("ancora-a",a.id));
          await see("altra-presa",(p,v)=>own(a.id,p,v),control("rilascia-a","release"));
          await see("agente-a",(p,v)=>viewing(a.id,p,v));
          ctx.verify("rilasciare B conserva la presa su A fino al suo rilascio",true);
        } finally { await ground.close(); }
      },
    };
  });
}
