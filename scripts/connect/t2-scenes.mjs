// The same named control may contain a path with spaces. Only the shielded window
// resolves its current rectangle, and only for the front named at the observation.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasLetters, keys } from "./p3-scenes.mjs";

export function t2Control(ctx, label, shell, key) {
  writeFileSync(join(ctx.data, "p3-hit-" + ctx.name + "-" + label + ".json"), JSON.stringify({front:shell.front, t2control:key}));
}

export function t2PagePoint(ctx, label, sample, point) {
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) throw new Error("Controllo del lanciatore assente");
  const {shell, page} = sample;
  writeFileSync(join(ctx.data, "p3-hit-" + ctx.name + "-" + label + ".json"), JSON.stringify({
    front:shell.front, open:false, page:shell.page, generation:shell.generation, t2visit:page.place.visit, button:point,
  }));
}

export async function t2Sample(ctx, label, front, predicate, prepare, page = false) {
  const match = await ctx.sample(label, front, false, { seen:false, shellOnly:!page,
    shellAccept:s=>!!s.t2 && !s.pending && predicate(s.t2,s),
    accept:p=>!page || (typeof page === "function" ? page(p) : !!p.place),
  });
  if (prepare) await prepare(match);
  ctx.touch(join(ctx.data, "p3-seen-" + ctx.name + "-" + label + ".json"));
  return match;
}

const apply = (rpc, ops) => rpc({method:"sidebar.apply", ops});
const byComputer = byComputer => ({type:"view.set",view:{byComputer,groupBy:"project",filter:"all"}});
const title = (pin,cwd) => pin === "here" ? cwd : pin + "/project/" + cwd;
const hover = (name, point) => "p3-hover " + name + "-" + point;
const paths = (view,on) => view.projects.filter(p=>p.computer===on).map(p=>p.cwd);

async function checkout(rpc,cwd,repo,branch,upstream) {
  mkdirSync(join(cwd,".git"),{recursive:true});
  // The core reads a checkout's config and HEAD with the same file reader it uses on the mini.
  const remote=(name,key)=>'[remote "'+name+'"]\n url = https://github.com/'+key+'.git\n';
  writeFileSync(join(cwd,".git","config"),remote("origin",repo)+(upstream?remote("upstream",upstream):""));
  writeFileSync(join(cwd,".git","HEAD"),"ref: refs/heads/"+branch+"\n");
  return (await rpc({method:"conversation.create",title:"T2 "+branch,provider:"demo",cwd})).id;
}

export async function runT2Scenes({scene}) {
  await scene("t2-elenco",1,({local:[front],remote:[remote],hereWorkspace,studioWorkspace,watch,hit,gate})=>{
    const pin=remote.split("/")[0], ours=join(hereWorkspace,"comune"), other=join(studioWorkspace,"comune"), fork=join(studioWorkspace,"fork");
    const a=title(pin,other), name="t2-elenco";
    const target=(ctx,label,key)=>s=>t2Control(ctx,label,s.shell,key);
    return {
      async prepareProjects({here,there}) {
        await checkout(here,ours,"cadrega-check/comune","qui");
        await checkout(there,other,"cadrega-check/comune","studio");
        await checkout(there,fork,"cadrega-check/fork","fork","cadrega-check/comune");
        await apply(there,[{type:"projects.order",order:[fork,other]},{type:"project.pin",cwd:other,pinned:true}]);
        await apply(here,[byComputer(true)]);
      },
      steps:[watch("titoli"),hover(name,"studio"),watch("scheda"),watch("ordine"),watch("misto"),hover(name,"cartella"),"wait 150",
        watch("pulsante"),hit("nuova"),watch("luogo"),"press chat:"+front, watch("ritorno"),"await "+gate("done")],
      async observe(ctx) {
        const entry=v=>v.sections.find(s=>s.computer===pin);
        const index=(v,on,path)=>v.projects.find(p=>p.computer===on && p.cwd===path);
        await t2Sample(ctx,"titoli",front,v=>v.view==="byComputer" && entry(v)?.readable && paths(v,pin)[0]===other &&
          index(v,pin,other)?.pinned && index(v,pin,other)?.related.some(r=>r.computer==="here" && r.cwds.includes(ours)) &&
          index(v,pin,fork)?.related.length===0,target(ctx,"studio","computer:"+pin));
        ctx.verify("Studio ha il suo fissato in testa, l’origine comune ha un rinvio e il fork resta separato",true);
        await t2Sample(ctx,"scheda",front,v=>!!entry(v)?.card && entry(v).card.road===entry(v).road && entry(v).version==="same",
          async()=>{await apply(ctx.there,[{type:"project.pin",cwd:other,pinned:false},{type:"projects.order",order:[fork,other]}]);});
        ctx.verify("la scheda appartiene al Computer puntato e conferma la strada del titolo",true);
        await t2Sample(ctx,"ordine",front,v=>paths(v,pin).indexOf(fork)>=0 && paths(v,pin).indexOf(other)>paths(v,pin).indexOf(fork) &&
          !index(v,pin,other).pinned,async()=>{await apply(ctx.here,[byComputer(false)]);});
        ctx.verify("il solo riordino su Studio cambia i titoli della sezione",true);
        await t2Sample(ctx,"misto",front,v=>v.view==="mixed" && !!index(v,pin,other),target(ctx,"cartella","group:"+a));
        await t2Sample(ctx,"pulsante",front,v=>!!index(v,pin,other),target(ctx,"nuova","tip:new:"+a));
        await t2Sample(ctx,"luogo",pin+"/new",v=>v.launch?.folder?.cwd===other && v.launch.computer===pin);
        ctx.verify("il più del titolo misto apre il percorso integrale su Studio",true);
        await t2Sample(ctx,"ritorno",front,v=>!v.launch);
        ctx.verify("scegliere una destinazione lascia intatte le chat già aperte",true);
      },
    };
  });

  await scene("t2-offline",1,({local:[front],remote:[remote],studioWorkspace,watch,hit})=>{
    const pin = remote.split("/")[0], name = "t2-offline";
    const cwd = join(studioWorkspace, "studio assente");
    const section = view => view.sections.find(s => s.computer === pin);
    return {
      async prepareProjects({here,there}) {
        await checkout(there,cwd,"cadrega-check/ultimo","prima");
        await apply(there,[{type:"project.pin",cwd,pinned:true}]);
        await apply(here,[byComputer(true)]);
      },
      steps:[watch("vivo"), watch("chiuso"), hover(name,"computer"), "wait 150", watch("offerta"),
        hit("opzioni"), "c3-choose 1", watch("salvato"), watch("tornato")],
      async observe(ctx) {
        await t2Sample(ctx,"vivo",front,v=>section(v)?.readable && paths(v,pin)[0]===cwd,()=>ctx.studioRoad.cut());
        try {
          await t2Sample(ctx,"chiuso",front,v=>section(v)?.readable===false && !section(v).open &&
            Number.isFinite(section(v).seen) && paths(v,pin).length===0,
            s=>t2Control(ctx,"computer",s.shell,"computer:"+pin));
          ctx.verify("Studio assente mostra l’ultimo contatto sul suo titolo chiuso",true);
          await t2Sample(ctx,"offerta",front,v=>!section(v).readable,
            s=>t2Control(ctx,"opzioni",s.shell,"tip:more:computer:"+pin));
          await t2Sample(ctx,"salvato",front,v=>section(v)?.open && !section(v).readable &&
            paths(v,pin)[0]===cwd && v.projects.filter(p=>p.computer===pin).every(p=>p.muted));
          ctx.verify("Mostra ultimo elenco apre i titoli salvati e attenuati nell’ordine del mini",true);
        } finally { ctx.studioRoad.open(); }
        await t2Sample(ctx,"tornato",front,v=>section(v)?.readable && paths(v,pin)[0]===cwd &&
          v.projects.filter(p=>p.computer===pin).every(p=>!p.muted));
        ctx.verify("al ritorno della strada il titolo e gli stessi progetti si leggono dal vivo",true);
      },
    };
  });

  await scene("t2-pressione",1,({local:[front],remote:[remote],studioWorkspace,watch,hit})=>{
    const name = "t2-pressione", pin = remote.split("/")[0];
    const a = join(studioWorkspace,"A"), b = join(studioWorkspace,"B");
    const group = cwd => "group:"+title(pin,cwd), plus = cwd => "tip:new:"+title(pin,cwd);
    return {
      async prepareProjects({here,there}) {
        await checkout(there,b,"cadrega-check/b","b"); await checkout(there,a,"cadrega-check/a","a");
        await apply(there,[{type:"project.pin",cwd:a,pinned:true}]); await apply(here,[byComputer(true)]);
      },
      steps:[watch("prima"),hover(name,"prima"),"wait 150",watch("giu"),"p3-down "+name+"-a",
        watch("premuto"),watch("scambio"),hover(name,"scambio"),"wait 150",watch("su"),"p3-up "+name+"-b",
        "wait 450",watch("ferma"),hit("verificata"),watch("aperta")],
      async observe(ctx) {
        const first = (view,cwd) => paths(view,pin)[0]===cwd;
        const aim = (label,key) => s=>t2Control(ctx,label,s.shell,key);
        await t2Sample(ctx,"prima",front,v=>first(v,a),aim("prima",group(a)));
        await t2Sample(ctx,"giu",front,v=>first(v,a),aim("a",plus(a)));
        await t2Sample(ctx,"premuto",front,v=>first(v,a),async()=>{
          await apply(ctx.there,[{type:"project.pin",cwd:a,pinned:false},{type:"project.pin",cwd:b,pinned:true}]);
        });
        await t2Sample(ctx,"scambio",front,v=>first(v,b),aim("scambio",group(b)));
        await t2Sample(ctx,"su",front,v=>first(v,b),aim("b",plus(b)));
        await t2Sample(ctx,"ferma",front,v=>v.launch===null && first(v,b),aim("verificata",plus(b)));
        ctx.verify("il rilascio sul più di B dopo il riordino lascia davanti la chat di partenza",true);
        await t2Sample(ctx,"aperta",pin+"/new",v=>v.launch?.folder?.cwd===b);
        ctx.verify("solo una nuova pressione completa sul più di B apre quel progetto",true);
      },
    };
  });

  await scene("t2-bozza",1,({local:[local],remote:[remote],studioWorkspace,hereWorkspace,watch,hit,gate})=>{
    const pin=remote.split("/")[0], cwd=join(studioWorkspace,"scelta"), here=join(hereWorkspace,"scelta");
    const group=title(pin,cwd), name="t2-bozza", draft=pin+"/new";
    return {
      async prepareProjects({here:localCore,there}) {
        await checkout(localCore,here,"cadrega-check/bozza","portatile");
        await checkout(there,cwd,"cadrega-check/bozza","mini");
        await apply(there,[{type:"project.pin",cwd,pinned:true}]); await apply(localCore,[byComputer(true)]);
      },
      steps:[watch("pronta"),hover(name,"titolo"),"wait 150",watch("piu"),hit("apri"),watch("luogo"),hit("campo"),keys("v",12),
        watch("scritta"),"press chat:"+local,watch("altra"),"await "+gate("riapri"), "await "+gate("done")],
      async observe(ctx) {
        const at=v=>v.launch?.folder?.cwd===cwd && v.launch.computer===pin;
        const ready=v=>paths(v,pin)[0]===cwd;
        const aim=(label,key)=>s=>t2Control(ctx,label,s.shell,key);
        await t2Sample(ctx,"pronta",local,ready,aim("titolo","group:"+group));
        await t2Sample(ctx,"piu",local,ready,aim("apri","tip:new:"+group));
        await t2Sample(ctx,"luogo",draft,at,s=>t2PagePoint(ctx,"campo",s,s.page.fieldPoint),
          p=>p.place?.folder===cwd && p.place.computer===pin && Array.isArray(p.fieldPoint));
        const saved=await t2Sample(ctx,"scritta",draft,at,undefined,p=>p.place?.folder===cwd && p.length===12 && hasLetters(p,"v"));
        ctx.verify("la pagina di Studio e il guscio confermano stessa cartella e visita",saved.shell.t2.launch.visit===saved.page.place.visit);
        await t2Sample(ctx,"altra",local,v=>v.launch===null);
        const file=()=>JSON.parse(readFileSync(join(ctx.data,"shell","computers-view.json"),"utf8")).launch;
        ctx.verify("la bozza resta di Studio mentre una chat di Qui è davanti",file().entries[pin].folder.cwd===cwd && !file().wasInLauncher);
        // Resume the draft from its Computer's menu using the actual native row, then restart without an explicit front.
        await ctx.restartWindow([watch("catalogo"),hover(name,"computer"),"wait 150",watch("menu"),hit("altro"),"wait 200","c3-choose 1",watch("ripresa")],local);
        await t2Sample(ctx,"catalogo",local,ready,aim("computer","computer:"+pin));
        await t2Sample(ctx,"menu",local,ready,aim("altro","tip:more:computer:"+pin));
        await t2Sample(ctx,"ripresa",draft,at,undefined,p=>p.place?.folder===cwd && p.length===12 && hasLetters(p,"v"));
        ctx.verify("Riprendi bozza riporta alla stessa cartella e allo stesso testo",file().wasInLauncher);
        await ctx.restartWindow([watch("riavvio")],null);
        const resumed=await t2Sample(ctx,"riavvio",draft,at,undefined,p=>p.place?.folder===cwd && p.length===12 && hasLetters(p,"v"));
        ctx.verify("riavviando la finestra restano Computer, cartella e testo",resumed.page.place.visit===resumed.shell.t2.launch.visit);
      }
    };
  });

  await scene("t2-checkout",1,({local:[front],remote:[remote],studioWorkspace,hereWorkspace,watch,hit})=>{
    const name = "t2-checkout", pin = remote.split("/")[0], studioDraft = pin + "/new";
    const ours = join(hereWorkspace,"qui"), main = join(studioWorkspace,"principale"), work = join(studioWorkspace,"secondo");
    const separate = join(hereWorkspace,"solo-su-questo-mac");
    const repo = "cadrega-check/doppi";
    let seed, defaultCwd;
    const move = label => [watch(label),hit(label)];
    const place = (view,on,cwd) => view.launch?.computer === on && (cwd === null ? view.launch.folder === null : view.launch.folder?.cwd === cwd);
    const pageAt = (cwd,on) => p => p.place?.folder === cwd && p.place.computer === on && !p.place.asking;
    return {
      async prepareProjects({here,there}) {
        await checkout(here,ours,repo,"portatile");
        await checkout(here,separate,"cadrega-check/solo","locale");
        seed = await checkout(there,main,repo,"main");
        await checkout(there,work,repo,"lavoro");
        defaultCwd = (await there({method:"bootstrap"})).projects.defaultCwd;
        await apply(here,[{type:"project.pin",cwd:ours,pinned:true},byComputer(true)]);
      },
      steps:[
        watch("titolo"),hover(name,"titolo"),"wait 150",...move("piu"),
        ...move("computer"),...move("studio"),...move("secondo"),
        ...move("computer-qui"),...move("qui"),watch("unico"),
        ...move("computer-due"),...move("studio-due"),...move("principale"),
        ...move("campo"),keys("z",11),watch("scritto"),"key enter",watch("nata"),
        hover(name,"solo"),"wait 150",...move("piu-solo"),...move("menu-zero"),...move("studio-zero"),watch("predefinito"),
      ],
      async observe(ctx) {
        const aim = (label,get) => s => t2PagePoint(ctx,label,s,get(s.page));
        const chip = p => p.where.chip;
        const item = n => p => p.where.items[n]?.at;
        const pressWhere = async (label,where,on,cwd,index) => {
          const control = index === undefined ? chip : item(index);
          await t2Sample(ctx,label,where,v=>place(v,on,cwd),aim(label,control),
            p=>pageAt(cwd,on === "here" ? null : pin)(p) && Array.isArray(control(p)));
        };
        const pick = async (label,path) => {
          const pickPoint = p => p.place?.list?.rows.find(r => r.path === path && r.related)?.at;
          return t2Sample(ctx,label,studioDraft,v=>place(v,pin,null),aim(label,pickPoint),p=>{
            if (!pageAt(null,pin)(p) || !Array.isArray(pickPoint(p))) return false;
            const first = p.place.list.rows.slice(0,2);
            return first.every(r=>r.related) && first.some(r=>r.path===main) && first.some(r=>r.path===work);
          });
        };
        const shows = v=>v.projects.some(p=>p.computer==="here" && p.cwd===ours &&
          p.related.some(r=>r.computer===pin && r.cwds.length===2));
        await t2Sample(ctx,"titolo",front,shows,s=>t2Control(ctx,"titolo",s.shell,"group:"+ours));
        await t2Sample(ctx,"piu",front,shows,s=>t2Control(ctx,"piu",s.shell,"tip:new:"+ours));
        await pressWhere("computer","new","here",ours);
        await pressWhere("studio","new","here",ours,1);
        const uncertain = await pick("secondo",work);
        ctx.verify("due checkout su Studio aprono la lista con entrambi in testa e nessuna cartella confermata",uncertain.shell.t2.launch.folder===null && uncertain.shell.t2.launch.reason===null && uncertain.page.place.line?.tone==="note");
        await pressWhere("computer-qui",studioDraft,pin,work);
        await pressWhere("qui",studioDraft,pin,work,0);
        const one = await t2Sample(ctx,"unico","new",v=>place(v,"here",ours),undefined,pageAt(ours,null));
        ctx.verify("sul ritorno l’unico checkout di Qui è scelto sul suo percorso integrale",one.shell.t2.launch.reason===null && one.page.place.folder===ours);
        await pressWhere("computer-due","new","here",ours);
        await pressWhere("studio-due","new","here",ours,1);
        const back = await pick("principale",main);
        ctx.verify("il ritorno A → B → A porta una visita nuova",back.shell.t2.launch.visit>uncertain.shell.t2.launch.visit);
        await t2Sample(ctx,"campo",studioDraft,v=>place(v,pin,main),aim("campo",p=>p.fieldPoint),p=>pageAt(main,pin)(p) && Array.isArray(p.fieldPoint));
        await t2Sample(ctx,"scritto",studioDraft,v=>place(v,pin,main),undefined,p=>p.length===11 && hasLetters(p,"z"));
        const born = await ctx.until(async()=>{
          const snapshot = await ctx.there({method:"bootstrap"});
          return snapshot.conversations.find(c=>c.cwd===main && c.id!==seed);
        },"nuova chat nel checkout di Studio");
        const landed = pin+"/chat/"+born.id;
        // The catalog and Created can arrive in either order (p2-new's original landing rule).
        await t2Sample(ctx,"nata",id=>id===landed || id===studioDraft,
          v=>v.projects.some(p=>p.computer==="here" && p.cwd===separate),
          s=>t2Control(ctx,"solo",s.shell,"group:"+separate));
        const [there,here] = await Promise.all([ctx.there({method:"bootstrap"}),ctx.here({method:"bootstrap"})]);
        ctx.verify("la chat nasce nel checkout confermato sul solo Studio",there.conversations.filter(c=>c.cwd===main).length===2 &&
          here.conversations.every(c=>c.cwd!==main));
        await t2Sample(ctx,"piu-solo",id=>id===landed || id===studioDraft,v=>v.projects.some(p=>p.cwd===separate),
          s=>t2Control(ctx,"piu-solo",s.shell,"tip:new:"+separate));
        await pressWhere("menu-zero","new","here",separate);
        await pressWhere("studio-zero","new","here",separate,1);
        const zero = await t2Sample(ctx,"predefinito",studioDraft,v=>place(v,pin,defaultCwd),undefined,
          p=>pageAt(defaultCwd,pin)(p) && p.place.line?.tone==="note");
        ctx.verify("senza checkout corrispondente la pagina spiega il predefinito di Studio",zero.shell.t2.launch.reason===null);
      }
    };
  });

  // The first remote surface is the launcher. Portatile receives a real workspace push after
  // the page has reported its band. An unchanged band is not reported again by the page.
  await scene("t2-chip", 1, ({local:[front], remote:[remote], studioWorkspace, watch, hit}) => {
    const pin = remote.split("/")[0], draft = pin + "/new", name = "t2-chip";
    const cwd = join(studioWorkspace, "Progetti di Cadrega Collaudo", "Un progetto con un nome lungo", "prova-serra");
    const group = title(pin, cwd);
    return {
      async prepareProjects({here, there}) {
        await checkout(there, cwd, "cadrega-check/serra", "serra");
        await apply(there, [{type:"project.pin", cwd, pinned:true}]);
        await apply(here, [byComputer(true)]);
      },
      steps: [watch("titolo"), hover(name,"titolo"), "wait 400", watch("offerta"), hit("nuova"),
        watch("arrivo"), watch("dopo"), hit("posto"), watch("aperto")],
      async observe(ctx) {
        const drawn = v => v.projects.some(p => p.computer === pin && p.cwd === cwd);
        await t2Sample(ctx,"titolo",front,drawn,s => t2Control(ctx,"titolo",s.shell,"group:" + group));
        await t2Sample(ctx,"offerta",front,drawn,s => t2Control(ctx,"nuova",s.shell,"tip:new:" + group));

        const launcher = v => v.launch?.computer === pin && v.launch.folder?.cwd === cwd;
        const chip = p => p.shown && p.focused && p.place?.folder === cwd && Array.isArray(p.place.chip);
        let width;
        const arrived = await t2Sample(ctx,"arrivo",draft,launcher,async ({shell}) => {
          width = shell.t2.workspaceWidth === 600 ? 610 : 600;
          await ctx.here({method:"workspace.apply", ops:[{type:"width.set", width}]});
        },chip);
        const after = await t2Sample(ctx,"dopo",draft,v => launcher(v) && v.workspaceWidth === width,
          s => t2PagePoint(ctx,"posto",s,s.page.place.chip),chip);
        ctx.verify("la disposizione di Portatile è cambiata con il lanciatore di Studio davanti",
          arrived.shell.generation === after.shell.generation && arrived.page.place.visit === after.page.place.visit);
        const opened = await t2Sample(ctx,"aperto",draft,launcher,undefined,p => !!p.place?.list?.browse?.at);
        ctx.verify("al primo clic il chip del percorso lungo apre le cartelle di Studio, nella stessa visita",
          opened.page.place.visit === after.page.place.visit && opened.shell.t2.launch.visit === after.page.place.visit);
      },
    };
  });

  await scene("t2-cartella",1,({local:[front],remote:[remote],watch,hit})=>{
    const name = "t2-cartella", pin = remote.split("/")[0], draft = pin+"/new";
    const child = "cartella dal portatile";
    const press = label => [watch(label),hit(label)];
    return {
      async prepareProjects({here}) { await apply(here,[byComputer(true)]); },
      steps:[watch("titolo"),hover(name,"titolo"),"wait 150",...press("piu"),...press("chip"),...press("sfoglia"),
        ...press("radice"),...press("aggiungi"),watch("nome"),"type 12 "+child,
        ...press("crea"),watch("confermata")],
      async observe(ctx) {
        const root = (await ctx.there({method:"folders.roots"})).roots.find(r=>r.kind==="cadrega")?.path;
        if (!root) throw new Error("Studio non ha pubblicato la radice di Cadrega");
        const target = join(root,child);
        const online = v=>v.sections.some(s=>s.computer===pin && s.readable);
        const pageControl = (label,get) => t2Sample(ctx,label,draft,v=>v.launch?.computer===pin,
          s=>t2PagePoint(ctx,label,s,get(s.page.place)),p=>p.place && Array.isArray(get(p.place)));
        await t2Sample(ctx,"titolo",front,online,s=>t2Control(ctx,"titolo",s.shell,"computer:"+pin));
        await t2Sample(ctx,"piu",front,online,s=>t2Control(ctx,"piu",s.shell,"tip:new-computer:"+pin));
        const opened = await pageControl("chip",p=>p.chip);
        await pageControl("sfoglia",p=>p.list?.browse?.at);
        await pageControl("radice",p=>p.browser?.roots.find(r=>r.kind==="cadrega" && r.path===root)?.at);
        await pageControl("aggiungi",p=>p.browser?.path===root && p.browser.newFolder);
        await t2Sample(ctx,"nome",draft,v=>v.launch?.computer===pin,undefined,p=>p.place?.browser?.name?.focused);
        await pageControl("crea",p=>p.browser?.name?.length===child.length && p.browser.create?.at);
        const chosen = await t2Sample(ctx,"confermata",draft,v=>v.launch?.folder?.cwd===target,undefined,
          p=>p.place?.folder===target && !p.place.asking && !p.place.browser);
        const listed = await ctx.there({method:"folders.list",path:root});
        ctx.verify("il selettore usa la radice pubblicata da Studio e Studio vi crea la sottocartella",listed.folders.includes(child));
        ctx.verify("chip, copia del guscio e nuova visita confermano la sottocartella senza chat",
          chosen.page.place.visit===chosen.shell.t2.launch.visit && chosen.page.place.visit>opened.page.place.visit);
      },
    };
  });
}
