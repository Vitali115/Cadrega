// Each case starts with fresh synthetic chats and a fresh Portatile window. Only the window's
// own AppKit input changes the front, types text or presses a permission button.
import { closeSync, constants, copyFileSync, fstatSync, openSync, readFileSync, readSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { join } from "node:path";
import { readP3, summarizeP3 } from "./p3-measures.mjs";
import { portOwner } from "../shell/pill-cdp.mjs";

const content = log => readFileSync(log, "utf8");
const row = front => "press-now chat:" + front;
const chip = front => "press-now pano.space:" + front;
const thumbnail = front => "press-now pano.window:" + front + ":chat";
const keys = (letter, count) => "type 8 " + letter.repeat(count);
const raw = front => front.split("/").at(-1);
const extendDigest = (hash, value) => {
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  return hash >>> 0;
};
const digest = value => extendDigest(2166136261,value);
const hasLetters = (page, letter) => page.length > 0 && page.hash === digest(letter.repeat(page.length));
const sameDraft = (a, b) => a.length === b.length && a.hash === b.hash;
const sameReading = (a, b) => a && b && !a.pinned && !b.pinned && a.max_px > 0 &&
  a.block === b.block && Math.abs(a.offset_px - b.offset_px) <= 1;
const report = log => summarizeP3(readP3(content(log)));

export { digest, hasLetters, sameDraft, sameReading, observeWindow, row, thumbnail, keys, raw };

// The synthetic grid reads the serving core's thumbnail cache under the shield.
// Its original demo PNGs remain available when the viewer opens an image.
const sceneThumbnail = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABwQAAEDBQAAAAAAAAAAAAAAABEAEhMyYoGhsf/aAAgBAQAAPwAipsZmM9Ol/9k=", "base64");
export function seedSceneThumbnails(data, media) {
  for (const {id} of media) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error("ID di allegato sintetico non valido");
    writeFileSync(join(data, "attachments", id, "thumb.jpg"), sceneThumbnail);
  }
}

// Read only the newly appended bytes while measuring. Never rescan a growing log at each paint.
function observeWindow(log, onLine) {
  const fd = openSync(log, "r"), bytes = Buffer.alloc(64 * 1024);
  const decode = new StringDecoder("utf8"), last = new Map();
  let at = 0, partial = "";
  function sync() {
    const end = fstatSync(fd).size;
    while (at < end) {
      const size = readSync(fd, bytes, 0, Math.min(end-at,bytes.length), at);
      if (!size) break;
      at += size;
      const lines = (partial + decode.write(bytes.subarray(0,size))).split("\n");
      partial = lines.pop();
      for (const line of lines) {
        onLine?.(line);
        const match = /(?:p3\.(shell|page|read)|p4\.(page)|(t[13])\.page|(t4\.(?:bot|work)-page)) (?=\{)/.exec(line);
        if (!match) continue;
        try {
          const record = JSON.parse(line.slice(match.index + match[0].length));
          const kind = match[1] ?? match[4] ?? (match[3] ? record.kind + "-" + match[3] : "media");
          // One watch may draw two physical composers. A late answer on an old helper keeps its own key.
          const address = kind === "t4.work-page" ? kind + "/" + record.page : kind;
          last.set(address + "/" + record.label, record);
        } catch { /* The next watched sample still has its own full identity. */ }
      }
    }
  }
  return {
    sync,
    get(kind, label) {
      sync();
      return last.get(kind + "/" + label);
    },
    close() { closeSync(fd); },
  };
}

// Runs in the synthetic composer's document. Read a neutral point in the question
// and count the events the window actually sends. The shell performs every gesture.
function observeQuestion(chat) {
  const box = [...document.querySelectorAll("[data-composer-chat]")].find(el =>
    el.dataset.composerChat === chat && !el.inert && el.dataset.slot !== "none");
  const prompt = box?.querySelector(".question-card .question-prompt");
  const other = box?.querySelector(".question-card .question-other input");
  if (document.body.dataset.composerFront !== chat || !prompt || !other) return null;
  const r = prompt.getBoundingClientRect(), x = r.left + r.width/2, y = r.top + r.height/2;
  if (!r.width || !r.height || !prompt.contains(document.elementFromPoint(x,y))) return null;
  const counts = { clicks:0, tabs:0, letters:0, returns:0 };
  const listeners = new AbortController();
  const options = { capture:true, passive:true, signal:listeners.signal };
  prompt.addEventListener("click", e => { if (e.isTrusted) counts.clicks++; }, options);
  document.addEventListener("keydown", e => {
    if (!e.isTrusted || document.body.dataset.composerFront !== chat) return;
    if (e.key === "Tab") counts.tabs++;
    if (e.key === "Enter" && e.target === other) counts.returns++;
  }, options);
  other.addEventListener("input", e => {
    if (e.isTrusted && e.inputType === "insertText") counts.letters++;
  }, options);
  globalThis.__p3Question = { counts, finish:() => listeners.abort() };
  return [x,y];
}

export async function runP3Scenes({ want, a, b, coreB, pin, wait, start, quit, coreUp, rpcAt, flag, touch, check, checkFailure, measure, studioRoad, portatileRoad, roadState, allowStudioGesture, freePort, surfacePage, extraScenes, restartStudio, studioBrowserSession, acceptSceneJobs }) {
  let there = rpcAt(coreB);
  const boot = rpc => rpc({ method: "bootstrap" });
  const history = (rpc, id) => rpc({ method: "timeline.page", conversationId:id, scope:"root", limit:100, wholeRuns:true });
  const pending = async (rpc, front) => ((await boot(rpc)).approvals ?? []).filter(p => p.conversationId === raw(front));
  const idle = async (rpc, id) => {
    const chat = (await boot(rpc)).conversations.find(c => c.id === id);
    return !!chat && !chat.runId;
  };
  const countSent = async (rpc, id) => (await history(rpc,id)).items.filter(i => i.kind === "user").length +
    ((await boot(rpc)).outbox ?? []).filter(m => m.conversationId === id).length;
  const create = async (rpc, it, name) => (await rpc({ method:"conversation.create", title:name, provider:"demo", cwd:it.workspace })).id;
  async function until(read, name, ms = 60_000, interval = 125) {
    const end = Date.now() + ms;
    do {
      const value = await read();
      if (value) return value;
      await wait(interval);
    } while (Date.now() < end);
    throw new Error("P3, attesa scaduta: " + name);
  }

  async function scene(name, count, build) {
    if (!want(name)) return;
    const remote = [], local = [], owned = [];
    const startedRuns = new Map();
    async function startTurn(rpc, id, text) {
      const result = await rpc({method:"run.start", conversationId:id, text});
      if (!result.runId) throw new Error("Il turno di prova non è partito.");
      startedRuns.set(id, result.runId);
      return result;
    }
    async function cancel(rpc, id) {
      const runId = startedRuns.get(id);
      if (runId) await rpc({method:"run.cancel", conversationId:id, target:{kind:"run", runId}});
    }
    let here, observed, browserSession, jobSession, restoreWindow;
    let pairingMoved = false;
    const pairing = join(a.data,"connect","computers",pin + ".json");
    const parked = pairing + ".p3-held";
    function retirePairing() {
      if (existsSync(parked)) throw new Error("abbinamento sintetico già parcheggiato");
      renameSync(pairing,parked);
      pairingMoved=true;
    }
    function restorePairing() {
      if (existsSync(pairing)) throw new Error("un nuovo abbinamento sintetico occupa il nome al ripristino");
      renameSync(parked,pairing);
      pairingMoved=false;
    }
    function pairAgain() {
      // The broker identifies a new pairing by the file's inode and birth time.
      const fresh = parked + ".new";
      copyFileSync(parked,fresh,constants.COPYFILE_EXCL);
      renameSync(fresh,parked);
      restorePairing();
    }
    try {
      // Create local rows on this installation's real core before naming them in its input script.
      start(a);
      const firstCore = await coreUp(a);
      here = rpcAt(firstCore);
      for (let n = 0; n < count; n++) {
        local.push(await create(here, a, name + " Portatile " + (n+1)));
        const id = await create(there, b, name + " Studio " + (n+1));
        remote.push(pin + "/chat/" + id);
      }
      const go = flag(name + "-start");
      const gates = new Map();
      const gate = label => {
        if (!gates.has(label)) gates.set(label, flag(name + "-" + label));
        return gates.get(label);
      };
      const watch = label => "p3-watch " + name + "-" + label;
      const short = label => "p3-sample " + name + "-" + label;
      const read = label => "p3-read " + name + "-" + label;
      const hit = label => "p3-hit " + name + "-" + label;
      const action = build({local, remote, gate, watch, short, read, hit, hereWorkspace:a.workspace, studioWorkspace:b.workspace});
      if (action.liveBrowser) {
        browserSession = await studioBrowserSession();
        there = rpcAt(browserSession.core);
      }
      if (action.prepareProjects) await action.prepareProjects({here,there});
      // Finish the demo turn and populate the cache before launching the measured window.
      for (const front of action.images ?? []) {
        const [owner, rpc] = front.includes("/") ? [b, there] : [a, here];
        const id = raw(front);
        await startTurn(rpc,id,"images");
        owned.push([rpc,id]);
        const media = await until(async () => {
          if (!await idle(rpc,id)) return;
          const rows = await rpc({method:"media.list",conversationId:id});
          if (rows.length >= 2) return rows;
        }, "immagini diagnostiche " + front);
        seedSceneThumbnails(owner.data,media);
        owned.pop();
      }
      await quit(a);
      if (action.jobHome) {
        jobSession = await acceptSceneJobs(action.jobHome);
        there = rpcAt(jobSession.core);
      }
      restoreWindow = action.prepareWindow?.({data:a.data, pin});
      const steps = ["size 1440 900", "await " + go, ...action.steps, "await " + gate("done")];
      const env = { ...a.env, CADREGA_SHELL_CHECK:"1", CADREGA_CHECK_P3_SCENE:"1", CADREGA_CHECK_P3_MEASURE:"1" };
      if (action.traceReading || (name === "p3-giro" && process.env.CADREGA_LIST_LOG === "1")) {
        env.CADREGA_LIST_LOG = "1";
        env.CADREGA_PICTURE_LOG = "1";
      }
      if (action.work) env.CADREGA_CHECK_T1_PAGES = "1";
      if (action.browser) env.CADREGA_CHECK_T3_PAGES = "1";
      if (action.botPages) env.CADREGA_CHECK_T4_BOT_PAGES = "1";
      if (action.workPages) env.CADREGA_CHECK_T4_WORK_PAGES = "1";
      if (action.tabActions) env.CADREGA_SHELL_ACCESSIBILITY = "1";
      if (action.media) {
        env.CADREGA_CHECK_P4_MEDIA = "1";
        env.CADREGA_SHELL_ACCESSIBILITY = "1";
      }
      const port = action.questions?.length ? await freePort() : undefined;
      const { log, child } = start(a, ["--chat",action.initial ?? local[0],"--input",steps.join("; ")], {env,port});
      observed = observeWindow(log,action.onLine);
      let core = await coreUp(a, firstCore);
      here = rpcAt(core);
      const rpcOf = front => front.includes("/") ? there : here;
      for (const front of action.jobs ?? []) {
        const rpc=rpcOf(front), id=raw(front);
        if (action.shortHistory) {
          for (let i=0; i<12; i++) {
            await startTurn(rpc,id,i ? "stress 0 · lettura " + i : "stress 0\nPrima riga\nSeconda riga\nTerza riga\nQuarta riga".replaceAll("\n", "\\n"));
            await until(() => idle(rpc,id),"turno breve nella madre");
          }
        }
        await rpc({method:"orchestra.settings.patch",patch:{enabled:true}});
        await startTurn(rpc,id,"due lavori 240");
        owned.push([rpc,id]);
        await until(async () => {
          const {chats} = await rpc({method:"orchestra.chats",conversationId:id});
          return chats.some(row => row.key === "chiede" && row.state === "approval") &&
            chats.some(row => row.key === "lavora" && row.state === "running");
        },"i due lavori diagnostici sulla madre");
      }
      for (const front of action.running ?? []) {
        const rpc = rpcOf(front), id = raw(front);
        await startTurn(rpc,id,"stress 60");
        owned.push([rpc,id]);
      }
      for (const front of [...(action.waiting ?? []),...(action.questions ?? [])]) {
        const rpc = rpcOf(front), id = raw(front);
        await startTurn(rpc,id,action.questions?.includes(front) ? "question" : "approval");
        owned.push([rpc,id]);
        await until(async () => (await pending(rpc, front))[0], "permesso sintetico " + front);
      }
      await until(async () => {
        for (const front of action.running ?? []) {
          const rpc = rpcOf(front), id = raw(front);
          if (await idle(rpc,id) || (await history(rpc,id)).items.length < 16) return false;
        }
        return true;
      }, "due cronologie diagnostiche in crescita");
      // The shell and page independently name the same chat, helper and drawn control. For a
      // watched step shell keeps sampling until this process has seen the requested state.
      async function sample(label, front, open, { seen = true, drawn, button = false, focus = false, shellOnly = false, shellAccept = () => true, accept = () => true } = {}) {
        const tag = name + "-" + label;
        const result = await until(() => {
          const shell = observed.get("shell",tag);
          if (!shell || !(typeof front === "function" ? front(shell.front) : shell.front === front) || !shellAccept(shell) || shell.open !== open || (open && !shell.window) || (drawn && !drawn.every(f => shell.chips.includes(f)))) return;
          if (shellOnly) return {shell};
          const named = shell.front;
          if (shell.page !== (named.includes("/") ? "composer@" + pin : "composer")) return;
          const page = observed.get("page",tag);
          if (!page || page.chat !== raw(named) || page.page.split("#")[0] !== shell.page || !accept(page) || (focus && !(shell.focus && page.shown && page.focused)) || (button && !page.button)) return;
          return {shell,page};
        }, tag + " sulla chat " + front);
        if (seen) touch(join(a.data,"p3-seen-" + tag + ".json"));
        return result;
      }
      async function reading(label, front) {
        const tag = name + "-" + label;
        return until(() => {
          const r = observed.get("read",tag);
          return r?.front === front && r.position;
        },tag);
      }
      function aim(label, {shell, page}, point = page.button) {
        if (!point?.every(Number.isFinite)) throw new Error("pulsante assente: " + label);
        writeFileSync(join(a.data,"p3-hit-" + name + "-" + label + ".json"), JSON.stringify({
          front:shell.front, open:shell.open, page:shell.page, generation:shell.generation, button:point,
        }));
      }
      async function tabTo(label,front) {
        for (let index=0;index<32;index++) {
          const tag = name + "-" + label + "-" + index;
          const result = await until(() => {
            const page = observed.get("page",tag);
            return page?.chat === raw(front) && page.question && page;
          },tag,5000);
          writeFileSync(join(a.data,"p3-tab-" + tag + ".json"),result.question.focused ? "stop" : "next");
          if (result.question.focused) return index;
        }
        throw new Error("Tab non ha raggiunto Other");
      }
      const verify = (label, ok, detail) => check(name + ". " + label, ok, detail);
      const questionPage = async () => {
        await until(() => portOwner(port,child.pid).ours, "porta del composer di verifica");
        const page = await surfacePage(port,"composer");
        if (!page) throw new Error("pagina composer di verifica assente");
        return page;
      };
      touch(go);
      const restart = async () => { there = rpcAt(await restartStudio()); };
      // The Portatile's window closed as the person's quit does and opened again on the same data, its
      // new log followed from then on (c3-recovery-scenes.mjs: «riapro Cadrega»). Its core starts again.
      const restartWindow = async (more, initial = action.initial ?? local[0]) => {
        observed.close();
        await quit(a);
        const again = start(a, [...(initial === null ? [] : ["--chat",initial]),"--input",["size 1440 900", ...more, "await " + gate("done")].join("; ")], {env,port});
        observed = observeWindow(again.log,action.onLine);
        core = await coreUp(a, core);
        here = rpcAt(core);
        return { here, log:again.log, child:again.child, observed };
      };
      await action.observe({here, there, browserSession, rpcOf, sample, reading, aim, tabTo, questionPage, verify, log, child, measure, wait, roadState, allowStudioGesture, retirePairing, pairAgain, studioRoad, portatileRoad, gate, touch, pending, until, idle, startTurn, cancel, countSent, observed, name, data:a.data, restart, restartWindow});
    } catch (e) {
      check(name, false, e.message);
    } finally {
      studioRoad?.open();
      observed?.close();
      for (const [rpc,id] of owned) await cancel(rpc,id).catch(() => {});
      await quit(a);
      restoreWindow?.();
      if (pairingMoved) restorePairing();
      if (jobSession) {
        coreB = await jobSession.close();
        there = rpcAt(coreB);
      }
      if (browserSession) {
        coreB = await browserSession.close();
        there = rpcAt(coreB);
      }
    }
  }

  await scene("p3-giro", 1, ({local:[l], remote:[s], watch, read, gate, hit}) => {
    const permit = gate("permesso"), press = gate("pulsante");
    return {
      running:[l,s],
      steps:[
        row(l), keys("l",70), "wait 200", watch("bozza-l"), "wheel 610 370 0 360", "wait 300", read("lettura-l"),
        "double-command", "wait 850", watch("aperta-l"), "p3-browse " + s, watch("sfogliata-s"),
        thumbnail(s), keys("s",420), watch("bozza-s"),
        "await " + permit, watch("permesso"), "await " + press, hit("permesso"), watch("deciso"), "wheel 610 370 0 360", "wait 300", read("lettura-s"),
        "double-command", "wait 850", watch("aperta-s"), "p3-browse " + l, watch("sfogliata-l"),
        "key escape", "wait 850", watch("ritorno-l"), read("ritorno-l"),
        "double-command", "wait 850", "p3-browse " + s, thumbnail(s), "wait 850", watch("ritorno-s"), read("ritorno-s"),
      ],
      async observe({here, there, sample, reading, aim, verify, log, touch, pending, until, idle, startTurn, cancel}) {
        const first = await sample("bozza-l",l,false,{focus:true});
        const before = await reading("lettura-l",l);
        await sample("aperta-l",l,true,{drawn:[l,s],shellOnly:true});
        if (await idle(here,l) || await idle(there,raw(s))) throw new Error("i due run devono essere attivi all'apertura");
        await sample("sfogliata-s",s,true,{shellOnly:true});
        const second = await sample("bozza-s",s,false,{focus:true});
        verify("campo della chat scelta su ciascun Mac", hasLetters(first.page,"l") && hasLetters(second.page,"s"));
        // The long diagnostic turn and the permission are two turns of this SAME Studio chat.
        await cancel(there,raw(s));
        await until(() => idle(there,raw(s)),"fine del turno diagnostico di Studio");
        await startTurn(there,raw(s),"approval");
        const request = await until(async () => (await pending(there,s))[0],"richiesta di Studio");
        touch(permit);
        const card = await sample("permesso",s,false,{button:true});
        aim("permesso",card); touch(press);
        const decided = await sample("deciso",s,false,{accept:p => !p.button && p.clicks > card.page.clicks});
        const studioBefore = await reading("lettura-s",s);
        await until(async () => !(await pending(there,s)).some(a => a.id === request.id),"decisione sul core di Studio");
        verify("il clic decide un solo permesso su Studio", decided.page.clicks === card.page.clicks+1);
        await sample("aperta-s",s,true,{drawn:[s,l],shellOnly:true});
        await sample("sfogliata-l",l,true,{shellOnly:true});
        const back = await sample("ritorno-l",l,false,{focus:true});
        const after = await reading("ritorno-l",l);
        verify("ritorno al Portatile con bozza e posizione", sameDraft(first.page,back.page) && sameReading(before,after),JSON.stringify({before,after}));
        const last = await sample("ritorno-s",s,false,{focus:true});
        const studioAfter = await reading("ritorno-s",s);
        verify("ritorno a Studio con bozza e posizione", sameDraft(second.page,last.page) && sameReading(studioBefore,studioAfter),JSON.stringify({before:studioBefore,after:studioAfter}));
        const steps=readP3(content(log)).filter(r=>r.event==="wheel" && r.stage==="step" && r.data.vertical);
        verify("lo sfoglio di ritorno a Studio segue i chip disegnati prima del gesto",
          steps.length>=3 && steps.at(-1).data.next===s && steps.every(({data})=>
            JSON.stringify(data.before)===JSON.stringify(data.order)));
        const {choices,motions} = report(log);
        verify("due origini del doppio comando e campi qualificati", [l,s].every(f => motions.some(m => m.motion === "open" && m.from === f && m.status === "landed")) &&
          motions.some(m => m.motion === "cross" && m.to === s) && choices.some(c => c.to === s && c.status === "entered") && choices.every(c => !c.wrong.length));
      },
    };
  });

  for (const side of ["locale","studio"]) {
    await scene("p3-permesso-" + side, 1, ({local:[l], remote:[s], watch, gate, hit}) => {
      const front = side === "locale" ? l : s, other = front === l ? s : l;
      const mini = gate("primo"), home = gate("secondo");
      return {
        initial:front, waiting:[front,other],
        steps:[watch("iniziale"), "double-command", "wait 850", watch("mini"), "await " + mini,
          hit("mini"), "wait 850", watch("entrata"), "await " + home, hit("entrata"), "wait 300", watch("decisa")],
        async observe({rpcOf, sample, aim, verify, touch, pending, until}) {
          const rpc = rpcOf(front), otherRpc = rpcOf(other);
          const initial = await sample("iniziale",front,false,{button:true,accept:p => side !== "locale" || p.cardFocused});
          const [one] = await pending(rpc,front), [another] = await pending(otherRpc,other);
          if (!one || !another) throw new Error("manca una delle due richieste pendenti");
          const small = await sample("mini",front,true,{button:true});
          aim("mini",small); touch(mini);
          const entered = await sample("entrata",front,false,{button:true});
          if (side === "locale") {
            verify("la scheda locale ha il cursore prima del gesto e lo conserva dopo la scelta",
              initial.page.cardFocused && entered.page.cardFocused && !entered.page.focused);
          }
          verify("il clic sul pulsante proiettato entra nella chat e lascia aperto il permesso",
            entered.page.clicks === small.page.clicks && (await pending(rpc,front)).some(p => p.id === one.id));
          aim("entrata",entered); touch(home);
          const decided = await sample("decisa",front,false,{accept:p => !p.button && p.clicks > small.page.clicks});
          await until(async () => !(await pending(rpc,front)).some(p => p.id === one.id),"richiesta decisa");
          verify("il secondo clic decide una volta sulla chat entrata", decided.page.clicks === small.page.clicks+1 &&
            (await pending(otherRpc,other)).some(p => p.id === another.id));
        },
      };
    });
  }

  await scene("p3-rapido",2,({local:[l],remote:[s,t],watch,gate}) => ({
    running:[l,s,t],
    steps:[row(l),keys("l",70),watch("iniziale"),
      "p3-hold "+s,row(s),watch("radice"),"key enter","key cmd-enter",watch("ancora-radice"),
      "p3-hold "+pin+"/new",row(l),watch("rientro-l"),"double-command","wait 850",chip(s),
      "type 0 x",thumbnail(s),"key escape",keys("s",390),watch("studio"),
      row(l),watch("riga-l"),"key enter",watch("inviata-l"),keys("l",16),
      row(s),watch("riga-s"),"key cmd-enter",watch("inviata-s"),keys("s",16),
      "double-command","wait 850",thumbnail(s),watch("miniatura"),"key enter",watch("mini-invio"),
      row(l),keys("l",70),"wait 250",watch("finale-l"),
      row(s),keys("s",70),"wait 250",watch("finale-s"),"wait 500",watch("ferma"),"await "+gate("raffiche"),
      row(t),keys("t",64),watch("seconda-studio"),row(s),keys("s",12),row(t),keys("t",12),
      row(s),keys("s",12),row(l),keys("l",12),row(t),keys("t",64),watch("aba-t"),
      row(l),watch("aba-l"),row(s),watch("aba-s"),"wait 450",watch("aba-ferma")],
    async observe({here,there,sample,verify,log,touch,until}) {
      // Keep each input stopped at its watch while reading both cores. Delivery can move
      // a message from the outbox to the timeline. Compare their union, with multiplicity.
      async function deliveries(rpc, prefix) {
        const state = await boot(rpc);
        return Promise.all(state.conversations.map(async ({id}) => {
          const page = await history(rpc,id);
          const messages = page.items.filter(m => m.kind === "user").map(m => m.text);
          const queued = (state.outbox ?? []).filter(m => m.conversationId === id).map(m => m.text);
          return [prefix+id,[...messages,...queued].sort()];
        }));
      }
      async function onBoth() {
        const [a,b] = await Promise.all([deliveries(here,""),deliveries(there,pin+"/chat/")]);
        return Object.fromEntries([...a,...b].sort(([a],[b])=>a.localeCompare(b)));
      }
      const first = await sample("iniziale",l,false,{focus:true,seen:false,accept:p=>hasLetters(p,"l")});
      const expected = await onBoth();
      const unchanged = async () => JSON.stringify(await onBoth()) === JSON.stringify(expected);
      await sample("iniziale",l,false,{focus:true});
      const atRoot = {shellOnly:true,shellAccept:p=>p.pending===s && !p.focus};
      await sample("radice",l,false,atRoot);
      await sample("ancora-radice",l,false,{...atRoot,seen:false});
      verify("prima del passaggio, Invio e ⌘↵ alla radice lasciano intatte cronologie e code dei due core",await unchanged());
      await sample("ancora-radice",l,false,atRoot);
      const returned = await sample("rientro-l",l,false,{focus:true});
      verify("la bozza visibile sul Portatile è ancora quella di prima",sameDraft(first.page,returned.page));
      const initialS = await sample("studio",s,false,{focus:true,accept:p=>hasLetters(p,"s")});

      async function sent(before, after, front, letter, label) {
        const field = await sample(before,front,false,{focus:true,accept:p=>hasLetters(p,letter)});
        expected[front].push(letter.repeat(field.page.length));
        expected[front].sort();
        await sample(after,front,false,{focus:true,seen:false});
        await until(unchanged,label+" sulle due cronologie e nelle due code",10_000);
        verify(label,true,field.page.length+" caratteri del campo visibile");
        return sample(after,front,false,{focus:true,accept:p=>p.length===0});
      }
      const clearedL = await sent("riga-l","inviata-l",l,"l","Invio dopo la riga invia una volta la bozza di Portatile al suo core");
      await sent("riga-s","inviata-s",s,"s","⌘↵ dopo la riga invia una volta la bozza di Studio al suo core");
      const clearedS = await sent("miniatura","mini-invio",s,"s","Invio dopo la miniatura invia una volta la nuova bozza di Studio al suo core");
      const finalL = await sample("finale-l",l,false,{focus:true});
      const finalS = await sample("finale-s",s,false,{focus:true});
      const still = await sample("ferma",s,false);
      const result = report(log);
      verify("solo le lettere della chat visibile nei due campi, nessuna consegna tardiva",
        hasLetters(first.page,"l") && hasLetters(initialS.page,"s") && hasLetters(finalL.page,"l") && hasLetters(finalS.page,"s") &&
        finalL.page.length > clearedL.page.length && finalS.page.length > clearedS.page.length && sameDraft(finalS.page,still.page) &&
        result.choices.every(c => !c.wrong.length));
      verify("la miniatura provata ha scelto proprio la finestra Chat di Studio",
        result.choices.some(c => c.how==="window" && c.to===s));
      // Each of the final two choices has exactly 70 printable attempts and no other key.
      // Compare actual changes to the bursts and sampled drafts, including after a quiet interval.
      const bursts = result.choices.slice(-2);
      verify("le due raffiche entrano nei campi scelti entro i rispettivi tentativi", bursts.length === 2 &&
        bursts[0].to === l && bursts[1].to === s && bursts.every(c => c.attempts === 70 && c.inputs > 0 && c.inputs <= c.attempts && !c.wrong.length),
        JSON.stringify(bursts.map(({attempts,inputs,drops}) => ({attempts,inputs,drops}))));
      touch(gate("raffiche"));
      const tFirst=await sample("seconda-studio",t,false,{focus:true});
      const tLast=await sample("aba-t",t,false,{focus:true});
      const lLast=await sample("aba-l",l,false,{focus:true});
      const sLast=await sample("aba-s",s,false,{focus:true});
      const steady=await sample("aba-ferma",s,false,{focus:true});
      verify("Studio A → B → A → Portatile → B conserva tre bozze distinte e una sola chat per input",
        hasLetters(tFirst.page,"t") && hasLetters(tLast.page,"t") && tLast.page.length>tFirst.page.length &&
        hasLetters(lLast.page,"l") && hasLetters(sLast.page,"s") && sameDraft(sLast.page,steady.page) &&
        report(log).choices.every(c=>!c.wrong.length) && await unchanged());
    },
  }));

  // Same passage as p3-giro. Put the top of the viewport inside a short user message
  // whose ID is present on Studio's latest page both before leaving and after returning.
  await scene("p3-lettura-studio",1,({local:[l],remote:[s],watch,gate,read}) => {
    const id = raw(s);
    let laid = false;
    return {
      traceReading:true,
      onLine(line) {
        if (laid || !line.includes(" chat " + id + " rect ")) return;
        const size = / content ([\d.]+) view ([\d.]+) blocks (\d+)/.exec(line);
        if (size && Number(size[2]) > 0 && Number(size[1])-Number(size[2]) > 500 && Number(size[3]) >= 12) laid = true;
      },
      steps:["await "+gate("storia"),row(l),watch("locale"),"double-command","wait 850",watch("spazi"),
        "p3-browse "+s,thumbnail(s),"wait 850",watch("studio"),"await "+gate("lista"),
        "wheel 610 370 0 20000","wait 500",read("cima"),"await "+gate("cima"),
        "wheel 610 370 0 -64","wait 300",read("prima"),"await "+gate("ancora"),
        "double-command","wait 850",watch("aperta-s"),"p3-browse "+l,watch("sfogliata-l"),
        "key escape","wait 850",watch("ritorno-l"),"double-command","wait 850","p3-browse "+s,
        thumbnail(s),"wait 850",watch("ritorno-s"),read("dopo")],
      async observe(ctx) {
        const latest = () => ctx.there({method:"timeline.page",conversationId:id,scope:"root",limit:100,wholeRuns:true});
        const first = "stress 0\nPrima riga della lettura\nSeconda riga\nTerza riga\nQuarta riga";
        const owned = [];
        try {
          for (let i=0;i<12;i++) {
            await ctx.startTurn(ctx.there,id,i ? "stress 0 · lettura " + i : first);
            await ctx.until(()=>ctx.idle(ctx.there,id),"turno breve " + (i+1));
          }
          const page = await latest();
          const items = page.items.filter(it=>it.kind==="user");
          const anchor = items.find(it=>it.text===first)?.id;
          if (!anchor || items.length!==12 || page.before!=null) throw new Error("la prima pagina di Studio deve contenere tutti i dodici messaggi");
          for (const [rpc,chat] of [[ctx.here,l],[ctx.there,id]]) {
            await ctx.startTurn(rpc,chat,"agents 120");
            owned.push([rpc,chat]);
          }
          ctx.touch(gate("storia"));
          await ctx.sample("locale",l,false,{focus:true,shellAccept:p=>p.rows.includes(s)});
          await ctx.sample("spazi",l,true,{shellOnly:true,drawn:[l,s]});
          await ctx.sample("studio",s,false,{focus:true});
          await ctx.until(()=>{ctx.observed.sync(); return laid;}, "lista disegnata sul lettore di Studio");
          ctx.touch(gate("lista"));
          const top = await ctx.reading("cima",s);
          if (top.scroll_px!==0 || top.pinned) throw new Error("la rotella non ha raggiunto la cima libera di Studio: " + JSON.stringify(top));
          ctx.touch(gate("cima"));
          const before = await ctx.reading("prima",s);
          if (before.block!=="user:"+anchor || before.pinned || !before.live || before.offset_px<=0 || before.offset_px>=100 ||
              before.max_px-before.scroll_px<200) throw new Error("la partenza deve essere dentro il messaggio breve: " + JSON.stringify(before));
          ctx.touch(gate("ancora"));
          await ctx.sample("aperta-s",s,true,{shellOnly:true,drawn:[s,l]});
          await ctx.sample("sfogliata-l",l,true,{shellOnly:true});
          await ctx.sample("ritorno-l",l,false,{focus:true});
          await ctx.sample("ritorno-s",s,false,{focus:true});
          const after = await ctx.reading("dopo",s);
          const back = await latest();
          ctx.verify("il messaggio letto appartiene ancora alla pagina più recente di Studio",back.items.some(it=>it.id===anchor));
          ctx.verify("al ritorno il lettore di Studio resta libero nello stesso messaggio breve e allo stesso punto",
            after.live && sameReading(before,after),JSON.stringify({before,after}));
        } finally {
          for (const [rpc,chat] of owned) await ctx.cancel(rpc,chat).catch(()=>{});
        }
      },
    };
  });

  await scene("p3-ritiro",1,({local:[l],remote:[s],watch,gate}) => ({
    running:[l,s],
    steps:[row(l),keys("l",4),watch("prima"),"p3-hold " + s,row(s),watch("in-viaggio"),
      "await " + gate("ritira"),"p3-reconcile",watch("ritirata"),
      "p3-at 0","p3-at 1000","type 0 a",watch("uno"),"p3-at 3000","type 0 b",watch("tre"),
      "p3-at 6000","type 0 c",watch("sei")],
    async observe({sample,verify,retirePairing,gate,touch,there,countSent,log,until}) {
      const first=await sample("prima",l,false,{focus:true,accept:p => p.length > 0});
      await until(()=>content(log).includes("computer helper: «Studio» is ready"),"ammissione dell’helper di Studio");
      await sample("in-viaggio",l,false,{shellOnly:true,shellAccept:p => p.pending===s && p.listed.includes(pin)});
      const sent=await countSent(there,raw(s));
      retirePairing();touch(gate("ritira"));
      await sample("ritirata",l,false,{shellOnly:true,shellAccept:p => !p.listed.includes(pin) && p.pending===null});
      const prefix="l".repeat(first.page.length);
      for (const [label,text] of [["uno","a"],["tre","ab"],["sei","abc"]]) {
        const at=await sample(label,l,false,{focus:true,accept:p => p.hash===digest(prefix+text)});
        verify("bozza locale dopo il ritiro, " + label,at.page.length===prefix.length+text.length);
      }
      verify("Studio non riceve alcuna lettera dopo il ritiro",sent===await countSent(there,raw(s)) &&
        !readP3(content(log)).some(r => r.event==="input" && r.field===s));
    },
  }));

  await scene("p3-ritiro-avvio",2,({local:[l],remote:[s,next],watch,gate}) => {
    // The local helper has already greeted the shell when the local field has the cursor.
    // Keep its connection as the baseline until the first Studio child has disappeared.
    const starts = [], armed = new Set();
    let connected = 0, studioStarts = 0, ready = 0, violation = false, status79 = false;
    function onLine(line) {
      const spawn = /helper: started \(pid (\d+), start \d+\)/.exec(line);
      if (spawn) starts.push(Number(spawn[1]));
      const ack = /shield\.armed helper pid (\d+)/.exec(line);
      if (ack) armed.add(Number(ack[1]));
      if (/helper: start \d+ connected/.test(line)) connected++;
      if (line.includes("computer helper: «Studio» starts (")) studioStarts++;
      if (line.includes("computer helper: «Studio» is ready")) ready++;
      if (line.includes("shield violation")) violation = true;
      if (/reserved shield status 79|helper: ended \(exit status: 79\)/.test(line)) status79 = true;
    }
    function alive(pid) {
      try { process.kill(pid,0); return true; }
      catch (error) { if (error.code === "ESRCH") return false; throw error; }
    }
    return {
      onLine,
      steps:[row(l),watch("campo-locale"),keys("l",4),watch("prima"),
        "await "+gate("avvia"),"p3-hold "+s,row(s),"await "+gate("ritira"),"p3-at 0","p3-reconcile",watch("ritirata"),
        "p3-at 1000","type 0 a",watch("uno"),"p3-at 3000","type 0 b",watch("tre"),"p3-at 6000","type 0 c",watch("sei"),
        "await "+gate("riabbina"),"p3-reconcile",watch("elencata"),row(next),watch("nuovo"),"type 0 z",watch("scritta")],
      async observe({sample,verify,observed,child,retirePairing,pairAgain,touch,until}) {
        const listed = (p,front) => p.listed.includes(pin) && p.rows.includes(front) && !p.blocked.includes(front);
        function healthy() {
          observed.sync();
          if (status79 || child.exitCode === 79) throw new Error("uscita riservata 79 durante il ritiro");
          checkFailure.throwIfAborted();
          if (violation || child.exitCode !== null || child.signalCode !== null) throw new Error("scudo o finestra terminati durante il ritiro");
        }
        function beforeAdmission() {
          healthy();
          if (connected !== 1 || ready || armed.has(starts[1])) throw new Error("Studio già ammesso: manca la prova del ritiro durante l’avvio");
          if (starts.length > 2 || studioStarts > 1) throw new Error("avvio aggiuntivo durante il ritiro");
        }
        await sample("campo-locale",l,false,{focus:true,shellAccept:p=>listed(p,s)});
        await sample("prima",l,false,{focus:true,accept:p=>p.length===4 && p.hash===digest("llll")});
        if (starts.length !== 1 || studioStarts || !armed.has(starts[0])) throw new Error("il solo helper atteso prima del gesto è quello del Portatile");
        beforeAdmission();
        touch(gate("avvia"));
        const first = await until(() => {
          beforeAdmission();
          if (studioStarts === 1 && starts.length === 2 && starts[1] !== starts[0] && alive(starts[1])) return starts[1];
        }, "primo processo di Studio vivo, prima del saluto", 20_000, 5);
        retirePairing();
        touch(gate("ritira"));
        await sample("ritirata",l,false,{shellOnly:true,shellAccept:p=>p.pending===null && !p.listed.includes(pin)});
        for (const [label,suffix] of [["uno","a"],["tre","ab"],["sei","abc"]]) {
          const draft = "llll" + suffix;
          await sample(label,l,false,{focus:true,shellAccept:p=>p.keyboard===p.page,accept:p=>p.length===draft.length && p.hash===digest(draft)});
          beforeAdmission();
          verify("bozza sul Portatile dopo il ritiro, " + label,true);
        }
        if (alive(first)) throw new Error("il processo di Studio ritirato durante l’avvio esiste ancora");
        verify("il primo processo di Studio è scomparso prima del saluto",true,"pid " + first);
        pairAgain();
        touch(gate("riabbina"));
        await sample("elencata",l,false,{focus:true,shellAccept:p=>listed(p,next)});
        await sample("nuovo",next,false,{focus:true,accept:p=>p.length===0});
        await sample("scritta",next,false,{focus:true,shellAccept:p=>p.keyboard===p.page,accept:p=>p.length===1 && p.hash===digest("z")});
        healthy();
        const second = starts[2];
        verify("il nuovo abbinamento dello stesso Studio avvia un altro helper e riceve z",
          starts.length===3 && studioStarts===2 && connected===2 && ready===1 && armed.has(second) && second!==first && alive(second),
          "pid " + first + " → " + second);
        verify("nessuna violazione dello scudo e nessuna uscita 79",true);
      },
    };
  });

  await scene("p3-domanda",1,({local:[l],watch,gate,hit}) => ({
    questions:[l],
    steps:[watch("aperta"),row(l),watch("scelta"),"await "+gate("scheda"),hit("scelta"),watch("toccata"),
      "p3-tab-to p3-domanda-other","type 12 risposta",watch("scritta"),"key enter",watch("decisa")],
    async observe({here,sample,aim,tabTo,questionPage,verify,gate,touch,pending,until,log}) {
      const hasQuestion = {accept:p => !!p.question && p.length === null};
      await sample("aperta",l,false,hasQuestion);
      const [request] = await pending(here,l);
      if (!request) throw new Error("domanda iniziale assente");
      const chosen = await sample("scelta",l,false,hasQuestion);
      const doc = await questionPage();
      try {
        const point = await until(() => doc.evaluate("(" + observeQuestion.toString() + ")(" + JSON.stringify(l) + ")"),
          "testo della domanda disegnato", 5_000);
        aim("scelta",chosen,point); touch(gate("scheda"));
        await sample("toccata",l,false,hasQuestion);
        verify("il clic sul testo della domanda la lascia aperta",
          (await doc.evaluate("globalThis.__p3Question.counts.clicks")) === 1 &&
          (await pending(here,l)).some(p => p.id === request.id));
        const tabs = await tabTo("other",l);
        const written = await sample("scritta",l,false,{accept:p => p.question?.focused && p.question.hash === digest("risposta")});
        await sample("decisa",l,false,{accept:p => !p.question && p.shown});
        const counts = await doc.evaluate("globalThis.__p3Question.counts");
        const records = readP3(content(log));
        const rowChoice = records.findIndex(r => r.event === "choice" && r.how === "sidebar" && r.to === l);
        verify("ogni Tab, lettera e Invio raggiunge la domanda senza un rifiuto",
          tabs > 0 && counts.tabs === tabs && counts.letters === "risposta".length &&
          written.page.question.length === counts.letters && counts.returns === 1 &&
          rowChoice >= 0 && !records.slice(rowChoice).some(r => r.event === "drop"),
          JSON.stringify({tabsSent:tabs,...counts}));
        await until(async () => !(await pending(here,l)).some(p => p.id === request.id),"risposta registrata");
        const received = await until(async () => JSON.stringify(await history(here,l)).includes("Chiaro — risposta"),
          "risposta ricevuta dal fornitore");
        verify("la risposta scritta da tastiera arriva alla domanda scelta",received);
      } finally {
        await doc.evaluate("globalThis.__p3Question?.finish()").catch(() => {});
        doc.close();
      }
    },
  }));

  await scene("p3-accento",1,({local:[l],remote:[s],watch}) => ({
    running:[l,s],
    steps:[row(l),keys("l",4),watch("locale"),
      "p3-option-e","p3-e","wait 100",watch("layout"),
      // First half in the old field, the second after selecting Studio cold; also
      // exercise the actual AppKit marked-text API independently of the user's layout.
      "p3-option-e",row(s),"p3-e","wait 2200",watch("studio"),
      "mark é",row(l),"wait 250",watch("prima-accentata"),"text à",watch("ritorno"),
      row(s),"wait 350",watch("studio-ferma"),"wait 500",watch("ferma")],
    async observe({sample,verify,log,measure}) {
      const first=(await sample("locale",l,false,{focus:true})).page;
      const control=(await sample("layout",l,false,{focus:true})).page;
      const prefix="l".repeat(first.length);
      const produced=control.hash===digest(prefix+"é");
      measure("P3 accento sul layout in uso " + JSON.stringify({produceEAcuta:produced,caratteri:control.length-first.length}));
      const remote=(await sample("studio",s,false,{focus:true})).page;
      const beforeAccent=(await sample("prima-accentata",l,false,{focus:true})).page;
      const local=(await sample("ritorno",l,false,{focus:true})).page;
      const second=(await sample("studio-ferma",s,false,{focus:true})).page;
      const still=(await sample("ferma",s,false)).page;
      if (produced) measure("P3 accento fisico durante la scelta " + JSON.stringify({
        studioPrimaDelTestoMarcato:remote.length, portatileDopoLaScelta:beforeAccent.length,
      }));
      verify("il testo marcato termina nella bozza di Studio e la nuova à entra solo su Portatile",
        second.hash===extendDigest(remote.hash,"é") && second.length===remote.length+1 &&
        local.hash===extendDigest(beforeAccent.hash,"à") && local.length===beforeAccent.length+1);
      verify("la composizione resta nel proprio campo e finisce senza consegna tardiva",
        sameDraft(second,still) && !readP3(content(log)).some(r => r.event==="input" && r.field!==r.front));
    },
  }));

  await scene("p3-pressione",1,({local:[l],watch,hit,gate}) => ({
    running:[l],
    steps:[row(l),keys("l",12),watch("campo"),"await " + gate("down"),"p3-down p3-pressione-campo",
      "double-command","wait 650",watch("mini"),"await " + gate("up"),"p3-up p3-pressione-mini",watch("alzata"),
      "key escape","wait 650",watch("rientro"),"move 600 650","move 840 700","wait 250",watch("ferma")],
    async observe({sample,aim,verify,gate,touch}) {
      const first=await sample("campo",l,false,{focus:true,accept:p => !!p.fieldPoint});
      aim("campo",first,first.page.fieldPoint);touch(gate("down"));
      const mini=await sample("mini",l,true,{accept:p => !!p.fieldPoint});
      aim("mini",mini,mini.page.fieldPoint);touch(gate("up"));
      const released=await sample("alzata",l,true);
      const back=await sample("rientro",l,false);
      const still=await sample("ferma",l,false);
      verify("la pagina riceve un solo rilascio per la pressione iniziata nel campo",
        released.page.press.down===first.page.press.down+1 && released.page.press.up===first.page.press.up+1);
      verify("il rilascio sopra la miniatura lascia aperta la Panoramica, la selezione resta ferma",
        released.shell.open && JSON.stringify(back.page.selection)===JSON.stringify(still.page.selection) &&
        sameDraft(back.page,first.page) && JSON.stringify(back.page.press)===JSON.stringify(still.page.press));
    },
  }));

  await scene("p3-catalogo",2,({local:[l],remote:[s,t],watch,gate}) => ({
    running:[l,s],
    steps:["double-command","wait 750",watch("prima"),"await " + gate("cambia"),watch("dopo")],
    async observe({there,sample,verify,cancel,idle,until,startTurn,touch,gate,allowStudioGesture}) {
      await sample("prima",l,true,{shellOnly:true,shellAccept:p => p.chips.includes(s) && p.rows.includes(s) && !p.chips.includes(t)});
      await cancel(there,raw(s));
      await until(() => idle(there,raw(s)),"Studio ha concluso la prima chat");
      const page = await there({method:"timeline.page",conversationId:raw(s),scope:"root",limit:1});
      allowStudioGesture(raw(s));
      await there({method:"conversation.read",conversationId:raw(s),through:page.state.outcome});
      await startTurn(there,raw(t),"stress 60");
      try {
        touch(gate("cambia"));
        const after=await sample("dopo",l,true,{shellOnly:true,shellAccept:p => p.rows.includes(t) && p.chips.includes(t) && !p.chips.includes(s)});
        verify("la nuova riga attiva entra nei chip a finestra ferma",after.shell.front===l && after.shell.chips.includes(l));
      } finally { await cancel(there,raw(t)).catch(() => {}); }
    },
  }));

  await scene("p3-piu-in-uscita",1,({local:[l],watch,short}) => ({
    running:[l],
    steps:["double-command","wait 650",watch("aperta"),"key escape",short("uscita"),"press-now pano-new","wait 650",watch("creata")],
    async observe({sample,verify}) {
      const initial=await sample("aperta",l,true,{shellOnly:true});
      const before=await sample("uscita",l,false,{seen:false,shellOnly:true});
      const made=await sample("creata",f => f.startsWith("new:"),false,{shellOnly:true});
      verify("il + ancora disegnato in chiusura crea una sola bozza e la porta davanti",
        before.shell.bar && made.shell.drafts.length===initial.shell.drafts.length+1 && made.shell.drafts.includes(made.shell.front));
    },
  }));

  await scene("p3-chiudi-offline",1,({local:[l],remote:[s],watch,gate}) => ({
    initial:s,running:[s],waiting:[l],
    steps:["size 800 800","double-command","wait 700",watch("studio"),"press-now pano-new","wait 650",watch("nuova"),
      "await " + gate("taglia"),watch("offline"),
      // The draft is the last 260 px chip. The buttons take the rightmost 96 px. Let
      // GPUI paint the chip's hover-only × before pressing that control at its drawn centre.
      "wheel 650 25 -2000 0","move 650 25","wait 160","press pano-close-front","wait 700",watch("vicina")],
    async observe({sample,verify,studioRoad,gate,touch}) {
      await sample("studio",s,true,{drawn:[l,s],shellOnly:true});
      const draft=await sample("nuova",f=>f.startsWith("new:"),true,{shellOnly:true});
      studioRoad.cut();touch(gate("taglia"));
      const offline=await sample("offline",draft.shell.front,true,{shellOnly:true,shellAccept:p=>p.chips.includes(s)&&p.blocked.includes(s)});
      const chips=offline.shell.chips, at=chips.indexOf(draft.shell.front);
      const blocked=new Set(offline.shell.blocked);
      verify("il vicino immediato della bozza è davvero uno spazio di Studio irraggiungibile",
        at>0 && blocked.has(chips[at-1]));
      const expected=[...chips.slice(0,at).reverse(),...chips.slice(at+1)].find(f=>!blocked.has(f)) ?? "new";
      const back=await sample("vicina",expected,true,{shellOnly:true});
      verify("× salta le chat di Studio ancora in cache e chiude la bozza visibile",
        offline.shell.rows.includes(s) && !back.shell.drafts.includes(draft.shell.front) && !back.shell.chips.includes(draft.shell.front));
    },
  }));

  await scene("p3-gesto",2,({local:[l,b],watch}) => ({
    waiting:[l,b],
    steps:[watch("iniziale"),"double-command","wait 850","p3-browse "+b,watch("prima"),thumbnail(b),"wait 700",
      "double-command","wait 850","p3-browse "+l,watch("seconda"),thumbnail(l),"wait 700",
      "double-command","wait 850",watch("ferma"),"p3-browse "+b,watch("con-watch")],
    async observe({sample,verify,log,measure}) {
      await sample("iniziale",l,false);
      try {
        await sample("prima",b,true,{shellOnly:true});
        await sample("seconda",l,true,{shellOnly:true});
        await sample("ferma",l,true,{shellOnly:true});
        await sample("con-watch",b,true,{shellOnly:true});
      } finally {
        const flow=readP3(content(log)).filter(r=>r.event==="wheel");
        measure("P3 sfoglio in finestra "+JSON.stringify(flow.map(({stage,data})=>({stage,data}))));
      }
      verify("tre sfogli locali, senza muovere il puntatore né scorrere fuori dalla Panoramica",
        report(log).motions.filter(m=>m.motion==="cross" && m.status==="landed").length>=3);
    },
  }));

  await scene("p3-misure",2,({local:[a,b],remote:[c,d],watch}) => ({
    // All measured choices have a free field. p3-permesso-locale covers a card with the cursor.
    running:[a,b,c,d],
    steps:[watch("pronta"),row(b),keys("b",120),row(c),keys("c",440),row(d),keys("d",120),
      row(a),keys("a",120),"double-command","wait 850",watch("aperta"),chip(c),"wait 850",
      thumbnail(c),keys("c",200),"double-command","wait 850",chip(a),"wait 850",
      "p3-browse "+c,"wait 850",thumbnail(c),"wait 700",watch("fine")],
    async observe({sample,verify,log,measure}) {
      await sample("pronta",a,false);
      await sample("aperta",a,true,{drawn:[a,c],shellOnly:true});
      await sample("fine",c,false,{focus:true});
      const r = report(log);
      for (const [route,from,to] of [["local-local",a,b],["local-computer-cold",b,c],["computer-computer",c,d],
        ["computer-local",d,a],["local-computer-warm",a,c]]) {
        const choice = r.choices.find(x => x.from === from && x.to === to && x.route === route);
        verify("prima lettera " + route, choice?.status === "entered" && choice.attempts > 0 && choice.first_input_ms >= 0,
          choice ? JSON.stringify({ms:choice.first_input_ms,attempts:choice.attempts,drops:choice.drops,inputs:choice.inputs,status:choice.status}) : "scelta non vista");
        if (choice) measure("P3 " + route + " " + JSON.stringify({ms:choice.first_input_ms,status:choice.status,attempts:choice.attempts,drops:choice.drops}));
      }
      for (const motion of ["open","cross","close"]) {
        const m = r.motions.find(x => x.motion === motion && x.status === "landed");
        verify("paint " + motion, m?.frames > 1 && m.gap_us && m.period_us && m.gap_over_period);
        if (m) measure("P3 " + motion + " " + JSON.stringify({frames:m.frames,first_move_us:m.first_move_us,
          gap_us:m.gap_us,period_us:m.period_us,gap_over_period:m.gap_over_period,missing_period:m.missing_period}));
      }
      const openStudio = r.motions.find(m => m.motion === "open" && m.from === c);
      const backStudio = r.motions.find(m => m.motion === "cross" && m.to === c && m.seq > openStudio?.seq);
      // The line's warm moves took 9–22 ms. A 200 ms ceiling leaves room for a busy
      // frame and catches a ready picture held until the shell's 300 ms timeout.
      for (const [gesture,m] of [["doppio ⌘ da Studio",openStudio],["sfoglio di ritorno a Studio",backStudio]]) {
        verify(gesture + ", primo movimento entro 200 ms con pagina e lettore pronti",
          m?.status === "landed" && m.ready?.page && m.ready.reader
            && Number.isFinite(m.first_move_us) && m.first_move_us >= 0 && m.first_move_us < 200_000,
          JSON.stringify({first_move_us:m?.first_move_us,ready:m?.ready,status:m?.status}));
      }
      verify("ogni input osservato ha il campo previsto", r.choices.every(c => !c.wrong.length));
      measure("P3 spezzate " + r.spezzate + ", non viste " + JSON.stringify(r.non_viste));
    },
  }));
  if (extraScenes) await extraScenes({scene});
}
