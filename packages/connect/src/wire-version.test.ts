import { expect, it } from "vitest";
import { WIRE_VERSION } from "../../contracts/src/wire";
import { wireRefusal } from "./client";
import { coreRecordOf, hostRecordOf } from "./core-file";
import { readableVersion } from "./probe";

/**
 * The wire's version on the way from a core to a window (packages/contracts/src/wire.ts): what the
 * core tells its host on stdin (the app's road) and in core.json (a resident core's), and what a
 * person reads. The refusal through a real host and client is in pages.test.ts.
 */
const record = { url: "http://127.0.0.1:4000", pid: 42, startedAt: 1, build: "0123456789abcdef", dataDir: "/x", remote: "a".repeat(64) };

it("the core's record to its host carries its wire version and its release; one that is not a whole number is dropped", () => {
  expect(hostRecordOf({ ...record, wire: WIRE_VERSION, release: "0.1.0 · 19/11/2026 10:00" })).toMatchObject({ wire: WIRE_VERSION, release: "0.1.0 · 19/11/2026 10:00" });
  for (const wire of [-1, 1.5, "1", null, 2_000_000]) expect(hostRecordOf({ ...record, wire })).not.toHaveProperty("wire");
  expect(coreRecordOf({ ...record, token: "t", link: null, wire: 3 }).wire).toBe(3);
  expect(coreRecordOf({ ...record, token: "t", link: null, wire: "3" })).not.toHaveProperty("wire");
});

it("the refusal names the older side; equal versions, or none said here, are no refusal", () => {
  expect(wireRefusal({ wire: 2 }, { wire: 2, release: "x" })).toBeUndefined();
  expect(wireRefusal({}, { wire: 7 })).toBeUndefined();
  expect(wireRefusal({ wire: 2, release: "a" }, { wire: 1, release: "b" })).toMatchObject({ older: "there", why: expect.stringMatching(/: aggiorna il Computer$/) });
  expect(wireRefusal({ wire: 2, release: "a" }, { wire: 5, release: "b" })).toMatchObject({ older: "here", why: expect.stringMatching(/: aggiorna questo Mac$/) });
});

it("a version as a person reads it says the release, the wire's version and the build's first eight", () => {
  expect(readableVersion({ release: "0.1.0 · 19/11/2026 10:00", build: "0123456789abcdef", wire: 3 })).toBe("0.1.0 · 19/11/2026 10:00 · protocollo 3 (01234567)");
  expect(readableVersion({ release: "0.1.0", build: "0123456789abcdef" })).toBe("0.1.0 (01234567)");
  expect(readableVersion({ build: "0123456789abcdef" })).toBe("01234567");
});
