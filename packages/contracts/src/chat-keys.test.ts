import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HERE, chatKey, chatKeyText, pairedComputer, parseChatKey, sameChat, sameComputer } from "./projects";

/**
 * A chat with its Computer (projects.ts `ChatKey`), in TypeScript and in the shell's Rust
 * (crates/core-client/src/computer.rs), tied by SHARED VECTORS: the same file, read here and by
 * the Rust test `the_vectors_of_the_contracts`. Each text with the key both must read from it, or
 * none; a text that is read is its own canonical text.
 */
const { vectors } = JSON.parse(readFileSync(new URL("./fixtures/chat-keys.json", import.meta.url), "utf8")) as {
  vectors: Array<{ why: string; text: string; key: { computer: string; id: string } | null }>;
};

describe("a chat named with its Computer", () => {
  it("every vector: the key read, and the text written back", () => {
    for (const vector of vectors) {
      const key = parseChatKey(vector.text);
      if (!vector.key) {
        expect(key, vector.why).toBeNull();
        continue;
      }
      expect(key, vector.why).not.toBeNull();
      expect(key!.id, vector.why).toBe(vector.key.id);
      expect(key!.computer.kind === "here" ? "here" : key!.computer.pin, vector.why).toBe(vector.key.computer);
      expect(chatKeyText(key!), vector.why).toBe(vector.text);
    }
  });

  it("the vectors cover what the rule is about", () => {
    const read = vectors.filter((v) => v.key);
    expect(read.some((v) => v.key!.computer === "here")).toBe(true);
    expect(read.some((v) => v.key!.computer !== "here")).toBe(true);
    // A qualified text that is not exactly a chat of a pin is refused, never taken for this Mac's.
    expect(vectors.filter((v) => !v.key && v.text.includes("/")).length).toBeGreaterThanOrEqual(10);
    expect(vectors.some((v) => v.text === "here/chat/x" && !v.key)).toBe(true);
  });

  it("two Computers' chats with the same id are two chats", () => {
    const one = pairedComputer("A".repeat(43))!;
    const two = pairedComputer("B".repeat(43))!;
    expect(sameChat(chatKey(one, "x")!, chatKey(two, "x")!)).toBe(false);
    expect(sameChat(chatKey(HERE, "x")!, chatKey(one, "x")!)).toBe(false);
    expect(sameChat(chatKey(one, "x")!, chatKey(pairedComputer("A".repeat(43))!, "x")!)).toBe(true);
    expect(sameComputer(HERE, HERE)).toBe(true);
    expect(sameComputer(HERE, one)).toBe(false);
  });

  it("only a pin's form makes a paired Computer, and only an id's form a chat", () => {
    expect(pairedComputer("here")).toBeNull();
    expect(pairedComputer("A".repeat(42))).toBeNull();
    expect(chatKey(HERE, "a/b")).toBeNull();
    expect(chatKey(HERE, "")).toBeNull();
  });
});
