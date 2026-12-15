import { expect, it } from "vitest";
import fixtures from "../../contracts/src/fixtures/browser-door.json";
import { BROWSER_DOOR_COMMANDS } from "../../contracts/src/browser-door";
import { HELPER_METHODS, helperCommand } from "./helper-table";

/** Delivery 3: the door's rows for that Computer's browser: each command passes with exactly its fields, nothing more or less. */
const asks = (command: unknown) => helperCommand(Buffer.from(JSON.stringify(command)));

it("every browser command has a row and passes with its exact fields", () => {
  for (const method of BROWSER_DOOR_COMMANDS) expect(HELPER_METHODS[method], method).toBeDefined();
  for (const [method, command] of Object.entries(fixtures.commands)) expect(asks(command), method).toMatchObject({ ok: true });
});

it("a field more, a field less, a target with the window's exposure, an address on «Apri»: refused with why", () => {
  for (const [name, command] of Object.entries(fixtures.refused)) {
    const verdict = asks(command);
    expect(verdict.ok, name).toBe(false);
    if (!verdict.ok) expect(verdict.why, name).toMatch(/fields|browser|exactly/);
  }
});
