// The shell's picture path is a single script word. Stage in the round's fresh short temp
// directory and publish into its audit directory (whose name may contain spaces or ';').
import { copyFileSync, constants, statSync } from "node:fs";
import { join } from "node:path";

export const panelPictures = ["bot-davanti", "bot-pannello", "bot-impostazioni"];
export const windowPictures = [...panelPictures, "bot-risposta", "bot-lavori"];

export function botPictures(scratch, evidence, names) {
  const confirmed = new Set();
  const reasons = new Map();
  const file = (dir, name) => join(dir, name + ".png");
  const staged = new Map(names.map(name => [file(scratch, name), name]));
  const complete = new Set();
  return {
    hear(line) {
      const match = /picture\.layers (.+): (\d+)\/(\d+)$/.exec(line);
      if (!match) {
        const failed = /picture (.+?): (.*not taken)$/.exec(line);
        if (failed && staged.has(failed[1])) reasons.set(staged.get(failed[1]), failed[2]);
        return;
      }
      const name = staged.get(match[1]);
      if (!name || !confirmed.has(name)) return;
      if (Number(match[2]) > 0 && match[2] === match[3]) complete.add(name);
      else reasons.set(name, `livelli disegnati ${match[2]}/${match[3]}`);
    },
    steps(name) { return ["wait 600", "picture " + file(scratch, name)]; },
    confirm(name) { confirmed.add(name); },
    miss(name, why) { reasons.set(name, why); },
    report(print = console.log) {
      return names.map(name => {
        const source = file(scratch, name), path = file(evidence, name);
        let reason = reasons.get(name);
        if (!reason && !confirmed.has(name)) reason = "vista non confermata";
        if (!reason && !complete.has(name)) reason = "acquisizione non confermata";
        if (!reason) {
          try {
            if (!statSync(source).size) throw new Error("file vuoto");
            copyFileSync(source, path, constants.COPYFILE_EXCL);
          } catch (error) { reason = error.code ?? error.message; }
        }
        print(reason ? `Foto mancante (${reason}) — ${path}` : `Foto salvata — ${path}`);
        return reason ? { path, reason } : { path };
      });
    },
  };
}

// One shown composer and the matching Bot transcript, past its loading frame. Zero is valid
// for the empty Bot. For the answer the caller supplies the completed turn's positive outcome.
export function botPictureReady(shell, composer, pin, chat, outcome, pill) {
  const front = `${pin}/chat/${chat}`;
  const painted = shell?.t4?.botPaintedOutcome;
  return shell?.front === front && !shell.pending && !shell.open &&
    (!pill || shell.t4?.botPill === "bot-pill:" + front) &&
    shell.page === "composer@" + pin && composer?.page?.split("#")[0] === shell.page && composer.chat === chat && composer.shown &&
    Number.isSafeInteger(painted) && painted >= outcome;
}

// An optional watch has its own, shorter deadline. Always release the script, even when the
// view never settled; only a confirmed view's scratch file can enter the printed evidence.
export async function watchBotPicture({ pictures, name, observed, label, pin, chat, outcome, until, release }) {
  try {
    await until(() => botPictureReady(observed.get("shell", label), observed.get("page", label), pin, chat, outcome, name === "bot-davanti"));
    pictures.confirm(name);
    return true;
  } catch {
    pictures.miss(name, "timeline o fascia non confermata");
    return false;
  } finally {
    release();
  }
}
