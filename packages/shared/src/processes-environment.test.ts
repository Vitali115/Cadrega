// What a reason with a fixed environment gives its child (Sol's confirmation of the eleventh
// reading): a fresh object made by processes.ts, without a prototype (Node passes a given object's
// inherited enumerable names on to the child), holding exactly the fixed names. child_process is
// replaced by a recorder here: nothing is started.
import { describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => [] as Array<{ way: string; file: string; args: unknown; options: Record<string, unknown> | undefined }>);
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  const record = (way: string) => (file: string, args: unknown, options?: unknown) => {
    calls.push({ way, file, args, options: options && typeof options === "object" ? (options as Record<string, unknown>) : undefined });
    return { fixture: true };
  };
  return { ...real, spawn: record("spawn"), execFile: record("execFile") };
});
const { CODE_IDENTITY_ENV, own, SCREEN_APP_ENV, SCREEN_VIEWER_APP } = await import("./processes");

const given = () => calls.at(-1)!.options!.env as Record<string, string>;
const exactly = (env: Record<string, string>, fixed: Readonly<Record<string, string>>) => {
  expect(Object.getPrototypeOf(env)).toBeNull();
  const names: string[] = [];
  for (const name in env) names.push(name);
  expect(names.sort()).toEqual(Object.keys(fixed).sort());
  for (const name of names) expect(env[name]).toBe(fixed[name]);
};

describe("a fixed environment is made by the module, fresh, for each start", () => {
  it("«screen app»: exactly PATH=/usr/bin:/bin, added to the call's options", () => {
    own("screen app").execFile("/usr/bin/open", ["-a", SCREEN_VIEWER_APP, "vnc://127.0.0.1:5901"], { timeout: 10_000 }, () => {});
    exactly(given(), SCREEN_APP_ENV);
    expect(calls.at(-1)!.options!.timeout).toBe(10_000);
  });

  it("«code identity»: exactly its fixed map, also when the call gives no options, and a new object each time", () => {
    own("code identity").execFile("/usr/bin/nettop", ["-L", "1", "-m", "tcp", "-n", "-x", "-J", "state"], () => {});
    const first = given();
    exactly(first, CODE_IDENTITY_ENV);
    own("code identity").execFile("/usr/bin/codesign", ["--verify", "+1"], { encoding: "utf8" }, () => {});
    exactly(given(), CODE_IDENTITY_ENV);
    expect(given()).not.toBe(first);
    expect(Object.isFrozen(CODE_IDENTITY_ENV)).toBe(true);
  });
});
