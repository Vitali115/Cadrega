import { watchBotPicture } from "./bot-pictures.mjs";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const formKind = "bot-create";
const hereKind = "overlay";
const point = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const checkedUuid = value => typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const frontOf = (pin, id) => pin + "/chat/" + id;
const wheel = (name, at, dy) => "t4-bot-wheel " + name + "-" + at + " " + dy;

// The helper hashes both bytes of each UTF-16 code unit. It never publishes the field's text.
export function botFieldDigest(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    hash = Math.imul(hash ^ (unit & 255), 0x01000193);
    hash = Math.imul(hash ^ (unit >>> 8), 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

const fieldIs = (fields, key, text) =>
  fields?.[key + "Len"] === text.length && fields[key + "Digest"] === botFieldDigest(text);
const homeChoice = (dialog, pin) => dialog.choices.find(choice => choice.computer === pin && choice.available && !choice.disabled);
const readBots = async rpc => (await rpc({ method: "bootstrap" })).conversations.filter(c => c.bot && !c.botDeletedAt && !c.group);

/** Match the physical helper generation and the form's visit, or the exposed Bot panel's qualified page. */
export function botPageFor(shell, page, front, kind) {
  const state = shell?.t4, target = state?.botPage;
  if (!target || shell.front !== front || shell.open || shell.pending || page?.kind !== kind ||
      ![target.life, target.wire, target.exposure].every(n => Number.isSafeInteger(n) && n > 0) ||
      page.page !== target.page + "#" + target.wire) return false;
  if (kind === "bot") {
    const pin = front.split("/")[0], chat = page.panel?.chat;
    return typeof chat === "string" && front === frontOf(pin, chat) && target.page === "tab@" + pin + "/" + chat + "/bot" &&
      page.panel.sight === "shown";
  }
  const form = state.form;
  if (!form?.exposed || (form.on === null ? kind !== hereKind : kind !== formKind)) return false;
  const expected = form.on === null ? "overlay" : "bot-create@" + form.on + "/" + form.visit;
  return expected === target.page && form.page === target.page && form.wire === target.wire &&
    form.visit === target.exposure && page.dialog?.visit === form.visit && page.dialog.computer === form.on;
}

export function aimBotPage(ctx, label, shell, at) {
  if (!shell?.t4?.botPage || !point(at)) throw new Error("Il controllo del Bot non è visibile nella pagina attesa.");
  const file = join(ctx.data, "p3-hit-" + ctx.name + "-" + label + ".json");
  writeFileSync(file, JSON.stringify({ front: shell.front, botPage: shell.t4.botPage, point: at }));
}

/** A watch advances only after any point needed by its next AppKit gesture has been written. */
export async function t4BotPageSample(ctx, label, front, kind, accepts, prepare) {
  const tag = ctx.name + "-" + label;
  let shell, page, result;
  try {
    result = await ctx.until(() => {
      shell = ctx.observed.get("shell", tag);
      page = ctx.observed.get("t4.bot-page", tag);
      if (!botPageFor(shell, page, front, kind)) return;
      const view = kind === "bot" ? page.panel : page.dialog;
      if (accepts(view, shell)) return { shell, page, view };
    }, tag);
  } catch (error) {
    const v = page?.dialog ?? page?.panel;
    const facts = { front: shell?.front, keyboard: shell?.keyboard, target: shell?.t4?.botPage,
      form: shell?.t4?.form?.visit, page: page?.page, state: v?.state, models: v?.models,
      away: v?.away, refusal: v?.refusal, dirty: v?.dirty, nameLen: v?.fields?.nameLen,
      descriptionLen: v?.fields?.descriptionLen, submit: point(v?.submit), retry: point(v?.retry), save: point(v?.save) };
    throw new Error(error.message + " " + JSON.stringify(facts));
  }
  if (prepare) await prepare(result.view, result.shell);
  ctx.touch(join(ctx.data, "p3-seen-" + tag + ".json"));
  return result;
}

export const createSceneBot = (rpc, name, shape, color, description) => rpc({
  method: "bot.create", createId: randomUUID(), profile: { name, shape, color, description },
  selection: { provider: "demo", model: "", effort: "" },
});

// One named chat on each core keeps both Bot headings visible. Mutate only these synthetic cores.
async function prepareBots({ here, there }, localName, remoteName) {
  const local = await createSceneBot(here, localName, "hex", "blue", "Locale");
  const remote = await createSceneBot(there, remoteName, "cloud", "green", "Studio");
  await here({ method: "sidebar.apply", ops: [
    { type: "bots.set", bots: "sidebar" }, { type: "view.set", view: { byComputer: true, groupBy: "project" } },
    { type: "chat.pin", id: local.id, pinned: false },
  ] });
  await there({ method: "sidebar.apply", ops: [{ type: "chat.pin", id: remote.id, pinned: false }] });
  return { local, remote };
}

function pageActions(ctx, front, kind) {
  return {
    see: (step, accepts, prepare) => t4BotPageSample(ctx, step, front, kind, accepts, prepare),
    aim: (label, pick) => (v, s) => aimBotPage(ctx, label, s, pick(v)),
  };
}

const focusHere = s => s.keyboard === s.t4.botPage.page && s.t4.fieldReady;
const onMini = v => v.state === "editing" && !v.away && v.models === "read" && v.fields?.provider === "demo:default";

export async function runBotPageScenes(scene, shellSample, pictures) {
  const visitName = "t4-bot-visita";
  await scene(visitName, 1, ({ local: [start], remote: [studio], watch, hit }) => {
    const pin = studio.split("/")[0], name = "Adaè", instructions = "Indicazione breve", corrected = "Notaé";
    let seed, staleHit = false;
    return {
      botPages: true,
      async prepareProjects(rpc) { seed = await prepareBots(rpc, name, "Bot di appoggio"); },
      onLine(line) { if (line.endsWith("p3.hit " + visitName + "-vecchia unavailable")) staleHit = true; },
      steps: [watch("bozza-prima"), watch("barra"), "press tip:bots-new", watch("qui"), hit("nome"), watch("campo-qui"),
        "type 15 Ada", watch("radice"),
        "mark e", watch("marcata-qui"), "text è", watch("confermata-qui"), hit("istruzioni"), "text " + instructions,
        watch("scritte"), hit("cambia"), watch("sul-mini"), hit("vecchia"), watch("ancora-mini"), hit("campo-mini"),
        "key cmd-a", "text Nota", watch("testo-mini"), "mark e", watch("marcata-mini"), "text é", watch("confermata-mini"),
        wheel(visitName, "scorri", -1500), watch("creabile"), hit("crea"), watch("nata"), "press chat:" + start, watch("bozza-dopo")],
      async observe(ctx) {
        const before = await ctx.sample("bozza-prima", start, false, { accept: p => p.length === 0 });
        await shellSample(ctx, "barra", start, v => v.add?.includes("tip:bots-new") && v.add.includes("bot-new:" + pin));
        const local = pageActions(ctx, start, hereKind), mini = pageActions(ctx, start, formKind);
        const first = await local.see("qui", v => v.state === "editing" && point(v.fields?.namePoint) &&
          point(v.close) && !!homeChoice(v, pin), (v, s) => {
          aimBotPage(ctx, "nome", s, v.fields.namePoint);
          aimBotPage(ctx, "vecchia", s, v.close);
        });
        ctx.verify("il più generale apre il modulo di questo Mac e offre Studio", first.view.computer === null &&
          homeChoice(first.view, null)?.selected && !homeChoice(first.view, pin).selected);
        await local.see("campo-qui", (_, s) => focusHere(s));
        await local.see("radice", (v, s) => focusHere(s) && fieldIs(v.fields, "name", "Ada"));
        await local.see("marcata-qui", (_, s) => focusHere(s) && s.t4.composing);
        await local.see("confermata-qui", (v, s) => !s.t4.composing && fieldIs(v.fields, "name", name) && point(v.fields.descriptionPoint),
          local.aim("istruzioni", v => v.fields.descriptionPoint));
        await local.see("scritte", v => fieldIs(v.fields, "description", instructions) && point(homeChoice(v, pin)?.point),
          local.aim("cambia", v => homeChoice(v, pin).point));
        const arrived = await mini.see("sul-mini", v => onMini(v) && fieldIs(v.fields, "name", name) &&
          fieldIs(v.fields, "description", instructions));
        const carry = arrived.shell.t4.form.carry;
        ctx.verify("il nuovo modulo riceve esattamente nome, istruzioni, forma e colore", arrived.view.visit > first.view.visit &&
          arrived.view.computer === pin && carry?.fields.slice().sort().join(",") === "color,description,name,shape" && !!carry.shape && !!carry.color);
        const catalog = await ctx.there({ method: "models.list" });
        const offered = catalog.models.find(m => m.provider === "demo" && m.model === arrived.view.fields.model);
        ctx.verify("il mini mostra la selezione del proprio catalogo", !!offered &&
          arrived.view.fields.provider === (offered.providerInstanceId ?? offered.provider + ":default") &&
          (!arrived.view.fields.effort || offered.efforts.includes(arrived.view.fields.effort)));
        await mini.see("ancora-mini", v => v.visit === arrived.view.visit && point(v.fields.descriptionPoint),
          mini.aim("campo-mini", v => v.fields.descriptionPoint));
        ctx.verify("il clic conservato dal vecchio modulo viene scartato", staleHit);
        await mini.see("testo-mini", (v, s) => focusHere(s) && fieldIs(v.fields, "description", "Nota"));
        await mini.see("marcata-mini", (_, s) => focusHere(s) && s.t4.composing);
        await mini.see("confermata-mini", (v, s) => !s.t4.composing && fieldIs(v.fields, "description", corrected) &&
          point(v.fields.descriptionPoint), mini.aim("scorri", v => v.fields.descriptionPoint));
        await mini.see("creabile", v => onMini(v) && !v.submitDisabled && point(v.submit), mini.aim("crea", v => v.submit));
        const created = await ctx.until(async () => (await readBots(ctx.there)).find(c => c.bot.name === name &&
          c.bot.description === corrected && c.botCreate?.id), "Bot creato dal modulo di Studio");
        const key = frontOf(pin, created.id);
        const opened = await shellSample(ctx, "nata", key, v => !v.form && v.bots.some(b => b.key === key && b.selected && b.confirmed));
        ctx.verify("il Bot creato conserva aspetto e correzione IME del modulo esposto", created.bot.shape === carry?.shape &&
          created.bot.color === carry?.color && created.provider === "demo");
        const own = (await readBots(ctx.here)).filter(c => c.bot.name === name);
        ctx.verify("tra due Bot omonimi il guscio apre quello nato su Studio", own.length === 1 && own[0].id === seed.local.id &&
          own[0].bot.description === "Locale" && opened.page === "composer@" + pin && opened.t4.bots.filter(b => b.selected).length === 1);
        const after = await ctx.sample("bozza-dopo", start, false, { accept: p => p.length === before.page.length && p.hash === before.page.hash });
        ctx.verify("la bozza della chat sotto i due moduli conserva testo e lunghezza", after.page.length === 0 && (await ctx.countSent(ctx.here, start)) === 0);
      },
    };
  });

  await recoveryScene(scene, shellSample, false);
  await recoveryScene(scene, shellSample, true);
  await profileScene(scene, shellSample, pictures);
}

// Admit a real request on Studio while its answer is still on the incoming road.
// In one case discard that answer; in the other deliver it after a different visit has opened.
async function recoveryScene(scene, shellSample, expire) {
  const name = expire ? "t4-bot-visita-scaduta" : "t4-bot-riprova";
  await scene(name, 1, ({ local: [start], remote: [studio], gate, watch, hit }) => {
    const pin = studio.split("/")[0], typed = expire ? "Prova visita scaduta" : "Prova stesso tentativo";
    const add = "press bot-new:" + pin;
    return {
      botPages: true,
      async prepareProjects(rpc) { await prepareBots(rpc, "Ada locale", "Ada Studio"); },
      steps: [watch("barra"), add, watch("modulo"), hit("nome"), watch("campo"), "text " + typed, watch("nome-scritto"),
        wheel(name, "scorri", -1500), watch("pronta"), hit("crea"), watch("in-corso"), "await " + gate("deciso"),
        ...(expire ? ["p3-reconcile", watch("chiusa"), "press tip:bots-new", watch("successiva"), "p3-reconcile",
          watch("dopo-risposta"), "key escape", watch("fine")]
          : [watch("risposta-persa"), wheel(name, "scorri", -1500), watch("incerta"), hit("riprova"), watch("unico")])],
      async observe(ctx) {
        await shellSample(ctx, "barra", start, v => v.add?.includes("bot-new:" + pin));
        const mini = pageActions(ctx, start, formKind);
        const initial = await mini.see("modulo", v => onMini(v) && point(v.fields.namePoint) && fieldIs(v.fields, "name", ""),
          mini.aim("nome", v => v.fields.namePoint));
        ctx.verify("il più di Studio apre direttamente la sua visita", initial.view.computer === pin &&
          homeChoice(initial.view, pin)?.selected && initial.shell.t4.form.carry === null);
        await mini.see("campo", (_, s) => focusHere(s));
        await mini.see("nome-scritto", v => fieldIs(v.fields, "name", typed) && point(v.fields.namePoint),
          mini.aim("scorri", v => v.fields.namePoint));
        const before = new Set((await readBots(ctx.there)).map(c => c.id));
        const localBefore = new Set((await readBots(ctx.here)).map(c => c.id));
        try {
          await mini.see("pronta", v => onMini(v) && !v.submitDisabled && point(v.submit), (v, s) => {
            aimBotPage(ctx, "crea", s, v.submit);
            ctx.portatileRoad.holdIncoming();
          });
          const sent = await mini.see("in-corso", v => v.state === "submitting" && checkedUuid(v.attemptId));
          const id = sent.view.attemptId;
          const lockedOnStudio = v => v.choices.some(c => c.computer === pin && c.selected) &&
            v.choices.some(c => c.computer === null && c.available && !c.selected && c.disabled);
          ctx.verify("Vive su resta su Studio durante la creazione", lockedOnStudio(sent.view));
          const created = await ctx.until(async () => (await readBots(ctx.there)).find(c => c.botCreate?.id === id &&
            !before.has(c.id) && c.bot.name === typed), "Studio ha scritto il Bot di questo tentativo", 12_000, 35);
          ctx.verify("Studio ha creato il Bot mentre il modulo attende ancora la risposta", created.provider === "demo" &&
            sent.view.visit === initial.view.visit && created.botCreate.id === id);
          const key = frontOf(pin, created.id);
          if (expire) {
            // A form cannot cancel a committed request. Withdrawal really expires the visit
            // in the window while the page still awaits its answer. Only the fixture's pairing moves.
            ctx.retirePairing();
            ctx.touch(gate("deciso"));
            await shellSample(ctx, "chiusa", start, (v, s) => !v.form && !s.listed.includes(pin) && v.add.includes("tip:bots-new"));
            const local = pageActions(ctx, start, hereKind);
            const next = await local.see("successiva", v => v.visit > initial.view.visit && v.state === "editing" &&
              !v.attemptId && fieldIs(v.fields, "name", ""), () => {
              ctx.portatileRoad.resumeIncoming();
              ctx.pairAgain();
            });
            await local.see("dopo-risposta", (v, s) => v.visit === next.view.visit && !v.attemptId &&
              fieldIs(v.fields, "name", "") && s.t4.bots.some(b => b.key === key && b.confirmed));
            await shellSample(ctx, "fine", start, v => !v.form && !v.bots.some(b => b.key === key && b.selected));
            ctx.verify("la risposta della visita chiusa lascia intatti il modulo successivo e la chat davanti", true);
          } else {
            ctx.portatileRoad.cut();
            ctx.portatileRoad.open();
            ctx.touch(gate("deciso"));
            await mini.see("risposta-persa", v => v.state === "unknown" && v.attemptId === id);
            const retry = await mini.see("incerta", v => v.state === "unknown" && !v.away && point(v.retry), mini.aim("riprova", v => v.retry));
            ctx.verify("Riprova è armato sulla stessa visita e sullo stesso tentativo", retry.view.visit === initial.view.visit &&
              retry.view.attemptId === id && retry.view.fields.nameDisabled && fieldIs(retry.view.fields, "name", typed));
            ctx.verify("Vive su resta su Studio anche dopo la perdita della risposta", lockedOnStudio(retry.view));
            await shellSample(ctx, "unico", key, (v, s) => !v.form && s.page === "composer@" + pin &&
              v.bots.some(b => b.key === key && b.selected));
          }
          const added = (await readBots(ctx.there)).filter(c => !before.has(c.id));
          const own = await readBots(ctx.here);
          ctx.verify("il registro di Studio contiene un solo nuovo Bot e il MacBook conserva i suoi",
            added.length === 1 && added[0].id === created.id && added[0].botCreate?.id === id &&
            own.length === localBefore.size && own.every(c => localBefore.has(c.id)));
        } finally {
          ctx.portatileRoad.resumeIncoming();
          ctx.portatileRoad.open();
        }
      },
    };
  });
}

async function profileScene(scene, shellSample, pictures) {
  const name = "t4-bot-pannello";
  await scene(name, 1, ({ local: [start], remote: [studio], watch, hit }) => {
    const pin = studio.split("/")[0], homonym = "Ada pannello";
    const firstEdit = "Modifica dal portatile", concurrent = "Aggiornata sul mini", finalEdit = "Profilo concordato";
    const steps = [];
    let seed, front;
    return {
      botPages: true, steps, onLine: pictures.hear,
      async prepareProjects(rpc) {
        seed = await prepareBots(rpc, homonym, homonym);
        front = frontOf(pin, seed.remote.id);
        steps.push(watch("barra"), "press bot:" + front, watch("chat"), watch("foto-davanti"), ...pictures.steps("bot-davanti"),
          "press bot-pill:" + front, watch("pannello"), ...pictures.steps("bot-pannello"), hit("impostazioni"), watch("profilo"), ...pictures.steps("bot-impostazioni"),
          hit("nome"), "key cmd-a", "text " + firstEdit, watch("modifica"), wheel(name, "scorri", -1800),
          watch("salvabile"), hit("salva-vecchia"), watch("conflitto"), hit("rileggi"), watch("riletto"),
          wheel(name, "scorri", 1800), watch("ritorno"), hit("nome-fresco"), "key cmd-a", "text " + finalEdit,
          watch("seconda"), wheel(name, "scorri", -1800), watch("salvabile-ora"), hit("salva"), watch("salvata"));
      },
      async observe(ctx) {
        await shellSample(ctx, "barra", start, v => v.bots.some(b => b.key === front && b.anchor === "bot:" + front && b.confirmed));
        await shellSample(ctx, "chat", front, (v, s) => v.botPill === "bot-pill:" + front && s.page === "composer@" + pin);
        const label = name + "-foto-davanti";
        await watchBotPicture({ pictures, name: "bot-davanti", observed: ctx.observed, label, pin, chat: seed.remote.id, outcome: 0,
          until: read => ctx.until(read, label, 10_000), release: () => ctx.touch(join(ctx.data, "p3-seen-" + label + ".json")) });
        const panel = pageActions(ctx, front, "bot");
        await panel.see("pannello", v => point(v.settings), panel.aim("impostazioni", v => v.settings));
        pictures.confirm("bot-pannello");
        const seen = await panel.see("profilo", v => v.sight === "shown" && !v.dirty && fieldIs(v.fields, "name", homonym) &&
          point(v.fields.namePoint), (v, s) => {
          aimBotPage(ctx, "nome", s, v.fields.namePoint);
          aimBotPage(ctx, "scorri", s, v.fields.namePoint);
        });
        pictures.confirm("bot-impostazioni");
        const initial = seen.view.revision;
        const onlyAtHome = ["folder", "permissions", "delete", "restore"];
        ctx.verify("il pannello del Bot appartiene alla chat del mini e mostra ciò che resta lì", seen.view.chat === seed.remote.id &&
          seen.view.shape === "cloud" && seen.view.color === "green" && seen.view.hasFolder && seen.view.homeOnlyControls === 0 &&
          seen.view.homeOnlyKeys.length === onlyAtHome.length && onlyAtHome.every(key => seen.view.homeOnlyKeys.includes(key)));
        let changed;
        await panel.see("modifica", v => v.dirty && v.revision === initial && fieldIs(v.fields, "name", firstEdit),
          async () => { changed = await ctx.there({ method: "bot.update", conversationId: seed.remote.id,
            expectedRevision: initial, patch: { name: concurrent } }); });
        await panel.see("salvabile", v => v.dirty && point(v.save), panel.aim("salva-vecchia", v => v.save));
        const refused = await panel.see("conflitto", v => v.state === "conflict" && v.refusal === "stale" && point(v.reload),
          panel.aim("rileggi", v => v.reload));
        ctx.verify("il conflitto conserva la modifica locale e offre Rileggi profilo", refused.view.dirty && refused.view.saveDisabled &&
          fieldIs(refused.view.fields, "name", firstEdit) && refused.view.revision === initial);
        await panel.see("riletto", v => !v.dirty && v.revision === changed.botRevision && fieldIs(v.fields, "name", concurrent));
        await panel.see("ritorno", v => point(v.fields.namePoint), panel.aim("nome-fresco", v => v.fields.namePoint));
        await panel.see("seconda", v => v.dirty && v.revision === changed.botRevision && fieldIs(v.fields, "name", finalEdit));
        await panel.see("salvabile-ora", v => point(v.save), panel.aim("salva", v => v.save));
        const saved = await panel.see("salvata", v => v.state === "saved" && !v.dirty && v.revision > changed.botRevision &&
          fieldIs(v.fields, "name", finalEdit));
        const actual = (await readBots(ctx.there)).find(c => c.id === seed.remote.id);
        const local = (await readBots(ctx.here)).find(c => c.id === seed.local.id);
        ctx.verify("il mini registra la revisione salvata e l’omonimo del MacBook conserva il suo profilo",
          actual?.bot.name === finalEdit && actual.botRevision === saved.view.revision && actual.bot.description === "Studio" &&
          local?.bot.name === homonym && local.bot.description === "Locale" && (local.botRevision ?? 0) === (seed.local.botRevision ?? 0));
      },
    };
  });
}
