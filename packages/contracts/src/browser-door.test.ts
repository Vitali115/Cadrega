import { expect, it } from "vitest";
import fixtures from "./fixtures/browser-door.json";
import {
  BROWSER_DOOR_COMMANDS,
  BROWSER_DOOR_SCHEMAS,
  BROWSER_REFUSALS,
  BROWSER_REMOTE_REFUSALS,
  BrowserRefusal,
  browserAccessSchema,
  browserPageOpenSchema,
  browserPageStateSchema,
  browserPushSchema,
  browserRefusalSchema,
  browserStateAnswerSchema,
  commandSchema,
  decodePageOpen,
  encodePageOpen,
} from "./index";

/** Delivery 3: what crosses from a window to the Computer that owns the pages (browser-door.ts), over browser-remote.ts's shapes, against its fixtures. */

it("every door command passes its exact schema and the core's command union; what the door refuses is refused", () => {
  expect(Object.keys(fixtures.commands).sort()).toEqual([...BROWSER_DOOR_COMMANDS].sort());
  for (const [method, command] of Object.entries(fixtures.commands)) {
    expect(BROWSER_DOOR_SCHEMAS[method as keyof typeof BROWSER_DOOR_SCHEMAS].safeParse(command).success, method).toBe(true);
    expect(commandSchema.safeParse(command).success, method).toBe(true);
  }
  for (const [name, command] of Object.entries(fixtures.refused)) {
    const schema = BROWSER_DOOR_SCHEMAS[(command as { method: keyof typeof BROWSER_DOOR_SCHEMAS }).method];
    expect(schema.safeParse(command).success, name).toBe(false);
  }
});

it("the answers, the pushes and the refusals use browser-remote.ts's page state; the door's codes extend the helper's", () => {
  const state = browserPageStateSchema.parse(fixtures.state);
  const you = { computer: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", window: "w-7c1" };
  browserStateAnswerSchema.parse({ state, you });
  expect(browserStateAnswerSchema.safeParse({ state }).success).toBe(false);
  browserAccessSchema.parse(fixtures.access);
  browserPushSchema.parse({ type: "browserState", state });
  browserPushSchema.parse({ type: "browserAccess", access: fixtures.access });
  expect(browserRefusalSchema.parse(new BrowserRefusal("off", fixtures.refusal.error).body())).toEqual(fixtures.refusal);
  for (const code of BROWSER_REMOTE_REFUSALS) expect(BROWSER_REFUSALS).toContain(code);
  expect(BROWSER_REFUSALS.filter((c) => !(BROWSER_REMOTE_REFUSALS as readonly string[]).includes(c))).toEqual(["port", "busy", "unavailable"]);
});

it("a page's stream opens by its header: both modes round-trip; anything else is no opening", () => {
  for (const open of [fixtures.open.picture, fixtures.open.download]) expect(decodePageOpen(encodePageOpen(browserPageOpenSchema.parse(open)))).toEqual(open);
  expect(decodePageOpen(undefined)).toBeNull();
  expect(decodePageOpen("not base64url!")).toBeNull();
  expect(decodePageOpen(Buffer.from(JSON.stringify({ ...fixtures.open.picture, path: "/etc" })).toString("base64url"))).toBeNull();
  expect(decodePageOpen("A".repeat(5000))).toBeNull();
});

it("a server's resource: an older Computer's (without the new fields) and a newer one's both read", () => {
  expect(fixtures.resource.old).not.toHaveProperty("listening");
  expect(fixtures.resource.new.listening).toEqual([{ port: 5173, since: 1732440002000 }]);
});
