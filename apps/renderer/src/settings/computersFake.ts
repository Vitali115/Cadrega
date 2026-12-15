/**
 * A `ComputersBridge` in memory, for tests and pictures of Settings › Computer: synthetic
 * computers only (Portatile, Studio, Casa, Officina, Nuvola, Soffitta, Ufficio, Cantina,
 * Magazzino), every state of a tile, of this Mac, and every step and failure of both sheets.
 * Deterministic: no timer; a pairing's events are said at once, inside the call that starts them,
 * before its id is answered (the store must hold them until it is).
 *
 * `?computer-scene=<name>` (read in App.tsx) installs it with that scene, opens Settings at the
 * Computer page and, for a sheet's scene, the sheet at that step. The scenes:
 *
 * The page
 *   off, starting, stopping, no-answer, connecting, reachable, no-bridge, error, empty,
 *   unavailable, advanced, rename,
 *   fresh (a new installation: off, Cadrega's own bridge named, nobody paired), bridge-cadrega
 *   (reachable through Cadrega's own bridge),
 *   confirm-remove, confirm-forget, confirm-bridge,
 *   tile-studio, tile-casa, tile-officina, tile-nuvola, tile-soffitta, tile-ufficio, tile-cantina,
 *   tile-magazzino (the chosen tile and its detail: bridge, direct, connecting, out of reach,
 *   another version, removed, access not confirmed, not checked yet),
 *   tile-hidden (Nuvola, out of reach, hidden from the sidebar: its words, «Mostra», when it was seen)
 * The screen (docs/connect.md, «Lo schermo di un Computer»), Studio on both sides
 *   on this Mac as the Computer: screen-switch, screen-confirm, screen-watching-opening,
 *   screen-watching, screen-watching-waiting, screen-stop-unconfirmed; on this Mac looking at Studio: screen-tile, screen-starting, screen-ready,
 *   screen-active, screen-waiting, screen-end-<why> for no-service, not-viewer, viewer-unverified, closed, stopped, later
 * The sheet on this Mac, that shows the code (offer)
 *   offer-asking, offer-code, offer-joined, offer-words, offer-answered, offer-their-yes,
 *   offer-their-no, offer-name, offer-done, offer-half, offer-not-kept
 * The sheet on this Mac, that types the code (accept)
 *   accept-typing, accept-typed, accept-bad-code, accept-short-code, accept-finding,
 *   accept-joined, accept-words, accept-ticks, accept-ticked, accept-their-yes, accept-their-no,
 *   accept-answered, accept-name, accept-done
 * Every failure, on either side
 *   offer-fail-<reason>, accept-fail-<reason>, for each reason of PairingFailure: no-bridge,
 *   not-reachable-here, bridge-unreachable, code-invalid, code-unknown, code-in-use, expired,
 *   no-here, no-there, lost, not-trusted, half, unknown, name-invalid, cancelled, error
 */
import type {
  ComputerStatus,
  ComputersBridge,
  ComputersView,
  PairedComputer,
  PairingEvent,
  PairingFailure,
  ThisMac,
  Visitor,
} from "../../../../packages/contracts/src/computers";
import { DEFAULT_RELAY_URL, STOP_UNCONFIRMED, asksThePerson } from "../../../../packages/contracts/src/computers";
import { createComputersStore, computersStore, type ComputersStore } from "./computersStore";
import type { ConfirmKind } from "./computersWords";
import { setComputersOverride } from "./computersScene";

/** A pairing's event before its id is put on it. */
export type FakeEvent = PairingEvent extends infer E ? (E extends PairingEvent ? Omit<E, "id"> : never) : never;

export const FAKE_CODE = "4K7Q29MXA3";
export const FAKE_WORDS = ["faro", "pane", "vento", "mela"];
export const HERE_VERSION = "3.4.0 (e5f6a7b)";
export const OTHER_VERSION = "3.2.1 (a1b2c3d)";
/** The newcomer on the side that shows the code, and the Computer found on the side that types it. */
export const OFFER_NEWCOMER = { id: "v-officina", name: "Officina" };
export const ACCEPT_FOUND = { id: "c-studio-2", name: "Studio" };

export const FAILURES: PairingFailure[] = [
  "no-bridge",
  "not-reachable-here",
  "bridge-unreachable",
  "code-invalid",
  "code-unknown",
  "code-in-use",
  "expired",
  "no-here",
  "no-there",
  "lost",
  "not-trusted",
  "half",
  "unknown",
  "name-invalid",
  "cancelled",
  "error",
];
/** What the helper would say with each failure (its message: the page shows it under its own sentence). */
export const FAILURE_MESSAGES: Record<PairingFailure, string> = {
  "no-bridge": "Nessun indirizzo del ponte nelle impostazioni.",
  "not-reachable-here": "«Raggiungibile» è spento.",
  "bridge-unreachable": "Il ponte non ha risposto entro 10 secondi.",
  "code-invalid": "Il ponte non riconosce questa forma di codice.",
  "code-unknown": "Il ponte non conosce questo codice.",
  "code-in-use": "Il codice è già stato scritto su un altro computer.",
  expired: "Il codice è scaduto.",
  "no-here": "",
  "no-there": "L'altro computer ha risposto no.",
  lost: "Il collegamento si è chiuso durante il confronto.",
  "not-trusted": "L'altro computer ha rifiutato la chiave di questo.",
  half: "il salvataggio su disco non è riuscito.",
  unknown: "la risposta del Computer non è arrivata.",
  "name-invalid": "Il nome è vuoto o troppo lungo.",
  cancelled: "L'altro computer ha annullato.",
  error: "Errore inatteso nella finestra di Cadrega.",
};

const MIN = 60_000,
  HOUR = 60 * MIN,
  DAY = 24 * HOUR;

function status(reach: ComputerStatus["reach"], access: ComputerStatus["access"] = { state: "ok" }, version: Partial<ComputerStatus["version"]> = {}): ComputerStatus {
  return { reach, access, version: { state: "same", here: HERE_VERSION, there: HERE_VERSION, ...version } };
}
/** Every state a tile can be in, one Computer each. */
export function fakeComputers(now: number): PairedComputer[] {
  const seen = now - 20_000;
  return [
    { id: "studio", name: "Studio", pairedAt: now - 6 * DAY, open: true, status: status({ state: "reachable", road: "bridge", lastContact: seen, checkedAt: seen }) },
    { id: "casa", name: "Casa", pairedAt: now - 15 * DAY, open: false, status: status({ state: "reachable", road: "direct", lastContact: seen, checkedAt: seen }) },
    {
      id: "officina",
      name: "Officina",
      pairedAt: now - 3 * DAY,
      open: false,
      status: status({ state: "connecting", lastContact: now - 3 * HOUR, checkedAt: now - 5_000 }, { state: "ok" }, { state: "unknown", there: undefined }),
    },
    {
      id: "nuvola",
      name: "Nuvola",
      pairedAt: now - 2 * DAY,
      open: false,
      status: status({ state: "unreachable", lastContact: now - 2 * HOUR, checkedAt: now - 2 * MIN, why: "nessuna risposta" }),
    },
    {
      id: "soffitta",
      name: "Soffitta",
      pairedAt: now - 17 * DAY,
      open: false,
      status: status({ state: "reachable", road: "direct", lastContact: seen, checkedAt: seen }, { state: "ok" }, { state: "other", there: OTHER_VERSION }),
    },
    {
      id: "ufficio",
      name: "Ufficio",
      pairedAt: now - 21 * DAY,
      open: false,
      status: status({ state: "reachable", road: "bridge", lastContact: now - DAY, checkedAt: now - DAY }, { state: "removed", since: now - DAY }),
    },
    {
      id: "cantina",
      name: "Cantina",
      pairedAt: now - 30 * DAY,
      open: false,
      status: status(
        { state: "unreachable", lastContact: now - 3 * DAY, checkedAt: now - 10 * MIN, why: "il ponte non l'ha fatto entrare" },
        { state: "unconfirmed", since: now - 10 * MIN },
      ),
    },
    { id: "magazzino", name: "Magazzino", pairedAt: now - HOUR, open: false, status: status({ state: "unknown" }, { state: "ok" }, { state: "unknown", there: undefined }) },
  ];
}
export function fakeVisitors(now: number): Visitor[] {
  const yesterday = new Date(now - DAY);
  yesterday.setHours(18, 40, 0, 0);
  return [
    { id: "v-studio", name: "Studio", pairedAt: now - 6 * DAY, lastSeen: now - 30_000 },
    { id: "v-casa", name: "Casa", pairedAt: now - 15 * DAY, lastSeen: yesterday.getTime() },
    { id: "v-ufficio", name: "Ufficio", pairedAt: now - 2 * DAY },
  ];
}
const MAC: ThisMac = { reachable: true, state: "reachable", name: "Portatile", bridge: "wss://ponte.example.net", direct: false, room: "wss://ponte.example.net" };

interface SheetScript {
  side: "offer" | "accept";
  /** Said inside `offer()` / `accept()`. */
  events: FakeEvent[];
  /** The call never answers (the sheet waits for its id). */
  hang?: boolean;
  typed?: string;
  submit?: boolean;
  ticks?: number;
  answer?: boolean;
  /** Said inside `answer()`. */
  after?: FakeEvent[];
}
export interface SceneSpec {
  mac?: Partial<ThisMac>;
  visitors?: boolean;
  /** False: none paired; a list: only those (by id). */
  computers?: boolean | string[];
  /** The window drawn as a window on this Computer (its chip, its menu, its note): no helper there. */
  remote?: string;
  /** The context bar's «Lavora in» opened on the new-chat page, not Settings (pictures). */
  menu?: boolean;
  /** The new chat with no project; and the machine chip drawn even with nowhere else to work (design option A). */
  projectless?: boolean;
  chipAlways?: boolean;
  /** No helper at all: the web build, or a window attached to another Computer. */
  absent?: boolean;
  select?: string;
  confirm?: [ConfirmKind, string?];
  rename?: ["visitor" | "computer", string];
  advanced?: boolean;
  sheet?: SheetScript;
  /** The screen's states, over Studio: as a visitor here (the Computer's side) and as a tile (this Mac's). */
  screen?: { stopUnconfirmed?: boolean; visitor?: Partial<Visitor>; computer?: Pick<PairedComputer, "screen" | "screenEnd"> };
  /** The Computers the shell's sidebar hides, by id, as the helper would say them. */
  hidden?: string[];
}

const code = (now: number): FakeEvent => ({ kind: "code", code: FAKE_CODE, expiresAt: now + 9 * MIN + 41_000 });
const joined: FakeEvent = { kind: "joined" };
const words: FakeEvent = { kind: "words", words: FAKE_WORDS };
const yes: FakeEvent = { kind: "their-answer", yes: true };
const no: FakeEvent = { kind: "their-answer", yes: false };
const named = (name: string): FakeEvent => ({ kind: "their-name", name });
const done = (outcome: "paired" | "trusted-unconfirmed" | "trusted-not-kept", other: { id: string; name: string }): FakeEvent => ({ kind: "done", outcome, other });
const failed = (reason: PairingFailure): FakeEvent => ({ kind: "failed", reason, message: FAILURE_MESSAGES[reason] });

/** Where in a pairing each failure comes, on each side, as the scene plays it. */
function failScript(side: "offer" | "accept", reason: PairingFailure, now: number): SheetScript {
  const typed = side === "accept" ? { typed: "4k7q2-9mxa3", submit: true } : {};
  const start: FakeEvent[] = side === "offer" ? [code(now), joined, words] : [joined, words];
  const ticks = side === "accept" ? 4 : 0;
  const name = side === "offer" ? OFFER_NEWCOMER.name : ACCEPT_FOUND.name;
  switch (reason) {
    case "no-bridge":
    case "not-reachable-here":
    case "bridge-unreachable":
    case "code-invalid":
    case "code-unknown":
    case "code-in-use":
    case "error":
      return { side, ...typed, events: [failed(reason)] };
    case "expired":
      return { side, ...typed, events: side === "offer" ? [code(now), failed(reason)] : [joined, words, failed(reason)] };
    case "no-here":
      return { side, ...typed, events: start, ticks, answer: false, after: [failed(reason)] };
    case "no-there":
      return { side, ...typed, events: start, ticks, answer: true, after: [no, failed(reason)] };
    case "half":
    case "unknown":
      return { side, ...typed, events: start, ticks, answer: true, after: [yes, named(name), failed(reason)] };
    default:
      return { side, ...typed, events: [...start, failed(reason)] };
  }
}

/** Every scene by name (see the list at the top). */
export function sceneSpec(name: string, now: number): SceneSpec | undefined {
  const typedOk = { typed: "4k7q2-9mxa3", submit: true };
  const offer = (events: FakeEvent[], more: Partial<SheetScript> = {}): SceneSpec => ({ sheet: { side: "offer", events, ...more } });
  const accept = (events: FakeEvent[], more: Partial<SheetScript> = {}): SceneSpec => ({ sheet: { side: "accept", events, ...typedOk, ...more } });
  const o = OFFER_NEWCOMER,
    a = ACCEPT_FOUND;
  const scenes: Record<string, SceneSpec> = {
    off: { mac: { reachable: false, state: "off" } },
    starting: { mac: { state: "starting" } },
    stopping: { mac: { reachable: false, state: "stopping" } },
    "no-answer": { mac: { reachable: false, state: "no-answer" } },
    connecting: { mac: { state: "connecting" } },
    reachable: {},
    "no-bridge": { mac: { state: "no-bridge", bridge: null } },
    // A new installation: nothing saved, «Raggiungibile» off, the bridge Cadrega's own (named, not dialled), nobody paired.
    fresh: { mac: { reachable: false, state: "off", bridge: DEFAULT_RELAY_URL, room: null }, visitors: false, computers: false, advanced: true },
    // Reachable through Cadrega's own bridge, Avanzate open on it.
    "bridge-cadrega": { mac: { bridge: DEFAULT_RELAY_URL, room: DEFAULT_RELAY_URL }, advanced: true },
    error: { mac: { state: "error", error: "Il processo che fa entrare gli altri computer si è chiuso (codice 1)." } },
    empty: { visitors: false, computers: false },
    unavailable: { absent: true },
    advanced: { advanced: true },
    rename: { rename: ["computer", "nuvola"], select: "nuvola" },
    "confirm-remove": { confirm: ["remove", "v-studio"] },
    "confirm-forget": { confirm: ["forget", "nuvola"], select: "nuvola" },
    "confirm-bridge": { confirm: ["bridge"], advanced: true },
    // «Lavora in» (ContextBar.tsx, workWhere.ts): this Mac's window with two Computers, one out of
    // reach; a window on a Computer (no helper there), its menu, and its new chat's note.
    "menu-here": { menu: true, computers: ["casa", "nuvola"] },
    "menu-remote": { menu: true, remote: "Mac mini", absent: true },
    "remote-empty": { remote: "Mac mini", absent: true },
    // The start of a chat with no project: B (built) draws the chip only with somewhere else to
    // work; A would draw it always. Two Computers: the same in both.
    "start-b": { projectless: true, computers: false },
    "start-a": { projectless: true, computers: false, chipAlways: true },
    "start-computers": { projectless: true, computers: ["casa", "nuvola"], menu: true },

    "offer-asking": offer([], { hang: true }),
    "offer-code": offer([code(now)]),
    "offer-joined": offer([code(now), joined]),
    "offer-words": offer([code(now), joined, words]),
    "offer-answered": offer([code(now), joined, words], { answer: true, after: [] }),
    "offer-their-yes": offer([code(now), joined, words, yes]),
    "offer-their-no": offer([code(now), joined, words, no]),
    "offer-name": offer([code(now), joined, words, yes], { answer: true, after: [named(o.name)] }),
    "offer-done": offer([code(now), joined, words, yes], { answer: true, after: [named(o.name), done("paired", o)] }),
    "offer-half": offer([code(now), joined, words, yes], { answer: true, after: [named(o.name), done("trusted-unconfirmed", o)] }),
    "offer-not-kept": offer([code(now), joined, words, yes], { answer: true, after: [named(o.name), done("trusted-not-kept", o)] }),

    "accept-typing": accept([], { typed: "", submit: false }),
    "accept-typed": accept([], { typed: "4k7q2-9mx", submit: false }),
    "accept-bad-code": accept([], { typed: "4K7Q2-9MXU3", submit: false }),
    "accept-short-code": accept([], { typed: "4K7Q2", submit: true }),
    "accept-finding": accept([], { hang: true }),
    "accept-joined": accept([joined]),
    "accept-words": accept([joined, words]),
    "accept-ticks": accept([joined, words], { ticks: 2 }),
    "accept-ticked": accept([joined, words], { ticks: 4 }),
    "accept-their-yes": accept([joined, words, yes], { ticks: 1 }),
    "accept-their-no": accept([joined, words, no], { ticks: 3 }),
    "accept-answered": accept([joined, words], { ticks: 4, answer: true, after: [] }),
    "accept-name": accept([joined, words], { ticks: 4, answer: true, after: [yes, named(a.name)] }),
    "accept-done": accept([joined, words], { ticks: 4, answer: true, after: [yes, named(a.name), done("paired", a)] }),
  };
  for (const c of fakeComputers(now)) scenes[`tile-${c.id}`] = { select: c.id };
  scenes["tile-hidden"] = { select: "nuvola", hidden: ["nuvola"] };
  // The screen, Studio on both sides: what can be reached without a verified Apple viewer is also
  // pictured from the real app (scripts/connect/app-check.mjs); the rest only here.
  scenes["screen-switch"] = { screen: { visitor: { screen: true } } };
  scenes["screen-confirm"] = { confirm: ["screen", "v-casa"] };
  scenes["screen-watching-opening"] = { screen: { visitor: { screen: true, watching: "opening" } } };
  scenes["screen-watching"] = { screen: { visitor: { screen: true, watching: "open" } } };
  scenes["screen-watching-waiting"] = { screen: { visitor: { screen: true, watching: "waiting" } } };
  scenes["screen-stop-unconfirmed"] = { screen: { visitor: { screen: true }, stopUnconfirmed: true } };
  scenes["screen-tile"] = { select: "studio" };
  for (const state of ["starting", "ready", "active", "waiting"] as const) scenes[`screen-${state}`] = { select: "studio", screen: { computer: { screen: { state } } } };
  for (const why of SCREEN_END_SCENES) scenes[`screen-end-${why}`] = { select: "studio", screen: { computer: { screenEnd: { at: now - 5_000, why, ...(why === "later" ? { after: 6 } : {}) } } } };
  for (const reason of FAILURES) {
    scenes[`offer-fail-${reason}`] = { sheet: failScript("offer", reason, now) };
    scenes[`accept-fail-${reason}`] = { sheet: failScript("accept", reason, now) };
  }
  return scenes[name];
}
const SCREEN_END_SCENES = ["no-service", "not-viewer", "viewer-unverified", "closed", "stopped", "later", "not-reconnected"] as const;
export const SCREEN_SCENES = [
  "screen-switch",
  "screen-confirm",
  "screen-watching-opening",
  "screen-watching",
  "screen-watching-waiting",
  "screen-stop-unconfirmed",
  "screen-tile",
  "screen-starting",
  "screen-ready",
  "screen-active",
  "screen-waiting",
  ...SCREEN_END_SCENES.map((why) => `screen-end-${why}`),
];
export const sceneNames = (now = 0) => {
  const names = ["off", "starting", "stopping", "no-answer", "connecting", "reachable", "no-bridge", "fresh", "bridge-cadrega", "error", "empty", "unavailable", "advanced", "rename"];
  names.push("confirm-remove", "confirm-forget", "confirm-bridge");
  names.push(...fakeComputers(now).map((c) => `tile-${c.id}`), "tile-hidden");
  names.push(...SCREEN_SCENES);
  for (const side of ["offer", "accept"]) {
    const steps =
      side === "offer"
        ? ["asking", "code", "joined", "words", "answered", "their-yes", "their-no", "name", "done", "half", "not-kept"]
        : ["typing", "typed", "bad-code", "short-code", "finding", "joined", "words", "ticks", "ticked", "their-yes", "their-no", "answered", "name", "done"];
    names.push(...steps.map((s) => `${side}-${s}`), ...FAILURES.map((r) => `${side}-fail-${r}`));
  }
  return names;
};

export interface ComputersFake extends ComputersBridge {
  /** Every call that changes something, in order («forget:nuvola»). */
  calls: string[];
  /** The view as it stands. */
  state: ComputersView;
  /** What the next pairing calls say (a scene sets them). */
  script: { offer: FakeEvent[]; accept: FakeEvent[]; yes: FakeEvent[]; no: FakeEvent[]; hang: boolean };
  /** Says an event to the page, as the helper would. */
  emit(event: PairingEvent | { kind: "view" }): void;
}
export interface FakeOptions {
  now?: number;
  scene?: SceneSpec;
  /** Calls that reject, with their message. */
  failures?: Partial<Record<keyof ComputersBridge, string>>;
}

export function computersFake(options: FakeOptions = {}): ComputersFake {
  const now = options.now ?? Date.now(),
    spec = options.scene ?? {};
  const state: ComputersView = {
    thisMac: { ...MAC, ...spec.mac },
    visitors: (spec.visitors === false ? [] : fakeVisitors(now)).map((v) => (v.id === "v-studio" && spec.screen?.visitor ? { ...v, ...spec.screen.visitor } : v)),
    computers: (spec.computers === false ? [] : Array.isArray(spec.computers) ? fakeComputers(now).filter((c) => (spec.computers as string[]).includes(c.id)) : fakeComputers(now))
      .map((c) => (c.id === "studio" && spec.screen?.computer ? { ...c, ...spec.screen.computer } : c))
      .map((c) => (spec.hidden?.includes(c.id) ? { ...c, hidden: true } : c)),
    outcomes: [],
    projects: { destination: "/Users/fixture/Documents/Cadrega Progetti", chosen: false, cloneOwners: [], adopted: [] },
  };
  const listeners = new Set<(e: PairingEvent | { kind: "view" }) => void>();
  let pairings = 0,
    side: "offer" | "accept" = "offer";
  const sheet = spec.sheet;
  const script: ComputersFake["script"] = {
    offer: sheet?.side === "offer" ? sheet.events : [code(now)],
    accept: sheet?.side === "accept" ? sheet.events : [joined, words],
    yes: sheet?.answer === true && sheet.after ? sheet.after : [yes, named(sheet?.side === "offer" ? OFFER_NEWCOMER.name : ACCEPT_FOUND.name), done("paired", sheet?.side === "offer" ? OFFER_NEWCOMER : ACCEPT_FOUND)],
    no: sheet?.answer === false && sheet.after ? sheet.after : [failed("no-here")],
    hang: !!sheet?.hang,
  };
  // As the helper does (apps/desktop/computers.ts): an end the person must see is kept until `seen`, then the view changes.
  const emit = (e: PairingEvent | { kind: "view" }) => {
    listeners.forEach((l) => l(e));
    if (e.kind !== "view" && asksThePerson(e) && !state.outcomes.some((o) => o.id === e.id)) {
      state.outcomes.push({ id: e.id, side, end: e });
      listeners.forEach((l) => l({ kind: "view" }));
    }
  };
  const say = (id: string, events: FakeEvent[]) => events.forEach((e) => emit({ ...e, id } as PairingEvent));
  const copy = <T>(value: T): T => structuredClone(value);
  const fake: ComputersFake = {
    calls: [],
    state,
    script,
    emit,
    async view() {
      if (options.failures?.view) throw new Error(options.failures.view);
      return copy(state);
    },
    async seen(id) {
      fake.calls.push(`seen:${id}`);
      const at = state.outcomes.findIndex((o) => o.id === id);
      if (at >= 0) {
        state.outcomes.splice(at, 1);
        emit({ kind: "view" });
      }
    },
    async setDirect(on) {
      fake.calls.push(`setDirect:${on}`);
      state.thisMac = { ...state.thisMac, direct: on };
      return copy(state.thisMac);
    },
    async setReachable(on) {
      fake.calls.push(`setReachable:${on}`);
      if (options.failures?.setReachable) throw new Error(options.failures.setReachable);
      // As the core answers: the host started (it then connects) or ended.
      state.thisMac = { ...state.thisMac, reachable: on, state: on ? (state.thisMac.bridge ? "connecting" : "no-bridge") : "off" };
      return copy(state.thisMac);
    },
    async setBridge(url) {
      fake.calls.push(`setBridge:${url ?? ""}`);
      if (options.failures?.setBridge) throw new Error(options.failures.setBridge);
      // As the helper's rule (relayOrigin) refuses: wss://, or ws:// on this Mac only.
      if (url && !/^wss:\/\/[^\s/]+\/?$|^ws:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/i.test(url))
        throw new Error("L'indirizzo del ponte inizia con wss:// (ws:// solo su questo Mac) ed è solo l'indirizzo, senza percorso");
      const mac = state.thisMac;
      const next = !mac.reachable || mac.state === "off" ? mac.state : url ? (mac.state === "no-bridge" ? "connecting" : mac.state) : "no-bridge";
      state.thisMac = { ...mac, bridge: url, state: next };
      return copy(state.thisMac);
    },
    async setName(name) {
      fake.calls.push(`setName:${name}`);
      if (options.failures?.setName) throw new Error(options.failures.setName);
      state.thisMac = { ...state.thisMac, name };
      return copy(state.thisMac);
    },
    async removeVisitor(id) {
      fake.calls.push(`removeVisitor:${id}`);
      if (options.failures?.removeVisitor) throw new Error(options.failures.removeVisitor);
      state.visitors = state.visitors.filter((v) => v.id !== id);
    },
    async setScreen(id, on) {
      fake.calls.push(`setScreen:${id}:${on}`);
      if (options.failures?.setScreen) throw new Error(options.failures.setScreen);
      state.visitors = state.visitors.map((v) => (v.id === id ? { ...v, screen: on, ...(on ? {} : { watching: undefined }) } : v));
      if (!on && spec.screen?.stopUnconfirmed) throw new Error(STOP_UNCONFIRMED);
    },
    async stopScreen(id) {
      fake.calls.push(`stopScreen:${id}`);
      if (options.failures?.stopScreen) throw new Error(options.failures.stopScreen);
      state.visitors = state.visitors.map((v) => (v.id === id ? { ...v, screen: false, watching: undefined } : v));
    },
    async openScreen(id) {
      fake.calls.push(`openScreen:${id}`);
      if (options.failures?.openScreen) throw new Error(options.failures.openScreen);
      state.computers = state.computers.map((c) => (c.id === id ? { ...c, screen: { state: "active" }, screenEnd: undefined } : c));
    },
    async closeScreen(id) {
      fake.calls.push(`closeScreen:${id}`);
      if (options.failures?.closeScreen) throw new Error(options.failures.closeScreen);
      state.computers = state.computers.map((c) => (c.id === id ? { ...c, screen: undefined, screenEnd: { at: options.now ?? Date.now(), why: "closed" } } : c));
    },
    async renameVisitor(id, name) {
      fake.calls.push(`renameVisitor:${id}:${name}`);
      if (options.failures?.renameVisitor) throw new Error(options.failures.renameVisitor);
      state.visitors = state.visitors.map((v) => (v.id === id ? { ...v, name } : v));
    },
    async forget(id) {
      fake.calls.push(`forget:${id}`);
      if (options.failures?.forget) throw new Error(options.failures.forget);
      state.computers = state.computers.filter((c) => c.id !== id);
    },
    async setCloneDestination(path) {
      fake.calls.push(`setCloneDestination:${path ?? ""}`);
      if (options.failures?.setCloneDestination) throw new Error(options.failures.setCloneDestination);
      state.projects = { ...state.projects!, destination: path ?? "/Users/fixture/Documents/Cadrega Progetti", chosen: !!path };
    },
    async setCloneOwners(owners) {
      fake.calls.push(`setCloneOwners:${owners.join(",")}`);
      state.projects = { ...state.projects!, cloneOwners: owners };
    },
    async adopt(path) {
      fake.calls.push(`adopt:${path}`);
      if (options.failures?.adopt) throw new Error(options.failures.adopt);
      state.projects = { ...state.projects!, adopted: [...state.projects!.adopted, { path, name: path.split("/").pop() ?? path, repository: "github.com/fixture/repo" }] };
    },
    async unadopt(path) {
      fake.calls.push(`unadopt:${path}`);
      state.projects = { ...state.projects!, adopted: state.projects!.adopted.filter((a) => a.path !== path) };
    },
    async rename(id, name) {
      fake.calls.push(`rename:${id}:${name}`);
      if (options.failures?.rename) throw new Error(options.failures.rename);
      state.computers = state.computers.map((c) => (c.id === id ? { ...c, name } : c));
    },
    async open(id) {
      fake.calls.push(`open:${id}`);
      if (options.failures?.open) throw new Error(options.failures.open);
      state.computers = state.computers.map((c) => (c.id === id ? { ...c, open: true } : c));
    },
    async show(id) {
      fake.calls.push(`show:${id}`);
      if (options.failures?.show) throw new Error(options.failures.show);
      // As the shell answers: the Computer listed again, its list said, the page told to read the view.
      state.computers = state.computers.map((c) => (c.id === id ? { ...c, hidden: undefined } : c));
      emit({ kind: "view" });
    },
    async check(id) {
      fake.calls.push(`check:${id ?? "*"}`);
      if (options.failures?.check) throw new Error(options.failures.check);
      const at = options.now ?? Date.now();
      state.computers = state.computers.map((c) => (!id || c.id === id ? { ...c, status: { ...c.status, reach: { ...c.status.reach, checkedAt: at } } } : c));
    },
    offer() {
      fake.calls.push("offer");
      if (options.failures?.offer) return Promise.reject(new Error(options.failures.offer));
      const id = `p${++pairings}`;
      side = "offer";
      if (script.hang) return new Promise<never>(() => {});
      say(id, script.offer);
      return Promise.resolve({ id });
    },
    accept(typed) {
      fake.calls.push(`accept:${typed}`);
      if (options.failures?.accept) return Promise.reject(new Error(options.failures.accept));
      const id = `p${++pairings}`;
      side = "accept";
      if (script.hang) return new Promise<never>(() => {});
      say(id, sheet?.side === "accept" || typed === FAKE_CODE ? script.accept : [failed("code-unknown")]);
      return Promise.resolve({ id });
    },
    async answer(id, answer) {
      fake.calls.push(`answer:${id}:${answer}`);
      if (options.failures?.answer) throw new Error(options.failures.answer);
      const events = answer ? script.yes : script.no;
      // The new pairing shows in the view, as the helper's would: a visitor here, or a Computer to open.
      const end = events.find((e) => e.kind === "done");
      if (end?.kind === "done") {
        const at = options.now ?? Date.now();
        if (side === "offer") state.visitors = [...state.visitors, { id: end.other.id, name: end.other.name, pairedAt: at }];
        else
          state.computers = [
            ...state.computers,
            { id: end.other.id, name: end.other.name, pairedAt: at, open: false, status: status({ state: "reachable", road: "bridge", lastContact: at, checkedAt: at }) },
          ];
      }
      say(id, events);
    },
    async cancel(id) {
      fake.calls.push(`cancel:${id}`);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return fake;
}

/** Plays a scene on a store: the view read, then the steps a person would take, in order. */
export async function playScene(store: ComputersStore, spec: SceneSpec) {
  // Listening first: a pairing's events come inside the call that starts it. The page's own
  // start() takes this listener's place.
  store.start();
  await store.load();
  if (spec.select) store.select(spec.select);
  if (spec.rename) store.startRename(...spec.rename);
  if (spec.confirm) store.ask(...spec.confirm);
  if (spec.screen?.stopUnconfirmed) await store.setScreen("v-studio", false);
  const sheet = spec.sheet;
  if (!sheet) return;
  if (sheet.side === "offer") {
    const going = store.offer();
    if (sheet.hang) return;
    await going;
  } else {
    store.startAccept(sheet.typed ?? "");
    if (sheet.submit) {
      const going = store.submitCode();
      if (sheet.hang) return;
      await going;
    }
  }
  for (let i = 0; i < (sheet.ticks ?? 0); i++) store.tick(i);
  if (sheet.answer !== undefined) await store.answer(sheet.answer);
}

/**
 * `?computer-scene=<name>`: the fake with that scene becomes this window's helper for the page.
 * Returns whether the name is a scene.
 */
export function installComputerScene(name: string, now = Date.now()): boolean {
  const spec = sceneSpec(name, now);
  if (!spec) return false;
  if (spec.absent) {
    setComputersOverride(null, { remote: spec.remote, menu: spec.menu, projectless: spec.projectless, chipAlways: spec.chipAlways });
    return true;
  }
  const fake = computersFake({ now, scene: spec });
  setComputersOverride(fake, { advanced: spec.advanced, remote: spec.remote, menu: spec.menu, projectless: spec.projectless, chipAlways: spec.chipAlways });
  void playScene(computersStore(fake), spec);
  return true;
}
/** A fresh store on a fresh fake, played to a scene (tests). */
export async function sceneStore(name: string, now: number) {
  const spec = sceneSpec(name, now);
  if (!spec) throw new Error(`no scene ${name}`);
  const fake = computersFake({ now, scene: spec });
  const store = createComputersStore(fake);
  await playScene(store, spec);
  return { fake, store, spec };
}
