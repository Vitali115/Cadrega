/**
 * What a Settings page holds of the person's that closing it would lose (the conductor, 2026-11-26).
 * The native shell closes Settings five minutes after it is dismissed (surface-policy.json
 * `settingsAway`); a person who started a sign-in and went to the browser to finish it, or who left
 * a field half written, must find it as left. So the page says what it holds, as it changes, and the
 * helper answers the shell's close with `surface.kept` while it holds anything (shell-host.ts `close`).
 *
 * Every section was gone through (Settings.tsx mounts only the section shown; what it holds is that
 * section's). What can be held, by section:
 * - Providers: a sign-in in progress (its browser page open, its code still to paste), the code
 *   pasted and not yet sent, the new account's sheet open, an API key typed, an account's name
 *   edited and not yet kept (it is kept on Return or leaving the field).
 * - Appearance and Stili: a colour's hex half typed (a whole one is saved at once); Stili also the
 *   name of the copy being made (its dialog open) and a version's name being edited.
 * - Voice: the personality's words edited and not yet kept (kept on leaving the field).
 * - Orchestra: the budget being typed and not what is saved.
 * - Importa chat: a thread's link typed, the threads picked, the plan before importing open.
 * - Computer: a pairing under way (its sheet open), a rename dialog edited, the bridge's address
 *   typed, this Mac's name edited, the GitHub owners edited, a pairing's end the person has still to
 *   see.
 * Nothing in: Default models (its filter is a search), Connect (the Wallet's sign-ins are the
 * core's, its card picking holds no text), Moveset, Bots, Deleted Bots, Archived chats, History
 * (questions asked, nothing typed), Settings' own search. A section's question dialog (remove,
 * forget, turn off) holds a choice not yet made, nothing typed: not counted.
 */
import { useEffect, useRef } from "react";

/** One thing a section may hold, as its own facts say it. */
export type Holding =
  | { kind: "sign-in"; status: string | null | undefined }
  | { kind: "sign-in code"; code: string }
  | { kind: "account draft"; open: boolean }
  | { kind: "api key"; key: string }
  | { kind: "name"; typed: string | null; saved: string }
  | { kind: "colour"; typed: string; saved: string }
  | { kind: "style copy"; naming: string | null }
  | { kind: "version name"; naming: boolean; typed: string; saved: string }
  | { kind: "personality"; typed: string | null; saved: string }
  | { kind: "budget"; editing: boolean; typed: string; saved: string }
  | { kind: "import"; link: string; picked: number; all: boolean; planning: boolean }
  | { kind: "computer sheet"; open: boolean }
  | { kind: "rename"; edited: boolean }
  | { kind: "bridge"; typed: string | null }
  | { kind: "owners"; typed: string; saved: string }
  | { kind: "computer outcome"; unseen: boolean };

/** THE answer: what a holding keeps, in words, or null when it keeps nothing. */
export function held(h: Holding): string | null {
  switch (h.kind) {
    case "sign-in":
      return h.status === "pending" ? "a sign-in in progress" : null;
    case "sign-in code":
      return h.code.trim() ? "a sign-in code not yet sent" : null;
    case "account draft":
      return h.open ? "a new account not yet added" : null;
    case "api key":
      return h.key.trim() ? "an API key not yet saved" : null;
    case "name":
      return h.typed !== null && h.typed !== h.saved ? "a name not yet kept" : null;
    case "colour":
      return h.typed !== h.saved ? "a colour half typed" : null;
    case "style copy":
      return h.naming !== null ? "a style copy not yet made" : null;
    case "version name":
      return h.naming && h.typed !== h.saved ? "a version's name not yet kept" : null;
    case "personality":
      return h.typed !== null && h.typed !== h.saved ? "the voice's personality not yet kept" : null;
    case "budget":
      return h.editing && h.typed.trim() !== h.saved.trim() ? "a budget not yet saved" : null;
    case "import":
      return h.link.trim() ? "a thread's link not yet imported" : h.picked > 0 || h.all ? "threads picked to import" : h.planning ? "an import plan open" : null;
    case "computer sheet":
      return h.open ? "a pairing under way" : null;
    case "rename":
      return h.edited ? "a new name not yet saved" : null;
    case "bridge":
      return h.typed !== null ? "a bridge address not yet saved" : null;
    case "owners":
      return h.typed.trim() !== h.saved.trim() ? "GitHub owners not yet saved" : null;
    case "computer outcome":
      return h.unseen ? "a pairing's end not yet seen" : null;
  }
}

/** What the page holds now, by the component holding each (`useHolding`). */
const holdings = new Map<object, string>();
let sink: ((reasons: string[]) => void) | undefined;
let said = "";

/** Where the page says what it holds: the helper, in a surface of the native shell (SettingsSurface.tsx). */
export function sayHoldingsTo(next: ((reasons: string[]) => void) | undefined) {
  sink = next;
  said = "";
  if (sink) tell();
}
/** What the page holds now, each reason once. */
export function holdingsNow(): string[] {
  return [...new Set(holdings.values())];
}
function tell() {
  const now = holdingsNow();
  const word = JSON.stringify(now);
  if (!sink || word === said) return;
  said = word;
  sink(now);
}
/** A component's holding: what it keeps now (null: nothing), said when it changes. */
export function hold(owner: object, reason: string | null) {
  if (reason === null) holdings.delete(owner);
  else holdings.set(owner, reason);
  tell();
}
/** A component gone: what it held goes with it. */
export function release(owner: object) {
  if (holdings.delete(owner)) tell();
}

/** In a section's component: what it holds, as its facts change. */
export function useHolding(h: Holding) {
  const owner = useRef({}).current;
  const reason = held(h);
  useEffect(() => hold(owner, reason), [owner, reason]);
  useEffect(() => () => release(owner), [owner]);
}
