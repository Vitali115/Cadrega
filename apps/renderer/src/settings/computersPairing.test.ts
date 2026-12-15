import { describe, expect, it } from "vitest";
import type { PairingEvent } from "../../../../packages/contracts/src/computers";
import { answered, canSayYes, dotsOf, editName, newSheet, renameAfter, sheetEvent, stepOf, submitCode, tick, typeCode, type SheetState } from "./computersPairing";

const play = (s: SheetState, events: PairingEvent[]) => events.reduce(sheetEvent, s);
const WORDS = ["faro", "pane", "vento", "mela"];

describe("the sheet on the side that shows the code", () => {
  it("shows the code only once the bridge took it, then each step in turn", () => {
    let s: SheetState = { ...newSheet("offer"), id: "p1" };
    expect(stepOf(s)).toBe("asking");
    s = play(s, [{ id: "p1", kind: "code", code: "4K7Q29MXA3", expiresAt: 1000 }]);
    expect(stepOf(s)).toBe("code");
    s = play(s, [{ id: "p1", kind: "joined" }]);
    expect(stepOf(s)).toBe("joined");
    s = play(s, [{ id: "p1", kind: "words", words: WORDS }]);
    expect([stepOf(s), dotsOf(s), canSayYes(s)]).toEqual(["words", 2, true]);
    s = answered(s, true);
    expect(stepOf(s)).toBe("words");
    s = play(s, [{ id: "p1", kind: "their-answer", yes: true }, { id: "p1", kind: "their-name", name: "Officina" }]);
    expect([stepOf(s), dotsOf(s), s.name]).toEqual(["name", 3, "Officina"]);
    s = play(s, [{ id: "p1", kind: "done", outcome: "paired", other: { id: "v1", name: "Officina" } }]);
    expect(stepOf(s)).toBe("done");
  });
  it("leaves alone events of another pairing and anything after a failure", () => {
    const s = { ...newSheet("offer"), id: "p1" };
    expect(play(s, [{ id: "p2", kind: "code", code: "X", expiresAt: 1 }])).toBe(s);
    const failed = play(s, [{ id: "p1", kind: "failed", reason: "lost", message: "chiuso" }]);
    expect(stepOf(failed)).toBe("failed");
    expect(play(failed, [{ id: "p1", kind: "done", outcome: "paired", other: { id: "v", name: "x" } }])).toBe(failed);
  });
  it("tells the other side's «no» from a lost connection", () => {
    const words = play({ ...newSheet("offer"), id: "p1" }, [{ id: "p1", kind: "words", words: WORDS }]);
    const no = play(words, [{ id: "p1", kind: "their-answer", yes: false }]);
    expect([stepOf(no), no.theirs, canSayYes(no)]).toEqual(["words", false, false]);
    expect(play(no, [{ id: "p1", kind: "failed", reason: "no-there", message: "" }]).failure!.reason).toBe("no-there");
  });
  it("ends at once with this side's own «no»", () => {
    const words = play({ ...newSheet("offer"), id: "p1" }, [{ id: "p1", kind: "words", words: WORDS }]);
    expect(answered(words, false).failure).toEqual({ reason: "no-here", message: "" });
  });
});

describe("the sheet on the side that types the code", () => {
  it("reads the code before asking, and asks only for one that can be", () => {
    let s: SheetState = typeCode(newSheet("accept"), "4k7q2");
    expect([stepOf(s), s.problem]).toEqual(["typing", null]);
    let r = submitCode(s);
    expect(r.code).toBeUndefined();
    expect(r.sheet.problem).toBe("Mancano 5 caratteri: un codice ne ha dieci.");
    s = typeCode(s, "4k7q2-9mxa3");
    r = submitCode(s);
    expect(r.code).toBe("4K7Q29MXA3");
    expect(stepOf(r.sheet)).toBe("finding");
  });
  it("confirms the four words one at a time, in order, before «Coincidono»", () => {
    let s: SheetState = play({ ...newSheet("accept"), id: "p1" }, [{ id: "p1", kind: "joined" }, { id: "p1", kind: "words", words: WORDS }]);
    expect(canSayYes(s)).toBe(false);
    s = tick(s, 2);
    expect(s.ticks).toBe(0);
    s = tick(tick(s, 0), 1);
    expect(s.ticks).toBe(2);
    s = tick(s, 0);
    expect(s.ticks).toBe(0);
    for (let i = 0; i < 4; i++) s = tick(s, i);
    expect([s.ticks, canSayYes(s)]).toEqual([4, true]);
    s = answered(s, true);
    expect(tick(s, 3)).toBe(s);
  });
  it("starts the name from the Computer's own, and renames after the end only when the person changed it", () => {
    let s: SheetState = play({ ...newSheet("accept"), id: "p1" }, [{ id: "p1", kind: "words", words: WORDS }, { id: "p1", kind: "their-answer", yes: true }]);
    s = answered(s, true);
    s = play(s, [{ id: "p1", kind: "their-name", name: "Studio" }]);
    expect(renameAfter(s)).toBeNull();
    s = play(s, [{ id: "p1", kind: "done", outcome: "paired", other: { id: "c1", name: "Studio" } }]);
    expect([s.name, renameAfter(s)]).toEqual(["Studio", null]);
    expect(renameAfter(editName(s, "  Studio di casa "))).toEqual({ id: "c1", name: "Studio di casa" });
    expect(renameAfter(editName(s, "   "))).toEqual({ problem: "Scrivi un nome." });
    // A name the person typed before the proposed one came stays theirs.
    const typedFirst = play(editName({ ...newSheet("accept"), id: "p1" }, "Mio"), [{ id: "p1", kind: "their-name", name: "Studio" }]);
    expect(typedFirst.name).toBe("Mio");
  });
});
