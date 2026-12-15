import { describe, expect, it } from "vitest";
import { commandSchema } from "./index";

describe("Studio scene read commands", () => {
  it("refuses a read without an observed outcome", () => {
    expect(commandSchema.safeParse({ method: "conversation.read", conversationId: "x" }).success).toBe(false);
  });
  it("accepts the two wire-4 forms", () => {
    expect(commandSchema.safeParse({ method: "conversation.read", conversationId: "x", through: 3 }).success).toBe(true);
    expect(commandSchema.safeParse({ method: "conversation.read", conversationId: "x", unread: true }).success).toBe(true);
  });
});
