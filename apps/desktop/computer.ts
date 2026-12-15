import { readFileSync, writeFileSync } from "node:fs";
import { t } from "@cadrega/i18n";
import { OTHER_COMPUTER, shownName } from "../../packages/contracts/src/computers";

/**
 * What a window attached to another Computer may do on this Mac (docs/connect.md, «Cosa può una
 * finestra su un altro Computer»): one table, here, that every entry point of the helper asks.
 *
 * The window runs this Mac's own pages and only data comes from the Computer; still, what the
 * pages do there is on the Computer's behalf, so it starts from nothing. Each power is:
 * - `window`: acts on nothing but this window (its sizes, its theme, its own picture, its own
 *   pages' requests to the shell): allowed, as for any window;
 * - `consent`: touches something of this Mac's (the clipboard's contents, the microphone, this
 *   Mac's browser, a page opened in this Mac's browser): asked once, here, for THIS Computer
 *   (the window's folder is the pairing's, so another Computer is asked again); a no is kept
 *   until the window closes;
 * - `person`: what the person does here picks the place on this Mac (their own «Salva con nome»
 *   dialog, their own drop, the files they choose in this Mac's dialog): allowed, as for any window;
 * - `refused`: this Mac's files, apps and the folder a download lands in; saved passwords; global
 *   shortcuts; signing in to a provider (that is done on the Computer itself); the bridges this Mac
 *   keeps for its own core.
 * For this Mac's own core everything is as it always was.
 *
 * The table is asked by the operations that act on this Mac (powers.ts), each for an `Actor`: who it
 * acts for, made only here.
 *
 * Known from the shell's environment (`CADREGA_COMPUTER`, which the helper inherits) from the
 * start, and from the Connect client's link greeting; once known, never forgotten: a helper is
 * one shell's, and a shell shows one core for its whole life.
 */
export type Power = keyof typeof POWERS;

export const POWERS = {
  window: { rule: "window", what: "agire su questa finestra" },
  "clipboard.read": { rule: "consent", what: "leggere gli appunti di questo Mac" },
  // Delivery 3: the text the person copies on a page of that Computer they hold from here.
  "clipboard.write": { rule: "consent", what: "scrivere negli appunti di questo Mac il testo copiato da una sua pagina" },
  microphone: { rule: "consent", what: "usare il microfono di questo Mac" },
  // Voce & Chiamate 3.5: a video call's camera and a shared screen are this Mac's own calls'
  // (their frames go to this Mac's core): refused to a window on another Computer, whose calls
  // keep their audio on the Mac that calls (docs/features/voice.md). A consent for the
  // microphone never covers them.
  camera: { rule: "refused", what: "usare la videocamera di questo Mac" },
  "screen.share": { rule: "refused", what: "condividere lo schermo di questo Mac in una videochiamata" },
  // Refused, not asked (it was a consent until 2026-11-21): in a window on another Computer the
  // browser's panel is that Computer's browser's, and a page of this Mac's opened in one of its
  // tabs was what could be taken over, closed or moved by what that Computer did. Refused here,
  // where every tab of this Mac's browser is made (browser-host.ts `create`) and every
  // `browser.*` passes, the rule holds whoever asks: a page, the shell, a restored workspace. A
  // consent given before counts for nothing (`granted` reads the rule first).
  browser: { rule: "refused", what: "usare il browser di questo Mac (le sue schede, la cronologia, le sessioni)" },
  "web.open": { rule: "consent", what: "aprire pagine web nel browser di questo Mac" },
  "browser.vault": { rule: "refused", what: "usare le password salvate in questo Mac" },
  files: { rule: "refused", what: "aprire, mostrare o scegliere file e cartelle di questo Mac" },
  "apps.list": { rule: "refused", what: "vedere le app installate su questo Mac" },
  shortcuts: { rule: "refused", what: "registrare scorciatoie globali su questo Mac" },
  "provider.signin": { rule: "refused", what: "accedere a un provider da questo Mac (si accede sul Computer stesso)" },
  "files.chosen": { rule: "person", what: "scrivere un file, o darlo a una pagina, nel posto che la persona sceglie su questo Mac (Salva con nome, il dialogo dei file, un'immagine trascinata fuori)" },
  bridges: { rule: "refused", what: "lavorare per il suo core (disegnare i suoi canvas e le loro anteprime): i ponti sono del core di questo Mac" },
  "computer.admin": { rule: "refused", what: "rendere raggiungibile questo Mac, abbinarlo, aprire, togliere o dimenticare i suoi computer" },
} as const satisfies Record<string, { rule: "window" | "person" | "consent" | "refused"; what: string }>;

/** The phrase a consent or a refusal says, read when the person sees it. */
function powerWhat(power: Power): string {
  switch (power) {
    case "window": return t("desktop.power.window");
    case "clipboard.read": return t("desktop.power.clipboardRead");
    case "clipboard.write": return t("desktop.power.clipboardWrite");
    case "microphone": return t("desktop.power.microphone");
    case "camera": return t("desktop.power.camera");
    case "screen.share": return t("desktop.power.screenShare");
    case "browser": return t("desktop.power.browser");
    case "web.open": return t("desktop.power.webOpen");
    case "browser.vault": return t("desktop.power.browserVault");
    case "files": return t("desktop.power.files");
    case "apps.list": return t("desktop.power.appsList");
    case "shortcuts": return t("desktop.power.shortcuts");
    case "provider.signin": return t("desktop.power.providerSignin");
    case "files.chosen": return t("desktop.power.filesChosen");
    case "bridges": return t("desktop.power.bridges");
    case "computer.admin": return t("desktop.power.computerAdmin");
  }
}

let computer: string | undefined = fromEnvironment(process.env.CADREGA_COMPUTER);

function fromEnvironment(file: string | undefined) {
  if (!file) return undefined;
  try {
    const name = (JSON.parse(readFileSync(file, "utf8")) as { name?: unknown }).name;
    return shownName(name);
  } catch {}
  return OTHER_COMPUTER;
}

/**
 * The Computer told by the Connect client's link greeting, when the shell's environment did not
 * name it. The name the person gave it at pairing (the file CADREGA_COMPUTER names) is kept: the
 * greeting does not replace it, and the client says no name of the Computer's own (client.ts).
 */
export function setComputer(name: string | undefined) {
  if (name !== undefined && !computer) computer = shownName(name);
}

export function remoteComputer() {
  return computer;
}

declare const MADE: unique symbol;
/**
 * Whom an operation on this Mac acts for: this Mac's own core (`computer` undefined) or the Computer
 * a window works on. Made only here (`actor()`): no caller can make one that says «this Mac's own
 * core», and every operation of powers.ts takes one to ask the table for.
 */
export interface Actor {
  readonly computer: string | undefined;
  readonly [MADE]: true;
}
const made = new WeakSet<Actor>();
/** Who the helper acts for now: its window's core, here or on a Computer. */
export function actor(): Actor {
  const who = Object.freeze({ computer }) as Actor;
  made.add(who);
  return who;
}
/** The Computer an actor stands for: its own, or the one known since (once known, never forgotten). */
function computerOf(who: Actor) {
  if (!made.has(who)) throw new Error("Un attore che computer.ts non ha fatto: niente poteri.");
  return who.computer ?? computer;
}

/**
 * What a dialog of this Mac says when it works for a Computer (Astra's fourth reading, FC1): who
 * asks, by the name the person gave the Computer at pairing (never one the Computer says of itself:
 * setComputer), and where the file goes. For this Mac's own core it says nothing: nothing leaves.
 * - `core`: a file chosen for the app's page goes to the Computer (the page sends it to its core);
 * - `frame`: a file chosen for a frame inside the app's page (a widget the Computer sent) goes to it;
 * - `page`: a file chosen for a page of this Mac's browser goes to the document that asked
 *   (`origin`, as it is when the dialog opens), and the tab's page around it when that is another
 *   (`inside`);
 * - `save`: a file of the Computer's is written on this Mac, where the person chooses.
 */
export function dialogMessage(who: Actor, to: { give: "core" } | { give: "frame" } | { give: "page"; origin: string; inside?: string } | { save: true }): string | undefined {
  const name = computerOf(who);
  if (!name) return undefined;
  if ("save" in to) return t("desktop.dialog.fileSavedHere", { name });
  if (to.give === "core") return t("desktop.dialog.fileToComputer", { name });
  if (to.give === "frame") return t("desktop.dialog.fileToFrame", { name });
  const origin = to.origin || t("desktop.dialog.thisPage");
  return to.inside
    ? t("desktop.dialog.fileToPageInside", { name, origin, inside: to.inside })
    : t("desktop.dialog.fileToPage", { name, origin });
}

/** Asks the person, on this Mac, whether the Computer may have a power; main.ts gives the dialog. */
type Ask = (computer: string, what: string) => Promise<boolean>;
let ask: Ask = async () => false;
/** Where yes is kept: the window's folder, which is the pairing's (apps/shell/src/core.rs). */
let consentFile: string | undefined;
const answered = new Map<Power, boolean>();
const asking = new Map<Power, Promise<boolean>>();

export function setConsent(options: { ask: Ask; file: string }) {
  ask = options.ask;
  consentFile = options.file;
  // Answers start from the window's folder: a no given before is not carried here.
  answered.clear();
  try {
    const kept = JSON.parse(readFileSync(options.file, "utf8")) as Record<string, unknown>;
    for (const [power, yes] of Object.entries(kept)) if (power in POWERS && yes === true) answered.set(power as Power, true);
  } catch {}
}

/** Whether the power is there now, without asking: for a check that cannot wait (a permission check). */
export function granted(power: Power, who: Actor): boolean {
  if (!computerOf(who)) return true;
  const { rule } = POWERS[power];
  return rule === "window" || rule === "person" || (rule === "consent" && answered.get(power) === true);
}

/** The power as it is now, or an error that says why not; never asks (a consent not given yet is a no). */
export function needNow(power: Power, who: Actor): void {
  const computer = computerOf(who);
  if (!computer || granted(power, who)) return;
  const { rule } = POWERS[power];
  const what = powerWhat(power);
  throw new Error(rule === "refused" ? t("desktop.power.refused", { computer, what }) : t("desktop.power.notGranted", { computer, what }));
}

/** The power, or an error that says why not; a consent not yet given is asked for, once at a time. */
export async function need(power: Power, who: Actor): Promise<void> {
  const computer = computerOf(who);
  if (!computer) return;
  const { rule } = POWERS[power];
  const what = powerWhat(power);
  if (rule === "window" || rule === "person") return;
  if (rule === "refused") throw new Error(t("desktop.power.refused", { computer, what }));
  if (!answered.has(power)) {
    let pending = asking.get(power);
    if (!pending) {
      pending = ask(computer, what).catch(() => false);
      asking.set(power, pending);
    }
    const yes = await pending;
    asking.delete(power);
    answered.set(power, yes);
    if (yes && consentFile) {
      const kept = Object.fromEntries([...answered].filter(([, value]) => value));
      try {
        writeFileSync(consentFile, JSON.stringify(kept), { mode: 0o600 });
      } catch {}
    }
  }
  if (!answered.get(power)) throw new Error(t("desktop.power.notGranted", { computer, what }));
}

/** What acts on this Mac's files or apps refuses for a core elsewhere, saying why (the `files` row, at once). */
export function localOnly(what: string, who: Actor) {
  const computer = computerOf(who);
  if (computer) throw new Error(t("desktop.localOnly", { what, computer }));
}
