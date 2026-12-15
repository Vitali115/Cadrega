import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { embeddedAdmission, embeddedCommand, helperCommand } from "../../packages/connect/src/helper-table";
import { CERTIFIED_STYLES } from "../../packages/contracts/src/styles";
import {
  EMBEDDED_CHANNELS,
  EMBEDDED_LOOK_WRITES,
  embeddedControlsInset,
  embeddedLookWrite,
  UNIFIED_CHANNELS,
  unifiedLookSchema,
} from "../../packages/contracts/src/unified-window";
import { CORE_ROUTES, type CoreRoute } from "../../packages/shared/src/core-routes";

/**
 * This device's look on another Computer's pages inside the one window of Windows and Linux
 * (contracts unified-window.ts `UnifiedLook`), and the door of an embedded view's client, which
 * refuses that page's writes of its Computer's look (helper-table.ts `embeddedAdmission`). The IPC
 * end to end is unified-window-ipc.test.ts's.
 */
describe("the look's contract", () => {
  it("reads this device's theme, appearance and style, and nothing else", () => {
    const fume = CERTIFIED_STYLES.find((style) => style.id === "fume")!;
    for (const look of [
      { theme: "dark" },
      { theme: "light", appearance: null, style: null },
      { theme: "dark", appearance: { font: "inter", sidebar: { enabled: true, intensity: 40 } }, style: fume },
      { theme: "light", appearance: { themes: { light: { preset: "custom", accent: "#ff3366", surface: "#fafafa", ink: "#111111", contrast: 60 } } }, style: CERTIFIED_STYLES[0] },
    ])
      expect(unifiedLookSchema.safeParse(look).success, JSON.stringify(look).slice(0, 80)).toBe(true);
    for (const look of [
      // "system" is the host's to resolve; the page is told what is shown.
      { theme: "system" },
      {},
      { theme: "dark", extra: true },
      { theme: "dark", appearance: { font: "comic" } },
      { theme: "dark", appearance: { themes: { dark: { accent: "blue", surface: "#000000", ink: "#ffffff" } } } },
      { theme: "dark", style: { id: "x" } },
      "dark",
      null,
    ])
      expect(unifiedLookSchema.safeParse(look).success, JSON.stringify(look)).toBe(false);
  });

  it("names its channels apart from every other of the window", () => {
    expect(UNIFIED_CHANNELS.look).toBe("unified.look");
    expect(EMBEDDED_CHANNELS.look).toBe("embeddedComputer.look");
    const all = [...Object.values(UNIFIED_CHANNELS), ...Object.values(EMBEDDED_CHANNELS)];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("the corner of an embedded page under the window's own controls", () => {
  // The host's titlebar may draw on 962 of its 1100 CSS pixels, 50 tall (Windows' three buttons take 138).
  const area = { x: 0, y: 0, width: 962, height: 50 };
  it("is what of the view's top right the controls cover, in the page's own pixels", () => {
    expect(embeddedControlsInset({ x: 300, y: 0, width: 800, height: 600 }, area)).toBe(138);
    // The view ends before the controls begin, or starts below the titlebar's band: nothing.
    expect(embeddedControlsInset({ x: 0, y: 0, width: 900, height: 600 }, area)).toBe(0);
    expect(embeddedControlsInset({ x: 300, y: 50, width: 800, height: 600 }, area)).toBe(0);
    expect(embeddedControlsInset({ x: 300, y: 49, width: 800, height: 600 }, area)).toBe(138);
    // No overlay, no place, no view: nothing.
    expect(embeddedControlsInset({ x: 300, y: 0, width: 800, height: 600 }, null)).toBe(0);
    expect(embeddedControlsInset(undefined, area)).toBe(0);
    expect(embeddedControlsInset({ x: 300, y: 0, width: 0, height: 600 }, area)).toBe(0);
  });

  it("follows both zooms, and never exceeds the view", () => {
    // The host at 125 %, the page at 100 %: 138 host CSS pixels are 172.5 window pixels.
    expect(embeddedControlsInset({ x: 300, y: 0, width: 800, height: 600 }, area, 1.25, 1)).toBe(173);
    expect(embeddedControlsInset({ x: 300, y: 0, width: 800, height: 600 }, area, 1, 2)).toBe(69);
    expect(embeddedControlsInset({ x: 1000, y: 0, width: 60, height: 600 }, area)).toBe(60);
    expect(embeddedControlsInset({ x: 300, y: 0, width: 800, height: 600 }, area, Number.NaN, 0)).toBe(138);
  });
});

describe("an embedded page's writes of its Computer's look", () => {
  const rpc = CORE_ROUTES.find((route) => route.id === "rpc") as CoreRoute;
  const files = CORE_ROUTES.find((route) => route.id === "files") as CoreRoute;
  const local = "http://127.0.0.1:4100";
  const request = (body: string | Buffer) => Readable.from([Buffer.from(body)]) as unknown as IncomingMessage;
  const command = (body: Record<string, unknown>) => JSON.stringify(body);

  it("are Settings › Appearance and every write of Settings › Stili; the reads stay", () => {
    expect([...EMBEDDED_LOOK_WRITES].sort()).toEqual(["appearance.save", "style.activate", "style.botLight", "style.create", "style.delete", "style.name", "style.revert", "style.update"]);
    for (const method of EMBEDDED_LOOK_WRITES) expect(embeddedLookWrite(command({ method }))).toBe(method);
    for (const method of ["appearance.get", "style.list", "style.get", "style.history", "run.start", "git.checkout", "terminal.open", "workspace.apply", "settings.save"])
      expect(embeddedLookWrite(command({ method }))).toBeUndefined();
    // No JSON command: that Computer's core refuses it itself.
    for (const body of ["", "nope", "[]", JSON.stringify([{ method: "appearance.save" }]), "null", JSON.stringify({ method: 7 })]) expect(embeddedLookWrite(body)).toBeUndefined();
    // Read as the core reads it: the last of two keys.
    expect(embeddedLookWrite('{"method":"run.start","method":"style.update"}')).toBe("style.update");
    expect(embeddedCommand(Buffer.from(command({ method: "appearance.save" })))).toMatchObject({ ok: false, why: expect.stringMatching(/appearance\.save is refused/) });
    expect(embeddedCommand(Buffer.from(command({ method: "run.start" })))).toEqual({ ok: true });
  });

  it("are a clean 403 at the door of a client started embedded, after the window's own admission; anything else goes on with its body", async () => {
    const log = vi.fn();
    const mirror = vi.fn(() => ({}));
    for (const method of EMBEDDED_LOOK_WRITES) {
      const refused = await embeddedAdmission(request(command({ method, id: "fume" })), { route: rpc, upgrade: false, local }, mirror, log);
      expect(refused, method).toEqual({ refused: 403, error: expect.stringContaining(`${method} is refused`) });
    }
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^connect: refused appearance\.save .*\(embedded window\)$/));
    const body = command({ method: "run.start", conversationId: "c1" });
    const admitted = await embeddedAdmission(request(body), { route: rpc, upgrade: false, local }, mirror);
    expect(admitted).toEqual({ body: Buffer.from(body) });
    // What the window's admission refuses stays refused, read before any body.
    const unauthorized = await embeddedAdmission(request(command({ method: "appearance.save" })), { route: rpc, upgrade: false, local }, () => ({ refused: 401, error: "Not this window's page" }));
    expect(unauthorized).toEqual({ refused: 401, error: "Not this window's page" });
    // Another route, a socket: the window's admission alone, its body untouched.
    expect(await embeddedAdmission(request(command({ method: "appearance.save" })), { route: files, upgrade: false, local }, mirror)).toEqual({});
    expect(await embeddedAdmission(request(""), { route: rpc, upgrade: true, local }, mirror)).toEqual({});
    // Past 1 MiB: refused, never read for ever.
    expect(await embeddedAdmission(request(Buffer.alloc((1 << 20) + 1, 32)), { route: rpc, upgrade: false, local }, mirror)).toMatchObject({ refused: 413 });
  });

  it("leave the single window's helper's table as it was", () => {
    // The helper (macOS's single window) keeps its own, stricter table: Settings › Appearance and Stili refused there already.
    expect(helperCommand(Buffer.from(command({ method: "appearance.save", appearance: {} })))).toMatchObject({ ok: false, why: expect.stringContaining("(layout)") });
    expect(helperCommand(Buffer.from(command({ method: "style.update", id: "x", patch: {} })))).toMatchObject({ ok: false, why: expect.stringContaining("(not-asked)") });
  });
});
