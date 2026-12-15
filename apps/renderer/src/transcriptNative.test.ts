import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fixtures } from "../../../scripts/shell/transcript-fixtures";

// The native shell's timeline (crates/transcript) is checked against these files: when the
// timeline's logic here moves, write them again (node scripts/shell/write-transcript-fixtures.mjs)
// and run its tests (cargo test -p cadrega-transcript), which say where the port answers otherwise.
it("the native timeline's fixtures are the web build's answers as they are", async () => {
  for (const [name, value] of Object.entries(await fixtures())) {
    const written = JSON.parse(readFileSync(new URL(`../../../crates/transcript/fixtures/${name}`, import.meta.url), "utf8"));
    expect(written, name).toEqual(JSON.parse(JSON.stringify(value)));
  }
}, 60_000);
