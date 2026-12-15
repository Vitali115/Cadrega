// The UI polish pass before delivery 4 (rifinitura/pagine): the window's own pictures of a held send's
// card and of the store's card (apps/renderer/src/AttemptRow.tsx) in their one place, above the
// composer's whole block, each beside the same view with no card, in a dark and a light look. On the
// shielded rig of passo1-check.mjs through p3-scenes.mjs `scene`, as the recovery scenes
// (c3-recovery-scenes.mjs): only the window's own AppKit input types, presses Return or presses a
// control; the page reports itself through `p3.page` (check-p3-page.ts: digests and points only).
//
//   rif-righe   Studio's launcher: empty; cut off, a message, Return: the held send's card; «Dimentica»:
//               its confirming step; «Annulla». The light look: the card again, its confirming step,
//               «Conferma»: no card. A Studio chat, light: empty; cut off, a reply, Return: the card.
//               The dark look: the card; «Dimentica», «Conferma»: no card.
//   rif-scorta  this Mac's store of Studio's drafts there but not opening: the store's card in Studio's
//               launcher, dark and light.
// The look is saved in the Portatile's own core as Settings saves it, before a window starts again; the
// one it had is put back at the end. The pictures' paths are printed by passo1-check.mjs.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { digest } from "./p3-scenes.mjs";

const point = (at) => Array.isArray(at) && at.length === 2 && at.every(Number.isFinite);
const same = (said, text) => !!said && said.length === text.length && said.hash === digest(text);

export async function runRifinituraScenes({ scene, pic }) {
  // ---- From this Mac's new chat to Studio's launcher, as a person goes (c3-recovery-scenes.mjs).
  const toLauncherSteps = ({ watch, gate, hit }, n) => [
    watch("nuova" + n), "await " + gate("chip" + n), hit("chip" + n),
    watch("menu" + n), "await " + gate("studio" + n), hit("studio" + n),
    watch("lancio" + n), "await " + gate("campo" + n), hit("campo" + n),
  ];
  async function toLauncher(ctx, launcher, n, accept = () => true) {
    const nuova = await ctx.sample("nuova" + n, "new", false, { accept: (p) => point(p.where?.chip) });
    ctx.aim("chip" + n, nuova, nuova.page.where.chip);
    ctx.touch(ctx.gate("chip" + n));
    const pin = launcher.split("/")[0];
    const menu = await ctx.sample("menu" + n, "new", false, { accept: (p) => (p.where?.items ?? []).some((i) => i.id === pin && point(i.at)) });
    ctx.aim("studio" + n, menu, menu.page.where.items.find((i) => i.id === pin).at);
    ctx.touch(ctx.gate("studio" + n));
    const there = await ctx.sample("lancio" + n, launcher, false, { accept: (p) => point(p.fieldPoint) && accept(p) });
    ctx.aim("campo" + n, there, there.page.fieldPoint);
    ctx.touch(ctx.gate("campo" + n));
    return there;
  }
  const fieldSteps = ({ watch, gate, hit }, label) => [watch(label), "await " + gate(label), hit(label)];
  async function clickField(ctx, label, front) {
    const at = await ctx.sample(label, front, false, { accept: (p) => point(p.fieldPoint) });
    ctx.aim(label, at, at.page.fieldPoint);
    ctx.touch(ctx.gate(label));
    return at;
  }
  /**
   * A picture once the page shows what is wanted: the sample, then the gate the picture waits behind,
   * then the page seen again after the picture (so nothing moves on, or quits, before it is taken).
   */
  async function pictured(ctx, label, front, accept) {
    const seen = await ctx.sample(label, front, false, { accept });
    ctx.touch(ctx.gate("foto-" + label));
    await ctx.sample(label + "-fatta", front, false);
    return seen;
  }
  const shot = ({ watch, gate }, label, file, settle = 600) => [watch(label), "await " + gate("foto-" + label), "wait " + settle, "picture " + pic(file), watch(label + "-fatta")];
  /** Studio's road open again: its client dials within its backoff (at most 10 s) and the page's link line settles. */
  const settled = (ctx) => ctx.wait(14_000);
  /** A card's action pressed where the page draws it (its point from the page's own reader). */
  const pressSteps = ({ watch, gate, hit }, label) => [watch(label), "await " + gate(label), hit(label)];
  async function press(ctx, label, front, action) {
    const at = await ctx.sample(label, front, false, { accept: (p) => point(p.attempt?.actions?.[action]) });
    ctx.aim(label, at, at.page.attempt.actions[action]);
    ctx.touch(ctx.gate(label));
    return at;
  }
  /** The look, saved in the Portatile's core as Settings saves it (guscio-pictures.mjs). */
  const look = async (rpc, theme) => {
    const saved = await rpc({ method: "appearance.get" }).catch(() => null);
    await rpc({ method: "appearance.save", appearance: { ...(saved ?? {}), theme } });
    return saved;
  };
  const held = (text) => (p) => !!p.attempt && p.attempt.state !== "sending" && same(p.attempt.text, text) && p.length === 0;
  const noCard = (p) => !p.attempt && point(p.fieldPoint);

  await scene("rif-righe", 1, (nav) => {
    const { remote: [s] } = nav;
    const pin = s.split("/")[0];
    const launcher = pin + "/new";
    const text = "il primo messaggio per Studio, trattenuto";
    const reply = "una risposta per Studio, trattenuta";
    return {
      initial: "new",
      steps: [
        ...toLauncherSteps(nav, 1),
        ...shot(nav, "lancio-vuoto", "rif-lancio-vuoto-scuro"),
        "type 8 " + text, nav.watch("scritto"), "await " + nav.gate("invio"), "key enter",
        ...shot(nav, "lancio-tenuto", "rif-lancio-tenuto-scuro"),
        ...pressSteps(nav, "dimentica1"),
        ...shot(nav, "lancio-conferma", "rif-lancio-conferma-scuro"),
        ...pressSteps(nav, "annulla1"),
        nav.watch("annullato1"),
      ],
      async observe(ctx) {
        let rpc = ctx.here, was = null, changed = false;
        try {
          await toLauncher(ctx, launcher, 1, (p) => p.length === 0 && !p.attempt);
          await pictured(ctx, "lancio-vuoto", launcher, (p) => p.length === 0 && noCard(p));
          await ctx.sample("scritto", launcher, false, { accept: (p) => p.hash === digest(text) });
          ctx.studioRoad.cut();
          try {
            ctx.touch(ctx.gate("invio"));
            await pictured(ctx, "lancio-tenuto", launcher, held(text));
          } finally {
            ctx.studioRoad.open();
          }
          // A press only on a page that has stopped moving (the link's line comes and goes with the road).
          await settled(ctx);
          await press(ctx, "dimentica1", launcher, "forget");
          await pictured(ctx, "lancio-conferma", launcher, (p) => point(p.attempt?.actions?.confirm) && point(p.attempt?.actions?.cancel));
          await press(ctx, "annulla1", launcher, "cancel");
          const back = await ctx.sample("annullato1", launcher, false, { accept: (p) => point(p.attempt?.actions?.verify) });
          ctx.verify("il lanciatore: la scheda tenuta torna com'era dopo «Annulla»", !!back.page.attempt);

          // The light look: the same launcher, its card found again; its confirming step; «Conferma»: no card.
          was = await look(rpc, "light");
          changed = true;
          const light = await ctx.restartWindow([
            ...toLauncherSteps(nav, 2),
            ...shot(nav, "lancio-tenuto-chiaro", "rif-lancio-tenuto-chiaro", 3000),
            ...pressSteps(nav, "dimentica2"),
            ...shot(nav, "lancio-conferma-chiaro", "rif-lancio-conferma-chiaro"),
            ...pressSteps(nav, "conferma2"),
            ...shot(nav, "lancio-vuoto-chiaro", "rif-lancio-vuoto-chiaro"),
          ], "new");
          rpc = light.here;
          await toLauncher(ctx, launcher, 2, (p) => !!p.attempt);
          await pictured(ctx, "lancio-tenuto-chiaro", launcher, held(text));
          await press(ctx, "dimentica2", launcher, "forget");
          await pictured(ctx, "lancio-conferma-chiaro", launcher, (p) => point(p.attempt?.actions?.confirm));
          await press(ctx, "conferma2", launcher, "confirm");
          await pictured(ctx, "lancio-vuoto-chiaro", launcher, noCard);

          // A Studio chat, still light: empty; cut off, a reply, Return: its card.
          const chat = await ctx.restartWindow([
            ...fieldSteps(nav, "campo3"),
            ...shot(nav, "chat-vuoto-chiaro", "rif-chat-vuoto-chiaro", 3000),
            "type 8 " + reply, nav.watch("risposta"), "await " + nav.gate("invio3"), "key enter",
            ...shot(nav, "chat-tenuto-chiaro", "rif-chat-tenuto-chiaro"),
            ...shot(nav, "chat-tenuto-taglio", "rif-chat-tenuto-taglio-chiaro"),
          ], s);
          rpc = chat.here;
          await clickField(ctx, "campo3", s);
          await pictured(ctx, "chat-vuoto-chiaro", s, (p) => p.length === 0 && noCard(p));
          await ctx.sample("risposta", s, false, { accept: (p) => p.hash === digest(reply) });
          ctx.studioRoad.cut();
          try {
            ctx.touch(ctx.gate("invio3"));
            await pictured(ctx, "chat-tenuto-chiaro", s, held(reply));
            // Still cut off a while: the page's link line, as the person sees it beside the card.
            await ctx.wait(8000);
            await pictured(ctx, "chat-tenuto-taglio", s, held(reply));
          } finally {
            ctx.studioRoad.open();
          }

          // The dark look: the chat's card found again; «Dimentica», «Conferma»: no card.
          await look(rpc, was?.theme ?? "dark");
          const dark = await ctx.restartWindow([
            ...fieldSteps(nav, "campo4"),
            ...shot(nav, "chat-tenuto-scuro", "rif-chat-tenuto-scuro", 3000),
            ...pressSteps(nav, "dimentica4"),
            ...pressSteps(nav, "conferma4"),
            ...shot(nav, "chat-vuoto-scuro", "rif-chat-vuoto-scuro"),
          ], s);
          rpc = dark.here;
          await clickField(ctx, "campo4", s);
          await pictured(ctx, "chat-tenuto-scuro", s, held(reply));
          await press(ctx, "dimentica4", s, "forget");
          await press(ctx, "conferma4", s, "confirm");
          const gone = await pictured(ctx, "chat-vuoto-scuro", s, noCard);
          ctx.verify("una chat di Studio: la scheda tenuta sopra il campo, dimenticata dopo «Conferma»", !gone.page.attempt);
          ctx.touch(ctx.gate("done"));
        } finally {
          // Back to the look it had; with none saved (`appearance.get` null), the default's dark.
          if (changed) await look(rpc, was?.theme ?? "dark").catch(() => {});
        }
      },
    };
  });

  // ---- The store's card: this Mac's store of Studio's drafts there but not opening (a file it cannot
  // read, as continuityReview43.test.ts makes it), put back as it was after the scene.
  await scene("rif-scorta", 1, (nav) => {
    const { remote: [s] } = nav;
    const pin = s.split("/")[0];
    const launcher = pin + "/new";
    return {
      initial: "new",
      prepareWindow({ data, pin: key }) {
        const file = join(data, "computers", key, "bozze.json");
        const kept = file + ".rif-held";
        // Run by itself, no page of Studio has been here yet: its folder on this Mac is not made.
        mkdirSync(join(data, "computers", key), { recursive: true, mode: 0o700 });
        if (existsSync(file)) renameSync(file, kept);
        writeFileSync(file, "illeggibile");
        return () => {
          rmSync(file, { force: true });
          if (existsSync(kept)) renameSync(kept, file);
        };
      },
      steps: [
        ...toLauncherSteps(nav, 1),
        ...shot(nav, "scorta-scuro", "rif-scorta-scuro"),
      ],
      async observe(ctx) {
        let rpc = ctx.here, was = null, changed = false;
        try {
          await toLauncher(ctx, launcher, 1);
          const shut = await pictured(ctx, "scorta-scuro", launcher, (p) => p.attempt?.state === "unopenable");
          ctx.verify("la scorta che non si apre: la sua scheda nel lanciatore di Studio", shut.page.attempt.state === "unopenable");
          was = await look(rpc, "light");
          changed = true;
          const light = await ctx.restartWindow([
            ...toLauncherSteps(nav, 2),
            ...shot(nav, "scorta-chiaro", "rif-scorta-chiaro", 3000),
          ], "new");
          rpc = light.here;
          await toLauncher(ctx, launcher, 2);
          await pictured(ctx, "scorta-chiaro", launcher, (p) => p.attempt?.state === "unopenable");
          ctx.touch(ctx.gate("done"));
        } finally {
          // Back to the look it had; with none saved (`appearance.get` null), the default's dark.
          if (changed) await look(rpc, was?.theme ?? "dark").catch(() => {});
        }
      },
    };
  });
}
