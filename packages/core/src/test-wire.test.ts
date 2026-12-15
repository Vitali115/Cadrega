import { describe, expect, it } from "vitest";
import { testWire } from "./test-wire";

describe("a check's other wire", () => {
  it("is a whole number from 0 to a million", () => {
    expect(testWire("3")).toBe(3);
    expect(testWire("0")).toBe(0);
    expect(testWire("1000000")).toBe(1_000_000);
  });
  it("is no switch otherwise", () => {
    for (const value of [undefined, "", " 3", "3 ", "-1", "2.5", "1e3", "0x3", "1000001", "99999999", "tre"]) expect(testWire(value)).toBeUndefined();
  });
});
