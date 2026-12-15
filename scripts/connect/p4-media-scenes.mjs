// The fixed observer reports what the named Media page shows. Every press and
// key below goes through the shielded shell window. Neither core is driven to
// open, select or fold a tab by the scene.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { raw, row, keys, sameDraft } from "./p3-scenes.mjs";
export { observeWindow } from "./p3-scenes.mjs";

export function mediaName(front) {
  const parts = front.split("/");
  if (parts.length !== 3 || parts[1] !== "chat") throw new Error("Fronte Media senza Computer e chat");
  return "tab@" + parts[0] + "/" + parts[2] + "/media";
}
export const mediaThumbnail = front => "press-now pano.window:" + front + ":" + mediaName(front);
// Folded, the header's tabs' box shows the panel again on the tab it had in front: Media here.
const open = "press tip:panel-open", fold = "press tip:media-fold", changeView = "press tip:media-view";

/** Wait for observations of the same shell front and numbered document. The seen
 * file releases p3-watch only after the observer has also supplied the next target. */
export async function mediaSample(ctx, label, front, accept, { overview = false, document = true, aim, box = false } = {}) {
  const { data, name, observed, until, touch } = ctx;
  const tag = name + "-" + label;
  const result = await until(() => {
    const shell = observed.get("shell",tag);
    if (!shell || shell.front !== front || shell.open !== overview || shell.media?.page !== mediaName(front)) return;
    const page = observed.get("media",tag);
    if (document && (!page || page.page !== shell.media.page + "#" + shell.media.wire || page.chat !== raw(front))) return;
    const composer = observed.get("page",tag);
    if (box && (composer?.chat !== raw(front) || composer.page.split("#")[0] !== shell.page)) return;
    const sample = {shell, view:shell.media, page, composer};
    return accept(sample) && sample;
  },tag + " su " + front);
  if (aim) aim(result);
  touch(join(data,"p3-seen-" + tag + ".json"));
  return result;
}

const pagePoint = point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite);

export function mediaAim(ctx, label, {shell,view}, point) {
  if (!pagePoint(point)) throw new Error("Bersaglio Media assente per " + label);
  writeFileSync(join(ctx.data,"p3-hit-" + ctx.name + "-" + label + ".json"),JSON.stringify({
    front:shell.front,open:shell.open,page:view.page,generation:view.life,exposure:view.exposure,button:point,ax:view.fold,
  }));
}

const grid = (sample, minimum = 2) => sample.view.ready && sample.page?.cells?.length >= minimum && !sample.page.viewer;
const fixedSide = sample => sample.view.open && !sample.view.full && sample.view.laid_width === 474;
const filter = (page, key) => page?.filters?.find(f => f.key === key);
export const mediaCell = (page, id) => page?.cells?.find(cell => cell.id === id);
const typedOne = (before, after, letter) => after.length === before.length + 1 &&
  after.hash === (Math.imul(before.hash ^ letter.charCodeAt(0), 16777619) >>> 0);
export { open as mediaOpen, fold as mediaFold, grid as mediaGrid, filter as mediaFilter, typedOne as mediaTypedOne };
const stays = async (ctx, front) => {
  const rpc = ctx.rpcOf(front);
  const h = await rpc({method:"timeline.page",conversationId:raw(front),scope:"root",limit:100,wholeRuns:true});
  const queue = (await rpc({method:"bootstrap"})).outbox ?? [];
  return JSON.stringify([h.items.filter(it=>it.kind === "user").map(it=>it.id),
    queue.filter(it=>it.conversationId === raw(front)).map(it=>it.id)]);
};

export async function runP4MediaScenes({scene}) {
  await scene("p4-media-giro",1,({local:[l],remote:[s],watch,hit})=>({
    media:true, images:[s],running:[l,s],
    steps:["size 1440 800",row(l),keys("l",28),watch("locale"),row(s),keys("s",36),watch("chat"),
      "double-command",watch("finestre"),mediaThumbnail(s),"wait 700",keys("x",4),"key enter",watch("media"),
      hit("agente"),watch("filtro"),hit("tutti"),watch("griglia"),
      changeView,watch("piena"),changeView,watch("affiancata"),
      hit("prima-piega"),watch("presa"),"p4-ax p4-media-giro-piega",watch("ripiegata"),
      "type 0 z",watch("campo-dopo-piega"),"key backspace",watch("ripristinata"),
      open,watch("riaperta"),"double-command",watch("da-media"),"p3-browse "+l,"wait 650","key escape","wait 700",watch("torna-l"),
      row(s),"wait 700",watch("torna-s"),
      ...["right","left"].flatMap(dir=>[row(s),watch("prepara-"+dir),hit("tocca-"+dir),watch("media-"+dir),
        "key ctrl-cmd-"+dir,"wait 750",watch("vicina-"+dir)])],
    async observe(ctx) {
      const local = await ctx.sample("locale",l,false,{focus:true});
      const remote = await ctx.sample("chat",s,false,{focus:true,shellAccept:p=>p.media && !p.media.open && !p.media.ready});
      const before = await Promise.all([stays(ctx,l),stays(ctx,s)]);
      const workspace = await ctx.there({method:"workspace.get"});
      const pano = await mediaSample(ctx,"finestre",s,m=>m.view.thumbnail && m.shell.window && !m.view.moving,{overview:true,document:false});
      ctx.verify("la prima Panoramica di Studio mostra Chat e Media, col pannello ancora ripiegato",!pano.view.open);
      const media = await mediaSample(ctx,"media",s,m=>m.view.open && m.view.root && grid(m) && !!filter(m.page,"agent")?.point,{
        box:true,aim:m=>mediaAim(ctx,"agente",m,filter(m.page,"agent").point)});
      ctx.verify("la miniatura entra in Media con i tasti alla radice e lascia la bozza di Studio al suo posto",sameDraft(remote.page,media.composer));
      await mediaSample(ctx,"filtro",s,m=>m.shell.keyboard === m.view.page && filter(m.page,"agent")?.pressed && !!filter(m.page,"all")?.point,{
        aim:m=>mediaAim(ctx,"tutti",m,filter(m.page,"all").point)});
      const all = await mediaSample(ctx,"griglia",s,m=>grid(m) && filter(m.page,"all")?.pressed && m.shell.keyboard === m.view.page);
      ctx.verify("i filtri Agente e Tutti rispondono sulla stessa pagina Media e la griglia torna visibile",all.page.page === media.page.page);
      await mediaSample(ctx,"piena",s,m=>m.view.full && m.view.open);
      await mediaSample(ctx,"affiancata",s,m=>fixedSide(m) && grid(m),
        {aim:m=>mediaAim(ctx,"prima-piega",m,filter(m.page,"all").point)});
      await mediaSample(ctx,"presa",s,m=>m.shell.keyboard === m.view.page,
        {aim:m=>mediaAim(ctx,"piega",m,filter(m.page,"all").point)});
      await mediaSample(ctx,"ripiegata",s,m=>!m.view.open && m.shell.keyboard === m.shell.page,{document:false});
      const typed = await ctx.sample("campo-dopo-piega",s,false,{accept:p=>typedOne(remote.page,p,"z")});
      await ctx.sample("ripristinata",s,false,{accept:p=>sameDraft(remote.page,p)});
      ctx.verify("ripiegata Media, la lettera arriva al campo di Studio senza un clic nel campo",typed.shell.keyboard === typed.shell.page);
      await mediaSample(ctx,"riaperta",s,fixedSide);
      await mediaSample(ctx,"da-media",s,m=>m.view.thumbnail,{overview:true,document:false});
      const back = await ctx.sample("torna-l",l,false);
      const again = await mediaSample(ctx,"torna-s",s,m=>fixedSide(m) && grid(m),{box:true});
      ctx.verify("al ritorno Media ha la larghezza fissa di 474 punti e le due bozze sono intatte",sameDraft(local.page,back.page) && sameDraft(remote.page,again.composer));
      const after = await Promise.all([stays(ctx,l),stays(ctx,s)]);
      ctx.verify("lettere e Invio dopo la miniatura non raggiungono le chat né le code",JSON.stringify(before) === JSON.stringify(after));
      ctx.verify("il documento workspace su Studio conserva revisione e contenuto",JSON.stringify(workspace) === JSON.stringify(await ctx.there({method:"workspace.get"})));
      const neighbors = [];
      for (const dir of ["right","left"]) {
        await mediaSample(ctx,"prepara-"+dir,s,grid,{aim:m=>mediaAim(ctx,"tocca-"+dir,m,filter(m.page,"all").point)});
        await mediaSample(ctx,"media-"+dir,s,m=>m.shell.keyboard === m.view.page);
        const label = "vicina-"+dir;
        const at = await ctx.sample(label,()=>true,false,{shellOnly:true,seen:false,shellAccept:p=>!p.pending});
        if (at.shell.front === s) {
          await ctx.sample(label,s,false,{shellOnly:true});
        } else {
          // The two directions start from the same chat. One may meet the end of the actual list.
          const next = await ctx.sample(label,at.shell.front,false,{accept:p=>p.shown,shellAccept:p=>p.keyboard === p.page});
          neighbors.push(next.shell.front);
        }
      }
      ctx.verify("partendo dal filtro Media, il campo pronto della vicina riceve la tastiera al solo cambio con ⌃⌘ e freccia",
        neighbors.length > 0,neighbors.join(", "));
    },
  }));

  await scene("p4-media-scambio",2,({remote:[a,b],watch,hit})=>({
    media:true, images:[a,b], running:[a,b],
    steps:[row(a),watch("chat-a"),open,watch("prima"),"p3-down p4-media-scambio-pressione","double-command","wait 750","p3-browse "+b,"wait 650",
      mediaThumbnail(b),"wait 750",watch("seconda"),"p3-up p4-media-scambio-rilascio",hit("vecchia"),"p4-ax p4-media-scambio-vecchia",watch("ferma-b"),
      row(a),"wait 750",watch("ritorno"),hit("vecchia"),"p4-ax p4-media-scambio-vecchia",watch("ferma-a"),
      "p4-ax p4-media-scambio-corrente",watch("ax-chiusa")],
    async observe(ctx) {
      await ctx.sample("chat-a",a,false,{focus:true});
      const first = await mediaSample(ctx,"prima",a,m=>grid(m) && !!filter(m.page,"mine")?.point,{aim:m=>{
        mediaAim(ctx,"pressione",m,filter(m.page,"mine").point);
        mediaAim(ctx,"vecchia",m,filter(m.page,"mine").point);
      }});
      await mediaSample(ctx,"seconda",b,m=>grid(m) && !!filter(m.page,"mine")?.point,{aim:m=>mediaAim(ctx,"rilascio",m,filter(m.page,"mine").point)});
      const second = await mediaSample(ctx,"ferma-b",b,m=>grid(m));
      ctx.verify("il rilascio di una pressione nata su A non aziona il filtro di B",!!filter(second.page,"all")?.pressed);
      const back = await mediaSample(ctx,"ritorno",a,m=>grid(m) && m.view.exposure !== first.view.exposure);
      const quiet = await mediaSample(ctx,"ferma-a",a,grid,{aim:m=>mediaAim(ctx,"corrente",m,filter(m.page,"mine").point)});
      ctx.verify("la vecchia apertura non può agire al ritorno in A",first.view.life !== back.view.life && !!filter(quiet.page,"all")?.pressed);
      await mediaSample(ctx,"ax-chiusa",a,m=>!m.view.open,{document:false});
      const ax = readFileSync(ctx.log,"utf8").match(/p4\.ax p4-media-scambio-(?:vecchia|corrente) found=(?:true|false)/g);
      ctx.verify("le due attivazioni AX scadute non trovano un controllo. Quella del pannello mostrato lo ripiega",
        ax?.join(" ") === ["vecchia found=false","vecchia found=false","corrente found=true"].map(s=>"p4.ax p4-media-scambio-"+s).join(" "));
    },
  }));

  await scene("p4-media-rete",1,({remote:[s],watch,gate,hit})=>({
    media:true, images:[s], running:[s],
    steps:[row(s),watch("chat"),open,watch("online"),"await "+gate("taglio"),watch("scollegata"),fold,watch("chiusa"),
      open,watch("offline"),watch("riprova-sopra-filtri"),hit("riprova-senza-rete"),watch("ancora-offline"),
      "await "+gate("riapri"),watch("collegata"),hit("riprova-con-rete"),watch("nuovamente-online")],
    async observe(ctx) {
      const gridPoints = page => ["all","mine","agent"].every(key=>pagePoint(filter(page,key)?.point)) &&
        page.cells.every(cell=>pagePoint(cell.point));
      const online = m => m.view.open && grid(m) && !m.page.offline && !m.page.gone && !m.page.retry && gridPoints(m.page);
      const offline = m => m.view.open && m.page.offline && !m.page.gone;
      const retryAboveGrid = m => offline(m) && grid(m) && gridPoints(m.page) && pagePoint(m.page.retry) &&
        m.page.retry[1] < filter(m.page,"all").point[1];
      await ctx.sample("chat",s,false,{focus:true});
      const before = await mediaSample(ctx,"online",s,online);
      const ids = before.page.cells.map(cell=>cell.id);
      const sameGrid = m => m.view.life === before.view.life && m.page.page === before.page.page &&
        m.page.cells.length === ids.length && m.page.cells.every((cell,i)=>cell.id === ids[i]);
      ctx.studioRoad.cut(); ctx.touch(ctx.gate("taglio"));
      await mediaSample(ctx,"scollegata",s,m=>m.shell.blocked.includes(s),{document:false});
      await mediaSample(ctx,"chiusa",s,m=>!m.view.open,{document:false});
      const down = await mediaSample(ctx,"offline",s,offline);
      ctx.verify("alla riapertura Studio non risponde e la pagina conserva le celle visibili",sameGrid(down));
      const button = await mediaSample(ctx,"riprova-sopra-filtri",s,retryAboveGrid,
        {aim:m=>mediaAim(ctx,"riprova-senza-rete",m,m.page.retry)});
      ctx.verify("Riprova è cliccabile sopra Tutti, con i tre filtri e le celle ancora cliccabili",sameGrid(button),
        "Riprova y=" + button.page.retry[1] + ", Tutti y=" + filter(button.page,"all").point[1] + ", celle=" + button.page.cells.length);
      const held = await mediaSample(ctx,"ancora-offline",s,m=>retryAboveGrid(m) && m.shell.blocked.includes(s) && m.shell.keyboard === m.view.page);
      ctx.verify("Riprova a strada interrotta lascia le stesse celle e il pulsante sulla stessa pagina",sameGrid(held));
      ctx.studioRoad.open(); ctx.touch(ctx.gate("riapri"));
      await mediaSample(ctx,"collegata",s,m=>!m.shell.blocked.includes(s) && retryAboveGrid(m),
        {aim:m=>mediaAim(ctx,"riprova-con-rete",m,m.page.retry)});
      const up = await mediaSample(ctx,"nuovamente-online",s,online);
      ctx.verify("Riprova a strada riaperta toglie la riga e ritrova la griglia iniziale",sameGrid(up));
    },
  }));

  await scene("p4-media-riavvio",1,({local:[l],remote:[s],watch,gate,hit})=>({
    media:true, images:[s],
    steps:[watch("riga-studio"),row(s),watch("chat"),open,watch("prima"),"await "+gate("riavviato"),watch("dopo"),hit("vecchia"),watch("ferma")],
    async observe(ctx) {
      await ctx.sample("riga-studio",l,false,{shellOnly:true,shellAccept:p=>p.rows.includes(s)});
      await ctx.sample("chat",s,false,{focus:true});
      const first = await mediaSample(ctx,"prima",s,grid,{aim:m=>mediaAim(ctx,"vecchia",m,filter(m.page,"mine").point)});
      await ctx.restart();
      ctx.touch(ctx.gate("riavviato"));
      const back = await mediaSample(ctx,"dopo",s,m=>grid(m) && m.view.life !== first.view.life);
      const quiet = await mediaSample(ctx,"ferma",s,grid);
      ctx.verify("il nuovo helper mostra la chat originale. Il clic della pagina che è terminata scade",
        quiet.view.life === back.view.life && !!filter(quiet.page,"all")?.pressed);
    },
  }));

  await scene("p4-media-ritiro",1,({local:[l],remote:[s],watch,gate,hit})=>({
    media:true, images:[s],running:[l,s],
    steps:[row(l),keys("l",26),watch("locale"),row(s),watch("chat"),open,watch("vista"),hit("vecchia"),watch("premuta"),
      "await "+gate("ritira"),"p3-reconcile",watch("vicina"),row(l),watch("ritorno"),hit("vecchia"),"p4-ax p4-media-ritiro-vecchia",watch("ferma")],
    async observe(ctx) {
      const local = await ctx.sample("locale",l,false,{focus:true});
      await ctx.sample("chat",s,false,{focus:true});
      await mediaSample(ctx,"vista",s,grid,{aim:m=>mediaAim(ctx,"vecchia",m,filter(m.page,"mine").point)});
      await mediaSample(ctx,"premuta",s,m=>m.shell.keyboard === m.view.page);
      ctx.retirePairing();
      ctx.touch(ctx.gate("ritira"));
      const next = await ctx.sample("vicina",front=>!front.includes("/"),false,{shellOnly:true,
        shellAccept:p=>!p.listed.includes(s.split("/")[0]) && !p.pending && !!p.page && p.keyboard === p.page});
      ctx.verify("il campo del Portatile riceve i tasti appena Studio è ritirato, prima di premere una riga",!!next.shell.page);
      await ctx.sample("ritorno",l,false,{shellAccept:sh=>!sh.listed.includes(s.split("/")[0])});
      const back = await ctx.sample("ferma",l,false);
      ctx.verify("ritirato Studio, il gesto conservato dal banco non trova un pulsante e la bozza locale resta intatta",
        sameDraft(local.page,back.page) && !back.shell.media &&
        readFileSync(ctx.log,"utf8").includes("p4.ax p4-media-ritiro-vecchia found=false"));
    },
  }));
}
