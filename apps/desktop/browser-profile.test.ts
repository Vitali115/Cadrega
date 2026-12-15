import { describe, expect, it } from "vitest";
import type { Cookie } from "electron";
import { SHARED_PARTITION, cookieDetails, isLegacyPartition, legacyPartition } from "./browser-profile";

const cookie = (over: Partial<Cookie>): Cookie => ({
  name: "sid",
  value: "v",
  domain: ".example.test",
  hostOnly: false,
  path: "/app",
  secure: true,
  httpOnly: true,
  session: false,
  expirationDate: 1_900_000_000,
  sameSite: "lax",
  ...over,
});

describe("shared browser profile", () => {
  it("tells a chat's old profile from the shared one", () => {
    const old = legacyPartition("a".repeat(64));
    expect(isLegacyPartition(old)).toBe(true);
    expect(isLegacyPartition(SHARED_PARTITION)).toBe(false);
    expect(isLegacyPartition("persist:cadrega-browser-nothex")).toBe(false);
  });

  it("sets a cookie again as the store gave it: domain, path, flags, expiry", () => {
    expect(cookieDetails(cookie({}))).toEqual({
      url: "https://example.test/app",
      name: "sid",
      value: "v",
      domain: ".example.test",
      path: "/app",
      secure: true,
      httpOnly: true,
      expirationDate: 1_900_000_000,
      sameSite: "lax",
    });
    // A host-only cookie stays on its host; one without expiry stays a session cookie.
    const hostOnly = cookieDetails(cookie({ hostOnly: true, domain: "app.example.test", session: true, secure: false, sameSite: "unspecified" }))!;
    expect(hostOnly.url).toBe("http://app.example.test/app");
    expect(hostOnly).not.toHaveProperty("domain");
    expect(hostOnly).not.toHaveProperty("expirationDate");
    expect(hostOnly).not.toHaveProperty("sameSite");
    expect(cookieDetails(cookie({ domain: "" }))).toBeNull();
  });
});
