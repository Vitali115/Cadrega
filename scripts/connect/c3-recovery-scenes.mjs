// Stage 3, continuity between Portatile and Studio: the window scenes of the pages' half (the attempts
// of a Return and their recovery, the Stop of the chats a chat started). The owner's test is the first:
// «From the Portatile I create a chat on Studio; Studio gets my first message but I lose the answer; I
// reopen Cadrega and press Return: one chat, one message, the outcome Studio knows.»
//
// Each scene runs on the shielded rig of passo1-check.mjs through p3-scenes.mjs `scene` (two cores and
// two shells, the relay on loopback behind a gate per installation). Only the window's own AppKit input
// types, presses Return or presses a control; the page reports itself through `p3.page` (check-p3-page.ts:
// digests and points only). Both cores are asked what they hold. Nothing waits on a clock where a fact
// can be waited on; the one deliberate latency is the road's (`delayIncoming`), which gives the scene
// time to see Studio admit a step before that step's answer can reach the Portatile, and cut it there.
//
//   c3-recupero-lancio          the launcher's first message, the answer to its LAST step (send) lost
//   c3-recupero-lancio-create   the same, lost after the FIRST step (create)
//   c3-recupero-lancio-add      the same, lost after the SECOND step (add)
//   c3-recupero-messaggio       a message to an existing Studio chat, its answer lost
//   c3-recupero-campo           an attempt held, text in the field: Return refused, «Verifica e completa»
//   c3-recupero-nuovo           an attempt held, «Nuovo tentativo», then Return sends it once
//   c3-ferma-avviate            «Ferma le chat avviate»: armed with the last turn, a stale press refused
import { digest, raw } from "./p3-scenes.mjs";

// The page's own words (apps/renderer/src/attempt.ts, stopSubject.ts), exact.
const ROW_UNKNOWN = "Non si sa se Studio l'ha ricevuto.";
const ROW_NOT_RECEIVED = "Studio non è raggiungibile ora: non l'ha ricevuto.";
const ROW_UNCERTAIN = "Consegna da verificare su Studio.";
const ROW_CHECKING = "Studio sta verificando l'invio.";
const ROW_FOUND = "Da verificare su Studio.";
const HELD_LINE = "C'è un messaggio per Studio da verificare qui sopra.";
const STOP_CHANGED = "La chat è cambiata: guarda di nuovo";
const STOP_STARTED = "Ferma le chat avviate";
/** How late everything from the relay reaches the Portatile while a step's answer is to be lost. */
const LATE_MS = 1500;

const same = (said, text) => !!said && said.length === text.length && said.hash === digest(text);
const point = (at) => Array.isArray(at) && at.length === 2 && at.every(Number.isFinite);
const toVerify = (attempt) => [ROW_UNKNOWN, ROW_NOT_RECEIVED, ROW_UNCERTAIN, ROW_CHECKING, ROW_FOUND].some((line) => same(attempt?.line, line));
const lineOf = (attempt) => [ROW_UNKNOWN, ROW_NOT_RECEIVED, ROW_UNCERTAIN, ROW_CHECKING, ROW_FOUND].find((line) => same(attempt?.line, line)) ?? "other";

export async function runRecoveryScenes({ scene, studioWorkspace }) {
  // ---- What each core holds, counted apart: chats, queue rows, messages, turns, provider calls.
  const boot = (rpc) => rpc({ method: "bootstrap" });
  const history = (rpc, id) => rpc({ method: "timeline.page", conversationId: id, scope: "root", limit: 100, wholeRuns: true });
  async function heldBy(rpc, id) {
    const [state, page] = await Promise.all([boot(rpc), history(rpc, id)]);
    const chat = state.conversations.find((c) => c.id === id);
    const users = page.items.filter((i) => i.kind === "user");
    const rows = (state.outbox ?? []).filter((m) => m.conversationId === id);
    return {
      chat,
      texts: [...users.map((i) => i.text), ...rows.map((m) => m.text)],
      users: users.length,
      rows: rows.length,
      turns: new Set(page.items.map((i) => i.runId)).size,
      calls: new Set(page.items.filter((i) => i.kind === "assistant").map((i) => i.runId)).size,
    };
  }
  const ids = async (rpc) => new Set((await boot(rpc)).conversations.map((c) => c.id));

  // ---- From this Mac's new chat to Studio's launcher, as a person goes: «Lavora in», then Studio's row.
  const toLauncherSteps = ({ watch, gate, hit }, n) => [
    watch("nuova" + n), "await " + gate("chip" + n), hit("chip" + n),
    watch("menu" + n), "await " + gate("studio" + n), hit("studio" + n),
    watch("lancio" + n), "await " + gate("campo" + n), hit("campo" + n),
  ];
  async function toLauncher(ctx, launcher, n, accept = () => true) {
    const nuova = await ctx.sample("nuova" + n, "new", false, { accept: (p) => point(p.where?.chip) });
    ctx.aim("chip" + n, nuova, nuova.page.where.chip);
    ctx.touch(ctx.gate("chip" + n));
    // Studio's row by its Computer's key (`where.items[].id`), never by its words (they say its readiness too).
    const pin = launcher.split("/")[0];
    const menu = await ctx.sample("menu" + n, "new", false, { accept: (p) => (p.where?.items ?? []).some((i) => i.id === pin && point(i.at)) });
    const row = menu.page.where.items.find((i) => i.id === pin);
    ctx.aim("studio" + n, menu, row.at);
    ctx.touch(ctx.gate("studio" + n));
    const there = await ctx.sample("lancio" + n, launcher, false, { accept: (p) => point(p.fieldPoint) && accept(p) });
    ctx.aim("campo" + n, there, there.page.fieldPoint);
    ctx.touch(ctx.gate("campo" + n));
    return there;
  }

  /** Waits for what Studio's core says at a step of the send, as fast as it can be asked. */
  async function studioAt(ctx, read, what) {
    return ctx.until(read, what, 30_000, 25);
  }

  // ---- 1, 2. The launcher: the answer lost after send (the owner's test), after create, after add.
  for (const lost of ["send", "create", "add"]) {
    const name = lost === "send" ? "c3-recupero-lancio" : "c3-recupero-lancio-" + lost;
    const text = { send: "primo messaggio per studio", create: "primo messaggio creato tardi", add: "primo messaggio messo in coda" }[lost];
    await scene(name, 1, ({ remote: [s], watch, gate, hit }) => {
      const pin = s.split("/")[0];
      const launcher = pin + "/new";
      const nav = { watch, gate, hit };
      return {
        initial: "new",
        steps: [
          ...toLauncherSteps(nav, 1),
          watch("vuoto"), "type 8 " + text, watch("scritto"),
          "await " + gate("invio"), "key enter", watch("tenuto"),
        ],
        async observe(ctx) {
          const studioBefore = await ids(ctx.there);
          const portatileBefore = await ids(ctx.here);
          await toLauncher(ctx, launcher, 1, (p) => p.length === 0 && !p.attempt);
          await ctx.sample("vuoto", launcher, false, { focus: true, accept: (p) => p.length === 0 });
          await ctx.sample("scritto", launcher, false, { focus: true, accept: (p) => p.hash === digest(text) && p.length === text.length });
          // The answer of the chosen step is to be lost: everything from the relay comes to the Portatile
          // late; Studio is watched until it has admitted that step; the Portatile's road is cut then.
          ctx.portatileRoad.delayIncoming(LATE_MS);
          let made;
          try {
            ctx.touch(ctx.gate("invio"));
            made = await studioAt(ctx, async () => {
              const fresh = (await boot(ctx.there)).conversations.filter((c) => !studioBefore.has(c.id));
              if (fresh.length !== 1) return;
              const [chat] = fresh;
              if (lost === "create") return chat;
              const held = await heldBy(ctx.there, chat.id);
              if (lost === "add") return held.rows + held.users > 0 ? chat : undefined;
              return held.users > 0 || chat.runId || chat.lastTurnId ? chat : undefined;
            }, "Studio ha ammesso il passo «" + lost + "»");
            ctx.portatileRoad.cut();
          } finally {
            ctx.portatileRoad.open();
          }
          const tenuto = await ctx.sample("tenuto", launcher, false, {
            accept: (p) => !!p.attempt && p.attempt.state !== "sending" && same(p.attempt.text, text) && p.length === 0,
          });
          ctx.verify("la risposta al passo «" + lost + "» persa: la riga sopra il campo dice che è da verificare, il campo vuoto",
            toVerify(tenuto.page.attempt), "riga: " + lineOf(tenuto.page.attempt) + ", stato " + tenuto.page.attempt.state);
          ctx.verify("la riga dice dove va: una nuova chat su Studio, nel suo progetto",
            same(tenuto.page.attempt.where, "Nuova chat su Studio · " + studioWorkspace.split("/").at(-1)));

          // «Riapro Cadrega»: the Portatile's window quits and opens again; Studio's launcher, as a person
          // goes there; the row is there again with the same text; Return on the empty field.
          const again = await ctx.restartWindow([
            ...toLauncherSteps(nav, 2),
            watch("ritrovata"), "await " + gate("ritorno"), "key enter", watch("completata"),
          ], "new");
          const found = await toLauncher(ctx, launcher, 2, (p) => !!p.attempt && same(p.attempt.text, text));
          ctx.verify("dopo la riapertura la riga è di nuovo lì, con lo stesso testo, nessuno lo sta inviando",
            found.page.attempt.state !== "sending" && found.page.length === 0, "stato " + found.page.attempt.state + ", riga: " + lineOf(found.page.attempt));
          await ctx.sample("ritrovata", launcher, false, { focus: true, accept: (p) => p.length === 0 && !!p.attempt });
          ctx.touch(ctx.gate("ritorno"));
          const chatFront = pin + "/chat/" + made.id;
          const done = await ctx.sample("completata", chatFront, false, { shellOnly: true });
          // Studio's core: one chat with that launch, one row/message, one turn, one provider call; the
          // text, the model and the destination as typed and launched.
          await ctx.until(() => ctx.idle(ctx.there, made.id), "il turno su Studio è finito");
          const fresh = (await boot(ctx.there)).conversations.filter((c) => !studioBefore.has(c.id));
          const chat = fresh[0];
          const held = await heldBy(ctx.there, made.id);
          ctx.verify("su Studio una sola chat nuova, con il suo lancio",
            fresh.length === 1 && chat?.id === made.id && chat.launch?.chat === chat.id && typeof chat.launch?.id === "string",
            fresh.length + " chat nuove");
          ctx.verify("su Studio un solo messaggio, il testo scritto, nessuna riga rimasta in coda",
            held.users === 1 && held.rows === 0 && held.texts.length === 1 && held.texts[0] === text,
            JSON.stringify({ messaggi: held.users, righe: held.rows }));
          ctx.verify("su Studio un turno e una chiamata del fornitore", held.turns === 1 && held.calls === 1,
            JSON.stringify({ turni: held.turns, chiamate: held.calls }));
          // The launch's subject is what the page sealed and sent (packages/contracts continuity.ts
          // `LaunchSubject`): the model chosen is in its `selection` (null: none sent), never at its top.
          // The chat runs on that model; with none chosen (the provider's default, an empty model), on
          // what its provider resolved.
          const subject = chat.launch?.subject ?? {};
          const chosen = subject.selection ?? null;
          const model = chosen?.model ? chat.model === chosen.model : !!chat.model;
          ctx.verify("destinazione e modello come scritti e lanciati",
            chat.cwd === studioWorkspace && subject.cwd === chat.cwd && subject.provider === chat.provider && (!chosen || chosen.provider === chat.provider) && model,
            JSON.stringify({ cwd: chat.cwd === studioWorkspace, fornitore: chat.provider, modelloScelto: chosen?.model ?? null, modelloChat: chat.model ?? "" }));
          // The Portatile: the chat in front (opened only on a finish recorded done: the row is gone),
          // one row of it in the sidebar, no chat made on the Portatile's own core.
          const studioRows = done.shell.rows.filter((r) => r.startsWith(pin + "/chat/") && !studioBefore.has(raw(r)));
          ctx.verify("sul Portatile la chat davanti, una sola sua riga, nessuna seconda chat",
            done.shell.front === chatFront && studioRows.length === 1 && studioRows[0] === chatFront, JSON.stringify(studioRows));
          const portatileAfter = await ids(again.here);
          ctx.verify("nessuna chat nata sul Portatile", [...portatileAfter].every((id) => portatileBefore.has(id)));
          ctx.touch(ctx.gate("done"));
        },
      };
    });
  }
  // ---- Helpers for an existing Studio chat in front.
  const live = (p, front) => !!p.continuity?.computers?.find((c) => c.pin === front.split("/")[0])?.live;
  /** The field of the chat in front clicked, as a person does before typing. */
  async function clickField(ctx, label, front) {
    const at = await ctx.sample(label, front, false, { accept: (p) => point(p.fieldPoint) });
    ctx.aim(label, at, at.page.fieldPoint);
    ctx.touch(ctx.gate(label));
    return at;
  }
  const fieldSteps = ({ watch, gate, hit }, label) => [watch(label), "await " + gate(label), hit(label)];
  /** Held by a road cut before the Return: the page makes the attempt, nothing reaches Studio. */
  async function heldWhileCut(ctx, front, text) {
    ctx.studioRoad.cut();
    try {
      ctx.touch(ctx.gate("invio"));
      return await ctx.sample("tenuto", front, false, {
        accept: (p) => !!p.attempt && p.attempt.state !== "sending" && same(p.attempt.text, text) && p.length === 0,
      });
    } finally {
      ctx.studioRoad.open();
    }
  }

  // ---- 3. A message to an existing Studio chat, the answer lost after Studio admitted it.
  await scene("c3-recupero-messaggio", 1, ({ remote: [s], watch, gate, hit }) => {
    const text = "una risposta per studio";
    const nav = { watch, gate, hit };
    return {
      initial: s,
      steps: [...fieldSteps(nav, "campo"), watch("vuoto"), "type 8 " + text, watch("scritto"), "await " + gate("invio"), "key enter", watch("tenuto")],
      async observe(ctx) {
        const id = raw(s);
        await clickField(ctx, "campo", s);
        await ctx.sample("vuoto", s, false, { focus: true, accept: (p) => p.length === 0 });
        await ctx.sample("scritto", s, false, { focus: true, accept: (p) => p.hash === digest(text) && p.length === text.length });
        const before = await heldBy(ctx.there, id);
        ctx.portatileRoad.delayIncoming(LATE_MS);
        try {
          ctx.touch(ctx.gate("invio"));
          await studioAt(ctx, async () => {
            const now = await heldBy(ctx.there, id);
            return now.users > before.users || now.chat?.runId || (now.chat?.lastTurnId && now.chat.lastTurnId !== before.chat?.lastTurnId);
          }, "Studio ha ammesso il messaggio");
          ctx.portatileRoad.cut();
        } finally {
          ctx.portatileRoad.open();
        }
        const tenuto = await ctx.sample("tenuto", s, false, {
          accept: (p) => !!p.attempt && p.attempt.state !== "sending" && same(p.attempt.text, text) && p.length === 0,
        });
        ctx.verify("la risposta persa: la riga dice che è da verificare, il campo vuoto", toVerify(tenuto.page.attempt), lineOf(tenuto.page.attempt));
        await ctx.restartWindow([...fieldSteps(nav, "campo2"), watch("ritrovata"), "await " + gate("ritorno"), "key enter", watch("completata")], s);
        await clickField(ctx, "campo2", s);
        const found = await ctx.sample("ritrovata", s, false, { focus: true, accept: (p) => p.length === 0 && !!p.attempt && same(p.attempt.text, text) });
        ctx.verify("dopo la riapertura la riga è lì, nessuno la sta inviando", found.page.attempt.state !== "sending", lineOf(found.page.attempt));
        ctx.touch(ctx.gate("ritorno"));
        await ctx.sample("completata", s, false, { accept: (p) => !p.attempt && p.length === 0 });
        await ctx.until(() => ctx.idle(ctx.there, id), "il turno su Studio è finito");
        const after = await heldBy(ctx.there, id);
        ctx.verify("su Studio un solo messaggio, il testo scritto, nessuna riga in coda",
          after.users === before.users + 1 && after.rows === 0 && after.texts.filter((t) => t === text).length === 1,
          JSON.stringify({ messaggi: after.users, righe: after.rows }));
        ctx.verify("su Studio un turno e una chiamata del fornitore in più", after.turns === before.turns + 1 && after.calls === before.calls + 1,
          JSON.stringify({ turni: after.turns, chiamate: after.calls }));
        ctx.touch(ctx.gate("done"));
      },
    };
  });

  // ---- 4. An attempt held, text in the field: Return refused, nothing leaves; «Verifica e completa».
  await scene("c3-recupero-campo", 1, ({ remote: [s], watch, gate, hit }) => {
    const text = "il primo tentativo";
    const extra = "testo nuovo nel campo";
    const nav = { watch, gate, hit };
    return {
      initial: s,
      steps: [
        ...fieldSteps(nav, "campo"), watch("vuoto"), "type 8 " + text, watch("scritto"), "await " + gate("invio"), "key enter", watch("tenuto"),
        watch("raggiungibile"), "type 8 " + extra, watch("aggiunto"), "await " + gate("rifiuto"), "key enter", watch("rifiutato"),
        "await " + gate("verifica1"), hit("verifica1"), watch("dopo1"), "await " + gate("verifica2"), hit("verifica2"), watch("completato"),
      ],
      async observe(ctx) {
        const id = raw(s);
        await clickField(ctx, "campo", s);
        await ctx.sample("vuoto", s, false, { focus: true, accept: (p) => p.length === 0 });
        await ctx.sample("scritto", s, false, { focus: true, accept: (p) => p.hash === digest(text) });
        const tenuto = await heldWhileCut(ctx, s, text);
        ctx.verify("Studio irraggiungibile al Return: la riga dice che non l'ha ricevuto", same(tenuto.page.attempt.line, ROW_NOT_RECEIVED), lineOf(tenuto.page.attempt));
        await ctx.sample("raggiungibile", s, false, { shellAccept: (p) => live(p, s), accept: (p) => !!p.attempt });
        const typed = await ctx.sample("aggiunto", s, false, { focus: true, accept: (p) => p.hash === digest(extra) && !!p.attempt });
        ctx.verify("«Nuovo tentativo» spento mentre il campo ha del testo", typed.page.attempt.actions?.new === false && point(typed.page.attempt.actions?.verify));
        const before = await heldBy(ctx.there, id);
        ctx.touch(ctx.gate("rifiuto"));
        const refused = await ctx.sample("rifiutato", s, false, { accept: (p) => same(p.alert, HELD_LINE) });
        const still = await heldBy(ctx.there, id);
        ctx.verify("Return con testo e un tentativo in attesa: rifiutato con la sua riga, non parte niente, il campo com'era",
          refused.page.hash === digest(extra) && still.users === before.users && still.rows === before.rows && still.turns === before.turns,
          JSON.stringify({ messaggi: still.users, righe: still.rows }));
        // «Verifica e completa», whatever the field holds; once more if the first went before the road
        // to Studio was up again (that one never reached Studio: it is said «non l'ha ricevuto»).
        ctx.aim("verifica1", refused, refused.page.attempt.actions.verify);
        ctx.touch(ctx.gate("verifica1"));
        const first = await ctx.sample("dopo1", s, false, { accept: (p) => !p.attempt || (p.attempt.state !== "sending" && point(p.attempt.actions?.verify)) });
        if (first.page.attempt) ctx.aim("verifica2", first, first.page.attempt.actions.verify);
        ctx.touch(ctx.gate("verifica2"));
        const done = await ctx.sample("completato", s, false, { accept: (p) => !p.attempt });
        ctx.verify("«Verifica e completa» lo completa e il campo tiene il suo testo", done.page.hash === digest(extra) && done.page.length === extra.length,
          first.page.attempt ? "al secondo tocco" : "al primo tocco");
        await ctx.until(() => ctx.idle(ctx.there, id), "il turno su Studio è finito");
        const after = await heldBy(ctx.there, id);
        ctx.verify("su Studio un solo messaggio, il primo, un turno, una chiamata",
          after.users === 1 && after.rows === 0 && after.texts[0] === text && after.turns === 1 && after.calls === 1,
          JSON.stringify({ messaggi: after.users, righe: after.rows, turni: after.turns, chiamate: after.calls }));
        ctx.touch(ctx.gate("done"));
      },
    };
  });

  // ---- 5. An attempt held, the field empty: «Nuovo tentativo» puts the text back, Return sends it once.
  await scene("c3-recupero-nuovo", 1, ({ remote: [s], watch, gate, hit }) => {
    const text = "da rifare da capo";
    const nav = { watch, gate, hit };
    return {
      initial: s,
      steps: [
        ...fieldSteps(nav, "campo"), watch("vuoto"), "type 8 " + text, watch("scritto"), "await " + gate("invio"), "key enter", watch("tenuto"),
        watch("raggiungibile"), "await " + gate("nuovo"), hit("nuovo"), watch("avviso"), "await " + gate("conferma"), hit("conferma"), watch("rimesso"),
        "await " + gate("campo2"), hit("campo2"), watch("pronto"), "await " + gate("ritorno"), "key enter", watch("inviato"),
      ],
      async observe(ctx) {
        const id = raw(s);
        await clickField(ctx, "campo", s);
        await ctx.sample("vuoto", s, false, { focus: true, accept: (p) => p.length === 0 });
        await ctx.sample("scritto", s, false, { focus: true, accept: (p) => p.hash === digest(text) });
        await heldWhileCut(ctx, s, text);
        const ready = await ctx.sample("raggiungibile", s, false, { shellAccept: (p) => live(p, s), accept: (p) => point(p.attempt?.actions?.new) && p.length === 0 });
        ctx.aim("nuovo", ready, ready.page.attempt.actions.new);
        ctx.touch(ctx.gate("nuovo"));
        const asked = await ctx.sample("avviso", s, false, { accept: (p) => point(p.attempt?.actions?.confirm) });
        ctx.aim("conferma", asked, asked.page.attempt.actions.confirm);
        ctx.touch(ctx.gate("conferma"));
        const back = await ctx.sample("rimesso", s, false, { accept: (p) => !p.attempt && p.hash === digest(text) });
        ctx.verify("«Nuovo tentativo» rimette il testo nel campo, modificabile, e la riga va via", back.page.length === text.length);
        ctx.aim("campo2", back, back.page.fieldPoint);
        ctx.touch(ctx.gate("campo2"));
        await ctx.sample("pronto", s, false, { focus: true, accept: (p) => p.hash === digest(text) });
        const before = await heldBy(ctx.there, id);
        ctx.verify("il primo tentativo non era arrivato su Studio", before.users === 0 && before.rows === 0);
        ctx.touch(ctx.gate("ritorno"));
        await ctx.sample("inviato", s, false, { accept: (p) => !p.attempt && p.length === 0 });
        await ctx.until(() => ctx.idle(ctx.there, id), "il turno su Studio è finito");
        const after = await heldBy(ctx.there, id);
        ctx.verify("un Return lo invia una volta: un messaggio, un turno, una chiamata",
          after.users === 1 && after.rows === 0 && after.texts[0] === text && after.turns === 1 && after.calls === 1,
          JSON.stringify({ messaggi: after.users, righe: after.rows, turni: after.turns, chiamate: after.calls }));
        ctx.touch(ctx.gate("done"));
      },
    };
  });

  // ---- 6. «Ferma le chat avviate»: a Studio chat that started a chat (the demo provider's «orchestra 1
  // 120»: one started chat working about two minutes, the starter's turn ended), idle, its started chat
  // at work. A stale press first (another turn started on Studio before the press arrives: the push held
  // on the Portatile's road, so the control still shows the old last turn): refused, nothing stopped.
  // Then, drawn again with the new last turn, a press that stops it.
  await scene("c3-ferma-avviate", 1, ({ remote: [s], watch, gate, hit }) => ({
    initial: s,
    steps: [watch("armato"), "await " + gate("vecchio"), hit("vecchio"), watch("rifiutato"), watch("riarmato"), "await " + gate("fresco"), hit("fresco"), watch("fermato")],
    async observe(ctx) {
      const id = raw(s);
      const started = async () => (await boot(ctx.there)).conversations.filter((c) => c.orchestra?.parent === id);
      // Orchestra is off in a new core (packages/contracts/src/orchestra.ts `orchestraSettingsSchema`:
      // `enabled` false by default), and the demo provider's «orchestra 1 120» then only answers «Orchestra
      // è spenta…» and ends its turn, starting nothing (packages/providers/src/demo.ts `orchestra`; seen in
      // the first window run). Turned on in Studio's check core, as a person does in Impostazioni ›
      // Orchestra, before the starter's turn.
      await ctx.there({ method: "orchestra.settings.patch", patch: { enabled: true } });
      await ctx.startTurn(ctx.there, id, "orchestra 1 120");
      try {
        await ctx.until(async () => (await ctx.idle(ctx.there, id)) && (await started()).some((c) => c.runId), "Studio: la chat avviata lavora, la sua avviante è ferma", 60_000);
      } catch (error) {
        // Which of the three facts was missing when it gave up, and whether Orchestra was on there.
        const kids = await started().catch(() => []);
        const settings = await ctx.there({ method: "orchestra.settings.get" }).catch(() => null);
        const facts = [
          `avviante ferma: ${(await ctx.idle(ctx.there, id).catch(() => false)) ? "sì" : "no"}`,
          `chat con orchestra.parent dell'avviante: ${kids.length}`,
          `di queste al lavoro (runId): ${kids.filter((c) => c.runId).length}`,
          `Orchestra accesa su Studio: ${settings ? (settings.enabled ? "sì" : "no") : "non letto"}`,
        ];
        throw new Error(`${error instanceof Error ? error.message : String(error)} (${facts.join("; ")})`);
      }
      const drawnTurn = (await boot(ctx.there)).conversations.find((c) => c.id === id).lastTurnId;
      const armed = await ctx.sample("armato", s, false, { accept: (p) => same(p.round?.label, STOP_STARTED) && point(p.round?.at) });
      // The stale press: the Portatile hears nothing from the relay meanwhile (bounded), a new turn starts
      // on Studio, and only then the press is made.
      ctx.portatileRoad.holdIncoming();
      const release = setTimeout(() => ctx.portatileRoad.resumeIncoming(), 2500);
      let refusedTurn;
      try {
        await ctx.startTurn(ctx.there, id, "stress 0");
        refusedTurn = await ctx.until(async () => {
          const now = (await boot(ctx.there)).conversations.find((c) => c.id === id);
          return now.lastTurnId && now.lastTurnId !== drawnTurn ? now.lastTurnId : undefined;
        }, "un nuovo turno su Studio");
        ctx.aim("vecchio", armed, armed.page.round.at);
        ctx.touch(ctx.gate("vecchio"));
      } finally {
        await ctx.wait(400);
        clearTimeout(release);
        ctx.portatileRoad.resumeIncoming();
      }
      const refused = await ctx.sample("rifiutato", s, false, { accept: (p) => same(p.alert, STOP_CHANGED) });
      const stillAtWork = (await started()).filter((c) => c.runId);
      ctx.verify("la pressione con l'ultimo turno di prima è rifiutata: «La chat è cambiata: guarda di nuovo», niente fermato",
        !!refused && stillAtWork.length === 1, JSON.stringify({ disegnato: !!drawnTurn, nuovo: !!refusedTurn, ancoraAlLavoro: stillAtWork.length }));
      // Drawn again from the chat as it is: once the short turn ended, the control is the started chats' again.
      await ctx.until(() => ctx.idle(ctx.there, id), "il turno breve su Studio è finito");
      const again = await ctx.sample("riarmato", s, false, { accept: (p) => same(p.round?.label, STOP_STARTED) && point(p.round?.at) });
      const before = await heldBy(ctx.there, id);
      ctx.aim("fresco", again, again.page.round.at);
      ctx.touch(ctx.gate("fresco"));
      await ctx.until(async () => !(await started()).some((c) => c.runId), "la chat avviata fermata su Studio");
      await ctx.sample("fermato", s, false, { accept: (p) => !same(p.round?.label, STOP_STARTED) || !point(p.round?.at) });
      const after = await heldBy(ctx.there, id);
      const all = await started();
      ctx.verify("la pressione con l'ultimo turno disegnato ferma la chat avviata, non l'avviante",
        all.length === 1 && !all[0].runId && !after.chat.runId && after.turns === before.turns && after.calls === before.calls,
        JSON.stringify({ avviate: all.length, turniPrima: before.turns, turniDopo: after.turns }));
      ctx.touch(ctx.gate("done"));
    },
  }));
}
