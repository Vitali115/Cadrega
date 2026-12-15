import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createSceneBot } from "./t4-bot-scenes.mjs";
import { digest, raw, row } from "./p3-scenes.mjs";

const positive = n => Number.isSafeInteger(n) && n > 0;
const point = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const timeline = (rpc, id) => rpc({ method: "timeline.page", conversationId: id, scope: "root", limit: 100, wholeRuns: true });
const workspace = rpc => rpc({method:"workspace.get"});
const qualified = (pin, id) => pin + "/chat/" + id;

export function workPageFor(shell, page, front, base, sources) {
  const target = shell?.t4?.workPages?.[base];
  if (!target || shell.front !== front || shell.open || shell.pending || page?.label !== shell.label ||
      target.page !== base || ![target.life, target.wire, target.exposure].every(positive) ||
      page?.page !== base + "#" + target.wire || page.bandGeneration !== target.band) return false;
  const kind = base === "composer" ? "composer" : base === "composer:side" ? "composer-side" :
    base.startsWith("composer@") ? "composer-remote" : base === "activity" ? "activity" :
    base.startsWith("activity@") ? "activity-remote" : base.startsWith("chat:") ? "chat" : null;
  if (!kind || page.kind !== kind) return false;
  const visit = shell.t4.references[base];
  return !sources || (visit?.exposure === target.exposure && sources.length === visit.sources.length &&
    sources.every((key, index) => key === visit.sources[index]));
}

export function aimWorkPage(ctx, step, shell, base, at) {
  const workPage = shell.t4.workPages[base];
  if (!workPage || !point(at)) throw new Error("Il controllo atteso non è esposto su " + base);
  writeFileSync(join(ctx.data, "p3-hit-" + ctx.name + "-" + step + ".json"), JSON.stringify({front:shell.front, workPage, point:at}));
}

// One watch can draw two composers. Match every answer to this window and the exact physical
// page, visit and band before publishing the point for the next AppKit gesture.
export async function workSample(ctx, label, owner, entries, accepts, prepare) {
  const tag = ctx.name + "-" + label;
  let shell, pages;
  try {
    await ctx.until(() => {
      shell = ctx.observed.get("shell", tag);
      pages = {};
      for (const [base, sources] of entries) {
        const wire = shell?.t4?.workPages?.[base]?.wire;
        const page = ctx.observed.get("t4.work-page/" + base + "#" + wire, tag);
        if (!workPageFor(shell,page,owner,base,sources)) return false;
        pages[base] = page;
      }
      return accepts(pages, shell);
    }, tag);
  } catch (error) {
    const emitted = Object.fromEntries(Object.entries(pages ?? {}).map(([base,p]) => [base,
      {page:p.page, band:p.bandGeneration, keys:p.bands.filter(b => b.keys).map(b => b.chat),
       rows:p.delegations.map(row => row.id), chips:p.chips.map(c => [c.key,c.state,!!c.point])}]));
    throw new Error(error.message + " " + JSON.stringify({front:shell?.front, job:shell?.t4?.job,
      register:shell?.t4?.register, targets:shell?.t4?.workPages, field:shell?.t4?.workField, emitted}));
  }
  if (prepare) await prepare(pages, shell);
  ctx.touch(join(ctx.data, "p3-seen-" + tag + ".json"));
  return {shell, pages};
}

const onlyBand = (page, chat, side, keys) => page.bands.length === 1 && page.bands.some(b =>
  b.chat === chat && b.side === side && b.keys === keys && b.slot !== "none");
const parentField = (ctx, shell, base, owner) => {
  const p = ctx.observed.get("page",shell.label), t = shell.t4.workPages[base];
  if (p?.page !== base + "#" + t.wire || p?.bandGeneration !== t.band || p?.chat !== owner) return null;
  return p.bands.find(b => b.chat === owner)?.fieldPoint;
};

async function waitForPeer(ctx, ask, owner, destination) {
  // Wait for the actual link before the sole consequential call.
  await ctx.until(async () => {
    const turn = await ctx.startTurn(ask, owner, "computer lista");
    await ctx.until(() => ctx.idle(ask, owner), "lettura dei Computer del core richiedente");
    return (await timeline(ask, owner)).items.some(i => i.kind === "assistant" && i.runId === turn.runId &&
      i.text?.includes("«" + destination + "» raggiungibile, accetta lavori"));
  }, "il Computer di destinazione accetta lavori", 60_000, 1000);
}

async function startJob(ctx, ask, run, owner, destination) {
  await waitForPeer(ctx,ask,owner,destination);
  await ctx.startTurn(ask, owner, "affida «" + destination + "» marcatore giro-fasce");
  const row = await ctx.until(async () => (await ask({method:"delegation.list",conversationId:owner})).rows
    .find(r => r.phase === "done" && r.delivered && r.jobChatId), "il registro conferma il lavoro concluso", 90_000);
  const job = (await run({method:"bootstrap"})).conversations.find(c => c.id === row.jobChatId);
  if (job?.jobOrigin?.askingChatId !== owner || job.jobOrigin.delegationId !== row.delegationId)
    throw new Error("L'origine del lavoro non conferma il registro della richiedente");
  return {row, job};
}

function bandScene(inverse) {
  const home = inverse ? "Portatile" : "Studio";
  return ({local:[local],remote:[remote],watch,hit,gate}) => {
    const owner = inverse ? remote : local, pin = remote.split("/")[0];
    const parent = inverse ? "composer@" + pin : "composer", side = inverse ? "composer:side" : "composer@" + pin;
    const who = raw(owner), left = "TestoMadre", right = "Lavoro";
    let stale = false;
    return {
      workPages:true, jobHome:home,
      steps:["await " + gate("registro-creato"),watch("terreno"), ...(inverse ? [row(remote)] : []), watch("madre"), "press tip:hd-activity",
        watch("registro"), hit("apri"), watch("destra"), "type 15 " + right, "mark e", watch("composta"),
        hit("sinistra"), watch("tasti-madre"), "type 15 " + left, watch("bozza-madre"), hit("riapri"),
        watch("ritorno"), hit("mira-vecchia"), watch("dopo-mira"), "key enter", watch("inviato"),
        hit("invia-madre"), watch("madre-pronta"), "key enter", watch("madre-inviata"),
        "double-command", watch("panoramica"), "key escape", watch("ripresa")],
      onLine(line) { if (line.endsWith("-mira-vecchia unavailable")) stale = true; },
      async observe(ctx) {
        const asker = inverse ? ctx.there : ctx.here, executor = inverse ? ctx.here : ctx.there;
        if (inverse) ctx.allowStudioGesture(who);
        const {row:ledger,job} = await startJob(ctx,asker,executor,who,home);
        const target = inverse ? job.id : qualified(pin,job.id);
        if (!inverse) ctx.allowStudioGesture(job.id);
        ctx.verify("i due core indicano lo stesso affidamento e il Computer scelto",
          inverse ? job.jobOrigin.askingPin === pin && ledger.targetPin !== pin :
            ledger.targetPin === pin && job.jobOrigin.askingPin !== pin);
        const [beforeSummary, executorBefore] = await Promise.all([workspace(asker),workspace(executor)]);
        let askerBefore = beforeSummary;
        ctx.touch(ctx.gate("registro-creato"));
        await ctx.sample("terreno",local,false,{shellOnly:true,shellAccept:s=>!s.pending && s.rows.includes(remote)});
        const parentEntry = [[parent,[owner]]], both = [...parentEntry,[side,[target]]];
        const read = (label,entries,test,prepare) => workSample(ctx,label,owner,entries,test,prepare);
        const registered = s => s.t4.register?.owner === owner && s.t4.register.delegations?.includes(ledger.delegationId);
        const shown = p => p[parent].delegations.find(r => r.id === ledger.delegationId && r.targetPin === ledger.targetPin && r.phase === "done");
        const tab = "tab@" + (inverse ? pin : "here") + "/" + who + "/job/" + ledger.delegationId;
        const bound = s => {
          const j = s.t4.job;
          return j?.owner === owner && j.target === target && j.tab === tab && j.page === side && j.painted &&
            positive(j.exposure) && j.reader === (inverse ? "connected" : "granted") && s.t4.panel?.selected === tab;
        };
        const split = (pages,s,sideKeys) => bound(s) && onlyBand(pages[parent],who,false,!sideKeys) &&
          onlyBand(pages[side],job.id,true,sideKeys) && s.keyboard === (sideKeys ? side : parent);
        await read("madre",parentEntry,(p,s) => registered(s) && p[parent].bands.some(b=>b.chat === who));
        // The local header pins the summary in its own workspace. Wait for that gesture to
        // reach the core before aiming Open. A paired header keeps its pin in this window.
        if (!inverse) {
          askerBefore = await ctx.until(async () => {
            const saved = await workspace(asker);
            return saved?.workspace?.layouts?.[who]?.activity === true && saved.revision > (beforeSummary?.revision ?? -1) && saved;
          }, "il core della richiedente conferma il riepilogo fissato");
        }
        await read("registro",parentEntry,p=>point(shown(p)?.open), (p,s)=>aimWorkPage(ctx,"apri",s,parent,shown(p).open));
        const first = await read("destra",both,(p,s)=>split(p,s,true) && s.t4.workField?.page === side && s.t4.workField.ready &&
          point(parentField(ctx,s,parent,who)), (_p,s) => aimWorkPage(ctx,"mira-vecchia",s,parent,parentField(ctx,s,parent,who)));
        ctx.verify("il lettore affiancato e la tastiera appartengono al lavoro", true);
        await read("composta",both,(p,s)=>split(p,s,true) && s.t4.workField?.composing && point(parentField(ctx,s,parent,who)),
          (_p,s) => aimWorkPage(ctx,"sinistra",s,parent,parentField(ctx,s,parent,who)));
        await read("tasti-madre",both,(p,s)=>split(p,s,false) && s.t4.workField?.ready && !s.t4.workField.composing);
        await read("bozza-madre",both,(p,s)=> {
          const sample=ctx.observed.get("page",s.label);
          return split(p,s,false) && sample?.page === p[parent].page && sample?.bandGeneration === p[parent].bandGeneration &&
            sample.length === left.length && sample.hash === digest(left) && point(shown(p)?.open);
        }, (p,s)=>aimWorkPage(ctx,"riapri",s,parent,shown(p).open));
        const back = await read("ritorno",both,(p,s)=>split(p,s,true) && p[side].bandGeneration > first.pages[side].bandGeneration &&
          s.t4.workField?.ready && !s.t4.workField.composing);
        await read("dopo-mira",both,(p,s)=>stale && split(p,s,true) && p[side].bandGeneration === back.pages[side].bandGeneration);
        ctx.verify("A→B→A cambia il numero di fascia e la mira della visita precedente scade", true);
        const sent = await ctx.until(async ()=>(await timeline(executor,job.id)).items.find(i=>i.kind === "user" && i.text === right + "e"),
          "il testo composto viene inviato solo al lavoro");
        const wrong = (await timeline(asker,who)).items.some(i=>i.kind === "user" && i.text === sent.text);
        ctx.verify("la conferma della composizione raggiunge solo la sua chat", !wrong);
        await read("inviato",both,(p,s)=>split(p,s,true) && point(parentField(ctx,s,parent,who)),
          (_p,s)=>aimWorkPage(ctx,"invia-madre",s,parent,parentField(ctx,s,parent,who)));
        await read("madre-pronta",both,(p,s)=> {
          const value=ctx.observed.get("page",s.label);
          return split(p,s,false) && value?.page === p[parent].page && value.bandGeneration === p[parent].bandGeneration &&
            value.length === left.length && value.hash === digest(left);
        });
        await ctx.until(async ()=>(await timeline(asker,who)).items.some(i=>i.kind === "user" && i.text === left),
          "il testo della madre viene inviato al suo core");
        ctx.verify("il lavoro non riceve il messaggio inviato dalla fascia della madre",
          !(await timeline(executor,job.id)).items.some(i=>i.kind === "user" && i.text === left));
        await read("madre-inviata",both,(_p,s)=>bound(s));
        await ctx.sample("panoramica",owner,true,{shellOnly:true,shellAccept:s=>!s.t4.job && !Object.keys(s.t4.workPages).length});
        await read("ripresa",both,(_p,s)=>bound(s));
        const [askerAfter, executorAfter] = await Promise.all([workspace(asker),workspace(executor)]);
        ctx.verify("l’apertura del lavoro e il ritorno da Panoramica conservano contenuto e revisione del workspace della richiedente",
          isDeepStrictEqual(askerBefore,askerAfter));
        ctx.verify("il workspace del Computer che esegue conserva contenuto e revisione",
          isDeepStrictEqual(executorBefore,executorAfter));
        const again = await ctx.restartWindow([watch("riavvio")],owner);
        await workSample({...ctx,observed:again.observed},"riavvio",owner,both,(_p,s)=>bound(s) && registered(s));
        ctx.verify("la scheda ricordata riapre dopo il riavvio e le due identità tornano confermate", true);
      },
    };
  };
}

const labelIs = (chip, label) => chip?.label?.length === label.length &&
  chip.label.hash === digest(label).toString(16).padStart(8,"0");

function referenceScene(message) {
  return ({local:[start], remote:[remote], watch, hit, gate}) => {
    const pin = remote.split("/")[0], title = "Appunti di prova", count = message ? 1 : 2;
    let source = start, target = remote, base = "composer";
    const place = message ? "message" : "queue", steps = [];
    const queue = [];
    return {
      workPages:true, steps, get initial() { return source; },
      async prepareProjects({here,there}) {
        if (message) {
          const writer = await createSceneBot(here,"Lettore","hex","blue");
          const linked = await createSceneBot(there,title,"cloud","green");
          if (writer.bot?.display !== "messages") throw new Error("Il Bot sintetico non ha una conversazione a bolle");
          source = writer.id;
          base = "chat:" + source;
          target = qualified(pin,linked.id);
          await here({method:"sidebar.apply", ops:[{type:"bots.set",bots:"sidebar"},{type:"chat.pin",id:source,pinned:false}]});
        }
        const back = message ? "press bot:" + source : row(source);
        steps.push("await " + gate("allegato"), watch("pronti"), hit("apri"), watch("aperta"), back, watch("tornata"),
          watch("offline"), hit("offline"), watch("rifiuto"), watch("online"), hit("riapri"), watch("riaperta"), back,
          watch("di-nuovo"), "p3-reconcile", watch("scaduto"), hit("scaduto"), watch("esito-scaduto"),
          ...(message ? [] : ["p3-reconcile", watch("riabbinato"), watch("rimossa")]));
      },
      async observe(ctx) {
        const ref = {id:raw(target), title, computer:{pin,name:"Nome registrato"}};
        let saved;
        if (message) {
          await ctx.here({method:"run.start",conversationId:source,text:"Rileggi questi appunti",chats:[ref]});
          await ctx.until(()=>ctx.idle(ctx.here,source),"messaggio sintetico inviato");
          saved = (await timeline(ctx.here,source)).items.find(i=>i.kind === "user" && i.chats?.length)?.chats[0];
        } else {
          for (let n=0; n<count; n++) {
            const id = randomUUID();
            const entry = await ctx.here({method:"queue.add", id, conversationId:source,text:"Appunti " + n,
              chats:[ref], selection:{provider:"demo"}});
            if (entry.id !== id || entry.conversationId !== source || !positive(entry.revision)) {
              throw new Error("Il core non ha confermato la riga creata nella coda della scena");
            }
            saved = entry.chats?.[0];
            queue.push({id, revision:entry.revision});
          }
        }
        if (saved?.id !== ref.id || saved.computer?.pin !== pin) throw new Error("Il core non ha conservato il riferimento al Computer atteso");
        ctx.allowStudioGesture(ref.id);
        ctx.touch(ctx.gate("allegato"));
        const entries = [[base,[source]]];
        const chips = p => p[base].chips.filter(c => c.key === target && c.computerPin === pin && c.place === place);
        const allReady = p => chips(p).length === count && chips(p).every(c=>c.state === "ready" && point(c.point));
        const reach = s => s.t4.reach?.find(c=>c.pin === pin);
        const read = (label,test,prepare) => workSample(ctx,label,source,entries,test,prepare);
        const aim = (label,n=0) => (p,s)=>aimWorkPage(ctx,label,s,base,chips(p)[n].point);
        const opened = label => workSample(ctx,label,target,[["composer@" + pin,[target]]],
          p=>p["composer@" + pin].bands.some(b=>b.chat === ref.id));
        await read("pronti",(p,s)=>allReady(p) && reach(s)?.live && chips(p).every(c=>labelIs(c,title + " · Studio")),aim("apri"));
        await opened("aperta");
        ctx.verify("il chip mostra il nome attuale del Computer e apre il suo indirizzo", true);
        await read("tornata",allReady,()=>ctx.studioRoad.cut());
        await read("offline",(p,s)=>reach(s)?.unreachable && allReady(p),aim("offline"));
        await read("rifiuto",p=>chips(p).length === count && chips(p)[0].state === "unreachable" &&
          chips(p).slice(1).every(c=>c.state === "ready"),()=>ctx.studioRoad.open());
        ctx.verify("il rifiuto resta sul solo chip premuto, con la chat di partenza in primo piano", true);
        await read("online",(p,s)=>reach(s)?.live && !reach(s).unreachable && point(chips(p)[count-1]?.point),aim("riapri",count-1));
        await opened("riaperta");
        ctx.verify("la riconnessione conserva il fronte fino al nuovo clic", true);
        await read("di-nuovo",allReady,async ()=> {
          if (message) await ctx.there({method:"bot.delete",conversationId:ref.id});
          else ctx.retirePairing();
        });
        const state = message ? "withdrawn" : "unpaired";
        await read("scaduto",(p,s)=>allReady(p) && (message ?
          reach(s)?.live && !s.t4.bots.some(b=>b.key === target) : !reach(s) && chips(p).every(c=>labelIs(c,title + " · " + saved.computer.name))),
          aim("scaduto"));
        await read("esito-scaduto",p=>chips(p)[0]?.state === state && chips(p).slice(1).every(c=>c.state === "ready"),
          ()=>{ if (!message) ctx.pairAgain(); });
        ctx.verify(message ? "una chat ritirata sul Computer acceso è indicata nel messaggio" :
          "tolto l'abbinamento il chip usa il nome conservato e distingue il rifiuto dalla perdita di rete", true);
        if (!message) {
          const [first, second] = queue;
          await read("riabbinato",(p,s)=>reach(s)?.live && chips(p).length === count,async ()=>{
            const removed = await ctx.here({method:"queue.remove",conversationId:source,id:first.id,revision:first.revision});
            if (removed.id !== first.id || removed.conversationId !== source || removed.state !== "removed") {
              throw new Error("Il core non ha confermato la rimozione della prima riga della scena");
            }
          });
          await read("rimossa",p=>chips(p).length === 1 && chips(p)[0].state === "ready");
          const entries = (await ctx.here({method:"bootstrap"})).outbox.filter(r=>r.conversationId === source);
          ctx.verify("rimossa la prima occorrenza resta il riferimento della seconda riga della coda",
            entries.some(r=>r.id === second.id && r.state === "queued" && r.chats?.[0]?.id === ref.id && r.chats[0].computer?.pin === pin) &&
            !entries.some(r=>r.id === first.id && r.state === "queued"));
        }
      },
    };
  };
}

export function stoppedOnPage(subjects, pin, rows) {
  // The link can release the last job's Computer once the asking chat has received its report.
  return subjects.every(subject => rows.some(row => row.id === subject.id && row.targetPin === pin &&
    row.phase === "stopped" && row.since > subject.since && row.stopAsked === false));
}

function stopScene({local:[owner],remote:[remote],watch,hit,gate}) {
  const pin = remote.split("/")[0], parent = "composer";
  return {
    workPages:true, jobHome:"Studio",
    steps:["await " + gate("due-lavori"), watch("madre"), "press tip:hd-activity", watch("aperti"), watch("offline"),
      hit("ferma-tutte"), watch("richiesto"), watch("confermato")],
    async observe(ctx) {
      const list = async () => (await ctx.here({method:"delegation.list",conversationId:owner})).rows;
      try {
        await waitForPeer(ctx,ctx.here,owner,"Studio");
        for (const marker of ["rosso","verde"]) {
          await ctx.startTurn(ctx.here,owner,"affida «Studio» lavora 240 marcatore " + marker);
          await ctx.until(()=>ctx.idle(ctx.here,owner),"la richiedente termina il turno " + marker);
        }
        const jobs = await ctx.until(async () => {
          const rows = await list();
          return rows.length === 2 && rows.every(r=>r.phase === "working" && r.targetPin === pin && r.stopSubject) && rows;
        }, "i due affidamenti del core richiedente");
        const subjects = jobs.map(r=>({id:r.delegationId,since:r.since,phase:r.phase}));
        const read = (label,test,prepare) => workSample(ctx,label,owner,[[parent,[owner]]],test,prepare);
        const original = page => subjects.every(s=>page.delegations.some(r=>r.id === s.id && r.targetPin === pin && r.since === s.since && r.phase === s.phase));
        ctx.touch(ctx.gate("due-lavori"));
        await read("madre",(_p,s)=>s.t4.register?.owner === owner && subjects.every(j=>s.t4.register?.delegations?.includes(j.id)));
        await read("aperti",p=>original(p[parent]) && point(p[parent].stopAll?.point),()=>ctx.studioRoad.cut());
        await read("offline",p=>original(p[parent]) && p[parent].delegations.every(r=>r.reach === "unreachable") &&
          p[parent].stopAll?.targets.includes(pin) && point(p[parent].stopAll.point),
          (p,s)=>aimWorkPage(ctx,"ferma-tutte",s,parent,p[parent].stopAll.point));
        await read("richiesto",p=>original(p[parent]) && p[parent].delegations.every(r=>r.stopAsked && r.reach === "unreachable"), async ()=>{
          const saved = await list();
          ctx.verify("il core richiedente conserva le due richieste di arresto mentre il Computer è assente",
            saved.length === 2 && saved.every(r=>positive(r.stopAskedAt) && subjects.some(s=>s.id === r.delegationId && s.since === r.since)));
          ctx.studioRoad.open();
        });
        await read("confermato",p=>stoppedOnPage(subjects,pin,p[parent].delegations));
        const delivered = await ctx.until(async ()=>{
          const rows = await list();
          return rows.length === subjects.length && rows.every(row => row.targetPin === pin &&
            row.phase === "stopped" && row.stopAskedAt === undefined && row.delivered) && rows;
        }, "i due arresti sono confermati dal proprietario");
        ctx.verify("i due arresti confermati conservano ciascuno il suo affidamento",
          subjects.every(s=>delivered.filter(r=>r.delegationId === s.id && r.since > s.since).length === 1));
      } finally {
        ctx.studioRoad.open();
        // Only this scene's freshly created asker owns these jobs. Also end them if a watch failed.
        for (const r of await list()) {
          if (r.stopSubject && !r.stopAskedAt) await ctx.here({method:"delegation.stop",conversationId:owner,subject:r.stopSubject});
        }
      }
    },
  };
}

export async function runWorkPageScenes(scene) {
  await scene("t4-lavoro-fasce",1,bandScene(false));
  await scene("t4-lavoro-inverso",1,bandScene(true));
  await scene("t4-lavoro-arresto",1,stopScene);
  await scene("t4-riferimenti-coda",1,referenceScene(false));
  await scene("t4-riferimenti-messaggio",1,referenceScene(true));
}
