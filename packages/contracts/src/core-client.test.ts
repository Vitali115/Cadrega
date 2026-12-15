import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fixtures } from "../../../scripts/core-client/fixtures";

// The Rust client (crates/core-client) is checked against this file: when the contracts it
// mirrors move, write it again (node scripts/core-client/write-fixtures.mjs) and run its tests
// (cargo test -p cadrega-core-client), which say what the client no longer reads.
it("the Rust client's fixtures are the contracts as they are", () => {
  const written = JSON.parse(readFileSync(new URL("../../../crates/core-client/fixtures/contracts.json", import.meta.url), "utf8"));
  expect(written).toEqual(JSON.parse(JSON.stringify(fixtures())));
});
