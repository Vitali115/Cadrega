/**
 * The pairing sheet's state, on either side, made only from the bridge's events and the person's
 * own steps (pure: the store applies it, the tests drive it). The step on screen is derived from
 * what is known, never stored: a late or early event cannot leave the sheet on a wrong step.
 */
import type { PairingEvent, PairingFailure, PairingSide } from "../../../../packages/contracts/src/computers";
import { readCode, readName } from "./computersWords";

export interface SheetState {
  side: PairingSide;
  /** The pairing's id, once `offer()` / `accept()` answered. */
  id: string | null;
  /** Offer: the code and until when it serves. */
  code?: string;
  expiresAt?: number;
  /** Accept: what the person typed, and why it cannot be a code (said before the bridge is asked). */
  typed: string;
  problem: string | null;
  /** Offer: someone typed the code. Accept: the Computer was found. */
  joined: boolean;
  words?: string[];
  /** Accept: how many words the person confirmed, one at a time, in order. */
  ticks: number;
  /** Each side's answer to the words, once given. */
  ours?: boolean;
  theirs?: boolean;
  /** The name the other side proposes, and the name the person writes (starting from it). */
  theirName?: string;
  name: string;
  nameEdited: boolean;
  done?: { outcome: "paired" | "trusted-unconfirmed" | "trusted-not-kept"; other: { id: string; name: string } };
  failure?: { reason: PairingFailure; message: string };
  /** A call to the bridge in flight (offer, accept, answer, rename, open). */
  busy: boolean;
  /** A call that failed without ending the pairing (a rename after the end), said in the sheet. */
  error?: string;
}

export type SheetStep = "asking" | "code" | "typing" | "finding" | "joined" | "words" | "name" | "done" | "failed";

export function newSheet(side: PairingSide, typed = ""): SheetState {
  return { side, id: null, typed, problem: null, joined: false, ticks: 0, name: "", nameEdited: false, busy: false };
}

export function stepOf(s: SheetState): SheetStep {
  if (s.failure) return "failed";
  if (s.done) return "done";
  if (s.ours === true && s.theirs === true) return "name";
  if (s.words) return "words";
  if (s.joined) return "joined";
  if (s.side === "offer") return s.code ? "code" : "asking";
  return s.id || s.busy ? "finding" : "typing";
}
/** The three dots: 1 the code, 2 the words, 3 the name; a failure keeps the dots of where it came. */
export function dotsOf(s: SheetState): 1 | 2 | 3 {
  if (s.done || (s.ours && s.theirs)) return 3;
  if (s.words) return 2;
  return 1;
}

/** One event of the bridge. Events of another pairing, or after the end, change nothing. */
export function sheetEvent(s: SheetState, e: PairingEvent): SheetState {
  if (e.id !== s.id || s.failure) return s;
  if (s.done && e.kind !== "their-name") return s;
  switch (e.kind) {
    case "code":
      return { ...s, code: e.code, expiresAt: e.expiresAt };
    case "joined":
      return { ...s, joined: true };
    case "words":
      return { ...s, joined: true, words: e.words, ticks: 0, ours: undefined, theirs: undefined };
    case "their-answer":
      return { ...s, theirs: e.yes };
    case "their-name":
      return { ...s, theirName: e.name, name: s.nameEdited ? s.name : e.name };
    case "done":
      return { ...s, done: { outcome: e.outcome, other: e.other }, ours: s.ours ?? true, theirs: s.theirs ?? true, name: s.nameEdited || s.theirName ? s.name : e.other.name, busy: false };
    case "failed":
      return { ...s, failure: { reason: e.reason, message: e.message }, busy: false };
  }
}

/** The person types: the code as the contract reads it, and a problem only once it cannot become one. */
export function typeCode(s: SheetState, text: string): SheetState {
  const read = readCode(text);
  return { ...s, typed: text, problem: "problem" in read ? read.problem : null };
}
/** «Avanti»: the code to ask the bridge for, or the sheet saying why there is none. */
export function submitCode(s: SheetState): { sheet: SheetState; code?: string } {
  const read = readCode(s.typed, true);
  if ("code" in read) return { sheet: { ...s, problem: null, busy: true }, code: read.code };
  return { sheet: { ...s, problem: read.problem } };
}
/**
 * The words confirmed one at a time (the side that typed the code): the next one in order is
 * ticked; an earlier one takes the ticks back to it, to look again.
 */
export function tick(s: SheetState, index: number): SheetState {
  if (s.side !== "accept" || !s.words || s.ours !== undefined) return s;
  if (index === s.ticks) return { ...s, ticks: Math.min(s.words.length, s.ticks + 1) };
  if (index < s.ticks) return { ...s, ticks: index };
  return s;
}
/** «Coincidono» waits on the typing side for every word to be confirmed. */
export function canSayYes(s: SheetState) {
  return !!s.words && s.ours === undefined && s.theirs !== false && (s.side === "offer" || s.ticks >= s.words.length);
}
/** The person's answer, before the bridge confirms it: a «no» ends here and now, with its reason. */
export function answered(s: SheetState, yes: boolean): SheetState {
  if (!yes) return { ...s, ours: false, failure: { reason: "no-here", message: "" } };
  return { ...s, ours: true };
}
export function editName(s: SheetState, name: string): SheetState {
  return { ...s, name, nameEdited: true, error: undefined };
}
/** The name to save after the end, when the person changed the proposed one (null: nothing to rename). */
export function renameAfter(s: SheetState): { id: string; name: string } | { problem: string } | null {
  if (!s.done) return null;
  const read = readName(s.name);
  if ("problem" in read) return read;
  return read.name === s.done.other.name ? null : { id: s.done.other.id, name: read.name };
}
