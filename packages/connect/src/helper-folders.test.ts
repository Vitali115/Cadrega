// Delivery 2: the door's rows for another Computer's folders (helper-table.ts), against the contract's
// fixture (contracts/src/fixtures/projects.json): exactly their fields; adding a root never from here.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { helperCommand, HELPER_METHODS } from "./helper-table";

const fixture = JSON.parse(readFileSync(new URL("../../contracts/src/fixtures/projects.json", import.meta.url), "utf8"));

it("admits the folder commands only in their exact forms, and says why each other form is refused", () => {
  for (const c of fixture.folders.requests as Array<{ name: string; door: string; request: object }>) {
    const verdict = helperCommand(Buffer.from(JSON.stringify(c.request)));
    expect(verdict.ok, `${c.name}: ${verdict.ok ? "" : verdict.why}`).toBe(c.door === "admitted");
    if (!verdict.ok) expect(verdict.why).toMatch(/folders\.(roots|list|create)/);
  }
  expect([HELPER_METHODS["folders.roots"], HELPER_METHODS["folders.list"], HELPER_METHODS["folders.create"]]).toEqual([{ kind: "read" }, { kind: "read" }, { kind: "chat" }]);
  // What stays refused from here: a project's local id, the candidates, GitHub's state, any file listing.
  for (const method of ["project.id", "projects.candidates", "github.status", "files.list", "files.listDir"])
    expect(helperCommand(Buffer.from(JSON.stringify({ method, cwd: "/x", repository: "github.com/o/r" }))).ok, method).toBe(false);
});
