import { afterEach, describe, expect, it, vi } from "vitest";
import { held, hold, holdingsNow, release, sayHoldingsTo } from "./holding";

/**
 * What a Settings page holds that its close would lose (holding.ts; the conductor, 2026-11-26): the
 * one answer, section by section, each with what holds and what does not; then what the page says.
 */
describe("what each section of Settings holds", () => {
  it("Providers: a sign-in in progress, its code pasted, the new account's sheet, an API key typed, a name edited", () => {
    expect(held({ kind: "sign-in", status: "pending" })).toBe("a sign-in in progress");
    for (const status of ["completed", "cancelled", "failed", null, undefined]) expect(held({ kind: "sign-in", status })).toBeNull();
    expect(held({ kind: "sign-in code", code: "abc#123" })).toBe("a sign-in code not yet sent");
    expect(held({ kind: "sign-in code", code: "  " })).toBeNull();
    expect(held({ kind: "account draft", open: true })).toBe("a new account not yet added");
    expect(held({ kind: "account draft", open: false })).toBeNull();
    expect(held({ kind: "api key", key: "sk-ant-x" })).toBe("an API key not yet saved");
    expect(held({ kind: "api key", key: "" })).toBeNull();
    expect(held({ kind: "name", typed: "Lavoro 2", saved: "Lavoro" })).toBe("a name not yet kept");
    expect(held({ kind: "name", typed: "Lavoro", saved: "Lavoro" })).toBeNull();
    expect(held({ kind: "name", typed: null, saved: "Lavoro" })).toBeNull();
  });

  it("Appearance and Stili: a colour half typed; Stili's copy being named and a version's name being edited", () => {
    expect(held({ kind: "colour", typed: "#12", saved: "#123456" })).toBe("a colour half typed");
    expect(held({ kind: "colour", typed: "#123456", saved: "#123456" })).toBeNull();
    expect(held({ kind: "style copy", naming: "Fumé mio" })).toBe("a style copy not yet made");
    expect(held({ kind: "style copy", naming: null })).toBeNull();
    expect(held({ kind: "version name", naming: true, typed: "prima della prova", saved: "" })).toBe("a version's name not yet kept");
    expect(held({ kind: "version name", naming: true, typed: "", saved: "" })).toBeNull();
    expect(held({ kind: "version name", naming: false, typed: "x", saved: "" })).toBeNull();
  });

  it("Voice: the personality's words edited and not yet kept", () => {
    expect(held({ kind: "personality", typed: "Be brief.", saved: "" })).toBe("the voice's personality not yet kept");
    expect(held({ kind: "personality", typed: "Be brief.", saved: "Be brief." })).toBeNull();
    expect(held({ kind: "personality", typed: null, saved: "Be brief." })).toBeNull();
  });

  it("Orchestra: a budget being typed that is not the one saved", () => {
    expect(held({ kind: "budget", editing: true, typed: "12.", saved: "10" })).toBe("a budget not yet saved");
    expect(held({ kind: "budget", editing: true, typed: "10", saved: "10" })).toBeNull();
    expect(held({ kind: "budget", editing: false, typed: "12", saved: "10" })).toBeNull();
  });

  it("Importa chat: a link typed, threads picked (or all), the plan open", () => {
    const nothing = { kind: "import" as const, link: "", picked: 0, all: false, planning: false };
    expect(held(nothing)).toBeNull();
    expect(held({ ...nothing, link: "https://chatgpt.com/c/1" })).toBe("a thread's link not yet imported");
    expect(held({ ...nothing, picked: 3 })).toBe("threads picked to import");
    expect(held({ ...nothing, all: true })).toBe("threads picked to import");
    expect(held({ ...nothing, planning: true })).toBe("an import plan open");
  });

  it("Computer: a pairing under way, a rename edited, a bridge typed, the GitHub owners edited, a pairing's end unseen", () => {
    expect(held({ kind: "computer sheet", open: true })).toBe("a pairing under way");
    expect(held({ kind: "computer sheet", open: false })).toBeNull();
    expect(held({ kind: "rename", edited: true })).toBe("a new name not yet saved");
    expect(held({ kind: "rename", edited: false })).toBeNull();
    expect(held({ kind: "bridge", typed: "wss://ponte.example" })).toBe("a bridge address not yet saved");
    expect(held({ kind: "bridge", typed: null })).toBeNull();
    expect(held({ kind: "name", typed: "Mac di casa", saved: "MacBook" })).toBe("a name not yet kept");
    expect(held({ kind: "owners", typed: "acme, me", saved: "acme" })).toBe("GitHub owners not yet saved");
    expect(held({ kind: "owners", typed: "acme ", saved: "acme" })).toBeNull();
    expect(held({ kind: "computer outcome", unseen: true })).toBe("a pairing's end not yet seen");
    expect(held({ kind: "computer outcome", unseen: false })).toBeNull();
  });
});

describe("what the page says to its helper", () => {
  afterEach(() => sayHoldingsTo(undefined));

  it("says what it holds as it changes, each reason once, and nothing when it holds nothing", () => {
    const said: string[][] = [];
    sayHoldingsTo((reasons) => said.push(reasons));
    // Said at once when it starts listening: nothing held yet.
    expect(said).toEqual([[]]);
    const signIn = {}, code = {}, colour = {};
    hold(signIn, "a sign-in in progress");
    hold(code, null);
    hold(colour, "a colour half typed");
    hold(colour, "a colour half typed");
    expect(holdingsNow()).toEqual(["a sign-in in progress", "a colour half typed"]);
    hold(code, "a sign-in in progress");
    release(colour);
    hold(signIn, null);
    release(code);
    expect(said).toEqual([[], ["a sign-in in progress"], ["a sign-in in progress", "a colour half typed"], ["a sign-in in progress"], []]);
  });

  it("outside a surface it says nothing to anyone, and still knows what it holds", () => {
    const sink = vi.fn();
    const owner = {};
    hold(owner, "an API key not yet saved");
    expect(holdingsNow()).toEqual(["an API key not yet saved"]);
    expect(sink).not.toHaveBeenCalled();
    sayHoldingsTo(sink);
    expect(sink).toHaveBeenCalledWith(["an API key not yet saved"]);
    release(owner);
  });
});
