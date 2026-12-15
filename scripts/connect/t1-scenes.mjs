// Window gestures shared with the two-Computer round. The shell and the helper
// independently name the visible document before a point is handed to the window.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { hasLetters, keys, raw, row, sameDraft, sameReading } from "./p3-scenes.mjs";

// A paired chat's panel has a local chat's controls (panel/controls.rs `controls`): folded, its
// header's tabs' box opens it (`open`); open, Subagenti is the second row of its strip's "+"
// (remote_tab/panel.rs `open_remote_chooser`: Media, Subagenti, then the browser tabs), the close is
// the "×" of the tab in front, the summary's switch is at the strip's end at full window only.
const agents = ["press tip:panel-add", "wait 400", "c3-choose 1"].join("; ");
export const t1Controls = Object.freeze({
  open: "press tip:panel-open", agents, openAgents: ["press tip:panel-open", "wait 500", agents].join("; "),
  pin: "press tip:hd-activity", summary: "press tip:tools-env",
  close: "press tip:tab-close", fold: "press tip:media-fold", mode: "press tip:media-view"
});
export const t1SelectTab = name => "press-now panel.tab:" + name;
export const t1Hover = (scene, label) => "p3-hover " + scene + "-" + label;

export async function t1PageSample(ctx, label, front, accept, prepare) {
  const tag = ctx.name + "-" + label;
  const result = await ctx.until(() => {
    const shell = ctx.observed.get("shell",tag);
    if (!shell?.panel || shell.front !== front || shell.pending || shell.open) return;
    const panel = shell.panel;
    const numbered = (kind,name) => {
      const line = ctx.observed.get(kind,tag);
      return line && name && line.page === name + "#" + panel.pages[name]?.wire ? line : undefined;
    };
    const sample = {shell, panel, composer:numbered("page",shell.page), card:numbered("composer-t1",shell.page),
      agents:numbered("agents-t1",panel.selected), activity:numbered("activity-t1",panel.popover)};
    return accept(sample) && sample;
  },tag);
  if (prepare) prepare(result);
  ctx.touch(join(ctx.data,"p3-seen-" + tag + ".json"));
  return result;
}

export function t1PageAim(ctx,label,sample,kind,point,band) {
  const {shell,panel,composer} = sample;
  if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) throw new Error("Controllo non disegnato per " + label);
  const page = kind === "composer" ? shell.page : kind === "activity" ? panel.popover : panel.selected;
  const fact = panel.pages[page];
  if (!fact?.life || !fact.wire || (kind === "composer" && (!band || !composer?.bands?.some(b => b.chat === band)))) {
    throw new Error("Documento o banda assente per " + label);
  }
  writeFileSync(join(ctx.data,"p3-hit-" + ctx.name + "-" + label + ".json"),JSON.stringify({
    t1:true,front:shell.front,page,generation:fact.life,exposure:panel.exposure,band,bandGeneration:composer?.bandGeneration,button:point,
  }));
}

const bandOf = (sample,id) => sample.composer?.bands?.find(b => b.chat === id);
const jobOf = (sample,id) => sample.agents?.rows?.find(r=>r.id === id);
const openJob = row => row?.ask ?? row?.open;
const cardOf = (page,id) => page?.cards.find(c=>c.chat === id);

export async function runT1Scenes({scene}) {
  const ctl = t1Controls;
  await scene("t1-figlia",1,({local:[local],remote:[mother],watch,hit,read}) => ({
    work:true, jobs:[mother], shortHistory:true,
    steps:[watch("catalogo"),row(mother),watch("madre"),keys("m",18),watch("bozza"),ctl.openAgents,watch("elenco"),
      "wheel 610 370 0 20000","wait 500","wheel 610 370 0 -64","wait 350",read("prima"),
      hit("chiede"),watch("due-bande"),hit("consenti"),watch("risposta"),hit("campo-figlia"),keys("f",8),
      watch("scritto"),hit("campo-madre"),keys("n",1),watch("madre-corrente"),read("dopo"),
      ctl.close,watch("chiusa")],
    async observe(ctx) {
      const owner = raw(mother);
      const tree = () => ctx.there({method:"orchestra.chats",conversationId:owner});
      const rows = (await tree()).chats;
      const waiting = rows.find(r=>r.key === "chiede").id;
      const working = rows.find(r=>r.key === "lavora").id;
      const workspace = JSON.stringify(await ctx.there({method:"workspace.get"}));
      ctx.allowStudioGesture(waiting);
      await ctx.sample("catalogo",local,false,{shellOnly:true,shellAccept:s=>s.rows.includes(mother)});
      const see = (name,predicate,prepare) => t1PageSample(ctx,name,mother,predicate,prepare);
      await see("madre",s=>bandOf(s,owner)?.fieldPoint && s.composer.focused);
      const saved = await see("bozza",s=>bandOf(s,owner)?.length === 18 && hasLetters(bandOf(s,owner),"m"));
      await see("elenco",s=>openJob(jobOf(s,waiting)) && jobOf(s,working)?.nature === "chat",
        s=>t1PageAim(ctx,"chiede",s,"agents",openJob(jobOf(s,waiting))));
      await see("due-bande",s=>s.panel.mainReader?.chat === owner && s.panel.sideReader?.chat === waiting &&
        s.panel.sideReader.serial !== s.panel.mainReader.serial && s.panel.boxes.some(box=>box.front.endsWith("/chat/"+waiting)) &&
        s.panel.boxes.some(box=>box.front===mother) && s.composer?.bands.length === 2 &&
        bandOf(s,waiting)?.keys && bandOf(s,waiting).button && sameDraft(bandOf(s,owner),bandOf(saved,owner)),
        s=>t1PageAim(ctx,"consenti",s,"composer",bandOf(s,waiting).button,waiting));
      ctx.verify("madre e figlia hanno lettori distinti, due bande dello stesso documento e la bozza della madre",true);
      await see("risposta",s=>bandOf(s,waiting)?.fieldPoint && !bandOf(s,waiting).button,
        s=>t1PageAim(ctx,"campo-figlia",s,"composer",bandOf(s,waiting).fieldPoint,waiting));
      await ctx.until(async()=>!(await ctx.pending(ctx.there,mother.split("/chat/")[0]+"/chat/"+waiting)).length,"risposta ricevuta da Studio");
      ctx.verify("il permesso della figlia si chiude su Studio e l’altra chat lavora",(await tree()).chats.some(r=>r.id===working && r.state==="running"));
      const childDraft = await see("scritto",s=>bandOf(s,waiting)?.length === 8 && hasLetters(bandOf(s,waiting),"f") && bandOf(s,owner)?.fieldPoint &&
        sameDraft(bandOf(saved,owner),bandOf(s,owner)),s=>t1PageAim(ctx,"campo-madre",s,"composer",bandOf(s,owner).fieldPoint,owner));
      await see("madre-corrente",s=>bandOf(s,owner)?.keys && bandOf(s,owner).length === bandOf(saved,owner).length+1 &&
        sameDraft(bandOf(childDraft,waiting),bandOf(s,waiting)));
      ctx.verify("il clic sulla banda della madre le restituisce subito le lettere e conserva la bozza della figlia",true);
      const before=await ctx.reading("prima",mother), after=await ctx.reading("dopo",mother);
      ctx.verify("la madre resta nello stesso blocco alla stessa altezza mentre rispondo alla figlia",sameReading(before,after));
      await see("chiusa",s=>s.panel.child===null && !s.panel.sideReader && s.composer?.bands.length===1);
      ctx.verify("chiusa la scheda, la madre rimane e il workspace di Studio conserva contenuto e revisione",JSON.stringify(await ctx.there({method:"workspace.get"}))===workspace);
    },
  }));

  await scene("t1-riepilogo",1,({local:[local],remote:[mother],watch,hit})=>({
    work:true,jobs:[mother],steps:[watch("catalogo"),row(mother),watch("madre"),ctl.pin,watch("fissato"),hit("orchestra-fissata"),watch("lavori-fissati"),hit("subagenti"),
      watch("elenco"),ctl.mode,"wait 600",ctl.summary,watch("popover"),hit("orchestra-popup"),watch("lavori-popup"),hit("dal-popover"),watch("riaperto"),hit("corsia"),
      watch("dettaglio"),hit("indietro"),watch("lista"),t1Hover("t1-riepilogo","riga"),watch("sorvolata"),hit("ferma"),watch("fermato"),ctl.fold,watch("ritorno")],
    async observe(ctx) {
      const owner=raw(mother);
      const rows=()=>ctx.there({method:"orchestra.chats",conversationId:owner}).then(r=>r.chats);
      const jobs=await rows(), worker=jobs.find(r=>r.key==="lavora").id, asker=jobs.find(r=>r.key==="chiede").id;
      const baseline=JSON.stringify(await ctx.there({method:"workspace.get"}));
      const see=(n,p,a)=>t1PageSample(ctx,n,mother,p,a);
      await ctx.sample("catalogo",local,false,{shellOnly:true,shellAccept:s=>s.rows.includes(mother)});
      await see("madre",s=>s.composer?.bands.some(b=>b.chat===owner));
      const jobsShown = card => card?.orchestra?.open && card.working.includes(worker) && card.waiting.includes(asker) && card.subagents?.running > 0 && card.subagents.point;
      await see("fissato",s=>s.panel.pinned && cardOf(s.card,owner)?.orchestra?.point, s=>{
        const tree=cardOf(s.card,owner).orchestra;
        if (!tree.open) t1PageAim(ctx,"orchestra-fissata",s,"composer",tree.point,owner);
      });
      await see("lavori-fissati",s=>jobsShown(cardOf(s.card,owner)),
        s=>t1PageAim(ctx,"subagenti",s,"composer",cardOf(s.card,owner).subagents.point,owner));
      ctx.verify("il Riepilogo fissato nomina la figlia al lavoro e quella che aspetta, insieme ai subagenti della madre",true);
      const group=await see("elenco",s=>jobOf(s,worker)?.open && openJob(jobOf(s,asker)) && s.agents.rows.some(r=>r.nature==="subagent" && r.open));
      const agent=group.agents.rows.find(r=>r.nature==="subagent" && r.open).id;
      ctx.verify("la stessa lista distingue le chat di Orchestra dai subagenti del provider",jobOf(group,asker).nature==="chat" && jobOf(group,agent).nature==="subagent");
      await see("popover",s=>cardOf(s.activity,owner)?.orchestra?.point, s=>{
        const tree=cardOf(s.activity,owner).orchestra;
        if (!tree.open) t1PageAim(ctx,"orchestra-popup",s,"activity",tree.point);
      });
      await see("lavori-popup",s=>jobsShown(cardOf(s.activity,owner)),
        s=>t1PageAim(ctx,"dal-popover",s,"activity",cardOf(s.activity,owner).subagents.point));
      ctx.verify("il popover nomina gli stessi lavori e il suo Subagenti porta alla scheda della madre",true);
      await see("riaperto",s=>!s.panel.popover && jobOf(s,agent)?.open,
        s=>t1PageAim(ctx,"corsia",s,"agents",jobOf(s,agent).open));
      await see("dettaglio",s=>s.agents?.lane?.id===agent && s.agents.lane.back,
        s=>t1PageAim(ctx,"indietro",s,"agents",s.agents.lane.back));
      await see("lista",s=>!s.agents?.lane && jobOf(s,worker)?.open,
        s=>t1PageAim(ctx,"riga",s,"agents",jobOf(s,worker).open));
      await see("sorvolata",s=>jobOf(s,worker)?.stop,
        s=>t1PageAim(ctx,"ferma",s,"agents",jobOf(s,worker).stop));
      await see("fermato",s=>!jobOf(s,worker)?.stop && openJob(jobOf(s,asker)));
      const current=await rows();
      ctx.verify("Ferma raggiunge solo la chat scelta sul mini",current.some(r=>r.id===worker && !r.stop) && current.some(r=>r.id===asker && r.stop));
      await see("ritorno",s=>!s.panel.shown && s.panel.pinned && cardOf(s.card,owner));
      ctx.verify("dopo il popover e la corsia il Riepilogo resta fissato solo in questa finestra",JSON.stringify(await ctx.there({method:"workspace.get"}))===baseline);
    },
  }));

  await scene("t1-pressione", 1, ({local:[local],remote:[mother],watch,hit}) => ({
    work:true, jobs:[mother], tabActions:true,
    steps:[watch("catalogo"),row(mother),watch("madre"),ctl.openAgents,watch("elenco-b"),hit("apri-b"),watch("b"),
      ctl.agents,watch("elenco-a"),hit("apri-a"),watch("a"),"p3-down t1-pressione-consenti-a",watch("premuta"),
      watch("aggiornata"),"t1-ax t1-pressione-scheda-b",watch("b-davanti"),"p3-up t1-pressione-rilascio-b",
      watch("rilasciata"),"t1-ax t1-pressione-scheda-a",watch("a-ancora")],
    async observe(ctx) {
      const owner = raw(mother);
      const children = async () => (await ctx.there({method:"orchestra.chats",conversationId:owner})).chats;
      const rows = await children();
      const a = rows.find(r=>r.key === "chiede").id, b = rows.find(r=>r.key === "lavora").id;
      ctx.allowStudioGesture(a);
      ctx.allowStudioGesture(b);
      const see = (name,predicate,prepare) => t1PageSample(ctx,name,mother,predicate,prepare);
      function choose(sample,label,child) {
        const tab = Object.keys(sample.panel.tabActions).find(name=>name.endsWith("/chat/" + child));
        if (!tab) throw new Error("Scheda della figlia assente: " + label);
        writeFileSync(join(ctx.data,"p3-hit-" + ctx.name + "-" + label + ".json"),JSON.stringify({ax:sample.panel.tabActions[tab]}));
      }
      await ctx.sample("catalogo",local,false,{shellOnly:true,shellAccept:s=>s.rows.includes(mother)});
      await see("madre",s=>bandOf(s,owner)?.fieldPoint);
      await see("elenco-b",s=>jobOf(s,b)?.open,s=>t1PageAim(ctx,"apri-b",s,"agents",jobOf(s,b).open));
      const firstB = await see("b",s=>s.panel.child===b && bandOf(s,b)?.keys && bandOf(s,b).fieldPoint);
      await see("elenco-a",s=>openJob(jobOf(s,a)),s=>t1PageAim(ctx,"apri-a",s,"agents",openJob(jobOf(s,a))));
      const firstA = await see("a",s=>s.panel.child===a && bandOf(s,a)?.keys && bandOf(s,a).button,
        s=>t1PageAim(ctx,"consenti-a",s,"composer",bandOf(s,a).button,a));
      const atDown = bandOf(firstA,a);
      await see("premuta",s=>bandOf(s,a)?.press.down === atDown.press.down+1 && bandOf(s,a).press.up === atDown.press.up);
      const result = await ctx.there({method:"executions.list",conversationId:owner});
      const jobs = Array.isArray(result) ? result : result.executions;
      const agent = jobs.find(e=>e.kind === "agent" && !e.chat && e.status === "running");
      const activation = agent?.activations?.at(-1)?.id;
      if (!activation) throw new Error("Manca l’attivazione del subagente al lavoro");
      await ctx.there({method:"execution.stop",conversationId:owner,executionId:agent.id,subject:{kind:"agent",activationId:activation}});
      await see("aggiornata",s=>s.panel.mainReader?.jobs[agent.id] === "stopped" && bandOf(s,a)?.button,
        s=>choose(s,"scheda-b",b));
      const next = await see("b-davanti",s=>s.panel.child===b && bandOf(s,b)?.keys && bandOf(s,b).fieldPoint &&
        s.composer.bandGeneration > firstA.composer.bandGeneration,s=>t1PageAim(ctx,"rilascio-b",s,"composer",bandOf(s,b).fieldPoint,b));
      const after = await see("rilasciata",s=>s.panel.child===b && bandOf(s,b)?.keys,s=>choose(s,"scheda-a",a));
      const last = await see("a-ancora",s=>s.panel.child===a && bandOf(s,a)?.keys && bandOf(s,a).button);
      const receivedB = bandOf(after,b), beforeB = bandOf(firstB,b);
      ctx.verify("tra la pressione su A e il rilascio su B il lettore riceve l’aggiornamento e la banda cambia visita",
        firstB.panel.mainReader.serial === next.panel.mainReader.serial && next.composer.bandGeneration < last.composer.bandGeneration);
      ctx.verify("il rilascio nato su A lascia invariati pressioni, clic e bozza di B",
        receivedB.clicks === beforeB.clicks && receivedB.press.down === beforeB.press.down &&
        receivedB.press.up === beforeB.press.up && sameDraft(receivedB,beforeB));
      const now = await children();
      ctx.verify("A aspetta ancora lo stesso permesso sul mini e B continua il lavoro",
        bandOf(last,a).clicks === atDown.clicks && now.some(r=>r.id===a && r.state==="approval") && now.some(r=>r.id===b && r.state==="running"));
    },
  }));
}
