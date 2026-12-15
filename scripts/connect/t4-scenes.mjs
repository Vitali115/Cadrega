import { createSceneBot, runBotPageScenes } from "./t4-bot-scenes.mjs";
import { runWorkPageScenes } from "./t4-work-scenes.mjs";
export { aimBotPage, t4BotPageSample } from "./t4-bot-scenes.mjs";

/** The native state captured for a single watch in this window. */
export async function t4ShellSample(ctx, label, front, accepts, overview = false) {
  const { shell } = await ctx.sample(label, front, overview, {
    shellOnly: true,
    shellAccept: sample => !sample.pending && !!sample.t4 && accepts(sample.t4, sample),
  });
  return shell;
}

export async function runT4Scenes({ scene, pictures }) {
  await scene("t4-bot-fermi", 1, ({ local: [start], remote: [studio], watch }) => {
    const pin = studio.split("/")[0];
    const steps = [];
    let localBot, localPage, row, tile;
    const visible = (state, key, anchor) => state.bots.find(b => b.key === key && b.anchor === anchor + ":" + key);
    return {
      steps,
      async prepareProjects({ here, there }) {
        const hereBot = await createSceneBot(here, "Ada", "hex", "blue");
        const remoteBot = await createSceneBot(there, "Ada", "cloud", "green");
        const remoteTile = await createSceneBot(there, "Riquadro", "hex", "violet");
        if (![hereBot, remoteBot, remoteTile].every(bot => typeof bot.id === "string" && bot.bot)) {
          throw new Error("Il core diagnostico non ha restituito le tre chat Bot.");
        }
        localBot = hereBot.id;
        localPage = hereBot.bot.display === "full" ? "composer" : "chat:" + localBot;
        row = pin + "/chat/" + remoteBot.id;
        tile = pin + "/chat/" + remoteTile.id;
        await here({ method: "sidebar.apply", ops: [
          { type: "bots.set", bots: "sidebar" },
          { type: "view.set", view: { byComputer: true, groupBy: "project" } },
          { type: "chat.pin", id: localBot, pinned: false },
        ] });
        await there({ method: "sidebar.apply", ops: [
          { type: "chat.pin", id: remoteBot.id, pinned: false },
          { type: "chat.pin", id: remoteTile.id, pinned: true },
        ] });
        steps.push(watch("elenco"), "press bot:" + row, watch("studio"),
          "press bot:" + localBot, watch("portatile"), "press rail:" + tile, watch("riquadro"));
      },
      async observe(ctx) {
        const first = await t4ShellSample(ctx, "elenco", start, state =>
          !!visible(state, localBot, "bot") && !!visible(state, row, "bot") && !!visible(state, tile, "rail"));
        const local = visible(first.t4, localBot, "bot");
        const other = visible(first.t4, row, "bot");
        const pinned = visible(first.t4, tile, "rail");
        ctx.verify("i due Bot fermi e omonimi hanno i colori dei loro Computer",
          !local.running && !other.running && local.color === "blue" && other.color === "green" && other.shape === "cloud");
        ctx.verify("il fissato del mini è un riquadro confermato", pinned.confirmed && pinned.pinned && !other.pinned);
        for (const [label, key, anchor] of [["studio", row, "bot"], ["portatile", localBot, "bot"], ["riquadro", tile, "rail"]]) {
          const shell = await t4ShellSample(ctx, label, key, (state, window) =>
            visible(state, key, anchor)?.selected && window.page === (key === localBot ? localPage : "composer@" + pin));
          ctx.verify(label + " seleziona una sola chat e il suo composer", shell.t4.bots.filter(b => b.selected).length === 1);
        }
      },
    };
  });
  // The one Bot section (requirement: a remote Bot sits with the others and can be pinned too):
  // a Studio Bot's row pinned by its pin under the pointer, which asks its owner; the
  // owner's catalogue makes it a tile among the tiles; unpinned from the tile's right click; then
  // the section's one «+», a menu with Studio paired: «Su questo Mac» (0), «Su Studio» (1).
  await scene("t4-bot-fissa", 1, ({ local: [start], remote: [studio], watch }) => {
    const pin = studio.split("/")[0];
    const steps = [];
    let row;
    const drawn = (state, anchor) => state.bots.find(b => b.key === row && b.anchor === anchor + ":" + row);
    return {
      steps,
      botPages: true,
      async prepareProjects({ here, there }) {
        const remote = await createSceneBot(there, "Segretario2", "blob", "violet");
        if (typeof remote.id !== "string" || !remote.bot) throw new Error("Il core diagnostico non ha restituito la chat Bot.");
        row = pin + "/chat/" + remote.id;
        await here({ method: "sidebar.apply", ops: [{ type: "bots.set", bots: "sidebar" }, { type: "view.set", view: { byComputer: false, groupBy: "project" } }] });
        await there({ method: "sidebar.apply", ops: [{ type: "chat.pin", id: remote.id, pinned: false }] });
        steps.push(watch("riga"), "hover bot:" + row, "wait 300", "press tip:bot-pin:" + row, watch("riquadro"),
          "c3-context rail:" + row, "wait 250", "c3-choose 0", watch("di-nuovo-riga"),
          "press tip:bots-new", "wait 250", "c3-choose 1", watch("su-studio"), "key escape", watch("chiuso"));
      },
      async observe(ctx) {
        // Drawn first as Studio's catalogue was last read, then confirmed once Studio is reached.
        const first = await t4ShellSample(ctx, "riga", start, state => !!drawn(state, "bot")?.confirmed);
        ctx.verify("il Bot di Studio è una riga della sezione unica, non fissato", !drawn(first.t4, "bot").pinned);
        const tile = await t4ShellSample(ctx, "riquadro", start, state => !!drawn(state, "rail"));
        ctx.verify("la puntina chiede a Studio e il suo catalogo lo rende un riquadro", drawn(tile.t4, "rail").pinned && drawn(tile.t4, "rail").confirmed);
        const back = await t4ShellSample(ctx, "di-nuovo-riga", start, state => !!drawn(state, "bot"));
        ctx.verify("«Rimuovi dai fissati» dal clic destro del riquadro lo riporta fra le righe", !drawn(back.t4, "bot").pinned);
        const studioForm = await t4ShellSample(ctx, "su-studio", start, state => !!state.form);
        ctx.verify("il «+» della sezione unica offre Studio e «Su Studio» apre il suo modulo", studioForm.t4.form.on === pin);
        await t4ShellSample(ctx, "chiuso", start, state => !state.form);
      },
    };
  });
  await runBotPageScenes(scene, t4ShellSample, pictures);
  await runWorkPageScenes(scene);
}
