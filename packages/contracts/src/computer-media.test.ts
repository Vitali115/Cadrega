import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computerMediaQuery, computerMediaSurface, MEDIA_VIEW_REFUSALS, mediaReadOutcome, mediaViewSaid, NO_SUCH_CHAT, parseComputerMediaSurface } from "./computer-media";
import { shellToHelperSchema } from "./shell";

/**
 * The Media view of another Computer's chat (computer-media.ts, docs/media-studio.md): its name, the
 * query it opens with, the words. The names are in fixtures/computer-media/names.json, for the
 * shell's Rust mirror to read too.
 */
const names = JSON.parse(readFileSync(new URL("./fixtures/computer-media/names.json", import.meta.url), "utf8")) as {
  valid: Array<{ name: string; pin: string; chat: string; generation?: number }>;
  invalid: string[];
};

describe("the name of a Media view of another Computer's chat", () => {
  it("parses every valid name to its parts and refuses every other", () => {
    for (const { name, ...parts } of names.valid) expect(parseComputerMediaSurface(name), name).toEqual(parts);
    for (const name of names.invalid) expect(parseComputerMediaSurface(name), name).toBeNull();
  });

  it("reads a generation only as a positive safe integer (MV-P1): past 2^53 - 1 it is refused, never rounded", () => {
    const name = computerMediaSurface({ pin: "K".repeat(43), chat: "c-studio-1" })!;
    expect(parseComputerMediaSurface(`${name}#9007199254740991`)?.generation).toBe(Number.MAX_SAFE_INTEGER);
    // The verifier's reproduction: this one read as the same number as #9007199254740992.
    expect(parseComputerMediaSurface(`${name}#9007199254740993`)).toBeNull();
    expect(parseComputerMediaSurface(`${name}#9007199254740992`)).toBeNull();
  });

  it("is made from a pin and a chat, every part checked", () => {
    const { pin, chat, name } = names.valid[0]!;
    expect(computerMediaSurface({ pin, chat })).toBe(name);
    expect(computerMediaSurface({ pin: "short", chat })).toBeNull();
    expect(computerMediaSurface({ pin, chat: "a/b" })).toBeNull();
  });

  it("opens with this Mac's tab surface query, its tab the view, which the shell's schema reads", () => {
    const query = computerMediaQuery("c-studio-1");
    expect(query).toEqual({ surface: "tab", tab: "media", conversation: "c-studio-1" });
    expect(shellToHelperSchema.safeParse({ type: "surface.open", id: `${names.valid[0]!.name}#1`, query, width: 400, height: 600 }).success).toBe(true);
  });

  it("reads a read's answer by one rule, the helper's check's and the page's: listed, no such chat, failed, not reachable", () => {
    expect(mediaReadOutcome(200)).toBe("listed");
    // «No such chat» is said only by that one answer of the core.
    expect(NO_SUCH_CHAT).toEqual({ status: 400, error: "Conversation not found" });
    expect(mediaReadOutcome(400, "Conversation not found")).toBe("unlisted");
    // Every other refusal: this read did not succeed (MV2-A1: the 422 of an unreadable record, a 400 of the archive).
    for (const [status, error] of [
      [422, "Cadrega non riesce a leggere il record richiesto: x."],
      [400, "Il Computer collegato non riesce ad aprire il suo archivio."],
      [400, undefined],
      [403, "Conversation not found"],
      [404, "Conversation not found"],
      [500, "Conversation not found"],
    ] as const)
      expect(mediaReadOutcome(status, error), `${status} ${error}`).toBe("failed");
    for (const status of [502, 503, 504, undefined]) expect(mediaReadOutcome(status, "Conversation not found"), String(status)).toBe("unreachable");
  });

  it("says its states in the person's words, with the Computer's paired name", () => {
    expect(mediaViewSaid.offline("Studio")).toBe("Studio non è raggiungibile ora: restano le immagini già caricate.");
    expect(mediaViewSaid.chat("Studio")).toBe("Questa chat non c'è più su Studio.");
    expect(mediaViewSaid.unreachable("Studio")).toBe("Studio non è raggiungibile ora: le Media si aprono quando torna il collegamento.");
    expect(mediaViewSaid.failed("Studio")).toBe("Questa lettura non è riuscita su Studio: restano le immagini già caricate.");
    expect(mediaViewSaid.read("Studio")).toBe("Le Media di questa chat non si sono potute leggere su Studio.");
    expect(MEDIA_VIEW_REFUSALS).toEqual({ name: "media-view:name", computer: "media-view:computer", chat: "media-view:chat", read: "media-view:read", unreachable: "media-view:unreachable" });
  });
});
