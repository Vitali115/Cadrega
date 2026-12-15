import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  const query = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  (globalThis as any).matchMedia = query;
  (globalThis as any).window ??= globalThis;
});
import { frameAllow, hostCapabilities, messageText } from "./AppView";

/** The host side of MCP Apps: what a page's `ui/message` says, what the host offers, what its frame may do. */
describe("AppView", () => {
  it("reads ui/message as MCP Apps sends it, an array of content blocks, keeping only the text", () => {
    expect(messageText({ role: "user", content: [{ type: "text", text: "Disegna un gatto" }] })).toBe("Disegna un gatto");
    expect(messageText({ role: "user", content: [{ type: "text", text: "Uno" }, { type: "image", data: "…", mimeType: "image/png" }, { type: "text", text: "Due" }] })).toBe("Uno\n\nDue");
    expect(messageText({ content: [{ type: "text", text: "   " }] })).toBe("");
    expect(messageText({ content: [] })).toBe("");
  });
  it("still hears a page that sends one block, and nothing from a malformed one", () => {
    expect(messageText({ content: { type: "text", text: "Ciao" } })).toBe("Ciao");
    expect(messageText({ content: { type: "image" } })).toBe("");
    expect(messageText(undefined)).toBe("");
    expect(messageText({ content: "testo nudo" })).toBe("");
  });
  it("offers message and updateModelContext only where there is a chat", () => {
    expect(hostCapabilities(true)).toMatchObject({ message: { text: {} }, updateModelContext: { text: {}, structuredContent: {} }, openLinks: {}, serverTools: {} });
    expect(hostCapabilities(false)).not.toHaveProperty("message");
    expect(hostCapabilities(false)).not.toHaveProperty("updateModelContext");
  });
  it("lets a frame write to the clipboard only when its resource declared it, and nothing else", () => {
    expect(frameAllow({ permissions: { clipboardWrite: true } })).toBe("clipboard-write");
    expect(frameAllow({ permissions: {} })).toBe("");
    expect(frameAllow({})).toBe("");
    expect(frameAllow(null)).toBe("");
  });
});
