import { keys, raw, row, sameDraft } from "./p3-scenes.mjs";

const state = (frame, front) => frame.continuity.computers.find(c => c.pin === front.split("/")[0]);
const pair = (frame, front) => state(frame, front)?.marks[raw(front)];
const owner = async (ctx, front) => (await ctx.there({ method:"bootstrap" })).conversations.find(c => c.id === raw(front));
const archive = (ctx, front, archived) => ctx.there({method:"sidebar.apply", ops:[{type:"chat.archive", id:raw(front), archived}]});
const menu = front => "c3-context chat:" + front;
const choose = n => "c3-choose " + n;
const shell = (ctx, label, front, accept) => ctx.sample(label, front, false, {shellOnly:true, shellAccept:accept});
const after = (gate, label) => "await " + gate(label);

export async function runContinuityScenes({scene}) {
  await scene("c3-letta", 1, ({local:[l], remote:[s], watch, gate}) => ({
    images:[s],
    steps:[watch("prima"), menu(s), watch("menu"), after(gate,"trattieni"), choose(2), watch("viaggia"), watch("tardiva"), row(s), watch("letta")],
    async observe(ctx) {
      const before = await shell(ctx,"prima",l,p => p.rows.includes(s) && pair(p,s)?.[0] > pair(p,s)?.[1]);
      const [one] = pair(before.shell,s);
      await shell(ctx,"menu",l,p => p.continuity.menu === "chat:" + s);
      ctx.studioRoad.holdIncoming();
      try {
        ctx.touch(ctx.gate("trattieni"));
        await shell(ctx,"viaggia",l,p => p.continuity.pending === 1);
        await ctx.startTurn(ctx.there,raw(s),"seconda risposta");
        await ctx.until(async () => (await owner(ctx,s)).outcome > one,"secondo esito su Studio");
      } finally { ctx.studioRoad.resumeIncoming(); }
      const late = await shell(ctx,"tardiva",l,p => pair(p,s)?.[0] > one && pair(p,s)[1] === one);
      ctx.verify("il gesto preso dal primo menu lascia da leggere la seconda risposta",pair(late.shell,s)[0] > pair(late.shell,s)[1]);
      const read = await shell(ctx,"letta",s,p => pair(p,s)?.[0] > one && pair(p,s)[0] === pair(p,s)[1]);
      const there = await owner(ctx,s);
      ctx.verify("la visita sul Portatile segna lo stesso esito su Studio",there.outcome === there.seen && there.seen === pair(read.shell,s)[1]);
    },
  }));

  await scene("c3-menu", 1, ({local:[l], remote:[s], watch}) => ({
    images:[s],
    steps:[watch("riga"), row(s), watch("chat"), menu(s), watch("menu"), choose(0), watch("fissa"), menu(s), "wait 250", choose(1), watch("archivia"),
      "press archived:" + s, "wait 250", choose(0), watch("rifiutata"), "press archived:" + s, "wait 250", choose(1), watch("ripristina"),
      menu(s), "wait 250", choose(2), watch("non-letta"), row(s), watch("riletta")],
    async observe(ctx) {
      await shell(ctx,"riga",l,p => p.rows.includes(s));
      await ctx.sample("chat",s,false,{focus:true,shellAccept:p => p.continuity.stable && p.rows.includes(s) && pair(p,s)?.[0] > 0 && pair(p,s)[0] === pair(p,s)[1]});
      await shell(ctx,"menu",s,p => p.continuity.menu === "chat:" + s);
      await shell(ctx,"fissa",s,p => state(p,s).pinned.includes(raw(s)));
      await shell(ctx,"archivia",s,p => state(p,s).archived.includes(raw(s)) && !p.rows.includes(s));
      const refusal = await shell(ctx,"rifiutata",s,p => !!p.continuity.notice);
      ctx.verify("Fissa su una chat archiviata spiega il rifiuto",/archivi|ripristin/i.test(refusal.shell.continuity.notice));
      await shell(ctx,"ripristina",s,p => p.rows.includes(s) && !state(p,s).archived.includes(raw(s)) && !p.continuity.notice);
      await shell(ctx,"non-letta",s,p => pair(p,s)?.[0] > pair(p,s)?.[1]);
      await shell(ctx,"riletta",s,p => pair(p,s)?.[0] === pair(p,s)?.[1] && pair(p,s)?.[0] > 0);
      const {outcome, seen} = await owner(ctx,s);
      ctx.verify("premere di nuovo la riga davanti legge anche su Studio",outcome > 0 && seen === outcome);
      const {sidebar} = await ctx.there({method:"sidebar.get"});
      ctx.verify("ripristinata anche su Studio e senza fissatura",![...sidebar.archived,...sidebar.pinned].includes(raw(s)));
    },
  }));

  await scene("c3-archiviata-mentre-scrivo", 1, ({local:[l], remote:[s], watch, gate}) => ({
    steps:[watch("riga"), row(s), watch("chat"), keys("z",14), watch("bozza"), after(gate,"archiviata"), watch("rimasta")],
    async observe(ctx) {
      await shell(ctx,"riga",l,p => p.rows.includes(s));
      await ctx.sample("chat",s,false,{focus:true});
      const before = await ctx.sample("bozza",s,false,{accept:p => p.length >= 14});
      try {
        await archive(ctx,s,true);
        ctx.touch(ctx.gate("archiviata"));
        const after = await ctx.sample("rimasta",s,false,{shellAccept:p => state(p,s).archived.includes(raw(s))
          && p.continuity.archivedHeader?.includes("Archiviata") && !p.rows.includes(s) && !p.continuity.order.includes(s)});
        ctx.verify("il fronte e la sua bozza restano mentre la chat esce dal giro",sameDraft(before.page,after.page));
      } finally { await archive(ctx,s,false); }
    },
  }));

  await scene("c3-risveglio", 1, ({local:[l], remote:[s], watch, gate}) => ({
    waiting:[s],
    steps:[watch("attesa"), after(gate,"risolta"), "c3-wake c3-risveglio-in-attesa", watch("fresca"), after(gate,"verifica-sessione"), watch("stessa")],
    async observe(ctx) {
      const before = await shell(ctx,"attesa",l,p => state(p,s)?.live && p.continuity.island.includes(s));
      const prior = state(before.shell,s).generation;
      const [ask] = await ctx.pending(ctx.there,s);
      const road = ctx.roadState();
      ctx.portatileRoad.holdIncoming();
      // Bound the whole hold even when the window misses its scheduled frame.
      const release = setTimeout(() => ctx.portatileRoad.resumeIncoming(), 900);
      try {
        await ctx.there({method:"approval.resolve", conversationId:raw(s),runId:ask.runId,id:ask.id,allow:false});
        ctx.touch(ctx.gate("risolta"));
        await shell(ctx,"in-attesa",l,p => !state(p,s)?.live && p.continuity.pending === 0);
      } finally { clearTimeout(release); ctx.portatileRoad.resumeIncoming(); }
      const fresh = await shell(ctx,"fresca",l,p => {
        const now = state(p,s);
        return now?.live && now.generation.start === prior.start && now.generation.n > prior.n && !p.continuity.island.includes(s);
      });
      await ctx.wait(3200); // Let the actual PING deadline expire before checking the transport.
      ctx.touch(ctx.gate("verifica-sessione"));
      const last = await shell(ctx,"stessa",l,p => state(p,s)?.live);
      const authenticated = state(before.shell,s).sessionSince;
      const after = ctx.roadState();
      // The broker sets access.since on authenticated session up; refreshing a directory preserves it.
      ctx.verify("lo stesso collegamento resta aperto dopo il PING",Number.isFinite(authenticated) &&
        state(last.shell,s).sessionSince === authenticated && road.open > 0 && after.open === road.open && after.opened === road.opened);
      ctx.verify("la nuova base toglie dall’isola la richiesta già risolta",fresh.shell.front === l && fresh.shell.continuity.pending === 0);
    },
  }));
}
