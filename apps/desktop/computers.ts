import { t } from "@cadrega/i18n";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, watch, type FSWatcher } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { homedir as homeOf } from "node:os";
import { adoptedWriter, FOLDER_ROOTS_ADDED_MAX, type ProjectsSettings } from "../../packages/connect/src/app-files";
import { COMPUTER_ID, githubRepository } from "../../packages/contracts/src/projects";
import { admitAddedRoot, admitDestination } from "../../packages/core/src/folder-rule";
import { destinationReserved } from "../../packages/core/src/reserved";
import { defaultChatsRoot, defaultCloneDestination } from "../../packages/core/src/chat-workspace";
import type { ComputerStatus, ComputersView, FoldersOffer, PairedComputer, PairingEvent, PairingFailure, ThisMac, Visitor } from "../../packages/contracts/src/computers";
import { asksThePerson, HALF_WINDOW, NAME_RULE_SAID, OTHER_COMPUTER, normalizeTypedCode, STOP_UNCONFIRMED, UNKNOWN_WINDOW, type PendingOutcome, type ScreenEnd } from "../../packages/contracts/src/computers";
import { readScreenEvent } from "../../packages/connect/src/screen";
import { createInterface } from "node:readline";
import type { HostState, ScreenWatch } from "../../packages/core/src/connect-host";
import { buildOf, releaseOf } from "../../packages/core/src/resident";
import { PEER_JOBS_SWITCHED } from "../../packages/contracts/src/peer";
import { WIRE_VERSION } from "../../packages/contracts/src/wire";
import { PAIRING_TTL } from "../../services/relay/src/protocol";
import { computersDir, connectSettingsWriter, contacts, identityDir, pairedComputers, pairingSeen, recordIfStillPaired, thisMacName, appliedValues, type ConnectSettings } from "../../packages/connect/src/app-files";
import { computerName, saveComputer } from "../../packages/connect/src/computer-file";
import { acceptPairing, offerPairing } from "../../packages/connect/src/pairing";
import { probeComputer, readableVersion, type Probe } from "../../packages/connect/src/probe";
import { liveRoad, type RoadState } from "../../packages/connect/src/meter";
import { RelayRefused } from "../../packages/connect/src/relay-socket";
import { readRoom, relayOrigin } from "../../packages/connect/src/room";
import { allowScreen, forgetDevice, readScreen, readSeen, readTrust, renameDevice } from "../../packages/connect/src/trust";

/**
 * Pairing ends kept for the person, at most, counting the pairings still under way (each may end
 * with one). None is ever dropped unseen (GPT-6.2 Astra's F3, the owner's rule 7): at this many,
 * a new pairing is refused until the person has seen one.
 */
const MAX_OUTCOMES = 32;
export function outcomesFull() {
  return t("desktop.computers.outcomesFull");
}

/** How long the core may take to confirm a saved revision before the page says it did not («no-answer»). */
export const CONFIRM_PATIENCE_MS = 10_000;
/** The asks again, until the core confirms the revision saved: 1 s, doubling, at most 30 s. */
const askAgainIn = (tries: number) => Math.min(30_000, 1000 * 2 ** Math.max(0, tries - 1));

/**
 * Settings › Computer, served by this window's helper (packages/contracts/src/computers.ts): what
 * the page reads and does, over private IPC from the app's own page and nothing else (main.ts
 * checks the sender, power `computer.admin` refuses a window on another Computer). Nothing here is
 * a route of the core: a paired machine reaches the core through the host, never this.
 *
 * This helper is the one writer of Connect's settings (app-files.ts `connectSettingsWriter`). The
 * host is the CORE's child (packages/core/src/connect-host.ts): at each connection of the private
 * desktop link and after each change this helper asks the core to reconcile, whatever the switch
 * says, and says what the core answers, or that it did not answer. With the
 * switch off and nothing paired, `view` reads no file that is not there and starts no process,
 * socket or timer.
 */
export interface ComputersOptions {
  data: string;
  /** dist/core/core.mjs, beside this helper's bundle: this Mac's build. */
  coreBundle: string;
  /** The shell's executable (CADREGA_SHELL_EXE), to open a Computer in a window of its own. */
  shell?: string;
  /** Windows and Linux, no shell: a Computer opens in a standalone Electron window of its own (standalone.ts). */
  standaloneWindows?: boolean;
  /** This Mac's core, over the desktop link (main.ts `coreConnect`). */
  core: CoreConnect;
  /**
   * What acts on this Mac beyond reading and writing Connect's own files: powers.ts's operations,
   * each asking the table first (power `computer.admin`), bound by main.ts to this window's actor.
   */
  powers: {
    /** A window on the Computer of that key (`--computer <key>`); `said`: what it said before it was up. */
    openWindow(key: string): Promise<ChildProcess & { said?: () => string; started?: Promise<void> }>;
    /** «Dimentica»'s files; refused while a process still uses that Computer's profile (after `patience` ms). */
    removeFiles(pin: string, name: string, patience?: number): Promise<void>;
    /** At the start: a «Dimentica» an interruption left halfway, finished. */
    finishForgetting(): Promise<void>;
    /** «Schermo»: the viewing process of that Computer's screen, on this helper's life line (its stdin). */
    startScreen?(key: string): Promise<ChildProcess>;
    /** macOS's Screen Sharing app, by its path, on the viewing's local port. */
    showScreen?(port: number): Promise<void>;
  };
  send: (event: PairingEvent | { kind: "view" }) => void;
  /**
   * A pairing may have been saved or removed here («Aggiungi», «Dimentica»), however it ended: this
   * window's shell is told (`computers.changed`), and reads the pairings again from the files to
   * start or end this installation's broker (apps/shell/src/broker). It decides from the files,
   * never from this word.
   */
  pairingsChanged?: () => void;
  /** Delivery 3: «Browser da altri Computer» written here (browser-remote-host.ts `switched`). */
  browserSwitched?: (on: boolean) => void;
  /** Delivery 4, «Lavori da altri Computer»: told when switched in Settings › Computer. */
  jobsSwitched?: (on: boolean) => void;
  /** «Dimentica» about to begin: the shell's window lets go of that Computer first (its helper, client and window held). */
  releaseComputer?: (pin: string) => void;
  /** That «Dimentica» has ended, done or not: the shell's window may start that Computer again (still paired). */
  releaseEnded?: (pin: string) => void;
  /**
   * This window's shell, if it is one (helper mode: shell-host.ts), for the Computers its sidebar
   * hides. Without one nothing is hidden anywhere, and nothing is shown.
   */
  sidebar?: ComputersSidebar;
}

/**
 * The shell's sidebar as Settings › Computer sees it: which Computers it hides (its own presentation,
 * apps/shell/src/computers_view.rs, which the shell says: `computers.hidden`), and «Mostra».
 */
export interface ComputersSidebar {
  /** The pins it last said hidden; undefined until it has said. */
  hiddenComputers(): readonly string[] | undefined;
  onHiddenComputers(listener: () => void): () => void;
  /** «Mostra»: the shell lists that Computer again (`computer.show`), then says the list. */
  showComputer(pin: string): void;
}

/** The core's private Connect commands (packages/core/src/connect-host.ts `serveConnectOnLink`). */
export interface CoreConnect {
  /**
   * The core reads the settings and starts or stops its host; its word once it has, naming the
   * revision it applied (`applied`). A stand-in that answers with no word at all says only that
   * the core reconciled after the ask: by the one writer, the revision saved when it was asked.
   */
  reconcile(): Promise<HostState | void>;
  /** What the core last said, if it said anything yet. */
  state(): HostState | undefined;
  onState(listener: (state: HostState) => void): () => void;
  /** Who is looking at this Mac's screen through its host (connect-host.ts `ScreenWatch`), read on request. */
  screen?(): Promise<ScreenWatch | undefined>;
  onScreen?(listener: (looking: ScreenWatch) => void): () => void;
  /** The host's stop of `peer`'s viewing: true only once it says every socket of it has closed. */
  stopScreen?(peer: string): Promise<boolean>;
  /**
   * Delivery 2: the «Cadrega projects» folder as the core decides it (only the core is given the
   * installation's layout), or, with `changed`, once the core has read the owner's folders for the
   * other Computers again; over the desktop link alone (main.ts `coreConnect`, connect-host.ts
   * `serveConnectOnLink`). null: the layout gives none; undefined: the core said nothing usable.
   */
  places?(changed: boolean): Promise<{ path: string; made: boolean } | null | undefined>;
  /** Delivery 4: notify this Mac's core (`PEER_JOBS_SWITCHED`) after writing `jobsFromOthers`. */
  jobsSwitched?(): void;
}

/**
 * Delivery 4: sends `PEER_JOBS_SWITCHED` (`connect.jobs`) on the desktop-to-core link after
 * writing `jobsFromOthers`, matching how «Browser da altri Computer» sends `connect.browser`.
 */
export function notifyJobsSwitched(
  channel: { connected?: boolean; send(message: { type: typeof PEER_JOBS_SWITCHED }, callback?: () => void): unknown } | null | undefined,
): boolean {
  if (!channel?.connected) return false;
  channel.send({ type: PEER_JOBS_SWITCHED }, () => {});
  return true;
}

/** This Mac's build and its readable version, once per helper: the bundle's bytes are read and hashed once. */
const builds = new Map<string, { build: string; readable: string }>();
function here(bundle: string) {
  let known = builds.get(bundle);
  if (!known) {
    const build = buildOf(bundle);
    builds.set(bundle, (known = { build, readable: readableVersion({ release: releaseOf(bundle), build, wire: WIRE_VERSION }) }));
  }
  return known;
}
/**
 * Two Macs open a window on each other when their wire versions are equal (packages/contracts/src/wire.ts),
 * whatever their builds, and never on their labels (a date, a release: GPT-6.2 Astra's A10). The same
 * build speaks the same wire (a contact kept before the wire's version was said has only the build);
 * a Computer that said a build and no wire is of a build before it: another.
 */
function versionOf(there: { version?: string; build?: string; wire?: number } | undefined, mine: { build: string; readable: string }): ComputerStatus["version"] {
  if (!there?.build && there?.wire === undefined) return { state: "unknown", here: mine.readable, ...(there?.version ? { there: there.version } : {}) };
  // The DECLARED protocol decides, as the window's client does (it refuses another wire whatever
  // the build: GPT-6.2 Astra's eighth reading); the build only when a peer declares none.
  const same = there.wire !== undefined ? there.wire === WIRE_VERSION : there.build === mine.build;
  return { state: same ? "same" : "other", here: mine.readable, ...(there.version ? { there: there.version } : {}) };
}
/** A window that ends within this, from «Apri», did not open: its tile says so. */
const EARLY_END_MS = 20_000;
/** How long a window's helper may outlive its shell (main.ts: 12 s), and a moment more. */
const HELPER_AFTER_SHELL_MS = 13_000;
const running = (child: ChildProcess | undefined): child is ChildProcess => !!child && child.exitCode === null && child.signalCode === null;

export function computers(options: ComputersOptions) {
  const { data } = options;
  const settings = connectSettingsWriter(data);
  const contactBook = contacts(data);
  /** What the checks of this window found, by Computer (a view reads it; never a timer). */
  const found = new Map<string, { status: ComputerStatus; checking?: boolean }>();
  /** The windows on Computers opened from here, still running. */
  const opened = new Map<string, ChildProcess>();
  /** The last «Apri» that did not open, by Computer (its tile says it until the next «Apri»). */
  const notOpened = new Map<string, NonNullable<PairedComputer["notOpened"]>>();
  /** An «Apri» under way, by Computer: a second one shares it (GPT-6.2 Astra's A5). */
  const opening = new Map<string, Promise<void>>();
  /**
   * The viewings of Computers' screens opened from here («Schermo»): ONE per Computer, registered
   * before the first wait, each its process until it has exited. And how each last ended.
   */
  const viewings = new Map<string, { state: "starting" | "ready" | "active" | "waiting"; child?: ChildProcess; exited: Promise<void>; why?: ScreenEnd; after?: number }>();
  const screenEnds = new Map<string, { at: number; why: ScreenEnd; after?: number }>();
  /** One «Apri» or «Dimentica» at a time per Computer. */
  const busy = new Map<string, Promise<void>>();
  /** The pairings in progress: the person's answer awaited, and how to give up. */
  const pairings = new Map<string, { answer: (yes: boolean) => void; cancel: AbortController; side: "offer" | "accept" }>();
  const changed = () => options.send({ kind: "view" });

  /**
   * Whether the host runs is worked out from the settings at every meeting with the core, never
   * from what was last sent (GPT-6.2 Astra's third reading, T1), and a confirmation is the
   * confirmation of what was applied (her fourth reading, F1, F1b, F1c; her fifth, V1, V2; the
   * owner's rule 1).
   *
   * What is confirmed is an IDENTITY of the settings: their revision (new at every save,
   * app-files.ts) with the digest of the values the host depends on (`appliedValues`: the switch,
   * the bridge). The core names both in every word (`applied`, `values`). This helper PURSUES the
   * identity saved now: it asks the core to reconcile, and asks again (1 s, doubling, at most 30 s)
   * until a reply or a word ON THIS CONNECTION names that very identity, whoever spoke first, after
   * a failure or a timeout on a quiet link too. A word naming another, older or newer, or the same
   * revision with other values (a file edited by hand), is no confirmation: the file is read again
   * and the core asked again. The pursuit starts at a connection, at each save, and at the first
   * reading that holds whatever came before (V2: a page never waits on what nobody asks).
   */
  interface Pursuit {
    identity: string;
    since: number;
    tries: number;
    /** The last ask for it was not answered (a failure, a timeout). */
    failed: boolean;
    asking: boolean;
    /** The ask under way, and what comes of it. */
    inflight?: Promise<void>;
    timer?: ReturnType<typeof setTimeout>;
  }
  let pursuit: Pursuit | undefined;
  /** The identity the last answer confirmed when it was no word at all (a stand-in's): see `CoreConnect.reconcile`. */
  let answered: string | undefined;
  let closed = false;
  const identityOf = (settings: { revision: string; reachable: boolean; bridge: string | null; direct?: boolean }) => `${settings.revision} ${appliedValues(settings)}`;
  /**
   * The identity the core confirmed last, on this connection: its last word's (a word that names
   * no digest is read for the values it says itself: on or off, and its bridge), else a bare answer's.
   */
  const confirmed = () => {
    const word = options.core.state();
    if (!word?.applied) return answered;
    return `${word.applied} ${word.values ?? appliedValues({ reachable: word.state !== "off", bridge: word.bridge })}`;
  };

  /**
   * The identity saved now is the one pursued. A connection and a save always ask (`fresh`), even
   * for one pursued already; one found on reading (a restored or edited file, a file readable
   * again) starts a pursuit only if it is not the one pursued.
   */
  function pursue(identity: string, fresh = false): Pursuit | undefined {
    if (closed) return undefined;
    if (!fresh && pursuit?.identity === identity) return pursuit;
    clearTimeout(pursuit?.timer);
    const p: Pursuit = { identity, since: Date.now(), tries: 0, failed: false, asking: false };
    pursuit = p;
    p.inflight = askNow(p);
    return p;
  }
  async function askNow(p: Pursuit): Promise<void> {
    if (closed || p !== pursuit || p.asking) return;
    clearTimeout(p.timer);
    p.timer = undefined;
    p.asking = true;
    p.tries++;
    try {
      const reply = await options.core.reconcile();
      // A word names what it applied itself (the core's last word, `confirmed`); only an answer
      // that is no word at all stands for the identity asked. A word naming none confirms nothing.
      answered = reply && typeof reply === "object" ? undefined : p.identity;
      p.failed = false;
    } catch {
      p.failed = true;
    } finally {
      p.asking = false;
    }
    await settle(p);
    changed();
  }
  /** After an answer or a word: the file read again; confirmed, the pursuit rests; else asked again, after a pause. */
  async function settle(p: Pursuit | undefined) {
    if (closed || !p || p !== pursuit || p.asking) return;
    const saved = await settings.read().catch(() => undefined);
    if (closed || p !== pursuit) return;
    if (saved && identityOf(saved) !== p.identity) return void pursue(identityOf(saved));
    if (confirmed() === p.identity) {
      clearTimeout(p.timer);
      p.timer = undefined;
      p.failed = false;
      return;
    }
    if (p.timer) return;
    p.timer = setTimeout(() => void (p.inflight = askNow(p)), askAgainIn(p.tries));
    p.timer.unref?.();
  }
  // The core said its host changed (connecting → reachable, an error): the page reads again (A8),
  // and a word that does not confirm the identity saved is a reason to read it and ask again.
  const unwatch = options.core.onState(() => {
    changed();
    void settle(pursuit);
  });
  // Who looks at this Mac's screen changed: the page reads again (who looks, «Interrompi»).
  const unwatchScreen = options.core.onScreen?.(() => changed()) ?? (() => {});
  // The shell said which Computers its sidebar hides: the page reads again (a tile's «Mostra»).
  const unwatchHidden = options.sidebar?.onHiddenComputers(() => changed()) ?? (() => {});

  // This Mac's name for the others, from the one place (app-files.ts `thisMacName`).
  const proposedName = () => thisMacName(data);

  /**
   * What the page is told, from ONE comparison: the core's word is a fact only when the identity it
   * confirmed (revision AND applied values) EQUALS the identity of the settings saved now. Otherwise
   * it waits («starting», «stopping»), pursuing that identity if nothing does yet (V2), and says the
   * core did not answer («no-answer») once an ask failed or CONFIRM_PATIENCE_MS passed.
   */
  function stateOf(saved: ConnectSettings): Pick<ThisMac, "state" | "error"> {
    const word = options.core.state();
    const identity = identityOf(saved);
    if (confirmed() === identity && word) return { state: word.state, ...(word.error ? { error: word.error } : {}) };
    const p = pursue(identity);
    if (p && ((p.failed && !p.asking) || Date.now() - p.since > CONFIRM_PATIENCE_MS)) return { state: "no-answer" };
    return { state: saved.reachable ? "starting" : "stopping" };
  }

  /** The bridge this Mac's room is on, if it has one: read only, nothing made (S2: another bridge saved moves it). */
  async function roomBridge(): Promise<string | null> {
    const dir = identityDir(data);
    if (!existsSync(dir)) return null;
    return (await readRoom(dir).catch(() => undefined))?.relay ?? null;
  }

  async function thisMac(): Promise<ThisMac> {
    const saved = await settings.read();
    return { reachable: saved.reachable, ...stateOf(saved), name: await proposedName(), bridge: saved.bridge, direct: saved.direct, room: await roomBridge() };
  }

  async function visitors(): Promise<{ people: Visitor[]; screenWatchingKnown: boolean }> {
    const dir = identityDir(data);
    if (!existsSync(dir)) return { people: [], screenWatchingKnown: false };
    const [list, seen, screen, looking] = await Promise.all([readTrust(dir), readSeen(dir), readScreen(dir).catch(() => new Set<string>()), watching()]);
    const people = list.map((d) => ({
      id: d.fingerprint,
      name: d.name,
      pairedAt: d.addedAt,
      ...(seen[d.fingerprint] ? { lastSeen: seen[d.fingerprint] } : {}),
      screen: screen.has(d.fingerprint),
      ...(looking?.peer === d.fingerprint ? { watching: looking.state } : {}),
    }));
    return { people, screenWatchingKnown: looking !== undefined };
  }
  /** Null means the core reported no open connection. Undefined means the status could not be read. */
  async function watching(): Promise<ScreenWatch | undefined> {
    const asked = options.core.screen?.().catch(() => undefined);
    if (!asked) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), 2000)));
    try {
      return await Promise.race([asked, late]);
    } finally {
      clearTimeout(timer);
    }
  }
  /**
   * The viewing of `id` ended by this Computer's own host, confirmed once its sockets have closed
   * (connect-host.ts `stopScreen`). The consent is taken away BEFORE (the callers): a computer that
   * asks again at once is refused.
   */
  async function stopViewing(id: string) {
    if (!options.core.stopScreen) throw new Error(STOP_UNCONFIRMED);
    const ok = await options.core.stopScreen(id).catch(() => false);
    if (!ok) throw new Error(STOP_UNCONFIRMED);
  }

  async function others(): Promise<PairedComputer[]> {
    const [list, known] = await Promise.all([pairedComputers(data), contactBook.read()]);
    // The road each open window is on now, and the single window's helper's for its chats, each as
    // its own process says it (meter.ts `liveRoad`, a role each).
    const roads = new Map<string, RoadState>();
    const helpers = new Map<string, RoadState>();
    await Promise.all(list.map(async ({ pin }) => {
      const [road, helper] = await Promise.all([liveRoad(data, pin, "chat").catch(() => undefined), liveRoad(data, pin, "helper").catch(() => undefined)]);
      if (road) roads.set(pin, road);
      if (helper) helpers.set(pin, helper);
    }));
    const said = (state: RoadState) => ({ road: state.road === "relay" ? ("bridge" as const) : state.road, ...(state.since !== undefined ? { since: state.since } : {}) });
    const mine = here(options.coreBundle);
    // Said of this Mac's pairings only: a pin of the shell's list that is none of them is nobody's tile.
    const hidden = new Set(options.sidebar?.hiddenComputers() ?? []);
    return list.map(({ pin, computer, error }) => {
      const contact = known[pin];
      const live = found.get(pin);
      // What the file says NOW outranks what a check found before (GPT-6.2 Astra's R9b): an
      // unreadable pairing is unreadable whatever was seen of it; one never checked since this
      // window started is not confirmed yet (R9), whatever was remembered.
      const status: ComputerStatus =
        !error && live?.status
          ? live.status
          : {
              reach: { state: "unknown", ...(contact ? { lastContact: contact.at, road: contact.road } : {}), ...(error ? { why: "il suo file non si legge" } : {}) },
              access: { state: error ? "unreadable" : "unknown" },
              version: versionOf(contact, mine),
            };
      if (!error && live?.checking) status.reach = { ...status.reach, state: "connecting" };
      const failed = notOpened.get(pin);
      const viewing = viewings.get(pin);
      const lastEnd = screenEnds.get(pin);
      const road = roads.get(pin);
      const helper = helpers.get(pin);
      return {
        id: pin,
        name: computer?.name ?? OTHER_COMPUTER,
        open: opened.has(pin),
        ...(road ? { live: said(road) } : {}),
        ...(helper ? { inWindow: said(helper) } : {}),
        ...(failed ? { notOpened: failed } : {}),
        ...(hidden.has(pin) ? { hidden: true } : {}),
        status,
        ...(viewing ? { screen: { state: viewing.state } } : {}),
        ...(!viewing && lastEnd ? { screenEnd: lastEnd } : {}),
      };
    });
  }

  /** One Computer looked at now: its four facts apart, and the contact kept when its key was proven. */
  async function checkOne(pin: string) {
    // Which pairing file this check starts from: what it finds is kept only if that file is still
    // the one on disk when it returns (no «Dimentica», no new pairing meanwhile: contacts.ts).
    const seen = await pairingSeen(data, pin).catch(() => null);
    const entry = (await pairedComputers(data)).find((c) => c.pin === pin);
    if (!entry?.computer) {
      // Not readable now: nothing found before stands (the view says it from the file).
      found.delete(pin);
      return void changed();
    }
    const mine = here(options.coreBundle);
    const before = found.get(pin)?.status;
    found.set(pin, { status: before ?? { reach: { state: "connecting" }, access: { state: "unknown" }, version: { state: "unknown", here: mine.readable } }, checking: true });
    changed();
    const probe: Probe = await probeComputer(entry.computer, { timeout: 8000 }).catch((): Probe => ({ reach: { state: "unreachable", checkedAt: Date.now() } }));
    const known = (await contactBook.read())[pin];
    const status: ComputerStatus = {
      reach: { ...probe.reach, ...(probe.reach.lastContact ? {} : known ? { lastContact: known.at } : {}) },
      access: probe.access ?? (before && before.access.state !== "unknown" ? before.access : { state: "unknown" }),
      version: versionOf(probe.build ? { version: probe.version, build: probe.build, ...(probe.wire !== undefined ? { wire: probe.wire } : {}) } : known, mine),
    };
    const contact =
      probe.reach.lastContact && probe.reach.road
        ? {
            at: probe.reach.lastContact,
            road: probe.reach.road,
            ...(probe.version ? { version: probe.version } : {}),
            ...(probe.build ? { build: probe.build } : {}),
            ...(probe.wire !== undefined ? { wire: probe.wire } : {}),
          }
        : undefined;
    // Under the Computer's publication lock: a check that returns after «Dimentica» (even with the
    // same Computer paired again meanwhile) writes no contact and says nothing of that pairing.
    if (!(await recordIfStillPaired(data, pin, seen, contact).catch(() => false))) {
      found.delete(pin);
      return void changed();
    }
    found.set(pin, { status });
    changed();
  }

  /** One thing at a time for one Computer: «Apri» and «Dimentica» wait for each other. */
  function exclusive(pin: string, work: () => Promise<void>): Promise<void> {
    const mine = (busy.get(pin) ?? Promise.resolve()).then(work, work);
    const settled = mine.then(
      () => {},
      () => {},
    );
    busy.set(pin, settled);
    void settled.then(() => busy.get(pin) === settled && busy.delete(pin));
    return mine;
  }

  function failure(error: unknown, side: "offer" | "accept", saidNo: { here: boolean }, cancelled: boolean): { reason: PairingFailure; message: string } {
    const message = (error as Error)?.message ?? String(error);
    // Past the point of no return, the protocol's outcome outranks a sheet the person closed: the
    // Computer trusts this Mac and nothing was saved here, said as it is (GPT-6.2 Astra's R12).
    if (message.startsWith(HALF_WINDOW)) return { reason: "half", message };
    if (message.startsWith(UNKNOWN_WINDOW)) return { reason: "unknown", message };
    if (cancelled) return { reason: "cancelled", message };
    if (error instanceof RelayRefused) {
      // The bridge refuses a pairing's upgrade with an HTTP status (services/relay/src/hub.ts):
      // 404 no such code, 409 a code in use. The relay socket keeps it as a field (relay-socket.ts):
      // read there, never out of the words (which carry only a code, never the bridge's address).
      if (error.status === 404) return { reason: "code-unknown", message };
      if (error.status === 409) return { reason: "code-in-use", message };
      return { reason: "bridge-unreachable", message };
    }
    if (message.startsWith(HALF_WINDOW)) return { reason: "half", message };
    if (message.startsWith(UNKNOWN_WINDOW)) return { reason: "unknown", message };
    if (/not confirmed on both computers/.test(message)) return { reason: saidNo.here ? "no-here" : "no-there", message };
    if (/took too long/.test(message)) return { reason: "expired", message };
    if (/could not trust this computer/.test(message)) return { reason: "not-trusted", message };
    if (/went before the pairing was over|relay closed the connection/.test(message)) return { reason: "lost", message };
    if (/relay refused the connection|did not answer in time/.test(message)) return { reason: "bridge-unreachable", message };
    if (/\(--as\)/.test(message)) return { reason: "name-invalid", message };
    return { reason: side === "offer" && /no room/.test(message) ? "not-reachable-here" : "error", message };
  }

  /** Pairing ends the person has still to see, by pairing id, oldest first (T5). */
  const outcomes = new Map<string, PendingOutcome>();
  /** Refused while the ends to see, and the pairings that may end with one, fill the room kept for them (F3). */
  function roomForOutcome() {
    if (outcomes.size + pairings.size >= MAX_OUTCOMES) throw new Error(outcomesFull());
  }
  /** One pairing, either side: its events to the page, the person's answer awaited by `answer`. */
  function startPairing(side: "offer" | "accept", run: (hooks: { confirm: (words: string[]) => Promise<boolean>; cancel: AbortSignal; id: string; saidNo: { here: boolean } }) => Promise<PairingEvent>) {
    const id = randomUUID();
    const cancel = new AbortController();
    let answer: (yes: boolean) => void = () => {};
    const saidNo = { here: false };
    pairings.set(id, { answer: (yes) => answer(yes), cancel, side });
    const confirm = (words: string[]) =>
      new Promise<boolean>((resolve) => {
        answer = (yes) => {
          saidNo.here = !yes;
          resolve(yes);
        };
        options.send({ id, kind: "words", words });
      });
    // An end the person must see is kept until the page says they saw it (T5), then said; never
    // dropped unseen (F3): a pairing is not started while their number, with those under way, is full.
    const end = (event: PairingEvent) => {
      if (asksThePerson(event)) outcomes.set(id, { id, side, end: event });
      options.send(event);
    };
    void run({ confirm, cancel: cancel.signal, id, saidNo })
      .then(
        (done) => end(done),
        (error) => end({ id, kind: "failed", ...failure(error, side, saidNo, cancel.signal.aborted) }),
      )
      .finally(() => {
        pairings.delete(id);
        changed();
      });
    return { id };
  }

  /** A connection or a save: the revision saved asked for at once, that ask awaited; the page reads what is true then (an ask not answered is said as such). */
  async function reconcile(saved: ConnectSettings) {
    await pursue(identityOf(saved), true)?.inflight;
    changed();
    return thisMac();
  }

  /**
   * The list of who may come in follows the trust list whoever changes it: this helper, or the
   * command line (`connect.mjs pair-offer`, `trust`) beside an open page (GPT-6.2 Astra's seventh
   * reading). Its folder watched as the host watches it (host.ts), once it exists, from the first
   * view on: any change there (the trust list, when each came in last, the room) and the page reads
   * the view again. Nothing is watched while the folder does not exist (Connect never used here).
   */
  let watcher: FSWatcher | undefined;
  let told = false;
  function followTrust() {
    const dir = identityDir(data);
    if (closed || watcher || !existsSync(dir)) return;
    try {
      watcher = watch(dir, () => {
        // One reading of the view for a burst of changes (a transaction touches several files).
        if (told) return;
        told = true;
        setImmediate(() => {
          told = false;
          if (!closed) changed();
        });
      });
      watcher.on("error", () => {
        watcher?.close();
        watcher = undefined;
      });
      watcher.unref();
    } catch {
      watcher = undefined;
    }
  }

  const adopted = adoptedWriter(data);
  /** «Progetti per gli altri computer» (docs/connect.md, «Lavorare su un progetto di un altro Computer», step 2). */
  async function projectsView(cadrega: Promise<{ path: string; made: boolean } | null | undefined>) {
    const saved = (await settings.read()).projects;
    const chats = process.env.CADREGA_CHATS_DIR ?? defaultChatsRoot(homeOf());
    return {
      // Not chosen: the place the core says (only it is given the installation's layout: the shell
      // names the chats' folder to the core, not to this helper), else the guess from here.
      destination: saved.destination ?? (await cadrega)?.path ?? defaultCloneDestination(chats),
      chosen: !!saved.destination,
      cloneOwners: saved.cloneOwners,
      adopted: (await adopted.read()).map((e) => ({ path: e.path, name: basename(e.path), repository: e.repository })),
    };
  }
  const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

  /**
   * «Cartelle per gli altri computer» (delivery 2; docs/connect.md, «Lavorare su un progetto di un
   * altro Computer»): the «Cadrega projects» folder as this Mac's core says it, and the parent folders
   * added here, each said present while it is still the directory it was when added.
   */
  async function foldersView(said: Promise<{ path: string; made: boolean } | null | undefined>): Promise<FoldersOffer> {
    const [saved, cadrega] = await Promise.all([settings.read(), said]);
    const added = await Promise.all(
      saved.projects.folderRoots.map(async (root) => {
        const info = await lstat(root.path).catch(() => undefined);
        return { path: root.path, name: basename(root.path), present: !!info?.isDirectory() && info.dev === root.dev && info.ino === root.ino };
      }),
    );
    return { cadrega: cadrega ?? null, added };
  }
  /** Strictly inside: `path` under `root`, not `root` itself. */
  const inside = (root: string, path: string) => path.startsWith(root.endsWith("/") ? root : `${root}/`);
  /** One change of the added folders at a time, each made on the list as saved now (this helper is the one writer). */
  let folderChange: Promise<unknown> = Promise.resolve();
  function changeFolders(change: (roots: ProjectsSettings["folderRoots"]) => ProjectsSettings["folderRoots"]): Promise<void> {
    const run = folderChange.catch(() => {}).then(async () => {
      const roots = (await settings.read()).projects.folderRoots;
      const next = change(roots);
      if (next !== roots) await settings.patch({ projects: { folderRoots: next } });
    });
    folderChange = run;
    return run;
  }
  /** Saved: the page reads the view again, and this Mac's core reads the folders again now (not at its next refresh), then the view once more. */
  function foldersChanged() {
    changed();
    void options.core.places?.(true).then(changed, () => {});
  }

  return {
    async view(): Promise<ComputersView> {
      followTrust();
      // The «Cadrega projects» folder as this Mac's core says it, asked once for the view.
      const cadrega = options.core.places ? options.core.places(false).catch(() => undefined) : Promise.resolve(undefined);
      const [mac, { people, screenWatchingKnown }, paired, projects, folders, saved] = await Promise.all([thisMac(), visitors(), others(), projectsView(cadrega), foldersView(cadrega), settings.read()]);
      return { thisMac: mac, visitors: people, ...(screenWatchingKnown ? { screenWatchingKnown: true } : {}), computers: paired, outcomes: [...outcomes.values()], projects, folders, browserFromOthers: saved.browserFromOthers, jobsFromOthers: saved.jobsFromOthers };
    },
    /**
     * «Cartella dei cloni»: a folder of this Mac, checked by the one rule for a destination
     * (folder-rule.ts `admitDestination`: a real directory, no link, neither nor holding the data
     * folder, Connect's folder or the providers' homes), saved with the directory it is now; null:
     * the default again. It authorises nothing inside it.
     */
    async setCloneDestination(path: string | null) {
      // Its own fields only, applied inside the one serialised write (app-files.ts `patch`): never the
      // owners as read before, which a removal saved meanwhile would get back (GPT-6.2 Astra's eighth reading).
      if (path === null) return void (await settings.patch({ projects: { destination: null, destinationId: null } }), changed());
      const admitted = admitDestination(path, destinationReserved(data));
      await settings.patch({ projects: { destination: admitted.path, destinationId: { dev: admitted.dev, ino: admitted.ino } } });
      changed();
    },
    /**
     * «Aggiungi cartella…» under «Cartelle per gli altri computer»: a parent folder of this Mac in
     * which a paired Computer may browse, choose and create folders (core/folder-rule.ts
     * `admitRemotePlace`), checked by `admitAddedRoot` and saved with the directory it is now. No two
     * added folders nest: one inside a folder already added is refused (it is reachable already); one
     * holding folders already added takes their place (they stay reachable through it); the same
     * folder again is saved again as the directory it is now (a folder replaced under its name is
     * trusted again only so). At most 64.
     */
    async addFolderRoot(path: string) {
      const root = admitAddedRoot(path, destinationReserved(data));
      await changeFolders((roots) => {
        const holder = roots.find((r) => inside(r.path, root.path));
        if (holder) throw new Error(t("desktop.computers.folderAlreadyReachable", { name: basename(holder.path), path: holder.path }));
        if (roots.some((r) => r.path === root.path)) return roots.map((r) => (r.path === root.path ? root : r));
        const kept = roots.filter((r) => !inside(root.path, r.path));
        if (kept.length >= FOLDER_ROOTS_ADDED_MAX) throw new Error(t("desktop.computers.folderLimit", { max: FOLDER_ROOTS_ADDED_MAX }));
        return [...kept, root];
      });
      foldersChanged();
    },
    /** «Togli»: the folder is off the list; the folder itself, and what is in it, are never touched. */
    async removeFolderRoot(path: string) {
      await changeFolders((roots) => (roots.some((r) => r.path === path) ? roots.filter((r) => r.path !== path) : roots));
      foldersChanged();
    },
    /** «Gli altri computer possono clonare qui da GitHub»: for these owners or organisations only; none: off. */
    async setCloneOwners(owners: string[]) {
      const bad = owners.find((o) => !OWNER.test(o));
      if (bad !== undefined) throw new Error(t("desktop.computers.badGithubName", { name: bad }));
      await settings.patch({ projects: { cloneOwners: owners } });
      changed();
    },
    /**
     * «Adotta un progetto per gli altri computer»: a checkout of this Mac, the top of a repository
     * whose origin is on GitHub (read from its own `.git/config`, never run), a real folder that is
     * neither nor holds Cadrega's own folders. Written in the register (connect/adopted.json).
     */
    async adopt(path: string) {
      const folder = admitDestination(path, destinationReserved(data));
      const config = await readFile(join(folder.path, ".git", "config"), "utf8").catch(() => null);
      if (config === null) throw new Error(t("desktop.computers.notGitRoot"));
      const origin = /\[remote "origin"\][^[]*?\n\s*url\s*=\s*(\S+)/.exec(config)?.[1];
      const repository = origin ? githubRepository(origin) : null;
      if (!repository) throw new Error(t("desktop.computers.notGithubOrigin"));
      await adopted.adopt({ path: folder.path, repository: repository.key, adoptedAt: Date.now() });
      changed();
    },
    async unadopt(path: string) {
      await adopted.drop(path);
      changed();
    },
    /**
     * At each connection of the desktop link (main.ts: one per helper; a helper started again
     * connects again): a «Dimentica» left halfway finished, and the core asked to reconcile
     * WHATEVER the switch says. An «off» saved while the link was down is applied now, never
     * skipped because the switch is off (GPT-6.2 Astra's T1, T1b).
     */
    async started() {
      // A new connection: nothing remembered of the one before; the revision saved asked afresh.
      answered = undefined;
      const saved = await settings.read().catch(() => undefined);
      await Promise.all([options.powers.finishForgetting().catch(() => {}), saved ? reconcile(saved) : Promise.resolve()]);
      changed();
    },
    async setReachable(on: boolean) {
      return reconcile(await settings.patch({ reachable: on }));
    },
    /**
     * Delivery 3, «Browser da altri Computer»: saved, then this helper's own browser told (off: every
     * picture and every hold from elsewhere end at once) and the view read again.
     */
    async setBrowserFromOthers(on: boolean) {
      const saved = await settings.patch({ browserFromOthers: on === true });
      options.browserSwitched?.(saved.browserFromOthers);
      changed();
    },
    /**
     * Delivery 4, «Lavori da altri Computer» (t4-decisioni.md §1): saved in connect/settings.json
     * (`jobsFromOthers`), read by this Computer's core on every gated road call; jobs already started
     * go on when turned off.
     */
    async setJobsFromOthers(on: boolean) {
      const saved = await settings.patch({ jobsFromOthers: on === true });
      options.core.jobsSwitched?.();
      options.jobsSwitched?.(saved.jobsFromOthers);
      changed();
    },
    /** The direct road on this Mac: its host restarted by the core with it or without it (connect-host.ts). */
    async setDirect(on: boolean) {
      return reconcile(await settings.patch({ direct: on }));
    },
    async setBridge(url: string | null) {
      let bridge: string | null = null;
      if (url && url.trim())
        try {
          bridge = relayOrigin(url.trim());
        } catch {
          throw new Error(t("desktop.computers.bridgeAddress"));
        }
      return reconcile(await settings.patch({ bridge }));
    },
    async setName(name: string) {
      const valid = computerName(name);
      if (!valid) throw new Error(t("desktop.computers.macNameRule", { rule: NAME_RULE_SAID }));
      // A save like any: a new revision, which the core confirms with its host as it is.
      return reconcile(await settings.patch({ name: valid }));
    },
    /** The page showed the end of pairing `id` and the person saw it: it goes. */
    async seen(id: string) {
      if (outcomes.delete(id)) changed();
    },
    async removeVisitor(id: string) {
      await forgetDevice(identityDir(data), id);
      changed();
    },
    /**
     * «<nome> può controllare lo schermo», on this Computer: the consent for that computer of the
     * list, in the trust list's database (trust.ts `allowScreen`), which the host reads at every
     * screen stream and after every wait. Off saves the denial and asks for a confirmed stop.
     */
    async setScreen(id: string, on: boolean) {
      const dir = identityDir(data);
      if (!(await allowScreen(dir, id, on))) throw new Error(t("desktop.computers.notInAllowList"));
      changed();
      if (!on) await stopViewing(id);
      changed();
    },
    /** «Interrompi»: the consent taken away first (a computer retrying at once is refused), then the viewing ended, confirmed by the host. */
    async stopScreen(id: string) {
      await allowScreen(identityDir(data), id, false);
      changed();
      await stopViewing(id);
      changed();
    },
    async renameVisitor(id: string, name: string) {
      const valid = computerName(name);
      if (!valid) throw new Error(t("desktop.computers.nameRule", { rule: NAME_RULE_SAID }));
      await renameDevice(identityDir(data), id, valid);
      changed();
    },
    async forget(id: string) {
      // A key's fingerprint and nothing else: the id names a file and a folder below.
      if (!/^[A-Za-z0-9_-]{43}$/.test(id)) throw new Error(t("core.computer.notPaired"));
      await exclusive(id, async () => {
        const entry = (await pairedComputers(data)).find((c) => c.pin === id);
        const window = opened.get(id);
        const closing = running(window);
        if (closing) {
          window.kill("SIGTERM");
          await new Promise((r) => window.once("exit", r));
        }
        // The single window's own hold on it (its helper and client for that Computer's chats, its
        // window held for them): let go first, else «Dimentica» is refused while the app lives.
        const releasing = !!options.releaseComputer;
        options.releaseComputer?.(id);
        // The pairing here, its window's folder (browser profile, consents) and its contact, under
        // the Computer's locks (packages/connect/src/forget.ts): refused while a window on it still
        // holds its folder, whoever opened it (A6, GPT-6.2 Astra's third reading).
        // A window closed here: its helper holds the folder until it goes, at most 12 s after its
        // shell (main.ts, «a helper left behind»), so «Dimentica» waits that long for it.
        await options.powers.removeFiles(id, entry?.computer?.name ?? "quel computer", closing || releasing ? HELPER_AFTER_SHELL_MS : 0);
        found.delete(id);
      }).finally(() => {
        // The end of this «Dimentica», done or not, named: the shell's window lets go of its mark for
        // this Computer alone (another «Dimentica» still running keeps its own). Said even when the
        // start was not: a mark that is not there is nothing to take away.
        options.releaseEnded?.(id);
        options.pairingsChanged?.();
      });
      changed();
    },
    /** «Rinomina», on the same line as «Dimentica» and «Apri» for this Computer: a rename never lands after a removal (GPT-6.2 Astra's R11). */
    async rename(id: string, name: string) {
      const valid = computerName(name);
      if (!valid) throw new Error(t("desktop.computers.nameRule", { rule: NAME_RULE_SAID }));
      await exclusive(id, async () => {
        const entry = (await pairedComputers(data)).find((c) => c.pin === id);
        if (!entry?.computer) throw new Error(t("core.computer.noLongerPaired"));
        // Read and written under the Computer's publication lock, shared with other processes: the
        // name goes on the pairing that is there THEN (a pairing saved meanwhile is not undone).
        await saveComputer(computersDir(data), entry.computer, {
          data,
          from: (current) => {
            if (!current) throw new Error(t("core.computer.noLongerPaired"));
            return { ...current, name: valid };
          },
        });
      });
      changed();
    },
    /**
     * «Apri», and «Lavora in»'s choice of a Computer (the context bar): that Computer's window. If
     * one is open already, whoever opened it, it comes forward instead: the shell is started again
     * on the same folder (`computers/<key>`), finds it held by the running shell (its single
     * instance per data folder, apps/shell/src/instance.rs), asks it to show its window, and goes.
     * The window this helper keeps track of stays the running one.
     */
    open(id: string): Promise<void> {
      const under = opening.get(id);
      if (under) return under;
      const work = exclusive(id, async () => {
        const entry = (await pairedComputers(data)).find((c) => c.pin === id);
        if (!entry?.computer) throw new Error(t("core.computer.noLongerPaired"));
        if (!options.shell && !options.standaloneWindows) throw new Error(t("desktop.powers.cannotOpenAnother"));
        notOpened.delete(id);
        const started = Date.now();
        const child = await options.powers.openWindow(id);
        // Open only once it is (D3): the process there (`spawn`), never before; one that never was
        // (an executable missing: ENOENT) leaves the tile not open, with why.
        try {
          await child.started;
        } catch (error) {
          notOpened.set(id, { at: Date.now(), code: null, said: (error as Error).message });
          throw error;
        }
        // Already open: this launch only brought it forward (`--computer <key>` on a folder its
        // running shell holds), and ends by itself.
        if (running(opened.get(id))) return;
        opened.set(id, child);
        child.once("exit", (code: number | null, signal: string | null) => {
          if (opened.get(id) === child) opened.delete(id);
          // Ended within its first seconds, and not as a window already open (that one says 0):
          // the tile says it, with its code and its last line.
          if (Date.now() - started < EARLY_END_MS && (code !== 0 || signal)) {
            const said = (child.said?.() ?? "").trim().split("\n").at(-1)?.slice(0, 300);
            notOpened.set(id, { at: Date.now(), code, ...(said ? { said } : {}) });
          }
          changed();
        });
      }).finally(() => {
        opening.delete(id);
        changed();
      });
      opening.set(id, work);
      return work;
    },
    /**
     * «Schermo»: that Computer's screen in macOS's Screen Sharing, through a channel of its own
     * (packages/connect/src/viewer.ts, one process per viewing). ONE viewing per Computer: a second
     * «Schermo» while one exists does nothing. The process says `ready` once the Computer let it in
     * (Screen Sharing is then opened on its port), `active` once Screen Sharing connected and was
     * verified, `closed` with why; its exit is the end, said on the tile.
     */
    async openScreen(id: string) {
      if (viewings.has(id)) return;
      let exited!: () => void;
      const viewing: { state: "starting" | "ready" | "active" | "waiting"; child?: ChildProcess; exited: Promise<void>; why?: ScreenEnd; after?: number } = { state: "starting", exited: new Promise<void>((r) => (exited = r)) };
      // Registered before the first wait: a second «Schermo» meanwhile finds it.
      viewings.set(id, viewing);
      screenEnds.delete(id);
      changed();
      const over = (why: ScreenEnd) => {
        if (viewings.get(id) !== viewing) return;
        viewings.delete(id);
        screenEnds.set(id, { at: Date.now(), why, ...(why === "later" && viewing.after ? { after: viewing.after } : {}) });
        exited();
        changed();
      };
      try {
        const entry = (await pairedComputers(data)).find((c) => c.pin === id);
        if (!entry?.computer) throw new Error(t("core.computer.noLongerPaired"));
        if (!options.powers.startScreen || !options.powers.showScreen) throw new Error(t("desktop.computers.cannotOpenScreen"));
        const show = options.powers.showScreen;
        const child = await options.powers.startScreen(id);
        viewing.child = child;
        child.stdin?.on("error", () => {});
        child.stderr?.resume();
        // Closed while it was starting: its life line ends now.
        if (viewing.why === "closed") child.stdin?.end();
        if (child.stdout)
          createInterface({ input: child.stdout }).on("line", (line) => {
            const event = readScreenEvent(line);
            if (!event) return;
            if (event.kind === "ready") {
              viewing.state = "ready";
              // Screen Sharing that does not open: the viewing ends, said as not opened.
              void show(event.port).catch(() => {
                viewing.why ??= "error";
                child.stdin?.end();
              });
            } else if (event.kind === "active" || event.kind === "waiting") viewing.state = event.kind;
            // What was decided here first (Chiudi, Screen Sharing not opening) stays the word.
            else if (event.kind === "closed" && !viewing.why) {
              viewing.why = event.why;
              if (event.after) viewing.after = event.after;
            }
            changed();
          });
        child.once("error", () => over(viewing.why ?? "error"));
        child.once("exit", () => over(viewing.why ?? "error"));
        if (child.exitCode != null || child.signalCode != null) over(viewing.why ?? "error");
      } catch (error) {
        over("error");
        throw error;
      }
    },
    /** «Chiudi»: the viewing's life line ends; resolves once its process has exited (forced after a few seconds, through its handle). */
    async closeScreen(id: string) {
      const viewing = viewings.get(id);
      if (!viewing) return;
      viewing.why ??= "closed";
      // Not started yet: its life line ends as soon as it is (openScreen); its exit is awaited all the same.
      viewing.child?.stdin?.end();
      const forced = setTimeout(() => viewing.child?.kill("SIGKILL"), 5000);
      await viewing.exited;
      clearTimeout(forced);
    },
    /**
     * «Mostra» on a Computer the shell's sidebar hides: the shell lists it again, and says so with
     * its list, which the page reads (`hidden` on the tile). A pairing of this Mac's, hidden as the
     * shell last said; one no longer paired once its files are read ends here; one not hidden asks
     * nothing.
     */
    async show(id: string) {
      const sidebar = options.sidebar;
      if (!sidebar) throw new Error(t("desktop.computers.noSidebar"));
      if (!COMPUTER_ID.test(id)) throw new Error(t("core.computer.notPaired"));
      const paired = (await pairedComputers(data)).some((c) => c.pin === id);
      if (!paired) throw new Error(t("core.computer.noLongerPaired"));
      if (sidebar.hiddenComputers()?.includes(id)) sidebar.showComputer(id);
    },
    async check(id?: string) {
      const pins = id ? [id] : (await pairedComputers(data)).map((c) => c.pin);
      await Promise.all(pins.map((pin) => checkOne(pin).catch(() => {})));
    },
    async offer() {
      const saved = await settings.read();
      if (!saved.reachable || !saved.bridge) throw new Error(t("desktop.computers.bridgeToPair"));
      // On the bridge that is set NOW, or not at all: a room still at the bridge of before is not
      // where the other Mac will look (GPT-6.2 Astra's A12).
      const room = await readRoom(identityDir(data));
      // «Pronto» as the page says it: confirmed for the revision saved now (F1b).
      if (!room || room.relay !== saved.bridge || stateOf(saved).state !== "reachable")
        throw new Error(t("desktop.computers.bridgeNotReady"));
      roomForOutcome();
      const propose = await proposedName();
      // The code serves as long as the pairing's own deadline, counted from here (pairing.ts).
      const ttl = PAIRING_TTL;
      const startedAt = Date.now();
      return startPairing("offer", async ({ confirm, cancel, id }) => {
        const paired = await offerPairing({
          ttl,
          room: { relay: room.relay },
          identityDir: identityDir(data),
          name: propose,
          propose,
          confirm,
          cancel,
          onCode: (code) => options.send({ id, kind: "code", code, expiresAt: startedAt + ttl }),
          on: {
            joined: () => options.send({ id, kind: "joined" }),
            theirAnswer: (yes) => options.send({ id, kind: "their-answer", yes }),
            theirName: (name) => options.send({ id, kind: "their-name", name }),
          },
        });
        return { id, kind: "done", outcome: paired.kept ? "paired" : paired.kept === false ? "trusted-not-kept" : "trusted-unconfirmed", other: { id: paired.fingerprint, name: paired.name } };
      });
    },
    async accept(typed: string) {
      const code = normalizeTypedCode(typed);
      if (!code) throw new Error(t("desktop.computers.badCode"));
      const saved = await settings.read();
      if (!saved.bridge) throw new Error(t("desktop.computers.bridgeRequired"));
      roomForOutcome();
      const propose = await proposedName();
      return startPairing("accept", async ({ confirm, cancel, id }) => {
        const paired = await acceptPairing({
          relay: saved.bridge!,
          code,
          identityDir: identityDir(data),
          name: propose,
          propose,
          confirm,
          cancel,
          computers: computersDir(data),
          data,
          on: {
            joined: () => options.send({ id, kind: "joined" }),
            theirAnswer: (yes) => options.send({ id, kind: "their-answer", yes }),
            theirName: (name) => options.send({ id, kind: "their-name", name }),
          },
          // The Computer is saved last (pairing.ts): ended in any way, the shell reads the files again.
        }).finally(() => options.pairingsChanged?.());
        // The contact of the pairing just saved, not of one a «Dimentica» took away meanwhile.
        const seen = await pairingSeen(data, paired.fingerprint).catch(() => null);
        await recordIfStillPaired(data, paired.fingerprint, seen, { at: Date.now(), road: "bridge" }).catch(() => {});
        // Looked at at once (F2, after the pilot): the pairing proved the key and the words, not
        // whether that Computer lets this Mac in nor its protocol; its tile says «si collega…» while
        // a real look runs, never «non ancora confermato» after four words just confirmed.
        void checkOne(paired.fingerprint).catch(() => {});
        return { id, kind: "done", outcome: "paired", other: { id: paired.fingerprint, name: paired.name } };
      });
    },
    async answer(id: string, yes: boolean) {
      pairings.get(id)?.answer(yes);
    },
    async cancel(id: string) {
      const pairing = pairings.get(id);
      if (!pairing) return;
      pairing.cancel.abort();
      pairing.answer(false);
    },
    pendingWork() {
      if (viewings.size) return "screen viewing";
      if (pairings.size || outcomes.size) return "pairing active or outcome unread";
      return null;
    },
    /** The helper goes: pairings under way end; the windows on Computers stay (they are their own). */
    close() {
      closed = true;
      clearTimeout(pursuit?.timer);
      watcher?.close();
      watcher = undefined;
      unwatch();
      unwatchScreen();
      unwatchHidden();
      for (const pairing of pairings.values()) pairing.cancel.abort();
      // The viewings end with their life line (and with this helper anyway: the pipes close).
      for (const viewing of viewings.values()) viewing.child?.stdin?.end();
    },
  };
}
