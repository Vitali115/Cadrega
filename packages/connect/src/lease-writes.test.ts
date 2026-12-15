import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { READER_METHODS, readerCommand } from "./read-lease";

/**
 * The shell's two writes on another Computer (a chat's read mark, a row's pin or archive) go by the
 * broker's control socket alone (control-protocol.ts `read`, `flag`; broker.ts `write`): the read
 * lease stays read-only by construction. Every write form of the contract's fixtures, the exact
 * ones the helper's door admits included, is refused at the lease before a byte reaches the
 * Computer.
 */
const fixture = JSON.parse(readFileSync(new URL("../../contracts/src/fixtures/continuity.json", import.meta.url), "utf8")) as {
  cases: Array<{ name: string; request: Record<string, unknown> }>;
};

it("no write of the contract is a row of the lease", () => {
  const writes = new Set(fixture.cases.map((c) => String(c.request.method)));
  for (const method of writes) expect(READER_METHODS, method).not.toContain(method);
});

it("every request of the contract's fixtures is refused by the lease, for a chat of its live catalog too", () => {
  for (const c of fixture.cases) expect(readerCommand(Buffer.from(JSON.stringify(c.request)), () => true).kind, c.name).toBe("refused");
});
