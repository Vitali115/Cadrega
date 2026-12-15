import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { unreached, type Unreached } from "./reach-words";
import { RelayRefused } from "./relay-socket";

/**
 * A Computer not reached, said in ONE place (reach-words.ts): its words for each failure, and no
 * other product file of Connect writing them (the look of probe.ts and the broker's sessions both
 * ask the function). The broker and the look are compared on real failures in broker.test.ts.
 */
const FAILURES: Array<[Unreached, ReturnType<typeof unreached>]> = [
  [{ at: "carrier", error: new RelayRefused(4003, "ticket refused"), bridge: true }, { why: "il ponte non ha fatto entrare", access: { state: "unconfirmed" } }],
  [{ at: "carrier", error: new RelayRefused(4004, "nobody in the room"), bridge: true }, { why: "non è collegato al ponte" }],
  [{ at: "carrier", error: new RelayRefused(1006, ""), bridge: true }, { why: "il ponte non risponde" }],
  [{ at: "carrier", error: new Error("ECONNREFUSED"), bridge: true }, { why: "il ponte non risponde" }],
  [{ at: "carrier", error: new Error("ECONNREFUSED"), bridge: false }, { why: "non risponde" }],
  [{ at: "identity" }, { why: "la chiave di questo Mac non si legge" }],
  [{ at: "pin" }, { why: "ha risposto un altro computer", access: { state: "unconfirmed" } }],
  [{ at: "channel" }, { why: "la connessione si è interrotta" }],
];

describe("a Computer not reached, in one function's words", () => {
  it("says each failure, and access only as «not confirmed», never «removed»", () => {
    for (const [failure, said] of FAILURES) expect(unreached(failure), JSON.stringify(failure)).toEqual(said);
    for (const [failure] of FAILURES) expect(unreached(failure).access?.state ?? "unconfirmed").toBe("unconfirmed");
  });

  it("no other product file of Connect writes those words", () => {
    const words = [...new Set(FAILURES.map(([, said]) => said.why))];
    const keys = [
      "core.connect.bridgeDenied",
      "core.connect.notOnBridge",
      "core.connect.bridgeSilent",
      "core.connect.noAnswer",
      "core.connect.keyUnreadable",
      "core.connect.otherComputerAnswered",
      "core.connect.connectionDropped",
    ];
    const product = readdirSync(__dirname).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts") && !/rig\.ts$|^fake-core\.ts$/.test(f));
    const quoted = product.filter((f) => words.some((word) => readFileSync(join(__dirname, f), "utf8").includes(`"${word}"`)));
    const writers = product.filter((f) => keys.some((key) => readFileSync(join(__dirname, f), "utf8").includes(`"${key}"`)));
    expect(quoted).toEqual([]);
    expect(writers).toEqual(["reach-words.ts"]);
  });
});
