import type { DeviceInfo } from "@cadrega/contracts";
/**
 * Settings › Computer in words: what the page says of this Mac, of each paired Computer, of a
 * pairing and its failures (docs/connect.md, the designer's gallery in
 * .test-data/connect-design). Pure, so that every sentence is tested where it is made. The
 * half-state sentences come from the contract, unchanged.
 *
 * A Computer's state keeps its four facts apart (reachable, access, version, when it was found):
 * the tile and the detail say each in its own line, never one word for all.
 */
import { SCREEN_SWITCH_SAY, lastSeen } from "../../../../packages/contracts/src/computers";
import itSettings from "../../../../packages/i18n/locales/it/settings.json";
import { formatDate, formatTime, t, tPlural } from "../i18n";
import {
  CODE_ALPHABET,
  DEFAULT_RELAY_URL,
  HALF_COMPUTER,
  HALF_WINDOW,
  NOT_KEPT_COMPUTER,
  UNKNOWN_WINDOW,
  nameProblem,
  normalizeTypedCode,
  type ComputerStatus,
  type PairedComputer,
  type PairingFailure,
  type PairingSide,
  type ThisMac,
} from "../../../../packages/contracts/src/computers";

export { DEFAULT_RELAY_URL, HALF_COMPUTER, HALF_WINDOW, NOT_KEPT_COMPUTER, UNKNOWN_WINDOW };

// ── Times ──────────────────────────────────────────────────────────────────────────────────
const clock = (at: number) => formatTime(at, { hour: "numeric", minute: "2-digit" });
/** «il 12 nov», «l'8 nov», «l'1 nov»; the year only when it is not this one. */
export function onDay(at: number, now: number) {
  const d = new Date(at),
    day = d.getDate(),
    sameYear = d.getFullYear() === new Date(now).getFullYear();
  const date = formatDate(d, sameYear ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" });
  // Italian elides the article before «1», «8», «11» (l'8 nov); other languages say both the same.
  return t(day === 1 || day === 8 || day === 11 ? "settings.computer.time.onDayElided" : "settings.computer.time.onDay", { date });
}
/** When something happened, as said aloud: «adesso», «12 min fa», «alle 14:32», «ieri alle 18:40», «il 3 nov». */
export function when(at: number, now: number) {
  const ago = now - at;
  if (ago < 60_000) return t("settings.computer.time.now");
  if (ago < 3_600_000) return t("settings.computer.time.minutesAgo", { count: Math.floor(ago / 60_000) });
  const day = new Date(at).toDateString(),
    yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (day === new Date(now).toDateString()) return t("settings.computer.time.at", { time: clock(at) });
  if (day === yesterday.toDateString()) return t("settings.computer.time.yesterdayAt", { time: clock(at) });
  return onDay(at, now);
}
/** What is left of a code's time: «9:41». */
export function countdown(expiresAt: number, now: number) {
  const left = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

// ── This Mac ───────────────────────────────────────────────────────────────────────────────
export const switchSay = () => t("settings.computer.mac.switchSay");
/**
 * What closing and quitting do, as they really are on macOS (apps/shell/src/app.rs: closing
 * Cadrega's window quits Cadrega, as the Electron app did). Said whenever the switch is on.
 */
export const whileOpenReachableSay = () => t("settings.computer.mac.whileOpen");
/** The same, while being reachable is not confirmed («Si avvia», «Non confermato», no bridge…): no promise of it (GPT-6.2 Astra's seventh reading). */
export const whileOpenUnconfirmedSay = () => t("settings.computer.mac.whileOpenUnconfirmed");

export interface MacSay {
  tone: "on" | "pending" | "off" | "warn";
  /** The state in a word or two, beside its dot. */
  word: string;
  /** What it means, in a sentence. */
  say: string;
  /** The one thing to do about it, when there is one. */
  action?: "bridge";
}
/** What is true now on this Mac (`ThisMac.state`), never folded into the switch's position. */
export function thisMacSay(mac: ThisMac): MacSay {
  switch (mac.state) {
    case "off":
      return { tone: "off", word: t("settings.computer.mac.off.word"), say: t("settings.computer.mac.off.say") };
    case "starting":
      return { tone: "pending", word: t("settings.computer.mac.starting.word"), say: t("settings.computer.mac.starting.say") };
    case "stopping":
      // «Spento» only on the core's word that its host has exited (GPT-6.2 Astra's T1): until then, what is true.
      return { tone: "pending", word: t("settings.computer.mac.stopping.word"), say: t("settings.computer.mac.stopping.say") };
    case "no-answer":
      return {
        tone: "warn",
        word: t("settings.computer.mac.noAnswer.word"),
        say: mac.reachable ? t("settings.computer.mac.noAnswer.sayOn") : t("settings.computer.mac.noAnswer.sayOff"),
      };
    case "connecting":
      return { tone: "pending", word: t("settings.computer.mac.connecting.word"), say: t("settings.computer.mac.connecting.say") };
    case "reachable":
      // Registered at the bridge: never a promise that pairings made on another bridge still open it (GPT-6.2 Astra's S2).
      return { tone: "on", word: t("settings.computer.mac.reachable.word"), say: t("settings.computer.mac.reachable.say") };
    case "no-bridge":
      // No bridge, no host: nobody can come in, from this network or another (GPT-6.2 Astra's A17).
      return {
        tone: "warn",
        word: t("settings.computer.mac.noBridge.word"),
        say: t("settings.computer.mac.noBridge.say"),
        action: "bridge",
      };
    case "error":
      return { tone: "warn", word: t("settings.computer.mac.error.word"), say: mac.error?.trim() || t("settings.computer.somethingWrong") };
  }
}
/** What closing and quitting do, while the switch is on; null while it is off. */
export function whileOpenSay(mac: ThisMac) {
  if (!mac.reachable) return null;
  // «lo lascia raggiungibile» only where it is: «Pronto», confirmed for the settings saved now.
  return mac.state === "reachable" ? whileOpenReachableSay() : whileOpenUnconfirmedSay();
}
/** «Abbina un computer» needs the switch on and the bridge reached. */
export function canOffer(mac: ThisMac) {
  return mac.state === "reachable";
}
/** «Raggiungibile» off, and the core's word that no host runs any more for these very settings (`off` is said only then). */
export const offConfirmed = (mac: ThisMac) => !mac.reachable && mac.state === "off";
export function offerSay(mac: ThisMac) {
  if (canOffer(mac)) return t("settings.computer.offer.ready");
  // «Nobody comes in» only once the switch-off is confirmed (GPT-6.2 Astra's S1); until then, what is known.
  if (offConfirmed(mac)) return t("settings.computer.offer.offConfirmed");
  if (!mac.reachable) return t("settings.computer.offer.offUnconfirmed");
  if (mac.state === "no-bridge") return t("settings.computer.offer.noBridge");
  return t("settings.computer.offer.wait");
}
/** The direct road's switch (docs/connect.md, «La strada diretta»), as it really is. */
export const directSay = () => t("settings.computer.direct.say");
/**
 * The bridge's field: what it holds (Cadrega's own relay unless the person named another), that it
 * can be replaced at any time, what replacing it costs (S2), and what an empty one means.
 */
export const bridgeSay = () => t("settings.computer.bridge.say");

/**
 * Cadrega's own bridge (contracts' `DEFAULT_RELAY_URL`), said as it is and no better: public and in
 * early access, with no promise of service; where it runs; what it asks and keeps (no account, no
 * log); what it carries and what it cannot read; where its code is; and when Cadrega goes to it at
 * all (never while «Raggiungibile» is off and nothing is paired: apps/desktop/computers.ts). The
 * page never says «relay»: only the address carries the word.
 */
export const defaultBridgeLabel = () => t("settings.computer.bridge.default.label");
export const defaultBridgeText = () => t("settings.computer.bridge.default.say");
/** «Usa il ponte di Cadrega»: puts Cadrega's own address back, through the same save as a typed one. */
export const defaultBridgeAction = () => t("settings.computer.bridge.default.action");
/**
 * The Italian reference wording of the sentences above, as the tests (here and in apps/desktop)
 * hold them: read from the Italian catalog, never translated. The page says them through the
 * functions above, in the person's language.
 */
export const BRIDGE_SAY = itSettings["settings.computer.bridge.say"];
export const DEFAULT_BRIDGE_LABEL = itSettings["settings.computer.bridge.default.label"];
export const DEFAULT_BRIDGE_SAY = itSettings["settings.computer.bridge.default.say"];
export const DEFAULT_BRIDGE_ACTION = itSettings["settings.computer.bridge.default.action"];

/** Which bridge this Mac is set on: Cadrega's own, another the person named, or none. */
export type BridgeKind = "cadrega" | "own" | "none";
export const bridgeKind = (bridge: string | null): BridgeKind => (bridge === null ? "none" : bridge === DEFAULT_RELAY_URL ? "cadrega" : "own");
/**
 * The line about Cadrega's bridge: whether it is the one set on this Mac, and whether «Usa il ponte
 * di Cadrega» is offered (only when it is not: a bridge of the person's, or none).
 */
export function defaultBridgeSay(mac: Pick<ThisMac, "bridge">): { kind: BridgeKind; now: string; restore: boolean } {
  const kind = bridgeKind(mac.bridge);
  if (kind === "cadrega") return { kind, now: t("settings.computer.bridge.default.isSet"), restore: false };
  if (kind === "own") return { kind, now: t("settings.computer.bridge.default.own"), restore: true };
  return { kind, now: t("settings.computer.bridge.default.none"), restore: true };
}
/**
 * A bridge's address as the person pasted it: none when empty; otherwise the text itself, which the
 * helper checks with the one rule of a bridge's address (packages/connect/src/room.ts
 * `relayOrigin`: wss://, or ws:// on this Mac only; an origin and nothing more) and refuses in
 * words the page shows under the field.
 */
export function readBridge(text: string): { url: string | null } | { problem: string } {
  const url = text.trim();
  return { url: url || null };
}

// ── A paired Computer ──────────────────────────────────────────────────────────────────────
/** What its drawing shows: lit, looking for it, dark, another version, struck through, not yet known. */
export type Look = "on" | "wait" | "off" | "version" | "removed" | "unknown";
export function lookOf(status: ComputerStatus): Look {
  if (status.access.state === "removed") return "removed";
  if (status.version.state === "other") return "version";
  switch (status.reach.state) {
    case "reachable":
      return "on";
    case "connecting":
      return "wait";
    case "unreachable":
      return "off";
    default:
      return "unknown";
  }
}
/**
 * Whether it can be reached, and by which road. Out of reach, when it was last seen (its key proven
 * then): the one rule the shell's sidebar says it by too (contracts' `lastSeen`, seen.rs), «visto
 * ieri alle 18:40», «mai visto».
 */
export function reachSay(status: ComputerStatus, now: number) {
  const reach = status.reach;
  switch (reach.state) {
    case "reachable":
      return t(reach.road === "lan" ? "settings.computer.reach.lan" : reach.road === "direct" ? "settings.computer.reach.direct" : reach.road === "bridge" ? "settings.computer.reach.bridge" : "settings.computer.reach.plain");
    case "connecting":
      return t("settings.computer.reach.connecting");
    case "unreachable":
      return t("settings.computer.reach.unreachable", { seen: lastSeen(reach.lastContact, now) });
    default:
      return t("settings.computer.reach.unchecked");
  }
}
/** Whether it let this Mac in: «removed» only on its own word, «unconfirmed» proves nothing. */
export function accessSay(status: ComputerStatus) {
  switch (status.access.state) {
    case "removed":
      return t("settings.computer.access.removed");
    case "unconfirmed":
      return t("settings.computer.access.unconfirmed");
    case "unreadable":
      // Its pairing file does not read here: nothing is known of its access (GPT-6.2 Astra's A7).
      return t("settings.computer.access.unreadable");
    case "unknown":
      // A look under way (right after a pairing, F2): not news, not a failure.
      if (status.reach.state === "connecting") return t("settings.computer.access.checking");
      // Not checked since this window started: what it was before is not what it is (R9).
      return t("settings.computer.access.notConfirmed");
    default:
      return t("settings.computer.access.ok");
  }
}
export function versionSay(status: ComputerStatus) {
  const v = status.version;
  // What decides is the wire's version (packages/contracts/src/wire.ts), not the build: two builds
  // speaking the same protocol open each other.
  if (v.state === "other") return t("settings.computer.version.other", { there: v.there ?? t("settings.computer.version.unsaid"), here: v.here });
  if (v.state === "same") return t("settings.computer.version.same", { here: v.here });
  if (status.reach.state === "connecting") return t("settings.computer.version.checking", { here: v.here });
  return t("settings.computer.version.unknown", { here: v.here });
}
export function checkedSay(status: ComputerStatus, now: number) {
  return status.reach.checkedAt ? t("settings.computer.checked.at", { when: when(status.reach.checkedAt, now) }) : t("settings.computer.checked.never");
}

export type Tone = "warn" | "bad" | undefined;
export interface Fact {
  key: "reach" | "access" | "version" | "checked" | "open" | "inWindow" | "hidden";
  label: string;
  text: string;
  tone?: Tone;
}
const accessTone = (s: ComputerStatus): Tone => (s.access.state === "removed" ? "bad" : s.access.state === "unconfirmed" || s.access.state === "unreadable" ? "warn" : undefined);
/** A tile's lines: how it is reached, always; access and version only when they are not fine; hidden from the sidebar when it is. */
export function tileFacts(c: PairedComputer, now: number): Fact[] {
  const s = c.status,
    facts: Fact[] = [{ key: "reach", label: t("settings.computer.reachable"), text: reachSay(s, now) }];
  // While a look runs, an access not known yet is no line of its own: «si collega…» says it all (F2).
  const looking = s.reach.state === "connecting" && s.access.state === "unknown";
  if (s.access.state !== "ok" && !looking) facts.push({ key: "access", label: t("settings.computer.fact.access"), text: accessSay(s), tone: accessTone(s) });
  if (s.version.state === "other") facts.push({ key: "version", label: t("settings.computer.fact.version"), text: t("settings.computer.version.otherShort"), tone: "warn" });
  if (c.notOpened) facts.push(notOpenedFact(c.notOpened));
  if (c.hidden) facts.push({ key: "hidden", label: t("settings.computer.fact.sidebar"), text: hiddenSay() });
  return facts;
}
/**
 * A Computer this window's sidebar hides (its own presentation, as the shell said it): the tile
 * says so, with «Mostra», which lists it there again. Never «Dimentica»: nothing of it goes.
 */
export const hiddenSay = () => t("settings.computer.hidden");
/** The Italian reference wording of `hiddenSay`, as the tests hold it (read from the Italian catalog). */
export const HIDDEN_SAY = itSettings["settings.computer.hidden"];
export const showLabel = (name: string) => t("settings.computer.showInSidebar", { name });
/** The last «Apri» that did not open: the window ended at once, with its code and the line it said. */
export function notOpenedSay(failed: NonNullable<PairedComputer["notOpened"]>) {
  const why = failed.code === null ? t("settings.computer.notOpened.interrupted") : t("settings.computer.notOpened.code", { code: failed.code });
  return failed.said ? t("settings.computer.notOpened.sayWith", { why, said: failed.said }) : t("settings.computer.notOpened.say", { why });
}
const notOpenedFact = (failed: NonNullable<PairedComputer["notOpened"]>): Fact => ({ key: "open", label: t("settings.computer.fact.window"), text: notOpenedSay(failed), tone: "warn" });
/** The chosen tile's detail: the four facts, each in its own line, and whether a window is open. */
export function detailFacts(c: PairedComputer, now: number): Fact[] {
  const s = c.status,
    why = s.reach.state === "unreachable" && s.reach.why ? ` (${s.reach.why})` : "";
  const facts: Fact[] = [
    { key: "reach", label: t("settings.computer.reachable"), text: reachSay(s, now) + why },
    { key: "access", label: t("settings.computer.fact.access"), text: accessSay(s) + (s.access.since && s.access.state !== "ok" ? ` · ${when(s.access.since, now)}` : ""), tone: accessTone(s) },
    { key: "version", label: t("settings.computer.fact.version"), text: versionSay(s), tone: s.version.state === "other" ? "warn" : undefined },
    { key: "checked", label: t("settings.computer.fact.checked"), text: checkedSay(s, now) },
  ];
  const road = c.live ? liveSay(c.live) : undefined;
  if (c.open || c.live) facts.push({ key: "open", label: t("settings.computer.fact.window"), text: road ? t("settings.computer.detail.windowOpenOn", { road }) : t("settings.computer.detail.windowOpen") });
  else if (c.notOpened) facts.push(notOpenedFact(c.notOpened));
  // Its chats in this Mac's single window (the helper's own client), said apart from a window of its own.
  const here = c.inWindow ? liveSay(c.inWindow) : undefined;
  if (c.inWindow) facts.push({ key: "inWindow", label: t("settings.computer.fact.chat"), text: here ? t("settings.computer.detail.chatsHereOn", { road: here }) : t("settings.computer.detail.chatsHere") });
  return facts;
}
/**
 * The road a window on it is on now, as its own process says it: «Rete locale» only for a session
 * on a private address of this house verified and ready to serve the chat; «Tramite ponte» only for
 * a session by the bridge; an address set by hand is said as such; with no session, no road is said.
 */
export function liveSay(live: NonNullable<PairedComputer["live"]>) {
  return live.road === "lan" ? t("settings.computer.road.lan") : live.road === "bridge" ? t("settings.computer.road.bridge") : live.road === "direct" ? t("settings.computer.road.manual") : undefined;
}
/** «Apri» waits for a Computer that can be opened: not one that removed this Mac, nor another version, nor one out of reach. */
export function canOpen(c: PairedComputer) {
  const s = c.status;
  return s.access.state !== "removed" && s.access.state !== "unreadable" && s.version.state !== "other" && s.reach.state !== "unreachable";
}
export function openTitle(c: PairedComputer) {
  const s = c.status;
  if (s.access.state === "removed") return t("settings.computer.open.removed", { name: c.name });
  if (s.access.state === "unreadable") return t("settings.computer.open.unreadable", { name: c.name });
  if (s.version.state === "other") return t("settings.computer.open.version");
  if (s.reach.state === "unreachable") return t("settings.computer.open.unreachable", { name: c.name });
  return t("settings.computer.open.own", { name: c.name });
}
/** The one thing that may fix a Computer's state: pair again, try again, or look again. */
export function fixOf(c: PairedComputer): { kind: "pair" | "check"; label: string } {
  if (c.status.access.state === "removed" || c.status.access.state === "unreadable") return { kind: "pair", label: t("settings.computer.fix.pairAgain") };
  if (c.status.reach.state === "unreachable" || c.status.access.state === "unconfirmed") return { kind: "check", label: t("common.retry") };
  return { kind: "check", label: t("settings.computer.fix.check") };
}

// ── What asks first ────────────────────────────────────────────────────────────────────────
export type ConfirmKind = "remove" | "forget" | "bridge" | "screen";
/**
 * `both`: the same computer is also in the other list (a Mac paired both ways); each action touches
 * one direction only, and says the other stays.
 */
export function confirmSay(kind: ConfirmKind, name = "", both = false) {
  switch (kind) {
    case "remove":
      return {
        title: t("settings.computer.confirm.remove.title", { name }),
        body: t("settings.computer.confirm.remove.body", { name }) + (both ? ` ${t("settings.computer.confirm.remove.both")}` : ""),
        action: t("settings.computer.confirm.remove.action"),
      };
    case "forget":
      return {
        title: t("settings.computer.confirm.forget.title", { name }),
        body: t("settings.computer.confirm.forget.body", { name }) + (both ? ` ${t("settings.computer.confirm.forget.both")}` : ""),
        action: t("settings.computer.confirm.forget.action"),
      };
    case "bridge":
      // A bridge that replaces the one this Mac's room is on: every ticket given there ends (S2).
      return {
        title: t("settings.computer.confirm.bridge.title"),
        body: t("settings.computer.confirm.bridge.body"),
        action: t("settings.computer.confirm.bridge.action"),
      };
    case "screen":
      // The consent, on this Computer, for one computer of the list (docs/connect.md, «Lo schermo di un Computer»).
      return {
        title: t("settings.computer.confirm.screen.title", { name }),
        body: t("settings.computer.confirm.screen.body", { name, switch: SCREEN_SWITCH_SAY }),
        action: t("settings.computer.confirm.screen.action"),
      };
  }
}
/** A name the person gives a computer: one line, not empty, not too long. */
/** A typed name, by the one rule every writer and reader takes (contracts/src/computers.ts). */
export function readName(text: string): { name: string } | { problem: string } {
  const problem = nameProblem(text.replace(/ +/g, " "));
  return problem ? { problem } : { name: text.replace(/ +/g, " ").trim() };
}

// ── A typed code ───────────────────────────────────────────────────────────────────────────
export const CODE_LENGTH = 10;
export const codeHint = () => t("settings.computer.code.hint");
/** A code as the other screen shows it: «4K7Q2-9MXA3». */
export const showCode = (code: string) => (code.length === CODE_LENGTH ? `${code.slice(0, 5)}-${code.slice(5)}` : code);
/**
 * A typed code read as the contract reads it (`normalizeTypedCode`), or why it cannot be one,
 * before the bridge is asked. `final`: the person pressed «Avanti», so a short one is said too.
 */
export function readCode(text: string, final = false): { code: string } | { problem: string | null } {
  const code = normalizeTypedCode(text, CODE_LENGTH);
  if (code) return { code };
  const raw = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (!raw) return { problem: final ? t("settings.computer.code.empty") : null };
  const odd = [...raw].find((c) => !CODE_ALPHABET.includes(c));
  if (odd === "U") return { problem: t("settings.computer.code.noU") };
  if (odd) return { problem: t("settings.computer.code.alnum") };
  if (raw.length > CODE_LENGTH) return { problem: t("settings.computer.code.tooLong") };
  const missing = CODE_LENGTH - raw.length;
  return { problem: final ? tPlural("settings.computer.code.missing", missing) : null };
}

// ── A pairing's end ────────────────────────────────────────────────────────────────────────
export interface EndSay {
  title: string;
  /** The page's own sentence. */
  body?: string;
  /** A contract sentence, shown exactly as written there. */
  exact?: string;
  /** A quieter line under it. */
  hint?: string;
  /** How it is drawn: a red cross, an amber «again», a field marked wrong, a green tick. */
  mark: "no" | "again" | "field" | "ok";
  /** What the main button does. */
  next?: "again" | "retype" | "new-code" | "bridge" | "retry";
}
/** Why a pairing ended without pairing, said on the side that reads it. */
export function failureSay(reason: PairingFailure, side: PairingSide): EndSay {
  const offer = side === "offer";
  switch (reason) {
    case "no-bridge":
      return { title: t("settings.computer.fail.noBridge.title"), body: t("settings.computer.fail.noBridge.body"), mark: "no", next: "bridge" };
    case "not-reachable-here":
      return { title: t("settings.computer.fail.notReachableHere.title"), body: t("settings.computer.fail.notReachableHere.body"), mark: "no" };
    case "bridge-unreachable":
      return offer
        ? { title: t("settings.computer.fail.bridgeUnreachable.title"), body: t("settings.computer.fail.bridgeUnreachable.bodyOffer"), mark: "no", next: "retry" }
        : { title: t("settings.computer.fail.bridgeUnreachable.title"), body: t("settings.computer.fail.bridgeUnreachable.bodyAccept"), mark: "field", next: "retry" };
    case "code-invalid":
      return { title: t("settings.computer.fail.codeInvalid.title"), body: t("settings.computer.fail.codeInvalid.body"), mark: "field", next: "retype" };
    case "code-unknown":
      return {
        title: t("settings.computer.fail.codeUnknown.title"),
        body: t("settings.computer.fail.codeUnknown.body"),
        hint: t("settings.computer.fail.codeUnknown.hint"),
        mark: "field",
        next: "retype",
      };
    case "code-in-use":
      return {
        title: t("settings.computer.fail.codeInUse.title"),
        body: t("settings.computer.fail.codeInUse.body"),
        hint: t("settings.computer.fail.codeInUse.hint"),
        mark: "field",
        next: "retype",
      };
    case "expired":
      return { title: t("settings.computer.fail.expired.title"), body: t("settings.computer.fail.expired.body"), mark: "no", next: offer ? "new-code" : "again" };
    case "no-here":
      return {
        title: t("settings.computer.fail.stopped.title"),
        body: t("settings.computer.fail.noHere.body"),
        mark: "no",
        next: "again",
      };
    case "no-there":
      return { title: t("settings.computer.fail.stopped.title"), body: t("settings.computer.fail.noThere.body"), mark: "no", next: "again" };
    case "lost":
      return { title: t("settings.computer.fail.lost.title"), body: t("settings.computer.fail.lost.body"), hint: t("settings.computer.fail.lost.hint"), mark: "no", next: "again" };
    case "not-trusted":
      return { title: t("settings.computer.fail.notTrusted.title"), body: t("settings.computer.fail.notTrusted.body"), mark: "no", next: "again" };
    case "half":
      return { title: t("settings.computer.fail.unfinished.title"), exact: HALF_WINDOW, hint: t("settings.computer.fail.unfinished.hint"), mark: "again", next: "again" };
    case "unknown":
      return { title: t("settings.computer.fail.unfinished.title"), exact: UNKNOWN_WINDOW, hint: t("settings.computer.fail.unfinished.hint"), mark: "again", next: "again" };
    case "name-invalid":
      return { title: t("settings.computer.fail.nameInvalid.title"), body: t("settings.computer.fail.nameInvalid.body"), mark: "no", next: "again" };
    case "cancelled":
      return { title: t("settings.computer.fail.cancelled.title"), body: t("settings.computer.fail.cancelled.body"), mark: "no", next: "again" };
    case "error":
      return { title: t("settings.computer.fail.error.title"), body: t("settings.computer.somethingWrong"), mark: "no", next: "again" };
  }
}
/** The end that paired, or half-paired, on the side that shows the code. */
export function doneSay(outcome: "paired" | "trusted-unconfirmed" | "trusted-not-kept", side: PairingSide, name: string): EndSay {
  if (side === "accept") return { title: t("settings.computer.done.accept.title", { name }), body: t("settings.computer.done.accept.body"), mark: "ok" };
  if (outcome === "trusted-unconfirmed")
    return { title: t("settings.computer.done.half.title"), exact: HALF_COMPUTER, hint: t("settings.computer.done.half.hint"), mark: "again" };
  if (outcome === "trusted-not-kept") return { title: t("settings.computer.done.notKept.title"), exact: NOT_KEPT_COMPUTER, mark: "again" };
  return { title: t("settings.computer.done.title"), body: t("settings.computer.done.body", { name }), mark: "ok" };
}

/** The live channel wins over an older check. Missing information is not a change of road. */
export function planRoad(c: PairedComputer) {
  return c.live?.road ?? c.inWindow?.road ?? c.status.reach.road;
}

export function planCardWords(item: PairedComputer | DeviceInfo, now: number, checking = false): { look: Look; road: string; when: string } {
  if ("kind" in item) {
    const physical = item.kind === "physical";
    const state = t(`settings.computer.card.device.${item.state}`);
    const os = item.osVersion.replace(/^iOS\s*/i, "");
    return {
      look: item.state === "connected" || item.state === "booted" ? "on" : "off",
      road: physical ? (item.connectionType === "network" ? t("settings.computer.card.network") : "USB") : t("settings.computer.card.simulator"),
      when: `${state} · iOS${os ? ` ${os}` : ""}`,
    };
  }
  const look = checking ? "wait" : lookOf(item.status);
  const { checkedAt, lastContact } = item.status.reach;
  const road = planRoad(item);
  switch (look) {
    case "on":
      return { look, road: t(road === "bridge" ? "settings.computer.road.bridge" : road ? "settings.computer.road.lan" : "settings.computer.reachable"), when: checkedAt != null ? when(checkedAt, now) : "" };
    case "wait":
      return { look, road: t("settings.computer.card.connecting"), when: checking ? t("settings.computer.card.checkingNow") : t("settings.computer.card.moment") };
    case "off":
      return { look, road: t("settings.computer.card.unreachable"), when: lastContact != null ? when(lastContact, now) : t("settings.computer.card.neverSeen") };
    case "version":
      return { look, road: t("settings.computer.card.version"), when: t("settings.computer.card.toUpdate") };
    case "removed":
      return { look, road: t("settings.computer.card.removed"), when: t("settings.computer.card.toRepair") };
    case "unknown":
      return { look, road: t("settings.computer.card.toCheck"), when: checkedAt != null ? when(checkedAt, now) : t("settings.computer.checked.never") };
  }
}

export function gateLabel(mac: ThisMac) {
  if (!mac.bridge) return t("settings.computer.gate.none");
  if (offConfirmed(mac)) return t("settings.computer.gate.closed");
  // A stop that is still awaiting confirmation must never promise the gate is closed.
  return mac.bridge.replace(/^wss?:\/\//, "").replace(/\/$/, "");
}

/** The summary's separate words let the narrow dock omit just the adjective. */
export function planSummary(mac: ThisMac, computers: readonly PairedComputer[], devices: readonly DeviceInfo[], enabled: boolean, checking = false) {
  const count = computers.length;
  const up = computers.filter(c => c.status.reach.state === "reachable").length;
  const connected = devices.filter(d => d.state === "connected" || d.state === "booted").length;
  const howMany = (n: number) => tPlural("settings.computer.summary.devices", n);
  const tail = enabled ? howMany(connected) : t("settings.computer.summary.deviceOff");
  if (checking)
    return { title: t("settings.computer.summary.checking.title"), detail: enabled ? tPlural("settings.computer.summary.checkingWith", count, { devices: howMany(devices.length) }) : tPlural("settings.computer.summary.checking", count) };
  if (offConfirmed(mac)) return { title: t("settings.computer.mac.off.word"), detail: t("settings.computer.summary.offDetail"), tail };
  const title = { cadrega: defaultBridgeLabel, own: () => t("settings.computer.summary.own"), none: () => t("settings.computer.summary.none") }[bridgeKind(mac.bridge)]();
  return { title, detail: count ? t("settings.computer.summary.upOf", { up, count }) : t("settings.computer.summary.empty"), adjective: count ? tPlural("settings.computer.summary.reachable", count) : "", tail };
}
