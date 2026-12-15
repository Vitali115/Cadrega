import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { mobileCommands } from "@cadrega/contracts";
import { identityDir } from "../../connect/src/app-files";
import { forgetDevice, trustDevice } from "../../connect/src/trust";
import { MOBILE_ACTORS, mobileBotVoiceAllowed, mobileSource, NOT_YET_FROM_AFAR, refuseFromAfar } from "./remote-commands";

const peerPin = Buffer.alloc(32, 1).toString("base64url");
const selfPin = Buffer.alloc(32, 2).toString("base64url");
const visitor = { actor: "remote", peerPin, selfPin } as const;

it("classifies every mobile command and admits each on one side only, never for an agent", () => {
  const local = ["mobile.push.devices", "mobile.push.configure", "mobile.push.remove"];
  const methods = mobileCommands.map(c => c.shape.method.value);
  expect(Object.keys(MOBILE_ACTORS).sort()).toEqual([...methods].sort());
  for (const method of methods) {
    const home = local.includes(method);
    expect(NOT_YET_FROM_AFAR.has(method)).toBe(home);
    expect(() => refuseFromAfar(method, "local")).not.toThrow();
    if (home) expect(() => refuseFromAfar(method, "remote")).toThrow();
    else expect(() => refuseFromAfar(method, "remote")).not.toThrow();
    const right = home ? "local" : "remote";
    expect(mobileSource(method, right, "user", peerPin, selfPin)).toEqual(home ? { actor: "local" } : visitor);
    expect(() => mobileSource(method, right, "agent", peerPin, selfPin)).toThrow();
    expect(() => mobileSource(method, home ? "remote" : "local", "user", peerPin, selfPin)).toThrow();
    if (home) continue;
    for (const pin of [undefined, "", "bad", peerPin + "=", selfPin.slice(0, -1) + "B"]) {
      expect(() => mobileSource(method, "remote", "user", pin, selfPin)).toThrow();
      expect(() => mobileSource(method, "remote", "user", peerPin, pin)).toThrow();
    }
    expect(() => mobileSource(method, "remote", "user", selfPin, selfPin)).toThrow();
  }
});

it("ties the Mac's private voice grant to both pins and the live Connect pairing, including re-pairing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mobile-trust-"));
  const path = join(dir, "connect", "mobile-bot-voice.json");
  const clock = vi.spyOn(Date, "now").mockReturnValue(123);
  const grant = { selfPin, peerPin, addedAt: 123 };
  const save = (grants: object[]) => writeFile(path, JSON.stringify({ v: 1, grants }), { mode: 0o600 });
  try {
    await trustDevice(identityDir(dir), peerPin, "iPhone");
    expect(await mobileBotVoiceAllowed(dir, visitor)).toBe(false);
    await save([grant]);
    expect(await mobileBotVoiceAllowed(dir, visitor)).toBe(true);
    expect(await mobileBotVoiceAllowed(dir, { ...visitor, selfPin: Buffer.alloc(32, 3).toString("base64url") })).toBe(false);
    await save([{ ...grant, unknown: true }]);
    expect(await mobileBotVoiceAllowed(dir, visitor)).toBe(false);
    await save([grant]);
    await forgetDevice(identityDir(dir), peerPin);
    expect(await mobileBotVoiceAllowed(dir, visitor)).toBe(false);
    clock.mockReturnValue(124);
    await trustDevice(identityDir(dir), peerPin, "iPhone");
    expect(await mobileBotVoiceAllowed(dir, visitor)).toBe(false);
    await save([{ ...grant, addedAt: 124 }]);
    expect(await mobileBotVoiceAllowed(dir, visitor)).toBe(true);
    await save([]);
    expect(await mobileBotVoiceAllowed(dir, visitor)).toBe(false);
  } finally {
    clock.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});
