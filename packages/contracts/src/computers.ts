/**
 * Settings › Computer (docs/connect.md, «Il Computer dall'app»): what the page is told and what it
 * may ask, through the window's own helper (the Electron process of this window, `window
 * .cadregaDesktop.computers`). Never through the core's `/rpc`: a paired machine reaches the core
 * through the host, and none of this may be callable from another machine. The helper refuses
 * every operation to a window attached to another Computer (apps/desktop/computer.ts, power
 * `computer.admin`).
 *
 * Words the person reads that the commands also say are here, once, so that the page and the
 * commands (packages/connect) say exactly the same: the half-state above all.
 */

/** The half-state as the window says it (with its cause after it). */
export const HALF_WINDOW = "Il Computer si fida di questo computer, ma qui non è stato salvato nulla: ripeti l'abbinamento";
/** The window does not know whether the Computer trusts it: it never heard. */
export const UNKNOWN_WINDOW = "Qui non è stato salvato nulla, e non si sa se il Computer si fida di questo computer: ripeti l'abbinamento";
/** The half-state as the Computer says it when no «kept» came in time: it does not know, so it never says «failed». */
export const HALF_COMPUTER = "fidato; l'altro computer non ha confermato il salvataggio";
/** The Computer heard «not kept». */
export const NOT_KEPT_COMPUTER = "fidato; l'altro computer non ha salvato nulla: ripeti l'abbinamento";

// ── A computer's name ───────────────────────────────────────────────────────────────────────
/**
 * The ONE rule for a computer's name (GPT-6.2 Astra's eighth reading, finding 5), here once so that
 * every writer can validate and every reader can display safely: Settings' fields (this Mac's name, a Computer's, a
 * visitor's), `identity --name`, `trust --add --name`, a pairing's `--as` and `--name`, a Computer's
 * file, the trust list, the name the other side proposes in a pairing's hello; and the shell's
 * title of a window on another Computer (apps/shell/src/core.rs `computer_name`, the same rule in
 * Rust). 1 to NAME_MAX characters (code points) once trimmed, and none that is a control (Cc,
 * U+0000–U+001F and U+007F–U+009F: Rust's `char::is_control`), a format character (FORMAT_CHARACTERS,
 * Unicode's Cf: the bidirectional marks, embeddings, overrides and isolates among them), a lone
 * surrogate (Cs, which a Rust string cannot hold), or the line or paragraph separator (U+2028,
 * U+2029): one line, read in the order it was typed.
 */
export const NAME_MAX = 64;
/**
 * Unicode's format characters (Cf, Unicode 17), as inclusive ranges: listed rather than named by
 * category so that the shell's title (Rust has no general category) refuses exactly these.
 */
export const FORMAT_CHARACTERS: ReadonlyArray<readonly [number, number]> = [
  [0xad, 0xad], [0x600, 0x605], [0x61c, 0x61c], [0x6dd, 0x6dd], [0x70f, 0x70f], [0x890, 0x891], [0x8e2, 0x8e2],
  [0x180e, 0x180e], [0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x206f], [0xfeff, 0xfeff],
  [0xfff9, 0xfffb], [0x110bd, 0x110bd], [0x110cd, 0x110cd], [0x13430, 0x1343f], [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a], [0xe0001, 0xe0001], [0xe0020, 0xe007f],
];
const point = (c: number) => `\\u{${c.toString(16)}}`;
const NOT_IN_A_NAME_CLASS = `[\\p{Cc}\\p{Cs}\\u2028\\u2029${FORMAT_CHARACTERS.map(([a, b]) => (a === b ? point(a) : `${point(a)}-${point(b)}`)).join("")}]`;
const NOT_IN_A_NAME = new RegExp(NOT_IN_A_NAME_CLASS, "u");
const NOT_IN_A_NAME_ALL = new RegExp(NOT_IN_A_NAME_CLASS, "gu");
/** The name `value` stands for (trimmed), or nothing: the check for every new name. */
export function computerName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  const length = [...name].length;
  return length >= 1 && length <= NAME_MAX && !NOT_IN_A_NAME.test(name) ? name : undefined;
}
/** The rule as the commands say it. */
export const NAME_RULE = `a name of 1 to ${NAME_MAX} characters, not only spaces, with no control, format (bidirectional among them) or line-separating character`;
/** The rule as the app says it. */
export const NAME_RULE_SAID = `un nome da 1 a ${NAME_MAX} caratteri, non solo spazi, senza caratteri di controllo, di direzione del testo o di a capo`;
/** What is wrong with a typed name, as the page says it under its field; nothing when it is a name. */
export function nameProblem(text: string): string | undefined {
  const name = text.trim();
  if (!name) return "Scrivi un nome.";
  if (NOT_IN_A_NAME.test(name)) return "Un nome sta su una riga, senza caratteri di controllo o di direzione del testo.";
  if ([...name].length > NAME_MAX) return `Al massimo ${NAME_MAX} caratteri.`;
  return undefined;
}
export const OTHER_COMPUTER = "un altro Computer";
/**
 * A name from a stored record or a proposal, made safe to display: every character the rule refuses becomes a space, spaces run together, it is cut
 * at NAME_MAX characters; OTHER_COMPUTER when nothing is left.
 */
export function shownName(value: unknown): string {
  const text = typeof value === "string" ? value.replace(NOT_IN_A_NAME_ALL, " ").replace(/\s+/g, " ").trim() : "";
  return computerName([...text].slice(0, NAME_MAX).join("")) ?? OTHER_COMPUTER;
}

// ── When a Computer was last seen ─────────────────────────────────────────────────────────
/**
 * The ONE rule for when a Computer was last seen, in words read at a glance (guscio-centrale.md
 * §23.4): «oggi alle 9:40», «ieri alle 18:40», «lunedì» within the week, else «il 3 novembre» (with
 * its year when it is not this one's), «l'8 novembre», «il 1º novembre». Settings › Computer says it
 * here, the shell's sidebar in Rust (apps/shell/src/seen.rs `when`, `words`), tied by SHARED VECTORS
 * (fixtures/seen-words.json, read by both test suites).
 *
 * Days are the person's calendar days. Each moment is read with the offset from UTC its zone had at
 * that moment (minutes east): a Computer seen before the clocks went back is still seen «sabato», and
 * at the hour its clock said then. The rule takes the offsets as numbers so that both sides compute
 * the same from the vectors; `lastSeen` gives this process's zone (the shell reads its zone with the
 * C library's `localtime_r`).
 */
const MONTHS = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
/** By `getUTCDay`: Sunday first. */
const WEEKDAYS = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];
const DAY = 86_400_000;

/** When `at` was, seen from `now`: the words after «visto». */
export function seenWhen(at: number, now: number, atOffset: number, nowOffset: number): string {
  const here = new Date(at + atOffset * 60_000);
  const there = new Date(now + nowOffset * 60_000);
  const days = Math.floor(there.getTime() / DAY) - Math.floor(here.getTime() / DAY);
  const time = `${here.getUTCHours()}:${String(here.getUTCMinutes()).padStart(2, "0")}`;
  if (days === 0) return `oggi alle ${time}`;
  if (days === 1) return `ieri alle ${time}`;
  if (days >= 2 && days <= 6) return WEEKDAYS[here.getUTCDay()];
  const day = here.getUTCDate();
  // «il 3», «il 1º», and before a vowel's sound «l'8», «l'11».
  const article = day === 1 ? "il 1º" : day === 8 || day === 11 ? `l'${day}` : `il ${day}`;
  const year = here.getUTCFullYear() === there.getUTCFullYear() ? "" : ` ${here.getUTCFullYear()}`;
  return `${article} ${MONTHS[here.getUTCMonth()]}${year}`;
}

/** «visto …», or «mai visto» for a Computer never seen. */
export function seenWords(at: number | undefined, now: number, atOffset: number, nowOffset: number): string {
  return at === undefined || !Number.isFinite(at) ? "mai visto" : `visto ${seenWhen(at, now, atOffset, nowOffset)}`;
}

/** The same, in this process's own zone. */
export function lastSeen(at: number | undefined, now = Date.now()): string {
  const offset = (t: number) => -new Date(t).getTimezoneOffset();
  return seenWords(at, now, at === undefined ? 0 : offset(at), offset(now));
}

/**
 * Which road a Computer was reached by: `direct`, an address set by hand in its pairing file;
 * `bridge`, the relay; `lan`, a private address of this house that the Computer itself gave this
 * Mac inside an authenticated channel (docs/connect.md, «La strada diretta»).
 */
export type Road = "direct" | "bridge" | "lan";

/**
 * A paired Computer's state: four facts kept apart, never folded into one. Reachability says
 * whether a channel opened and by which road; access whether that Computer let this one in;
 * version whether the two can talk; freshness when each was last known.
 */
export interface ComputerStatus {
  reach: {
    state: "unknown" | "connecting" | "reachable" | "unreachable";
    road?: Road;
    /** The last authenticated contact (its key proven), ms since 1970. */
    lastContact?: number;
    /** When this state was found. */
    checkedAt?: number;
    /** Delivery 2: since when it is in this state («da quando»), set by the broker when the state changed. */
    since?: number;
    /** Why it is not reachable, in a few words (the bridge not set, no answer…). */
    why?: string;
  };
  access: {
    /**
     * `ok`: let in, now or at the last contact. `unconfirmed`: refused or not answered, which
     * proves nothing (a ticket refused by the bridge, a closed connection). `removed`: said by
     * that Computer itself, inside a channel whose key was proven (authenticated evidence only).
     * `unreadable`: this Mac cannot read its pairing file, so nothing about it is known.
     * `unknown`: not confirmed yet: no check since this window started (GPT-6.2 Astra's R9).
     */
    state: "ok" | "unconfirmed" | "removed" | "unreadable" | "unknown";
    since?: number;
  };
  version: {
    /** Compared on the whole builds (the bundles' bytes), never on their readable labels. */
    state: "same" | "other" | "unknown";
    /** This Mac's, readable (the app's version) with its build. */
    here: string;
    /** The other's, as it said it in its hello. */
    there?: string;
    /** The side to update when the broker refuses a different wire. */
    older?: "here" | "there";
  };
}

/** A Computer this Mac pairs with («Altri computer»). */
export interface PairedComputer {
  /** Its key's fingerprint: the pairing's identity, never shown. */
  id: string;
  /** The name the person gave it here. */
  name: string;
  pairedAt?: number;
  /** A window on it is open now. */
  open: boolean;
  /**
   * Hidden from this window's sidebar, as its shell last said (its own presentation,
   * apps/shell/src/computers_view.rs): the tile says so, with «Mostra». Never said where no shell
   * said it.
   */
  hidden?: boolean;
  /**
   * The last «Apri» that did not open: the window ended within its first seconds, with this exit
   * code (null: a signal) and the line it said, if any. Gone at the next «Apri».
   */
  notOpened?: { at: number; code: number | null; said?: string };
  status: ComputerStatus;
  /**
   * The road a window on it is on now, as that window's own process says it (packages/connect/src/meter.ts,
   * its state file, read only while that process lives): null between two sessions. Said only once
   * the session on that road was verified and is ready to serve the chat.
   */
  live?: { road: Road | null; since?: number };
  /**
   * The road its chats in this Mac's single window are on now (the single window's helper's client,
   * `client --helper`), as that process says it, apart from a window's: null between two sessions.
   */
  inWindow?: { road: Road | null; since?: number };
  /**
   * Its screen seen from here («Schermo»; docs/connect.md, «Lo schermo di un Computer»), while a
   * viewing exists: `starting` (the viewing process is starting, the Computer asked), `ready` («visore
   * avviato»: the Computer let it in, Screen Sharing is opened on its local port), `active`
   * («collegamento attivo»: Screen Sharing connected and was verified).
   */
  screen?: { state: "starting" | "ready" | "active" | "waiting" };
  /** How the last viewing ended, until the next «Schermo»; `after`, for `later`: the seconds the Computer said. */
  screenEnd?: { at: number; why: ScreenEnd; after?: number };
}

export type ScreenWatchState = "opening" | "open" | "waiting";

/** A computer that may come in here («Chi può entrare»). */
export interface Visitor {
  id: string;
  name: string;
  pairedAt: number;
  /** Its last session here, ms since 1970. */
  lastSeen?: number;
  /** «<nome> può controllare lo schermo»: the consent, chosen on this Computer; absent or false is off (the default). */
  screen?: boolean;
  /** This Mac's screen is reserved for the peer while it opens, carries a connection or waits for another. */
  watching?: ScreenWatchState;
}

/**
 * Cadrega's own relay (docs/connect.md, «The default relay»): the bridge a Computer uses until its owner names
 * another. The Worker of services/relay as it is in `services/relay/deploy/` (its SHA-256 in
 * `SHA256SUMS`), in the EU jurisdiction, with no accounts and no logs; it carries only the bytes two
 * Computers sealed for each other. Said here once, an origin as `relayOrigin` keeps it, so that the
 * settings (packages/connect/src/app-files.ts), the command line (packages/core/src/cli.ts) and the
 * page (Settings › Computer › Avanzate) name the same one. Naming it dials nothing: a Computer goes
 * to its bridge only once «Raggiungibile» is on or a pairing is asked.
 */
export const DEFAULT_RELAY_URL = "wss://relay.cadrega.app";

/**
 * This Mac as the page shows it («Questo Mac»). Reachable while Cadrega is open on this Mac, and
 * not after: the host is a child of this Mac's core, started and stopped with the switch, and it
 * ends when Cadrega quits (docs/connect.md, «Il Computer dall'app»).
 */
export interface ThisMac {
  /** The switch, as saved. */
  reachable: boolean;
  /**
   * What is true now, as the core says it, and only when the core's word names the revision of the
   * settings saved now (GPT-6.2 Astra's F1: apps/desktop/computers.ts `stateOf`): `off` (no host
   * runs; said only on the core's word that it has ended); `starting` (on, asked, not confirmed
   * yet); `stopping` (off, asked, not confirmed yet: other Computers may still come in);
   * `no-answer` (an ask failed, or no confirmation came in time: what runs is not known; asked
   * again, 1 s doubling to 30 s);
   * `connecting` (the host runs and dials out to the bridge); `reachable` (the bridge knows this
   * Mac's room); `no-bridge` (on, but no bridge's address: no host runs, nobody can come in);
   * `error` (said in `error`).
   */
  state: "off" | "starting" | "stopping" | "no-answer" | "connecting" | "reachable" | "no-bridge" | "error";
  error?: string;
  /** The name this Mac proposes to others when pairing. */
  name: string;
  /** The bridge's address (a local setting): Cadrega's own (`DEFAULT_RELAY_URL`) until another is saved; none once the person cleared it. */
  bridge: string | null;
  /**
   * The direct road on this Mac (docs/connect.md, «La strada diretta»): listening on its private
   * addresses while reachable, and trying a Computer's before the bridge. On unless switched off.
   */
  direct: boolean;
  /**
   * The bridge this Mac's room is on, if it has one (its room file): another bridge saved moves the
   * room there, and every computer that may come in must pair again (GPT-6.2 Astra's S2).
   */
  room?: string | null;
}

export interface ComputersView {
  thisMac: ThisMac;
  visitors: Visitor[];
  /** True when the core answered the screen status read, including when there is no connection. */
  screenWatchingKnown?: boolean;
  computers: PairedComputer[];
  /** Pairing ends the person has still to see (GPT-6.2 Astra's T5), oldest first. */
  outcomes: PendingOutcome[];
  /** What this Computer offers the other Computers to work on (docs/connect.md, «Lavorare su un progetto di un altro Computer»). */
  projects?: ProjectsOffer;
  /** Delivery 2, «Cartelle per gli altri computer», on this Computer's own page only. */
  folders?: FoldersOffer;
  /** Delivery 3, «Browser da altri Computer», on this Computer's own page only: off by default. */
  browserFromOthers?: boolean;
  /** Delivery 4, «Lavori da altri Computer», on this Computer's own page only: off by default. */
  jobsFromOthers?: boolean;
}

/**
 * Delivery 2: where on this Computer a paired Computer may browse, choose and create folders, on this
 * Computer's own page only (written by its own window alone, in connect/settings.json). Besides its
 * projects' folders (always), `cadrega` (the «Cadrega projects» folder, made at the first folder
 * created into it) and the parent folders added here.
 */
export interface FoldersOffer {
  /**
   * The «Cadrega projects» folder's whole path, and whether it exists yet, as this Computer's core
   * decides it (only the core is given the installation's layout); null while the core does not say
   * (not connected, or no answer within 2 s) or when the layout gives none.
   */
  cadrega: { path: string; made: boolean } | null;
  /** The parents added here, each with whether it is still the same folder (a folder replaced under its name is not). */
  added: Array<{ path: string; name: string; present: boolean }>;
}

/** «Progetti per gli altri computer», on this Computer's own page only. */
export interface ProjectsOffer {
  /** Where new clones go: the one chosen, else the default (made at first use). */
  destination: string;
  /** Whether the person chose it (else it is the default). */
  chosen: boolean;
  /** The GitHub owners or organisations whose repositories the other Computers may clone here; none: no clone. */
  cloneOwners: string[];
  /** The checkouts of this Mac adopted for the other Computers. */
  adopted: Array<{ path: string; name: string; repository: string }>;
}

/** One pairing in progress, on either side. */
export type PairingSide = "offer" | "accept";

/** What a pairing says to the page, in order. Every one carries its pairing's `id`. */
export type PairingEvent =
  /** Offer: the code, shown only once the bridge took it, and until when it serves. */
  | { id: string; kind: "code"; code: string; expiresAt: number }
  /** Offer: someone typed the code (the other side reached the bridge). Accept: the Computer was found. */
  | { id: string; kind: "joined" }
  /** Both: the four words to compare; answer with `answer(id, yes)`. */
  | { id: string; kind: "words"; words: string[] }
  /** Both: the other side's own answer, as soon as it came. */
  | { id: string; kind: "their-answer"; yes: boolean }
  /** Both: the name the other side proposes for itself. */
  | { id: string; kind: "their-name"; name: string }
  /**
   * The end. `paired`: both kept it. `trusted-unconfirmed` (offer): this Mac trusts the other,
   * which did not confirm its save (HALF_COMPUTER). `trusted-not-kept` (offer): it said it saved
   * nothing (NOT_KEPT_COMPUTER).
   */
  | { id: string; kind: "done"; outcome: "paired" | "trusted-unconfirmed" | "trusted-not-kept"; other: { id: string; name: string } }
  | { id: string; kind: "failed"; reason: PairingFailure; message: string };

/**
 * Why a pairing ended without pairing. `half` (accept): the Computer trusts this Mac but nothing
 * was saved here (HALF_WINDOW, with its cause in `message`); `unknown` (accept): nothing saved here,
 * and whether the Computer trusts this Mac is not known (UNKNOWN_WINDOW).
 */
export type PairingFailure =
  | "no-bridge"
  | "not-reachable-here"
  | "bridge-unreachable"
  | "code-invalid"
  | "code-unknown"
  | "code-in-use"
  | "expired"
  | "no-here"
  | "no-there"
  | "lost"
  | "not-trusted"
  | "half"
  | "unknown"
  | "name-invalid"
  | "cancelled"
  | "error";

/**
 * A pairing's end that asks the person to act, with its side: `failed` half or unknown (pair
 * again), `done` trusted-unconfirmed or trusted-not-kept. The helper keeps it until the page has
 * shown it and the person has seen it (`seen`): leaving Settings, or a sheet closed before the end
 * came, loses nothing (GPT-6.2 Astra's T5).
 */
export interface PendingOutcome {
  id: string;
  side: PairingSide;
  end: Extract<PairingEvent, { kind: "done" | "failed" }>;
}
/** Whether a pairing event is an end the person must see. */
export function asksThePerson(event: PairingEvent): event is PendingOutcome["end"] {
  return (event.kind === "failed" && (event.reason === "half" || event.reason === "unknown")) || (event.kind === "done" && event.outcome !== "paired");
}

/** What the page may ask of the window's helper. Every promise rejects with a message the page can show. */
export interface ComputersBridge {
  /** Everything the page shows; reads only, creates nothing. */
  view(): Promise<ComputersView>;
  /** The switch. The answer says what is true once the core has started or stopped the host. */
  setReachable(on: boolean): Promise<ThisMac>;
  /** The bridge's address (`wss://…`, Cadrega's own or the person's), or none: none is kept as none, never read as the default again. */
  setBridge(url: string | null): Promise<ThisMac>;
  /** The direct road on this Mac, on or off. The answer says what is true once the core has applied it. */
  setDirect(on: boolean): Promise<ThisMac>;
  /** The name this Mac proposes to others. */
  setName(name: string): Promise<ThisMac>;
  /** «Rimuovi»: this computer may no longer come in; a session of its open now is cut. */
  removeVisitor(id: string): Promise<void>;
  renameVisitor(id: string, name: string): Promise<void>;
  /** «Dimentica»: the pairing file, that Computer's consents and its window folder here go. */
  forget(id: string): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  /** «Cartella dei cloni»: a folder of this Mac (checked: folder-rule.ts `admitDestination`), or null for the default. */
  setCloneDestination(path: string | null): Promise<void>;
  /** «Gli altri computer possono clonare qui da GitHub»: for these owners or organisations; none turns it off. */
  setCloneOwners(owners: string[]): Promise<void>;
  /**
   * Delivery 2, «Cartelle per gli altri computer»: a parent folder of this Mac, chosen with this
   * Mac's own folder picker, added as a root (core/folder-rule.ts `admitAddedRoot`: an existing
   * directory, not a link nor reached through one, no hidden folder in its path, not reserved nor
   * inside a reserved place, not the disk's root nor a folder holding the home folder; kept with its
   * device and inode). At most 64. A folder inside one already added is refused (it is reachable
   * already); a folder holding some already added takes their place (they stay reachable through
   * it); the same folder again is saved again with the directory it is now. Refused with its reason
   * in words; only from this Computer's own window (power `computer.admin`, never a window on another
   * Computer). The core is told at once.
   */
  addFolderRoot?(path: string): Promise<void>;
  /** Takes a folder added here off the list; the folder itself is never touched. Only from this Computer's own window. */
  removeFolderRoot?(path: string): Promise<void>;
  /**
   * Delivery 3, «Browser da altri Computer»: whether paired Computers may see and use this Computer's
   * browser. Only from this Computer's own window (power `computer.admin`, `localOnly`); off ends
   * every picture and every hold from elsewhere at once.
   */
  setBrowserFromOthers?(on: boolean): Promise<void>;
  /**
   * Delivery 4, «Lavori da altri Computer» (t4-decisioni.md §1): whether agents of paired Computers
   * may start jobs here. Only from this Computer's own window (power `computer.admin`, `localOnly`);
   * off refuses new jobs while jobs already started keep going.
   */
  setJobsFromOthers?(on: boolean): Promise<void>;
  /** «Adotta un progetto per gli altri computer»: a checkout of this Mac whose origin is on GitHub. */
  adopt(path: string): Promise<void>;
  unadopt(path: string): Promise<void>;
  /** «Apri»: that Computer in a window of its own. */
  open(id: string): Promise<void>;
  /** Finds out a Computer's state now (all of them without `id`). */
  check(id?: string): Promise<void>;
  /** «Mostra» on a Computer hidden from the sidebar: the shell lists it again; the view says so once it has (`hidden`). */
  show(id: string): Promise<void>;
  /** This Mac shows a code («Abbina un computer»). Needs the switch on and the host connected. */
  offer(): Promise<{ id: string }>;
  /** This Mac types the code a Computer shows («Aggiungi»). */
  accept(code: string): Promise<{ id: string }>;
  /** The person's answer to the words of pairing `id`. */
  answer(id: string, yes: boolean): Promise<void>;
  cancel(id: string): Promise<void>;
  /** The person has seen the end of pairing `id` (the page showed it): the helper lets it go. */
  seen(id: string): Promise<void>;
  /**
   * On this Computer: «<nome> può controllare lo schermo». Off also ends that computer's viewing, and
   * answers once the host has confirmed its sockets closed.
   */
  setScreen(id: string, on: boolean): Promise<void>;
  /** On this Computer: «Interrompi». The consent is taken away first, then the viewing ended, confirmed by the host. */
  stopScreen(id: string): Promise<void>;
  /** On this Mac: «Schermo», that Computer's screen in macOS's Screen Sharing, through Cadrega's channel. */
  openScreen(id: string): Promise<void>;
  /** On this Mac: «Chiudi»; answers once the viewing process has ended. */
  closeScreen(id: string): Promise<void>;
  /** Pairing events and a changed view (`{ kind: "view" }`): the page reads `view()` again. */
  subscribe(listener: (event: PairingEvent | { kind: "view" }) => void): () => void;
}

/** A typed code as the person means it: any case, dashes and spaces, O for 0 and I or L for 1. */
export const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export function normalizeTypedCode(text: string, length = 10) {
  const code = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return code.length === length && [...code].every((c) => CODE_ALPHABET.includes(c)) ? code : undefined;
}

/**
 * The screen of a Computer (docs/connect.md, «Lo schermo di un Computer»), in the words the page says
 * on both Macs. They promise only what happens: macOS asks the Computer's password, Cadrega never
 * sees nor keeps it; closing closes Cadrega's access, never Screen Sharing's window nor what was seen.
 */
export type ScreenEnd =
  | "off"
  | "busy"
  | "no-service"
  | "not-apple"
  | "unverified"
  | "closing"
  | "later"
  | "unsupported"
  | "unreachable"
  | "key"
  | "no-viewer"
  | "not-reconnected"
  | "not-viewer"
  | "viewer-unverified"
  | "closed"
  | "ended"
  | "stopped"
  | "lost"
  | "error";

export const SCREEN_CLOSED = "Accesso schermo tramite Cadrega chiuso";
/** The switch on the Computer, for one computer of «Chi può entrare». */
export const screenSwitch = (name: string) => `${name} può controllare lo schermo`;
export const SCREEN_SWITCH_SAY =
  "Chi controlla lo schermo agisce come l'utente collegato a questo Mac, e Condivisione schermo può passare appunti e file. L'autenticazione è di macOS: Cadrega non vede e non tiene nome utente e password.";
/** The state of the screen connection on the Computer. */
export function watchingSay(name: string, state: ScreenWatchState) {
  if (state === "waiting") return `Schermo in attesa per ${name}`;
  if (state === "open") return `Collegamento schermo aperto per ${name}`;
  return `${name} sta aprendo lo schermo`;
}
/** The Computer's «Interrompi», confirmed by its host. */
export const stoppedSay = (name: string) => `${SCREEN_CLOSED} per ${name}. Il permesso è tolto: per lasciarlo entrare di nuovo, riaccendi «${screenSwitch(name)}».`;
/** A stop the host did not confirm in time. */
export const STOP_UNCONFIRMED = "La chiusura dello schermo non è stata confermata: il permesso è tolto, ma non si sa se il collegamento è già chiuso. Riprova «Interrompi».";
/** This Mac's states of a viewing. */
export const SCREEN_STATE_SAY = { starting: "si apre…", ready: "visore avviato", active: "collegamento attivo", waiting: "in attesa di Condivisione schermo" } as const;
/** Said beside «Schermo» on this Mac. */
export const screenPasswordSay = (computer: string) => `L'autenticazione su ${computer} è di macOS: Cadrega non vede e non tiene nome utente e password. Solo Condivisione schermo standard (non «Alte prestazioni»).`;

/** How a viewing ended, on this Mac; `after`, for `later`: the seconds the Computer said (rounded up). */
export function screenEndSay(why: ScreenEnd, computer: string, after?: number): string {
  switch (why) {
    case "later":
      return after ? `Lo schermo di ${computer} si potrà riaprire tra ${after === 1 ? "un secondo" : `${after} secondi`}.` : `Lo schermo di ${computer} si potrà riaprire tra poco.`;
    case "off":
      return `${computer} non ha dato a questo Mac il controllo dello schermo. Su ${computer}, in Impostazioni › Computer › Chi può entrare, accendi «… può controllare lo schermo» per questo Mac.`;
    case "busy":
      return `Lo schermo di ${computer} è già aperto da un altro computer.`;
    case "no-service":
      return `Servizio schermo non raggiungibile su ${computer}. Su ${computer} accendilo in Impostazioni di Sistema › Generali › Condivisione › Condivisione schermo.`;
    case "not-apple":
      return `Su ${computer} la porta dello schermo non è quella di Condivisione schermo di macOS: non aperto.`;
    case "unverified":
      return `Su ${computer} non si è potuto verificare il servizio schermo: non aperto.`;
    case "closing":
      return `${computer} sta chiudendo Cadrega: lo schermo non si apre.`;
    case "unsupported":
      return `Il Cadrega di ${computer} non sa ancora mostrare lo schermo: aggiornalo.`;
    case "unreachable":
      return `${computer} non si raggiunge ora: lo schermo non si apre.`;
    case "key":
      return `La chiave di ${computer} non è quella abbinata: niente aperto.`;
    case "no-viewer":
      return `Condivisione schermo non si è collegata in tempo. ${SCREEN_CLOSED}.`;
    case "not-reconnected":
      return `Condivisione schermo non si è ricollegata. ${SCREEN_CLOSED}.`;
    case "not-viewer":
      return `Un'altra app ha provato a collegarsi al posto di Condivisione schermo ed è stata rifiutata. ${SCREEN_CLOSED}.`;
    case "viewer-unverified":
      return `Non si è potuto verificare chi ha aperto il collegamento allo schermo di ${computer}: non è passato nulla. ${SCREEN_CLOSED}.`;
    case "closed":
      return `${SCREEN_CLOSED}.`;
    case "ended":
      return `La sessione di Condivisione schermo è finita. ${SCREEN_CLOSED}.`;
    case "stopped":
      return `${computer} ha chiuso l'accesso al suo schermo. ${SCREEN_CLOSED}.`;
    case "lost":
      return `Il collegamento con ${computer} si è interrotto. ${SCREEN_CLOSED}.`;
    default:
      return `Lo schermo non si è aperto. ${SCREEN_CLOSED}.`;
  }
}
