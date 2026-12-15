import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fixtures } from "../../../scripts/shell/sidebar-fixtures";

// The native shell's sidebar (crates/sidebar) is checked against this file: when the
// sidebar's logic here moves, write it again (node scripts/shell/write-sidebar-fixtures.mjs)
// and run its tests (cargo test -p cadrega-sidebar), which say where the port answers otherwise.
it("the native sidebar's fixtures are the web build's answers as they are", () => {
  const written = JSON.parse(readFileSync(new URL("../../../crates/sidebar/fixtures/sidebar.json", import.meta.url), "utf8"));
  expect(written).toEqual(JSON.parse(JSON.stringify(fixtures())));
});
