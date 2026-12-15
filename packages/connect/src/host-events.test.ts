import { describe, expect, it, vi } from "vitest";
import {
  PUSH_LINE_BYTES, pushCommandLine, pushCapabilitiesLine, pushResponseLine, readPushCapabilities,
  readPushCommand, readPushResponse, type HostPushCommand,
} from "./host-events";
import { HOST_EVENT_PREFIX, hostCommandLine, hostEventLine, readHostCommand, readHostEvent } from "./host-events";

/**
 * The host's events (GPT-6.2 Astra's sixth reading, S3): read only from a line that starts with the
 * prefix and holds one JSON object of a known kind. Free text, whatever words it carries, is no event.
 */
describe("the host's events", () => {
  it("are one line each, read back as written", () => {
    for (const event of [{ kind: "registered" }, { kind: "lost" }, { kind: "unreadable" }, { kind: "closed", code: 4001 }] as const) {
      const line = hostEventLine(event);
      expect(line.startsWith(HOST_EVENT_PREFIX)).toBe(true);
      expect(line.endsWith("\n")).toBe(true);
      expect(line.slice(0, -1)).not.toContain("\n");
      expect(readHostEvent(line.slice(0, -1))).toEqual(event);
    }
    const key = "x".repeat(43);
    expect(readHostEvent(hostEventLine({ kind: "identity", key }).trim())).toEqual({ kind: "identity", key });
    expect(readHostEvent(hostEventLine({ kind: "identity", key: "invalid" }).trim())).toBeUndefined();
    expect(hostEventLine({ kind: "registered" })).toBe('connect-event {"kind":"registered"}\n');
  });
  it("ask this Mac's kind, and hear it back, in exactly their form", () => {
    expect(readHostEvent(hostEventLine({ kind: "machine-wanted" }).slice(0, -1))).toEqual({ kind: "machine-wanted" });
    expect(readHostEvent('connect-event {"kind":"machine-wanted","peer":"x"}')).toBeUndefined();
    for (const kind of ["laptop", "desktop", "server", null] as const) expect(readHostCommand(hostCommandLine({ t: "machine", kind }).slice(0, -1))).toEqual({ t: "machine", kind });
    for (const line of ['{"t":"machine","kind":"tablet"}', '{"t":"machine"}', '{"t":"machine","kind":"laptop","peer":"x"}', '{"t":"machine","kind":1}']) expect(readHostCommand(line)).toBeUndefined();
  });
  it("are never read from free text, whatever it says", () => {
    for (const line of [
      "connect: the relay knows this Computer's room",
      "connect: host the relay knows this Computer's room on 127.0.0.1:5000, key x",
      'connect: host connect-event {"kind":"registered"} on 127.0.0.1:1',
      ' connect-event {"kind":"registered"}',
      "connect-event registered",
      'connect-event {"kind":"registered"',
      'connect-event ["registered"]',
      'connect-event {"kind":"reachable"}',
      'connect-event {"kind":"closed"}',
      'connect-event {"kind":"closed","code":"4001"}',
      "connect-event null",
      // Only the forms the host writes (seventh reading): no other code, no other key.
      'connect-event {"kind":"closed","code":1000}',
      'connect-event {"kind":"registered","diagnostic":"fixture"}',
      'connect-event {"kind":"closed","code":4001,"why":"x"}',
    ])
      expect(readHostEvent(line), line).toBeUndefined();
  });
});

describe("private host push lines", () => {
  const id = Buffer.alloc(16, 5).toString("base64url");
  const input = { peerPin: Buffer.alloc(32, 1).toString("base64url"), selfPin: Buffer.alloc(32, 2).toString("base64url") };
  const command: HostPushCommand = { t: "status", id, input };

  it("measures UTF-8 bytes before JSON.parse, including the prefix", () => {
    const spy = vi.spyOn(JSON, "parse");
    try {
      for (const [prefix, read] of [
        ["connect-push-cmd ", readPushCommand], ["connect-push-res ", readPushResponse], ["connect-push-cap ", readPushCapabilities],
      ] as const) {
        const over = prefix + '"'+ "🚪".repeat(PUSH_LINE_BYTES / 4) + '"';
        expect(over.length).toBeLessThan(PUSH_LINE_BYTES);
        spy.mockClear();
        const value = read(over);
        expect(spy).not.toHaveBeenCalled();
        expect(value).toBeUndefined();
      }
    } finally { spy.mockRestore(); }
  });

  it("accepts only closed forms with canonical ids, opposite pins and redacted results", () => {
    const line = pushCommandLine(command)!.trim();
    expect(readPushCommand(line)).toEqual(command);
    expect(readHostCommand(line)).toBeUndefined();
    for (const bad of [
      "connect-push-cmd {", line + "{}", line.replace(id, "bad"), line.replace(input.peerPin, input.selfPin),
      line.replace('"status"', '"status","t":"status"'), line.replace('"status"', '"register"'),
      line.replace('"status"', '"status","key":"leak"'),
    ]) expect(readPushCommand(bad)).toBeUndefined();
    const res = { id, code: "temporary", revision: 1, retryAfterMs: 52 } as const;
    expect(readPushResponse(pushResponseLine(res)!.trim())).toEqual(res);
    for (const bad of [{ code: "unknown" }, { key: "secret" }, { revision: -1 }, { retryAfterMs: 1.5 }, { id: id + "=" }]) {
      expect(readPushResponse("connect-push-res " + JSON.stringify({ ...res, ...bad }))).toBeUndefined();
    }
    expect(pushResponseLine({ ...res, ...{ nonce: id } })).toBeUndefined();
    expect(readPushCapabilities(pushCapabilitiesLine({ envs: ["development"] })!.trim())).toEqual({ envs: ["development"] });
    expect(readPushCapabilities('connect-push-cap {"envs":["development","development"]}')).toBeUndefined();
    expect(readPushCapabilities('connect-push-cap {"envs":["fake"]}')).toBeUndefined();
  });

  it("preserves the separate 512-character limit for screen and machine", () => {
    for (const value of [{ t: "machine", kind: "desktop" }, { t: "screen.stop", peer: input.peerPin, id }] as const) {
      const line = hostCommandLine(value).trim();
      expect(readHostCommand(line.padEnd(512))).toEqual(value);
      expect(readHostCommand(line.padEnd(513))).toBeUndefined();
      expect(readPushCommand(line)).toBeUndefined();
    }
  });
});
