import { describe, expect, it, vi } from "vitest";
import { parseControl, randomId } from "./protocol";
import { parsePush, pushResult, type PushCommand } from "./push-protocol";

const base = { v: 1, id: randomId(16), env: "development", link: randomId(16), revision: 0 } as const;
const tokenHex = "00" + "ab".repeat(31);
const begin = { ...base, t: "push.begin", tokenHex } as const;
const confirm = { ...base, t: "push.confirm", tokenHex, nonce: randomId(16) } as const;
const send = { ...base, t: "push.send", tokenHex, eid: randomId(16), box: randomId(29), ttl: 0 } as const;
const drop = { ...base, t: "push.drop" } as const;
const parse = (value: unknown) => parsePush(JSON.stringify(value));

describe("closed push v1 text extension", () => {
  it.each([begin, confirm, send, drop])("accepts only the exact $t fields", value => {
    expect(parse(value)).toEqual(value);
    expect(parseControl(JSON.stringify(value))).toBeUndefined();
    for (const key of Object.keys(value)) expect(parse({ ...value, [key]: undefined })).toBeUndefined();
    for (const key of ["room", "hostKey", "topic", "url", "headers", "template", "title", "body", "extra", "__proto__"])
      expect(parse({ ...value, [key]: "x" })).toBeUndefined();
    expect(parsePush(JSON.stringify(value).replace("{", '{"id":"other",'))).toBeUndefined();
    for (const change of [{ v: 2 }, { v: "1" }, { id: null }, { id: "A".repeat(21) + "B" }, { link: randomId(17) },
      { link: value.link + "=" }, { env: "sandbox" }, { revision: -1 }, { revision: 0.1 }, { revision: 2 ** 53 }])
      expect(parse({ ...value, ...change })).toBeUndefined();
  });

  it("checks byte length before parsing, independently of CONTROL's 1024 characters", () => {
    const valid = JSON.stringify(send).padEnd(8192);
    expect(parsePush(valid)).toEqual(send);
    const spy = vi.spyOn(JSON, "parse");
    try {
      const bad = [parsePush(valid + " "), parsePush("è".repeat(4097))];
      expect(spy).not.toHaveBeenCalled();
      expect(bad).toEqual([undefined, undefined]);
    } finally { spy.mockRestore(); }
    expect(parseControl('{"t":"ready"}'.padEnd(1025))).toBeUndefined();
    expect(parseControl('{"t":"ready","push":true}')).toBeUndefined();
    for (const bad of ["{", "null", "[]", '{"t":"push.result"}', '{"t":"push.cap"}']) expect(parsePush(bad)).toBeUndefined();
  });

  it("checks token, challenge, exact base64url including pad bits, encrypted envelope and TTL", () => {
    for (const token of ["", "00".repeat(31), "0".repeat(65), "aa".repeat(257), tokenHex.toUpperCase(), tokenHex + "/?"])
      expect(parse({ ...begin, tokenHex: token })).toBeUndefined();
    expect(parse({ ...send, env: "production", ttl: 600, tokenHex: "ab".repeat(256), box: randomId(2907) })).toBeDefined();
    for (const change of [{ box: randomId(28) }, { box: randomId(2908) }, { box: "A".repeat(38) + "B" },
      { box: send.box + "=" }, { box: "/" + send.box }, { eid: "" }, { eid: randomId(15) }, { ttl: -1 }, { ttl: 601 }, { ttl: 1.1 }, { ttl: "0" }])
      expect(parse({ ...send, ...change })).toBeUndefined();
    expect(parse({ ...confirm, nonce: randomId(15) })).toBeUndefined();
    expect(parse({ ...drop, tokenHex })).toBeUndefined();
  });

  it("copies only result fields and always correlates from the authenticated request", () => {
    const raw = { ...begin, id: "untrusted", revision: 12, code: "verified" as const, validUntilMs: 456 };
    expect(pushResult(begin, raw)).toEqual({ t: "push.result", v: 1, id: begin.id, revision: 0, code: "verified", validUntilMs: 456 });
    expect(pushResult(drop as PushCommand, { code: "bad" as never, retryAfterMs: -1 })).toEqual({
      t: "push.result", v: 1, id: drop.id, revision: 0, code: "temporary",
    });
  });
});
